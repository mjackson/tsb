// Run each Blood test on its intended engine. Refusals and cached or
// partial runs must not silently reduce the release verification coverage.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

const blood = process.env.BLOOD || 'blood'
const nativeOnly = process.argv.includes('--native-only')
const seeds = Number(process.env.VERIFY_SEEDS || 1024)
assert.ok(Number.isSafeInteger(seeds) && seeds > 0)
function run(flags) {
  const raw = spawnSync(blood, ['test','--json',...flags], {
    env:{...process.env, BLOOD_NO_VERDICT_CACHE:'1'}, encoding:'utf8', maxBuffer:32*1024*1024
  })
  assert.ifError(raw.error)
  if (raw.stderr) process.stderr.write(raw.stderr)
  if (!raw.stdout.trim()) throw Error('Blood produced no results: ' + (raw.signal ?? raw.status))
  const report = JSON.parse(raw.stdout)
  if (!report.ok || raw.status !== 0) {
    for (const c of report.choices ?? []) {
      if (c.refusal || c.observation?.stop !== 'Complete') console.error(c.name,c.refusal || c.observation)
    }
    throw Error('Blood verification failed: ' + JSON.stringify(report.refusals ?? report))
  }
  assert.equal(report.refused,0)
  assert.equal(report.skipped,0)
  assert.equal(report.omitted,0)
  return report
}

const all = run(['--list'])
const native = all.choices.filter(test => test.engine === 'native' && !test.tape)
const properties = all.choices.filter(test => test.engine === 'vm' && test.tape)
assert.equal(native.length+properties.length,all.listed,'review unclassified Blood tests')
function verify(label, selection, args, count) {
  assert.ok(selection.length)
  console.log('Checking', selection.length, label)
  const flags = selection.flatMap(test => ['-k',test.name])
  const result = run(['--exact',...flags,...args])
  assert.equal(result.executed,selection.length)
  assert.equal(result.passed,selection.length)
  for (const test of result.choices) {
    assert.equal(test.observation.stop,'Complete',test.name)
    assert.equal(test.observation.ran,count,test.name)
  }
  console.log('Passed', result.passed, label, 'with', count, 'case(s) each')
}
if (!nativeOnly) verify('Tape properties',properties,['--seeds',String(seeds)],seeds)
verify('native release tests',native,['--release','--guard'],1)
