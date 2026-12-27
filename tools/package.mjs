// Assemble and test a relocatable native compiler for the build host.
// Package only the pinned declarations. Never include a user's local cache.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import { git, revision } from '../tests/upstream.mjs'

const version = readFileSync('package.blood', 'utf8').match(/version:\s*"([^"]+)"/)[1]
assert.match(version, /^\d+\.\d+\.\d+$/)
const name = 'tsb-' + version + '-' + process.platform + '-' + process.arch
const compiler = process.env.BLOOD || 'blood'
const tool = compiler.includes('/') ? compiler :
  process.env.PATH.split(delimiter).map(dir => join(dir,compiler)).find(file => existsSync(file))
const home = process.env.BLOOD_HOME || dirname(realpathSync(tool))
const dist = resolve('.cache/dist')
mkdirSync(dist,{recursive:true})
const temp = mkdtempSync(join(dist,'.build-'))
const test = mkdtempSync(join(tmpdir(),'tsb-install-'))
const root = join(temp,name)
const bin = join(root,'bin','tsb')
const stageIdx = process.argv.indexOf('--stage')
const stagePath = stageIdx !== -1 ? resolve(process.argv[stageIdx + 1]) : null
if (stageIdx !== -1) assert.ok(process.argv[stageIdx + 1], 'Missing path argument for --stage')
const smokeOptions = {timeout:60000,maxBuffer:64*1024*1024}
const buildOptions = {timeout:600000,maxBuffer:64*1024*1024}
const pgoOptions = {timeout:1800000,maxBuffer:64*1024*1024}
const files = ['bin/tsb']
function put(file, bytes) {
  const path = join(root,file)
  mkdirSync(dirname(path),{recursive:true})
  writeFileSync(path,bytes)
  files.push(file)
}

function smoke() {
  const checkout = join(test,name)
  const executable = join(checkout,'bin','tsb')
  const cwd = join(test,'application')
  mkdirSync(cwd)
  function write(file,source) {
    const path = join(cwd,file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,typeof source === 'string' ? source : JSON.stringify(source))
  }
  function run(args, expected = 0, viaPath = false) {
    const env = { PATH:viaPath ? dirname(executable) : '', HOME:test, TMPDIR:test }
    const r = spawnSync(viaPath ? 'tsb' : executable, args, {...smokeOptions,cwd,env,encoding:'utf8'})
    assert.ifError(r.error)
    assert.equal(r.status,expected,r.stderr || r.stdout)
    return r
  }
  assert.equal(run(['--version']).stdout.trim(),'tsb ' + version)
  const libEntriesBefore = readdirSync(join(checkout,'lib/tsb')).sort()
  assert.equal(libEntriesBefore.filter(f => f.endsWith('.tsb-index') || f === 'lib.tsb-slab').length, 0)
  write('package.json', {type:'module'})
  write('tsconfig.json',{compilerOptions:{rootDir:'src',outDir:'out',strict:true,sourceMap:true,
    declaration:true, noEmitOnError:true}, files:['src/main.ts']})
  write('src/read.ts','export function read(n: number) { return n + 1; }')
  write('src/main.ts', "import {read} from './read.js'; console.log(read(41));")
  const result = run(['-p','.', '--listFiles'])
  assert.ok(result.stdout.includes('lib/tsb/lib.es2026.full.d.ts'),result.stdout)
  assert.equal(execFileSync(process.execPath,['out/main.js'],{...smokeOptions,cwd,encoding:'utf8'}),'42\n')
  assert.equal(readFileSync(join(cwd,'out/read.d.ts'),'utf8'),'export declare function read(n: number): number;\n')
  assert.deepEqual(JSON.parse(readFileSync(join(cwd,'out/read.js.map'))).sources,['../src/read.ts'])
  const listed = run(['--noEmit','--skipLibCheck','--listFiles'],0,true)
  assert.ok(listed.stdout.includes('lib/tsb/lib.es2026.full.d.ts'))
  run(['--noEmit','--skipLibCheck'],0,true)
  run(['--noEmit','--skipLibCheck'],0,true)
  assert.deepEqual(readdirSync(join(checkout,'lib/tsb')).sort(), libEntriesBefore)
  const cacheRoot = process.platform === 'darwin' ? join(test,'Library/Caches/tsb') : join(test,'.cache/tsb')
  const slabFiles = []
  function collectSlabs(d) {
    if (!existsSync(d)) return
    for (const entry of readdirSync(d,{withFileTypes:true})) {
      const full = join(d,entry.name)
      if (entry.isDirectory()) collectSlabs(full)
      else if (entry.name.endsWith('.tsb-slab')) slabFiles.push(full)
    }
  }
  collectSlabs(join(cacheRoot,'slabs/v1'))
  assert.ok(slabFiles.length > 0, `expected on-demand .tsb-slab files under ${join(cacheRoot,'slabs/v1')}`)
  const prior = readFileSync(join(cwd,'out/main.js'),'utf8')
  write('src/main.ts', "import {read} from './read.js'; console.log(read('bad'));")
  assert.match(run(['-p','.'],2).stderr,/src\/main\.ts.*TS2345/)
  assert.equal(readFileSync(join(cwd,'out/main.js'),'utf8'),prior)
  console.log('Relocated compiler passed version, PATH, default libraries, execution, declarations, maps and noEmitOnError.')
}

try {
  mkdirSync(dirname(bin),{recursive:true})
  // Stage pinned standard library declarations first so PGO training can use
  // them without relying on a pre-populated local .cache/tsb-lib directory.
  const libs = 'tsc/internal/bundled/libs'
  const paths = git('ls-tree','-r','--name-only',revision,libs).trim().split('\n')
    .filter(path => /^lib.*\.d\.ts$/.test(basename(path)))
  assert.equal(paths.length,116)
  for (const path of paths) {
    const file = 'lib/tsb/' + basename(path)
    const text = git('show',revision + ':' + path)
    put(file,text)
  }
  // The development store can change object ordering based on edit history.
  // Give each release an empty store with only the package's source inputs.
  const build = join(temp,'source')
  mkdirSync(build)
  copyFileSync('package.blood',join(build,'package.blood'))
  cpSync('src',join(build,'src'),{recursive:true})
  if (process.env.TSB_PGO_PROFILE) {
    execFileSync(realpathSync(tool),['build','--release','--lto','full','--opt','s','--strip-blame','--pgo','use='+resolve(process.env.TSB_PGO_PROFILE),'-o',bin],
      {...buildOptions,cwd:build,stdio:'inherit'})
  } else if (process.env.TSB_PGO === '1') {
    execFileSync(process.execPath,[resolve('tools/pgo.mjs'),'--source-dir',build,'--lib-dir',join(root,'lib','tsb'),'--out',bin],
      {...pgoOptions,env:{...process.env,BLOOD:realpathSync(tool)},stdio:'inherit'})
  } else {
    execFileSync(realpathSync(tool),['build','--release','--lto','full','--opt','s','--strip-blame','-o',bin],
      {...buildOptions,cwd:build,stdio:'inherit'})
  }
  for (const file of ['LICENSE.txt','NOTICE.txt']) put('lib/tsb/' + file,git('show',revision + ':' + file))
  for (const file of ['LICENSE','THIRD-PARTY-NOTICES.md']) put('share/doc/tsb/blood/' + file,readFileSync(join(home,file)))
  put('share/doc/tsb/LICENSE',readFileSync('LICENSE'))
  put('share/doc/tsb/README.md',readFileSync('README.md'))
  put('share/doc/tsb/THIRD-PARTY-NOTICES.md',readFileSync('THIRD-PARTY-NOTICES.md'))
  put('share/doc/tsb/docs/05_migration.md',readFileSync('docs/05_migration.md'))
  put('share/doc/tsb/docs/09_api_stability.md',readFileSync('docs/09_api_stability.md'))
  put('share/doc/tsb/ROADMAP.md',readFileSync('ROADMAP.md'))
  for (const file of files) {
    chmodSync(join(root,file),file === 'bin/tsb' ? 0o755 : 0o644)
    utimesSync(join(root,file),0,0)
  }
  const bsd = execFileSync('tar',['--version'],{encoding:'utf8'}).includes('bsdtar')
  const owners = bsd ? ['--uid','0','--gid','0','--uname','root','--gname','root'] :
    ['--owner=0','--group=0','--numeric-owner']
  const tar = execFileSync('tar',['--format','ustar',...owners,'-cf','-',...files.sort().map(f => name+'/'+f)],
    {...smokeOptions,cwd:temp,env:{...process.env,COPYFILE_DISABLE:'1'}})
  const archive = name + '.tar.gz'
  const bytes = gzipSync(tar,{level:9})
  writeFileSync(join(temp,archive),bytes)
  execFileSync('tar',['-xzf',join(temp,archive),'-C',test],smokeOptions)
  assert.deepEqual(readdirSync(test),[name])
  smoke()
  if (stagePath) {
    mkdirSync(dirname(stagePath),{recursive:true})
    copyFileSync(join(test,name,'bin','tsb'),stagePath)
    chmodSync(stagePath,0o755)
  }
  const digest = createHash('sha256').update(bytes).digest('hex')
  writeFileSync(join(temp,archive+'.sha256'),digest + '  ' + archive + '\n')
  for (const file of [archive,archive+'.sha256']) renameSync(join(temp,file),join(dist,file))
  console.log(digest,join(dist,archive))
} finally {
  rmSync(temp,{recursive:true,force:true})
  rmSync(test,{recursive:true,force:true})
}
