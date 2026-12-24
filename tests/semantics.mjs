// Check complete virtual programs against the pinned native compiler. Keep
// per-file byte offsets, duplicate errors and every named variable type.
import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {buildReference, git, read, revision} from './upstream.mjs'
import {bounds, buildDriver, sources} from './virtual.mjs'

const suites = {classes:468,controlFlow:61,interfaces:69,enums:14,internalModules:77,async:185,asyncGenerators:3,generators:15}
const base = 'tsc/testdata/tests/cases/conformance/'
const files = git('ls-tree','-rz',revision,...Object.keys(suites).map(name=>base+name))
  .split('\0').filter(line=>/\.tsx?$/.test(line)).map(line=>{
    const [info,file] = line.split('\t')
    return {id:info.split(' ')[2],path:file.slice(base.length)}
  })
for (const [name,count] of Object.entries(suites)) assert.equal(files.filter(f=>f.path.startsWith(name+'/')).length,count)
const dir = resolve('.cache/semantics')
const cache = resolve('.cache/checker-'+revision,'semantics')
mkdirSync(dir,{recursive:true})
mkdirSync(cache,{recursive:true})
const manifest = 'tests/semantics-pending.json'
const prior = existsSync(manifest) ? JSON.parse(readFileSync(manifest,'utf8')) : undefined
const record = process.argv.includes('--record')
const hash = data => createHash('sha256').update(data).digest('hex')
const oracleID = hash(readFileSync('tests/checker.go'))
const inventory = createHash('sha256')
const report = {revision,head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],shadowed:[]}
const pending = {}
const totals = {inputs:files.length,configurations:0,diagnostics:0,types:0,combined:0,negative:0,incomplete:0,empty:0}
const supported = ['strict','target','module','allowJs','checkJs','jsx','lib','strictNullChecks',
  'strictPropertyInitialization','strictBindCallApply','noImplicitAny','skipLibCheck','declaration','noEmitOnError','noEmit',
  'outDir','declarationMap','sourceMap','useUnknownInCatchVariables','useDefineForClassFields','experimentalDecorators','allowUnreachableCode',
  'noUnusedLocals','noImplicitReturns','alwaysStrict']
const referenceOnly = ['esModuleInterop','isolatedModules',
  'importHelpers','skipDefaultLibCheck','ignoreDeprecations',
  'downlevelIteration','noEmitHelpers']
const names = [...supported,...referenceOnly]

function variants(settings) {
  let options = [{skipLibCheck:true}]
  for (const [k,text] of Object.entries(settings).sort()) {
    if (k === 'notypesandsymbols' || k === 'checkorder') continue // harness directives
    const name = names.find(n => n.toLowerCase() === k)
    assert.ok(name,'Unclassified directive '+k)
    const raw = text.toLowerCase().split(',').map(t=>t.trim())
    const values = name === 'lib' ? [raw] : name === 'outDir' ? [text]
      : raw[0] === '*' ? [true,false] : [...new Set(raw.map(t =>
        t === 'true' ? true : t === 'false' ? false : t === 'es6' ? 'es2015' : t))]
    options = options.flatMap(o=>values.map(value=>({...o,[name]:value})))
  }
  return options
}

function projects(fixture) {
  assert.ok(!fixture.error && !fixture.directory && !fixture.symlinks,fixture.path)
  const entries = new Map()
  for (const unit of fixture.files) {
    // Both drivers mount the virtual tree at /. A fixture can already
    // specify a root-relative file, including a .js input paired with .d.ts.
    const name = unit.name.replace(/^\//,'')
    assert.ok(!unit.excluded && name && !name.startsWith('/') && !name.includes('..'),fixture.path)
    if (entries.has(name)) report.shadowed.push([fixture.path,name])
    entries.set(name,unit.source)
  }
  for (const source of [...entries.values()]) {
    for (const [,name] of source.matchAll(/<reference path="\/(\.lib\/[\w.-]+)"/g)) {
      entries.set(name,read('tests/'+name.slice(1)))
    }
  }
  const files = Object.fromEntries(entries)
  const roots = Object.keys(files)
  return variants(fixture.options ?? {}).map(options=>({files,roots,options}))
}

function expected(oracle,project) {
  const input = JSON.stringify(project)
  const key = hash(oracleID+input)
  inventory.update(key)
  const path = join(cache,key+'.ref')
  if (!existsSync(path)) {
    const text = execFileSync(oracle,['--program'],{...bounds,input,encoding:'utf8'})
    writeFileSync(path,text)
  }
  const traces = new Map()
  let file = project.roots.length === 1 ? project.roots[0] : undefined
  if (file) traces.set(file,[])
  for (const line of readFileSync(path,'utf8').split('\n')) {
    if (line.startsWith('file ')) {
      file = JSON.parse(line.slice(5))
      traces.set(file,[])
    } else if (line) traces.get(file).push(line)
  }
  assert.deepEqual([...traces.keys()].sort(),[...project.roots].sort())
  return traces
}

function candidate(binary,work,project) {
  const compilerOptions = Object.fromEntries(Object.entries(project.options).filter(([k])=>supported.includes(k)))
  const entries = Object.entries(project.files).map(([name,source])=>['/'+name,source])
  const input = join(work,'input.json')
  writeFileSync(input,JSON.stringify([[JSON.stringify({compilerOptions})], ...entries]))
  const result = spawnSync(binary,[input,resolve('.cache/tsb-lib')],{...bounds,encoding:'utf8'})
  if (result.error) throw result.error
  if (result.status === 3) return {incomplete:result.stderr.trim() || 'nesting limit'}
  assert.equal(result.status,0,result.signal || result.stderr)
  const rows = result.stdout.trimEnd().split('\n').map(line=>JSON.parse(line))
  assert.equal(rows.length,entries.length)
  return {traces:new Map(project.roots.map((name,i)=>[name,rows[i].split('\n').filter(Boolean)]))}
}

function compare(want,got,diagnostics) {
  const select = lines=>lines.filter(s=>/^(error|syntax) /.test(s) === diagnostics).sort()
  for (const [name,lines] of want) {
    const a = select(lines), b = select(got.get(name))
    for (let i=0;i<Math.max(a.length,b.length);i++) {
      if (a[i] !== b[i]) return {name,want:a[i]?.slice(0,300),got:b[i]?.slice(0,300)}
    }
  }
}

function check(fixture,oracle,binary,work) {
  let codes = ''
  for (const project of projects(fixture)) {
    const want = expected(oracle,project)
    const got = candidate(binary,work,project)
    const entry = {path:fixture.path,options:project.options,
      referenceOnly:referenceOnly.filter(k=>Object.hasOwn(project.options,k))}
    totals.configurations++
    if (got.incomplete) {
      totals.incomplete++
      entry.incomplete = got.incomplete
      codes += 'I'
    } else {
      entry.diagnostics = compare(want,got.traces,true)
      entry.types = compare(want,got.traces,false)
      if (!entry.diagnostics) totals.diagnostics++
      if (!entry.types) totals.types++
      if (!entry.diagnostics && !entry.types) {
        totals.combined++
        const rows = [...want.values()].flat()
        if (!rows.length) totals.empty++
        if (rows.some(row=>/^(error|syntax) /.test(row))) totals.negative++
      }
      codes += entry.diagnostics ? entry.types ? 'X' : 'D' : entry.types ? 'T' : '.'
    }
    report.cases.push(entry)
  }
  if (/[^.]/.test(codes)) pending[fixture.path] = codes
}

const work = mkdtempSync(join(dir,'work-'))
try {
  const split = buildReference('corpus')
  const oracle = buildReference('checker')
  const binary = buildDriver(work,'semantics')
  const invalid = new Set()
  for (let i=0;i<files.length;i+=32) {
    const batch = files.slice(i,i+32)
    const input = JSON.stringify(sources(batch,invalid))
    assert.equal(invalid.size,0)
    const rows = execFileSync(split,['--split'],{...bounds,input,encoding:'utf8'}).trimEnd().split('\n')
    assert.equal(rows.length,batch.length)
    for (const [j,row] of rows.entries()) {
      const fixture = JSON.parse(row)
      assert.equal(fixture.path,batch[j].path)
      try { check(fixture,oracle,binary,work) } catch (error) { console.error(fixture.path); throw error }
    }
    console.log('Checked',i+batch.length,'of',files.length,'fixtures')
  }
  totals.matchingFixtures = totals.inputs - Object.keys(pending).length
  console.log('Semantic comparisons',totals)
  const digest = inventory.digest('hex')
  writeFileSync(join(dir,'latest.json'),JSON.stringify({...report,totals,digest})+'\n')
  if (!prior && !record) throw Error('Missing regression manifest')
  if (prior) {
    assert.equal(prior.revision,revision)
    assert.equal(prior.digest,digest)
    const failures = []
    for (const [path,codes] of Object.entries(pending)) {
      for (const [i,code] of [...codes].entries()) {
        const old = prior.pending[path]?.[i] ?? '.'
        if (code === old || code === '.' || old === 'I' || (old === 'X' && code !== 'I')) continue
        failures.push([path,i,old,code])
      }
    }
    assert.deepEqual(failures,[],'Semantic regressions '+JSON.stringify(failures.slice(0,10)))
  }
  if (record) writeFileSync(manifest,JSON.stringify({revision,digest,pending},null,2)+'\n')
} finally {
  rmSync(work,{recursive:true,force:true})
}
