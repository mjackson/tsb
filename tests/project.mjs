// All filesystem and runtime checks here use locally authored fixtures.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { SourceMap } from 'node:module'
import { createInterface } from 'node:readline'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { basename, dirname, join, normalize, relative, resolve } from 'node:path'

if (!process.env.TSB_SHARD && process.argv.length === 2 && !process.execArgv.some(a => a.includes('test'))) {
  const shards = Math.max(1, Math.min(4, availableParallelism()))
  if (shards > 1) {
    const results = await Promise.all(Array.from({ length: shards }, (_, i) => new Promise((res, rej) => {
      const child = spawn(process.execPath, [process.argv[1]], {
        env: { ...process.env, TSB_SHARD: `${i}/${shards}` },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const out = []
      const err = []
      child.stdout.on('data', d => out.push(d))
      child.stderr.on('data', d => err.push(d))
      child.on('error', rej)
      child.on('close', (code, signal) => res({
        i, code, signal,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      }))
    })))
    let failed = false
    for (const r of results) {
      if (r.code !== 0 || r.signal) {
        failed = true
        if (r.stdout) process.stdout.write(r.stdout)
        if (r.stderr) process.stderr.write(r.stderr)
        console.error(`project.mjs shard ${r.i + 1}/${shards} failed (exit=${r.code}, signal=${r.signal})`)
      }
    }
    if (!failed) {
      let total = 0
      for (const r of results) {
        const m = r.stdout.match(/(?:#|ℹ)\s+pass\s+(\d+)/)
        if (m) total += Number(m[1])
      }
      console.log(`project.mjs: passed ${total} tests across ${shards} parallel shards.`)
    }
    process.exit(failed ? 1 : 0)
  }
}

const nodeTest = (await import('node:test')).default
const shardSpec = process.env.TSB_SHARD?.split('/').map(Number)
let testIndex = 0
const test = shardSpec
  ? (name, ...rest) => { if (testIndex++ % shardSpec[1] === shardSpec[0]) return nodeTest(name, ...rest) }
  : nodeTest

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
  function run(binary, args, status = 0, env = {}) {
    const r = spawnSync(binary, args, { cwd, timeout: 20000, encoding: 'utf8',
      env: { ...process.env, TSB_LIB_DIR: libs, ...env } })
    assert.ifError(r.error)
    assert.equal(r.status, status, [binary, ...args, r.stderr, r.stdout].join(' '))
    return r
  }
  return { cwd, write, run, read: path => readFileSync(join(cwd, path), 'utf8') }
}

function projectInputs(p, binary, flags = []) {
  const names = p.run(binary, ['-p','.', '--listFiles',...flags]).stdout.trim().split('\n')
  return names.map(file => {
    if (/^lib(?:\..+)?\.d\.ts$/.test(basename(file))) return basename(file)
    return relative(realpathSync(p.cwd), realpathSync(resolve(p.cwd, file)))
  }).sort()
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
  assert.deepEqual(projectInputs(p,tsb), projectInputs(p,tsc))
  assert.deepEqual(projectInputs(p,tsb).filter(path => path.startsWith('src/')), ['src/main.ts','src/nested/dep.ts'])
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
  'parameter properties initialize after super and before user statements': `
    class Base { constructor(public x: number) { console.log('base', this.x) } }
    class Derived extends Base {
      flag = Object.hasOwn(this, 'label');
      constructor(public readonly label: string, private size = 3) {
        'directive'
        super(size)
        console.log(this.label, this.size, this.flag)
      }
    }
    console.log(Object.keys(new Derived('hello')).join(','));`,
  'enum arithmetic, forward and reverse mappings': `
    export enum Status { Zero, Value = 6 * 7, Next, Tag = 'ok', Also = Tag, Both = (1 << 6) | 1 }
    enum Other { Copy = Status.Value, Next }
    console.log(Status.Zero, Status[42], Status.Next, Status.Tag, Status.Also, Status.Both, Other[43]);`,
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

test('compile a project with local and installed imports, execute it and reject a cross-file error', t => {
  const entry = [
    'import { format, type Reading } from "./model.js";',
    'import { twice } from "arithmetic";',
    'const reading: Reading = {value: twice(21)};',
    'console.log(format(reading));', ''
  ].join('\n')
  const model = [
    'export interface Reading { value: number }',
    'export function format(input: Reading): string {',
    '  const tag: string = "✓";',
    '  return tag + String(input.value);',
    '}', ''
  ].join('\n')
  const p = project(t, {
    'package.json': {type: 'module'},
    'tsconfig.json': { compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true,
      noEmitOnError: true, rootDir: 'src', outDir: 'dist', sourceMap: true,
      inlineSources: true, lib: ['es2015', 'dom'], skipLibCheck: true
    }, include: ['src/**/*.ts'] },
    'src/index.ts': entry, 'src/model.ts': model,
    'node_modules/arithmetic/package.json': { name: 'arithmetic', type: 'module',
      exports: {'.': {types: './index.d.ts', import: './index.js'}} },
    'node_modules/arithmetic/index.d.ts': 'export declare function twice(n: number): number;',
    'node_modules/arithmetic/index.js': 'export const twice = n => 2*n;'
  })
  p.run(tsb, ['-p', 'tsconfig.json'])
  p.run(tsc, ['-p', '.', '--outDir', 'reference'])
  assert.equal(p.run(process.execPath, ['dist/index.js']).stdout, '✓42\n')
  assert.equal(p.run(process.execPath, ['reference/index.js']).stdout, '✓42\n')
  for (const [name, source] of [['index', entry], ['model', model]]) {
    const map = JSON.parse(p.read(`dist/${name}.js.map`))
    const expected = JSON.parse(p.read(`reference/${name}.js.map`))
    assert.deepEqual(map.sources, expected.sources)
    assert.deepEqual(map.sourcesContent, [source])
    assert.equal(map.file, expected.file)
    assert.equal(map.version, 3)
    assert.ok(map.mappings.length)
    assert.doesNotMatch(p.read(`dist/${name}.js`), /Reading|: string/)
  }
  const before = p.read('dist/index.js')
  const beforeMap = p.read('dist/index.js.map')
  p.write('src/index.ts', entry.replace('twice(21)', 'twice("bad")'))
  const bad = p.run(tsb, ['-p', '.'], 2)
  const reference = p.run(tsc, ['--pretty', 'false', '-p', '.', '--noEmit'], 2)
  assert.equal(bad.stderr, reference.stdout)
  assert.match(bad.stderr, /src\/index\.ts\(3,40\): error TS2345/)
  assert.equal(p.read('dist/index.js'), before)
  assert.equal(p.read('dist/index.js.map'), beforeMap)
})

for (const inline of [false, true]) {
  test('source maps preserve UTF-16 columns after erased annotations, inline=' + inline, t => {
    const source = [
      'export function explode(emoji: string): never {',
      "  const label: string = '💡' + emoji; throw new Error(label);",
      '}', "explode('bad');", ''
    ].join('\r\n')
    const p = project(t, { 'src/lib.mts': source, 'tsconfig.json': {
      compilerOptions: {outDir: 'dist', rootDir: 'src', inlineSources: true, inlineSourceMap: inline, sourceMap: !inline}
    } })
    p.run(tsb, ['-p', '.'])
    assert.equal(existsSync(join(p.cwd, 'dist/lib.mjs.map')), !inline)
    const result = p.run(process.execPath, ['--enable-source-maps', 'dist/lib.mjs'], 1)
    const column = source.split('\r\n')[1].indexOf('new Error') + 1
    assert.ok(result.stderr.includes(`src/lib.mts:2:${column}`), result.stderr)
    assert.match(result.stderr, /src\/lib\.mts:4:1/)
  })
}

test('unsupported runtime transforms prevent publishing any planned file', t => {
  const p = project(t, {
    'tsconfig.json': { compilerOptions: {outDir: 'dist', module: 'esnext'}, files: ['a.ts', 'b.ts'] },
    'a.ts': 'export const a = 1;', 'b.ts': 'namespace N { export using x = { [Symbol.dispose]() {} }; }'
  })
  assert.match(p.run(tsb, ['-p', '.'], 3).stderr, /b\.ts/)
  assert.ok(!existsSync(join(p.cwd, 'dist/a.js')))
})

test('rootDir cannot be escaped by an input outside the configured tree', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions: {rootDir: 'src', outDir: 'dist'}, files: ['src/main.ts', 'outside.ts']},
    'src/main.ts': 'export const a = 1;', 'outside.ts': 'export const b = 2;'
  })
  p.run(tsb, ['-p', '.'], 3)
  assert.ok(!existsSync(join(p.cwd, 'outside.js')))
  assert.ok(!existsSync(join(p.cwd, 'dist/main.js')))
})

test('first build publishes a nested tree and later builds preserve unrelated files', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions: {rootDir: 'src', outDir: 'build/js', sourceMap: true}},
    'src/nested/main.ts': 'export const result: number = 1;'
  })
  p.run(tsb, ['-p', '.'])
  assert.deepEqual(readdirSync(join(p.cwd, 'build')), ['js'])
  assert.match(p.read('build/js/nested/main.js'), /result = 1/)
  assert.deepEqual(JSON.parse(p.read('build/js/nested/main.js.map')).sources, ['../../../src/nested/main.ts'])
  p.write('build/js/extra.txt', 'keep')
  p.write('src/nested/main.ts', 'export const result: number = 2;')
  p.run(tsb, ['-p', '.'])
  assert.equal(p.read('build/js/extra.txt'), 'keep')
  assert.match(p.read('build/js/nested/main.js'), /result = 2/)
})

test('failed directory creation leaves existing files alone', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions: {rootDir: 'src', outDir: 'build/js'}},
    'src/main.ts': 'export const n = 1;', 'build': 'keep'
  })
  assert.match(p.run(tsb, ['-p', '.'], 1).stderr, /could not write project output/)
  assert.equal(p.read('build'), 'keep')
  assert.ok(!readdirSync(p.cwd).some(name => name.startsWith('.tsb-')))
})

test('a package consumer can type-check using only generated declarations', t => {
  const source = [
    'export interface Box<T> {',
    '    value: T;',
    '}',
    'export type Id = number;',
    'export function make<T>(value: T): Box<T> { return {value}; }',
    'export function inc(n: number, by = 1) { return n + by; }',
    'export const answer = 42;',
    'export const box = make("example");',
    'export const render = (n: number) => String(n);',
    'export function label(x: string): string;',
    'export function label(x: number): string;',
    'export function label(x: string | number) { return String(x) }',
    'export enum Flag { Off, On }',
    'export class Counter {',
    '    constructor(public total = 0) {}',
    '    add(x: number) { return this.total += x }',
    '}',
    'const hidden = "private implementation";',
    ''
  ].join('\n')
  const p = project(t, {
    'tsconfig.json': {compilerOptions: {
      declaration: true, declarationMap: true, rootDir: 'src', outDir: 'dist',
      module: 'esnext', target: 'esnext', strict: true, skipLibCheck: true
    }, files:['src/api.ts']},
    'src/api.ts': source, 'package.json':{type:'module'}
  })
  p.run(tsb, ['-p','.'])
  p.run(tsc, ['-p','.', '--outDir','ref'])
  const emitted = p.read('dist/api.d.ts')
  assert.equal(emitted, p.read('ref/api.d.ts').replaceAll('\r\n','\n'))
  assert.doesNotMatch(emitted, /return|hidden|private implementation/)
  const map = JSON.parse(p.read('dist/api.d.ts.map'))
  const expected = JSON.parse(p.read('ref/api.d.ts.map'))
  assert.equal(map.file, expected.file)
  assert.deepEqual(map.sources, expected.sources)
  assert.ok(map.mappings.length)
  assert.match(p.read('dist/api.js'), /class Counter/)
  const code = [
    'import { inc, answer, make, box, render, Counter, Flag, label } from "demo";',
    'const count: number = inc(answer);',
    'const value: number = make(1).value;',
    'const text: string = box.value;',
    'const printed: string = render(count);',
    'const title: string = label(3);',
    'const total: number = new Counter().add(Flag.On);',
    ''
  ].join('\n')
  const consumer = project(t, {
    'node_modules/demo/package.json': {name:'demo',types:'./index.d.ts'},
    'node_modules/demo/index.d.ts': emitted,
    'main.ts':code,
    'tsconfig.json': {files:['main.ts'], compilerOptions:{
      noEmit:true, strict:true, module:'esnext', moduleResolution:'bundler'
    }}
  })
  for (const binary of [tsb,tsc]) consumer.run(binary, ['-p','.'])
  consumer.write('main.ts', code.replace('inc(answer)', 'inc("bad")'))
  const failure = consumer.run(tsb, ['-p','.'], 2)
  assert.match(failure.stderr,/TS2345/)
  assert.equal(failure.stderr, consumer.run(tsc, ['-p','.', '--pretty','false'], 2).stdout)
})

test('declaration-only builds support alternate extensions and a separate declarationDir', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions:{rootDir:'src', outDir:'js', declarationDir:'types'},
      files:['src/a.mts','src/nested/b.cts']},
    'src/a.mts': 'export const text: string = "yes";',
    'src/nested/b.cts': 'export const n: number = 3;'
  })
  p.run(tsb, ['-p','.', '-d', '--emitDeclarationOnly', '--declarationMap'])
  assert.ok(!existsSync(join(p.cwd, 'js')))
  for (const file of ['a.d.mts','nested/b.d.cts']) {
    assert.match(p.read('types/'+file), /export declare const/)
    const map = JSON.parse(p.read('types/'+file+'.map'))
    assert.equal(map.version, 3)
    assert.equal(map.file, file.split('/').at(-1))
  }
  sameErrors(p, ['--emitDeclarationOnly'], /TS5069/)
})

test('include leaves out files next to a file with a preferred extension, as tsc does', t => {
  const texts = {ts:'export const n = 1;', tsx:'export const n = 1;', 'd.ts':'export declare const n: number;', js:'export const n = 1;', jsx:'export const n = 1;'}
  for (const kind of ['m','c']) {
    texts[`${kind}ts`] = texts.ts
    texts[`d.${kind}ts`] = texts['d.ts']
    texts[`${kind}js`] = texts.js
  }
  const files = {}
  const add = (stem, ...extensions) => { for (const ext of extensions) files[`${stem}.${ext}`] = texts[ext] }
  add('src/a', 'ts', 'tsx', 'd.ts', 'js', 'jsx')
  add('src/b', 'tsx', 'd.ts', 'js')
  add('src/c', 'd.ts', 'js', 'jsx')
  add('src/d', 'js', 'jsx')
  add('src/a.b', 'ts', 'd.ts')
  add('src/e', 'mts', 'd.mts', 'mjs', 'cts', 'd.cts', 'cjs', 'ts')
  add('src/f', 'd.mts', 'mjs', 'd.cts', 'cjs')
  add('src/dir/a', 'js')
  add('lib/a', 'd.ts', 'js')
  const p = project(t, files)
  for (const allowJs of [false, true]) {
    for (const config of [{}, {include:['src']}, {include:['src/*.js','src/*.jsx','src']}, {include:['src/**/*.d.ts','lib','src/*.js']},
      {include:['src/*.d.ts','src/*.ts']}, {files:allowJs ? ['src/a.js','lib/a.js'] : ['src/a.tsx'], include:['src','lib']}, {files:['src/a.d.ts'], include:['src']}, {files:['src/e.cts','src/b.d.ts'], include:['src/**/*']},
      {files:['src/e.mts'], include:['src']}, {files:['src/e.mts','src/e.cts','src/f.d.mts','src/e.d.cts']}, {files:['src/e.mts','src/a.ts'], include:['lib']}, {files:['src/e.d.mts'], include:['src','src/a.ts']}]) {
      p.write('tsconfig.json', {compilerOptions:{lib:['es5'], types:[], jsx:'preserve', noEmit:true, allowJs}, ...config})
      assert.deepEqual(projectInputs(p, tsb), projectInputs(p, tsc), JSON.stringify({allowJs, ...config}))
    }
  }
})

test('a project without outDir can be built again', t => {
  const listed = project(t, {'tsconfig.json': {compilerOptions:{lib:['es5'], types:[], declaration:true}, files:['src/m.mts'], include:['src']}, 'src/m.mts':'export const m = 1;'})
  for (const binary of [tsb, tsb, tsc]) listed.run(binary, ['-p','.'])
  for (const options of [{declaration:true, declarationMap:true}, {allowJs:true}, {allowJs:true, declaration:true, incremental:true}, {composite:true}]) {
    const p = project(t, {
      'tsconfig.json': {compilerOptions:{lib:['es5'], types:[], module:'nodenext', jsx:'react-jsx', ...options}},
      'src/a.ts':'import { b } from "./b.js"; export const a = b;', 'src/b.ts':'export const b = 1;', 'src/m.mts':'export const m = 1;'
    })
    const files = () => readdirSync(p.cwd, {recursive:true}).sort().map(name => statSync(join(p.cwd,name)).isFile() ? [name, p.read(name)] : name)
    p.run(tsb, ['-p','.'])
    const first = files()
    p.run(tsc, ['-p','.','--noEmit'])
    rmSync(join(p.cwd,'tsconfig.tsbuildinfo'), {force:true})
    p.run(tsb, ['-p','.'])
    assert.deepEqual(files(), first)
    p.write('src/b.ts', 'export const b = "two";')
    p.run(tsb, ['-p','.'])
    assert.match(p.read('src/b.js'), /two/)
    p.run(tsb, ['-b','.'])
    p.run(tsb, ['-b','.'])
    p.run(tsb, ['-b','.','--clean'])
  }
})

test('absolute paths, paths above the project and symlinked projects build like tsc', t => {
  const p = project(t, {
    'app/tsconfig.json': {compilerOptions:{lib:['es5'], types:[], rootDir:'src', outDir:'../out', sourceMap:true, declaration:true, declarationMap:true}},
    'app/src/a.ts':'export const a = 1;', 'app/src/sub/b.ts':'export const b = 2;'
  })
  const root = realpathSync(p.cwd), app = join(root,'app')
  symlinkSync('app', join(root,'link'))
  const names = () => readdirSync(root, {recursive:true}).sort().filter(name => !name.startsWith('link/') && /\.(js|map|d\.ts)$/.test(name))
  const build = (binary, args, cwd) => {
    const r = spawnSync(binary, args, {cwd, timeout:20000, encoding:'utf8', env:{...process.env, TSB_LIB_DIR:libs, PWD:cwd}})
    assert.ifError(r.error)
    assert.equal(r.status, 0, [binary, ...args, r.stderr, r.stdout].join(' '))
    const files = Object.fromEntries(names().map(name => [name, name.endsWith('.map') ? JSON.parse(p.read(name)).sources : '']))
    for (const name of Object.keys(files)) rmSync(join(root,name))
    return files
  }
  const same = (args, cwd) => {
    const files = build(tsb, args, cwd)
    assert.notDeepEqual(files, {})
    assert.deepEqual(files, build(tsc, args, cwd), args.join(' '))
  }
  for (const project of ['.', app]) {
    same(['-p',project], app)
    for (const rootDir of ['.','src','..','../..','../app','../app/src',app,join(app,'src'),root]) same(['-p',project,'--rootDir',rootDir], app)
    for (const outDir of ['dist','../out','../app/dist','../../'+basename(root)+'/up',join(app,'dist'),join(root,'out')]) same(['-p',project,'--outDir',outDir], app)
    same(['-p',project,'--rootDir','../..','--declarationDir','../types','--sourceRoot','/s'], app)
  }
  for (const project of ['app',app]) for (const rootDir of ['.','app/src',join(app,'src')]) same(['-p',project,'--rootDir',rootDir,'--outDir','out'], root)
  for (const rootDir of ['src','.']) same(['-p','.','--rootDir',join(root,'link',rootDir),'--outDir','dist'], join(root,'link'))
  for (const args of [['-p','link'],['-p','link/'],['-p',join(root,'link')],['-b','link']]) {
    same(args, root)
    rmSync(join(root,'out'), {recursive:true, force:true})
    for (const name of ['app','out','.']) rmSync(join(root,name,'tsconfig.tsbuildinfo'), {force:true})
  }
})

test('inputs written as a path that leaves the project and comes back build like tsc', t => {
  const p = project(t, {'app/src/a.ts':'export const a = 1;', 'app/src/sub/b.ts':'export const b = 2;', 'app/tsconfig.json':'', 'base.json':''})
  const root = realpathSync(p.cwd), app = join(root,'app')
  const names = () => readdirSync(root, {recursive:true}).sort().filter(name => /\.(js|map|d\.ts)$/.test(name))
  const build = (binary, args, cwd) => {
    for (let i = 0; i < 2; i++) {
      const r = spawnSync(binary, args, {cwd, timeout:20000, encoding:'utf8', env:{...process.env, TSB_LIB_DIR:libs, PWD:cwd}})
      assert.ifError(r.error)
      assert.equal(r.status, 0, [binary, ...args, i, p.read('base.json'), p.read('app/tsconfig.json'), r.stderr, r.stdout].join(' '))
    }
    const files = Object.fromEntries(names().map(name => [name, name.endsWith('.map') ? JSON.parse(p.read(name)).sources : '']))
    for (const name of Object.keys(files)) rmSync(join(root,name))
    return files
  }
  const same = (base, config) => {
    const options = {lib:['es5'], types:[], sourceMap:true}
    p.write('base.json', {...base, compilerOptions:{...options, ...base.compilerOptions}})
    p.write('app/tsconfig.json', {...config, ...(config.compilerOptions && {compilerOptions:{...options, ...config.compilerOptions}})})
    for (const [cwd, project] of [[app,'.'], [root,'app'], [app,app]]) {
      const files = build(tsb, ['-p',project], cwd)
      assert.notDeepEqual(files, {})
      assert.deepEqual(files, build(tsc, ['-p',project], cwd))
    }
  }
  for (const base of ['../base.json', join(root,'base.json')]) {
    for (const rootDir of ['app/src','app','.']) for (const inputs of [{include:['app/src']}, {files:['app/src/a.ts','app/src/sub/b.ts']}])
      same({compilerOptions:{rootDir, outDir:'app/dist'}, ...inputs}, {extends:base})
    // The second build must not take the outputs of the first one.
    for (const options of [{allowJs:true}, {declaration:true}, {declaration:true, declarationDir:'app/types'}])
      same({compilerOptions:{rootDir:'.', outDir:'app/dist', ...options}, include:['app']}, {extends:base})
  }
  same({}, {compilerOptions:{rootDir:'../app/src', outDir:'dist'}, include:['../app/src']})
  same({}, {compilerOptions:{rootDir:'src', outDir:'../app/dist', declaration:true}, include:['../app/src'], exclude:['../app/src/sub']})
  // `exclude` is compared with inputs that are written in another way.
  for (const exclude of ['app/src/sub','app/src/s*','app/**/b.ts','app/**/*b.ts','**/sub',join(app,'src/sub')]) {
    same({compilerOptions:{rootDir:'app/src', outDir:'app/dist', declaration:true}, exclude:['app/dist',exclude]}, {extends:'../base.json'})
  }
  same({}, {compilerOptions:{rootDir:'src', outDir:'dist'}, include:['../app/src'], exclude:['src/sub']})
})

test('an output that differs from an input only in case does not replace it', t => {
  const files = {'src/a.js':'export const a = 1;', 'src/é/B.js':'export const b = 1;', 'src/d.json':'{"d": 1}', 'src/c.ts':'export const c = 1;'}
  const p = project(t, {...files, 'tsconfig.json': ''})
  const ignoresCase = existsSync(join(p.cwd,'TSCONFIG.JSON'))
  for (const [outDir, rootDir] of [['SRC','src'], ['Src','./src'], [join(realpathSync(p.cwd),'SRC'),'src']]) {
    p.write('tsconfig.json', {compilerOptions:{lib:['es5'], types:[], allowJs:true, sourceMap:true, declaration:true, rootDir, outDir}, files:Object.keys(files)})
    if (ignoresCase) sameOutputErrors(p, [], /TS5055: .*a\.js/)
    else p.run(tsb, ['-p','.'])
    for (const [name, text] of Object.entries(files)) assert.equal(p.read(name), text)
  }
})

test('an output outside the current folder that is an input does not replace it', t => {
  const text = '// note\nexport const a = 1;\n'
  const p = project(t, {'src/a.js':text, 'tsconfig.json': ''})
  const real = realpathSync(p.cwd)
  const name = basename(real), upper = name.toUpperCase()
  const ignoresCase = existsSync(join(p.cwd,'TSCONFIG.JSON'))
  const check = (outDir, args = [], folder) => {
    p.write('tsconfig.json', {compilerOptions:{lib:['es5'], types:[], allowJs:true, removeComments:true, rootDir:'src', outDir}, include:['src'], exclude:[]})
    sameOutputErrors(p, args, /TS5055: .*a\.js/, folder)
    assert.equal(p.read('src/a.js'), text)
  }
  check('../'+name+'/src')
  check(join(real,'src'))
  if (ignoresCase) {
    check('../'+upper+'/src')
    check(join(dirname(real),upper,'src'))
    check(join(real,'src'), [], '../'+upper)
    check(undefined, ['--outDir','src'], '../'+upper)
  }
  // tsc would replace this file.
  symlinkSync(real, join(p.cwd,'link'))
  p.write('tsconfig.json', {compilerOptions:{lib:['es5'], types:[], allowJs:true, removeComments:true, rootDir:'src', outDir:join(p.cwd,'link/src')}, include:['src'], exclude:[]})
  assert.match(p.run(tsb, ['-p','.'], 2).stderr, /TS5055: .*a\.js/)
  assert.equal(p.read('src/a.js'), text)
})

test('excluded folders are found as the file system finds them', t => {
  const p = project(t, {'src/a.ts':'export const a = 1;', 'dist/a.d.ts':'export declare const a = 1;', 'tsconfig.json': ''})
  const ignoresCase = existsSync(join(p.cwd,'TSCONFIG.JSON'))
  for (const [options, exclude] of [[{outDir:'Dist'}], [{outDir:'out', declarationDir:'Dist'}], [{outDir:'Dist'},['Dist']], [{outDir:'Dist'},['D*st/**']], [{outDir:'Dist'},['**/A.d.ts']]]) {
    p.write('tsconfig.json', {compilerOptions:{lib:['es5'], types:[], rootDir:'src', declaration:true, ...options}, exclude})
    const inputs = ignoresCase ? ['lib.decorators.d.ts','lib.decorators.legacy.d.ts','lib.es5.d.ts','src/a.ts'] : projectInputs(p, tsc, ['--noEmit'])
    assert.deepEqual(projectInputs(p, tsc, ['--noEmit']), inputs)
    assert.deepEqual(projectInputs(p, tsb, ['--noEmit']), inputs)
    if (ignoresCase) p.run(tsb, ['-p','.'])
  }
})

test('the output folders are excluded as absolute and relative paths', t => {
  const p = project(t, {'proj/src/a.ts':'export const a = 1;', 'proj/src/d.json':'{"d": 1}'})
  const real = join(realpathSync(p.cwd),'proj'), link = join(realpathSync(p.cwd),'link')
  symlinkSync('proj', link)
  const build = (binary, cwd, args, status = 0) => {
    const r = spawnSync(binary, ['-p','.', ...args], {cwd, timeout:20000, encoding:'utf8', env:{...process.env, PWD:cwd, TSB_LIB_DIR:libs}})
    assert.ifError(r.error)
    assert.equal(r.status, status, [binary, cwd, ...args, r.stdout, r.stderr].join(' '))
  }
  const check = (options, args = []) => {
    p.write('proj/tsconfig.json', {compilerOptions:{lib:['es5'], types:[], rootDir:'.', declaration:true, ...options}})
    for (const cwd of [real, link]) {
      for (const binary of [tsb, tsb, tsc]) build(binary, cwd, args)
      for (const name of readdirSync(real)) if (!['src','tsconfig.json'].includes(name)) rmSync(join(real,name), {recursive:true})
      assert.deepEqual(readdirSync(join(real,'src')).sort(), ['a.ts','d.json'])
    }
  }
  for (const folder of [real, link]) {
    check({}, ['--outDir',join(folder,'dist')])
    check({outDir:join(folder,'dist')})
    check({outDir:'dist'}, ['--declarationDir',join(folder,'types')])
    check({outDir:'dist', declarationDir:join(folder,'types')})
    check({allowJs:true, declaration:false, outDir:join(folder,'dist')})
  }
  check({outDir:'../proj/dist'})
  if (existsSync(join(real,'TSCONFIG.JSON'))) {
    p.write('proj/dist/keep.txt', '')
    p.write('proj/tsconfig.json', {compilerOptions:{lib:['es5'], types:[], rootDir:'.', declaration:true, outDir:join(real,'Dist')}})
    for (const binary of [tsb, tsb, tsc]) build(binary, real, [])
    rmSync(join(real,'dist'), {recursive:true})
  }
  // As in tsc, an output folder is excluded only if it is written like the sources.
  for (const rootDir of ['.', 'src']) for (const outDir of [join(link,'src'), '../link/src']) {
    p.write('proj/tsconfig.json', {compilerOptions:{lib:['es5'], types:[], rootDir, outDir}})
    for (const binary of [tsb, tsb, tsc]) {
      build(binary, real, [])
      const out = rootDir === '.' ? 'src/src' : 'src'
      assert.ok(existsSync(join(real, out, 'a.js')))
      if (binary === tsb) continue
      if (rootDir === '.') rmSync(join(real,'src/src'), {recursive:true}); else rmSync(join(real,'src/a.js'))
    }
  }
  // The JSON file would be written to its own place.
  p.write('proj/tsconfig.json', {compilerOptions:{lib:['es5'], types:[], rootDir:'.', resolveJsonModule:true, outDir:link}, include:['src','src/*.json']})
  build(tsb, real, [])
  assert.equal(p.read('proj/src/d.json'), '{"d": 1}')
  assert.ok(existsSync(join(real,'src/a.js')))
})

test('an output folder that is written through a link hides no sources', t => {
  const check = (files, options, replaced) => {
    const seen = [tsc, tsb].map(binary => {
      const p = project(t, Object.fromEntries(Object.entries(files).map(([name, text]) => ['app/'+name, text])))
      const root = realpathSync(p.cwd), cwd = join(root,'app')
      symlinkSync('app', join(root,'link'))
      const at = Object.fromEntries(Object.entries(options).map(([name, value]) => [name, typeof value === 'string' ? value.replace('LINK', join(root,'link')) : value]))
      p.write('app/tsconfig.json', {compilerOptions:{lib:['es5'], types:[], ...at}})
      const runs = [1, 2].map(() => {
        const r = spawnSync(binary, ['-p','.','--pretty','false'], {cwd, timeout:20000, encoding:'utf8', env:{...process.env, PWD:cwd, TSB_LIB_DIR:libs}})
        assert.ifError(r.error)
        return [r.status === 0, (r.stdout + r.stderr).match(/\S+\(\d+,\d+\): error TS\d+|TS\d+(?=:)|tsb: .*/g)]
      })
      for (const [name, text] of Object.entries(files)) assert.ok(replaced && binary === tsc || p.read('app/'+name) === text, name)
      return [runs, readdirSync(cwd, {recursive:true}).sort()]
    })
    if (!replaced) assert.deepEqual(seen[1], seen[0], JSON.stringify([files, options]))
    else assert.deepEqual(seen[1][0][0], [false, ['TS5055']])
  }
  const js = {allowJs:true, checkJs:true, rootDir:'.'}, ts = {'src/a.ts':'export const a = 1;'}
  check({'src/a.js':'export const a = 1;\na();', 'main.js':'export const m = 1;'}, {...js, outDir:'LINK/src'})
  check({'src/a.js':'export const a = 1;'}, {...js, outDir:'LINK/src'})
  check({'src/u.ts':'export const u: number = G;', 'types/g.d.ts':'declare const G: number;'}, {rootDir:'src', outDir:'dist', declaration:true, declarationDir:'LINK/types'})
  for (const rootDir of ['src','.']) for (const outDir of ['LINK/src','LINK/dist','../link/src']) check(ts, {rootDir, outDir, declaration:true})
  // Here tsc replaces the source.
  check({'src/a.js':'// note\nexport const a = 1;'}, {allowJs:true, removeComments:true, rootDir:'src', outDir:'LINK/src'}, true)
})

test('an import in the wrong case is no output collision', t => {
  const p = project(t, {'src/a.ts':'export const a = 1;', 'src/m.ts':'import {a} from "./A"; export const s: string = a;', 'tsconfig.json':''})
  if (!existsSync(join(p.cwd,'TSCONFIG.JSON'))) return
  const options = {lib:['es5'], types:[], module:'esnext', moduleResolution:'bundler', rootDir:'src', outDir:'dist'}
  const codes = binary => {
    const r = spawnSync(binary, ['-p','.','--pretty','false'], {cwd:p.cwd, timeout:20000, encoding:'utf8', env:{...process.env, TSB_LIB_DIR:libs}})
    assert.ifError(r.error)
    assert.notEqual(r.status, 0)
    return [...new Set((r.stdout + r.stderr).match(/(?<=error )TS\d+/g))].sort()
  }
  for (const force of [true, false]) {
    p.write('tsconfig.json', {compilerOptions:{...options, forceConsistentCasingInFileNames:force}, include:['src']})
    assert.deepEqual(codes(tsb), codes(tsc))
    assert.ok(codes(tsb).includes('TS2322'))
  }
  // Two files with one output are still an error.
  for (const name of ['a.tsx','b.ts','B.tsx']) p.write('src/'+name, 'export const x = 1;')
  for (const files of [['src/a.ts','src/a.tsx'], ['src/b.ts','src/B.tsx']]) {
    p.write('tsconfig.json', {compilerOptions:{...options, jsx:'react-jsx'}, files})
    assert.deepEqual(codes(tsb), ['TS5056'])
    assert.deepEqual(codes(tsc), ['TS5056'])
  }
})

test('outputs stay when only the case of a source name changes', t => {
  const p = project(t, {'tsconfig.json': {compilerOptions:{lib:['es5'], types:[], incremental:true, declaration:true, rootDir:'src', outDir:'dist'}, include:['src']}})
  for (const binary of existsSync(join(p.cwd,'TSCONFIG.JSON')) ? [tsb, tsc] : []) for (const args of [['-b'], ['-p','.']]) {
    p.write('src/a.ts', 'export const a = 1;')
    p.run(binary, args)
    renameSync(join(p.cwd,'src/a.ts'), join(p.cwd,'src/A.ts'))
    p.run(binary, args)
    assert.match(p.read('dist/a.js'), /a = 1/)
    assert.match(p.read('dist/a.d.ts'), /a = 1/)
    p.run(binary, ['-b','--clean'])
    rmSync(join(p.cwd,'dist'), {recursive:true, force:true})
    rmSync(join(p.cwd,'src'), {recursive:true})
  }
})

test('--clean keeps an input that an earlier build wrote', t => {
  const p = project(t, {'tsconfig.json': ''})
  const ignoresCase = existsSync(join(p.cwd,'TSCONFIG.JSON'))
  for (const outDir of ignoresCase ? ['src','SRC'] : ['src']) for (const binary of [tsb, tsc]) {
    p.write('src/a.ts', 'export const a = 1;')
    p.write('tsconfig.json', {compilerOptions:{lib:['es5'], types:[], allowJs:true, incremental:true, rootDir:'src', outDir}, include:['src'], exclude:[]})
    p.run(binary, ['-b'])
    rmSync(join(p.cwd,'src/a.ts'))
    p.run(binary, ['-b','--clean'])
    assert.deepEqual(readdirSync(join(p.cwd,'src')), ['a.js'])
    rmSync(join(p.cwd,'src/a.js'))
  }
})

test('a declaration path collision cannot overwrite a compiler input', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions:{declaration:true},files:['source.ts','source.d.ts']},
    'source.ts':'export const n = 1;', 'source.d.ts':'export declare const k: boolean;'
  })
  sameOutputErrors(p, [], /TS5055: Cannot write file '.*source\.d\.ts'/)
  assert.equal(p.read('source.d.ts'), 'export declare const k: boolean;')
})

// The errors and the written files are those of tsc, which exits with 1 when it
// has skipped a file. The inputs stay as they are.
function sameOutputErrors(p, args, pattern, folder = '.') {
  const files = () => Object.fromEntries(readdirSync(p.cwd, {recursive:true}).sort()
    .filter(name => statSync(join(p.cwd,name)).isFile()).map(name => [name, p.read(name)]))
  const before = files()
  const written = () => {
    const all = files()
    for (const [name, text] of Object.entries(before)) {
      assert.equal(all[name], text, name)
      delete all[name]
    }
    for (const name of Object.keys(all)) rmSync(join(p.cwd,name))
    return Object.keys(all).filter(name => !name.endsWith('.tsbuildinfo'))
  }
  const actual = p.run(tsb, ['-p',folder, ...args], 2).stderr
  const actualFiles = written()
  const r = spawnSync(tsc, ['-p',folder, '--pretty','false', ...args], { cwd: p.cwd, timeout: 20000, encoding: 'utf8' })
  assert.ifError(r.error)
  assert.equal(actual, r.stdout)
  assert.match(actual, pattern)
  assert.deepEqual(actualFiles, written())
}

test('an output that would replace an input or another output is an error, and the others are written', t => {
  const check = (compilerOptions, files, pattern, args = [], inputs) => {
    const p = project(t, {...files, 'tsconfig.json': {compilerOptions:{lib:['es5'], types:[], ...compilerOptions}, ...(inputs && {files:inputs})}})
    sameOutputErrors(p, args, pattern)
    p.run(tsb, ['-p','.', '--noEmit', ...args], compilerOptions.baseUrl || files['bad.ts'] ? 2 : 0)
    return p
  }
  const js = {'a.js':'var a = 1;', 'b.ts':'export const b = 2;'}
  check({allowJs:true}, js, /TS5055: .*a\.js/)
  check({allowJs:true, declaration:true, sourceMap:true, declarationMap:true}, js, /TS5055/)
  check({allowJs:true, noEmitOnError:true}, js, /TS5055/)
  check({allowJs:true, incremental:true}, js, /TS5055/)
  // Errors in files wait, and those about options come after.
  check({allowJs:true, baseUrl:'.'}, {...js, 'bad.ts':'export const n: number = "";'}, /^error TS5055.*\n.*TS5102/)
  check({allowJs:true}, {...js, 'bad.ts':'export const n: number = "";'}, /^error TS5055.*\n$/)
  const same = Object.fromEntries(['a.ts','a.tsx'].map(name => [name, 'export const n = 1;']))
  check({jsx:'react', declaration:true, sourceMap:true}, same, /^error TS5056.*a\.d\.ts/, [], ['a.ts','a.tsx'])
  check({jsx:'react', allowJs:true}, {...same, 'a.js':'export {}', 'a.jsx':'export {}'}, /^error TS5055.*\nerror TS5056.*\n$/, [],
    ['a.ts','a.tsx','a.js','a.jsx'])
  check({allowJs:true, resolveJsonModule:true, outDir:'o'}, {...js, 'a.json':'{}', 'o/a.json':'{}', 'o/b.js':'1'}, /TS5055.*\n.*TS5055/, [],
    ['a.json','o/a.json','o/b.js','b.ts'])
  // An absolute output directory, while the inputs have relative paths.
  const p = project(t, {...js, 'tsconfig.json': {compilerOptions:{lib:['es5'], types:[], allowJs:true}, files:['a.js','b.ts']}})
  sameOutputErrors(p, ['--outDir', realpathSync(p.cwd)], /TS5055: .*a\.js/)
})

test('package config inheritance, path mappings, virtual roots and explicit ambient types agree with tsgo', t => {
  const p = project(t, {
    'node_modules/@team/options/package.json': {name:'@team/options', tsconfig:'./conf/base.json'},
    'node_modules/@team/options/conf/base.json': {compilerOptions: {
      module:'esnext', moduleResolution:'bundler', noEmit:true, strict:true,
      rootDirs:['../../../../src','../../../../generated'],
      paths:{ '@data/*':['../../../../missing/*','../../../../models/*'],
        '@data/special':['../../../../exact/value.ts'] }
    }},
    'tsconfig.json': {extends:'@team/options', compilerOptions:{types:['globals'], typeRoots:['./ambient']},
      files:['src/app/main.ts']},
    'src/app/main.ts': [
      "import { data } from '@data/item';",
      "import { item } from '@data/special';",
      "import { label } from './widget.js';",
      'const checked: number = item + data + globalValue;',
      'const text: string = label;',''
    ].join('\n'),
    'models/item.ts':'export const data: number = 1;',
    'models/special.ts':'export const item = "wrong";',
    'exact/value.ts':'export const item: number = 3;',
    'generated/app/widget.ts':'export const label: string = "ready";',
    'ambient/globals/package.json':{types:'./globals.d.ts'},
    'ambient/globals/globals.d.ts':'declare const globalValue: number;',
    'ambient/wrong/index.d.ts':'declare const globalValue: string;'
  })
  const actual = projectInputs(p,tsb)
  assert.deepEqual(actual, projectInputs(p,tsc))
  assert.equal(actual.filter(file => !file.startsWith('lib.')).length, 5)
  const trace = p.run(tsb, ['-p', '.', '--traceResolution']).stdout
  assert.match(trace, /'@data\/special'.*'exact\/value.ts'/)
  assert.match(trace, /'\.\/widget.js'.*'generated\/app\/widget.ts'/)
  p.write('models/item.ts', 'export const data: string = "bad";')
  assert.equal(p.run(tsb,['-p','.'],2).stderr, p.run(tsc,['-p','.', '--pretty','false'],2).stdout)
})

test('types selects an installed @types package and an empty selection removes it', t => {
  const p = project(t, {
    'tsconfig.json':{compilerOptions:{types:['demo'],noEmit:true},files:['main.ts']},
    'node_modules/@types/demo/index.d.ts':'declare const globalName: string;',
    'main.ts':'const value: string = globalName;'
  })
  for (const binary of [tsb,tsc]) p.run(binary,['-p','.'])
  p.write('tsconfig.json',{compilerOptions:{types:[],noEmit:true},files:['main.ts']})
  assert.match(p.run(tsb,['-p','.'],2).stderr,/TS2304/)
  assert.match(p.run(tsc,['-p','.', '--pretty','false'],2).stdout,/TS2304/)
})

test('the package cache distinguishes import, require and nested node_modules', t => {
  const p = project(t, {
    'tsconfig.json':{compilerOptions:{module:'nodenext',moduleResolution:'nodenext',noEmit:true},
      files:['src/first.mts','src/second.mts','src/third.cts','src/nested/fourth.mts']},
    'node_modules/dual/package.json':{name:'dual',exports:{
      '.':{import:'./entry.mjs',require:'./entry.cjs'}}},
    'node_modules/dual/entry.d.mts':'export declare const value: number;',
    'node_modules/dual/entry.d.cts':'export declare const value: string;',
    'src/nested/node_modules/dual/package.json':{name:'dual',types:'./local.d.ts'},
    'src/nested/node_modules/dual/local.d.ts':'export declare const value: boolean;',
    'src/first.mts':"import {value} from 'dual'; const x: number = value;",
    'src/second.mts':"import {value} from 'dual'; const x: number = value;",
    'src/third.cts':"import {value} from 'dual'; const x: string = value;",
    'src/nested/fourth.mts':"import {value} from 'dual'; const x: boolean = value;"
  })
  for (const binary of [tsb,tsc]) p.run(binary,['-p','.'])
  const trace = p.run(tsb,['-p','.', '--traceResolution']).stdout
  assert.equal(trace.match(/entry\.d\.mts/g)?.length, 2)
  assert.equal(trace.match(/entry\.d\.cts/g)?.length, 1)
  assert.match(trace,/nested\/node_modules\/dual\/local\.d\.ts/)
})

test('target defaults resolve the same standard library graphs and values as tsgo', t => {
  const p = project(t, {
    'tsconfig.json':{compilerOptions:{noEmit:true, skipLibCheck:true}, files:['app.ts']},
    'app.ts':'class App { log(x: string) { console.log(x); } } const el = document.createElement("a");'
  })
  for (const target of [null,'es2015','es2022','es2026','esnext']) {
    const args = target ? ['--target',target] : []
    assert.deepEqual(projectInputs(p,tsb,args),projectInputs(p,tsc,args))
  }
  p.write('tsconfig.json',{compilerOptions:{lib:['es2015'],noEmit:true},files:['app.ts']})
  assert.match(p.run(tsb, ['-p','.'],2).stderr,/Cannot find name 'document'/)
})

// tsb reports the same errors about the project as tsc, and goes on as far.
function sameErrors(p, args, pattern) {
  const actual = p.run(tsb, ['-p','.', ...args], 2).stderr
  assert.equal(actual, p.run(tsc, ['-p','.', '--pretty','false', ...args], 2).stdout)
  assert.match(actual, pattern)
}

test('options that contradict each other are reported as tsc does, and output is still written', t => {
  const cases = [
    [5102, {baseUrl:'src'}], [5102, {baseUrl:'../up'}], [5102, {outFile:'x.js'}], [5102, {downlevelIteration:false}],
    [5052, {strict:false, strictPropertyInitialization:true}], [5052, {strict:false, exactOptionalPropertyTypes:true}],
    [5052, {allowJs:false, checkJs:true}], [5052, {emitDecoratorMetadata:true}], [5052, {jsx:'react', jsxFragmentFactory:'F'}],
    [5053, {allowJs:true, isolatedDeclarations:true}], [5053, {sourceMap:true, inlineSourceMap:true}],
    [5053, {mapRoot:'m', inlineSourceMap:true}], [5053, {jsx:'react', reactNamespace:'R', jsxFactory:'h'}],
    [5069, {isolatedDeclarations:true}], [5069, {mapRoot:'m'}], [5069, {declarationDir:'d'}], [5069, {declarationMap:true}],
    [5069, {emitDeclarationOnly:true}],
    [6304, {composite:true, declaration:false}], [6379, {composite:true, incremental:false}],
    [5061, {paths:{'a*b*':['./x']}}], [5066, {paths:{a:[]}}], [5062, {paths:{a:['./x', './x*y*']}}],
    [5090, {paths:{a:['./x', 'q']}}], [5116, {paths:{a:['//net/x']}}],
    [5051, {inlineSources:true, sourceRoot:'r'}],
    [5091, {isolatedModules:true, preserveConstEnums:false}], [5091, {verbatimModuleSyntax:true, preserveConstEnums:false}],
    [5067, {jsx:'react', jsxFactory:'1x'}], [18035, {jsx:'react', jsxFactory:'h', jsxFragmentFactory:'1x'}],
    [5059, {jsx:'react', reactNamespace:'a.b'}],
    [5089, {jsx:'react-jsx', jsxFactory:'h', jsxFragmentFactory:'F'}], [5089, {jsx:'react-jsxdev', reactNamespace:'R'}],
    [5089, {jsx:'react', jsxImportSource:'p'}],
    [5095, {module:'nodenext', moduleResolution:'bundler'}], [5109, {module:'node18', moduleResolution:'bundler'}],
    [5110, {module:'esnext', moduleResolution:'nodenext'}], [5110, {module:'commonjs', moduleResolution:'node16'}],
    [5110, {moduleResolution:'nodenext'}],
  ]
  for (const [code, compilerOptions] of cases) {
    // The type error waits until the options are right.
    const p = project(t, {
      'tsconfig.json': {compilerOptions:{lib:['es5'], ...compilerOptions}, files:['app.ts']},
      'app.ts': 'export const answer: number = "x";'
    })
    const label = JSON.stringify(compilerOptions)
    sameErrors(p, [], new RegExp(`TS${code}:`))
    assert.equal(existsSync(join(p.cwd,'app.js')), !compilerOptions.emitDeclarationOnly, label)
  }
})

test('an output directory needs a rootDir unless the inputs are next to the configuration', t => {
  const compilerOptions = {lib:['es5'], types:[], outDir:'out'}
  const p = project(t, { 'app/src/a.ts': 'export const n: number = "";', 'app/src/x/b.ts': 'export {}', 'app/bin/c.d.ts': 'export {}' })
  const write = (options, rest = {}) => p.write('app/tsconfig.json', {compilerOptions:{...compilerOptions, ...options}, ...rest})
  // `here` has the project in the current directory.
  const here = {...p, run: (binary, args, status) => {
    const r = spawnSync(binary, args, { cwd: join(p.cwd,'app'), timeout: 20000, encoding: 'utf8', env: {...process.env, TSB_LIB_DIR: libs} })
    assert.equal(r.status, status, r.stderr + r.stdout)
    return r
  }}
  const outside = () => {
    const actual = p.run(tsb, ['-p','app'], 2).stderr
    assert.equal(actual, p.run(tsc, ['-p','app', '--pretty','false'], 2).stdout)
  }
  for (const options of [{}, {outDir:undefined, declaration:true, declarationDir:'types'}, {declaration:true, declarationDir:'types'}, {baseUrl:'.'}]) {
    write(options)
    sameErrors(here, [], /^tsconfig\.json\(1,\d+\): error TS5011: .* is '\.\/src'/)
    outside()
  }
  p.run(tsb, ['-p','app'], 2)
  assert.ok(existsSync(join(p.cwd,'app/out/src/a.js')))
  p.write('app/base.json', {compilerOptions})
  p.write('app/tsconfig.json', {extends:'./base.json', include:['src']})
  sameErrors(here, [], /^error TS5011/)
  write({outDir:undefined})
  sameErrors(here, ['--outDir','out'], /TS5011/)

  // The type error is reported again when there is nothing to say about the options.
  for (const options of [{rootDir:'.'}, {rootDir:'src'}, {composite:true}, {noEmit:true}]) {
    write(options, {include:['src']})
    sameErrors(here, [], /^src\/a\.ts\(1,14\): error TS2322.*\n$/)
  }
  p.write('app/top.ts', 'export {}')
  write({}, {include:['src','top.ts']})
  sameErrors(here, [], /^src\/a\.ts\(1,14\): error TS2322.*\n$/)
  p.write('app/src/a.ts', 'import x from "../x.json"; export const n: number = x;')
  p.write('app/x.json', '{}')
  write({resolveJsonModule:true}, {include:['src']})
  sameErrors(here, [], /^src\/a\.ts\(1,41\): error TS2322.*\n$/)
})

test('reactNamespace names the object that creates elements', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions:{lib:['es5'], jsx:'react', reactNamespace:'View'}, files:['app.tsx']},
    'app.tsx': 'declare global { namespace JSX { interface IntrinsicElements { p: {} } } }\ndeclare const View: any;\nexport const a = <><p/></>;'
  })
  p.run(tsb, ['-p','.'])
  assert.match(p.read('app.js'), /View\.createElement\(View\.Fragment, null,\s*View\.createElement\("p", null\)\)/)
  p.run(tsc, ['-p','.'])
  assert.match(p.read('app.js'), /View\.createElement\(View\.Fragment, null,\s*View\.createElement\("p", null\)\)/)
})

test('option errors point at the setting in the project configuration, or nowhere', t => {
  const p = project(t, {
    'base.json': {compilerOptions:{sourceMap:true, inlineSourceMap:true}},
    'app.ts': 'export {}'
  })
  const settings = [
    '{ // note\n  "extends": "./base.json", "compilerOptions": { /* a */ "strict" : true, },\n  "files": ["app.ts"], }',
    '{"extends": "./base.json", "files": ["app.ts"]}',
    '{"files": ["app.ts"], "compilerOptions": {"inlineSourceMap": true,\n    "sourceMap": true, "mapRoot": "m"}}',
  ]
  for (const text of settings) {
    writeFileSync(join(p.cwd,'tsconfig.json'), text)
    sameErrors(p, [], /TS5053/)
  }
  writeFileSync(join(p.cwd,'tsconfig.json'), '{"files": ["app.ts"]}')
  sameErrors(p, ['--sourceMap', '--inlineSourceMap'], /^error TS5053/)
})

test('the message about baseUrl suggests the path that tsc does', t => {
  const p = project(t, { 'app/src/a.ts': 'export {}', 'app/base/b.json': {compilerOptions:{baseUrl:'..'}} })
  // An absolute path is shown relative to the configuration.
  const cwd = realpathSync(p.cwd)
  const paths = ['..', '../', '../..', '../x', '.', './', '', 'src', './src', '..x', '/abs/x', cwd, join(cwd,'app'), join(cwd,'app/src'),
    '${configDir}', '${configDir}/src', '${configDir}/..', '${configDir}/../x']
  const check = args => {
    const actual = p.run(tsb, args, 2).stderr
    assert.equal(actual, p.run(tsc, [...args, '--pretty','false'], 2).stdout)
    assert.match(actual, /TS5102: Option 'baseUrl'.*\n  Use '"paths"/)
  }
  for (const baseUrl of paths) {
    p.write('app/tsconfig.json', {compilerOptions:{lib:['es5'], noEmit:true, baseUrl}, files:['src/a.ts']})
    check(['-p','app'])
  }
  // With an absolute project path only the file name is shown differently.
  const message = text => text.slice(text.indexOf('error TS'))
  const absolute = ['-p',join(cwd,'app')]
  assert.equal(message(p.run(tsb, absolute, 2).stderr), message(p.run(tsc, [...absolute, '--pretty','false'], 2).stdout))
  p.write('app/tsconfig.json', {extends:'./base/b.json', compilerOptions:{lib:['es5'], noEmit:true}, files:['src/a.ts']})
  check(['-p','app'])
})

test('the last value of a repeated path pattern counts', t => {
  const p = project(t, { 'src/b.ts': 'export const b = 1;', 'app.ts': 'import { b } from "q"; export const n: number = b;' })
  const write = paths => writeFileSync(join(p.cwd,'tsconfig.json'),
    `{"compilerOptions":{"lib":["es5"],"noEmit":true,"paths":${paths}},"files":["app.ts"]}`)
  for (const paths of ['{"q":["a"],"q":["./src/b"]}', '{"q":[],"q":["./src/b"]}', '{"q":["./no"],"z":["./z"],"q":["./src/b"]}']) {
    write(paths)
    p.run(tsc, ['-p','.'])
    p.run(tsb, ['-p','.'])
  }
  write('{"q":["./src/b"],"z":["c"],"q":["a"]}')
  sameErrors(p, [], /TS5090/)
  write('{"q":["./src/b"],"q":[]}')
  sameErrors(p, [], /TS5066/)
})

test('an option set to null is not set, and unsets an inherited one', t => {
  const p = project(t, {
    'app.ts': 'export const f = (x) => x;',
    'bad.json': {compilerOptions:{outFile:'x', baseUrl:'.', downlevelIteration:true, declarationMap:true, strict:false}},
    'none.json': {compilerOptions:{outFile:null, baseUrl:null, downlevelIteration:null, declarationMap:null, strict:null}},
    'middle.json': {extends:'./bad.json', compilerOptions:{outFile:null, baseUrl:null, downlevelIteration:null, declarationMap:null, strict:null}},
  })
  const options = {lib:['es5'], noEmit:true}
  const nulls = Object.fromEntries(['outFile','baseUrl','downlevelIteration','declarationMap','strict','customConditions','paths','types',
    'target','module','moduleResolution','jsx','rootDir','outDir','noSuchOption'].map(name => [name, null]))
  // The implicit any shows that `strict` is back at its default.
  for (const config of [
    {compilerOptions:{...options, ...nulls}},
    {extends:'./bad.json', compilerOptions:{...options, ...nulls}},
    {extends:'./middle.json', compilerOptions:options},
    {extends:['./bad.json','./none.json'], compilerOptions:options},
  ]) {
    p.write('tsconfig.json', {...config, files:['app.ts']})
    sameErrors(p, [], /^app\.ts\(1,19\): error TS7006.*\n$/)
  }
  p.write('tsconfig.json', {extends:['./none.json','./bad.json'], compilerOptions:options, files:['app.ts']})
  sameErrors(p, [], /TS5102: Option 'outFile'/)
  writeFileSync(join(p.cwd,'tsconfig.json'), '{"compilerOptions":{"lib":["es5"],"noEmit":true,"outFile":"x","outFile":null},"files":["app.ts"]}')
  sameErrors(p, [], /TS5102: Option 'outFile'/)
})

test('inputs and type packages that cannot be used are reported and left out, as in tsc', t => {
  const type = (name, text = 'declare const value: number;') => ({[`node_modules/@types/${name}/index.d.ts`]: text})
  const cases = [
    [/TS6504/, {files:['a.js','c.mjs','app.ts']}, {'a.js':'1', 'c.mjs':'1'}],
    [/TS6504/, {files:['a.js']}, {'a.js':'1'}],
    [/TS6054.*'\.mts', '\.d\.mts'\./, {files:['app.ts','a.txt','a.txt','k.d.css']}, {'a.txt':'', 'k.d.css':''}],
    [/TS6054.*'\.mjs'\./, {compilerOptions:{allowJs:true, outDir:'out', resolveJsonModule:false}, files:['app.ts','a.txt','j.json']}, {'a.txt':'', 'j.json':'{}'}],
    [/TS6231/, {files:['app','app.ts','none']}, {}],
    [/TS6053/, {files:['app.ts','none.ts','none.js','none.txt']}, {}],
    [/TS2688[^]*Entry point of type library '@a\/b'/, {compilerOptions:{types:['none','@a/b','','./local','../up']}}, {'local.d.ts':'declare const value: number;'}],
    [/TS2688[^]*Entry point for implicit type library 'empty'/, {compilerOptions:{types:['*']}}, {'node_modules/@types/empty/x.txt':''}],
    [/TS2688[^]*TS5053/, {compilerOptions:{types:['none'], sourceMap:true, inlineSourceMap:true}}, {}],
    // Errors in files, without one about the project.
    [/^app\.ts\(1,14\): error TS2322.*\n$/, {compilerOptions:{types:['*']}}, type('p')],
    [/^app\.ts\(1,14\): error TS2322.*\n$/, {compilerOptions:{types:['z','*'], typeRoots:['tr','none']}}, {'tr/z/index.d.ts':'declare const value: Z;', 'tr/p/index.d.ts':'type Z = number;'}],
    [/TS2304/, {compilerOptions:{types:['*']}}, {...type('p','export {}'), ...type('.hidden'), ...type('old'), 'node_modules/@types/old/package.json':{typings:null}}],
  ]
  for (const [pattern, config, files] of cases) {
    const p = project(t, {
      ...files,
      'tsconfig.json': {files:['app.ts'], ...config, compilerOptions:{lib:['es5'], ...config.compilerOptions}},
      'app.ts': 'export const answer: string = value;',
    })
    sameErrors(p, [], pattern)
  }
})

test('path directives accept the same files as tsc', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions:{lib:['es5']}, files:['app.ts']},
    'a.js':'1', 'a.txt':'', 'c.d.ts':'declare const value: number;',
    'app.ts': ['c', 'a.js', './a.txt', 'none', './none.ts', '\\\\net\\x.ts', 'app'].map(path => `/// <reference path="${path}" />\n`).join('') + 'const answer: string = value;'
  })
  sameErrors(p, [], /TS6504[^]*TS6054[^]*TS6231[^]*TS6053[^]*TS5116[^]*TS1006[^]*TS2322/)
})

test('JSX files need no jsx setting to be found, only to be used', t => {
  const jsx = 'declare namespace JSX { interface Element {} interface IntrinsicElements { a: {} } }'
  const component = '/// <reference path="./jsx.d.ts" />\nexport const view = <a>text</a>;'
  const imports = {
    'app.ts': 'import {view} from "./view"; import {view as mapped} from "#/view"; import {view as packaged} from "pkg"; import {view as virtual} from "./other"; export const n: number = [view, mapped, packaged, virtual];',
    'view.tsx': component, 'mapped/view.tsx': component, 'root/other.tsx': component,
    'node_modules/pkg/package.json': {name:'pkg', types:'./index.tsx', main:'./index.js'}, 'node_modules/pkg/index.tsx': component,
    'node_modules/pkg/jsx.d.ts': '', 'mapped/jsx.d.ts': '', 'root/jsx.d.ts': '', 'jsx.d.ts': jsx,
  }
  const options = {lib:['es5'], types:[], outDir:'out', rootDir:'.', paths:{'#/*':['./mapped/*']}, rootDirs:['.','root']}
  for (const [pattern, compilerOptions, files, roots = []] of [
    // Such an import alone does not add the file to the program.
    [/^(app\.ts\(1,\d+\): error TS6142.*\n){4}app\.ts\(1,\d+\): error TS2322.*\n$/, options, imports],
    [/TS6142[^]*TS17004/, options, imports, ['view.tsx']],
    [/^app\.ts\(1,\d+\): error TS2322.*\n/, {...options, jsx:'preserve'}, imports],
    [/^(app\.ts\(1,\d+\): error TS6142.*\n){3}app\.ts\(1,\d+\): error TS2322.*\n$/, {lib:['es5'], types:[], allowJs:true, checkJs:true, outDir:'out'},
      {'app.ts':'import {view} from "./view"; import {part} from "./part.js"; import {page} from "./dir"; export const n: number = [view, part, page];', 'view.jsx':'export const view = <a/>;', 'part.jsx':'export const part = 1;', 'dir/index.jsx':'export const page = 1;', 'jsx.d.ts':jsx}],
  ]) {
    const p = project(t, {'tsconfig.json':{compilerOptions, files:['app.ts','jsx.d.ts', ...roots]}, ...files})
    sameErrors(p, [], pattern)
  }
  const p = project(t, {'tsconfig.json':{compilerOptions:{lib:['es5'], types:[]}, files:['view.tsx','jsx.d.ts']}, 'jsx.d.ts':jsx, 'view.tsx':'export const view: unknown = <a>text</a>;\n'})
  // A path directive does add it.
  p.write('app.ts', '/// <reference path="./view.tsx" />\nimport {view} from "./view"; export const n: number = view;')
  p.write('tsconfig.json', {compilerOptions:{lib:['es5'], types:[]}, files:['app.ts','jsx.d.ts']})
  sameErrors(p, [], /TS6142[^]*TS2322[^]*TS17004/)
  p.write('tsconfig.json', {compilerOptions:{lib:['es5'], types:[]}, files:['view.tsx','jsx.d.ts']})
  sameErrors(p, [], /^view\.tsx\(1,\d+\): error TS17004.*\n$/)
  assert.match(p.read('view.js'), /<a>text<\/a>/)
})

test('unknown JSX elements are reported on the opening and the closing tag, as in tsc', t => {
  for (const [pattern, compilerOptions, prelude] of [
    [/TS7026[^]*TS17004[^]*TS7026/, {}, ''],
    [/TS2339[^]*TS2339/, {jsx:'preserve'}, 'declare namespace JSX { interface Element {} interface IntrinsicElements { b: {} } }'],
  ]) {
    const p = project(t, {
      'tsconfig.json': {compilerOptions:{lib:['es5'], types:[], ...compilerOptions}, files:['app.tsx']},
      'app.tsx': `${prelude}\nconst one = <a>\n  text\n</a>;\nconst two = <Missing></Missing>;\nconst Known = (props: {}) => one;\nconst four = <Known></Known>;\nconst three = <a/>;`
    })
    sameErrors(p, [], pattern)
  }
})

test('a wildcard in types follows installed packages in incremental and watch builds', {timeout:45000}, async t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions:{lib:['es5'], types:['*'], incremental:true}, files:['app.ts']},
    'app.ts': 'export const answer = value;'
  })
  const file = 'node_modules/@types/late/index.d.ts'
  assert.match(p.run(tsb,['-p','.'],2).stderr, /TS2304/)
  p.write(file,'declare const value: number;')
  p.run(tsb,['-p','.'])
  rmSync(join(p.cwd,'node_modules/@types/late'),{recursive:true})
  await withWatcher(p,['-p','.', '--watch'],async next => {
    assert.match(await next(2),/TS2304/)
    p.write(file,'declare const value: number;')
    await next(0)
  })
})

test('noLib omits builtins and reports missing global types', t => {
  const p = project(t, {
    'tsconfig.json':{compilerOptions:{noEmit:true, noLib:true, strict:true}, files:['app.ts']},
    'app.ts':'const answer = 42;'
  })
  const actual = p.run(tsb, ['-p','.'],2).stderr
  assert.equal(actual, p.run(tsc, ['-p','.', '--pretty','false'],2).stdout)
  assert.match(actual, /TS2318/)
  sameErrors(p, ['--lib','es5'], /TS5053/)
})

test('a byte order mark is not part of a source file', t => {
  const mark = '\ufeff'
  const p = project(t, {
    'tsconfig.json': {extends:'cf/b', compilerOptions: {incremental:true, lib:['es5'], types:['ty'], sourceMap:true, inlineSources:true, outDir:'dist', rootDir:'.'}, files:['a.ts','b.ts']},
    'args.txt': mark + '-p . --pretty false',
    'node_modules/cf/package.json': mark + '{"exports":{"./b":"./base.json"}}',
    'node_modules/cf/base.json': mark + '{"compilerOptions":{"strict":true}}',
    'node_modules/ty/package.json': mark + '{"types":"index.d.ts"}',
    'node_modules/ty/index.d.ts': mark + 'declare const c: Missing;\n',
    'a.ts': mark + 'export const a: number = 1;\n',
    'b.ts': mark + 'const b: number = "";\n',
  })
  const args = ['@args.txt']
  const upstream = p.run(tsc, args, 2)
  const output = () => [p.read('dist/a.js').trimEnd(), JSON.parse(p.read('dist/a.js.map')).sourcesContent]
  const expected = output()
  // tsb lists type packages before the files of the project.
  const lines = text => text.replaceAll(realpathSync(p.cwd) + '/', '').trim().split('\n').sort()
  assert.deepEqual(lines(p.run(tsb, args, 2).stderr), lines(upstream.stdout))
  assert.deepEqual(output(), expected)
  p.write('b.ts', mark + 'const b: number = 2;\n')
  p.write('node_modules/ty/index.d.ts', mark + 'declare const c: number;\n')
  p.run(tsb, args)
  const saved = join(p.cwd, 'dist/tsconfig.tsbbuildinfo')
  for (const name of ['a.ts','node_modules/ty/index.d.ts']) utimesSync(join(p.cwd, name), 1, 1)
  utimesSync(saved, 1, 1)
  p.run(tsb, args)
  assert.equal(statSync(saved).mtimeMs, 1000, 'an unchanged file with a mark must not be rebuilt')
})

test('incremental builds validate contents, restore outputs and leave unchanged files alone', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions: {
      incremental:true, lib:['es5'], skipLibCheck:true, declaration:true, sourceMap:true,
      rootDir:'src', outDir:'dist', noEmitOnError:true
    }, files:['src/app.ts']},
    'src/app.ts':"import { n } from './model.js'; export const answer: number = n;",
    'src/model.ts':'export const n: number = 42;'
  })
  const file = name => join(p.cwd, 'dist', name)
  const mark = name => utimesSync(file(name),1,1)
  const stamped = name => statSync(file(name)).mtimeMs === 1000
  const build = () => p.run(tsb,['-p','.'])
  const info = 'tsconfig.tsbbuildinfo'
  build()
  assert.match(p.read('dist/'+info), /^tsb-build-3 /)
  for (const name of [info,'model.js','model.d.ts','app.js']) mark(name)
  build()
  assert.ok(stamped(info) && stamped('app.js') && stamped('model.js'))
  const model = join(p.cwd,'src/model.ts')
  const firstTime = statSync(model)
  p.write('src/model.ts','export const n: number = 43;')
  utimesSync(model, firstTime.atime, firstTime.mtime)
  build()
  assert.ok(!stamped(info) && !stamped('model.js'))
  assert.ok(stamped('app.js') && stamped('model.d.ts'))
  assert.match(p.read('dist/model.js'), /43/)
  const original = p.read('dist/app.js')
  const priorStat = statSync(file('app.js'))
  p.write('dist/app.js', original.replace('answer', 'broken'))
  utimesSync(file('app.js'), priorStat.atime, priorStat.mtime)
  build()
  assert.equal(p.read('dist/app.js'), original, 'an equal-size output edit that restores mtime must be repaired')
  p.write('dist/app.js','damaged')
  rmSync(file('model.js.map'))
  build()
  assert.match(p.read('dist/app.js'), /answer/)
  assert.equal(JSON.parse(p.read('dist/model.js.map')).version, 3)
  p.write('dist/'+info, 'tsb-build-3 truncated')
  build()
  assert.match(p.read('dist/'+info), /^tsb-build-3 [0-9a-f]{64}\n/)
  const good = p.read('dist/model.js')
  p.write('src/model.ts','export const n = "bad";')
  const first = p.run(tsb,['-p','.'],2)
  assert.match(first.stderr,/TS2322/)
  assert.equal(first.stderr, p.run(tsb,['-p','.'],2).stderr)
  assert.equal(p.read('dist/model.js'),good)
  p.write('src/model.ts','export const n: number = 44;')
  build()
  assert.match(p.read('dist/model.js'),/44/)
})

test('incremental noEmit rechecks new higher priority files, package manifests and configuration', t => {
  const settings = {incremental:true, tsBuildInfoFile:'cache/probe.tsbbuildinfo',noEmit:true,
    skipLibCheck:true,lib:['es5'],strict:true,paths:{ 'pkg':['./preferred.ts'] }}
  const p = project(t, {
    'tsconfig.json': {compilerOptions: settings, files:['app.ts']},
    'app.ts':"import { name } from 'pkg'; const s: string = name;",
    'node_modules/pkg/package.json': { types:'good.d.ts' },
    'node_modules/pkg/good.d.ts':'export declare const name: string;',
    'node_modules/pkg/bad.d.ts':'export declare const name: number;'
  })
  const build = (code=0) => p.run(tsb,['-p','.'],code)
  build()
  assert.match(p.read('cache/probe.tsbbuildinfo'),/^tsb-build-3 /)
  p.write('preferred.ts','export const name: number = 2;')
  assert.match(build(2).stderr,/TS2322/)
  rmSync(join(p.cwd,'preferred.ts'))
  build()
  p.write('node_modules/pkg/package.json',{types:'bad.d.ts'})
  assert.match(build(2).stderr,/TS2322/)
  p.write('node_modules/pkg/package.json',{types:'good.d.ts'})
  build()
  p.write('tsconfig.json',{compilerOptions:{...settings,paths:{pkg:['./other.d.ts']}},files:['app.ts']})
  p.write('other.d.ts','export declare const name: number;')
  assert.match(build(2).stderr,/TS2322/)
  assert.ok(!existsSync(join(p.cwd,'app.js')))
})

test('mixed JavaScript and TypeScript builds check JSDoc imports, generate declarations and execute', t => {
  const api = [
    '/** @param {number} n @returns {number} */',
    'export function double(n) { return n * 2; }', ''
  ].join('\n')
  const main = "import {double} from './numbers.js'; const answer: number = double(21); console.log(answer);"
  const p = project(t, {
    'tsconfig.json': {compilerOptions:{
      checkJs:true, strict:true, noEmitOnError:true, declaration:true, sourceMap:true,
      rootDir:'src', outDir:'dist', module:'esnext', target:'esnext', skipLibCheck:true
    }, files:['src/index.ts']},
    'package.json':{type:'module'}, 'src/numbers.js':api, 'src/index.ts':main
  })
  p.run(tsb,['-p','.'])
  p.run(tsc,['-p','.', '--outDir','reference'])
  assert.equal(p.run(process.execPath,['dist/index.js']).stdout,'42\n')
  assert.equal(p.run(process.execPath,['reference/index.js']).stdout,'42\n')
  assert.match(p.read('dist/numbers.d.ts'),/function double\(n: number\): number;/)
  assert.equal(p.read('src/numbers.js'),api)
  assert.deepEqual(JSON.parse(p.read('dist/numbers.js.map')).sources,['../src/numbers.js'])
  p.write('src/index.ts',main.replace('double(21)', 'double("no")'))
  assert.equal(p.run(tsb,['-p','.'],2).stderr,p.run(tsc,['-p','.', '--pretty','false','--noEmit'],2).stdout)
})

test('JavaScript checking respects project options and file directives', t => {
  const source = '/** @type {string} */\nconst message = 42;'
  const p = project(t, {
    'tsconfig.json':{compilerOptions:{allowJs:true,noEmit:true,lib:['es5']},include:['src/**/*']},
    'src/util.js':source
  })
  p.run(tsb,['-p','.'])
  assert.match(p.run(tsb,['-p','.', '--checkJs'],2).stderr,/util\.js.*TS2322/)
  p.write('src/util.js','// @ts-check\n'+source)
  assert.match(p.run(tsb,['-p','.'],2).stderr,/util\.js.*TS2322/)
  p.write('src/util.js','// @ts-nocheck\n'+source)
  p.run(tsb,['-p','.', '--checkJs'])
  p.write('tsconfig.json',{compilerOptions:{allowJs:true,lib:['es5']},files:['src/util.js']})
  sameOutputErrors(p, [], /TS5055/)
  assert.equal(p.read('src/util.js'),'// @ts-nocheck\n'+source)
})

test('preserved TSX keeps elements and checks imported component attributes', t => {
  const source = [
    "import { Item } from './item.jsx';",
    'const view: JSX.Element = <Item kind="info" />;',
    'export { view };',''
  ].join('\n')
  const p = project(t, {
    'tsconfig.json':{compilerOptions:{jsx:'preserve',module:'esnext',target:'esnext',lib:['es5'],
      noEmitOnError:true, rootDir:'src',outDir:'dist',sourceMap:true},files:['src/jsx.d.ts','src/view.tsx']},
    'src/jsx.d.ts':'declare namespace JSX { interface Element {} interface IntrinsicElements { span: {} } }',
    'src/item.tsx':'export const Item = (props: {kind: "info" | "warn"}) => <span>{props.kind}</span>;',
    'src/view.tsx':source
  })
  p.run(tsb,['-p','.'])
  p.run(tsc,['-p','.', '--outDir','reference'])
  for (const file of ['item.jsx','view.jsx']) {
    assert.equal(JSON.parse(p.read('dist/'+file+'.map')).file,file)
    assert.ok(existsSync(join(p.cwd,'reference',file)))
  }
  assert.match(p.read('dist/view.jsx'),/<Item kind="info" \/>/)
  assert.doesNotMatch(p.read('dist/item.jsx'),/props:/)
  p.write('src/view.tsx',source.replace('kind="info"','kind="bad"'))
  const actual = p.run(tsb,['-p','.'],2).stderr
  const expected = p.run(tsc,['-p','.', '--noEmit','--pretty','false'],2).stdout
  assert.match(expected,/view\.tsx\(2,\d+\): error TS2322/)
  assert.equal(actual.match(/view.tsx\(2,\d+\): error TS2322/)?.[0],expected.match(/view.tsx\(2,\d+\): error TS2322/)?.[0])
  assert.match(actual,/error TS2322/)
})

test('a classic JSX factory preserves imported components, spreads and child evaluation order', t => {
  const p = project(t, {
    'package.json': {type:'module'},
    'tsconfig.json': {compilerOptions:{
      jsx:'react',jsxFactory:'h',jsxFragmentFactory:'Fragment',module:'esnext',target:'esnext',
      strict:true,skipLibCheck:true,sourceMap:true,rootDir:'src',outDir:'dist',noEmitOnError:true
    },include:['src/**/*']},
    'src/elements.d.ts': 'declare namespace JSX { interface Element {} interface IntrinsicElements { div: any; span: any; } }',
    'src/paint.ts': [
      'export function Fragment(props: any): any { return props; }',
      'export function h(type: any, props: any, ...children: any[]): any {',
      '  return [typeof type === "string" ? type : type.name, props, ...children];',
      '}',
      'export function Leaf(props: { value: number }): JSX.Element { return props; }'
    ].join('\n'),
    'src/main.tsx': [
      'import { h, Fragment, Leaf } from "./paint.js";',
      'function trace(x: number) { console.log(x); return x; }',
      'const shared = { mode: "quiet" };',
      'const tree = <>',
      '  <div title="A &amp; B" enabled {...shared} count={trace(1)}>',
      '    <Leaf value={trace(2) as number} />',
      '    <span> hello',
      '       world &#x1f4a1; </span>',
      '    {/* hidden */}',
      '    {trace(3)}',
      '  </div>',
      '</>;',
      'console.log(JSON.stringify(tree));'
    ].join('\n')
  })
  p.run(tsb,['-p','.'])
  p.run(tsc,['-p','.', '--outDir','ref'])
  const result = p.run(process.execPath,['dist/main.js']).stdout
  assert.equal(result,p.run(process.execPath,['ref/main.js']).stdout)
  assert.match(result,/^1\n2\n3\n/)
  assert.match(result,/hello world 💡/)
  assert.match(result,/Leaf/)
})

test('automatic JSX chooses helpers, preserves keys and avoids collisions with user bindings', t => {
  const tscOptions = {jsx:'react-jsx', jsxImportSource:'view',module:'esnext',target:'esnext',moduleResolution:'bundler',
      strict:true,skipLibCheck:true,sourceMap:true,rootDir:'src',outDir:'dist',noEmitOnError:true}
  const p = project(t, {
    'package.json':{type:'module'},
    'node_modules/view/package.json':{type:'module', exports:{
      '.':{types:'./index.d.ts',default:'./index.js'},
      './jsx-runtime':{types:'./jsx-runtime.d.ts',default:'./jsx-runtime.js'}
    }},
    'node_modules/view/jsx-runtime.d.ts':'export declare const Fragment: any; export declare function jsx(type:any,props:any,key?:any):any; export {jsx as jsxs};',
    'node_modules/view/jsx-runtime.js':[
      'export const Fragment = "#fragment";',
      'export const jsx = (type,props,key) => ["one", type, props, key];',
      'export const jsxs = (type,props,key) => ["many", type, props, key];'
    ].join('\n'),
    'node_modules/view/index.js':'export const createElement = (type,props,...kids) => ["classic", type, props, kids];',
    'node_modules/view/index.d.ts':'export declare function createElement(type:any,props:any,...args:any[]):any;',
    'tsconfig.json': {compilerOptions:tscOptions,include:['src/**/*']},
    'src/jsx.d.ts':'declare namespace JSX { interface Element {} interface IntrinsicElements { x: any; y: any; } }',
    'src/app.tsx':[
      'const _jsx = "ok"; const _Fragment = "a"; const _jsxs = "b";',
      'const data = { mode: 3 };',
      'const a = <>',
      '  <x key="first" id={_jsx}>one</x>',
      '  <y hidden key={2}><x/>{_Fragment}<x>{_jsxs}</x></y>',
      '  <x {...data} key="last">end</x>',
      '</>;',
      'console.log(JSON.stringify(a));'
    ].join('\n')
  })
  p.run(tsb,['-p','.'])
  p.run(tsc,['-p','.', '--outDir','ref'])
  const result = p.run(process.execPath,['dist/app.js']).stdout
  assert.equal(result,p.run(process.execPath,['ref/app.js']).stdout)
  assert.match(result,/first/)
  assert.match(result,/classic/)
  assert.match(result,/many/)
  assert.match(result,/ok/)
})

test('CommonJS live imports, shorthand properties, unbound calls and re-exports match tsgo', t => {
  const files = {
    'package.json': {type:'commonjs'},
    'tsconfig.json': {compilerOptions:{module:'commonjs',target:'es2022',rootDir:'src',outDir:'dist',
      strict:true,noEmitOnError:true,sourceMap:true,skipLibCheck:true}, include:['src/**/*']},
    'src/state.ts':[
      'export let count = 0;',
      'export function increment(this: void) { console.log(this === undefined); count++; }',
      'export default function double(n: number) { return n * 2; }',
      'export enum Status { Running, Done }'
    ].join('\n'),
    'src/index.ts':[
      "import twice, { count as n, increment, Status } from './state.js';",
      "import * as state from './state.js';",
      "import type { Nothing } from './types.js';",
      'const __tsb_mod1 = "user";',
      'function shadow(n: string) { return n; }',
      'const snapshot = { n };',
      'increment();',
      'console.log(twice(n), snapshot.n, state.count, Status.Done, shadow(__tsb_mod1));',
      'export { n };',
      "export * from './state.js';",
      "export { default as scale } from './state.js';"
    ].join('\n'),
    'src/types.ts':'export interface Nothing {}',
    'run.cjs':"const api = require('./'+process.argv[2]+'/index.js'); api.increment(); console.log(api.n,api.count,api.scale(api.count));"
  }
  const p = project(t,files)
  p.run(tsb,['-p','.'])
  p.run(tsc,['-p','.', '--outDir','ref'])
  const expected = p.run(process.execPath,['run.cjs','ref']).stdout
  // The second invocation is a method call on the exported namespace.
  assert.equal(expected,'true\n2 0 1 1 user\nfalse\n2 2 4\n')
  assert.equal(p.run(process.execPath,['run.cjs','dist']).stdout,expected)
  assert.doesNotMatch(p.read('dist/index.js'),/types\.js/)
  assert.equal(JSON.parse(p.read('dist/index.js.map')).file,'index.js')
})

test('explicit CommonJS files use .cjs and support import and export assignments', t => {
  const p = project(t,{
    'tsconfig.json':{compilerOptions:{target:'esnext',module:'commonjs',strict:true,
      noEmitOnError:true,skipLibCheck:true,declaration:true,rootDir:'src',outDir:'dist'},files:['src/main.cts']},
    'src/main.cts':"import twice = require('./twice.cjs'); console.log(twice(21));",
    'src/twice.cts':'function twice(x: number) { return x * 2; } export = twice;'
  })
  p.run(tsb,['-p','.'])
  p.run(tsc,['-p','.', '--outDir','ref'])
  for (const dir of ['dist','ref']) assert.equal(p.run(process.execPath,[dir+'/main.cjs']).stdout,'42\n')
  assert.equal(p.read('dist/twice.d.cts'), p.read('ref/twice.d.cts'))
})

test('import assignments only load modules whose values are used, as in tsc', t => {
  for (const extra of [{},{isolatedModules:true},{verbatimModuleSyntax:true}]) {
    const names = ['explicit','exported','reexport','usedastype','shadow','chain','used','kept','assigned','private','member']
    // Isolated files keep the enum object, which is covered by the const enum tests.
    if (!extra.isolatedModules && !extra.verbatimModuleSyntax) names.push('constenum')
    const p = project(t,{
      'tsconfig.json':{compilerOptions:{module:'commonjs',target:'es2020',rootDir:'src',outDir:'dist',types:[],
        skipLibCheck:true,...extra},include:['src']},
      'src/value.ts':'console.log("value"); class V { static s = 1 } namespace V { export interface I { a: 1 } } export = V;',
      'src/ns.ts':'console.log("ns"); export const enum E { A = 5 } export namespace Sub { export const q = 7; export interface I {} } export class C { static z = 7 }',
      'src/explicit.ts':'import type T = require("./value"); export const a: T | 0 = 0;',
      'src/exported.ts':'export import type T = require("./value"); export const a = 0;',
      'src/reexport.ts':'import type T = require("./value"); export type { T }; export const a = 0;',
      'src/usedastype.ts':'import T = require("./value"); export const a: T | T.I | typeof T | 0 = 0;',
      'src/shadow.ts':'import T = require("./value"); export function f(T: number) { return T; }',
      'src/chain.ts':'import N = require("./ns"); import S = N.Sub; export const a: S.I | 0 = 0;',
      'src/constenum.ts':'import N = require("./ns"); export const a = N.E.A;',
      'src/used.ts':'import T = require("./value"); import N = require("./ns"); import S = N.Sub; export const a = T.s + S.q;',
      'src/kept.ts':'export import T = require("./value");',
      'src/assigned.ts':'import T = require("./value"); export = T;',
      'src/private.ts':'import T = require("./value"); class P { #x = 0; m() { this.#x = T.s; return this.#x } } export const a = new P().m();',
      'src/member.ts':'import N = require("./ns"); export class P { static y = N.C.z }\nconsole.log(P.y);'
    })
    if (extra.verbatimModuleSyntax) {
      // tsc rejects `export` in a CommonJS module here (TS1287); only the output is under test.
      for (const name of readdirSync(join(p.cwd,'src'))) p.write(`src/${name}`,'// @ts-ignore\n' + p.read(`src/${name}`))
    }
    p.run(tsc,['-p','.', '--outDir','ref'])
    p.run(tsb,['-p','.'])
    for (const name of names) {
      const load = dir => p.run(process.execPath,['-p',`JSON.stringify(Object.keys(require("./${dir}/${name}.js")).sort())`]).stdout
      assert.equal(load('dist'),load('ref'),name + ' ' + JSON.stringify(extra))
    }
  }
})

async function withWatcher(p, args, check) {
  const child = spawn(tsb,args, {cwd:p.cwd,stdio:['ignore','ignore','pipe'],
    env:{...process.env,TSB_LIB_DIR:libs}})
  const closed = once(child,'close')
  const lines = createInterface({input:child.stderr})[Symbol.asyncIterator]()
  const limit = setTimeout(() => child.kill('SIGKILL'),35000)
  async function read(expected) {
    const messages = []
    for (;;) {
      const {value,done} = await lines.next()
      assert.equal(done,false,messages.join('\n'))
      const end = value.match(/build finished \(exit (\d+)\)/)
      if (end) {
        assert.equal(Number(end[1]),expected,messages.join('\n'))
        return messages.join('\n')
      }
      messages.push(value)
    }
  }
  try {
    await check(read)
  } finally {
    clearTimeout(limit)
    child.kill()
    await closed
  }
}

test('every run reports the same errors whatever the number of worker threads', t => {
  // An error in copy.ts could once name different types, depending on whether
  // the worker had already checked use.ts. The groups give workers many ways to
  // share out the files, and the longest files are checked first.
  const files = {
    'tsconfig.json': { compilerOptions: { strict: true, target: 'es2022', module: 'esnext', moduleResolution: 'bundler', noEmit: true, types: [] }, include: ['src'] },
  }
  for (let i = 10; i < 40; i++) {
    files[`src/${i}/config.ts`] = `import type { Issue } from './types'
      export interface Config<in T extends Issue<unknown>> { readonly flag${i}?: boolean | undefined }`
    files[`src/${i}/types.ts`] = `import type { Config } from './config'
      export interface Issue<out T> extends Config<Issue<T>> {}
      export interface Data<I extends Issue<unknown>> { issues: [I, ...I[]] }`
    files[`src/${i}/copy.ts`] = `import type { Issue, Data } from './types'
      export function clone<I extends Issue<unknown>>(d: Data<I>): Data<I> { return { issues: d.issues.map(i => ({ ...i })) } } // ${'x'.repeat(4000)}`
    files[`src/${i}/use.ts`] = `import type { Issue } from './types'
      export function use(): void { const issue: Issue<unknown> = {} } // ${'x'.repeat(4100)}`
  }
  const p = project(t, files)
  const errors = threads => p.run(tsb, ['-p', '.', '--pretty', 'false'], 2, threads && { BLOOD_THREADS: threads })
    .stderr.split('\n').filter(line => line.includes(': error TS'))
  const single = errors('1')
  assert.equal(single.length, 30)
  for (const threads of ['2', '3', '8', undefined]) {
    for (let run = 0; run < 5; run++) assert.deepEqual(errors(threads), single, `${threads ?? 'default'} threads, run ${run}`)
  }
})

test('watch mode recovers after edits, missing dependencies, new roots and config errors', {timeout:45000}, async t => {
  const base = {compilerOptions:{lib:['es5'],strict:true,rootDir:'.',outDir:'dist',noEmitOnError:true}}
  const p = project(t,{
    'tsconfig.json':{extends:'./base', include:['src/*']},
    'base.json':base,
    'src/app.ts':"import {value} from '../lib/value.js'; export const answer: number = value;"
  })
  await withWatcher(p,['-p','.', '--watch'],async next => {
    async function read(status) {
      const diagnostic = await next(status)
      const clean = p.run(tsb,['-p','.', '--noEmit'],status)
      assert.equal(diagnostic,clean.stderr.trim())
      return diagnostic
    }
    assert.match(await read(2),/TS2307/)
    p.write('lib/value.ts','export const value = 42;')
    await read(0)
    const good = p.read('dist/lib/value.js')
    p.write('lib/value.ts',"export const value = 'bad';")
    assert.match(await read(2),/TS2322/)
    assert.equal(p.read('dist/lib/value.js'),good)
    p.write('lib/value.ts','export const value = 43;')
    await read(0)
    assert.match(p.read('dist/lib/value.js'),/43/)
    p.write('src/new.ts','class Counter { count = ; increment() { this.count++ } }')
    assert.match(await read(2),/new.ts.*TS1109/)
    p.write('src/new.ts','const bad: number = null;')
    assert.match(await read(2),/new.ts.*TS2322/)
    p.write('base.json','{')
    await read(1)
    p.write('base.json',{compilerOptions:{...base.compilerOptions,strictNullChecks:false}})
    await read(0)
    assert.ok(existsSync(join(p.cwd,'dist/src/new.js')))
    rmSync(join(p.cwd,'lib/value.ts'))
    assert.match(await read(2),/TS2307/)
  })
})

test('persistent watch mode matches cold emit for body edits, API edits, declarations, maps, and pruning', {timeout:45000}, async t => {
  const p = project(t, {
    'tsconfig.json': {
      compilerOptions: {
        lib: ['es5'], strict: true, rootDir: 'src', outDir: 'dist',
        declaration: true, sourceMap: true, incremental: true, noEmitOnError: true,
      },
      include: ['src/**/*.ts'],
    },
    'src/math.ts': 'export function add(a: number, b: number): number { return a + b; }\n',
    'src/app.ts': "import { add } from './math.js';\nexport const total: number = add(20, 22);\n",
    'src/extra.ts': 'export const label: string = "initial";\n',
  })
  await withWatcher(p, ['-p', '.', '-w'], async next => {
    async function checkEmit(status, files) {
      const diag = await next(status)
      const cold = p.run(tsb, ['-p', '.', '--outDir', 'cold', '--incremental=false'], status)
      assert.equal(diag, cold.stderr.trim())
      if (status === 0) {
        for (const f of files) {
          assert.equal(p.read('dist/' + f), p.read('cold/' + f), f)
        }
      }
      return diag
    }
    const allOutputs = ['math.js', 'math.js.map', 'math.d.ts', 'app.js', 'app.js.map', 'app.d.ts', 'extra.js', 'extra.d.ts']
    await checkEmit(0, allOutputs)

    // Body-only edit updates math.js and math.js.map identically to a cold build.
    p.write('src/math.ts', 'export function add(a: number, b: number): number { const res = a + b + 1; return res; }\n')
    await checkEmit(0, allOutputs)

    // Exported API edit propagates error to app.ts and preserves prior outputs under noEmitOnError.
    const priorAppJs = p.read('dist/app.js')
    p.write('src/math.ts', 'export function add(a: string, b: string): string { return a + b; }\n')
    assert.match(await checkEmit(2, []), /src\/app\.ts.*TS2345/)
    assert.equal(p.read('dist/app.js'), priorAppJs)

    // Updating app.ts to match the new API recovers cleanly and emits updated .d.ts and .js.
    p.write('src/app.ts', "import { add } from './math.js';\nexport const total: string = add('a', 'b');\n")
    await checkEmit(0, allOutputs)
    assert.match(p.read('dist/math.d.ts'), /a: string, b: string/)

    // Deleting a root file removes its stale emitted outputs.
    rmSync(join(p.cwd, 'src/extra.ts'))
    await checkEmit(0, ['math.js', 'math.d.ts', 'app.js', 'app.d.ts'])
    assert.ok(!existsSync(join(p.cwd, 'dist/extra.js')))
    assert.ok(!existsSync(join(p.cwd, 'dist/extra.d.ts')))
  })
})

test('persistent watch mode under --noEmit handles body edits, new stdlib globals, API edits, and deletions', {timeout:45000}, async t => {
  const p = project(t, {
    'tsconfig.json': {
      compilerOptions: { lib: ['es2022'], strict: true, noEmit: true },
      include: ['src/**/*.ts'],
    },
    'src/math.ts': 'export function calc(n: number): number { return n * 2; }\n',
    'src/app.ts': "import { calc } from './math.js';\nexport const result: number = calc(21);\n",
  })
  await withWatcher(p, ['-p', '.', '--noEmit', '-w'], async next => {
    async function check(status) {
      const diag = await next(status)
      const cold = p.run(tsb, ['-p', '.', '--noEmit'], status)
      assert.equal(diag, cold.stderr.trim())
      return diag
    }
    await check(0)

    // Body-only edit introducing a type error.
    p.write('src/math.ts', 'export function calc(n: number): number { return "wrong"; }\n')
    assert.match(await check(2), /src\/math\.ts.*TS2322/)

    // Body-only edit fixing the error and referencing stdlib globals unused on startup (Map, Date, Math).
    p.write('src/math.ts', 'export function calc(n: number): number { const m = new Map<string, number>(); m.set("k", Date.now()); return Math.abs(n) + (m.get("k") ?? 0); }\n')
    await check(0)

    // Exported API edit propagating an error to downstream consumer.
    p.write('src/math.ts', 'export function calc(n: string): string { return n.toUpperCase(); }\n')
    assert.match(await check(2), /src\/app\.ts.*TS2345/)

    // Restore API and verify clean recovery.
    p.write('src/math.ts', 'export function calc(n: number): number { return n + 1; }\n')
    await check(0)

    // Non-root imported file creation, deletion, and recreation under --noEmit.
    p.write('src/app.ts', "import { calc } from './math.js';\nimport { offset } from '../shared/offset.js';\nexport const result: number = calc(offset);\n")
    assert.match(await check(2), /TS2307/)
    p.write('shared/offset.ts', 'export const offset: number = 10;\n')
    await check(0)
    rmSync(join(p.cwd, 'shared/offset.ts'))
    assert.match(await check(2), /TS2307/)
    p.write('shared/offset.ts', 'export const offset: number = 20;\n')
    await check(0)
  })
})

test('persistent watch mode reloads on package.json and node_modules changes', {timeout:45000}, async t => {
  const p = project(t, {
    'package.json': { type: 'commonjs' },
    'tsconfig.json': {
      compilerOptions: {
        lib: ['es5'], strict: true, module: 'nodenext', moduleResolution: 'nodenext',
        rootDir: 'src', outDir: 'dist',
      },
      include: ['src/**/*.ts'],
    },
    'node_modules/my-lib/package.json': { name: 'my-lib', exports: { '.': { types: './a.d.ts' } } },
    'node_modules/my-lib/a.d.ts': 'export declare const value: number;\n',
    'node_modules/my-lib/b.d.ts': 'export declare const value: string;\n',
    'src/app.ts': "import { value } from 'my-lib';\nexport const x: number = value;\n",
  })
  await withWatcher(p, ['-p', '.', '-w'], async next => {
    async function check(status) {
      const diag = await next(status)
      const cold = p.run(tsb, ['-p', '.', '--noEmit'], status)
      assert.equal(diag, cold.stderr.trim())
      return diag
    }
    await check(0)
    assert.match(p.read('dist/app.js'), /exports\.x/)

    // Changing root package.json "type" to "module" reloads and switches emit to ESM.
    p.write('package.json', { type: 'module' })
    await check(0)
    assert.match(p.read('dist/app.js'), /export const x/)

    // Modifying node_modules package exports reloads and surfaces the type mismatch.
    p.write('node_modules/my-lib/package.json', { name: 'my-lib', exports: { '.': { types: './b.d.ts' } } })
    assert.match(await check(2), /TS2322/)

    // Modifying node_modules declaration file recovers cleanly.
    p.write('node_modules/my-lib/b.d.ts', 'export declare const value: number;\n')
    await check(0)

    // Adding a brand new node_modules package recovers from TS2307.
    p.write('src/app.ts', "import { value } from 'my-lib';\nimport { extra } from 'added-pkg';\nexport const x: number = value + extra;\n")
    assert.match(await check(2), /TS2307/)
    p.write('node_modules/added-pkg/package.json', { name: 'added-pkg', types: 'index.d.ts' })
    p.write('node_modules/added-pkg/index.d.ts', 'export declare const extra: number;\n')
    await check(0)

    // Editing tsconfig.json directly reloads compiler options.
    p.write('tsconfig.json', {
      compilerOptions: {
        lib: ['es5'], strict: true, noUnusedLocals: true, module: 'nodenext', moduleResolution: 'nodenext',
        rootDir: 'src', outDir: 'dist',
      },
      include: ['src/**/*.ts'],
    })
    p.write('src/app.ts', "import { value } from 'my-lib';\nconst unused = 1;\nexport const x: number = value;\n")
    assert.match(await check(2), /TS6133/)
    p.write('tsconfig.json', {
      compilerOptions: {
        lib: ['es5'], strict: true, noUnusedLocals: false, module: 'nodenext', moduleResolution: 'nodenext',
        rootDir: 'src', outDir: 'dist',
      },
      include: ['src/**/*.ts'],
    })
    await check(0)
  })
})

test('persistent watch mode selective JS emit updates only modified outputs', {timeout:45000}, async t => {
  const p = project(t, {
    'tsconfig.json': {
      compilerOptions: {
        lib: ['es5'], strict: true, rootDir: 'src', outDir: 'dist',
        sourceMap: true, incremental: true, noEmitOnError: true,
      },
      include: ['src/**/*.ts'],
    },
    'src/math.ts': 'export function add(a: number, b: number): number { return a + b; }\n',
    'src/app.ts': "import { add } from './math.js';\nexport const total: number = add(1, 2);\n",
  })
  await withWatcher(p, ['-p', '.', '-w'], async next => {
    await next(0)
    const appOut = join(p.cwd, 'dist/app.js')
    utimesSync(appOut, 1, 1)
    p.write('src/math.ts', 'export function add(a: number, b: number): number { return a + b + 5; }\n')
    await next(0)
    assert.match(p.read('dist/math.js'), /\+ 5/)
    assert.equal(statSync(appOut).mtimeMs, 1000)
    const cold = p.run(tsb, ['-p', '.', '--outDir', 'cold', '--incremental=false'], 0)
    assert.equal(cold.stderr.trim(), '')
    assert.equal(p.read('dist/math.js'), p.read('cold/math.js'))
    assert.equal(p.read('dist/math.js.map'), p.read('cold/math.js.map'))

    // Deleting dist externally before a body-only edit recreates all outputs cleanly.
    rmSync(join(p.cwd, 'dist'), { recursive: true, force: true })
    p.write('src/math.ts', 'export function add(a: number, b: number): number { return a + b + 9; }\n')
    await next(0)
    assert.match(p.read('dist/math.js'), /\+ 9/)
    assert.equal(existsSync(join(p.cwd, 'dist/app.js')), true)
    assert.equal(existsSync(join(p.cwd, 'dist/tsconfig.tsbbuildinfo')), true)

    // Creating node_modules from scratch recovers a bare import TS2307.
    p.write('src/app.ts', "import { add } from './math.js';\nimport { bump } from 'fresh-pkg/sub';\nexport const total: number = add(1, bump);\n")
    assert.match(await next(2), /TS2307/)
    p.write('node_modules/fresh-pkg/sub.d.ts', 'export declare const bump: number;\n')
    await next(0)
  })
})

test('build compiles references once in dependency order and rechecks consumers of changed declarations', t => {
  const compilerOptions = {composite:true,strict:true,skipLibCheck:true,noEmitOnError:true,rootDir:'src',
    outDir:'dist',sourceMap:true, module:'esnext',target:'esnext'}
  const files = {
    'package.json':{type:'module'},
    'tsconfig.json':{files:[],references:[{path:'app'},{path:'lib/tsconfig.json'}]},
    'lib/tsconfig.json':{compilerOptions, include:['src/**/*']},
    'app/tsconfig.json':{compilerOptions, include:['src/**/*'], references:[{path:'../lib'}]},
    'lib/src/math.ts':'export function twice(n: number): number { return n * 2; }',
    'app/src/main.ts':"import { twice } from '../../lib/dist/math.js'; console.log(twice(21));"
  }
  const p = project(t,files)
  const ref = project(t,files)
  const paths = 'lib/tsconfig.json\napp/tsconfig.json\n'
  assert.equal(p.run(tsb,['-b','--dry']).stdout,paths)
  assert.ok(!existsSync(join(p.cwd,'lib/dist')))
  assert.equal(p.run(tsb,['--build','--verbose']).stdout,paths)
  ref.run(tsc,['--build'])
  assert.equal(p.read('lib/dist/math.d.ts'),ref.read('lib/dist/math.d.ts'))
  assert.equal(p.run(process.execPath,['app/dist/main.js']).stdout,'42\n')
  assert.equal(ref.run(process.execPath,['app/dist/main.js']).stdout,'42\n')
  const info = join(p.cwd,'app/dist/tsconfig.tsbbuildinfo')
  utimesSync(info,1,1)
  p.run(tsb,['-b'])
  assert.equal(statSync(info).mtimeMs,1000)
  p.run(tsb,['-b','--force'])
  assert.notEqual(statSync(info).mtimeMs,1000)
  p.write('lib/src/math.ts','export function twice(n: string): string { return n + n; }')
  assert.match(p.run(tsb,['-b'],2).stderr,/app\/src\/main.ts.*TS2345/)
  p.write('lib/src/math.ts','export function twice(n: number): number { return 2 * n + 1; }')
  p.run(tsb,['-b'])
  assert.equal(p.run(process.execPath,['app/dist/main.js']).stdout,'43\n')
})

test('references use declarations for source paths and reject cycles before writing outputs', t => {
  const compilerOptions = {composite:true,rootDir:'src',outDir:'dist',lib:['es5'],skipLibCheck:true}
  const p = project(t, {
    'base/tsconfig.json':{compilerOptions, files:['src/types.ts']},
    'base/src/types.ts':'export interface Data { n: number }',
    'app/tsconfig.json':{compilerOptions, files:['src/a.ts'], references:[{path:'../base'}]},
    'app/src/a.ts':"import type {Data} from '../../base/src/types.js'; export const a: Data = {n: 1};"
  })
  p.run(tsb,['-b','app'])
  const trace = p.run(tsb,['-p','app','--noEmit','--listFiles']).stdout
  assert.match(trace,/base\/dist\/types\.d\.ts/)
  assert.doesNotMatch(trace,/base\/src\/types\.ts/)
  p.write('base/tsconfig.json',{compilerOptions,files:['src/types.ts'],references:[{path:'../app'}]})
  p.write('base/src/types.ts','export interface Data { changed: true }')
  assert.match(p.run(tsb,['-b','app'],1).stderr,/Circular project reference/)
  assert.doesNotMatch(p.read('base/dist/types.d.ts'),/changed/)
})

test('solution clean previews outputs and preserves source, edited and unrelated files', t => {
  const p = project(t,{
    'tsconfig.json':{compilerOptions:{composite:true,rootDir:'src',outDir:'dist',
      lib:['es5'],skipLibCheck:true,sourceMap:true,declarationMap:true}, include:['src/*.ts']},
    'src/value.ts':'export const n = 1;', 'dist/keep.js':'// external'
  })
  p.run(tsb,['-b'])
  const clean = ['-b','--clean']
  const list = p.run(tsb,[...clean,'--dry']).stdout.trim().split('\n').sort()
  assert.deepEqual(list, ['tsconfig.tsbbuildinfo','value.d.ts','value.d.ts.map','value.js','value.js.map'].map(s=>'dist/'+s))
  const good = p.read('dist/value.js')
  p.write('dist/value.js','// user edit')
  assert.match(p.run(tsb,clean,1).stderr,/preserving modified output/)
  assert.equal(p.read('dist/value.js'),'// user edit')
  assert.equal(p.read('dist/keep.js'),'// external')
  p.write('dist/value.js',good)
  p.run(tsb,clean)
  p.run(tsb,clean)
  assert.deepEqual(readdirSync(join(p.cwd,'dist')), ['keep.js'])
  assert.equal(p.read('src/value.ts'),'export const n = 1;')
  p.run(tsb,['-b'])
  p.write('dist/tsconfig.tsbbuildinfo','broken')
  assert.match(p.run(tsb,clean,1).stderr,/preserving unrecognized/)
  assert.equal(p.read('dist/value.js'),good)
})

test('solution watch rechecks consumers on public changes and recovers from cycles', {timeout:45000}, async t => {
  const compilerOptions = {composite:true,rootDir:'src',outDir:'dist',lib:['es5'],skipLibCheck:true,
    strict:true,noEmitOnError:true}
  const base = {compilerOptions,files:['src/lib.ts']}
  const p = project(t,{
    'tsconfig.json':{files:[],references:[{path:'app'}]},
    'base/tsconfig.json':base,
    'base/src/lib.ts':'export function read(n: number): number { return n; }',
    'app/tsconfig.json':{compilerOptions,files:['src/app.ts'],references:[{path:'../base'}]},
    'app/src/app.ts':"import {read} from '../../base/dist/lib.js'; export const n = read(42);"
  })
  await withWatcher(p,['-b','-w'],async read => {
    await read(0)
    const info = join(p.cwd,'app/dist/tsconfig.tsbbuildinfo')
    utimesSync(info,1,1)
    p.write('base/src/lib.ts','export function read(n: number): number { return n+1; }')
    await read(0)
    assert.match(p.read('base/dist/lib.js'),/n \+ 1/)
    assert.equal(statSync(info).mtimeMs,1000)
    p.write('base/src/lib.ts','export function read(n: string): string { return n; }')
    assert.match(await read(2),/app\/src\/app.ts.*TS2345/)
    p.write('base/src/lib.ts','export function read(n: number): number { return n*2; }')
    await read(0)
    assert.notEqual(statSync(info).mtimeMs,1000)
    p.write('base/tsconfig.json',{...base,references:[{path:'../app'}]})
    assert.match(await read(1), /Circular project reference/)
    p.write('base/tsconfig.json',base)
    await read(0)
  })
})

test('persistent solution watch shares state across packages for leaf edits, upstream API changes, config reloads, and reference updates', {timeout:45000}, async t => {
  const compilerOptions = {composite:true,rootDir:'src',outDir:'dist',lib:['es5'],skipLibCheck:true,
    strict:true,noEmitOnError:true}
  const baseCfg = {compilerOptions,include:['src/**/*.ts']}
  const midCfg = {compilerOptions,include:['src/**/*.ts'],references:[{path:'../base'}]}
  const appCfg = {compilerOptions,include:['src/**/*.ts'],references:[{path:'../mid'}]}
  const p = project(t,{
    'tsconfig.json':{files:[],references:[{path:'base'},{path:'mid'},{path:'app'}]},
    'base/tsconfig.json':baseCfg,
    'mid/tsconfig.json':midCfg,
    'app/tsconfig.json':appCfg,
    'base/src/base.ts':'export function scale(n: number): number { return n * 2; }\n',
    'mid/src/mid.ts':"import { scale } from '../../base/src/base.js';\nexport function compute(n: number) { return scale(n); }\n",
    'app/src/app.ts':"import { compute } from '../../mid/dist/mid.js';\nexport const total: number = compute(21);\n"
  })
  await withWatcher(p,['-b','-w'],async next => {
    await next(0)
    const baseInfo = join(p.cwd,'base/dist/tsconfig.tsbbuildinfo')
    const midInfo = join(p.cwd,'mid/dist/tsconfig.tsbbuildinfo')
    const appInfo = join(p.cwd,'app/dist/tsconfig.tsbbuildinfo')

    // Leaf body-only edit in app leaves upstream base and mid untouched.
    utimesSync(baseInfo,1,1)
    utimesSync(midInfo,1,1)
    p.write('app/src/app.ts',"import { compute } from '../../mid/dist/mid.js';\nexport const total: number = compute(21) + 1;\n")
    await next(0)
    assert.match(p.read('app/dist/app.js'),/\+ 1/)
    assert.equal(statSync(baseInfo).mtimeMs,1000)
    assert.equal(statSync(midInfo).mtimeMs,1000)

    // Upstream body-only edit in base leaves mid and app buildinfo untouched.
    utimesSync(midInfo,1,1)
    utimesSync(appInfo,1,1)
    p.write('base/src/base.ts','export function scale(n: number): number { return n * 3; }\n')
    await next(0)
    assert.match(p.read('base/dist/base.js'),/\* 3/)
    assert.equal(statSync(midInfo).mtimeMs,1000)
    assert.equal(statSync(appInfo).mtimeMs,1000)

    // Upstream exported-API edit propagates transitively through mid into app and recovers when fixed.
    p.write('base/src/base.ts','export function scale(n: number): string { return String(n); }\n')
    assert.match(await next(2),/app\/src\/app\.ts.*TS2322/)
    p.write('base/src/base.ts','export function scale(n: number): number { return n * 4; }\n')
    await next(0)
    assert.match(p.read('base/dist/base.js'),/\* 4/)
    assert.notEqual(statSync(appInfo).mtimeMs,1000)

    // Config reload inside mid toggles compiler options cleanly without losing solution state.
    p.write('mid/src/mid.ts',"import { scale } from '../../base/src/base.js';\nexport function compute(n: number) { const unused = 1; return scale(n); }\n")
    await next(0)
    p.write('mid/tsconfig.json',{...midCfg,compilerOptions:{...compilerOptions,noUnusedLocals:true}})
    assert.match(await next(2),/mid\/src\/mid\.ts.*TS6133/)
    p.write('mid/tsconfig.json',midCfg)
    await next(0)

    // Removing and re-adding a project reference in root tsconfig.json updates the active solution.
    p.write('tsconfig.json',{files:[],references:[{path:'base'},{path:'mid'}]})
    await next(0)
    p.write('tsconfig.json',{files:[],references:[{path:'base'},{path:'mid'},{path:'app'}]})
    await next(0)
    p.write('app/src/app.ts',"import { compute } from '../../mid/dist/mid.js';\nexport const total: number = compute(21) + 9;\n")
    await next(0)
    assert.match(p.read('app/dist/app.js'),/\+ 9/)
  })
})

test('exactOptionalPropertyTypes distinguishes omission from explicit undefined', t => {
  const compilerOptions = { strict:true, noEmit:true, lib:['es5'], exactOptionalPropertyTypes:true }
  const p = project(t, {
    'tsconfig.json':{compilerOptions,files:['app.ts']},
    'app.ts':[
      'type Flags = { on?: boolean; text?: string | undefined };',
      'const omitted: Flags = {};',
      'const explicit: Flags = { text: undefined };',
      'const wrong: Flags = { on: undefined };',
      'declare const flags: Flags; flags.on = undefined;',
      'declare function accept(f: Flags): void; accept({ on: undefined });'
    ].join('\n')
  })
  const positions = text => text.split('\n').filter(line => line.startsWith('app.ts('))
  const expected = positions(p.run(tsc,['-p','.', '--pretty','false'],2).stdout)
  assert.equal(expected.length,3)
  assert.deepEqual(positions(p.run(tsb,['-p','.'],2).stderr), expected)
  p.write('tsconfig.json',{compilerOptions:{...compilerOptions,exactOptionalPropertyTypes:false},files:['app.ts']})
  for (const binary of [tsb,tsc]) p.run(binary,['-p','.'])
  assert.match(p.run(tsb,['-p','.', '--exactOptionalPropertyTypes','--strictNullChecks=false'],2).stderr,/TS5052.*strictNullChecks/)
})

test('quoted module names execute through re-exports in ESM and CommonJS', t => {
  for (const module of ['esnext','commonjs']) {
    const p = project(t,{
      'package.json': {type:module === 'esnext' ? 'module' : 'commonjs'},
      'tsconfig.json': {compilerOptions:{module,target:'es2022',rootDir:'src',outDir:'dist',
        strict:true,noEmitOnError:true,skipLibCheck:true},include:['src/**/*.ts']},
      'src/value.ts':'const n = 42; export {n as "odd key"};',
      'src/relay.ts':'export {"odd key" as "new key"} from "./value.js";',
      'src/app.ts':'import {"new key" as x} from "./relay.js"; console.log(x);'
    })
    p.run(tsc,['-p','.', '--outDir','ref'])
    p.run(tsb,['-p','.'])
    const expected = p.run(process.execPath,['ref/app.js']).stdout
    assert.equal(expected,'42\n')
    assert.equal(p.run(process.execPath,['dist/app.js']).stdout,expected)
  }
})

test('runtime import attributes survive ESM emit and are rejected for CommonJS', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions:{module:'esnext',target:'esnext',outDir:'dist',skipLibCheck:true,
      noEmitOnError:true},files:['app.ts']},
    'app.ts': 'import "./side.js" with { type: "demo" };',
    'side.ts':'console.log("loaded");'
  })
  p.run(tsb,['-p','.'])
  p.run(tsc,['-p','.', '--outDir','ref'])
  assert.equal(p.read('dist/app.js').trim(),p.read('ref/app.js').trim())
  const args = ['-p','.', '--module','commonjs']
  const result = p.run(tsb,args,2)
  assert.match(result.stderr,/TS2823/)
  assert.equal(result.stderr,p.run(tsc,[...args,'--pretty','false'],1).stdout)
})

test('private class declarations keep identity and omit implementation types', t => {
  const p = project(t,{
    'tsconfig.json': {compilerOptions:{module:'esnext',target:'esnext',outDir:'dist',strict:true,
      declaration:true,emitDeclarationOnly:true,skipLibCheck:true},files:['api.ts']},
    'api.ts':[
      'export class Box {',
      '    private head = 0;',
      '    private readonly ring: number[] = [];',
      '    private static limit = 5;',
      '    private tag?: string;',
      '    constructor(private readonly size: number) {}',
      '    private read(x: number): number { return x; }',
      '    getSize(): number { return this.size; }',
      '}'
    ].join('\n')
  })
  p.run(tsb,['-p','.'])
  p.run(tsc,['-p','.', '--outDir','ref'])
  const api = p.read('dist/api.d.ts')
  assert.equal(api,p.read('ref/api.d.ts').replaceAll('\r\n','\n'))
  assert.match(api,/private readonly size;/)
  assert.match(api,/private read;/)
  p.write('tsconfig.json',{compilerOptions:{module:'esnext',target:'esnext',strict:true,noEmit:true,
    lib:['es2015']},files:['use.ts']})
  p.write('use.ts','import {Box} from "./dist/api.js"; const n: number = new Box(42).getSize();')
  for (const binary of [tsb,tsc]) p.run(binary,['-p','.'])
})

test('incremental JS reuse still regenerates type-dependent declarations and missing maps', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions:{target:'es2022',module:'esnext',rootDir:'src',outDir:'dist',
      incremental:true,lib:['es2015'],skipLibCheck:true,declaration:true,sourceMap:true,
      inlineSources:true,noEmitOnError:true},files:['src/view.ts']},
    'src/view.ts':'import {value} from "./data.js"; export const copy = value;',
    'src/data.ts':'export const value: number = 42;'
  })
  const build = () => p.run(tsb,['-p','.'])
  build()
  assert.match(p.read('dist/view.d.ts'),/copy: number/)
  const js = p.read('dist/view.js')
  const map = p.read('dist/view.js.map')
  const stat = name => statSync(join(p.cwd,name),{bigint:true}).mtimeNs
  const before = [stat('dist/view.js'),stat('dist/view.js.map')]
  p.write('src/data.ts','export const value: string = "new";')
  build()
  assert.match(p.read('dist/view.d.ts'),/copy: string/)
  assert.deepEqual([stat('dist/view.js'),stat('dist/view.js.map')],before)
  rmSync(join(p.cwd,'dist/view.js.map'))
  p.write('src/data.ts','export const value: boolean = true;')
  build()
  assert.match(p.read('dist/view.d.ts'),/copy: boolean/)
  assert.equal(p.read('dist/view.js'),js)
  assert.equal(p.read('dist/view.js.map'),map)
  p.write('src/view.ts','import {value} from "./data.js"; export const copy = !value;')
  build()
  assert.match(p.read('dist/view.js'),/!value/)
  assert.deepEqual(JSON.parse(p.read('dist/view.js.map')).sourcesContent,[p.read('src/view.ts')])
})

test('useUnknownInCatchVariables defaults to strict independently of noImplicitAny', t => {
  const p = project(t, {
    'app.ts':'try {} catch (err) { err.message; }'
  })
  for (const [strict, override, unknown] of [[true,undefined,true],[false,undefined,false],
    [false,true,true],[true,false,false]]) {
    p.write('tsconfig.json',{compilerOptions:{strict,noImplicitAny:!strict,useUnknownInCatchVariables:override,
      skipLibCheck:true,incremental:true,noEmit:true,lib:['es5']},files:['app.ts']})
    const code = unknown ? 2 : 0
    const actual = p.run(tsb,['-p','.'],code).stderr
    assert.equal(actual,p.run(tsc,['-p','.', '--pretty','false','--tsBuildInfoFile','ref.tsbuildinfo'],code).stdout)
    if (unknown) assert.match(actual, strict ? /TS18046/ : /TS2339/)
    assert.equal(JSON.parse(p.run(tsb,['-p','.','--showConfig']).stdout).compilerOptions.useUnknownInCatchVariables,unknown)
  }
})

test('parameter property initialization follows target and useDefineForClassFields', t => {
  const p = project(t, {
    'main.ts':'class View { constructor(public size: number) {} copy = this.size; }'
  })
  for (const [target,define,early] of [['es2015',true,false],['es2022',undefined,true],
    ['esnext',false,false],['esnext',true,true]]) {
    const compilerOptions = {target,useDefineForClassFields:define,lib:['es2015'],strict:true,
      noEmit:true,skipLibCheck:true}
    p.write('tsconfig.json',{compilerOptions,files:['main.ts']})
    const code = early ? 2 : 0
    const actual = p.run(tsb,['-p','.'],code).stderr
    assert.equal(actual,p.run(tsc,['-p','.', '--pretty','false'],code).stdout)
    if (early) assert.match(actual,/TS2729/)
  }
})

test('incremental rebuilds report errors once and hide type errors behind syntax errors', t => {
  for (const noEmitOnError of [true,false]) {
    const p = project(t,{
      'tsconfig.json':{compilerOptions:{target:'esnext',module:'esnext',strict:true,
        incremental:true,skipLibCheck:true,outDir:'dist',noEmitOnError},files:['a.ts','b.ts']},
      'a.ts':'export const a: number = 1;','b.ts':'export const b: number = 1;'
    })
    const codes = () => p.run(tsb,['-p','.'],2).stderr.match(/TS\d+/g)
    p.run(tsb,['-p','.'])
    p.write('a.ts','export const a: number = "";')
    assert.deepEqual(codes(),['TS2322'])
    if (!noEmitOnError) continue
    p.write('b.ts','export const b: number = ;')
    assert.deepEqual(codes(),['TS1109'])
  }
})

test('JSON modules copy data, preserve attribute imports and invalidate dependent types', t => {
  for (const module of ['esnext','commonjs']) {
    const suffix = module === 'esnext' ? ' with {type:"json"}' : ''
    const p = project(t,{
      'package.json':{type:module === 'esnext' ? 'module' : 'commonjs'},
      'tsconfig.json':{compilerOptions:{module,target:'esnext',rootDir:'src',outDir:'dist',
        resolveJsonModule:true,incremental:true,noEmitOnError:true,skipLibCheck:true,
        declaration:true,sourceMap:true},files:['src/app.ts']},
      'src/app.ts':`import info from "./nested/info.json"${suffix};
        export const item = info.items[0];
        const n: number = info.n;
        console.log(item, n, info.meta.ok);`,
      'src/nested/info.json':{items:['alpha','beta'],n:2,meta:{ok:true}}
    })
    const build = (code=0) => p.run(tsb,['-p','.'],code)
    const ref = (code=0) => p.run(tsc,['-p','.', '--pretty','false','--outDir','ref',
      '--tsBuildInfoFile','ref.tsbuildinfo'],code)
    build()
    ref()
    const data = 'dist/nested/info.json'
    assert.deepEqual(JSON.parse(p.read(data)),JSON.parse(p.read('ref/nested/info.json')))
    assert.deepEqual(readdirSync(join(p.cwd,'dist/nested')),['info.json'])
    assert.match(p.read('dist/app.d.ts'),/item: string;/)
    assert.equal(p.run(process.execPath,['dist/app.js']).stdout,'alpha 2 true\n')
    assert.equal(p.run(process.execPath,['ref/app.js']).stdout,'alpha 2 true\n')
    const saved = p.read(data)
    p.write('src/nested/info.json',{items:['beta'],n:'wrong',meta:{ok:false}})
    const actual = build(2)
    assert.match(actual.stderr,/TS2322/)
    assert.equal(actual.stderr,ref(1).stdout)
    assert.equal(p.read(data),saved)
    p.write('src/nested/info.json',{items:[3],n:4,meta:{ok:false}})
    build()
    assert.match(p.read('dist/app.d.ts'),/item: number;/)
    assert.equal(p.run(process.execPath,['dist/app.js']).stdout,'3 4 false\n')
  }
})

test('JSON syntax diagnostics, explicit opt-out and declaration-only projects', t => {
  const p = project(t,{
    'tsconfig.json':{compilerOptions:{module:'esnext',moduleResolution:'bundler',target:'esnext',
      outDir:'dist',declaration:true,emitDeclarationOnly:true,noEmitOnError:true,skipLibCheck:true},files:['index.ts']},
    'index.ts':'import data from "./data.json"; export const n = data.n;',
    'data.json':'{n:1}'
  })
  const result = p.run(tsb,['-p','.'],2)
  assert.match(result.stderr,/TS1327/)
  assert.equal(result.stderr,p.run(tsc,['-p','.', '--pretty','false'],1).stdout)
  assert.ok(!existsSync(join(p.cwd,'dist')))
  p.write('data.json','{"n":1}')
  const disabled = p.run(tsb,['-p','.', '--resolveJsonModule=false'],2)
  assert.match(disabled.stderr,/TS2732/)
  assert.equal(disabled.stderr,p.run(tsc,['-p','.', '--resolveJsonModule','false','--pretty','false'],1).stdout)
  p.run(tsb,['-p','.'])
  assert.deepEqual(readdirSync(join(p.cwd,'dist')),['index.d.ts'])
  assert.match(p.read('dist/index.d.ts'),/n: number;/)
})

test('decorated static fields distinguish arrows and ordinary function receivers', t => {
  const p = project(t,{
    'main.ts':`declare const dec:any;
      @dec class C { static n = 1;
        static read = () => this.n;
        static fn = function() { return this.n; };
      }`
  })
  for (const experimentalDecorators of [true,false]) {
    p.write('tsconfig.json',{compilerOptions:{experimentalDecorators,noEmit:true,
      skipLibCheck:true,target:'esnext',strict:true},files:['main.ts']})
    const actual = p.run(tsb,['-p','.'],2).stderr
    assert.equal(actual, p.run(tsc,['-p','.', '--pretty','false'],2).stdout)
    assert.match(actual,/TS2683/)
    assert.equal(actual.includes('TS2816'),experimentalDecorators)
  }
})

test('private identifiers emit one brand and subclasses forward the public constructor', t => {
  const source = `export class Box {
    #amount: number;
    constructor(public label: string, amount: number) { this.#amount = amount; }
    #read() { return this.#amount; }
    get amount(): number { return this.#read(); }
    static accepts(item: object): item is Box { return #amount in item; }
}
export class Child extends Box { #amount = "own"; }
export class Other { static #value = 1; }`
  const p = project(t,{
    'tsconfig.json':{compilerOptions:{target:'esnext',module:'esnext',strict:true,skipLibCheck:true,
      declaration:true,outDir:'dist',noEmitOnError:true},files:['api.ts']},
    'package.json':{type:'module'},
    'api.ts':source,
    'run.mjs':`const {Box,Child} = await import('./'+process.argv[2]+'/api.js');
      const item = new Child("book", 42);
      console.log(item.label, item.amount, Box.accepts(item), Box.accepts({}));`
  })
  p.run(tsb,['-p','.'])
  p.run(tsc,['-p','.', '--outDir','ref'])
  const api = p.read('dist/api.d.ts')
  assert.equal(api,p.read('ref/api.d.ts').replaceAll('\r\n','\n'))
  assert.equal((api.match(/#private;/g)??[]).length,3)
  assert.doesNotMatch(api,/#amount|#read|#value/)
  for (const out of ['ref','dist']) assert.equal(p.run(process.execPath,['run.mjs',out]).stdout,'book 42 true false\n')
  const use = 'import { Box, Child } from "./api"; const b: Box = new Child("x",1);'
  const q = project(t,{
    'api.d.ts':api, 'use.ts':use,
    'tsconfig.json':{compilerOptions:{target:'esnext',lib:['es2015'],module:'esnext',strict:true,noEmit:true},
      files:['use.ts']}
  })
  for (const compiler of [tsb,tsc]) q.run(compiler,['-p','.'])
  q.write('use.ts',use+'\nconst fake: Box = {label:"bad", amount:0};')
  const bad = q.run(tsb,['-p','.'],2)
  assert.match(bad.stderr, /TS2741.*'#private'/)
  assert.equal(bad.stderr,q.run(tsc,['-p','.', '--pretty','false'],2).stdout)
})

test('inferred guard declarations give an independent consumer the same narrowing', t => {
  const api = `export class Box {
    #value = 1;
    get(): number { return this.#value; }
    static has(obj: object) { return #value in obj; }
}
export function word(label: string, value: unknown) { return typeof value === "string"; }
export const isNum = (arg: unknown) => typeof arg === "number";
export function booleanOnly(x: unknown): boolean { return typeof x === "string"; }
export function changed(x: unknown) { x = 1; return typeof x === "number"; }`
  const p = project(t,{
    'api.ts':api,
    'tsconfig.json':{compilerOptions:{declaration:true,emitDeclarationOnly:true,target:'esnext',
      skipLibCheck:true,strict:true,module:'esnext',outDir:'dist'},files:['api.ts']}
  })
  p.run(tsb,['-p','.'])
  p.run(tsc,['-p','.', '--outDir','ref'])
  const declarations = p.read('dist/api.d.ts')
  assert.equal(declarations,p.read('ref/api.d.ts').replaceAll('\r\n','\n'))
  assert.match(declarations,/obj is Box/)
  assert.match(declarations,/value is string/)
  const q = project(t,{
    'api.d.ts':declarations,
    'tsconfig.json':{compilerOptions:{strict:true,module:'esnext',target:'esnext',noEmit:true,lib:['es2015']},files:['app.ts']},
    'app.ts':`import {Box, word, isNum} from "./api";
      declare const v: unknown, candidate: object;
      if (Box.has(candidate)) { const n: number = candidate.get(); }
      if (word("name",v)) { const s: string = v; }
      if (isNum(v)) { const n: number = v; }`
  })
  for (const compiler of [tsb,tsc]) q.run(compiler,['-p','.'])
})

test('reopened namespaces preserve live bindings, destructuring, nested exports and shadowing', t => {
  for (const module of ['esnext', 'commonjs']) {
    const p = project(t, {
      'package.json': {type: module === 'esnext' ? 'module' : 'commonjs'},
      'tsconfig.json': {compilerOptions: {module, target: 'esnext', strict: true, rootDir: 'src',
        outDir: 'dist', skipLibCheck: true, noEmitOnError: true, sourceMap: true}, files: ['src/main.ts']},
      'src/delta.ts': 'export function delta() { return 2; }',
      'src/state.ts': `import { delta } from './delta.js';
        export namespace State {
          export interface Shape { count: number }
          export let count = 1, saved = count;
          export let pending: number;
          export const { x, y: label } = { x: 2, y: 'bar' };
          export function add(n = delta()) { count += n; return {count, saved}; }
          export function shadow(count: string, State: number) { return count + State + saved; }
          export class Box { read() { return count; } }
          export enum Mode { A, B }
          export namespace Child { export const value = new Box().read(); }
        }
        export namespace State {
          export function run() { return add(Child.value); }
          export const num = Mode.B;
        }
        export namespace State.Child.Deep { export const a = value + 1; }`,
      'src/main.ts': `import {State} from './state.js';
        console.log(State.run(), State.Child.Deep.a, State.x, State.label, State.num);
        State.count = 8;
        console.log(State.add(), State.count, State.shadow("ok", 2), "pending" in State);`
    })
    p.run(tsb, ['-p', '.'])
    p.run(tsc, ['-p', '.', '--outDir', 'ref'])
    const expected = p.run(process.execPath, ['ref/main.js']).stdout
    assert.equal(expected, '{ count: 2, saved: 1 } 2 2 bar 1\n{ count: 10, saved: 1 } 10 ok21 false\n')
    assert.equal(p.run(process.execPath, ['dist/main.js']).stdout, expected)
  }
})

test('namespace declarations preserve public types across reopenings and hide private helpers', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions: {module: 'esnext', strict: true, rootDir: 'src', outDir: 'dist',
      noEmitOnError: true, declaration: true, declarationMap: true}, files: ['src/api.ts', 'src/simple.ts']},
    'src/simple.ts': `export namespace MathBox {
      export let total = 0;
      export function add(n = 1) { total += n; return total; }
      export enum Mode { One = 1, Two }
      export namespace Counters { export class Item { read() { return total; } } }
    }
    export namespace MathBox.Counters { export function value(): number { return total; } }`,
    'src/api.ts': `export namespace API {
      interface Internal { id: number; extra?: boolean }
      export interface User { id: number }
      export const {value, name: label} = {value: 1, name: 'package'};
      function helper(n: number) { return n; }
      export function wrap(data: Internal): User { return { id: helper(data.id) }; }
    }
    export namespace API.Models { export type Row = {id: number}; }
    export namespace API { export function get() { return label; } }`
  })
  p.run(tsb, ['-p', '.'])
  p.run(tsc, ['-p', '.', '--outDir', 'ref'])
  assert.equal(p.read('dist/simple.d.ts'), p.read('ref/simple.d.ts'))
  for (const name of ['api', 'simple']) {
    const read = dir => JSON.parse(p.read(`${dir}/${name}.d.ts.map`))
    assert.deepEqual(read('dist').sources, read('ref').sources)
    assert.ok(read('dist').mappings.length)
  }
  assert.doesNotMatch(p.read('dist/api.d.ts'), /helper|package/)
  const source = `import { API } from './api.js';
    import { MathBox } from './simple.js';
    const row: API.Models.Row = API.wrap({id: API.value});
    const user: API.User = row;
    const label: string = API.get();
    MathBox.total = new MathBox.Counters.Item().read();
    const result: number = MathBox.add(MathBox.Counters.value());`
  const consumer = project(t, {
    'tsconfig.json': {compilerOptions: {strict: true, noEmit: true, module: 'esnext'}, files: ['main.ts']},
    'main.ts': source, 'api.d.ts': p.read('dist/api.d.ts'), 'simple.d.ts': p.read('dist/simple.d.ts')
  })
  for (const binary of [tsb, tsc]) consumer.run(binary, ['-p', '.'])
  consumer.write('main.ts', source + '\nconst hidden: API.Internal = row;')
  for (const binary of [tsb, tsc]) {
    const r = consumer.run(binary, ['-p', '.'], 2)
    assert.match(r.stdout + r.stderr, /main.ts\(8,19\): error TS2694: .*'Internal'/)
  }
})

test('computed enum values preserve imports, evaluation order, reverse maps and declaration output', t => {
  for (const module of ['esnext', 'commonjs']) {
    const p = project(t, {
      'package.json': {type: module === 'esnext' ? 'module' : 'commonjs'},
      'tsconfig.json': {compilerOptions: {module, target: 'esnext', strict: true, rootDir: 'src',
        outDir: 'dist', skipLibCheck: true, noEmitOnError: true, declaration: true, sourceMap: true},
        files: ['src/main.ts']},
      'src/next.ts': `export let calls = 0;
        export function next(n: number) { calls++; console.log(n); return n * 2; }`,
      'src/codes.ts': `import {next} from './next.js';
        export enum Codes {
          First = next(1), Other = next(First as number), Label = "abc",
          Fallback = Other | 1, Fixed = 11, Auto
        }
        export enum Codes { Last = next(Other) }`,
      'src/main.ts': `import {Codes} from './codes.js';
        import {calls} from './next.js';
        console.log(Codes[Codes.First], Codes.Other, Codes[Codes.Other], Codes.Label,
          Codes.Fallback, Codes.Last, Codes.Auto, calls);`
    })
    p.run(tsb, ['-p', '.'])
    p.run(tsc, ['-p', '.', '--outDir', 'ref'])
    const expected = p.run(process.execPath, ['ref/main.js']).stdout
    assert.equal(expected, '1\n2\n4\nFirst 4 Other abc 5 8 12 3\n')
    assert.equal(p.run(process.execPath, ['dist/main.js']).stdout, expected)
    const declarations = dir => p.read(dir + '/codes.d.ts').match(/export declare enum Codes[^]*$/)[0]
    assert.equal(declarations('dist'), declarations('ref'))
  }
})

test('const enum edits recompile unchanged importers and barrels in both module formats', t => {
  for (const module of ['esnext', 'commonjs']) {
    const options = {module, target: 'esnext', strict: true, rootDir: 'src', outDir: 'dist',
      skipLibCheck: true, noEmitOnError: true, declaration: true, sourceMap: true, incremental: true}
    const config = {compilerOptions: options, files: ['src/user.ts']}
    const flags = (value, modifier) => `export ${modifier}enum Mode {
      Read = ${value}, Write = 2, Both = Read | Write, Label = 'label', Neg = -2
    }
    export const n = Mode.Both;`
    const p = project(t, {
      'package.json': {type: module === 'esnext' ? 'module' : 'commonjs'},
      'tsconfig.json': config,
      'src/flags.ts': flags(1, 'const '),
      'src/barrel.ts': "export { Mode as Key, n } from './flags.js';",
      'src/user.ts': `import { Key as M, n } from './barrel.js';
        import * as direct from './flags.js';
        export const read = M.Read;
        export const label = M['Label'];
        export const a = -M.Neg;
        export function check(n: number) { return (M.Both & n) === direct.Mode.Read; }
        function shadow(M: {Read: number}) { return M.Read; }
        console.log(read, n, label, a, check(1), shadow({Read: 23}));`
    })
    const compare = want => {
      p.run(tsb, ['-p', '.'])
      p.run(tsc, ['-p', '.', '--outDir', 'ref', '--tsBuildInfoFile', 'ref.tsbuildinfo'])
      const run = dir => p.run(process.execPath, [dir + '/user.js']).stdout
      assert.equal(run('ref'), want)
      assert.equal(run('dist'), want)
      assert.equal(p.read('dist/flags.d.ts'), p.read('ref/flags.d.ts'))
    }
    compare('1 3 label 2 true 23\n')
    assert.doesNotMatch(p.read('dist/flags.js'), /Mode/)
    assert.doesNotMatch(p.read('dist/barrel.js'), /Key/)
    assert.doesNotMatch(p.read('dist/user.js'), /M\.Both|direct\.Mode/)
    const consumer = project(t, {
      'user.d.ts': p.read('dist/user.d.ts'), 'flags.d.ts': p.read('dist/flags.d.ts'),
      'barrel.d.ts': p.read('dist/barrel.d.ts'),
      'main.ts': `import {read, label, a} from './user.js';
        const count: number = read + a;
        const text: string = label;`,
      'tsconfig.json': {compilerOptions: {strict: true, noEmit: true, module: 'esnext'}, files: ['main.ts']}
    })
    for (const binary of [tsb, tsc]) consumer.run(binary, ['-p', '.'])
    p.write('src/flags.ts', flags(128, 'const '))
    compare('128 130 label 2 false 23\n')
    const map = p.read('dist/user.js.map')
    assert.ok(JSON.parse(map).mappings.length)
    p.run(tsb, ['-p', '.'])
    assert.equal(map, p.read('dist/user.js.map'))
    // Switching to a runtime enum must undo the old inlining in both files.
    p.write('src/flags.ts', flags(4, ''))
    compare('4 6 label 2 false 23\n')
    assert.match(p.read('dist/barrel.js'), /Key/)
    assert.match(p.read('dist/user.js'), /\.Both/)
    p.write('src/flags.ts', flags(8, 'const '))
    compare('8 10 label 2 false 23\n')
    options.preserveConstEnums = true
    p.write('tsconfig.json', config)
    compare('8 10 label 2 false 23\n')
    assert.match(p.read('dist/flags.js'), /var Mode;/)
    assert.match(p.read('dist/barrel.js'), /Key/)
    assert.doesNotMatch(p.read('dist/user.js'), /M\.Both/)
  }
})

test('namespace import aliases keep constructors across reopenings and erase type references', t => {
  for (const module of ['esnext', 'commonjs']) {
    const main = `import { API } from './library.js';
      const point: API.T.Point = {x: 23};
      const line: API.L = API.copy(point);
      console.log(API.create().start.x, line.start.x, new API.L(point).start.x);`
    const p = project(t, {
      'package.json': {type: module === 'esnext' ? 'module' : 'commonjs'},
      'tsconfig.json': {compilerOptions: {module, target: 'esnext', strict: true, rootDir: 'src',
        outDir: 'dist', skipLibCheck: true, noEmitOnError: true, declaration: true}, files: ['src/main.ts']},
      'src/library.ts': `export namespace Types { export interface Point { x: number } }
        export namespace Defaults { export const enum Coord { X = 1 } }
        export namespace Model { export class Line { constructor(public start: Types.Point) {} } }
        export namespace API {
          export import T = Types;
          export import L = Model.Line;
          import Line = Model.Line;
          export const origin: T.Point = {x: Defaults.Coord.X};
          export function create(): L { return new Line(origin); }
        }
        export namespace API {
          export function copy(p: T.Point): L { return new L(p); }
        }`,
      'src/main.ts': main
    })
    p.run(tsb, ['-p', '.'])
    p.run(tsc, ['-p', '.', '--outDir', 'ref'])
    assert.doesNotMatch(p.read('dist/library.js'), /Types|Defaults|import |namespace /)
    const expected = p.run(process.execPath, ['ref/main.js']).stdout
    assert.equal(expected, '1 23 23\n')
    assert.equal(p.run(process.execPath, ['dist/main.js']).stdout, expected)
    const consumer = project(t, {
      'tsconfig.json': {compilerOptions: {strict: true, noEmit: true, module: 'esnext'}, files: ['main.ts']},
      'library.d.ts': p.read('dist/library.d.ts'), 'main.ts': main
    })
    for (const binary of [tsb, tsc]) consumer.run(binary, ['-p', '.'])
  }
})

test('async exports expose resolved result types in declarations and run with native promises', t => {
  const p = project(t, {
    'package.json': {type: 'module'},
    'tsconfig.json': {compilerOptions: {module: 'esnext', target: 'esnext', strict: true, skipLibCheck: true,
      rootDir: 'src', outDir: 'dist', declaration: true, noEmitOnError: true}, files: ['src/main.ts']},
    'src/api.ts': `export async function count() { return 7; }
      export const label = async () => "done";
      export async function ready(): Promise<number> { return count(); }
      export async function mixed(flag: boolean) { if (flag) return label(); return await ready(); }
      export async function idle() {}`,
    'src/main.ts': `import {count, ready, mixed} from './api.js';
      const value: number = await count();
      console.log(value, await ready(), await mixed(true), await mixed(false));`
  })
  p.run(tsb, ['-p', '.'])
  p.run(tsc, ['-p', '.', '--outDir', 'ref'])
  assert.equal(p.read('dist/api.d.ts'), p.read('ref/api.d.ts'))
  const run = dir => p.run(process.execPath, [dir + '/main.js']).stdout
  assert.equal(run('ref'), '7 7 done 7\n')
  assert.equal(run('dist'), run('ref'))
  p.write('src/api.ts', 'export async function count(): Promise<number> { return "wrong"; }')
  p.write('src/main.ts', "import {count} from './api.js'; count();")
  const expected = p.run(tsc, ['-p', '.', '--pretty', 'false', '--noEmit'], 2).stdout
  assert.match(expected, /TS2322/)
  assert.equal(p.run(tsb, ['-p', '.'], 2).stderr, expected)
  assert.equal(run('dist'), '7 7 done 7\n')
})

test('promise constructors, aggregate results and top-level await survive declaration emit', t => {
  const p = project(t, {
    'package.json': {type: 'module'},
    'tsconfig.json': {compilerOptions: {target: 'esnext', module: 'esnext', strict: true, rootDir: 'src',
      outDir: 'dist', declaration: true, skipLibCheck: true, noEmitOnError: true}, files: ['src/main.ts']},
    'src/work.ts': `export async function label(): Promise<string> {
        return new Promise(resolve => resolve("ok"));
      }
      export const pair = Promise.all([Promise.resolve(3), label()]);
      export const rows = Promise.all([1, 2].map(async n => n * 2));
      export const constant = Promise.all([1, "x", label()] as const);
      export const nested = Promise.resolve(Promise.resolve(4));`,
    'src/main.ts': `import {pair, rows, constant, nested} from './work.js';
      const tuple: [number, string] = await pair;
      const values: number[] = await rows;
      console.log(tuple, values, await constant, await nested);`
  })
  p.run(tsb, ['-p', '.'])
  p.run(tsc, ['-p', '.', '--outDir', 'ref'])
  assert.equal(p.read('dist/work.d.ts'), p.read('ref/work.d.ts'))
  const expected = p.run(process.execPath, ['ref/main.js']).stdout
  assert.equal(expected, "[ 3, 'ok' ] [ 2, 4 ] [ 1, 'x', 'ok' ] 4\n")
  assert.equal(p.run(process.execPath, ['dist/main.js']).stdout, expected)
})

test('native sync and async generators preserve iteration, return values and declaration signatures', t => {
  const p = project(t, {
    'package.json': {type: 'module'},
    'tsconfig.json': {compilerOptions: {target: 'esnext', module: 'esnext', strict: true,
      rootDir: 'src', outDir: 'dist', declaration: true, noEmitOnError: true, skipLibCheck: true},
      files: ['src/main.ts']},
    'src/work.ts': `export function* choose() {
        const flag: boolean = yield 3;
        return flag ? 'yes' : 'no';
      }
      export function* pair() { yield 1; yield 2; }
      export function* forward() { return yield* choose(); }
      export async function* produce() { yield Promise.resolve(1); yield 2; return false; }`,
    'src/main.ts': `import {forward, pair, produce} from './work.js';
      const values = [...pair()];
      const g = forward();
      console.log(values, g.next(), g.next(true));
      for await (const n of produce()) { console.log(n); }`
  })
  p.run(tsb, ['-p', '.'])
  p.run(tsc, ['-p', '.', '--outDir', 'ref'])
  assert.equal(p.read('dist/work.d.ts'), p.read('ref/work.d.ts'))
  const run = dir => p.run(process.execPath, [dir + '/main.js']).stdout
  assert.equal(run('ref'), "[ 1, 2 ] { value: 3, done: false } { value: 'yes', done: true }\n1\n2\n")
  assert.equal(run('dist'), run('ref'))
  const q = project(t, {
    'tsconfig.json': {compilerOptions: {strict: true, noEmit: true, module: 'esnext', target: 'esnext'}, files: ['use.ts']},
    'work.d.ts': p.read('dist/work.d.ts'),
    'use.ts': `import {choose, pair, produce} from './work.js';
      const g = choose();
      const first: IteratorResult<number, "yes" | "no"> = g.next();
      const numbers: number[] = [...pair()];
      for await (const v of produce()) { const n: number = v; }`
  })
  for (const binary of [tsb, tsc]) q.run(binary, ['-p', '.'])
})

test('strictBindCallApply inherits strict and supports explicit project overrides', t => {
  const p = project(t, {
    'main.ts': `function twice(x: number) { return x * 2; }
      const bound = twice.bind(null);
      const result = bound("bad");`
  })
  for (const [strict, override] of [[true, undefined], [false, undefined], [true, false], [false, true]]) {
    p.write('tsconfig.json', {compilerOptions: {strict, strictBindCallApply: override,
      skipLibCheck: true, noEmit: true}, files: ['main.ts']})
    const status = (override ?? strict) ? 2 : 0
    const expected = p.run(tsc, ['-p', '.', '--pretty', 'false'], status).stdout
    assert.equal(p.run(tsb, ['-p', '.'], status).stderr, expected)
    assert.equal(JSON.parse(p.run(tsb, ['-p', '.', '--showConfig']).stdout).compilerOptions.strictBindCallApply,
      override ?? strict)
  }
})

test('declaration pruning keeps transitive helpers and excludes private classes with executable bases', t => {
  const p = project(t, {
    'package.json': {type: 'module'},
    'tsconfig.json': {compilerOptions: {module: 'esnext', target: 'esnext', strict: true, outDir: 'dist',
      declaration: true, declarationMap: true, skipLibCheck: true, noEmitOnError: true}, files: ['api.ts']},
    'api.ts': `interface Leaf { n: number }
      interface Row { leaf: Leaf }
      interface Spare { next: Unused }
      interface Unused { prev: Spare }
      export function read(r: Row) { return r.leaf.n; }
      export function sum({first = 1, second: more = 2}) { return first + more; }
      export function pair([x, y]: [number, number]) { return x + y; }
      class Base { constructor(public n: number) {} static version = 2; read() { return this.n; } }
      async function load() { return Base; }
      class Derived extends (await load()) {}
      console.log(sum({}), sum({second: 4}), pair([1,2]), new Derived(6).read(), Derived.version);`
  })
  p.run(tsb, ['-p', '.'])
  p.run(tsc, ['-p', '.', '--outDir', 'ref'])
  const expected = p.run(process.execPath, ['ref/api.js']).stdout
  assert.equal(expected, '3 5 3 6 2\n')
  assert.equal(p.run(process.execPath, ['dist/api.js']).stdout, expected)
  const dts = p.read('dist/api.d.ts')
  assert.doesNotMatch(dts, /Base|Derived|load\(|await|Spare|Unused/)
  assert.match(dts, /interface Leaf/)
  assert.match(dts, /interface Row/)
  assert.match(dts, /sum\(\{ first, second: more \}/)
  const map = JSON.parse(p.read('dist/api.d.ts.map'))
  assert.deepEqual(map.sources, JSON.parse(p.read('ref/api.d.ts.map')).sources)
  assert.ok(map.mappings.length)
  const q = project(t, {
    'tsconfig.json': {compilerOptions: {module: 'esnext', strict: true, noEmit: true}, files: ['use.ts']},
    'api.d.ts': dts,
    'use.ts': `import { read, sum, pair } from './api.js';
      const n: number = sum({first: 1}) + pair([3, 4]) + read({leaf: {n: 3}});`
  })
  for (const binary of [tsb, tsc]) q.run(binary, ['-p', '.'])
  q.write('use.ts', "import { sum } from './api.js'; sum({second: 'wrong'});")
  for (const binary of [tsb, tsc]) {
    const error = q.run(binary, ['-p', '.'], 2)
    assert.match(error.stderr + error.stdout, /TS2322/)
  }
})

test('exported classes use a declaration-only constructor for an awaited base', t => {
  const p = project(t, {
    'package.json': { type: 'module' },
    'tsconfig.json': {compilerOptions: {module: 'esnext', target: 'esnext', strict: true,
      declaration: true, outDir: 'dist', skipLibCheck: true, noEmitOnError: true}, files: ['model.ts']},
    'model.ts': `class Base {
      constructor(public n: number) {}
      static version = 2;
      read() { return this.n; }
    }
    async function load() { return Base; }
    export class Derived extends (await load()) {}`
  })
  p.run(tsb, ['-p', '.'])
  p.run(tsc, ['-p', '.', '--outDir', 'ref'])
  const dts = p.read('dist/model.d.ts')
  assert.equal(dts, p.read('ref/model.d.ts'))
  assert.doesNotMatch(dts, /await|load\(/)
  const source = `import { Derived } from './model.js';
    const value: number = new Derived(3).read() + Derived.version;`
  const q = project(t, {
    'tsconfig.json': {compilerOptions: {strict: true, module: 'esnext', noEmit: true}, files: ['use.ts']},
    'model.d.ts': dts, 'use.ts': source
  })
  for (const binary of [tsb, tsc]) q.run(binary, ['-p', '.'])
  q.write('use.ts', source.replace('Derived(3)', 'Derived("bad")'))
  assert.equal(q.run(tsb, ['-p', '.'], 2).stderr,
    q.run(tsc, ['-p', '.', '--pretty', 'false'], 2).stdout)
})

test('JSDoc callbacks and async arrow annotations supply declarations to TypeScript consumers', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions: {strict: true, checkJs: true, module: 'esnext', target: 'esnext',
      rootDir: 'src', outDir: 'dist', noEmitOnError: true, declaration: true, skipLibCheck: true}, files: ['src/main.ts']},
    'package.json': {type: 'module'},
    'src/work.js': `/**
 * @callback Fetch
 * @param {number} id
 * @returns {Promise<string>}
 */
/** @type {Fetch} */
export const load = async id => String(id);
/** @param {number} n @returns {Promise<number>} */
export const twice = async n => n * 2;`,
    'src/main.ts': `import {load, twice} from "./work.js";
      const label: string = await load(3);
      const result: number = await twice(4);
      console.log(label, result);`
  })
  p.run(tsb, ['-p', '.'])
  p.run(tsc, ['-p', '.', '--outDir', 'ref'])
  const js = dir => p.run(process.execPath, [dir + '/main.js']).stdout
  assert.equal(js('ref'), '3 8\n')
  assert.equal(js('dist'), js('ref'))
  const api = dir => p.read(dir + '/work.d.ts').replace(/\/\*\*[^]*?\*\/\s*/g, '').trim()
  assert.equal(api('dist'), api('ref'))
  const q = project(t, {
    'tsconfig.json': {compilerOptions: {strict: true, module: 'esnext', noEmit: true}, files: ['consumer.ts']},
    'work.d.ts': p.read('dist/work.d.ts'),
    'consumer.ts': 'import {load, type Fetch} from "./work.js"; const f: Fetch = load; const value: string = await f(3);'
  })
  for (const binary of [tsb,tsc]) q.run(binary, ['-p', '.'])
  q.write('consumer.ts', 'import {load} from "./work.js"; load("bad");')
  assert.equal(q.run(tsb, ['-p', '.'], 2).stderr, q.run(tsc, ['-p', '.', '--pretty', 'false'], 2).stdout)
})

test('incremental rebuild prunes verified stale outputs and preserves edited or unrelated files', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions: {strict: true, incremental: true, declaration: true,
      sourceMap: true, rootDir: 'src', outDir: 'dist', lib: ['es5'], skipLibCheck: true}, include: ['src/*.ts']},
    'src/keep.ts': 'export const keep = 1;',
    'src/gone.ts': 'export const gone = 2;',
    'src/edited.ts': 'export const edited = 3;',
    'dist/unrelated.js': '// unrelated'
  })
  p.run(tsb, ['-p', '.'])
  assert.ok(existsSync(join(p.cwd, 'dist/gone.js')))
  assert.ok(existsSync(join(p.cwd, 'dist/gone.js.map')))
  assert.ok(existsSync(join(p.cwd, 'dist/gone.d.ts')))
  p.write('dist/edited.js', '// user modified')
  rmSync(join(p.cwd, 'src/gone.ts'))
  rmSync(join(p.cwd, 'src/edited.ts'))
  p.run(tsb, ['-p', '.'])
  assert.ok(existsSync(join(p.cwd, 'dist/keep.js')))
  assert.ok(!existsSync(join(p.cwd, 'dist/gone.js')))
  assert.ok(!existsSync(join(p.cwd, 'dist/gone.js.map')))
  assert.ok(!existsSync(join(p.cwd, 'dist/gone.d.ts')))
  assert.equal(p.read('dist/edited.js'), '// user modified')
  assert.equal(p.read('dist/unrelated.js'), '// unrelated')
})

test('stripInternal removes @internal exports and members matching tsgo', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions: {strict: true, declaration: true, emitDeclarationOnly: true,
      stripInternal: true, rootDir: 'src', outDir: 'dist', lib: ['es5'], skipLibCheck: true}, files: ['src/api.ts']},
    'src/api.ts': `interface Hidden { v: number; }
/** @internal */
export function secretFn(h: Hidden): number { return h.v; }
export interface Box {
  publicField: string;
  /** @internal */
  internalField: number;
}
export class Widget {
  label = 'ok';
  /** @internal */
  debug(): number { return 1; }
}
export function publicFn(b: Box): string { return b.publicField; }`
  })
  p.run(tsb, ['-p', '.'])
  p.run(tsc, ['-p', '.', '--outDir', 'ref'])
  for (const dir of ['dist', 'ref']) {
    const dts = p.read(dir + '/api.d.ts')
    assert.ok(!dts.includes('secretFn'), dir)
    assert.ok(!dts.includes('internalField'), dir)
    assert.ok(!dts.includes('debug'), dir)
    assert.ok(dts.includes('publicFn'), dir)
    assert.ok(dts.includes('publicField'), dir)
  }
  const q = project(t, {
    'tsconfig.json': {compilerOptions: {strict: true, module: 'esnext', noEmit: true}, files: ['use.ts']},
    'api.d.ts': p.read('dist/api.d.ts'),
    'use.ts': 'import {publicFn, Widget} from "./api.js"; const s: string = publicFn({publicField: "hi"}); const l: string = new Widget().label;'
  })
  for (const binary of [tsb, tsc]) q.run(binary, ['-p', '.'])
  q.write('use.ts', 'import {secretFn} from "./api.js"; secretFn({v: 1});')
  assert.match(q.run(tsb, ['-p', '.'], 2).stderr, /use\.ts\(1,9\): error TS2305:.*'secretFn'/)
  assert.match(q.run(tsc, ['-p', '.', '--pretty', 'false'], 2).stdout, /use\.ts\(1,9\): error TS2305:.*'secretFn'/)
})

test('application reference lib and types directives match tsgo and diagnose missing targets', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions: {target: 'es2015', lib: ['es5'], strict: true, noEmit: true, skipLibCheck: true, types: []},
      files: ['src/app.ts']},
    'node_modules/@types/demo/index.d.ts': 'declare const demoValue: number;',
    'src/app.ts': `/// <reference lib="es2015.promise" />
/// <reference types="demo" />
const p: Promise<number> = Promise.resolve(demoValue);`
  })
  assert.deepEqual(projectInputs(p, tsb), projectInputs(p, tsc))
  p.write('src/app.ts', `/// <reference lib="es2015.promise" />
/// <reference types="demo" />
const p: Promise<number> = Promise.resolve(demoValue);
const bad: string = demoValue;`)
  const actual = p.run(tsb, ['-p', '.'], 2).stderr
  const expected = p.run(tsc, ['-p', '.', '--pretty', 'false'], 2).stdout
  assert.match(actual, /src\/app\.ts\(4,7\): error TS2322/)
  assert.match(expected, /src\/app\.ts\(4,7\): error TS2322/)

  const bad = project(t, {
    'tsconfig.json': {compilerOptions: {target: 'es2015', lib: ['es5'], strict: true, noEmit: true, skipLibCheck: true},
      files: ['a.ts']},
    'a.ts': `/// <reference lib="not_a_lib" />
/// <reference types="missing_pkg" />
const n: number = 1;`
  })
  const bActual = bad.run(tsb, ['-p', '.'], 2).stderr
  const bExpected = bad.run(tsc, ['-p', '.', '--pretty', 'false'], 2).stdout
  assert.match(bActual, /a\.ts\(1,21\): error TS2726: Cannot find lib definition for 'not_a_lib'\./)
  assert.match(bActual, /a\.ts\(2,23\): error TS2688: Cannot find type definition file for 'missing_pkg'\./)
  assert.match(bExpected, /a\.ts\(1,21\): error TS2726: Cannot find lib definition for 'not_a_lib'\./)
  assert.match(bExpected, /a\.ts\(2,23\): error TS2688: Cannot find type definition file for 'missing_pkg'\./)

  const roots = project(t, {
    'tsconfig.json': {compilerOptions: {target: 'es2015', lib: ['es5'], noEmit: true, typeRoots: ['ambient'], types: []},
      files: ['a.ts']},
    'ambient/@team/globals/index.d.ts': 'declare const team: number;',
    'node_modules/installed/index.d.ts': 'declare const installed: number;',
    'styles.d.css.ts': 'declare const styles: number;',
    'a.ts': `/// <reference types="@team/globals" />
/// <reference types="installed" />
/// <reference types="./styles.css" />
const sum: number = team + installed + styles;`
  })
  assert.deepEqual(projectInputs(roots, tsb), projectInputs(roots, tsc))
  roots.run(tsb, ['-p', '.'], 0)

  // A missing type root is skipped, even when `../x` leads back out of it.
  const missing = project(t, {
    'tsconfig.json': {compilerOptions: {target: 'es2015', lib: ['es5'], noEmit: true, typeRoots: ['types'], types: []},
      files: ['src/sub/a.ts']},
    'x.d.ts': 'declare const outer: number;',
    'src/x.d.ts': 'declare const inner: number;',
    'src/sub/a.ts': '/// <reference types="../x" />\nconst n: number = inner;'
  })
  assert.deepEqual(projectInputs(missing, tsb), projectInputs(missing, tsc))
  missing.run(tsb, ['-p', '.'], 0)
  // So is one that is a file.
  missing.write('types', '')
  assert.deepEqual(projectInputs(missing, tsb), projectInputs(missing, tsc))
  // A link to a folder is a type root, so `../x` now finds the outer file.
  rmSync(join(missing.cwd, 'types'))
  missing.write('real/notes.md', '')
  missing.write('src/sub/a.ts', '/// <reference types="../x" />\nconst n: number = outer;')
  symlinkSync('real', join(missing.cwd, 'types'))
  assert.deepEqual(projectInputs(missing, tsb), projectInputs(missing, tsc))
})

test('libReplacement resolves @typescript/lib-* overrides only when enabled matching tsgo', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions: {target: 'es2015', lib: ['es5', 'dom'], strict: true, noEmit: true, skipLibCheck: true, libReplacement: true},
      files: ['app.ts']},
    'node_modules/@typescript/lib-dom/package.json': {name: '@typescript/lib-dom', types: 'index.d.ts'},
    'node_modules/@typescript/lib-dom/index.d.ts': 'declare const customDomBrand: number;',
    'app.ts': 'const v: number = customDomBrand;'
  })
  assert.deepEqual(projectInputs(p, tsb), projectInputs(p, tsc))
  p.write('app.ts', 'const v: number = customDomBrand; const bad: string = customDomBrand;')
  assert.match(p.run(tsb, ['-p', '.'], 2).stderr, /app\.ts\(1,41\): error TS2322/)
  assert.match(p.run(tsc, ['-p', '.', '--pretty', 'false'], 2).stdout, /app\.ts\(1,41\): error TS2322/)
  // With libReplacement disabled, bundled lib.dom.d.ts is used and customDomBrand is not found.
  assert.match(p.run(tsb, ['-p', '.', '--libReplacement=false'], 2).stderr, /error TS2304:.*'customDomBrand'/)
  assert.match(p.run(tsc, ['-p', '.', '--libReplacement', 'false', '--pretty', 'false'], 2).stdout, /error TS2304:.*'customDomBrand'/)
})

test('nodenext resolution follows package.json type, typesVersions, customConditions and extension rules matching tsgo', t => {
  const p = project(t, {
    'package.json': {type: 'module'},
    'tsconfig.json': {compilerOptions: {module: 'nodenext', outDir: 'dist', strict: true, skipLibCheck: true, customConditions: ['mycond']},
      files: ['a.ts', 'b.cts']},
    'node_modules/tvpkg/package.json': {name: 'tvpkg', types: 'index.d.ts', typesVersions: {'>=4.0': {'*': ['ts4/*']}}},
    'node_modules/tvpkg/index.d.ts': 'export declare const v: string;',
    'node_modules/tvpkg/ts4/index.d.ts': 'export declare const v: number;',
    'node_modules/dual/package.json': {name: 'dual', exports: {'.': {import: './esm.d.ts', require: './cjs.d.ts'}}},
    'node_modules/dual/esm.d.ts': 'export declare const kind: "esm";',
    'node_modules/dual/cjs.d.ts': 'export declare const kind: "cjs";',
    'node_modules/ccpkg/package.json': {name: 'ccpkg', exports: {'.': {mycond: './custom.d.ts', default: './def.d.ts'}}},
    'node_modules/ccpkg/custom.d.ts': 'export declare const flag: boolean;',
    'node_modules/ccpkg/def.d.ts': 'export declare const flag: string;',
    'dep.ts': 'export const dep = 1;',
    'a.ts': `import {v} from 'tvpkg';
import {kind} from 'dual';
import {flag} from 'ccpkg';
import {dep} from './dep.js';
export const out: [number, 'esm', boolean, number] = [v, kind, flag, dep];`,
    'b.cts': 'import {kind} from "dual"; export const cjsKind: "cjs" = kind;'
  })
  const shown = JSON.parse(p.run(tsb, ['-p', '.', '--showConfig']).stdout)
  assert.equal(shown.compilerOptions.moduleResolution, 'nodenext')
  p.run(tsb, ['-p', '.'])
  p.run(tsc, ['-p', '.', '--outDir', 'ref'])
  assert.ok(p.read('dist/a.js').includes('export const out'))
  assert.ok(p.read('dist/b.cjs').includes('Object.defineProperty(exports, "__esModule"'))
  assert.ok(p.read('dist/b.cjs').includes('exports.cjsKind = '))

  // Extensionless relative import in nodenext ESM reports TS2835 matching tsgo.
  p.write('a.ts', "import {dep} from './dep'; export const x = dep;")
  assert.match(p.run(tsb, ['-p', '.', '--noEmit'], 2).stderr, /a\.ts\(1,19\): error TS2835:.*'\.\/dep\.js'/)
  assert.match(p.run(tsc, ['-p', '.', '--noEmit', '--pretty', 'false'], 2).stdout, /a\.ts\(1,19\): error TS2835:.*'\.\/dep\.js'/)

  // Package with type: commonjs resolves dual package via require condition and emits CJS for .ts.
  p.write('package.json', {type: 'commonjs'})
  p.write('a.ts', 'import {kind} from "dual"; export const k: "cjs" = kind;')
  p.run(tsb, ['-p', '.'])
  p.run(tsc, ['-p', '.', '--outDir', 'ref2'])
  assert.ok(p.read('dist/a.js').includes('Object.defineProperty(exports, "__esModule"'))
  assert.ok(p.read('dist/a.js').includes('exports.k = '))
})

test('allowImportingTsExtensions and module augmentation with new exports match tsgo', t => {
  const p = project(t, {
    'package.json': {type: 'module'},
    'tsconfig.json': {compilerOptions: {module: 'nodenext', allowImportingTsExtensions: true, noEmit: true, strict: true, skipLibCheck: true},
      files: ['aug.ts']},
    'base.ts': 'export interface Widget { id: number }\n',
    'aug.ts': `import {Widget, extra} from './base.ts';
declare module './base.ts' {
  export const extra: number;
  interface Widget { tag: string }
}
export const w: Widget = { id: 1, tag: 'ok' };
export const n: number = extra;`
  })
  for (const binary of [tsb, tsc]) p.run(binary, ['-p', '.'])
  p.write('tsconfig.json', {compilerOptions: {module: 'esnext', allowImportingTsExtensions: true}, files: ['base.ts']})
  sameErrors(p, [], /TS5096/)
  assert.match(p.run(tsc, ['-p', '.', '--pretty', 'false'], 2).stdout, /TS5096/)
})

test('react-jsxdev, react-native, removeComments, sourceRoot and mapRoot match tsgo', t => {
  const p = project(t, {
    'package.json': {type: 'module'},
    'tsconfig.json': {compilerOptions: {
      jsx: 'react-jsxdev', jsxImportSource: 'myjsx', module: 'esnext', rootDir: 'src', outDir: 'dist',
      strict: true, skipLibCheck: true, removeComments: true, sourceMap: true,
      sourceRoot: 'https://src.example/', mapRoot: 'https://maps.example/'
    }, files: ['src/view.tsx']},
    'node_modules/myjsx/package.json': {
      name: 'myjsx', type: 'module',
      exports: {'./jsx-dev-runtime': {types: './dev.d.ts', default: './dev.js'}}
    },
    'node_modules/myjsx/dev.d.ts': `export const Fragment: unique symbol;
export function jsxDEV(type: any, props: any, key: any, isStatic: boolean, source: any, self: any): any;
export namespace JSX { interface IntrinsicElements { div: { id?: string; children?: any }; span: { children?: any } } }`,
    'node_modules/myjsx/dev.js': `export const Fragment = Symbol('Fragment');
export function jsxDEV(type, props, key, isStatic, source) { return { type, props, key, isStatic, line: source.lineNumber, col: source.columnNumber }; }`,
    'src/view.tsx': `// top comment
export const el = /* mid */ <div id="x"><span>1</span><span>2</span></div>;
console.log(JSON.stringify(el));`
  })
  p.run(tsb, ['-p', '.'])
  p.run(tsc, ['-p', '.', '--outDir', 'ref'])
  const actualJs = p.read('dist/view.js')
  assert.ok(!actualJs.includes('top comment') && !actualJs.includes('mid'))
  assert.ok(actualJs.includes('//# sourceMappingURL=https://maps.example/view.js.map'))
  const actualMap = JSON.parse(p.read('dist/view.js.map'))
  const refMap = JSON.parse(p.read('ref/view.js.map'))
  assert.equal(actualMap.sourceRoot, 'https://src.example/')
  assert.equal(actualMap.sourceRoot, refMap.sourceRoot)
  assert.equal(p.run(process.execPath, ['dist/view.js']).stdout, p.run(process.execPath, ['ref/view.js']).stdout)

  // react-native preserves JSX syntax into a .js file matching tsgo.
  const rn = project(t, {
    'tsconfig.json': {compilerOptions: {jsx: 'react-native', module: 'esnext', rootDir: 'src', outDir: 'dist', strict: true, skipLibCheck: true},
      files: ['src/jsx.d.ts', 'src/view.tsx']},
    'src/jsx.d.ts': 'declare namespace JSX { interface IntrinsicElements { div: { id?: string; children?: any }; span: { children?: any } } }',
    'src/view.tsx': 'export const el = <div id="x"><span>1</span></div>;'
  })
  rn.run(tsb, ['-p', '.'])
  rn.run(tsc, ['-p', '.', '--outDir', 'ref'])
  assert.ok(rn.read('dist/view.js').includes('<div id="x">'))
  assert.ok(rn.read('ref/view.js').includes('<div id="x">'))
})

test('isolatedDeclarations and inaccessible public type diagnostics match tsgo', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions: {declaration: true, emitDeclarationOnly: true, isolatedDeclarations: true, strict: true, skipLibCheck: true},
      files: ['a.ts']},
    'a.ts': `export function ok(x: number): number { return x; }
export const okNum = 42;
export function badFn(x: number) { if (x > 0) return 1; return 2; }
export const badVar = 1 + 2;
export const badArr = [1, 2];
export class Box {
  m(x: number) { if (x > 0) return 1; return 2; }
  get g() { if (Math.random() > 0.5) return 1; return 2; }
  p = 1 + 2;
}
export default 1 + 2;`
  })
  const actual = p.run(tsb, ['-p', '.'], 2).stderr
  const expected = p.run(tsc, ['-p', '.', '--pretty', 'false'], 1).stdout
  assert.equal(actual, expected)
  for (const code of ['TS9007', 'TS9010', 'TS9017', 'TS9008', 'TS9009', 'TS9012', 'TS9037']) {
    assert.ok(actual.includes(code), 'tsb missing ' + code + ': ' + actual)
    assert.ok(expected.includes(code), 'tsc missing ' + code + ': ' + expected)
  }

  // isolatedDeclarations without declaration fails cleanly.
  p.write('tsconfig.json', {compilerOptions: {isolatedDeclarations: true, noEmit: true}, files: ['a.ts']})
  sameErrors(p, [], /TS5069/)
  assert.match(p.run(tsc, ['-p', '.', '--pretty', 'false'], 2).stdout, /TS5069/)

  // TS4023 on exported variable using unnameable external type.
  const q = project(t, {
    'tsconfig.json': {compilerOptions: {declaration: true, emitDeclarationOnly: true, strict: true, skipLibCheck: true},
      files: ['b.ts']},
    'other.ts': 'interface Hidden { k: number }\nexport function make(): Hidden { return { k: 1 }; }\n',
    'b.ts': 'import { make } from "./other.js";\nexport const leaked = make();\n'
  })
  assert.match(q.run(tsb, ['-p', '.'], 2).stderr, /b\.ts\(2,14\): error TS4023:.*'leaked'.*'Hidden'/)
  assert.match(q.run(tsc, ['-p', '.', '--pretty', 'false'], 1).stdout, /b\.ts\(2,14\): error TS4023:.*'leaked'.*'Hidden'/)
})

test('solution build continues independent siblings after errors, skips dependents, and supports --stopBuildOnErrors and stale clean', t => {
  const p = project(t, {
    'tsconfig.json': {files: [], references: [{path: './bad'}, {path: './dep'}, {path: './good'}]},
    'bad/tsconfig.json': {compilerOptions: {composite: true, rootDir: 'src', outDir: 'dist', strict: true, skipLibCheck: true, lib: ['es5']}, include: ['src/*.ts']},
    'bad/src/index.ts': 'export const bad: number = "oops";',
    'dep/tsconfig.json': {compilerOptions: {composite: true, rootDir: 'src', outDir: 'dist', strict: true, skipLibCheck: true, lib: ['es5']}, include: ['src/*.ts'], references: [{path: '../bad'}]},
    'dep/src/index.ts': 'import {bad} from "../../bad/src/index.js"; export const v = bad;',
    'good/tsconfig.json': {compilerOptions: {composite: true, rootDir: 'src', outDir: 'dist', strict: true, skipLibCheck: true, lib: ['es5']}, include: ['src/*.ts']},
    'good/src/index.ts': 'export const ok: number = 1;',
    'good/src/temp.ts': 'export const temp: number = 2;'
  })
  // By default, bad fails, dep (which depends on bad) is skipped, and independent sibling good still builds!
  p.run(tsb, ['-b', '.'], 2)
  assert.ok(!existsSync(join(p.cwd, 'dep/dist/index.js')))
  assert.ok(existsSync(join(p.cwd, 'good/dist/index.js')))
  assert.ok(existsSync(join(p.cwd, 'good/dist/temp.js')))

  // Removing good/src/temp.ts and running -b --clean removes even the deleted root's verified stale output.
  rmSync(join(p.cwd, 'good/src/temp.ts'))
  p.run(tsb, ['-b', '--clean', 'good'])
  assert.ok(!existsSync(join(p.cwd, 'good/dist/index.js')))
  assert.ok(!existsSync(join(p.cwd, 'good/dist/temp.js')))

  // --stopBuildOnErrors halts at the first failing project without building good.
  p.run(tsb, ['-b', '--stopBuildOnErrors', '.'], 2)
  assert.ok(!existsSync(join(p.cwd, 'good/dist/index.js')))
})

test('strict checker flags, comment directives, using declarations, and stage 3 decorators work via tsconfig and CLI', t => {
  const p = project(t, {
    'tsconfig.json': {
      compilerOptions: {
        noEmit: true,
        strict: true,
        lib: ['es5'],
        skipLibCheck: true,
        noUncheckedIndexedAccess: true,
        noImplicitReturns: true,
        noFallthroughCasesInSwitch: true,
        noUnusedLocals: true,
        noUnusedParameters: true,
        noImplicitOverride: true,
        noPropertyAccessFromIndexSignature: true,
        noUncheckedSideEffectImports: true,
        allowUnusedLabels: false
      },
      files: ['app.ts']
    },
    'app.ts': [
      "import './missing-side-effect.js';",
      '// @ts-ignore',
      'const ignored: number = "ok";',
      '// @ts-expect-error',
      'const expected: number = "ok";',
      '// @ts-expect-error',
      'export const unusedExpect: number = 1;',
      'declare const nums: number[];',
      'export const first: number = nums[0];',
      'export function maybe(ok: boolean) { if (ok) return 1; }',
      'export function sw(x: number) { switch (x) { case 1: x = 2; case 2: break; } }',
      'export function lbl() { dead: { return 1; } }',
      'export function params(used: number, unused: string) { const deadLocal = 1; return used; }',
      'class Base { go() {} }',
      'export class Sub extends Base { go() {} }',
      'interface Dict { [k: string]: number }',
      'declare const dict: Dict;',
      'export const fromIdx = dict.dynamicProp;',
      'const notADec = 42;',
      '@notADec export class Decorated {}'
    ].join('\n')
  })
  const out = p.run(tsb, ['-p', '.'], 2).stderr
  for (const code of ['TS2882', 'TS2578', 'TS2322', 'TS7030', 'TS7029', 'TS7028', 'TS6133', 'TS4114', 'TS4111', 'TS1238']) {
    assert.ok(out.includes(code), 'missing ' + code + ' in:\n' + out)
  }
  assert.ok(!out.includes('app.ts(3,'), '@ts-ignore failed to suppress line 3:\n' + out)
  assert.ok(!out.includes('app.ts(5,'), '@ts-expect-error failed to suppress line 5:\n' + out)
})

test('Milestone 5 tsconfig options: verbatimModuleSyntax, erasableSyntaxOnly, isolatedModules, rewriteRelativeImportExtensions, crlf, exports/imports, arbitraryExtensions, symlinks, TS7 deprecations', t => {
  // 1. verbatimModuleSyntax (TS1484) + isolatedModules (TS1205, TS1208) + erasableSyntaxOnly (TS1294)
  const p = project(t, {
    'tsconfig.json': {
      compilerOptions: {
        noEmit: true, strict: true, lib: ['es5'], skipLibCheck: true,
        verbatimModuleSyntax: true, erasableSyntaxOnly: true, isolatedModules: true
      },
      files: ['types.ts', 'app.ts', 'script.ts']
    },
    'types.ts': 'export interface Item { id: number }\nexport const val = 1;\n',
    'app.ts': [
      'import { Item, val } from "./types.js";',
      'export { Item };',
      'export enum Kind { A = 1 }',
      'export class Box { constructor(public x: number) {} }',
      'export const v = val;'
    ].join('\n'),
    'script.ts': 'const globalOnly = 1;\n'
  })
  const err = p.run(tsb, ['-p', '.'], 2).stderr
  for (const code of ['TS1484', 'TS1205', 'TS1294', 'TS1208']) {
    assert.ok(err.includes(code), 'missing ' + code + ' in:\n' + err)
  }

  // 2. rewriteRelativeImportExtensions + newLine: crlf + alwaysStrict: false
  const rw = project(t, {
    'package.json': { type: 'module' },
    'tsconfig.json': {
      compilerOptions: {
        module: 'esnext', target: 'esnext', rootDir: 'src', outDir: 'dist',
        strict: true, skipLibCheck: true, alwaysStrict: false, newLine: 'crlf',
        rewriteRelativeImportExtensions: true
      },
      files: ['src/index.ts']
    },
    'src/dep.ts': 'export const answer = 42;\n',
    'src/index.ts': 'import { answer } from "./dep.ts";\nconsole.log(answer);\n'
  })
  rw.run(tsb, ['-p', '.'])
  const emitted = rw.read('dist/index.js')
  assert.ok(emitted.includes('"./dep.js"'), 'expected rewritten .js extension in:\n' + emitted)
  assert.ok(emitted.includes('\r\n'), 'expected CRLF newlines')
  assert.equal(rw.run(process.execPath, ['dist/index.js']).stdout, '42\n')

  // 3. exports null blocking, #imports -> bare package, allowArbitraryExtensions, resolvePackageJsonExports: false
  const res = project(t, {
    'package.json': {
      type: 'module',
      imports: { '#dep': 'bare-lib' }
    },
    'node_modules/bare-lib/package.json': {
      name: 'bare-lib',
      exports: {
        '.': { types: './index.d.ts', default: './index.js' },
        './secret': null
      }
    },
    'node_modules/bare-lib/index.d.ts': 'export declare const ok: number;\n',
    'node_modules/bare-lib/secret.d.ts': 'export declare const hidden: number;\n',
    'tsconfig.json': {
      compilerOptions: {
        noEmit: true, strict: true, lib: ['es5'], skipLibCheck: true,
        module: 'nodenext', moduleResolution: 'nodenext',
        allowArbitraryExtensions: true
      },
      files: ['app.ts']
    },
    'style.d.css.ts': 'export declare const cls: string;\n',
    'app.ts': [
      'import { ok } from "#dep";',
      'import { cls } from "./style.css";',
      'export const out: string = cls + ok;'
    ].join('\n')
  })
  res.run(tsb, ['-p', '.'])
  res.write('app.ts', 'import { hidden } from "bare-lib/secret.js";\nexport const h = hidden;\n')
  assert.match(res.run(tsb, ['-p', '.'], 2).stderr, /TS2307/)
  // Turning off resolvePackageJsonExports lets bare-lib/secret.js resolve directly.
  res.run(tsb, ['-p', '.', '--resolvePackageJsonExports=false'])

  // 4. Symlinked pnpm-style workspace package resolution
  const ws = project(t, {
    'packages/shared/package.json': { name: '@ws/shared', types: './index.d.ts' },
    'packages/shared/index.d.ts': 'export declare function greet(): string;\n',
    'app/tsconfig.json': {
      compilerOptions: { noEmit: true, strict: true, lib: ['es5'], skipLibCheck: true },
      files: ['index.ts']
    },
    'app/index.ts': 'import { greet } from "@ws/shared";\nexport const msg: string = greet();\n'
  })
  const nmScope = join(ws.cwd, 'app/node_modules/@ws')
  mkdirSync(nmScope, { recursive: true })
  symlinkSync(join(ws.cwd, 'packages/shared'), join(nmScope, 'shared'), 'dir')
  ws.run(tsb, ['-p', 'app'])
  ws.run(tsb, ['-p', 'app', '--preserveSymlinks'])

  // 5. TypeScript 7.0 removed option diagnostics
  const dep = project(t, {
    'tsconfig.json': { compilerOptions: { baseUrl: '.', noEmit: true }, files: ['a.ts'] },
    'a.ts': 'export const x = 1;\n'
  })
  sameErrors(dep, [], /TS5102: Option 'baseUrl'/)
  dep.write('tsconfig.json', { compilerOptions: { outFile: 'bundle.js', noEmit: true }, files: ['a.ts'] })
  sameErrors(dep, [], /TS5102: Option 'outFile'/)
  dep.write('tsconfig.json', { compilerOptions: { moduleResolution: 'classic', noEmit: true }, files: ['a.ts'] })
  assert.match(dep.run(tsb, ['-p', '.'], 1).stderr, /classic.*removed in TypeScript 7\.0/)
})

test('downlevel emit (es2020, assignment fields, private WeakMap, static blocks, using, decorators, CJS interop, JSX pragmas)', t => {
  // 1. Target ES2020 downlevel: assignment fields, private fields/methods, static blocks, auto-accessors, using/await using
  const dl = project(t, {
    'package.json': { type: 'module' },
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2020', module: 'esnext', moduleResolution: 'bundler',
        strict: true, lib: ['es2020', 'esnext.disposable', 'dom'], skipLibCheck: true,
        rootDir: 'src', outDir: 'dist', sourceMap: true
      },
      files: ['src/app.ts']
    },
    'src/app.ts': [
      'class Base { baseVal = 1; }',
      'class Sub extends Base {',
      '  static count = 0;',
      '  static { Sub.count = 5; }',
      '  #hidden: number = 10;',
      '  accessor tag: string = "init";',
      '  derivedVal = this.baseVal + 41;',
      '  #double(n: number) { return this.#hidden + n; }',
      '  compute() { return this.#double(Sub.count); }',
      '}',
      'const s = new Sub();',
      's.tag = "updated";',
      'const disposed: string[] = [];',
      'function makeRes(name: string) {',
      '  return { [Symbol.dispose]() { disposed.push(name); } };',
      '}',
      'function useSync() {',
      '  using r1 = makeRes("first");',
      '  using r2 = makeRes("second");',
      '  return !!r1 && !!r2;',
      '}',
      'useSync();',
      'console.log(JSON.stringify({ derivedVal: s.derivedVal, compute: s.compute(), tag: s.tag, disposed }));'
    ].join('\n')
  })
  dl.run(tsb, ['-p', '.'])
  const dlOut = JSON.parse(dl.run(process.execPath, ['dist/app.js']).stdout.trim())
  assert.deepEqual(dlOut, { derivedVal: 42, compute: 15, tag: 'updated', disposed: ['second', 'first'] })

  // 2. Experimental decorators + emitDecoratorMetadata + importHelpers + Stage 3 decorators
  const dec = project(t, {
    'package.json': { type: 'module' },
    'node_modules/tslib/package.json': { name: 'tslib', type: 'module', main: 'index.js' },
    'node_modules/tslib/index.js': [
      'export function __decorate(decorators, target, key, desc) {',
      '  let c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;',
      '  for (let i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;',
      '  return c > 3 && r && Object.defineProperty(target, key, r), r;',
      '}',
      'export function __metadata(k, v) { return function(t, p) { globalThis.__meta.push([k, p || t.name, Array.isArray(v) ? v.map(x => x.name) : v.name]); }; }'
    ].join('\n'),
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        strict: false, lib: ['es2022', 'dom'], skipLibCheck: true,
        experimentalDecorators: true, emitDecoratorMetadata: true, importHelpers: true,
        rootDir: 'src', outDir: 'dist'
      },
      files: ['src/dec.ts']
    },
    'src/dec.ts': [
      '(globalThis as any).__meta = [];',
      'function mark(ctor: any) { ctor.marked = true; }',
      'function prop(_t: any, _k: string) {}',
      '@mark class Service { @prop title: string = "a"; constructor(count: number) {} }',
      'console.log(JSON.stringify({ marked: (Service as any).marked, meta: (globalThis as any).__meta }));'
    ].join('\n')
  })
  dec.run(tsb, ['-p', '.'])
  assert.match(dec.read('dist/dec.js'), /from "tslib"/)
  const decOut = JSON.parse(dec.run(process.execPath, ['dist/dec.js']).stdout.trim())
  assert.equal(decOut.marked, true)
  assert.ok(decOut.meta.some(m => m[0] === 'design:type' && m[1] === 'title' && m[2] === 'String'))
  assert.ok(decOut.meta.some(m => m[0] === 'design:paramtypes' && m[1] === 'Service' && m[2][0] === 'Number'))

  // 3. CommonJS esModuleInterop, destructured exports, anonymous default export, circular live bindings, dynamic import preservation
  const cjs = project(t, {
    'package.json': { type: 'commonjs' },
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'commonjs', moduleResolution: 'node',
        esModuleInterop: true, strict: true, lib: ['es2022', 'dom'], skipLibCheck: true,
        rootDir: 'src', outDir: 'dist'
      },
      include: ['src/**/*.ts']
    },
    'src/raw.ts': 'export = { a: 3, b: 4 };\n',
    'src/anon.ts': 'export default function() { return 10; }\n',
    'src/cycA.ts': 'import { bVal } from "./cycB"; export let aVal = 1; export function bump() { aVal = 7; return bVal(); }\n',
    'src/cycB.ts': 'import { aVal } from "./cycA"; export function bVal() { return aVal * 2; }\n',
    'src/main.ts': [
      'import raw from "./raw";',
      'import anon from "./anon";',
      'import { bump } from "./cycA";',
      'export const { a, b: renamed } = raw;',
      'export const [first] = [a + renamed];',
      'console.log(JSON.stringify({ first, anon: anon(), cyc: bump() }));'
    ].join('\n')
  })
  cjs.run(tsb, ['-p', '.'])
  assert.match(cjs.read('dist/main.js'), /__importDefault/)
  const cjsOut = JSON.parse(cjs.run(process.execPath, ['dist/main.js']).stdout.trim())
  assert.deepEqual(cjsOut, { first: 7, anon: 10, cyc: 14 })

  // 4. JSX per-file pragmas and complex expression keys
  const jsxProj = project(t, {
    'package.json': { type: 'module' },
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        jsx: 'react', strict: true, lib: ['es2022', 'dom'], skipLibCheck: true,
        rootDir: 'src', outDir: 'dist'
      },
      files: ['src/view.tsx']
    },
    'src/view.tsx': [
      '/** @jsx h */',
      '/** @jsxFrag Frag */',
      'declare namespace JSX { interface IntrinsicElements { span: any; } }',
      'const Frag = "FRAG";',
      'function h(tag: any, props: any, ...children: any[]) { return { tag, props, children }; }',
      'const items = [{ id: 1 }, { id: 2 }];',
      'const out = <>{items.map(it => <span key={it.id * 10}>{it.id}</span>)}</>;',
      'console.log(JSON.stringify(out));'
    ].join('\n')
  })
  jsxProj.run(tsb, ['-p', '.'])
  const jsxOut = JSON.parse(jsxProj.run(process.execPath, ['dist/view.js']).stdout.trim())
  assert.equal(jsxOut.tag, 'FRAG')
  assert.equal(jsxOut.children[0][1].props.key, 20)
})

test('Milestone 7: declaration maps, CJS JS declarations, JSDoc @implements/@this/@augments, and full JSX namespace checking', t => {
  // 1. Declarations: anonymous default fn, string/accessor class members, declarationMap, and TS4029/TS4058
  const decl = project(t, {
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        strict: true, lib: ['es2022'], skipLibCheck: true,
        declaration: true, declarationMap: true, emitDeclarationOnly: true,
        rootDir: 'src', outDir: 'dist'
      },
      include: ['src/**/*.ts']
    },
    'src/anon.ts': 'export default function(x: number) { return x + 1; }\n',
    'src/widget.ts': [
      'export class Widget {',
      '  "data-id": string = "w1";',
      '  accessor count: number = 0;',
      '  [key: string]: any;',
      '  constructor(public readonly name: string) {}',
      '  greet(prefix: string) { return prefix + this.name; }',
      '}'
    ].join('\n')
  })
  decl.run(tsb, ['-p', '.'])
  assert.match(decl.read('dist/anon.d.ts'), /export default function \(x: number\): number;/)
  const wDts = decl.read('dist/widget.d.ts')
  assert.match(wDts, /"data-id": string;/)
  assert.match(wDts, /accessor count: number;/)
  const wMap = JSON.parse(decl.read('dist/widget.d.ts.map'))
  assert.ok(wMap.mappings.length > 10)

  // Public class property unnameable external type -> TS4029
  const leak = project(t, {
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        strict: true, lib: ['es2022'], skipLibCheck: true,
        declaration: true, emitDeclarationOnly: true, outDir: 'dist'
      },
      files: ['a.ts', 'b.ts']
    },
    'a.ts': 'interface Secret { token: string; } export function make(): Secret { return { token: "x" }; }\n',
    'b.ts': 'import { make } from "./a"; export class Holder { prop = make(); }\n'
  })
  assert.match(leak.run(tsb, ['-p', '.'], 2).stderr, /TS4029/)

  // 2. Mixed JS/TS with JSDoc @implements, @this, @augments, and CommonJS exports.x declaration generation
  const jsProj = project(t, {
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'commonjs', moduleResolution: 'node',
        allowJs: true, checkJs: true, declaration: true, strict: true,
        lib: ['es2022'], skipLibCheck: true, rootDir: 'src', outDir: 'dist'
      },
      files: ['src/math.js', 'src/model.js']
    },
    'src/math.js': [
      '/** @param {number} a @param {number} b @returns {number} */',
      'exports.add = function(a, b) { return a + b; };',
      'exports.VERSION = 3;'
    ].join('\n'),
    'src/model.js': [
      '/** @typedef {{ label: string }} Labeled */',
      '/** @implements {Labeled} */',
      'export class Tag { label = "ok"; }',
      '/** @this {{ value: number }} @returns {number} */',
      'export function readValue() { return this.value; }'
    ].join('\n')
  })
  jsProj.run(tsb, ['-p', '.'])
  const mathDts = jsProj.read('dist/math.d.ts')
  assert.match(mathDts, /export declare const add:/)
  assert.match(mathDts, /export declare const VERSION: number;/)

  // 3. JSX namespace checking: custom ElementAttributesProperty, ElementChildrenAttribute, IntrinsicAttributes, generic class component, multiple children
  const jsxCheck = project(t, {
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        jsx: 'preserve', strict: true, lib: ['es2022'], skipLibCheck: true, noEmit: true
      },
      files: ['app.tsx']
    },
    'app.tsx': [
      'declare namespace JSX {',
      '  interface Element { __brand: true; }',
      '  interface ElementClass { render(): Element; }',
      '  interface ElementAttributesProperty { attrs: {}; }',
      '  interface ElementChildrenAttribute { kids: {}; }',
      '  interface IntrinsicAttributes { key?: string; }',
      '  interface IntrinsicClassAttributes<T> { ref?: (inst: T) => void; }',
      '  interface IntrinsicElements { box: { kids?: number[] }; }',
      '}',
      'declare class GenericComp<T> {',
      '  attrs: { value: T };',
      '  render(): JSX.Element;',
      '}',
      'const ok1 = <GenericComp<number> key="k1" ref={(x) => {}} value={42} />;',
      'const ok2 = <box>{1}{2}</box>;',
      'const bad1 = <GenericComp<number> value="nope" />;',
      'const bad2 = <box>{"wrong"}{2}</box>;'
    ].join('\n')
  })
  const jsxErr = jsxCheck.run(tsb, ['-p', '.'], 2).stderr
  assert.match(jsxErr, /app\.tsx\(16,35\): error TS2322/)
  assert.match(jsxErr, /app\.tsx\(17,19\): error TS2322/)
  assert.ok(!jsxErr.includes('app.tsx(14,'))
  assert.ok(!jsxErr.includes('app.tsx(15,'))
})

test('await using disposes resources like tsc on targets without it', t => {
  const p = project(t, {
    'src/a.ts': `export {};\n const make = (name: string) => ({ name, [Symbol.dispose]() { console.log("sync", name) },
      async [Symbol.asyncDispose]() { console.log("start", name); await 0; console.log("end", name) } });
    async function f() { await using a = make("a"), b = make("b"); using c = make("c"); console.log("body", a.name); return c.name }
    async function g() { for (const i of [1, 2]) { await using /* note */ d = make("d" + i); if (i === 1) continue; console.log("loop", d.name) } }
    async function h() { try { await using e = make("e"); throw new Error("thrown") } catch (error) { console.log(String(error)) } }
    class K { async m() { await using k = make("k"); console.log(k.name) } }
    const arrow = async () => { await using r = make("r"); console.log(r.name) };
    async function* gen() { await using y = make("y"); yield y.name }
    console.log(await f()); await g(); await h(); await new K().m(); await arrow();
    for await (const name of gen()) console.log(name);
    await using top = make("top");
    console.log("done");\n`,
    'package.json': { type: 'module' }
  })
  for (const target of ['es2020', 'es2022']) {
    const outputs = [tsc, tsb].map(binary => {
      const out = `${binary === tsc ? 'tsc' : 'tsb'}-${target}`
      p.write(`${out}.json`, { compilerOptions: { target, module: 'esnext', moduleResolution: 'bundler', strict: true,
        lib: ['esnext', 'dom'], types: [], skipLibCheck: true, rootDir: 'src', outDir: out }, include: ['src'] })
      p.run(binary, ['-p', `${out}.json`])
      return p.run(process.execPath, [`${out}/a.js`]).stdout
    })
    assert.equal(outputs[1], outputs[0], target)
  }
})

test('Milestone 8: drop-in CLI ergonomics (--help, --init, @rsp, boolean flags, --pretty, --explainFiles, --listEmittedFiles, --generateTrace)', t => {
  const p = project(t, {})
  const help = p.run(tsb, ['--help'], 0)
  assert.match(help.stdout, /Usage:/)
  assert.match(help.stdout, /--generateTrace/)
  assert.match(p.run(tsb, ['-h'], 0).stdout, /--explainFiles/)
  assert.match(p.run(tsb, ['-v'], 0).stdout, /tsb /)

  // --init creates tsconfig.json and refuses to overwrite an existing one.
  const initOk = p.run(tsb, ['--init'], 0)
  assert.match(initOk.stdout, /Created a new tsconfig\.json/)
  assert.ok(existsSync(join(p.cwd, 'tsconfig.json')))
  assert.match(p.run(tsb, ['--init'], 1).stderr, /TS5054/)

  // Full CLI flags on a multi-file project.
  const proj = project(t, {
    'tsconfig.json': {
      compilerOptions: {
        target: 'es2022', module: 'esnext', moduleResolution: 'bundler',
        strict: true, lib: ['es2022'], skipLibCheck: true, rootDir: '.', outDir: 'dist', declaration: true
      },
      include: ['src/*.ts']
    },
    'src/dep.ts': 'export const value: number = 7;\n',
    'src/main.ts': 'import { value } from "./dep.js";\nexport const doubled = value * 2;\n',
    'args.rsp': '# response file\n-p .\n--explainFiles\n--listEmittedFiles\n--diagnostics\n--generateTrace trace-out\n'
  })
  const rspRes = proj.run(tsb, ['@args.rsp'], 0)
  assert.match(rspRes.stdout, /src\/main\.ts\n  Root file specified for compilation/)
  assert.match(rspRes.stdout, /TSFILE: dist\/src\/main\.js/)
  assert.match(rspRes.stdout, /TSFILE: dist\/src\/main\.d\.ts/)
  assert.match(rspRes.stdout, /Files:/)
  const traceJson = JSON.parse(proj.read('trace-out/trace.json'))
  assert.ok(Array.isArray(traceJson) && traceJson.some(e => e.name === 'checkProgram'))
  assert.ok(existsSync(join(proj.cwd, 'trace-out/types.json')))

  // Circular response file fails cleanly.
  proj.write('a.rsp', '@b.rsp\n')
  proj.write('b.rsp', '@a.rsp\n')
  assert.match(proj.run(tsb, ['@a.rsp'], 1).stderr, /Circular response file/)

  // Space-separated boolean flags and --pretty colorized excerpts with squiggles.
  const bad = project(t, {
    'tsconfig.json': {
      compilerOptions: { strict: true, lib: ['es5'], skipLibCheck: true, noEmit: true },
      files: ['bad.ts']
    },
    'bad.ts': 'function f(x) { return x; }\nconst n: number = "oops";\n'
  })
  // --noImplicitAny false silences TS7006, leaving only TS2322.
  const plainErr = bad.run(tsb, ['-p', '.', '--noImplicitAny', 'false', '--pretty', 'false'], 2).stderr
  assert.ok(!plainErr.includes('TS7006'))
  assert.match(plainErr, /bad\.ts\(2,7\): error TS2322/)
  assert.ok(!plainErr.includes('\u001b['))

  const prettyErr = bad.run(tsb, ['-p', '.', '--noImplicitAny', 'false', '--pretty', 'true'], 2).stderr
  assert.ok(prettyErr.includes('\u001b[91merror\u001b[0m'))
  assert.ok(prettyErr.includes('const n: number = "oops";'))
  assert.ok(prettyErr.includes('~'))
  assert.match(prettyErr, /Found 1 error in 1 file\./)
})

// Run each module from both compilers, for every target and module format.
function assertSameRun(p, cases, options) {
  for (const [name, text] of Object.entries(cases)) p.write(`src/${name}.${options.jsx ? 'tsx' : 'ts'}`, `${text}\nexport {};\n`)
  p.write('run.mjs', 'for (const n of process.argv.slice(2)) { console.log(n); await import(n) }\n')
  for (const module of ['esnext', 'commonjs']) {
    for (const target of ['es2015', 'es2020', 'es2022']) {
      const outputs = [tsc, tsb].map(binary => {
        const out = `${binary === tsc ? 'tsc' : 'tsb'}-${module}-${target}`
        p.write(`${out}.json`, {
          compilerOptions: { target, module, moduleResolution: 'bundler', strict: true, lib: ['es2022', 'dom'], types: [],
            skipLibCheck: true, rootDir: 'src', outDir: out, ...options },
          include: ['src']
        })
        p.run(binary, ['-p', `${out}.json`])
        p.write(`${out}/package.json`, { type: module === 'esnext' ? 'module' : 'commonjs' })
        return p.run(process.execPath, ['run.mjs', ...Object.keys(cases).map(name => `./${out}/${name}.js`)])
          .stdout.replaceAll(out, '')
      })
      assert.equal(outputs[1], outputs[0], `${module} ${target}`)
    }
  }
}

test('moved class members keep exactly the imports they use', t => {
  // Each file reads its import only from text that downleveling moves.
  const cases = {
    instance: 'import * as N from "./ns.js"; class P { x = N.C.z }\nconsole.log(new P().x);',
    computed: 'import { key } from "./ns.js"; class P { [key] = 1; static [key] = 2 }\nconsole.log(JSON.stringify(new P()), P[key]);',
    static: 'import { C } from "./ns.js"; class P { static y = C.z }\nconsole.log(P.y);',
    renamed: 'import { C as D } from "./ns.js"; class P { y = { D }.D.z; z = D["z"] }\nconsole.log(new P().y, new P().z);',
    private: 'import { C } from "./ns.js"; class P { #x = C.z; get() { return this.#x } }\nconsole.log(new P().get());',
    privateStatic: 'import { C } from "./ns.js"; class P { static #x = C.z; static get() { return P.#x } }\nconsole.log(P.get());',
    privateAssign: 'import { C } from "./ns.js"; class P { #x = 0; get() { this.#x = C.z; return this.#x } }\nconsole.log(new P().get());',
    privateMethod: 'import { C } from "./ns.js"; class P { #x = 1; #m(n: number = C.z) { const s: number = C.z + n; return s + this.#x } get() { return this.#m() } }\nconsole.log(new P().get());',
    privateArgument: 'import { C } from "./ns.js"; class P { #m(n: number) { return n } get() { return this.#m(C.z as number) } }\nconsole.log(new P().get());',
    block: 'import { C } from "./ns.js"; class P { static y: number; static { P.y = C.z } }\nconsole.log(P.y);',
    accessor: 'import { C, key } from "./ns.js"; class P { accessor x = C.z; static accessor y = C.z; accessor [key] = 1 }\nconsole.log(new P().x, P.y, new P()[key]);',
    expression: 'import { C } from "./ns.js"; const P = class { x = C.z };\nconsole.log(new P().x);',
    call: 'import { f } from "./ns.js"; class P { x = f() }\nconsole.log(new P().x);',
    namespace: 'import { C } from "./ns.js"; namespace O { export let q = 2; export namespace I { export class P { static y = C.z + q; x = { q } } } }\nconsole.log(O.I.P.y, new O.I.P().x.q);',
    constEnum: 'const enum E { A = 5 } class P { static y = E.A; x = E["A"] }\nconsole.log(P.y, new P().x);',
    typeNamedKey: 'import { T } from "./ns.js"; class P { static y = { T: 1 }.T; z: T = 2 }\nconsole.log(P.y, new P().z);',
    typeNamedParameter: 'import { T } from "./ns.js"; class P { static y = ((T: number) => T + 1)(1); z: T = 2 }\nconsole.log(P.y, new P().z);',
    typeNamedLocal: 'import { T } from "./ns.js"; class P { static y = (() => { const T = 3; return T })(); z: T = 2 }\nconsole.log(P.y, new P().z);'
  }
  const p = project(t, {
    'src/ns.ts': 'export class C { static z = 7 }\nexport type T = number;\nexport const key: unique symbol = Symbol.for("key");\nexport function f(this: unknown) { return this === undefined }\n'
  })
  assertSameRun(p, cases, { useDefineForClassFields: false })
})

test('statements in moved text end before a replaced name', t => {
  // A replacement starts with a parenthesis, so without a semicolon the line before would call `cb`.
  const head = 'import { C, dec, h } from "./ns.js"\nconst cb: any = () => { throw new Error("joined") }\n'
  const cases = {
    staticBlock: '@dec(C) class P { static {\n const g = cb\n C.f()\n} }\nvoid P',
    plainStaticBlock: 'class P { static {\n const g = cb\n C.f()\n} }\nvoid P',
    decoratorArgument: '@dec(() => {\n const g = cb\n C.f()\n}) class P {}\nvoid P',
    memberDecorator: 'class P { @dec(() => {\n const g = cb\n C.f()\n}) m() {} }\nvoid P',
    field: 'class P { a = () => {\n let g = cb\n g = cb\n C.f()\n return g\n } }\nnew P().a()',
    staticField: 'class P { static a = () => {\n const g = cb\n C.f()\n return g\n } }\nP.a()',
    jsxTag: 'class P { a = () => {\n const g = cb\n C.f()\n return <C>{() => {\n const g = cb\n C.f()\n return g\n }}</C>\n } }\nnew P().a()',
    privateMethod: 'class P { #m() {\n const g = cb\n C.f()\n return g\n } n() { this.#m() } }\nnew P().n()',
    privateArgument: 'class P { #m(f: () => void) { f() } n() { this.#m(() => {\n const g = cb\n C.f()\n }) } }\nnew P().n()',
    privateAssignment: 'class P { #n: any = 1; n() {\n this.#n = cb\n C.f()\n this.#n\n C.f()\n this.#n = cb\n } }\nnew P().n()',
    privateCall: 'class P { #m() { return cb } n() {\n this.#m()\n C.f()\n } }\nnew P().n()',
    nestedClass: 'class P { a = () => class {\n b = cb;\n c = () => {\n const g = cb\n C.f()\n }\n } }\nnew (new P().a())().c()',
    cast: 'class P { a = () => {\n const g = cb as unknown\n C.f()\n return g!\n } }\nnew P().a()',
    branches: 'class P { a = (n: number) => {\n if (n) cb\n else cb\n C.f()\n for (;;) { if (n) break\n C.f()\n n++ }\n do cb; while (!n)\n C.f()\n } }\nnew P().a(0)',
    constEnum: 'const enum E { A = 5 }\nclass P { a = () => {\n const n = 1\n E.A.toFixed()\n return n\n } }\nconsole.log(new P().a())',
    constEnumBlock: 'const enum E { A = 5 }\nclass P { static {\n const g = cb\n E.A.toFixed()\n} }\nvoid P'
  }
  for (const name in cases) cases[name] = head + cases[name]
  const p = project(t, {
    'src/ns.ts': 'export class C { constructor(props?: any) {} static f() { console.log("f") } }\nexport function dec(arg: any): any { if (!arg.f) arg(); return () => {} }\nexport function h(...args: any[]): any { args[2]?.() }\n',
    'src/jsx.d.ts': 'declare namespace JSX { interface ElementClass {} interface ElementChildrenAttribute { children: {} } interface IntrinsicElements { [name: string]: any } }\n'
  })
  assertSameRun(p, cases, { useDefineForClassFields: false, experimentalDecorators: true, preserveConstEnums: true, jsx: 'react', jsxFactory: 'h' })
})

test('decorator metadata names only types that exist at runtime', t => {
  const head = 'import { d } from "./lib.js";\n'
  const cases = {
    imported: 'import { Req, Klass, Abstract, Alias, Text, Both, Choice } from "./types.js"; class P { @d m(r: Req, k: Klass): Abstract { return k } @d n(a: Alias, t: Text, b: Both, c: Choice) {} }',
    qualified: 'import * as N from "./types.js"; class P { @d m(a: N.Klass, b: N.Req, c: N.Space.Inner, e: N.Space.Shape, f: N.Choice.A) {} }',
    typeOnly: 'import type { Klass as K, Req, Choice } from "./types.js"; import { type Klass } from "./types.js"; import type * as N from "./types.js"; class P { @d m(a: K, b: Req, c: Choice, e: Klass, f: N.Klass, g: N.Req) {} }',
    reexported: 'import { Renamed, Star, Hidden } from "./barrel.js"; class P { @d m(a: Renamed, b: Star.Klass, c: Star.Req, e: Hidden) {} }',
    defaulted: 'import Def from "./types.js"; @d class P { constructor(public a: Def, ...rest: Def[]) {} }',
    parameters: 'import { Klass } from "./types.js"; class P<T, S extends string, K extends Klass> { @d m(a: T, b: S, c: K, ...rest: Klass[]) {} @d async n() {} @d async *v() {} @d *w() {} @d o(this: P<T, S, K>, x = 1): asserts x {} }',
    combined: 'import { Klass, Req } from "./types.js"; class P { @d m(a: Klass | null, b: Klass | Req, c: string | "x", e: Klass | Klass, f: number | string, g: undefined | null) {} }',
    library: 'class P<T> { @d m(a: Date, b: Request, c: Promise<string>, e: Map<string, Date>, f: ReadonlyArray<string>, g: Partial<Date>, h: PropertyKey, i: Iterable<string>, j: Intl.NumberFormat, k: Function, l: PromiseLike<T>) {} }',
    keywords: 'class P { @d m(a: "a", b: -1, c: true, e: null, f: 1n, g: `a${string}`, h: object, i: never, j: symbol, k: () => void, l: readonly string[], m: [string], n: { a: 1 }, o: any) {} }',
    local: 'interface Shape { a: 1 } class Before { a = 1 } namespace O { export class In { a = 1 } export interface II { a: 1 } class Q { @d m(a: In, b: II, c: Before) {} } void Q } class P { @d m(a: Shape, b: Before, c: O.In, e: O.II, f: P) {} }'
  }
  for (const name in cases) cases[name] = head + cases[name]
  const p = project(t, {
    'src/lib.ts': `const show = (v: any): string => Array.isArray(v) ? "[" + v.map(show) + "]" : typeof v === "function" ? v.name : String(v);
      (Reflect as any).metadata = (key: string, value: any) => (_: any, name: any) => { console.log(key, String(name), show(value)) };
      export function d(...args: any[]): any {}\n`,
    'src/types.ts': `export interface Req { url: string }
      export class Klass { a = 1 }
      export abstract class Abstract { a = 1 }
      export type Alias = Klass;
      export type Text = "a" | "b";
      export interface Both { x: 1 }
      export const Both = class { x = 1 as const };
      export enum Choice { A, B }
      export namespace Space { export class Inner { a = 1 } export interface Shape { a: 1 } }
      export default class Def { b = 1 }\n`,
    'src/barrel.ts': 'export { Klass as Renamed } from "./types.js"; export * as Star from "./types.js"; export type { Klass as Hidden } from "./types.js";\n'
  })
  const options = { experimentalDecorators: true, emitDecoratorMetadata: true }
  assertSameRun(p, cases, options)
  p.write('src/interface.ts', 'import { d } from "./lib.js"; import { Req } from "./types.js"; export class P { @d m(r: Req) {} }\n')
  p.run(tsb, ['-p', 'tsb-esnext-es2022.json'])
  assert.doesNotMatch(p.read('tsb-esnext-es2022/interface.js'), /types\.js/)
})

test('import assignments used only by metadata or preserved JSX stay in the output', t => {
  const uses = {
    qualified: 'import x = require("./express"); class P { @d m(a: x.Request) {} }',
    qualifiedEnum: 'import x = require("./express"); class P { @d m(a: x.E) {} }',
    qualifiedMember: 'import x = require("./express"); class P { @d m(a: x.E.A) {} }',
    qualifiedAlias: 'import x = require("./express"); class P { @d m(a: x.Text) {} }',
    returned: 'import x = require("./express"); class P { @d m(): x.Request { return null! } }',
    nullable: 'import x = require("./express"); class P { @d m(a: x.Request | null) {} }',
    twice: 'import x = require("./express"); class P { @d m(a: x.Request | x.Request) {} }',
    list: 'import x = require("./express"); class P { @d m(a: x.Request[], b: () => x.Request) {} }',
    rest: 'import x = require("./express"); class P { @d m(...a: x.Request[]) {} }',
    ctor: 'import x = require("./express"); @d class P { constructor(a: x.Request) {} }',
    undecorated: 'import x = require("./express"); class P { @d m(a: string) {} n(a: x.Request) {} }',
    chain: 'import x = require("./express"); import Q = x.Sub; class P { @d m(a: Q.I) {} }',
    chainTypes: 'import x = require("./express"); import Q = x.Types; class P { @d m(a: Q.I) {} }',
    chainName: 'import x = require("./express"); import Q = x.Request; class P { @d m(a: Q) {} }',
    star: 'import * as x from "./merged"; class P { @d m(a: x.I) {} }',
    typeStar: 'import type * as x from "./merged"; class P { @d m(a: x.I) {} }',
    named: 'import { E } from "./merged"; class P { @d m(a: E) {} }',
    namedMember: 'import { E } from "./merged"; class P { @d m(a: E.A) {} }',
    namedConst: 'import { CE } from "./merged"; class P { @d m(a: CE) {} }',
    namedConstMember: 'import { CE } from "./merged"; class P { @d m(a: CE.A) {} }',
    namedType: 'import { I } from "./merged"; class P { @d m(a: I) {} }',
    namedMerged: 'import { Merged } from "./merged"; class P { @d m(a: Merged) {} }',
    defaulted: 'import x from "./express"; class P { @d m(a: x.Request) {} }'
  }
  const p = project(t, {
    'src/value.ts': 'class Value { a = 1 }\nexport = Value\n',
    'src/types.ts': 'export class C { a = 1 }\nexport interface I { a: 1 }\n',
    'src/ns.ts': 'export function d(...args: any[]): any {}\n',
    'src/show.ts': `(Reflect as any).metadata = (key: string, value: any) => () => { if (key === "design:paramtypes") console.log(value.map((v: any) => v.name)) };\nexport {};\n`,
    'src/metadata.ts': `import "./show"; import { d } from "./ns"; import N = require("./types"); import T = require("./value"); import C = N.C; import I = N.I;
      class P { @d m(a: T, b: C, c: I) {} }\nexport {};\n`,
    'src/typeOnly.ts': 'import "./show"; import { d } from "./ns"; import type T = require("./value"); class P { @d m(a: T) {} }\nexport {};\n',
    'src/express.ts': 'function app() {}\nnamespace app { export interface Request { url: string } export type Text = string; export enum E { A } export namespace Sub { export interface I {} export const v = 1 } export namespace Types { export interface I {} } }\nexport = app\n',
    'src/merged.ts': 'export interface Merged { a: 1 }\nexport function Merged() {}\nexport enum E { A }\nexport const enum CE { A }\nexport interface I {}\n',
    ...Object.fromEntries(Object.entries(uses).map(([name, text]) => [`src/${name}.ts`, `import { d } from "./ns"; ${text}\nexport {};\n`])),
    'src/jsx.d.ts': 'declare namespace JSX { interface Element {} interface IntrinsicElements { [name: string]: any } }\n',
    'src/x.d.ts': 'declare module "x/jsx-runtime" { export namespace JSX { interface Element {} interface IntrinsicElements { [name: string]: any } } }\n',
    'src/field.tsx': 'import React = require("./value"); export class P { static a: any = <div/>; b = () => <div/>; }\n',
    'src/jsxStar.tsx': 'import * as React from "./ns"; export class P { static a: any = <div/>; }\n',
    'src/fragment.tsx': 'import Frag = require("./value"); import h = require("./ns"); export const a: any = <><div/></>;\n',
    'src/pragma.tsx': '/** @jsx q */\nimport q = require("./value"); import React = require("./ns"); export const a: any = <div/>;\n',
    'src/fragmentPragma.tsx': '/** @jsx q */\n/** @jsxFrag f */\nimport q = require("./value"); import f = require("./ns"); export const a: any = <></>;\n',
    'src/automatic.tsx': '/** @jsxImportSource x */\nimport React = require("./value"); export const a: any = <div/>;\n',
    'src/classic.tsx': '/** @jsxRuntime classic */\nimport React = require("./value"); export const a: any = <div/>;\n'
  })
  const files = [...Object.keys(uses), 'field', 'jsxStar', 'fragment', 'pragma', 'fragmentPragma', 'automatic', 'classic']
  for (const [name, options] of [['plain', {}], ['factories', { jsxFactory: 'h', jsxFragmentFactory: 'Frag' }], ['factory', { jsxFactory: 'h' }],
    ['source', { jsxImportSource: 'x' }], ['nodenext', { module: 'nodenext', moduleResolution: 'nodenext' }], ['native', { jsx: 'react-native' }]]) {
    const outputs = [tsc, tsb].map((binary, i) => {
      const out = `${name}${i}`
      p.write(`${out}.json`, { compilerOptions: { target: 'es2022', module: 'commonjs', moduleResolution: 'bundler', strict: true, jsx: 'preserve',
        useDefineForClassFields: false, experimentalDecorators: true, emitDecoratorMetadata: true, types: [], skipLibCheck: true,
        rootDir: 'src', outDir: out, ...options }, include: ['src'] })
      const run = spawnSync(binary, ['-p', `${out}.json`], { cwd: p.cwd, encoding: 'utf8', env: { ...process.env, TSB_LIB_DIR: libs } })
      const loads = files.map(file => {
        const path = `${out}/${file}.js`
        const text = p.read(existsSync(join(p.cwd, path)) ? path : `${path}x`)
        return `${file} ${[...text.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1]).sort()}`
      })
      return { stdout: run.stdout, loads, metadata: ['metadata', 'typeOnly'].map(file => p.run(process.execPath, [`${out}/${file}.js`]).stdout) }
    })
    assert.deepEqual(outputs[1], outputs[0], name)
  }
})

test('loops with using in their head dispose like tsc on targets without it', t => {
  const p = project(t, {
    'src/a.ts': `export {};
const log: string[] = [];
const r = (n: string) => (log.push("+" + n), { n, [Symbol.dispose]() { log.push("-" + n) } });
const ar = (n: string) => ({ n, async [Symbol.asyncDispose]() { await 0; log.push("--" + n) } });
function nest(k: boolean) {
  if (k) for (using a of [r("a"), r("b")]) for (using b of [r(a.n + "x")]) log.push(b.n)
  else for (using c = r("c"); ;) for (using d = r("d"), e = r("e") as typeof d; ;) return log.push(c.n + d.n + e!.n)
}
function noInit() { try { for (using s of [r("t"), r("u")]) throw new Error("x" + s.n) } catch (e) { log.push(String(e)) } }
function closures() { const fs: (() => string)[] = []; for (using s of [r("v"), r("w")]) fs.push(() => s.n); log.push(fs.map(f => f()).join()) }
function* gen() { for (using g of [r("g1"), r("g2")]) yield g.n }
async function a() { for (await using x of [ar("x"), ar("y")]) if (x.n === "x") continue; else log.push(x.n); for (await using z = ar("z"); ;) break }
function values(value_1: any) { for (using x of value_1) log.push(x.n) }
function outer() { const value_1 = "V"; for (using x of [r("n1")]) log.push(value_1 + x.n) }
function env(env_1: any) { for (using x = r("n2"); ;) { log.push(env_1 + x.n); break } }
function block(env_1: any, e_1: any) { using x = r("n3"); log.push(env_1 + e_1 + x.n) }
values([r("n0")]); outer(); env("E"); block("E", "F");
nest(true); nest(false); noInit(); closures(); for (const g of gen()) { log.push(g); break } await a();
console.log(log.join(" "));
`,
    // tsc prints invalid JavaScript for these.
    'src/labels.ts': `export {};
const log: string[] = [];
const r = (n: string) => (log.push("+" + n), { n, [Symbol.dispose]() { log.push("-" + n) } });
function labels() {
  let i = 0
  one: two: for (using a = r("L"); i < 3; i++) { if (i === 1) continue one; if (i === 2) break two; log.push("i" + i) }
  out: for (using q of [r("m"), r("n")]) { for (;;) { if (q.n === "m") continue out; break out } }
}
function shadow() { for (using s of [r("s")]) { const s = 1; log.push("s" + s) } }
labels(); shadow(); console.log(log.join(" "));
`,
    'package.json': { type: 'module' }
  })
  for (const target of ['es2020', 'es2022']) {
    const outputs = [tsc, tsb].map(binary => {
      const out = `${binary === tsc ? 'tsc' : 'tsb'}-${target}`
      p.write(`${out}.json`, { compilerOptions: { target, module: 'esnext', moduleResolution: 'bundler', strict: true,
        lib: ['esnext', 'dom'], types: [], skipLibCheck: true, rootDir: 'src', outDir: out }, include: ['src'] })
      p.run(binary, ['-p', `${out}.json`])
      assert.ok(binary === tsc || !/\busing\b/.test(p.read(`${out}/a.js`) + p.read(`${out}/labels.js`)))
      return p.run(process.execPath, [`${out}/a.js`]).stdout
    })
    assert.equal(outputs[1], outputs[0], target)
    assert.equal(p.run(process.execPath, [`tsb-${target}/labels.js`]).stdout, '+L i0 -L +m +n -m -n +s s1 -s\n')
  }
})

test('CommonJS output of a JavaScript file ends statements before a replaced name', t => {
  const p = project(t, {
    'src/ns.js': 'export class C { static f() { console.log("f"); return 1 } }\n',
    'src/a.js': `import { C } from "./ns.js"
const cb = () => { throw new Error("joined") }
let g = cb
C.f()
g = cb
C.f()
const h = n => {
  if (n) return cb
  C.f()
  do n = cb; while (!n)
  C.f()
}
class P { static x = cb
  static y = C.f()
  m() { const k = cb
    C.f()
    return k }
}
h()
new P().m()
export { g }\n`
  })
  const outputs = [tsc, tsb].map((binary, i) => {
    p.write(`${i}.json`, { compilerOptions: { allowJs: true, target: 'es2022', module: 'commonjs', moduleResolution: 'bundler',
      types: [], skipLibCheck: true, rootDir: 'src', outDir: `out${i}` }, include: ['src'] })
    p.run(binary, ['-p', `${i}.json`])
    return p.run(process.execPath, [`out${i}/a.js`]).stdout
  })
  assert.equal(outputs[1], outputs[0])
})

test('enums in nested blocks and members set from other files match tsc', t => {
  const source = (x, s) => `export enum A { X = ${x}, S = "${s}", Y = X << 3 }\nexport const enum C { X = 3, S = "c" }\nexport const typed: number = 4;\n`
  const p = project(t, {
    'src/a.ts': source(1, 's'),
    // No const enum here: only the member's value depends on the other file.
    'src/plain.ts': 'import { A } from "./a.js"; export enum D { P = A.X, Q }\n',
    'src/effect.ts': 'console.log("loaded"); export enum Loud { X = 5 }\n',
    'src/direct.ts': 'import { Loud } from "./effect.js"; export enum F { P = Loud.X, Q }\n',
    'src/z.ts': `import { A, C, typed } from "./a.js"; import * as a from "./a.js"; import { D } from "./plain.js"; import { F } from "./direct.js";
      const seven = () => 7;
      export enum Plain { P = A.X, Q }
      export enum Mixed { P = A.X | 4, Q, R = ~A.X, G = seven(), H = G + A.X, Y = A.Y, Z }
      export enum Text { S = A.S, T = \`\${A.S}x\`, U = "a" + A.S }
      export enum Indexed { P = A["X"], Q, R = A["S"], T = a.A.X, U }
      export enum Inlined { P = C.X, Q, S = C.S }
      export const enum Chained { A = Plain.Q, B, S = Text.S }
      export const chained = [Chained.A, Chained.B, Chained.S];
      export namespace O { export enum E { A = Plain.Q, B } export enum E { C = A } if (true) { enum E { Z = 9 } console.log(E, E.Z) } }
      export function clauses(k: number) { switch (k) { case 1: enum L { A = 1 } return L.A as number; case 2: { enum L { Z = 4 } return L.Z } default: enum M { B = 3 } return M.B } }
      export const arrow = () => { if (true) { enum L { A, B } { enum L { Z = 9 } console.log(L) } return Object.keys(L) } };
      export function branches(k: number): unknown {
        if (!k) {} else if (k > 100) { const enum B { A = 1 } return B.A } else { const enum B { A = 2, S = "s" } console.log(B.A, B.S) }
        for (let i = 0; i < 1; i++) { const enum B { A = 3 } console.log(B.A) }
        for (const x of [1]) { const enum B { A = 4 } console.log(B.A) }
        loop: while (true) { const enum B { A = 5 } console.log(B.A); break loop }
        try { const enum B { A = 6 } throw B.A } catch (e) { const enum B { A = 7 } console.log(e, B.A) }
        switch (k) {
          case 1: enum R { A = A2.S } return R;
          case 2: enum T { A = A2.X, B } return T;
          case 3: const enum U { A = 8, B } return U.B;
          case 4: class C { m() { enum V { A = A2.X, B } return V } } return new C().m();
          default: return T.B + U.A;
        }
      }
      export class K {
        method() { enum L { A = 1 } enum L { B = L.A } const enum N { Q = Plain.Q } return [...Object.keys(L), N.Q] }
        static moved = (() => { enum L { A = A2.X, B = seven(), C = B } const enum N { Q = 6 } return [...Object.keys(L), N.Q] })()
      }
      import { A as A2 } from "./a.js";
      console.log(Plain, Mixed, Text, Indexed, Inlined, chained, O, clauses(1), clauses(2), clauses(3), arrow(), new K().method(), K.moved, typed, D, F);
      for (const k of [1, 2, 3, 4, 101]) console.log(branches(k)); try { branches(5) } catch (e) { console.log((e as Error).name) }`
  })
  const compare = () => {
    for (const module of ['esnext', 'commonjs']) {
      for (const [name, options] of [['plain', {}], ['preserved', { preserveConstEnums: true }], ['moved', { target: 'es2015', useDefineForClassFields: false }],
        ['isolated', { isolatedModules: true }]]) {
        const outputs = [tsc, tsb].map((binary, i) => {
          const out = `${module}-${name}${i}`
          p.write(`${out}/package.json`, { type: module === 'esnext' ? 'module' : 'commonjs' })
          p.write(`${out}.json`, { compilerOptions: { target: 'es2022', module, moduleResolution: 'bundler', strict: true, incremental: name !== 'isolated',
            types: [], skipLibCheck: true, rootDir: 'src', outDir: out, ...options }, include: ['src'] })
          const built = spawnSync(binary, ['-p', `${out}.json`], { cwd: p.cwd, timeout: 20000, encoding: 'utf8',
            env: { ...process.env, TSB_LIB_DIR: libs } })
          assert.ifError(built.error)
          // tsc reports members that need another file (TS18055, TS18056) here, and still writes the output.
          if (name !== 'isolated') assert.equal(built.status, 0, built.stdout)
          return p.run(process.execPath, [`${out}/z.js`]).stdout
        })
        assert.equal(outputs[1], outputs[0], `${module} ${name}`)
      }
    }
  }
  compare()
  p.write('src/a.ts', source(16, 'other'))
  compare()
})

test('a top-level using keeps its block whole whatever statement comes last', t => {
  const head = 'const r = (n: string) => ({ n, [Symbol.dispose]() { console.log("-" + n) } });\nusing a = r("a");\n'
  const cases = {
    lastFunction: 'export {};\nmain();\nfunction main() { console.log("main") }',
    lastExportedFunction: 'console.log(f());\nexport function f() { return a.n }',
    lastImport: 'console.log(typeof dep);\nimport * as dep from "./dep.js"',
    lastList: 'export const x = a.n;\nexport { x as y }',
    lastEmptyList: 'console.log(a.n);\nexport {}',
    lastStar: 'console.log(a.n);\nexport * from "./dep.js"',
    lastUsing: 'export {};\nusing b = r("b")',
    constEnum: 'export const enum G { Q = 9 }\nexport enum H { Q = G.Q }\nconsole.log(G.Q)',
    merged: 'export function F() { return F.length }\nexport namespace F { export const p = 3 }\nconsole.log(F(), F.p)',
    names: 'const env_1 = "E", e_1 = "F"; export const x = env_1 + e_1',
    destructured: 'export let { p, ...rest } = { p: 1, q: 2 }, late: number | undefined\nexport const [z = 4] = [] as number[]\nlate = z',
    touchingFunction: 'function f() {}class C { static v = 1 }function g() {}class D { #p = 2; get() { return this.#p } }export { f, g, C, D };console.log(C.v, new D().get())',
    touchingImport: 'import "./dep.js";class C {}console.log(typeof C)',
    touchingList: 'const x = 1;export { x };class C {}console.log(typeof C)',
    touchingMoved: 'export function f() {}export function g() {}export * from "./dep.js";let y = 1;function h() {}y++;console.log(y, typeof h)',
    touchingClasses: 'function f() {}class A {}class B extends A {}class C extends B {}console.log(typeof f, new C() instanceof A);export {}',
    touchingExported: 'export class A {}export class B extends A {}export abstract class C extends B {}class D extends C {}console.log(new D() instanceof A)',
    touchingMembers: 'class A {}class B { static s = 1; #p = 2; get() { return this.#p } }class C { static #q = 3; static t = B.s; static u() { return C.#q } }export class D { #r = 4; get() { return this.#r } }class E {}console.log(new B().get(), C.t + C.u(), new D().get(), typeof E)',
    touchingDecorated: 'const d = (c: any, _: any) => { c.tag = 1 };class A {}@d class B {}class C {}@d export class D {}class E {}console.log((B as any).tag, (D as any).tag, typeof C, typeof E)',
    touchingOthers: 'enum K { X }class A {}enum L { X = 2 }class B {}namespace N { export const v = L.X }class C {}export enum M { Y = N.v }class D {}export namespace O { export const w = 5 }console.log(K.X, M.Y, O.w, typeof A, typeof B, typeof C, typeof D)'
  }
  const p = project(t, {
    'src/dep.ts': 'export const d = 1\n',
    'src/early.ts': 'import { read } from "./late.js";\ntry { console.log(read()) } catch (e) { console.log((e as Error).name) }\nexport {};\n',
    'src/late.ts': 'import "./early.js";\nconst r = { [Symbol.dispose]() {} };\nexport function read() { return value }\nusing a = r;\nexport const value = 1;\n',
    ...Object.fromEntries(Object.entries(cases).map(([name, text]) => [`src/${name}.ts`, head + text])),
    'src/run.ts': Object.keys(cases).map(name => `import * as ${name} from "./${name}.js"; console.log("${name}", JSON.stringify(Object.entries(${name}).sort()));`).join('\n')
  })
  for (const [module, target] of [['esnext', 'es2022'], ['commonjs', 'es2022'], ['esnext', 'es2021']]) {
    const outputs = [[tsc], [tsb], [tsb, '--minify']].map(([binary, ...flags]) => {
      const out = `${module}-${target}-${binary === tsc ? 'tsc' : 'tsb'}${flags.join('')}`
      p.write(`${out}/package.json`, { type: module === 'esnext' ? 'module' : 'commonjs' })
      p.write(`${out}.json`, { compilerOptions: { target, module, moduleResolution: 'bundler', strict: true, noEmitOnError: false,
        lib: ['esnext', 'dom'], types: [], skipLibCheck: true, rootDir: 'src', outDir: out }, include: ['src'] })
      p.run(binary, ['-p', `${out}.json`, ...flags])
      const main = p.run(process.execPath, [`${out}/run.js`]).stdout
      // An early read of a CommonJS export goes through a getter in tsb.
      return main + (module === 'esnext' ? p.run(process.execPath, [`${out}/late.js`]).stdout : '')
    })
    assert.equal(outputs[1], outputs[0], `${module} ${target}`)
    assert.equal(outputs[2], outputs[0], `${module} ${target} minified`)
  }
})

test('a module with a top-level using exports the same values as tsc', t => {
  const p = project(t, {
    'src/dep.ts': 'export const join = (...parts: string[]) => parts.join("/")\nexport interface Stats { size: number }\n',
    'src/main.ts': `import { join as j } from "./dep.js";
const log: string[] = [];
export const early = () => log.length;
export enum Early { A = 1 }
using a = { v: 3, [Symbol.dispose]() { log.push("closed") } }, b = { w: 1, [Symbol.dispose]() { log.push("b") } };
export enum Early { B = 2 }
/** doc */
export function f(k: number): string; export function f(k: any): string { return j("x", String(k + inner)) }
const inner: number = a.v + b.w
let { p, ...rest } = { p: 1, q: 2, r: 3 }, late: number | undefined
export namespace N { export const m = 5; export class Q { z = 1 } }
export abstract class Abs { abstract g(): void; static h: number = inner }
class Priv { #x = 1; static s = 4; get() { return this.#x } }
function deco(t: any) { t.tag = "d"; }
export interface Gone { a: 1 }
export type { Gone as Gone2 };
import type { Stats } from "./dep.js";
let st: Stats | undefined;
{ using z = { [Symbol.dispose]() { log.push("inner") } } }
export const arrow = () => f(1) + p + JSON.stringify(rest)
import X = N.Q;
export import Y = N.m;
export default () => { late = 4; return arrow() }
import * as me from "./main.js";
console.log(me.default(), Early, N.m, Abs.h, new Priv().get(), Priv.s, new X().z, me.Y, st, late, Object.keys(me).sort().join(), Priv.name)
queueMicrotask(() => console.log(log.join())) // trailing
export { inner as renamedInner, f as g }
const table: { [key: string]: number } = { v: inner };
@tag class Tagged { static t: number = inner; @tag m() { return table.v } }
function tag(value: unknown, context: { name?: string | symbol }) { console.log("tag", context.name) }
console.log(new Tagged().m(), Tagged.t, early())
export class Last { static w: number = inner }
export {}
`,
    'src/expression.ts': 'using a = { v: 3, [Symbol.dispose]() { console.log("closed") } };\nexport default a.v + 1\n',
    'src/anonymous.ts': 'using a = { v: 3, [Symbol.dispose]() { console.log("closed") } };\nexport default class { v: number = a.v }\n',
    'src/run.ts': 'import value from "./expression.js"; import Made from "./anonymous.js"; import { f } from "./main.js";\nconsole.log(value, new Made().v, f(2))\n'
  })
  for (const module of ['esnext', 'commonjs']) {
    for (const target of ['es2015', 'es2022']) {
      const outputs = [tsc, tsb].map(binary => {
        const out = `${module}-${target}-${binary === tsc ? 'tsc' : 'tsb'}`
        p.write(`${out}/package.json`, { type: module === 'esnext' ? 'module' : 'commonjs' })
        p.write(`${out}.json`, { compilerOptions: { target, module, moduleResolution: 'bundler', strict: true, useDefineForClassFields: true,
          lib: ['esnext', 'dom'], types: [], skipLibCheck: true, rootDir: 'src', outDir: out }, include: ['src'] })
        p.run(binary, ['-p', `${out}.json`])
        return p.run(process.execPath, [`${out}/run.js`]).stdout
      })
      assert.equal(outputs[1], outputs[0], `${module} ${target}`)
    }
  }
})

test('a minified module with a top-level using behaves and maps like the plain output', t => {
  const main = `import { join as j } from "./dep.js";
console.log(early("first"));
using a = { v: 3, [Symbol.dispose]() { console.log("closed") } };
export function f(k: number): string { return j("moved", String(k + inner)) }
const inner: number = a.v + 1;
export function early(text: string) { return j(text, "soon") }
export const { p, ...rest } = { p: 1, q: 2 };
export enum E { A = 1 }
export namespace N { export const m = "space" }
export import Y = N.m;
class Own { get() { return inner } }
export default class { v = "unnamed" + new Own().get() }
import * as me from "./main.js";
console.log(me.f(2), me.Y, JSON.stringify(rest), new me.default().v, Object.keys(me).sort().join())
export function fail(reason: string): never {
  const detail = "because " + reason;
  throw new Error(detail)
}
export { inner as renamed }
try { fail("asked") } catch (e) { console.log((e as Error).stack!.split("\\n").slice(0, 3).join("\\n")) }
`
  const p = project(t, { 'src/dep.ts': 'export const join = (...parts: string[]) => parts.join("/")\n', 'src/main.ts': main })
  for (const module of ['esnext', 'commonjs']) {
    for (const target of ['es2015', 'es2022']) {
      const outputs = [false, true].map(minify => {
        const out = `${module}-${target}-${minify ? 'min' : 'plain'}`
        p.write(`${out}/package.json`, { type: module === 'esnext' ? 'module' : 'commonjs' })
        p.write(`${out}.json`, { compilerOptions: { target, module, moduleResolution: 'bundler', strict: true, sourceMap: true,
          lib: ['esnext', 'dom'], types: [], skipLibCheck: true, rootDir: 'src', outDir: out }, include: ['src'] })
        p.run(tsb, ['-p', `${out}.json`, ...minify ? ['--minify'] : []])
        const map = new SourceMap(JSON.parse(p.read(`${out}/main.js.map`)))
        const lines = p.read(`${out}/main.js`).split('\n')
        // Moved statements come before text that precedes them in the source.
        for (const text of ['"first"', '"moved"', '"soon"', '"space"', '"because "', '"asked"']) {
          const line = lines.findIndex(l => l.includes(text))
          const entry = map.findEntry(line, lines[line].indexOf(text))
          assert.equal(main.split('\n')[entry.originalLine].indexOf(text), entry.originalColumn, `${out} ${text}`)
        }
        return p.run(process.execPath, ['--enable-source-maps', `${out}/main.js`]).stdout
      })
      assert.match(outputs[0], /main\.ts:17:9/)
      assert.equal(outputs[1], outputs[0], `${module} ${target}`)
    }
  }
})

test('isolated files keep const enums as objects like tsc', t => {
  const p = project(t, {
    'package.json': { type: 'module' },
    'node_modules/p/package.json': { name: 'p', version: '1.0.0', type: 'module', types: 'index.d.ts', main: 'index.js' },
    'node_modules/p/index.d.ts': 'export declare namespace A { const enum E { Q = 1 } }\nexport declare const enum B { Z = 1 }\n',
    'node_modules/p/index.js': 'export const A = { E: { Q: "A.E.Q" } }; export const B = { Z: "B.Z" };\n',
    'src/local.ts': 'export const enum L { X = 1, Y = X + 1 }\nexport namespace N { export const enum M { X = 3 } }\nexport const own = [L.Y, N.M.X];\n',
    'src/use.ts': 'import { L, N } from "./local.js";\nexport const values = [L.X, L["Y"], N.M.X];\n',
    'src/alias.ts': 'import { N } from "./local.js";\nimport M = N.M;\nexport const value = M.X;\n',
    'src/reexport.ts': 'export { L, N } from "./local.js";\n',
    'src/local-list.ts': 'import { L } from "./local.js";\nexport { L };\n',
    'src/package.ts': 'export { A, B } from "p";\n',
    'src/package-list.ts': 'import { A, B } from "p";\nexport { A, B };\n',
    'src/package-namespace.ts': 'import { A } from "p";\nexport default A;\n',
    'src/package-default.ts': 'import { B } from "p";\nexport default B;\n'
  })
  const names = readdirSync(join(p.cwd, 'src')).map(name => name.replace(/\.ts$/, '.js'))
  p.write('run.mjs', `for (const n of process.argv.slice(3)) {
  try { console.log(n, JSON.stringify(await import(\`./\${process.argv[2]}/\${n}\`))) }
  catch (e) { console.log(n, e.name) }
}\n`)
  for (const option of ['isolatedModules', 'verbatimModuleSyntax', 'preserveConstEnums']) {
    const outputs = [tsc, tsb].map(binary => {
      const out = `${option}-${binary === tsc ? 'tsc' : 'tsb'}`
      p.write(`${out}.json`, {
        compilerOptions: { target: 'es2022', module: 'esnext', moduleResolution: 'bundler', strict: true, lib: ['es2022'],
          types: [], rootDir: 'src', outDir: out, [option]: true },
        include: ['src']
      })
      const result = spawnSync(binary, ['-p', `${out}.json`], { cwd: p.cwd, timeout: 20000, encoding: 'utf8',
        env: { ...process.env, TSB_LIB_DIR: libs } })
      assert.ifError(result.error)
      return p.run(process.execPath, ['run.mjs', out, ...names]).stdout
    })
    assert.equal(outputs[1], outputs[0], option)
  }
})

test('incremental builds update enum members set from another isolated file', t => {
  const p = project(t, { 'package.json': { type: 'module' }, 'src/z.ts': 'import { A } from "./a.js"; enum D { P = A.X, Q } console.log(D, A);\n' })
  for (const value of [1, 20]) {
    p.write('src/a.ts', `export const enum A { X = ${value} }\n`)
    const outputs = [tsc, tsb].map((binary, i) => {
      p.write(`${i}.json`, { compilerOptions: { target: 'es2022', module: 'esnext', moduleResolution: 'bundler', strict: true, incremental: true,
        verbatimModuleSyntax: true, types: [], skipLibCheck: true, rootDir: 'src', outDir: `out${i}` }, include: ['src'] })
      const built = spawnSync(binary, ['-p', `${i}.json`], { cwd: p.cwd, timeout: 20000, encoding: 'utf8', env: { ...process.env, TSB_LIB_DIR: libs } })
      assert.ifError(built.error)
      return p.run(process.execPath, [`out${i}/z.js`]).stdout
    })
    assert.match(outputs[0], new RegExp(`P: ${value},`))
    assert.equal(outputs[1], outputs[0], `X = ${value}`)
  }
})

test('legacy decorators run for instance members before static members', t => {
  const head = 'import { d } from "./lib.js";\n'
  const cases = {
    methods: '@d("class") class P { @d("static s") static s() {} @d("i") i() {} @d("static t") static t() {} @d("j") j() {} }',
    accessors: 'class P { @d("static g") static get g() { return 1 } @d("h") get h() { return 1 } }',
    statics: 'class P { @d("static a") static a() {} static x = console.log("x"); @d("b") b() {} static { console.log("block") } @d("static c") static c() {} static y = console.log("y") }'
  }
  for (const name in cases) cases[name] = head + cases[name]
  const p = project(t, {
    'src/lib.ts': 'export function d(name: string): any { console.log("eval " + name); return (_: any, key: any) => { console.log("apply " + name, String(key)) } }\n'
  })
  assertSameRun(p, cases, { experimentalDecorators: true })
})

test('a namespace exports the class that its decorators return', t => {
  const p = project(t, {})
  assertSameRun(p, {
    classes: `function d(t: any): any { return class Replaced extends t { extra = 1 } }
      namespace O { @d export class C { static s: number = 1 } export const inside = C.name; export class Plain { static s: number = 2 } }
      export namespace P { export namespace Q { @d export class D {} } }
      const made: any = O.C;
      console.log(made.name, new made().extra, made.s, O.inside, O.Plain.s, P.Q.D.name);`
  }, { experimentalDecorators: true, useDefineForClassFields: false })
})

// The corpus runners name every file by its absolute path, so only this sees
// what differs when the CLI is given a relative one.
const agreesFromBothPaths = (specifier, importer) => t => {
  const p = project(t, {
    'tsconfig.json': { compilerOptions: { module: 'esnext', moduleResolution: 'bundler', noEmit: true, types: [] },
      files: [importer] },
    [importer]: `import { value } from ${JSON.stringify(specifier)}; export const text: string = value;`,
    'index.ts': 'export const value = 1;',
    'nested/index.ts': 'export const value = 1;'
  })
  const codes = (binary, path) => {
    const r = p.run(binary, ['-p', path, '--pretty', 'false'], 2)
    return (r.stdout + r.stderr).match(/\(\d+,\d+\): error TS\d+/g)
  }
  const expected = codes(tsc, '.')
  assert.deepEqual(codes(tsb, p.cwd), expected)
  assert.deepEqual(codes(tsb, '.'), expected)
}
for (const [specifier, importer, todo] of [
  ['./index', 'main.ts'],
  ['./nested', 'main.ts'],
  ['.', 'nested/main.ts'],
  ['.', 'main.ts', 'the project directory itself is not found from a relative path'],
  ['./', 'main.ts', 'as above'],
  ['..', 'nested/main.ts', 'as above'],
]) {
  test(`${importer} importing ${specifier} is checked alike from a relative and an absolute project path`, { todo },
    agreesFromBothPaths(specifier, importer))
}

test('legacy parameter decorators run with their method or class', t => {
  const head = 'import { d, Dep, type Shape } from "./lib.js";\n'
  const cases = {
    constructors: 'class A { constructor(@d("c0") a: Dep, @d("c1") private b: Dep, c = 1, @d("c3") ...rest: Dep[]) {} } @d("class") class B { constructor(@d("x") @d("y") public b?: Dep) {} } console.log(A.name, new B().b)',
    methods: 'class C { @d("m") m(@d("m0") a: Dep, b: string, @d("m2") { q }: any = {}) {} n(this: C, @d("n0") a: Shape) {} } class S { static s(@d("s0") a: number): Dep { return new Dep } } class N { [`q`](@d("i") a: Dep) {} 3(@d("j") a: Dep) {} }',
    overloads: 'class F { constructor(a: string); constructor(@d("over") a: any) {} m(a: string): void; m(@d("mo") a: any) {} }',
    self: '@d("G") class G { static self = "me"; constructor(@d(String(G.self)) a: Dep) {} static make() { return new G(new Dep) } } console.log(G.make().constructor === G)',
    exported: 'export class I { constructor(@d("exp") a: Dep) {} } export default class J { constructor(@d("def") a: Dep) {} }',
    erased: 'const x: any = "typed"; class M { m(@d(x!) a: Dep, @d(<any>x) @d((x as any) + 1) b = 2) {} }'
  }
  for (const name in cases) cases[name] = head + cases[name]
  const p = project(t, {
    'src/lib.ts': `const show = (v: any): string => Array.isArray(v) ? "[" + v.map(show) + "]" : typeof v === "function" ? v.name : String(v);
      (Reflect as any).metadata = (key: string, value: any) => (_: any, name: any) => { console.log(key, String(name), show(value)) };
      export function d(name: string): any { console.log("eval", name); return (target: any, key: any, index: any) => { console.log("apply", name, typeof target, String(key), typeof index === "object" ? "descriptor" : index) } }
      export class Dep { a = 1 }
      export interface Shape { a: 1 }\n`
  })
  assertSameRun(p, cases, { experimentalDecorators: true, emitDecoratorMetadata: true })
  assertSameRun(p, {
    setters: head + `class D { @d("set") set v(@d("v0") x: Dep) {} @d("get") get w() { return 1 } set w(@d("w0") x: any) {}
      set s(@d("s0") x: any) {} @d("late") get s() { return 1 }
      @d("static") static get v() { return 1 } static set v(@d("sv0") @d("sv1") x: any) {}
      @d("name") get "a b"() { return 1 } set ["a b"](@d("n0") x: any) {} @d("num") get 1() { return 1 } set "1"(@d("n1") x: any) {}
      get p() { return 1 } set p(@d("p0") x: any) {} }`
  }, { experimentalDecorators: true })
  // Without a decorated accessor tsc drops the decorators of its parameter.
  p.write('src/a.ts', head + 'class E { get v() { return 1 } set v(@d("v0") x: any) {} @d("w") get w() { return 1 } }')
  p.write('drop.json', { compilerOptions: { target: 'es2022', module: 'esnext', types: [], rootDir: 'src', outDir: 'drop', experimentalDecorators: true }, include: ['src'] })
  p.run(tsb, ['-p', 'drop.json'])
  assert.doesNotMatch(p.read('drop/a.js'), /__param|v0/)
})

test('an alias without the needed meaning does not hide an outer name', t => {
  const star = 'import * as P from "./p.js"; ', named = names => `import { ${names} } from "./p.js"; `
  const files = {
    exported:star+'export import Event = P.K.Event; export const type = new Event("x").type;',
    array:star+'export import Array = P.K.Only; export const is = Array.isArray(1);',
    type:star+'export import Partial = P.top; export const z: Partial<{ a: 1 }> = {}, n = Partial;',
    internal:star+'import Event = P.K.Event; export const type = new Event("x").type; export const own: Event = { a: 1 };',
    imported:named('Event')+'export const type = new Event("x").type; export const own: Event = { a: 1 };',
    renamed:named('Only as Array, top')+'export const is = Array.isArray([]), n = top; export const own: Array = { a: 1 };',
    defaulted:'import Event from "./p.js"; export const type = new Event("x").type;',
    forwarded:'import { Event } from "./re.js"; export const type = new Event("x").type;',
    whole:'import * as Partial from "./p.js"; export const z: Partial<{ a: 1 }> = {}, n = Partial.top;',
    nested:star+'class Foo { z = 5 } export namespace N { export import Foo = P.K.Only; export const z = new Foo().z; }',
    property:named('Event')+'export const o = { Event }, kind = typeof Event; export class X extends Event {}',
    chain:star+'export import K = P.K; export import C = K.C;'
  }
  for (const module of ['esnext','commonjs']) for (const minify of [false,true]) {
    const p = project(t,{'package.json':{type:module === 'esnext' ? 'module' : 'commonjs'},
      'tsconfig.json':{compilerOptions:{module,moduleResolution:'bundler',target:'es2022',lib:['es2022','dom'],types:[],strict:true,rootDir:'src',outDir:'dist'},include:['src']},
      'src/p.ts':`export namespace K { export interface Event { a: 1 } export interface Only { a: 1 } export class C {} }
        export const top = 1; export interface Event { a: 1 } export interface Only { a: 1 } export default interface D {}`,
      'src/re.ts':'export * from "./p.js";',
      ...(module === 'commonjs' ? {'src/required.ts':'import P = require("./p"); export import K = P.K; export import C = K.C;'} : {}),
      ...Object.fromEntries(Object.entries(files).map(([name,text]) => ['src/'+name+'.ts',text]))})
    p.run(tsc,['-p','.','--outDir','ref'])
    p.run(tsb,['-p','.',...(minify ? ['--minify'] : [])])
    const names = Object.keys(files).concat(module === 'commonjs' ? 'required' : [])
    const load = module === 'esnext' ? 'await import' : 'require'
    const show = dir => spawnSync(process.execPath,['-e',`(async () => {
      for (const name of ${JSON.stringify(names)}) console.log(name, { ...${load}('./${dir}/' + name + '.js') })
    })()`],{cwd:p.cwd,encoding:'utf8'})
    const want = show('ref'), got = show('dist')
    assert.equal(want.status,0,want.stderr)
    assert.equal(got.status,0,`${module} ${minify} ${got.stderr}`)
    if (!minify) assert.equal(got.stdout,want.stdout,module)
  }
})

test('statements after an unnamed default export run on their own in CommonJS', t => {
  const cases = {
    call: 'export default function () { return "anon" }\n(function () { console.log("own") })()',
    index: 'export default class {}\n[1].forEach(x => console.log(x))',
    classCall: 'export default class { static a = 1 }\n(function () { console.log("own") })()',
    abstractCall: 'export default abstract class {}\n(function () { console.log("own") })()',
    pattern: 'export default function () {}\n/a/.test("a"); console.log("own")',
    template: 'export default async function* () {}\n`x`; console.log("own")',
    sameLine: 'export default function () {} console.log("own")',
    sameLineClass: 'export default class {} console.log("own")',
    importedAfterClass: 'import { a } from "./m"\nexport default class {}\na()',
    importedAfterFunction: 'import { a } from "./m"\nexport default function () { return "anon" }\na()',
    importedAfterArrow: 'import { a } from "./m"\nexport default () => "anon"\na()',
    touching: 'export let x = 1, y = 2\nclass A { static s = 1 }x = 5;class B { #q = 1 }x++;class C {}({ x } = { x: 9 });function f() {}y += 2;' +
      'class D { static t = 3 }y = x = 7;export class E1 {}export class E2 { #z = 1 }export class E3 { static v = x }x = 4;' +
      'export default class {}class G { #l = 1 }y--;console.log(x, y, A.s, D.t, E3.v, typeof G, exports.x, exports.y)\ndeclare const exports: any',
    taken: 'const default_1 = "mine"\nexport default class {}\n(function () { console.log(default_1) })()'
  }
  const p = project(t, {
    ...Object.fromEntries(Object.entries(cases).map(([name, text]) => [`src/${name}.ts`, text + '\n'])),
    'src/m.ts': 'export const a = () => console.log("imported")\n',
    'src/run.ts': Object.keys(cases).map(name => `import ${name} from "./${name}"; console.log("${name}", typeof ${name});`).join('\n') + '\n'
  })
  for (const target of ['es2015', 'es2022']) {
    const outputs = [tsc, tsb].map(binary => {
      const out = `${target}-${binary === tsc ? 'tsc' : 'tsb'}`
      p.write(`${out}.json`, { compilerOptions: { target, module: 'commonjs', moduleResolution: 'bundler', strict: true, lib: ['esnext', 'dom'], types: [],
        skipLibCheck: true, rootDir: 'src', outDir: out }, include: ['src'] })
      p.run(binary, ['-p', `${out}.json`])
      return p.run(process.execPath, [`${out}/run.js`]).stdout
    })
    assert.equal(outputs[1], outputs[0], target)
  }
})

test('CommonJS modules in a cycle read exports like the output of tsc', t => {
  const p = project(t, {
    'src/package.json': { type: 'commonjs' },
    'src/a.ts': `import { B, inc, useA, late } from "./b.js"
import * as ns from "./b.js"
import dflt from "./d.js"
export class A { static s = 1; static make() { return new B() } }
export const x = 1, y = () => x, { p, q: [r], ...others } = { p: 3, q: [4], z: 1 }
export let live = 0
export function bump() { live++; return live }
export function f() { return x }
export namespace f { export const extra = 5 }
export import alias = f.extra
let l1 = 1, l2: number | undefined
var nested: number
export { l1, l1 as l1b, l2, nested, f as g, x as xx, B, B as BB, ns, dflt }
if (l1) var nested = 7
for (var it of [1, 2]) inc()
export { it }
for (var k = 0; k < 3; k++) ;
export { k }
export function writes() {
  l1 = 5; ++l1; const old = l1++; l1--
  l2 = old;
  [l1, l2] = [l2, l1];
  ({ l1, z: l2 = 9 } = { l1: 11, z: undefined as number | undefined })
  const { m = (l1 += 2) }: { m?: number } = {}
  return [old, m, l1++]
}
export enum E { P, Q = P + 1 }
export namespace N { export const v = E.Q }
enum E2 { Z }
export { E2 }
export default class { static hi = "hi" }
export * from "./c.js"
export { c1 as cc, default as cd } from "./c.js"
export * as cns from "./c.js"
export const call = y(), sh = { x, y, l1 }, early = useA()
console.log(late())
`,
    'src/b.ts': `import { A, x, f, live, E } from "./a.js"
import * as a from "./a.js"
export class B { }
let n = 0
export function inc() { n++ }
console.log(typeof A, typeof x, typeof f, typeof E, Object.keys(a).join())
export const useA = () => [A.name, x, f(), live, n]
export function late() { return [typeof A, x, E.Q] }
`,
    'src/c.ts': 'export const c1 = 1; export default "cdef"; export const x = "hidden"\n',
    'src/d.ts': 'export default function () { return "d" }\n',
    'src/j.js': `import { K } from "./k.js"
export const x = 1
export let cnt = 0
export function inc() { cnt++; l = l + 1 }
let l = 0
export { l, K as KK }
export class JC { static s = JC.name }
export default class { m() { return K } }
const cb = inc
cnt = 7
inc()
var { p, q } = { p: 1, q: cb }
export { p, q }
`,
    'src/k.ts': 'import * as j from "./j.js"\nexport class K { static j = Object.keys(j).join() }\n',
    'src/v.tsx': `import { W, NS } from "./w.js"
import * as React from "./react.js"
export const Tag = () => "tag"
export const view = () => <W><Tag/><NS.Q/><></></W>
`,
    'src/w.tsx': `import { view, Tag } from "./v.js"
import * as React from "./react.js"
export function W(props: { children?: any }) { return "w" }
export const NS = { Q: () => "q" }
export const make = () => [<Tag/>, view()]
`,
    'src/react.ts': `export const createElement = (type: any, props: any, ...children: any[]) => [typeof type === "function" ? type.name : type, props, ...children]
export const Fragment = "fragment"
declare global { namespace JSX { interface IntrinsicElements { [name: string]: any } interface ElementChildrenAttribute { children: {} } } }
`,
    'src/main.ts': `import * as a from "./a.js"
import * as j from "./j.js"
import { make } from "./w.js"
const show = (module: any) => console.log(Object.keys(module).sort().map(key => {
  const value = module[key]
  return key + "=" + (typeof value === "function" ? "function " + value.name : JSON.stringify(value))
}).join("\\n"))
show(a); a.bump(); console.log(a.writes()); show(a); show(j)
console.log(JSON.stringify(make()))
`
  })
  for (const options of [{ target: 'es2022' }, { target: 'es2021', useDefineForClassFields: false }]) {
    const outputs = [tsc, tsb].map((binary, i) => {
      const out = `${options.target}-${i}`
      p.write(`${out}.json`, { compilerOptions: { module: 'commonjs', moduleResolution: 'bundler', ignoreDeprecations: '6.0', strict: true,
        allowJs: true, jsx: 'react', lib: ['es2022', 'dom'], types: [], skipLibCheck: true, rootDir: 'src', outDir: out, ...options },
        include: ['src'] })
      p.run(binary, ['-p', `${out}.json`])
      return p.run(process.execPath, [`${out}/main.js`]).stdout
    })
    assert.equal(outputs[1], outputs[0], options.target)
  }
})

test('CommonJS exports made by import aliases and patterns with skipped values run', t => {
  const many = Array.from({ length: 60 }, (_, i) => `many as m${i}`).join(', ')
  const p = project(t, {
    'src/package.json': { type: 'commonjs' },
    'src/o.ts': 'export const a = 4; export class Base { base = 1 }\n',
    'src/a.ts': `export namespace N { export class K { k = 2 } export const v = 3; export function tag(this: unknown, ..._: any[]) { return this === undefined } }
export import K = N.K
export import v = N.v
export import tag = N.tag
export import o = require("./o")
export import Base = o.Base
export const mk = () => new K()
export class S extends Base { own = 1 }
export const sh = { v, K, o }, called = [o.a, tag(), tag\`x\`, typeof K, mk().k]
export { v as again }
export const [first, , third] = "a-b-c".split("-"), [, second = "none", ...rest] = ["x", undefined, "y", "z"]
export const { q: [, inner] } = { q: [1, 2] }
export namespace P { export const [, two, , four] = [1, 2, 3, 4]; export const sum = two + four }
let many = 1
export { ${many} }
export const add = () => { many++; return many }
`,
    'src/main.ts': `import * as a from "./a.js"
console.log(a, new a.S(), a.mk(), a.add(), a.m0, a.m49, a.m50, a.m59)
`
  })
  for (const target of ['es2015', 'es2022', 'esnext']) {
    const outputs = [tsc, tsb].map((binary, i) => {
      const out = `${target}-${i}`
      p.write(`${out}.json`, { compilerOptions: { module: 'commonjs', moduleResolution: 'bundler', strict: true, target, types: [],
        lib: ['es2022', 'dom'], rootDir: 'src', outDir: out }, include: ['src'] })
      p.run(binary, ['-p', `${out}.json`])
      // Node finds the names that an ES module can import in the text of the output.
      p.write(`${out}/named.mjs`, `import * as a from "./a.js"
import { K, v, o, S, sh, again, first, third, second, rest, inner, P, m0, m59, add } from "./a.js"
console.log(Object.keys(a), K, v, o, new S(), sh, again, first, third, second, rest, inner, P, m0, m59, add())
`)
      return p.run(process.execPath, [`${out}/main.js`]).stdout + p.run(process.execPath, [`${out}/named.mjs`]).stdout
    })
    assert.equal(outputs[1], outputs[0], target)
  }
})

test('decorator metadata reads exported import aliases from CommonJS exports', t => {
  const p = project(t, {
    'src/package.json': { type: 'commonjs' },
    'src/o.ts': 'export class K { k = 1 }\n',
    'src/a.ts': `(Reflect as any).metadata = (key: string, value: any) => () => console.log(key, value)
const D = (..._: any[]): any => {}
namespace N { export class L {} export interface I { i: 1 } }
export import L = N.L
export import I = N.I
export import o = require("./o")
export class Own {}
export enum E { P }
export const Late = class {}; export type Late = string
@D export class A {
  constructor(a: o.K, b: L, c: I, d: Own, e: Late) {}
  @D own(x: o.K) {}
  @D static m(x: L, y: E, z: Own | undefined): L { return x }
}
`
  })
  for (const target of ['es2015', 'es2022', 'esnext']) {
    const outputs = [tsc, tsb].map((binary, i) => {
      const out = `${target}-${i}`
      p.write(`${out}.json`, { compilerOptions: { module: 'commonjs', moduleResolution: 'bundler', strict: true, target, types: [],
        experimentalDecorators: true, emitDecoratorMetadata: true, lib: ['es2022', 'dom'], rootDir: 'src', outDir: out }, include: ['src'] })
      p.run(binary, ['-p', `${out}.json`])
      return p.run(process.execPath, [`${out}/a.js`]).stdout
    })
    assert.equal(outputs[1], outputs[0], target)
  }
})

test('an unnamed default class keeps what is moved out of its body', t => {
  const d = 'const d = (n: string): any => (c: any, key?: any) => { console.log(n, typeof c, String(key)); return key ? undefined : class Swapped extends c {} };\n'
  const cases = {
    decorated: `${d}@d("x") @d("y") export default class { @d("m") m() {} static s = 1 }`,
    inside: `${d}export default @d("x") class { constructor(public a = 1) {} }`,
    members: `${d}export default class { @d("p") p() {} @d("s") static s() {} }`,
    statics: 'export default class { static a = 1; static { console.log("block", this.a) } }',
    privates: 'export default abstract class { static #p = 2; static read() { return this.#p } }',
    follows: 'export default class { static a = 1 }\n(function () { console.log("own") })()',
    taken: 'const default_1 = "mine";\nexport default class { static a = default_1 }',
    usingDecorated: `${d}using r = { [Symbol.dispose]() { console.log("disposed") } };\n@d("x") export default class { m() {} }`,
    usingStatics: 'using r = { [Symbol.dispose]() { console.log("disposed") } };\nexport default class { static a = 1; static { console.log("block", this.a) } }'
  }
  cases.check = Object.keys(cases).map(name =>
    `import * as ${name} from "./${name}.js"; { const C: any = ${name}.default; console.log("${name}", C.a, C.read?.(), Object.keys(C)) }`).join('\n')
  const p = project(t, {})
  assertSameRun(p, cases, { experimentalDecorators: true, esModuleInterop: true, lib: ['esnext', 'dom'] })
})

test('export lists drop names that are only types in ESM and CommonJS', t => {
  for (const module of ['esnext','commonjs']) for (const extra of [{},{isolatedModules:true},{verbatimModuleSyntax:true}]) {
    // isolatedModules and verbatimModuleSyntax report these re-exports, but the output still has to match.
    const strict = !!(extra.isolatedModules || extra.verbatimModuleSyntax)
    if (extra.verbatimModuleSyntax && module === 'commonjs') continue
    const model = value => `export interface I { a: 1 } export type Draft<T> = T; export const v = 1; export class C {}
      export ${value ? 'const Turn = 2' : 'type Turn = 2'}; export interface Both { a: 1 } export const Both = 5;
      export namespace N { export type Q = 1 } export default interface D { d: 1 }`
    const p = project(t,{
      'package.json': {type:module === 'esnext' ? 'module' : 'commonjs'},
      'tsconfig.json': {compilerOptions:{module,moduleResolution:'bundler',target:'es2022',types:[],rootDir:'src',outDir:'dist',
        skipLibCheck:true,declaration:true,incremental:true,...extra},include:['src/**/*.ts']},
      'src/x.ts':model(false),
      'src/direct.ts':'export { Draft, I, v, C } from "./x.js";',
      'src/imported.ts':'import { Draft as D2, v as v2 } from "./x.js"; export { D2, v2 };',
      'src/chain.ts':'export { D2 as D3, v2 as v3 } from "./imported.js"; export * from "./direct.js";',
      'src/end.ts':'import { D3, v3, I, C } from "./chain.js"; export { D3, v3, I as default, C };',
      'src/both.ts':'export { Both, N } from "./x.js"; export { default as D } from "./x.js";',
      'src/shadow.ts':'import { I } from "./x.js"; const I = 1; export { I };',
      'src/local.ts':'interface P {} const P = 1; interface Q {} export { P, Q as default };',
      'src/turn.ts':'export { Turn, v } from "./x.js";',
      'src/empty.ts':'export { I } from "./x.js";',
      'src/typed.ts':'import type { C } from "./x.js"; export { C }; export type * as ns from "./x.js";',
      'src/typedchain.ts':'export { C, ns } from "./typed.js"; export { v } from "./x.js";',
      'src/star.ts':'export type * from "./x.js";',
      'src/starchain.ts':'export { v } from "./star.js"; export { C } from "./x.js";',
      'src/alias.ts':'import { N } from "./x.js"; import K = N.Q; export { K }; export const g = 1;',
      'src/aliaschain.ts':'export { K, g } from "./alias.js";'
    })
    const compare = () => {
      // A clean build, because tsc leaves re-exporting files stale in incremental isolatedModules builds.
      spawnSync(tsc,['-p','.', '--outDir','ref','--incremental','false'],{cwd:p.cwd})
      spawnSync(tsb,['-p','.'],{cwd:p.cwd,env:{...process.env,TSB_LIB_DIR:libs}})
      const loadAll = (dir, names) => {
        const [type, expr] = module === 'esnext' ? ['module', 'await import'] : ['commonjs', 'require']
        const script = `const names=${JSON.stringify(names)};const out={};for(const n of names){try{out[n]=JSON.stringify(Object.keys(${expr}("./${dir}/"+n+".js")).sort())}catch{out[n]="error"}}console.log(JSON.stringify(out))`
        const r = spawnSync(process.execPath, [`--input-type=${type}`, '-e', script], { cwd: p.cwd, encoding: 'utf8' })
        assert.equal(r.status, 0, r.stderr)
        return JSON.parse(r.stdout)
      }
      // verbatimModuleSyntax keeps every name, so only files whose names all exist can load.
      const names = extra.verbatimModuleSyntax ? ['direct','imported','turn','empty','typedchain']
        : ['direct','imported','chain','end','both','shadow','local','turn','empty','typed','typedchain','star','starchain','alias','aliaschain']
      const wants = loadAll('ref', names)
      const gots = loadAll('dist', names)
      for (const name of names) {
        const want = wants[name]
        assert.equal(gots[name], want, `${module} ${JSON.stringify(extra)} ${name}`)
        if (!strict) assert.notEqual(want, 'error', name)
      }
    }
    compare()
    if (extra.isolatedModules) {
      // A full program knows that these names are types. It reports each one, and still drops it.
      const args = ['-p','.', '--noEmit','--pretty','false']
      const reported = text => (text.match(/^src\/direct\.ts.*TS1205/gm) ?? []).length
      assert.equal(reported(p.run(tsc,args,2).stdout),2)
      assert.equal(reported(p.run(tsb,args,2).stderr),2)
      assert.doesNotMatch(p.read('dist/direct.js'),/Draft|\bI\b/)
    }
    // An unchanged re-exporting file is emitted again when a type becomes a value and back.
    p.write('src/x.ts',model(true)); compare()
    p.write('src/x.ts',model(false)); compare()
  }
})

test('exports keep values that a type-only star or a CommonJS default could hide', t => {
  const cases = [
    ['star',{module:'esnext',moduleResolution:'bundler'},{
      'src/x.ts':'export class K {} export interface I {}',
      'src/types.ts':'export type * from "./x.js"; export interface O {}',
      'src/index.ts':'export * from "./types.js"; export * from "./x.js";',
      'src/swapped.ts':'export * from "./x.js"; export * from "./types.js";',
      'src/imported.ts':'import { K, I } from "./index.js"; export { K, I }; new K();',
      'src/direct.ts':'export { K, I, O } from "./swapped.js";'
    }],
    ['commonjs default',{module:'nodenext'},{
      'node_modules/dep/package.json':{name:'dep',version:'1.0.0',main:'./index.js',types:'./index.d.ts'},
      'node_modules/dep/index.js':'exports.x = 1;',
      'node_modules/dep/index.d.ts':'export default interface Dep {} export const x: number;',
      'src/d.cts':'export default interface D {} export interface E {}',
      'src/m.ts':'export default interface M {}',
      'src/imported.ts':'import D, { E } from "./d.cjs"; import M from "./m.js"; export { D, E, M };',
      'src/direct.ts':'export { default as D, E } from "./d.cjs"; export { default as M } from "./m.js";',
      'src/package.ts':'import Dep, { x } from "dep"; export { Dep, x }; export { default } from "dep";',
      'src/chain.ts':'export { D, E, M } from "./imported.js"; export { Dep } from "./package.js";',
      'src/typed.ts':'import type D from "./d.cjs"; export { D };'
    }]
  ]
  for (const [label,options,files] of cases) for (const verbatimModuleSyntax of [false,true]) {
    const p = project(t,{'package.json':{type:'module'},
      'tsconfig.json':{compilerOptions:{...options,verbatimModuleSyntax,target:'es2022',types:[],rootDir:'src',outDir:'dist',skipLibCheck:true},include:['src']},
      ...files})
    spawnSync(tsc,['-p','.','--outDir','ref'],{cwd:p.cwd})
    spawnSync(tsb,['-p','.'],{cwd:p.cwd,env:{...process.env,TSB_LIB_DIR:libs}})
    const load = (dir,name) => {
      const r = spawnSync(process.execPath,['--input-type=module','-e',
        `console.log(JSON.stringify(Object.keys(await import("./${dir}/${name}.js")).sort()))`],{cwd:p.cwd,encoding:'utf8'})
      return r.status ? 'error' : r.stdout
    }
    for (const file of Object.keys(files)) {
      if (!/^src\/\w+\.ts$/.test(file)) continue
      const name = file.slice(4,-3), want = load('ref',name)
      // verbatimModuleSyntax keeps the names of types, which it reports. Those files cannot load.
      if (verbatimModuleSyntax && want === 'error') continue
      assert.equal(load('dist',name),want,`${label} ${name} verbatimModuleSyntax=${verbatimModuleSyntax}`)
      assert.notEqual(want,'error',`${label} ${name}`)
    }
  }
})

test('a local value that shares the name of an imported type is used and exported', t => {
  const named = 'import { I } from "./x.js"; ', typed = 'import type { I } from "./x.js"; '
  const files = {
    named:named + 'const I = 4; export default I;',
    defaulted:'import I from "./x.js"; const I = 5; export default I;',
    list:named + 'const I = 6; export type { I }; export const r = I;',
    called:named + 'function I() { return typeof this } export const r = I(), o = { I }.I === I;',
    read:named + 'const I = { p: 7 }; export const r = I.p, t = `${I.p}`; export const own: I = { a: 1 };',
    written:named + 'let I = 1; I++; I += 2; export const r = I; export { I };',
    beside:'import { I, v } from "./x.js"; const I = v + 1; export { I, v };',
    type:typed + 'const I = 8; export { I };',
    item:'import { type I } from "./x.js"; const I = 9; export { I, I as twice };',
    typedefault:typed + 'const I = 10; export default I;',
    typeddefault:'import type I from "./x.js"; function I() {} export { I };',
  }
  for (const module of ['esnext','commonjs']) for (const minify of [false,true]) {
    const p = project(t,{
      'package.json':{type:module === 'esnext' ? 'module' : 'commonjs'},
      'tsconfig.json':{compilerOptions:{module,moduleResolution:'bundler',target:'es2022',types:[],noImplicitThis:false,allowJs:true,jsx:'react',rootDir:'src',outDir:'dist'},include:['src']},
      'src/x.ts':'export interface I { a: 1 } export default interface D { d: 1 } export const v = 1;',
      // An ES module keeps the import in JavaScript, so only CommonJS output can load.
      ...(module === 'commonjs' && {'src/element.jsx':`import { I, v } from "./x.js";
        const React = { createElement: (type, props) => type(props) }; const I = p => p.a + v; export const r = <I a={1} />;`}),
      ...Object.fromEntries(Object.entries(files).map(([name,text]) => ['src/'+name+'.ts',text])),
    })
    p.run(tsc,['-p','.','--outDir','ref'])
    p.run(tsb,['-p','.',...(minify ? ['--minify'] : [])])
    const load = module === 'esnext' ? 'await import' : 'require'
    const show = dir => p.run(process.execPath,['-e',`(async () => {
      for (const name of ${JSON.stringify(module === 'commonjs' ? [...Object.keys(files),'element'] : Object.keys(files))}) {
        const m = { ...${load}('./${dir}/' + name + '.js') }
        console.log(name, JSON.stringify(m, (k, v) => typeof v === 'function' ? 'function' : v))
      }
    })()`]).stdout
    assert.equal(show('dist'),show('ref'),`${module} ${minify}`)
  }
})

test('ambient module patterns match like tsc across files', t => {
  const p = project(t, {
    'tsconfig.json': {compilerOptions:{target:'es2022',module:'esnext',moduleResolution:'bundler',strict:true,types:[],declaration:true,rootDir:'src',outDir:'dist'},include:['src']},
    // The first of two equally long patterns wins, in the order of the files.
    'src/patterns.d.ts': `declare module "*.svg" { const url: "svg"; export default url }
declare module "icons/*.svg" { const url: "icon"; export default url; export interface Size { w: number } }
declare module "icons/*" { const url: "any icon"; export default url }
declare module "icons/exact.svg" { const url: "exact"; export default url }
declare module "tie*" { const v: 1; export default v }
declare module "*.raw";`,
    'src/early.d.ts': 'declare module "tie*.x" { const v: 2; export default v }',
    'src/real.svg.ts': 'const url = "file" as const; export default url;',
    // Each `0` makes an error that names the type of the module found.
    'src/uses.ts': `import plain from "./logo.svg"
import icon, { type Size } from "icons/a.svg"
import folder from "icons/a.png"
import exact from "icons/exact.svg"
import file from "./real.svg"
import tie from "tie.x"
import raw, { anything } from "./text.raw"
import { missing } from "icons/b.svg"
import none from "./logo.png"
import short from "icons/.sv"
export const a: 0 = plain, b: 0 = icon, c: 0 = folder, d: 0 = exact, e: 0 = file, f: 0 = tie
export const size: Size = { w: "" }
export const texts: string[] = [raw, anything, missing, none, short]
export type Found = import("icons/c.svg").Size
export const lazy: Promise<{ default: 0 }> = import("icons/d.svg")`,
    'src/again.ts': 'export { default as icon, type Size } from "icons/a.svg"; export * as all from "./other.svg";',
    'src/last.ts': 'import { icon, all, type Size } from "./again"; const n: 0 = icon, m: 0 = all.default; export const s: Size = { w: n + m }',
  })
  const places = text => text.split('\n').flatMap(line => line.match(/^\S+\(\d+,\d+\): error TS\d+/) ?? []).sort()
  const actual = p.run(tsb, ['-p','.','--noEmit'], 2).stderr
  const expected = p.run(tsc, ['-p','.','--noEmit','--pretty','false'], 2).stdout
  assert.deepEqual(places(actual), places(expected))
  for (const value of ['"svg"','"icon"','"any icon"','"exact"','"file"','2'])
    for (const output of [actual, expected]) assert.ok(output.includes(`Type '${value}' is not assignable to type '0'`), value + '\n' + output)

  // Declarations keep the import and name the pattern of a whole module.
  const good = project(t, {
    'tsconfig.json': p.read('tsconfig.json'),
    'src/patterns.d.ts': p.read('src/patterns.d.ts'),
    'src/a.ts': 'import { type Size } from "icons/a.svg"; export const size = (s: Size) => s; export const lazy = import("icons/b.svg");',
  })
  good.run(tsc, ['-p','.','--outDir','ref'])
  good.run(tsb, ['-p','.'])
  assert.equal(good.read('dist/a.d.ts'), good.read('ref/a.d.ts'))

  // Shorthand ambient module forms and attributed/plain pattern coexistence match tsc.
  const sh = project(t, {
    'tsconfig.json': {compilerOptions:{target:'es2022',module:'commonjs',strict:true,types:[],noEmit:true},include:['src']},
    'src/a.d.ts': `declare module "*.raw";
declare module "*.json" /* comment */ with { type: "json" } { const v: "attr"; export default v }
declare module "*.json" { const v: "plain"; export default v }
declare module "sh-first";
declare module "body-first" { export const n: number }`,
    'src/b.d.ts': `declare module "sh-first" { export const n: number }
declare module "body-first";`,
    'src/use.ts': `import * as ns from "./a.raw"
import req = require("./b.raw")
import json from "./data.json"
import shDef, { n as shN, missing as shMissing } from "sh-first"
import { n as bodyN, missing as bodyMissing } from "body-first"
export * as reNs from "./c.raw"
export const dyn: Promise<number> = import("./d.raw")
export type Bad = import("./e.raw")
export type Ok = typeof import("./f.raw")
export type Missing = import("./g.raw").Nope
export const vals: string[] = [ns, req, shDef, shN, shMissing]
export const j: 0 = json
export const b: string = bodyN
export const m = bodyMissing`,
  })
  const shActual = sh.run(tsb, ['-p','.','--noEmit'], 2).stderr
  const shExpected = sh.run(tsc, ['-p','.','--noEmit','--pretty','false'], 2).stdout
  assert.deepEqual(places(shActual), places(shExpected))
  for (const output of [shActual, shExpected]) {
    assert.ok(output.includes("Type '\"plain\"' is not assignable to type '0'"), output)
    assert.ok(output.includes('TS1340'), output)
    assert.ok(output.includes('TS2694'), output)
  }
})
