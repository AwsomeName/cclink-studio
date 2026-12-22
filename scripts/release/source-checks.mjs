import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const groups = ['local', 'ui', 'workflow', 'restore', 'update-recovery', 'auth-window']
export const macContext = 'studio/mac-coverage-v1'
export const macDescription = (sha) =>
  'darwin-arm64 node22 | verify + ' + groups.join(',') + ' | ' + sha

export function command(file, args) {
  return execFileSync(file, args, { encoding: 'utf8', timeout: 30_000 })
}

export function macPassed(repository, sha, run = command) {
  // GitHub returns newest first. A pending or failed retry invalidates earlier successes.
  const statuses = JSON.parse(
    run('gh', ['api', `repos/${repository}/commits/${sha}/statuses?per_page=100`]),
  )
  const last = statuses.find((item) => item.context === macContext)
  return (
    last?.state === 'success' &&
    last.creator?.type === 'User' &&
    last.creator.login === repository.split('/')[0] &&
    last.description === macDescription(sha)
  )
}

export function resolveSourceCiState(runs, sourceSha) {
  const run = runs.find(
    (candidate) =>
      candidate.head_sha === sourceSha &&
      candidate.head_branch === 'main' &&
      candidate.event === 'push',
  )
  if (!run) return { state: 'waiting', run: undefined }
  if (run.status !== 'completed') return { state: 'waiting', run }
  return run.conclusion === 'success' ? { state: 'success', run } : { state: 'failed', run }
}

// Used by version CI, the release CLI and the protected release workflow.
// Never accept a green version-only run with the source checks skipped.
export function assertSourceChecks(repository, sha, run = command) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Invalid source SHA')
  const api = (path) => JSON.parse(run('gh', ['api', `repos/${repository}/actions/${path}`]))
  const { workflow_runs } = api(
    `workflows/ci.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=50`,
  )
  const result = resolveSourceCiState(workflow_runs, sha)
  if (result.state !== 'success') throw new Error('Missing successful main push CI for ' + sha)
  const { jobs } = api(`runs/${result.run.id}/jobs?filter=latest&per_page=100`)
  if (!jobs.some((job) => job.name === 'linux-verify' && job.conclusion === 'success'))
    throw new Error('Missing linux-verify for ' + sha)
  if (!macPassed(repository, sha, run)) throw new Error('Missing owner Mac verification for ' + sha)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assertSourceChecks(process.env.GITHUB_REPOSITORY, process.argv[2])
  console.log('Linux CI and owner Mac checks passed for ' + process.argv[2])
}
