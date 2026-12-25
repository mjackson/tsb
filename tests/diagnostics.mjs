// Verify exact diagnostic codes, line/column spans, ordering, message wording,
// and relatedInformation chains against the pinned TypeScript 7.1.2 oracle.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const tsb = resolve('tsb')
const tsgo = resolve('.cache/oracle/node_modules/.bin/tsc')
const ansi = /\u001b\[[0-9;]*m/g

function runBoth(files, options = { strict: true, noEmit: true }, pretty = false) {
  const dir = mkdtempSync(join(tmpdir(), 'tsb-diags-'))
  try {
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: options }))
    for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source)
    const args = ['-p', join(dir, 'tsconfig.json'), '--pretty', pretty ? 'true' : 'false']
    const a = spawnSync(tsgo, args, { encoding: 'utf8', cwd: dir })
    const b = spawnSync(tsb, args, { encoding: 'utf8', cwd: dir })
    return {
      tsgoStatus: a.status,
      tsbStatus: b.status,
      tsgoOut: (a.stdout + a.stderr).replace(ansi, ''),
      tsbOut: (b.stdout + b.stderr).replace(ansi, ''),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function parsePlain(output) {
  const rows = []
  for (const line of output.split('\n')) {
    const m = line.match(/([^/\\(]+)\((\d+),(\d+)\): error TS(\d+): (.+)$/)
    if (m) rows.push({ file: m[1], line: Number(m[2]), col: Number(m[3]), code: Number(m[4]), message: m[5] })
  }
  return rows
}

function parseRelated(output) {
  const rows = []
  for (const line of output.split('\n')) {
    const m = line.match(/^\s+.*?([^/\\:\s]+):(\d+):(\d+) - (.+)$/)
    if (m) rows.push({ file: m[1], line: Number(m[2]), col: Number(m[3]), message: m[4] })
  }
  return rows
}

const cases = [
  ['primitive assignment mismatch (TS2322)', 'const x: number = "hello";\n'],
  ['missing required property (TS2741)', 'interface User { id: number; email: string; }\nconst u: User = { id: 1 };\n'],
  ['excess property in object literal (TS2353)', 'interface Point { x: number; }\nconst p: Point = { x: 1, y: 2 };\n'],
  ['missing function argument (TS2554)', 'function add(a: number, b: number) { return a + b; }\nadd(1);\n'],
  ['too many function arguments (TS2554)', 'function id(x: number) { return x; }\nid(1, 2);\n'],
  ['argument type mismatch (TS2345)', 'function greet(name: string) { return name; }\ngreet(42);\n'],
  ['missing property on type (TS2339)', 'const obj = { a: 1 };\nobj.b;\n'],
  ['cannot find name (TS2304)', 'const y = missingName;\n'],
  ['readonly property write (TS2540)', 'interface Config { readonly port: number; }\ndeclare const c: Config;\nc.port = 8080;\n'],
  ['private member access (TS2341)', 'class Secret { private key = 1; }\nnew Secret().key;\n'],
  ['protected member access (TS2445)', 'class Base { protected x = 1; }\nnew Base().x;\n'],
  ['block-scoped variable before declaration (TS2448)', 'console.log(late);\nconst late = 1;\n'],
  ['implicit any parameter (TS7006)', 'function f(x) { return x; }\n'],
  ['missing override modifier (TS4114)', 'class A { m() {} }\nclass B extends A { m() {} }\n', { strict: true, noEmit: true, noImplicitOverride: true }],
  ['redeclare block-scoped variable (TS2451)', 'const dup = 1;\nconst dup = 2;\n'],
  ['unused @ts-expect-error directive (TS2578)', '// @ts-expect-error\nconst ok: number = 1;\n'],
  ['uninitialized class property (TS2564)', 'class Box { value: string; }\n'],
  ['generic constraint violation (TS2344)', 'type OnlyNum<T extends number> = T;\ntype Bad = OnlyNum<string>;\n'],
  ['not callable expression (TS2349)', 'const n = 123;\nn();\n'],
  ['syntax error ordering and message', 'const x: = 1;\n'],
]

for (const [name, source, options] of cases) {
  test(`exact diagnostic parity: ${name}`, () => {
    const res = runBoth({ 'index.ts': source }, options ?? { strict: true, noEmit: true }, false)
    assert.notEqual(res.tsgoStatus, 0, 'oracle must report error')
    assert.notEqual(res.tsbStatus, 0, 'tsb must report error')
    const want = parsePlain(res.tsgoOut)
    const got = parsePlain(res.tsbOut)
    assert.deepEqual(got, want)
  })
}

test('exact relatedInformation chains in pretty mode (TS2741, TS2554, TS2448)', () => {
  const source = [
    'interface User { id: number; email: string; }',
    'const u: User = { id: 1 };',
    'function pair(a: number, b: string) { return a + b.length; }',
    'pair(1);',
    'const early = later;',
    'const later = 10;',
    '',
  ].join('\n')
  const res = runBoth({ 'index.ts': source }, { strict: true, noEmit: true }, true)
  const want = parseRelated(res.tsgoOut)
  const got = parseRelated(res.tsbOut)
  assert.ok(want.length >= 3, 'expected at least 3 relatedInformation entries from tsgo')
  assert.deepEqual(got, want)
})

function runTsb(files, args, options = { strict: true, noEmit: true }, env = process.env) {
  const dir = mkdtempSync(join(tmpdir(), 'tsb-fmt-'))
  try {
    if (options !== null) {
      writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: options }))
    }
    for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source)
    return spawnSync(tsb, args, { encoding: 'utf8', cwd: dir, env })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('CLI --diagnosticsFormat and --format modes (json, sarif, pretty, compact, invalid/empty)', () => {
  const source = [
    'interface User { id: number; email: string; }',
    'const u: User = { id: 1 };',
    'const n: number = "oops";',
    '',
  ].join('\n')

  // --format json
  const jsonRes = runTsb({ 'index.ts': source }, ['-p', 'tsconfig.json', '--format', 'json'])
  assert.equal(jsonRes.status, 2)
  assert.equal(jsonRes.stderr, '')
  const jsonItems = JSON.parse(jsonRes.stdout)
  assert.equal(jsonItems.length, 2)
  assert.equal(jsonItems[0].code, 2741)
  assert.equal(jsonItems[0].severity, 'error')
  assert.equal(jsonItems[0].position.line, 2)
  assert.equal(jsonItems[0].position.column, 7)
  assert.equal(jsonItems[0].related.length, 1)
  assert.equal(jsonItems[1].code, 2322)
  assert.equal(jsonItems[1].related.length, 0)

  // --diagnosticsFormat=sarif
  const sarifRes = runTsb({ 'index.ts': source }, ['-p', 'tsconfig.json', '--diagnosticsFormat=sarif'])
  assert.equal(sarifRes.status, 2)
  assert.equal(sarifRes.stderr, '')
  const sarif = JSON.parse(sarifRes.stdout)
  assert.equal(sarif.version, '2.1.0')
  assert.equal(sarif.$schema, 'https://json.schemastore.org/sarif-2.1.0.json')
  assert.equal(sarif.runs[0].columnKind, 'utf16CodeUnits')
  assert.equal(sarif.runs[0].tool.driver.name, 'tsb')
  assert.deepEqual(sarif.runs[0].tool.driver.rules.map(r => r.id), ['TS2741', 'TS2322'])
  assert.equal(sarif.runs[0].results.length, 2)
  assert.equal(sarif.runs[0].results[0].relatedLocations.length, 1)
  assert.equal(sarif.runs[0].results[1].relatedLocations, undefined)

  // --format pretty (honors NO_COLOR when --pretty is not explicitly set)
  const prettyNoColor = runTsb(
    { 'index.ts': source },
    ['-p', 'tsconfig.json', '--format', 'pretty'],
    { strict: true, noEmit: true },
    { ...process.env, NO_COLOR: '1' },
  )
  assert.equal(prettyNoColor.status, 2)
  assert.ok(!prettyNoColor.stderr.includes('\u001b['))
  assert.match(prettyNoColor.stderr, /index\.ts:2:7 - error TS2741:/)
  assert.match(prettyNoColor.stderr, /Found 2 errors in 1 file\./)

  // --format compact includes indented related entries
  const compactRes = runTsb({ 'index.ts': source }, ['-p', 'tsconfig.json', '--format', 'compact'])
  assert.equal(compactRes.status, 2)
  assert.match(compactRes.stderr, /index\.ts\(2,7\): error TS2741:/)
  assert.match(compactRes.stderr, /\n  .*index\.ts\(1,30\): 'email' is declared here\./)

  // Invalid and empty format values fail with exit code 1
  for (const badArgs of [['-p', 'tsconfig.json', '--format='], ['-p', 'tsconfig.json', '--diagnosticsFormat='], ['-p', 'tsconfig.json', '--format', 'xml']]) {
    const bad = runTsb({ 'index.ts': 'export const ok = 1;\n' }, badArgs)
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, /Unknown diagnostics format/)
  }

  // --check mode with --format json and --format pretty --pretty=false
  const checkJson = runTsb({ 'a.ts': 'const x: number = "bad";\n' }, ['--check', '--format', 'json', 'a.ts'], null)
  assert.equal(checkJson.status, 2)
  const checkItems = JSON.parse(checkJson.stdout)
  assert.equal(checkItems.length, 1)
  assert.equal(checkItems[0].code, 2322)

  const checkPrettyPlain = runTsb({ 'a.ts': 'const x: number = "bad";\n' }, ['--check', '--format', 'pretty', '--pretty=false', 'a.ts'], null)
  assert.equal(checkPrettyPlain.status, 2)
  assert.ok(!checkPrettyPlain.stderr.includes('\u001b['))
  assert.match(checkPrettyPlain.stderr, /a\.ts:1:7 - error TS2322:/)
})

test('CLI incremental cache-hit and --noLib structured JSON/SARIF output', () => {
  // Incremental cache hit still emits valid empty JSON/SARIF on stdout.
  const dir = mkdtempSync(join(tmpdir(), 'tsb-inc-fmt-'))
  try {
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { strict: true, incremental: true, outDir: 'dist' },
      files: ['ok.ts'],
    }))
    writeFileSync(join(dir, 'ok.ts'), 'export const value: number = 1;\n')
    const first = spawnSync(tsb, ['-p', 'tsconfig.json'], { encoding: 'utf8', cwd: dir })
    assert.equal(first.status, 0)

    const cachedJson = spawnSync(tsb, ['-p', 'tsconfig.json', '--format', 'json'], { encoding: 'utf8', cwd: dir })
    assert.equal(cachedJson.status, 0)
    assert.deepEqual(JSON.parse(cachedJson.stdout), [])

    const cachedSarif = spawnSync(tsb, ['-p', 'tsconfig.json', '--format', 'sarif'], { encoding: 'utf8', cwd: dir })
    assert.equal(cachedSarif.status, 0)
    const sarif = JSON.parse(cachedSarif.stdout)
    assert.equal(sarif.version, '2.1.0')
    assert.deepEqual(sarif.runs[0].results, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // --noLib reports TS2318 in JSON and SARIF without leaking plain text to stderr.
  const noLibJson = runTsb(
    { 'app.ts': 'const answer = 42;\n' },
    ['-p', 'tsconfig.json', '--format', 'json'],
    { strict: true, noEmit: true, noLib: true },
  )
  assert.equal(noLibJson.status, 2)
  assert.equal(noLibJson.stderr, '')
  const items = JSON.parse(noLibJson.stdout)
  assert.ok(items.length > 0 && items.every(d => d.code === 2318))

  const noLibSarif = runTsb(
    { 'app.ts': 'const answer = 42;\n' },
    ['-p', 'tsconfig.json', '--format', 'sarif'],
    { strict: true, noEmit: true, noLib: true },
  )
  assert.equal(noLibSarif.status, 2)
  assert.equal(noLibSarif.stderr, '')
  const ns = JSON.parse(noLibSarif.stdout)
  assert.ok(ns.runs[0].results.length > 0 && ns.runs[0].results.every(r => r.ruleId === 'TS2318'))
})

test('CLI tsb lint reports type-aware and syntax/binder rules across pretty, compact, json, and sarif', () => {
  const source = [
    'async function fetchValue(): Promise<number> {',
    '  return 1;',
    '}',
    'export async function demo(x: any): Promise<number> {',
    '  let count = 1;',
    '  fetchValue();',
    '  const sync = await count;',
    '  // tsb-disable-next-line no-debugger',
    '  debugger;',
    '  if (sync == 1) {',
    '    const unused = 2;',
    '  }',
    '  return x;',
    '}',
    '',
  ].join('\n')

  const jsonRes = runTsb(
    { 'index.ts': source },
    ['lint', '-p', 'tsconfig.json', '--format', 'json'],
    { strict: true, noEmit: true, target: 'ES2022', module: 'ESNext' },
  )
  assert.equal(jsonRes.status, 2)
  assert.equal(jsonRes.stderr, '')
  const items = JSON.parse(jsonRes.stdout)
  const rules = items.map(item => item.rule)
  assert.ok(rules.includes('prefer-const'), `expected prefer-const in ${rules}`)
  assert.ok(rules.includes('no-floating-promises'), `expected no-floating-promises in ${rules}`)
  assert.ok(rules.includes('await-thenable'), `expected await-thenable in ${rules}`)
  assert.ok(rules.includes('eqeqeq'), `expected eqeqeq in ${rules}`)
  assert.ok(rules.includes('no-unused-vars'), `expected no-unused-vars in ${rules}`)
  assert.ok(rules.includes('no-unsafe-return'), `expected no-unsafe-return in ${rules}`)
  assert.ok(!rules.includes('no-debugger'), 'suppressed no-debugger must not fire')
  assert.ok(items.every(item => item.severity === 'error' && item.position.line >= 1))

  const sarifRes = runTsb(
    { 'index.ts': source },
    ['lint', '-p', 'tsconfig.json', '--format', 'sarif'],
    { strict: true, noEmit: true, target: 'ES2022', module: 'ESNext' },
  )
  assert.equal(sarifRes.status, 2)
  assert.equal(sarifRes.stderr, '')
  const sarif = JSON.parse(sarifRes.stdout)
  assert.equal(sarif.version, '2.1.0')
  assert.equal(sarif.runs[0].tool.driver.name, 'tsb')
  const sarifRules = sarif.runs[0].results.map(r => r.ruleId)
  assert.deepEqual(sarifRules, rules)

  const compactRes = runTsb(
    { 'index.ts': source },
    ['lint', '-p', 'tsconfig.json', '--format', 'compact'],
    { strict: true, noEmit: true, target: 'ES2022', module: 'ESNext' },
  )
  assert.equal(compactRes.status, 2)
  assert.match(compactRes.stderr, /index\.ts\(6,3\): error \[no-floating-promises\]:/)

  const prettyRes = runTsb(
    { 'index.ts': source },
    ['lint', '-p', 'tsconfig.json', '--format', 'pretty'],
    { strict: true, noEmit: true, target: 'ES2022', module: 'ESNext' },
    { ...process.env, NO_COLOR: '1' },
  )
  assert.equal(prettyRes.status, 2)
  assert.ok(!prettyRes.stderr.includes('\u001b['))
  assert.match(prettyRes.stderr, /index\.ts:6:3 - error \[no-floating-promises\]:/)
  assert.match(prettyRes.stderr, /Found \d+ errors and 0 warnings in 1 file\./)
})

test('CLI tsb lint --rule overrides, warning-only exit 0, and --fix rewrite', () => {
  // Warning-only exits 0 while emitting warnings
  const warnRes = runTsb(
    { 'warn.ts': 'export const ok = 1;\ndebugger;\n' },
    ['lint', '--rule', 'no-debugger=warn', '--format', 'json', 'warn.ts'],
    null,
  )
  assert.equal(warnRes.status, 0)
  const warnItems = JSON.parse(warnRes.stdout)
  assert.equal(warnItems.length, 1)
  assert.equal(warnItems[0].rule, 'no-debugger')
  assert.equal(warnItems[0].severity, 'warning')

  // Disabling rule exits 0 with empty JSON
  const offRes = runTsb(
    { 'off.ts': 'export const ok = 1;\ndebugger;\n' },
    ['lint', '--rule', 'no-debugger=off', '--format', 'json', 'off.ts'],
    null,
  )
  assert.equal(offRes.status, 0)
  assert.deepEqual(JSON.parse(offRes.stdout), [])

  // Invalid --rule fails with exit code 1
  for (const badArgs of [['lint', '--rule', 'badformat', 'a.ts'], ['lint', '--rule', 'unknown-rule=warn', 'a.ts'], ['lint', '--rule', 'eqeqeq=fatal', 'a.ts']]) {
    const bad = runTsb({ 'a.ts': 'export const x = 1;\n' }, badArgs, null)
    assert.equal(bad.status, 1)
  }

  // --fix rewrites file on disk and re-lints cleanly
  const dir = mkdtempSync(join(tmpdir(), 'tsb-lint-fix-'))
  try {
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, target: 'ES2022', module: 'ESNext' },
    }))
    writeFileSync(join(dir, 'fixme.ts'), [
      'export async function run(a: number, b: number): Promise<boolean | string> {',
      '  debugger;',
      '  let v = await a;',
      '  return typeof v == "number" || v == b;',
      '}',
      '',
    ].join('\n'))
    const fixRes = spawnSync(tsb, ['lint', '--fix', '-p', 'tsconfig.json', '--format', 'json'], { encoding: 'utf8', cwd: dir })
    assert.equal(fixRes.status, 2, fixRes.stderr + fixRes.stdout)
    // Fixed findings disappear; the redundant await and the comparison that
    // only declared types make safe are reported but not rewritten.
    assert.deepEqual(JSON.parse(fixRes.stdout).map(d => d.rule), ['await-thenable', 'eqeqeq'])
    const updated = readFileSync(join(dir, 'fixme.ts'), 'utf8')
    assert.ok(!updated.includes('debugger'))
    assert.ok(updated.includes('const v = await a;'))
    assert.ok(updated.includes('return typeof v === "number" || v == b;'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // Boolean --fix=false / --noLib=false / --skipLibCheck=false and standalone .jsx without tsconfig
  const boolRes = runTsb(
    { 'widget.jsx': 'export function Widget() { let n = 1; return <div>{n}</div>; }\n' },
    ['lint', '--fix=false', '--noLib=false', '--skipLibCheck=false', '--format', 'json', 'widget.jsx'],
    null,
  )
  assert.equal(boolRes.status, 2)
  const jsxItems = JSON.parse(boolRes.stdout)
  assert.ok(jsxItems.some(d => d.rule === 'prefer-const'))
})

test('CLI tsb lint rejects syntax errors, writes through symlinks, and honors the JSX runtime', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsb-lint-safe-'))
  const lint = (...args) => spawnSync(tsb, ['lint', ...args], { encoding: 'utf8', cwd: dir })
  try {
    // A file that does not parse fails the run and --fix leaves it alone
    const broken = 'debugger;\nfunction ( {\n'
    writeFileSync(join(dir, 'broken.ts'), broken)
    const brokenRes = lint('--fix', '--format', 'json', 'broken.ts')
    assert.equal(brokenRes.status, 2)
    assert.ok(JSON.parse(brokenRes.stdout).every(d => d.rule === 'syntax-error'))
    assert.equal(readFileSync(join(dir, 'broken.ts'), 'utf8'), broken)

    // --fix updates a symlink's target and keeps the link
    writeFileSync(join(dir, 'target.ts'), 'debugger;\nexport const ok = 1;\n')
    symlinkSync('target.ts', join(dir, 'link.ts'))
    assert.equal(lint('--fix', 'link.ts').status, 0)
    assert.ok(lstatSync(join(dir, 'link.ts')).isSymbolicLink())
    assert.equal(readFileSync(join(dir, 'target.ts'), 'utf8'), ';\nexport const ok = 1;\n')

    // The classic runtime reads React; the automatic runtime does not
    writeFileSync(join(dir, 'react.ts'), 'export default {} as any;\n')
    writeFileSync(join(dir, 'view.tsx'), "import React from './react';\nexport const v = <div />;\n")
    for (const [jsx, count] of [['react', 0], ['react-jsx', 1]]) {
      writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { jsx, noEmit: true }, files: ['view.tsx'] }))
      const res = lint('--project=tsconfig.json', '--format', 'json')
      assert.equal(JSON.parse(res.stdout).filter(d => d.rule === 'no-unused-vars').length, count, jsx)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI tsb lint reports failed writes and incomplete checks, and includes .tsx files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsb-lint-denied-'))
  const lint = (...args) => spawnSync(tsb, ['lint', ...args], { encoding: 'utf8', cwd: dir })
  try {
    // A denied write is an ordinary error and leaves the file alone
    mkdirSync(join(dir, 'locked'))
    writeFileSync(join(dir, 'locked', 'a.ts'), 'debugger;\n')
    chmodSync(join(dir, 'locked', 'a.ts'), 0o444)
    chmodSync(join(dir, 'locked'), 0o555)
    if (process.getuid?.() !== 0) {
      const denied = lint('--fix', 'locked/a.ts')
      assert.equal(denied.status, 1)
      assert.equal(denied.stderr, 'tsb lint: could not write locked/a.ts\n')
      assert.equal(readFileSync(join(dir, 'locked', 'a.ts'), 'utf8'), 'debugger;\n')
    }
    chmodSync(join(dir, 'locked'), 0o755)

    // So is a read-only file in a writable directory. Other files keep their mode
    if (process.getuid?.() !== 0) {
      const denied = lint('--fix', 'locked/a.ts')
      assert.equal(denied.status, 1)
      assert.equal(denied.stderr, 'tsb lint: could not write locked/a.ts\n')
      assert.equal(readFileSync(join(dir, 'locked', 'a.ts'), 'utf8'), 'debugger;\n')
      assert.equal(statSync(join(dir, 'locked', 'a.ts')).mode & 0o777, 0o444)
    }
    for (const mode of [0o600, 0o755]) {
      writeFileSync(join(dir, 'mode.ts'), 'debugger;\n')
      chmodSync(join(dir, 'mode.ts'), mode)
      assert.equal(lint('--fix', 'mode.ts').status, 0)
      assert.equal(readFileSync(join(dir, 'mode.ts'), 'utf8'), ';\n')
      assert.equal(statSync(join(dir, 'mode.ts')).mode & 0o777, mode)
    }

    // Named files that are never linted are mentioned
    writeFileSync(join(dir, 'data.json'), '{}\n')
    writeFileSync(join(dir, 'types.d.ts'), 'export {};\n')
    const skipped = lint('data.json', 'types.d.ts')
    assert.equal(skipped.status, 0)
    assert.equal(skipped.stderr, ['data.json', 'types.d.ts']
      .map(f => `tsb lint: skipped ${f}: declaration and JSON files are not linted\n`).join(''))

    // 2 ** 8 spread combinations are more than the checker supports
    const names = [...'abcdefgh']
    writeFileSync(join(dir, 'spread.ts'), [
      'type U = { x: 1 } | { y: 2 };',
      `export function f(${names.map(n => `${n}: U`).join(', ')}) {`,
      '  debugger;',
      `  return { ${names.map(n => `...${n}`).join(', ')} };`,
      '}',
      '',
    ].join('\n'))
    const partial = lint('--format', 'json', 'spread.ts')
    assert.equal(partial.status, 3)
    assert.match(partial.stderr, /^tsb lint: checking is incomplete in spread\.ts at byte \d+\n$/)
    assert.deepEqual(JSON.parse(partial.stdout).map(d => d.rule), ['no-debugger'])

    // Projects without `jsx` still have their .tsx files linted
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'view.tsx'), 'debugger;\n')
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { noEmit: true }, include: ['src'] }))
    const project = lint('--format', 'json')
    assert.equal(project.status, 2)
    assert.deepEqual(JSON.parse(project.stdout).map(d => d.rule), ['no-debugger'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI tsb lint --fix keeps what a program does', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsb-lint-behavior-'))
  try {
    const source = [
      'const seen = []',
      'const log = v => { seen.push(v); return log }',
      'let picked = log',
      'debugger;',
      'debugger',
      '(1)',
      'let list = log',
      'debugger;',
      'debugger;',
      '[0].forEach(log)',
      'let spaced = log',
      'debugger',
      '\u00a0(2)',
      'const { d = "1" } = {}',
      'const n = JSON.parse(\'"1"\')',
      'seen.push(d == 1, n == 1, typeof n == "string", 1 == 1, [picked, list, spaced].length)',
      'console.log(JSON.stringify(seen))',
      '',
    ].join('\n')
    writeFileSync(join(dir, 'main.js'), source)
    const run = () => spawnSync(process.execPath, ['main.js'], { encoding: 'utf8', cwd: dir }).stdout
    const before = run()
    assert.match(before, /^\[/)
    spawnSync(tsb, ['lint', '--fix', 'main.js'], { encoding: 'utf8', cwd: dir })
    const fixed = readFileSync(join(dir, 'main.js'), 'utf8')
    assert.ok(!fixed.includes('debugger') && fixed.includes('typeof n === "string", 1 === 1'))
    assert.equal(run(), before)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
