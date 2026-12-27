import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import test from 'node:test'
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const tsb = resolve('tsb')
const libs = resolve('.cache/tsb-lib')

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

function listCacheFiles(cacheDir) {
  const files = []
  for (const sub of ['id', 'm', 'r', 's']) {
    const dir = join(cacheDir, sub)
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      const st = statSync(full)
      if (st.isFile()) files.push({ sub, name, path: full, size: st.size, mtimeMs: st.mtimeMs })
    }
  }
  return files
}

function runTsb(args, cwd, cacheDir, expectedStatus = 0, extraEnv = {}) {
  const env = { ...process.env, TSB_LIB_DIR: libs, TSB_CACHE_DIR: cacheDir, ...extraEnv }
  const r = spawnSync(tsb, args, { cwd, env, encoding: 'utf8', timeout: 30000 })
  assert.ifError(r.error)
  if (expectedStatus !== null) {
    assert.equal(r.status, expectedStatus, `tsb ${args.join(' ')} status=${r.status}\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`)
  }
  return r
}

function sleepMs(ms) {
  const sab = new SharedArrayBuffer(4)
  Atomics.wait(new Int32Array(sab), 0, 0, ms)
}

function fixtureApp(dir, n) {
  writeFiles(dir, {
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        lib: ['es2015', 'dom'], skipLibCheck: true, strict: true, rootDir: 'src', outDir: 'dist',
      },
      files: ['src/main.ts'],
    },
    'package.json': { type: 'module' },
    'node_modules/scale/package.json': {
      name: 'scale', type: 'module',
      exports: { '.': { types: './index.d.ts', import: './index.js' } },
    },
    'node_modules/scale/index.d.ts': 'export declare function twice(value: number): number;\n',
    'node_modules/scale/index.js': 'export const twice = x => 2 * x;\n',
  })
  mkdirSync(join(dir, 'src'), { recursive: true })
  let imports = ''
  let body = 'let sum: number = 0;\n'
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
    writeFileSync(join(dir, `src/m${i}.ts`), text)
  }
  writeFileSync(join(dir, 'src/main.ts'), imports + body + 'console.log(Math.floor(sum));\n')
}

function fixtureLargeDag(dir, count = 2048, width = 16) {
  writeFiles(dir, {
    'package.json': { type: 'module' },
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        lib: ['es2022'], skipLibCheck: true, strict: true, rootDir: 'src', outDir: 'dist',
      },
      files: ['src/entry.ts'],
    },
  })
  mkdirSync(join(dir, 'src'), { recursive: true })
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
    } else {
      text += `export interface Data_${i} { id: number; value: number; tag: string; }\n`
      text += `export const val_${i}: number = ${i + 1};\n`
      text += `export function fn_${i}(x: number): number { return (val_${i} + x) % 1000003; }\n`
    }
    writeFileSync(join(dir, `src/mod_${i}.ts`), text)
  }
  const topStart = count - width
  let entry = ''
  let body = 'let total: number = 0;\n'
  for (let k = topStart; k < count; k++) {
    entry += `import { fn_${k} } from './mod_${k}.js';\n`
    body += `total = (total + fn_${k}(${k % 7})) % 1000003;\n`
  }
  writeFileSync(join(dir, 'src/entry.ts'), entry + body + 'export const result: number = total;\n')
}

test('1. zero writes inside project tree and valid CACHEDIR.TAG', t => {
  const proj = makeTemp(t, 'tsb-cache-clean-')
  const cacheDir = makeTemp(t, 'tsb-cache-root-')
  writeFiles(proj, {
    'tsconfig.json': { compilerOptions: { strict: true, lib: ['es2022'], skipLibCheck: true } },
    'src/index.ts': 'export const answer: number = 42;\n',
  })
  const before = snapshotTree(proj)
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  assert.deepEqual(snapshotTree(proj), before)

  const tag = readFileSync(join(cacheDir, 'CACHEDIR.TAG'), 'utf8')
  assert.ok(tag.startsWith('Signature: 8a477f597d28d172789f06886806bc55\n'))
  assert.ok(listCacheFiles(cacheDir).some(f => f.sub === 'm'))
  assert.ok(listCacheFiles(cacheDir).some(f => f.sub === 'r'))
  assert.ok(listCacheFiles(cacheDir).some(f => f.sub === 'id'))
})

test('2. unchanged hit exact byte parity across clean, error, formats, and NO_COLOR', t => {
  const proj = makeTemp(t, 'tsb-cache-parity-')
  const cacheDir = makeTemp(t, 'tsb-cache-root-')
  writeFiles(proj, {
    'tsconfig.json': { compilerOptions: { strict: true, lib: ['es2022'], skipLibCheck: true } },
    'src/dep.ts': 'export interface Box { value: number }\n',
    'src/index.ts': "import { Box } from './dep.js';\nexport const b: Box = { value: 'oops' };\n",
  })

  const modes = [
    { args: ['-p', '.', '--noEmit'], env: {} },
    { args: ['-p', '.', '--noEmit', '--pretty'], env: {} },
    { args: ['-p', '.', '--noEmit', '--pretty'], env: { NO_COLOR: '1' } },
    { args: ['-p', '.', '--noEmit', '--pretty=false'], env: {} },
    { args: ['-p', '.', '--noEmit', '--diagnosticsFormat', 'compact'], env: {} },
    { args: ['-p', '.', '--noEmit', '--diagnosticsFormat', 'json'], env: {} },
    { args: ['-p', '.', '--noEmit', '--diagnosticsFormat', 'sarif'], env: {} },
    { args: ['-p', '.', '--noEmit', '--format', 'pretty'], env: { NO_COLOR: '1' } },
  ]

  // Populate cache with default format, then verify EVERY display format hits the SAME manifest key with byte parity.
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  const manifestCountAfterCold = listCacheFiles(cacheDir).filter(f => f.sub === 'm').length
  assert.equal(manifestCountAfterCold, 1)

  for (const m of modes) {
    const cold = runTsb([...m.args, '--noCache'], proj, cacheDir, 2, m.env)
    const warm = runTsb(m.args, proj, cacheDir, 2, m.env)
    assert.equal(warm.stdout, cold.stdout, `stdout mismatch for ${m.args.join(' ')}`)
    assert.equal(warm.stderr, cold.stderr, `stderr mismatch for ${m.args.join(' ')}`)
  }
  // Display-only flags must not create extra manifest files.
  assert.equal(listCacheFiles(cacheDir).filter(f => f.sub === 'm').length, 1)

  // Clean project parity for json/sarif/default as well.
  writeFileSync(join(proj, 'src/index.ts'), "import { Box } from './dep.js';\nexport const b: Box = { value: 7 };\n")
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  for (const extra of [[], ['--diagnosticsFormat', 'json'], ['--diagnosticsFormat', 'sarif']]) {
    const cold = runTsb(['-p', '.', '--noEmit', '--noCache', ...extra], proj, cacheDir, 0)
    const warm = runTsb(['-p', '.', '--noEmit', ...extra], proj, cacheDir, 0)
    assert.equal(warm.stdout, cold.stdout)
    assert.equal(warm.stderr, cold.stderr)
  }
})

test('3. --noCache and TSB_NO_CACHE=1 opt-out write nothing to cache', t => {
  const proj = makeTemp(t, 'tsb-cache-optout-')
  const cacheDir1 = makeTemp(t, 'tsb-cache-opt1-')
  const cacheDir2 = makeTemp(t, 'tsb-cache-opt2-')
  writeFiles(proj, {
    'tsconfig.json': { compilerOptions: { strict: true, lib: ['es2022'], skipLibCheck: true } },
    'src/index.ts': 'export const n: number = 1;\n',
  })
  runTsb(['-p', '.', '--noEmit', '--noCache'], proj, cacheDir1, 0)
  assert.equal(listCacheFiles(cacheDir1).length, 0)

  runTsb(['-p', '.', '--noEmit'], proj, cacheDir2, 0, { TSB_NO_CACHE: '1' })
  assert.equal(listCacheFiles(cacheDir2).length, 0)
})

test('4. racy same-second edit and clamped-mtime fallback invalidate via content hash', t => {
  const proj = makeTemp(t, 'tsb-cache-racy-')
  const cacheDir = makeTemp(t, 'tsb-cache-root-')
  writeFiles(proj, {
    'tsconfig.json': { compilerOptions: { strict: true, lib: ['es2022'], skipLibCheck: true } },
    'src/index.ts': 'export const x: number = 111;\n',
  })
  const file = join(proj, 'src/index.ts')
  // Clamp mtime to exact whole second (coarse) and run cold check.
  const fixedSec = new Date(1700000000000)
  utimesSync(file, fixedSec, fixedSec)
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Replace with same-length invalid TypeScript and clamp mtime back to exact same timestamp.
  writeFileSync(file, 'export const x: number = "a";\n')
  assert.equal(statSync(file).size, 30)
  utimesSync(file, fixedSec, fixedSec)
  const r = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  assert.match(r.stderr, /TS2322/)

  // Immediately fix within same second (young stat) and verify instant recovery.
  writeFileSync(file, 'export const x: number = 222;\n')
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
})

test('5. tsconfig.json, local extends, and node_modules preset extends invalidation', t => {
  const proj = makeTemp(t, 'tsb-cache-extends-')
  const cacheDir = makeTemp(t, 'tsb-cache-root-')
  writeFiles(proj, {
    'node_modules/@acme/preset/package.json': { name: '@acme/preset', exports: { './base': './base.json' } },
    'node_modules/@acme/preset/base.json': { compilerOptions: { strict: false } },
    'local.json': { extends: '@acme/preset/base', compilerOptions: { lib: ['es2022'], skipLibCheck: true } },
    'tsconfig.json': { extends: './local.json', compilerOptions: {} },
    'src/index.ts': 'export function f(x) { return x; }\n',
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Flip strict inside node_modules preset -> must invalidate and emit TS7006!
  writeFiles(proj, {
    'node_modules/@acme/preset/base.json': { compilerOptions: { strict: true } },
  })
  const r1 = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  assert.match(r1.stderr, /TS7006/)

  // Override back in local.json -> must invalidate and pass!
  writeFiles(proj, {
    'local.json': { extends: '@acme/preset/base', compilerOptions: { strict: false, lib: ['es2022'], skipLibCheck: true } },
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Override strict in root tsconfig.json -> must invalidate and emit TS7006!
  writeFiles(proj, {
    'tsconfig.json': { extends: './local.json', compilerOptions: { noImplicitAny: true } },
  })
  const r2 = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  assert.match(r2.stderr, /TS7006/)
})

test('6. negative Probe shadowing invalidates when higher-priority file appears', t => {
  const proj = makeTemp(t, 'tsb-cache-probe-')
  const cacheDir = makeTemp(t, 'tsb-cache-root-')
  writeFiles(proj, {
    'tsconfig.json': {
      compilerOptions: {
        strict: true, module: 'esnext', moduleResolution: 'bundler',
        lib: ['es2022'], skipLibCheck: true,
      },
      files: ['src/main.ts'],
    },
    'src/helper.d.ts': 'export declare const value: number;\n',
    'src/main.ts': "import { value } from './helper';\nexport const ok: number = value;\n",
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Higher-priority src/helper.ts shadows src/helper.d.ts with incompatible type!
  writeFileSync(join(proj, 'src/helper.ts'), 'export const value: string = "shadow";\n')
  const r = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  assert.match(r.stderr, /TS2322/)
})

test('7. glob Dir file add and delete invalidation', t => {
  const proj = makeTemp(t, 'tsb-cache-dir-')
  const cacheDir = makeTemp(t, 'tsb-cache-root-')
  writeFiles(proj, {
    'tsconfig.json': {
      compilerOptions: { strict: true, lib: ['es2022'], skipLibCheck: true },
      include: ['src/**/*.ts'],
    },
    'src/a.ts': 'export const a: number = 1;\n',
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Adding a broken file matching include glob must invalidate!
  writeFileSync(join(proj, 'src/b.ts'), 'export const b: number = "broken";\n')
  const r = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  assert.match(r.stderr, /TS2322/)

  // Deleting it restores clean pass!
  unlinkSync(join(proj, 'src/b.ts'))
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
})

test('8. symlink pnpm-style store swap Canon invalidation', t => {
  const proj = makeTemp(t, 'tsb-cache-symlink-')
  const cacheDir = makeTemp(t, 'tsb-cache-root-')
  writeFiles(proj, {
    'tsconfig.json': {
      compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', lib: ['es2022'], skipLibCheck: true },
      files: ['src/index.ts'],
    },
    '.pnpm/pkg@1/package.json': { name: 'pkg', types: './index.d.ts' },
    '.pnpm/pkg@1/index.d.ts': 'export declare const v: number;\n',
    '.pnpm/pkg@2/package.json': { name: 'pkg', types: './index.d.ts' },
    '.pnpm/pkg@2/index.d.ts': 'export declare const v: string;\n',
    'src/index.ts': "import { v } from 'pkg';\nexport const n: number = v;\n",
  })
  mkdirSync(join(proj, 'node_modules'), { recursive: true })
  symlinkSync(join(proj, '.pnpm/pkg@1'), join(proj, 'node_modules/pkg'))
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Swap symlink to .pnpm/pkg@2 -> must invalidate and report TS2322!
  unlinkSync(join(proj, 'node_modules/pkg'))
  symlinkSync(join(proj, '.pnpm/pkg@2'), join(proj, 'node_modules/pkg'))
  const r = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  assert.match(r.stderr, /TS2322/)
})

test('9. multi-candidate manifest survives branch switches A -> B -> A -> B without thrashing', t => {
  const proj = makeTemp(t, 'tsb-cache-branch-')
  const cacheDir = makeTemp(t, 'tsb-cache-root-')
  const branchA = 'export const branchA: number = 1;\n'
  const branchB = 'export const branchB: string = "two";\n'
  writeFiles(proj, {
    'tsconfig.json': { compilerOptions: { strict: true, lib: ['es2022'], skipLibCheck: true }, files: ['src/index.ts'] },
    'src/index.ts': branchA,
  })
  // Cold A
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  sleepMs(25)
  // Switch to B (cold B, appends candidate)
  writeFileSync(join(proj, 'src/index.ts'), branchB)
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  const manifestPath = listCacheFiles(cacheDir).find(f => f.sub === 'm').path
  const mBytesAfterB = readFileSync(manifestPath)

  // Switch back to A -> must hit candidate 1 (manifest file contents unchanged, only mtime touched)!
  writeFileSync(join(proj, 'src/index.ts'), branchA)
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  assert.deepEqual(readFileSync(manifestPath), mBytesAfterB)

  // Switch back to B -> must hit candidate 0 (manifest file contents unchanged)!
  writeFileSync(join(proj, 'src/index.ts'), branchB)
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  assert.deepEqual(readFileSync(manifestPath), mBytesAfterB)
})

test('10. 8 concurrent invocations on shared cold cache succeed cleanly', async t => {
  const proj = makeTemp(t, 'tsb-cache-conc-')
  const cacheDir = makeTemp(t, 'tsb-cache-root-')
  fixtureApp(proj, 32)
  const env = { ...process.env, TSB_LIB_DIR: libs, TSB_CACHE_DIR: cacheDir }
  const results = await Promise.all(Array.from({ length: 8 }, () => new Promise((res, rej) => {
    const child = spawn(tsb, ['-p', '.', '--noEmit'], { cwd: proj, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const out = [], err = []
    child.stdout.on('data', d => out.push(d))
    child.stderr.on('data', d => err.push(d))
    child.on('error', rej)
    child.on('close', (code, signal) => res({ code, signal, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }))
  })))
  for (const r of results) {
    assert.equal(r.code, 0, r.stderr)
    assert.equal(r.signal, null)
    assert.equal(r.stdout, '')
    assert.equal(r.stderr, '')
  }
  // Subsequent warm run must also succeed.
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
})

test('11. corrupt or truncated id/, m/, and r/ files fail closed and recover', t => {
  const proj = makeTemp(t, 'tsb-cache-corrupt-')
  const cacheDir = makeTemp(t, 'tsb-cache-root-')
  writeFiles(proj, {
    'tsconfig.json': { compilerOptions: { strict: true, lib: ['es2022'], skipLibCheck: true }, files: ['src/index.ts'] },
    'src/index.ts': 'export const ok: number = 1;\n',
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Corrupt every file in id/, m/, r/.
  for (const f of listCacheFiles(cacheDir)) {
    writeFileSync(f.path, Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01]))
  }
  // Next invocation must fail closed, fall back to full check, succeed, and heal cache!
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  // And subsequent warm hit works too!
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
})

test('12. bounded LRU eviction enforces small TSB_CACHE_SIZE and preserves CACHEDIR.TAG', t => {
  const cacheDir = makeTemp(t, 'tsb-cache-lru-')
  // Create 8 distinct projects with a small budget (20K) so eviction must trigger.
  for (let i = 0; i < 8; i++) {
    const proj = makeTemp(t, `tsb-cache-lru-p${i}-`)
    const files = {
      'tsconfig.json': { compilerOptions: { strict: true, lib: ['es2022'], skipLibCheck: true } },
    }
    for (let j = 0; j < 20; j++) {
      files[`src/m${j}.ts`] = `export const v_${i}_${j}: number = ${j};\n`
    }
    writeFiles(proj, files)
    runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0, { TSB_CACHE_SIZE: '24K' })
  }
  assert.ok(existsSync(join(cacheDir, 'CACHEDIR.TAG')))
  const totalBytes = listCacheFiles(cacheDir).reduce((acc, f) => acc + f.size, 0)
  assert.ok(totalBytes <= 24 * 1024, `expected totalBytes <= 24576, got ${totalBytes}`)
})

test('13. warm unchanged tsb --noEmit completes in <10 ms on app-512 and large-2048', t => {
  // Warm up binary first to exclude macOS AMFI first-exec overhead.
  spawnSync(tsb, ['--version'], { encoding: 'utf8' })
  const warmBudgetMs = process.env.CI ? 50.0 : 10.0

  function measureWarm(name, setupFn) {
    const proj = makeTemp(t, `tsb-cache-perf-${name}-`)
    const cacheDir = makeTemp(t, `tsb-cache-perf-root-${name}-`)
    setupFn(proj)
    // Wait >15ms so source files have settled mtime/ctime before cold check!
    sleepMs(25)
    runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
    // Warmup hits
    for (let i = 0; i < 2; i++) runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
    const times = []
    for (let i = 0; i < 7; i++) {
      const t0 = process.hrtime.bigint()
      runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
      const dtMs = Number(process.hrtime.bigint() - t0) / 1e6
      times.push(dtMs)
    }
    times.sort((a, b) => a - b)
    const median = times[Math.floor(times.length / 2)]
    console.log(`cache warm ${name}: median=${median.toFixed(2)}ms min=${times[0].toFixed(2)}ms samples=[${times.map(x => x.toFixed(2)).join(', ')}]`)
    assert.ok(median < warmBudgetMs, `Expected warm ${name} median < ${warmBudgetMs}ms, got ${median.toFixed(2)}ms`)
    return proj
  }

  measureWarm('app-512', dir => fixtureApp(dir, 512))
  const largeDir = measureWarm('large-2048', dir => fixtureLargeDag(dir, 2048, 16))
  // Prove deep DAG observation: mutating mod_1000.ts invalidates the warm cache.
  const largeCache = makeTemp(t, 'tsb-cache-perf-root-large-inv-')
  sleepMs(25)
  runTsb(['-p', '.', '--noEmit'], largeDir, largeCache, 0)
  writeFileSync(join(largeDir, 'src/mod_1000.ts'), 'export const val_1000: number = "broken";\nexport function fn_1000(x: number): number { return x; }\n')
  const inv = runTsb(['-p', '.', '--noEmit'], largeDir, largeCache, 2)
  assert.match(inv.stderr, /TS2322/)
})

test('14. CLI --pretty / --pretty false never pollutes cached default_pretty', t => {
  // Case A: tsconfig omits pretty (default compact). Cold run uses --pretty.
  const projA = makeTemp(t, 'tsb-cache-pretty-a-')
  const cacheA = makeTemp(t, 'tsb-cache-pretty-a-root-')
  writeFiles(projA, {
    'tsconfig.json': { compilerOptions: { strict: true, lib: ['es2022'], skipLibCheck: true } },
    'src/index.ts': "export const n: number = 'bad';\n",
  })
  const coldPretty = runTsb(['-p', '.', '--noEmit', '--pretty'], projA, cacheA, 2)
  const coldDefault = runTsb(['-p', '.', '--noEmit', '--noCache'], projA, cacheA, 2)
  assert.notEqual(coldPretty.stderr, coldDefault.stderr)

  // Warm run without --pretty must use tsconfig default (compact), NOT --pretty from cold run.
  const warmDefault = runTsb(['-p', '.', '--noEmit'], projA, cacheA, 2)
  assert.equal(warmDefault.stderr, coldDefault.stderr)
  // Warm run with --pretty false must also render compact.
  const warmFalse = runTsb(['-p', '.', '--noEmit', '--pretty', 'false'], projA, cacheA, 2)
  assert.equal(warmFalse.stderr, coldDefault.stderr)
  // Warm run with --pretty must render pretty.
  const warmPretty = runTsb(['-p', '.', '--noEmit', '--pretty'], projA, cacheA, 2)
  assert.equal(warmPretty.stderr, coldPretty.stderr)
  assert.equal(listCacheFiles(cacheA).filter(f => f.sub === 'm').length, 1)

  // Case B: tsconfig sets pretty: true. Cold run uses --pretty false.
  const projB = makeTemp(t, 'tsb-cache-pretty-b-')
  const cacheB = makeTemp(t, 'tsb-cache-pretty-b-root-')
  writeFiles(projB, {
    'tsconfig.json': { compilerOptions: { strict: true, lib: ['es2022'], skipLibCheck: true, pretty: true } },
    'src/index.ts': "export const n: number = 'bad';\n",
  })
  const coldFalseB = runTsb(['-p', '.', '--noEmit', '--pretty', 'false'], projB, cacheB, 2)
  const coldDefaultB = runTsb(['-p', '.', '--noEmit', '--noCache'], projB, cacheB, 2)
  assert.notEqual(coldFalseB.stderr, coldDefaultB.stderr)

  // Warm run without --pretty must honor tsconfig pretty: true!
  const warmDefaultB = runTsb(['-p', '.', '--noEmit'], projB, cacheB, 2)
  assert.equal(warmDefaultB.stderr, coldDefaultB.stderr)
  // Warm run with --pretty false must render compact.
  const warmFalseB = runTsb(['-p', '.', '--noEmit', '--pretty', 'false'], projB, cacheB, 2)
  assert.equal(warmFalseB.stderr, coldFalseB.stderr)
  assert.equal(listCacheFiles(cacheB).filter(f => f.sub === 'm').length, 1)
})

test('15. incremental + noEmit bypasses stateless check cache and regenerates .tsbbuildinfo', t => {
  // Case A: tsconfig sets incremental: true and noEmit: true.
  const projA = makeTemp(t, 'tsb-cache-inc-a-')
  const cacheA = makeTemp(t, 'tsb-cache-inc-a-root-')
  writeFiles(projA, {
    'tsconfig.json': {
      compilerOptions: {
        strict: true, lib: ['es2022'], skipLibCheck: true,
        incremental: true, noEmit: true, tsBuildInfoFile: 'state.tsbbuildinfo',
      },
    },
    'src/index.ts': 'export const ok: number = 1;\n',
  })
  const infoA = join(projA, 'state.tsbbuildinfo')
  runTsb(['-p', '.'], projA, cacheA, 0)
  assert.ok(existsSync(infoA), 'expected state.tsbbuildinfo after first incremental --noEmit run')
  assert.equal(listCacheFiles(cacheA).filter(f => f.sub === 'm').length, 0)

  // Delete .tsbbuildinfo and re-run -> must regenerate it!
  unlinkSync(infoA)
  assert.ok(!existsSync(infoA))
  runTsb(['-p', '.'], projA, cacheA, 0)
  assert.ok(existsSync(infoA), 'expected state.tsbbuildinfo to be regenerated after deletion')

  // Case B: CLI --incremental --noEmit on non-incremental tsconfig.
  const projB = makeTemp(t, 'tsb-cache-inc-b-')
  const cacheB = makeTemp(t, 'tsb-cache-inc-b-root-')
  writeFiles(projB, {
    'tsconfig.json': { compilerOptions: { strict: true, lib: ['es2022'], skipLibCheck: true } },
    'src/index.ts': 'export const ok: number = 2;\n',
  })
  const infoB = join(projB, 'cli.tsbbuildinfo')
  runTsb(['-p', '.', '--noEmit', '--incremental', '--tsBuildInfoFile', 'cli.tsbbuildinfo'], projB, cacheB, 0)
  assert.ok(existsSync(infoB), 'expected cli.tsbbuildinfo after CLI --incremental --noEmit')
  assert.equal(listCacheFiles(cacheB).filter(f => f.sub === 'm').length, 0)

  unlinkSync(infoB)
  runTsb(['-p', '.', '--noEmit', '--incremental', '--tsBuildInfoFile', 'cli.tsbbuildinfo'], projB, cacheB, 0)
  assert.ok(existsSync(infoB), 'expected cli.tsbbuildinfo to be regenerated after deletion')
})
