// Real-world ecosystem validation suite comparing tsb against tsgo (tsc 7.1.2)
// across monorepos, React/TSX libraries, dual ESM+CJS packages, type-heavy
// generic inference libraries, and a 1,024-file stress codebase.
import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const tsb = resolve('./tsb')
const tsc = resolve('.cache/oracle/node_modules/.bin/tsc')
const libDir = resolve('.cache/tsb-lib')
const opts = { timeout: 60000, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }

function makeDir(t, files = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'tsb-eco-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  function write(rel, content) {
    const full = join(cwd, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  }
  for (const [k, v] of Object.entries(files)) write(k, v)
  function run(cmd, args, expected = 0) {
    const env = { ...process.env, TSB_LIB_DIR: libDir }
    const r = spawnSync(cmd, args, { ...opts, cwd, env })
    assert.ifError(r.error)
    if (expected !== null) {
      assert.equal(r.status, expected, `${cmd} ${args.join(' ')} exited ${r.status}\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`)
    }
    return r
  }
  return { cwd, write, read: rel => readFileSync(join(cwd, rel), 'utf8'), run }
}

test('ecosystem: multi-package monorepo with project references, incremental edit, and runtime parity', t => {
  const files = {
    'package.json': { name: 'acme-monorepo', private: true, type: 'module' },
    'tsconfig.json': {
      files: [],
      references: [
        { path: './packages/core' },
        { path: './packages/utils' },
        { path: './packages/app' }
      ]
    },
    'packages/core/package.json': { name: '@acme/core', type: 'module', main: './dist/index.js', types: './dist/index.d.ts' },
    'packages/core/tsconfig.json': {
      compilerOptions: {
        composite: true, target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        rootDir: 'src', outDir: 'dist', declaration: true, declarationMap: true, sourceMap: true,
        strict: true, skipLibCheck: true, lib: ['es2022']
      },
      include: ['src/**/*.ts']
    },
    'packages/core/src/index.ts': [
      'export interface User { readonly id: number; name: string; role: "admin" | "member"; }',
      'export function createUser(id: number, name: string, role: "admin" | "member" = "member"): User {',
      '  return { id, name, role };',
      '}',
      'export const VERSION = "1.0.0";'
    ].join('\n'),
    'packages/utils/package.json': { name: '@acme/utils', type: 'module', main: './dist/index.js', types: './dist/index.d.ts' },
    'packages/utils/tsconfig.json': {
      compilerOptions: {
        composite: true, target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        rootDir: 'src', outDir: 'dist', declaration: true, sourceMap: true,
        strict: true, skipLibCheck: true, lib: ['es2022']
      },
      include: ['src/**/*.ts'],
      references: [{ path: '../core' }]
    },
    'packages/utils/src/index.ts': [
      'import { type User, createUser } from "@acme/core";',
      'export function formatUser(u: User): string { return `${u.id}:${u.name}[${u.role}]`; }',
      'export function defaultAdmin(): User { return createUser(1, "Ada", "admin"); }'
    ].join('\n'),
    'packages/app/package.json': { name: '@acme/app', type: 'module' },
    'packages/app/tsconfig.json': {
      compilerOptions: {
        composite: true, target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        rootDir: 'src', outDir: 'dist', declaration: true, sourceMap: true,
        strict: true, skipLibCheck: true, lib: ['es2022', 'dom']
      },
      include: ['src/**/*.ts'],
      references: [{ path: '../core' }, { path: '../utils' }]
    },
    'packages/app/src/index.ts': [
      'import { VERSION } from "@acme/core";',
      'import { defaultAdmin, formatUser } from "@acme/utils";',
      'console.log(`${VERSION}|${formatUser(defaultAdmin())}`);'
    ].join('\n')
  }

  const pTsb = makeDir(t, files)
  const pTsc = makeDir(t, files)
  for (const p of [pTsb, pTsc]) {
    mkdirSync(join(p.cwd, 'node_modules/@acme'), { recursive: true })
    symlinkSync(join(p.cwd, 'packages/core'), join(p.cwd, 'node_modules/@acme/core'))
    symlinkSync(join(p.cwd, 'packages/utils'), join(p.cwd, 'node_modules/@acme/utils'))
  }
  pTsb.run(tsb, ['-b', '.'], 0)
  pTsc.run(tsc, ['-b', '.'], 0)

  const outTsb = execFileSync(process.execPath, [join(pTsb.cwd, 'packages/app/dist/index.js')], opts)
  const outTsc = execFileSync(process.execPath, [join(pTsc.cwd, 'packages/app/dist/index.js')], opts)
  assert.equal(outTsb, '1.0.0|1:Ada[admin]\n')
  assert.equal(outTsb, outTsc)
  assert.ok(existsSync(join(pTsb.cwd, 'packages/core/dist/index.d.ts.map')))

  // Incremental edit to core updates app runtime output cleanly.
  pTsb.write('packages/core/src/index.ts', files['packages/core/src/index.ts'].replace('1.0.0', '2.0.0'))
  pTsb.run(tsb, ['-b', '.'], 0)
  const updated = execFileSync(process.execPath, [join(pTsb.cwd, 'packages/app/dist/index.js')], opts)
  assert.equal(updated, '2.0.0|1:Ada[admin]\n')
})

test('ecosystem: React/TSX component library + consumer type checking and Node execution', t => {
  const jsxRuntime = [
    'export const Fragment = Symbol.for("react.fragment");',
    'export function jsx(type, props, key) {',
    '  const out = { type, props: props ?? {}, key: key ?? null };',
    '  if (typeof type === "function") return type(out.props);',
    '  return out;',
    '}',
    'export const jsxs = jsx;'
  ].join('\n')
  const jsxRuntimeDts = [
    'export declare const Fragment: unique symbol;',
    'export declare function jsx(type: any, props: any, key?: any): any;',
    'export declare const jsxs: typeof jsx;',
    'export declare namespace JSX {',
    '  interface Element { type: any; props: any; key: any; }',
    '  interface IntrinsicAttributes { key?: string | number; }',
    '  interface IntrinsicElements { div: { id?: string; children?: any }; span: { children?: any }; }',
    '}'
  ].join('\n')
  const files = {
    'package.json': { name: 'ui-kit', type: 'module' },
    'node_modules/react/package.json': { name: 'react', type: 'module', exports: { './jsx-runtime': { types: './jsx-runtime.d.ts', default: './jsx-runtime.js' } } },
    'node_modules/react/jsx-runtime.js': jsxRuntime,
    'node_modules/react/jsx-runtime.d.ts': jsxRuntimeDts,
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'nodenext', moduleResolution: 'nodenext',
        jsx: 'react-jsx', rootDir: 'src', outDir: 'dist',
        declaration: true, declarationMap: true, strict: true, skipLibCheck: true, lib: ['es2022', 'dom']
      },
      include: ['src/**/*.tsx']
    },
    'src/components.tsx': [
      'export interface CardProps<T> { title: string; item: T; render: (v: T) => string; }',
      'export function Card<T>(props: CardProps<T>) {',
      '  return <div id={props.title}><span>{props.render(props.item)}</span></div>;',
      '}',
      'export function List(props: { items: number[] }) {',
      '  return <>{props.items.map(n => <Card key={n} title="n" item={n} render={x => `#${x}`} />)}</>;',
      '}'
    ].join('\n'),
    'src/app.tsx': [
      'import { Card, List } from "./components.js";',
      'const single = <Card<number> title="ok" item={42} render={n => String(n)} />;',
      'const list = <List items={[1, 2]} />;',
      'console.log(JSON.stringify({ single, list }));'
    ].join('\n')
  }

  const pTsb = makeDir(t, files)
  const pTsc = makeDir(t, files)
  pTsb.run(tsb, ['-p', '.'], 0)
  pTsc.run(tsc, ['-p', '.'], 0)

  const outTsb = execFileSync(process.execPath, [join(pTsb.cwd, 'dist/app.js')], opts)
  const outTsc = execFileSync(process.execPath, [join(pTsc.cwd, 'dist/app.js')], opts)
  assert.equal(outTsb, outTsc)

  // Consumer checking against emitted declarations rejects wrong prop type in both compilers.
  const consumer = {
    'package.json': { type: 'module' },
    'node_modules/react/package.json': files['node_modules/react/package.json'],
    'node_modules/react/jsx-runtime.js': jsxRuntime,
    'node_modules/react/jsx-runtime.d.ts': jsxRuntimeDts,
    'tsconfig.json': {
      compilerOptions: { target: 'es2022', module: 'nodenext', moduleResolution: 'nodenext', jsx: 'react-jsx', strict: true, skipLibCheck: true, noEmit: true, lib: ['es2022'] },
      files: ['consumer.tsx']
    },
    'components.d.ts': pTsb.read('dist/components.d.ts'),
    'consumer.tsx': 'import { Card } from "./components.js";\nexport const bad = <Card<number> title="x" item="wrong" render={n => String(n)} />;\n'
  }
  const cTsb = makeDir(t, consumer)
  const cTsc = makeDir(t, consumer)
  assert.match(cTsb.run(tsb, ['-p', '.'], 2).stderr, /TS2322/)
  assert.match(cTsc.run(tsc, ['-p', '.', '--pretty', 'false'], 2).stdout, /TS2322/)
})

test('ecosystem: dual ESM + CJS Node package with exports, imports, .mts/.cts, and execution parity', t => {
  const files = {
    'package.json': {
      name: 'dual-lib',
      type: 'module',
      imports: { '#math': './dist/math.mjs' },
      exports: {
        '.': { import: './dist/esm.mjs', require: './dist/cjs.cjs' }
      }
    },
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'nodenext', moduleResolution: 'nodenext',
        rootDir: 'src', outDir: 'dist', declaration: true, esModuleInterop: true,
        strict: true, skipLibCheck: true, lib: ['es2022']
      },
      include: ['src/**/*']
    },
    'src/math.mts': 'export function add(a: number, b: number): number { return a + b; }\n',
    'src/esm.mts': 'import { add } from "./math.mjs";\nexport const result = add(20, 22);\n',
    'src/cjs.cts': 'export function mul(a: number, b: number): number { return a * b; }\nexport default function sub(a: number, b: number): number { return a - b; }\n'
  }

  const pTsb = makeDir(t, files)
  const pTsc = makeDir(t, files)
  pTsb.run(tsb, ['-p', '.'], 0)
  pTsc.run(tsc, ['-p', '.'], 0)

  const checkScript = `
    import { result } from './dist/esm.mjs';
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    const cjs = require('./dist/cjs.cjs');
    console.log(result, cjs.mul(6, 7), cjs.default(50, 8));
  `
  const outTsb = execFileSync(process.execPath, ['--input-type=module', '-e', checkScript], { ...opts, cwd: pTsb.cwd })
  const outTsc = execFileSync(process.execPath, ['--input-type=module', '-e', checkScript], { ...opts, cwd: pTsc.cwd })
  assert.equal(outTsb, '42 42 42\n')
  assert.equal(outTsb, outTsc)
})

test('ecosystem: type-heavy generic schema/inference library (Zod/Drizzle style) parity vs tsgo', t => {
  const schemaSrc = [
    'export interface Schema<T> { readonly _output: T; parse(input: unknown): T; }',
    'export type Infer<S> = S extends Schema<infer T> ? T : never;',
    'export type DeepReadonly<T> = T extends (...args: any[]) => any ? T : T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;',
    'export type EventName<K extends string> = `on${Capitalize<K>}`;',
    'export type Handlers<T extends Record<string, any>> = { [K in keyof T & string as EventName<K>]: (v: T[K]) => void };',
    'export function literal<const T extends string | number>(value: T): Schema<T> {',
    '  return { _output: value, parse: () => value };',
    '}',
    'export function object<S extends Record<string, Schema<any>>>(shape: S): Schema<{ [K in keyof S]: Infer<S[K]> }> {',
    '  return { _output: undefined as any, parse: (x) => x as any };',
    '}',
    'export function withDefault<T>(value: T, fallback: NoInfer<T>): T { return value; }',
    'const userSchema = object({ kind: literal("user"), age: literal(42) });',
    'export type User = Infer<typeof userSchema>;',
    'export type ReadonlyUser = DeepReadonly<User>;',
    'export type UserHandlers = Handlers<{ kind: "user"; age: 42 }>;',
    'export const okDefault: "user" = withDefault("user" as const, "user");',
    'export const okHandler: UserHandlers = { onKind: (_v: "user") => {}, onAge: (_v: 42) => {} };'
  ].join('\n')

  const files = {
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        rootDir: 'src', outDir: 'dist', declaration: true, strict: true, skipLibCheck: true, lib: ['es2022']
      },
      include: ['src/*.ts']
    },
    'src/schema.ts': schemaSrc
  }

  const pTsb = makeDir(t, files)
  const pTsc = makeDir(t, files)
  pTsb.run(tsb, ['-p', '.'], 0)
  pTsc.run(tsc, ['-p', '.'], 0)

  // Verify negative type error matches tsgo.
  const badLine = '\nexport const bad: UserHandlers = { onKind: (_v: number) => {}, onAge: (_v: 42) => {} };\n'
  pTsb.write('src/schema.ts', schemaSrc + badLine)
  pTsc.write('src/schema.ts', schemaSrc + badLine)
  assert.match(pTsb.run(tsb, ['-p', '.'], 2).stderr, /TS2322/)
  assert.match(pTsc.run(tsc, ['-p', '.', '--pretty', 'false'], 2).stdout, /TS2322/)
})

test('ecosystem: 1,024-file TypeScript codebase clean + incremental build parity and speed vs tsgo', t => {
  const N = 1024
  const files = {
    'package.json': { name: 'stress-1024', type: 'module' },
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        rootDir: 'src', outDir: 'dist', incremental: true, strict: true, skipLibCheck: true, lib: ['es2022', 'dom']
      },
      include: ['src/**/*.ts']
    }
  }
  for (let i = 0; i < N; i++) {
    const dep = i > 0 ? Math.floor((i - 1) / 2) : -1
    const imp = dep >= 0 ? `import { compute_${dep}, type Model_${dep} } from "./m_${dep}.js";\n` : ''
    const call = dep >= 0 ? `compute_${dep}(x) + ${i % 7}` : `x + 1`
    const ext = dep >= 0 ? ` extends Model_${dep}` : ''
    files[`src/m_${i}.ts`] = [
      imp,
      `export interface Model_${i}${ext} { field_${i}: number; }`,
      `export function compute_${i}(x: number): number { return ${call}; }`
    ].join('\n')
  }
  files['src/entry.ts'] = `import { compute_${N - 1} } from "./m_${N - 1}.js";\nconsole.log(compute_${N - 1}(10));\n`

  const pTsb = makeDir(t, files)
  const pTsc = makeDir(t, files)

  const t0 = performance.now()
  pTsb.run(tsb, ['-p', '.'], 0)
  const tsbFreshMs = performance.now() - t0

  const t1 = performance.now()
  pTsc.run(tsc, ['-p', '.'], 0)
  const tscFreshMs = performance.now() - t1

  const outTsb = execFileSync(process.execPath, [join(pTsb.cwd, 'dist/entry.js')], opts)
  const outTsc = execFileSync(process.execPath, [join(pTsc.cwd, 'dist/entry.js')], opts)
  assert.equal(outTsb, outTsc)

  // Incremental leaf edit
  pTsb.write(`src/m_${N - 1}.ts`, files[`src/m_${N - 1}.ts`].replace('+ ' + ((N - 1) % 7), '+ 99'))
  const t2 = performance.now()
  pTsb.run(tsb, ['-p', '.'], 0)
  const tsbEditMs = performance.now() - t2
  const updatedOut = execFileSync(process.execPath, [join(pTsb.cwd, 'dist/entry.js')], opts)
  assert.notEqual(updatedOut, outTsb)
  assert.ok(tsbFreshMs < tscFreshMs * 1.5, `expected tsb (${tsbFreshMs.toFixed(1)}ms) to be competitive with tsgo (${tscFreshMs.toFixed(1)}ms) on 1,024 files`)
  console.log(`1,024-file project: tsb fresh=${tsbFreshMs.toFixed(1)}ms, tsgo fresh=${tscFreshMs.toFixed(1)}ms, tsb edit=${tsbEditMs.toFixed(1)}ms`)
})
