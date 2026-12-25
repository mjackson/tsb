// Differential semantic checking across the entire pinned TypeScript 7.1.2
// conformance/ (5,948) and compiler/ (7,265) suites against tsgo, in every
// configuration that upstream's own runner uses.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import { buildReference, countReason, git, printReasons, read, revision, writeLedger } from './upstream.mjs'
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
const cases = filterPrefix === undefined ? allCases : allCases.filter(c => filterPrefix && c.path.startsWith(filterPrefix))
assert(cases.length, `--suite=${filterPrefix} selects no fixture; it takes the start of a path, such as compiler/genericRestTypes`)

const hash = data => createHash('sha256').update(data).digest('hex')
const oracleID = hash(readFileSync('tests/corpus-semantics.go'))
const libDir = resolve('.cache/tsb-lib')

const libSources = {}
const libSource = name => libSources[name] ??= read('tests/lib/' + name)

function spawnOracle(oracle, input) {
  return new Promise(resolvePromise => {
    const child = spawn(oracle, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    const chunks = []
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000)
    child.stdout.on('data', d => chunks.push(d))
    child.stderr.on('data', () => {})
    child.on('error', err => {
      clearTimeout(timer)
      resolvePromise({ error: err })
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolvePromise({ status: code, signal, stdout: Buffer.concat(chunks).toString('utf8') })
    })
    child.stdin.end(input)
  })
}

async function runOracleBatch(oracle, batchProjects) {
  const input = JSON.stringify(batchProjects)
  const key = hash(oracleID + input)
  const cachePath = join(oracleCache, key + '.jsonl')
  if (existsSync(cachePath)) {
    const rows = readFileSync(cachePath, 'utf8').trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line))
    if (rows.length === batchProjects.length) return rows
  }
  const res = await spawnOracle(oracle, input)
  if (!res.error && !res.signal && res.status === 0) {
    const rows = res.stdout.trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line))
    if (rows.length === batchProjects.length) {
      writeFileSync(cachePath, res.stdout)
      return rows
    }
  }
  if (batchProjects.length === 1) {
    const row = { id: batchProjects[0].id, error: 'the reference compiler crashed' }
    writeFileSync(cachePath, JSON.stringify(row) + '\n')
    return [row]
  }
  const mid = Math.floor(batchProjects.length / 2)
  const rows = [
    ...(await runOracleBatch(oracle, batchProjects.slice(0, mid))),
    ...(await runOracleBatch(oracle, batchProjects.slice(mid))),
  ]
  writeFileSync(cachePath, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  return rows
}

function encodeCandidateBatch(batchProjects) {
  return JSON.stringify(batchProjects.map(({ config, files, links, noConfig }) => ({ config, files, links: links ?? {}, noConfig: noConfig ?? false })))
}

function runCandidateBatchSync(binary, work, tag, batchProjects) {
  const inputFile = join(work, `batch-${tag}.json`)
  writeFileSync(inputFile, encodeCandidateBatch(batchProjects))
  const res = spawnSync(binary, ['--corpus-semantics', inputFile, libDir], { maxBuffer: 256 * 1024 * 1024, timeout: 60000, encoding: 'utf8' })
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
    writeFileSync(inputFile, encodeCandidateBatch(batchProjects))
    const child = spawn(binary, ['--corpus-semantics', inputFile, libDir], { stdio: ['ignore', 'pipe', 'pipe'] })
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

// What the reference reports besides errors in files, where tsb stops instead.
function globalErrors({ files }) {
  const codes = files?.['']?.diagnostics.map(line => 'TS' + line.split(' ')[1]) ?? []
  return codes.length ? 'tsc reports ' + [...new Set(codes)].join(', ') : 'tsc reports no such error'
}

function compareProject(want, got) {
  // A crash counts even when there is nothing to compare with.
  if (got.status !== 0 && got.status !== 3) return { code: '!', detail: got.error }
  if (want.error) return { code: 'S', detail: want.error }
  if (got.status === 3) return { code: 'I', detail: `${got.incomplete.split('\n')[0]} [${globalErrors(want)}]` }
  const wantFiles = want.files ?? {}
  let diagDiff, typeDiff, globalMatched = true
  for (const name of new Set([...Object.keys(wantFiles), ...Object.keys(got.files)])) {
    const expected = wantFiles[name] ?? {}
    const lines = (got.files[name] ?? '').split('\n').filter(Boolean)
    const gotDiags = lines.filter(l => /^(error|syntax) /.test(l)).sort()
    const gotTypes = lines.filter(l => !/^(error|syntax) /.test(l)).sort()
    const wantDiags = expected.diagnostics ?? []
    const wantTypes = expected.types ?? []
    if (!name) globalMatched = wantDiags.join() === gotDiags.join()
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
  return { code, diagDiff, typeDiff, globalMatched }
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
  const binary = buildDriver()
  const invalid = new Set()
  const inventory = createHash('sha256')
  const pending = {}
  // Upstream has fixtures that its own runner never compiles. They are still
  // useful, but are not part of its suite, so count them apart.
  const newGroup = () => ({
    totals: {
      inputs: 0, fixtures: 0, fixturesMatched: 0, checked: 0, matched: 0, diagnosticsMatched: 0, typesMatched: 0,
      incomplete: 0, crashes: 0, skipped: 0, globalErrors: 0, globalErrorsMatched: 0,
    },
    suites: {}, sampleMismatches: [], incompleteReasons: {}, skippedReasons: {},
  })
  const upstream = newGroup()
  const notUpstream = newGroup()
  const groupOf = {}
  const projectsOf = new Map()
  const bump = (path, field) => {
    const s = groupOf[path].suites[suiteOf(path)] ??= { total: 0, checked: 0, matched: 0, diag: 0, types: 0, incomplete: 0, crashes: 0, skipped: 0 }
    s[field]++
  }
  const skip = (path, reason) => {
    pending[path] = 'S'
    groupOf[path].totals.skipped++
    bump(path, 'skipped')
    countReason(groupOf[path].skippedReasons, reason, path)
  }

  const prepared = []
  for (let i = 0; i < cases.length; i += 256) {
    const batch = cases.slice(i, i + 256)
    const pairs = sources(batch, invalid)
    const rows = execFileSync(split, ['--projects'], { ...bounds, input: JSON.stringify(pairs), encoding: 'utf8' }).trimEnd().split('\n')
    assert.equal(rows.length, batch.length)
    for (let j = 0; j < rows.length; j++) {
      const path = batch[j].path
      // Every configuration that upstream runs is a project, under its name there.
      for (const project of JSON.parse(rows[j])) {
        if (project.configuration) project.id += ` (${project.configuration})`
        const group = groupOf[project.id] = project.skipped ? notUpstream : upstream
        group.totals.inputs++
        bump(project.id, 'total')
        if (!projectsOf.has(path)) projectsOf.set(path, [])
        projectsOf.get(path).push(project.id)
        if (invalid.has(path)) {
          inventory.update(project.id + ':invalid\n')
          skip(project.id, 'the source is not valid UTF-8')
        } else if (project.error) {
          inventory.update(project.id + ':' + project.error + '\n')
          skip(project.id, project.error)
        } else {
          inventory.update(JSON.stringify(project) + '\n')
          for (const name of project.libFiles ?? []) project.files['/.lib/' + name] = libSource(name)
          prepared.push(project)
        }
      }
    }
  }

  // Process batches in parallel across workers.
  const batchSize = 64
  const batches = []
  for (let i = 0; i < prepared.length; i += batchSize) batches.push(prepared.slice(i, i + batchSize))
  const concurrency = Math.max(1, Math.min(8, availableParallelism()))

  let nextIdx = 0
  let completed = 0
  async function worker(wid) {
    while (nextIdx < batches.length) {
      const bi = nextIdx++
      const bp = batches[bi]
      const wantRows = await runOracleBatch(oracle, bp)
      const gotRows = await runCandidateBatchAsync(binary, work, `${wid}-${bi}`, bp)
      for (let k = 0; k < bp.length; k++) {
        const path = bp[k].id
        const { totals, sampleMismatches, incompleteReasons } = groupOf[path]
        const cmp = compareProject(wantRows[k], gotRows[k])
        if (cmp.code === 'S') {
          skip(path, cmp.detail)
          continue
        }
        if (wantRows[k].files?.['']) {
          totals.globalErrors++
          if (cmp.globalMatched) totals.globalErrorsMatched++
        }
        totals.checked++
        bump(path, 'checked')
        if (cmp.code === '.') {
          totals.matched++
          bump(path, 'matched')
        } else {
          pending[path] = cmp.code
          sampleMismatches.push({ path, ...cmp })
          if (details) console.error(path, cmp.code, JSON.stringify(cmp.diagDiff || cmp.typeDiff || cmp.detail))
        }
        if (cmp.code === '.' || cmp.code === 'T') { totals.diagnosticsMatched++; bump(path, 'diag') }
        if (cmp.code === '.' || cmp.code === 'D') { totals.typesMatched++; bump(path, 'types') }
        if (cmp.code === 'I') {
          totals.incomplete++
          bump(path, 'incomplete')
          countReason(incompleteReasons, cmp.detail, path)
        }
        if (cmp.code === '!') { totals.crashes++; bump(path, 'crashes') }
      }
      completed += bp.length
      if (completed % 1024 < batchSize || completed === prepared.length) {
        console.log(`Checked ${completed} / ${prepared.length} projects`)
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)))

  for (const names of projectsOf.values()) {
    const { totals } = groupOf[names[0]]
    totals.fixtures++
    if (names.every(name => !pending[name])) totals.fixturesMatched++
  }

  const digest = inventory.digest('hex')
  for (const group of [upstream, notUpstream]) {
    group.suites = Object.fromEntries(Object.entries(group.suites).sort((a, b) => b[1].total - a[1].total))
  }
  const report = {
    revision,
    head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    ...upstream,
    notUpstream,
    digest,
  }
  writeFileSync(join(dir, 'latest.json'), JSON.stringify(report, null, 2) + '\n')
  for (const [title, group] of [["Fixtures upstream's runner compiles", upstream], ["Fixtures upstream's runner skips", notUpstream]]) {
    console.log('\n' + title + ':', group.totals)
    printReasons('Not checked by tsb', group.incompleteReasons)
    printReasons('Nothing to compare with', group.skippedReasons)
    console.log('\nTop suites:')
    for (const [name, s] of Object.entries(group.suites).slice(0, 20)) {
      const pct = s.checked ? ((100 * s.matched) / s.checked).toFixed(1) : '0.0'
      const dpct = s.checked ? ((100 * s.diag) / s.checked).toFixed(1) : '0.0'
      console.log(`  ${name.padEnd(32)} matched ${String(s.matched).padStart(5)}/${String(s.checked).padEnd(5)} (${pct.padStart(5)}%)  diags ${dpct.padStart(5)}%  skip:${s.skipped}  crash:${s.crashes}`)
    }
  }

  if (filterPrefix === undefined) {
    const crashes = [upstream, notUpstream].flatMap(group => group.sampleMismatches.filter(m => m.code === '!'))
    assert.deepEqual(crashes, [], 'Compiler crashes detected in corpus-semantics')
    if (!prior && !record) throw Error('Missing regression manifest ' + manifest + ' (run with --record)')
    if (prior) {
      assert.equal(prior.revision, revision)
      assert.equal(prior.digest, digest)
      const regressions = { upstream: [], notUpstream: [] }
      for (const [path, code] of Object.entries(pending)) {
        const old = prior.pending[path] ?? '.'
        if (code === old || code === '.' || old === 'I' || old === 'S' || (old === 'X' && code !== 'I' && code !== '!')) continue
        regressions[groupOf[path] === upstream ? 'upstream' : 'notUpstream'].push([path, old, code])
      }
      assert.deepEqual(regressions, { upstream: [], notUpstream: [] }, 'Corpus semantic regressions')
    }
    if (record) writeLedger(manifest, digest, pending)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
