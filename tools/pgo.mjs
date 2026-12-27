#!/usr/bin/env node
// Build a profile-guided optimized (PGO) native `tsb` binary.
//
// Usage:
//   node tools/pgo.mjs [--out tsb] [--lto thin|full] [--opt s]
//                      [--strip-blame|--no-strip-blame]
//                      [--profile path/to/tsb.profdata] [--use path/to/tsb.profdata]
//                      [--source-dir path/to/source] [--lib-dir path/to/tsb-lib]
//
// The default training suite is 100% self-contained and offline: it synthesizes
// representative TypeScript/TSX/generic/emit/solution workloads distinct from
// bench/build.mjs and tests/realworld-repos.json so PGO works reproducibly in
// local builds and CI without overfitting to benchmark suites.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'

function parseArgs(argv) {
  const opts = {
    out: resolve('tsb'),
    lto: 'full',
    opt: 's',
    stripBlame: true,
    profile: null,
    use: null,
    sourceDir: process.cwd(),
    libDir: resolve('.cache/tsb-lib'),
    keepTemp: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--out' || arg === '-o') opts.out = resolve(argv[++i])
    else if (arg === '--lto') opts.lto = argv[++i]
    else if (arg === '--opt') opts.opt = argv[++i]
    else if (arg === '--strip-blame') opts.stripBlame = true
    else if (arg === '--no-strip-blame') opts.stripBlame = false
    else if (arg === '--profile') opts.profile = resolve(argv[++i])
    else if (arg === '--use') opts.use = resolve(argv[++i])
    else if (arg === '--source-dir') opts.sourceDir = resolve(argv[++i])
    else if (arg === '--lib-dir') opts.libDir = resolve(argv[++i])
    else if (arg === '--keep-temp') opts.keepTemp = true
    else throw new Error(`Unknown option: ${arg}`)
  }
  assert.ok(['off', 'thin', 'full'].includes(opts.lto), `Invalid --lto: ${opts.lto}`)
  assert.ok(['0', '1', '2', '3', 's', 'z'].includes(opts.opt), `Invalid --opt: ${opts.opt}`)
  return opts
}

function findExecutable(name) {
  if (name.includes('/')) return existsSync(name) ? realpathSync(name) : null
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, name)
    if (existsSync(candidate)) return realpathSync(candidate)
  }
  return null
}

function findBlood() {
  const configured = process.env.BLOOD
  if (configured) {
    const found = findExecutable(configured)
    if (!found) throw new Error(`BLOOD executable not found: ${configured}`)
    return found
  }
  if (existsSync('.cache/blood')) return realpathSync('.cache/blood')
  const onPath = findExecutable('blood')
  if (onPath) return onPath
  throw new Error('blood compiler not found (set BLOOD or install into .cache/blood)')
}

function findLlvmProfdata() {
  if (process.env.LLVM_PROFDATA) {
    const found = findExecutable(process.env.LLVM_PROFDATA)
    if (found) return found
    throw new Error(`LLVM_PROFDATA not found: ${process.env.LLVM_PROFDATA}`)
  }
  const direct = findExecutable('llvm-profdata')
  if (direct) return direct
  if (process.platform === 'darwin') {
    const r = spawnSync('xcrun', ['--find', 'llvm-profdata'], { encoding: 'utf8' })
    if (r.status === 0 && r.stdout.trim() && existsSync(r.stdout.trim())) {
      return r.stdout.trim()
    }
  }
  const clang = findExecutable(process.env.BLOOD_CC || 'clang')
  if (clang) {
    const beside = join(dirname(clang), 'llvm-profdata')
    if (existsSync(beside)) return beside
  }
  for (const suffix of ['-21', '-20', '-19', '-18', '-17', '-16']) {
    const versioned = findExecutable('llvm-profdata' + suffix)
    if (versioned) return versioned
  }
  throw new Error('llvm-profdata not found (install Xcode Command Line Tools on macOS or llvm on Linux, or set LLVM_PROFDATA)')
}

function writeHelper(dir) {
  return (rel, content) => {
    const full = join(dir, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n')
  }
}

// ---------------------------------------------------------------------------
// Self-contained PGO training workloads
// ---------------------------------------------------------------------------

// Workload 1: Rich type-system stress (builders, recursive generics, mapped,
// conditional, template-literal, union/intersection reduction, overloads, CFA).
function createTypeSystemWorkload(dir) {
  const write = writeHelper(dir)
  write('package.json', { type: 'module' })
  write('tsconfig.json', {
    compilerOptions: {
      target: 'es2022',
      module: 'nodenext',
      moduleResolution: 'nodenext',
      lib: ['es2022'],
      strict: true,
      skipLibCheck: true,
      rootDir: 'src',
      outDir: 'dist',
      declaration: true,
      declarationMap: true,
      sourceMap: true,
    },
    include: ['src/**/*'],
  })

  write('src/schema.ts', `
export type Simplify<T> = { [K in keyof T]: T[K] } & {};
export type DeepReadonly<T> = T extends (...args: any[]) => any ? T
  : T extends readonly (infer U)[] ? readonly DeepReadonly<U>[]
  : T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T;
export type DeepPartial<T> = T extends (...args: any[]) => any ? T
  : T extends readonly (infer U)[] ? DeepPartial<U>[]
  : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> }
  : T;
export type PathKeys<T, Prefix extends string = ""> = T extends object
  ? {
      [K in keyof T & string]: T[K] extends Record<string, unknown>
        ? \`\${Prefix}\${K}\` | PathKeys<T[K], \`\${Prefix}\${K}.\`>
        : \`\${Prefix}\${K}\`;
    }[keyof T & string]
  : never;

export interface Schema<Out> {
  readonly _out: Out;
  parse(input: unknown): Out;
  safeParse(input: unknown): { ok: true; value: Out } | { ok: false; error: string };
  optional(): Schema<Out | undefined>;
  nullable(): Schema<Out | null>;
  array(): Schema<Out[]>;
}

export type Infer<S> = S extends Schema<infer O> ? O : never;
export type Shape = Record<string, Schema<any>>;
export type InferShape<S extends Shape> = Simplify<{ [K in keyof S]: Infer<S[K]> }>;

class BaseSchema<Out> implements Schema<Out> {
  declare readonly _out: Out;
  constructor(private readonly check: (v: unknown) => Out) {}
  parse(input: unknown): Out { return this.check(input); }
  safeParse(input: unknown): { ok: true; value: Out } | { ok: false; error: string } {
    try { return { ok: true as const, value: this.check(input) }; }
    catch (e) { return { ok: false as const, error: String(e) }; }
  }
  optional(): Schema<Out | undefined> {
    return new BaseSchema(v => v === undefined ? undefined : this.check(v));
  }
  nullable(): Schema<Out | null> {
    return new BaseSchema(v => v === null ? null : this.check(v));
  }
  array(): Schema<Out[]> {
    return new BaseSchema(v => Array.isArray(v) ? v.map(x => this.check(x)) : []);
  }
}

export function str(): Schema<string> { return new BaseSchema(v => typeof v === "string" ? v : ""); }
export function num(): Schema<number> { return new BaseSchema(v => typeof v === "number" ? v : 0); }
export function bool(): Schema<boolean> { return new BaseSchema(v => Boolean(v)); }
export function lit<const T extends string | number | boolean>(value: T): Schema<T> {
  return new BaseSchema(() => value);
}
export function obj<S extends Shape>(shape: S): Schema<InferShape<S>> {
  return new BaseSchema(v => {
    const out: Record<string, unknown> = {};
    const src = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
    for (const k of Object.keys(shape)) out[k] = shape[k].parse(src[k]);
    return out as InferShape<S>;
  });
}
export function union<A, B>(a: Schema<A>, b: Schema<B>): Schema<A | B> {
  return new BaseSchema(v => {
    const r = a.safeParse(v);
    return r.ok ? r.value : b.parse(v);
  });
}

export type RouteParam<Path extends string> =
  Path extends \`\${string}:\${infer Param}/\${infer Rest}\` ? Param | RouteParam<Rest & string>
  : Path extends \`\${string}:\${infer Param}\` ? Param
  : never;

export type RouteParams<Path extends string> = { [K in RouteParam<Path>]: string };

export class Router<Routes extends Record<string, unknown> = {}> {
  private readonly handlers = new Map<string, (params: any, body: any) => any>();
  get<const P extends string, Res>(
    path: P,
    handler: (params: RouteParams<P>) => Res,
  ): Router<Simplify<Routes & Record<\`GET \${P}\`, Res>>> {
    this.handlers.set(\`GET \${path}\`, handler);
    return this as unknown as Router<Simplify<Routes & Record<\`GET \${P}\`, Res>>>;
  }
  post<const P extends string, Out, Res>(
    path: P,
    body: Schema<Out>,
    handler: (params: RouteParams<P>, input: Out) => Res,
  ): Router<Simplify<Routes & Record<\`POST \${P}\`, { input: Out; output: Res }>>> {
    this.handlers.set(\`POST \${path}\`, (p, b) => handler(p, body.parse(b)));
    return this as unknown as Router<Simplify<Routes & Record<\`POST \${P}\`, { input: Out; output: Res }>>>;
  }
}
`)

  const moduleCount = 80
  let entry = `import { Router, type DeepPartial, type DeepReadonly, type PathKeys } from './schema.js';\n`
  for (let i = 0; i < moduleCount; i++) {
    write(`src/domain_${i}.ts`, `
import { obj, str, num, bool, lit, union, type Infer, type DeepReadonly, type DeepPartial } from './schema.js';

export enum Status_${i} { Pending = 0, Active = 1, Archived = 2 }

export const EventSchema_${i} = union(
  obj({ kind: lit("created_${i}"), id: num(), label: str(), active: bool() }),
  obj({ kind: lit("updated_${i}"), id: num(), delta: num().optional(), note: str().nullable() }),
);

export const RecordSchema_${i} = obj({
  id: num(),
  slug: str(),
  status: lit("ok_${i}"),
  tags: str().array(),
  meta: obj({ version: num(), score: num(), flags: bool() }),
  event: EventSchema_${i},
});

export type RecordModel_${i} = Infer<typeof RecordSchema_${i}>;
export type ReadonlyModel_${i} = DeepReadonly<RecordModel_${i}>;
export type PatchModel_${i} = DeepPartial<RecordModel_${i}>;

export function describe_${i}(item: RecordModel_${i}): string;
export function describe_${i}(item: RecordModel_${i}, verbose: boolean): { summary: string; score: number };
export function describe_${i}(item: RecordModel_${i}, verbose?: boolean): string | { summary: string; score: number } {
  const ev = item.event;
  const detail = ev.kind === "created_${i}"
    ? \`\${ev.label}:\${ev.active}\`
    : \`\${ev.delta ?? 0}:\${ev.note ?? "none"}\`;
  const summary = \`\${item.slug}#\${item.id}[\${detail}]\`;
  if (verbose) return { summary, score: item.meta.score + item.tags.length };
  return summary;
}

export async function processBatch_${i}(items: readonly RecordModel_${i}[]): Promise<number> {
  let acc = 0;
  for (const item of items) {
    const res = describe_${i}(item, true);
    if (typeof res.score === "number" && item.meta.flags) {
      acc += res.score + Status_${i}.Active;
    }
  }
  return acc;
}
`)
    entry += `import { RecordSchema_${i}, describe_${i}, processBatch_${i}, type RecordModel_${i} } from './domain_${i}.js';\n`
  }

  entry += `export const router = new Router()\n`
  for (let i = 0; i < 24; i++) {
    entry += `  .get("/items_${i}/:tenant/:id", (p) => ({ tenant: p.tenant, id: p.id, idx: ${i} }))\n`
    entry += `  .post("/items_${i}/:id", RecordSchema_${i}, (p, body) => ({ id: p.id, text: describe_${i}(body), batch: processBatch_${i}([body]) }))\n`
  }
  entry += `;\n`
  entry += `export type SampleModel = RecordModel_0;\n`
  entry += `export type SampleKeys = PathKeys<SampleModel>;\n`
  entry += `export type SampleRO = DeepReadonly<SampleModel>;\n`
  entry += `export type SamplePatch = DeepPartial<SampleModel>;\n`
  write('src/index.ts', entry)
}

// Workload 2: TSX + DOM + classes + namespaces + CJS/ES2015 downlevel + incremental
function createAppAndJsxWorkload(dir) {
  const write = writeHelper(dir)
  write('package.json', { type: 'module' })
  write('node_modules/ui-jsx/package.json', {
    name: 'ui-jsx',
    type: 'module',
    exports: {
      '.': { types: './index.d.ts', import: './index.js' },
      './jsx-runtime': { types: './jsx-runtime.d.ts', import: './jsx-runtime.js' },
    },
  })
  write('node_modules/ui-jsx/index.d.ts', `
export interface VNode { tag: string; props: Record<string, unknown>; children: unknown[]; }
export type Component<P = {}> = (props: P) => VNode;
`)
  write('node_modules/ui-jsx/jsx-runtime.d.ts', `
import type { VNode } from './index.js';
export declare namespace JSX {
  type Element = VNode;
  interface ElementChildrenAttribute { children: {}; }
  interface IntrinsicElements {
    div: { id?: string; className?: string; children?: unknown };
    span: { title?: string; children?: unknown };
    button: { disabled?: boolean; onClick?: () => void; children?: unknown };
    ul: { children?: unknown };
    li: { key?: string | number; children?: unknown };
  }
}
export declare function jsx(type: unknown, props: Record<string, unknown>, key?: string | number): VNode;
export declare function jsxs(type: unknown, props: Record<string, unknown>, key?: string | number): VNode;
`)
  write('tsconfig.json', {
    compilerOptions: {
      target: 'es2022',
      module: 'esnext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
      jsxImportSource: 'ui-jsx',
      lib: ['es2022', 'dom'],
      strict: true,
      skipLibCheck: true,
      incremental: true,
      rootDir: 'src',
      outDir: 'dist',
      sourceMap: true,
      declaration: true,
    },
    include: ['src/**/*'],
  })

  write('src/store.ts', `
export namespace Store {
  export interface Entry<T> { key: string; value: T; version: number; }
  export class Registry<T> {
    private readonly items = new Map<string, Entry<T>>();
    set(key: string, value: T): Entry<T> {
      const prev = this.items.get(key);
      const next: Entry<T> = { key, value, version: (prev?.version ?? 0) + 1 };
      this.items.set(key, next);
      return next;
    }
    get(key: string): T | undefined { return this.items.get(key)?.value; }
    *values(): Generator<Entry<T>, void, unknown> {
      for (const entry of this.items.values()) yield entry;
    }
  }
}
`)

  let app = `import { Store } from './store.js';\n`
  let render = ''
  for (let i = 0; i < 64; i++) {
    write(`src/Widget${i}.tsx`, `
import type { VNode } from 'ui-jsx';
export interface Widget${i}Props {
  title: string;
  count: number;
  items: readonly string[];
  active?: boolean;
}
export function Widget${i}({ title, count, items, active = false }: Widget${i}Props): VNode {
  return (
    <div id="w-${i}" className={active ? "active" : "idle"}>
      <span title={title}>{title}: {count}</span>
      <ul>
        {items.map((item, idx) => <li key={idx}>{item}</li>)}
      </ul>
    </div>
  );
}
`)
    app += `import { Widget${i} } from './Widget${i}.js';\n`
    render += `  <Widget${i} title={"w${i}"} count={${i}} items={["a", "b"]} active={${i % 2 === 0}} />,\n`
  }
  app += `
const reg = new Store.Registry<number>();
export function renderAll() {
  reg.set("boot", 1);
  return [\n${render}  ];
}
`
  write('src/App.tsx', app)
}

// Workload 3: Multi-package `-b` solution build (4-package DAG)
function createSolutionWorkload(dir) {
  const write = writeHelper(dir)
  const pkgs = ['core', 'util', 'data', 'app']
  write('tsconfig.json', {
    files: [],
    references: pkgs.map(p => ({ path: `./packages/${p}` })),
  })
  for (let idx = 0; idx < pkgs.length; idx++) {
    const name = pkgs[idx]
    const refs = idx > 0 ? [{ path: `../${pkgs[idx - 1]}` }] : []
    write(`packages/${name}/tsconfig.json`, {
      compilerOptions: {
        composite: true,
        target: 'es2022',
        module: 'esnext',
        moduleResolution: 'bundler',
        lib: ['es2022'],
        strict: true,
        skipLibCheck: true,
        rootDir: 'src',
        outDir: 'dist',
        declaration: true,
        declarationMap: true,
        sourceMap: true,
      },
      references: refs,
      include: ['src/**/*'],
    })
    let src = idx > 0 ? `import { compute_${pkgs[idx - 1]} } from '../../${pkgs[idx - 1]}/dist/index.js';\n` : ''
    for (let m = 0; m < 12; m++) {
      write(`packages/${name}/src/m${m}.ts`, `
export interface Item_${name}_${m} { id: number; name: string; weight: number; }
export function calc_${name}_${m}(items: readonly Item_${name}_${m}[]): number {
  let sum = 0;
  for (const it of items) sum += it.id * it.weight + it.name.length;
  return sum;
}
`)
      src += `import { calc_${name}_${m} } from './m${m}.js';\n`
    }
    src += `export function compute_${name}(n: number): number {\n`
    src += `  let total = ${idx > 0 ? `compute_${pkgs[idx - 1]}(n)` : 'n'};\n`
    for (let m = 0; m < 12; m++) {
      src += `  total += calc_${name}_${m}([{ id: n, name: "${name}_${m}", weight: ${m + 1} }]);\n`
    }
    src += `  return total;\n}\n`
    write(`packages/${name}/src/index.ts`, src)
  }
}

function runTrain(bin, args, cwd, env, label, rawDir, allowDiag = false) {
  const r = spawnSync(bin, args, {
    cwd,
    env: {
      ...env,
      LLVM_PROFILE_FILE: join(rawDir, `${label}-%p.profraw`),
    },
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
  })
  assert.ifError(r.error)
  if (allowDiag) {
    assert.ok(r.status === 0 || r.status === 2 || r.status === 3, `Training step ${label} crashed (status=${r.status}):\n${r.stderr}`)
  } else {
    assert.equal(r.status, 0, `Training step ${label} failed (status=${r.status}):\n${r.stdout}\n${r.stderr}`)
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const blood = findBlood()
  const baseBuildArgs = ['build', '--release', '--lto', opts.lto, '--opt', opts.opt]
  const finalBuildArgs = opts.stripBlame ? [...baseBuildArgs, '--strip-blame'] : baseBuildArgs

  if (opts.use) {
    assert.ok(existsSync(opts.use), `PGO profile not found: ${opts.use}`)
    mkdirSync(dirname(opts.out), { recursive: true })
    execFileSync(blood, [...finalBuildArgs, '--pgo', `use=${opts.use}`, '-o', opts.out], {
      cwd: opts.sourceDir,
      stdio: 'inherit',
    })
    console.log(`Built PGO binary using ${opts.use} -> ${opts.out}`)
    return
  }

  const profdata = findLlvmProfdata()
  const temp = mkdtempSync(join(tmpdir(), 'tsb-pgo-'))
  const rawDir = join(temp, 'raw')
  const trainDir = join(temp, 'train')
  const instBin = join(temp, 'tsb-inst')
  const mergedProfile = opts.profile || join(temp, 'tsb.profdata')
  mkdirSync(rawDir, { recursive: true })
  mkdirSync(trainDir, { recursive: true })

  try {
    console.log(`[pgo] 1/4 Building instrumented binary (${blood})...`)
    execFileSync(blood, [...baseBuildArgs, '--pgo', `generate=${rawDir}`, '-o', instBin], {
      cwd: opts.sourceDir,
      stdio: 'inherit',
    })

    const env = { ...process.env }
    if (existsSync(opts.libDir)) env.TSB_LIB_DIR = opts.libDir

    console.log('[pgo] 2/4 Running self-contained PGO training suite...')
    const wTypes = join(trainDir, 'types')
    const wApp = join(trainDir, 'app')
    const wSol = join(trainDir, 'solution')
    createTypeSystemWorkload(wTypes)
    createAppAndJsxWorkload(wApp)
    createSolutionWorkload(wSol)

    // Exercise type-heavy checking (both clean and diagnostic/builder paths), JS + .d.ts + source-map emit, CJS + ES2015 downlevel emit.
    runTrain(instBin, ['-p', '.', '--noEmit'], wTypes, env, 'types-check', rawDir, true)
    runTrain(instBin, ['-p', '.', '--noEmitOnError=false', '--declaration', 'false', '--declarationMap', 'false'], wTypes, env, 'types-emit-js', rawDir, true)
    runTrain(instBin, ['-p', '.', '--noEmitOnError=false', '--declaration', 'false', '--declarationMap', 'false', '--module', 'commonjs', '--target', 'es2015', '--outDir', 'dist-cjs'], wTypes, env, 'types-downlevel', rawDir, true)

    // Exercise JSX + DOM stdlib + incremental unchanged + single-file incremental edit.
    runTrain(instBin, ['-p', '.', '--noEmit'], wApp, env, 'app-check', rawDir)
    runTrain(instBin, ['-p', '.'], wApp, env, 'app-emit', rawDir)
    runTrain(instBin, ['-p', '.'], wApp, env, 'app-unchanged', rawDir)
    writeFileSync(
      join(wApp, 'src/Widget0.tsx'),
      `import type { VNode } from 'ui-jsx';\nexport interface Widget0Props { title: string; count: number; items: readonly string[]; active?: boolean; }\nexport function Widget0({ title, count, items, active = true }: Widget0Props): VNode { return <div id="w-0" className={active ? "on" : "off"}><span title={title}>{title}:{count + 1}</span><ul>{items.map((x, i) => <li key={i}>{x}</li>)}</ul></div>; }\n`,
    )
    runTrain(instBin, ['-p', '.'], wApp, env, 'app-edit', rawDir)

    // Exercise full-library checking (skipLibCheck=false) on a small file.
    const wFullLib = join(trainDir, 'fulllib')
    const wf = writeHelper(wFullLib)
    wf('tsconfig.json', {
      compilerOptions: { target: 'es2022', module: 'esnext', lib: ['es2022'], strict: true, skipLibCheck: false, noEmit: true },
      files: ['index.ts'],
    })
    wf('index.ts', 'export const xs: Map<string, Set<number>> = new Map<string, Set<number>>();\n')
    runTrain(instBin, ['-p', '.'], wFullLib, env, 'fulllib-check', rawDir)

    // Exercise -b multi-package DAG build (cold + incremental).
    runTrain(instBin, ['-b'], wSol, env, 'solution-cold', rawDir)
    runTrain(instBin, ['-b'], wSol, env, 'solution-unchanged', rawDir)

    // Exercise --index-lib if bundled DOM declarations are present.
    const domLib = join(opts.libDir, 'lib.dom.d.ts')
    if (existsSync(domLib)) {
      runTrain(instBin, ['--index-lib', domLib], trainDir, env, 'index-lib', rawDir)
    }

    const rawFiles = readdirSync(rawDir).filter(f => f.endsWith('.profraw')).map(f => join(rawDir, f))
    assert.ok(rawFiles.length > 0, `No .profraw files generated in ${rawDir}`)

    console.log(`[pgo] 3/4 Merging ${rawFiles.length} profile files (${profdata})...`)
    mkdirSync(dirname(mergedProfile), { recursive: true })
    execFileSync(profdata, ['merge', '-output=' + mergedProfile, ...rawFiles], { stdio: 'inherit' })

    console.log(`[pgo] 4/4 Building PGO-optimized binary -> ${opts.out}...`)
    mkdirSync(dirname(opts.out), { recursive: true })
    execFileSync(blood, [...finalBuildArgs, '--pgo', `use=${mergedProfile}`, '-o', opts.out], {
      cwd: opts.sourceDir,
      stdio: 'inherit',
    })
    console.log(`[pgo] Done: ${opts.out}`)
  } finally {
    if (!opts.keepTemp) rmSync(temp, { recursive: true, force: true })
  }
}

main()
