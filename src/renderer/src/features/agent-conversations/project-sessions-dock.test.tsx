import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { openProjectConversation, projectConversationGroups } from './local-session-sidebar'
import { useOwnerShared } from '../owner/owner-view-store'
import '../owner/owner-agent-surface'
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

  it('renders project empty and creation actions, and a collapsed diary header', () => {
    const render = (defaultExpanded: boolean) =>
      renderToStaticMarkup(
        createElement(ProjectSessionsDock, {
          workspace,
          defaultExpanded,
          revealChatLayout: vi.fn(),
        }),
      )
    expect(render(true)).toContain('暂无本项目会话')
    expect(render(true)).toContain('+ 新建会话')
    const collapsed = render(false)
    expect(collapsed).toContain('aria-expanded="false"')
    expect(collapsed).toContain('aria-label="新建会话"')
    expect(collapsed).not.toContain('dock-session-list')
  })

  it('waits for archive restore and leaves the current view intact on failure', async () => {
    const conversation = session('archive', 3, { archivedAt: 2 })
    const focus = { affairId: 'affair', whileConversation: conversation.id }
    useOwnerShared.getState().setFocus(focus)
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
    expect(useOwnerShared.getState().focus).toEqual(focus)
    expect(reveal).not.toHaveBeenCalled()
    await openProjectConversation(conversation, reveal)
    expect(restore).toHaveBeenCalledWith('archive')
    expect(useOwnerShared.getState().focus).toBeNull()
    expect(reveal).toHaveBeenCalledOnce()
  })
})
