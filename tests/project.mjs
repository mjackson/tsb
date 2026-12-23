// All filesystem and runtime checks here use locally authored fixtures.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, normalize, resolve } from 'node:path'
import test from 'node:test'

const tsb = resolve('tsb')
const tsc = resolve('.cache/oracle/node_modules/.bin/tsc')
const libs = resolve('.cache/tsb-lib')
const version = spawnSync(tsc, ['--version'], { encoding: 'utf8' })
assert.equal(version.stdout?.trim(), 'Version 7.1.2')

function project(t, files) {
  const cwd = mkdtempSync(join(tmpdir(), 'tsb-build-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  function write(name, text) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true })
    writeFileSync(join(cwd, name), typeof text === 'string' ? text : JSON.stringify(text))
  }
  for (const [name, text] of Object.entries(files)) write(name, text)
  function run(binary, args, status = 0) {
    const r = spawnSync(binary, args, { cwd, timeout: 20000, encoding: 'utf8',
      env: { ...process.env, TSB_LIB_DIR: libs } })
    assert.ifError(r.error)
    assert.equal(r.status, status, [binary, ...args, r.stderr, r.stdout].join(' '))
    return r
  }
  return { cwd, write, run, read: path => readFileSync(join(cwd, path), 'utf8') }
}

test('project discovery matches tsc through comments, inheritance and wildcards', t => {
  const p = project(t, {
    'config/base.json': `{
      // Inherited paths use this file's directory.
      "compilerOptions": { "strict": true, "rootDir": "../src", "skipLibCheck": true, },
      "include": ["../src/**/*.ts",],
    }`,
    'tsconfig.json': { extends: './config/base', compilerOptions: {
      target: 'ES2022', module: 'ESNext', noEmit: true, outDir: './dist' }, exclude: ['src/test/**'] },
    'src/main.ts': "import {v} from './nested/dep.js'; const n: number = v;",
    'src/nested/dep.ts': 'export const v = 42;',
    'src/test/bad.ts': 'const bad: string = 0;',
    'dist/generated.ts': 'const generated = false;',
    'node_modules/dep/index.d.ts': 'export declare const x: number;'
  })
  const actual = JSON.parse(p.run(tsb, ['-p', '.', '--showConfig']).stdout)
  const expected = JSON.parse(p.run(tsc, ['-p', '.', '--showConfig']).stdout)
  assert.deepEqual(actual.files.sort(), expected.files.map(normalize).sort())
  for (const key of ['rootDir', 'outDir', 'target', 'module', 'strict']) {
    const ref = expected.compilerOptions[key]
    assert.equal(actual.compilerOptions[key], key.endsWith('Dir') ? normalize(ref) : ref)
  }
  assert.equal(p.run(tsb, ['--project', 'tsconfig.json', '--listFiles']).stdout, 'src/main.ts\nsrc/nested/dep.ts\n')
  assert.equal(p.run(tsb, []).stdout, '')
  assert.ok(!existsSync(join(p.cwd, 'dist/main.js')))
  p.write('src/nested/dep.ts', "export const v = 'bad';")
  const bad = p.run(tsb, ['--noEmit', '-p', '.'], 2)
  assert.match(bad.stderr, /src\/main\.ts\(1,\d+\): error TS2322/)
  assert.ok(!existsSync(join(p.cwd, 'dist/main.js')))
})

test('explicit files can import excluded dependencies and the CLI overrides config', t => {
  const p = project(t, {
    'tsconfig.json': { compilerOptions: { strict: true }, files: ['index.ts'], exclude: ['lib'] },
    'lib/item.ts': 'export const n: number = null;',
    'index.ts': "import {n} from './lib/item.js'; export const item: number = n;"
  })
  assert.match(p.run(tsb, ['-p', '.', '--noEmit'], 2).stderr, /lib\/item.ts.*TS2322/)
  p.run(tsb, ['-p', '.', '--noEmit', '--strictNullChecks=false'])
})

test('invalid or cyclic project files fail with a nonzero exit', t => {
  const p = project(t, { 'tsconfig.json': { extends: './b.json' }, 'b.json': { extends: './tsconfig' } })
  assert.match(p.run(tsb, ['-p', '.'], 1).stderr, /Circular/)
  for (const value of ['{"files": [,]}', '/* open', '{"compilerOptions":{"strict":1}}', '{"files":["x.ts"]} trailing']) {
    p.write('tsconfig.json', value)
    assert.match(p.run(tsb, ['-p', '.'], 1).stderr, /Invalid|Unterminated|Unexpected/)
  }
  p.write('tsconfig.json', {compilerOptions: {noEmit: true}, include: ['missing/**/*.ts']})
  assert.match(p.run(tsb, ['-p', '.'], 1).stderr, /no TypeScript inputs/)
})

for (const [label, text] of Object.entries({
  'overloads, generic calls, and assertions': `
    interface Box<T> { value: T }
    type Name = string;
    function get<T>(x: Box<T>): T { return x.value! }
    function repeat(value: string, n: number): string;
    function repeat(value: Name, n = 2): Name { return value.repeat(n) }
    const box = { value: 'hi' } satisfies Box<Name>
    console.log(repeat(get<Name>(box), <number>3));`,
  'class heritage, field modifiers and closures': `
    interface Shape { area(): number }
    abstract class Base<T> { abstract area(): number; protected readonly unit = 2; }
    class Square extends Base<number> implements Shape {
      private size: number;
      constructor(size: number) { super(); this.size = size }
      public override area() { return this.size ** 2 * this.unit }
    }
    const read = (x: Shape) => x.area();
    console.log(read(new Square(3)));`,
  'binding patterns and default arguments': `
    const fn = ({ a, b = 3 }: {a:number; b?:number}, ...rest: number[]) => [a, b, ...rest];
    let [first, ...others]: number[] = fn({a: 2}, 4, 6);
    console.log(first, others.join(','));`,
  'template expressions and async functions': `
    const id = async <T>(x: T): Promise<T> => x;
    async function print(this: void) {
      let v = await id<number>(4);
      console.log(\`value=\${v as number}\`);
    }
    print();`,
  'type-only references and side-effect imports': `
    import type {Missing} from './does-not-exist.js';
    import './side.mjs';
    import {type A, twice, unused} from './dep.mjs';
    type Name = typeof unused;
    export const r: A = twice(5);
    console.log(r);`
})) {
  test('transpiled JavaScript agrees with tsc for ' + label, t => {
    const p = project(t, { 'case.ts': text, 'package.json': {type: 'module'},
      'side.mjs': 'console.log("effect");', 'dep.mjs': 'export function twice(x) { return x*2 }' })
    const result = p.run(tsb, ['--transpile', 'case.ts'])
    p.write('actual.mjs', result.stdout)
    p.run(tsc, ['--ignoreConfig', '--noCheck', '--target', 'esnext', '--module', 'esnext', 'case.ts'])
    const expected = p.run(process.execPath, ['case.js'])
    assert.ok(expected.stdout.trim())
    assert.equal(p.run(process.execPath, ['actual.mjs']).stdout, expected.stdout)
  })
}
