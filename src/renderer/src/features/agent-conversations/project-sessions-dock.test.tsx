import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { openProjectConversation, projectConversationGroups } from './local-session-sidebar'
import { buildQuickThreadList, buildArchivedQuickThreadList } from './view-model'
import {
  buildAgentConversationWorkspaceSnapshot,
  normalizeConversationSnapshot,
} from './conversation-workspace-state'
import { ProjectSessionsDock, sortedSessionRows } from './project-sessions-dock'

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
  vi.restoreAllMocks()
})

describe('project session dock', () => {
  it('pins confirmation before running, then sorts all other statuses together by activity', () => {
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
      sortedSessionRows(rows, pending).map(({ conversation, badge }) => [conversation.id, badge]),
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

  it('waits for archive restore and leaves the current view intact on failure', async () => {
    const conversation = session('archive', 3, { archivedAt: 2 })
    const reveal = vi.fn()
    const toast = vi.spyOn(useToastStore.getState(), 'show').mockImplementation(() => {})
    const restore = vi
      .fn()
      .mockRejectedValueOnce(new Error('写入失败'))
      .mockImplementationOnce(async () => {
        useAgentStore.setState({ activeConversationId: conversation.id })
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
