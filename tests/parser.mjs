// Parse every virtual file. A fixture passes only when all trees and diagnostics match.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildReference, inputs, parserCases, asyncArrowCases } from './upstream.mjs'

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
} finally {
  rmSync(dir, { recursive: true, force: true })
}
