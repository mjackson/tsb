// Compare a program against one tsgo invocation. Include the file name in
// every record so equal offsets in different files cannot hide a mismatch.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { buildReference } from './upstream.mjs'

const reference = buildReference('checker')
const cli = resolve('tsb')
const options = { strict: true, target: 'es2015', module: 'esnext', moduleResolution: 'bundler',
  moduleDetection: 'legacy', skipLibCheck: true }

function records(output) {
  const rows = []
  let path
  for (const line of output.trimEnd().split('\n')) {
    if (line.startsWith('file ')) {
      path = JSON.parse(line.slice(5))
      rows.push(line)
    } else {
      assert.ok(path)
      rows.push(JSON.stringify(path) + ' ' + line)
    }
  }
  return rows.sort()
}

function compare(files, roots = Object.keys(files)) {
  const cwd = mkdtempSync(join(tmpdir(), 'tsb-program-'))
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), text)
    }
    const common = { cwd, encoding: 'utf8', timeout: 15000 }
    const want = spawnSync(reference, ['--program'], { ...common, input: JSON.stringify({ files, roots, options }) })
    assert.equal(want.status, 0, want.stderr)
    const got = spawnSync(cli, ['--types', ...roots], common)
    assert.equal(got.status, /^(syntax|error) /m.test(want.stdout) ? 2 : 0, got.stderr || got.stdout)
    assert.deepEqual(records(got.stdout), records(want.stdout))
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

test('a function in a later source can use a merged script interface', () => {
  const files = {
    'use.ts': 'interface Profile { age: number } const p: Profile = { name: "Ada", age }; const msg = show(p); const bad: boolean = msg;',
    'model.ts': 'interface Profile { name: string } const age = 3; function show(x: Profile) { return x.name; }',
  }
  compare(files)
  compare(files, ['model.ts', 'use.ts'])
})

test('identical offsets and names stay separate in modules', () => compare({
  'one.ts': 'export const a = 1; function use() { return a; } const b = use();',
  'two.ts': 'export const a = "x"; function use() { return a; } const b = use();',
  'three.ts': 'export const a = true; const b: number = a;',
}))

test('same-named files in different directories report errors on their own spans', () => compare({
  'a/main.ts': 'export const x: string = 7;',
  'b/main.ts': 'export const x: number = "hello";',
}))

test('a script global is visible in a module, module private names stay private', () => compare({
  'use.ts': 'export const name = shared; const missing = secret;',
  'global.ts': 'const shared = 42;',
  'other.ts': 'export const hidden = 0; const secret = 1;',
}))

test('duplicate block-scoped globals report diagnostics on both declarations', () => compare({
  'first.ts': 'const collision = 10;',
  'second.ts': 'const collision = 11;',
}))

test('mutually recursive file declarations have stable type identities', () => compare({
  'a.ts': 'interface Left { b: Right } declare const left: Left; const r = left.b;',
  'b.ts': 'interface Right { a: Left } declare const right: Right; const l = right.a;',
}))
