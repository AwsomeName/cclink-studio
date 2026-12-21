import { constants } from 'node:fs'
import { copyFile, lstat, rename, unlink } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import {
  parseGitHubHttpsRepository,
  type GitTransferInput,
  type GitTransferSnapshot,
  type SyncOriginIssue,
} from '../../shared/git'

type Run = (args: string[]) => Promise<string>
const allBranches = '+refs/heads/*:refs/remotes/origin/*'
const changed = 'Git 同步位置或分支已变化，请重新核对。'
const unsafe = 'Git 的收发地址或上游配置不一致，请在终端核对后再同步。'
export function sameRepository(a: string, b: string) {
  if (a === b) return true
  const parsed = parseGitHubHttpsRepository(a)
  return !!parsed && parsed.url.toLowerCase() === parseGitHubHttpsRepository(b)?.url.toLowerCase()
}

/** Only plain repository addresses may leave the main process. */
export function displayRepository(value: string) {
  if (!value || value.length > 4096 || /[\x00-\x1f\x7f?#]/.test(value)) return
  if (isAbsolute(value) || /^git@[\w.-]+:[\w./-]+$/.test(value)) return value
  if (!/^(?:https:\/\/|ssh:\/\/(?:git@)?)[\w.-]+(?::\d+)?\/[\w./%+-]+$/.test(value)) return
  return value
}

/** Use the same isolated Git configuration as the transfer. Never echo raw config values. */
async function inspect(run: Run, branch: string, saved?: GitTransferSnapshot) {
  const text = await run([
    'config',
    '--null',
    // The isolated runner excludes system/global settings. Include config.worktree
    // so we see the same effective URLs and mappings as fetch and push.
    '--includes',
    '--get-regexp',
    '^(core\\.repositoryformatversion|remote\\.|branch\\.|url\\.|include)',
  ])
  const keys = new Map<string, string[]>()
  for (const pair of text.split('\0')) {
    if (!pair) continue
    const at = pair.indexOf('\n')
    const key = at < 0 ? pair : pair.slice(0, at)
    if (!/^(?:remote\.|branch\.|url\.|include)/.test(key)) continue
    const values = keys.get(key) ?? []
    values.push(at < 0 ? '' : pair.slice(at + 1))
    keys.set(key, values)
  }
  const get = (k: string) => keys.get(k)?.[0]
  const url = get('remote.origin.url')
  const merge = get('branch.' + branch + '.merge')
  const upstream = get('branch.' + branch + '.remote')
  const fetch = get('remote.origin.fetch')
  const push = get('remote.origin.pushurl')
  const other = [...keys.keys()].filter(
    (k) => /^remote\..+\.url$/.test(k) && k !== 'remote.origin.url',
  )
  const invalid =
    [...keys].some(
      ([k, v]) =>
        (k === 'branch.' + branch + '.pushremote' && (v.length !== 1 || v[0] !== 'origin')) ||
        (k === 'remote.pushdefault' && v[0] !== 'origin') ||
        /^url\..+\.(push)?insteadof$/.test(k) ||
        /^remote\.origin\.(mirror|push|vcs|receivepack|uploadpack|proxy)$/.test(k) ||
        (v.length !== 1 &&
          (k.startsWith('remote.origin.') ||
            k === 'branch.' + branch + '.remote' ||
            k === 'branch.' + branch + '.merge')),
    ) ||
    (url !== undefined && !displayRepository(url)) ||
    (push !== undefined && push !== url) ||
    (upstream !== undefined && upstream !== 'origin') ||
    (merge !== undefined && !merge.startsWith('refs/heads/')) ||
    (fetch !== undefined &&
      fetch !== allBranches &&
      (!merge || fetch !== '+' + merge + ':refs/remotes/origin/' + merge.slice(11))) ||
    (!url && [...keys.keys()].some((k) => k.startsWith('remote.origin.')))
  return {
    url,
    trackingRef: merge ?? saved?.originRef,
    merge,
    upstream,
    fetch,
    push,
    invalid,
    other: other.flatMap((key) => (keys.get(key) ?? []).map((address) => ({ key, address }))),
    signature: JSON.stringify([...keys]),
  }
}
type Local = Awaited<ReturnType<typeof inspect>>
function issue(
  local: Local,
  branch: string,
  saved?: GitTransferSnapshot,
  adoptedBackup?: string,
): SyncOriginIssue | undefined {
  if (
    (saved?.branch && saved.branch !== branch) ||
    local.invalid ||
    (saved?.originRef &&
      (saved.branch !== branch ||
        (local.url &&
          (local.merge !== saved.originRef || local.upstream !== 'origin' || !local.fetch))))
  )
    return { kind: 'unsupported', message: unsafe }
  if (!local.url) {
    if (saved?.originRef && local.merge && local.merge !== saved.originRef)
      return { kind: 'unsupported', message: unsafe }
    if (saved?.originRef)
      return { kind: 'removed', message: '原来的 Git 地址已被移除。确认恢复前，改动只保存在本机。' }
    if (
      local.other.some(({ key, address }) => {
        const approved =
          saved?.remoteUrl ?? (key === 'remote.cclink-backup.url' ? adoptedBackup : undefined)
        return !approved || !displayRepository(address) || !sameRepository(address, approved)
      })
    )
      return { kind: 'unsupported', message: unsafe }
  } else if (saved?.remoteUrl && !sameRepository(local.url, saved.remoteUrl)) {
    if (local.push !== undefined) return { kind: 'unsupported', message: unsafe }
    return {
      kind: 'changed',
      current: local.url,
      message: 'Git 地址和上次同步的位置不同。确认前不会收发内容。',
    }
  }
}

export async function readSyncOrigin(run: Run, saved?: GitTransferSnapshot) {
  const branch = (await run(['symbolic-ref', '--short', 'HEAD'])).trim()
  const local = await inspect(run, branch, saved)
  return {
    issue: issue(local, branch, saved),
    url: local.invalid ? undefined : local.url,
    branch,
    upstream: local.trackingRef,
  }
}

export async function prepareSyncOrigin(
  root: string,
  run: Run,
  branch: string,
  url: string,
  input: GitTransferInput,
  saved?: GitTransferSnapshot,
) {
  if (!displayRepository(url)) throw Error(unsafe)
  const local = await inspect(run, branch, saved)
  const problem = issue(
    local,
    branch,
    saved,
    input.action === 'project-sync' && input.adoptBackup ? url : undefined,
  )
  const confirmation = input.confirmOrigin
  if (problem?.kind === 'unsupported') throw Error(problem.message)
  if (confirmation) {
    if (
      input.trigger !== 'manual' ||
      !problem ||
      !saved?.remoteUrl ||
      saved.remoteUrl !== confirmation.previous ||
      (local.url ?? '') !== confirmation.current ||
      (!sameRepository(url, saved.remoteUrl) && (!local.url || !sameRepository(url, local.url)))
    )
      throw Error(changed)
  } else if (problem) {
    const retrying =
      input.trigger === 'manual' &&
      problem.kind === 'changed' &&
      saved?.pendingRemoteUrl === problem.current &&
      sameRepository(url, problem.current)
    if (!retrying) throw Error(problem.message)
  }
  if (
    local.url &&
    !sameRepository(local.url, url) &&
    !confirmation &&
    (!input.changeRepository || (saved?.remoteUrl && !sameRepository(saved.remoteUrl, local.url)))
  )
    throw Error(changed)
  if (local.push !== undefined && !sameRepository(local.push, url)) throw Error(unsafe)
  // Only replace a URL owned by .git/config. A worktree or included URL would
  // remain active alongside the new value if we simply appended another one.
  if (local.url && !sameRepository(local.url, url)) {
    const owned = await run([
      'config',
      '--local',
      '--no-includes',
      '--get-all',
      'remote.origin.url',
    ]).catch(() => '')
    if (owned.trim() !== local.url) throw Error(unsafe)
  }
  const check = async () => {
    if (
      (await run(['symbolic-ref', '--short', 'HEAD'])).trim() !== branch ||
      (await inspect(run, branch)).signature !== local.signature
    )
      throw Error(changed)
  }
  return {
    url: local.url && sameRepository(local.url, url) ? local.url : url,
    upstream: local.trackingRef,
    check,
    // Restoring a confirmed address can leave content conflicts. Track the fetched
    // remote tip without moving HEAD or claiming the local content was uploaded.
    async recordUpstream(ref: string, remoteHead: string, localHead: string) {
      if (local.merge && local.merge !== ref) throw Error(changed)
      const tracking = 'refs/remotes/origin/' + ref.slice('refs/heads/'.length)
      const updates: [string, string][] = []
      if (!local.url || !sameRepository(local.url, url)) updates.push(['remote.origin.url', url])
      if (!local.fetch) updates.push(['remote.origin.fetch', allBranches])
      if (!local.upstream) updates.push(['branch.' + branch + '.remote', 'origin'])
      if (!local.merge) updates.push(['branch.' + branch + '.merge', ref])
      // Git's config lock keeps a concurrent set-url from being overwritten. Publish
      // address, refspec and upstream together, only after remote readback.
      const config = join(root, '.git', 'config')
      const lock = config + '.lock'
      if (updates.length) {
        if (!(await lstat(config)).isFile()) throw Error(unsafe)
        await copyFile(config, lock, constants.COPYFILE_EXCL)
      }
      let ownsLock = updates.length > 0
      try {
        await check()
        for (const [key, value] of updates) await run(['config', '--file', lock, key, value])
        const current = (
          await run(['for-each-ref', '--format=%(refname) %(objectname) %(symref)', tracking])
        ).trim()
        const [name, old, sym] = current.split(' ')
        if (current && (name !== tracking || sym || !/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(old)))
          throw Error(unsafe)
        if (old !== remoteHead)
          await run(['update-ref', '--no-deref', tracking, remoteHead, old || ''])
        if (ownsLock) {
          await rename(lock, config)
          ownsLock = false
        }
      } finally {
        if (ownsLock) await unlink(lock)
      }
      const verified = await inspect(run, branch)
      if (
        (await run(['symbolic-ref', '--short', 'HEAD'])).trim() !== branch ||
        !verified.fetch ||
        !verified.url ||
        !sameRepository(verified.url, url) ||
        verified.invalid ||
        verified.merge !== ref ||
        verified.upstream !== 'origin' ||
        (await run(['rev-parse', '--verify', '@{upstream}'])).trim() !== remoteHead ||
        (await run(['rev-parse', '--verify', 'HEAD'])).trim() !== localHead
      )
        throw Error(changed)
    },
  }
}
