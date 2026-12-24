import { GITHUB_REPO } from './changes.mjs'

const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504])

function getOwnerRepo() {
  const [owner, repo] = GITHUB_REPO.split('/')
  if (!owner || !repo) {
    throw new Error(`Invalid GITHUB_REPOSITORY: "${GITHUB_REPO}"`)
  }
  return { owner, repo }
}

function getToken() {
  const token = process.env.GITHUB_TOKEN
  if (!token) {
    throw new Error('GITHUB_TOKEN environment variable is required')
  }
  return token
}

async function githubRequest(method, apiPath, body, { allowNotFound = false } = {}) {
  const url = `https://api.github.com${apiPath}`
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${getToken()}`,
    'User-Agent': 'tsb-release-scripts',
    'X-GitHub-Api-Version': '2022-11-28',
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }

  let lastError
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })

      if (allowNotFound && response.status === 404) {
        return null
      }

      if (!response.ok) {
        const text = await response.text()
        const error = new Error(`GitHub API ${method} ${apiPath} failed (${response.status}): ${text}`)
        error.status = response.status
        if (TRANSIENT_STATUSES.has(response.status) && attempt < 3) {
          lastError = error
          await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)))
          continue
        }
        throw error
      }

      if (response.status === 204) return null
      return await response.json()
    } catch (error) {
      lastError = error
      if (attempt === 3 || (error.status && !TRANSIENT_STATUSES.has(error.status))) {
        throw error
      }
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)))
    }
  }
  throw lastError
}

export async function findOpenPr(headBranch, baseBranch = 'main') {
  const { owner, repo } = getOwnerRepo()
  const params = new URLSearchParams({
    state: 'open',
    head: `${owner}:${headBranch}`,
    base: baseBranch,
  })
  const pulls = await githubRequest('GET', `/repos/${owner}/${repo}/pulls?${params}`)
  return pulls.length > 0 ? pulls[0] : null
}

export async function createPr({ title, body, head, base }) {
  const { owner, repo } = getOwnerRepo()
  return githubRequest('POST', `/repos/${owner}/${repo}/pulls`, { title, body, head, base })
}

export async function updatePr(prNumber, { title, body }) {
  const { owner, repo } = getOwnerRepo()
  return githubRequest('PATCH', `/repos/${owner}/${repo}/pulls/${prNumber}`, { title, body })
}

export async function closePr(prNumber, comment) {
  const { owner, repo } = getOwnerRepo()
  if (comment) {
    await githubRequest('POST', `/repos/${owner}/${repo}/issues/${prNumber}/comments`, {
      body: comment,
    })
  }
  return githubRequest('PATCH', `/repos/${owner}/${repo}/pulls/${prNumber}`, { state: 'closed' })
}

export async function getReleaseByTag(tag) {
  const { owner, repo } = getOwnerRepo()
  return githubRequest(
    'GET',
    `/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`,
    undefined,
    { allowNotFound: true },
  )
}

export async function isNpmVersionPublished(packageName, version) {
  const encoded = encodeURIComponent(packageName)
  const url = `https://registry.npmjs.org/${encoded}`
  const response = await fetch(url, {
    headers: { Accept: 'application/vnd.npm.install-v1+json' },
  })
  if (response.status === 404) {
    return false
  }
  if (!response.ok) {
    throw new Error(`Failed to query npm registry for ${packageName}: HTTP ${response.status}`)
  }
  const data = await response.json()
  return Boolean(data.versions && Object.prototype.hasOwnProperty.call(data.versions, version))
}
