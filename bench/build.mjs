// Complete CLI native compiler benchmarks: tsb vs tsgo vs tsrs vs tsrs-fast.
// Measures full process lifecycle (startup, disk I/O, parse, bind, check, emit, exit)
// with 4-way input/diagnostic/output equivalence verification before timing.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as module from 'node:module'
import * as path from 'node:path'
import * as url from 'node:url'
import { arch, cpus, loadavg, platform, tmpdir } from 'node:os'
import getTsgoPath from '../.cache/oracle/node_modules/typescript/lib/getExePath.js'
import getTsrsPath from '../.cache/tsrs/node_modules/tsrs/lib/getExePath.js'
import { git, revision, version } from '../tests/upstream.mjs'

const { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } = fs
const { join, resolve, dirname } = path

const ENGINES = ['tsb', 'tsgo', 'tsrs', 'tsrs-fast']
const PHASES = ['check', 'fresh', 'declarations', 'solution', 'unchanged', 'edit']
const smoke = process.argv.includes('--smoke')
const rounds = smoke ? 1 : Number(process.env.BENCH_ROUNDS ?? 10)
const warmups = smoke ? 1 : 3
assert.ok(Number.isInteger(rounds) && rounds > 0 && rounds <= 100, 'BENCH_ROUNDS must be 1..100')

const tsgo = getTsgoPath({ fs, module, path, url })
const tsrs = getTsrsPath({ fs, module, path, url })
const libDir = resolve('.cache/tsb-lib')
const baseEnv = { ...process.env, TSB_LIB_DIR: libDir }
delete baseEnv.GOMAXPROCS
delete baseEnv.TSRS_FAST

const blood = process.env.BLOOD || 'blood'
const compiler = blood.includes('/') ? resolve(blood) : blood
const phase = process.env.BUILD_PHASE || 'fresh'
assert.ok(PHASES.includes(phase), `BUILD_PHASE must be one of: ${PHASES.join(', ')}`)
const filter = process.env.BENCH_FILTER || ''

const cache = resolve('.cache/bench', phase === 'fresh' ? 'builds' : phase)
mkdirSync(cache, { recursive: true })
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const protocol = hash('bench/build.mjs') + hash('bench/process.c')

function named(key) {
  if (!key) return
  assert.match(key, /^[a-zA-Z0-9_-]+$/)
  return join(cache, 'baseline-' + key + '.json')
}
const save = !smoke && named(process.env.SAVE)
if (save && fs.existsSync(save)) throw Error('Choose a fresh SAVE name')
const compare = !smoke && named(process.env.COMPARE)
const prior = compare && JSON.parse(readFileSync(compare, 'utf8'))
if (prior) {
  assert.equal(prior.protocol, protocol)
  assert.equal(prior.tsgoHash, hash(tsgo))
  assert.equal(prior.tsrsHash, hash(tsrs))
}

function run(command, args, cwd, status = 0, env = baseEnv, timeout = 120000) {
  const p = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout })
  assert.ifError(p.error)
  if (Array.isArray(status)) {
    assert.ok(status.includes(p.status), [command, ...args, 'status=' + p.status, p.signal, p.stdout, p.stderr].join(' '))
  } else {
    assert.equal(p.status, status, [command, ...args, 'status=' + p.status, p.signal, p.stdout, p.stderr].join(' '))
  }
  return p.stdout + p.stderr
}

const tsgoVersion = run(tsgo, ['--version']).trim()
const tsrsVersion = run(tsrs, ['--version']).trim()
assert.equal(tsgoVersion, 'Version ' + version)
assert.ok(tsrsVersion.startsWith('Version ' + version), `Unexpected tsrs version: ${tsrsVersion}`)

function makeEngines(tsb, libOverride) {
  const extra = phase === 'check' ? { TSB_NO_CACHE: '1' } : {}
  const tsbEnv = libOverride ? { ...baseEnv, ...extra, TSB_LIB_DIR: libOverride } : { ...baseEnv, ...extra }
  return {
    tsb: { bin: tsb, env: tsbEnv },
    tsgo: { bin: tsgo, env: baseEnv },
    tsrs: { bin: tsrs, env: baseEnv },
    'tsrs-fast': { bin: tsrs, env: { ...baseEnv, TSRS_FAST: '1' } },
  }
}

function createUnindexedLibDir(root) {
  const dst = join(root, 'unindexed-lib')
  mkdirSync(dst, { recursive: true })
  let copied = 0
  for (const name of readdirSync(libDir)) {
    if (/^lib\..*\.d\.ts$/.test(name)) {
      copyFileSync(join(libDir, name), join(dst, name))
      copied++
    }
  }
  assert.ok(copied > 50, `Expected >50 lib.*.d.ts files, copied ${copied}`)
  assert.equal(readdirSync(dst).filter(f => f.endsWith('.tsb-index')).length, 0)
  return dst
}

function inputHashes(engine, cwd, extraArgs = []) {
  const list = run(engine.bin, ['-p', '.', '--listFiles', '--noEmit', ...extraArgs], cwd, 0, engine.env)
  return list.trim().split(/\r?\n/).filter(Boolean).map(file => {
    const full = resolve(cwd, file)
    const name = /^lib\..*\.d\.ts$/.test(path.basename(file)) ? path.basename(file) : path.relative(cwd, full)
    return name + ' ' + hash(full)
  }).sort()
}

function verifyAllInputHashes(engines, cwd, extraArgs = []) {
  const baseline = inputHashes(engines.tsgo, cwd, extraArgs)
  for (const key of ENGINES) {
    if (key === 'tsgo') continue
    assert.deepEqual(inputHashes(engines[key], cwd, extraArgs), baseline, `inputHashes mismatch for ${key}`)
  }
  return baseline
}

function normalizeDiagnostic(text) {
  return text.replace(/\r\n/g, '\n').trim()
}

function verifyInjectedDiagnostic(engines, cwd, args, expectedCodeRegex) {
  const expected = normalizeDiagnostic(
    run(engines.tsgo.bin, [...args, '--pretty', 'false'], cwd, [1, 2], engines.tsgo.env)
  )
  assert.match(expected, expectedCodeRegex, `tsgo diagnostic missing ${expectedCodeRegex}: ${expected}`)
  for (const key of ENGINES) {
    if (key === 'tsgo') continue
    const actual = normalizeDiagnostic(
      run(engines[key].bin, [...args, '--pretty', 'false'], cwd, [1, 2], engines[key].env)
    )
    assert.equal(actual, expected, `Diagnostic mismatch for ${key}:\nexpected:\n${expected}\nactual:\n${actual}`)
  }
  return expected
}

function measureBuilds(build) {
  const samples = Object.fromEntries(ENGINES.map(k => [k, []]))
  for (let i = -warmups; i < rounds; i++) {
    const rot = ((i % ENGINES.length) + ENGINES.length) % ENGINES.length
    for (let k = 0; k < ENGINES.length; k++) {
      const key = ENGINES[(k + rot) % ENGINES.length]
      const result = build(key, i)
      assert.ok(result.ns > 0 && result.rssBytes > 0, `Invalid sample for ${key}: ${JSON.stringify(result)}`)
      if (i >= 0) samples[key].push(result)
    }
  }
  return samples
}

function writeHelper(dir) {
  return (name, text) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), typeof text === 'string' ? text : JSON.stringify(text))
  }
}

// ---------------------------------------------------------------------------
// Fixture generators
// ---------------------------------------------------------------------------

// 1. Standard application fixture (app-8 / app-128 / app-512)
function fixtureApp(dir, n) {
  const write = writeHelper(dir)
  write('tsconfig.json', {
    compilerOptions: {
      target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
      lib: ['es2015', 'dom'], skipLibCheck: true, strict: true, rootDir: 'src', outDir: 'dist',
      noEmitOnError: true, sourceMap: true, inlineSources: true,
    },
    files: ['src/main.ts'],
  })
  write('package.json', { type: 'module' })
  write('node_modules/scale/package.json', {
    name: 'scale', type: 'module',
    exports: { '.': { types: './index.d.ts', import: './index.js' } },
  })
  write('node_modules/scale/index.d.ts', 'export declare function twice(value: number): number;\n')
  write('node_modules/scale/index.js', 'export const twice = x => 2 * x;\n')
  const sources = {}
  let imports = '', body = 'let sum: number = 0;\n', sum = 0
  for (let i = 0; i < n; i++) {
    imports += `import { calculate as f${i} } from './m${i}.js';\n`
    body += `sum += f${i}(${i});\n`
    let text = "import { twice } from 'scale';\n"
    let value = 'x'
    for (let j = 0; j < 8; j++) {
      text += `function add${j}(x: number): number { return x + ${j}; }\n`
      value = `add${j}(${value})`
    }
    text += `export function calculate(x: number): number { return twice(${value}); }\n`
    sources['m' + i] = text
    sum += 2 * (i + 28)
  }
  sources.main = imports + body + 'console.log(Math.floor(sum));\n'
  for (const [file, text] of Object.entries(sources)) write('src/' + file + '.ts', text)
  return {
    sources, write, sum,
    entryOut: 'dist/main.js',
    errorFile: 'src/main.ts',
    errorOriginal: sources.main,
    errorBroken: sources.main.replace('f0(0)', 'f0("bad")'),
    errorRegex: /TS2345/,
  }
}

// 2. Large 2,048-module 128-layer DAG fixture
function fixtureLargeDag(dir, count = 2048, width = 16) {
  const write = writeHelper(dir)
  write('package.json', { type: 'module' })
  write('tsconfig.json', {
    compilerOptions: {
      target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
      lib: ['es2022'], skipLibCheck: true, strict: true, rootDir: 'src', outDir: 'dist',
      noEmitOnError: true, sourceMap: true, inlineSources: true,
    },
    files: ['src/entry.ts'],
  })
  const sources = {}
  const vals = new Array(count)
  for (let i = 0; i < count; i++) {
    const layer = Math.floor(i / width)
    let text = ''
    if (layer > 0) {
      const a = (layer - 1) * width + (i % width)
      const b = (layer - 1) * width + ((i + 1) % width)
      text += `import { val_${a}, fn_${a} } from './mod_${a}.js';\nimport { val_${b}, fn_${b} } from './mod_${b}.js';\n`
      text += `export interface Data_${i} { id: number; value: number; tag: string; }\n`
      text += `export const val_${i}: number = (val_${a} + val_${b} + ${i}) % 1000003;\n`
      text += `export function fn_${i}(x: number): number { return (val_${i} + (typeof fn_${a} === 'function' ? 0 : 1) + (typeof fn_${b} === 'function' ? 0 : 1) + x) % 1000003; }\n`
      vals[i] = (vals[a] + vals[b] + i) % 1000003
    } else {
      text += `export interface Data_${i} { id: number; value: number; tag: string; }\n`
      text += `export const val_${i}: number = ${i + 1};\n`
      text += `export function fn_${i}(x: number): number { return (val_${i} + x) % 1000003; }\n`
      vals[i] = i + 1
    }
    sources['mod_' + i] = text
    write(`src/mod_${i}.ts`, text)
  }
  const topStart = count - width
  let entry = '', body = 'let total: number = 0;\n', sum = 0
  for (let k = topStart; k < count; k++) {
    entry += `import { fn_${k} } from './mod_${k}.js';\n`
    body += `total = (total + fn_${k}(${k % 7})) % 1000003;\n`
    sum = (sum + ((vals[k] + (k % 7)) % 1000003)) % 1000003
  }
  sources.entry = entry + body + 'export const result: number = total;\n'
  write('src/entry.ts', sources.entry)
  return {
    sources, write, sum,
    entryOut: 'dist/entry.js',
    entryExport: 'result',
    errorFile: 'src/entry.ts',
    errorOriginal: sources.entry,
    errorBroken: sources.entry.replace(`fn_${topStart}(${topStart % 7})`, `fn_${topStart}("bad")`),
    errorRegex: /TS2345/,
  }
}

// 3. Type-heavy generic / conditional / mapped / template-literal / const-param stress
function fixtureTypeHeavy(dir, n = 128, extraOptions = {}) {
  const write = writeHelper(dir)
  write('package.json', { type: 'module' })
  write('tsconfig.json', {
    compilerOptions: {
      target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
      lib: ['es2022'], skipLibCheck: true, strict: true, rootDir: 'src', outDir: 'dist',
      noEmitOnError: true, ...extraOptions,
    },
    files: ['src/index.ts'],
  })
  const typesSrc = [
    'export type ReadonlyProps<T> = { readonly [K in keyof T]: T[K] extends object ? Readonly<T[K]> : T[K] };',
    'export type PartialProps<T> = { [K in keyof T]?: T[K] extends object ? Partial<T[K]> : T[K] };',
    'export type EventName<Prefix extends string, Key extends string> = `${Prefix}:${Key}`;',
    'export type PickByValue<T, V> = { [K in keyof T as T[K] extends V ? K : never]: T[K] };',
    'export type UnwrapReturn<T> = T extends (...args: any[]) => infer R ? R : never;',
    'export type Action<K extends string, P> = { readonly kind: K; readonly payload: P };',
    'export type Handler<A extends Action<string, any>, R> = (action: A) => ReadonlyProps<R>;',
    'export function defineConfig<const T extends Record<string, readonly string[]>>(cfg: T): T { return cfg; }',
    '',
  ].join('\n')
  write('src/types.ts', typesSrc)
  let indexSrc = ''
  for (let i = 0; i < n; i++) {
    const modSrc = [
      'import { defineConfig, type ReadonlyProps, type PartialProps, type EventName, type PickByValue, type UnwrapReturn, type Action, type Handler } from "./types.js";',
      `export interface State_${i} { id: number; name: string; active: boolean; nested: { count: number; tags: string[]; meta: { ver: number } }; }`,
      `export type Ev_${i} = EventName<"mod${i}", "created" | "updated" | "deleted">;`,
      `export type NumFields_${i} = PickByValue<State_${i}, number | boolean>;`,
      `export type ModAction_${i} = Action<Ev_${i}, PartialProps<State_${i}>>;`,
      `export const cfg_${i} = defineConfig({ routes: ["a_${i}", "b_${i}"], roles: ["admin", "user"] });`,
      `export const handle_${i}: Handler<ModAction_${i}, State_${i}> = (a) => ({ id: a.payload.id ?? ${i}, name: a.payload.name ?? "x", active: a.payload.active ?? true, nested: { count: ${i}, tags: ["t"], meta: { ver: 1 } } });`,
      `export type Ret_${i} = UnwrapReturn<typeof handle_${i}>;`,
      '',
    ].join('\n')
    write(`src/m${i}.ts`, modSrc)
    indexSrc += `import { handle_${i}, cfg_${i}, type Ev_${i}, type NumFields_${i}, type Ret_${i} } from "./m${i}.js";\n`
    indexSrc += `const ev_${i}: Ev_${i} = "mod${i}:created";\n`
    indexSrc += `export const r_${i}: Ret_${i} = handle_${i}({ kind: ev_${i}, payload: { id: ${i} } });\n`
    indexSrc += `export type NF_${i} = NumFields_${i};\nexport const c_${i} = cfg_${i}.routes[0];\n`
  }
  write('src/index.ts', indexSrc)
  return {
    write,
    moduleCount: n + 2,
    errorFile: 'src/index.ts',
    errorOriginal: indexSrc,
    errorBroken: indexSrc.replace('export const c_0 = cfg_0.routes[0];', 'export const c_0: "wrong" = cfg_0.routes[0];'),
    errorRegex: /TS2322/,
  }
}

// 4. React / TSX application (256 components + entry, react-jsx + nodenext)
function fixtureTsxApp(dir, n = 256) {
  const write = writeHelper(dir)
  write('package.json', { type: 'module' })
  write('node_modules/react/package.json', {
    name: 'react', type: 'module',
    exports: {
      './jsx-runtime': { types: './jsx-runtime.d.ts', import: './jsx-runtime.js' },
    },
  })
  write('node_modules/react/jsx-runtime.d.ts', [
    'export interface VNode { tag: string | Function; props: { children?: VNode | VNode[]; count?: number; [k: string]: unknown }; }',
    'export type JSXChild = VNode | string | number | boolean | null | undefined | JSXChild[];',
    'export declare namespace JSX {',
    '  type Element = VNode;',
    '  interface IntrinsicElements {',
    '    div: { className?: string; children?: JSXChild };',
    '    section: { id?: string; children?: JSXChild };',
    '    span: { title?: string; children?: JSXChild };',
    '    button: { disabled?: boolean; children?: JSXChild };',
    '  }',
    '}',
    'export declare function jsx(type: string | Function, props: Record<string, unknown>, key?: string | number): VNode;',
    'export declare function jsxs(type: string | Function, props: Record<string, unknown>, key?: string | number): VNode;',
    'export declare const Fragment: unique symbol;',
    '',
  ].join('\n'))
  write('node_modules/react/jsx-runtime.js', [
    'export const Fragment = Symbol("Fragment");',
    'export function jsx(tag, props) { return { tag, props }; }',
    'export function jsxs(tag, props) { return { tag, props }; }',
    '',
  ].join('\n'))
  write('tsconfig.json', {
    compilerOptions: {
      target: 'es2022', module: 'nodenext', moduleResolution: 'nodenext',
      lib: ['es2022'], jsx: 'react-jsx', skipLibCheck: true, strict: true,
      rootDir: 'src', outDir: 'dist', noEmitOnError: true, sourceMap: true, inlineSources: true,
    },
    files: ['src/App.tsx'],
  })
  const sources = {}
  let appImports = ''
  let appChildren = ''
  let sum = 0
  for (let i = 0; i < n; i++) {
    const src = [
      `export interface Card${i}Props { label: string; count: number; disabled?: boolean; }`,
      `export function Card${i}({ label, count, disabled = false }: Card${i}Props) {`,
      `  return (`,
      `    <section id="card-${i}">`,
      `      <span title={label}>{label}: {count + ${i}}</span>`,
      `      <button disabled={disabled}>Action {count}</button>`,
      `    </section>`,
      `  );`,
      `}`,
      '',
    ].join('\n')
    sources[`Card${i}`] = src
    write(`src/Card${i}.tsx`, src)
    appImports += `import { Card${i} } from './Card${i}.js';\n`
    appChildren += `      <Card${i} label="item-${i}" count={${i}} />\n`
    sum += i
  }
  const appSrc = [
    appImports,
    'export function App() {',
    '  return (',
    '    <div className="app">',
    appChildren.trimEnd(),
    '    </div>',
    '  );',
    '}',
    'const tree = App();',
    'const raw = tree.props.children;',
    'const kids = Array.isArray(raw) ? raw : [];',
    'let total = 0;',
    'for (const k of kids) total += Number(k.props.count);',
    'export const result: number = total;',
    '',
  ].join('\n')
  sources.App = appSrc
  write('src/App.tsx', appSrc)
  return {
    sources, write, sum,
    entryOut: 'dist/App.js',
    entryExport: 'result',
    errorFile: 'src/App.tsx',
    errorOriginal: appSrc,
    errorBroken: appSrc.replace('count={0}', 'count={"bad"}'),
    errorRegex: /TS2322/,
  }
}

// 5. Unmodified upstream TypeScript 7.1.2 modules
const upstreamModules = [
  'api/node/wtf8.ts',
  'api/timing.ts',
  'api/userPreferences.generated.ts',
  'vscode/protocol.generated.ts',
]

function fixtureUpstreamTs(dir, emitDeclOnly = true) {
  const sources = upstreamModules.map(file => 'src/' + file)
  for (const file of sources) {
    mkdirSync(join(dir, dirname(file)), { recursive: true })
    writeFileSync(join(dir, file), git('show', revision + ':packages/typescript/' + file))
  }
  const options = {
    target: 'es2022', module: 'esnext', moduleResolution: 'bundler', strict: true,
    lib: ['es2022', 'dom'], skipLibCheck: true,
  }
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
    files: sources,
    compilerOptions: {
      ...options,
      declaration: emitDeclOnly,
      noEmit: !emitDeclOnly,
      noEmitOnError: true,
      rootDir: 'src',
      outDir: 'dist',
    },
  }))
  return { sources, options }
}

// 6. Composite 16-package 4-layer monorepo (`-b .`)
function fixtureMonorepo(dir, layers = 4, perLayer = 4, modsPerPkg = 16) {
  const write = writeHelper(dir)
  const refs = []
  const pkgDirs = []
  for (let layer = 0; layer < layers; layer++) {
    for (let p = 0; p < perLayer; p++) {
      const name = `pkg_${layer}_${p}`
      const rel = `packages/${name}`
      pkgDirs.push(rel)
      write(`${rel}/package.json`, {
        name: `@mono/${name}`, type: 'module',
        main: './dist/index.js', types: './dist/index.d.ts',
      })
      const pkgRefs = layer > 0
        ? [{ path: `../pkg_${layer - 1}_${p}` }, { path: `../pkg_${layer - 1}_${(p + 1) % perLayer}` }]
        : []
      write(`${rel}/tsconfig.json`, {
        compilerOptions: {
          target: 'es2022', module: 'nodenext', moduleResolution: 'nodenext',
          strict: true, composite: true, declaration: true,
          outDir: 'dist', rootDir: 'src', skipLibCheck: true, noEmitOnError: true,
        },
        include: ['src'],
        references: pkgRefs,
      })
      let idx = ''
      for (let m = 0; m < modsPerPkg; m++) {
        let imp = ''
        let body = `export interface Model_${layer}_${p}_${m} { id: number; name: string; score: number; }\n`
        if (layer > 0 && m === 0) {
          const d0 = `pkg_${layer - 1}_${p}`
          const d1 = `pkg_${layer - 1}_${(p + 1) % perLayer}`
          imp = `import { compute_${layer - 1}_${p}_0 } from '../../${d0}/dist/index.js';\n` +
                `import { compute_${layer - 1}_${(p + 1) % perLayer}_0 } from '../../${d1}/dist/index.js';\n`
          body += `export function compute_${layer}_${p}_${m}(x: number): number { return compute_${layer - 1}_${p}_0(x) + compute_${layer - 1}_${(p + 1) % perLayer}_0(x) + ${m + 1}; }\n`
        } else {
          body += `export function compute_${layer}_${p}_${m}(x: number): number { return x * 2 + ${m + 1}; }\n`
        }
        write(`${rel}/src/m${m}.ts`, imp + body)
        idx += `export * from './m${m}.js';\n`
      }
      write(`${rel}/src/index.ts`, idx)
      refs.push({ path: `./${rel}` })
    }
  }
  write('tsconfig.json', { files: [], references: refs })
  const leafFile = `packages/pkg_${layers - 1}_0/src/m1.ts`
  const leafOrig = readFileSync(join(dir, leafFile), 'utf8')
  const leafEdit = leafOrig.replace('x * 2 + 2', 'x * 2 + 3')
  assert.notEqual(leafOrig, leafEdit)
  const clean = () => {
    for (const rel of pkgDirs) {
      rmSync(join(dir, rel, 'dist'), { recursive: true, force: true })
      rmSync(join(dir, rel, 'tsconfig.tsbuildinfo'), { force: true })
    }
  }
  const outputSize = () => {
    let bytes = 0
    for (const rel of pkgDirs) {
      const dist = join(dir, rel, 'dist')
      for (const f of readdirSync(dist)) {
        if (f.endsWith('.tsbuildinfo') || f.endsWith('.tsbbuildinfo')) continue
        bytes += fs.statSync(join(dist, f)).size
      }
    }
    return bytes
  }
  const verifyOutput = (delta = 0) => {
    const out = run(process.execPath, [
      '--input-type=module', '-e',
      `import { compute_${layers - 1}_0_0, compute_${layers - 1}_0_1 } from './packages/pkg_${layers - 1}_0/dist/index.js'; console.log(compute_${layers - 1}_0_0(1) + compute_${layers - 1}_0_1(1));`,
    ], dir)
    // layer 0: compute(1)=3; layer 1: 3+3+1=7; layer 2: 7+7+1=15; layer 3: 15+15+1=31; m1: 1*2+2=4 (+delta) -> 35+delta
    assert.equal(out.trim(), String(35 + delta))
  }
  return { pkgDirs, leafFile, leafOrig, leafEdit, clean, outputSize, verifyOutput }
}

// ---------------------------------------------------------------------------
// Phase runners
// ---------------------------------------------------------------------------

// Compare the original bytes of every token, ignoring comments/whitespace.
function declarationTokens(tsbBin, file) {
  const source = readFileSync(file)
  const tokens = []
  for (const line of run(tsbBin, ['--scan', file]).trimEnd().split('\n')) {
    const bounds = /^(\d+) (\d+) /.exec(line)
    assert.ok(bounds, line)
    tokens.push(source.subarray(Number(bounds[1]), Number(bounds[2])).toString())
  }
  return tokens
}

function runCheckWorkload(name, cwd, engines, timer, setup) {
  const args = ['-p', '.', '--noEmit', '--incremental', 'false', '--pretty', 'false']
  const filesRead = verifyAllInputHashes(engines, cwd)
  for (const key of ENGINES) {
    assert.equal(run(engines[key].bin, args, cwd, 0, engines[key].env), '', `Expected empty output for ${key} on ${name}`)
  }
  // Inject real type error and verify identical diagnostic across all 4 engines
  if (setup.errorFile) {
    writeFileSync(join(cwd, setup.errorFile), setup.errorBroken)
    verifyInjectedDiagnostic(engines, cwd, args, setup.errorRegex)
    writeFileSync(join(cwd, setup.errorFile), setup.errorOriginal)
  }
  const samples = measureBuilds(key => {
    const eng = engines[key]
    return JSON.parse(run(timer, [eng.bin, ...args], cwd, 0, eng.env))
  })
  const output = Object.fromEntries(ENGINES.map(k => [k, 0]))
  return { name, modules: setup.modules, filesRead, output, samples }
}

function runFreshWorkload(name, cwd, engines, timer, setup) {
  const dist = join(cwd, 'dist')
  const clean = () => rmSync(dist, { recursive: true, force: true })
  const args = ['-p', '.', '--incremental', 'false', '--pretty', 'false']
  const files = Object.keys(setup.sources).flatMap(x => [x + '.js', x + '.js.map']).sort()
  const filesRead = verifyAllInputHashes(engines, cwd)
  const output = {}
  for (const key of ENGINES) {
    const eng = engines[key]
    clean()
    assert.equal(run(eng.bin, args, cwd, 0, eng.env), '')
    assert.deepEqual(readdirSync(dist).sort(), files)
    if (setup.entryExport) {
      assert.equal(run(process.execPath, ['--input-type=module', '-e', `import { ${setup.entryExport} } from './${setup.entryOut}'; console.log(${setup.entryExport});`], cwd), setup.sum + '\n')
    } else {
      assert.equal(run(process.execPath, [setup.entryOut], cwd), setup.sum + '\n')
    }
    const sampleKeys = Object.keys(setup.sources)
    const checkKeys = sampleKeys.length <= 64 ? sampleKeys : [sampleKeys[0], sampleKeys[Math.floor(sampleKeys.length / 2)], sampleKeys[sampleKeys.length - 1]]
    for (const sname of checkKeys) {
      const ext = fs.existsSync(join(cwd, 'src', sname + '.tsx')) ? '.tsx' : '.ts'
      const map = JSON.parse(readFileSync(join(dist, sname + '.js.map'), 'utf8'))
      assert.equal(map.version, 3)
      assert.equal(map.file, sname + '.js')
      assert.deepEqual(map.sources, ['../src/' + sname + ext])
      assert.deepEqual(map.sourcesContent, [setup.sources[sname]])
      assert.ok(map.mappings.length > 0)
    }
    output[key] = files.reduce((acc, file) => acc + fs.statSync(join(dist, file)).size, 0)
    clean()
  }
  writeFileSync(join(cwd, setup.errorFile), setup.errorBroken)
  verifyInjectedDiagnostic(engines, cwd, [...args, '--noEmit'], setup.errorRegex)
  writeFileSync(join(cwd, setup.errorFile), setup.errorOriginal)

  const samples = measureBuilds(key => {
    const eng = engines[key]
    clean()
    const result = JSON.parse(run(timer, [eng.bin, ...args], cwd, 0, eng.env))
    assert.deepEqual(readdirSync(dist).sort(), files)
    return result
  })
  return { name, modules: Object.keys(setup.sources).length, filesRead, output, samples }
}

function runIncrementalWorkload(name, n, cwd, engines, timer) {
  const { sources, write, sum } = fixtureApp(cwd, n)
  const files = Object.keys(sources).flatMap(x => [x + '.js', x + '.js.map']).sort()
  const filesRead = verifyAllInputHashes(engines, cwd)
  write('src/main.ts', sources.main.replace('f0(0)', 'f0("bad")'))
  const diagnostic = verifyInjectedDiagnostic(engines, cwd, ['-p', '.', '--noEmit'], /TS2345/)
  write('src/main.ts', sources.main)

  // Keep 4 completely independent incrementally built trees.
  const args = ['-p', '.', '--incremental', '--tsBuildInfoFile', 'state.tsbuildinfo', '--pretty', 'false']
  const work = {}
  const output = {}
  for (const key of ENGINES) {
    const eng = engines[key]
    const dir = work[key] = cwd + '-' + key
    const copy = fixtureApp(dir, n)
    assert.deepEqual(copy.sources, sources)
    assert.equal(run(eng.bin, args, dir, 0, eng.env), '')
    assert.equal(run(process.execPath, ['dist/main.js'], dir), sum + '\n')
    assert.ok(fs.statSync(join(dir, 'state.tsbuildinfo')).size > 0)
    output[key] = files.reduce((acc, file) => acc + fs.statSync(join(dir, 'dist', file)).size, 0)
    // Verify failed incremental build preserves previous JS output and matches diagnostic
    copy.write('src/main.ts', sources.main.replace('f0(0)', 'f0("bad")'))
    const priorOutput = hash(join(dir, 'dist/main.js'))
    const actualDiag = normalizeDiagnostic(run(eng.bin, args, dir, [1, 2], eng.env))
    assert.equal(actualDiag, diagnostic, `Incremental diagnostic mismatch for ${key}`)
    assert.equal(hash(join(dir, 'dist/main.js')), priorOutput)
    copy.write('src/main.ts', sources.main)
    assert.equal(run(eng.bin, args, dir, 0, eng.env), '')
  }

  const change = sources.m0.replace('return x + 0;', 'return x + 1;')
  assert.notEqual(change, sources.m0)
  const samples = measureBuilds((key, i) => {
    const eng = engines[key]
    const dir = work[key]
    const edited = phase === 'edit' && i % 2 === 0
    const source = edited ? change : sources.m0
    if (phase === 'edit') writeFileSync(join(dir, 'src/m0.ts'), source)
    const result = JSON.parse(run(timer, [eng.bin, ...args], dir, 0, eng.env))
    assert.deepEqual(readdirSync(join(dir, 'dist')).sort(), files)
    const map = JSON.parse(readFileSync(join(dir, 'dist/m0.js.map'), 'utf8'))
    assert.deepEqual(map.sourcesContent, [source])
    if (i < 0 || i === rounds - 1) {
      assert.equal(run(process.execPath, ['dist/main.js'], dir), (sum + (edited ? 2 : 0)) + '\n')
    }
    return result
  })
  return { name, modules: n, filesRead, output, samples }
}

function runDeclarationsUpstream(cwd, engines, timer) {
  const dist = join(cwd, 'dist')
  const { options } = fixtureUpstreamTs(cwd, true)
  const files = upstreamModules.map(file => file.replace(/\.ts$/, '.d.ts')).sort()
  const args = ['-p', '.', '--emitDeclarationOnly', '--incremental', 'false', '--pretty', 'false']
  const filesRead = verifyAllInputHashes(engines, cwd)
  const clean = () => rmSync(dist, { recursive: true, force: true })
  function inventory() {
    const written = readdirSync(dist, { recursive: true }).filter(file => fs.statSync(join(dist, file)).isFile())
    assert.deepEqual(written.sort(), files)
    return files.map(name => hash(join(dist, name)))
  }

  writeFileSync(join(cwd, 'check.json'), JSON.stringify({
    files: ['consumer.ts'],
    compilerOptions: { ...options, noEmit: true },
  }))
  const consumer = [
    'import type { Position } from "./dist/vscode/protocol.generated.js";',
    'import type { UserPreferences } from "./dist/api/userPreferences.generated.js";',
    'import { TimingCollector, type TimingInfo } from "./dist/api/timing.js";',
    'import { encodeWtf8, Wtf8Decoder } from "./dist/api/node/wtf8.js";',
    'const encoded = encodeWtf8("hello");',
    'const decoded: string = new Wtf8Decoder().decode(encoded);',
    'const collector = new TimingCollector();',
    'const position: Position = {line: 1, character: 2};',
    'const preferences: UserPreferences = {autoClosingTags: true};',
    'const info: TimingInfo = collector.getInfo();',
    'collector.recordSourceFileFetched(position.line);',
  ].join('\n')

  const output = {}, fingerprints = {}, tokens = {}
  for (const key of ENGINES) {
    const eng = engines[key]
    clean()
    assert.equal(run(eng.bin, args, cwd, 0, eng.env), '')
    fingerprints[key] = inventory()
    tokens[key] = files.map(name => declarationTokens(engines.tsb.bin, join(dist, name)))
    output[key] = files.reduce((n, file) => n + fs.statSync(join(dist, file)).size, 0)
    // 4x4 cross-compiler consumer verification
    const checkArgs = ['-p', 'check.json', '--incremental', 'false', '--pretty', 'false']
    writeFileSync(join(cwd, 'consumer.ts'), consumer)
    for (const other of ENGINES) {
      assert.equal(run(engines[other].bin, checkArgs, cwd, 0, engines[other].env), '', `Consumer ${other} rejected ${key} .d.ts`)
    }
    writeFileSync(join(cwd, 'consumer.ts'), consumer.replace('position.line', '"bad"'))
    verifyInjectedDiagnostic(engines, cwd, checkArgs, /TS2345/)
  }
  for (const key of ENGINES) {
    if (key === 'tsgo') continue
    assert.deepEqual(tokens[key], tokens.tsgo, `Declaration token mismatch between ${key} and tsgo`)
  }
  const samples = measureBuilds(key => {
    const eng = engines[key]
    clean()
    const result = JSON.parse(run(timer, [eng.bin, ...args], cwd, 0, eng.env))
    assert.deepEqual(inventory(), fingerprints[key])
    return result
  })
  return { name: 'upstream-ts', modules: upstreamModules.length, filesRead, output, fingerprints, samples }
}

function runDeclarationsTypeHeavy(cwd, engines, timer) {
  const dist = join(cwd, 'dist')
  const setup = fixtureTypeHeavy(cwd, 128, { declaration: true })
  const args = ['-p', '.', '--emitDeclarationOnly', '--incremental', 'false', '--pretty', 'false']
  const filesRead = verifyAllInputHashes(engines, cwd)
  const clean = () => rmSync(dist, { recursive: true, force: true })
  const expectedFiles = ['index.d.ts', 'types.d.ts', ...Array.from({ length: 128 }, (_, i) => `m${i}.d.ts`)].sort()
  const inventory = () => {
    const written = readdirSync(dist).sort()
    assert.deepEqual(written, expectedFiles)
    return written.map(f => hash(join(dist, f)))
  }

  writeFileSync(join(cwd, 'check.json'), JSON.stringify({
    files: ['consumer.ts'],
    compilerOptions: {
      target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
      lib: ['es2022'], skipLibCheck: true, strict: true, noEmit: true,
    },
  }))
  const consumer = [
    'import { r_0, c_0, type NF_0 } from "./dist/index.js";',
    'const id: number = r_0.id;',
    'const route: "a_0" = c_0;',
    'const nf: NF_0 = { id: 1, active: true };',
    'void id; void route; void nf;',
  ].join('\n')

  const output = {}, fingerprints = {}
  for (const key of ENGINES) {
    const eng = engines[key]
    clean()
    assert.equal(run(eng.bin, args, cwd, 0, eng.env), '')
    fingerprints[key] = inventory()
    output[key] = expectedFiles.reduce((n, f) => n + fs.statSync(join(dist, f)).size, 0)
    const checkArgs = ['-p', 'check.json', '--incremental', 'false', '--pretty', 'false']
    writeFileSync(join(cwd, 'consumer.ts'), consumer)
    for (const other of ENGINES) {
      assert.equal(run(engines[other].bin, checkArgs, cwd, 0, engines[other].env), '', `Consumer ${other} rejected ${key} type-heavy .d.ts`)
    }
    writeFileSync(join(cwd, 'consumer.ts'), consumer.replace('const id: number = r_0.id;', 'const id: string = r_0.id;'))
    verifyInjectedDiagnostic(engines, cwd, checkArgs, /TS2322/)
  }

  const samples = measureBuilds(key => {
    const eng = engines[key]
    clean()
    const result = JSON.parse(run(timer, [eng.bin, ...args], cwd, 0, eng.env))
    assert.deepEqual(inventory(), fingerprints[key])
    return result
  })
  return { name: 'type-heavy-dts', modules: setup.moduleCount, filesRead, output, fingerprints, samples }
}

function runSolutionWorkloads(rootDir, engines, timer) {
  const work = {}
  const meta = {}
  const output = {}
  for (const key of ENGINES) {
    const dir = join(rootDir, 'mono-' + key)
    work[key] = dir
    meta[key] = fixtureMonorepo(dir)
    const eng = engines[key]
    assert.equal(run(eng.bin, ['-b', '.'], dir, 0, eng.env), '')
    meta[key].verifyOutput(0)
    output[key] = meta[key].outputSize()
  }
  // Verify injected cross-package type error in layer 3 fails across all 4 engines
  for (const key of ENGINES) {
    const dir = work[key]
    const eng = engines[key]
    const target = join(dir, 'packages/pkg_3_0/src/m0.ts')
    const orig = readFileSync(target, 'utf8')
    writeFileSync(target, orig.replace('compute_2_0_0(x)', 'compute_2_0_0("bad")'))
    const diag = run(eng.bin, ['-b', '.'], dir, [1, 2], eng.env)
    assert.match(diag, /TS2345/, `Solution error missing TS2345 for ${key}: ${diag}`)
    writeFileSync(target, orig)
    assert.equal(run(eng.bin, ['-b', '.'], dir, 0, eng.env), '')
  }

  const rows = []
  const want = name => !filter || name.includes(filter)

  if (want('monorepo-cold')) {
    const samples = measureBuilds(key => {
      const eng = engines[key]
      meta[key].clean()
      const res = JSON.parse(run(timer, [eng.bin, '-b', '.'], work[key], 0, eng.env))
      return res
    })
    for (const key of ENGINES) meta[key].verifyOutput(0)
    rows.push({ name: 'monorepo-cold', modules: 272, filesRead: [], output, samples })
  }

  if (want('monorepo-unchanged')) {
    for (const key of ENGINES) assert.equal(run(engines[key].bin, ['-b', '.'], work[key], 0, engines[key].env), '')
    const samples = measureBuilds(key => {
      const eng = engines[key]
      return JSON.parse(run(timer, [eng.bin, '-b', '.'], work[key], 0, eng.env))
    })
    rows.push({ name: 'monorepo-unchanged', modules: 272, filesRead: [], output, samples })
  }

  if (want('monorepo-edit')) {
    for (const key of ENGINES) assert.equal(run(engines[key].bin, ['-b', '.'], work[key], 0, engines[key].env), '')
    const samples = measureBuilds((key, i) => {
      const eng = engines[key]
      const m = meta[key]
      const edited = i % 2 === 0
      writeFileSync(join(work[key], m.leafFile), edited ? m.leafEdit : m.leafOrig)
      const res = JSON.parse(run(timer, [eng.bin, '-b', '.'], work[key], 0, eng.env))
      if (i < 0 || i === rounds - 1) m.verifyOutput(edited ? 1 : 0)
      return res
    })
    rows.push({ name: 'monorepo-edit', modules: 272, filesRead: [], output, samples })
  }
  return rows
}

// ---------------------------------------------------------------------------
// Statistics & Reporting
// ---------------------------------------------------------------------------

function stats(samples) {
  const quantile = (vals, q) => {
    const a = [...vals].sort((x, y) => x - y)
    if (q === 0.5 && a.length % 2 === 0) return (a[a.length / 2 - 1] + a[a.length / 2]) / 2
    return a[Math.ceil(a.length * q) - 1]
  }
  const walls = samples.map(r => r.ns / 1e6)
  const mean = walls.reduce((a, b) => a + b, 0) / walls.length
  const variance = walls.length > 1
    ? walls.reduce((a, b) => a + (b - mean) ** 2, 0) / (walls.length - 1)
    : 0
  const stddev = Math.sqrt(variance)
  const cpusMs = samples.map(r => (r.userUs + r.sysUs) / 1e3)
  const rssMiB = samples.map(r => r.rssBytes / 1048576)
  return {
    p50: quantile(walls, 0.5),
    mean,
    stddev,
    p95: quantile(walls, 0.95),
    cpu: quantile(cpusMs, 0.5),
    rss: quantile(rssMiB, 0.5),
  }
}

function printRow(row) {
  const s = Object.fromEntries(ENGINES.map(k => [k, stats(row.samples[k])]))
  for (const key of ENGINES) {
    const v = s[key]
    const label = key === 'tsb' ? row.name : ''
    console.log(
      label.padEnd(19),
      key.padEnd(14),
      v.p50.toFixed(2).padStart(8),
      v.mean.toFixed(2).padStart(8),
      v.stddev.toFixed(2).padStart(7),
      v.p95.toFixed(2).padStart(8),
      v.cpu.toFixed(1).padStart(8),
      v.rss.toFixed(1).padStart(8),
      (row.output[key] / 1024).toFixed(1).padStart(9),
    )
  }
  for (const other of ['tsgo', 'tsrs', 'tsrs-fast']) {
    const ratio = (a, b) => (a / b).toFixed(2) + 'x'
    console.log(
      ''.padEnd(19),
      `${other}/tsb`.padEnd(14),
      ratio(s[other].p50, s.tsb.p50).padStart(8),
      ratio(s[other].mean, s.tsb.mean).padStart(8),
      ''.padStart(7),
      ratio(s[other].p95, s.tsb.p95).padStart(8),
      ratio(s[other].cpu, s.tsb.cpu).padStart(8),
      ratio(s[other].rss, s.tsb.rss).padStart(8),
    )
  }
  if (prior) {
    const previous = prior.results.find(r => r.name === row.name)
    if (previous) {
      if (row.filesRead.length && previous.filesRead?.length) assert.deepEqual(row.filesRead, previous.filesRead)
      const old = stats(previous.samples.tsb)
      const pct = (cur, prev) => ((cur / prev - 1) * 100).toFixed(1) + '%'
      console.log(
        ''.padEnd(19),
        'tsb delta'.padEnd(14),
        pct(s.tsb.p50, old.p50).padStart(8),
        pct(s.tsb.mean, old.mean).padStart(8),
        ''.padStart(7),
        pct(s.tsb.p95, old.p95).padStart(8),
        pct(s.tsb.cpu, old.cpu).padStart(8),
        pct(s.tsb.rss, old.rss).padStart(8),
      )
    }
  }
  console.log('')
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const dir = fs.realpathSync(mkdtempSync(join(tmpdir(), 'tsb-compile-')))
try {
  const timer = join(dir, 'timer')
  const providedTsb = smoke && process.env.TSB_BIN && fs.existsSync(process.env.TSB_BIN) ? resolve(process.env.TSB_BIN) : null
  const tsb = providedTsb ?? join(dir, 'tsb')
  run('cc', ['-O2', '-Wall', '-Werror', 'bench/process.c', '-o', timer])
  if (providedTsb) {
    // Reuse prebuilt binary for --smoke verification.
  } else if (process.env.TSB_PGO_PROFILE) {
    run(compiler, ['build', '--release', '--lto', 'full', '--opt', 's', '--strip-blame', '--pgo', 'use=' + resolve(process.env.TSB_PGO_PROFILE), '-o', tsb], undefined, 0, baseEnv, 600000)
  } else if (process.env.TSB_PGO === '1') {
    run(process.execPath, [resolve('tools/pgo.mjs'), '--out', tsb], process.cwd(), 0, { ...baseEnv, BLOOD: compiler }, 1800000)
  } else {
    run(compiler, ['build', '--release', '--lto', 'full', '--opt', 's', '--strip-blame', '-o', tsb], undefined, 0, baseEnv, 600000)
  }

  const engines = makeEngines(tsb)
  const unindexedLib = createUnindexedLibDir(dir)
  const unindexedEngines = makeEngines(tsb, unindexedLib)

  const loadStart = loadavg()
  const coreCount = cpus().length
  if (loadStart[0] > coreCount * 0.5) {
    console.warn(`WARNING: high host loadavg at start (${loadStart.map(x => x.toFixed(2)).join(', ')} on ${coreCount} cores)`)
  }

  const report = {
    revision, version, protocol, phase,
    engines: ENGINES,
    tsgoVersion, tsrsVersion,
    tsbHash: hash(tsb), tsgoHash: hash(tsgo), tsrsHash: hash(tsrs),
    commit: run('git', ['rev-parse', 'HEAD']).trim(),
    dirty: !!run('git', ['status', '--porcelain']),
    blood: run(compiler, ['--version']).trim(),
    node: process.version,
    cpu: cpus()[0].model,
    cores: coreCount,
    platform: platform(),
    arch: arch(),
    loadStart,
    date: new Date().toISOString(),
    warmups,
    rounds,
    results: [],
  }

  console.log(`Build phase: ${phase} (rounds=${rounds}, warmups=${warmups}, engines=${ENGINES.join(', ')})`)
  console.log(`Versions: tsgo=${tsgoVersion} | tsrs=${tsrsVersion} | ${report.blood}`)
  console.log(`Host: ${report.cpu} (${coreCount} cores, ${report.platform}/${report.arch}, loadavg=${loadStart[0].toFixed(2)})`)
  console.log('')
  console.log(
    'workload'.padEnd(19),
    'engine'.padEnd(14),
    'p50 ms'.padStart(8),
    'mean ms'.padStart(8),
    '±sd ms'.padStart(7),
    'p95 ms'.padStart(8),
    'CPU ms'.padStart(8),
    'RSS MiB'.padStart(8),
    'out KiB'.padStart(9),
  )
  console.log('-'.repeat(97))

  const want = name => !filter || name.includes(filter)
  const record = row => {
    report.results.push(row)
    printRow(row)
  }

  if (phase === 'check') {
    const list = smoke
      ? ['app-8', 'app-128-unindexed', 'type-heavy', 'tsx-app']
      : ['app-8', 'app-128', 'app-128-unindexed', 'app-512', 'type-heavy', 'tsx-app', 'upstream-ts', 'large-2048']
    for (const name of list.filter(want)) {
      const cwd = join(dir, name)
      mkdirSync(cwd, { recursive: true })
      if (name === 'app-8' || name === 'app-128' || name === 'app-512') {
        const n = Number(name.split('-')[1])
        const setup = fixtureApp(cwd, n)
        record(runCheckWorkload(name, cwd, engines, timer, { ...setup, modules: n + 1 }))
      } else if (name === 'app-128-unindexed') {
        const setup = fixtureApp(cwd, 128)
        record(runCheckWorkload(name, cwd, unindexedEngines, timer, { ...setup, modules: 129 }))
      } else if (name === 'type-heavy') {
        const setup = fixtureTypeHeavy(cwd, 128)
        record(runCheckWorkload(name, cwd, engines, timer, { ...setup, modules: setup.moduleCount }))
      } else if (name === 'tsx-app') {
        const setup = fixtureTsxApp(cwd, 256)
        record(runCheckWorkload(name, cwd, engines, timer, { ...setup, modules: 257 }))
      } else if (name === 'upstream-ts') {
        fixtureUpstreamTs(cwd, false)
        const orig = readFileSync(join(cwd, 'src/api/timing.ts'), 'utf8')
        const broken = orig + '\nconst __bench_err: number = "bad";\n'
        record(runCheckWorkload(name, cwd, engines, timer, {
          modules: upstreamModules.length,
          errorFile: 'src/api/timing.ts',
          errorOriginal: orig,
          errorBroken: broken,
          errorRegex: /TS2322/,
        }))
      } else if (name === 'large-2048') {
        const setup = fixtureLargeDag(cwd, 2048, 16)
        record(runCheckWorkload(name, cwd, engines, timer, { ...setup, modules: 2049 }))
      }
    }
  } else if (phase === 'fresh') {
    const list = smoke ? ['app-8', 'tsx-app'] : ['app-8', 'app-128', 'app-512', 'tsx-app', 'large-2048']
    for (const name of list.filter(want)) {
      const cwd = join(dir, name)
      mkdirSync(cwd, { recursive: true })
      if (name === 'app-8' || name === 'app-128' || name === 'app-512') {
        const n = Number(name.split('-')[1])
        record(runFreshWorkload(name, cwd, engines, timer, fixtureApp(cwd, n)))
      } else if (name === 'tsx-app') {
        record(runFreshWorkload(name, cwd, engines, timer, fixtureTsxApp(cwd, 256)))
      } else if (name === 'large-2048') {
        record(runFreshWorkload(name, cwd, engines, timer, fixtureLargeDag(cwd, 2048, 16)))
      }
    }
  } else if (phase === 'declarations') {
    const list = smoke ? ['upstream-ts'] : ['upstream-ts', 'type-heavy-dts']
    for (const name of list.filter(want)) {
      const cwd = join(dir, name)
      mkdirSync(cwd, { recursive: true })
      if (name === 'upstream-ts') record(runDeclarationsUpstream(cwd, engines, timer))
      else record(runDeclarationsTypeHeavy(cwd, engines, timer))
    }
  } else if (phase === 'solution') {
    const rows = runSolutionWorkloads(join(dir, 'solution'), engines, timer)
    for (const row of rows) record(row)
  } else if (phase === 'unchanged' || phase === 'edit') {
    const list = smoke ? [8] : [8, 128, 512]
    for (const n of list) {
      const name = `app-${n}`
      if (!want(name)) continue
      const cwd = join(dir, name)
      mkdirSync(cwd, { recursive: true })
      record(runIncrementalWorkload(name, n, cwd, engines, timer))
    }
  }

  report.loadEnd = loadavg()
  const json = JSON.stringify(report, null, 2) + '\n'
  if (!smoke && !filter) writeFileSync(join(cache, 'latest.json'), json)
  if (save) writeFileSync(save, json, { flag: 'wx' })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
