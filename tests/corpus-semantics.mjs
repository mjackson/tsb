// Differential semantic checking across the entire pinned TypeScript 7.1.2
// conformance/ (5,948) and compiler/ (7,265) suites against tsgo.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import { buildReference, git, read, revision } from './upstream.mjs'
import { bounds, buildDriver, sources } from './virtual.mjs'

const root = 'tsc/testdata/tests/cases/'
const listing = git('ls-tree', '-rz', revision, root + 'compiler', root + 'conformance')
const allCases = listing.split('\0').filter(line => /\.tsx?$/.test(line)).map(line => {
  const [metadata, file] = line.split('\t')
  return { id: metadata.split(' ')[2], path: file.slice(root.length) }
})
assert.equal(allCases.filter(c => c.path.startsWith('conformance/')).length, 5948)
assert.equal(allCases.filter(c => c.path.startsWith('compiler/')).length, 7265)

const dir = resolve('.cache/corpus-semantics')
const oracleCache = resolve('.cache/corpus-semantics-' + revision)
mkdirSync(dir, { recursive: true })
mkdirSync(oracleCache, { recursive: true })
const manifest = 'tests/corpus-semantics-pending.json'
const prior = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : undefined
const record = process.argv.includes('--record')
const details = process.argv.includes('--details')
const filterPrefix = process.argv.find(a => a.startsWith('--suite='))?.slice('--suite='.length)
const cases = filterPrefix ? allCases.filter(c => c.path.startsWith(filterPrefix)) : allCases

const hash = data => createHash('sha256').update(data).digest('hex')
const oracleID = hash(readFileSync('tests/corpus-semantics.go'))
const libDir = resolve('.cache/tsb-lib')

const optionNames = [
  'strict', 'target', 'module', 'moduleResolution', 'allowJs', 'checkJs', 'jsx', 'jsxFactory',
  'jsxFragmentFactory', 'jsxImportSource', 'lib', 'noLib', 'strictNullChecks',
  'strictFunctionTypes', 'strictPropertyInitialization', 'strictBindCallApply', 'noImplicitAny',
  'noImplicitThis', 'skipLibCheck', 'declaration', 'noEmitOnError', 'noEmit', 'outDir',
  'declarationMap', 'sourceMap', 'useUnknownInCatchVariables', 'useDefineForClassFields',
  'experimentalDecorators', 'emitDecoratorMetadata', 'allowUnreachableCode', 'allowUnusedLabels',
  'noUnusedLocals', 'noUnusedParameters', 'noImplicitReturns', 'noImplicitOverride',
  'noFallthroughCasesInSwitch', 'noPropertyAccessFromIndexSignature', 'noUncheckedIndexedAccess',
  'exactOptionalPropertyTypes', 'alwaysStrict', 'esModuleInterop', 'allowSyntheticDefaultImports',
  'isolatedModules', 'verbatimModuleSyntax', 'erasableSyntaxOnly', 'importHelpers',
  'skipDefaultLibCheck', 'ignoreDeprecations', 'downlevelIteration', 'noEmitHelpers',
  'resolveJsonModule', 'allowImportingTsExtensions', 'rewriteRelativeImportExtensions',
  'preserveConstEnums', 'moduleDetection', 'customConditions', 'types',
]

function parseOptions(settings) {
  const options = { skipLibCheck: true }
  for (const [k, text] of Object.entries(settings ?? {}).sort()) {
    const name = optionNames.find(n => n.toLowerCase() === k.toLowerCase())
    if (!name) continue
    const raw = text.split(',').map(t => t.trim().replace(/;+$/, '')).filter(t => t && !t.startsWith('-') && !t.startsWith('!'))
    if (!raw.length) continue
    if (name === 'lib' || name === 'types' || name === 'customConditions') {
      options[name] = raw.map(t => t.toLowerCase())
      continue
    }
    if (name === 'outDir' || name === 'jsxFactory' || name === 'jsxFragmentFactory' || name === 'jsxImportSource') {
      options[name] = raw.at(-1)
      continue
    }
    const last = raw.at(-1).toLowerCase()
    if (last === '*') {
      if (name === 'target') options[name] = 'es2015'
      else if (name !== 'module' && name !== 'moduleResolution' && name !== 'jsx') options[name] = true
    } else if (last === 'true') options[name] = true
    else if (last === 'false') options[name] = false
    else if (name === 'target' && last === 'es6') options[name] = 'es2015'
    else if (name === 'target' && last === 'es7') options[name] = 'es2016'
    else options[name] = last
  }
  return options
}

function buildProject(fixture) {
  if (fixture.error || fixture.symlinks) return { skip: fixture.error ? 'split-error' : 'symlinks' }
  const entries = new Map()
  const roots = []
  for (const unit of fixture.files ?? []) {
    if (unit.excluded) continue
    const name = unit.name.replace(/^\//, '')
    if (!name || name.startsWith('/') || name.includes('..')) return { skip: 'invalid-path' }
    entries.set(name, unit.source)
    if (/\.[cm]?[jt]sx?$/.test(name) || name.endsWith('.json')) {
      if (!name.endsWith('/package.json') && name !== 'package.json') roots.push(name)
    }
  }
  if (!roots.length) return { skip: 'no-roots' }
  for (const source of [...entries.values()]) {
    for (const [, name] of source.matchAll(/<reference path="\/(\.lib\/[\w.-]+)"/g)) {
      try { entries.set(name, read('tests/' + name.slice(1))) } catch { return { skip: 'missing-lib' } }
    }
  }
  const files = Object.fromEntries(entries)
  const uniqueRoots = [...new Set(roots)]
  const options = parseOptions(fixture.options)
  return { project: { id: fixture.path, files, roots: uniqueRoots, options } }
}

function runOracleBatch(oracle, batchProjects) {
  const input = JSON.stringify(batchProjects)
  const key = hash(oracleID + input)
  const cachePath = join(oracleCache, key + '.jsonl')
  if (existsSync(cachePath)) {
    const rows = readFileSync(cachePath, 'utf8').trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line))
    if (rows.length === batchProjects.length) return rows
  }
  const res = spawnSync(oracle, [], { maxBuffer: 256 * 1024 * 1024, timeout: 120000, input, encoding: 'utf8' })
  if (!res.error && !res.signal && res.status === 0) {
    const rows = res.stdout.trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line))
    if (rows.length === batchProjects.length) {
      writeFileSync(cachePath, res.stdout)
      return rows
    }
  }
  if (batchProjects.length === 1) {
    const row = { id: batchProjects[0].id, configError: 'oracle-panic' }
    writeFileSync(cachePath, JSON.stringify(row) + '\n')
    return [row]
  }
  const mid = Math.floor(batchProjects.length / 2)
  const rows = [
    ...runOracleBatch(oracle, batchProjects.slice(0, mid)),
    ...runOracleBatch(oracle, batchProjects.slice(mid)),
  ]
  writeFileSync(cachePath, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  return rows
}

function encodeCandidateBatch(batchProjects) {
  return batchProjects.map(p => {
    const rootSet = new Set(p.roots)
    const config = JSON.stringify({ compilerOptions: p.options })
    const items = [[config]]
    for (const [name, source] of Object.entries(p.files)) {
      items.push(['/' + name, source, rootSet.has(name) ? '1' : '0'])
    }
    return items
  })
}

function runCandidateBatchSync(binary, work, tag, batchProjects) {
  const inputFile = join(work, `batch-${tag}.json`)
  writeFileSync(inputFile, JSON.stringify(encodeCandidateBatch(batchProjects)))
  const res = spawnSync(binary, [inputFile, libDir], { maxBuffer: 256 * 1024 * 1024, timeout: 60000, encoding: 'utf8' })
  if (!res.error && !res.signal && res.status === 0) {
    const rows = res.stdout.trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line))
    if (rows.length === batchProjects.length) return rows
  }
  if (batchProjects.length === 1) {
    return [{ status: 2, error: res.signal || res.error?.message || res.stderr.slice(0, 200) || `exit ${res.status}` }]
  }
  const mid = Math.floor(batchProjects.length / 2)
  return [
    ...runCandidateBatchSync(binary, work, tag + 'a', batchProjects.slice(0, mid)),
    ...runCandidateBatchSync(binary, work, tag + 'b', batchProjects.slice(mid)),
  ]
}

function runCandidateBatchAsync(binary, work, tag, batchProjects) {
  return new Promise(resolvePromise => {
    const inputFile = join(work, `batch-${tag}.json`)
    writeFileSync(inputFile, JSON.stringify(encodeCandidateBatch(batchProjects)))
    const child = spawn(binary, [inputFile, libDir], { stdio: ['ignore', 'pipe', 'pipe'] })
    const chunks = []
    const errChunks = []
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000)
    child.stdout.on('data', d => chunks.push(d))
    child.stderr.on('data', d => errChunks.push(d))
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      if (!signal && code === 0) {
        const rows = Buffer.concat(chunks).toString('utf8').trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line))
        if (rows.length === batchProjects.length) return resolvePromise(rows)
      }
      resolvePromise(runCandidateBatchSync(binary, work, tag + 'r', batchProjects))
    })
  })
}

function compareProject(want, got) {
  if (want.configError) return { code: 'S', detail: 'oracle-config:' + want.configError }
  if (got.status === 3) return { code: 'I', detail: got.incomplete }
  if (got.status !== 0) return { code: '!', detail: got.error }
  let diagDiff, typeDiff
  for (const [name, expected] of Object.entries(want.files ?? {})) {
    const rawTrace = got.files?.['/' + name] ?? ''
    const lines = rawTrace.split('\n').filter(Boolean)
    const gotDiags = lines.filter(l => /^(error|syntax) /.test(l)).sort()
    const gotTypes = lines.filter(l => !/^(error|syntax) /.test(l)).sort()
    const wantDiags = expected.diagnostics ?? []
    const wantTypes = expected.types ?? []
    if (!diagDiff) {
      for (let i = 0; i < Math.max(wantDiags.length, gotDiags.length); i++) {
        if (wantDiags[i] !== gotDiags[i]) { diagDiff = { file: name, want: wantDiags[i], got: gotDiags[i] }; break }
      }
    }
    if (!typeDiff) {
      for (let i = 0; i < Math.max(wantTypes.length, gotTypes.length); i++) {
        if (wantTypes[i] !== gotTypes[i]) { typeDiff = { file: name, want: wantTypes[i], got: gotTypes[i] }; break }
      }
    }
  }
  const code = diagDiff ? (typeDiff ? 'X' : 'D') : (typeDiff ? 'T' : '.')
  return { code, diagDiff, typeDiff }
}

function suiteOf(path) {
  if (path.startsWith('compiler/')) return 'compiler'
  const parts = path.split('/')
  return parts.length > 2 ? parts[0] + '/' + parts[1] : 'conformance'
}

const work = mkdtempSync(join(dir, 'work-'))
try {
  const split = buildReference('corpus')
  const oracle = buildReference('corpus-semantics')
  const binary = buildDriver(work, 'corpus-semantics')
  const invalid = new Set()
  const inventory = createHash('sha256')
  const pending = {}
  const totals = {
    inputs: cases.length, checked: 0, matched: 0, diagnosticsMatched: 0, typesMatched: 0,
    incomplete: 0, crashes: 0, skipped: 0,
  }
  const bySuite = new Map()
  const bump = (suite, field) => {
    let s = bySuite.get(suite)
    if (!s) { s = { total: 0, checked: 0, matched: 0, diag: 0, types: 0, incomplete: 0, crashes: 0, skipped: 0 }; bySuite.set(suite, s) }
    s[field]++
  }

  // Split all fixtures into virtual projects first.
  const prepared = []
  for (let i = 0; i < cases.length; i += 256) {
    const batch = cases.slice(i, i + 256)
    const pairs = sources(batch, invalid)
    const rows = execFileSync(split, ['--split'], { ...bounds, input: JSON.stringify(pairs), encoding: 'utf8' }).trimEnd().split('\n')
    assert.equal(rows.length, batch.length)
    for (let j = 0; j < rows.length; j++) {
      const path = batch[j].path
      const suite = suiteOf(path)
      bump(suite, 'total')
      if (invalid.has(path)) {
        inventory.update(path + ':invalid\n')
        totals.skipped++
        bump(suite, 'skipped')
        pending[path] = 'S'
        continue
      }
      const fixture = JSON.parse(rows[j])
      const built = buildProject(fixture)
      if (built.skip) {
        inventory.update(path + ':' + built.skip + '\n')
        totals.skipped++
        bump(suite, 'skipped')
        pending[path] = 'S'
      } else {
        inventory.update(path + ':' + Object.keys(built.project.files).sort().join(',') + '\n')
        prepared.push(built.project)
      }
    }
  }

  // Process batches in parallel across workers.
  const batchSize = 64
  const batches = []
  for (let i = 0; i < prepared.length; i += batchSize) batches.push(prepared.slice(i, i + batchSize))
  const concurrency = Math.max(1, Math.min(8, availableParallelism()))
  const sampleMismatches = []

  let nextIdx = 0
  let completed = 0
  async function worker(wid) {
    while (nextIdx < batches.length) {
      const bi = nextIdx++
      const bp = batches[bi]
      const wantRows = runOracleBatch(oracle, bp)
      const gotRows = await runCandidateBatchAsync(binary, work, `${wid}-${bi}`, bp)
      for (let k = 0; k < bp.length; k++) {
        const path = bp[k].id
        const suite = suiteOf(path)
        const cmp = compareProject(wantRows[k], gotRows[k])
        if (cmp.code === 'S') {
          totals.skipped++
          bump(suite, 'skipped')
          pending[path] = 'S'
          continue
        }
        totals.checked++
        bump(suite, 'checked')
        if (cmp.code === '.') {
          totals.matched++
          totals.diagnosticsMatched++
          totals.typesMatched++
          bump(suite, 'matched')
          bump(suite, 'diag')
          bump(suite, 'types')
        } else {
          pending[path] = cmp.code
          if (cmp.code === 'D') { totals.typesMatched++; bump(suite, 'types') }
          else if (cmp.code === 'T') { totals.diagnosticsMatched++; bump(suite, 'diag') }
          else if (cmp.code === 'I') { totals.incomplete++; bump(suite, 'incomplete') }
          else if (cmp.code === '!') { totals.crashes++; bump(suite, 'crashes') }
          if (cmp.code === '!' || sampleMismatches.length < 20000) sampleMismatches.push({ path, code: cmp.code, diagDiff: cmp.diagDiff, typeDiff: cmp.typeDiff, detail: cmp.detail })
          if (details) console.error(path, cmp.code, JSON.stringify(cmp.diagDiff || cmp.typeDiff || cmp.detail))
        }
      }
      completed += bp.length
      if (completed % 1024 < batchSize || completed === prepared.length) {
        console.log(`Checked ${completed} / ${prepared.length} projects (matched: ${totals.matched}, diags: ${totals.diagnosticsMatched}, crashes: ${totals.crashes})`)
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)))

  const digest = inventory.digest('hex')
  const suiteReport = Object.fromEntries([...bySuite.entries()].sort((a, b) => b[1].total - a[1].total))
  const report = {
    revision,
    head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    totals,
    suites: suiteReport,
    sampleMismatches,
    digest,
  }
  writeFileSync(join(dir, 'latest.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('\nFull corpus semantic summary:', totals)
  console.log('\nTop suites:')
  for (const [name, s] of Object.entries(suiteReport).slice(0, 20)) {
    const pct = s.checked ? ((100 * s.matched) / s.checked).toFixed(1) : '0.0'
    const dpct = s.checked ? ((100 * s.diag) / s.checked).toFixed(1) : '0.0'
    console.log(`  ${name.padEnd(32)} matched ${String(s.matched).padStart(5)}/${String(s.checked).padEnd(5)} (${pct.padStart(5)}%)  diags ${dpct.padStart(5)}%  skip:${s.skipped}  crash:${s.crashes}`)
  }

  if (!filterPrefix) {
    assert.equal(totals.crashes, 0, 'Compiler crashes detected in corpus-semantics: ' + JSON.stringify(sampleMismatches.filter(m => m.code === '!').slice(0, 10)))
    if (!prior && !record) throw Error('Missing regression manifest ' + manifest + ' (run with --record)')
    if (prior) {
      assert.equal(prior.revision, revision)
      assert.equal(prior.digest, digest)
      const regressions = []
      for (const [path, code] of Object.entries(pending)) {
        const old = prior.pending[path] ?? '.'
        if (code === old || code === '.' || old === 'I' || old === 'S' || (old === 'X' && code !== 'I' && code !== '!')) continue
        regressions.push([path, old, code])
      }
      assert.deepEqual(regressions, [], 'Corpus semantic regressions: ' + JSON.stringify(regressions.slice(0, 15)))
    }
    if (record) writeFileSync(manifest, JSON.stringify({ revision, digest, pending }, null, 2) + '\n')
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
