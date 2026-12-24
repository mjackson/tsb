#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { ensureBinary } from './install.mjs'

async function main() {
  const binaryPath = await ensureBinary()
  const child = spawn(binaryPath, process.argv.slice(2), {
    stdio: 'inherit',
  })

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      if (!child.killed) {
        child.kill(signal)
      }
    })
  }

  child.on('error', (error) => {
    console.error(`@mjackson/tsb: failed to start tsb: ${error.message}`)
    process.exit(1)
  })

  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal)
      return
    }
    process.exit(code ?? 1)
  })
}

main().catch((error) => {
  console.error(`@mjackson/tsb: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
