import { buildAgentSendPayload } from './payload'
import { sessionPinKey } from './session-pins'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { useUIStore } from '../../stores/ui-store'
import {
  belongsToProject,
  bindUnassignedConversations,
  selectProjectConversation,
  ensureProjectConversation,
  selectedProjectConversation,
} from './project-conversations'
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
import { ProjectSessionsDock, sessionCalendar } from './project-sessions-dock'
import { lastUserMessageAt, sessionSortTime, sortedSessionRows } from './session-order'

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

  it('moves a session only when it is created or the user sends, never on a status change', () => {
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => ++now)
    const store = useAgentStore.getState()
    const runtime = { ...base.runtime, workspaceRef: workspace }
    const old = store.createConversation({ runtime })
    const recent = store.createConversation({ runtime })
    const get = (id: string) => useAgentStore.getState().conversations[id]
    const order = (pins: Record<string, number> = {}) =>
      sortedSessionRows(
        [old, recent].map((id) => ({
          id,
          pinOrder: pins[id],
          sortedAt: sessionSortTime(get(id), false, lastUserMessageAt(get(id).messages)),
        })),
      ).map((row) => row.id)
    const badge = () =>
      conversationActivityBadge(get(old), useAgentStore.getState().pendingConfirmations)
    const unmoved = (expected: ReturnType<typeof badge>) => {
      expect(badge()).toBe(expected)
      expect(get(old).updatedAt).toBeGreaterThan(get(recent).updatedAt)
      expect(order()).toEqual([recent, old])
    }
    expect(order()).toEqual([recent, old])

    const run = store.beginRun(old)
    store.startStreamingMessage('reply', old, run)
    store.appendStreamDelta('text', old)
    unmoved('运行中')
    const request = {
      id: 'request',
      conversationId: old,
      toolName: 'edit',
      summary: [],
      riskLevel: 'write' as const,
    }
    useAgentStore.setState({ pendingConfirmations: [request] })
    unmoved('待确认')
    useAgentStore.setState({ pendingConfirmations: [] })
    store.finishStreamingMessage(old, run)
    unmoved('新完成')
    store.markCompletionViewed(old, get(old).lastRunEventAt!)
    unmoved(null)

    store.addUserMessage('继续', old)
    expect(order()).toEqual([old, recent])
    store.addUserMessage('另一条', recent)
    expect(order()).toEqual([recent, old])
    expect(order({ [old]: 1 })).toEqual([old, recent])
    expect(order({ [old]: 1, [recent]: 2 })).toEqual([recent, old])
  })

  it('falls back to creation time without history and keeps archives by last update', () => {
    const times = { createdAt: 1_700_000_000, updatedAt: 1_800_000_000 }
    expect(sessionSortTime(times, false)).toBe(1_700_000_000_000)
    expect(sessionSortTime(times, false, lastUserMessageAt(undefined))).toBe(1_700_000_000_000)
    expect(
      sessionSortTime(
        times,
        false,
        lastUserMessageAt([
          { type: 'user', timestamp: 1_750_000_000_000 },
          { type: 'agentText', timestamp: 1_790_000_000_000 },
        ]),
      ),
    ).toBe(1_750_000_000_000)
    expect(sessionSortTime(times, true, 1_750_000_000_000)).toBe(1_800_000_000_000)
    // Without `created_at`, CCLink reports the moving `updated_at` as the creation time.
    const drifted = { createdAt: times.updatedAt, updatedAt: times.updatedAt }
    expect(sessionSortTime(drifted, false, 1_750_000_000_000)).toBe(1_750_000_000_000)
    const tied = [
      { id: 'b', sortedAt: 1 },
      { id: 'a', sortedAt: 1 },
    ]
    expect(sortedSessionRows(tied).map((row) => row.id)).toEqual(['a', 'b'])
    expect(sortedSessionRows(tied.reverse()).map((row) => row.id)).toEqual(['a', 'b'])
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
      activeConversationId: a,
      input: '草稿 A',
    })
    const saved = buildAgentConversationWorkspaceSnapshot(state, workspace.path)
    expect(saved.activeConversationId).toBe(a)
    saved.conversations[b].archivedAt = 42
    Object.assign(saved.conversations[a], { permissionMode: 'full', toolAccess: 'none' })
    const restored = normalizeConversationSnapshot(JSON.parse(JSON.stringify(saved)), workspace)!
    const { conversationOrder, conversations } = restored
    const groups = (hubSource?: string) =>
      projectConversationGroups(conversationOrder, conversations, workspace, hubSource)
    expect(groups()).toEqual({ current: [conversations[personal]], closed: [] })
    expect(groups(source)).toEqual({ current: [conversations[a]], closed: [] })
    expect(groups('demo/other')).toEqual({ current: [], closed: [conversations[b]] })
    expect(conversations[a]).toMatchObject({ input: '草稿 A', title: '接口进度' })
    expect(sessionPinKey(workspace, a, conversations[a].hubSource)).toBe(
      JSON.stringify([workspace.path, source, a]),
    )
    const payload = buildAgentSendPayload('继续', conversations[a])
    expect(payload).not.toHaveProperty('permissionMode')
    expect(payload).not.toHaveProperty('toolAccess')
    expect(payload.configuration?.revision).toEqual(
      buildAgentSendPayload('继续', conversations[personal]).configuration?.revision,
    )
    const input = { ...restored, activeWorkspaceRef: workspace }
    expect(buildQuickThreadList(input).map((row) => row.id)).toEqual([a])
    expect(buildArchivedQuickThreadList(input)).toEqual([])
    store.closeConversation(personal)
    expect(useAgentStore.getState().activeConversationId).toBe(a)
    expect(useAgentStore.getState().activeConversationId).not.toBe(b)
  })

  it('defaults new workspace chats to the active source without moving explicit or unrelated chats', () => {
    const spaces = useFixedSpacesStore.getState().spaces
    try {
      useFixedSpacesStore.setState({
        spaces: {
          ...spaces,
          hub: { workspacePath: workspace.path, projectId: 'hub' },
        } as NonNullable<typeof spaces>,
      })
      useAppPageStore.setState({ page: 'project-hub', hubSource: 'org/a' })
      const runtime = { ...base.runtime, workspaceRef: workspace }
      const store = useAgentStore.getState()
      const active = store.createConversation({ runtime, runtimeBinding: { kind: 'claude-code' } })
      expect(ensureProjectConversation(workspace)).toBe(active)
      const background = store.createConversation({ runtime, activate: false })
      const explicit = store.createConversation({ runtime, hubSource: 'org/b', activate: false })
      const local = store.createConversation({
        runtime: { ...runtime, workspaceRef: localWorkspaceRef('/elsewhere') },
        activate: false,
      })
      const { conversations } = useAgentStore.getState()
      expect(conversations[background].hubSource).toBe('org/a')
      expect(conversations[explicit].hubSource).toBe('org/b')
      expect(conversations[local].hubSource).toBeNull()
      store.markAsWorkConversation(active, runtime)
      store.markAsWorkConversation(background, runtime)
      expect(selectedProjectConversation(useAgentStore.getState(), workspace)?.hubSource).toBe(
        'org/a',
      )
    } finally {
      useFixedSpacesStore.setState({ spaces })
    }
  })

  it('selects exactly the unassigned group for explicit undefined even while a source is active', () => {
    const spaces = useFixedSpacesStore.getState().spaces
    try {
      useFixedSpacesStore.setState({
        spaces: {
          ...spaces,
          hub: { workspacePath: workspace.path, projectId: 'hub' },
        } as NonNullable<typeof spaces>,
      })
      const runtime = { ...base.runtime, workspaceRef: workspace }
      const store = useAgentStore.getState()
      const plain = store.createConversation({ runtime })
      useAppPageStore.setState({ page: 'project-hub', hubSource: 'org/a' })
      const scoped = store.createConversation({ runtime, hubSource: 'org/a' })
      expect(
        belongsToProject(useAgentStore.getState().conversations[plain], workspace, undefined),
      ).toBe(true)
      expect(
        selectedProjectConversation(useAgentStore.getState(), workspace, undefined),
      ).toBeUndefined()
      expect(selectProjectConversation(workspace, undefined, scoped)).toBe(false)
      expect(selectProjectConversation(workspace, undefined, plain)).toBe(true)
      expect(selectedProjectConversation(useAgentStore.getState(), workspace)).toBeUndefined()
      expect(ensureProjectConversation(workspace)).toBe(scoped)
      expect(ensureProjectConversation(workspace, undefined)).toBe(plain)
    } finally {
      useFixedSpacesStore.setState({ spaces })
    }
  })

  it('binds old journal drafts, pins and archives once, without moving other sources', () => {
    const spaces = useFixedSpacesStore.getState().spaces
    const ui = useUIStore.getState()
    try {
      useFixedSpacesStore.setState({
        spaces: {
          ...spaces,
          hub: { workspacePath: workspace.path, projectId: 'hub' },
        } as NonNullable<typeof spaces>,
      })
      const runtime = { ...base.runtime, workspaceRef: workspace }
      const store = useAgentStore.getState()
      const id = store.createConversation({ runtime, input: '编辑日报' })
      const archived = store.createConversation({ runtime })
      store.renameConversation(archived, '历史规则')
      useAgentStore.setState((s) => ({
        conversations: {
          ...s.conversations,
          [archived]: { ...s.conversations[archived], archivedAt: 42 },
        },
      }))
      const other = store.createConversation({ runtime, hubSource: 'org/b' })
      ui.setSessionPin(sessionPinKey(workspace, id), 55)
      ui.setIndependentSessions([sessionPinKey(workspace, id)], 56)
      bindUnassignedConversations(workspace, 'org/a')
      bindUnassignedConversations(workspace, 'org/b')
      const { conversations, conversationOrder } = useAgentStore.getState()
      expect(conversations[id]).toMatchObject({ hubSource: 'org/a', input: '编辑日报' })
      expect(conversations[other].hubSource).toBe('org/b')
      expect(
        projectConversationGroups(conversationOrder, conversations, workspace, 'org/a').closed.map(
          (c) => c.id,
        ),
      ).toEqual([archived])
      expect(useUIStore.getState().sessionPins[sessionPinKey(workspace, id, 'org/a')]).toBe(55)
      const marks = useUIStore.getState().independentSessions
      expect(marks[sessionPinKey(workspace, id, 'org/a')]).toBe(56)
      expect(marks[sessionPinKey(workspace, id)]).toBeUndefined()
      expect(marks[sessionPinKey(workspace, id, 'org/b')]).toBeUndefined()
    } finally {
      useFixedSpacesStore.setState({ spaces })
      useUIStore.setState(ui)
    }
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
    expect(restored.activeConversationId).toBe('empty')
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
    expect(selectedProjectConversation(useAgentStore.getState(), workspace, 'first')?.id).toBe(
      first,
    )
    expect(ensureProjectConversation(workspace)).toBe(original)
    expect(
      selectedProjectConversation(useAgentStore.getState(), workspace, 'first'),
    ).toBeUndefined()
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
      activeConversationId: 'archive',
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
        activeConversationId: archived.id,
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
