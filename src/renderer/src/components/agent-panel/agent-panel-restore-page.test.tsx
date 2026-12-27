// @vitest-environment jsdom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserTaskRun } from '@shared/ipc/browser'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { resetDismissedBrowserTasksForTests } from '../../features/agent-conversations/browser-task-visibility'
import { useRecentlyClosedStore } from '../../features/tab-recovery/recently-closed-store'
import { useTabStore } from '../../stores/tab-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useUIStore } from '../../stores/ui-store'
import { useToastStore } from '../common/Toast'
import { applyAgentErrorToStore } from '../../bootstrap/use-agent-stream-events'
import { browserTarget } from '../../features/agent-conversations/tab-mounts'
import { createConversationRunController } from '../../features/agent-conversations/conversation-run-controller'
import { useAgentStore } from '../../stores/agent-store'
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { ReadingContext } from '../../features/agent-conversations/reading-context'
import { AgentPanel, LocalAgentPanelController } from './AgentPanel'

import { useBrowserViewLifecycle } from '../workbench/use-browser-view-lifecycle'
import { reopenLastClosedTabs } from '../../features/tab-recovery/tab-recovery'

function WorkbenchViews() {
  const { tabs, activeTabId } = useTabStore()
  useBrowserViewLifecycle(
    tabs.find((t) => t.id === activeTabId),
    tabs,
    WORKSPACE,
  )
  return null
}

const navigate = vi.fn().mockResolvedValue(undefined)
const views = new Set<string>()
const createView = vi.fn<() => Promise<void>>()
const sendMessage = vi.fn().mockResolvedValue({ success: true })
const resolveSiteLogin = vi.fn()
let conversationId: string
let runId: string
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
                get: (_inner, method) => {
                  if (group === 'agent' && method === 'sendMessage') return sendMessage
                  if (group === 'settings' && method === 'getAll')
                    return async () => useSettingsStore.getState().settings
                  if (group === 'webResources' && method === 'resolveSiteLogin')
                    return resolveSiteLogin
                  if (group === 'browser' && method === 'navigate') return navigate
                  if (group === 'browser' && method === 'listTasks')
                    return async () => Object.values(useBrowserTaskStore.getState().tasks)
                  if (group === 'browser' && method === 'createView')
                    return async (tabId: string) => {
                      await createView()
                      views.add(tabId)
                    }
                  if (group === 'browser' && method === 'getRuntimeIdentity')
                    return async (tabId: string) =>
                      views.has(tabId) ? { tabId, workspaceKey: '/ws', runtimeGeneration: 1 } : null
                  return String(method).startsWith('on') ? () => noop : async () => []
                },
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
      agentRunId: runId,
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
  window.sessionStorage.clear()
  resetDismissedBrowserTasksForTests()
  views.clear()
  createView.mockReset().mockResolvedValue(undefined)
  resolveSiteLogin.mockReset().mockResolvedValue({
    success: true,
    data: { kind: 'draft', draftId: 'draft-1', browserProfileId: 'profile-1' },
  })
  useWorkspaceStore.setState({ activeWorkspaceRef: WORKSPACE })
  useTabStore.setState(useTabStore.getInitialState(), true)
  useBrowserStore.setState(useBrowserStore.getInitialState(), true)
  useBrowserTaskStore.setState(useBrowserTaskStore.getInitialState(), true)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useAgentStore.getState().createConversation({
    activate: true,
    runtime: { location: 'local', transport: 'local', workspaceRef: WORKSPACE },
  })
  useUIStore.setState({ agentPanelMode: 'right' })
  useToastStore.setState({ visible: false, message: '' })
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
            browserProfile: 'profile-1',
            webResourceDraftRef: { draftId: 'draft-1' },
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
  conversationId = useAgentStore.getState().activeConversationId
  await React.act(async () => {
    runId = useAgentStore.getState().beginRun(conversationId)
    useBrowserTaskStore.getState().upsertTask(closedTask(conversationId))
  })
})

afterEach(async () => {
  await React.act(async () => root.unmount())
  host.remove()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

const restore = () => React.act(async () => button('恢复网页')!.click())
const interrupt = () =>
  React.act(async () =>
    applyAgentErrorToStore({
      conversationId,
      runId,
      code: 'browser_task_not_successful',
      message: '本轮操作中断',
    }),
  )
function delayView() {
  let release!: () => void
  createView.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      }),
  )
  return () => React.act(async () => release())
}
function expectSentTo(tabId: string) {
  expect(sendMessage).toHaveBeenCalledWith(
    conversationId,
    expect.objectContaining({
      resources: [
        expect.objectContaining({
          kind: 'browser',
          ref: expect.objectContaining({ tabId, workspaceKey: '/ws' }),
        }),
      ],
    }),
  )
}

it('hides the restored task after normal completion and mounts the exact new page for a direct message', async () => {
  expect(host.textContent).toContain('浏览器标签页已关闭')
  await restore()
  const id = useTabStore.getState().activeTabId!
  expect(id).not.toBe('page-1')
  await React.act(async () =>
    useAgentStore.getState().finishStreamingMessage(conversationId, runId),
  )
  expect(host.textContent).not.toContain('浏览器标签页已关闭')
  await React.act(async () => {
    await createConversationRunController({ conversationId }).send('继续')
  })
  expectSentTo(id)
})

it.each(['before', 'during', 'after'])(
  'keeps retry for an interruption %s restore and sends the new ID',
  async (when) => {
    const finish = delayView()
    if (when === 'before') await interrupt()
    await restore()
    if (when === 'during') await interrupt()
    await finish()
    if (when === 'after') await interrupt()
    expect(button('恢复网页')).toBeUndefined()
    expect(button('重试')?.disabled).toBe(false)
    await React.act(async () => button('重试')!.click())
    expectSentTo(useTabStore.getState().activeTabId!)
    expect(createView).toHaveBeenCalledTimes(1)
  },
)

it('keeps the entry and the button after createView fails and allows retry', async () => {
  createView.mockRejectedValueOnce(Error('视图创建失败'))
  await restore()
  expect(useTabStore.getState().tabs).toHaveLength(0)
  expect(useRecentlyClosedStore.getState().batches).toHaveLength(1)
  expect(useToastStore.getState().message).toContain('视图创建失败')
  expect(button('恢复网页')?.disabled).toBe(false)
  await restore()
  expect(useRecentlyClosedStore.getState().batches).toHaveLength(0)
  expect(useTabStore.getState().tabs).toHaveLength(1)
})
it('reports profile mismatch without opening a page', async () => {
  resolveSiteLogin.mockResolvedValueOnce({
    success: true,
    data: { kind: 'draft', draftId: 'draft-1', browserProfileId: 'wrong' },
  })
  await restore()
  expect(useToastStore.getState().message).toContain('登录环境不匹配')
  expect(createView).not.toHaveBeenCalled()
  expect(button('恢复网页')?.disabled).toBe(false)
})

it('disables the button and ignores repeated clicks without a spurious toast', async () => {
  const finish = delayView()
  await React.act(async () => {
    const b = button('恢复网页')!
    b.click()
    b.click()
  })
  expect(button('恢复网页')?.disabled).toBe(true)
  await finish()
  expect(createView).toHaveBeenCalledTimes(1)
  expect(useToastStore.getState().visible).toBe(false)
})

it('restores to the original conversation without taking focus or changing layout', async () => {
  const finish = delayView()
  await React.act(async () => useUIStore.getState().setAgentPanelMode('center', 'user'))
  const previous = useTabStore.getState().activeTabId
  await restore()
  await React.act(async () => {
    useAgentStore.getState().createConversation({
      id: 'other',
      activate: true,
      runtime: { location: 'local', transport: 'local', workspaceRef: WORKSPACE },
    })
  })
  await finish()
  const state = useAgentStore.getState()
  expect(state.activeConversationId).toBe('other')
  expect(state.conversations.other.mountedResources).toEqual([])
  expect(browserTarget(state.conversations[conversationId].mountedResources)).toBe(
    useTabStore.getState().tabs[0].id,
  )
  expect(useUIStore.getState().agentPanelMode).toBe('center')
  expect(useTabStore.getState().activeTabId).toBe(previous)
})

it('honors a new browser mount during recovery', async () => {
  const finish = delayView()
  await restore()
  await React.act(async () =>
    useAgentStore.getState().addMountedResource(
      {
        id: 'manual',
        kind: 'browser',
        label: '新目标',
        detail: '',
        ref: { type: 'browser', workspaceKey: '/ws', tabId: 'manual' },
      },
      conversationId,
    ),
  )
  await finish()
  expect(
    browserTarget(useAgentStore.getState().conversations[conversationId].mountedResources),
  ).toBe('manual')
})

it.each(['accountId', 'affairId'])('does not remount a task with %s', async (field) => {
  const task = closedTask(conversationId)
  await React.act(async () =>
    useBrowserTaskStore
      .getState()
      .upsertTask({ ...task, correlation: { ...task.correlation!, [field]: 'owned' } }),
  )
  await restore()
  expect(useTabStore.getState().tabs).toHaveLength(1)
  expect(useAgentStore.getState().conversations[conversationId].mountedResources).toEqual([])
})

it('only offers restore in the matching project and unscoped workbench', async () => {
  await React.act(async () => useTabStore.getState().selectScope('hub:one'))
  expect(button('恢复网页')).toBeUndefined()
  await React.act(async () => useTabStore.getState().selectScope())
  expect(button('恢复网页')).toBeDefined()
  await React.act(async () => useRecentlyClosedStore.setState({ workspaceKey: '/other' }))
  expect(button('恢复网页')).toBeUndefined()
})

it('offers no restore once the closed page is no longer recorded', async () => {
  await React.act(async () => useRecentlyClosedStore.setState({ batches: [] }))
  expect(host.textContent).toContain('浏览器标签页已关闭')
  expect(button('恢复网页')).toBeUndefined()
})

it('mounts the page only to the pinned conversation and hides restore in a different project', async () => {
  await React.act(async () => {
    useAgentStore.getState().createConversation({
      id: 'side',
      activate: true,
      runtime: { location: 'local', transport: 'local', workspaceRef: WORKSPACE },
    })
    root.render(<LocalAgentPanelController pinnedId={conversationId} variant="center" />)
  })
  await React.act(async () =>
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/other') }),
  )
  expect(host.textContent).toContain('浏览器标签页已关闭')
  expect(button('恢复网页')).toBeUndefined()
  await React.act(async () => useWorkspaceStore.setState({ activeWorkspaceRef: WORKSPACE }))
  await restore()
  const state = useAgentStore.getState()
  expect(state.activeConversationId).toBe('side')
  expect(useTabStore.getState().activeTabId).toBeNull()
  expect(navigate).toHaveBeenCalledWith(useTabStore.getState().tabs[0].id, 'https://x.test/')
  expect(state.conversations.side.mountedResources).toEqual([])
  expect(browserTarget(state.conversations[conversationId].mountedResources)).toBe(
    useTabStore.getState().tabs[0].id,
  )
})

it('keeps restore out of a read-only conversation', async () => {
  await React.act(async () =>
    root.render(
      <ReadingContext.Provider
        value={{ conversationId, scope: 'hub', source: 'project', materials: '', label: '项目' }}
      >
        <AgentPanel />
      </ReadingContext.Provider>,
    ),
  )
  expect(host.textContent).toContain('浏览器标签页已关闭')
  expect(button('恢复网页')).toBeUndefined()
})

it('joins workbench activation to the pending restore for the same binding', async () => {
  await React.act(async () =>
    root.render(
      <>
        <AgentPanel />
        <WorkbenchViews />
      </>,
    ),
  )
  const finish = delayView()
  await restore()
  const id = useTabStore.getState().tabs[0].id
  await React.act(async () => useTabStore.getState().activateTab(id))
  expect(createView).toHaveBeenCalledTimes(1)
  await finish()
  expect(useBrowserStore.getState().tabs[id].ready).toBe(true)
  expect(useRecentlyClosedStore.getState().batches).toHaveLength(0)
})

it('navigates before mounting when the user leaves during login verification', async () => {
  await React.act(async () =>
    root.render(
      <>
        <AgentPanel />
        <WorkbenchViews />
      </>,
    ),
  )
  let finish!: () => void
  const previous = resolveSiteLogin.getMockImplementation()!
  resolveSiteLogin.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve
    })
    return previous()
  })
  await interrupt()
  await restore()
  await React.act(async () => {
    useAgentStore.getState().createConversation({
      id: 'side',
      activate: true,
      runtime: { location: 'local', transport: 'local', workspaceRef: WORKSPACE },
    })
    finish()
  })
  const id = useTabStore.getState().tabs[0].id
  expect(useTabStore.getState().activeTabId).toBeNull()
  expect(useBrowserStore.getState().tabs[id].ready).toBe(true)
  expect(navigate).toHaveBeenCalledWith(id, 'https://x.test/')
  await React.act(async () => useAgentStore.getState().switchConversation(conversationId))
  await React.act(async () => button('重试')!.click())
  expectSentTo(id)
})

it('binds keyboard undo to retry and remembers restore independently of dismissal across reload', async () => {
  await React.act(async () => {
    await reopenLastClosedTabs()
  })
  const id = useTabStore.getState().activeTabId!
  expect(button('恢复网页')).toBeUndefined()
  expect(host.textContent).not.toContain('浏览器标签页已关闭')
  expect(JSON.parse(window.sessionStorage.getItem('cclink.browser.restoredTasks')!)).toEqual([
    'task-1',
  ])
  await interrupt()
  await React.act(async () => button('重试')!.click())
  expectSentTo(id)
})

it('does not attach to an archived conversation on shared undo', async () => {
  await React.act(async () => {
    const chat = useAgentStore.getState().conversations[conversationId]
    useAgentStore.setState({ conversations: { [conversationId]: { ...chat, archivedAt: 1000 } } })
    await reopenLastClosedTabs()
  })
  expect(useAgentStore.getState().conversations[conversationId].mountedResources).toEqual([])
})
