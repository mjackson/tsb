import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { buildReference, inputs, read, typeCases, revision } from './upstream.mjs'
import { compareProgram } from './program-compare.mjs'

const reference = buildReference('checker')
const root = join('.cache', 'checker-' + revision)
mkdirSync(root, { recursive: true })
const runner = readFileSync('tests/checker.go')
const names = ['allowJs', 'checkJs', 'target', 'strict', 'noImplicitAny', 'strictNullChecks', 'strictPropertyInitialization',
  'noImplicitThis', 'useDefineForClassFields', 'lib', 'module', 'allowUnreachableCode',
  'strictBindCallApply', 'exactOptionalPropertyTypes', 'experimentalDecorators', 'emitDecoratorMetadata',
  'allowUnusedLabels', 'esModuleInterop']
function config(source) {
  const options = { skipLibCheck: true }
  for (const [, key, raw] of source.matchAll(/^\/\/\s*@(\w+)\s*:\s*(.+)$/gm)) {
    const name = names.find(k => k.toLowerCase() === key.toLowerCase())
    if (!name) continue
    const value = raw.trim().toLowerCase()
    if (name === 'target') options.target = value === 'es6' ? 'es2015' : value.split(',').at(-1).trim()
    else if (name === 'lib') options.lib = value.split(/,\s*/)
    else if (name === 'module') options.module = value
    else if (['true', 'false'].includes(value)) options[name] = value === 'true'
    else return null
  }
  return options
}

const cases = []
const projects = []
const excluded = []
function addCase(path, raw, units, options, suffix) {
  const strict = options.strict ?? true
  const flags = ['strictNullChecks', 'noImplicitAny', 'strictPropertyInitialization']
    .filter(k => !(options[k] ?? strict)).map(k => '--' + k + '=false')
  if (units.length > 1) {
    const files = Object.fromEntries(units.map(unit => [unit.name, unit.source]))
    assert.equal(Object.keys(files).length, units.length, path + ' contains colliding file names')
    const roots = /^\/\/\s*@noImplicitReferences:\s*true/im.test(raw) ? [units.at(-1).name] : Object.keys(files)
    projects.push({ path, files, roots, options, flags })
    return
  }
  const { name, source } = units[0]
  const settings = JSON.stringify(options)
  const key = createHash('sha256').update(runner).update(JSON.stringify([name, source, settings])).digest('hex')
  const file = join(root, key + (name.endsWith('.js') ? '.js' : '.ts'))
  const baseline = join(root, key + '.ref')
  if (!existsSync(file) || readFileSync(file, 'utf8') !== source) writeFileSync(file, source)
  if (!existsSync(baseline)) {
    const output = execFileSync(reference, [file, name, settings], { encoding: 'utf8', timeout: 30000 })
    writeFileSync(baseline, output)
  }
  cases.push({ path: path.slice('conformance/types/'.length) + suffix, file, baseline, flags })
}
for (const path of typeCases) {
  const raw = read('tests/cases/' + path).replace(/^\uFEFF/, '')
  const units = inputs(path, raw)
  if (units.some(unit => unit.name.endsWith('.tsx'))) {
    excluded.push(path)
    continue
  }
  assert.ok(units.every(unit => /\.[jt]s$/.test(unit.name)), path)
  const matrix = /^(\/\/\s*@strict\s*:\s*)(true\s*,\s*false|false\s*,\s*true)\s*$/im
  const variants = raw.match(matrix)?.[2].split(/,\s*/).map(x => x.trim().toLowerCase()) ?? [null]
  for (const value of variants) {
    const options = config(value ? raw.replace(matrix,(_,prefix) => prefix + value) : raw)
    assert.ok(options, 'Unsupported option in ' + path)
    if (options.checkJs && options.allowJs === undefined) options.allowJs = true
    addCase(path, raw, units, options, value ? ' [strict=' + value + ']' : '')
  }
}
assert.equal(cases.length, 833, 'Review checker fixture selection when updating the pin')
assert.equal(excluded.length, 3, 'Review excluded JSX cases')

// Compare multisets. A match requires the same number of records, including
// repeated diagnostics and all named variable declarations at their byte spans.
const gates = new Set(readFileSync('tests/checker-passing.txt', 'utf8').split('\n').filter(Boolean))
assert.ok(gates.size, 'Expected checker regression cases')
const passing = []
let diagnostics = 0, inferred = 0, withInference = 0, unsupported = 0, negative = 0, empty = 0
const records = text => text.split('\n').filter(Boolean).sort()
const errors = rows => rows.filter(line => /^(?:syntax|error) /.test(line)).join('\n')
const inferences = rows => rows.filter(line => line.startsWith('inferred ')).join('\n')
for (const item of cases) {
  const expected = records(readFileSync(item.baseline, 'utf8'))
  const run = spawnSync('./tsb', ['--types', ...item.flags, item.file], {
    encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024
  })
  if (run.error) throw run.error
  if (run.signal || ![0, 2, 3].includes(run.status)) throw new Error(item.path + ': ' + (run.signal || run.stderr))
  const actual = records(run.stdout)
  const complete = run.status !== 3
  if (!complete) unsupported++
  if (complete && (run.status === 2) !== !!errors(actual)) throw new Error('Invalid checker status for ' + item.path)
  if (complete && errors(expected) === errors(actual)) diagnostics++
  if (inferences(expected)) {
    withInference++
    if (complete && inferences(expected) === inferences(actual)) inferred++
  }
  if (complete && expected.join('\n') === actual.join('\n')) {
    passing.push(item.path)
    if (errors(expected)) negative++
    if (!expected.length) empty++
    gates.delete(item.path)
  } else if (gates.has(item.path) || process.argv.includes('--details')) {
    console.error(item.path, run.stderr.trim(), 'expected', expected.find(s => !actual.includes(s)),
      'got', actual.find(s => !expected.includes(s)))
  }
}
// Every supported project is required. A failed comparison stops recording
// before the single-file regression list can change.
assert.equal(projects.length, 9, 'Review multi-file fixture selection when updating the pin')
for (const item of projects) {
  try {
    compareProgram(reference, resolve('tsb'), item.files, item.roots, item.options, item.flags)
  } catch (error) {
    throw new Error('Checker project regression in ' + item.path, { cause: error })
  }
}
console.log('Checker corpus', typeCases.length, 'fixtures,', cases.length, 'single-file and',
  projects.length, 'multi-file configurations,', excluded.length, 'excluded TSX fixtures')
console.log('Multi-file matches', projects.length, 'of', projects.length)
console.log('Single-file diagnostics matched in', diagnostics, 'fixtures. All inferred variables matched in',
  inferred, 'of', withInference, 'files with inference.')
console.log('Combined matches across both suites', passing.length + projects.length, 'of', cases.length + projects.length, 'configurations')
console.log('Single-file matches', passing.length, 'including', negative, 'negative cases and',
  empty, 'with no diagnostics or named variables.')
console.log('Incomplete checks', unsupported, 'and mismatches', cases.length - passing.length - unsupported)
if (gates.size) {
  console.error('Checker regressions', [...gates])
  process.exitCode = 1
}
if (process.argv.includes('--record') && !gates.size) {
  writeFileSync('tests/checker-passing.txt', passing.join('\n') + '\n')
}
