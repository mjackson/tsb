#!/usr/bin/env node
// Release helper invoked by `.github/workflows/publish.yml`.
//
// Modes:
//   --check          Inspect pending `.changes/`, GitHub release state, and npm
//                    state, writing outputs to GITHUB_OUTPUT.
//   --tag            Ensure git tag `v<version>` exists and points at the commit
//                    that introduced `<version>` in `npm/package.json`.
//   --release-notes  Write CHANGELOG.md release notes for `<version>` to stdout
//                    (or to `--out <file>`).
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  findVersionIntroductionCommit,
  getChangelogEntry,
  getCurrentVersion,
  getLocalTagTarget,
  getRemoteTagTarget,
  PACKAGE_NAME,
} from './lib/changes.mjs'
import { getReleaseByTag, isNpmVersionPublished } from './lib/github.mjs'

function writeOutputs(values) {
  const outputPath = process.env.GITHUB_OUTPUT
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}`)
  for (const line of lines) {
    console.log(line)
  }
  if (outputPath) {
    appendFileSync(outputPath, lines.join('\n') + '\n')
  }
}

function hasPendingChangeFiles() {
  const changesDir = join(process.cwd(), '.changes')
  if (!existsSync(changesDir)) return false
  return readdirSync(changesDir).some((file) => file !== 'README.md' && file.endsWith('.md'))
}

async function runCheck() {
  const version = getCurrentVersion()
  const tag = `v${version}`

  if (version === '0.0.0') {
    console.log('Version is 0.0.0 (initial placeholder); skipping publish.')
    writeOutputs({
      version,
      tag,
      has_change_files: String(hasPendingChangeFiles()),
      should_release: 'false',
      should_publish_npm: 'false',
    })
    return
  }

  const hasChanges = hasPendingChangeFiles()
  if (hasChanges) {
    console.log('Pending .changes/*.md files found; skipping publish until Release PR is merged.')
    writeOutputs({
      version,
      tag,
      has_change_files: 'true',
      should_release: 'false',
      should_publish_npm: 'false',
    })
    return
  }

  const [existingRelease, npmPublished] = await Promise.all([
    process.env.GITHUB_TOKEN ? getReleaseByTag(tag) : Promise.resolve(null),
    isNpmVersionPublished(PACKAGE_NAME, version),
  ])

  const shouldRelease = existingRelease === null
  const shouldPublishNpm = !npmPublished

  console.log(
    `Release readiness for ${PACKAGE_NAME}@${version} (${tag}): github_release=${existingRelease ? 'exists' : 'missing'}, npm=${npmPublished ? 'published' : 'unpublished'}`,
  )

  writeOutputs({
    version,
    tag,
    has_change_files: 'false',
    should_release: String(shouldRelease),
    should_publish_npm: String(shouldPublishNpm),
  })
}

function runTag() {
  const version = getCurrentVersion()
  const tag = `v${version}`

  const isShallow =
    execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
      stdio: 'pipe',
      encoding: 'utf8',
    }).trim() === 'true'
  if (isShallow) {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
      stdio: 'pipe',
      encoding: 'utf8',
    }).trim()
    execFileSync('git', ['fetch', '--no-tags', '--unshallow', 'origin', sha], { stdio: 'inherit' })
  }

  const targetCommit = findVersionIntroductionCommit(version)
  if (!targetCommit) {
    throw new Error(`Could not find commit introducing version ${version} in npm/package.json`)
  }

  const localTarget = getLocalTagTarget(tag)
  const remoteTarget = getRemoteTagTarget(tag)

  if (localTarget && localTarget !== targetCommit) {
    throw new Error(
      `Local tag ${tag} points to ${localTarget.slice(0, 12)} instead of expected ${targetCommit.slice(0, 12)}`,
    )
  }
  if (remoteTarget && remoteTarget !== targetCommit) {
    throw new Error(
      `Remote tag ${tag} points to ${remoteTarget.slice(0, 12)} instead of expected ${targetCommit.slice(0, 12)}`,
    )
  }

  if (remoteTarget === targetCommit) {
    console.log(`Tag ${tag} already exists on origin at ${targetCommit.slice(0, 12)}.`)
    return
  }

  if (!localTarget) {
    execFileSync('git', ['config', 'user.name', 'github-actions[bot]'], { stdio: 'inherit' })
    execFileSync(
      'git',
      ['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'],
      { stdio: 'inherit' },
    )
    execFileSync('git', ['tag', tag, targetCommit], { stdio: 'inherit' })
    console.log(`Created tag ${tag} -> ${targetCommit.slice(0, 12)}`)
  }

  execFileSync('git', ['push', 'origin', `refs/tags/${tag}`], { stdio: 'inherit' })
  console.log(`Pushed tag ${tag} to origin.`)
}

function runReleaseNotes() {
  const version = getCurrentVersion()
  const entry = getChangelogEntry(version)
  const body = entry?.body?.trim() || `Release v${version}`

  const outIdx = process.argv.indexOf('--out')
  if (outIdx !== -1 && process.argv[outIdx + 1]) {
    writeFileSync(process.argv[outIdx + 1], body + '\n')
    console.log(`Wrote release notes for v${version} to ${process.argv[outIdx + 1]}`)
  } else {
    process.stdout.write(body + '\n')
  }
}

async function main() {
  if (process.argv.includes('--check')) {
    await runCheck()
  } else if (process.argv.includes('--tag')) {
    runTag()
  } else if (process.argv.includes('--release-notes')) {
    runReleaseNotes()
  } else {
    console.error('Usage: node scripts/publish.mjs [--check | --tag | --release-notes [--out FILE]]')
    process.exit(1)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
