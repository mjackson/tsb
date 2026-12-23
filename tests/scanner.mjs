// Use TypeScript's scanner in isolation so parser and checker gaps cannot hide lexical regressions.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildReference, inputs, scannerCases, numericCases } from './upstream.mjs'

const binary = buildReference('scanner')

function compare(name, sources) {
  test(name, t => {
    const dir = mkdtempSync(join(tmpdir(), 'tsb-scan-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const file = join(dir, 'input.ts')
    for (const source of sources) {
      writeFileSync(file, source)
      const options = { encoding: 'utf8', timeout: 10000 }
      const expected = execFileSync(binary, [file], options)
      const actual = execFileSync('./tsb', ['--scan', file], options)
      assert.equal(actual, expected)
    }
  })
}

for (const path of [...scannerCases, ...numericCases]) compare(path, inputs(path).map(unit => unit.source))

const words = execFileSync(binary, ['--keywords'], { encoding: 'utf8' }).trim().split('\n')
assert.ok(words.includes('source'))
compare('all upstream keywords and near misses', [words.flatMap(word =>
  [word, word + 's', word.slice(0, -1), word.toUpperCase(), '_' + word]).join(' ')])
compare('surrogates, invalid escapes, conflict markers and non-ASCII line breaks', [
  String.raw`"🦀\ud7ff\ud800\ud801\uD83E\uDD80" "\u{110000}" "\xG" "\u{}" "\08"`,
  'a\u2028<<<<<<< ours\r\nb\n=======\nc\n>>>>>>> theirs\u2029d',
  'á π #name \\u{10400} 🦀 "foo\\',
])
