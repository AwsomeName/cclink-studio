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
import { GitExecutor } from '../git-backup/git-executor'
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
    getActiveLocalWorkspace: () => ({ workspacePath: root }),
    listLocalWorkspaces: () => [{ workspacePath: root, projectId: 'p-' + name }],
    verifyLocalIdentity: async () => undefined,
    getFixedSpaces: () => ({ personal: { workspacePath: root, diaryRootConfirmed: true } }),
    getSnapshot: async () => ({ sections }),
    getWorkbenchSnapshot: async () => ({ sections }),
    setSection: async (_path: string, key: string, value: unknown) => {
      sections[key] = value
    },
  } as unknown as WorkspaceStateService
  const service = new GitWorkspaceService(store, { resolveAuthentication: async () => null })
  const write = async (path: string, text: string) => {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return { root, sections, service, write, store }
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
  it('restores the approved origin even when the content still needs a decision', async () => {
    const { mini, pro, remote } = await twoMacs()
    const file = '日记/恢复.md'
    await mini.write(file, 'base\n')
    await sync(mini, { url: remote })
    await sync(pro, { url: remote })
    await pro.write(file, 'remote change\n')
    await sync(pro)
    await mini.write(file, 'local change\n')
    const bad = join(state.home, 'not-the-repo.git')
    await git(mini.root, ['remote', 'set-url', 'origin', bad])
    const paused = await sync(mini, {
      trigger: 'manual',
      url: remote,
      confirmOrigin: { previous: remote, current: bad },
    })
    expect(paused.conflict).toBeTruthy()
    expect((await mini.service.getPersonalSpaceSyncStatus(mini.root)).originIssue).toBeUndefined()
    expect(await git(mini.root, ['remote', 'get-url', 'origin'])).toBe(remote)
    expect(await readFile(join(mini.root, file), 'utf8')).toBe('local change\n')
    expect(await git(remote, ['show', 'main:' + file])).toBe('remote change')
    await sync(mini, {
      trigger: 'manual',
      feedback: '采用另一份的写法',
      expectedHead: paused.head,
      expectedTarget: paused.target,
    })
    expect(await readFile(join(mini.root, file), 'utf8')).toBe('remote change\n')
    expect(await git(mini.root, ['rev-parse', '@{u}'])).toBe(
      await git(remote, ['rev-parse', 'main']),
    )
  })

  it('detects per-worktree push destinations before even verifying a saved account', async () => {
    const { mini } = await twoMacs()
    const run = (...args: string[]) => git(mini.root, args)
    const url = 'https://github.com/example/diary.git'
    const push = 'https://github.com/example/other.git'
    await run('init', '--initial-branch=main')
    await run('remote', 'add', 'origin', url)
    await run('config', 'extensions.worktreeConfig', 'true')
    await run('config', '--worktree', 'remote.origin.pushurl', push)
    expect(await run('remote', 'get-url', '--push', 'origin')).toBe(push)
    mini.sections['personal-diary-sync'] = { branch: 'main', remoteUrl: url }
    const assertPrivateRepository = vi.fn(async () => {
      throw Error('unexpected account access')
    })
    const service = new GitWorkspaceService(mini.store, { assertPrivateRepository })
    await expect(sync({ ...mini, service }, { trigger: 'hourly' })).rejects.toThrow('上游')
    expect(assertPrivateRepository).not.toHaveBeenCalled()
  })

  it('pauses before accessing a saved account if the registered origin changed', async () => {
    const { mini } = await twoMacs()
    const authorized = 'https://github.com/example/diary.git'
    const other = 'https://github.com/example/other.git'
    await git(mini.root, ['init', '--initial-branch=main'])
    await git(mini.root, ['remote', 'add', 'origin', other])
    mini.sections['personal-diary-sync'] = { branch: 'main', remoteUrl: authorized }
    const assertPrivateRepository = vi.fn(async () => {
      throw Error('unexpected account access')
    })
    const service = new GitWorkspaceService(mini.store, { assertPrivateRepository })
    await expect(sync({ ...mini, service }, { trigger: 'hourly' })).rejects.toThrow('地址')
    expect(assertPrivateRepository).not.toHaveBeenCalled()
    expect(await git(mini.root, ['remote', 'get-url', 'origin'])).toBe(other)
  })

  it('upgrades a saved address only on sync and never silently restores a changed or removed origin', async () => {
    const { mini, remote, remoteCommits } = await twoMacs()
    expect(await mini.service.syncAddressContext(mini.root)).toContain('没有配置 Git origin')
    await mini.write('日记/一.md', 'first')
    await sync(mini, { url: remote })
    const run = (...args: string[]) => git(mini.root, args)
    const status = () => mini.service.getPersonalSpaceSyncStatus(mini.root)
    const address = () => mini.service.syncAddressContext(mini.root)
    const assertTracking = async () => {
      expect(await run('remote', 'get-url', 'origin')).toBe(remote)
      expect(await run('rev-parse', '@{u}')).toBe(await git(remote, ['rev-parse', 'main']))
      expect(await run('rev-parse', 'HEAD')).toBe(await run('rev-parse', '@{u}'))
    }
    await assertTracking()
    await run('remote', 'remove', 'origin')
    delete (mini.sections['personal-diary-sync'] as { originRef?: string }).originRef
    expect((await status()).paused).toBe(false)
    expect(await address()).toContain(remote)
    expect(await run('remote')).toBe('')
    await sync(mini)
    await assertTracking()
    const other = join(state.home, 'other.git')
    await git(state.home, ['init', '--bare', '--initial-branch=main', other])
    await run('remote', 'set-url', 'origin', other)
    await mini.write('日记/一.md', 'local only')
    expect((await status()).originIssue).toMatchObject({ kind: 'changed', current: other })
    expect(await address()).toContain(other)
    await expect(sync(mini)).rejects.toThrow('地址')
    expect(await remoteCommits()).toBe(1)
    expect(await git(other, ['branch'])).toBe('')
    const restore = {
      trigger: 'manual',
      url: remote,
      confirmOrigin: { previous: remote, current: other },
    }
    await run('remote', 'remove', 'origin')
    await expect(sync(mini, restore)).rejects.toThrow('变化')
    await expect(sync(mini)).rejects.toThrow('移除')
    expect((await status()).originIssue?.kind).toBe('removed')
    await sync(mini, { ...restore, confirmOrigin: { previous: remote, current: '' } })
    await assertTracking()
    await run('remote', 'set-url', '--push', 'origin', other)
    expect((await status()).originIssue?.kind).toBe('unsupported')
    await expect(sync(mini)).rejects.toThrow('上游')
    expect(await git(other, ['branch'])).toBe('')
  })

  it('previews and restores the verified upstream when the remote default branch changes', async () => {
    const { mini, remote } = await twoMacs()
    await mini.write('日记/一.md', 'before')
    await sync(mini, { url: remote })
    await git(remote, ['branch', 'archive', 'main'])
    await git(remote, ['symbolic-ref', 'HEAD', 'refs/heads/archive'])
    await mini.write('日记/一.md', 'after')
    await sync(mini)
    await git(mini.root, ['remote', 'remove', 'origin'])
    const { ref, target } = await mini.service.previewDiaryRepository({ url: remote })
    expect(ref).toBe('refs/heads/main')
    expect(target).toBe(await git(remote, ['rev-parse', 'main']))
    await sync(mini, {
      url: remote,
      trigger: 'manual',
      confirmOrigin: { previous: remote, current: '' },
      diaryPreview: { ref, target },
    })
    expect(await git(mini.root, ['rev-parse', '@{u}'])).toBe(target)
    expect(await git(remote, ['rev-parse', 'archive'])).not.toBe(target)
  })

  it('previews without binding, requires the reviewed tip, and disconnects without deleting content', async () => {
    const { remote, mini, pro, remoteCommits } = await twoMacs()
    const file = '日记/2026/12/1221_周一.md'
    await mini.write('日记/2026/周计划/本周.md', '计划')
    await mini.write(file, '第一版')
    await sync(mini, { url: remote })
    const view = async () => pro.service.previewDiaryRepository({ url: remote })
    const preview = await view()
    expect(preview).toMatchObject({ ref: 'refs/heads/main', diaryCount: 1, examples: [file] })
    expect(pro.sections['personal-diary-sync']).toBeUndefined()
    expect(await readdir(pro.root)).not.toContain('.git')
    await mini.write(file, '第二版')
    await sync(mini)
    await expect(
      sync(pro, { url: remote, diaryPreview: { ref: preview.ref, target: preview.target } }),
    ).rejects.toThrow('重新检查')
    expect(pro.sections['personal-diary-sync']).toBeUndefined()
    const { ref, target } = await view()
    await sync(pro, { url: remote, diaryPreview: { ref, target } })
    expect(await readFile(join(pro.root, file), 'utf8')).toBe('第二版')
    const commits = await remoteCommits()
    await sync(pro, { url: remote, trigger: 'manual', stop: true })
    await pro.write(file, '只在本机')
    await sync(pro, { trigger: 'foreground' })
    expect(await remoteCommits()).toBe(commits)
    expect(await readFile(join(pro.root, file), 'utf8')).toBe('只在本机')
    expect((await pro.service.getPersonalSpaceSyncStatus(pro.root)).configured).toBe(false)
  })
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

  it('keeps the binding when a switch is invalid or unsent work exists, and blocks both automatic destinations until readback', async () => {
    const { remote, mini, pro } = await twoMacs()
    const other = join(state.home, 'other.git')
    await git(state.home, ['init', '--bare', '--initial-branch=main', other])
    await mini.write('日记/a.md', 'a')
    await sync(mini, { url: remote })
    await pro.write('日记/b.md', 'b')
    await sync(pro, { url: other })
    await expect(sync(mini, { url: other })).rejects.toThrow(/无关/)
    const read = () => mini.service.getPersonalSpaceSyncStatus(mini.root)
    expect((await read()).snapshot?.remoteUrl).toBe(remote)
    const next = join(state.home, 'next.git')
    await git(state.home, ['init', '--bare', '--initial-branch=main', next])
    await mini.write('计划/新计划.md', 'week')
    await expect(sync(mini, { url: next })).rejects.toThrow(/待上传/)
    await sync(mini)
    const previous = await git(remote, ['rev-parse', 'main'])
    // Simulate failure of the final snapshot write after the new target received data.
    const store = mini.store
    const set = store.setSection.bind(store)
    const spy = vi.spyOn(store, 'setSection').mockImplementation(async (...args) => {
      const [, k, v] = args
      if (k === 'personal-diary-sync' && (v as { remoteUrl?: string })?.remoteUrl === next)
        throw Error('interrupted')
      return set(...args)
    })
    await expect(sync(mini, { url: next })).rejects.toThrow('interrupted')
    spy.mockRestore()
    expect((await read()).snapshot).toMatchObject({ remoteUrl: remote, pendingRemoteUrl: next })
    const restarted = { ...mini, service: new GitWorkspaceService(store) }
    await expect(sync(restarted, { trigger: 'workspace-enter' })).rejects.toThrow(/待核对/)
    await expect(sync(restarted, { trigger: 'manual', url: other })).rejects.toThrow(/待核对/)
    await sync(restarted, { trigger: 'manual', url: next })
    expect((await read()).snapshot?.pendingRemoteUrl).toBeUndefined()
    expect((await read()).snapshot?.remoteUrl).toBe(next)
    expect(await git(remote, ['rev-parse', 'main'])).toBe(previous)
    expect(await git(next, ['rev-parse', 'main'])).toBe(previous)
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
    const commands = vi.spyOn(GitExecutor.prototype, 'run')
    try {
      expect(await mini.service.syncPersonalSpaceOnExit()).toBeNull()
      const calls = commands.mock.calls
      expect(calls.map(([, args]) => args[3])).toEqual(['status', 'rev-parse'])
      for (const [, , , timeout] of calls) {
        expect(timeout).toBeGreaterThan(0)
        expect(timeout).toBeLessThanOrEqual(15_000)
      }
    } finally {
      commands.mockRestore()
    }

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
    const worktrees = (await git(mini.root, ['worktree', 'list', '--porcelain', '-z']))
      .split('\0')
      .filter((entry) => entry.startsWith('worktree '))
    expect(worktrees).toEqual(['worktree ' + mini.root])
    await expect(readdir(join(leftover, 'review'))).rejects.toMatchObject({ code: 'ENOENT' })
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
