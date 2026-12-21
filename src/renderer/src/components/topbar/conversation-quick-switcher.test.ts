import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { QuickThreadSummary } from '../../features/agent-conversations/view-model'
import { useAgentStore } from '../../stores/agent-store'
import { ConversationQuickSwitcher } from './ConversationQuickSwitcher'
import {
  buildRemoteQuickSwitcherItems,
  formatQuickSwitcherTitle,
  partitionQuickSwitcherThreads,
  QUICK_SWITCHER_TITLE_LIMIT,
  quickSwitcherVisibleCount,
  selectQuickSwitcherThreads,
} from './conversation-quick-switcher'

function conversation(id: string, createdAt: number, isActive = false): QuickThreadSummary {
  return {
    id,
    title: id,
    statusKind: 'idle',
    statusLabel: '空闲',
    detail: '',
    workspaceLabel: 'workspace',
    messageCount: 0,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    surface: 'assistant-panel',
    workspaceKey: '/workspace',
    isActive,
  }
}

describe('conversation quick switcher', () => {
  it('shows at most ten Unicode characters from a conversation title', () => {
    expect(formatQuickSwitcherTitle('人物调研')).toBe('人物调研')
    expect(formatQuickSwitcherTitle('一二三四五六七八九十')).toBe('一二三四五六七八九十')
    expect(formatQuickSwitcherTitle('一二三四五六七八九十一')).toBe('一二三四五六七八九十…')
    expect(formatQuickSwitcherTitle('😀一二三四五六七八九十')).toBe('😀一二三四五六七八九…')
    expect(QUICK_SWITCHER_TITLE_LIMIT).toBe(10)
  })

  it('keeps the five-item quick list fixed when an overflow conversation becomes active', () => {
    const conversations = Array.from({ length: 7 }, (_, index) =>
      conversation(`thread-${index}`, 100 - index, index === 6),
    )

    expect(selectQuickSwitcherThreads(conversations).map((item) => item.id)).toEqual([
      'thread-0',
      'thread-1',
      'thread-2',
      'thread-3',
      'thread-4',
    ])
  })

  it('keeps visible positions fixed when an overflow conversation becomes active', () => {
    const conversations = [
      conversation('newest', 3),
      conversation('middle', 2),
      conversation('active', 1, true),
    ]

    expect(partitionQuickSwitcherThreads(conversations, 2)).toEqual({
      visible: [conversations[0], conversations[1]],
      overflow: [conversations[2]],
    })
  })

  it('adapts visible items to the side panel width and collapses outside right mode', () => {
    expect(quickSwitcherVisibleCount('right', 560)).toBe(5)
    expect(quickSwitcherVisibleCount('right', 460)).toBe(4)
    expect(quickSwitcherVisibleCount('right', 360)).toBe(3)
    expect(quickSwitcherVisibleCount('right', 320)).toBe(2)
    expect(quickSwitcherVisibleCount('hidden', 900)).toBe(1)
    expect(quickSwitcherVisibleCount('center', 900)).toBe(1)
  })

  it('keeps the new-conversation button visible when the workspace has no conversations', () => {
    const originalState = useAgentStore.getState()
    useAgentStore.setState({
      conversations: {},
      conversationOrder: [],
      activeConversationId: '',
      pendingConfirmations: [],
    })

    try {
      const markup = renderToStaticMarkup(
        createElement(ConversationQuickSwitcher, { panelMode: 'right', panelWidth: 560 }),
      )
      expect(markup).toContain('class="conversation-quick-new-button"')
      expect(markup).toContain('aria-label="新建本地会话"')
    } finally {
      useAgentStore.setState(originalState, true)
    }
  })

  it('renders a close affordance on each visible quick tab', () => {
    // renderToStaticMarkup 走 zustand 的 SSR 初始快照：默认会话属于全局工作区，
    // 因此这里稳定渲染出至少一个 tab；只断言每个 tab 都带关闭按钮。
    const markup = renderToStaticMarkup(
      createElement(ConversationQuickSwitcher, { panelMode: 'right', panelWidth: 560 }),
    )
    const tabCount = (markup.match(/role="tab"/g) ?? []).length
    expect(tabCount).toBeGreaterThan(0)
    expect((markup.match(/class="conversation-quick-close"/g) ?? []).length).toBe(tabCount)
    expect(markup).toContain('title="关闭会话"')
  })

  it('maps only the current remote workspace into the shared quick switcher model', () => {
    const items = buildRemoteQuickSwitcherItems({
      sessions: [
        {
          id: 'remote-1',
          name: '检查发布流程',
          workspaceId: 'workspace-1',
          workspacePath: '/srv/project',
          serverId: 'agent-1',
          status: 'active',
          createdAt: 1,
          updatedAt: 2,
          messageCount: 2,
          contextUsage: 0,
        },
        {
          id: 'other-workspace',
          name: '不应出现',
          workspaceId: 'workspace-1',
          workspacePath: '/srv/other',
          serverId: 'agent-1',
          status: 'idle',
          createdAt: 1,
          updatedAt: 3,
          messageCount: 0,
          contextUsage: 0,
        },
      ],
      selectedSessionId: 'remote-1',
      ref: {
        kind: 'remote',
        transport: 'cclink',
        endpointId: 'agent-1',
        workspaceId: 'workspace-1',
        path: '/srv/project',
      },
    })

    expect(items).toEqual([
      {
        id: 'remote-1',
        title: '检查发布流程',
        statusKind: 'running',
        statusLabel: '响应中',
        isActive: true,
      },
    ])
  })

  it('keeps remote sessions in creation order when their activity changes', () => {
    const items = buildRemoteQuickSwitcherItems({
      sessions: [
        {
          id: 'older',
          name: '先创建',
          workspaceId: 'workspace-1',
          workspacePath: '/srv/project',
          serverId: 'agent-1',
          status: 'idle',
          createdAt: 1,
          updatedAt: 100,
          messageCount: 2,
          contextUsage: 0,
        },
        {
          id: 'newer',
          name: '后创建',
          workspaceId: 'workspace-1',
          workspacePath: '/srv/project',
          serverId: 'agent-1',
          status: 'active',
          createdAt: 2,
          updatedAt: 3,
          messageCount: 1,
          contextUsage: 0,
        },
      ],
      selectedSessionId: 'older',
      ref: {
        kind: 'remote',
        transport: 'cclink',
        endpointId: 'agent-1',
        workspaceId: 'workspace-1',
        path: '/srv/project',
      },
    })

    expect(items.map((item) => item.id)).toEqual(['newer', 'older'])
    expect(items.map((item) => item.isActive)).toEqual([false, true])
  })
})
