import assert from 'node:assert/strict'
import {isUtf8} from 'node:buffer'
import {execFileSync} from 'node:child_process'
import {copyFileSync, cpSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {repo} from './upstream.mjs'

export const bounds = {maxBuffer:128*1024*1024,timeout:30000}
const blood = process.env.BLOOD || 'blood'

export function buildDriver(work,name) {
  cpSync('src',join(work,'src'),{recursive:true})
  copyFileSync('package.blood',join(work,'package.blood'))
  copyFileSync('tests/'+name+'.blood.in',join(work,'src/main.blood'))
  const binary = join(work,name)
  execFileSync(blood.includes('/') ? resolve(blood) : blood,['build','--release','-o',binary],
    {cwd:work,stdio:'inherit',timeout:180000})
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
