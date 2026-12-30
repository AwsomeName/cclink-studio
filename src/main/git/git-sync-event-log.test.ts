import { describe, expect, it, vi } from 'vitest'
import { GitSyncEventLog } from './git-sync-event-log'
import { GIT_SYNC_HISTORY_SECTION, formatGitSyncEventLine } from '../../shared/git/git-sync-events'

function memoryStore() {
  const sections: Record<string, Record<string, unknown>> = {}
  return {
    sections,
    getWorkbenchSnapshot: vi.fn(async (path: string) => ({ sections: sections[path] ?? {} })),
    setSection: vi.fn(async (path: string, section: string, value: unknown) => {
      sections[path] = { ...(sections[path] ?? {}), [section]: value }
    }),
  }
}

describe('GitSyncEventLog', () => {
  it('keeps the last 10 per project and redacts tokens, credentials and home paths', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = memoryStore()
    const log = new GitSyncEventLog(store, () => new Date('2026-12-06T12:00:00Z'))
    for (let i = 0; i < 12; i += 1)
      await log.record('/Users/someone/Desktop/neu-risk', {
        mode: 'project-sync',
        action: 'project-sync',
        trigger: 'hourly',
        outcome: 'succeeded',
        durationMs: i,
      })
    await log.record('/Users/someone/Desktop/neu-risk', {
      mode: 'git-managed',
      action: 'push',
      outcome: 'failed',
      reasonCode: 'AUTHENTICATION_FAILED',
      durationMs: 5,
      message:
        'fatal: https://me:ghp_abcdefghijklmnopqrstuvwxyz0123@github.com/a/b.git token=xyz /Users/someone/x',
    })
    const saved = store.sections['/Users/someone/Desktop/neu-risk'][
      GIT_SYNC_HISTORY_SECTION
    ] as Array<{ message?: string; workspace: string }>
    expect(saved).toHaveLength(10)
    const last = saved.at(-1)!
    expect(last.workspace).toBe('neu-risk')
    expect(last.message).not.toMatch(/ghp_|me:|xyz|someone/)
    expect(await log.list(null)).toHaveLength(13)
    expect(formatGitSyncEventLine(last as never)).toContain('原因=AUTHENTICATION_FAILED')
  })

  it('still keeps the event in memory when persisting fails', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const store = memoryStore()
    store.setSection.mockRejectedValue(new Error('disk'))
    const log = new GitSyncEventLog(store)
    await log.record('/tmp/p', {
      mode: 'clone',
      action: 'clone',
      outcome: 'succeeded',
      durationMs: 1,
    })
    expect(await log.list(null)).toHaveLength(1)
  })

  it('keeps both records when two arrive at once for the same project', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const store = memoryStore()
    const slow = store.getWorkbenchSnapshot.getMockImplementation()!
    store.getWorkbenchSnapshot.mockImplementation(async (path: string) => {
      await new Promise((r) => setTimeout(r, 5))
      return slow(path)
    })
    const log = new GitSyncEventLog(store)
    const draft = {
      mode: 'git-managed',
      action: 'fetch',
      outcome: 'succeeded',
      durationMs: 1,
    } as const
    await Promise.all([
      log.record('/tmp/p', draft),
      log.record('/tmp/p', { ...draft, action: 'pull' }),
    ])
    expect((await log.list('/tmp/p')).map((e) => e.action)).toEqual(['fetch', 'pull'])
  })
})
