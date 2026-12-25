import { basename, join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'

export const version = '7.1.2'
export const revision = '715a8bf8d11b6ffac48be74167ea8caefa09e7a7'
export const repo = '.cache/typescript.git'

if (!existsSync(repo)) {
  mkdirSync('.cache', { recursive: true })
  execFileSync('git', ['clone', '--bare', '--depth=1', '--branch', 'v' + version,
    'https://github.com/microsoft/TypeScript.git', repo], { stdio: 'inherit' })
}

export function git(...args) {
  return execFileSync('git', ['--git-dir', repo, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}
assert.equal(git('rev-parse', 'HEAD').trim(), revision, 'unexpected TypeScript checkout')

export function read(path) {
  return git('show', revision + ':tsc/testdata/' + path).replaceAll('\r\n', '\n')
}

// Sort the fixtures so that a ledger's diff shows only what changed, whatever
// order parallel workers finished in.
export function writeLedger(path, digest, pending) {
  const sorted = Object.fromEntries(Object.keys(pending).sort().map(name => [name, pending[name]]))
  writeFileSync(path, JSON.stringify({ revision, digest, pending: sorted }, null, 2) + '\n')
}

// Both emit runners use the codes S (no reference output), I (incomplete),
// F (different files) and D (different text). Recording also accepts a fixture
// that got further than before without matching yet.
export function emitRegressions(prior, pending, record) {
  const progress = record ? ['ID', 'IF', 'FD'] : ['ID']
  return Object.entries(pending)
    .map(([path, code]) => [path, prior[path] ?? '.', code])
    .filter(([, old, code]) => code !== old && old !== 'S' && !progress.includes(old + code))
}

// Why the CLI declined a project, if it did: it exits 3 for syntax it does not
// support, or 1 with a message for options or inputs it does not accept.
export function incompleteReason({ code, stderr }) {
  if (code === 3 || (code === 1 && stderr.startsWith('tsb: '))) return stderr.trim() || 'no message'
}

// Count a reason under its first line, without the names and positions in it.
export function countReason(reasons, text, path) {
  const key = text.trim().split('\n')[0].replace(/'[^']*'/g, name => /[/.]/.test(name) ? "'...'" : name).replace(/\bat \d+/g, 'at N')
  const reason = reasons[key] ??= { count: 0, example: path }
  reason.count++
}

export function printReasons(title, reasons) {
  const sorted = Object.entries(reasons).sort((a, b) => b[1].count - a[1].count)
  if (!sorted.length) return
  console.log('\n' + title + ':')
  for (const [reason, { count, example }] of sorted) console.log(`  ${String(count).padStart(5)}  ${reason}  (${example})`)
}

function cases(...dirs) {
  const root = 'tsc/testdata/tests/cases/'
  return git('ls-tree', '-r', '--name-only', revision, ...dirs.map(dir => root + dir))
    .trim().split('\n').filter(path => path.endsWith('.ts')).map(path => path.slice(root.length))
}

export const scannerCases = cases('conformance/scanner')
export const numericCases = cases('conformance/es6/binaryAndOctalIntegerLiteral',
  'conformance/parser/ecmascript2021/numericSeparators')
assert.equal(scannerCases.length, 35, 'review scanner fixture set when changing TypeScript versions')
assert.equal(numericCases.length, 16, 'review numeric fixture set when changing TypeScript versions')

export const parserCases = cases('conformance/parser')
assert.equal(parserCases.length, 819, 'review parser fixture set when changing TypeScript versions')

export const asyncArrowCases = cases(...['es5', 'es6', 'es2017'].map(target =>
  'conformance/async/' + target + '/asyncArrowFunction'))
assert.equal(asyncArrowCases.length, 44)

export function buildReference(name) {
  const root = resolve('.cache', 'scanner-' + revision)
  const cwd = join(root, 'tsc')
  const binary = join(root, 'ts-' + name)
  if (!existsSync(join(cwd, 'go.mod'))) {
    mkdirSync(root, { recursive: true })
    const archive = join(root, 'reference.tar')
    git('archive', '--output=' + archive, revision, 'tsc/internal', 'tsc/go.mod', 'tsc/go.sum',
      'LICENSE.txt', 'NOTICE.txt')
    execFileSync('tar', ['-xf', archive, '-C', root])
    rmSync(archive)
  }
  const adapters = [name + '.go']
  if (['parser','binder','corpus'].includes(name)) adapters.push('traces.go')
  for (const source of adapters) copyFileSync(join('tests',source), join(cwd,source))
  if (name === 'corpus') copyFileSync('tests/projects.go', join(cwd,'internal/testrunner/projects.go'))
  execFileSync('go', ['build', '-o', binary, ...adapters], { cwd, stdio: 'inherit' })
  return binary
}

export function inputs(path, raw = read('tests/cases/' + path)) {
  const units = []
  let name = basename(path)
  let source = ''
  let virtual = false
  for (const line of raw.replace(/^\uFEFF/, '').split('\n')) {
    const option = line.match(/^\/\/\s*@(\w+)\s*:\s*(.*)/)
    if (option) {
      if (option[1].toLowerCase() === 'filename') {
        if (virtual || source) units.push({ name, source })
        name = basename(option[2].trim())
        virtual = true
        source = ''
      }
    } else {
      if (source) source += '\n'
      source += line
    }
  }
  return [...units, { name, source }]
}

// TypeScript has no conformance/binder directory. Include all binding-named
// inputs, then exercise the same pass on redeclarations and the parser corpus.
const allCases = cases('compiler', 'conformance')
export const bindingCases = allCases.filter(path => /bind/i.test(path))
export const mergingCases = allCases.filter(path =>
  !/bind|beforeDeclaration/i.test(path) && /duplicateIdentifier|duplicateVariableDeclaration|redeclar|declarationMerg/i.test(path))
const covered = new Set([...bindingCases, ...mergingCases, ...parserCases, ...asyncArrowCases])
export const scopeCases = allCases.filter(path =>
  !covered.has(path) && /beforeDeclaration|shadow|hoist|blockScoped|\/scope/i.test(path))

export const typeCases = git('ls-tree', '-r', '--name-only', revision, 'tsc/testdata/tests/cases/conformance/types')
  .trim().split('\n').filter(path => /\.tsx?$/.test(path))
  .map(path => path.slice('tsc/testdata/tests/cases/'.length))
assert.equal(typeCases.length, 844)
