import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const transferRepository = vi.hoisted(() => vi.fn())
vi.mock('./git-transfer', () => ({ transferRepository }))
vi.mock('../workspace/workspace-settings-files', () => ({
  readWorkspaceSettings: async () => ({
    settings: { type: 'diary', diary: { directory: '日记', timezone: 'UTC', taskIds: [] } },
  }),
}))
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { GitWorkspaceService } from './git-workspace-service'
import { diaryRemoteTip } from './sync-diary'
import { GitBackupError } from '../git-backup/git-backup-error'

let root = ''
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-diary-auth-')))
  transferRepository.mockReset()
  transferRepository.mockResolvedValue({ workspacePath: root, remoteUrl: 'x' })
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function service(
  saved: { username: string; token: string } | null,
  assertDiaryDestination?: (names: string[]) => Promise<void>,
) {
  const state = {
    listLocalWorkspaces: () => [{ workspacePath: root, projectId: 'p' }],
    verifyLocalIdentity: async () => undefined,
    getFixedSpaces: () => ({ personal: { workspacePath: root, diaryRootConfirmed: true } }),
    getSnapshot: async () => ({ sections: {} }),
    getWorkbenchSnapshot: async () => ({
      sections: { 'personal-diary-sync': { remoteUrl: 'https://github.com/me/my-space.git' } },
    }),
    setSection: async () => undefined,
  } as unknown as WorkspaceStateService
  const resolveAuthentication = vi.fn(async () => saved)
  return {
    svc: new GitWorkspaceService(state, { resolveAuthentication, assertDiaryDestination }),
    resolveAuthentication,
  }
}

describe('My Space sync authentication', () => {
  it('rejects memory refs at diary preview and sync, preserving the diary upstream and normal project refs', async () => {
    const url = 'https://github.com/me/my-space.git'
    const ref = 'refs/heads/studio-memory-0123456789abcdef'
    const head = 'a'.repeat(40)
    const main = 'b'.repeat(40)
    const git = vi.fn(async ([command]: string[]) =>
      command === 'ls-remote'
        ? `ref: ${ref}\tHEAD\n${head}\t${ref}\n${main}\trefs/heads/main\n`
        : '',
    )
    await expect(diaryRemoteTip(git, url, 'main')).rejects.toThrow('记忆专用分支')
    await expect(diaryRemoteTip(git, url, 'main', ref, 'diary')).rejects.toThrow('记忆专用分支')
    await expect(diaryRemoteTip(git, url, 'main', 'refs/heads/main')).resolves.toEqual({
      ref: 'refs/heads/main',
      target: main,
    })
    await expect(diaryRemoteTip(git, url, 'main', ref, 'project')).resolves.toEqual({
      ref,
      target: head,
    })
  })

  it('checks the independent memory target before preview and automatic diary transfer, without blocking stop', async () => {
    const deny = vi.fn(async (names: string[]) => {
      if (names.includes('me/my-space')) throw Error('请选择独立日记仓库')
    })
    const { svc, resolveAuthentication } = service(null, deny)
    for (const url of [
      'git@github.com:me/my-space.git',
      'ssh://git@ssh.github.com:443/me/my-space.git',
    ])
      await expect(svc.previewDiaryRepository({ url })).rejects.toThrow('独立日记仓库')
    await expect(svc.transfer({ action: 'diary-sync', workspacePath: root })).rejects.toThrow(
      '独立日记仓库',
    )
    expect(transferRepository).not.toHaveBeenCalled()
    expect(resolveAuthentication).not.toHaveBeenCalled()
    await expect(
      svc.transfer({
        action: 'diary-sync',
        workspacePath: root,
        trigger: 'manual',
        stop: true,
        url: 'https://github.com/me/my-space.git',
      }),
    ).resolves.toMatchObject({ remoteUrl: '' })
  })
  it('uses the saved GitHub account when no one-off credential is given', async () => {
    const { svc, resolveAuthentication } = service({ username: 'me', token: 'saved' })
    await svc.transfer({ action: 'diary-sync', workspacePath: root })
    expect(resolveAuthentication).toHaveBeenCalledWith('https://github.com/me/my-space.git')
    expect(transferRepository.mock.calls[0][1].authentication).toEqual({
      username: 'me',
      token: 'saved',
    })
  })

  it('prefers a one-off token and stays unauthenticated without a saved account', async () => {
    const withToken = service({ username: 'me', token: 'saved' })
    await withToken.svc.transfer({ action: 'diary-sync', workspacePath: root, token: 'once' })
    expect(transferRepository.mock.calls[0][1].authentication).toEqual({
      username: 'git',
      token: 'once',
    })
    const none = service(null)
    await none.svc.transfer({ action: 'diary-sync', workspacePath: root })
    expect(transferRepository.mock.calls[1][1].authentication).toBeUndefined()
  })

  it('logs the git stderr and auth source, and names the missing saved account', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const failure = () =>
      new GitBackupError('AUTHENTICATION_FAILED', 'Git 认证失败，请检查账号、Token 或 SSH 权限', {
        stderr:
          "fatal: could not read Username for 'https://github.com':\n terminal prompts disabled",
      })
    try {
      const none = service(null)
      transferRepository.mockRejectedValueOnce(failure())
      const error = await none.svc
        .transfer({ action: 'diary-sync', workspacePath: root })
        .catch((e: unknown) => e)
      expect(error).toBeInstanceOf(GitBackupError)
      expect((error as GitBackupError).code).toBe('AUTHENTICATION_FAILED')
      expect((error as Error).message).toMatch(/认证/)
      expect((error as Error).message).toContain('尚未保存 GitHub 用户名和 Token')
      const lines = warn.mock.calls.map((call) => String(call[0]))
      const line = lines.find((item) => item.includes('[GitSync] diary-sync failed')) ?? ''
      expect(line).toContain('[GitSync] diary-sync failed')
      // The sync history records the same failure with its reason code.
      expect(lines.at(-1)).toContain('原因=AUTHENTICATION_FAILED')
      expect(line).toContain('"authSource":"none"')
      expect(line).toContain('"host":"github.com"')
      expect(line).toContain('could not read Username')
      expect(line).not.toContain('my-space')

      const saved = service({ username: 'me', token: 'saved' })
      transferRepository.mockRejectedValueOnce(failure())
      const savedError = await saved.svc
        .transfer({ action: 'diary-sync', workspacePath: root })
        .catch((e: unknown) => e)
      expect((savedError as Error).message).toBe('Git 认证失败，请检查账号、Token 或 SSH 权限')
      expect(String(warn.mock.calls.at(-2)?.[0])).toContain('"authSource":"saved-github"')
    } finally {
      warn.mockRestore()
    }
  })
})

describe('private runtime package authentication', () => {
  it('only retains a one-off clone credential for the matching checkout until use, replacement or disposal', async () => {
    const { svc } = service(null)
    const download = vi.spyOn(svc, 'downloadSpaceAsset').mockResolvedValue(Buffer.from('package'))
    const clone = {
      action: 'clone',
      url: 'https://github.com/me/demo.git',
      destinationName: 'demo',
      token: 'once',
    } as const
    const asset = { publisher: 'me/demo', repositoryId: 1, release: 'v1', name: 'site', bytes: 7 }
    const fetch = async (path = root, publisher = asset.publisher) => {
      await svc.downloadProjectAsset(path, { ...asset, publisher }, new AbortController().signal)
      return download.mock.calls.at(-1)?.[2]
    }
    transferRepository.mockResolvedValue({
      workspacePath: root,
      newCopy: true,
      remoteUrl: clone.url,
    })
    await svc.transfer(clone)
    expect(await fetch(root, 'me/other')).toBeUndefined()
    expect(await fetch(root + '/other')).toBeUndefined()
    expect(await fetch()).toBe('once')
    expect(await fetch()).toBeUndefined()
    await svc.transfer(clone)
    await svc.transfer({ ...clone, token: undefined })
    expect(await fetch()).toBeUndefined()
    await svc.transfer(clone)
    svc.clearPackageAuth()
    expect(await fetch()).toBeUndefined()
    transferRepository.mockImplementationOnce(async () => {
      svc.clearPackageAuth()
      return { workspacePath: root, newCopy: true, remoteUrl: clone.url }
    })
    await svc.transfer(clone)
    expect(await fetch()).toBeUndefined()
  })
})
