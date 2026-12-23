// Use TypeScript's scanner in isolation so parser and checker gaps cannot hide lexical regressions.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { git, read, revision, scannerCases, numericCases } from './upstream.mjs'

const root = resolve('.cache', 'scanner-' + revision)
const cwd = join(root, 'tsc')
const binary = join(root, 'ts-scan')
if (!existsSync(join(cwd, 'go.mod'))) {
  mkdirSync(root, { recursive: true })
  const archive = join(root, 'reference.tar')
  git('archive', '--output=' + archive, revision, 'tsc/internal', 'tsc/go.mod', 'tsc/go.sum',
    'LICENSE.txt', 'NOTICE.txt')
  execFileSync('tar', ['-xf', archive, '-C', root])
  rmSync(archive)
}
copyFileSync('tests/scanner.go', join(cwd, 'scanner.go'))
execFileSync('go', ['build', '-o', binary, 'scanner.go'], { cwd, stdio: 'inherit' })

function inputs(path) {
  const units = []
  let source = ''
  for (const line of read('tests/cases/' + path).replace(/^\uFEFF/, '').split('\n')) {
    const option = line.match(/^\/\/\s*@(\w+)\s*:/)
    if (option) {
      if (option[1].toLowerCase() === 'filename' && source) {
        units.push(source)
        source = ''
      }
    } else {
      if (source) source += '\n'
      source += line
    }
  }
  return [...units, source]
}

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

for (const path of [...scannerCases, ...numericCases]) compare(path, inputs(path))

const words = execFileSync(binary, ['--keywords'], { encoding: 'utf8' }).trim().split('\n')
assert.ok(words.includes('source'))
compare('all upstream keywords and near misses', [words.flatMap(word =>
  [word, word + 's', word.slice(0, -1), word.toUpperCase(), '_' + word]).join(' ')])
compare('surrogates, invalid escapes, conflict markers and non-ASCII line breaks', [
  String.raw`"🦀\ud7ff\ud800\ud801\uD83E\uDD80" "\u{110000}" "\xG" "\u{}" "\08"`,
  'a\u2028<<<<<<< ours\r\nb\n=======\nc\n>>>>>>> theirs\u2029d',
  'á π #name \\u{10400} 🦀 "foo\\',
])
