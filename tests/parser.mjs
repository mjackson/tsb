// Parse every virtual file. A fixture passes only when all trees and diagnostics match.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildReference, git, inputs, parserCases, asyncArrowCases, revision } from './upstream.mjs'

// Include every pinned type fixture containing interpolation. This covers
// nested templates, mapped keys, constrained infer and parser recovery.
const root = 'tsc/testdata/tests/cases/'
const templateCases = git('grep', '-l', '-F', '${', revision, '--', root + 'conformance/types')
  .trim().split('\n').map(path => path.slice(revision.length + 1 + root.length))
if (templateCases.length !== 31) throw Error('Review template type fixtures when changing TypeScript versions')

const reference = buildReference('parser')
const dir = mkdtempSync(join(tmpdir(), 'tsb-parser-'))
const options = { encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024 }
function compare(label, paths) {
  let failures = 0
  let files = 0
  for (const path of paths) {
    let mismatch = false
    for (const { name, source } of inputs(path)) {
      files++
      const file = join(dir, name.endsWith('.js') ? 'source.js' : 'source.ts')
      writeFileSync(file, source)
      const expected = execFileSync(reference, [file, name], options)
      const actual = execFileSync('./tsb', ['--parse', file], options)
      if (expected === actual || mismatch) continue
      mismatch = true
      failures++
      const lines = expected.split('\n')
      const got = actual.split('\n')
      const i = lines.findIndex((line, i) => line !== got[i])
      console.error(path, name, 'line', i + 1, 'expected', lines[i], 'got', got[i])
    }
  }
  console.log(label, 'matches', paths.length - failures, 'of', paths.length,
    'fixtures across', files, 'source files.')
  if (failures) process.exitCode = 1
}

try {
  compare('Async arrow parser', asyncArrowCases)
  compare('Parser', parserCases)
  compare('Type fixtures with interpolation', templateCases)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
