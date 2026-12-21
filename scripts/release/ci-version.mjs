import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  compareStableVersions,
  isVersionOnlyPackageChange,
  resolveRemoteTagCommit,
  selectSuccessfulWorkflowRun,
} from '../oss-release.mjs'

// Only the release script's atomic main + tag push may reuse its parent's full CI.
// Any missing proof (including an unavailable GitHub API) means running both Mac jobs.
export function canReuseSourceCi(env, run = command) {
  const { GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA, PUSH_BEFORE, GITHUB_REPOSITORY } = env
  if (GITHUB_EVENT_NAME !== 'push' || GITHUB_REF !== 'refs/heads/main') return false
  const git = (...args) => run('git', args).trimEnd()
  if (git('rev-parse', 'HEAD') !== GITHUB_SHA) return false
  const parent = git('show', '-s', '--format=%P', 'HEAD')
  if (!/^[a-f0-9]{40}$/.test(parent) || parent !== PUSH_BEFORE) return false
  if (git('diff', '--name-status', parent, 'HEAD') !== 'M\tpackage.json') return false
  if (git('diff', '--summary', parent, 'HEAD')) return false

  const before = JSON.parse(git('show', 'HEAD^:package.json'))
  const packageText = run('git', ['show', 'HEAD:package.json'])
  const after = JSON.parse(packageText)
  // Match prepareReleaseVersion's serialization, including rejecting duplicate JSON keys.
  if (typeof after.version !== 'string' || packageText !== JSON.stringify(after, null, 2) + '\n')
    return false
  const tag = `v${after.version}`
  if (!isVersionOnlyPackageChange(before, after, after.version)) return false
  if (compareStableVersions(after.version, before.version) <= 0) return false
  if (git('log', '-1', '--format=%s') !== `chore: prepare ${tag}`) return false
  const refs = git('ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`)
  if (resolveRemoteTagCommit(refs, tag) !== GITHUB_SHA) return false

  const api = (path) => JSON.parse(run('gh', ['api', `repos/${GITHUB_REPOSITORY}/actions/${path}`]))
  const { workflow_runs } = api(
    `workflows/ci.yml/runs?branch=main&event=push&head_sha=${parent}&per_page=50`,
  )
  const source = selectSuccessfulWorkflowRun(workflow_runs, parent)
  if (!source) return false
  // A green version check with skipped Mac jobs cannot itself authorize another skip.
  const { jobs } = api(`runs/${source.id}/jobs?filter=latest&per_page=100`)
  return ['verify', 'smoke'].every((name) =>
    jobs.some((job) => job.name === name && job.conclusion === 'success'),
  )
}

function command(file, args) {
  return execFileSync(file, args, { encoding: 'utf8', timeout: 30_000 })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let reuse = false
  try {
    reuse = canReuseSourceCi(process.env)
  } catch {
    console.warn('Could not verify the version push. Running full CI.')
  }
  console.log(reuse ? `Reusing full CI for ${process.env.PUSH_BEFORE}` : 'Running full CI')
  appendFileSync(process.env.GITHUB_OUTPUT, `reuse=${reuse}\n`)
}
