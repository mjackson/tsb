// Differential JavaScript emit verification across pinned TypeScript 7.1.2
// conformance/, transpile/, and compiler/ fixtures against tsgo, plus Node
// runtime execution parity for multi-feature outputs.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { buildReference, countReason, emitRegressions, git, incompleteReason, printReasons, revision, writeLedger } from './upstream.mjs'
import { bounds, sources } from './virtual.mjs'

const tsbBin = resolve('tsb')
const tsgoBin = resolve('.cache/oracle/node_modules/.bin/tsc')
const libDir = resolve('.cache/tsb-lib')
const cacheRoot = resolve('.cache/emit-' + revision)
mkdirSync(cacheRoot, { recursive: true })

const manifest = 'tests/emit-pending.json'
const prior = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : undefined
const record = process.argv.includes('--record')
const details = process.argv.includes('--details')

const root = 'tsc/testdata/tests/cases/'
function listDir(sub, limit) {
  const out = git('ls-tree', '-rz', revision, root + sub)
  const items = out ? out.split('\0').filter(l => /\.tsx?$/.test(l)).map(line => {
    const [meta, file] = line.split('\t')
    return { id: meta.split(' ')[2], path: file.slice(root.length) }
  }) : []
  if (!limit || items.length <= limit) return items
  // Deterministic stride across the full directory so every subfolder is represented.
  const picked = []
  for (let i = 0; i < limit; i++) picked.push(items[Math.floor((i * items.length) / limit)])
  return picked
}

const allCases = [
  ...listDir('conformance/emitter'),
  ...listDir('conformance/constEnums'),
  ...listDir('transpile'),
  ...listDir('conformance/es7'),
  ...listDir('conformance/es2017'),
  ...listDir('conformance/es2018'),
  ...listDir('conformance/es2019'),
  ...listDir('conformance/es2020'),
  ...listDir('conformance/es2021'),
  ...listDir('conformance/es2022'),
  ...listDir('conformance/es2023'),
  ...listDir('conformance/es2024'),
  ...listDir('conformance/enums'),
  ...listDir('conformance/internalModules'),
  ...listDir('conformance/async'),
  ...listDir('conformance/decorators'),
  ...listDir('conformance/esDecorators'),
  ...listDir('conformance/jsx'),
  ...listDir('conformance/classes', 120),
  ...listDir('conformance/externalModules', 120),
  ...listDir('conformance/es6', 200),
  ...listDir('compiler', 300),
]

const emitOptionNames = [
  'target', 'module', 'moduleResolution', 'jsx', 'jsxFactory', 'jsxFragmentFactory',
  'jsxImportSource', 'useDefineForClassFields', 'experimentalDecorators',
  'preserveConstEnums', 'verbatimModuleSyntax', 'importHelpers', 'esModuleInterop',
  'allowSyntheticDefaultImports', 'removeComments', 'strict', 'allowJs', 'checkJs',
  'alwaysStrict', 'isolatedModules', 'downlevelIteration',
]

function parseOptions(settings) {
  const options = { target: 'es2015', module: 'esnext', skipLibCheck: true, outDir: 'out' }
  for (const [k, text] of Object.entries(settings ?? {}).sort()) {
    const name = emitOptionNames.find(n => n.toLowerCase() === k.toLowerCase())
    if (!name) continue
    const raw = text.split(',').map(t => t.trim().replace(/;+$/, '')).filter(t => t && !t.startsWith('-') && !t.startsWith('!'))
    if (!raw.length) continue
    if (name === 'jsxFactory' || name === 'jsxFragmentFactory' || name === 'jsxImportSource') {
      options[name] = raw.at(-1)
      continue
    }
    const last = raw.at(-1).toLowerCase()
    if (last === '*') {
      if (name === 'target') options[name] = 'es2015'
      else if (name !== 'module' && name !== 'moduleResolution' && name !== 'jsx') options[name] = true
    } else if (last === 'true') options[name] = true
    else if (last === 'false') options[name] = false
    else if (name === 'target' && (last === 'es3' || last === 'es5' || last === 'es6')) options[name] = 'es2015'
    else if (name === 'target' && last === 'es7') options[name] = 'es2016'
    else if (name === 'module' && (last === 'amd' || last === 'umd' || last === 'system' || last === 'none')) options[name] = 'commonjs'
    else if (name === 'moduleResolution' && last === 'classic') options[name] = 'bundler'
    else options[name] = last
  }
  if (options.jsx === 'preserve') options.jsx = 'react'
  return options
}

function normalizeTempDir(text, tempDir) {
  let out = text
  if (tempDir) {
    const dirs = new Set([tempDir])
    try { dirs.add(realpathSync(tempDir)) } catch {}
    for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
      out = out.replaceAll(d, '<TEMP>')
      const posix = d.replaceAll('\\', '/')
      if (posix !== d) out = out.replaceAll(posix, '<TEMP>')
    }
  }
  // Cached oracle outputs may contain a temp dir prefix from an earlier run
  // or another OS (e.g. /tmp/tsb-emit-XXXXXX/o-YYYYYY or
  // /private/var/folders/.../tsb-emit-XXXXXX/o-YYYYYY).
  return out.replace(/(["'])(?:\/|[A-Za-z]:[\\/])[^"'\r\n]*?\/tsb-emit-[^/"'\\\r\n]+\/[oc]-[^/"'\\\r\n]+(?=\/)/g, '$1<TEMP>')
}

function normalizeJs(text) {
  return text
    .replaceAll('\r\n', '\n')
    .replace(/\/\/# sourceMappingURL=.*$/gm, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}();,:])\s*/g, '$1')
    .replace(/;+}/g, '}')
    .replace(/;+/g, ';')
    .trim()
}

function collectOutputs(dir, base = dir) {
  const out = {}
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) Object.assign(out, collectOutputs(full, base))
    else if (/\.[cm]?jsx?$/.test(name)) out[relative(base, full).replaceAll('\\', '/')] = readFileSync(full, 'utf8')
  }
  return out
}

function runCompiler(bin, cwd, env = process.env, extraArgs = []) {
  return new Promise(resolvePromise => {
    const child = spawn(bin, ['-p', 'tsconfig.json', '--pretty', 'false', ...extraArgs], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const out = []
    const err = []
    const timer = setTimeout(() => child.kill('SIGKILL'), 20000)
    child.stdout.on('data', d => out.push(d))
    child.stderr.on('data', d => err.push(d))
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolvePromise({ code, signal, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    })
  })
}

function hash(s) {
  return createHash('sha256').update(s).digest('hex')
}

async function runOracleProject(project, workRoot) {
  const key = hash(JSON.stringify(project))
  const cacheFile = join(cacheRoot, key + '.json')
  if (existsSync(cacheFile)) return JSON.parse(readFileSync(cacheFile, 'utf8'))
  const dir = mkdtempSync(join(workRoot, 'o-'))
  try {
    writeProject(dir, project)
    const res = await runCompiler(tsgoBin, dir)
    const outputs = collectOutputs(join(dir, 'out'))
    for (const k of Object.keys(outputs)) outputs[k] = normalizeTempDir(outputs[k], dir)
    const result = { code: res.code, signal: res.signal, outputs }
    writeFileSync(cacheFile, JSON.stringify(result))
    return result
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function writeProject(dir, project) {
  const files = []
  for (const [name, source] of Object.entries(project.files)) {
    const full = join(dir, 'src', name)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, source)
    if (/\.[cm]?[jt]sx?$/.test(name) && !name.endsWith('.d.ts')) files.push('src/' + name)
  }
  const config = { compilerOptions: { ...project.options, rootDir: 'src', outDir: 'out' }, files }
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(config, null, 2))
}

function buildProject(fixture) {
  if (fixture.error || fixture.symlinks) return null
  const files = {}
  let hasEmitSource = false
  for (const u of fixture.files ?? []) {
    const name = u.name.replace(/^\//, '')
    if (!name || name.startsWith('/') || name.includes('..')) return null
    files[name] = u.source
    if (/\.[cm]?tsx?$/.test(name) && !name.endsWith('.d.ts')) hasEmitSource = true
  }
  if (!hasEmitSource) return null
  const options = parseOptions(fixture.options)
  if (Object.keys(files).some(f => f.endsWith('.tsx')) && !options.jsx) options.jsx = 'react'
  return { id: fixture.path, files, options }
}

const work = mkdtempSync(join(tmpdir(), 'tsb-emit-'))
try {
  const split = buildReference('corpus')
  const invalid = new Set()
  const inventory = createHash('sha256')
  const prepared = []

  for (let i = 0; i < allCases.length; i += 128) {
    const batch = allCases.slice(i, i + 128)
    const pairs = sources(batch, invalid)
    const rows = execFileSync(split, ['--split'], { ...bounds, input: JSON.stringify(pairs), encoding: 'utf8' }).trimEnd().split('\n')
    for (let j = 0; j < rows.length; j++) {
      const path = batch[j].path
      if (invalid.has(path)) continue
      const proj = buildProject(JSON.parse(rows[j]))
      if (!proj) continue
      inventory.update(path + ':' + Object.keys(proj.files).sort().join(',') + '\n')
      prepared.push(proj)
    }
  }

  const pending = {}
  const incompleteReasons = {}
  const totals = { inputs: prepared.length, checked: 0, exact: 0, normalized: 0, filesMatch: 0, incomplete: 0, crashes: 0, skipped: 0 }
  const env = { ...process.env, TSB_LIB_DIR: libDir }
  const concurrency = Math.max(1, Math.min(16, availableParallelism()))
  let idx = 0

  async function worker() {
    while (idx < prepared.length) {
      const proj = prepared[idx++]
      const want = await runOracleProject(proj, work)
      const wantKeys = Object.keys(want.outputs).sort()
      if (want.signal || wantKeys.length === 0) {
        totals.skipped++
        pending[proj.id] = 'S'
        continue
      }
      const dir = mkdtempSync(join(work, 'c-'))
      try {
        writeProject(dir, proj)
        const got = await runCompiler(tsbBin, dir, env)
        if (got.signal) {
          totals.crashes++
          pending[proj.id] = '!'
          if (details) console.error('CRASH', proj.id, got.code, got.signal, got.stderr.slice(0, 200))
          continue
        }
        const incomplete = incompleteReason(got)
        if (incomplete) {
          totals.incomplete++
          countReason(incompleteReasons, incomplete, proj.id)
          pending[proj.id] = 'I'
          continue
        }
        if (got.code !== 0 && got.code !== 2) {
          totals.crashes++
          pending[proj.id] = '!'
          if (details) console.error('CRASH', proj.id, got.code, got.signal, got.stderr.slice(0, 200))
          continue
        }
        totals.checked++
        const gotOutputs = collectOutputs(join(dir, 'out'))
        const gotKeys = Object.keys(gotOutputs).sort()
        if (JSON.stringify(wantKeys) !== JSON.stringify(gotKeys)) {
          pending[proj.id] = 'F'
          if (details) console.error('FILES', proj.id, 'want:', wantKeys, 'got:', gotKeys)
          continue
        }
        totals.filesMatch++
        let allExact = true
        let allNorm = true
        for (const k of wantKeys) {
          const w = normalizeTempDir(want.outputs[k]).replaceAll('\r\n', '\n').trimEnd()
          const g = normalizeTempDir(gotOutputs[k], dir).replaceAll('\r\n', '\n').trimEnd()
          if (w !== g) allExact = false
          if (normalizeJs(w) !== normalizeJs(g)) {
            allNorm = false
            if (details) console.error('DIFF', proj.id, k, '\n  want:', normalizeJs(w).slice(0, 140), '\n  got :', normalizeJs(g).slice(0, 140))
            break
          }
        }
        if (allExact) totals.exact++
        if (allNorm) totals.normalized++
        else pending[proj.id] = 'D'
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()))

  // Part 2: Node runtime execution parity across targets & language features.
  const runtimePrograms = [
    {
      name: 'esm-classes-fields-private-accessors',
      options: { target: 'es2022', module: 'esnext', strict: true },
      pkg: { type: 'module' },
      files: {
        'math.ts': `export class Counter {
  #value: number;
  static instances = 0;
  constructor(initial = 0) { this.#value = initial; Counter.instances++; }
  get current(): number { return this.#value; }
  add(n: number): this { this.#value += n; return this; }
}`,
        'main.ts': `import { Counter } from './math.js';
const c = new Counter(10).add(5).add(7);
console.log(JSON.stringify({ current: c.current, instances: Counter.instances }));`,
      },
      entry: 'main.js',
    },
    {
      name: 'cjs-enums-const-enums-namespaces',
      options: { target: 'es2015', module: 'commonjs', strict: true },
      pkg: { type: 'commonjs' },
      files: {
        'defs.ts': `export enum Color { Red = 1, Green = 2, Blue = 4 }
export const enum Flags { None = 0, Read = 1, Write = 2 }
export namespace Geometry {
  export function area(w: number, h: number): number { return w * h; }
  export namespace Nested { export const scale = 3; }
}`,
        'main.ts': `import { Color, Flags, Geometry } from './defs.js';
console.log(JSON.stringify({
  c: [Color.Red, Color[2], Color.Blue],
  f: Flags.Read | Flags.Write,
  a: Geometry.area(4, 5) * Geometry.Nested.scale,
}));`,
      },
      entry: 'main.js',
    },
    {
      name: 'es2015-downlevel-async-nullish-optional',
      options: { target: 'es2015', module: 'esnext', strict: true },
      pkg: { type: 'module' },
      files: {
        'main.ts': `type Box = { inner?: { label?: string; count?: number } };
async function compute(items: Box[]): Promise<string[]> {
  const out: string[] = [];
  for (const b of items) {
    const label = b.inner?.label ?? 'missing';
    const count = b.inner?.count ?? 0;
    out.push(label + ':' + count);
  }
  return out;
}
compute([{ inner: { label: 'a', count: 2 } }, {}, { inner: { count: 0 } }]).then(r => console.log(JSON.stringify(r)));`,
      },
      entry: 'main.js',
    },
    {
      name: 'es2020-class-fields-downlevel-and-spread',
      options: { target: 'es2020', module: 'esnext', strict: true, useDefineForClassFields: false },
      pkg: { type: 'module' },
      files: {
        'main.ts': `class Base {
  tag = 'base';
  items = [1, 2];
  describe() { return this.tag + ':' + this.items.join(','); }
}
class Sub extends Base {
  extra = 99;
  override describe() { return super.describe() + ':' + this.extra; }
}
const s = new Sub();
const obj = { a: 1, b: 2, c: 3 };
const { a, ...rest } = obj;
console.log(JSON.stringify({ desc: s.describe(), a, rest }));`,
      },
      entry: 'main.js',
    },
    {
      name: 'jsx-classic-and-automatic-runtime',
      options: { target: 'es2020', module: 'esnext', jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'Frag', strict: true },
      pkg: { type: 'module' },
      files: {
        'main.tsx': `declare namespace JSX { interface IntrinsicElements { [k: string]: any } }
function h(tag: any, props: any, ...children: any[]) { return { tag, props: props ?? {}, children }; }
const Frag = 'fragment';
const Card = ({ title }: { title: string }) => <section className="card"><h1>{title}</h1><><span>ok</span></></section>;
console.log(JSON.stringify(Card({ title: 'hi' })));`,
      },
      entry: 'main.js',
    },
    {
      name: 'stage3-decorators-runtime',
      options: { target: 'es2022', module: 'esnext', strict: true },
      pkg: { type: 'module' },
      files: {
        'main.ts': `const log: string[] = [];
function trace(_value: any, ctx: ClassMethodDecoratorContext) {
  log.push('dec:' + String(ctx.name));
  return function (this: any, ...args: any[]) {
    log.push('call:' + String(ctx.name));
    return _value.apply(this, args);
  };
}
class Greeter {
  @trace
  greet(name: string) { return 'hello ' + name; }
}
const g = new Greeter();
console.log(JSON.stringify({ res: g.greet('tsb'), log }));`,
      },
      entry: 'main.js',
    },
    {
      name: 'generators-destructuring-and-parameter-properties',
      options: { target: 'es2020', module: 'esnext', strict: true },
      pkg: { type: 'module' },
      files: {
        'main.ts': `class Pair {
  constructor(public readonly x: number, public readonly y: number) {}
}
function* range(n: number) {
  for (let i = 0; i < n; i++) yield new Pair(i, i * i);
}
const pairs = [...range(4)].map(({ x, y }) => [x, y]);
console.log(JSON.stringify(pairs));`,
      },
      entry: 'main.js',
    },
    {
      name: 'using-explicit-resource-management',
      options: { target: 'es2022', lib: ['es2022', 'dom', 'esnext.disposable'], module: 'esnext', strict: true },
      pkg: { type: 'module' },
      files: {
        'main.ts': `const events: string[] = [];
function make(name: string) {
  events.push('open:' + name);
  return { [Symbol.dispose]() { events.push('close:' + name); } };
}
{
  using a = make('a');
  using b = make('b');
  events.push('body');
}
console.log(JSON.stringify(events));`,
      },
      entry: 'main.js',
    },
    {
      name: 'async-generators-and-for-await-of',
      options: { target: 'es2020', module: 'esnext', strict: true },
      pkg: { type: 'module' },
      files: {
        'main.ts': `async function* chunks(n: number) {
  for (let i = 1; i <= n; i++) {
    yield await Promise.resolve(i * 10);
  }
}
async function run() {
  const out: number[] = [];
  for await (const v of chunks(4)) out.push(v);
  console.log(JSON.stringify(out));
}
run();`,
      },
      entry: 'main.js',
    },
    {
      name: 'static-blocks-and-private-methods',
      options: { target: 'es2022', module: 'esnext', strict: true },
      pkg: { type: 'module' },
      files: {
        'main.ts': `class Registry {
  static items: string[] = [];
  static {
    Registry.items.push('init');
  }
  #format(s: string) { return '[' + s + ']'; }
  add(s: string) { Registry.items.push(this.#format(s)); }
}
const r = new Registry();
r.add('a');
r.add('b');
console.log(JSON.stringify(Registry.items));`,
      },
      entry: 'main.js',
    },
    {
      name: 'minify-scope-and-asi-hazards',
      options: { target: 'es2022', module: 'esnext', allowJs: true, checkJs: false },
      pkg: { type: 'module' },
      files: {
        'main.js': `const log = []
function freshCatch() { try { throw 1 } catch (error) { let result = 2; return result } }
log.push(freshCatch())
function ownProto(__proto__) { return Object.keys({ __proto__ }).length }
log.push(ownProto([]))
var outer = 5
function tdz() { return read(); function read() { return outer } let outer = 1 }
try { log.push(tdz()) } catch (error) { log.push(error.name) }
let kept = 5
1 - 2
log.push(kept)
let calls = 0, fn = () => { calls++; return () => () => 0 }
if (kept) fn
if (true) (log.push('statement'))
log.push(calls)
class Fields { static
  first = 1
  static
  get
  second() { return 2 } }
log.push(Fields.first, Fields.second)
const noop = () => {}
[1, 2].forEach(value => log.push(value))
class Computed { p = () => {}
  ['q'] = 1 }
log.push(new Computed().q)
function redeclared() { try { throw 0 } catch (err) { var a = 1 } function a() {} return typeof a }
function redeclaredBlock() { { let q = 5; { var a = 7 } } function a() {} return typeof a }
log.push(redeclared(), redeclaredBlock())
function compare(left, right, last) { return [left < right > (last), left < right >
  last] }
log.push(compare(1, 2, 0))
function* pattern() { yield
  /b/g.test('b') }
log.push([...pattern()].length)
function keyed(count, name) {
  return { [count](count) { return count }, get [name]() { var name = 'local'; return name } }
}
log.push(keyed('a', 'b').a('argument'), keyed('a', 'b').b)
function keyedClass(key) { return class { static async *[key](key) { yield key } } }
log.push(typeof keyedClass('c').c)
log.push(5. in { 5: 1 }, 5. instanceof Object)
console.log(JSON.stringify(log))`,
      },
      entry: 'main.js',
    },
  ]

  let runtimePassed = 0
  let minifiedRuntimePassed = 0
  for (const prog of runtimePrograms) {
    const dirA = mkdtempSync(join(work, 'rt-tsgo-'))
    const dirB = mkdtempSync(join(work, 'rt-tsb-'))
    const dirC = mkdtempSync(join(work, 'rt-tsb-min-'))
    try {
      const p = { files: prog.files, options: { ...prog.options, skipLibCheck: true, outDir: 'out' } }
      writeProject(dirA, p)
      writeProject(dirB, p)
      writeProject(dirC, p)
      const rA = await runCompiler(tsgoBin, dirA)
      const rB = await runCompiler(tsbBin, dirB, env)
      const rC = await runCompiler(tsbBin, dirC, env, ['--minify', '--sourceMap'])
      assert.equal(rA.code, 0, `tsgo failed on runtime program ${prog.name}: ${rA.stdout}\n${rA.stderr}`)
      assert.equal(rB.code, 0, `tsb failed on runtime program ${prog.name}: ${rB.stdout}\n${rB.stderr}`)
      assert.equal(rC.code, 0, `tsb --minify --sourceMap failed on runtime program ${prog.name}: ${rC.stdout}\n${rC.stderr}`)
      const minOutputs = collectOutputs(join(dirC, 'out'))
      assert.ok(Object.keys(minOutputs).length > 0, `No minified JS outputs emitted for ${prog.name}`)
      for (const jsRel of Object.keys(minOutputs)) {
        const mapPath = join(dirC, 'out', jsRel + '.map')
        assert.ok(existsSync(mapPath), `Missing source map ${jsRel}.map for ${prog.name}`)
        const mapObj = JSON.parse(readFileSync(mapPath, 'utf8'))
        assert.equal(mapObj.version, 3, `Invalid source map version for ${prog.name}/${jsRel}`)
        assert.ok(Array.isArray(mapObj.sources) && mapObj.sources.length > 0, `Empty sources in ${prog.name}/${jsRel}.map`)
        assert.ok(typeof mapObj.mappings === 'string' && mapObj.mappings.length > 0, `Empty mappings in ${prog.name}/${jsRel}.map`)
      }
      writeFileSync(join(dirA, 'out', 'package.json'), JSON.stringify(prog.pkg))
      writeFileSync(join(dirB, 'out', 'package.json'), JSON.stringify(prog.pkg))
      writeFileSync(join(dirC, 'out', 'package.json'), JSON.stringify(prog.pkg))
      const outA = execFileSync(process.execPath, [join(dirA, 'out', prog.entry)], { encoding: 'utf8', timeout: 10000 })
      const outB = execFileSync(process.execPath, [join(dirB, 'out', prog.entry)], { encoding: 'utf8', timeout: 10000 })
      const outC = execFileSync(process.execPath, [join(dirC, 'out', prog.entry)], { encoding: 'utf8', timeout: 10000 })
      assert.equal(outB, outA, `Runtime output mismatch on ${prog.name}`)
      assert.equal(outC, outA, `Minified runtime output mismatch on ${prog.name}`)
      runtimePassed++
      minifiedRuntimePassed++
    } finally {
      rmSync(dirA, { recursive: true, force: true })
      rmSync(dirB, { recursive: true, force: true })
      rmSync(dirC, { recursive: true, force: true })
    }
  }

  const digest = inventory.digest('hex')
  console.log('JS emit differential summary:', { ...totals, runtimePrograms: `${runtimePassed}/${runtimePrograms.length}`, minifiedRuntimePrograms: `${minifiedRuntimePassed}/${runtimePrograms.length}` })
  printReasons('Not compiled by tsb', incompleteReasons)
  assert.equal(totals.crashes, 0, 'Compiler crashes detected during JS emit')

  if (!prior && !record) throw Error('Missing emit manifest ' + manifest + ' (run with --record)')
  if (prior) {
    assert.equal(prior.revision, revision)
    assert.equal(prior.digest, digest)
    const regressions = emitRegressions(prior.pending, pending, record)
    assert.deepEqual(regressions, [], 'JS emit regressions: ' + JSON.stringify(regressions.slice(0, 15)))
  }
  if (record) writeLedger(manifest, digest, pending)
} finally {
  rmSync(work, { recursive: true, force: true })
}
