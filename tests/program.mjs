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

test('the entry pulls in relative dependencies and follows .js substitutions', () => compare({
  'app.ts': "import { read, data, type Box } from './lib/index.js'; const b: Box<number> = data; export const out = read(b); const bad: string = out;",
  'lib/index.ts': "export { value as data, read } from '../model'; export type { Box } from '../model';",
  'model.ts': "export interface Box<T> { value: T } export const value: Box<number> = {value: 42}; export function read<T>(box: Box<T>): T { return box.value; }",
}, ['app.ts']))

test('directory indexes, namespace access and default exports', () => compare({
  'entry.ts': "import f, * as lib from './lib'; const a: lib.Box = {x: 3}; const b = f(a); const c = lib.x;",
  'lib/index.ts': "export interface Box { x: number } export default function read(a: Box): number {return a.x;} export const x = 3;",
}, ['entry.ts']))

test('namespace re-exports and star barrels resolve back to their source', () => compare({
  'a.ts': "export const n = 10; export default 0;",
  'b.ts': "export * from './a'; export * as sub from './a';",
  'c.ts': "import {n as value, sub} from './b'; let v = sub.n; const w = value;",
}, ['c.ts']))

test('cycles retain type-only references in both directions', () => compare({
  'a.ts': "import type { B } from './b'; export interface A { b: B } export function getB(x: A): B { return x.b; }",
  'b.ts': "import type { A } from './a'; export interface B { a: A } export function getA(x: B): A { return x.a; }",
}, ['a.ts']))

test('missing import and invalid writes are diagnosed at their use sites', () => compare({
  'a.ts': "export let n = 5; export class C { v = 1; }",
  'b.ts': "import {n, missing} from './a'; import type {C} from './a'; import {absent} from './lost'; n = 2; const c = new C();",
}, ['b.ts']))

test('a default expression and a declared dependency keep their own source positions', () => compare({
  'entry.ts': "import answer from './answer'; import {twice} from './api'; const value = twice(answer);",
  'answer.ts': 'export default 42;',
  'api.d.ts': 'export declare function twice(n: number): number;',
}, ['entry.ts']))

test('missing side effects, script imports and explicit source extensions', () => compare({
  'entry.ts': "import './missing'; import {v} from './dep.ts'; import {x} from './script'; export {missing} from './dep';",
  'dep.ts': 'export const v = 3; export default 1;',
  'script.ts': 'const x = 4;',
}, ['entry.ts']))

test('a cycle of aliases without a definition reports the circular names', () => compare({
  'a.ts': "export {v} from './b';",
  'b.ts': "export {v} from './a';",
}, ['a.ts']))

test('barrel conflicts are reported unless an explicit export wins', () => compare({
  'left.ts': 'export const n = 1;',
  'right.ts': 'export const n = 2;',
  'conflict.ts': "export * from './left'; export * from './right';",
  'explicit.ts': "export * from './left'; export * from './right'; export {n} from './right';",
  'entry.ts': "import {n} from './explicit'; import './conflict'; const r = n;",
}, ['entry.ts']))

test('a diamond can expose the same declaration through several star exports', () => compare({
  'shared.ts': 'export const shared = 42;',
  'left.ts': "export {shared} from './shared';",
  'right.ts': "export * from './shared';",
  'both.ts': "export * from './left'; export * from './right';",
  'entry.ts': "import {shared} from './both'; const answer = shared;",
}, ['entry.ts']))

test('a type-only import cannot construct a class', () => compare({
  'model.ts': 'export class Model { value = 3; }',
  'entry.ts': "import {type Model} from './model'; const m: Model = new Model();",
}, ['entry.ts']))
