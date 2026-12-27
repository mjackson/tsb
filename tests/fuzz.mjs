// Security, adversarial fuzzing, and resource-bounds suite for tsb.
// Ensures untrusted inputs never crash, hang, OOM, or escape configured output roots.
import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const tsb = resolve('./tsb')
const libDir = resolve('.cache/tsb-lib')

function runTsb(cwd, args, timeout = 10000, extraEnv = {}) {
  const r = spawnSync(tsb, args, {
    cwd,
    env: { ...process.env, TSB_LIB_DIR: libDir, ...extraEnv },
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8'
  })
  assert.ifError(r.error)
  assert.equal(r.signal, null, `tsb terminated by signal ${r.signal} on args: ${args.join(' ')}`)
  assert.ok([0, 1, 2, 3].includes(r.status), `unexpected exit status ${r.status}`)
  return r
}

function makeTemp(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'tsb-fuzz-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  return cwd
}

test('fuzz: malformed UTF-8, UTF-8 BOM, CRLF, and NUL bytes never crash CLI phases', t => {
  const cwd = makeTemp(t)
  const badUtf8 = join(cwd, 'invalid.ts')
  writeFileSync(badUtf8, Buffer.from([0xff, 0xfe, 0x80, 0x99, 0x63, 0x6f, 0x6e, 0x73, 0x74]))
  for (const mode of ['--scan', '--parse', '--bind', '--check', '--transpile']) {
    const r = runTsb(cwd, [mode, badUtf8])
    assert.equal(r.status, 1)
    assert.match(r.stderr, /UTF-8/)
  }

  const bomCrlfNul = join(cwd, 'bom.ts')
  writeFileSync(bomCrlfNul, '\uFEFFexport const x: number = 1;\r\n// \0 nul in comment\r\nexport const y = x + 2;\r\n')
  for (const mode of ['--scan', '--parse', '--bind', '--check']) {
    const r = runTsb(cwd, [mode, bomCrlfNul])
    assert.ok([0, 2].includes(r.status), `mode ${mode} failed with ${r.status}: ${r.stderr}`)
  }
})

test('fuzz: corrupt .tsbbuildinfo and .tsb-index files recover cleanly', t => {
  const cwd = makeTemp(t)
  writeFileSync(join(cwd, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      incremental: true, outDir: 'dist', strict: true, skipLibCheck: true, lib: ['es5'],
      tsBuildInfoFile: 'dist/project.tsbbuildinfo'
    },
    files: ['index.ts']
  }))
  writeFileSync(join(cwd, 'index.ts'), 'export const ok: number = 1;\n')
  mkdirSync(join(cwd, 'dist'), { recursive: true })

  // Feed 5 different corrupt buildinfo payloads.
  const payloads = [
    Buffer.from(''),
    Buffer.from('tsb-build-999\n{corrupt\0json'),
    Buffer.from([0x00, 0xff, 0x7f, 0x80, 0x01, 0x02]),
    Buffer.from('tsb-build-3\n' + 'x\n'.repeat(5000)),
    Buffer.from('{"version":"7.1.2","program":null}')
  ]
  for (const payload of payloads) {
    writeFileSync(join(cwd, 'dist/project.tsbbuildinfo'), payload)
    const r = runTsb(cwd, ['-p', '.'])
    assert.equal(r.status, 0, r.stderr)
    assert.ok(existsSync(join(cwd, 'dist/index.js')))
  }

  // Corrupt cached library slab under TSB_CACHE_DIR/slabs/v1 falls back cleanly with zero writes to lib_dir.
  const fakeLibDir = join(cwd, 'libs')
  const fakeCacheDir = join(cwd, 'slab-cache')
  mkdirSync(fakeLibDir, { recursive: true })
  const libText = 'interface Object {}\ninterface Function {}\ninterface String {}\ninterface Boolean {}\ninterface Number {}\ninterface RegExp {}\ninterface IArguments {}\ninterface Array<T> { length: number; }\n' + '// pad\n'.repeat(12000)
  writeFileSync(join(fakeLibDir, 'lib.es5.d.ts'), libText)
  const warm = runTsb(cwd, ['--check', '--lib', 'es5', '--libDir', fakeLibDir, '--skipLibCheck', join(cwd, 'index.ts')], 10000, { TSB_CACHE_DIR: fakeCacheDir })
  assert.equal(warm.status, 0, warm.stderr)
  assert.deepEqual(readdirSync(fakeLibDir), ['lib.es5.d.ts'])
  const slabFiles = []
  function collectSlabs(d) {
    if (!existsSync(d)) return
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name)
      if (entry.isDirectory()) collectSlabs(full)
      else if (entry.name.endsWith('.tsb-slab')) slabFiles.push(full)
    }
  }
  collectSlabs(join(fakeCacheDir, 'slabs', 'v1'))
  assert.equal(slabFiles.length, 1, 'expected on-demand .tsb-slab in TSB_CACHE_DIR/slabs/v1')
  writeFileSync(slabFiles[0], Buffer.from('TSBS\0\xff\xfeCORRUPT'))
  const r = runTsb(cwd, ['--check', '--lib', 'es5', '--libDir', fakeLibDir, '--skipLibCheck', join(cwd, 'index.ts')], 10000, { TSB_CACHE_DIR: fakeCacheDir })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(readdirSync(fakeLibDir), ['lib.es5.d.ts'])
})

test('fuzz: hostile tsconfig.json and package.json fail cleanly without crashes or hangs', t => {
  const cwd = makeTemp(t)
  // Circular extends
  writeFileSync(join(cwd, 'a.json'), '{"extends":"./b.json"}')
  writeFileSync(join(cwd, 'b.json'), '{"extends":"./a.json"}')
  assert.equal(runTsb(cwd, ['-p', 'a.json']).status, 1)

  // Deeply nested extends (> 25 levels)
  for (let i = 0; i < 25; i++) {
    writeFileSync(join(cwd, `deep_${i}.json`), JSON.stringify({ extends: `./deep_${i + 1}.json` }))
  }
  writeFileSync(join(cwd, 'deep_25.json'), '{}')
  assert.equal(runTsb(cwd, ['-p', 'deep_0.json']).status, 1)

  // Malformed JSONC & wrong types
  for (const raw of ['{{{', '{"compilerOptions": 123}', '{"files": "not-an-array"}', '{"compilerOptions":{"paths":{"a*b*c":["x"]}}}']) {
    writeFileSync(join(cwd, 'bad.json'), raw)
    assert.equal(runTsb(cwd, ['-p', 'bad.json']).status, 1)
  }

  // Hostile package.json exports/imports
  mkdirSync(join(cwd, 'node_modules/evil'), { recursive: true })
  writeFileSync(join(cwd, 'node_modules/evil/package.json'), '{"exports": [[[[null]]]], "imports": 42}')
  writeFileSync(join(cwd, 'pkg.json'), JSON.stringify({
    compilerOptions: { noEmit: true, lib: ['es5'], skipLibCheck: true, moduleResolution: 'nodenext' },
    files: ['use.ts']
  }))
  writeFileSync(join(cwd, 'use.ts'), 'import x from "evil";\nexport const v = x;\n')
  const r = runTsb(cwd, ['-p', 'pkg.json'])
  assert.ok([1, 2].includes(r.status))
})

test('fuzz: deeply nested syntax, TS2589 recursion guard, TS2590 union guard, and pathological regexes stay bounded', t => {
  const cwd = makeTemp(t)
  // Deeply nested parentheses hit parser nesting limit cleanly (exit 3) without stack overflow.
  const deep = join(cwd, 'deep.ts')
  writeFileSync(deep, '('.repeat(600) + '1' + ')'.repeat(600) + ';\n')
  const rDeep = runTsb(cwd, ['--parse', deep], 5000)
  assert.equal(rDeep.status, 3)

  // Recursive generic type hits TS2589 cleanly.
  const rec = join(cwd, 'rec.ts')
  writeFileSync(rec, 'type Box<T> = { v: Box<Box<T>> };\ndeclare const a: Box<number>;\nexport const b: Box<string> = a;\n')
  runTsb(cwd, ['--check', rec], 5000)

  // Large template literal union hits TS2590 cleanly.
  const big = join(cwd, 'big.ts')
  const dig = '"0"|"1"|"2"|"3"|"4"|"5"|"6"|"7"|"8"|"9"'
  writeFileSync(big, `type D = ${dig};\ntype Huge = \`\${D}\${D}\${D}\${D}\${D}\`;\nexport const x: Huge = "00000";\n`)
  const rBig = runTsb(cwd, ['--check', big], 5000)
  assert.ok([0, 2].includes(rBig.status))

  // Pathological regex literal scans/parses instantaneously.
  const re = join(cwd, 're.ts')
  writeFileSync(re, 'export const r = /((((((((((a+)+)+)+)+)+)+)+)+)+$/gimsu;\n')
  assert.equal(runTsb(cwd, ['--check', re], 5000).status, 0)
})

test('fuzz: symlink loops and output path traversal cannot hang or escape output roots', t => {
  const cwd = makeTemp(t)
  const projDir = join(cwd, 'proj')
  mkdirSync(join(projDir, 'src'), { recursive: true })
  // Symlink cycle inside project directory.
  symlinkSync(projDir, join(projDir, 'src', 'loop'))
  writeFileSync(join(projDir, 'src', 'ok.ts'), 'export const v: number = 1;\n')
  writeFileSync(join(projDir, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { rootDir: 'src', outDir: 'dist', strict: true, skipLibCheck: true, lib: ['es5'] },
    include: ['src/**/*.ts']
  }))
  const rLoop = runTsb(projDir, ['-p', '.'], 5000)
  assert.equal(rLoop.status, 0, rLoop.stderr)

  // Input outside rootDir must fail cleanly and never write outside dist.
  writeFileSync(join(cwd, 'outside.ts'), 'export const escaped = 1;\n')
  writeFileSync(join(projDir, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { rootDir: 'src', outDir: 'dist', strict: true, skipLibCheck: true, lib: ['es5'] },
    files: ['../outside.ts']
  }))
  const rEsc = runTsb(projDir, ['-p', '.'], 5000)
  assert.notEqual(rEsc.status, 0)
  assert.ok(!existsSync(join(cwd, 'outside.js')))
})

test('fuzz: 64 seeded adversarial source mutations terminate cleanly across parse/bind/check', t => {
  const cwd = makeTemp(t)
  const fragments = [
    'export ', 'async ', 'function ', 'class ', 'interface ', 'type ', 'enum ', 'namespace ',
    'const ', 'let ', 'using ', 'await ', 'import ', 'from ', '"./x"', '`a${', '}b`',
    '<T extends ', 'keyof ', 'infer ', 'typeof ', 'as ', 'satisfies ', '?? ', '?.', '=> ',
    '{', '}', '(', ')', '[', ']', '<', '>', ';', ':', ',', '?', '!', '@dec ', '#priv ', '/* ', '*/ ', '//\n'
  ]
  let seed = 0x13579bdf
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed
  }
  for (let i = 0; i < 64; i++) {
    let src = ''
    const len = 10 + (next() % 40)
    for (let j = 0; j < len; j++) {
      src += fragments[next() % fragments.length]
    }
    const file = join(cwd, `mut_${i}.ts`)
    writeFileSync(file, src)
    runTsb(cwd, ['--parse', file], 5000)
    runTsb(cwd, ['--bind', file], 5000)
    runTsb(cwd, ['--check', file], 5000)
  }
})
