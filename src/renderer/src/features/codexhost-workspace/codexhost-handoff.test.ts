import { afterEach, expect, it, vi } from 'vitest'
import type { CodexHostSessionSummary, CodexHostSessionView } from '@shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { ancestors } from './HostHandoff'
import { groupSegments } from './HostSessionGroup'
import {
  useCodexHostSessionStore as host,
  cancelHostSwitch,
  requestHostSwitch,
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
it('groups by verified same-project sources and follows only the chosen branch', () => {
  const sibling = { ...target, id: 'c' }
  const last = {
    ...source,
    id: 'd',
    handoff: { ...target.handoff!, sourceId: 'b', sourceHarness: 'claude-code', createdAt: 4 },
  }
  const rows = [
    source,
    target,
    sibling,
    last,
    { ...target, id: 'foreign', workspacePath: '/other' },
  ]
  expect(ancestors(rows, 'd').map((t) => t.id)).toEqual(['b', 'd'])
  const groups = groupSegments(rows.map((session) => ({ id: session.id, session, active: false })))
  expect(groups.map((g) => g.latest.id)).toEqual(['d', 'foreign'])
  expect(ancestors([{ ...source, archivedAt: 1 }, target], 'b')).toEqual([])
  expect(ancestors([{ ...last, id: 'a' }, target], 'b')).toEqual([])
})
