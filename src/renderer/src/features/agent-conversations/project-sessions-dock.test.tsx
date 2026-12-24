import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { ensureProjectConversation, selectedProjectConversation } from './project-conversations'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import {
  conversationActivityBadge,
  openProjectConversation,
  projectConversationGroups,
} from './local-session-sidebar'
import { buildQuickThreadList, buildArchivedQuickThreadList } from './view-model'
import {
  buildAgentConversationWorkspaceSnapshot,
  normalizeConversationSnapshot,
} from './conversation-workspace-state'
import { ProjectSessionsDock, sessionCalendar, sortedSessionRows } from './project-sessions-dock'

const initial = useAgentStore.getState()
const base = initial.conversations[initial.activeConversationId]
const workspace = localWorkspaceRef('/workspace')
const session = (id: string, updatedAt: number, changes: Partial<AgentConversationState> = {}) => ({
  ...base,
  id,
  updatedAt,
  ...changes,
})

afterEach(() => {
  useAgentStore.setState(initial, true)
  useAppPageStore.setState(useAppPageStore.getInitialState(), true)
  vi.restoreAllMocks()
})

describe('project session dock', () => {
  it('acknowledges only the displayed completion and preserves its time and other results', () => {
    const store = useAgentStore.getState()
    const get = (id: string) => useAgentStore.getState().conversations[id]
    const badge = (id: string) => conversationActivityBadge(get(id), [])
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => ++now)
    const a = store.createConversation()
    const b = store.createConversation()
    store.finishStreamingMessage(a)
    store.finishStreamingMessage(b)
    const first = get(a).lastRunEventAt!
    store.switchConversation(a)
    expect(badge(a)).toBe('新完成')
    const run = store.beginRun(a)
    expect(badge(a)).toBe('运行中')
    store.finishStreamingMessage(a, run)
    const latest = get(a).lastRunEventAt!
    store.markCompletionViewed(a, first)
    expect(badge(a)).toBe('新完成')
    store.markCompletionViewed(a, latest)
    expect(badge(a)).toBeNull()
    expect(get(a).updatedAt).toBe(latest)
    expect(badge(b)).toBe('新完成')
  })

  it('uses local calendar days for both seconds and milliseconds, including across years', () => {
    const stamp = sessionCalendar(new Date(2027, 0, 1, 0, 3))
    expect(stamp(new Date(2027, 0, 1, 0, 1).getTime())).toEqual({ day: '今天', time: '00:01' })
    expect(stamp(new Date(2026, 11, 31, 23, 59).getTime() / 1000)).toEqual({
      day: '昨天',
      time: '23:59',
    })
    expect(stamp(new Date(2026, 11, 26).getTime())).toEqual({ day: '过去 7 天', time: '12/26' })
    expect(stamp(new Date(2026, 11, 25, 23, 59).getTime())).toEqual({ day: '更早', time: '12/25' })
    expect(stamp(0)).toEqual({ day: '更早', time: '未知' })
  })

  it('keeps concurrent runs in start order through alternating deltas, then releases finished rows', () => {
    const store = useAgentStore.getState()
    const runtime = { ...base.runtime, workspaceRef: workspace }
    const second = store.createConversation({ runtime })
    const first = store.createConversation({ runtime })
    const order = () => {
      const { conversations, pendingConfirmations } = useAgentStore.getState()
      return sortedSessionRows(
        [first, second].map((id) => ({
          ...conversations[id],
          badge: conversationActivityBadge(conversations[id], pendingConfirmations),
        })),
      ).map((row) => row.id)
    }
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => ++now)
    for (const id of [first, second]) {
      store.startStreamingMessage('message-' + id, id, store.beginRun(id))
    }
    expect(order()).toEqual([second, first])
    for (const id of [first, second, first]) {
      store.appendStreamDelta('text', id)
      expect(order()).toEqual([second, first])
    }
    store.finishStreamingMessage(second)
    expect(order()).toEqual([first, second])
  })

  it.each(['待确认', '运行中'] as const)(
    'keeps %s stable without run times even if input order changes',
    (badge) => {
      const rows = [
        { id: 'a', badge, createdAt: 1, updatedAt: 10 },
        { id: 'b', badge, createdAt: 2, updatedAt: 20 },
        { id: 'c', badge, createdAt: 2, updatedAt: 30 },
      ]
      const order = sortedSessionRows(rows).map((row) => row.id)
      expect(order.at(-1)).toBe('a')
      rows[0].updatedAt = 40
      expect(sortedSessionRows(rows.reverse()).map((row) => row.id)).toEqual(order)
    },
  )

  it('always keeps pinned rows above confirmations and preserves pin order across status changes', () => {
    const baseRow = { createdAt: 1, updatedAt: 1 }
    for (const badge of ['待确认', '运行中', '新完成', null] as const) {
      const rows = sortedSessionRows([
        { ...baseRow, id: 'waiting', badge: '待确认' as const },
        { ...baseRow, id: 'old', badge, pinOrder: 1, updatedAt: 99999 },
        { ...baseRow, id: 'new', badge: null, pinOrder: 2 },
      ])
      expect(rows.map((row) => row.id)).toEqual(['new', 'old', 'waiting'])
    }
  })
  it('places confirmation before running, then sorts all other statuses together by activity', () => {
    const rows = [
      session('done', 20, { runStatus: 'completed', lastRunEventAt: 20 }),
      session('waiting', 1, { loading: true }),
      session('idle', 30),
      session('running', 2, { loading: true }),
      session('viewed', 10, { runStatus: 'completed', lastRunEventAt: 10, viewedCompletionAt: 10 }),
    ]
    const pending = [
      {
        id: 'request',
        conversationId: 'waiting',
        toolName: 'edit',
        summary: [],
        riskLevel: 'write' as const,
      },
    ]
    expect(
      sortedSessionRows(
        rows.map((row) => ({ ...row, badge: conversationActivityBadge(row, pending) })),
      ).map(({ id, badge }) => [id, badge]),
    ).toEqual([
      ['waiting', '待确认'],
      ['running', '运行中'],
      ['idle', null],
      ['done', '新完成'],
      ['viewed', null],
    ])
  })

  it('scopes both current and archived rows, excluding Bot and affair threads', () => {
    const runtime = { ...base.runtime, workspaceRef: workspace }
    const list = [
      session('one', 1, { runtime }),
      session('archived', 2, { runtime, archivedAt: 2 }),
      session('owner-main', 3, { runtime }),
      session('owner-affair', 4, { runtime, archivedAt: 4 }),
      base,
    ]
    const groups = projectConversationGroups(
      list.map((x) => x.id),
      Object.fromEntries(list.map((x) => [x.id, x])),
      workspace,
    )
    expect(groups.current.map((x) => x.id)).toEqual(['one'])
    expect(groups.closed.map((x) => x.id)).toEqual(['archived'])
  })

  it('keeps Hub selection and drafts separate across both lists, sources and a restart', () => {
    const runtime = { ...base.runtime, workspaceRef: workspace }
    const store = useAgentStore.getState()
    const personal = store.createConversation({ runtime, input: '私人草稿' })
    const source = 'demo/hub'
    const a = store.createConversation({ runtime, hubSource: source, input: '草稿 A' })
    store.renameConversation(a, '接口进度')
    const b = store.createConversation({ runtime, hubSource: 'demo/other' })
    store.switchConversation(a)
    const state = useAgentStore.getState()
    expect(state).toMatchObject({
      selectedHubConversationId: a,
      activeConversationId: personal,
      input: '私人草稿',
    })
    const saved = buildAgentConversationWorkspaceSnapshot(state, workspace.path)
    expect(saved.activeConversationId).toBe(personal)
    saved.conversations[b].archivedAt = 42
    const restored = normalizeConversationSnapshot(JSON.parse(JSON.stringify(saved)), workspace)!
    const { conversationOrder, conversations } = restored
    const groups = (hubSource?: string) =>
      projectConversationGroups(conversationOrder, conversations, workspace, hubSource)
    expect(groups()).toEqual({ current: [conversations[personal]], closed: [] })
    expect(groups(source)).toEqual({ current: [conversations[a]], closed: [] })
    expect(groups('demo/other')).toEqual({ current: [], closed: [conversations[b]] })
    expect(conversations[a]).toMatchObject({ input: '草稿 A', title: '接口进度' })
    const input = { ...restored, activeWorkspaceRef: workspace }
    expect(buildQuickThreadList(input).map((row) => row.id)).toEqual([personal])
    expect(buildArchivedQuickThreadList(input)).toEqual([])
    store.closeConversation(personal)
    expect(useAgentStore.getState().activeConversationId).not.toBe(a)
    expect(useAgentStore.getState().activeConversationId).not.toBe(b)
  })

  it('recovers legacy repository threads without deleting duplicates or claiming ordinary titles', () => {
    const runtime = { ...base.runtime, workspaceRef: workspace }
    const title = '研发总览 · demo/hub'
    const legacy = { title, runtime, hubSource: undefined }
    const user = (text: string) => ({ ...base.messages[0], role: 'user' as const, rawText: text })
    const entries = [
      session('empty', 1, legacy),
      session('asked', 2, { ...legacy, messages: [user('进度？\n\n〔资料 · 全公司研发〕')] }),
      session('normal', 3, { ...legacy, messages: [user('普通提问')] }),
      session('explicit', 4, { ...legacy, hubSource: null }),
      session('prefix', 5, { ...legacy, title: '研发总览 · 个人笔记' }),
    ]
    const restored = normalizeConversationSnapshot(
      {
        conversations: Object.fromEntries(entries.map((c) => [c.id, c])),
        conversationOrder: entries.map((c) => c.id),
        activeConversationId: 'empty',
      },
      workspace,
    )!
    expect(restored.conversationOrder).toHaveLength(5)
    expect(restored.activeConversationId).toBe('normal')
    const { conversations, conversationOrder } = restored
    const hub = projectConversationGroups(conversationOrder, conversations, workspace, 'demo/hub')
    expect(hub.current.map((c) => c.id).sort()).toEqual(['asked', 'empty'])
    expect(
      projectConversationGroups(conversationOrder, conversations, workspace)
        .current.map((c) => c.id)
        .sort(),
    ).toEqual(['explicit', 'normal', 'prefix'])
  })

  it('renders project empty and creation actions, and a collapsed diary header', () => {
    const render = (defaultExpanded: boolean) =>
      renderToStaticMarkup(
        createElement(ProjectSessionsDock, {
          workspace,
          defaultExpanded,
          revealChatLayout: vi.fn(),
        }),
      )
    expect(render(true)).toContain('暂无项目会话')
    expect(render(true)).toContain('+ 新建项目会话')
    const collapsed = render(false)
    expect(collapsed).toContain('aria-expanded="false"')
    expect(collapsed).toContain('aria-label="新建项目会话"')
    expect(collapsed).not.toContain('dock-session-list')
  })

  it('selects the same chat for both sidebars and citations without borrowing another source', () => {
    const original = ensureProjectConversation(workspace)
    const first = ensureProjectConversation(workspace, 'first')
    const second = ensureProjectConversation(workspace, 'second')
    expect(first).not.toBe(second)
    expect(
      selectedProjectConversation(useAgentStore.getState(), workspace, 'first'),
    ).toBeUndefined()
    expect(ensureProjectConversation(workspace, 'first')).toBe(first)
    expect(ensureProjectConversation(workspace)).toBe(original)
    expect(selectedProjectConversation(useAgentStore.getState(), workspace, 'first')?.id).toBe(
      first,
    )
    expect(
      selectedProjectConversation(useAgentStore.getState(), localWorkspaceRef('/other'), 'first'),
    ).toBeUndefined()
  })

  it('resumes the most recently updated open research conversation when selection is lost', () => {
    const runtime = { ...base.runtime, workspaceRef: workspace }
    const data = { hubSource: 'source', runtime }
    const sessions = [
      session('recent-edit', 40, { ...data, createdAt: 1 }),
      session('recent-start', 30, { ...data, createdAt: 2 }),
      session('archived', 50, { ...data, archivedAt: 50 }),
    ]
    useAgentStore.setState({
      selectedHubConversationId: null,
      conversationOrder: sessions.map((c) => c.id),
      conversations: Object.fromEntries(sessions.map((c) => [c.id, c])),
    })
    expect(ensureProjectConversation(workspace, 'source')).toBe('recent-edit')
    expect(useAgentStore.getState().conversationOrder).toHaveLength(3)
  })
  it('does not reveal an archived session after switching hub sources', async () => {
    const archived = session('archive', 3, { archivedAt: 2, hubSource: 'first' })
    useAppPageStore.setState({ page: 'project-hub', hubSource: 'first' })
    const reveal = vi.fn()
    const restore = vi.fn(async () => {
      useAppPageStore.setState({ hubSource: 'second' })
      useAgentStore.setState({
        selectedHubConversationId: archived.id,
        conversations: { [archived.id]: { ...archived, archivedAt: null } },
      })
    })
    useAgentStore.setState({ restoreArchivedConversation: restore })
    await openProjectConversation(archived, reveal)
    expect(restore).toHaveBeenCalledOnce()
    expect(reveal).not.toHaveBeenCalled()
  })

  it('waits for archive restore and leaves the current view intact on failure', async () => {
    const conversation = session('archive', 3, { archivedAt: 2 })
    const reveal = vi.fn()
    const toast = vi.spyOn(useToastStore.getState(), 'show').mockImplementation(() => {})
    const restore = vi
      .fn()
      .mockRejectedValueOnce(new Error('写入失败'))
      .mockImplementationOnce(async () => {
        useAgentStore.setState((state) => ({
          activeConversationId: conversation.id,
          conversations: {
            ...state.conversations,
            [conversation.id]: { ...conversation, archivedAt: null },
          },
        }))
      })
    useAgentStore.setState({ restoreArchivedConversation: restore })
    await openProjectConversation(conversation, reveal)
    expect(toast).toHaveBeenCalledWith('恢复会话失败：写入失败', 'error')
    expect(reveal).not.toHaveBeenCalled()
    await openProjectConversation(conversation, reveal)
    expect(restore).toHaveBeenCalledWith('archive')
    expect(reveal).toHaveBeenCalledOnce()
  })
})
