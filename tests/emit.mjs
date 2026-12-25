// Differential JavaScript emit verification across pinned TypeScript 7.1.2
// conformance/, transpile/, and compiler/ fixtures against tsgo, plus Node
// runtime execution parity for multi-feature outputs.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { buildReference, emitRegressions, git, revision, writeLedger } from './upstream.mjs'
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
        // tsb exits 1 with a message when it declines the options or inputs.
        if (got.code === 3 || (got.code === 1 && got.stderr.startsWith('tsb: '))) {
          totals.incomplete++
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
          const w = want.outputs[k].replaceAll('\r\n', '\n').trimEnd()
          const g = gotOutputs[k].replaceAll('\r\n', '\n').trimEnd()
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
      name: 'es2015-downlevel-operators-and-rest-spread',
      options: { target: 'es2015', module: 'esnext', strict: true },
      pkg: { type: 'module' },
      files: {
        'main.ts': `const log: string[] = [];
let x = 2;
x **= 3;
const expRight = 2 ** 3 ** 2;

let backing: number | null = 0;
const holder: { v: number | null } = {
  get v() { log.push('get'); return backing; },
  set v(nv: number | null) { log.push('set:' + nv); backing = nv; },
};
const la1 = (holder.v ??= 10);
backing = null;
const la2 = (holder.v ??= 10);
const la3 = (holder.v &&= 20);
backing = 0;
const la4 = (holder.v ||= 30);

const box = {
  val: 100,
  add(a: number, b: number) { return this.val + a + b; },
};
const getBox = () => { log.push('box'); return box; };
const getNull = (): typeof box | null => { log.push('null'); return null; };
const oc1 = getBox().add?.(1, 2);
const oc2 = getBox()?.add?.(3, 4);
const oc3 = getNull()?.add(5, 6);
const delTarget: { a?: number; b: number } = { a: 1, b: 2 };
const delOk = delete (delTarget as typeof delTarget | null)?.a;

const srcA = { get a() { log.push('spreadA'); return 1; } };
const srcB = { get b() { log.push('spreadB'); return 2; } };
const spread = { ...srcA, m: (log.push('mid'), 5), ...srcB };
const { a, ...rest } = { a: 10, b: 20, c: 30 };
function take({ k, ...others }: { k: number; p: number; q: number }) { return [k, others]; }

console.log(JSON.stringify({
  x, expRight, la1, la2, la3, la4,
  oc1, oc2, oc3: oc3 ?? -1, delOk, delKeys: Object.keys(delTarget),
  spread, a, rest, taken: take({ k: 1, p: 2, q: 3 }), log,
}));`,
      },
      entry: 'main.js',
    },
    {
      name: 'es2015-downlevel-edge-cases-and-interop',
      options: { target: 'es2015', module: 'esnext', strict: true },
      oracleOptions: { target: 'es2022', module: 'esnext', strict: true },
      pkg: { type: 'module' },
      files: {
        'lib.ts': `export const baseVal: number | null = null;
export const statTag = 'init';
export const privBonus = 7;`,
        'exports.ts': `export const seen: string[] = [];
function* gen(): Generator<any> {
  seen.push('y1'); yield 10;
  seen.push('y2'); yield { a: 1, b: 2, c: 3 };
}
export const [head, { a: ha, ...hr }] = gen();`,
        'main.ts': `import { baseVal, statTag, privBonus } from './lib.js';
import * as expMod from './exports.js';
const { seen, head, ha, hr } = expMod;
const exportKeys = Object.keys(expMod).sort();

// 1. Array + object rest destructuring on iterables & defaults referencing earlier elements
function testArrayRest() {
  let [{ p, ...pr1 }, { q, ...pr2 }] = [{ p: 1, x: 2 }, { q: 3, y: 4 }];
  const [d1 = 5, { k, ...dr } = { k: d1, extra: 9 }] = [undefined as number | undefined, undefined as any];
  return { p, pr1, q, pr2, d1, k, dr };
}
const { p, pr1, q, pr2, d1, k, dr } = testArrayRest();

// 2. Private members with ??, **, ?., ??=, **=, &&=, ||= and private methods
class Box {
  #def: number | null = null;
  #x: number | null = null;
  #y: number = 3;
  static log: string[] = [];
  field = baseVal ?? 99;
  fn = function(this: Box) { this.#x ??= 1; return this.#x; };
  static { Box.log.push(statTag); }
  #compute(fallback = 10) { return (this.#x ?? fallback) + privBonus; }
  #withParamDefault(v = (() => null as number | null)() ?? 15) { return v; }
  #withRestDefault(x: number = this.#def ?? 4, { a, ...r }: any = { a: this.#def ?? 6, b: 8 }) {
    const g = ({ k, ...kr }: any) => { this.#x ??= k; return [this.#x, kr]; };
    return [x, a, r, g({ k: 21, z: 22 })];
  }
  run() {
    const r0 = this.#x ?? 42;
    this.#x ??= 2;
    this.#x **= 3;
    const r1 = this.#x ** 2;
    this.#x &&= 5;
    this.#x ||= 9;
    const r2 = this.#compute();
    const r4 = this.#withParamDefault();
    this.#x = null;
    const r5 = this.#withRestDefault();
    this.#x = null;
    const r6 = this.fn();
    this.#x = this.#y;
    const obj: { n?: number } | null = null;
    const r3 = (obj as any)?.n;
    return [r0, r1, r2, this.#x, r3 ?? -1, this.field, Box.log, r4, r5, r6];
  }
}

const maybeRestFn: ((o: any) => any) | null = null;
const rootFnExpr = maybeRestFn ?? function({ a, ...r }: any) { return [a, r]; };
const rootFnRes = rootFnExpr({ a: 1, b: 2, c: 3 });

// 3. Self-clobbering destructuring assignment & non-decimal numeric keys & empty nested pattern
let selfA: any = { a: 11, keep: 22 };
let selfRest: any;
({ a: selfA, ...selfRest } = selfA);

const { 0x10: n16, 1e2: n100, 1.0: n1, 1_000: n1000, ...nRest } = {
  16: 'hex', 100: 'exp', 1: 'flt', 1000: 'sep', other: 'ok',
} as Record<string, string>;

const sideEffects: string[] = [];
const getKey = () => { sideEffects.push('key'); return 'empty'; };
const getObj = (): Record<string, any> => { sideEffects.push('obj'); return { empty: {}, kept: 42 }; };
const { [getKey()]: {}, ...emptyRest } = getObj();

// 4. Namespace exported variables inside lowered expressions & rest declarations
namespace NS {
  export let v: number | null = null;
  export let d: number | null = null;
  export let x: number = 0;
  export let sr: any = null;
  export function read() { return v ?? 12; }
  v ??= 4;
  export const sq = v ** 2;
  export const { first, ...nsRest } = { first: v, second: 8 };
  ({ x = d ?? 3, ...sr } = { extra: 5 } as any);
}

// 5. Single-statement for-of with rest before else, rest param ordering, delete null?.a, (a?.b).c vs a?.b.c, super.foo?.()
const loopOut: number[] = [];
const cond = true;
if (cond) for (const { m, ...mr } of [{ m: 1, z: 2 }, { m: 3, z: 4 }]) loopOut.push(m + mr.z)
else loopOut.push(-1);

function takeRest({ a, ...rest }: { a: number; b?: number; c: number }, { b = a } = rest) {
  return [a, b, rest];
}
const delNull = delete (null as any)?.a;
let parenThrew = false;
try { ((null as any)?.b).c; } catch { parenThrew = true; }
const chainShort = (null as any)?.b.c ?? 'short';

class Base {
  foo() { return 'from-base'; }
}
class Sub extends Base {
  callSuper() { return super.foo?.(); }
}

const maybeFn: (() => string) | null = null;
const fn = (maybeFn ?? (() => 'called'))();
console.log(JSON.stringify({
  exportKeys, seen, head, ha, hr, p, pr1, q, pr2, d1, k, dr,
  box: new Box().run(),
  rootFnRes,
  selfA, selfRest,
  nums: [n16, n100, n1, n1000, nRest],
  sideEffects, emptyRest,
  ns: [NS.read(), NS.sq, NS.first, NS.nsRest, NS.x, NS.sr],
  loopOut,
  takeRest: takeRest({ a: 7, c: 9 }),
  delNull, parenThrew, chainShort,
  superRes: new Sub().callSuper(),
  fn,
}));`,
      },
      entry: 'main.js',
    },
    {
      // The oracle keeps the source syntax, so Node runs the original semantics.
      name: 'downlevel-chains-against-native',
      options: { target: 'es2015', module: 'esnext', strict: false, allowJs: true },
      oracleOptions: { target: 'esnext', module: 'esnext', strict: false, allowJs: true },
      pkg: { type: 'module' },
      files: {
        'plain.js': `let first = 1
const table = { f() { return { b: 2 } }, x: 4 }
let second = first
table.f()?.b
let third = () => { }
(1, table?.x)
export const plain = [second, typeof third]
`,
        'main.ts': `import { plain } from './plain.js';
const log = (...items: any[]) => console.log(JSON.stringify(items));
const o: any = { n: 1, m() { return this?.n; }, tag() { return this?.n; }, deep: { x: 1 } };
log('receiver', (o?.m)(), (o.m)?.(), (o?.m)?.(), (o?.m as any)(), (o?.tag)\`t\`);
log('delete', delete (o?.deep).x, 'x' in o.deep, delete (o?.n), 'n' in o);
var scope: any = 'global';
(globalThis as any).scope = 'global';
log('eval', (function () { var scope = 'local'; return [eval?.('scope'), scope]; })());
let third: any = [0, 7]
let fourth = third
[1]?.toString()
log('asi', plain, fourth);
const missing: any = undefined;
const Nested: any = missing ?? class { x = 1; static y = 2; #p = 3; constructor(public z: number) {} p() { return this.#p; } };
log('nested class', new Nested(5), Nested.y, new Nested(5).p(), { ...o, k: class { static v = 4; } }.k.v);
log('nested function', missing?.x ?? (() => { const list: any = null
  const r = list ?? 1
  ;[2].forEach(v => log('inner', v ** 2)); return r })());
`,
      },
      entry: 'main.js',
    },
    {
      name: 'downlevel-rest-against-native',
      options: { target: 'es2015', module: 'esnext', strict: false, useDefineForClassFields: true },
      oracleOptions: { target: 'esnext', module: 'esnext', strict: false, useDefineForClassFields: true },
      pkg: { type: 'module' },
      files: {
        'main.ts': `const log = (...items: any[]) => console.log(JSON.stringify(items));
const message = 'outer';
try { throw { message: 'inner', code: 1 }; } catch ({ message, ...rest }: any) { log(message, rest); }
log('catch scope', message);
for (const { a, ...r } of [{ a: 1, b: 2 }] as any[]) { let a = 5; log('loop scope', a, r); }
class Point { constructor({ a, ...r }: any, public p = a, public q = r) {} }
log('parameter order', new Point({ a: 1, b: 2 }));
const { 1n: big, ...others }: any = { 1: 'one', 2: 'two' };
log('bigint key', big, others);
log('length', ((x: any, { a, ...r }: any, y = 1) => r).length, (({ a, ...r }: any = {}, y = 1) => r).length);
`,
      },
      entry: 'main.js',
    },
    ...[true, false].map(useDefineForClassFields => ({
      name: 'downlevel-classes-against-native-' + (useDefineForClassFields ? 'define' : 'assign'),
      options: { target: 'es2020', module: 'esnext', strict: false, useDefineForClassFields },
      oracleOptions: { target: 'esnext', module: 'esnext', strict: false, useDefineForClassFields: true },
      pkg: { type: 'module' },
      files: {
        'default.ts': `export default class { static x = 1; static n = this.name; #y = 2; y() { return this.#y; } }
`,
        'main.ts': `import Default from './default.js';
const order: any[] = [];
const log = (...items: any[]) => console.log(JSON.stringify(items));
const mark = (name: string, value: any = name): any => { order.push(name); return value; };
log('default export', Default.x, Default.n, new Default().y());

class Members {
  t = 7; #v = 1; static #count = 0;
  get #acc() { return this.#v * 2; } set #acc(v: number) { this.#v = v; }
  #m() { return this.t; } static #s(x: number) { return this.#count + x; }
  #f: any = function (this: any) { return this.t; };
  update() { return [this.#v++, ++this.#v, this.#v |= 8, this.#v <<= 1, this.#acc = 5, this.#acc += 1, this.#v]; }
  targets() { [this.#v] = [3]; ({ a: this.#v } = { a: this.#v + 1 }); for (this.#v of [this.#v + 1]); return this.#v; }
  calls() { return [this.#m(), this.#f(), this.#f?.(), Members.#s(2)]; }
  static has(o: any) { return [#v in o, #m in o, #count in o]; }
  nested() { const outer = this; return new (class { #v = 'inner'; read() { return [this.#v, outer.#acc]; } })().read(); }
}
log('private', new Members().update(), new Members().targets(), new Members().calls(), new Members().nested());
log('private in', Members.has(new Members()), Members.has(Members), Members.has({}));

class Base { static own: any; static who(): any { return ['base', this.own]; } hi() { return ['hi', (this as any).t]; } }
const Derived = class Inner extends Base {
  static own = 1; static fromThis = this.own; static fromSuper = super.who(); static self = Inner;
  static arrow = () => super.who(); static { this.own = 2; (this as any).block = [super.who(), (() => this.own)()]; }
  t = 3; #hi() { return super.hi(); } hello() { return this.#hi(); }
};
log('this and super', Derived.fromThis, Derived.fromSuper, Derived.self === Derived, Derived.arrow(), (Derived as any).block, new Derived().hello());

const Ordered: any = class extends (mark('heritage', Base) as any) {
  // @ts-ignore
  static [mark('k1')] = mark('s1'); [mark('k2')] = mark('i1'); static { mark('block'); }
  // @ts-ignore
  [mark('k3')]() {} static #p = mark('sp'); static [mark('k4')] = mark('s2');
};
log('order', order.splice(0)); new Ordered(); new Ordered(); log('order', order.splice(0));

const named = (c: any) => [c.name, c.n];
let assigned: any; assigned = class { static n = this.name; };
const parameter = (P: any = class { static n = this.name; }) => P;
const holder: any = { prop: class { static n = this.name; }, ['comp' + 1]: class { static n = this.name; }, 5: class { static n = this.name; } };
class Fields { static f = class { static n = this.name; }; }
log('names', named(assigned), named(parameter()), named(holder.prop), named(holder.comp1), named(holder[5]), named(Fields.f), named([class { static n = this.name; }][0]));

const made: any[] = [];
for (let i = 0; i < 2; i++) { made.push(class { static i = i; #p = i; static s = () => this.i; p() { return this.#p; } static has(o: any) { return #p in o; } }); }
log('loop', made.map(M => [M.i, M.s(), new M().p(), made.map(N => M.has(new N()))]));

async function suspended() {
  const wait = (v: any) => Promise.resolve(v);
  // @ts-ignore
  const C: any = class extends (await wait(Base)) { static [await wait('k')] = 1; [await wait('i')] = 2; };
  return [C.k, C.who(), new C().i, C.name];
}
// @ts-ignore
function* yielded(): any { const C: any = class extends (yield 1) { static [yield 2] = 5; }; yield [C.q, C.who()]; }
const it = yielded(); it.next(); it.next(Base); log('yield', it.next('q').value);
suspended().then(v => log('await', v));
`,
      },
      entry: 'main.js',
    })),
    {
      name: 'downlevel-receivers-callees-and-using-against-native',
      options: { target: 'es2015', module: 'commonjs', strict: false, allowJs: true },
      oracleOptions: { target: 'esnext', module: 'commonjs', strict: false, allowJs: true },
      pkg: { type: 'commonjs' },
      files: {
        'sloppy.js': `// A script keeps its directive first, whatever the lowering declares.
'use strict' // strict
'another directive'
globalThis.strict = [globalThis.nothing?.x?.y ?? 'none', (function () { return this === undefined })()]
`,
        'main.ts': `import './sloppy.js'
const log = (...items: any[]) => console.log(JSON.stringify(items))
log('directive', (globalThis as any).strict)
const order: any[] = []
const open = (name: string) => ({ [Symbol.dispose]() { order.push('close ' + name) } })
{
  using a = open('a')
  using b = open('b'), c = open('c')
  using d = (() => null)()
  order.push('body')
}
{ using e = open('e') }
log('using', order.splice(0))
let calls = 0
class Private {
  #x = 1; #flag: any = 0; #none: any = null
  #K = class { args: any; constructor(...args: any[]) { this.args = args } }; #held = { K: this.#K }
  #tag(strings: any) { return this.#held.K }
  #self() { return this instanceof Private }
  static writes(p: Private) {
    const get = () => (calls++, p)
    const seen = [get().#x += 5, get().#x++, --get().#x, get().#x **= 2, get().#x <<= 1, get().#flag ||= 3, get().#flag &&= 4, get().#none ??= 5]
    return [seen, p.#x, calls]
  }
  made() { return [new this.#K(1), new this.#held.K(2), new this.#K, new (this.#tag\`t\`)(3), new this.#held['K'](4)] }
  parens() { return [(this.#self)(), ((this as any).#self as any)()] }
}
const p = new Private()
log('private writes', Private.writes(p))
log('new', p.made(), p.parens())
const parts = { F: class { f = 1 } }
log('new spread', new { ...parts, G: class { g = 2 } }.G(), new { ...parts }.F, new { ...parts }['F']())
`,
      },
      entry: 'main.js',
    },
    {
      name: 'downlevel-commonjs-live-bindings-against-native',
      options: { target: 'es2015', module: 'commonjs', strict: false },
      oracleOptions: { target: 'esnext', module: 'commonjs', strict: false },
      pkg: { type: 'commonjs' },
      files: {
        'lib.ts': `export let count: any = null; export function inc() { count = (count ?? 0) + 1; }
export function self(this: any) { return this === undefined || this === globalThis; }
`,
        'main.ts': `import { count, inc, self } from './lib';
const log = (...items: any[]) => console.log(JSON.stringify(items));
const read = (p = count ?? 'none') => [p, { ...{ count } }];
log(read()); inc(); log(read(), count ** 2, self?.());
export namespace N { export let v: any = null; export const { a, ...r }: any = { a: 1, b: 2 }; v ??= count ?? 3; export const get = () => v?.valueOf() ?? 0; }
log(N.v, N.a, N.r, N.get());
`,
      },
      entry: 'main.js',
    },
    ...['es2015', 'es2020', 'es2021', 'es2022'].map(target => ({
      name: `parenthesized-private-callees-${target}`,
      options: { target, module: 'esnext', strict: false },
      pkg: { type: 'module' },
      files: {
        'main.ts': `const out: any[] = [];
class A {
  v = 7;
  static s = 9;
  #f?: any = function (this: any, x = 0) { return this?.v + x };
  #n?: any;
  #o: any = { x: 3, m() { return this.x }, tag(this: any, q: any) { return q[0] + this?.x } };
  #t(q: any, ...n: any[]) { return q[0] + this?.v + n }
  #p() { return this?.v }
  static #s() { return this?.s }
  get #g() { return function (this: any) { return { x: this?.v, k: () => this?.v } } }
  run() {
    out.push((this.#f as any)?.(1), (this.#f)?.(), (this.#f!)?.(2), (this.#p)?.(), (A.#s)?.(), (this.#g)?.()?.x);
    out.push((this.#n)?.(), (this.#n as any)?.()?.x.y, (this.#f)(1), (this.#g)()?.x, this.#g()?.x);
    out.push((this.#g as any)().k?.(), (this.#g)().k(), (this.#o)?.m(), (this.#o).m?.(), (this.#o?.m)(), (this.#o?.m)?.());
    const self: any = () => { out.push('once'); return this };
    out.push((self().#f)?.(5), (self().#g)()?.x, (self().#n)?.(out.push('unreachable')), delete (this.#g)?.()?.x);
    const none: any = undefined;
    out.push((this.#n?.u)?.().z ?? 'dd', 1 + ((this.#n?.u)?.().z ?? 2), (this.#o?.m)?.().toFixed(1), delete (this.#n?.u)?.().z, (none?.a)?.().z ?? 'ee');
    out.push((this.#t)\`a\`, (this.#t as any)\`b\${1}\`, (this.#t!)\`c\`, this.#t\`d\`, (self().#t)\`e\`, (this.#o.tag)\`f\`);
  }
}
new A().run();
console.log(JSON.stringify(out));
`,
      },
      entry: 'main.js',
    })),
    ...['es2015', 'es2017', 'es2018', 'es2022'].map(target => ({
      name: `using-loop-heads-next-to-lowered-syntax-${target}`,
      options: { target, module: 'esnext', strict: false, lib: ['esnext', 'dom'] },
      pkg: { type: 'module' },
      files: {
        'main.ts': `(Symbol as any).dispose ??= Symbol('dispose'); (Symbol as any).asyncDispose ??= Symbol('asyncDispose');
const out: any[] = [];
function make(n: any, more: any = {}) { return { n, ...more, [Symbol.dispose]() { out.push('end ' + n) }, async [Symbol.asyncDispose]() { out.push('async end ' + n) } } }
const use = (...v: any[]) => { out.push(v.join()) };
function nested(rows: any[], open: (n: any) => any[]) {
  for (const { a, ...r } of rows) for (using y of open(a)) use(a, r.b, y.n)
  for (using y of open(9)) for (const { a, ...r } of rows) use(y.n, a, r?.b ?? 'nil')
  for (using y of open(8)) for (using z of open(7)) for (const { a, ...r } of rows) for (using w of open(a)) use(y.n, z.n, r.b, w.n)
  if (rows?.length) for (using x = make('head'), k = make('k'); (x as any).i ** 2 < 4; (x as any).i++) { (x as any).i ??= 0; break }
  else use('none')
  for (using x of open(6)) { const { n, ...rest } = x as any; use(n, Object.keys(rest).length) }
  use('after')
  outer: for (using x of open(5)) for (const { a, ...r } of rows) { if (a === 2) continue outer; use(x?.n ?? 0, a, r.b) }
}
class Loops {
  #x = [make('p'), make('q')];
  static list = (() => { const seen: any[] = []; for (using v of [make('s')]) seen.push(v?.n); return seen })()
  #run = async () => { for (await using v of this.#x) for (const { n, ...r } of this.#x) use(v.n, n, Object.keys(r).length)
    for (using q of this.#x) use((this.#x as any)?.length ?? q.n) }
  go() { return this.#run() }
}
nested([{ a: 1, b: 2 }, { a: 2, b: 3 }], n => [make(n)]);
new Loops().go().then(() => console.log(JSON.stringify([out, Loops.list])));
`,
      },
      entry: 'main.js',
    })),
    ...['es2015', 'es2020', 'es2021', 'es2022'].flatMap(target => ['esnext', 'commonjs'].map(module => ({
      name: `type-only-import-names-${target}-${module}`,
      options: { target, module, strict: false },
      pkg: { type: module === 'commonjs' ? 'commonjs' : 'module' },
      files: {
        // An import kept by mistake loads this module, and has no such export in ESM.
        'types.ts': `console.log('types loaded'); export interface T { a: number }`,
        'values.ts': `export const value = { n: 1, f() { return this.n } }; export let live = 1; export const bump = () => { live++ };
export default function make(x?: any) { return ['made', x] }`,
        'main.ts': `import { T } from './types.js';
import make, { value, live as current, bump } from './values.js';
const log = (...items: any[]) => console.log(JSON.stringify(items));
const typed: T | null = null;
class C {
  #member = ({ T: 1 }).T; #arrow = (T: number) => T ** 2; #local = (() => { const T = 6; return { T } })();
  static block: any; static { const T = 3; C.block = T ?? 0 }
  x = { current }; made = make(value?.n); #read = value?.f?.();
  read() { return [this.#member, this.#arrow(3), this.#local, this.#read] }
}
function local(o: any) { const T = o?.a ?? 2; return { ...{ T } } }
bump();
log(typed, new C().read(), C.block, new C().x, new C().made, local(null), current ** 2);
`,
      },
      entry: 'main.js',
    }))),
    ...[['es2022', false], ['es2022', true], ['es2021', false], ['es2015', true]].map(([target, useDefineForClassFields]) => ({
      name: `class-evaluation-order-${target}-${useDefineForClassFields}`,
      options: { target, module: 'esnext', strict: false, useDefineForClassFields, lib: ['esnext', 'dom'] },
      pkg: { type: 'module' },
      files: {
        'main.ts': `const log: any[] = [];
function say(name: string, value?: any): any { log.push(name + ' ' + String(value)); return value }
const d = (name: string): any => (say('eval ' + name), (_: any, c: any) => { say('apply ' + name, c.kind + ' ' + String(c.name)) });
const owner = { id: 'owner', method(_: any, __: any) { say('receiver', this?.id) } };
class Fields {
  static a = say('a', 1); static { say('b', Fields.a) } static #c = say('c', this.a); static { say('d', Fields.#c) }
  static ['e1'] = say('e', this.#sum()); static #sum() { return this.a + this.#c }
  first = say('first', 1); #second = say('second', this.first); accessor third = say('third', this.#second); fourth = say('fourth', this.third);
}
new Fields();
@d('class') @d('class 2') class Decorated extends (say('base'), Object) {
  @d('m') m() {} @d('acc') accessor a = 1; @d('f') f = 2; @d('s') static s() {}
  @d('sa') static accessor b = say('static accessor', 1); @d('g') get g() { return 1 } [say('key', 'k')]() {}
  @d('k1') @d('k2') static [say('key', 'k2')]() {} @d('sf') static c = say('static field', 1); static { say('block') } @owner.method last() {}
}
new Decorated();
const Named = @d('expression') class { static x = say('x', 1) };
say('name', Named.name);
console.log(log.join('\\n'));
`,
      },
      entry: 'main.js',
    })),
    {
      name: 'legacy-decorators-instance-members-first',
      options: { target: 'es2022', module: 'esnext', strict: false, experimentalDecorators: true, useDefineForClassFields: false },
      pkg: { type: 'module' },
      files: {
        'main.ts': `const d = (name: string): any => (console.log('eval', name), () => console.log('apply', name));
@d('class') class C { @d('static') static s() {} @d('method') m() {} @d('static field') static f = 1; @d('field') g = 2 }
new C();
`,
      },
      entry: 'main.js',
    },
    ...['es2015', 'es2021', 'es2022'].map(target => ({
      name: `using-next-to-class-fields-${target}`,
      options: { target, module: 'esnext', strict: false, lib: ['esnext', 'dom'] },
      pkg: { type: 'module' },
      files: {
        'main.ts': `const make = (n: string) => ({ n, v: null as any, [Symbol.dispose]() { console.log('sync', n) },
  async [Symbol.asyncDispose]() { console.log('start', n); await 0; console.log('end', n) } });
class K {
  #r: any = make('field'); static #s = 2; x = { ...this.#r };
  static { using s = make('static'); console.log('static block', s?.v ?? K.#s) }
  static async run(k: K) { await using a = k.#r, b = make('b' + (k.#r?.v ?? 'nil')); using c = k.#r; console.log('run', a.n, b.n, c?.n, k.x.n); return K.#s ** 2 }
  async #loop() { for (const i of [1, 2, 3]) { await using d = make('d' + i); this.#r.v ??= i; if (i === 2) continue; console.log('loop', d.n, this.#r.v) } }
  go = async () => { await using g = this.#r; await this.#loop(); return g.n };
  sync() { for (const { n, ...rest } of [make('p'), make('q')]) { using u = rest as any, w = make('w' + n); console.log(u.v ?? 'nov', w.n) } }
}
async function main() {
  console.log(await K.run(new K())); console.log(await new K().go()); new K().sync();
  await using last = make('last');
  class T { #a: any = last; static b: string = last?.n; get() { return this.#a.n } }
  console.log(new T().get(), T.b);
}
main();
`,
      },
      entry: 'main.js',
    })),
    ...['es2015', 'es2021', 'es2022'].map(target => ({
      name: `using-next-to-exported-patterns-${target}`,
      options: { target, module: 'esnext', strict: false, lib: ['esnext', 'dom'] },
      pkg: { type: 'module' },
      files: {
        'values.ts': `const k: any = { x: 5 }
using a = null
export const { name } = () => k?.x
export const { z } = { z: 1 } as any
export const [{ b, ...r }] = [{ b: 1, c: 2 }] as any
export const [{ d, ...s }] = [{ d: 3, e: k?.x ?? 0 }] as any, last = 4
export let { [k?.x]: v = 7, ...t } = { 5: undefined, u: 1 } as any // comment
`,
        'main.ts': `import * as values from './values.js'
console.log(JSON.stringify(values), values.name)
`,
      },
      entry: 'main.js',
    })),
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
      const pA = { files: prog.files, options: { ...(prog.oracleOptions ?? prog.options), skipLibCheck: true, outDir: 'out' } }
      const pB = { files: prog.files, options: { ...prog.options, skipLibCheck: true, outDir: 'out' } }
      writeProject(dirA, pA)
      writeProject(dirB, pB)
      writeProject(dirC, pB)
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
