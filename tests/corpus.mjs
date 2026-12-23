// Compare complete parser and file-local binder traces across both pinned
// compiler suites. Splitting fixtures belongs to the upstream test harness.
import assert from 'node:assert/strict'
import {isUtf8} from 'node:buffer'
import {spawnSync, execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {buildReference, git, repo, revision} from './upstream.mjs'

const root = 'tsc/testdata/tests/cases/'
const listing = git('ls-tree','-rz',revision,root+'compiler',root+'conformance')
const cases = listing.split('\0').filter(line => /\.tsx?$/.test(line)).map(line => {
  const [metadata,file] = line.split('\t')
  return {id:metadata.split(' ')[2],path:file.slice(root.length)}
})
assert.equal(cases.filter(c => c.path.startsWith('conformance/')).length,5948)
assert.equal(cases.filter(c => c.path.startsWith('compiler/')).length,7265)
const results = resolve('.cache/corpus')
mkdirSync(results,{recursive:true})
const work = mkdtempSync(join(results,'work-'))
const input = join(work,'units.json')
const manifest = 'tests/corpus-pending.json'
const record = process.argv.includes('--record')
const prior = existsSync(manifest) ? JSON.parse(readFileSync(manifest,'utf8')) : null
const bounds = {maxBuffer:128*1024*1024,timeout:30000}
const report = {revision,head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],failures:[]}
const pending = {}
const invalid = new Set()
const inventory = createHash('sha256')
const totals = {inputs:0,files:0,syntax:0,bindings:0,both:0,excluded:0,invalidEncoding:0,empty:0,limits:0,failures:0}
const blood = process.env.BLOOD || 'blood'

function build() {
  cpSync('src',join(work,'src'),{recursive:true})
  copyFileSync('package.blood',join(work,'package.blood'))
  copyFileSync('tests/corpus.blood.in',join(work,'src/main.blood'))
  const binary = join(work,'corpus')
  execFileSync(blood.includes('/') ? resolve(blood) : blood,['build','--release','-o',binary],
    {cwd:work,stdio:'inherit',timeout:180000})
  return binary
}

// Read blob sizes rather than using any delimiter that might occur in an
// invalid input. Keep literal carriage returns and nulls in the source.
function sources(batch) {
  const data = execFileSync('git',['--git-dir',repo,'cat-file','--batch'],{
    ...bounds,input:batch.map(c => c.id+'\n').join('')
  })
  let at = 0
  const pairs = batch.map(({id,path}) => {
    const end = data.indexOf(10,at)
    const [hash,type,size] = data.toString('ascii',at,end).split(' ')
    assert.equal(hash,id)
    assert.equal(type,'blob')
    const bytes = data.subarray(end+1,end+1+Number(size))
    at = end+1+bytes.length
    assert.equal(data[at++],10)
    let encoding = 'utf-8'
    if (bytes[0] === 255 && bytes[1] === 254) encoding = 'utf-16le'
    else if (bytes[0] === 254 && bytes[1] === 255) encoding = 'utf-16be'
    else if (!isUtf8(bytes)) {
      // A Blood string cannot hold malformed UTF-8. Do not test a lossy
      // replacement character in place of the actual bytes.
      invalid.add(path)
      return [path,'']
    }
    return [path,new TextDecoder(encoding).decode(bytes)]
  })
  assert.equal(at,data.length)
  return pairs
}

function run(cmd,args,payload,count) {
  const r = spawnSync(cmd,args,{...bounds,input:payload,encoding:'utf8'})
  if (r.error || r.status !== 0 || r.signal) {
    throw Error([r.signal || r.status,r.error?.message,r.stderr?.slice(0,400)].join(' '))
  }
  const rows = r.stdout.trimEnd().split('\n').map(line => JSON.parse(line))
  assert.equal(rows.length,count)
  return rows
}

function candidate(binary, units) {
  if (!units.length) return []
  writeFileSync(input,JSON.stringify(units.map(u => [u.name,u.source])))
  try {
    return run(binary,[input],undefined,units.length)
  } catch (error) {
    // Keep the first failure visible even if subdivision changes the result.
    report.failures.push({first:units[0].path,size:units.length,reason:error.message})
    if (units.length === 1) return [{error:error.message}]
    const pivot = Math.floor(units.length/2)
    return [...candidate(binary,units.slice(0,pivot)),...candidate(binary,units.slice(pivot))]
  }
}

function mismatch(expected, actual, sort) {
  if (expected === actual) return
  const a = expected.trimEnd().split('\n'), b = actual.trimEnd().split('\n')
  if (sort) { a.sort(); b.sort() }
  for (let i=0;i<Math.max(a.length,b.length);i++) {
    if (a[i] !== b[i]) return {line:i+1,want:a[i]?.slice(0,300),got:b[i]?.slice(0,300)}
  }
}

function compare(batch, oracle, binary) {
  const expected = run(oracle,[],JSON.stringify(sources(batch)),batch.length)
  const units = []
  for (let i=0;i<expected.length;i++) {
    const test = expected[i]
    assert.equal(test.path,batch[i].path)
    if (test.error) throw Error('Reference error in '+test.path+': '+test.error)
    if (invalid.has(test.path)) {
      inventory.update(JSON.stringify([test.path,'invalid-encoding']))
      continue
    }
    for (const file of test.files) {
      inventory.update(JSON.stringify([test.path,file.name,!!file.excluded])+'\n')
      if (!file.excluded) units.push({...file,path:test.path})
    }
  }
  const actual = candidate(binary,units)
  let at=0
  for (const test of expected) {
    if (invalid.has(test.path)) {
      report.cases.push({path:test.path,invalidEncoding:true})
      totals.inputs++
      totals.invalidEncoding++
      continue
    }
    const status = []
    const files = test.files.map(file => {
      const {name,excluded} = file
      if (excluded) { totals.excluded++; return {name,excluded:true} }
      const row = actual[at++]
      const result = {name}
      totals.files++
      if (row.error) { result.error=row.error; totals.failures++ }
      else if (row.limit !== undefined) { result.limit=row.limit; totals.limits++ }
      else {
        result.syntax = mismatch(file.syntax,row.syntax,false)
        result.bindings = mismatch(file.bindings,row.bindings,true)
      }
      const code = row.error ? '!' : row.limit !== undefined ? 'L' :
        result.syntax && result.bindings ? 'X' : result.syntax ? 'P' : result.bindings ? 'B' : '.'
      status.push(code)
      if (code === '.' || code === 'B') totals.syntax++
      if (code === '.' || code === 'P') totals.bindings++
      if (code === '.') totals.both++
      if (code !== '.' && process.argv.includes('--details')) console.error(test.path,JSON.stringify(result))
      return result
    })
    if (status.some(s => s !== '.')) pending[test.path]=status.join('')
    if (!status.length) totals.empty++
    report.cases.push({...test,files})
    totals.inputs++
  }
  assert.equal(at,actual.length)
}

try {
  const oracle=buildReference('corpus'), binary=build()
  for (let i=0;i<cases.length;i+=128) compare(cases.slice(i,i+128),oracle,binary)
  const digest=inventory.digest('hex')
  const summary={...totals,matchingFixtures:totals.inputs-totals.empty-totals.invalidEncoding-Object.keys(pending).length}
  console.log('Corpus',summary)
  writeFileSync(join(results,'latest.json'),JSON.stringify({...report,summary,digest})+'\n')
  if (prior) {
    assert.equal(prior.revision,revision)
    assert.equal(prior.digest,digest,'review changed virtual files or exclusions')
  }
  const failures=[]
  for (const [path,now] of Object.entries(pending)) {
    const old=prior?.pending[path] ?? '.'.repeat(now.length)
    for (let i=0;i<now.length;i++) {
      if (now[i] === '.' || now[i] === old[i] || old[i] === 'X' && ['P','B'].includes(now[i]) ||
          old[i] === 'L' && ['P','B','X'].includes(now[i])) continue
      failures.push([path,i,old[i],now[i]])
    }
  }
  if (report.failures.length) throw Error('Compiler process failures: '+JSON.stringify(report.failures.slice(-5)))
  if (prior && failures.length) throw Error('Corpus regressions: '+JSON.stringify(failures.slice(0,10)))
  if (record) writeFileSync(manifest,JSON.stringify({revision,digest,pending},null,2)+'\n')
  else assert.ok(prior && JSON.stringify(prior.pending) === JSON.stringify(pending),
    'Review new matches and run node tests/corpus.mjs --record')
} finally {
  rmSync(work,{recursive:true,force:true})
}
