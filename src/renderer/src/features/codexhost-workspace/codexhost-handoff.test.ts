import { afterEach, expect, it, vi } from 'vitest'
import type { CodexHostSessionSummary, CodexHostSessionView } from '@shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import {
  useCodexHostSessionStore as host,
  cancelHostSwitch,
  canStartNewHostSession,
  requestHostSwitch,
  resolveHandoffPivot,
  returnToHandoffSource,
  switchBlock,
  enqueueCodexHostMessage,
} from './codexhost-session-store'
const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'mac',
  workspaceId: '/p',
  path: '/p',
}
const source: CodexHostSessionSummary = {
  id: 'a',
  title: 'same',
  machineId: 'mac',
  workspacePath: '/p',
  createdAt: 1,
  updatedAt: 1,
  harness: 'codex',
}
const target: CodexHostSessionSummary = {
  ...source,
  id: 'b',
  harness: 'claude-code',
  handoff: {
    sourceId: 'a',
    sourceHarness: 'codex',
    createdAt: 2,
    included: 1,
    boundary: 1,
    omitted: 0,
  },
}
const input = {
  ref,
  sessionId: 'a',
  epoch: 'e',
  turnId: 't',
  completedTurnId: 't',
  target: 'claude-code' as const,
}
function setup(running = false) {
  const view: CodexHostSessionView = {
    epoch: 'e',
    session: source,
    link: 'online',
    turns: [{ id: 't', items: [], state: 'completed' }],
    interactions: [],
  }
  const data = {
    machineName: 'Machine',
    link: 'online' as const,
    chatEnabled: true,
    sessions: [source, target],
  }
  const onScreen: CodexHostSessionView = running
    ? { ...view, activeTurnId: 't', turns: [{ id: 't', state: 'running', items: [] }] }
    : view
  host.setState({
    workspaces: { [workspaceRefKey(ref)!]: { selectedSessionId: 'a', data } },
    views: { a: onScreen },
    links: { mac: 'online' },
    drafts: { a: { text: 'draft', images: [] } },
  })
  const handoff = vi.fn().mockResolvedValue({ success: true, value: target })
  const sendMessage = vi.fn()
  const open = vi.fn()
  const readSession = vi.fn().mockResolvedValue({ success: true, value: view })
  vi.stubGlobal('window', {
    cclinkStudio: {
      codexHostWorkspace: {
        handoff,
        sendMessage,
        readSession,
        listSessions: async () => ({ success: true, value: data }),
      },
    },
  })
  return {
    view,
    handoff,
    readSession,
    sendMessage,
    open,
    request: () => requestHostSwitch(input, () => true, open),
  }
}
afterEach(() => {
  host.setState(host.getInitialState(), true)
  vi.unstubAllGlobals()
})
it('runs a single handoff before queue dispatch and never sends the draft', async () => {
  const { request, handoff, sendMessage, open } = setup(true)
  enqueueCodexHostMessage('a', 'queued', [], host.getState().views.a)
  await request()
  expect(handoff).not.toHaveBeenCalled()
  enqueueCodexHostMessage('a', 'queued while reserved', [], host.getState().views.a)
  expect(host.getState().outboxes.a?.items).toHaveLength(2)
  await Promise.all([host.getState().loadSession('a'), host.getState().loadSession('a')])
  expect(handoff).toHaveBeenCalledTimes(1)
  expect(open).toHaveBeenCalledWith('b')
  expect(sendMessage).not.toHaveBeenCalled()
  expect(host.getState().drafts.b?.text).toBe('draft')
  expect(host.getState().outboxes.a?.pauseReason).toBeTruthy()
  expect(host.getState().outboxes.b).toBeUndefined()
})
it.each(['cancel', 'epoch', 'interrupted', 'failed', 'different'])(
  'does not switch on %s',
  async (mode) => {
    const { request, handoff, readSession, view } = setup(true)
    await request()
    if (mode === 'cancel') cancelHostSwitch('a')
    if (mode === 'epoch') view.epoch = 'new'
    if (mode === 'interrupted' || mode === 'failed') view.turns[0]!.state = mode
    if (mode === 'different') view.turns[0]!.id = 'new'
    readSession.mockResolvedValue({ success: true, value: view })
    await host.getState().loadSession('a')
    expect(handoff).not.toHaveBeenCalled()
    expect(host.getState().handoffs.a).toBeUndefined()
  },
)
it('blocks double clicks, keeps edited drafts in place and does not navigate on a late receipt', async () => {
  const { request, handoff, open } = setup()
  const first = request()
  await request()
  host.getState().updateDraft('a', (d) => ({ ...d, text: 'later' }))
  await first
  expect(handoff).toHaveBeenCalledTimes(1)
  expect(open).not.toHaveBeenCalled()
  expect(host.getState().drafts.a?.text).toBe('later')
})
it('an uncertain reply never retries and pending approvals block switching', async () => {
  const { request, handoff, view } = setup()
  handoff.mockResolvedValue({ success: false, error: { code: 'HANDOFF_UNKNOWN' } })
  await request()
  await request()
  expect(handoff).toHaveBeenCalledTimes(1)
  expect(host.getState().handoffs.a?.phase).toBe('unknown')
  host.setState({
    handoffs: {},
    views: {
      a: {
        ...view,
        interactions: [
          { native: true, requestId: 3, title: 'approval', actions: [], description: '' },
        ],
      },
    },
  })
  expect(switchBlock('a', ref)).toContain('审批')
})
it('does not offer a switch for a delegated session in its own worktree', () => {
  setup()
  const [entry] = Object.values(host.getState().workspaces)
  const sessions = [{ ...source, worktree: 'task' }, target]
  host.setState({
    workspaces: { [workspaceRefKey(ref)!]: { ...entry!, data: { ...entry!.data!, sessions } } },
  })
  expect(switchBlock('a', ref)).toContain('worktree')
})

it('pivots an empty handed-off segment to a third AI without becoming a new session and prunes the unused segment', async () => {
  const third: CodexHostSessionSummary = {
    ...source,
    id: 'c',
    harness: 'antigravity',
    handoff: {
      sourceId: 'a',
      sourceHarness: 'codex',
      createdAt: 3,
      included: 1,
      boundary: 1,
      omitted: 0,
    },
  }
  const sourceView: CodexHostSessionView = {
    epoch: 'e',
    session: source,
    link: 'online',
    turns: [{ id: 't', items: [{ id: 'u1', kind: 'user', text: 'hi' }], state: 'completed' }],
    interactions: [],
  }
  const emptyTargetView: CodexHostSessionView = {
    epoch: 'e',
    session: target,
    link: 'online',
    turns: [],
    interactions: [],
  }
  const dataAfter = {
    machineName: 'Machine',
    link: 'online' as const,
    chatEnabled: true,
    sessions: [source, target, third],
  }
  host.setState({
    workspaces: {
      [workspaceRefKey(ref)!]: {
        selectedSessionId: 'b',
        data: { ...dataAfter, sessions: [source, target] },
      },
    },
    views: { a: sourceView, b: emptyTargetView },
    links: { mac: 'online' },
    drafts: { b: { text: 'second draft', images: [] } },
  })
  const handoff = vi.fn().mockResolvedValue({ success: true, value: third })
  const removeSession = vi.fn().mockResolvedValue({ success: true, value: null })
  const open = vi.fn((id: string) => {
    host.setState((s) => ({
      workspaces: {
        ...s.workspaces,
        [workspaceRefKey(ref)!]: { ...s.workspaces[workspaceRefKey(ref)!]!, selectedSessionId: id },
      },
    }))
  })
  vi.stubGlobal('window', {
    cclinkStudio: {
      codexHostWorkspace: {
        handoff,
        removeSession,
        readSession: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
          success: true,
          value:
            sessionId === 'a'
              ? sourceView
              : sessionId === 'b'
                ? emptyTargetView
                : { epoch: 'e', session: third, link: 'online', turns: [], interactions: [] },
        })),
        listSessions: async () => ({ success: true, value: dataAfter }),
      },
    },
  })

  expect(canStartNewHostSession('b', ref)).toBe(false)
  const pivot = resolveHandoffPivot('b', ref)
  expect(pivot).toEqual({
    kind: 'ready',
    sourceId: 'a',
    sourceHarness: 'codex',
    sourceEpoch: 'e',
    sourceTurnId: 't',
    completedTurnId: 't',
    isEmptySegment: true,
  })

  await requestHostSwitch(
    {
      ref,
      sessionId: 'a',
      epoch: 'e',
      turnId: 't',
      completedTurnId: 't',
      target: 'antigravity',
    },
    () => true,
    open,
    'b',
  )

  expect(handoff).toHaveBeenCalledTimes(1)
  expect(handoff).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: 'a', completedTurnId: 't', target: 'antigravity' }),
  )
  expect(open).toHaveBeenCalledWith('c')
  expect(host.getState().drafts.c?.text).toBe('second draft')
  expect(host.getState().drafts.b).toBeUndefined()
  expect(removeSession).toHaveBeenCalledWith({ sessionId: 'b' })
})

it('returns directly to the predecessor when switching back to the source AI and blocks if source moved on', () => {
  const sourceView: CodexHostSessionView = {
    epoch: 'e',
    session: source,
    link: 'online',
    turns: [{ id: 't', items: [], state: 'completed' }],
    interactions: [],
  }
  const emptyTargetView: CodexHostSessionView = {
    epoch: 'e',
    session: target,
    link: 'online',
    turns: [],
    interactions: [],
  }
  const removeSession = vi.fn().mockResolvedValue({ success: true, value: null })
  vi.stubGlobal('window', {
    cclinkStudio: {
      codexHostWorkspace: {
        removeSession,
        readSession: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
          success: true,
          value: sessionId === 'a' ? sourceView : emptyTargetView,
        })),
      },
    },
  })
  host.setState({
    workspaces: {
      [workspaceRefKey(ref)!]: {
        selectedSessionId: 'b',
        data: {
          machineName: 'Machine',
          link: 'online',
          chatEnabled: true,
          sessions: [source, target],
        },
      },
    },
    views: { a: sourceView, b: emptyTargetView },
    links: { mac: 'online' },
    drafts: { b: { text: 'back to codex', images: [] } },
  })

  const open = vi.fn((id: string) => {
    host.setState((s) => ({
      workspaces: {
        ...s.workspaces,
        [workspaceRefKey(ref)!]: { ...s.workspaces[workspaceRefKey(ref)!]!, selectedSessionId: id },
      },
    }))
  })
  expect(
    returnToHandoffSource({
      ref,
      sessionId: 'b',
      sourceId: 'a',
      current: () => true,
      open,
    }),
  ).toBe(true)
  expect(open).toHaveBeenCalledWith('a')
  expect(host.getState().drafts.a?.text).toBe('back to codex')
  expect(removeSession).toHaveBeenCalledWith({ sessionId: 'b' })

  // If the predecessor progressed beyond the handoff boundary, pivot must block instead of silently switching.
  host.setState({
    workspaces: {
      [workspaceRefKey(ref)!]: {
        selectedSessionId: 'b',
        data: {
          machineName: 'Machine',
          link: 'online',
          chatEnabled: true,
          sessions: [source, target],
        },
      },
    },
    views: {
      a: {
        ...sourceView,
        turns: [
          { id: 't', items: [], state: 'completed' },
          { id: 't2', items: [], state: 'completed' },
        ],
      },
      b: emptyTargetView,
    },
  })
  expect(resolveHandoffPivot('b', ref)).toEqual({
    kind: 'blocked',
    reason: '前段会话轮次已变化，请返回原段核对后再切换',
  })
})

it('locks both current and predecessor sessions during pivoted handoff and keeps pinned or non-empty segments', async () => {
  const third: CodexHostSessionSummary = {
    ...source,
    id: 'c',
    harness: 'antigravity',
    handoff: {
      sourceId: 'a',
      sourceHarness: 'codex',
      createdAt: 3,
      included: 1,
      boundary: 1,
      omitted: 0,
    },
  }
  const sourceView: CodexHostSessionView = {
    epoch: 'e',
    session: source,
    link: 'online',
    turns: [{ id: 't', items: [{ id: 'u1', kind: 'user', text: 'hi' }], state: 'completed' }],
    interactions: [],
  }
  const failedHandedOffView: CodexHostSessionView = {
    epoch: 'e',
    session: target,
    link: 'online',
    turns: [
      {
        id: 'tb1',
        state: 'failed',
        items: [{ id: 'ub1', kind: 'user', text: '重试这句' }],
      },
    ],
    interactions: [],
  }
  let releaseList!: () => void
  const listWait = new Promise<void>((resolve) => {
    releaseList = resolve
  })
  const dataAfter = {
    machineName: 'Machine',
    link: 'online' as const,
    chatEnabled: true,
    sessions: [source, target, third],
  }
  const handoff = vi.fn().mockResolvedValue({ success: true, value: third })
  const removeSession = vi.fn().mockResolvedValue({ success: true, value: null })
  vi.stubGlobal('window', {
    cclinkStudio: {
      codexHostWorkspace: {
        handoff,
        removeSession,
        readSession: vi.fn(async ({ sessionId }: { sessionId: string }) => ({
          success: true,
          value:
            sessionId === 'a'
              ? sourceView
              : sessionId === 'b'
                ? failedHandedOffView
                : { epoch: 'e', session: third, link: 'online', turns: [], interactions: [] },
        })),
        listSessions: vi.fn(async () => {
          await listWait
          return { success: true, value: dataAfter }
        }),
      },
    },
  })
  host.setState({
    workspaces: {
      [workspaceRefKey(ref)!]: {
        selectedSessionId: 'b',
        data: { ...dataAfter, sessions: [source, target] },
      },
    },
    views: { a: sourceView, b: failedHandedOffView },
    links: { mac: 'online' },
    // Whitespace-only draft must not block carrying over the failed first user prompt.
    drafts: { b: { text: '   ', images: [] } },
  })
  const open = vi.fn((id: string) => {
    host.setState((s) => ({
      workspaces: {
        ...s.workspaces,
        [workspaceRefKey(ref)!]: { ...s.workspaces[workspaceRefKey(ref)!]!, selectedSessionId: id },
      },
    }))
  })

  const switching = requestHostSwitch(
    {
      ref,
      sessionId: 'a',
      epoch: 'e',
      turnId: 't',
      completedTurnId: 't',
      target: 'antigravity',
    },
    () => true,
    open,
    'b',
  )
  await Promise.resolve()
  await Promise.resolve()
  // While loadWorkspace is in flight, both the current segment and predecessor remain locked.
  expect(host.getState().pendingActions.b).toBeDefined()
  expect(host.getState().pendingActions.a).toBeDefined()
  releaseList()
  await switching
  expect(host.getState().pendingActions.b).toBeUndefined()
  expect(host.getState().pendingActions.a).toBeUndefined()
  expect(host.getState().drafts.c?.text).toBe('重试这句')
  // Failed 0-completed-turn handed-off segment with no residuals is pruned to avoid duplicate rows.
  expect(removeSession).toHaveBeenCalledWith({ sessionId: 'b' })

  // A handed-off segment whose source is unavailable must not fall back into standalone switching.
  host.setState({
    workspaces: {
      [workspaceRefKey(ref)!]: {
        selectedSessionId: 'b',
        data: {
          ...dataAfter,
          sessions: [{ ...target, handoff: undefined, handoffUnavailable: true }],
        },
      },
    },
    views: {
      b: {
        ...failedHandedOffView,
        session: { ...target, handoff: undefined, handoffUnavailable: true },
      },
    },
  })
  expect(canStartNewHostSession('b', ref)).toBe(false)

  // Even for an empty handed-off segment, never prune while a pinned workbench tab points to it.
  removeSession.mockClear()
  useTabStore.setState({
    tabs: [
      {
        id: 'tab-b',
        title: 'same',
        type: 'remote-conversation',
        workspaceRef: ref,
        remoteConversation: { sessionId: 'b' },
      } as never,
    ],
  })
  host.setState({
    workspaces: {
      [workspaceRefKey(ref)!]: {
        selectedSessionId: 'b',
        data: { ...dataAfter, sessions: [source, target] },
      },
    },
    views: {
      a: sourceView,
      b: { epoch: 'e', session: target, link: 'online', turns: [], interactions: [] },
    },
    drafts: {},
  })
  try {
    expect(
      returnToHandoffSource({
        ref,
        sessionId: 'b',
        sourceId: 'a',
        current: () => true,
        open,
      }),
    ).toBe(true)
    expect(removeSession).not.toHaveBeenCalled()
  } finally {
    useTabStore.setState({ tabs: [], activeTabId: null })
  }
})
