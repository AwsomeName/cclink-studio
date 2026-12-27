// @vitest-environment jsdom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserTaskRun } from '@shared/ipc/browser'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { resetDismissedBrowserTasksForTests } from '../../features/agent-conversations/browser-task-visibility'
import { useRecentlyClosedStore } from '../../features/tab-recovery/recently-closed-store'
import { restoreClosedTab } from '../../features/tab-recovery/tab-recovery'
import { useAgentStore } from '../../stores/agent-store'
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { AgentPanel } from './AgentPanel'

vi.mock('../../features/tab-recovery/tab-recovery', async (original) => ({
  ...(await original<typeof import('../../features/tab-recovery/tab-recovery')>()),
  restoreClosedTab: vi.fn(),
}))

const WORKSPACE = localWorkspaceRef('/ws')
let root: ReturnType<typeof createRoot>
let host: HTMLDivElement

/** 面板挂载时会读取多项本机状态；这里统一给空结果，只验证关闭卡片。 */
function emptyApi(): unknown {
  const noop = (): void => undefined
  return new Proxy(
    {},
    {
      get: (_target, group) =>
        group === 'then'
          ? undefined
          : new Proxy(
              {},
              {
                get: (_inner, method) =>
                  String(method).startsWith('on') ? () => noop : async () => [],
              },
            ),
    },
  )
}

function closedTask(conversationId: string): BrowserTaskRun {
  return {
    id: 'task-1',
    tabId: 'page-1',
    goal: '部署',
    correlation: {
      workspaceKey: '/ws',
      conversationId,
      agentRunId: 'run-1',
      agentSessionRef: null,
      profileId: null,
    },
    status: 'cancelled',
    failureReason: 'tab_closed',
    errorMessage: '浏览器标签页已关闭',
    startedAt: 1,
    endedAt: 2,
    downloadIds: [],
  }
}

function button(label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find((item) => item.textContent === label)
}

beforeEach(async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.assign(window, { cclinkStudio: emptyApi() })
  Element.prototype.scrollIntoView ??= () => undefined
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  )
  resetDismissedBrowserTasksForTests()
  // 设置保持默认值，不被空接口结果覆盖。
  useSettingsStore.setState({ loadSettings: async () => undefined })
  useWorkspaceStore.setState({ activeWorkspaceRef: WORKSPACE })
  useAgentStore.getState().createConversation()
  useBrowserTaskStore.setState({ tasks: {}, refresh: async () => undefined })
  useRecentlyClosedStore.setState({
    workspaceKey: '/ws',
    batches: [
      {
        id: 'batch-1',
        reason: 'close',
        closedAt: 2,
        activeTabIdBefore: 'page-1',
        entries: [
          {
            id: 'page-1',
            tabType: 'browser',
            title: 'GitHub',
            icon: '',
            url: 'https://x.test/',
            index: 1,
          },
        ],
      },
    ],
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await React.act(async () => root.render(<AgentPanel />))
  // 面板挂载时会选定当前项目的会话，任务归属以选定后的会话为准。
  const task = closedTask(useAgentStore.getState().activeConversationId)
  await React.act(async () => useBrowserTaskStore.getState().upsertTask(task))
})

afterEach(async () => {
  await React.act(async () => root.unmount())
  host.remove()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('restores the closed page from the card and then removes the card', async () => {
  vi.mocked(restoreClosedTab).mockResolvedValue({ restored: 1, missing: 0 })
  expect(host.textContent).toContain('浏览器标签页已关闭')
  await React.act(async () => button('恢复网页')!.click())
  expect(restoreClosedTab).toHaveBeenCalledWith('page-1')
  expect(host.textContent).not.toContain('浏览器标签页已关闭')
})

it('keeps the card when the page could not be restored', async () => {
  vi.mocked(restoreClosedTab).mockResolvedValue({ restored: 0, missing: 1 })
  await React.act(async () => button('恢复网页')!.click())
  expect(button('恢复网页')).toBeDefined()
})

it('offers no restore once the closed page is no longer recorded', async () => {
  await React.act(async () => useRecentlyClosedStore.setState({ batches: [] }))
  expect(host.textContent).toContain('浏览器标签页已关闭')
  expect(button('恢复网页')).toBeUndefined()
})
