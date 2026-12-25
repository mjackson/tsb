import assert from 'node:assert/strict'
import {isUtf8} from 'node:buffer'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {repo} from './upstream.mjs'

export const bounds = {maxBuffer:128*1024*1024,timeout:30000}
const blood = process.env.BLOOD || 'blood'

function collectFiles(dir, out = []) {
  for (const entry of readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectFiles(full, out)
    else out.push(full)
  }
  return out
}

function driverFingerprint(compiler) {
  const h = createHash('sha256')
  h.update(process.platform + ':' + process.arch + '\n')
  h.update(execFileSync(compiler, ['--version'], {encoding: 'utf8'}))
  h.update(readFileSync('package.blood'))
  h.update(readFileSync('tests/driver.blood.in'))
  for (const file of collectFiles('src')) {
    if (file === join('src', 'main.blood')) continue
    h.update(file + '\0')
    h.update(readFileSync(file))
  }
  return h.digest('hex')
}

export function buildDriver() {
  const compiler = blood.includes('/') ? resolve(blood) : blood
  const root = resolve('.cache/drivers')
  const buildDir = join(root, 'build')
  const binary = join(root, 'tsb-driver')
  const stamp = binary + '.sha256'
  const digest = driverFingerprint(compiler)
  if (existsSync(binary) && existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === digest) {
    return binary
  }
  mkdirSync(buildDir, {recursive: true})
  rmSync(join(buildDir, 'src'), {recursive: true, force: true})
  cpSync('src', join(buildDir, 'src'), {recursive: true})
  copyFileSync('package.blood', join(buildDir, 'package.blood'))
  copyFileSync('tests/driver.blood.in', join(buildDir, 'src/main.blood'))
  execFileSync(compiler, ['build', '--release', '-o', binary],
    {cwd: buildDir, stdio: 'inherit', timeout: 180000})
  writeFileSync(stamp, digest + '\n')
  return binary
}

// Read blob sizes rather than using any delimiter that might occur in an
// invalid input. Keep literal carriage returns and nulls in the source.
export function sources(batch,invalid) {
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
