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
  function walk(dir, sub) {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full, sub)
      } else if (entry.isFile()) {
        const st = statSync(full)
        files.push({ sub, name: entry.name, path: full, size: st.size, mtimeMs: st.mtimeMs })
      }
    }
  }
  for (const sub of ['id', 'm', 'r', 's']) {
    walk(join(cacheDir, sub), sub)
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

test('16. body-only edit clean -> TS2322 -> clean has exact byte parity across formats and reuses s/ blob', t => {
  const proj = makeTemp(t, 'tsb-cache-sel-body-')
  const cacheDir = makeTemp(t, 'tsb-cache-sel-body-root-')
  writeFiles(proj, {
    'tsconfig.json': {
      compilerOptions: {
        strict: true, noEmit: true, module: 'esnext', moduleResolution: 'bundler',
        lib: ['es2022'], skipLibCheck: true,
      },
      files: ['src/app.ts'],
    },
    'src/dep.ts': 'export function twice(n: number): number { return n * 2; }\n',
    'src/app.ts': "import { twice } from './dep.js';\nexport function run(x: number): number { return twice(x) + 1; }\n",
  })
  // Cold fill via tsconfig noEmit: true (no --noEmit CLI flag).
  runTsb(['-p', '.'], proj, cacheDir, 0)
  const sBefore = listCacheFiles(cacheDir).filter(f => f.sub === 's')
  assert.equal(sBefore.length, 1, 'expected exactly one s/ summary blob after cold fill')
  const sPath = sBefore[0].path
  const sBytesBefore = readFileSync(sPath)

  // Body-only edit introducing TS2322.
  writeFileSync(
    join(proj, 'src/app.ts'),
    "import { twice } from './dep.js';\nexport function run(x: number): number { const bad: number = 'oops'; return twice(x); }\n",
  )
  const modes = [
    { args: ['-p', '.'], env: {} },
    { args: ['-p', '.', '--pretty'], env: {} },
    { args: ['-p', '.', '--pretty'], env: { NO_COLOR: '1' } },
    { args: ['-p', '.', '--diagnosticsFormat', 'compact'], env: {} },
    { args: ['-p', '.', '--diagnosticsFormat', 'pretty'], env: { NO_COLOR: '1' } },
    { args: ['-p', '.', '--diagnosticsFormat', 'json'], env: {} },
    { args: ['-p', '.', '--diagnosticsFormat', 'sarif'], env: {} },
  ]
  for (const m of modes) {
    const warm = runTsb(m.args, proj, cacheDir, 2, m.env)
    const cold = runTsb([...m.args, '--noCache'], proj, cacheDir, 2, m.env)
    assert.equal(warm.stdout, cold.stdout, `stdout mismatch for ${m.args.join(' ')}`)
    assert.equal(warm.stderr, cold.stderr, `stderr mismatch for ${m.args.join(' ')}`)
  }
  // Summary blob must be reused unchanged across body-only edits!
  const sAfterErr = listCacheFiles(cacheDir).filter(f => f.sub === 's')
  assert.equal(sAfterErr.length, 1)
  assert.equal(sAfterErr[0].path, sPath)
  assert.deepEqual(readFileSync(sPath), sBytesBefore)

  // Body-only edit fixing TS2322 back to clean.
  writeFileSync(
    join(proj, 'src/app.ts'),
    "import { twice } from './dep.js';\nexport function run(x: number): number { return twice(x) + 99; }\n",
  )
  for (const extra of [[], ['--diagnosticsFormat', 'json'], ['--diagnosticsFormat', 'sarif']]) {
    const warm = runTsb(['-p', '.', ...extra], proj, cacheDir, 0)
    const cold = runTsb(['-p', '.', '--noCache', ...extra], proj, cacheDir, 0)
    assert.equal(warm.stdout, cold.stdout)
    assert.equal(warm.stderr, cold.stderr)
  }
  const sAfterFix = listCacheFiles(cacheDir).filter(f => f.sub === 's')
  assert.equal(sAfterFix.length, 1)
  assert.equal(sAfterFix[0].path, sPath)
})

test('17. exported API signature change falls back to full check and reports downstream error', t => {
  const proj = makeTemp(t, 'tsb-cache-sel-api-')
  const cacheDir = makeTemp(t, 'tsb-cache-sel-api-root-')
  writeFiles(proj, {
    'tsconfig.json': {
      compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', lib: ['es2022'], skipLibCheck: true },
      files: ['src/consumer.ts'],
    },
    'src/dep.ts': 'export function makeValue(): number { return 1; }\n',
    'src/consumer.ts': "import { makeValue } from './dep.js';\nexport const n: number = makeValue();\n",
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Change exported return type of dep.ts -> must fall back and report TS2322 in consumer.ts!
  writeFileSync(join(proj, 'src/dep.ts'), 'export function makeValue(): string { return "hi"; }\n')
  const warm = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  const cold = runTsb(['-p', '.', '--noEmit', '--noCache'], proj, cacheDir, 2)
  assert.match(warm.stderr, /consumer\.ts.*TS2322/)
  assert.equal(warm.stdout, cold.stdout)
  assert.equal(warm.stderr, cold.stderr)
})

test('18. import/dependency list change falls back and tracks newly probed missing imports', t => {
  const proj = makeTemp(t, 'tsb-cache-sel-dep-')
  const cacheDir = makeTemp(t, 'tsb-cache-sel-dep-root-')
  writeFiles(proj, {
    'tsconfig.json': {
      compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', lib: ['es2022'], skipLibCheck: true },
      files: ['src/app.ts'],
    },
    'src/extra.ts': 'export const extra: string = "text";\n',
    'src/app.ts': 'export const out: number = 1;\n',
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Adding an unresolved import must fall back and record negative probes!
  writeFileSync(join(proj, 'src/app.ts'), "import { x } from './later.js';\nexport const out: number = x;\n")
  const warmMissing = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  const coldMissing = runTsb(['-p', '.', '--noEmit', '--noCache'], proj, cacheDir, 2)
  assert.match(warmMissing.stderr, /TS2307/)
  assert.equal(warmMissing.stderr, coldMissing.stderr)

  // Creating src/later.ts must invalidate the cached TS2307 error cleanly!
  writeFileSync(join(proj, 'src/later.ts'), 'export const x: number = 42;\n')
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Swapping import to ./extra.js with wrong type must also fall back accurately.
  writeFileSync(join(proj, 'src/app.ts'), "import { extra } from './extra.js';\nexport const out: number = extra;\n")
  const warmExtra = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  const coldExtra = runTsb(['-p', '.', '--noEmit', '--noCache'], proj, cacheDir, 2)
  assert.match(warmExtra.stderr, /TS2322/)
  assert.equal(warmExtra.stderr, coldExtra.stderr)
})

test('19. const enum edit falls back and updates downstream consumers', t => {
  const proj = makeTemp(t, 'tsb-cache-sel-enum-')
  const cacheDir = makeTemp(t, 'tsb-cache-sel-enum-root-')
  writeFiles(proj, {
    'tsconfig.json': {
      compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', lib: ['es2022'], skipLibCheck: true },
      files: ['src/use.ts'],
    },
    'src/enums.ts': 'export const enum Kind { A = 1, B = 2 }\n',
    'src/use.ts': "import { Kind } from './enums.js';\nexport const v: 1 = Kind.A;\n",
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  writeFileSync(join(proj, 'src/enums.ts'), 'export const enum Kind { A = 99, B = 2 }\n')
  const warm = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  const cold = runTsb(['-p', '.', '--noEmit', '--noCache'], proj, cacheDir, 2)
  assert.match(warm.stderr, /TS2322/)
  assert.equal(warm.stderr, cold.stderr)
})

test('20. declare global and ambient file edits fall back cleanly', t => {
  const proj = makeTemp(t, 'tsb-cache-sel-global-')
  const cacheDir = makeTemp(t, 'tsb-cache-sel-global-root-')
  writeFiles(proj, {
    'tsconfig.json': {
      compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', lib: ['es2022'], skipLibCheck: true },
      include: ['src/**/*.ts'],
    },
    'src/globals.d.ts': 'declare const GLOBAL_FLAG: number;\n',
    'src/app.ts': 'export function readFlag(): number { return GLOBAL_FLAG; }\n',
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Body-only edit in app.ts must still see GLOBAL_FLAG from globals.d.ts!
  writeFileSync(join(proj, 'src/app.ts'), 'export function readFlag(): number { return GLOBAL_FLAG + 1; }\n')
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Editing globals.d.ts changes global type -> must fall back and report TS2322 in app.ts!
  writeFileSync(join(proj, 'src/globals.d.ts'), 'declare const GLOBAL_FLAG: string;\n')
  const warm = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  const cold = runTsb(['-p', '.', '--noEmit', '--noCache'], proj, cacheDir, 2)
  assert.match(warm.stderr, /app\.ts.*TS2322/)
  assert.equal(warm.stderr, cold.stderr)
})

test('21. cross-file RelatedInformation pointing into edited file or stubbed dep has exact byte parity', t => {
  const proj = makeTemp(t, 'tsb-cache-sel-rel-')
  const cacheDir = makeTemp(t, 'tsb-cache-sel-rel-root-')
  writeFiles(proj, {
    'tsconfig.json': {
      compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', lib: ['es2022'], skipLibCheck: true },
      files: ['src/consumer.ts'],
    },
    'src/dep.ts': '// comment 1\n// comment 2\n// comment 3\nexport interface Config {\n  port: number;\n}\n',
    'src/consumer.ts': "import { Config } from './dep.js';\nexport function make(): Config { return { port: 8080 }; }\n",
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Case A: Edited file triggers error with RelatedInformation pointing to stubbed dep.ts line 5.
  writeFileSync(
    join(proj, 'src/consumer.ts'),
    "import { Config } from './dep.js';\nexport function make(): Config { return { port: 'bad' }; }\n",
  )
  for (const extra of [[], ['--pretty'], ['--diagnosticsFormat', 'json']]) {
    const warm = runTsb(['-p', '.', '--noEmit', ...extra], proj, cacheDir, 2, { NO_COLOR: '1' })
    const cold = runTsb(['-p', '.', '--noEmit', '--noCache', ...extra], proj, cacheDir, 2, { NO_COLOR: '1' })
    assert.equal(warm.stdout, cold.stdout)
    assert.equal(warm.stderr, cold.stderr)
  }

  // Case B: consumer.ts now has a cached error whose RelatedInformation points into dep.ts;
  // editing dep.ts (moving lines) must fall back so RelatedInformation line numbers update!
  writeFileSync(
    join(proj, 'src/dep.ts'),
    '// c1\n// c2\n// c3\n// c4\n// c5\n// c6\nexport interface Config {\n  port: number;\n}\n',
  )
  const warmMoved = runTsb(['-p', '.', '--noEmit', '--pretty'], proj, cacheDir, 2, { NO_COLOR: '1' })
  const coldMoved = runTsb(['-p', '.', '--noEmit', '--pretty', '--noCache'], proj, cacheDir, 2, { NO_COLOR: '1' })
  assert.equal(warmMoved.stderr, coldMoved.stderr)
})

test('22. editing >16 files falls back transparently with exact diagnostic parity', t => {
  const proj = makeTemp(t, 'tsb-cache-sel-many-')
  const cacheDir = makeTemp(t, 'tsb-cache-sel-many-root-')
  fixtureApp(proj, 20)
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Edit 17 files (>16 cap), injecting an error into m16.ts.
  for (let i = 0; i < 17; i++) {
    const extra = i === 16 ? "const bad: number = 'err';\n" : ''
    writeFileSync(
      join(proj, `src/m${i}.ts`),
      `import { twice } from 'scale';\nexport function calculate(x: number): number {\n${extra}  return twice(x + ${i + 10});\n}\n`,
    )
  }
  const warm = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  const cold = runTsb(['-p', '.', '--noEmit', '--noCache'], proj, cacheDir, 2)
  assert.match(warm.stderr, /m16\.ts.*TS2322/)
  assert.equal(warm.stderr, cold.stderr)
})

test('23. corrupt or truncated s/ blob leaves unchanged hits fast and falls back cleanly on edit', t => {
  const proj = makeTemp(t, 'tsb-cache-sel-corrupt-')
  const cacheDir = makeTemp(t, 'tsb-cache-sel-corrupt-root-')
  writeFiles(proj, {
    'tsconfig.json': {
      compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', lib: ['es2022'], skipLibCheck: true },
      files: ['src/app.ts'],
    },
    'src/dep.ts': 'export function id(n: number): number { return n; }\n',
    'src/app.ts': "import { id } from './dep.js';\nexport function run(x: number): number { return id(x); }\n",
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  const sFiles = listCacheFiles(cacheDir).filter(f => f.sub === 's')
  assert.equal(sFiles.length, 1)

  // Corrupt the s/ summary blob!
  writeFileSync(sFiles[0].path, Buffer.from([0x54, 0x53, 0x42, 0x58, 0x00]))

  // Unchanged warm hit MUST still succeed without touching/removing s/!
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  assert.ok(existsSync(sFiles[0].path), 'unchanged hit must not read or remove s/ blob')

  // Body-only edit reads s/, detects corruption, fails closed to full cold check, and heals s/!
  writeFileSync(join(proj, 'src/app.ts'), "import { id } from './dep.js';\nexport function run(x: number): number { return id(x) + 1; }\n")
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  const healed = listCacheFiles(cacheDir).filter(f => f.sub === 's')
  assert.equal(healed.length, 1)
  assert.ok(healed[0].size > 40)
})

test('24. warm body-only 1-file edit finishes in <10 ms median on app-512 and large-2048', t => {
  spawnSync(tsb, ['--version'], { encoding: 'utf8' })
  const editBudgetMs = process.env.CI ? 50.0 : 10.0

  function measureBodyEdit(name, setupFn, editRelPath, renderEdited) {
    const proj = makeTemp(t, `tsb-cache-edit-${name}-`)
    const cacheDir = makeTemp(t, `tsb-cache-edit-root-${name}-`)
    setupFn(proj)
    sleepMs(25)

    // Cold noCache vs cold cache-fill timing (informational).
    const tColdNoCache0 = process.hrtime.bigint()
    runTsb(['-p', '.', '--noEmit', '--noCache'], proj, cacheDir, 0)
    const coldNoCacheMs = Number(process.hrtime.bigint() - tColdNoCache0) / 1e6

    const tColdFill0 = process.hrtime.bigint()
    runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
    const coldFillMs = Number(process.hrtime.bigint() - tColdFill0) / 1e6

    const sBefore = listCacheFiles(cacheDir).filter(f => f.sub === 's')
    assert.equal(sBefore.length, 1, `expected 1 s/ blob on ${name}`)
    const sPath = sBefore[0].path

    const target = join(proj, editRelPath)
    // Warmup selective edits
    for (let w = 0; w < 2; w++) {
      writeFileSync(target, renderEdited(w))
      runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
    }

    const times = []
    for (let i = 0; i < 7; i++) {
      writeFileSync(target, renderEdited(100 + i))
      const t0 = process.hrtime.bigint()
      runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
      const dtMs = Number(process.hrtime.bigint() - t0) / 1e6
      times.push(dtMs)
    }
    times.sort((a, b) => a - b)
    const median = times[Math.floor(times.length / 2)]
    console.log(
      `cache body-edit ${name}: median=${median.toFixed(2)}ms min=${times[0].toFixed(2)}ms ` +
      `coldNoCache=${coldNoCacheMs.toFixed(2)}ms coldFill=${coldFillMs.toFixed(2)}ms ` +
      `samples=[${times.map(x => x.toFixed(2)).join(', ')}]`,
    )
    // Verify s/ blob was reused across all body-only edits (proving selective path ran!).
    const sAfter = listCacheFiles(cacheDir).filter(f => f.sub === 's')
    assert.equal(sAfter.length, 1)
    assert.equal(sAfter[0].path, sPath)
    assert.ok(median < editBudgetMs, `Expected body-edit ${name} median < ${editBudgetMs}ms, got ${median.toFixed(2)}ms`)
  }

  measureBodyEdit(
    'app-512',
    dir => fixtureApp(dir, 512),
    'src/m0.ts',
    k => {
      let text = "import { twice } from 'scale';\n"
      let value = 'x'
      for (let j = 0; j < 8; j++) {
        text += `function add${j}(x: number): number { return x + ${j}; }\n`
        value = `add${j}(${value})`
      }
      text += `export function calculate(x: number): number { return twice(${value} + ${k}); }\n`
      return text
    },
  )

  measureBodyEdit(
    'large-2048',
    dir => fixtureLargeDag(dir, 2048, 16),
    'src/mod_1000.ts',
    k => {
      const i = 1000
      const width = 16
      const layer = Math.floor(i / width)
      const a = (layer - 1) * width + (i % width)
      const b = (layer - 1) * width + ((i + 1) % width)
      return (
        `import { val_${a}, fn_${a} } from './mod_${a}.js';\n` +
        `import { val_${b}, fn_${b} } from './mod_${b}.js';\n` +
        `export interface Data_${i} { id: number; value: number; tag: string; }\n` +
        `export const val_${i}: number = (val_${a} + val_${b} + ${i + k}) % 1000003;\n` +
        `export function fn_${i}(x: number): number { return (val_${i} + (typeof fn_${a} === 'function' ? 0 : 1) + (typeof fn_${b} === 'function' ? 0 : 1) + x + ${k}) % 1000003; }\n`
      )
    },
  )
})

test('25. unchanged module with /// <reference lib="dom" /> preserves referenced lib in selective mode', t => {
  const proj = makeTemp(t, 'tsb-cache-sel-reflib-')
  const cacheDir = makeTemp(t, 'tsb-cache-sel-reflib-root-')
  writeFiles(proj, {
    'tsconfig.json': {
      compilerOptions: {
        strict: true, module: 'esnext', moduleResolution: 'bundler', lib: ['es2022'], skipLibCheck: true,
      },
      include: ['src/**/*.ts'],
    },
    'src/env.ts': '/// <reference lib="dom" />\nexport const envReady: boolean = true;\n',
    'src/app.ts': 'export function getTitle(): string { return document.title; }\n',
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  const sBefore = listCacheFiles(cacheDir).filter(f => f.sub === 's')
  assert.equal(sBefore.length, 1)

  // Body-only edit in src/app.ts referencing DOM global pulled in via unchanged module src/env.ts.
  writeFileSync(
    join(proj, 'src/app.ts'),
    'export function getTitle(): string { return document.title + "!"; }\n',
  )
  const warm = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  const cold = runTsb(['-p', '.', '--noEmit', '--noCache'], proj, cacheDir, 0)
  assert.equal(warm.stdout, cold.stdout)
  assert.equal(warm.stderr, cold.stderr)
  const sAfter = listCacheFiles(cacheDir).filter(f => f.sub === 's')
  assert.equal(sAfter.length, 1)
  assert.equal(sAfter[0].path, sBefore[0].path)
})

test('26. importHelpers with npm tslib package.json preserves tslib resolution in selective mode', t => {
  const proj = makeTemp(t, 'tsb-cache-sel-tslib-')
  const cacheDir = makeTemp(t, 'tsb-cache-sel-tslib-root-')
  writeFiles(proj, {
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2015',
        module: 'esnext',
        moduleResolution: 'bundler',
        lib: ['es2015'],
        importHelpers: true,
        skipLibCheck: true,
        strict: true,
      },
      include: ['src/**/*.ts'],
    },
    'node_modules/tslib/package.json': { name: 'tslib', types: 'tslib.d.ts' },
    'node_modules/tslib/tslib.d.ts': [
      'export declare function __awaiter(thisArg: any, _arguments: any, P: any, generator: any): any;',
      'export declare function __generator(thisArg: any, body: any): any;',
    ].join('\n') + '\n',
    'src/other.ts': "import { __awaiter } from 'tslib';\nexport const hasAwaiter: boolean = typeof __awaiter === 'function';\n",
    'src/app.ts': 'export async function run(): Promise<number> { return 1; }\n',
  })
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  const sBefore = listCacheFiles(cacheDir).filter(f => f.sub === 's')
  assert.equal(sBefore.length, 1)

  // Body-only edit to async function in src/app.ts must still resolve npm tslib via package.json without false TS2354.
  writeFileSync(
    join(proj, 'src/app.ts'),
    'export async function run(): Promise<number> { return 42; }\n',
  )
  const warm = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  const cold = runTsb(['-p', '.', '--noEmit', '--noCache'], proj, cacheDir, 0)
  assert.equal(warm.stdout, cold.stdout)
  assert.equal(warm.stderr, cold.stderr)
  const sAfter = listCacheFiles(cacheDir).filter(f => f.sub === 's')
  assert.equal(sAfter.length, 1)
  assert.equal(sAfter[0].path, sBefore[0].path)
})

test('27. same-length edit to skipped node_modules .d.ts on warm .tsb-index invalidates check_cache immediately', t => {
  const proj = makeTemp(t, 'tsb-cache-nm-samelen-')
  const cacheDir = makeTemp(t, 'tsb-cache-nm-samelen-root-')
  // Pad to exact identical byte length while introducing a global type conflict on `MY_GLOBAL`.
  const g1 = 'export declare const unusedB: number;                 \n'
  const g2 = 'export {}; declare global { var MY_GLOBAL: string; }  \n'
  assert.equal(Buffer.byteLength(g1), Buffer.byteLength(g2))

  writeFiles(proj, {
    'package.json': { type: 'module' },
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022',
        module: 'esnext',
        moduleResolution: 'bundler',
        lib: ['es2022'],
        skipLibCheck: true,
        strict: true,
      },
      include: ['src'],
    },
    'node_modules/p6/package.json': { name: 'p6', types: './index.d.ts' },
    'node_modules/p6/index.d.ts': "export * from './a.js';\nexport * from './b.js';\n",
    'node_modules/p6/a.d.ts': 'export declare const usedA: number;\n',
    'node_modules/p6/b.d.ts': g1,
    'src/app.ts': [
      "import { usedA } from 'p6';",
      'declare global { var MY_GLOBAL: number; }',
      'export const out: number = usedA + MY_GLOBAL;',
    ].join('\n') + '\n',
  })

  // Wait >20ms so node_modules/p6/b.d.ts has a settled stat on disk, then warm BOTH .tsb-index and check_cache.
  sleepMs(30)
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  // Second run with warm .tsb-index (after touching app.ts so check_cache records lstat-only probe on skipped b.d.ts).
  writeFileSync(
    join(proj, 'src/app.ts'),
    [
      "import { usedA } from 'p6';",
      'declare global { var MY_GLOBAL: number; }',
      'export const out: number = usedA + MY_GLOBAL + 1;',
    ].join('\n') + '\n',
  )
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)
  // Confirm warm hit works before the edit.
  runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 0)

  // Now perform an exact same-length edit to skipped node_modules/p6/b.d.ts that conflicts with MY_GLOBAL: number.
  sleepMs(30)
  writeFileSync(join(proj, 'node_modules/p6/b.d.ts'), g2)
  const afterEdit = runTsb(['-p', '.', '--noEmit'], proj, cacheDir, 2)
  assert.match(afterEdit.stderr, /TS2403/)
})
