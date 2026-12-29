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
import { MessageReferenceContext } from '../../features/agent-conversations/message-reference'
import { WorkbenchAgentConversation } from '../workbench/WorkbenchAgentConversation'
import * as hubContext from '../../features/project-hub/hub-context'
import { useAppPageStore } from '../../stores/app-page-store'
import { AgentPanel, LocalAgentPanelController } from './AgentPanel'
import { useOtherConversationsWaiting } from '../../features/agent-conversations/local-session-sidebar'
import { sessionPinKey } from '../../features/agent-conversations/session-pins'
import * as sessionGroups from '../../features/agent-conversations/session-groups'
import * as permissions from './studio-tool-permissions'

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
                  if (group === 'workspaceState' && method === 'setSection')
                    return async () => ({ success: true })
                  if (group === 'agent' && method === 'listRoles')
                    return async () => [{ roleId: 'default-assistant', version: 1, label: '助手' }]
                  if (group === 'agent' && method === 'getInterruptedDelegations')
                    return async (id: string) => ({
                      items:
                        id === 'agent-12-hub'
                          ? [{ id: 'one', child: 'child', origin: 'local', action: 'ready' }]
                          : [],
                    })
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
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

const relations = () => host.querySelector('.session-relations')
const relationButton = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('.session-relations button')].find((button) =>
    button.textContent?.includes(label),
  )!

function addChild(workspaceRef = WORKSPACE) {
  const state = useAgentStore.getState()
  const id = state.createConversation({
    activate: false,
    runtime: { location: 'local', transport: 'local', workspaceRef },
    runtimeBinding: { kind: 'codex' },
  })
  state.renameConversation(id, '检查链接')
  state.projectDelegation(id, conversationId)
  return id
}

it('clears archived pins without a mounted list and ignores streaming updates in the app shell', async () => {
  const render = vi.fn()
  function Shell() {
    const waiting = useOtherConversationsWaiting()
    render(waiting)
    return null
  }
  const state = useAgentStore.getState()
  let child = ''
  await React.act(async () => {
    child = addChild()
    root.render(<Shell />)
  })
  const key = sessionPinKey(WORKSPACE, child)
  const foreign = sessionPinKey(localWorkspaceRef('/other'), child)
  await React.act(async () => {
    useUIStore.setState({
      sessionPins: { [key]: 1, [foreign]: 2 },
      independentSessions: { [key]: 3, [foreign]: 4 },
    })
    state.startStreamingMessage('stream', child, state.beginRun(child))
  })
  expect(render).toHaveBeenLastCalledWith(true)
  render.mockClear()
  await React.act(async () => state.appendStreamDelta('answer', child))
  expect(render).not.toHaveBeenCalled()
  await React.act(async () => state.finishStreamingMessage(child))
  expect(render).toHaveBeenLastCalledWith(false)
  expect(useUIStore.getState().independentSessions[key]).toBe(3)
  expect(useUIStore.getState().sessionPins[key]).toBe(1)
  await React.act(async () => state.archiveConversation(child))
  expect(useUIStore.getState().independentSessions).toEqual({ [foreign]: 4 })
  expect(useUIStore.getState().sessionPins).toEqual({ [foreign]: 2 })
  await React.act(async () => state.restoreArchivedConversation(child))
  expect(useUIStore.getState().sessionPins[key]).toBeUndefined()
  await React.act(async () => useUIStore.setState({ sessionPins: {}, independentSessions: {} }))
})

it('opens delegated sessions in both directions and isolates the current project', async () => {
  expect(relations()).toBeNull()
  await React.act(async () => {
    addChild(localWorkspaceRef('/other'))
    useAgentStore.getState().renameConversation(conversationId, '发布前检查')
  })
  expect(relations()).toBeNull()
  let child = ''
  await React.act(async () => {
    child = addChild()
  })
  expect(relations()?.textContent).toContain('已派生子任务 (1)')
  expect(relationButton('检查链接').textContent).not.toContain('运行中')
  await React.act(async () => {
    useAgentStore.getState().beginRun(child)
  })
  expect(relationButton('检查链接').textContent).toContain('运行中')
  await React.act(async () => relationButton('检查链接').click())
  expect(useAgentStore.getState().activeConversationId).toBe(child)
  expect(relations()?.textContent).toContain('派生自：发布前检查')
  await React.act(async () => relationButton('发布前检查').click())
  expect(useAgentStore.getState().activeConversationId).toBe(conversationId)
})

it('opens a pinned panel’s child in the workbench without switching the side conversation', async () => {
  let child = ''
  let other = ''
  await React.act(async () => {
    child = addChild()
    other = useAgentStore.getState().createConversation({
      runtime: { location: 'local', transport: 'local', workspaceRef: WORKSPACE },
    })
    root.render(<LocalAgentPanelController pinnedId={conversationId} variant="center" />)
  })
  await React.act(async () => relationButton('检查链接').click())
  const { tabs, activeTabId } = useTabStore.getState()
  expect(tabs.find((tab) => tab.id === activeTabId)?.conversation?.sessionId).toBe(child)
  expect(useAgentStore.getState().activeConversationId).toBe(other)
})

it('does not regroup on stream deltas or redraw the parent for a streaming child', async () => {
  const state = useAgentStore.getState()
  let child = ''
  await React.act(async () => {
    child = addChild()
    state.startStreamingMessage('child-stream', child, state.beginRun(child))
    state.startStreamingMessage('parent-stream', conversationId, runId)
  })
  expect(relationButton('检查链接').textContent).toContain('运行中')
  const project = vi.spyOn(sessionGroups, 'projectSessions')
  // Observe the controller without replacing a React component and remounting the strip.
  const panel = vi.spyOn(permissions, 'studioToolPermissions')
  for (const delta of ['a', 'b', 'c']) {
    await React.act(async () => state.appendStreamDelta(delta, child))
  }
  expect(panel).not.toHaveBeenCalled()
  await React.act(async () => state.appendStreamDelta('answer', conversationId))
  expect(panel).toHaveBeenCalled()
  expect(project).not.toHaveBeenCalled()
  await React.act(async () => state.renameConversation(child, '更新标题'))
  expect(project).toHaveBeenCalled()
  expect(relationButton('更新标题')).toBeDefined()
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

it('offers restart recovery in a project management conversation', async () => {
  const id = 'agent-12-hub'
  await React.act(async () => {
    useAgentStore.getState().createConversation({
      id,
      activate: false,
      hubSource: 'org/hub',
      runtime: { location: 'local', transport: 'local', workspaceRef: WORKSPACE },
    })
    root.render(<LocalAgentPanelController pinnedId={id} variant="center" />)
  })
  expect(button('继续汇总')).toBeDefined()
})

it('sends the pinned tab’s own references while a different chat is selected on the side', async () => {
  const id = 'agent-13-tab'
  const source = 'org/hub'
  const app = useAppPageStore.getState()
  vi.spyOn(hubContext, 'useHub').mockReturnValue({
    source,
    path: ['home'],
    route: 'home',
    scope: 'all',
    panorama: {},
    research: {
      groups: [],
      projects: [],
      data: { files: ['a', 'b'], documents: { a: 'tab excerpt', b: 'side excerpt' }, changes: [] },
    },
    references: { [id]: ['a'], [conversationId]: ['b'] },
  } as unknown as ReturnType<typeof hubContext.useHub>)
  try {
    await React.act(async () => {
      useAppPageStore.setState({ page: 'project-hub', hubSource: source })
      useAgentStore.getState().createConversation({
        id,
        activate: false,
        input: '提问',
        hubSource: source,
        runtime: { location: 'local', transport: 'local', workspaceRef: WORKSPACE },
      })
      root.render(<WorkbenchAgentConversation conversationId={id} tabId="test-tab" />)
    })
    await React.act(async () =>
      host.querySelector<HTMLButtonElement>('[data-agent-action="send"]')!.click(),
    )
    expect(sendMessage).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ message: expect.stringContaining('tab excerpt') }),
    )
    expect(sendMessage.mock.calls.at(-1)?.[1].message).not.toContain('side excerpt')
    expect(useAgentStore.getState().activeConversationId).toBe(conversationId)
    expect(host.textContent).toContain('〔资料 · 全公司研发〕')
  } finally {
    await React.act(async () => useAppPageStore.setState(app, true))
  }
})

it('keeps browser restore available with optional page references', async () => {
  await React.act(async () =>
    root.render(
      <MessageReferenceContext.Provider
        value={{ conversationId, source: 'project', materials: '', label: '项目' }}
      >
        <AgentPanel />
      </MessageReferenceContext.Provider>,
    ),
  )
  expect(host.textContent).toContain('浏览器标签页已关闭')
  expect(button('恢复网页')).toBeDefined()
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
