// Fresh native builds, including CLI startup, disk I/O and compiler exit.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as module from 'node:module'
import * as path from 'node:path'
import * as url from 'node:url'
import { cpus, tmpdir } from 'node:os'
import getExePath from '../.cache/oracle/node_modules/typescript/lib/getExePath.js'
import { git, revision, version } from '../tests/upstream.mjs'

const { mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } = fs
const { join, resolve, dirname } = path
const smoke = process.argv.includes('--smoke')
const rounds = smoke ? 1 : Number(process.env.BENCH_ROUNDS ?? 10)
assert.ok(Number.isInteger(rounds) && rounds > 0 && rounds <= 100, 'BENCH_ROUNDS must be 1..100')
const tsgo = getExePath({ fs, module, path, url })
const env = { ...process.env, TSB_LIB_DIR: resolve('.cache/tsb-lib') }
delete env.GOMAXPROCS
const blood = process.env.BLOOD || 'blood'
const compiler = blood.includes('/') ? resolve(blood) : blood
const phase = process.env.BUILD_PHASE || 'fresh'
assert.ok(['fresh','unchanged','edit','declarations'].includes(phase),'BUILD_PHASE must be fresh, unchanged, edit or declarations')
const cache = resolve('.cache/bench',phase === 'fresh' ? 'builds' : phase)
mkdirSync(cache, { recursive: true })
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const protocol = hash('bench/build.mjs') + hash('bench/process.c')
function named(key) {
  if (!key) return
  assert.match(key, /^[a-zA-Z0-9_-]+$/)
  return join(cache, 'baseline-' + key + '.json')
}
const save = !smoke && named(process.env.SAVE)
if (save && fs.existsSync(save)) throw Error('Choose a fresh SAVE name')
const compare = !smoke && named(process.env.COMPARE)
const prior = compare && JSON.parse(readFileSync(compare, 'utf8'))
if (prior) {
  assert.equal(prior.protocol, protocol)
  assert.equal(prior.tsgoHash, hash(tsgo))
}
function run(command, args, cwd, status = 0) {
  const p = spawnSync(command, args, {cwd, env, encoding: 'utf8', timeout: 60000})
  assert.ifError(p.error)
  assert.equal(p.status, status, [command, ...args, p.signal, p.stdout, p.stderr].join(' '))
  return p.stdout + p.stderr
}
assert.equal(run(tsgo, ['--version']).trim(), 'Version ' + version)

function fixture(dir, n) {
  const write = (name, text) => {
    mkdirSync(dirname(join(dir, name)), {recursive: true})
    writeFileSync(join(dir, name), typeof text === 'string' ? text : JSON.stringify(text))
  }
  write('tsconfig.json', {
    compilerOptions: {target:'es2022', module:'esnext', moduleResolution:'bundler',
      lib:['es2015','dom'], skipLibCheck:true, strict:true, rootDir:'src', outDir:'dist',
      noEmitOnError:true, sourceMap:true, inlineSources:true},
    files:['src/main.ts']
  })
  write('package.json', {type:'module'})
  write('node_modules/scale/package.json', {name:'scale', type:'module',
    exports:{'.':{types:'./index.d.ts', import:'./index.js'}}})
  write('node_modules/scale/index.d.ts', 'export declare function twice(value: number): number;\n')
  write('node_modules/scale/index.js', 'export const twice = x => 2 * x;\n')
  const sources = {}
  let imports = '', body = 'let sum: number = 0;\n'
  let sum = 0
  for (let i = 0; i < n; i++) {
    imports += "import { calculate as f" + i + " } from './m" + i + ".js';\n"
    body += 'sum += f' + i + '(' + i + ');\n'
    let text = "import { twice } from 'scale';\n"
    let value = 'x'
    for (let j = 0; j < 8; j++) {
      text += 'function add' + j + '(x: number): number { return x + ' + j + '; }\n'
      value = 'add' + j + '(' + value + ')'
    }
    text += 'export function calculate(x: number): number { return twice(' + value + '); }\n'
    sources['m' + i] = text
    sum += 2 * (i + 28)
  }
  sources.main = imports + body + 'console.log(Math.floor(sum));\n'
  for (const [file, text] of Object.entries(sources)) write('src/' + file + '.ts', text)
  return {sources, write, sum}
}

function measureBuilds(build) {
  const samples = {tsb:[], tsgo:[]}
  for (let i = -2; i < rounds; i++) {
    for (const key of i % 2 ? ['tsgo','tsb'] : ['tsb','tsgo']) {
      const result = build(key,i)
      assert.ok(result.ns > 0 && result.rssBytes > 0)
      if (i >= 0) samples[key].push(result)
    }
  }
  return samples
}

function inputHashes(binary, cwd) {
  const list = run(binary, ['-p', '.', '--listFiles', '--noEmit'], cwd)
  return list.trim().split(/\r?\n/).map(file => {
    const full = resolve(cwd, file)
    const name = /^lib\..*\.d\.ts$/.test(path.basename(file)) ? path.basename(file) : path.relative(cwd, full)
    return name + ' ' + hash(full)
  }).sort()
}

// Compare the original bytes of every token, including escaped identifiers
// and literal spelling. Documentation and whitespace differ between printers.
function declarationTokens(binary, file) {
  const source = readFileSync(file)
  const tokens = []
  for (const line of run(binary, ['--scan', file]).trimEnd().split('\n')) {
    const bounds = /^(\d+) (\d+) /.exec(line)
    assert.ok(bounds, line)
    tokens.push(source.subarray(Number(bounds[1]), Number(bounds[2])).toString())
  }
  return tokens
}

const modules = ['api/node/wtf8.ts', 'api/timing.ts', 'api/userPreferences.generated.ts', 'vscode/protocol.generated.ts']
function buildDeclarations(cwd, bins, timer) {
  const dist = join(cwd, 'dist')
  const sources = modules.map(file => 'src/'+file)
  const files = modules.map(file => file.replace(/\.ts$/, '.d.ts')).sort()
  for (const file of sources) {
    mkdirSync(join(cwd, dirname(file)), {recursive:true})
    writeFileSync(join(cwd,file), git('show', revision + ':packages/typescript/' + file))
  }
  const options = {target:'es2022', module:'esnext', moduleResolution:'bundler', strict:true,
    lib:['es2022','dom'], skipLibCheck:true}
  writeFileSync(join(cwd,'tsconfig.json'), JSON.stringify({files:sources, compilerOptions:{
    ...options, declaration:true, noEmitOnError:true, rootDir:'src', outDir:'dist'
  }}))
  const args = ['-p','.', '--emitDeclarationOnly']
  const filesRead = inputHashes(bins.tsb, cwd)
  assert.deepEqual(filesRead, inputHashes(bins.tsgo, cwd))
  const clean = () => rmSync(dist, {recursive:true, force:true})
  function inventory() {
    const written = readdirSync(dist, {recursive:true}).filter(file => fs.statSync(join(dist,file)).isFile())
    assert.deepEqual(written.sort(),files)
    return files.map(name => hash(join(dist,name)))
  }

  // Check each producer's declarations in isolation, with both consumers.
  writeFileSync(join(cwd,'check.json'), JSON.stringify({files:['consumer.ts'],
    compilerOptions:{...options, noEmit:true}}))
  const consumer = [
    'import type { Position } from "./dist/vscode/protocol.generated.js";',
    'import type { UserPreferences } from "./dist/api/userPreferences.generated.js";',
    'import { TimingCollector, type TimingInfo } from "./dist/api/timing.js";',
    'import { encodeWtf8, Wtf8Decoder } from "./dist/api/node/wtf8.js";',
    'const encoded = encodeWtf8("hello");',
    'const decoded: string = new Wtf8Decoder().decode(encoded);',
    'const collector = new TimingCollector();',
    'const position: Position = {line: 1, character: 2};',
    'const preferences: UserPreferences = {autoClosingTags: true};',
    'const info: TimingInfo = collector.getInfo();',
    'collector.recordSourceFileFetched(position.line);'
  ].join('\n')
  const output = {}, fingerprints = {}, tokens = {}
  for (const [key,binary] of Object.entries(bins)) {
    clean()
    assert.equal(run(binary,args,cwd),'')
    fingerprints[key] = inventory()
    tokens[key] = files.map(name => declarationTokens(bins.tsb, join(dist,name)))
    output[key] = files.reduce((n,file) => n + fs.statSync(join(dist,file)).size, 0)
    const check = ['-p','check.json']
    writeFileSync(join(cwd,'consumer.ts'), consumer)
    for (const other of Object.values(bins)) assert.equal(run(other,check,cwd),'')
    writeFileSync(join(cwd,'consumer.ts'), consumer.replace('position.line','"bad"'))
    const diagnostic = run(bins.tsgo, [...check,'--pretty','false'], cwd, 2)
    assert.match(diagnostic,/TS2345/)
    assert.equal(run(bins.tsb,check,cwd,2),diagnostic)
  }
  assert.deepEqual(tokens.tsb, tokens.tsgo)
  const samples = measureBuilds(key => {
    clean()
    const result = JSON.parse(run(timer,[bins[key],...args],cwd))
    assert.deepEqual(inventory(), fingerprints[key])
    return result
  })
  return {modules:modules.length, filesRead, output, fingerprints, samples}
}

function buildProject(cwd, n, bins, timer) {
  const { sources, write, sum } = fixture(cwd, n)
  const dist = join(cwd, 'dist')
  const clean = () => rmSync(dist, {recursive:true, force:true})
  const args = ['-p', '.']
  const files = Object.keys(sources).flatMap(x => [x+'.js', x+'.js.map']).sort()
  const filesRead = inputHashes(bins.tsb,cwd)
  assert.deepEqual(filesRead, inputHashes(bins.tsgo,cwd))
  const output = {}
  for (const [key, binary] of Object.entries(bins)) {
    clean()
    assert.equal(run(binary, args, cwd), '')
    assert.deepEqual(readdirSync(dist).sort(), files)
    assert.equal(run(process.execPath, ['dist/main.js'], cwd), sum + '\n')
    for (const [name, source] of Object.entries(sources)) {
      const map = JSON.parse(readFileSync(join(dist, name+'.js.map')))
      assert.equal(map.version, 3)
      assert.equal(map.file, name+'.js')
      assert.deepEqual(map.sources, ['../src/' + name + '.ts'])
      assert.deepEqual(map.sourcesContent, [source])
      assert.ok(map.mappings.length)
    }
    output[key] = files.reduce((acc, file) => acc + fs.statSync(join(dist, file)).size, 0)
    clean()
  }
  write('src/main.ts', sources.main.replace('f0(0)', 'f0("bad")'))
  const diagnostic = run(bins.tsgo, [...args, '--pretty', 'false', '--noEmit'], cwd, 2)
  assert.match(diagnostic, /TS2345/)
  assert.equal(run(bins.tsb, [...args, '--noEmit'], cwd, 2), diagnostic)
  write('src/main.ts', sources.main)
  // Keep two independent incrementally built trees. An engine must never
  // consume build records or generated JavaScript from the other one.
  const work = {tsb:cwd,tsgo:cwd}
  if (phase !== 'fresh') {
    args.push('--incremental','--tsBuildInfoFile','state.tsbuildinfo')
    for (const [key,binary] of Object.entries(bins)) {
      const dir = work[key] = cwd+'-'+key
      const copy = fixture(dir,n)
      assert.deepEqual(copy.sources,sources)
      assert.equal(run(binary,args,dir),'')
      assert.equal(run(process.execPath,['dist/main.js'],dir),sum+'\n')
      assert.ok(fs.statSync(join(dir,'state.tsbuildinfo')).size > 0)
      copy.write('src/main.ts',sources.main.replace('f0(0)', 'f0("bad")'))
      const flags = key === 'tsgo' ? [...args, '--pretty', 'false'] : args
      const priorOutput = hash(join(dir,'dist/main.js'))
      // tsgo distinguishes skipped emit (1) from diagnostics with output
      // (2). The tsb CLI currently uses 2 for either diagnostic outcome.
      assert.equal(run(binary,flags,dir,key === 'tsgo' ? 1 : 2),diagnostic)
      assert.equal(hash(join(dir,'dist/main.js')),priorOutput)
      copy.write('src/main.ts',sources.main)
      assert.equal(run(binary,args,dir),'')
    }
  }
  const change = sources.m0.replace('return x + 0;', 'return x + 1;')
  assert.notEqual(change,sources.m0)
  const samples = measureBuilds((key,i) => {
    const dir = work[key]
    if (phase === 'fresh') clean()
    const edited = phase === 'edit' && i % 2 === 0
    const source = edited ? change : sources.m0
    if (phase === 'edit') writeFileSync(join(dir,'src/m0.ts'),source)
    const result = JSON.parse(run(timer, [bins[key], ...args], dir))
    assert.deepEqual(readdirSync(join(dir,'dist')).sort(), files)
    if (phase !== 'fresh') {
      const map = JSON.parse(readFileSync(join(dir, 'dist/m0.js.map')))
      assert.deepEqual(map.sourcesContent,[source])
      if (i < 0 || i === rounds-1) {
        assert.equal(run(process.execPath,['dist/main.js'],dir),(sum+(edited ? 2 : 0))+'\n')
      }
    }
    return result
  })
  return {modules:n, filesRead, output, samples}
}

function stats(samples) {
  const quantile = (fn, q) => {
    const a = samples.map(fn).sort((a,b) => a-b)
    if (q === .5 && a.length % 2 === 0) return (a[a.length/2 - 1] + a[a.length/2])/2
    return a[Math.ceil(a.length*q)-1]
  }
  const wall = r => r.ns/1e6
  return [quantile(wall,.5), quantile(wall,.95), quantile(r => (r.userUs+r.sysUs)/1e3,.5),
    quantile(r => r.rssBytes/1048576,.5)]
}

const dir = fs.realpathSync(mkdtempSync(join(tmpdir(), 'tsb-compile-')))
try {
  const timer = join(dir, 'timer')
  const tsb = join(dir, 'tsb')
  run('cc', ['-O2', '-Wall', '-Werror', 'bench/process.c', '-o', timer])
  run(compiler, ['build', '--release', '--lto', 'thin', '--opt', '3', '-o', tsb])
  const report = {revision, version, protocol, phase, tsgoHash:hash(tsgo), tsbHash:hash(tsb),
    commit:run('git',['rev-parse','HEAD']).trim(), dirty:!!run('git',['status','--porcelain']),
    blood:run(compiler,['--version']).trim(), cpu:cpus()[0].model, cores:cpus().length,
    platform:process.platform, date:new Date().toISOString(), rounds, results:[]}
  console.log('Build phase', phase)
  console.log('modules engine    p50 ms    p95 ms    CPU ms   RSS MiB    output KiB')
  const declarations = phase === 'declarations'
  for (const n of declarations ? [modules.length] : [8, 128, 512]) {
    const cwd = join(dir, String(n))
    const row = declarations ? buildDeclarations(cwd, {tsb, tsgo}, timer)
      : buildProject(cwd, n, {tsb, tsgo}, timer)
    report.results.push(row)
    for (const key of ['tsb','tsgo']) {
      const values = stats(row.samples[key])
      console.log(String(n).padStart(7), key.padEnd(6), ...values.map(v => v.toFixed(2).padStart(9)),
        (row.output[key]/1024).toFixed(1).padStart(12))
    }
    const speed = stats(row.samples.tsgo).map((v,i) => (v/stats(row.samples.tsb)[i]).toFixed(2)+'x')
    console.log('      tsgo/tsb', ...speed.map(v => v.padStart(9)))
    if (prior) {
      const previous = prior.results.find(r => r.modules === n)
      assert.deepEqual(row.filesRead, previous.filesRead)
      const old = stats(previous.samples.tsb)
      console.log('    tsb change', ...stats(row.samples.tsb).map((v,i) =>
        ((v/old[i]-1)*100).toFixed(1).concat('%').padStart(9)))
    }
  }
  const json = JSON.stringify(report,null,2) + '\n'
  if (!smoke) writeFileSync(join(cache, 'latest.json'), json)
  if (save) writeFileSync(save, json, {flag:'wx'})
} finally {
  rmSync(dir,{recursive:true,force:true})
}
