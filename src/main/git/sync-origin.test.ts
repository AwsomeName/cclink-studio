import { describe, it, expect } from 'vitest'
import { prepareSyncOrigin, readSyncOrigin } from './sync-origin'
import type { GitTransferSnapshot } from '../../shared/git'

const saved: GitTransferSnapshot = {
  workspacePath: '/tmp/diary',
  branch: 'main',
  remoteUrl: 'https://github.com/example/diary.git',
  head: 'a',
  target: 'a',
  checkedAt: '',
  changes: '',
  localChanges: '',
  diverged: false,
}
const config =
  (...items: string[]) =>
  async (args: string[]) => {
    if (args[0] === 'symbolic-ref') return 'main\n'
    if (args[0] !== 'config' || !args.includes('--get-regexp')) throw Error('unexpected write')
    return items.join('\0') + '\0'
  }

describe('Studio sync origin policy', () => {
  it('retains an equivalent GitHub URL and an explicitly mapped upstream', async () => {
    const run = config(
      'remote.origin.url\nhttps://github.com/Example/diary',
      'branch.main.remote\norigin',
      'branch.main.merge\nrefs/heads/journal',
      'remote.origin.fetch\n+refs/heads/journal:refs/remotes/origin/journal',
    )
    const binding = await prepareSyncOrigin(
      saved.workspacePath,
      run,
      'main',
      saved.remoteUrl,
      { action: 'diary-sync' },
      saved,
    )
    expect(binding.url).toBe('https://github.com/Example/diary')
    expect(binding.upstream).toBe('refs/heads/journal')
  })
  it.each([
    'remote.origin.url\nhttps://user:secret@example.org/path',
    'remote.origin.pushurl\nhttps://example.org/other.git',
    'remote.origin.fetch\n+refs/heads/*:refs/remotes/other/*',
    'remote.pushdefault\nother',
    'branch.main.remote\nother',
    'url.https://other.example/.insteadof\nhttps://github.com/',
  ])('pauses without returning private config values for %s', async (line) => {
    const result = await readSyncOrigin(
      config('remote.origin.url\n' + saved.remoteUrl, line),
      saved,
    )
    expect(result.issue?.kind).toBe('unsupported')
    expect(JSON.stringify(result)).not.toContain('secret')
  })
  it('rejects stale approval and a conflicting orphaned remote before transfer', async () => {
    const run = config('remote.other.url\nhttps://example.org/other.git')
    await expect(
      prepareSyncOrigin(
        saved.workspacePath,
        run,
        'main',
        saved.remoteUrl,
        { action: 'project-sync' },
        saved,
      ),
    ).rejects.toThrow('上游')
    const next = 'https://github.com/example/new.git'
    const current = config('remote.origin.url\n' + next)
    const decision = {
      action: 'diary-sync',
      trigger: 'manual',
      confirmOrigin: { previous: saved.remoteUrl, current: next },
    } as const
    await expect(
      prepareSyncOrigin(saved.workspacePath, current, 'main', next, decision, saved),
    ).resolves.toMatchObject({ url: next })
    await expect(
      prepareSyncOrigin(
        saved.workspacePath,
        current,
        'main',
        next,
        { ...decision, trigger: 'hourly' },
        saved,
      ),
    ).rejects.toThrow('变化')
  })
})
