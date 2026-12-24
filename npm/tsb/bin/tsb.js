#!/usr/bin/env node
// Thin launcher resolving the platform-specific native tsb binary from optionalDependencies
// (or TSB_BIN override) and forwarding exit status / signals transparently.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)

const PLATFORMS = {
  'darwin-arm64': '@tsb/darwin-arm64',
  'darwin-x64': '@tsb/darwin-x64',
  'linux-x64': '@tsb/linux-x64',
  'linux-arm64': '@tsb/linux-arm64',
  'win32-x64': '@tsb/win32-x64'
}

function resolveBinary() {
  if (process.env.TSB_BIN && existsSync(process.env.TSB_BIN)) return process.env.TSB_BIN
  const key = `${process.platform}-${process.arch}`
  const pkg = PLATFORMS[key]
  if (!pkg) {
    console.error(`tsb: unsupported platform '${key}'. Set TSB_BIN or build from source.`)
    process.exit(1)
  }
  const exe = process.platform === 'win32' ? 'tsb.exe' : 'tsb'
  try {
    const pkgJson = require.resolve(`${pkg}/package.json`)
    const binPath = join(dirname(pkgJson), 'bin', exe)
    if (existsSync(binPath)) return binPath
  } catch {}
  console.error(`tsb: native binary package '${pkg}' is not installed. Reinstall without --no-optional or install from GitHub Releases.`)
  process.exit(1)
}

const bin = resolveBinary()
const res = spawnSync(bin, process.argv.slice(2), { stdio: 'inherit' })
if (res.error) {
  console.error(`tsb: failed to execute '${bin}': ${res.error.message}`)
  process.exit(1)
}
if (res.signal) {
  process.kill(process.pid, res.signal)
}
process.exit(res.status ?? 1)
