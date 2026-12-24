#!/usr/bin/env node
// Downloads and SHA-256 verifies the platform-specific tsb release archive.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SUPPORTED_TARGETS = new Set(['darwin-arm64', 'linux-x64', 'linux-arm64'])

export function getPackageRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..')
}

export function getPackageVersion(pkgRoot = getPackageRoot()) {
  const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'))
  return pkg.version
}

export function getPlatformTarget(platform = process.platform, arch = process.arch) {
  const target = `${platform}-${arch}`
  if (!SUPPORTED_TARGETS.has(target)) {
    throw new Error(
      `Unsupported platform "${target}". Prebuilt tsb binaries are available for: ${[...SUPPORTED_TARGETS].join(', ')}.`,
    )
  }
  return target
}

function getUserCacheRoot() {
  if (process.env.TSB_CACHE_DIR) {
    return resolve(process.env.TSB_CACHE_DIR)
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Caches', 'tsb')
  }
  const xdg = process.env.XDG_CACHE_HOME
  if (xdg) {
    return join(xdg, 'tsb')
  }
  return join(homedir(), '.cache', 'tsb')
}

function isWritableDir(dir) {
  try {
    mkdirSync(dir, { recursive: true })
    accessSync(dir, fsConstants.W_OK)
    return true
  } catch {
    return false
  }
}

export function getCandidateBinaryPaths(version, target, pkgRoot = getPackageRoot()) {
  const dirName = `tsb-${version}-${target}`
  return [
    join(pkgRoot, 'vendor', dirName, 'bin', 'tsb'),
    join(getUserCacheRoot(), dirName, 'bin', 'tsb'),
  ]
}

export function findInstalledBinary(version, target, pkgRoot = getPackageRoot()) {
  for (const candidate of getCandidateBinaryPaths(version, target, pkgRoot)) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

function resolveInstallParentDir(pkgRoot) {
  const vendorDir = join(pkgRoot, 'vendor')
  if (isWritableDir(vendorDir)) {
    return vendorDir
  }
  const cacheDir = getUserCacheRoot()
  if (isWritableDir(cacheDir)) {
    return cacheDir
  }
  const tmpCacheDir = join(tmpdir(), 'tsb-cache')
  mkdirSync(tmpCacheDir, { recursive: true })
  return tmpCacheDir
}

function parseExpectedSha256(checksumsText, archiveName) {
  for (const rawLine of checksumsText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/)
    if (match && match[2].trim() === archiveName) {
      return match[1].toLowerCase()
    }
  }
  throw new Error(`Checksum for ${archiveName} not found in SHA256SUMS.txt`)
}

async function fetchBuffer(url) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': '@mjackson/tsb-installer' },
  })
  if (!response.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status} ${response.statusText}`)
  }
  return Buffer.from(await response.arrayBuffer())
}

export async function ensureBinary({
  version = getPackageVersion(),
  pkgRoot = getPackageRoot(),
  silent = false,
} = {}) {
  const target = getPlatformTarget()
  const existing = findInstalledBinary(version, target, pkgRoot)
  if (existing) {
    return existing
  }

  const repo = process.env.TSB_REPO || 'mjackson/tsb'
  const baseUrl = (
    process.env.TSB_DOWNLOAD_BASE_URL ||
    `https://github.com/${repo}/releases/download/v${version}`
  ).replace(/\/+$/, '')

  const dirName = `tsb-${version}-${target}`
  const archiveName = `${dirName}.tar.gz`
  const archiveUrl = `${baseUrl}/${archiveName}`
  const sumsUrl = `${baseUrl}/SHA256SUMS.txt`

  if (!silent) {
    process.stderr.write(`Downloading ${archiveName}...\n`)
  }

  const [archiveBytes, sumsBytes] = await Promise.all([
    fetchBuffer(archiveUrl),
    fetchBuffer(sumsUrl),
  ])

  const expectedHash = parseExpectedSha256(sumsBytes.toString('utf8'), archiveName)
  const actualHash = createHash('sha256').update(archiveBytes).digest('hex')
  if (actualHash !== expectedHash) {
    throw new Error(
      `SHA-256 mismatch for ${archiveName}: expected ${expectedHash}, got ${actualHash}`,
    )
  }

  const installParent = resolveInstallParentDir(pkgRoot)
  const finalDir = join(installParent, dirName)
  const finalBin = join(finalDir, 'bin', 'tsb')
  const workDir = mkdtempSync(join(installParent, '.tsb-extract-'))

  try {
    const archivePath = join(workDir, archiveName)
    writeFileSync(archivePath, archiveBytes)

    const extractDir = join(workDir, 'out')
    mkdirSync(extractDir, { recursive: true })
    execFileSync('tar', ['-xzf', archivePath, '-C', extractDir], { stdio: 'pipe' })

    const stagedDir = join(extractDir, dirName)
    const stagedBin = join(stagedDir, 'bin', 'tsb')
    if (!existsSync(stagedBin)) {
      throw new Error(`Downloaded archive ${archiveName} did not contain ${dirName}/bin/tsb`)
    }
    chmodSync(stagedBin, 0o755)

    if (!existsSync(finalBin)) {
      try {
        renameSync(stagedDir, finalDir)
      } catch (error) {
        if (!existsSync(finalBin)) {
          throw error
        }
      }
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }

  return finalBin
}

async function runPostinstall() {
  if (process.env.TSB_SKIP_DOWNLOAD === '1') {
    return
  }

  const version = getPackageVersion()
  if (version === '0.0.0') {
    return
  }

  await ensureBinary({ version })
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  runPostinstall().catch((error) => {
    console.error(`@mjackson/tsb: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
