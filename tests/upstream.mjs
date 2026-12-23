import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'

export const version = '7.1.2'
export const revision = '715a8bf8d11b6ffac48be74167ea8caefa09e7a7'
export const repo = '.cache/typescript.git'

if (!existsSync(repo)) {
  mkdirSync('.cache', { recursive: true })
  execFileSync('git', ['clone', '--bare', '--depth=1', '--branch', 'v' + version,
    'https://github.com/microsoft/TypeScript.git', repo], { stdio: 'inherit' })
}

export function git(...args) {
  return execFileSync('git', ['--git-dir', repo, ...args], { encoding: 'utf8' })
}
assert.equal(git('rev-parse', 'HEAD').trim(), revision, 'unexpected TypeScript checkout')

export function read(path) {
  return git('show', revision + ':tsc/testdata/' + path).replaceAll('\r\n', '\n')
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
