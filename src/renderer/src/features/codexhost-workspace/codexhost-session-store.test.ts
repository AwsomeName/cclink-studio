import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CodexHostSessionView } from '@shared/codexhost-session'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import {
  settleHere,
  codexHostActivityBadge,
  useCodexHostSessionStore,
} from './codexhost-session-store'

const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'machine-1',
  workspaceId: '/w/proj',
  path: '/w/proj',
}

function view(interactions: number): CodexHostSessionView {
  return {
    session: {
      id: 'th1',
      machineId: 'machine-1',
      workspacePath: '/w/proj',
      title: 't',
      harness: 'codex',
      createdAt: 1,
      updatedAt: 1,
    },
    link: 'online',
    turns: [],
    interactions: Array.from({ length: interactions }, (_, index) => ({
      requestId: `r${index}`,
      title: 'Allow?',
      description: '',
      native: true,
      actions: [],
    })),
  }
}

afterEach(() => {
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

describe('CodexHost session store', () => {
  it('drops a snapshot reply that is older than the one on screen', async () => {
    const replies: Array<(value: unknown) => void> = []
    const readSession = vi.fn(
      () => new Promise((resolve) => replies.push(resolve)) as Promise<unknown>,
    )
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
    const store = useCodexHostSessionStore.getState()
    const before = store.loadSession('th1') // still shows the approval
    const after = store.loadSession('th1') // read after answering it
    replies[1]!({ success: true, value: view(0) })
    await after
    replies[0]!({ success: true, value: view(1) })
    await before
    expect(useCodexHostSessionStore.getState().views['th1']!.interactions).toHaveLength(0)
  })

  it('marks appended messages and closed approvals within the same Host epoch only', async () => {
    const before = { ...view(1), epoch: 'e1' }
    const after: CodexHostSessionView = {
      ...view(0),
      epoch: 'e1',
      turns: [
        {
          id: 'turn',
          state: 'completed',
          items: [
            { kind: 'user', id: 'local', text: 'hello' },
            { kind: 'user', id: 'new', text: 'hello' },
          ],
        },
      ],
    }
    const readSession = vi
      .fn()
      .mockResolvedValueOnce({ success: true, value: before })
      .mockResolvedValueOnce({ success: true, value: after })
      .mockResolvedValueOnce({ success: true, value: { ...after, epoch: 'e2' } })
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
    const store = useCodexHostSessionStore.getState()
    await store.loadSession('th1')
    store.trackLocalSend('th1', 'hello')
    await store.loadSession('th1')
    expect(useCodexHostSessionStore.getState().syncNotices.th1).toEqual({
      messageIds: ['new'],
      closedApproval: 'Allow?',
    })
    await store.loadSession('th1')
    expect(useCodexHostSessionStore.getState().syncNotices.th1).toEqual({ messageIds: [] })
  })

  it('reports an approval closed elsewhere only, and only during its turn', async () => {
    const turns = (id: string): CodexHostSessionView['turns'] => [
      { id, state: 'completed', items: [] },
    ]
    const open = { ...view(1), epoch: 'e1', turns: turns('t1') }
    const closed = { ...view(0), epoch: 'e1', turns: turns('t1') }
    const next = { ...view(0), epoch: 'e1', turns: turns('t2') }
    const readSession = vi.fn()
    for (const value of [open, closed, closed, next, open, closed])
      readSession.mockResolvedValueOnce({ success: true, value })
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
    const read = async () => {
      await useCodexHostSessionStore.getState().loadSession('th-closed')
      return useCodexHostSessionStore.getState().syncNotices['th-closed']?.closedApproval
    }
    // `view` names its session th1; notices are kept under the id that was read.
    expect([await read(), await read(), await read(), await read()]).toEqual([
      undefined,
      'Allow?',
      'Allow?',
      undefined,
    ])
    await read()
    const undo = settleHere('th1', open.interactions)
    expect(await read()).toBeUndefined()
    undo()
  })

  it.each(['first snapshot', 'expiry', 'forget', 'failed send'] as const)(
    'does not hide a later Web append after %s',
    async (cleanup) => {
      vi.useFakeTimers()
      try {
        const store = useCodexHostSessionStore.getState()
        const snapshot: CodexHostSessionView = { ...view(0), epoch: 'e1', turns: [] }
        const turn = (id: string) => ({
          id,
          state: 'completed' as const,
          items: [{ kind: 'user' as const, id, text: 'same' }],
        })
        const cancel = store.trackLocalSend('th1', 'same')
        if (cleanup === 'first snapshot') snapshot.turns.push(turn('initial'))
        if (cleanup === 'expiry') vi.advanceTimersByTime(60_000)
        if (cleanup === 'forget') store.forgetView('th1')
        if (cleanup === 'failed send') cancel()
        const readSession = vi.fn(async () => ({
          success: true,
          value: { ...snapshot, turns: [...snapshot.turns] },
        }))
        vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
        await store.loadSession('th1')
        snapshot.turns.push(turn('web'))
        await store.loadSession('th1')
        expect(useCodexHostSessionStore.getState().syncNotices.th1?.messageIds).toEqual(['web'])
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('reports a turn that finishes after the user looked at it and moved on', async () => {
    let state: 'running' | 'completed' = 'completed'
    let id = 'old'
    const readSession = vi.fn(async () => ({
      success: true,
      value: { ...view(0), turns: [{ id, state, items: [] }] },
    }))
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
    const badge = () => {
      const { activities, seenTurns } = useCodexHostSessionStore.getState()
      return codexHostActivityBadge(activities.th1, seenTurns.th1, 'online')
    }
    const { refreshActivity, markSeen } = useCodexHostSessionStore.getState()
    await refreshActivity('th1')
    expect(badge()).toBeNull() // ended before Studio first looked
    id = 'next'
    state = 'running'
    await refreshActivity('th1')
    markSeen('th1')
    expect(badge()).toBe('运行中')
    state = 'completed'
    await refreshActivity('th1')
    expect(badge()).toBe('新完成')
    markSeen('th1')
    expect(badge()).toBeNull()
  })

  it('keeps the link state from notifications over an older session list', async () => {
    const listSessions = vi.fn(async () => ({
      success: true,
      value: { machineName: 'Mac', chatEnabled: true, link: 'online', sessions: [] },
    }))
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { listSessions } } })
    useCodexHostSessionStore.setState({ links: { 'machine-1': 'offline' } })
    await useCodexHostSessionStore.getState().loadWorkspace(ref)
    expect(useCodexHostSessionStore.getState().links['machine-1']).toBe('offline')
  })
})
