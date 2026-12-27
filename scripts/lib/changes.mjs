import { execFileSync } from 'node:child_process'
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

export const BUMP_TYPES = ['major', 'minor', 'patch']
export const PACKAGE_NAME = 'tsb'
export const GITHUB_REPO = process.env.GITHUB_REPOSITORY || 'mjackson/tsb'
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO}`

const SECTION_TITLES = {
  major: 'Major Changes',
  minor: 'Minor Changes',
  patch: 'Patch Changes',
}

export function getRootDir() {
  return process.cwd()
}

export function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim())
  if (!match) {
    throw new Error(`Invalid semver version: "${version}"`)
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  }
}

export function incSemver(version, bump) {
  const parsed = parseSemver(version)
  if (bump === 'major') {
    // Legacy 1.x versions of `tsb` already exist on npm (from 2015), so the
    // first stable major release jumps directly from 0.x to 2.0.0.
    const nextMajor = parsed.major === 0 ? 2 : parsed.major + 1
    return `${nextMajor}.0.0`
  }
  if (bump === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`
  if (bump === 'patch') return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`
  throw new Error(`Invalid bump type: "${bump}"`)
}

export function readPackageJson(rootDir = getRootDir()) {
  return JSON.parse(readFileSync(join(rootDir, 'npm', 'package.json'), 'utf8'))
}

export function readPackageBloodVersion(rootDir = getRootDir()) {
  const text = readFileSync(join(rootDir, 'package.blood'), 'utf8')
  const match = text.match(/version:\s*"([^"]+)"/)
  if (!match) {
    throw new Error('Could not find version field in package.blood')
  }
  return match[1]
}

export function readSourceVersion(rootDir = getRootDir()) {
  const text = readFileSync(join(rootDir, 'src', 'version.blood'), 'utf8')
  const match = text.match(/pub fn tsb_version\(\) -> str \{\s*"([^"]+)"\s*\}/)
  if (!match) {
    throw new Error('Could not find tsb_version() literal in src/version.blood')
  }
  return match[1]
}

export function getCurrentVersion(rootDir = getRootDir()) {
  const pkgVersion = readPackageJson(rootDir).version
  const bloodVersion = readPackageBloodVersion(rootDir)
  const sourceVersion = readSourceVersion(rootDir)
  if (pkgVersion !== bloodVersion || pkgVersion !== sourceVersion) {
    throw new Error(
      `Version mismatch between npm/package.json (${pkgVersion}), package.blood (${bloodVersion}), and src/version.blood (${sourceVersion})`,
    )
  }
  parseSemver(pkgVersion)
  return pkgVersion
}

export function hasBreakingChangePrefix(content) {
  return content
    .trimStart()
    .replace(/^[*_]+/, '')
    .toLowerCase()
    .startsWith('breaking change: ')
}

export function getHighestBump(bumps) {
  if (bumps.includes('major')) return 'major'
  if (bumps.includes('minor')) return 'minor'
  if (bumps.includes('patch')) return 'patch'
  return null
}

/**
 * Parses and validates all markdown change files in the root `.changes/` directory.
 */
export function parseChangeFiles(rootDir = getRootDir()) {
  const errors = []

  let currentVersion
  try {
    currentVersion = getCurrentVersion(rootDir)
  } catch (error) {
    return {
      valid: false,
      errors: [{ file: 'npm/package.json / package.blood', error: error.message }],
    }
  }

  const isV1Plus = parseSemver(currentVersion).major >= 1
  const changesDir = join(rootDir, '.changes')

  if (!existsSync(changesDir)) {
    return { valid: true, release: null }
  }

  if (!statSync(changesDir).isDirectory()) {
    return {
      valid: false,
      errors: [{ file: '.changes', error: '.changes exists but is not a directory' }],
    }
  }

  const files = readdirSync(changesDir)
    .filter((file) => file !== 'README.md' && file.endsWith('.md'))
    .sort()

  const changes = []

  for (const file of files) {
    const withoutExt = file.slice(0, -3)
    const dotIndex = withoutExt.indexOf('.')
    let bump = null

    if (dotIndex !== -1) {
      const prefix = withoutExt.slice(0, dotIndex)
      const slug = withoutExt.slice(dotIndex + 1)
      if (BUMP_TYPES.includes(prefix) && slug.length > 0) {
        bump = prefix
      }
    }

    if (bump === null) {
      errors.push({
        file: `.changes/${file}`,
        error:
          'Change file must be a ".md" file starting with "major.", "minor.", or "patch." (e.g. "minor.add-feature.md")',
      })
      continue
    }

    const filePath = join(changesDir, file)
    const content = readFileSync(filePath, 'utf8').trim()

    if (content.length === 0) {
      errors.push({
        file: `.changes/${file}`,
        error: 'Change file cannot be empty',
      })
      continue
    }

    const firstLine = content.split('\n')[0].trim()
    if (firstLine.startsWith('- ') || firstLine.startsWith('* ')) {
      errors.push({
        file: `.changes/${file}`,
        error:
          'Change file should not start with a bullet point (- or *). The bullet is added automatically in CHANGELOG.md.',
      })
      continue
    }

    const invalidHeading = content.match(/^(#{1,3}|#{7,})\s+/m)
    if (invalidHeading) {
      const level = invalidHeading[1].length
      errors.push({
        file: `.changes/${file}`,
        error: `Headings in change files must be level 4 (####), 5 (#####), or 6 (######), but found level ${level}.`,
      })
      continue
    }

    if (hasBreakingChangePrefix(content)) {
      const rest = file.slice(file.indexOf('.') + 1)
      if (isV1Plus && bump !== 'major') {
        errors.push({
          file: `.changes/${file}`,
          error: `Breaking changes in v2+ must use "major." prefix (current version: ${currentVersion}). Rename to "major.${rest}".`,
        })
        continue
      }
      if (!isV1Plus && bump !== 'minor') {
        errors.push({
          file: `.changes/${file}`,
          error: `Breaking changes in v0.x must use "minor." prefix (current version: ${currentVersion}). Rename to "minor.${rest}".`,
        })
        continue
      }
    }

    changes.push({ file, bump, content })
  }

  if (errors.length > 0) {
    return { valid: false, errors }
  }

  if (changes.length === 0) {
    return { valid: true, release: null }
  }

  const bump = getHighestBump(changes.map((c) => c.bump))
  const nextVersion = incSemver(currentVersion, bump)

  return {
    valid: true,
    release: {
      packageName: PACKAGE_NAME,
      currentVersion,
      nextVersion,
      bump,
      changes,
    },
  }
}

export function formatValidationErrors(errors) {
  const lines = errors.map((e) => `  - ${e.file}: ${e.error}`)
  lines.push('')
  lines.push(`Found ${errors.length} validation error${errors.length === 1 ? '' : 's'}.`)
  return lines.join('\n')
}

function execGit(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

export function getFileIntroductionCommit(filePath) {
  const absolutePath = resolve(filePath)
  const output = execGit(
    ['log', '-1', '--follow', '--diff-filter=A', '--format=%H%n%s', '--', basename(absolutePath)],
    dirname(absolutePath),
  )
  if (!output) return null
  const [sha, subject = ''] = output.split('\n')
  return sha ? { sha, subject } : null
}

export function parsePrNumber(subject) {
  const match = subject.match(/\(#(\d+)\)\s*$/) ?? subject.match(/^Merge pull request #(\d+)\b/i)
  return match ? Number(match[1]) : null
}

function getAttributedChanges(release, rootDir = getRootDir()) {
  return release.changes.map((change) => {
    if (change.gitSha !== undefined || change.prNumber !== undefined) return change
    const filePath = join(rootDir, '.changes', change.file)
    if (!existsSync(filePath)) return change
    const commit = getFileIntroductionCommit(filePath)
    if (!commit) return change
    const prNumber = parsePrNumber(commit.subject)
    return {
      ...change,
      gitSha: commit.sha,
      ...(prNumber !== null ? { prNumber } : {}),
    }
  })
}

function sortChangesForChangelog(changes) {
  return [...changes].sort((a, b) => {
    const aBreaking = hasBreakingChangePrefix(a.content)
    const bBreaking = hasBreakingChangePrefix(b.content)
    if (aBreaking !== bBreaking) return aBreaking ? -1 : 1
    return a.file.localeCompare(b.file)
  })
}

function formatChangelogEntry(change) {
  const lines = change.content.trim().split('\n')
  let link = ''
  if (change.prNumber) {
    link = ` ([#${change.prNumber}](${GITHUB_REPO_URL}/pull/${change.prNumber}))`
  } else if (change.gitSha) {
    link = ` ([${change.gitSha.slice(0, 7)}](${GITHUB_REPO_URL}/commit/${change.gitSha}))`
  }

  if (lines.length === 1) {
    return `- ${lines[0]}${link}`
  }

  const [firstLine, ...restLines] = lines
  const formatted = [`- ${firstLine}${link}`]
  for (let i = 0; i < restLines.length; i++) {
    const line = restLines[i]
    const nextLine = restLines[i + 1]
    if (!line && nextLine?.startsWith('- ')) {
      continue
    }
    formatted.push(line ? `  ${line}` : '')
  }
  return formatted.join('\n')
}

export function generateChangelogSection(release, rootDir = getRootDir(), { headingLevel = 2 } = {}) {
  const changes = getAttributedChanges(release, rootDir)
  const prefix = '#'.repeat(headingLevel)
  const subPrefix = '#'.repeat(headingLevel + 1)
  const lines = [`${prefix} v${release.nextVersion}`, '']

  for (const bumpType of BUMP_TYPES) {
    const filtered = changes.filter((c) => c.bump === bumpType)
    if (filtered.length === 0) continue

    lines.push(`${subPrefix} ${SECTION_TITLES[bumpType]}`)
    lines.push('')
    for (const change of sortChangesForChangelog(filtered)) {
      lines.push(formatChangelogEntry(change))
      lines.push('')
    }
  }

  return lines.join('\n').trimEnd() + '\n'
}

export function generateCommitMessage(release) {
  return `Release v${release.nextVersion}\n\n- ${release.packageName}: ${release.currentVersion} -> ${release.nextVersion}`
}

export function generatePrTitle(release) {
  return `Release v${release.nextVersion}`
}

export function generatePrBody(release, rootDir = getRootDir()) {
  const counts =
    BUMP_TYPES.flatMap((bump) => {
      const count = release.changes.filter((c) => c.bump === bump).length
      return count > 0 ? [`${count} ${bump}`] : []
    }).join(', ') || 'n/a'

  const changelog = generateChangelogSection(release, rootDir, { headingLevel: 2 }).trimEnd()

  return [
    `This PR is managed by the [\`release-pr\`](${GITHUB_REPO_URL}/blob/main/.github/workflows/release-pr.yml) workflow. Do not edit it manually.`,
    '',
    '## Release Summary',
    '',
    '| Package | Version | Change files |',
    '|---------|---------|--------------|',
    `| \`${release.packageName}\` | \`${release.currentVersion}\` → \`${release.nextVersion}\` | ${counts} |`,
    '',
    '## Changelog Preview',
    '',
    changelog,
  ].join('\n')
}

export function updatePackageJsonVersion(nextVersion, rootDir = getRootDir()) {
  const pkgPath = join(rootDir, 'npm', 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  pkg.version = nextVersion
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
}

export function updatePackageBloodVersion(nextVersion, rootDir = getRootDir()) {
  const bloodPath = join(rootDir, 'package.blood')
  const text = readFileSync(bloodPath, 'utf8')
  const updated = text.replace(/(version:\s*)"[^"]+"/, `$1"${nextVersion}"`)
  if (updated === text && readPackageBloodVersion(rootDir) !== nextVersion) {
    throw new Error('Failed to update version in package.blood')
  }
  writeFileSync(bloodPath, updated)
}

export function updateSourceVersion(nextVersion, rootDir = getRootDir()) {
  const versionPath = join(rootDir, 'src', 'version.blood')
  const text = readFileSync(versionPath, 'utf8')
  const updated = text.replace(/(pub fn tsb_version\(\) -> str \{\s*)"[^"]+"(\s*\})/, `$1"${nextVersion}"$2`)
  if (updated === text && readSourceVersion(rootDir) !== nextVersion) {
    throw new Error('Failed to update version in src/version.blood')
  }
  writeFileSync(versionPath, updated)
}

export function updateChangelog(sectionContent, rootDir = getRootDir()) {
  const changelogPath = join(rootDir, 'CHANGELOG.md')
  const normalizedSection = sectionContent.trimEnd()

  if (!existsSync(changelogPath)) {
    writeFileSync(changelogPath, `# Changelog\n\n${normalizedSection}\n`)
    return
  }

  const existing = readFileSync(changelogPath, 'utf8')
  const lines = existing.split('\n')
  const firstVersionIdx = lines.findIndex((line) => line.startsWith('## '))

  let updated
  if (firstVersionIdx !== -1) {
    lines.splice(firstVersionIdx, 0, normalizedSection, '')
    updated = lines.join('\n')
  } else {
    updated = `${existing.trimEnd()}\n\n${normalizedSection}\n`
  }

  writeFileSync(changelogPath, updated)
}

export function deleteChangeFiles(rootDir = getRootDir()) {
  const changesDir = join(rootDir, '.changes')
  if (!existsSync(changesDir)) return 0

  const files = readdirSync(changesDir).filter((file) => file !== 'README.md' && file.endsWith('.md'))
  for (const file of files) {
    unlinkSync(join(changesDir, file))
  }

  if (readdirSync(changesDir).length === 0) {
    rmdirSync(changesDir)
  }

  return files.length
}

export function parseChangelog(changelogText) {
  const headingRe = /^## ([^\n]+)$/gm
  const versionRe = /^v?(\d+\.\d+\.\d+)(?:\s+\(([^)]+)\))?$/
  const entries = []

  let match
  while ((match = headingRe.exec(changelogText))) {
    const heading = match[1].trim()
    const bodyStart = headingRe.lastIndex
    const nextMatch = headingRe.exec(changelogText)
    const body = changelogText.slice(bodyStart, nextMatch ? nextMatch.index : undefined).trim()
    headingRe.lastIndex = bodyStart

    const versionMatch = versionRe.exec(heading)
    if (!versionMatch) continue

    entries.push({ version: versionMatch[1], body })
  }

  return entries
}

export function getChangelogEntry(version, rootDir = getRootDir()) {
  const changelogPath = join(rootDir, 'CHANGELOG.md')
  if (!existsSync(changelogPath)) return null
  const entries = parseChangelog(readFileSync(changelogPath, 'utf8'))
  return entries.find((entry) => entry.version === version) ?? null
}

function getPackageVersionAtRef(ref, rootDir) {
  for (const relPath of ['npm/package.json', 'package.json']) {
    const content = execGit(['show', `${ref}:${relPath}`], rootDir)
    if (!content) continue
    try {
      const parsed = JSON.parse(content)
      if (typeof parsed.version === 'string') return parsed.version
    } catch {
      // ignore invalid JSON
    }
  }
  return null
}

export function findVersionIntroductionCommit(version, rootDir = getRootDir()) {
  const output = execGit(['log', '--format=%H', '--', 'npm/package.json', 'package.json'], rootDir)
  if (!output) return null

  const commits = output.split('\n').filter(Boolean)
  for (const commit of commits) {
    if (getPackageVersionAtRef(commit, rootDir) !== version) continue
    const parentLine = execGit(['rev-list', '--parents', '-n', '1', commit], rootDir)
    const [, ...parents] = parentLine.split(' ').filter(Boolean)
    if (parents.length === 0) return commit
    if (parents.some((parent) => getPackageVersionAtRef(parent, rootDir) !== version)) {
      return commit
    }
  }
  return null
}

export function getLocalTagTarget(tag, rootDir = getRootDir()) {
  const out = execGit(['rev-parse', '--verify', `refs/tags/${tag}^{commit}`], rootDir)
  return out || null
}

export function getRemoteTagTarget(tag, rootDir = getRootDir()) {
  const out = execGit(
    ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`],
    rootDir,
  )
  if (!out) return null
  const lines = out.split('\n').filter(Boolean)
  const peeled = lines.find((line) => line.endsWith(`refs/tags/${tag}^{}`))
  return (peeled ?? lines[0]).split('\t')[0]
}
