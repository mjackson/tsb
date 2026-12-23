// File-local binding, before checking or linking files into a program.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { asyncArrowCases, bindingCases, buildReference, inputs, mergingCases, parserCases, scopeCases } from './upstream.mjs'

const reference = buildReference('binder')
const dir = mkdtempSync(join(tmpdir(), 'tsb-bind-'))
const options = { encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024 }

// Table enumeration order and diagnostic discovery order are incidental.
// Keep declaration order within every symbol, and keep duplicate diagnostics.
function records(program, args) {
  return execFileSync(program, args, options).trimEnd().split('\n').sort()
}

function compare(label, paths) {
  let failures = 0
  let files = 0
  for (const path of paths) {
    let mismatch = false
    for (const { name, source } of inputs(path)) {
      files++
      const file = join(dir, 'input.' + name)
      writeFileSync(file, source)
      const want = records(reference, [file, name])
      const got = records('./tsb', ['--bind', file])
      const index = want.findIndex((line, i) => line !== got[i])
      if (index < 0 && want.length === got.length) continue
      const i = index < 0 ? want.length : index
      console.error(path, name, 'expected', want[i], 'got', got[i])
      mismatch = true
    }
    if (mismatch) failures++
  }
  console.log(label, 'matches', paths.length - failures, 'of', paths.length, 'fixtures across', files, 'files.')
  if (failures) process.exitCode = 1
}

try {
  assert.equal(bindingCases.length, 236)
  assert.equal(mergingCases.length, 97)
  assert.equal(scopeCases.length, 96)
  compare('Scope and shadowing', scopeCases)
  compare('Binding', bindingCases)
  compare('Merging and redeclarations', mergingCases)
  compare('Parser corpus', parserCases)
  compare('Async arrows', asyncArrowCases)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
