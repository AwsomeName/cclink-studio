import { execFile } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ home: '' }))
vi.mock('electron', () => ({ app: { getPath: () => state.home } }))

import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { GitWorkspaceService } from './git-workspace-service'
import { PERSONAL_SYNC_ROUND_SECTION } from './personal-space-sync'

const exec = promisify(execFile)

/** The remote stays readable but refuses new objects, so only the push itself fails. */
async function refuseWrites(remote: string, writable: boolean) {
  const mode = writable ? 0o755 : 0o555
  const objects = join(remote, 'objects')
  for (const name of await readdir(objects)) await chmod(join(objects, name), mode)
  await chmod(objects, mode)
}
const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const git = async (cwd: string, args: string[]) =>
  (
    await exec('git', ['-c', 'credential.helper=', '-c', 'core.quotepath=false', ...args], {
      cwd,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
  ).stdout.trim()

const settings = {
  version: 1,
  name: '我的空间',
  type: 'diary',
  diary: { directory: '日记', timezone: 'Asia/Shanghai', taskIds: [] },
}

/** One “Mac”: its own My Space folder and its own Studio state, synthetic data only. */
async function computer(home: string, name: string) {
  const root = join(home, name, '我的空间')
  await mkdir(join(root, '.cclink-studio'), { recursive: true })
  await writeFile(
    join(root, '.cclink-studio', 'workspace-settings.json'),
    JSON.stringify(settings, null, 2) + '\n',
  )
  const sections: Record<string, unknown> = {}
  const store = {
    listLocalWorkspaces: () => [{ workspacePath: root, projectId: 'p-' + name }],
    verifyLocalIdentity: async () => undefined,
    getFixedSpaces: () => ({ personal: { workspacePath: root, diaryRootConfirmed: true } }),
    getSnapshot: async () => ({ sections }),
    setSection: async (_path: string, key: string, value: unknown) => {
      sections[key] = value
    },
  } as unknown as WorkspaceStateService
  const service = new GitWorkspaceService(store, { resolveAuthentication: async () => null })
  const write = async (path: string, text: string) => {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return { root, sections, service, write }
}

async function twoMacs() {
  state.home = await realpath(await mkdtemp(join(tmpdir(), 'personal-space-sync-')))
  roots.push(state.home)
  const remote = join(state.home, 'remote.git')
  await git(state.home, ['init', '--bare', '--initial-branch=main', remote])
  const mini = await computer(state.home, 'Mac mini')
  const pro = await computer(state.home, 'MacBook Pro')
  const remoteCommits = async () =>
    Number(await git(remote, ['rev-list', '--count', 'main']).catch(() => '0'))
  return { remote, mini, pro, remoteCommits }
}

const sync = (mac: Awaited<ReturnType<typeof computer>>, extra: Record<string, unknown> = {}) =>
  mac.service.transfer({
    action: 'diary-sync',
    workspacePath: mac.root,
    ...extra,
  } as Parameters<GitWorkspaceService['transfer']>[0])

describe('My Space on two Macs', { timeout: 60_000 }, () => {
  it('saving only writes this Mac; a round uploads; the other Mac receives on its next round', async () => {
    const { remote, mini, pro, remoteCommits } = await twoMacs()
    await mini.write('日记/2026/12/1219_周六.md', '上午写了计划\n')
    await sync(mini, { url: remote, trigger: 'setup' })
    await sync(pro, { url: remote, trigger: 'setup' })
    expect(await readFile(join(pro.root, '日记/2026/12/1219_周六.md'), 'utf8')).toBe(
      '上午写了计划\n',
    )

    // Saving on the MacBook is local only.
    await pro.write('日记/2026/12/1219_周六.md', '上午写了计划\n下午去散步\n')
    const before = await remoteCommits()
    const pending = await pro.service.getPersonalSpaceSyncStatus(pro.root)
    expect(pending).toMatchObject({ configured: true, changed: 1, unpushed: 0, pendingFiles: 1 })
    expect(await remoteCommits()).toBe(before)
    await sync(mini, { trigger: 'workspace-enter' })
    expect(await readFile(join(mini.root, '日记/2026/12/1219_周六.md'), 'utf8')).toBe(
      '上午写了计划\n',
    )

    // The MacBook's hourly round uploads it; the Mac mini sees it when it enters again.
    await sync(pro, { trigger: 'hourly' })
    expect(await pro.service.getPersonalSpaceSyncStatus(pro.root)).toMatchObject({
      pendingFiles: 0,
    })
    await sync(mini, { trigger: 'workspace-enter' })
    expect(await readFile(join(mini.root, '日记/2026/12/1219_周六.md'), 'utf8')).toContain(
      '下午去散步',
    )
    const records = await pro.service.listSyncEvents(pro.root)
    expect(records.map((r) => r.trigger)).toEqual(expect.arrayContaining(['setup', 'hourly']))
  })

  it('counts a commit whose push failed as waiting to upload, then sends it exactly once', async () => {
    const { remote, mini, remoteCommits } = await twoMacs()
    await mini.write('日记/a.md', 'one\n')
    await sync(mini, { url: remote })
    const sent = await remoteCommits()

    await mini.write('日记/a.md', 'one\ntwo\n')
    await refuseWrites(remote, false)
    await expect(sync(mini, { trigger: 'manual' })).rejects.toThrow()
    await refuseWrites(remote, true)
    // The edit was committed locally before the push failed: still waiting, not “synced”.
    expect(await mini.service.getPersonalSpaceSyncStatus(mini.root)).toMatchObject({
      changed: 0,
      unpushed: 1,
      pendingFiles: 1,
    })

    await sync(mini, { trigger: 'foreground' })
    expect(await remoteCommits()).toBe(sent + 1)
    expect(await mini.service.getPersonalSpaceSyncStatus(mini.root)).toMatchObject({
      pendingFiles: 0,
    })
  })

  it('treats a push that reached GitHub but was never confirmed as done, without a second commit', async () => {
    const { remote, mini, remoteCommits } = await twoMacs()
    await mini.write('日记/a.md', 'one\n')
    await sync(mini, { url: remote })
    await mini.write('日记/a.md', 'one\ntwo\n')
    // Simulate: Studio committed and pushed, then was killed before it could record success.
    await git(mini.root, ['add', '--', '日记/a.md'])
    await git(mini.root, ['-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-m', 'x'])
    await git(mini.root, ['push', remote, 'HEAD:refs/heads/main'])
    const pushed = await remoteCommits()
    await sync(mini, { trigger: 'workspace-enter' })
    expect(await remoteCommits()).toBe(pushed)
    expect(await git(remote, ['rev-parse', 'main'])).toBe(
      await git(mini.root, ['rev-parse', 'HEAD']),
    )
  })

  it('runs overlapping automatic rounds once', async () => {
    const { remote, mini, remoteCommits } = await twoMacs()
    await mini.write('日记/a.md', 'one\n')
    await sync(mini, { url: remote })
    const before = await remoteCommits()
    await mini.write('日记/a.md', 'one\ntwo\n')
    await Promise.all([
      sync(mini, { trigger: 'workspace-enter' }),
      sync(mini, { trigger: 'hourly' }),
      sync(mini, { trigger: 'foreground' }),
    ])
    expect(await remoteCommits()).toBe(before + 1)
    const rounds = (await mini.service.listSyncEvents(mini.root)).filter(
      (r) =>
        r.action === 'diary-sync' &&
        ['workspace-enter', 'hourly', 'foreground'].includes(r.trigger ?? ''),
    )
    expect(rounds).toHaveLength(1)
  })

  it('uploads once while quitting, and leaves files here when it cannot', async () => {
    const { remote, mini, pro, remoteCommits } = await twoMacs()
    await mini.write('日记/a.md', 'one\n')
    await sync(mini, { url: remote })
    expect(await mini.service.syncPersonalSpaceOnExit()).toBeNull() // nothing waiting

    await mini.write('日记/a.md', 'one\ntwo\n')
    expect(await mini.service.syncPersonalSpaceOnExit({ dirty: true })).toMatchObject({
      outcome: 'skipped',
      reasonCode: 'DIRTY_TABS',
    })
    const started = Date.now()
    expect(await mini.service.syncPersonalSpaceOnExit({ timeoutMs: 0 })).toMatchObject({
      outcome: 'skipped',
      reasonCode: 'EXIT_TIMEOUT',
    })
    expect(Date.now() - started).toBeLessThan(2_000)

    await rename(remote, remote + '.offline')
    expect(await mini.service.syncPersonalSpaceOnExit()).toMatchObject({ outcome: 'failed' })
    expect(await mini.service.getPersonalSpaceSyncStatus(mini.root)).toMatchObject({
      pendingFiles: 1,
      lastExit: { outcome: 'failed' },
    })
    await rename(remote + '.offline', remote)

    const before = await remoteCommits()
    expect(await mini.service.syncPersonalSpaceOnExit()).toMatchObject({ outcome: 'succeeded' })
    expect(await remoteCommits()).toBe(before + 1)
    await sync(pro, { url: remote })
    expect(await readFile(join(pro.root, '日记/a.md'), 'utf8')).toBe('one\ntwo\n')
    const exitRecords = (await mini.service.listSyncEvents(mini.root)).filter(
      (r) => r.trigger === 'exit',
    )
    expect(exitRecords.map((r) => r.outcome)).toEqual(
      expect.arrayContaining(['skipped', 'failed', 'succeeded']),
    )
  })

  it('cleans up after a round that was killed, but never a lock someone is using now', async () => {
    const { remote, mini, remoteCommits } = await twoMacs()
    await mini.write('日记/a.md', 'one\n')
    await sync(mini, { url: remote })
    // Leftovers of a killed round: its review worktree, a stale index lock, the round marker.
    const leftover = await mkdtemp(join(tmpdir(), 'studio-sync-'))
    await git(mini.root, ['worktree', 'add', '--detach', join(leftover, 'review'), 'HEAD'])
    const lock = join(mini.root, '.git', 'index.lock')
    await writeFile(lock, '')
    const old = new Date(Date.now() - 3_600_000 - process.uptime() * 1000)
    await utimes(lock, old, old)
    mini.sections[PERSONAL_SYNC_ROUND_SECTION] = {
      round: { id: 'killed', trigger: 'hourly', startedAt: old.toISOString() },
    }
    await mini.write('日记/a.md', 'one\ntwo\n')
    const before = await remoteCommits()
    await sync(mini, { trigger: 'workspace-enter' })
    expect(await remoteCommits()).toBe(before + 1)
    expect(await git(mini.root, ['worktree', 'list'])).not.toContain('studio-sync-')
    const status = await mini.service.getPersonalSpaceSyncStatus(mini.root)
    expect(status.recoveredAt).toBeTruthy()
    expect(mini.sections[PERSONAL_SYNC_ROUND_SECTION]).not.toHaveProperty('round')
    const records = await mini.service.listSyncEvents(mini.root)
    expect(records.some((r) => r.reasonCode === 'INTERRUPTED_RECOVERED')).toBe(true)

    // A lock newer than this process belongs to another program: stop, touch nothing.
    await writeFile(lock, '')
    mini.sections[PERSONAL_SYNC_ROUND_SECTION] = {
      round: { id: 'killed-again', startedAt: new Date().toISOString() },
    }
    await mini.write('日记/a.md', 'one\ntwo\nthree\n')
    await expect(sync(mini, { trigger: 'workspace-enter' })).rejects.toThrow(/其他程序/)
    expect(await readFile(lock, 'utf8')).toBe('')
    await rm(lock)
  })
})
