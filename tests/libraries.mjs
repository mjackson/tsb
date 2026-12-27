// Standard library coverage is separate from the compiler fixture counts.
// Compare declarations before using them as inputs to the shared checker.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { buildReference, git, revision } from './upstream.mjs'

const prepareOnly = process.argv.includes('--prepare')
const root = 'tsc/internal/bundled/libs'
const paths = git('ls-tree', '-r', '--name-only', revision, root).trim().split('\n')
  .filter(path => basename(path).startsWith('lib') && path.endsWith('.d.ts'))
assert.equal(paths.length, 116, 'Review the standard library list when updating TypeScript')
const options = { encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 }
const dir = join('.cache', 'tsb-lib')
mkdirSync(dir, { recursive: true })

const revStamp = join(dir, '.revision')
if (!existsSync(revStamp) || readFileSync(revStamp, 'utf8').trim() !== revision ||
    !existsSync(join(dir, 'lib.es5.d.ts')) || !existsSync(join(dir, 'LICENSE.txt'))) {
  for (const path of [...paths, 'LICENSE.txt', 'NOTICE.txt']) {
    writeFileSync(join(dir, basename(path)), git('show', revision + ':' + path))
  }
  writeFileSync(revStamp, revision + '\n')
}

// Clean up any leftover pre-baked library slab/index files from older builds.
for (const entry of readdirSync(dir)) {
  if (entry.endsWith('.tsb-index') || entry === 'lib.tsb-slab' || entry === '.index.sha256') {
    rmSync(join(dir, entry), { force: true })
  }
}

if (prepareOnly) {
  process.exit(0)
}

function listAllFiles(baseDir) {
  const out = []
  if (!existsSync(baseDir)) return out
  function walk(d) {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name)
      if (entry.isDirectory()) walk(full)
      else out.push(full)
    }
  }
  walk(baseDir)
  return out
}

function runAsync(bin, args, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...extraEnv } })
    const out = []
    const err = []
    const timer = setTimeout(() => child.kill('SIGKILL'), 30000)
    child.stdout.on('data', d => out.push(d))
    child.stderr.on('data', d => err.push(d))
    child.on('error', e => { clearTimeout(timer); reject(e) })
    child.on('close', (status, signal) => {
      clearTimeout(timer)
      resolve({
        status,
        signal,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      })
    })
  })
}

async function mapPool(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i], i)
    }
  }))
  return results
}

const concurrency = Math.max(1, Math.min(8, availableParallelism()))
const stages = [['parse', buildReference('parser')], ['bind', buildReference('binder')]]
const work = mkdtempSync(join(tmpdir(), 'tsb-libraries-'))
try {
  for (const [phase, reference] of stages) {
    let passed = 0
    await mapPool(paths, concurrency, async path => {
      const name = basename(path)
      const file = join(dir, name)
      const [refRes, tsbRes] = await Promise.all([
        runAsync(reference, [file, name]),
        runAsync('./tsb', ['--' + phase, file]),
      ])
      assert.equal(refRes.status, 0, `${name} ref ${phase} failed: ${refRes.stderr}`)
      assert.equal(tsbRes.status, 0, `${name} tsb ${phase} failed: ${tsbRes.stderr}`)
      const expected = refRes.stdout.trimEnd().split('\n')
      const actual = tsbRes.stdout.trimEnd().split('\n')
      if (phase === 'bind') {
        expected.sort()
        actual.sort()
      }
      let i = expected.findIndex((line, pos) => actual[pos] !== line)
      if (i < 0 && expected.length === actual.length) {
        passed++
        return
      }
      if (i < 0) i = expected.length
      console.error(name, phase, 'line', i + 1, 'expected', expected[i], 'got', actual[i])
      process.exitCode = 1
    })
    console.log('Standard library', phase, 'matches', passed, 'of', paths.length, 'declaration files.')
  }

  const slabCache = join(work, 'slab-cache')
  mkdirSync(slabCache)

  const checker = buildReference('checker')
  const semanticCases = [
    ['ES5 globals and methods', 'es5', `
      const m = Math.max(1, 2);
      const d = new Date();
      const t = d.getSeconds();
      const r = "name".split(",");
      const parsed = parseInt("32", 10);
      const k = Object.keys({x:1});
      const bad = Math.floor("no");`, false],
    ['ES2015 references and generic constructors', 'es2015', `
      const x = "tsb".repeat(2);
      const y = Number.isInteger(123);
      const a = Math.trunc(0.8);
      const b = new Map<string, number>();
      const s = new Set<number>();
      const time = Promise.resolve(1);
      const d = "a".codePointAt(0);`, false],
    ['reopened generic array methods', 'es2015', `
      const xs = [1,2,3];
      const last = xs.pop();
      const text = xs.join("-");
      const reverse = xs.reverse();
      const i = xs.indexOf(1);
      const first = xs.shift();
      const wrong = xs.push("a");`, true],
    ['typed arrays, element errors and a forward-declared type guard', 'es2022', `
      const source = new Uint8Array([0xEF, 0xBF, 0xBD]);
      const ready: Uint8Array<ArrayBuffer> = new Uint8Array(4);
      const byte = source[0];
      const bad = new Uint8Array([1, "bad", "no"]);
      function slice(input: ArrayBuffer | ArrayBufferView) {
        if (ArrayBuffer.isView(input)) {
          const offset = input.byteOffset;
          return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
        }
        return new Uint8Array(input);
      }`, true],
    ['DOM overloads and argument types', 'es2015,dom', `
      const title = document.title;
      const heading = document.getElementById('heading');
      const link = document.createElement("a");
      const text = document.createTextNode('hello');
      const q = document.querySelector('button');
      const store = window.localStorage;
      const r = fetch('/api');
      const timer = setTimeout(() => {}, 100);
      const bad = document.getElementById(123);`, false],
    ['transitive DOM members and missing properties', 'es2015,dom', `
      const link = document.createElement("a");
      const address = link.href;
      const size = link.children.length;
      const color = link.style.color;
      const assign: number = address;
      const missing = link.notARealField;`, true],
    ['global object lookups and the Window intersection', 'es2015,dom', `
      var declared = 1;
      const hidden = 2;
      function twice(x: number) { return 2 * x; }
      const env = globalThis;
      const loc = globalThis.location.origin;
      const n = globalThis.declared;
      const w = globalThis.window;
      const storage = window.localStorage;
      const wrong = globalThis.twice('no');
      const unknownName = env.notARealGlobal;
      const indexed = env["notARealGlobal"];
      const local = globalThis.hidden;
      const localKey = globalThis["hidden"];`, true],
    ['ESNext global iterator augmentation', 'esnext', `
      const list = [1, 2, 3];
      const xs = list.values();
      const doubled = xs.map(x => x * 2);
      const first = xs.take(2);
      const bad = xs.take("abc");`, false],
    ['iterable abbreviations and explicit iterator defaults', 'esnext', `
      declare const it: IterableIterator<number>;
      declare const full: IterableIterator<number, any, any>;
      declare const gen: Generator<number>;
      declare const explicit: Generator<number, any, any>;
      declare const obj: IteratorObject<string>;
      declare const asyncIt: AsyncIterableIterator<string>;
      interface Item<T, U = string> { t: T, u: U }
      declare const custom: Item<1>;`, false],
  ]

  await mapPool(semanticCases, concurrency, async ([label, libs, source, skipLibCheck], i) => {
    const file = join(work, `input-${i}.ts`)
    writeFileSync(file, source)
    const settings = { strict: true, target: 'es2015', lib: libs.split(','), skipLibCheck }
    const flags = skipLibCheck ? ['--skipLibCheck'] : []
    const [wantRes, got, plain] = await Promise.all([
      runAsync(checker, [file, 'input.ts', JSON.stringify(settings)]),
      runAsync('./tsb', ['--types', '--lib', libs, ...flags, file], { TSB_CACHE_DIR: slabCache }),
      runAsync('./tsb', ['--types', '--lib', libs, ...flags, file], { TSB_NO_CACHE: '1' }),
    ])
    assert.equal(wantRes.status, 0, wantRes.stderr)
    const want = wantRes.stdout
    assert.equal(got.status, /^(?:error|syntax) /m.test(want) ? 2 : 0, got.stderr)
    assert.equal(got.stderr, '', label)
    assert.deepEqual(got.stdout.trimEnd().split('\n').sort(), want.trimEnd().split('\n').sort(), label)
    assert.equal(plain.status, got.status, plain.stderr)
    assert.equal(plain.stdout, got.stdout, 'on-demand slab cache must preserve types and diagnostics for ' + label)
    assert.equal(plain.stderr, got.stderr, label)
    console.log('Standard library types matched for', label)
  })

  // 1. Warm on-demand slab cache creation under TSB_CACHE_DIR/slabs/v1 with zero writes to lib_dir.
  const isolatedLibDir = join(work, 'isolated-libs')
  mkdirSync(isolatedLibDir)
  for (const path of paths) copyFileSync(join(dir, basename(path)), join(isolatedLibDir, basename(path)))
  const libSnapshotBefore = readdirSync(isolatedLibDir).sort()
  const isolatedCache = join(work, 'isolated-cache')
  const probe = join(work, 'probe.ts')
  writeFileSync(probe, 'const ok = true;')
  const coldWarm = spawnSync('./tsb', ['--check', '--lib', 'es2015,dom', '--libDir', isolatedLibDir, '--skipLibCheck', probe], {
    ...options,
    env: { ...process.env, TSB_CACHE_DIR: isolatedCache },
  })
  assert.equal(coldWarm.status, 0, coldWarm.stderr)
  assert.deepEqual(readdirSync(isolatedLibDir).sort(), libSnapshotBefore, 'must never write slab files into lib_dir')
  const createdSlabs = listAllFiles(join(isolatedCache, 'slabs', 'v1')).filter(p => p.endsWith('.tsb-slab'))
  let selectiveCount = 0
  let wholeFileCount = 0
  for (const slabPath of createdSlabs) {
    const buf = readFileSync(slabPath)
    assert.ok(buf.length >= 48, `slab too small: ${slabPath}`)
    assert.equal(buf.readUInt32LE(0), 0x53425354, `invalid TSBS magic in ${slabPath}`)
    const flags = buf.readUInt32LE(40)
    if ((flags & 2) !== 0) wholeFileCount++
    else if ((flags & 4) !== 0) selectiveCount++
  }
  assert.ok(selectiveCount >= 2, `expected selective slabs for es5+dom, got ${selectiveCount}`)
  assert.ok(wholeFileCount >= 5, `expected whole-file slabs for es2015 small libs, got ${wholeFileCount}`)
  const secondWarm = spawnSync('./tsb', ['--check', '--lib', 'es2015,dom', '--libDir', isolatedLibDir, '--skipLibCheck', probe], {
    ...options,
    env: { ...process.env, TSB_CACHE_DIR: isolatedCache },
  })
  assert.equal(secondWarm.status, 0, secondWarm.stderr)

  // 2. Corrupt cached .tsb-slab files (truncated + bit-flipped) recover fail-closed.
  const selectiveSlab = createdSlabs.find(p => (readFileSync(p).readUInt32LE(40) & 2) === 0)
  const wholeSlab = createdSlabs.find(p => (readFileSync(p).readUInt32LE(40) & 2) !== 0)
  assert.ok(selectiveSlab && wholeSlab)
  writeFileSync(selectiveSlab, readFileSync(selectiveSlab).subarray(0, 20))
  const flipped = Buffer.from(readFileSync(wholeSlab))
  flipped[48] ^= 0xff
  writeFileSync(wholeSlab, flipped)
  const afterCorrupt = spawnSync('./tsb', ['--check', '--lib', 'es2015,dom', '--libDir', isolatedLibDir, '--skipLibCheck', probe], {
    ...options,
    env: { ...process.env, TSB_CACHE_DIR: isolatedCache },
  })
  assert.equal(afterCorrupt.status, 0, afterCorrupt.stderr)
  const afterRebuild = spawnSync('./tsb', ['--check', '--lib', 'es2015,dom', '--libDir', isolatedLibDir, '--skipLibCheck', probe], {
    ...options,
    env: { ...process.env, TSB_CACHE_DIR: isolatedCache },
  })
  assert.equal(afterRebuild.status, 0, afterRebuild.stderr)

  // 3. Stale/edited lib.es5.d.ts and small lib with syntax error report TS1110 even with --skipLibCheck
  // and warm TSB_CACHE_DIR, and do NOT cache the broken file.
  const slabsBeforeBroken = new Set(listAllFiles(join(isolatedCache, 'slabs', 'v1')).filter(p => p.endsWith('.tsb-slab')))
  const brokenEs5Dir = join(work, 'broken-es5')
  mkdirSync(brokenEs5Dir)
  for (const path of paths) copyFileSync(join(dir, basename(path)), join(brokenEs5Dir, basename(path)))
  writeFileSync(join(brokenEs5Dir, 'lib.es5.d.ts'), '\ninterface Broken { value: }\n', { flag: 'a' })
  const brokenEs5Run = spawnSync('./tsb', ['--check', '--lib', 'es5', '--libDir', brokenEs5Dir, '--skipLibCheck', probe], {
    ...options,
    env: { ...process.env, TSB_CACHE_DIR: isolatedCache },
  })
  assert.equal(brokenEs5Run.status, 2, brokenEs5Run.stderr)
  assert.match(brokenEs5Run.stderr, /lib\.es5\.d\.ts.*error TS1110/)
  const slabsAfterBrokenEs5 = listAllFiles(join(isolatedCache, 'slabs', 'v1')).filter(p => p.endsWith('.tsb-slab'))
  assert.equal(slabsAfterBrokenEs5.filter(p => !slabsBeforeBroken.has(p)).length, 0, 'broken lib.es5.d.ts must not be cached')

  const brokenSmallDir = join(work, 'broken-small')
  mkdirSync(brokenSmallDir)
  for (const path of paths) copyFileSync(join(dir, basename(path)), join(brokenSmallDir, basename(path)))
  writeFileSync(join(brokenSmallDir, 'lib.es2015.core.d.ts'), '\ninterface BrokenSmall { value: }\n', { flag: 'a' })
  const brokenSmallRun = spawnSync('./tsb', ['--check', '--lib', 'es2015', '--libDir', brokenSmallDir, '--skipLibCheck', probe], {
    ...options,
    env: { ...process.env, TSB_CACHE_DIR: isolatedCache },
  })
  assert.equal(brokenSmallRun.status, 2, brokenSmallRun.stderr)
  assert.match(brokenSmallRun.stderr, /lib\.es2015\.core\.d\.ts.*error TS1110/)
  const slabsAfterBrokenSmall = listAllFiles(join(isolatedCache, 'slabs', 'v1')).filter(p => p.endsWith('.tsb-slab'))
  assert.equal(slabsAfterBrokenSmall.filter(p => !slabsBeforeBroken.has(p)).length, 0, 'broken small lib must not be cached')

  // 4. --noCache and TSB_NO_CACHE=1 write ZERO files to a fresh TSB_CACHE_DIR.
  const noCacheProj = join(work, 'nocache-proj')
  mkdirSync(noCacheProj)
  writeFileSync(join(noCacheProj, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { target: 'es2015', lib: ['es2015', 'dom'], strict: true, skipLibCheck: true, noEmit: true },
    files: ['index.ts'],
  }))
  writeFileSync(join(noCacheProj, 'index.ts'), 'export const n: number = 1;\n')
  const freshCache1 = join(work, 'fresh-nocache-flag')
  const freshCache2 = join(work, 'fresh-nocache-env')
  const freshCache3 = join(work, 'fresh-nocache-check')
  const noCacheFlagRun = spawnSync('./tsb', ['-p', noCacheProj, '--noEmit', '--noCache'], {
    ...options,
    env: { ...process.env, TSB_LIB_DIR: isolatedLibDir, TSB_CACHE_DIR: freshCache1 },
  })
  assert.equal(noCacheFlagRun.status, 0, noCacheFlagRun.stderr)
  assert.equal(listAllFiles(freshCache1).length, 0, '--noCache must write zero files to TSB_CACHE_DIR')

  const noCacheEnvRun = spawnSync('./tsb', ['-p', noCacheProj, '--noEmit'], {
    ...options,
    env: { ...process.env, TSB_LIB_DIR: isolatedLibDir, TSB_CACHE_DIR: freshCache2, TSB_NO_CACHE: '1' },
  })
  assert.equal(noCacheEnvRun.status, 0, noCacheEnvRun.stderr)
  assert.equal(listAllFiles(freshCache2).length, 0, 'TSB_NO_CACHE=1 must write zero files to TSB_CACHE_DIR')

  const noCacheCheckRun = spawnSync('./tsb', ['--check', '--lib', 'es2015,dom', '--libDir', isolatedLibDir, '--skipLibCheck', probe], {
    ...options,
    env: { ...process.env, TSB_CACHE_DIR: freshCache3, TSB_NO_CACHE: '1' },
  })
  assert.equal(noCacheCheckRun.status, 0, noCacheCheckRun.stderr)
  assert.equal(listAllFiles(freshCache3).length, 0, 'TSB_NO_CACHE=1 on --check must write zero files to TSB_CACHE_DIR')

  // 5. TSB_CACHE_SIZE=0 writes ZERO files/directories to a fresh TSB_CACHE_DIR.
  const freshCacheZeroProj = join(work, 'fresh-size-zero-proj')
  const sizeZeroProjRun = spawnSync('./tsb', ['-p', noCacheProj, '--noEmit'], {
    ...options,
    env: { ...process.env, TSB_LIB_DIR: isolatedLibDir, TSB_CACHE_DIR: freshCacheZeroProj, TSB_CACHE_SIZE: '0' },
  })
  assert.equal(sizeZeroProjRun.status, 0, sizeZeroProjRun.stderr)
  assert.equal(existsSync(freshCacheZeroProj), false, 'TSB_CACHE_SIZE=0 on -p must not create TSB_CACHE_DIR')

  const freshCacheZeroCheck = join(work, 'fresh-size-zero-check')
  const sizeZeroCheckRun = spawnSync('./tsb', ['--check', '--lib', 'es2015,dom', '--libDir', isolatedLibDir, '--skipLibCheck', probe], {
    ...options,
    env: { ...process.env, TSB_CACHE_DIR: freshCacheZeroCheck, TSB_CACHE_SIZE: '0' },
  })
  assert.equal(sizeZeroCheckRun.status, 0, sizeZeroCheckRun.stderr)
  assert.equal(existsSync(freshCacheZeroCheck), false, 'TSB_CACHE_SIZE=0 on --check must not create TSB_CACHE_DIR')

  // 6. Custom >= 65536-byte lib.es5.d.ts with /// <reference path="./extra.d.ts" /> resolves
  // symbols from extra.d.ts with caching enabled (does not drop path reference in selective slab).
  const refPathLibDir = join(work, 'ref-path-lib')
  mkdirSync(refPathLibDir)
  for (const path of paths) copyFileSync(join(dir, basename(path)), join(refPathLibDir, basename(path)))
  writeFileSync(join(refPathLibDir, 'extra.d.ts'), 'declare const __extraFromLibPathRef: string;\n')
  const origEs5 = readFileSync(join(refPathLibDir, 'lib.es5.d.ts'), 'utf8')
  assert.ok(origEs5.length >= 65536)
  writeFileSync(join(refPathLibDir, 'lib.es5.d.ts'), '/// <reference path="./extra.d.ts" />\n' + origEs5)
  const refPathProbe = join(work, 'ref-path-probe.ts')
  writeFileSync(refPathProbe, 'const s: string = __extraFromLibPathRef;\n')
  const refPathCache = join(work, 'ref-path-cache')
  for (let pass = 0; pass < 2; pass++) {
    const refPathRun = spawnSync('./tsb', ['--check', '--lib', 'es5', '--libDir', refPathLibDir, '--skipLibCheck', refPathProbe], {
      ...options,
      env: { ...process.env, TSB_CACHE_DIR: refPathCache },
    })
    assert.equal(refPathRun.status, 0, `pass ${pass}: ${refPathRun.stderr}`)
  }

  // A declaration fragment can depend on types supplied by other libraries.
  // Exercise the loader for every selectable name with a self-contained
  // application, independently of the semantic examples above.
  const smoke = join(work, 'load.ts')
  writeFileSync(smoke, 'const answer = 42;')
  const selectable = paths.filter(path => basename(path) !== 'lib.d.ts')
  await mapPool(selectable, concurrency, async path => {
    const name = basename(path).slice(4, -5)
    const res = await runAsync('./tsb', ['--types', '--lib', name, '--skipLibCheck', smoke])
    assert.equal(res.status, 0, `${name}: ${res.stderr}`)
    assert.equal(res.stdout, 'inferred 6 12 42\n', name)
  })
  console.log('Loaded', selectable.length, 'named standard libraries.')

  // Every aggregate target is a complete declaration graph. Verify that
  // library diagnostics remain enabled, including a negative control.
  const graphs = paths.filter(path => path.endsWith('.full.d.ts')).map(path => basename(path).slice(4, -5))
  graphs.push('esnext,webworker')
  await mapPool(graphs, concurrency, async name => {
    const res = await runAsync('./tsb', ['--types', '--lib', name, smoke])
    assert.equal(res.status, 0, `${name}: ${res.stderr}`)
    assert.equal(res.stdout, 'inferred 6 12 42\n', name)
  })
  const invalid = join(work, 'invalid.d.ts')
  writeFileSync(invalid, 'interface Parent { name: string }\ninterface Child extends Parent { name: number }')
  const negative = spawnSync('./tsb', ['--check', '--lib', 'esnext.full', invalid], options)
  assert.equal(negative.status, 2, negative.stderr)
  assert.match(negative.stderr, /invalid\.d\.ts\(2,11\): error TS2430/)
  console.log('Full declaration checks passed on', graphs.length, 'graphs and rejected an invalid extension.')
} finally {
  rmSync(work, { recursive: true, force: true })
}
