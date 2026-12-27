import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'

const tsb = resolve('tsb')
const libs = resolve('.cache/tsb-lib')
const realworldRoot = resolve('.cache/realworld')
const requireRealworld = process.argv.includes('--realworld')

function makeTemp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFiles(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const full = join(root, name)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  }
}

function snapshotTree(root) {
  const out = []
  function walk(dir, rel) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = rel ? `${rel}/${entry.name}` : entry.name
      out.push(`${entry.isDirectory() ? 'D' : entry.isSymbolicLink() ? 'L' : 'F'}:${p}`)
      if (entry.isDirectory()) walk(join(dir, entry.name), p)
    }
  }
  walk(root, '')
  return out
}

function listAllFiles(dir) {
  const out = []
  if (!existsSync(dir)) return out
  function walk(d) {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name)
      if (entry.isDirectory()) walk(full)
      else out.push(full)
    }
  }
  walk(dir)
  return out
}

function runTsb(args, cwd, cacheDir, expectedStatus = 0, extraEnv = {}) {
  const env = { ...process.env, TSB_LIB_DIR: libs, TSB_CACHE_DIR: cacheDir, ...extraEnv }
  const t0 = performance.now()
  const r = spawnSync(tsb, args, { cwd, env, encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024 })
  const ms = performance.now() - t0
  assert.ifError(r.error)
  if (expectedStatus !== null) {
    assert.equal(r.status, expectedStatus, `tsb ${args.join(' ')} status=${r.status}\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`)
  }
  return { ...r, ms }
}

function parsePkgIndexStats(text) {
  const m = text.match(/Package index:\s+skipped\s+(\d+)\/(\d+)\s+\.d\.ts files\s+\((\d+)%\s+bytes skipped,\s+(\d+)\/(\d+)\s+bytes\)/)
  if (!m) return null
  return {
    skippedFiles: Number(m[1]),
    totalFiles: Number(m[2]),
    pctBytes: Number(m[3]),
    skippedBytes: Number(m[4]),
    totalBytes: Number(m[5]),
  }
}

function assertParity(args, cwd, cacheDir, extraEnv = {}) {
  const off = runTsb([...args, '--noCache'], cwd, cacheDir, null, { TSB_NO_PKG_INDEX: '1', ...extraEnv })
  const on = runTsb(args, cwd, cacheDir, null, extraEnv)
  assert.equal(on.status, off.status, `exit status mismatch: on=${on.status} off=${off.status}\non stderr:\n${on.stderr}\noff stderr:\n${off.stderr}`)
  assert.equal(on.stdout, off.stdout, `stdout mismatch for ${args.join(' ')}`)
  assert.equal(on.stderr, off.stderr, `stderr mismatch for ${args.join(' ')}`)
  return { on, off }
}

test('1. deep-barrel package skips >90% of .d.ts bytes with zero writes in node_modules and exact parity', t => {
  const proj = makeTemp(t, 'tsb-pkg-barrel-')
  const cacheDir = makeTemp(t, 'tsb-pkg-cache-')
  const files = {
    'package.json': { type: 'module' },
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        lib: ['es2022'], skipLibCheck: true, strict: true,
      },
      include: ['src'],
    },
    'node_modules/big-barrel/package.json': {
      name: 'big-barrel', type: 'module', types: './index.d.ts',
    },
    'src/app.ts': [
      "import { fn_0, Type_1 } from 'big-barrel';",
      'export const a: number = fn_0(42);',
      'export const b: Type_1 = { id: 1, tag: "ok" };',
      'export const bad: string = fn_0(1);',
    ].join('\n') + '\n',
  }
  const barrelLines = []
  for (let i = 0; i < 60; i++) {
    barrelLines.push(`export * from './mod_${i}.js';`)
    const pad = Array.from({ length: 12 }, (_, j) => `export interface Extra_${i}_${j} { a: string; b: number; c: boolean; d: ReadonlyArray<string>; }`).join('\n')
    files[`node_modules/big-barrel/mod_${i}.d.ts`] = [
      `export interface Type_${i} { id: number; tag: string; }`,
      `export declare function fn_${i}(x: number): number;`,
      pad,
    ].join('\n') + '\n'
  }
  files['node_modules/big-barrel/index.d.ts'] = barrelLines.join('\n') + '\n'
  writeFiles(proj, files)

  const nmBefore = snapshotTree(join(proj, 'node_modules'))
  const { on } = assertParity(['-p', '.', '--noEmit'], proj, cacheDir)
  assert.equal(on.status, 2)
  assert.match(on.stderr, /TS2322/)
  assert.deepEqual(snapshotTree(join(proj, 'node_modules')), nmBefore, 'must never write inside node_modules')

  const diag = runTsb(['-p', '.', '--noEmit', '--extendedDiagnostics', '--noCache'], proj, cacheDir, 2)
  const stats = parsePkgIndexStats(diag.stdout + diag.stderr)
  assert.ok(stats, `missing Package index stats line:\n${diag.stdout}\n${diag.stderr}`)
  assert.ok(stats.pctBytes >= 90, `expected >= 90% bytes skipped, got ${stats.pctBytes}%`)
  assert.ok(stats.skippedFiles >= 55, `expected >= 55 skipped files, got ${stats.skippedFiles}/${stats.totalFiles}`)

  // Verify `.tsb-index` written under `<cacheDir>/pkg-index/v1/` with `CACHEDIR.TAG`.
  const tag = readFileSync(join(cacheDir, 'CACHEDIR.TAG'), 'utf8')
  assert.ok(tag.startsWith('Signature: 8a477f597d28d172789f06886806bc55\n'))
  const pkgFiles = listAllFiles(join(cacheDir, 'pkg-index', 'v1')).filter(p => p.endsWith('.tsb-index'))
  assert.ok(pkgFiles.length >= 1, 'expected at least one .tsb-index cache file')
})

test('2. barrel cycles, export * as, export =, UMD namespace, and synthetic default over export *', t => {
  const proj = makeTemp(t, 'tsb-pkg-exports-')
  const cacheDir = makeTemp(t, 'tsb-pkg-cache-')
  writeFiles(proj, {
    'package.json': { type: 'module' },
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        lib: ['es2022'], skipLibCheck: true, strict: true, allowSyntheticDefaultImports: true,
      },
      include: ['src'],
    },
    'node_modules/cyc/package.json': { name: 'cyc', types: './index.d.ts' },
    'node_modules/cyc/index.d.ts': "export * from './a.js';\nexport * as sub from './sub.js';\n",
    'node_modules/cyc/a.d.ts': "export * from './b.js';\nexport declare function fromA(): number;\n",
    'node_modules/cyc/b.d.ts': "export * from './a.js';\nexport declare function fromB(): string;\n",
    'node_modules/cyc/sub.d.ts': 'export declare const flag: boolean;\n',
    'node_modules/cjs-eq/package.json': { name: 'cjs-eq', types: './index.d.ts' },
    'node_modules/cjs-eq/index.d.ts': 'declare function eqFn(x: number): string;\ndeclare namespace eqFn { export interface Opts { n: number } }\nexport = eqFn;\n',
    'node_modules/umd-pkg/package.json': { name: 'umd-pkg', types: './index.d.ts' },
    'node_modules/umd-pkg/index.d.ts': 'export declare function umdRun(x: string): number;\nexport as namespace UmdGlobal;\n',
    'src/main.ts': [
      "import { fromA, fromB, sub } from 'cyc';",
      "import eqFn from 'cjs-eq';",
      "import type { Opts } from 'cjs-eq';",
      "import { umdRun } from 'umd-pkg';",
      'export const x: number = fromA();',
      'export const y: string = fromB();',
      'export const z: boolean = sub.flag;',
      'export const e: string = eqFn(3);',
      'export const o: Opts = { n: 1 };',
      'export const u: number = umdRun("hi");',
    ].join('\n') + '\n',
  })
  const { on } = assertParity(['-p', '.', '--noEmit'], proj, cacheDir)
  assert.equal(on.status, 0)
})

test('3. mandatory augmentations, wildcards, reference directives, side-effect imports, and nested global', t => {
  const proj = makeTemp(t, 'tsb-pkg-aug-')
  const cacheDir = makeTemp(t, 'tsb-pkg-cache-')
  writeFiles(proj, {
    'package.json': { type: 'module' },
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        lib: ['es2022'], skipLibCheck: true, strict: true,
      },
      include: ['src'],
    },
    'node_modules/base-pkg/package.json': { name: 'base-pkg', types: './index.d.ts' },
    'node_modules/base-pkg/index.d.ts': 'export interface Registry { core: number }\n',
    'node_modules/plugin-pkg/package.json': { name: 'plugin-pkg', types: './index.d.ts' },
    'node_modules/plugin-pkg/index.d.ts': [
      '/// <reference path="./wild.d.ts" />',
      "import './aug.js';",
      "import './side.js';",
      'export declare function initPlugin(): void;',
    ].join('\n') + '\n',
    'node_modules/plugin-pkg/aug.d.ts': [
      "import 'base-pkg';",
      "declare module 'base-pkg' { interface Registry { pluginAdded: string } }",
      'declare global { var MY_GLOBAL_TOKEN: number; }',
    ].join('\n') + '\n',
    'node_modules/plugin-pkg/wild.d.ts': "declare module '*.svg' { const src: string; export default src; }\n",
    'node_modules/plugin-pkg/side.d.ts': 'declare var SIDE_EFFECT_VAR: boolean;\n',
    'node_modules/ambient-pkg/package.json': { name: 'ambient-pkg', types: './index.d.ts' },
    'node_modules/ambient-pkg/index.d.ts': [
      'declare module "amb:mod" {',
      '  export function usedAmb(): number;',
      '  export function unusedAmb(): void;',
      '  global { var NESTED_AMB_GLOBAL: string; }',
      '}',
    ].join('\n') + '\n',
    'src/app.ts': [
      "import type { Registry } from 'base-pkg';",
      "import { initPlugin } from 'plugin-pkg';",
      "import icon from './logo.svg';",
      "import { usedAmb } from 'amb:mod';",
      "import 'ambient-pkg';",
      'initPlugin();',
      'export const r: Registry = { core: 1, pluginAdded: "yes" };',
      'export const g: number = MY_GLOBAL_TOKEN;',
      'export const s: boolean = SIDE_EFFECT_VAR;',
      'export const i: string = icon;',
      'export const a: number = usedAmb();',
      'export const n: string = NESTED_AMB_GLOBAL;',
    ].join('\n') + '\n',
  })
  const { on } = assertParity(['-p', '.', '--noEmit'], proj, cacheDir)
  assert.equal(on.status, 0)
})

test('4. --noCache, TSB_NO_CACHE=1, TSB_NO_PKG_INDEX=1, corrupt index recovery, node_modules invalidation, and 2.2a warm interop', t => {
  const proj = makeTemp(t, 'tsb-pkg-cache-interop-')
  const cacheOpt1 = makeTemp(t, 'tsb-pkg-opt1-')
  const cacheOpt2 = makeTemp(t, 'tsb-pkg-opt2-')
  const cacheMain = makeTemp(t, 'tsb-pkg-main-')
  writeFiles(proj, {
    'package.json': { type: 'module' },
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        lib: ['es2022'], skipLibCheck: true, strict: true,
      },
      include: ['src'],
    },
    'node_modules/tiny/package.json': { name: 'tiny', types: './index.d.ts' },
    'node_modules/tiny/index.d.ts': 'export declare function val(): number;\nexport declare function dead(): string;\n',
    'src/index.ts': "import { val } from 'tiny';\nexport const x: number = val();\n",
  })

  // --noCache and TSB_NO_CACHE=1 must write nothing to TSB_CACHE_DIR.
  runTsb(['-p', '.', '--noEmit', '--noCache'], proj, cacheOpt1, 0)
  assert.equal(listAllFiles(cacheOpt1).length, 0, '--noCache must write nothing to cacheDir')

  runTsb(['-p', '.', '--noEmit'], proj, cacheOpt2, 0, { TSB_NO_CACHE: '1' })
  assert.equal(listAllFiles(cacheOpt2).length, 0, 'TSB_NO_CACHE=1 must write nothing to cacheDir')

  // TSB_NO_PKG_INDEX=1 disables package indexing completely.
  const disabled = runTsb(['-p', '.', '--noEmit', '--extendedDiagnostics', '--noCache'], proj, cacheMain, 0, { TSB_NO_PKG_INDEX: '1' })
  assert.equal(parsePkgIndexStats(disabled.stdout + disabled.stderr), null)

  // Disabled when skipLibCheck: false, --listFiles, --explainFiles, --traceResolution.
  for (const flag of [['--skipLibCheck=false'], ['--listFiles'], ['--explainFiles'], ['--traceResolution']]) {
    const r = runTsb(['-p', '.', '--noEmit', '--extendedDiagnostics', '--noCache', ...flag], proj, cacheMain, 0)
    assert.equal(parsePkgIndexStats(r.stdout + r.stderr), null, `expected pkg index disabled for ${flag.join(' ')}`)
  }

  // Cold run populates both pkg-index and 2.2a check cache; warm run hits 2.2a cleanly.
  runTsb(['-p', '.', '--noEmit'], proj, cacheMain, 0)
  const pkgIndexes = listAllFiles(join(cacheMain, 'pkg-index', 'v1')).filter(p => p.endsWith('.tsb-index'))
  assert.equal(pkgIndexes.length, 1)
  const checkManifests = listAllFiles(join(cacheMain, 'm'))
  assert.equal(checkManifests.length, 1, 'FsObserver must ignore pkg-index reads so 2.2a caches cleanly')
  const warm = runTsb(['-p', '.', '--noEmit'], proj, cacheMain, 0)
  assert.equal(warm.stdout, '')
  assert.equal(warm.stderr, '')

  // Corrupt `.tsb-index` file must fail closed and rebuild cleanly on a fresh check.
  writeFileSync(pkgIndexes[0], Buffer.from('TSBP\x02corrupted-garbage-payload'))
  const recovered = runTsb(['-p', '.', '--noEmit', '--noCache'], proj, cacheMain, 0)
  assert.equal(recovered.status, 0)

  // Editing a `node_modules` `.d.ts` file must invalidate BOTH 2.2a check cache and pkg-index!
  writeFileSync(join(proj, 'node_modules/tiny/index.d.ts'), 'export declare function val(): string;\nexport declare function dead(): string;\n')
  const afterEdit = runTsb(['-p', '.', '--noEmit'], proj, cacheMain, 2)
  assert.match(afterEdit.stderr, /TS2322/)
})

test('5. regression suite: var generics, shorthand ASI, contextual keywords, typeof import, side-effect TS2882, lib->global augmentation, fallback_files', t => {
  const proj = makeTemp(t, 'tsb-pkg-regressions-')
  const cacheDir = makeTemp(t, 'tsb-pkg-regressions-cache-')
  writeFiles(proj, {
    'package.json': { type: 'module' },
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022',
        module: 'esnext',
        moduleResolution: 'bundler',
        lib: ['es2022', 'dom'],
        types: ['winext'],
        skipLibCheck: true,
        strict: true,
        noUncheckedSideEffectImports: true,
        allowJs: true,
      },
      include: ['src'],
    },
    // Bug #1: generic commas & arrow function inside var decl.
    'node_modules/var-gen/package.json': { name: 'var-gen', types: './index.d.ts' },
    'node_modules/var-gen/index.d.ts': [
      'interface MyVal { ok: boolean }',
      'export declare const reg: Map<string, MyVal>;',
      'export declare const mk: (k: string) => Map<string, MyVal>;',
    ].join('\n') + '\n',
    // Bug #2: shorthand `declare module "foo"` terminated by ASI before `declare global`.
    'node_modules/short-asi/package.json': { name: 'short-asi', types: './index.d.ts' },
    'node_modules/short-asi/index.d.ts': [
      'declare module "untyped-asi-mod"',
      'declare global { var AFTER_SHORTHAND_ASI: number; }',
    ].join('\n') + '\n',
    // Bug #3: contextual keywords used as type names.
    'node_modules/ctx-kw/package.json': { name: 'ctx-kw', types: './index.d.ts' },
    'node_modules/ctx-kw/index.d.ts': [
      'interface override { a: number }',
      'interface out { b: string }',
      'interface is { c: boolean }',
      'interface accessor { d: number }',
      'export interface CtxBundle { o: override; t: out; i: is; a: accessor; }',
    ].join('\n') + '\n',
    // Bug #4: self-keyed `typeof import("./helper.js")` inside interface.
    'node_modules/self-keyed/package.json': { name: 'self-keyed', types: './index.d.ts' },
    'node_modules/self-keyed/index.d.ts': 'export interface ModRegistry { "./helper.js": typeof import("./helper.js"); }\n',
    'node_modules/self-keyed/helper.d.ts': 'export declare const helperValue: number;\n',
    // Bug #5: side-effect import with --noUncheckedSideEffectImports (must not emit false TS2882).
    'node_modules/polyfill/package.json': { name: 'polyfill', types: './index.d.ts' },
    'node_modules/polyfill/index.d.ts': 'export declare const unusedPolyfillSymbol: number;\n',
    // Bug #6: script .d.ts augmenting Window reached via lib.dom.d.ts `window` -> `Window`.
    'node_modules/@types/winext/package.json': { name: '@types/winext', types: './index.d.ts' },
    'node_modules/@types/winext/index.d.ts': 'interface Window { __myPluginFlag: boolean; }\n',
    // Bug #8: node_modules .d.ts referencing a non-.d.ts fallback file whose own imports must resolve.
    'node_modules/fb-leaf/package.json': { name: 'fb-leaf', types: './index.d.ts' },
    'node_modules/fb-leaf/index.d.ts': 'export declare function leafNum(): number;\n',
    'node_modules/fb-entry/package.json': { name: 'fb-entry', types: './index.d.ts' },
    'node_modules/fb-entry/index.d.ts': "export { computeFallback } from './runtime.js';\n",
    'node_modules/fb-entry/runtime.js': "import { leafNum } from 'fb-leaf';\nexport function computeFallback() { return leafNum() + 1; }\n",
    'src/app.ts': [
      "import { reg, mk } from 'var-gen';",
      "import 'short-asi';",
      "import type { CtxBundle } from 'ctx-kw';",
      "import type { ModRegistry } from 'self-keyed';",
      "import 'polyfill';",
      "import { computeFallback } from 'fb-entry';",
      'export const v1: boolean | undefined = reg.get("k")?.ok;',
      'export const v2: boolean | undefined = mk("k").get("k")?.ok;',
      'export const v3: number = AFTER_SHORTHAND_ASI;',
      'export const v4: CtxBundle = { o: { a: 1 }, t: { b: "x" }, i: { c: true }, a: { d: 2 } };',
      'export type HelperVal = ModRegistry["./helper.js"]["helperValue"];',
      'export const v5: HelperVal = 42;',
      'export const v6: boolean = window.__myPluginFlag;',
      'export const v7: number = computeFallback();',
    ].join('\n') + '\n',
  })

  const { on } = assertParity(['-p', '.', '--noEmit'], proj, cacheDir)
  assert.equal(on.status, 0)
})

const realworldCases = [
  { name: 'hono', dir: 'hono', args: ['-p', 'tsconfig.build.json', '--noEmit'], minSkipPct: 15 },
  { name: 'vite (default skipLibCheck=false)', dir: 'vite', args: ['-p', 'packages/vite/tsconfig.json', '--noEmit'], minSkipPct: 0 },
  { name: 'vite (--skipLibCheck)', dir: 'vite', args: ['-p', 'packages/vite/tsconfig.json', '--noEmit', '--skipLibCheck'], minSkipPct: 15 },
  { name: 'zustand', dir: 'zustand', args: ['-p', 'tsconfig.json', '--noEmit'], minSkipPct: 15 },
  { name: 'date-fns-core', dir: 'date-fns', args: ['-p', 'pkgs/core/tsconfig.dist.json', '--noEmit'], minSkipPct: 15 },
  { name: 'zod', dir: 'zod', args: ['-p', 'packages/zod/tsconfig.build.json', '--noEmit', '--rootDir', 'packages/zod'], minSkipPct: 0 },
  { name: 'tanstack-query-core', dir: 'tanstack-query', args: ['-p', 'packages/query-core/tsconfig.json', '--noEmit'], minSkipPct: 10 },
]

for (const rc of realworldCases) {
  const repoDir = join(realworldRoot, rc.dir)
  const present = existsSync(repoDir)
  test(`realworld: ${rc.name}`, { skip: !present && !requireRealworld }, t => {
    assert.ok(present, `missing .cache/realworld/${rc.dir}`)
    const cacheDir = makeTemp(t, `tsb-pkg-rw-${rc.dir}-`)
    const { on } = assertParity([...rc.args, '--noCache'], repoDir, cacheDir)
    assert.equal(on.status === 0 || on.status === 2, true)
    if (rc.minSkipPct > 0) {
      const diag = runTsb([...rc.args, '--extendedDiagnostics', '--noCache'], repoDir, cacheDir, on.status)
      const stats = parsePkgIndexStats(diag.stdout + diag.stderr)
      assert.ok(stats, `expected Package index stats for ${rc.name}`)
      assert.ok(stats.pctBytes >= rc.minSkipPct, `${rc.name}: expected >= ${rc.minSkipPct}% bytes skipped, got ${stats.pctBytes}%`)
    }
  })
}
