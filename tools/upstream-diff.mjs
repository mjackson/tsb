#!/usr/bin/env node
// Automated upstream TypeScript diff radar.
//
// Compares two refs in an upstream TypeScript bare git repository
// (default: .cache/typescript.git), summarizes changes across the core
// compiler subsystems, lists added/modified/deleted test fixtures, and runs
// differential checks on added/modified compiler & conformance fixtures.
//
// Usage:
//   node tools/upstream-diff.mjs <old> <new> [options]

import { isUtf8 } from 'node:buffer'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const CORE_SUBSYSTEMS = ['scanner', 'parser', 'binder', 'checker', 'transformers']
const ALL_SUBSYSTEMS = [...CORE_SUBSYSTEMS, 'other']
const CASES_PREFIX = 'tsc/testdata/tests/cases/'
const INTERNAL_PREFIX = 'tsc/internal/'
const MAX_COMMITS_PER_SUBSYSTEM = 20
const MAX_MISMATCH_PREVIEWS = 100
const GIT_BOUNDS = { maxBuffer: 64 * 1024 * 1024 }
const PROC_BOUNDS = { maxBuffer: 128 * 1024 * 1024, timeout: 60000 }

function cmpCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function usageText() {
  return [
    'Usage: node tools/upstream-diff.mjs <old> <new> [options]',
    '',
    'Compare two upstream TypeScript refs, summarize tsc/internal/ subsystem deltas,',
    'list changed fixtures under tsc/testdata/tests/cases/, and run differential',
    'checks on added/modified compiler and conformance fixtures.',
    '',
    'Options:',
    '  --repo <path>   Path to upstream bare git repo (default: .cache/typescript.git)',
    '  --bin <path>    Path to tsb binary (default: ./tsb; builds tsb-driver for tsgo diff)',
    '  --json          Emit deterministic JSON report to stdout',
    '  --no-check      Skip differential checks; report changed fixtures & subsystems only',
    '  --limit <n>     Limit number of delta fixtures checked (non-negative integer)',
    '  --fetch         Fetch missing <old>/<new> refs from origin into --repo',
    '  --help, -h      Show this help message',
  ].join('\n')
}

function parseArgs(argv) {
  const opts = {
    repo: '.cache/typescript.git',
    bin: null,
    json: false,
    noCheck: false,
    limit: undefined,
    fetch: false,
    help: false,
    positional: [],
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      opts.help = true
    } else if (arg === '--json') {
      opts.json = true
    } else if (arg === '--no-check') {
      opts.noCheck = true
    } else if (arg === '--fetch') {
      opts.fetch = true
    } else if (arg === '--repo' || arg.startsWith('--repo=')) {
      const value = arg === '--repo' ? argv[++i] : arg.slice('--repo='.length)
      if (!value) throw new Error('Missing value for --repo')
      opts.repo = value
    } else if (arg === '--bin' || arg.startsWith('--bin=')) {
      const value = arg === '--bin' ? argv[++i] : arg.slice('--bin='.length)
      if (!value) throw new Error('Missing value for --bin')
      opts.bin = value
    } else if (arg === '--limit' || arg.startsWith('--limit=')) {
      const raw = arg === '--limit' ? argv[++i] : arg.slice('--limit='.length)
      if (raw === undefined || !/^\d+$/.test(raw)) {
        throw new Error(`Invalid value for --limit: ${raw ?? '(missing)'} (expected non-negative integer)`)
      }
      opts.limit = Number(raw)
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else {
      opts.positional.push(arg)
    }
  }
  return opts
}

function resolveGitDir(repoPath) {
  if (existsSync(join(repoPath, 'HEAD'))) return repoPath
  const nested = join(repoPath, '.git')
  if (existsSync(join(nested, 'HEAD'))) return nested
  return repoPath
}

function gitRun(repoPath, args, extra = {}) {
  const gitDir = resolveGitDir(repoPath)
  return spawnSync('git', ['--git-dir', gitDir, '-c', 'core.quotepath=false', ...args], {
    ...GIT_BOUNDS,
    encoding: 'utf8',
    ...extra,
  })
}

function gitText(repoPath, args) {
  const r = gitRun(repoPath, args)
  if (r.error) throw r.error
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (exit ${r.status}): ${(r.stderr || '').trim()}`)
  }
  return r.stdout
}

function resolveCommit(repoPath, ref) {
  const r = gitRun(repoPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  if (r.error || r.status !== 0) return null
  return r.stdout.trim() || null
}

function tryFetchRef(repoPath, ref) {
  // Try tag refspec first so bare repos record refs/tags/<ref>, then branch, then raw ref/SHA.
  const attempts = [
    ['fetch', '--depth=1', 'origin', `refs/tags/${ref}:refs/tags/${ref}`],
    ['fetch', '--depth=1', 'origin', `refs/heads/${ref}:refs/heads/${ref}`],
    ['fetch', '--depth=1', 'origin', ref],
  ]
  for (const args of attempts) {
    const r = gitRun(repoPath, args)
    if (!r.error && r.status === 0) {
      if (resolveCommit(repoPath, ref)) return true
    }
  }
  return false
}

function ensureRefs(repoPath, oldRef, newRef, shouldFetch) {
  if (!existsSync(repoPath)) {
    throw new Error(
      `Upstream git repository not found at '${repoPath}'.\n` +
        `Initialize it via 'make scanner' or:\n` +
        `  git clone --bare --depth=1 https://github.com/microsoft/TypeScript.git ${repoPath}`
    )
  }

  let oldSha = resolveCommit(repoPath, oldRef)
  let newSha = resolveCommit(repoPath, newRef)

  if (shouldFetch) {
    if (!oldSha) {
      tryFetchRef(repoPath, oldRef)
      oldSha = resolveCommit(repoPath, oldRef)
    }
    if (!newSha) {
      tryFetchRef(repoPath, newRef)
      newSha = resolveCommit(repoPath, newRef)
    }
  }

  const missing = []
  if (!oldSha) missing.push(oldRef)
  if (!newSha) missing.push(newRef)
  if (missing.length > 0) {
    const fetchHints = missing
      .map(ref => `  git --git-dir ${repoPath} fetch --depth=1 origin tag ${ref}`)
      .join('\n')
    throw new Error(
      `Could not resolve ref(s) in '${repoPath}': ${missing.join(', ')}.\n` +
        `Note: .cache/typescript.git is a --depth=1 shallow bare clone by default, so only the pinned tag is present locally.\n` +
        `Re-run with --fetch, or fetch the missing ref(s) manually:\n${fetchHints}\n` +
        `(For branches or commit SHAs, use 'git --git-dir ${repoPath} fetch --depth=1 origin <ref>'.)`
    )
  }

  return { oldSha, newSha }
}

function parseNameStatusZ(raw) {
  if (!raw) return []
  const tokens = raw.split('\0')
  const entries = []
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const status = tokens[i]
    const filePath = tokens[i + 1]
    if (!status || !filePath) continue
    entries.push({ status: status[0], path: filePath })
  }
  return entries
}

function parseNumstatZ(raw) {
  const map = new Map()
  if (!raw) return map
  const tokens = raw.split('\0')
  for (const token of tokens) {
    if (!token) continue
    const firstTab = token.indexOf('\t')
    if (firstTab < 0) continue
    const secondTab = token.indexOf('\t', firstTab + 1)
    if (secondTab < 0) continue
    const insStr = token.slice(0, firstTab)
    const delStr = token.slice(firstTab + 1, secondTab)
    const filePath = token.slice(secondTab + 1)
    const binary = insStr === '-' || delStr === '-'
    map.set(filePath, {
      insertions: binary ? 0 : Number(insStr) || 0,
      deletions: binary ? 0 : Number(delStr) || 0,
      binary,
    })
  }
  return map
}

function classifySubsystem(filePath) {
  if (!filePath.startsWith(INTERNAL_PREFIX)) return 'other'
  const rest = filePath.slice(INTERNAL_PREFIX.length)
  const slash = rest.indexOf('/')
  const top = slash >= 0 ? rest.slice(0, slash) : rest
  return CORE_SUBSYSTEMS.includes(top) ? top : 'other'
}

function analyzeSubsystems(repoPath, oldSha, newSha) {
  const nameStatusRaw = gitText(repoPath, [
    'diff', '--name-status', '--no-renames', '-z', oldSha, newSha, '--', INTERNAL_PREFIX,
  ])
  const numstatRaw = gitText(repoPath, [
    'diff', '--numstat', '--no-renames', '-z', oldSha, newSha, '--', INTERNAL_PREFIX,
  ])
  const statusEntries = parseNameStatusZ(nameStatusRaw)
  const numstats = parseNumstatZ(numstatRaw)

  const buckets = new Map()
  for (const name of ALL_SUBSYSTEMS) {
    buckets.set(name, {
      name,
      filesChanged: 0,
      added: 0,
      modified: 0,
      deleted: 0,
      insertions: 0,
      deletions: 0,
      files: [],
      commitCount: 0,
      commits: [],
    })
  }

  for (const entry of statusEntries) {
    const subName = classifySubsystem(entry.path)
    const b = buckets.get(subName)
    const stat = numstats.get(entry.path) ?? { insertions: 0, deletions: 0, binary: false }
    b.filesChanged++
    if (entry.status === 'A') b.added++
    else if (entry.status === 'D') b.deleted++
    else b.modified++
    b.insertions += stat.insertions
    b.deletions += stat.deletions
    b.files.push({
      path: entry.path,
      status: entry.status,
      insertions: stat.insertions,
      deletions: stat.deletions,
    })
  }

  for (const b of buckets.values()) {
    b.files.sort((a, c) => cmpCodePoint(a.path, c.path))
  }

  // Inspect commit history between oldSha..newSha if they share ancestry.
  let historyAvailable = true
  let historyNote = null
  if (oldSha !== newSha) {
    const mb = gitRun(repoPath, ['merge-base', oldSha, newSha])
    if (mb.error || mb.status !== 0) {
      historyAvailable = false
      historyNote =
        'Shallow or unrelated history between refs; per-subsystem commit log is unavailable (file and line diff stats are complete).'
    } else {
      const logRes = gitRun(repoPath, [
        'log', '--format=%x1e%H%x09%s', '--name-only', '--no-renames',
        `${oldSha}..${newSha}`, '--', INTERNAL_PREFIX,
      ])
      if (logRes.error || logRes.status !== 0) {
        historyAvailable = false
        historyNote = 'Commit log unavailable for the requested ref range.'
      } else if (logRes.stdout) {
        const records = logRes.stdout.split('\x1e').filter(Boolean)
        for (const rec of records) {
          const lines = rec.split('\n')
          const header = lines[0] || ''
          const tab = header.indexOf('\t')
          if (tab < 0) continue
          const sha = header.slice(0, tab).trim()
          const subject = header.slice(tab + 1).trim()
          const touched = new Set()
          for (let i = 1; i < lines.length; i++) {
            const p = lines[i].trim()
            if (p && p.startsWith(INTERNAL_PREFIX)) {
              touched.add(classifySubsystem(p))
            }
          }
          for (const subName of touched) {
            const b = buckets.get(subName)
            b.commitCount++
            if (b.commits.length < MAX_COMMITS_PER_SUBSYSTEM) {
              b.commits.push({ sha: sha.slice(0, 12), subject })
            }
          }
        }
      }
    }
  }

  return {
    historyAvailable,
    historyNote,
    subsystems: ALL_SUBSYSTEMS.map(name => buckets.get(name)),
  }
}

function analyzeFixtures(repoPath, oldSha, newSha) {
  const raw = gitText(repoPath, [
    'diff', '--name-status', '--no-renames', '-z', oldSha, newSha, '--', CASES_PREFIX,
  ])
  const entries = parseNameStatusZ(raw)

  const added = []
  const modified = []
  const deleted = []
  const runnable = []
  const nonRunnable = []

  for (const entry of entries) {
    if (!entry.path.startsWith(CASES_PREFIX)) continue
    const rel = entry.path.slice(CASES_PREFIX.length)
    if (entry.status === 'A') added.push(rel)
    else if (entry.status === 'D') deleted.push(rel)
    else modified.push(rel)

    if (entry.status === 'A' || entry.status === 'M' || entry.status === 'T') {
      const m = rel.match(/^(compiler|conformance)\/.*\.tsx?$/)
      if (m) {
        runnable.push({ path: rel, status: entry.status === 'A' ? 'A' : 'M', suite: m[1] })
      } else {
        const slash = rel.indexOf('/')
        const category = slash >= 0 ? rel.slice(0, slash) : 'root'
        nonRunnable.push({ path: rel, status: entry.status === 'A' ? 'A' : 'M', category })
      }
    }
  }

  added.sort(cmpCodePoint)
  modified.sort(cmpCodePoint)
  deleted.sort(cmpCodePoint)
  runnable.sort((a, b) => cmpCodePoint(a.path, b.path))
  nonRunnable.sort((a, b) => cmpCodePoint(a.path, b.path))

  return {
    counts: {
      total: added.length + modified.length + deleted.length,
      added: added.length,
      modified: modified.length,
      deleted: deleted.length,
      runnable: runnable.length,
      nonRunnable: nonRunnable.length,
    },
    added,
    modified,
    deleted,
    runnable,
    nonRunnable,
  }
}

// Binary-safe extraction of blobs at <sha>:<prefix><relPath> using git cat-file --batch.
function readBlobsAtRef(repoPath, sha, paths, prefix = CASES_PREFIX) {
  if (!paths.length) return { pairs: [], invalid: new Set() }
  const specs = paths.map(p => `${sha}:${prefix}${p}\n`).join('')
  const res = spawnSync('git', ['--git-dir', resolveGitDir(repoPath), 'cat-file', '--batch'], {
    ...GIT_BOUNDS,
    input: specs,
  })
  if (res.error) throw res.error
  if (res.status !== 0) {
    throw new Error(`git cat-file --batch failed: ${res.stderr?.toString('utf8').trim()}`)
  }
  const data = res.stdout
  let at = 0
  const invalid = new Set()
  const pairs = paths.map(relPath => {
    const end = data.indexOf(10, at)
    const header = data.toString('utf8', at, end)
    at = end + 1
    if (header.endsWith(' missing')) {
      invalid.add(relPath)
      return [relPath, '']
    }
    const parts = header.split(' ')
    const size = Number(parts[2])
    const bytes = data.subarray(at, at + size)
    at += size + 1 // trailing LF
    let encoding = 'utf-8'
    if (bytes[0] === 255 && bytes[1] === 254) encoding = 'utf-16le'
    else if (bytes[0] === 254 && bytes[1] === 255) encoding = 'utf-16be'
    else if (!isUtf8(bytes)) {
      invalid.add(relPath)
      return [relPath, '']
    }
    return [relPath, new TextDecoder(encoding).decode(bytes)]
  })
  return { pairs, invalid }
}

function findGoBinary() {
  const localGo = resolve('.cache/go-sdk/go/bin/go')
  if (existsSync(localGo)) {
    const r = spawnSync(localGo, ['version'], { encoding: 'utf8' })
    if (!r.error && r.status === 0) return localGo
  }
  const r = spawnSync('go', ['version'], { encoding: 'utf8' })
  if (!r.error && r.status === 0) return 'go'
  return null
}

function findBloodBinary() {
  if (process.env.BLOOD) return process.env.BLOOD
  const localBlood = resolve('.cache/blood')
  if (existsSync(localBlood)) return localBlood
  return 'blood'
}

function refHasGoCompiler(repoPath, sha) {
  const hasMod = gitRun(repoPath, ['cat-file', '-e', `${sha}:tsc/go.mod`])
  if (hasMod.error || hasMod.status !== 0) return false
  const hasInternal = gitRun(repoPath, ['cat-file', '-e', `${sha}:tsc/internal`])
  return !hasInternal.error && hasInternal.status === 0
}

function collectFilesSorted(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectFilesSorted(full, out)
    else out.push(full)
  }
  return out
}

function ensureDriverBinary(explicitBin) {
  if (explicitBin) {
    const resolvedBin = resolve(explicitBin)
    if (!existsSync(resolvedBin)) {
      throw new Error(`tsb binary not found at '${resolvedBin}' (passed via --bin).`)
    }
    // If --bin points to an existing tsb-driver binary, reuse it directly.
    if (basename(resolvedBin).includes('driver')) {
      return resolvedBin
    }
  }
  const blood = findBloodBinary()
  const compiler = blood.includes('/') ? resolve(blood) : blood
  const root = resolve('.cache/drivers')
  const buildDir = join(root, 'build')
  const binary = join(root, 'tsb-driver')
  const stamp = binary + '.sha256'

  const h = createHash('sha256')
  h.update(process.platform + ':' + process.arch + '\n')
  h.update(execFileSync(compiler, ['--version'], { encoding: 'utf8' }))
  h.update(readFileSync('package.blood'))
  h.update(readFileSync('tests/driver.blood.in'))
  for (const file of collectFilesSorted('src')) {
    if (file === join('src', 'main.blood')) continue
    h.update(file + '\0')
    h.update(readFileSync(file))
  }
  const digest = h.digest('hex')

  if (existsSync(binary) && existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === digest) {
    return binary
  }
  mkdirSync(buildDir, { recursive: true })
  rmSync(join(buildDir, 'src'), { recursive: true, force: true })
  cpSync('src', join(buildDir, 'src'), { recursive: true })
  copyFileSync('package.blood', join(buildDir, 'package.blood'))
  copyFileSync('tests/driver.blood.in', join(buildDir, 'src/main.blood'))
  const build = spawnSync(compiler, ['build', '--release', '-o', binary], {
    cwd: buildDir,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 180000,
  })
  if (build.error || build.status !== 0) {
    const detail = (build.stderr || build.error?.message || `exit ${build.status}`).trim()
    throw new Error(`Failed to build tsb-driver with '${compiler}':\n${detail.slice(0, 1200)}`)
  }
  writeFileSync(stamp, digest + '\n')
  return binary
}

function adapterDigest(name, sha, cwdPath) {
  const adapters = [name + '.go']
  if (['parser', 'binder', 'corpus'].includes(name)) adapters.push('traces.go')
  const extra = name === 'corpus' ? ['projects.go'] : []
  const h = createHash('sha256')
  h.update(`${process.platform}:${process.arch}:${sha}:${cwdPath}\n`)
  for (const source of [...adapters, ...extra]) {
    h.update(source + '\0')
    h.update(readFileSync(join('tests', source)))
  }
  return { digest: h.digest('hex'), adapters }
}

function ensureReferenceAdapter(repoPath, sha, name, goBin) {
  const sharedRoot = resolve('.cache', 'scanner-' + sha)
  const sharedCwd = join(sharedRoot, 'tsc')
  const sharedBinary = join(sharedRoot, 'ts-' + name)
  const sharedStamp = sharedBinary + '.sha256'

  const { digest: sharedLogicalDigest, adapters } = adapterDigest(name, sha, sharedCwd)
  let sharedRealDigest = sharedLogicalDigest
  let isSymlinked = false
  if (existsSync(sharedRoot)) {
    isSymlinked = lstatSync(sharedRoot).isSymbolicLink()
    const realRoot = realpathSync(sharedRoot)
    if (realRoot !== sharedRoot) {
      sharedRealDigest = adapterDigest(name, sha, join(realRoot, 'tsc')).digest
    }
  }

  if (existsSync(sharedBinary) && existsSync(sharedStamp)) {
    const stamped = readFileSync(sharedStamp, 'utf8').trim()
    if (stamped === sharedLogicalDigest || stamped === sharedRealDigest) {
      const hasGoMod = existsSync(join(sharedCwd, 'go.mod'))
      if (!isSymlinked && !hasGoMod) {
        mkdirSync(sharedCwd, { recursive: true })
        writeFileSync(join(sharedCwd, 'go.mod'), gitText(repoPath, ['show', `${sha}:tsc/go.mod`]))
      }
      if (!isSymlinked || hasGoMod) {
        return sharedBinary
      }
    }
  }

  // Never mutate a symlinked read-only cache; build into a worktree-local directory instead.
  const root = isSymlinked ? resolve('.cache', 'drivers', 'scanner-' + sha) : sharedRoot
  const cwd = join(root, 'tsc')
  const binary = join(root, 'ts-' + name)
  const stamp = binary + '.sha256'
  const { digest: logicalDigest } = adapterDigest(name, sha, cwd)

  if (
    root !== sharedRoot &&
    existsSync(binary) &&
    existsSync(stamp) &&
    readFileSync(stamp, 'utf8').trim() === logicalDigest &&
    existsSync(join(cwd, 'go.mod'))
  ) {
    return binary
  }

  // Extract tsc/internal + go.mod/go.sum from repoPath at sha into a local cache dir.
  if (!existsSync(join(cwd, 'internal')) || !existsSync(join(cwd, 'go.mod'))) {
    mkdirSync(root, { recursive: true })
    const archivePaths = ['tsc/internal', 'tsc/go.mod']
    for (const opt of ['tsc/go.sum', 'LICENSE.txt', 'NOTICE.txt']) {
      const check = gitRun(repoPath, ['cat-file', '-e', `${sha}:${opt}`])
      if (!check.error && check.status === 0) archivePaths.push(opt)
    }
    const archive = join(root, 'reference.tar')
    try {
      gitText(repoPath, ['archive', `--output=${archive}`, sha, ...archivePaths])
      execFileSync('tar', ['-xf', archive, '-C', root])
    } catch (err) {
      rmSync(cwd, { recursive: true, force: true })
      throw err
    } finally {
      rmSync(archive, { force: true })
    }
  }

  for (const source of adapters) {
    copyFileSync(join('tests', source), join(cwd, source))
  }
  if (name === 'corpus') {
    const targetDir = join(cwd, 'internal/testrunner')
    mkdirSync(targetDir, { recursive: true })
    copyFileSync('tests/projects.go', join(targetDir, 'projects.go'))
  }

  const env = { ...process.env }
  if (goBin.includes('/')) {
    env.PATH = `${dirname(goBin)}:${env.PATH ?? ''}`
  }
  const build = spawnSync(goBin, ['build', '-o', binary, ...adapters], {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 180000,
  })
  if (build.error || build.status !== 0) {
    const detail = (build.stderr || build.error?.message || `exit ${build.status}`).trim()
    throw new Error(
      `Failed to build tsgo reference adapter 'ts-${name}' for ${sha.slice(0, 12)}:\n${detail.slice(0, 1200)}`
    )
  }
  writeFileSync(stamp, logicalDigest + '\n')
  return binary
}

function diffLines(expected, actual, sort) {
  if (expected === actual) return null
  const a = expected.trimEnd().split('\n')
  const b = actual.trimEnd().split('\n')
  if (sort) {
    a.sort(cmpCodePoint)
    b.sort(cmpCodePoint)
  }
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      return { line: i + 1, want: a[i]?.slice(0, 200) ?? null, got: b[i]?.slice(0, 200) ?? null }
    }
  }
  return null
}

function runJsonLines(cmd, args, input, expectedCount) {
  const r = spawnSync(cmd, args, { ...PROC_BOUNDS, input, encoding: 'utf8' })
  if (r.error || r.status !== 0 || r.signal) {
    throw new Error([r.signal || `exit ${r.status}`, r.error?.message, r.stderr?.slice(0, 400)].filter(Boolean).join(' '))
  }
  const rows = r.stdout.trimEnd() ? r.stdout.trimEnd().split('\n').map(line => JSON.parse(line)) : []
  if (rows.length !== expectedCount) {
    throw new Error(`Expected ${expectedCount} JSON rows from ${basename(cmd)}, got ${rows.length}`)
  }
  return rows
}

function runCorpusCandidate(driverBin, inputFile, units) {
  if (!units.length) return []
  writeFileSync(inputFile, JSON.stringify(units.map(u => [u.name, u.source])))
  try {
    return runJsonLines(driverBin, ['--corpus', inputFile], undefined, units.length)
  } catch (err) {
    if (units.length === 1) return [{ error: err.message }]
    const mid = Math.floor(units.length / 2)
    return [
      ...runCorpusCandidate(driverBin, inputFile, units.slice(0, mid)),
      ...runCorpusCandidate(driverBin, inputFile, units.slice(mid)),
    ]
  }
}

function spawnOracleAsync(oracle, input) {
  return new Promise(resolvePromise => {
    const child = spawn(oracle, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    const chunks = []
    const errChunks = []
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000)
    child.stdout.on('data', d => chunks.push(d))
    child.stderr.on('data', d => errChunks.push(d))
    child.on('error', error => {
      clearTimeout(timer)
      resolvePromise({ error })
    })
    child.on('close', (status, signal) => {
      clearTimeout(timer)
      resolvePromise({
        status,
        signal,
        stdout: Buffer.concat(chunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      })
    })
    child.stdin.end(input)
  })
}

async function runSemanticsOracleBatch(oracle, batchProjects) {
  const input = JSON.stringify(batchProjects)
  const res = await spawnOracleAsync(oracle, input)
  if (!res.error && !res.signal && res.status === 0) {
    const rows = res.stdout.trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line))
    if (rows.length === batchProjects.length) return rows
  }
  if (batchProjects.length === 1) {
    return [{ id: batchProjects[0].id, error: 'reference compiler failed' }]
  }
  const mid = Math.floor(batchProjects.length / 2)
  return [
    ...(await runSemanticsOracleBatch(oracle, batchProjects.slice(0, mid))),
    ...(await runSemanticsOracleBatch(oracle, batchProjects.slice(mid))),
  ]
}

function runSemanticsCandidateBatch(driverBin, workDir, tag, libDir, batchProjects) {
  const inputFile = join(workDir, `sem-${tag}.json`)
  writeFileSync(
    inputFile,
    JSON.stringify(
      batchProjects.map(({ config, files, links, noConfig }) => ({
        config,
        files,
        links: links ?? {},
        noConfig: noConfig ?? false,
      }))
    )
  )
  const res = spawnSync(driverBin, ['--corpus-semantics', inputFile, libDir], {
    maxBuffer: 256 * 1024 * 1024,
    timeout: 60000,
    encoding: 'utf8',
  })
  if (!res.error && !res.signal && res.status === 0) {
    const rows = res.stdout.trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line))
    if (rows.length === batchProjects.length) return rows
  }
  if (batchProjects.length === 1) {
    return [{ status: 2, error: res.signal || res.error?.message || res.stderr?.slice(0, 200) || `exit ${res.status}` }]
  }
  const mid = Math.floor(batchProjects.length / 2)
  return [
    ...runSemanticsCandidateBatch(driverBin, workDir, tag + 'a', libDir, batchProjects.slice(0, mid)),
    ...runSemanticsCandidateBatch(driverBin, workDir, tag + 'b', libDir, batchProjects.slice(mid)),
  ]
}

function compareSemanticsProject(want, got) {
  if (got.status !== 0 && got.status !== 3) return { code: '!', detail: got.error || 'candidate crashed' }
  if (want.error) return { code: 'S', detail: want.error }
  if (got.status === 3) {
    return { code: 'I', detail: (got.incomplete || 'incomplete').split('\n')[0] }
  }
  const wantFiles = want.files ?? {}
  const gotFiles = got.files ?? {}
  let diagDiff = null
  let typeDiff = null
  for (const name of [...new Set([...Object.keys(wantFiles), ...Object.keys(gotFiles)])].sort(cmpCodePoint)) {
    const expected = wantFiles[name] ?? {}
    const lines = (gotFiles[name] ?? '').split('\n').filter(Boolean)
    const gotDiags = lines.filter(l => /^(error|syntax) /.test(l)).sort(cmpCodePoint)
    const gotTypes = lines.filter(l => !/^(error|syntax) /.test(l)).sort(cmpCodePoint)
    const wantDiags = [...(expected.diagnostics ?? [])].sort(cmpCodePoint)
    const wantTypes = [...(expected.types ?? [])].sort(cmpCodePoint)
    if (!diagDiff) {
      for (let i = 0; i < Math.max(wantDiags.length, gotDiags.length); i++) {
        if (wantDiags[i] !== gotDiags[i]) {
          diagDiff = { file: name, want: wantDiags[i] ?? null, got: gotDiags[i] ?? null }
          break
        }
      }
    }
    if (!typeDiff) {
      for (let i = 0; i < Math.max(wantTypes.length, gotTypes.length); i++) {
        if (wantTypes[i] !== gotTypes[i]) {
          typeDiff = { file: name, want: wantTypes[i] ?? null, got: gotTypes[i] ?? null }
          break
        }
      }
    }
  }
  const code = diagDiff ? (typeDiff ? 'X' : 'D') : typeDiff ? 'T' : '.'
  return { code, diagDiff, typeDiff }
}

async function runTsgoDifferential(repoPath, newSha, selected, explicitBin, goBin) {
  const workDir = mkdtempSync(join(tmpdir(), 'tsb-upstream-diff-'))
  try {
    const corpusOracle = ensureReferenceAdapter(repoPath, newSha, 'corpus', goBin)
    const semanticsOracle = ensureReferenceAdapter(repoPath, newSha, 'corpus-semantics', goBin)
    const driverBin = ensureDriverBinary(explicitBin)

    const paths = selected.map(f => f.path)
    const { pairs, invalid } = readBlobsAtRef(repoPath, newSha, paths)
    const mismatches = []
    const fixtureOutcomes = new Map()
    for (const p of paths) {
      fixtureOutcomes.set(p, { parseBind: null, semantics: [] })
    }

    // Phase 1: Parse + Bind (--corpus)
    const parseBind = {
      checked: 0,
      matched: 0,
      mismatched: 0,
      errors: 0,
      skipped: 0,
      syntaxMatched: 0,
      bindingsMatched: 0,
    }
    const unitsInput = join(workDir, 'corpus-units.json')
    for (let i = 0; i < pairs.length; i += 64) {
      const batch = pairs.slice(i, i + 64)
      const expected = runJsonLines(corpusOracle, [], JSON.stringify(batch), batch.length)
      const units = []
      for (let j = 0; j < expected.length; j++) {
        const test = expected[j]
        if (invalid.has(test.path) || test.error) continue
        for (const file of test.files ?? []) {
          if (!file.excluded) units.push({ ...file, path: test.path })
        }
      }
      const actual = runCorpusCandidate(driverBin, unitsInput, units)
      let at = 0
      for (const test of expected) {
        if (invalid.has(test.path)) {
          parseBind.skipped++
          fixtureOutcomes.get(test.path).parseBind = 'S'
          continue
        }
        if (test.error) {
          parseBind.skipped++
          fixtureOutcomes.get(test.path).parseBind = 'S'
          continue
        }
        const codes = []
        let firstPreview = null
        for (const file of test.files ?? []) {
          if (file.excluded) continue
          const row = actual[at++]
          if (row.error) {
            codes.push('!')
            if (!firstPreview) firstPreview = `${file.name}: ${row.error}`
          } else if (row.limit !== undefined) {
            codes.push('L')
            if (!firstPreview) firstPreview = `${file.name}: parser limit at ${row.limit}`
          } else {
            const syn = diffLines(file.syntax, row.syntax, false)
            const bnd = diffLines(file.bindings, row.bindings, true)
            const c = syn && bnd ? 'X' : syn ? 'P' : bnd ? 'B' : '.'
            codes.push(c)
            if (c !== '.' && !firstPreview) {
              const d = syn || bnd
              firstPreview = `${file.name} line ${d.line}: want=${d.want ?? 'NONE'} | got=${d.got ?? 'NONE'}`
            }
          }
        }
        if (codes.length === 0) {
          parseBind.skipped++
          fixtureOutcomes.get(test.path).parseBind = 'S'
          continue
        }
        parseBind.checked++
        const hasCrash = codes.includes('!')
        const hasSyntaxErr = codes.some(c => c === 'P' || c === 'X' || c === 'L' || c === '!')
        const hasBindErr = codes.some(c => c === 'B' || c === 'X' || c === 'L' || c === '!')
        if (!hasSyntaxErr) parseBind.syntaxMatched++
        if (!hasBindErr) parseBind.bindingsMatched++
        if (hasCrash) {
          parseBind.errors++
          fixtureOutcomes.get(test.path).parseBind = '!'
          mismatches.push({ phase: 'parseBind', path: test.path, code: '!', preview: firstPreview || 'crash' })
        } else if (codes.every(c => c === '.')) {
          parseBind.matched++
          fixtureOutcomes.get(test.path).parseBind = '.'
        } else {
          parseBind.mismatched++
          const worst = codes.find(c => c !== '.') || 'X'
          fixtureOutcomes.get(test.path).parseBind = worst
          mismatches.push({ phase: 'parseBind', path: test.path, code: worst, preview: firstPreview || worst })
        }
      }
    }

    // Phase 2: Semantics (--corpus-semantics)
    const libDir = resolve('.cache/tsb-lib')
    const hasLibs = existsSync(libDir) && existsSync(join(libDir, 'lib.d.ts'))
    const semantics = {
      executed: false,
      reason: hasLibs ? null : 'Missing .cache/tsb-lib (run `make libraries` to enable semantic differential checks)',
      checked: 0,
      matched: 0,
      mismatched: 0,
      errors: 0,
      skipped: 0,
      diagnosticsMatched: 0,
      typesMatched: 0,
      incomplete: 0,
    }

    if (hasLibs) {
      semantics.executed = true
      const libCache = new Map()
      const readLib = name => {
        if (libCache.has(name)) return libCache.get(name)
        const r = gitRun(repoPath, ['show', `${newSha}:tsc/testdata/tests/lib/${name}`])
        const content = !r.error && r.status === 0 ? r.stdout.replaceAll('\r\n', '\n') : ''
        libCache.set(name, content)
        return content
      }

      const prepared = []
      for (let i = 0; i < pairs.length; i += 64) {
        const batch = pairs.slice(i, i + 64)
        const rows = runJsonLines(corpusOracle, ['--projects'], JSON.stringify(batch), batch.length)
        for (let j = 0; j < rows.length; j++) {
          const fixturePath = batch[j][0]
          for (const project of rows[j]) {
            const displayId = project.configuration ? `${project.id} (${project.configuration})` : project.id
            project.id = displayId
            project._fixturePath = fixturePath
            if (invalid.has(fixturePath) || project.error) {
              semantics.skipped++
              fixtureOutcomes.get(fixturePath).semantics.push('S')
              continue
            }
            for (const name of project.libFiles ?? []) {
              project.files['/.lib/' + name] = readLib(name)
            }
            prepared.push(project)
          }
        }
      }

      for (let i = 0; i < prepared.length; i += 32) {
        const batch = prepared.slice(i, i + 32)
        const wantRows = await runSemanticsOracleBatch(semanticsOracle, batch)
        const gotRows = runSemanticsCandidateBatch(driverBin, workDir, String(i), libDir, batch)
        for (let k = 0; k < batch.length; k++) {
          const project = batch[k]
          const cmp = compareSemanticsProject(wantRows[k], gotRows[k])
          fixtureOutcomes.get(project._fixturePath).semantics.push(cmp.code)
          if (cmp.code === 'S') {
            semantics.skipped++
            continue
          }
          semantics.checked++
          if (cmp.code === '!') {
            semantics.errors++
            mismatches.push({ phase: 'semantics', path: project.id, code: '!', preview: cmp.detail || 'crash' })
          } else if (cmp.code === '.') {
            semantics.matched++
            semantics.diagnosticsMatched++
            semantics.typesMatched++
          } else {
            semantics.mismatched++
            if (cmp.code === 'T') semantics.diagnosticsMatched++
            if (cmp.code === 'D') semantics.typesMatched++
            if (cmp.code === 'I') semantics.incomplete++
            const preview = cmp.diagDiff
              ? `${cmp.diagDiff.file || '<global>'}: want=${cmp.diagDiff.want ?? 'NONE'} | got=${cmp.diagDiff.got ?? 'NONE'}`
              : cmp.typeDiff
                ? `${cmp.typeDiff.file || '<global>'}: want=${cmp.typeDiff.want ?? 'NONE'} | got=${cmp.typeDiff.got ?? 'NONE'}`
                : cmp.detail || cmp.code
            mismatches.push({ phase: 'semantics', path: project.id, code: cmp.code, preview })
          }
        }
      }
    }

    // Roll up per-fixture summary so checked + skipped === selected.
    const summary = { checked: 0, matched: 0, mismatched: 0, errors: 0, skipped: 0 }
    for (const p of paths) {
      const out = fixtureOutcomes.get(p)
      const codes = []
      if (out.parseBind) codes.push(out.parseBind)
      codes.push(...out.semantics)
      const nonSkipped = codes.filter(c => c !== 'S')
      if (nonSkipped.length === 0) {
        summary.skipped++
      } else {
        summary.checked++
        if (nonSkipped.includes('!')) summary.errors++
        else if (nonSkipped.every(c => c === '.')) summary.matched++
        else summary.mismatched++
      }
    }

    mismatches.sort((a, b) => cmpCodePoint(a.phase, b.phase) || cmpCodePoint(a.path, b.path))
    return {
      mode: 'tsgo-differential',
      referenceAvailable: true,
      reason: null,
      executed: true,
      totalRunnable: 0, // filled by caller
      selected: selected.length,
      limited: false, // filled by caller
      summary,
      parseBind,
      semantics,
      smoke: null,
      mismatches: mismatches.slice(0, MAX_MISMATCH_PREVIEWS),
      totalMismatches: mismatches.length,
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

function sanitizeVirtualName(rawName, fallback) {
  const normalized = rawName.trim().replaceAll('\\', '/').replace(/^\/+/, '')
  const parts = normalized.split('/').filter(seg => seg && seg !== '.' && seg !== '..')
  return parts.length > 0 ? parts.join('/') : fallback
}

function splitVirtualFixture(relPath, rawText) {
  const fallback = basename(relPath)
  const units = []
  let name = fallback
  let lines = []
  let virtual = false
  const directives = {}

  const text = rawText.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
  for (const line of text.split('\n')) {
    const m = line.match(/^\/\/\s*@(\w+)\s*:\s*(.*)$/)
    if (m) {
      const key = m[1].toLowerCase()
      const val = m[2].trim()
      if (key === 'filename') {
        if (virtual || lines.some(l => l.length > 0)) {
          units.push({ name: sanitizeVirtualName(name, fallback), source: lines.join('\n') })
        }
        name = val
        virtual = true
        lines = []
      } else {
        directives[key] = val
      }
    } else {
      lines.push(line)
    }
  }
  units.push({ name: sanitizeVirtualName(name, fallback), source: lines.join('\n') })
  return { units, directives }
}

function stripTempPrefix(text, tempDirs) {
  let out = text
  for (const d of tempDirs) {
    out = out.replaceAll(d + '/', '').replaceAll(d, '.')
  }
  return out
}

function runTsbSmoke(repoPath, newSha, selected, explicitBin, reason) {
  const tsbBin = resolve(explicitBin || './tsb')
  if (!existsSync(tsbBin)) {
    throw new Error(
      `tsb binary not found at '${tsbBin}' (needed for tsb-smoke check because ${reason}).\n` +
        `Run 'make build' or pass --bin <path>.`
    )
  }

  const workDir = mkdtempSync(join(tmpdir(), 'tsb-upstream-smoke-'))
  try {
    const paths = selected.map(f => f.path)
    const { pairs, invalid } = readBlobsAtRef(repoPath, newSha, paths)
    const summary = {
      checked: 0,
      matched: 0, // Never claim differential parity without a reference compiler.
      mismatched: 0,
      errors: 0,
      skipped: 0,
      clean: 0,
      diagnostics: 0,
      incomplete: 0,
    }
    const fixtureResults = []
    const mismatches = []

    for (let i = 0; i < pairs.length; i++) {
      const [relPath, source] = pairs[i]
      if (invalid.has(relPath)) {
        summary.skipped++
        fixtureResults.push({ path: relPath, status: 'skipped', exitCode: null, diagnosticCount: 0, preview: 'invalid UTF-8' })
        continue
      }
      const caseDir = join(workDir, `case-${i}`)
      mkdirSync(caseDir, { recursive: true })
      const { units, directives } = splitVirtualFixture(relPath, source)
      const tsFiles = []
      let hasTsconfig = false
      let hasJsx = false

      for (const unit of units) {
        const dest = join(caseDir, unit.name)
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSync(dest, unit.source)
        if (unit.name === 'tsconfig.json') hasTsconfig = true
        if (/\.(?:tsx?|mts|cts|jsx?|mjs|cjs)$/i.test(unit.name)) {
          tsFiles.push(unit.name)
          if (/\.[tj]sx$/i.test(unit.name)) hasJsx = true
        }
      }

      if (!hasTsconfig && tsFiles.length === 0) {
        summary.skipped++
        fixtureResults.push({ path: relPath, status: 'skipped', exitCode: null, diagnosticCount: 0, preview: 'no source files' })
        continue
      }

      const tsconfigPath = join(caseDir, 'tsconfig.json')
      if (!hasTsconfig) {
        const compilerOptions = { noEmit: true }
        if (hasJsx) compilerOptions.jsx = 'preserve'
        if (directives.strict === 'true') compilerOptions.strict = true
        else if (directives.strict === 'false') compilerOptions.strict = false
        if (directives.nolib === 'true') compilerOptions.noLib = true
        writeFileSync(tsconfigPath, JSON.stringify({ compilerOptions, files: tsFiles }, null, 2) + '\n')
      }

      const res = spawnSync(tsbBin, ['-p', tsconfigPath, '--noEmit', '--pretty', 'false'], {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        timeout: 30000,
      })

      const prefixes = [caseDir]
      try {
        const real = realpathSync(caseDir)
        if (real !== caseDir) prefixes.push(real)
      } catch {
        // ignore
      }
      const combined = stripTempPrefix(((res.stdout || '') + '\n' + (res.stderr || '')).trim(), prefixes)
      const firstLine = combined.split('\n').find(l => l.trim().length > 0) || ''
      const diagMatches = combined.match(/error TS\d+:/g) || []

      summary.checked++
      if (res.error || res.signal || (res.status !== 0 && res.status !== 2 && res.status !== 3)) {
        summary.errors++
        const preview = res.signal
          ? `signal ${res.signal}`
          : res.error?.message || firstLine || `exit ${res.status}`
        fixtureResults.push({
          path: relPath,
          status: 'error',
          exitCode: res.status,
          diagnosticCount: diagMatches.length,
          preview: preview.slice(0, 200),
        })
        mismatches.push({ phase: 'smoke', path: relPath, code: '!', preview: preview.slice(0, 200) })
      } else if (res.status === 0) {
        summary.clean++
        fixtureResults.push({
          path: relPath,
          status: 'clean',
          exitCode: 0,
          diagnosticCount: 0,
          preview: '',
        })
      } else if (res.status === 2) {
        summary.diagnostics++
        fixtureResults.push({
          path: relPath,
          status: 'diagnostics',
          exitCode: 2,
          diagnosticCount: diagMatches.length,
          preview: firstLine.slice(0, 200),
        })
      } else {
        // exit 3: unsupported syntax / incomplete
        summary.incomplete++
        fixtureResults.push({
          path: relPath,
          status: 'incomplete',
          exitCode: 3,
          diagnosticCount: diagMatches.length,
          preview: firstLine.slice(0, 200),
        })
      }
    }

    return {
      mode: 'tsb-smoke',
      referenceAvailable: false,
      reason,
      executed: true,
      totalRunnable: 0, // filled by caller
      selected: selected.length,
      limited: false, // filled by caller
      summary,
      parseBind: null,
      semantics: null,
      smoke: {
        clean: summary.clean,
        diagnostics: summary.diagnostics,
        incomplete: summary.incomplete,
        fixtures: fixtureResults,
      },
      mismatches: mismatches.slice(0, MAX_MISMATCH_PREVIEWS),
      totalMismatches: mismatches.length,
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

async function runDeltaChecks(repoPath, newSha, runnable, opts) {
  if (opts.noCheck) {
    return {
      mode: 'skipped',
      referenceAvailable: false,
      reason: '--no-check specified',
      executed: false,
      totalRunnable: runnable.length,
      selected: 0,
      limited: false,
      summary: { checked: 0, matched: 0, mismatched: 0, errors: 0, skipped: 0 },
      parseBind: null,
      semantics: null,
      smoke: null,
      mismatches: [],
      totalMismatches: 0,
    }
  }

  if (runnable.length === 0) {
    return {
      mode: 'none',
      referenceAvailable: false,
      reason: 'no runnable compiler/conformance delta fixtures',
      executed: false,
      totalRunnable: 0,
      selected: 0,
      limited: false,
      summary: { checked: 0, matched: 0, mismatched: 0, errors: 0, skipped: 0 },
      parseBind: null,
      semantics: null,
      smoke: null,
      mismatches: [],
      totalMismatches: 0,
    }
  }

  const selected = opts.limit !== undefined ? runnable.slice(0, opts.limit) : runnable
  const limited = selected.length < runnable.length

  if (selected.length === 0) {
    return {
      mode: 'none',
      referenceAvailable: false,
      reason: '--limit 0 selected no fixtures',
      executed: false,
      totalRunnable: runnable.length,
      selected: 0,
      limited,
      summary: { checked: 0, matched: 0, mismatched: 0, errors: 0, skipped: 0 },
      parseBind: null,
      semantics: null,
      smoke: null,
      mismatches: [],
      totalMismatches: 0,
    }
  }

  const hasGoCompiler = refHasGoCompiler(repoPath, newSha)
  const goBin = hasGoCompiler ? findGoBinary() : null
  const hasAdapters = existsSync('tests/corpus.go') && existsSync('tests/corpus-semantics.go')

  let result
  if (hasGoCompiler && goBin && hasAdapters) {
    result = await runTsgoDifferential(repoPath, newSha, selected, opts.bin, goBin)
  } else {
    const reason = !hasGoCompiler
      ? `${opts.positional[1]} does not contain tsc/go.mod and tsc/internal`
      : !goBin
        ? 'Go toolchain not found'
        : 'tests/corpus.go or tests/corpus-semantics.go not found'
    result = runTsbSmoke(repoPath, newSha, selected, opts.bin, reason)
  }

  result.totalRunnable = runnable.length
  result.limited = limited
  return result
}

function formatTextReport(report) {
  const lines = []
  lines.push('=== Upstream TypeScript Diff Radar ===')
  lines.push(`Repo: ${report.repo}`)
  lines.push(`Old:  ${report.old.ref} (${report.old.sha.slice(0, 12)})`)
  lines.push(`New:  ${report.new.ref} (${report.new.sha.slice(0, 12)})`)

  // Subsystems
  lines.push('')
  lines.push('=== Compiler Subsystem Changes (tsc/internal/) ===')
  if (!report.historyAvailable && report.historyNote) {
    lines.push(`Note: ${report.historyNote}`)
  }
  const totalSubFiles = report.subsystems.reduce((sum, s) => sum + s.filesChanged, 0)
  if (totalSubFiles === 0) {
    lines.push('  No changes under tsc/internal/.')
  } else {
    for (const s of report.subsystems) {
      const commitInfo = report.historyAvailable ? `, ${s.commitCount} commit(s)` : ''
      lines.push(
        `  ${s.name.padEnd(13)} ${String(s.filesChanged).padStart(4)} file(s) ` +
          `(+${s.insertions}/-${s.deletions}, A:${s.added} M:${s.modified} D:${s.deleted}${commitInfo})`
      )
      for (const f of s.files.slice(0, 10)) {
        lines.push(`    [${f.status}] ${f.path} (+${f.insertions}/-${f.deletions})`)
      }
      if (s.files.length > 10) {
        lines.push(`    ... and ${s.files.length - 10} more file(s)`)
      }
      for (const c of s.commits.slice(0, 5)) {
        lines.push(`    * ${c.sha} ${c.subject}`)
      }
      if (s.commitCount > 5) {
        lines.push(`    ... and ${s.commitCount - 5} more commit(s)`)
      }
    }
  }

  // Fixtures
  const fc = report.fixtures.counts
  lines.push('')
  lines.push('=== Changed Test Fixtures (tsc/testdata/tests/cases/) ===')
  lines.push(
    `  Total: ${fc.total}  Added: ${fc.added}  Modified: ${fc.modified}  Deleted: ${fc.deleted}  ` +
      `Runnable delta (.ts/.tsx compiler|conformance): ${fc.runnable}  Other: ${fc.nonRunnable}`
  )
  if (report.fixtures.runnable.length > 0) {
    lines.push('  Runnable delta fixtures:')
    for (const f of report.fixtures.runnable.slice(0, 25)) {
      lines.push(`    [${f.status}] ${f.path}`)
    }
    if (report.fixtures.runnable.length > 25) {
      lines.push(`    ... and ${report.fixtures.runnable.length - 25} more runnable fixture(s)`)
    }
  }
  if (report.fixtures.nonRunnable.length > 0) {
    lines.push('  Other changed fixtures (not run differentially):')
    for (const f of report.fixtures.nonRunnable.slice(0, 15)) {
      lines.push(`    [${f.status}] ${f.path}`)
    }
    if (report.fixtures.nonRunnable.length > 15) {
      lines.push(`    ... and ${report.fixtures.nonRunnable.length - 15} more non-runnable fixture(s)`)
    }
  }
  if (report.fixtures.deleted.length > 0) {
    lines.push('  Deleted fixtures:')
    for (const p of report.fixtures.deleted.slice(0, 15)) {
      lines.push(`    [D] ${p}`)
    }
    if (report.fixtures.deleted.length > 15) {
      lines.push(`    ... and ${report.fixtures.deleted.length - 15} more deleted fixture(s)`)
    }
  }

  // Differential / Smoke Checks
  const ch = report.checks
  lines.push('')
  lines.push('=== Delta Fixture Checks ===')
  if (ch.mode === 'skipped' || ch.mode === 'none') {
    lines.push(`  Mode: ${ch.mode} (${ch.reason})`)
  } else if (ch.mode === 'tsgo-differential') {
    const limitNote = ch.limited ? ` (limited from ${ch.totalRunnable})` : ''
    lines.push(`  Mode: tsgo-differential (full reference comparison on ${ch.selected} fixture(s)${limitNote})`)
    lines.push(
      `  Summary: checked=${ch.summary.checked} matched=${ch.summary.matched} ` +
        `mismatched=${ch.summary.mismatched} errors=${ch.summary.errors} skipped=${ch.summary.skipped}`
    )
    if (ch.parseBind) {
      const pb = ch.parseBind
      lines.push(
        `  Parse/Bind: checked=${pb.checked} matched=${pb.matched} mismatched=${pb.mismatched} ` +
          `errors=${pb.errors} skipped=${pb.skipped} (syntax=${pb.syntaxMatched}, bindings=${pb.bindingsMatched})`
      )
    }
    if (ch.semantics) {
      const sm = ch.semantics
      if (sm.executed) {
        lines.push(
          `  Semantics:  checked=${sm.checked} matched=${sm.matched} mismatched=${sm.mismatched} ` +
            `errors=${sm.errors} skipped=${sm.skipped} (diags=${sm.diagnosticsMatched}, types=${sm.typesMatched}, incomplete=${sm.incomplete})`
        )
      } else {
        lines.push(`  Semantics:  skipped (${sm.reason})`)
      }
    }
  } else if (ch.mode === 'tsb-smoke') {
    const limitNote = ch.limited ? ` (limited from ${ch.totalRunnable})` : ''
    lines.push(
      `  Mode: tsb-smoke (no tsgo reference: ${ch.reason} — NOT a differential parity check)`
    )
    lines.push(`  Selected: ${ch.selected} fixture(s)${limitNote}`)
    lines.push(
      `  Summary: checked=${ch.summary.checked} matched=${ch.summary.matched} ` +
        `mismatched=${ch.summary.mismatched} errors=${ch.summary.errors} skipped=${ch.summary.skipped} ` +
        `(clean=${ch.summary.clean}, diagnostics=${ch.summary.diagnostics}, incomplete=${ch.summary.incomplete})`
    )
    for (const f of ch.smoke.fixtures.slice(0, 20)) {
      const suffix = f.preview ? ` — ${f.preview}` : ''
      lines.push(`    [${f.status}] ${f.path}${suffix}`)
    }
    if (ch.smoke.fixtures.length > 20) {
      lines.push(`    ... and ${ch.smoke.fixtures.length - 20} more fixture(s)`)
    }
  }

  if (ch.mismatches.length > 0) {
    lines.push('  Mismatches / Errors:')
    for (const m of ch.mismatches.slice(0, 25)) {
      lines.push(`    [${m.phase}:${m.code}] ${m.path} — ${m.preview}`)
    }
    if (ch.totalMismatches > 25) {
      lines.push(`    ... and ${ch.totalMismatches - 25} more`)
    }
  }

  return lines.join('\n')
}

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`upstream-diff: ${err.message}\n\n${usageText()}`)
    process.exit(2)
  }

  if (opts.help) {
    console.log(usageText())
    process.exit(0)
  }

  if (opts.positional.length !== 2) {
    console.error(`upstream-diff: Expected <old> and <new> refs.\n\n${usageText()}`)
    process.exit(2)
  }

  const [oldRef, newRef] = opts.positional
  let oldSha
  let newSha
  try {
    ;({ oldSha, newSha } = ensureRefs(opts.repo, oldRef, newRef, opts.fetch))
  } catch (err) {
    console.error(`upstream-diff: ${err.message}`)
    process.exit(1)
  }

  try {
    const { historyAvailable, historyNote, subsystems } = analyzeSubsystems(opts.repo, oldSha, newSha)
    const fixtures = analyzeFixtures(opts.repo, oldSha, newSha)
    const checks = await runDeltaChecks(opts.repo, newSha, fixtures.runnable, opts)

    const report = {
      schemaVersion: 1,
      repo: opts.repo,
      old: { ref: oldRef, sha: oldSha },
      new: { ref: newRef, sha: newSha },
      historyAvailable,
      historyNote,
      subsystems,
      fixtures,
      checks,
    }

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      console.log(formatTextReport(report))
    }

    if (checks.summary.errors > 0) {
      process.exit(1)
    }
  } catch (err) {
    console.error(`upstream-diff: ${err.message}`)
    process.exit(1)
  }
}

await main()
