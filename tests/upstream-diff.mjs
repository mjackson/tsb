import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const tool = resolve('tools/upstream-diff.mjs')
const tsbBin = resolve('./tsb')

function runTool(args) {
  return spawnSync(process.execPath, [tool, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 180000,
  })
}

function git(cwd, args, extra = {}) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
    },
    ...extra,
  })
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout
}

function writeRel(root, relPath, content) {
  const full = join(root, relPath)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
}

function buildSyntheticBareRepo(baseDir) {
  const work = join(baseDir, 'work')
  const bare = join(baseDir, 'upstream.git')
  mkdirSync(work, { recursive: true })

  git(work, ['init', '-b', 'main'])

  // Commit 1 (v1.0.0)
  writeRel(work, 'tsc/internal/scanner/scanner.go', 'package scanner\n\nfunc Scan() int {\n\treturn 1\n}\n')
  writeRel(work, 'tsc/internal/binder/binder.go', 'package binder\n\nfunc Bind() int {\n\treturn 1\n}\n')
  writeRel(work, 'tsc/internal/checker/checker.go', 'package checker\n\nfunc Check() int {\n\treturn 1\n}\n')
  writeRel(work, 'tsc/internal/transformers/esnext.go', 'package transformers\n\nfunc Transform() int {\n\treturn 1\n}\n')
  writeRel(work, 'tsc/testdata/tests/cases/compiler/modifiedErr.ts', 'const a: number = 1;\n')
  writeRel(work, 'tsc/testdata/tests/cases/conformance/deletedCase.ts', 'const removed = true;\n')
  git(work, ['add', '.'])
  git(work, ['commit', '-m', 'Initial upstream snapshot'])
  git(work, ['tag', 'v1.0.0'])

  // Commit 2 (v1.1.0)
  writeRel(work, 'tsc/internal/scanner/scanner.go', 'package scanner\n\nfunc Scan() int {\n\treturn 2\n}\n\nfunc ScanJSX() int {\n\treturn 3\n}\n')
  writeRel(work, 'tsc/internal/parser/parser.go', 'package parser\n\nfunc Parse() bool {\n\treturn true\n}\n')
  writeRel(work, 'tsc/internal/binder/binder.go', 'package binder\n\nfunc Bind() int {\n\treturn 2\n}\n')
  writeRel(work, 'tsc/internal/checker/checker.go', 'package checker\n\nfunc Check() int {\n\treturn 2\n}\n\nfunc CheckCall() {}\n')
  rmSync(join(work, 'tsc/internal/transformers/esnext.go'))
  writeRel(work, 'tsc/internal/ast/ast.go', 'package ast\n\ntype Node struct{}\n')
  writeRel(work, 'tsc/testdata/tests/cases/compiler/addedOk.ts', 'const ok: number = 42;\nexport { ok };\n')
  writeRel(work, 'tsc/testdata/tests/cases/compiler/modifiedErr.ts', 'const a: number = "wrong";\n')
  writeRel(
    work,
    'tsc/testdata/tests/cases/conformance/jsx/addedComponent.tsx',
    'declare namespace JSX { interface IntrinsicElements { div: any } }\nconst el = <div>hello</div>;\nexport { el };\n'
  )
  rmSync(join(work, 'tsc/testdata/tests/cases/conformance/deletedCase.ts'))
  writeRel(work, 'tsc/testdata/tests/cases/fourslash/quickInfo.ts', '/// <reference path="fourslash.ts" />\n')
  writeRel(work, 'tsc/testdata/tests/cases/compiler/notes.md', '# fixture note\n')
  git(work, ['add', '-A'])
  git(work, ['commit', '-m', 'Update scanner, parser, binder, checker, transformers, and fixtures'])
  git(work, ['tag', 'v1.1.0'])

  // Create an unrelated orphan tag to test shallow/unrelated history handling.
  const tree = git(work, ['rev-parse', 'v1.0.0^{tree}']).trim()
  const orphanSha = git(work, ['commit-tree', tree, '-m', 'Shallow orphan v1.0.0']).trim()
  git(work, ['tag', 'v1.0.0-shallow', orphanSha])

  git(baseDir, ['clone', '--bare', work, bare])
  return bare
}

const tempRoot = mkdtempSync(join(tmpdir(), 'tsb-test-upstream-diff-'))
try {
  // 1. --help & CLI error validation
  {
    const help = runTool(['--help'])
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /Usage: node tools\/upstream-diff\.mjs <old> <new>/)
    assert.match(help.stdout, /--repo/)
    assert.match(help.stdout, /--json/)
    assert.match(help.stdout, /--no-check/)
    assert.match(help.stdout, /--limit/)
    assert.match(help.stdout, /--fetch/)

    const badArgs = runTool(['v1.0.0'])
    assert.notEqual(badArgs.status, 0)
    assert.match(badArgs.stderr, /Expected <old> and <new>/)

    const badFlag = runTool(['v1.0.0', 'v1.1.0', '--unknown'])
    assert.notEqual(badFlag.status, 0)
    assert.match(badFlag.stderr, /Unknown option/)

    const badLimit = runTool(['v1.0.0', 'v1.1.0', '--limit', '-3'])
    assert.notEqual(badLimit.status, 0)
    assert.match(badLimit.stderr, /Invalid value for --limit/)
  }

  // 2. Synthetic bare repo tests
  const bareRepo = buildSyntheticBareRepo(tempRoot)

  // 2a. --json structure, subsystem grouping, numstat, fixtures, and tsb-smoke check
  const jsonRun1 = runTool(['v1.0.0', 'v1.1.0', '--repo', bareRepo, '--bin', tsbBin, '--json'])
  assert.equal(jsonRun1.status, 0, jsonRun1.stderr)
  const report = JSON.parse(jsonRun1.stdout)

  assert.equal(report.schemaVersion, 1)
  assert.equal(report.old.ref, 'v1.0.0')
  assert.equal(report.new.ref, 'v1.1.0')
  assert.equal(report.historyAvailable, true)
  assert.equal(report.historyNote, null)

  // Subsystem grouping & numstat counts
  assert.deepEqual(
    report.subsystems.map(s => s.name),
    ['scanner', 'parser', 'binder', 'checker', 'transformers', 'other']
  )
  const byName = Object.fromEntries(report.subsystems.map(s => [s.name, s]))
  assert.equal(byName.scanner.filesChanged, 1)
  assert.equal(byName.scanner.modified, 1)
  assert.equal(byName.scanner.insertions, 5)
  assert.equal(byName.scanner.deletions, 1)
  assert.equal(byName.scanner.commitCount, 1)
  assert.match(byName.scanner.commits[0].subject, /Update scanner/)

  assert.equal(byName.parser.filesChanged, 1)
  assert.equal(byName.parser.added, 1)
  assert.equal(byName.parser.insertions, 5)
  assert.equal(byName.parser.deletions, 0)

  assert.equal(byName.binder.filesChanged, 1)
  assert.equal(byName.binder.modified, 1)
  assert.equal(byName.binder.insertions, 1)
  assert.equal(byName.binder.deletions, 1)

  assert.equal(byName.checker.filesChanged, 1)
  assert.equal(byName.checker.modified, 1)
  assert.equal(byName.checker.insertions, 3)
  assert.equal(byName.checker.deletions, 1)

  assert.equal(byName.transformers.filesChanged, 1)
  assert.equal(byName.transformers.deleted, 1)
  assert.equal(byName.transformers.insertions, 0)
  assert.equal(byName.transformers.deletions, 5)

  assert.equal(byName.other.filesChanged, 1)
  assert.equal(byName.other.added, 1)
  assert.equal(byName.other.files[0].path, 'tsc/internal/ast/ast.go')

  // Fixture partitioning
  assert.deepEqual(report.fixtures.counts, {
    total: 6,
    added: 4,
    modified: 1,
    deleted: 1,
    runnable: 3,
    nonRunnable: 2,
  })
  assert.deepEqual(report.fixtures.deleted, ['conformance/deletedCase.ts'])
  assert.deepEqual(
    report.fixtures.runnable.map(f => `${f.status}:${f.path}`),
    [
      'A:compiler/addedOk.ts',
      'M:compiler/modifiedErr.ts',
      'A:conformance/jsx/addedComponent.tsx',
    ]
  )
  assert.deepEqual(
    report.fixtures.nonRunnable.map(f => f.path),
    ['compiler/notes.md', 'fourslash/quickInfo.ts']
  )

  // tsb-smoke execution checks
  assert.equal(report.checks.mode, 'tsb-smoke')
  assert.equal(report.checks.referenceAvailable, false)
  assert.equal(report.checks.executed, true)
  assert.equal(report.checks.selected, 3)
  assert.equal(report.checks.limited, false)
  assert.equal(report.checks.summary.checked, 3)
  assert.equal(report.checks.summary.matched, 0, 'tsb-smoke must never claim differential parity')
  assert.equal(report.checks.summary.errors, 0)
  assert.equal(report.checks.summary.clean, 2)
  assert.equal(report.checks.summary.diagnostics, 1)
  const errFixture = report.checks.smoke.fixtures.find(f => f.path === 'compiler/modifiedErr.ts')
  assert.equal(errFixture.status, 'diagnostics')
  assert.match(errFixture.preview, /TS2322/)
  assert.ok(!errFixture.preview.includes('tsb-upstream-smoke-'), 'preview must not leak temp paths')

  // 2b. Determinism: second --json run must be byte-for-byte identical
  const jsonRun2 = runTool(['v1.0.0', 'v1.1.0', '--repo', bareRepo, '--bin', tsbBin, '--json'])
  assert.equal(jsonRun2.status, 0, jsonRun2.stderr)
  assert.equal(jsonRun2.stdout, jsonRun1.stdout, '--json output must be deterministic across runs')

  // 2c. Text output
  const textRun = runTool(['v1.0.0', 'v1.1.0', '--repo', bareRepo, '--bin', tsbBin])
  assert.equal(textRun.status, 0, textRun.stderr)
  assert.match(textRun.stdout, /=== Upstream TypeScript Diff Radar ===/)
  assert.match(textRun.stdout, /=== Compiler Subsystem Changes \(tsc\/internal\/\) ===/)
  assert.match(textRun.stdout, /scanner\s+1 file\(s\) \(\+5\/-1/)
  assert.match(textRun.stdout, /parser\s+1 file\(s\) \(\+5\/-0/)
  assert.match(textRun.stdout, /=== Changed Test Fixtures \(tsc\/testdata\/tests\/cases\/\) ===/)
  assert.match(textRun.stdout, /NOT a differential parity check/)

  // 2d. --no-check
  const noCheck = runTool(['v1.0.0', 'v1.1.0', '--repo', bareRepo, '--no-check', '--json'])
  assert.equal(noCheck.status, 0, noCheck.stderr)
  const noCheckReport = JSON.parse(noCheck.stdout)
  assert.equal(noCheckReport.checks.mode, 'skipped')
  assert.equal(noCheckReport.checks.executed, false)
  assert.equal(noCheckReport.checks.totalRunnable, 3)
  assert.equal(noCheckReport.checks.summary.checked, 0)

  // 2e. --limit
  const limited = runTool(['v1.0.0', 'v1.1.0', '--repo', bareRepo, '--bin', tsbBin, '--limit', '1', '--json'])
  assert.equal(limited.status, 0, limited.stderr)
  const limitedReport = JSON.parse(limited.stdout)
  assert.equal(limitedReport.checks.selected, 1)
  assert.equal(limitedReport.checks.limited, true)
  assert.equal(limitedReport.checks.totalRunnable, 3)
  assert.equal(limitedReport.checks.summary.checked, 1)

  const zeroLimit = runTool(['v1.0.0', 'v1.1.0', '--repo', bareRepo, '--bin', tsbBin, '--limit=0', '--json'])
  assert.equal(zeroLimit.status, 0, zeroLimit.stderr)
  const zeroReport = JSON.parse(zeroLimit.stdout)
  assert.equal(zeroReport.checks.mode, 'none')
  assert.equal(zeroReport.checks.executed, false)
  assert.equal(zeroReport.checks.selected, 0)
  assert.equal(zeroReport.checks.limited, true)

  // 2f. Shallow / unrelated history handling
  const shallowRun = runTool(['v1.0.0-shallow', 'v1.1.0', '--repo', bareRepo, '--no-check', '--json'])
  assert.equal(shallowRun.status, 0, shallowRun.stderr)
  const shallowReport = JSON.parse(shallowRun.stdout)
  assert.equal(shallowReport.historyAvailable, false)
  assert.ok(shallowReport.historyNote && shallowReport.historyNote.length > 0)
  const shallowScanner = shallowReport.subsystems.find(s => s.name === 'scanner')
  assert.equal(shallowScanner.filesChanged, 1)
  assert.equal(shallowScanner.insertions, 5)
  assert.equal(shallowScanner.commitCount, 0)

  // 2g. Missing ref error guidance
  const missingRef = runTool(['v1.0.0', 'v9.9.9', '--repo', bareRepo])
  assert.notEqual(missingRef.status, 0)
  assert.match(missingRef.stderr, /v9\.9\.9/)
  assert.match(missingRef.stderr, /--fetch/)
  assert.match(missingRef.stderr, /git --git-dir/)

  // 2h. --fetch fetches a missing tag from local origin into a shallow bare clone
  {
    const shallowClone = join(tempRoot, 'shallow-origin.git')
    git(tempRoot, ['clone', '--bare', '--depth=1', '--branch', 'v1.0.0', `file://${bareRepo}`, shallowClone])
    const beforeFetch = runTool(['v1.0.0', 'v1.1.0', '--repo', shallowClone, '--no-check'])
    assert.notEqual(beforeFetch.status, 0)
    assert.match(beforeFetch.stderr, /v1\.1\.0/)

    const withFetch = runTool(['v1.0.0', 'v1.1.0', '--repo', shallowClone, '--fetch', '--no-check', '--json'])
    assert.equal(withFetch.status, 0, withFetch.stderr)
    const fetchedReport = JSON.parse(withFetch.stdout)
    assert.equal(fetchedReport.fixtures.counts.runnable, 3)
  }

  // 3. Live smoke test against .cache/typescript.git
  const liveRepo = '.cache/typescript.git'
  if (existsSync(liveRepo)) {
    const zeroDelta = runTool(['v7.1.2', 'v7.1.2', '--repo', liveRepo, '--json'])
    assert.equal(zeroDelta.status, 0, zeroDelta.stderr)
    const zeroDeltaReport = JSON.parse(zeroDelta.stdout)
    assert.equal(zeroDeltaReport.old.sha, zeroDeltaReport.new.sha)
    assert.equal(zeroDeltaReport.fixtures.counts.total, 0)
    assert.equal(zeroDeltaReport.subsystems.reduce((s, x) => s + x.filesChanged, 0), 0)
    assert.equal(zeroDeltaReport.checks.mode, 'none')
    assert.equal(zeroDeltaReport.checks.executed, false)

    const liveMissing = runTool(['v7.1.2', 'v99.99.99-nonexistent', '--repo', liveRepo])
    assert.notEqual(liveMissing.status, 0)
    assert.match(liveMissing.stderr, /v99\.99\.99-nonexistent/)
    assert.match(liveMissing.stderr, /--fetch/)
    assert.match(liveMissing.stderr, /fetch --depth=1 origin tag v99\.99\.99-nonexistent/)

    // 4. End-to-end tsgo-differential test using a shared clone of .cache/typescript.git
    // Create a synthetic parent commit with 1 fixture removed so v7.1.2 adds it,
    // exercising cached ts-corpus + ts-corpus-semantics adapter reuse against real v7.1.2.
    const sharedBare = join(tempRoot, 'ts-shared.git')
    execFileSync('git', ['clone', '--bare', '--shared', liveRepo, sharedBare], { stdio: 'pipe' })
    const idxFile = join(tempRoot, 'temp.index')
    const v712Sha = execFileSync('git', ['--git-dir', sharedBare, 'rev-parse', 'v7.1.2^{commit}'], { encoding: 'utf8' }).trim()
    const idxEnv = { ...process.env, GIT_INDEX_FILE: idxFile }
    execFileSync('git', ['--git-dir', sharedBare, 'read-tree', v712Sha], { env: idxEnv })
    execFileSync(
      'git',
      ['--git-dir', sharedBare, 'update-index', '--index-info'],
      {
        env: idxEnv,
        input: '0 0000000000000000000000000000000000000000\ttsc/testdata/tests/cases/compiler/2dArrays.ts\n',
      }
    )
    const oldTree = execFileSync('git', ['--git-dir', sharedBare, 'write-tree'], { env: idxEnv, encoding: 'utf8' }).trim()
    const oldCommit = execFileSync(
      'git',
      ['--git-dir', sharedBare, 'commit-tree', oldTree, '-m', 'Synthetic base missing 2dArrays.ts'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      }
    ).trim()

    const diffRun = runTool([oldCommit, 'v7.1.2', '--repo', sharedBare, '--json'])
    assert.equal(diffRun.status, 0, diffRun.stderr)
    const diffReport = JSON.parse(diffRun.stdout)
    assert.equal(diffReport.fixtures.counts.runnable, 1)
    assert.equal(diffReport.fixtures.runnable[0].path, 'compiler/2dArrays.ts')
    assert.equal(diffReport.checks.mode, 'tsgo-differential')
    assert.equal(diffReport.checks.referenceAvailable, true)
    assert.equal(diffReport.checks.summary.checked, 1)
    assert.equal(diffReport.checks.summary.matched, 1)
    assert.equal(diffReport.checks.summary.errors, 0)
    assert.equal(diffReport.checks.parseBind.matched, 1)
    assert.equal(diffReport.checks.semantics.executed, true)
    assert.equal(diffReport.checks.semantics.matched, 1)

    // Nonexistent --bin must fail fast in tsgo-differential mode too
    const missingBinPath = join(tempRoot, 'nonexistent-tsb')
    const missingBinRun = runTool([oldCommit, 'v7.1.2', '--repo', sharedBare, '--bin', missingBinPath])
    assert.notEqual(missingBinRun.status, 0)
    assert.match(missingBinRun.stderr, /nonexistent-tsb/)
  }

  console.log('upstream-diff tests passed')
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}
