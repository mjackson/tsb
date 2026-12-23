// Compare single-file cases with Microsoft's committed baselines. No compiler API.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import test from 'node:test'

import { git, read, revision, scannerCases, version } from './upstream.mjs'
const oracle = process.argv[2] === '--oracle'
const binary = resolve(oracle ? '.cache/oracle/node_modules/.bin/tsc' : 'tsb')

const scannerPending = new Set([
  'scanner10.1.1-8gs', 'scannerAdditiveExpression1', 'scannerClass2', 'scannerEnum1',
  'scannerImportDeclaration1', 'scannerS7.2_A1.5_T2', 'scannerS7.3_A1.1_T2',
  'scannerS7.6_A4.2_T1', 'scannerUnexpectedNullCharacter1', 'scannertest1',
])
// The token tests cover these too. End-to-end they need virtual files and project options.
const projects = ['scannerUnicodeEscapeInKeyword2.ts', 'jsdocInvalidTokens.ts']
const singleFiles = scannerCases.filter(path => !projects.includes(basename(path)))
const isPending = path => scannerPending.has(basename(path, '.ts'))
const declarations = 'conformance/parser/ecmascript5/VariableDeclarations/parserVariableDeclaration'
const required = [
  'compiler/emptyFile.ts',
  ...singleFiles.filter(path => !isPending(path)),
  'conformance/es6/binaryAndOctalIntegerLiteral/invalidBinaryIntegerLiteralAndOctalIntegerLiteral.ts',
  ...['binary', 'octal', 'hex'].map(base =>
    'conformance/parser/ecmascript2021/numericSeparators/parser.numericSeparators.' + base + '.ts'),
  'compiler/bom-utf8.ts',
  'compiler/unterminatedStringLiteralWithBackslash1.ts',
  'conformance/simpleTest.ts',
]
const pending = [
  ...singleFiles.filter(isPending),
  declarations + '5.ts',
  declarations + '6.ts',
  'compiler/simpleTestSingleFile.ts',
]

if (oracle) {
  const actual = execFileSync(binary, ['--version'], { encoding: 'utf8' })
  assert.equal(actual.trim(), 'Version ' + version)
}
function fixture(path) {
  const file = basename(path)
  const stem = file.slice(0, -3)
  const suite = path.split('/')[0]
  const raw = read('tests/cases/' + path).replace(/^\uFEFF(?=\/\/ @target:)/, '')
  const directive = raw.match(/^\/\/ @target: (?:ES5, )?es2015\n/i)?.[0]
  const target = !!directive
  const source = raw.slice(directive?.length ?? 0).replace(/^\n+/, '')
  // TypeScript 7 retains only the ES2015 baseline for the old ES5/ES2015 matrix.
  const variant = directive?.includes(',') ? '(target=es2015)' : ''
  const prefix = 'baselines/reference/' + suite + '/' + stem + variant
  assert.doesNotMatch(source, /^\s*\/\/\s*@\w+\s*:/m, 'unsupported test directive')

  const baseline = read(prefix + '.js')
  assert.ok(baseline.startsWith('//// [tests/cases/' + path + '] ////\n'))
  // Some source files contain literal baseline markers in comments.
  const marker = '\n\n//// [' + stem + '.js]\n'
  const output = baseline.lastIndexOf(marker)
  assert.ok(output >= 0, 'expected a JS output')
  const js = baseline.slice(output + marker.length)
  assert.doesNotMatch(js, /\n\n\/\/\/\/ \[/m, 'multiple outputs')

  const errors = prefix + '.errors.txt'
  const hasErrors = git('ls-tree', revision, 'tsc/testdata/' + errors) !== ''
  const diagnostics = hasErrors ? read(errors).split('\n\n')[0] + '\n' : ''
  return { file, source, target, js, diagnostics }
}

for (const path of [...required, ...pending]) {
  test(path, t => {
    const expected = fixture(path)
    const cwd = mkdtempSync(join(tmpdir(), 'tsb-'))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    writeFileSync(join(cwd, expected.file), expected.source)
    const args = oracle ? ['--ignoreConfig', '--pretty', 'false'] : []
    if (oracle && expected.target) args.push('--target', 'es2015')
    const run = spawnSync(binary, [...args, expected.file], { cwd, encoding: 'utf8', timeout: 10000 })
    if (run.error) throw run.error
    assert.equal(run.signal, null)
    if (!oracle && pending.includes(path) && run.status === 3) {
      assert.equal(run.stdout, '')
      assert.match(run.stderr, /^tsb: unsupported syntax in .+ at byte \d+\n$/)
      return t.skip('unsupported by tsb')
    }

    // tsc writes JS beside the input and diagnostics to stdout.
    // tsb streams JS to stdout and diagnostics to stderr.
    assert.equal(run.status, expected.diagnostics ? 2 : 0, run.stderr || run.stdout)
    if (oracle) assert.equal(run.stderr, '')
    const diagnostics = oracle ? run.stdout : run.stderr
    const js = oracle ? readFileSync(join(cwd, expected.file.slice(0, -3) + '.js'), 'utf8') : run.stdout
    let summary = expected.diagnostics
    if (oracle && expected.file === 'scannerUnexpectedNullCharacter1.ts') {
      // CLI stops after syntax errors here. The compiler harness also reports unresolved names.
      // Keep the full committed expectation for tsb.
      t.diagnostic('tsc CLI omits the two TS2304 diagnostics in this upstream baseline')
      summary = summary.replace(/^.*: error TS2304: .*\n/gm, '')
    }
    assert.equal(diagnostics.replaceAll('\r\n', '\n'), summary)
    assert.equal(js.replaceAll('\r\n', '\n'), expected.js)
    if (!oracle) assert.ok(required.includes(path), 'case now passes, move it to required')
  })
}
