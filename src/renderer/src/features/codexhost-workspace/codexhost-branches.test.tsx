import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { CodexHostSessionView } from '@shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { ConversationMessageRenderer } from '../../components/common/ConversationMessageRenderer'
import { useBranchFeedback } from '../agent-conversations/branch-actions'
import { BranchProvider } from '../agent-conversations/conversation-branch'
import { useCodexHostSessionStore as store } from './codexhost-session-store'
import { projectTurns, type TurnReplies } from './codexhost-turn-projection'
import { registerMessagePanel } from '../context-actions/message-panel-target'
import { createMessageContextCommands } from '../context-actions/domains/message-context-actions'
import { hostBranches } from './codexhost-branches'

const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'host',
  workspaceId: '/w',
  path: '/w',
}
const key = workspaceRefKey(ref)!
const last = JSON.stringify(['t', 'tool'])
function setup() {
  const session = {
    id: 'parent',
    machineId: 'host',
    workspacePath: '/w',
    harness: 'codex',
    title: '城市',
    createdAt: 1,
    updatedAt: 1,
  }
  const view: CodexHostSessionView = {
    session,
    link: 'online',
    interactions: [],
    turns: [
      {
        id: 't',
        state: 'completed',
        items: [
          { id: 'u', kind: 'user', text: '杭州' },
          { id: 'a', kind: 'assistant', text: '杭州' },
          { id: 'u2', kind: 'user', text: '补充' },
          { id: 'tool', kind: 'reasoning', text: '检查' },
          { id: 'a2', kind: 'assistant', text: '已确认' },
        ],
      },
    ],
  }
  const child = {
    ...session,
    id: 'child',
    title: '⑂ 城市 · 分支 1',
    branch: { sourceId: 'parent', turnId: 't', boundaryTurnId: 't' },
  }
  const data = {
    sessions: [session, child, { ...child, id: 'sibling' }],
    machineName: 'Mac',
    chatEnabled: true,
    link: 'online' as const,
  }
  const branchSession = vi.fn().mockResolvedValue({ success: true, value: child })
  vi.stubGlobal('React', React)
  vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { branchSession } } })
  store.setState({
    views: { parent: view },
    workspaces: { [key]: { selectedSessionId: 'parent', data } },
    drafts: { parent: { text: '草稿', images: [] } },
    loadSession: vi.fn(),
    loadWorkspace: vi.fn(),
  })
  const open = vi.fn(),
    current = vi.fn(() => true)
  const adapter = (v = view, enabled = true) => {
    const replies = new Map<string, TurnReplies>()
    const projected = projectTurns(v.turns, v.session.id, key, undefined, replies)
    return hostBranches(ref, v, replies, projected[0]?.id, enabled, current, open)!
  }
  return { adapter, view, child, data, open, branchSession, current }
}

afterEach(() => {
  store.setState(store.getInitialState(), true)
  useBranchFeedback.setState(new Map(), true)
  vi.unstubAllGlobals()
})
it('uses the last projected assistant group only, including a leading tool, and explains unavailable points', () => {
  const { adapter, view } = setup()
  expect(adapter().availability('parent', last).ok).toBe(true)
  expect(adapter().availability('parent', JSON.stringify(['t', 'a']))).toEqual({
    ok: false,
    code: 'earlier',
    reason: '请从该轮最后一条回复新建分支',
  })
  expect(adapter().availability('parent', 'unmapped')).toMatchObject({ code: 'missing' })
  expect(adapter().availability('previous', last).ok).toBe(false)
  expect(adapter(view, false).availability('parent', last).ok).toBe(false)
  for (const patch of [{ activeTurnId: 'busy' }, { fork: false }])
    expect(adapter({ ...view, ...patch }).availability('parent', last).ok).toBe(false)
  view.turns[0]!.summaryOnly = true
  expect(adapter().availability('parent', last).ok).toBe(false)
  view.turns[0]!.state = 'running'
  expect(adapter().availability('parent', last).ok).toBe(false)
})
it.each(['interrupted', 'failed', 'unknown'] as const)(
  'explains every assistant group on a %s turn without enabling a fork',
  async (state) => {
    const { adapter, view, branchSession } = setup()
    view.turns[0]!.state = state
    const branches = adapter()
    for (const message of [JSON.stringify(['t', 'a']), last]) {
      expect(branches.availability('parent', message)).toEqual({
        ok: false,
        code: 'unfinished',
        reason: '该轮未正常完成，无法从这里新建分支',
      })
      await expect(branches.create('parent', message, 'side')).rejects.toThrow('未正常完成')
    }
    expect(branchSession).not.toHaveBeenCalled()
  },
)
it('keeps a textless final group without a branch position', () => {
  const { adapter, view } = setup()
  view.turns[0]!.items.pop()
  expect(adapter().availability('parent', last)).toMatchObject({ code: 'missing' })
})
it('shows the entry on ordinary read-only replies, and explains protected sessions without enabling unbound projections', () => {
  const { adapter, view } = setup()
  view.approval = { mode: 'full', owned: false, outcome: '', protected: true }
  const entry = projectTurns(view.turns, 'parent', null).find((item) => item.id === last)
  if (entry?.kind !== 'message') throw Error()
  const row = (
    <ConversationMessageRenderer
      detached
      panelId="p"
      conversationId="parent"
      workspaceKey={null}
      message={entry.message}
    />
  )
  expect(renderToStaticMarkup(row)).not.toContain('从这里新建分支')
  const html = renderToStaticMarkup(<BranchProvider adapter={adapter()}>{row}</BranchProvider>)
  expect(html).toContain('从这里新建分支')
  expect(html).toContain('2 个分支')
  const protectedHtml = renderToStaticMarkup(
    <BranchProvider adapter={adapter({ ...view, fork: false, forkBlock: 'protected' })}>
      {row}
    </BranchProvider>,
  )
  expect(protectedHtml).toContain('受保护')
  expect(protectedHtml).toContain('aria-disabled="true"')
})
it.each(['side', 'center'] as const)(
  'selects the verified child in %s and retains only the source draft',
  async (surface) => {
    const { adapter, open, branchSession } = setup()
    const branches = adapter()
    const first = branches.create('parent', last, surface)
    await expect(branches.create('parent', last, surface)).rejects.toThrow('重复')
    await first
    expect(branchSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'parent', turnId: 't' })
    expect(open).toHaveBeenCalledExactlyOnceWith('child')
    expect(store.getState().drafts).toEqual({ parent: { text: '草稿', images: [] } })
  },
)
it.each(['session', 'workspace', 'tab'])(
  'does not steal focus after a %s switch',
  async (change) => {
    const { adapter, open, current } = setup()
    const request = adapter().create('parent', last, 'center')
    const previous = useTabStore.getState().activeTabId
    try {
      if (change === 'tab') useTabStore.setState({ activeTabId: 'elsewhere' })
      else current.mockReturnValue(false)
      await request
      expect(open).not.toHaveBeenCalled()
    } finally {
      useTabStore.setState({ activeTabId: previous })
    }
  },
)
it('blocks queued messages before IPC', async () => {
  const { adapter, branchSession } = setup()
  store.setState({ outboxes: { parent: { items: [], dispatchId: 'q' } } })
  await expect(adapter().create('parent', last, 'side')).rejects.toThrow('待发送')
  expect(branchSession).not.toHaveBeenCalled()
})
it('jumps back to the last reply and disables a missing or archived source', async () => {
  const { adapter, open, view, child, data } = setup()
  const v = { ...view, session: child }
  const first = JSON.stringify(['t', 'u'])
  const origin = () => adapter(v).row('child', first, 'side')?.origin
  expect(origin()?.title).toBe('城市')
  const frames = vi.fn()
  vi.stubGlobal('requestAnimationFrame', frames)
  await origin()?.open()
  expect(open).toHaveBeenCalledWith('parent')
  expect(frames).toHaveBeenCalledOnce()
  expect(adapter(v).row('child', last, 'side')?.boundary).toBe(true)
  expect(adapter(v).availability('child', last).ok).toBe(true)
  Object.assign(data.sessions[0]!, { archivedAt: 1 })
  expect(origin()?.title).toBeUndefined()
  data.sessions.shift()
  expect(origin()?.title).toBeUndefined()
})

it('dispatches the shared command only through its live panel', async () => {
  const { adapter, view, branchSession } = setup()
  const item = projectTurns(view.turns, 'parent', key).find((m) => m.id === last)
  if (item?.kind !== 'message') throw Error()
  const target = {
    kind: 'message' as const,
    panelId: 'branch-panel',
    workspaceKey: key,
    conversationId: 'parent',
    messageId: last,
    branchSurface: 'center' as const,
  }
  const context = { source: 'context-menu' as const, target }
  const command = createMessageContextCommands().find((c) => c.id === 'agent.branchConversation')!
  const dispose = registerMessagePanel(target.panelId, () => ({
    message: item.message,
    branches: adapter(),
  }))
  try {
    store.setState({ viewErrors: { parent: '读取错误' } })
    const result = adapter().availability('parent', last)
    expect(result).toMatchObject({ ok: false, code: 'read' })
    expect(command.enabled?.(context)).toEqual({
      enabled: false,
      reason: !result.ok && result.reason,
    })
    store.setState({ viewErrors: {} })
    expect(command.enabled?.(context)).toBe(true)
    await command.action(context)
    expect(branchSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'parent', turnId: 't' })
  } finally {
    dispose()
  }
  expect(command.enabled?.(context)).toBe(false)
})

it('distinguishes host availability facts and never labels an unknown block as AI support', () => {
  const { adapter, view } = setup()
  const check = (patch: Partial<CodexHostSessionView> = {}) =>
    adapter({ ...view, ...patch }).availability('parent', last)
  expect(check({ fork: false })).toMatchObject({ code: 'unavailable' })
  expect(check({ fork: false, forkBlock: 'protected' })).toMatchObject({ code: 'protected' })
  expect(check({ fork: false, forkBlock: 'unsupported' })).toMatchObject({ code: 'unsupported' })
  expect(adapter(view, false).availability('parent', last)).toMatchObject({ code: 'unsupported' })
  expect(check({ activeTurnId: 't' })).toMatchObject({ code: 'running' })
  expect(check({ delivery: { state: 'unknown', messageId: 'm' } })).toMatchObject({
    code: 'delivery',
  })
  for (const state of ['waiting-approval', 'waiting-question'] as const)
    expect(check({ activeTurnId: 't', turns: [{ ...view.turns[0]!, state }] })).toMatchObject({
      code: 'waiting',
    })
  expect(check({ turns: [{ ...view.turns[0]!, summaryOnly: true }] })).toMatchObject({
    code: 'summary',
  })
  expect(check({ session: { ...view.session, archivedAt: 1 } })).toMatchObject({ code: 'archived' })
  const live = adapter()
  for (const [code, patch] of [
    ['disconnected', { links: { host: 'offline' } }],
    ['restoring', { restoring: { parent: true } }],
    ['read', { viewErrors: { parent: 'error' } }],
    ['queued', { outboxes: { parent: { items: [], dispatchId: 'q' } } }],
    ['delivery', { awaitingRead: { parent: true } }],
    ['held', { held: { parent: { messageId: 'm' } } }],
    ['handoff', { handoffs: { parent: { phase: 'reserved' } } }],
    ['busy', { pendingActions: { parent: { kind: 'model' } } }],
  ] as const) {
    const before = store.getState()
    store.setState(patch as Partial<typeof before>)
    expect(live.availability('parent', last)).toMatchObject({ ok: false, code })
    store.setState(before, true)
  }
})
it('blocks a second fork after a lost acknowledgement', async () => {
  const { adapter, branchSession } = setup()
  branchSession.mockResolvedValueOnce({
    success: false,
    error: { code: 'THREAD_UNKNOWN', message: '未收到确认' },
  })
  await expect(adapter().create('parent', last, 'side')).rejects.toThrow('未收到确认')
  expect(adapter().availability('parent', last)).toMatchObject({ code: 'verify' })
  await expect(adapter().create('parent', last, 'side')).rejects.toThrow('核对')
  expect(branchSession).toHaveBeenCalledOnce()
})
