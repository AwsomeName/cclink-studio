import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { CodexHostSessionView } from '@shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { ConversationMessageRenderer } from '../../components/common/ConversationMessageRenderer'
import { BranchContext } from '../agent-conversations/conversation-branch'
import { useCodexHostSessionStore as store } from './codexhost-session-store'
import { projectTurns } from './codexhost-turn-projection'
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
    const replies = new Map<string, string>()
    const projected = projectTurns(v.turns, v.session.id, key, undefined, replies)
    return hostBranches(ref, v, replies, projected[0]?.id, enabled, current, open)!
  }
  return { adapter, view, child, data, open, branchSession, current }
}

afterEach(() => {
  store.setState(store.getInitialState(), true)
  vi.unstubAllGlobals()
})
it('uses the last projected assistant group only, including a leading tool, and hides unavailable points', () => {
  const { adapter, view } = setup()
  expect(adapter().canCreate('parent', last)).toBe(true)
  expect(adapter().canCreate('parent', JSON.stringify(['t', 'a']))).toBe(false)
  expect(adapter().canCreate('previous', last)).toBe(false)
  expect(adapter(view, false).canCreate('parent', last)).toBe(false)
  for (const patch of [{ activeTurnId: 'busy' }, { fork: false }])
    expect(adapter({ ...view, ...patch }).canCreate('parent', last)).toBe(false)
  view.turns[0]!.summaryOnly = true
  expect(adapter().canCreate('parent', last)).toBe(false)
  view.turns[0]!.state = 'running'
  expect(adapter().canCreate('parent', last)).toBe(false)
})
it('shows the entry on ordinary read-only replies, but not protected sessions or detached CCLink messages', () => {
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
  const html = renderToStaticMarkup(
    <BranchContext.Provider value={adapter()}>{row}</BranchContext.Provider>,
  )
  expect(html).toContain('从这里新建分支')
  expect(html).toContain('2 个分支')
  const protectedHtml = renderToStaticMarkup(
    <BranchContext.Provider value={adapter({ ...view, fork: false })}>
      {row}
    </BranchContext.Provider>,
  )
  expect(protectedHtml).not.toContain('从这里新建分支')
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
  expect(adapter(v).canCreate('child', last)).toBe(true)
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
    expect(command.enabled?.(context)).toBe(true)
    await command.action(context)
    expect(branchSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'parent', turnId: 't' })
  } finally {
    dispose()
  }
  expect(command.enabled?.(context)).toBe(false)
})
