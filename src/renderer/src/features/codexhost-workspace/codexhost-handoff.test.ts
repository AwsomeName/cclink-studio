import { afterEach, expect, it, vi } from 'vitest'
import type { CodexHostSessionSummary, CodexHostSessionView } from '@shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import {
  useCodexHostSessionStore as host,
  cancelHostSwitch,
  canStartNewHostSession,
  stagePendingHostHarness,
  pruneSupersededUnfinishedSession,
  reconcileHostSwitch,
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

it.each([
  'same',
  'completed',
  'running',
  'unknown',
  'new turn',
  'restart',
  'unavailable',
  'handoff',
  'partial',
])('revalidates the staged AI when a %s snapshot lands during submission', async (mode) => {
  const { view, readSession } = setup()
  view.turns[0]!.state = 'interrupted'
  const option = { id: 'claude-code', name: 'Claude', ready: true, verified: true }
  expect(stagePendingHostHarness({ ref, sessionId: 'a', option })).toBe(true)
  const finish = host.getState().beginAction('a')!
  const next: CodexHostSessionView = structuredClone(view)
  if (mode === 'completed' || mode === 'running' || mode === 'unknown') next.turns[0]!.state = mode
  if (mode === 'new turn') next.turns.push({ id: 't2', items: [], state: 'failed' })
  if (mode === 'restart') next.epoch = 'e2'
  if (mode === 'unavailable') next.session.handoffUnavailable = true
  if (mode === 'handoff') next.session.handoff = { ...target.handoff!, sourceId: 'earlier' }
  if (mode === 'partial') {
    next.historyIncomplete = true
    next.turns = [{ id: 'after-gap', state: 'failed', items: [] }]
  }
  readSession.mockResolvedValueOnce({ success: true, value: next })
  await host.getState().loadSession('a')
  expect(Boolean(host.getState().pendingHarnesses.a)).toBe(mode === 'same')
  expect(host.getState().drafts.a?.text).toBe('draft')
  expect(canStartNewHostSession('a', ref)).toBe(false)
  finish()
  if (mode !== 'restart' && mode !== 'new turn')
    expect(canStartNewHostSession('a', ref)).toBe(mode === 'same')
})

it.each(['image', 'terminal', 'unavailable', 'delivery', 'steering', 'activity', 'read'])(
  'keeps a superseded session with a remaining %s',
  (mode) => {
    const { view } = setup()
    view.turns[0]!.state = 'failed'
    const removeSession = vi.fn()
    const key = workspaceRefKey(ref)!
    const entry = host.getState().workspaces[key]!
    host.setState({
      workspaces: {
        [key]: {
          ...entry,
          selectedSessionId: 'b',
          data: {
            ...entry.data!,
            sessions: [{ ...source, handoffUnavailable: mode === 'unavailable' }, target],
          },
        },
      },
      drafts: mode === 'image' ? { a: { text: '', images: [{} as never] } } : {},
      terminalMounts:
        mode === 'terminal'
          ? {
              a: [
                {
                  id: 'pty',
                  label: 'pty',
                  kind: 'terminal',
                  ref: { type: 'terminal', terminalMount: 'pty' },
                },
              ],
            }
          : {},
      held: mode === 'delivery' ? { a: { messageId: 'x' } } : {},
      steering:
        mode === 'steering'
          ? {
              a: { status: 'unknown', epoch: 'e', turnId: 't', messageId: 'id', content: 'queued' },
            }
          : {},
      activities:
        mode === 'activity' ? { a: { state: 'running', waiting: false, preview: '' } } : {},
      awaitingRead: mode === 'read' ? { a: true } : {},
      removeSession,
    })
    if (mode === 'image')
      host.setState({ activities: { a: { state: 'running', waiting: false, preview: '' } } })
    pruneSupersededUnfinishedSession('a', ref)
    expect(removeSession).not.toHaveBeenCalled()
    if (mode === 'image') expect(useToastStore.getState().message).toContain('图片')
    if (mode === 'terminal') expect(useToastStore.getState().message).toContain('终端挂载')
  },
)

it.each(['interrupted', 'failed'] as const)(
  'prunes an %s first handoff turn only without a residual attachment',
  (state) => {
    const { view } = setup()
    const removeSession = vi.fn().mockResolvedValue(undefined)
    const key = workspaceRefKey(ref)!
    const entry = host.getState().workspaces[key]!
    const open = () => host.setState({ workspaces: { [key]: entry } })
    const back = () =>
      returnToHandoffSource({ ref, sessionId: 'b', sourceId: 'a', current: () => true, open })
    host.setState({
      views: {
        a: view,
        b: { ...view, session: target, turns: [{ id: 'first', state, items: [] }] },
      },
      drafts: { b: { text: '', images: [{} as never] } },
      workspaces: { [key]: { ...entry, selectedSessionId: 'b' } },
      removeSession,
    })
    expect(back()).toBe(true)
    expect(removeSession).not.toHaveBeenCalled()
    host.setState({ drafts: {}, workspaces: { [key]: { ...entry, selectedSessionId: 'b' } } })
    expect(back()).toBe(true)
    expect(removeSession).toHaveBeenCalledWith('b')
  },
)

it.each(['unique', 'none', 'ambiguous', 'wrong boundary', 'decline', 'removed', 'new turn'])(
  'only opens a confirmed read-only match on an unchanged direct source (%s)',
  async (mode) => {
    const { request, handoff, open, sendMessage, view } = setup()
    handoff.mockResolvedValue({ success: false, error: { code: 'HANDOFF_UNKNOWN' } })
    await request()
    const confirm = vi.fn(() => mode !== 'decline')
    const alert = vi.fn()
    Object.assign(window, { confirm, alert })
    const value =
      mode === 'none'
        ? []
        : mode === 'ambiguous'
          ? [target, { ...target, id: 'another' }]
          : mode === 'wrong boundary'
            ? [{ ...target, handoff: { ...target.handoff!, boundary: 2 } }]
            : [target]
    const reconcileHandoff = vi.fn(async () => {
      if (mode === 'removed') host.getState().forgetView('a')
      if (mode === 'new turn')
        host.setState({
          views: {
            a: { ...view, turns: [...view.turns, { id: 'new', state: 'completed', items: [] }] },
          },
        })
      return { success: true, value }
    })
    Object.assign(window.cclinkStudio.codexHostWorkspace, { reconcileHandoff })
    await Promise.all([1, 2].map(() => reconcileHostSwitch('a', () => true, open)))
    expect(reconcileHandoff).toHaveBeenCalledTimes(1)
    expect(handoff).toHaveBeenCalledTimes(1)
    expect(sendMessage).not.toHaveBeenCalled()
    if (mode === 'unique') {
      expect(open).toHaveBeenCalledWith('b')
      expect(host.getState().drafts.b?.text).toBe('draft')
    } else {
      expect(open).not.toHaveBeenCalled()
      if (mode !== 'removed') expect(host.getState().drafts.a?.text).toBe('draft')
    }
    if (mode === 'ambiguous') {
      expect(confirm).not.toHaveBeenCalled()
      expect(alert).toHaveBeenCalledWith(expect.stringContaining('another'))
    }
    if (mode === 'none' || mode === 'wrong boundary') {
      expect(host.getState().handoffs.a?.phase).toBe('unknown')
      await request()
      expect(handoff).toHaveBeenCalledTimes(1)
    }
  },
)

it.each(['archive', 'revoke', 'workspace', 'cancel'])(
  'invalidates a reservation immediately and leaves its queue paused on %s',
  async (mode) => {
    const { request, handoff, sendMessage } = setup(true)
    const previous = useWorkspaceStore.getState()
    try {
      useWorkspaceStore.setState({ activeWorkspaceRef: ref })
      enqueueCodexHostMessage('a', 'queued', [], host.getState().views.a)
      await request()
      expect(host.getState().handoffs.a?.phase).toBe('reserved')
      if (mode === 'workspace')
        useWorkspaceStore.setState({ activeWorkspaceRef: { ...ref, path: '/other' } })
      else if (mode === 'cancel') cancelHostSwitch('a')
      else {
        const key = workspaceRefKey(ref)!
        const entry = host.getState().workspaces[key]!
        const data = {
          ...entry.data!,
          chatEnabled: mode !== 'revoke',
          sessions: [mode === 'archive' ? { ...source, archivedAt: 4 } : source],
        }
        host.setState({ workspaces: { [key]: { ...entry, data } } })
      }
      expect(host.getState().handoffs.a).toBeUndefined()
      await host.getState().loadSession('a')
      expect(host.getState().outboxes.a?.pauseReason).toBeTruthy()
      expect(handoff).not.toHaveBeenCalled()
      expect(sendMessage).not.toHaveBeenCalled()
    } finally {
      useWorkspaceStore.setState(previous, true)
    }
  },
)

it('uses only a completed turn of the current segment after confirmed predecessor deletion', () => {
  const { view } = setup()
  const key = workspaceRefKey(ref)!
  const data = host.getState().workspaces[key]!.data!
  const listed = { ...target, handoff: undefined, handoffUnavailable: true }
  const check = (deleted: boolean, turns: CodexHostSessionView['turns']) => {
    host.setState({
      workspaces: {
        [key]: {
          selectedSessionId: 'b',
          data: {
            ...data,
            sessions: [{ ...listed, ...(deleted && { handoffSourceDeleted: true as const }) }],
          },
        },
      },
      views: { b: { ...view, session: target, turns } },
    })
    expect(canStartNewHostSession('b', ref)).toBe(false)
    expect(resolveHandoffPivot('b', ref)).toBeUndefined()
    return switchBlock('b', ref)
  }
  expect(check(false, view.turns)).toContain('原段')
  expect(check(true, [])).toContain('原段')
  expect(check(true, [{ id: 't', items: [], state: 'failed' }])).toContain('原段')
  expect(check(true, view.turns)).toBeUndefined()
})

it('blocks completed handoffs with missing history, another writer, or a stale fallback', async () => {
  const { view, handoff, request } = setup()
  const check = async (patch: Partial<CodexHostSessionView>, message: string) => {
    host.setState({ views: { a: { ...view, ...patch } } })
    expect(switchBlock('a', ref)).toContain(message)
    await request()
  }
  await check({ session: { ...source, handoffUnavailable: true } }, '原段')
  await check({ session: { ...source, worktree: 'task' } }, 'worktree')
  await check({ historyIncomplete: true }, '历史')
  await check({ turns: [{ id: 't', state: 'running-elsewhere', items: [] }] }, '另一端')
  host.setState({ views: { a: view } })
  await requestHostSwitch({ ...input, completedTurnId: 'old' }, () => true, vi.fn())
  expect(handoff).not.toHaveBeenCalled()
})

it('pauses the unfinished segment queue on return without moving or dispatching it', () => {
  const { view, sendMessage, open } = setup()
  const b: CodexHostSessionView = {
    ...view,
    session: target,
    turns: [{ id: 'first', state: 'failed', items: [] }],
  }
  const removeSession = vi.fn()
  host.setState({ views: { a: view, b }, removeSession })
  enqueueCodexHostMessage('b', 'still here', [], b)
  expect(
    returnToHandoffSource({ ref, sessionId: 'b', sourceId: 'a', current: () => true, open }),
  ).toBe(true)
  expect(host.getState().outboxes.b?.pauseReason).toContain('暂停')
  expect(host.getState().outboxes.a).toBeUndefined()
  expect(removeSession).not.toHaveBeenCalled()
  expect(sendMessage).not.toHaveBeenCalled()
})
