// Compare a program against one tsgo invocation. Include the file name in
// every record so equal offsets in different files cannot hide a mismatch.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const defaults = { strict: true, target: 'es2015', module: 'esnext', moduleResolution: 'bundler',
  moduleDetection: 'legacy', skipLibCheck: true }

function records(output, roots) {
  const rows = []
  // One resolved file uses the single-file trace without a header.
  let path = roots.length === 1 ? roots[0] : undefined
  for (const line of output.trimEnd().split('\n')) {
    if (line.startsWith('file ')) {
      path = JSON.parse(line.slice(5))
      rows.push(line)
    } else {
      assert.ok(path)
      rows.push(JSON.stringify(path) + ' ' + line)
    }
  }
  return rows.sort()
}

export function compareProgram(reference, cli, files, roots = Object.keys(files), options = defaults, flags = []) {
  const cwd = mkdtempSync(join(tmpdir(), 'tsb-program-'))
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), text)
    }
    const common = { cwd, encoding: 'utf8', timeout: 15000 }
    const want = spawnSync(reference, ['--program'], { ...common, input: JSON.stringify({ files, roots, options }) })
    assert.equal(want.status, 0, want.stderr)
    const got = spawnSync(cli, ['--types', ...flags, ...roots], common)
    assert.equal(got.status, /^(syntax|error) /m.test(want.stdout) ? 2 : 0, got.stderr || got.stdout)
    assert.deepEqual(records(got.stdout, roots), records(want.stdout, roots))
    return (want.stdout.match(/^(?:error|syntax) /gm) ?? []).length
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
