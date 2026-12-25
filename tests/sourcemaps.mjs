// Source-map (.js.map and .d.ts.map) VLQ round-trip verification and Node
// --enable-source-maps runtime stack-trace parity against tsgo across
// multi-file, JSX, enum, namespace, and downlevel outputs.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'

const tsbBin = resolve('tsb')
const tsgoBin = resolve('.cache/oracle/node_modules/.bin/tsc')
const env = { ...process.env, TSB_LIB_DIR: resolve('.cache/tsb-lib') }

const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function decodeVLQ(segment, state) {
  const values = []
  let i = 0
  while (i < segment.length) {
    let result = 0
    let shift = 0
    let cont = true
    while (cont) {
      assert.ok(i < segment.length, 'Truncated VLQ segment: ' + segment)
      const digit = b64.indexOf(segment[i++])
      assert.ok(digit >= 0, 'Invalid base64 char in VLQ: ' + segment)
      cont = (digit & 32) !== 0
      result += (digit & 31) << shift
      shift += 5
    }
    const neg = (result & 1) === 1
    const val = result >> 1
    values.push(neg ? -val : val)
  }
  assert.ok(values.length === 1 || values.length === 4 || values.length === 5, 'Invalid VLQ tuple length')
  state.genCol += values[0]
  if (values.length >= 4) {
    state.srcIdx += values[1]
    state.srcLine += values[2]
    state.srcCol += values[3]
    if (values.length === 5) state.nameIdx += values[4]
    return { genCol: state.genCol, srcIdx: state.srcIdx, srcLine: state.srcLine, srcCol: state.srcCol }
  }
  return { genCol: state.genCol }
}

function decodeSourceMap(mapText, sourceDir, generatedText) {
  const map = JSON.parse(mapText)
  assert.equal(map.version, 3)
  assert.ok(Array.isArray(map.sources) && map.sources.length >= 1, 'Expected at least one source entry')
  assert.equal(typeof map.mappings, 'string')
  const sourceLines = map.sources.map(src => {
    const text = readFileSync(resolve(sourceDir, src), 'utf8').replaceAll('\r\n', '\n')
    return text.split('\n')
  })
  const genLines = generatedText.replaceAll('\r\n', '\n').split('\n')
  const state = { genCol: 0, srcIdx: 0, srcLine: 0, srcCol: 0, nameIdx: 0 }
  const decoded = []
  const lines = map.mappings.split(';')
  assert.ok(lines.length <= genLines.length + 1, 'More mapping lines than generated lines')
  for (let genLine = 0; genLine < lines.length; genLine++) {
    state.genCol = 0
    if (!lines[genLine]) continue
    for (const seg of lines[genLine].split(',')) {
      if (!seg) continue
      const entry = decodeVLQ(seg, state)
      assert.ok(entry.genCol >= 0, 'Negative generated column')
      if (entry.srcIdx !== undefined) {
        assert.ok(entry.srcIdx >= 0 && entry.srcIdx < sourceLines.length, `Source index out of range: ${entry.srcIdx}`)
        const linesOfSource = sourceLines[entry.srcIdx]
        assert.ok(entry.srcLine >= 0 && entry.srcLine < linesOfSource.length, `Source line out of range: ${entry.srcLine} vs ${linesOfSource.length}`)
        assert.ok(entry.srcCol >= 0, 'Negative source column')
        decoded.push({ genLine, ...entry })
      }
    }
  }
  assert.ok(decoded.length > 0, 'Expected non-empty source map mappings')
  return { map, decoded }
}

function buildCase(bin, dir, spec, runEnv) {
  for (const [name, content] of Object.entries(spec.files)) {
    const full = join(dir, 'src', name)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      ...spec.options,
      sourceMap: true,
      declaration: true,
      declarationMap: true,
      rootDir: 'src',
      outDir: 'dist',
      skipLibCheck: true,
    },
    include: ['src'],
  }, null, 2))
  const res = spawnSync(bin, ['-p', 'tsconfig.json', '--pretty', 'false'], { cwd: dir, env: runEnv, encoding: 'utf8', timeout: 20000 })
  assert.equal(res.status, 0, `${bin} failed: ${res.stdout}\n${res.stderr}`)
  writeFileSync(join(dir, 'dist/package.json'), JSON.stringify({ type: spec.options.module === 'commonjs' ? 'commonjs' : 'module' }))
}

function extractMappedStackFrames(output) {
  const frames = []
  for (const line of output.split('\n')) {
    const m = line.match(/src\/([\w./-]+\.tsx?):(\d+):(\d+)/)
    if (m) frames.push(`${m[1]}:${m[2]}`)
  }
  return frames
}

const scenarios = [
  {
    name: 'multi-file ESM stack trace + .d.ts.map',
    options: { target: 'es2022', module: 'esnext', strict: true },
    entry: 'main.js',
    files: {
      'helper.ts': [
        'export interface Payload { id: number; tag: string }',
        'export function boom(p: Payload): never {',
        '  const label = `${p.tag}#${p.id}`;',
        '  throw new Error("failed:" + label);',
        '}',
      ].join('\n') + '\n',
      'main.ts': [
        'import { boom, type Payload } from "./helper.js";',
        'export function run(p: Payload): void {',
        '  boom(p);',
        '}',
        'run({ id: 7, tag: "alpha" });',
      ].join('\n') + '\n',
    },
    expectedFiles: ['helper.js', 'main.js'],
    expectedDts: ['helper.d.ts', 'main.d.ts'],
  },
  {
    name: 'enum + namespace + CommonJS stack trace',
    options: { target: 'es2015', module: 'commonjs', strict: true },
    entry: 'app.js',
    files: {
      'app.ts': [
        'export enum Level { Low = 1, High = 2 }',
        'export namespace Ops {',
        '  export function trigger(level: Level): never {',
        '    throw new Error("level=" + level);',
        '  }',
        '}',
        'Ops.trigger(Level.High);',
      ].join('\n') + '\n',
    },
    expectedFiles: ['app.js'],
    expectedDts: ['app.d.ts'],
  },
  {
    name: 'JSX component stack trace + .d.ts.map',
    options: { target: 'es2020', module: 'esnext', jsx: 'react', jsxFactory: 'h', strict: true },
    entry: 'view.js',
    files: {
      'view.tsx': [
        'declare global { namespace JSX { interface IntrinsicElements { [k: string]: any } } }',
        'export function h(tag: string, props: any, ...children: any[]) {',
        '  if (tag === "bad") throw new Error("bad-tag");',
        '  return { tag, props, children };',
        '}',
        'export function render(): any {',
        '  return <div id="root"><bad /></div>;',
        '}',
        'render();',
      ].join('\n') + '\n',
    },
    expectedFiles: ['view.js'],
    expectedDts: ['view.d.ts'],
  },
  {
    name: 'ES2015 downlevel nullish/optional chaining/rest stack trace',
    options: { target: 'es2015', module: 'esnext', strict: true },
    entry: 'downlevel.js',
    files: {
      'downlevel.ts': [
        'export type Opt = { nested?: { value?: number }; extra?: string };',
        'export function check(opt: Opt): number {',
        '  const { extra, ...rest } = opt;',
        '  const v = rest.nested?.value ?? -1;',
        '  if (v < 0 && !extra) throw new Error("negative");',
        '  return v;',
        '}',
        'check({});',
      ].join('\n') + '\n',
    },
    expectedFiles: ['downlevel.js'],
    expectedDts: ['downlevel.d.ts'],
  },
  {
    name: 'class fields, parameter properties, and private method stack trace',
    options: { target: 'es2022', module: 'esnext', strict: true },
    entry: 'cls.js',
    files: {
      'cls.ts': [
        'export class Worker {',
        '  label = "w";',
        '  constructor(public readonly id: number) {}',
        '  #fail(): never {',
        '    throw new Error(this.label + ":" + this.id);',
        '  }',
        '  run(): never {',
        '    return this.#fail();',
        '  }',
        '}',
        'new Worker(9).run();',
      ].join('\n') + '\n',
    },
    expectedFiles: ['cls.js'],
    expectedDts: ['cls.d.ts'],
  },
  {
    name: 'generator and destructuring stack trace + .d.ts.map',
    options: { target: 'es2020', module: 'esnext', strict: true },
    entry: 'gen.js',
    files: {
      'gen.ts': [
        'export function* seq(items: { n: number }[]): Generator<number> {',
        '  for (const { n } of items) {',
        '    if (n < 0) throw new Error("bad:" + n);',
        '    yield n;',
        '  }',
        '}',
        'for (const _x of seq([{ n: 1 }, { n: -2 }])) {}',
      ].join('\n') + '\n',
    },
    expectedFiles: ['gen.js'],
    expectedDts: ['gen.d.ts'],
  },
  {
    name: 'stage 3 decorator stack trace + .d.ts.map',
    options: { target: 'es2022', module: 'esnext', strict: true },
    entry: 'dec.js',
    files: {
      'dec.ts': [
        'function wrap<This, Args extends any[], R>(fn: (this: This, ...args: Args) => R, _ctx: ClassMethodDecoratorContext) {',
        '  return function (this: This, ...args: Args): R {',
        '    return fn.apply(this, args);',
        '  };',
        '}',
        'export class Service {',
        '  @wrap',
        '  execute(msg: string): never {',
        '    throw new Error("svc:" + msg);',
        '  }',
        '}',
        'new Service().execute("boom");',
      ].join('\n') + '\n',
    },
    expectedFiles: ['dec.js'],
    expectedDts: ['dec.d.ts'],
  },
  {
    // Every line below marked `//!` throws. Lowered code must map back to it.
    name: 'locations inside expressions that are lowered as a whole',
    options: { target: 'es2015', module: 'esnext', lib: ['esnext', 'dom'], strict: false },
    entry: 'lowered.js',
    files: {
      'lowered.ts': `const o: any = { a: [1], b: null, f: (cb: any) => cb };
const cases: (() => any)[] = [
  () => o?.a.forEach((x: any) => {
    const y = x;

    throw new Error('callback ' + y); //!
  }),
  () => ({
    ...o,
    run() {
      throw new Error('spread'); //!
    },
  }).run(),
  () => o
    ?.f(1)
    .toFixed()
    .missing(), //!
  () => (o.b ??
    o.b.c), //!
  () => 2 **
    o.b.c, //!
  () => { let z: any; z ??=
    o.b.c; }, //!
  () => { const { a,
    q = o.b.c, //!
    ...r } = o; return [a, q, r]; },
  () => { for (const { a, ...r } of [o]) {
    throw new Error('loop'); //!
  } },
  () => new (class {
    x = 1;
    #p = 2;
    y =
      o.b.c; //!
  })(),
  () => new (class {
    #m() {
      return o.b.c; //!
    }
    run() { return this
      .#m(); }
  })().run(),
  () => class {
    static #s = 1;
    static {
      const s = this.#s;
      o.b.c = s; //!
    }
  },
];
for (const run of cases) {
  try { run(); } catch (e: any) { console.log(e.stack.split('\\n').find((line: string) => line.includes('.ts:'))); }
}
throw new Error('done'); //!
`,
    },
    expectedFiles: ['lowered.js'],
    expectedDts: ['lowered.d.ts'],
  },
]

for (const spec of scenarios) {
  test(spec.name, t => {
    const dirTsgo = mkdtempSync(join(tmpdir(), 'tsb-sm-tsgo-'))
    const dirTsb = mkdtempSync(join(tmpdir(), 'tsb-sm-tsb-'))
    t.after(() => {
      rmSync(dirTsgo, { recursive: true, force: true })
      rmSync(dirTsb, { recursive: true, force: true })
    })

    buildCase(tsgoBin, dirTsgo, spec, process.env)
    buildCase(tsbBin, dirTsb, spec, env)

    // 1. Validate every .js.map and .d.ts.map via independent VLQ decoder.
    for (const file of spec.expectedFiles) {
      const js = readFileSync(join(dirTsb, 'dist', file), 'utf8')
      const map = readFileSync(join(dirTsb, 'dist', file + '.map'), 'utf8')
      assert.match(js, new RegExp(`//# sourceMappingURL=${file.replace('.', '\\.')}\\.map`))
      decodeSourceMap(map, join(dirTsb, 'dist'), js)
    }
    for (const file of spec.expectedDts) {
      const dts = readFileSync(join(dirTsb, 'dist', file), 'utf8')
      const map = readFileSync(join(dirTsb, 'dist', file + '.map'), 'utf8')
      assert.match(dts, new RegExp(`//# sourceMappingURL=${file.replace('.', '\\.')}\\.map`))
      decodeSourceMap(map, join(dirTsb, 'dist'), dts)
    }

    // 2. Compare Node --enable-source-maps runtime stack traces between tsb and tsgo.
    const runTsgo = spawnSync(process.execPath, ['--enable-source-maps', join(dirTsgo, 'dist', spec.entry)], { encoding: 'utf8', timeout: 10000 })
    const runTsb = spawnSync(process.execPath, ['--enable-source-maps', join(dirTsb, 'dist', spec.entry)], { encoding: 'utf8', timeout: 10000 })
    assert.notEqual(runTsgo.status, 0, 'Expected tsgo runtime scenario to throw')
    assert.notEqual(runTsb.status, 0, 'Expected tsb runtime scenario to throw')
    const framesTsgo = extractMappedStackFrames(runTsgo.stderr + '\n' + runTsgo.stdout)
    const framesTsb = extractMappedStackFrames(runTsb.stderr + '\n' + runTsb.stdout)
    assert.ok(framesTsgo.length > 0, 'Expected tsgo mapped stack frames: ' + runTsgo.stderr)
    const throwing = Object.entries(spec.files).flatMap(([file, text]) =>
      text.split('\n').flatMap((line, i) => line.endsWith('//!') ? [`${file}:${i + 1}`] : []))
    if (throwing.length > 0) assert.deepEqual([...new Set(framesTsb)].sort(), throwing.sort(), 'Expected a frame for every throwing line')
    assert.deepEqual(framesTsb, framesTsgo, `Mapped stack trace mismatch:\ntsb : ${framesTsb}\ntsgo: ${framesTsgo}\n\ntsb stderr:\n${runTsb.stderr}`)
  })
}
