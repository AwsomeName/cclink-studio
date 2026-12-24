import { describe, expect, it, vi } from 'vitest'
import type { AgentSendResource } from '../../shared/ipc/agent'
import { AgentBridge } from './agent-bridge'
import { BrowserTaskRuntime } from '../browser/browser-task-runtime'

describe('AgentBridge browser send plan', () => {
  it('switches the automation page without overriding the renderer active Tab', async () => {
    const setRendererProjectionActive = vi.fn()
    const switchToPage = vi.fn().mockResolvedValue(undefined)
    const bridge = Object.create(AgentBridge.prototype) as {
      deps: Record<string, unknown>
      syncVisibleBrowserPage: (tabId: string, workspaceKey: string) => Promise<void>
    }
    bridge.deps = {
      browserManager: {
        getViewWorkspaceKey: () => '/workspace/a',
        setRendererProjectionActive,
      },
      playwrightBridge: { switchToPage },
    }

    await bridge.syncVisibleBrowserPage('browser-a', '/workspace/a')

    expect(switchToPage).toHaveBeenCalledWith('browser-a')
    expect(setRendererProjectionActive).not.toHaveBeenCalled()
  })

  it('keeps all-scope messages unbound instead of opening a browser from message text', () => {
    const openWorkspaceTab = vi.fn()
    const bridge = createBridge({ kind: 'all' }, { openWorkspaceTab })

    const plan = bridge.resolveSendPlan('conversation-a', {
      workspaceRef: { kind: 'local', path: '/workspace/a' },
    })

    expect(plan).toEqual({
      options: { forceVisibleBrowser: false },
      browserTabId: null,
      workspaceKey: '/workspace/a',
    })
    expect(openWorkspaceTab).not.toHaveBeenCalled()
  })

  it('operates the page sent last, even when its view does not exist yet', () => {
    const open = new Set(['browser-a', 'browser-b'])
    const bridge = createBridge(
      { kind: 'all' },
      { getViewWorkspaceKey: (id: string) => (open.has(id) ? '/workspace/a' : undefined) },
    )
    const page = (tabId: string) => ({
      id: `browser:${tabId}`,
      kind: 'browser' as const,
      label: tabId,
      ref: { type: 'browser' as const, tabId, workspaceKey: '/workspace/a' },
    })
    const operated = () =>
      bridge.resolveSendPlan('conversation-a', {
        workspaceRef: { kind: 'local', path: '/workspace/a' },
        resources: [page('browser-a'), page('browser-b')],
      }).browserTabId

    const context = {
      interactiveLocalMessage: true,
      workspaceRef: { kind: 'local' as const, path: '/workspace/a' },
      resources: [page('browser-a'), page('browser-b')],
    }
    expect(bridge.resolveSendPlan('agent-default', context, 'full')).toMatchObject({
      options: { browserAttachment: true, forceVisibleBrowser: false },
      browserTabId: 'browser-b',
    })
    for (const mode of ['strict', 'auto'] as const)
      expect(
        bridge.resolveSendPlan('agent-default', context, mode).options.forceVisibleBrowser,
      ).toBe(true)
    expect(operated()).toBe('browser-b')
    open.delete('browser-b')
    expect(operated()).toBe('browser-b')
  })

  it('treats a page mounted in an unfiled conversation as an attachment', () => {
    const manager = { getViewWorkspaceKey: () => null }
    const page: AgentSendResource = {
      id: 'browser:browser-a',
      kind: 'browser',
      label: 'browser-a',
      ref: { type: 'browser', tabId: 'browser-a' },
    }
    const context = {
      interactiveLocalMessage: true,
      workspaceRef: { kind: 'global' as const },
      resources: [page],
    }
    const bridge = createBridge({ kind: 'all' }, manager)

    expect(bridge.resolveSendPlan('conversation-a', context, 'full')).toMatchObject({
      options: { browserAttachment: true, forceVisibleBrowser: false },
      browserTabId: 'browser-a',
    })

    const restricted = [
      bridge.resolveSendPlan('conversation-a', context, 'strict'),
      bridge.resolveSendPlan('conversation-a', context, 'auto'),
      bridge.resolveSendPlan(
        'conversation-a',
        { ...context, interactiveLocalMessage: false },
        'full',
      ),
      createBridge({ kind: 'browser', instanceId: 'browser-a' }, manager).resolveSendPlan(
        'conversation-a',
        context,
        'full',
      ),
    ]
    for (const plan of restricted) {
      expect(plan.options.forceVisibleBrowser).toBe(true)
      expect(plan.options).not.toHaveProperty('browserAttachment')
    }
  })

  it('rejects a project page mounted in an unfiled conversation', () => {
    const bridge = createBridge({ kind: 'all' }, { getViewWorkspaceKey: () => '/workspace/a' })
    expect(() =>
      bridge.resolveSendPlan(
        'conversation-a',
        {
          interactiveLocalMessage: true,
          workspaceRef: { kind: 'global' },
          resources: [
            {
              id: 'browser:browser-a',
              kind: 'browser',
              label: 'browser-a',
              ref: { type: 'browser', tabId: 'browser-a', workspaceKey: '/workspace/a' },
            },
          ],
        },
        'full',
      ),
    ).toThrow('已拒绝跨项目操作')
  })

  it('still binds a browser explicitly selected by scope', () => {
    const bridge = createBridge(
      { kind: 'browser', instanceId: 'browser-a' },
      { getViewWorkspaceKey: () => '/workspace/a' },
    )

    expect(
      bridge.resolveSendPlan('conversation-a', {
        workspaceRef: { kind: 'local', path: '/workspace/a' },
      }),
    ).toMatchObject({
      options: { forceVisibleBrowser: true },
      browserTabId: 'browser-a',
    })
  })

  it('pins the mounted account Tab before the first tool resolves its account lease', () => {
    const startTask = vi.fn(() => ({ id: 'task-a' }))
    const bridge = createBridge(
      { kind: 'browser', instanceId: 'browser-a' },
      {
        getViewProfileId: () => 'profile-a',
        getViewAccountId: () => 'account-a',
      },
      { startTask },
    )

    const task = bridge.startBrowserTaskIfNeeded(
      'conversation-a',
      'inspect',
      'browser-a',
      '/workspace/a',
      'run-a',
    )

    expect(task?.id).toBe('task-a')
    expect(startTask).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: 'browser-a',
        correlation: expect.objectContaining({
          profileId: 'profile-a',
          workspaceKey: '/workspace/a',
        }),
      }),
    )
  })

  it('finishes a browser task lazily created by the first browser tool call', () => {
    const finishTask = vi.fn()
    const updateCorrelation = vi.fn()
    const bridge = createBridge(
      { kind: 'all' },
      {},
      {
        getActiveTaskForConversation: () => ({ id: 'lazy-task' }),
        finishTask,
        updateCorrelation,
      },
    )

    bridge.finishActiveBrowserTask('conversation-a')

    expect(updateCorrelation).toHaveBeenCalledWith('lazy-task', {
      agentRunId: 'run-a',
      agentSessionRef: null,
    })
    expect(finishTask).toHaveBeenCalledWith('lazy-task')
  })

  it('turns a claimed browser completion into failure when no visible action succeeded', () => {
    const bridge = createBridge(
      { kind: 'all' },
      {},
      {
        getActiveTaskForConversation: () => ({ id: 'browser-task' }),
        listActionLogs: () => [
          { id: 'failed-action', taskRunId: 'browser-task', status: 'failed' },
        ],
      },
    )

    expect(
      bridge.normalizeBrowserTerminalEvent({
        conversationId: 'conversation-a',
        runId: 'run-a',
        type: 'complete',
        data: { result: '已经打开百度站长' },
      }),
    ).toMatchObject({
      type: 'error',
      data: {
        code: 'visible_browser_action_not_verified',
        message: expect.stringContaining('成功记录'),
      },
    })
  })

  function mountedTurn(message: string, interactive = true, scoped = false) {
    const runtime = new BrowserTaskRuntime({ isDestroyed: () => true } as never)
    const bridge = createBridge(
      scoped ? { kind: 'browser', instanceId: 'page' } : { kind: 'all' },
      { getViewProfileId: () => null },
      runtime,
    )
    const task = bridge.startBrowserTaskIfNeeded(
      'agent-default',
      message,
      scoped ? null : 'page',
      null,
      'run-a',
      interactive,
    )!
    const finish = (result: string) =>
      bridge.normalizeBrowserTerminalEvent({
        conversationId: 'agent-default',
        runId: 'run-a',
        type: 'complete',
        data: { result },
      })
    const act = (action: string, status = 'succeeded') => {
      const log = runtime.startActionLog({
        action,
        tabId: 'page',
        taskRunId: task.id,
        paramsSummary: '',
      })
      if (status === 'succeeded') runtime.succeedActionLog(log.id)
      if (status === 'failed') runtime.failActionLog(log.id, { reason: 'unknown' })
    }
    return { runtime, task, finish, act }
  }

  it.each([
    '入口在哪里？',
    '这个页面是什么意思？',
    '为什么登录失败？',
    '帮我分析这张截图',
    '截图里的提交按钮在哪里？',
    '我应该点击哪个按钮？',
    '怎么打开控制台？',
    '帮我解释一下这张截图',
    'Where is the login button?',
    '不要操作网页，只告诉我应该怎么填。',
    '点击这个按钮会发生什么？',
  ])('accepts a text answer without any page action for %s', (message) => {
    for (const scoped of [true, false]) {
      const { finish } = mountedTurn(message, true, scoped)
      expect(finish('点击数据库名称，再选 Console。').type).toBe('complete')
    }
  })

  it.each([
    '帮我查看当前页面的数据',
    '请点击登录按钮',
    '可以帮我点一下吗？',
    '入口在哪里？顺便帮我打开',
    '打开页面告诉我入口在哪里',
    'Can you click it?',
    '这个页面现在显示什么？',
    '帮我提交表单',
    '打开页面告诉我怎么填？',
    '点击提交按钮可以吗？',
    '继续',
    '入口在哪里？' + '背景'.repeat(110) + '点击它',
  ])('requires a real action for %s', (message) => {
    expect(mountedTurn(message).finish('在左侧。').type).toBe('error')
  })

  it('does not exempt automatic tasks, empty replies, claims, or failed attempts', () => {
    expect(mountedTurn('入口在哪里？', false).finish('左侧').type).toBe('error')
    const { finish, act } = mountedTurn('入口在哪里？')
    for (const text of ['', '   ', '已为你打开了控制台', '我点击了按钮', 'I clicked the button.']) {
      expect(finish(text).type).toBe('error')
    }
    act('screenshot')
    expect(finish('已为你打开控制台').type).toBe('error')
    act('extract', 'failed')
    expect(finish('左侧').type).toBe('error')
  })

  it('keeps request evidence on the exact task, including instructions added mid-turn', () => {
    const { runtime, task, finish, act } = mountedTurn('入口在哪里？')
    runtime.supplementRequirement(task.id, '帮我点击它')
    runtime.supplementRequirement(task.id, '这是什么？')
    act('screenshot')
    expect(finish('已点击').type).toBe('error')
    act('click', 'failed')
    act('extract')
    expect(finish('已点击').type).toBe('error')
    act('mouseClick')
    expect(finish('已点击').type).toBe('complete')
  })

  it('requires live evidence for inspection, and input plus a post-submit read for a form', () => {
    const read = mountedTurn('帮我查看当前页面的数据')
    read.act('listTabs')
    expect(read.finish('已查看').type).toBe('error')
    read.act('extract')
    expect(read.finish('页面显示 3 条').type).toBe('complete')
    const form = mountedTurn('填写表单并提交')
    form.act('screenshot')
    form.act('click')
    form.act('fill')
    form.act('extract')
    expect(form.finish('已提交').type).toBe('error')
    form.act('click')
    form.act('title')
    expect(form.finish('已提交').type).toBe('error')
    form.act('extract')
    expect(form.finish('已提交').type).toBe('complete')
  })

  it('keeps browser completion only after a visible Studio action succeeds', () => {
    const bridge = createBridge(
      { kind: 'all' },
      {},
      {
        getActiveTaskForConversation: () => ({ id: 'browser-task' }),
        listActionLogs: () => [{ id: 'ok-action', taskRunId: 'browser-task', status: 'succeeded' }],
      },
    )
    const event = {
      conversationId: 'conversation-a',
      runId: 'run-a',
      type: 'complete' as const,
      data: { result: '已经打开百度站长' },
    }

    expect(bridge.normalizeBrowserTerminalEvent(event)).toBe(event)
  })

  it.each(['failed', 'cancelled'] as const)(
    'blocks Agent success when the exact BrowserTask is %s',
    (status) => {
      const task = { id: 'browser-task', status, reobservationRequired: false }
      const bridge = createBridge(
        { kind: 'all' },
        {},
        {
          getTaskForAgentRun: () => task,
          getTask: () => task,
          listActionLogs: () => [
            { id: 'ok-action', taskRunId: 'browser-task', status: 'succeeded' },
          ],
        },
      )

      expect(
        bridge.normalizeBrowserTerminalEvent({
          conversationId: 'conversation-a',
          runId: 'run-a',
          type: 'complete',
          data: { result: 'done' },
        }),
      ).toMatchObject({
        type: 'error',
        data: { code: 'browser_task_not_successful' },
      })
    },
  )

  it('blocks Agent success while a dispatched result still requires re-observation', () => {
    const task = {
      id: 'browser-task',
      status: 'running',
      reobservationRequired: true,
    }
    const bridge = createBridge(
      { kind: 'all' },
      {},
      {
        getTaskForAgentRun: () => task,
        getTask: () => task,
        listActionLogs: () => [{ id: 'ok-action', taskRunId: 'browser-task', status: 'succeeded' }],
      },
    )

    expect(
      bridge.normalizeBrowserTerminalEvent({
        conversationId: 'conversation-a',
        runId: 'run-a',
        type: 'complete',
        data: { result: 'done' },
      }),
    ).toMatchObject({
      type: 'error',
      data: { code: 'browser_reobservation_required' },
    })
  })

  it('reports a human takeover pause without calling it an unknown browser result', () => {
    const task = {
      id: 'browser-task',
      status: 'paused',
      reobservationRequired: true,
      takeoverReason: '网页验证码需要人工处理',
    }
    const bridge = createBridge(
      { kind: 'all' },
      {},
      {
        getTaskForAgentRun: () => task,
        getTask: () => task,
        listActionLogs: () => [],
      },
    )

    expect(
      bridge.normalizeBrowserTerminalEvent({
        conversationId: 'conversation-a',
        runId: 'run-a',
        type: 'complete',
        data: { result: '请用户接管' },
      }),
    ).toMatchObject({
      type: 'error',
      data: {
        code: 'browser_task_waiting_human',
        message: expect.stringContaining('网页验证码需要人工处理'),
      },
    })
  })

  it('uses the event run id instead of a newer active BrowserTask', () => {
    const oldTask = { id: 'old-task', status: 'failed' }
    const currentTask = { id: 'current-task', status: 'running' }
    const bridge = createBridge(
      { kind: 'all' },
      {},
      {
        getTaskForAgentRun: (_conversationId: string, runId: string) =>
          runId === 'run-old' ? oldTask : currentTask,
        getTask: (taskId: string) => (taskId === 'old-task' ? oldTask : currentTask),
        getActiveTaskForConversation: () => currentTask,
        listActionLogs: () => [{ id: 'ok', taskRunId: 'old-task', status: 'succeeded' }],
      },
    )

    expect(
      bridge.normalizeBrowserTerminalEvent({
        conversationId: 'conversation-a',
        runId: 'run-old',
        type: 'complete',
        data: { result: 'late success' },
      }),
    ).toMatchObject({
      type: 'error',
      data: { code: 'browser_task_not_successful' },
    })
  })

  it('reports a correlated article publishing task when its BrowserTask fails', () => {
    const onCorrelatedBrowserTaskEnded = vi.fn()
    const task = {
      id: 'browser-task',
      tabId: 'tab-a',
      correlation: {
        workspaceKey: '/workspace/a',
        affairId: 'affair-a',
        affairAttemptId: 'attempt-a',
        affairExecutionGeneration: 1,
        affairLaunchOperationId: 'launch-a',
        browserViewRuntimeGeneration: 2,
        webContentsId: 20,
        playwrightConnectionGeneration: 3,
        playwrightPageBindingGeneration: 4,
      },
    }
    const failTask = vi.fn()
    const bridge = createBridge(
      { kind: 'all' },
      {},
      {
        getTask: () => task,
        getActiveTaskForConversation: () => task,
        updateCorrelation: vi.fn(),
        failTask,
      },
      onCorrelatedBrowserTaskEnded,
    )

    bridge.failActiveBrowserTask('conversation-a', { message: 'automation unavailable' })

    expect(failTask).toHaveBeenCalledWith('browser-task', {
      reason: 'unknown',
      errorMessage: 'automation unavailable',
    })
    expect(onCorrelatedBrowserTaskEnded).toHaveBeenCalledWith({
      workspacePath: '/workspace/a',
      affairId: 'affair-a',
      attemptId: 'attempt-a',
      browserTaskRunId: 'browser-task',
      executionGeneration: 1,
      launchOperationId: 'launch-a',
      tabId: 'tab-a',
      browserViewRuntimeGeneration: 2,
      webContentsId: 20,
      playwrightConnectionGeneration: 3,
      playwrightPageBindingGeneration: 4,
      reason: 'Agent Run 或 BrowserTask 失败：automation unavailable',
    })
  })

  it('reports every correlated publishing task when a later task in the same Run is unbound', () => {
    const onCorrelatedBrowserTaskEnded = vi.fn()
    const publishingTask = {
      id: 'publishing-task',
      tabId: 'tab-a',
      status: 'failed',
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        affairId: 'affair-a',
        affairAttemptId: 'attempt-a',
        affairExecutionGeneration: 1,
        affairLaunchOperationId: 'launch-a',
        browserViewRuntimeGeneration: 2,
        webContentsId: 20,
        playwrightConnectionGeneration: 3,
        playwrightPageBindingGeneration: 4,
      },
    }
    const laterUnboundTask = {
      id: 'later-unbound-task',
      status: 'running',
      correlation: {
        workspaceKey: '/workspace/a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
      },
    }
    const bridge = createBridge(
      { kind: 'all' },
      {},
      {
        getTask: () => laterUnboundTask,
        getTaskForAgentRun: () => laterUnboundTask,
        getActiveTaskForConversation: () => laterUnboundTask,
        listTasks: () => [
          publishingTask,
          laterUnboundTask,
          {
            ...publishingTask,
            id: 'different-root',
            correlation: { ...publishingTask.correlation, workspaceKey: '/workspace/other' },
          },
        ],
        updateCorrelation: vi.fn(),
        failTask: vi.fn(),
      },
      onCorrelatedBrowserTaskEnded,
    )

    bridge.failActiveBrowserTask(
      'conversation-a',
      { message: 'automation unavailable' },
      undefined,
      'run-a',
    )

    expect(onCorrelatedBrowserTaskEnded).toHaveBeenCalledTimes(1)
    expect(onCorrelatedBrowserTaskEnded).toHaveBeenCalledWith({
      workspacePath: '/workspace/a',
      affairId: 'affair-a',
      attemptId: 'attempt-a',
      browserTaskRunId: 'publishing-task',
      executionGeneration: 1,
      launchOperationId: 'launch-a',
      tabId: 'tab-a',
      browserViewRuntimeGeneration: 2,
      webContentsId: 20,
      playwrightConnectionGeneration: 3,
      playwrightPageBindingGeneration: 4,
      reason: 'Agent Run 或 BrowserTask 失败：automation unavailable',
    })
  })
})

function createBridge(
  scope: { kind: 'all' } | { kind: 'browser'; instanceId: string },
  browserManager: Record<string, unknown>,
  browserTaskRuntime?: Record<string, unknown> | BrowserTaskRuntime,
  onCorrelatedBrowserTaskEnded?: (input: Record<string, unknown>) => void,
): {
  resolveSendPlan: (
    conversationId: string,
    context?: {
      interactiveLocalMessage?: boolean
      workspaceRef?: { kind: 'local'; path: string } | { kind: 'global' }
      resources?: AgentSendResource[]
    },
    mode?: 'full' | 'auto' | 'strict',
  ) => {
    options: { forceVisibleBrowser: boolean }
    browserTabId: string | null
    workspaceKey: string | null
  }
  finishActiveBrowserTask: (conversationId: string) => void
  startBrowserTaskIfNeeded: (
    conversationId: string,
    message: string,
    tabId: string | null,
    workspaceKey: string | null,
    runId: string,
    interactive?: boolean,
  ) => { id: string } | null
  failActiveBrowserTask: (
    conversationId: string,
    error: unknown,
    resolvedTaskId?: string | null,
    agentRunId?: string | null,
  ) => void
  normalizeBrowserTerminalEvent: (event: {
    conversationId: string
    runId: string | null
    type: 'stream' | 'complete' | 'error' | 'system'
    data: unknown
  }) => {
    conversationId: string
    runId: string | null
    type: 'stream' | 'complete' | 'error' | 'system'
    data: unknown
  }
} {
  const bridge = Object.create(AgentBridge.prototype) as Record<string, unknown>
  bridge.runtime = {
    getScope: () => scope,
    getStatus: () => ({ runId: 'run-a', sessionId: null }),
  }
  bridge.deps = { browserManager, browserTaskRuntime, onCorrelatedBrowserTaskEnded }
  bridge.activeBrowserTaskIds = new Map()
  bridge.conversationWorkspaceKeys = new Map()
  bridge.runtimeStateStore = { getRun: () => null }
  bridge.sessionDiagnosticRefs = { get: () => null }
  return bridge as never
}
