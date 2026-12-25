// Differential .d.ts and .d.ts.map declaration emit verification against tsgo,
// including independent downstream consumer type-checking with tsgo.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { buildReference, countReason, emitRegressions, git, incompleteReason, printReasons, revision, writeLedger } from './upstream.mjs'
import { bounds, sources } from './virtual.mjs'

const tsbBin = resolve('tsb')
const tsgoBin = resolve('.cache/oracle/node_modules/.bin/tsc')
const libDir = resolve('.cache/tsb-lib')
const cacheRoot = resolve('.cache/declarations-' + revision)
mkdirSync(cacheRoot, { recursive: true })

const manifest = 'tests/declarations-pending.json'
const prior = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : undefined
const record = process.argv.includes('--record')
const details = process.argv.includes('--details')

const root = 'tsc/testdata/tests/cases/'
function listDir(sub) {
  const out = git('ls-tree', '-rz', revision, root + sub)
  return out ? out.split('\0').filter(l => /\.tsx?$/.test(l)).map(line => {
    const [meta, file] = line.split('\t')
    return { id: meta.split(' ')[2], path: file.slice(root.length) }
  }) : []
}

const declGrep = git('grep', '-l', '-i', '@declaration:\\s*true', revision, '--',
  root + 'conformance', root + 'compiler').trim().split('\n').filter(Boolean)
const declSet = new Set(declGrep.map(l => l.split(':').slice(1).join(':')))
const seenDecl = new Set()
const allDeclCases = [
  ...listDir('conformance/declarationEmit'),
  ...listDir('conformance').filter(c => declSet.has(root + c.path)),
  ...listDir('compiler').filter(c => declSet.has(root + c.path)),
].filter(c => {
  if (seenDecl.has(c.path)) return false
  seenDecl.add(c.path)
  return true
})

function normalizeDts(text) {
  return text
    .replaceAll('\r\n', '\n')
    .replace(/\/\/# sourceMappingURL=.*$/gm, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}();,:<>|&])\s*/g, '$1')
    .replace(/;+}/g, '}')
    .replace(/;+/g, ';')
    .trim()
}

function collectDeclOutputs(dir, base = dir) {
  const dts = {}
  const maps = {}
  if (!existsSync(dir)) return { dts, maps }
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) {
      const sub = collectDeclOutputs(full, base)
      Object.assign(dts, sub.dts)
      Object.assign(maps, sub.maps)
    } else if (name.endsWith('.d.ts')) {
      dts[relative(base, full).replaceAll('\\', '/')] = readFileSync(full, 'utf8')
    } else if (name.endsWith('.d.ts.map')) {
      maps[relative(base, full).replaceAll('\\', '/')] = readFileSync(full, 'utf8')
    }
  }
  return { dts, maps }
}

function runCompiler(bin, cwd, args = ['-p', 'tsconfig.json', '--pretty', 'false'], env = process.env) {
  return new Promise(resolvePromise => {
    const child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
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

function writeProject(dir, project) {
  const files = []
  for (const [name, source] of Object.entries(project.files)) {
    const full = join(dir, 'src', name)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, source)
    if (/\.[cm]?tsx?$/.test(name)) files.push('src/' + name)
  }
  const config = {
    compilerOptions: {
      ...project.options,
      declaration: true,
      declarationMap: true,
      emitDeclarationOnly: true,
      skipLibCheck: true,
      rootDir: 'src',
      outDir: 'out',
    },
    files,
  }
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(config, null, 2))
}

function parseOptions(settings) {
  const options = { target: 'es2020', module: 'esnext' }
  for (const [k, text] of Object.entries(settings ?? {}).sort()) {
    const lk = k.toLowerCase()
    const raw = text.split(',').map(t => t.trim().replace(/;+$/, '')).filter(t => t && !t.startsWith('-') && !t.startsWith('!'))
    if (!raw.length) continue
    const last = raw.at(-1).toLowerCase()
    if (lk === 'strict') options.strict = last !== 'false'
    else if (lk === 'strictnullchecks') options.strictNullChecks = last !== 'false'
    else if (lk === 'stripinternal') options.stripInternal = last !== 'false'
    else if (lk === 'isolateddeclarations') options.isolatedDeclarations = last !== 'false'
    else if (lk === 'module' && (last === 'commonjs' || last === 'esnext' || last === 'es2015' || last === 'es2020' || last === 'es2022')) options.module = last
    else if (lk === 'jsx' && last !== '*') options.jsx = last === 'preserve' ? 'react' : last
  }
  return options
}

function buildProject(fixture) {
  if (fixture.error || fixture.symlinks) return null
  const files = {}
  let hasTs = false
  for (const u of fixture.files ?? []) {
    const name = u.name.replace(/^\//, '')
    if (!name || name.startsWith('/') || name.includes('..')) return null
    files[name] = u.source
    if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) hasTs = true
  }
  if (!hasTs) return null
  const options = parseOptions(fixture.options)
  if (Object.keys(files).some(f => f.endsWith('.tsx')) && !options.jsx) options.jsx = 'react'
  return { id: fixture.path, files, options }
}

const hash = s => createHash('sha256').update(s).digest('hex')

async function runOracleProject(project, workRoot) {
  const key = hash(JSON.stringify(project))
  const cacheFile = join(cacheRoot, key + '.json')
  if (existsSync(cacheFile)) return JSON.parse(readFileSync(cacheFile, 'utf8'))
  const dir = mkdtempSync(join(workRoot, 'o-'))
  try {
    writeProject(dir, project)
    const res = await runCompiler(tsgoBin, dir)
    const outputs = collectDeclOutputs(join(dir, 'out'))
    const result = { code: res.code, signal: res.signal, dts: outputs.dts, mapKeys: Object.keys(outputs.maps).sort() }
    writeFileSync(cacheFile, JSON.stringify(result))
    return result
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function verifyDtsWithTsgo(strict, gotKeys, gotDts, dir) {
  const vKey = hash(JSON.stringify({ strict, dts: gotKeys.map(k => [k, gotDts[k]]) }))
  const vCacheFile = join(cacheRoot, 'v-' + vKey + '.json')
  if (existsSync(vCacheFile)) return JSON.parse(readFileSync(vCacheFile, 'utf8'))
  const checkDir = join(dir, 'out')
  writeFileSync(join(checkDir, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { noEmit: true, skipLibCheck: false, target: 'es2020', module: 'esnext', strict },
    files: gotKeys,
  }))
  const verified = await runCompiler(tsgoBin, checkDir)
  const result = { ok: verified.code === 0, stdout: verified.code === 0 ? '' : verified.stdout.slice(0, 160) }
  writeFileSync(vCacheFile, JSON.stringify(result))
  return result
}

const work = mkdtempSync(join(tmpdir(), 'tsb-decl-'))
try {
  const split = buildReference('corpus')
  const invalid = new Set()
  const inventory = createHash('sha256')
  const prepared = []

  for (let i = 0; i < allDeclCases.length; i += 128) {
    const batch = allDeclCases.slice(i, i + 128)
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
  const totals = {
    inputs: prepared.length, checked: 0, exact: 0, normalized: 0,
    tsgoAccepted: 0, tsgoChecked: 0, mapsValid: 0, incomplete: 0, crashes: 0, skipped: 0,
  }
  const env = { ...process.env, TSB_LIB_DIR: libDir }
  const concurrency = Math.max(1, Math.min(16, availableParallelism()))
  let idx = 0

  async function worker() {
    while (idx < prepared.length) {
      const proj = prepared[idx++]
      const want = await runOracleProject(proj, work)
      const wantKeys = Object.keys(want.dts).sort()
      if (want.signal || wantKeys.length === 0) {
        totals.skipped++
        pending[proj.id] = 'S'
        continue
      }
      const dir = mkdtempSync(join(work, 'c-'))
      try {
        writeProject(dir, proj)
        const got = await runCompiler(tsbBin, dir, ['-p', 'tsconfig.json', '--pretty', 'false'], env)
        if (got.signal) {
          totals.crashes++
          pending[proj.id] = '!'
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
          if (details) console.error('CRASH', proj.id, got.code, got.stderr.slice(0, 200))
          continue
        }
        totals.checked++
        const { dts: gotDts, maps: gotMaps } = collectDeclOutputs(join(dir, 'out'))
        const gotKeys = Object.keys(gotDts).sort()
        if (JSON.stringify(wantKeys) !== JSON.stringify(gotKeys)) {
          pending[proj.id] = 'F'
          if (details) console.error('FILES', proj.id, 'want:', wantKeys, 'got:', gotKeys)
          continue
        }
        let allMapsOk = true
        for (const k of wantKeys) {
          const mapRaw = gotMaps[k + '.map']
          if (!mapRaw) { allMapsOk = false; continue }
          try {
            const parsed = JSON.parse(mapRaw)
            if (parsed.version !== 3 || !Array.isArray(parsed.sources) || typeof parsed.mappings !== 'string') allMapsOk = false
          } catch { allMapsOk = false }
        }
        if (allMapsOk) totals.mapsValid++

        let allExact = true
        let allNorm = true
        for (const k of wantKeys) {
          const w = want.dts[k].replaceAll('\r\n', '\n').trimEnd()
          const g = gotDts[k].replaceAll('\r\n', '\n').trimEnd()
          if (w !== g) allExact = false
          if (normalizeDts(w) !== normalizeDts(g)) {
            allNorm = false
            if (details) console.error('DIFF', proj.id, k, '\n  want:', normalizeDts(w).slice(0, 140), '\n  got :', normalizeDts(g).slice(0, 140))
            break
          }
        }
        if (allExact) totals.exact++
        if (allNorm) {
          totals.normalized++
        } else {
          pending[proj.id] = 'D'
        }
        // Independent tsgo verification of tsb-emitted .d.ts when source compiled cleanly in tsgo.
        if (want.code === 0) {
          totals.tsgoChecked++
          const verified = await verifyDtsWithTsgo(proj.options.strict ?? false, gotKeys, gotDts, dir)
          if (verified.ok) totals.tsgoAccepted++
          else if (details) console.error('TSGO-DTS-ERR', proj.id, verified.stdout)
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()))

  // Part 2: Downstream consumer type-check parity (tsgo consuming tsb-emitted .d.ts).
  const consumerDir = mkdtempSync(join(work, 'consumer-'))
  try {
    mkdirSync(join(consumerDir, 'lib/src'), { recursive: true })
    writeFileSync(join(consumerDir, 'lib/src/index.ts'), `
export interface Box<T> { readonly value: T; map<U>(fn: (v: T) => U): Box<U>; }
export class Store<T extends Record<string, unknown>> {
  constructor(private state: T) {}
  get<K extends keyof T>(key: K): T[K] { return this.state[key]; }
  /** @internal */
  _debug(): T { return this.state; }
}
export function box<T>(value: T): Box<T> {
  return { value, map: fn => box(fn(value)) };
}
export enum Mode { Fast = 'fast', Safe = 'safe' }
`)
    writeFileSync(join(consumerDir, 'lib/tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'es2022', module: 'esnext', strict: true, declaration: true,
        declarationMap: true, stripInternal: true, rootDir: 'src', outDir: 'dist',
      },
      include: ['src'],
    }))
    const buildRes = await runCompiler(tsbBin, join(consumerDir, 'lib'), ['-p', 'tsconfig.json', '--pretty', 'false'], env)
    assert.equal(buildRes.code, 0, 'tsb declaration build failed: ' + buildRes.stderr)
    const dts = readFileSync(join(consumerDir, 'lib/dist/index.d.ts'), 'utf8')
    assert.ok(!dts.includes('_debug'), '@internal method leaked into .d.ts')

    mkdirSync(join(consumerDir, 'app'), { recursive: true })
    writeFileSync(join(consumerDir, 'app/ok.ts'), `
import { box, Store, Mode } from '../lib/dist/index.js';
const b = box(42).map(n => n.toFixed(1));
const s: string = b.value;
const st = new Store({ count: 1, mode: Mode.Fast });
const n: number = st.get('count');
const m: Mode = st.get('mode');
export { s, n, m };
`)
    writeFileSync(join(consumerDir, 'app/tsconfig.json'), JSON.stringify({
      compilerOptions: { target: 'es2022', module: 'esnext', strict: true, noEmit: true },
      files: ['ok.ts'],
    }))
    const okRes = await runCompiler(tsgoBin, join(consumerDir, 'app'))
    assert.equal(okRes.code, 0, 'tsgo rejected valid consumer of tsb .d.ts: ' + okRes.stdout)

    writeFileSync(join(consumerDir, 'app/bad.ts'), `
import { box, Store } from '../lib/dist/index.js';
const wrong: number = box('hello').value;
const st = new Store({ count: 1 });
st.get('missing');
export { wrong };
`)
    writeFileSync(join(consumerDir, 'app/tsconfig.bad.json'), JSON.stringify({
      compilerOptions: { target: 'es2022', module: 'esnext', strict: true, noEmit: true },
      files: ['bad.ts'],
    }))
    const badRes = await runCompiler(tsgoBin, join(consumerDir, 'app'), ['-p', 'tsconfig.bad.json', '--pretty', 'false'])
    assert.equal(badRes.code, 2, 'tsgo should reject invalid consumer of tsb .d.ts')
    assert.match(badRes.stdout, /TS2322/)
    assert.match(badRes.stdout, /TS2345/)
  } finally {
    rmSync(consumerDir, { recursive: true, force: true })
  }

  const digest = inventory.digest('hex')
  console.log('Declaration (.d.ts) emit summary:', totals)
  printReasons('Not compiled by tsb', incompleteReasons)
  assert.equal(totals.crashes, 0, 'Compiler crashes detected during declaration emit')

  if (!prior && !record) throw Error('Missing declarations manifest ' + manifest + ' (run with --record)')
  if (prior) {
    assert.equal(prior.revision, revision)
    assert.equal(prior.digest, digest)
    const regressions = emitRegressions(prior.pending, pending, record)
    assert.deepEqual(regressions, [], 'Declaration emit regressions: ' + JSON.stringify(regressions.slice(0, 15)))
  }
  if (record) writeLedger(manifest, digest, pending)
} finally {
  rmSync(work, { recursive: true, force: true })
}
