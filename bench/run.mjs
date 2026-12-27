// All timing happens inside each native runner. Node prepares and verifies
// fixtures, alternates implementations and summarizes the returned samples.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync,
  rmSync, writeFileSync } from 'node:fs'
import { arch, cpus, platform } from 'node:os'
import { join, resolve } from 'node:path'
import { buildReference, git, inputs, revision, version } from '../tests/upstream.mjs'
import { compareProgram } from '../tests/program-compare.mjs'

const cache = resolve('.cache/bench')
const smoke = process.argv.includes('--smoke')
const rounds = smoke ? 1 : Number(process.env.BENCH_ROUNDS ?? 8)
const warmup = 3
const save = smoke ? undefined : process.env.SAVE
const compare = smoke ? undefined : process.env.COMPARE
const budgetAlloc = process.env.BUDGET_ALLOC != null ? Number(process.env.BUDGET_ALLOC) : undefined
const budgetBytes = process.env.BUDGET_BYTES != null ? Number(process.env.BUDGET_BYTES) : undefined
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 100) throw Error('Set BENCH_ROUNDS between 1 and 100')
for (const key of [save, compare]) {
  if (key && !/^[a-zA-Z0-9_-]+$/.test(key)) throw Error('Use letters, numbers, - or _ in benchmark names')
}
const blood = process.env.BLOOD || 'blood'
const compiler = blood.includes('/') ? resolve(blood) : blood
const tools = { scan: 'scanner', parse: 'parser', bind: 'binder', check: 'checker' }
const front = ['scan', 'parse', 'bind']
// A checkout before the checker lands can still benchmark the front end.
const withChecker = existsSync('tests/checker.go')
if (!withChecker) delete tools.check
const all = withChecker ? [...front, 'check', 'analyze'] : front
const withProgram = withChecker && existsSync('src/program.blood')
const withSession = withProgram && existsSync('src/session.blood')
const driver = readFileSync('bench/main.blood.in', 'utf8')
  .replace('    // CHECK_PASS', () =>
    (withProgram ? readFileSync('bench/program.blood.in', 'utf8') : '') +
    (withChecker ? readFileSync('bench/check.blood.in', 'utf8').trimEnd() : '    fail Unsupported { at: 0 }'))
  .replace('// SESSION_HELPERS', () => withSession ? readFileSync('bench/session.blood.in', 'utf8').trimEnd() : '')
  .replace('    // SESSION_DISPATCH', () => withSession
    ? '    if args[0] == "edit-body" || args[0] == "edit-api" {\n' +
      '        samples = run_session_bench(args[0], text, rounds) ?? { return 3 }\n' +
      '    }'
    : '')
const functions = n => Array.from({ length: n }, (_, i) =>
  `export function scale${i}(value: number): number { const x = value * 2; return x + 1; }\n`).join('')
const workloads = [
  ['real-source', inputs('conformance/parser/ecmascript5/parserRealSource11.ts')[0].source, front],
  ['1k-functions', functions(1000), all],
  ['5k-functions', functions(5000), all],
  ['10k-updates', 'function sum(a: number, b: number) {\nlet total = 0;\n' +
    'total = total + a * b;\n'.repeat(10000) + 'return total;\n}\n', front],
  ['records', Array.from({ length: 400 }, (_, i) =>
    `interface Point${i} { x: number; y: number }\n` +
    `const p${i}: Point${i} = { x: 42, y: 1 };\nconst v${i} = p${i}.x + p${i}.y;\n` +
    (i % 10 ? '' : `const bad${i}: string = v${i};\n`)).join(''), all],
  ['generic-boxes', 'interface Box<T> { value: T }\n' +
    'function unbox<T>(box: Box<T>): T { return box.value; }\n' +
    Array.from({ length: 600 }, (_, i) => {
      const type = i % 2 ? 'string' : 'number'
      const value = i % 2 ? "'item" + i + "'" : String(i)
      return `const box${i}: Box<${type}> = { value: ${value} };\nconst out${i} = unbox(box${i});\n`
    }).join(''), all],
]

function sharedImports(n) {
  const files = { 'main.ts': '', 'core.ts':
    'export interface Box<T> { value: T }\nexport function read<T>(box: Box<T>): T { return box.value; }\n' }
  for (let i = 0; i < n; i++) {
    files['main.ts'] += `import { result as v${i} } from './m${i}';\n`
    files['m' + i + '.ts'] = "import { type Box, read } from './core.js';\n" +
      Array.from({ length: 8 }, (_, j) => `const box${j}: Box<number> = { value: ${i+j} }; const x${j} = read(box${j});\n`).join('') +
      'export const result = x0 + x7;\n' + (i % 8 ? '' : 'const wrong: string = result;\n')
  }
  files['main.ts'] += `export const sum = v0 + v${n - 1};\n`
  return files
}

function importChain(n) {
  const files = { 'main.ts': "export { value } from './link0';\n" }
  for (let i = 0; i < n; i++) {
    files['link' + i + '.ts'] = i + 1 === n ? 'export const value = 0;\n'
      : `import { value as prev } from './link${i+1}';\nexport const value = prev + 1;\n`
  }
  return files
}

// Resolve once from the pinned tree, before any timers. Each timed
// compiler receives byte-identical declaration files and application files.
function declarations(libs) {
  const seen = new Set()
  const files = {}
  function visit(name) {
    if (seen.has(name)) return
    seen.add(name)
    const file = 'lib.' + name + '.d.ts'
    const text = git('show', revision + ':tsc/internal/bundled/libs/' + file)
    for (const match of text.matchAll(/^\s*\/\/\/\s*<reference lib="([^"]+)"/gm)) visit(match[1])
    files[file] = text
  }
  libs.forEach(visit)
  return files
}

function sessionEdits(files, n) {
  const target = 'm' + (n - 1) + '.ts'
  const base = files[target]
  const bodyA = base + 'const bodyDelta = x1 + x2;\nconst bodyBad: string = bodyDelta;\n'
  const bodyB = base + 'const bodyDelta: number = x1 + x3 + 1;\n'
  const apiA = base.replace('export const result = x0 + x7;\n', 'export const result: boolean = x0 > x7;\n')
  const apiB = base.replace('export const result = x0 + x7;\n', 'export const result: number = x0 + x7 + 1;\n')
  if (bodyA === base || bodyB === base || bodyA === bodyB || apiA === base || apiB === base || apiA === apiB) {
    throw Error(`Invalid non-mutating session edits for ${target}`)
  }
  return [
    ['edit-body', target, bodyA, bodyB, true],
    ['edit-api', target, apiA, apiB, false],
  ]
}

const sessionWorkloads = []
if (withProgram) {
  workloads.push(['shared-128', sharedImports(128), ['linked', 'project']],
    ['chain-256', importChain(256), ['linked', 'project']])
  if (withSession) {
    workloads.push(['shared-512', sharedImports(512), ['project']])
    sessionWorkloads.push(['shared-128', 128], ['shared-512', 512])
  }
  if (existsSync('src/program/libraries.blood')) {
    for (const [name, libs] of [['es5-128', ['es5']], ['dom-128', ['es2015', 'dom']]]) {
      const files = sharedImports(128)
      files['main.ts'] += 'export const rounded = Math.floor(sum);\n'
      if (libs.includes('dom')) files['main.ts'] += 'export const node = document.createElement("a");\n'
      const library = declarations(libs)
      workloads.push([name, files, ['linked', 'project'], libs, library])
      if (libs.includes('dom')) {
        // Exercise actual inherited and merged members after overload
        // selection, including one intentional application type error.
        const main = files['main.ts'] +
          'const anchor: {href: string} = node;\n' +
          'export const color = node.style.color;\n' +
          'export const count = node.children.length;\n' +
          'const wrongLink: number = node.href;\n'
        workloads.push(['dom-members', {...files, 'main.ts':main}, ['linked','project'], libs, library])
      }
    }
  }
}

function run(cmd, args, cwd, statuses = [0], timeout = 120_000) {
  const r = spawnSync(cmd, args, {
    cwd, encoding: 'utf8', env: { ...process.env, GOMAXPROCS: '1' },
    timeout, maxBuffer: 64 * 1024 * 1024,
  })
  if (r.error) throw r.error
  if (!statuses.includes(r.status)) {
    throw Error(`${cmd} ${args.join(' ')} exited ${r.signal ?? r.status}\n${r.stderr || r.stdout.slice(0, 1500)}`)
  }
  return r.stdout.trimEnd()
}

const digest = data => createHash('sha256').update(data).digest('hex')
const baseline = name => join(cache, 'baselines', name + '.json')
if (save && existsSync(baseline(save))) throw Error('This baseline already exists. Choose a new SAVE name.')
const prior = compare ? JSON.parse(readFileSync(baseline(compare), 'utf8')) : null
const sessionProtocol = sessionWorkloads.map(([name, n]) => {
  const row = workloads.find(entry => entry[0] === name)
  return [name, row ? sessionEdits(row[1], n) : []]
})
const protocol = digest(JSON.stringify([revision, warmup, workloads, sessionProtocol,
  digest(driver), digest(readFileSync('tests/bench.go'))]))
if (prior && prior.protocol !== protocol) throw Error('Baseline uses a different corpus, runner or tsgo revision')

// Use an isolated Blood store and the same source snapshot for the normal CLI
// and benchmark entry point. Neither build replaces the working ./tsb binary.
function build(dir) {
  cpSync('src', join(dir, 'src'), { recursive: true })
  copyFileSync('package.blood', join(dir, 'package.blood'))
  const providedCli = smoke && process.env.TSB_BIN && existsSync(process.env.TSB_BIN) ? resolve(process.env.TSB_BIN) : null
  const cli = providedCli ?? join(dir, 'cli')
  const tsb = join(dir, 'timed')
  const buildFlags = smoke ? ['build', '--release'] : ['build', '--release', '--lto', 'full', '--opt', 's', '--strip-blame']
  if (!providedCli) run(compiler, [...buildFlags, '-o', cli], dir, [0], 600_000)
  writeFileSync(join(dir, 'src/main.blood'), driver)
  run(compiler, [...buildFlags, '-o', tsb], dir, [0], 600_000)
  const refTools = smoke ? { scan: tools.scan } : tools
  const refs = Object.fromEntries(Object.entries(refTools).map(([phase, name]) => [phase, buildReference(name)]))
  return { cli, tsb, refs, tsgo: buildReference('bench') }
}

function verify({ cli, refs }, phase, file) {
  const isCheck = phase === 'check' || phase === 'analyze'
  const args = [file, 'input.ts']
  if (isCheck) args.push(JSON.stringify({strict: true, target: 'es2015', skipLibCheck: true}))
  const want = run(refs[isCheck ? 'check' : phase], args)
  const got = run(cli, [isCheck ? '--types' : '--' + phase, file], undefined, isCheck ? [0, 2] : [0])
  const normalize = s => phase === 'bind' || isCheck ? s.split('\n').sort().join('\n') : s
  const expected = normalize(want)
  const actual = normalize(got)
  if (expected !== actual) {
    const a = expected.split('\n'), b = actual.split('\n')
    const i = a.findIndex((line, i) => line !== b[i])
    throw Error(`Trace mismatch before timing ${phase}: tsgo ${a[i]} / tsb ${b[i]}`)
  }
  return (want.match(/^error /gm) ?? []).length
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return (sorted[mid] + sorted[sorted.length - mid - 1]) / 2
}

function measure(bins, phase, file, errors) {
  const samples = { tsb: [], tsgo: [] }
  let count = phase === 'scan' || phase === 'parse' ? undefined : errors
  // Two blocks in opposite orders, with fresh warmups per process.
  for (const engine of ['tsb', 'tsgo', 'tsgo', 'tsb']) {
    const rows = run(bins[engine], [phase, file, String(warmup + rounds)]).split('\n')
    if (rows.length !== warmup + rounds) throw Error('Unexpected sample count')
    for (const [i, row] of rows.entries()) {
      const values = row.split(' ').map(Number)
      const [ns, bytes, allocations, result] = values
      count ??= result
      if (values.length !== 4 || values.some(v => !Number.isSafeInteger(v) || v < 0) ||
          !ns || result !== count) throw Error(`Invalid ${engine} ${phase} sample: ${row} (expected count ${count})`)
      if (i >= warmup) samples[engine].push({ ns, bytes, allocations })
    }
  }
  return Object.fromEntries(Object.entries(samples).map(([name, rows]) => [name, {
    ns: median(rows.map(r => r.ns)), bytes: median(rows.map(r => r.bytes)),
    allocations: median(rows.map(r => r.allocations)), samples: rows,
  }]))
}

function measureSession(bins, phase, file, expectedCounts) {
  const samples = []
  // Two independent processes, each warming and timing alternating edits.
  for (let block = 0; block < 2; block++) {
    const rows = run(bins.tsb, [phase, file, String(warmup + rounds)]).split('\n')
    if (rows.length !== warmup + rounds) throw Error('Unexpected session sample count')
    for (const [i, row] of rows.entries()) {
      const values = row.split(' ').map(Number)
      const [ns, bytes, allocations, result] = values
      const expected = expectedCounts[i % 2]
      if (values.length !== 4 || values.some(v => !Number.isSafeInteger(v) || v < 0) ||
          !ns || result !== expected) {
        throw Error(`Invalid tsb ${phase} sample: ${row} (expected count ${expected})`)
      }
      if (i >= warmup) samples.push({ ns, bytes, allocations })
    }
  }
  return {
    ns: median(samples.map(r => r.ns)),
    bytes: median(samples.map(r => r.bytes)),
    allocations: median(samples.map(r => r.allocations)),
    samples,
  }
}

function smokeSession(bins, dir) {
  const files = sharedImports(4)
  for (const [phase, target, editA, editB] of sessionEdits(files, 4)) {
    const specFile = join(dir, `smoke-${phase}.json`)
    writeFileSync(specFile, JSON.stringify([[target, editA, editB], ...Object.entries(files)]))
    // Base sharedImports(4) has 1 diagnostic (m0.ts); editA adds 1 (body or cross-file), editB restores 1.
    measureSession(bins, phase, specFile, [2, 1])
  }
}

const column = (s, n) => String(s).padStart(n)
const pctDelta = (cur, old) => old > 0 ? (100 * (cur / old - 1)) : (cur > 0 ? Infinity : 0)
const fmtPct = p => Number.isFinite(p) ? (p >= 0 ? '+' : '') + p.toFixed(1) + '%' : '+inf%'
function print(row) {
  const { workload, phase, tsb, tsgo } = row
  const old = prior?.rows.find(r => r.workload === workload && r.phase === phase)
  const delta = old ? fmtPct(pctDelta(tsb.ns, old.tsb.ns)) : ''
  const bDelta = old ? fmtPct(pctDelta(tsb.bytes, old.tsb.bytes)) : ''
  const aDelta = old ? fmtPct(pctDelta(tsb.allocations, old.tsb.allocations)) : ''
  console.log(workload.padEnd(14), phase.padEnd(7),
    ...[tsb, tsgo].map(r => column((r.ns / 1e6).toFixed(3), 9)),
    column((tsb.ns / tsgo.ns).toFixed(2) + 'x', 8),
    column((tsgo.ns / tsb.ns).toFixed(2) + 'x', 8),
    ...[tsb, tsgo].map(r => column((r.bytes / 1024).toFixed(1), 10)),
    prior ? column(delta, 9) + column(bDelta, 9) + column(aDelta, 9) : '')
}

function printSession(row) {
  const { workload, phase, path, tsb, coldTsb, coldTsgo } = row
  const old = prior?.sessionRows?.find(r => r.workload === workload && r.phase === phase)
  const delta = old ? fmtPct(pctDelta(tsb.ns, old.tsb.ns)) : ''
  const bDelta = old ? fmtPct(pctDelta(tsb.bytes, old.tsb.bytes)) : ''
  const aDelta = old ? fmtPct(pctDelta(tsb.allocations, old.tsb.allocations)) : ''
  console.log(workload.padEnd(14), phase.padEnd(9),
    column((tsb.ns / 1e6).toFixed(3), 9),
    column((coldTsb.ns / 1e6).toFixed(3), 9),
    column((coldTsb.ns / tsb.ns).toFixed(2) + 'x', 8),
    column((coldTsgo.ns / 1e6).toFixed(3), 9),
    column((coldTsgo.ns / tsb.ns).toFixed(2) + 'x', 9),
    column((tsb.bytes / 1024).toFixed(1), 10),
    path.padEnd(10),
    prior ? column(delta, 9) + column(bDelta, 9) + column(aDelta, 9) : '')
}

mkdirSync(cache, {recursive: true})
const dir = mkdtempSync(join(cache, 'build-'))
try {
  const bins = build(dir)
  if (smoke) {
    const file = join(dir, 'input.ts')
    writeFileSync(file, 'const n: number = 42;\n')
    const errors = verify(bins, 'scan', file)
    measure(bins, 'scan', file, errors)
    if (withSession) smokeSession(bins, dir)
    console.log('Verified the Blood and Go benchmark entry points.')
  } else {
    runBenchmarks(bins)
  }
} finally {
  rmSync(dir, {recursive: true, force: true})
}

function runBenchmarks(bins) {
  const report = {
    protocol, date: new Date().toISOString(), cpu: cpus()[0].model, os: platform(), arch: arch(),
    head: run('git', ['rev-parse', 'HEAD']), binary: digest(readFileSync(bins.tsb)),
    dirty: Boolean(run('git', ['--no-optional-locks', 'status', '--porcelain', '--', 'src', 'package.blood'])),
    blood: run(compiler, ['--version']), go: run('go', ['version'], join(bins.tsgo, '..', 'tsc')),
    version, revision, warmup, rounds, rows: [], sessionRows: [],
  }
  console.log(`${report.cpu} · ${report.blood} · TypeScript ${version} · ${report.go}`)
  if (prior && ['cpu','os','arch','go','blood'].some(k => prior[k] !== report[k]))
    console.warn('Warning: baseline hardware or toolchain differs.')
  console.log(`Median of ${2 * rounds} warm samples. Ratio = tsb / tsgo time. Speedup = tsgo / tsb. KiB allocated per pass.`)
  console.log('Parse includes scanning. Bind and check exclude earlier passes.')
  console.log(withChecker ? 'Analyze includes parse, bind and check. Only ES5 and DOM controls use full library sources in both engines.' : 'Checker unavailable in this checkout.')
  if (withProgram) console.log('Linked checks bound modules. Project includes parsing, binding and resolution in memory.')
  console.log('Workload       Phase      tsb ms   tsgo ms    Ratio  Speedup    tsb KiB   tsgo KiB' + (prior ? '  tsb delta  KiB del  alc del' : ''))
  if (withProgram) console.log('ES5 and DOM project rows include identical declaration sources in both engines.')
  for (const [workload, source, phases, libs, std = {}] of workloads) {
    const multi = typeof source !== 'string'
    const file = join(dir, workload + (multi ? '.json' : '.ts'))
    const entries = multi ? [...Object.entries(std), ...Object.entries(source)] : []
    const inputBytes = multi ? entries.reduce((size, [, text]) => size + Buffer.byteLength(text), 0)
      : Buffer.byteLength(source)
    writeFileSync(file, multi ? JSON.stringify(entries) : source)
    let projectErrors
    if (multi) {
      const settings = { strict: true, target: 'es2015', module: 'esnext', moduleResolution: 'bundler',
        moduleDetection: 'legacy', skipLibCheck: true, lib: libs }
      const flags = []
      if (libs) {
        const libDir = join(dir, workload + '-lib')
        mkdirSync(libDir)
        for (const [name, text] of Object.entries(std)) writeFileSync(join(libDir, name), text)
        flags.push('--libDir', libDir, '--lib', libs.join(','), '--skipLibCheck')
      }
      projectErrors = compareProgram(bins.refs.check, bins.cli, source, ['main.ts'], settings, flags)
    }
    for (const phase of phases) {
      const errors = projectErrors ?? verify(bins, phase, file)
      const row = { workload, phase, inputBytes, ...measure(bins, phase, file, errors) }
      if (libs) row.libraryFiles = Object.keys(std)
      row.speedup = row.tsgo.ns / row.tsb.ns
      print(row)
      report.rows.push(row)
    }
  }
  const hits = report.rows.filter(r => r.speedup >= 10).length
  console.log(`At least 10x faster in ${hits} of ${report.rows.length} comparisons.`)
  if (sessionWorkloads.length) {
    console.log('')
    console.log('Incremental Session edits (in-memory single-file edit vs cold project):')
    console.log('Every timed edit mutates the target file and verifies selective/fallback path + exact diagnostic equivalence.')
    console.log('Workload       Phase       edit ms  cold tsb  vs cold cold tsgo   vs tsgo   edit KiB Path      ' + (prior ? '  tsb delta  KiB del  alc del' : ''))
    const settings = { strict: true, target: 'es2015', module: 'esnext', moduleResolution: 'bundler',
      moduleDetection: 'legacy', skipLibCheck: true }
    for (const [workload, count] of sessionWorkloads) {
      const source = workloads.find(w => w[0] === workload)[1]
      const coldRow = report.rows.find(r => r.workload === workload && r.phase === 'project')
      const inputBytes = Object.values(source).reduce((size, text) => size + Buffer.byteLength(text), 0)
      for (const [phase, target, editA, editB, expectSelective] of sessionEdits(source, count)) {
        const countA = compareProgram(bins.refs.check, bins.cli, { ...source, [target]: editA }, ['main.ts'], settings)
        const countB = compareProgram(bins.refs.check, bins.cli, { ...source, [target]: editB }, ['main.ts'], settings)
        if (countA === countB) throw Error(`Expected ${workload}/${phase} edits to exercise distinct diagnostic states`)
        const specFile = join(dir, `${workload}-${phase}.json`)
        writeFileSync(specFile, JSON.stringify([[target, editA, editB], ...Object.entries(source)]))
        const tsb = measureSession(bins, phase, specFile, [countA, countB])
        const row = {
          workload, phase, path: expectSelective ? 'selective' : 'cached-ast', targetFile: target, inputBytes, tsb,
          coldTsb: { ns: coldRow.tsb.ns, bytes: coldRow.tsb.bytes, allocations: coldRow.tsb.allocations },
          coldTsgo: { ns: coldRow.tsgo.ns, bytes: coldRow.tsgo.bytes, allocations: coldRow.tsgo.allocations },
          speedupVsColdTsb: coldRow.tsb.ns / tsb.ns,
          speedupVsColdTsgo: coldRow.tsgo.ns / tsb.ns,
        }
        printSession(row)
        report.sessionRows.push(row)
      }
    }
  }
  const json = JSON.stringify(report, null, 2) + '\n'
  if (save) {
    mkdirSync(join(cache, 'baselines'), {recursive: true})
    writeFileSync(baseline(save), json, {flag: 'wx'})
    console.log('Saved', baseline(save))
  }
  writeFileSync(join(dir, 'results.json'), json)
  renameSync(join(dir, 'results.json'), join(cache, 'latest.json'))
  console.log('Raw samples: .cache/bench/latest.json')
  if (prior && (budgetAlloc != null || budgetBytes != null)) {
    const violations = []
    const allCurrent = [...report.rows, ...report.sessionRows]
    const allPrior = [...(prior.rows ?? []), ...(prior.sessionRows ?? [])]
    for (const row of allCurrent) {
      const old = allPrior.find(r => r.workload === row.workload && r.phase === row.phase)
      if (!old) continue
      if (budgetAlloc != null) {
        const diff = row.tsb.allocations - old.tsb.allocations
        const pct = pctDelta(row.tsb.allocations, old.tsb.allocations)
        if (diff >= 8 && pct > budgetAlloc) {
          violations.push(`${row.workload}/${row.phase} allocs ${old.tsb.allocations}->${row.tsb.allocations} (${fmtPct(pct)} > +${budgetAlloc}%)`)
        }
      }
      if (budgetBytes != null) {
        const diff = row.tsb.bytes - old.tsb.bytes
        const pct = pctDelta(row.tsb.bytes, old.tsb.bytes)
        if (diff >= 1024 && pct > budgetBytes) {
          violations.push(`${row.workload}/${row.phase} bytes ${(old.tsb.bytes / 1024).toFixed(1)}->${(row.tsb.bytes / 1024).toFixed(1)} KiB (${fmtPct(pct)} > +${budgetBytes}%)`)
        }
      }
    }
    if (violations.length) {
      throw Error('Deterministic allocation/memory budget exceeded:\n  ' + violations.join('\n  '))
    }
    console.log(`Deterministic budget check passed (alloc<=${budgetAlloc ?? 'off'}%, bytes<=${budgetBytes ?? 'off'}%).`)
  }
}
