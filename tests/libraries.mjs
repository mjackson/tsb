// Standard library coverage is separate from the compiler fixture counts.
// Compare declarations before using them as inputs to the shared checker.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { buildReference, git, revision } from './upstream.mjs'

const root = 'tsc/internal/bundled/libs'
const paths = git('ls-tree', '-r', '--name-only', revision, root).trim().split('\n')
  .filter(path => basename(path).startsWith('lib') && path.endsWith('.d.ts'))
assert.equal(paths.length, 116, 'Review the standard library list when updating TypeScript')
const stages = [['parse', buildReference('parser')], ['bind', buildReference('binder')]]
const options = { encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 }
const dir = mkdtempSync(join(tmpdir(), 'tsb-libraries-'))
try {
  for (const path of paths) writeFileSync(join(dir, basename(path)), git('show', revision + ':' + path))
  for (const [phase, reference] of stages) {
    let passed = 0
    for (const path of paths) {
      const name = basename(path)
      const file = join(dir, name)
      const expected = execFileSync(reference, [file, name], options).trimEnd().split('\n')
      const actual = execFileSync('./tsb', ['--' + phase, file], options).trimEnd().split('\n')
      if (phase === 'bind') {
        expected.sort()
        actual.sort()
      }
      let i = expected.findIndex((line, pos) => actual[pos] !== line)
      if (i < 0 && expected.length === actual.length) {
        passed++
        continue
      }
      if (i < 0) i = expected.length
      console.error(name, phase, 'line', i + 1, 'expected', expected[i], 'got', actual[i])
      process.exitCode = 1
    }
    console.log('Standard library', phase, 'matches', passed, 'of', paths.length, 'declaration files.')
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
