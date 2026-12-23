// Standard library coverage is separate from the compiler fixture counts.
// Compare declarations before using them as inputs to the shared checker.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { buildReference, git, revision } from './upstream.mjs'

const root = 'tsc/internal/bundled/libs'
const paths = git('ls-tree', '-r', '--name-only', revision, root).trim().split('\n')
  .filter(path => basename(path).startsWith('lib') && path.endsWith('.d.ts'))
assert.equal(paths.length, 116, 'Review the standard library list when updating TypeScript')
const stages = [['parse', buildReference('parser')], ['bind', buildReference('binder')]]
const options = { encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 }
const dir = join('.cache', 'tsb-lib')
mkdirSync(dir, { recursive: true })
for (const path of [...paths, 'LICENSE.txt', 'NOTICE.txt']) {
  writeFileSync(join(dir, basename(path)), git('show', revision + ':' + path))
}
const work = mkdtempSync(join(tmpdir(), 'tsb-libraries-'))
try {
  for (const [phase, reference] of stages) {
    let passed = 0
    for (const path of paths) {
      const name = basename(path)
      const file = join(dir, name)
      const expected = execFileSync(reference, [file, name], options).trimEnd().split('\n')
      const actual = execFileSync('./tsb', ['--' + phase, file], options).trimEnd().split('\n')
      if (phase === 'bind') {
        expected.sort()
        actual.sort()
      }
      let i = expected.findIndex((line, pos) => actual[pos] !== line)
      if (i < 0 && expected.length === actual.length) {
        passed++
        continue
      }
      if (i < 0) i = expected.length
      console.error(name, phase, 'line', i + 1, 'expected', expected[i], 'got', actual[i])
      process.exitCode = 1
    }
    console.log('Standard library', phase, 'matches', passed, 'of', paths.length, 'declaration files.')
  }
  const eager = join(work, 'eager')
  mkdirSync(eager)
  let indexed = 0
  for (const path of paths) {
    const file = join(dir, basename(path))
    copyFileSync(file, join(eager, basename(path)))
    if (statSync(file).size < 65536) continue
    const data = execFileSync('./tsb', ['--index-lib', file], { ...options, encoding: 'buffer' })
    assert.ok(data.length > 24)
    writeFileSync(file + '.tsb-index', data)
    indexed++
  }
  assert.equal(indexed, 3)
  console.log('Prepared dependency indexes for', indexed, 'large libraries.')
  const checker = buildReference('checker')
  function compare(label, libs, source, skipLibCheck = true) {
    const file = join(work, 'input.ts')
    writeFileSync(file, source)
    const settings = { strict: true, target: 'es2015', lib: libs.split(','), skipLibCheck }
    const want = execFileSync(checker, [file, 'input.ts', JSON.stringify(settings)], options)
    const flags = skipLibCheck ? ['--skipLibCheck'] : []
    const got = spawnSync('./tsb', ['--types', '--lib', libs, ...flags, file], options)
    assert.equal(got.status, /^(?:error|syntax) /m.test(want) ? 2 : 0, got.stderr)
    assert.equal(got.stderr, '', label)
    assert.deepEqual(got.stdout.trimEnd().split('\n').sort(), want.trimEnd().split('\n').sort(), label)
    const plain = spawnSync('./tsb', ['--types', '--lib', libs, '--libDir', eager, ...flags, file], options)
    assert.equal(plain.status, got.status, plain.stderr)
    assert.equal(plain.stdout, got.stdout, 'index must preserve types and diagnostics for ' + label)
    assert.equal(plain.stderr, got.stderr, label)
    console.log('Standard library types matched for', label)
  }
  compare('ES5 globals and methods', 'es5', `
    const m = Math.max(1, 2);
    const d = new Date();
    const t = d.getSeconds();
    const r = "name".split(",");
    const parsed = parseInt("32", 10);
    const k = Object.keys({x:1});
    const bad = Math.floor("no");`, false)
  compare('ES2015 references and generic constructors', 'es2015', `
    const x = "tsb".repeat(2);
    const y = Number.isInteger(123);
    const a = Math.trunc(0.8);
    const b = new Map<string, number>();
    const s = new Set<number>();
    const time = Promise.resolve(1);
    const d = "a".codePointAt(0);`, false)
  compare('reopened generic array methods', 'es2015', `
    const xs = [1,2,3];
    const last = xs.pop();
    const text = xs.join("-");
    const reverse = xs.reverse();
    const i = xs.indexOf(1);
    const first = xs.shift();
    const wrong = xs.push("a");`)
  compare('typed arrays, element errors and a forward-declared type guard', 'es2022', `
    const source = new Uint8Array([0xEF, 0xBF, 0xBD]);
    const ready: Uint8Array<ArrayBuffer> = new Uint8Array(4);
    const byte = source[0];
    const bad = new Uint8Array([1, "bad", "no"]);
    function slice(input: ArrayBuffer | ArrayBufferView) {
      if (ArrayBuffer.isView(input)) {
        const offset = input.byteOffset;
        return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
      }
      return new Uint8Array(input);
    }`)
  compare('DOM overloads and argument types', 'es2015,dom', `
    const title = document.title;
    const heading = document.getElementById('heading');
    const link = document.createElement("a");
    const text = document.createTextNode('hello');
    const q = document.querySelector('button');
    const store = window.localStorage;
    const r = fetch('/api');
    const timer = setTimeout(() => {}, 100);
    const bad = document.getElementById(123);`, false)
  compare('transitive DOM members and missing properties', 'es2015,dom', `
    const link = document.createElement("a");
    const address = link.href;
    const size = link.children.length;
    const color = link.style.color;
    const assign: number = address;
    const missing = link.notARealField;`)
  compare('global object lookups and the Window intersection', 'es2015,dom', `
    var declared = 1;
    const hidden = 2;
    function twice(x: number) { return 2 * x; }
    const env = globalThis;
    const loc = globalThis.location.origin;
    const n = globalThis.declared;
    const w = globalThis.window;
    const storage = window.localStorage;
    const wrong = globalThis.twice('no');
    const unknownName = env.notARealGlobal;
    const indexed = env["notARealGlobal"];
    const local = globalThis.hidden;
    const localKey = globalThis["hidden"];`)
  compare('ESNext global iterator augmentation', 'esnext', `
    const list = [1, 2, 3];
    const xs = list.values();
    const doubled = xs.map(x => x * 2);
    const first = xs.take(2);
    const bad = xs.take("abc");`, false)

  compare('iterable abbreviations and explicit iterator defaults', 'esnext', `
    declare const it: IterableIterator<number>;
    declare const full: IterableIterator<number, any, any>;
    declare const gen: Generator<number>;
    declare const explicit: Generator<number, any, any>;
    declare const obj: IteratorObject<string>;
    declare const asyncIt: AsyncIterableIterator<string>;
    interface Item<T, U = string> { t: T, u: U }
    declare const custom: Item<1>;`, false)

  // Reuse an old index with changed contents and inject a syntax error
  // into an otherwise unused declaration. skipLibCheck must still report it.
  const changed = join(eager, 'lib.es5.d.ts')
  const stale = changed + '.tsb-index'
  copyFileSync(join(dir, 'lib.es5.d.ts.tsb-index'), stale)
  writeFileSync(changed, '\ninterface Broken { value: }\n', {flag:'a'})
  const probe = join(work, 'probe.ts')
  writeFileSync(probe, 'const ok = true;')
  const staleRun = spawnSync('./tsb', ['--check', '--lib', 'es5', '--libDir', eager, '--skipLibCheck', probe], options)
  assert.equal(staleRun.status, 2, staleRun.stderr)
  assert.match(staleRun.stderr, /lib\.es5\.d\.ts.*error TS1110/)

  // A declaration fragment can depend on types supplied by other libraries.
  // Exercise the loader for every selectable name with a self-contained
  // application, independently of the semantic examples above.
  const smoke = join(work, 'load.ts')
  writeFileSync(smoke, 'const answer = 42;')
  const selectable = paths.filter(path => basename(path) !== 'lib.d.ts')
  for (const path of selectable) {
    const name = basename(path).slice(4, -5)
    const output = execFileSync('./tsb', ['--types', '--lib', name, '--skipLibCheck', smoke], options)
    assert.equal(output, 'inferred 6 12 42\n', name)
  }
  console.log('Loaded', selectable.length, 'named standard libraries.')

  // Every aggregate target is a complete declaration graph. Verify that
  // library diagnostics remain enabled, including a negative control.
  const graphs = paths.filter(path => path.endsWith('.full.d.ts')).map(path => basename(path).slice(4,-5))
  graphs.push('esnext,webworker')
  for (const name of graphs) {
    const output = execFileSync('./tsb', ['--types','--lib',name,smoke],options)
    assert.equal(output, 'inferred 6 12 42\n', name)
  }
  const invalid = join(work, 'invalid.d.ts')
  writeFileSync(invalid, 'interface Parent { name: string }\ninterface Child extends Parent { name: number }')
  const negative = spawnSync('./tsb', ['--check','--lib','esnext.full', invalid],options)
  assert.equal(negative.status,2,negative.stderr)
  assert.match(negative.stderr, /invalid\.d\.ts\(2,11\): error TS2430/)
  console.log('Full declaration checks passed on', graphs.length, 'graphs and rejected an invalid extension.')
} finally {
  rmSync(work, { recursive: true, force: true })
}
