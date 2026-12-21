import { describe, expect, it, vi } from 'vitest'
import { BrowserTaskRuntime, summarizeBrowserActionParams } from './browser-task-runtime'

function createRuntime(): { runtime: BrowserTaskRuntime; send: ReturnType<typeof vi.fn> } {
  const send = vi.fn()
  const mainWindow = {
    isDestroyed: () => false,
    webContents: { send },
  } as any
  return { runtime: new BrowserTaskRuntime(mainWindow), send }
}

describe('BrowserTaskRuntime', () => {
  it('routes task events to the current tab owner before falling back to main', () => {
    const ownerSend = vi.fn(() => true)
    const send = vi.fn()
    const runtime = new BrowserTaskRuntime(
      { isDestroyed: () => false, webContents: { send } } as any,
      ownerSend,
    )

    runtime.startTask({ tabId: 'browser-detached', goal: 'inspect' })

    expect(ownerSend).toHaveBeenCalledWith(
      'browser-detached',
      'browserTask:changed',
      expect.any(Object),
    )
    expect(send).not.toHaveBeenCalled()
  })

  it('starts one active task per tab and cancels the previous task', () => {
    const { runtime } = createRuntime()

    const first = runtime.startTask({ tabId: 'browser', goal: 'first goal' })
    const second = runtime.startTask({ tabId: 'browser', goal: 'second goal' })

    expect(runtime.getTask(first.id)?.status).toBe('cancelled')
    expect(runtime.getActiveTaskForTab('browser')?.id).toBe(second.id)
  })

  it('blocks actions after pause and cancel', () => {
    const { runtime } = createRuntime()
    const task = runtime.startTask({ tabId: 'browser', goal: 'fill form' })

    runtime.pauseTask(task.id)
    expect(() => runtime.assertCanRunAction('browser')).toThrow('Browser task is paused')

    runtime.cancelTask(task.id)
    expect(() => runtime.assertCanRunAction('browser')).toThrow('Browser task is cancelled')
  })

  it('keeps completed tasks out of the active task map', () => {
    const { runtime } = createRuntime()
    const task = runtime.startTask({ tabId: 'browser', goal: 'read page' })

    runtime.finishTask(task.id)

    expect(runtime.getTask(task.id)?.status).toBe('completed')
    expect(runtime.getActiveTaskForTab('browser')).toBeNull()
    expect(runtime.assertCanRunAction('browser')).toBeNull()
  })

  it('records action logs and failure reasons', () => {
    const { runtime } = createRuntime()
    const task = runtime.startTask({ tabId: 'browser', goal: 'download file' })
    const log = runtime.startActionLog({
      taskRunId: task.id,
      tabId: 'browser',
      action: 'waitForDownload',
      paramsSummary: '{}',
    })

    runtime.failActionLog(log.id, {
      reason: 'download_failed',
      errorMessage: 'download interrupted',
    })

    expect(runtime.listActionLogs(task.id)).toMatchObject([
      {
        id: log.id,
        status: 'failed',
        failureReason: 'download_failed',
        errorMessage: 'download interrupted',
      },
    ])
  })

  it('keeps Agent correlation immutable and only emits real updates', () => {
    const { runtime, send } = createRuntime()
    const task = runtime.startTask({
      tabId: 'browser',
      goal: 'inspect page',
      correlation: {
        workspaceKey: '/workspace-a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentSessionRef: null,
        profileId: 'profile-a',
      },
    })

    task.correlation!.conversationId = 'mutated-outside-runtime'
    expect(runtime.getTask(task.id)?.correlation?.conversationId).toBe('conversation-a')

    const sendsBeforeNoop = send.mock.calls.length
    runtime.updateCorrelation(task.id, { agentRunId: 'run-a' })
    expect(send).toHaveBeenCalledTimes(sendsBeforeNoop)

    runtime.updateCorrelation(task.id, { agentSessionRef: 'session-reference' })
    expect(runtime.getTask(task.id)?.correlation?.agentSessionRef).toBe('session-reference')
    expect(send).toHaveBeenCalledTimes(sendsBeforeNoop + 1)
  })

  it('resolves the active browser task by conversation without following another tab', () => {
    const { runtime } = createRuntime()
    const taskA = runtime.startTask({
      tabId: 'browser-a',
      goal: 'inspect A',
      correlation: {
        workspaceKey: '/workspace-a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentSessionRef: null,
        profileId: null,
      },
    })
    runtime.startTask({
      tabId: 'browser-b',
      goal: 'inspect B',
      correlation: {
        workspaceKey: '/workspace-b',
        conversationId: 'conversation-b',
        agentRunId: 'run-b',
        agentSessionRef: null,
        profileId: null,
      },
    })

    expect(runtime.getActiveTaskForConversation('conversation-a')).toMatchObject({
      id: taskA.id,
      tabId: 'browser-a',
    })
    expect(runtime.getActiveTaskForConversation('conversation-a', '/workspace-b')).toBeNull()
  })

  it('does not preempt a different project with the same conversation id, tab or account', () => {
    const { runtime } = createRuntime()
    const correlation = {
      workspaceKey: '/a',
      conversationId: 'copied',
      agentRunId: 'run',
      agentSessionRef: null,
      profileId: 'profile',
      accountId: 'account',
    }
    const a = runtime.startTask({ tabId: 'a', goal: 'A', correlation })
    for (const tabId of ['a', 'b']) {
      expect(() =>
        runtime.startTask({
          tabId,
          goal: 'B',
          correlation: { ...correlation, workspaceKey: '/b' },
        }),
      ).toThrow('工作空间')
      expect(runtime.getActiveTaskForTab('a')?.id).toBe(a.id)
    }
  })

  it('requires a workspace when identical conversation and run ids have multiple owners', () => {
    const { runtime } = createRuntime()
    const tasks = ['/a', '/b', null].map((workspaceKey, i) =>
      runtime.startTask({
        tabId: String(i),
        goal: 'inspect',
        correlation: {
          conversationId: 'same',
          workspaceKey,
          agentRunId: 'same',
          agentSessionRef: null,
          profileId: null,
        },
      }),
    )
    expect(() =>
      runtime.startTask({
        tabId: 'child',
        goal: 'new tab',
        sourceTaskId: tasks[0].id,
        correlation: tasks[1].correlation,
      }),
    ).toThrow('工作空间')
    expect(runtime.getActiveTaskForTab('child')).toBeNull()
    expect(runtime.getActiveTaskForConversation('same')).toBeNull()
    expect(runtime.getTaskForAgentRun('same', 'same')).toBeNull()
    for (const task of tasks) {
      const key = task.correlation!.workspaceKey
      expect(runtime.getActiveTaskForConversation('same', key)?.id).toEqual(task.id)
      expect(runtime.getTaskForAgentRun('same', 'same', key)?.id).toEqual(task.id)
    }
  })

  it('redacts sensitive browser action params', () => {
    expect(
      summarizeBrowserActionParams('fill', {
        selector: 'input[type=password]',
        value: 'secret-value',
      }),
    ).toContain('[redacted:12 chars]')

    expect(
      summarizeBrowserActionParams('evaluate', {
        expression: 'localStorage.getItem("token")',
      }),
    ).toContain('[javascript:29 chars]')

    expect(
      summarizeBrowserActionParams('setCookie', {
        name: 'session',
        value: 'cookie-value',
      }),
    ).toContain('[redacted]')
  })

  it('leases one registered account to one Agent conversation and releases it on completion', () => {
    const { runtime } = createRuntime()
    const correlation = {
      workspaceKey: '/workspace-a',
      conversationId: 'conversation-a',
      agentRunId: 'run-a',
      agentSessionRef: null,
      profileId: 'profile-a',
      accountId: 'account-a',
      allowedOrigins: ['https://example.com'],
    }
    const first = runtime.startTask({ tabId: 'browser-a', goal: 'inspect', correlation })

    expect(() =>
      runtime.startTask({
        tabId: 'browser-b',
        goal: 'other',
        correlation: { ...correlation, conversationId: 'conversation-b' },
      }),
    ).toThrow('另一个 Agent 任务')

    runtime.finishTask(first.id)
    expect(() =>
      runtime.startTask({
        tabId: 'browser-b',
        goal: 'other',
        correlation: { ...correlation, conversationId: 'conversation-b' },
      }),
    ).not.toThrow()
  })

  it('blocks ordinary BrowserTasks for the whole account recovery window', () => {
    const { runtime } = createRuntime()
    const lease = runtime.acquireAccountRecoveryLease({
      accountId: 'account-a',
      profileId: 'profile-a',
      affairId: 'affair-a',
      attemptId: 'attempt-a',
      executionGeneration: 2,
      launchOperationId: 'launch-b',
    })
    const unbound = runtime.startTask({
      tabId: 'browser-unbound',
      goal: 'ordinary task',
      correlation: {
        workspaceKey: '/workspace-a',
        conversationId: 'conversation-b',
        agentRunId: 'run-b',
        agentSessionRef: null,
        profileId: 'profile-a',
      },
    })

    expect(() =>
      runtime.startTask({
        tabId: 'browser-b',
        goal: 'ordinary account task',
        correlation: {
          workspaceKey: '/workspace-a',
          conversationId: 'conversation-b',
          agentRunId: 'run-b',
          agentSessionRef: null,
          profileId: 'profile-a',
          accountId: 'account-a',
        },
      }),
    ).toThrow('正在恢复原网页事务')
    expect(() => runtime.updateCorrelation(unbound.id, { accountId: 'account-a' })).toThrow(
      '普通 BrowserTask 不能取得写入权',
    )
    expect(runtime.releaseAccountRecoveryLease(lease.id)).toBe(true)
  })

  it('atomically transfers a recovery lease and ignores stale recovery release', () => {
    const { runtime } = createRuntime()
    const lease = runtime.acquireAccountRecoveryLease({
      accountId: 'account-a',
      profileId: 'profile-a',
      affairId: 'affair-a',
      attemptId: 'attempt-a',
      executionGeneration: 2,
      launchOperationId: 'launch-b',
    })
    const task = runtime.startTask({
      tabId: 'browser-a',
      goal: 'resume publish',
      correlation: {
        workspaceKey: '/workspace-a',
        conversationId: 'conversation-a',
        agentRunId: 'run-b',
        agentSessionRef: null,
        profileId: 'profile-a',
      },
    })

    runtime.transferAccountRecoveryLeaseToTask(lease.id, task.id, {
      affairId: 'affair-a',
      affairAttemptId: 'attempt-a',
      affairExecutionGeneration: 2,
      affairLaunchOperationId: 'launch-b',
    })

    expect(runtime.getTask(task.id)?.correlation?.accountId).toBe('account-a')
    expect(runtime.releaseAccountRecoveryLease(lease.id)).toBe(false)
    expect(() =>
      runtime.startTask({
        tabId: 'browser-b',
        goal: 'race after handoff',
        correlation: {
          workspaceKey: '/workspace-a',
          conversationId: 'conversation-b',
          agentRunId: 'run-c',
          agentSessionRef: null,
          profileId: 'profile-a',
          accountId: 'account-a',
        },
      }),
    ).toThrow('另一个 Agent 任务')

    runtime.finishTask(task.id)
    expect(() =>
      runtime.startTask({
        tabId: 'browser-b',
        goal: 'after terminal release',
        correlation: {
          workspaceKey: '/workspace-a',
          conversationId: 'conversation-b',
          agentRunId: 'run-c',
          agentSessionRef: null,
          profileId: 'profile-a',
          accountId: 'account-a',
        },
      }),
    ).not.toThrow()
  })

  it('atomically transfers a held candidate lease to the immediate next generation', () => {
    const { runtime } = createRuntime()
    const lease = runtime.acquireAccountRecoveryLease({
      accountId: 'account-a',
      profileId: 'profile-a',
      affairId: 'affair-a',
      attemptId: 'attempt-a',
      executionGeneration: 4,
      launchOperationId: 'launch-current',
    })
    const task = runtime.startTask({
      tabId: 'browser-a',
      goal: 'continue image research',
      correlation: {
        workspaceKey: '/workspace-a',
        conversationId: 'conversation-a',
        agentRunId: 'run-next',
        agentSessionRef: null,
        profileId: 'profile-a',
      },
    })

    expect(() =>
      runtime.transferAccountRecoveryLeaseToTask(lease.id, task.id, {
        affairId: 'affair-a',
        affairAttemptId: 'attempt-a',
        affairExecutionGeneration: 5,
        affairLaunchOperationId: 'decision-operation',
      }),
    ).not.toThrow()
    expect(runtime.getTask(task.id)?.correlation).toMatchObject({
      accountId: 'account-a',
      affairAttemptId: 'attempt-a',
      affairExecutionGeneration: 5,
      affairLaunchOperationId: 'decision-operation',
    })
  })

  it('rejects stale or mismatched recovery lease handoff without releasing the live owner', () => {
    const { runtime } = createRuntime()
    const stale = runtime.acquireAccountRecoveryLease({
      accountId: 'account-a',
      profileId: 'profile-a',
      affairId: 'affair-a',
      attemptId: 'attempt-a',
      executionGeneration: 1,
      launchOperationId: 'launch-a',
    })
    runtime.releaseAccountRecoveryLease(stale.id)
    const current = runtime.acquireAccountRecoveryLease({
      accountId: 'account-a',
      profileId: 'profile-a',
      affairId: 'affair-a',
      attemptId: 'attempt-a',
      executionGeneration: 2,
      launchOperationId: 'launch-b',
    })
    const task = runtime.startTask({
      tabId: 'browser-a',
      goal: 'resume publish',
      correlation: {
        workspaceKey: '/workspace-a',
        conversationId: 'conversation-a',
        agentRunId: 'run-b',
        agentSessionRef: null,
        profileId: 'profile-a',
      },
    })

    expect(() => runtime.transferAccountRecoveryLeaseToTask(stale.id, task.id, {})).toThrow(
      '恢复租约已失效',
    )
    expect(() =>
      runtime.transferAccountRecoveryLeaseToTask(current.id, task.id, {
        affairId: 'affair-a',
        affairAttemptId: 'attempt-a',
        affairExecutionGeneration: 1,
        affairLaunchOperationId: 'launch-b',
      }),
    ).toThrow('事务代次不匹配')
    expect(runtime.releaseAccountRecoveryLease(stale.id)).toBe(false)
    expect(runtime.releaseAccountRecoveryLease(current.id)).toBe(true)
  })

  it('replaces a paused BrowserTask only when resuming the same affair Attempt', () => {
    const { runtime } = createRuntime()
    const correlation = {
      workspaceKey: '/workspace-a',
      conversationId: 'conversation-a',
      agentRunId: 'run-a',
      agentSessionRef: null,
      profileId: 'profile-a',
      accountId: 'account-a',
      allowedOrigins: ['https://mp.csdn.net'],
      affairId: 'affair-a',
      affairAttemptId: 'attempt-a',
    }
    const first = runtime.startTask({ tabId: 'browser-a', goal: 'publish', correlation })
    runtime.pauseForTakeover(first.id, '需要用户处理')

    const resumed = runtime.startTask({
      tabId: 'browser-a',
      goal: 'continue publish',
      correlation: { ...correlation, conversationId: 'conversation-b', agentRunId: 'run-b' },
    })

    expect(runtime.getTask(first.id)?.status).toBe('cancelled')
    expect(resumed.status).toBe('running')
  })

  it('requires re-observation after human takeover is returned', () => {
    const { runtime } = createRuntime()
    const task = runtime.startTask({ tabId: 'browser', goal: 'fill form' })

    runtime.pauseForTakeover(task.id, '需要验证码')
    const resumed = runtime.resumeTask(task.id)
    expect(resumed.reobservationRequired).toBe(true)
    expect(resumed.takeoverReason).toBe('需要验证码')

    const reobserved = runtime.markReobserved(task.id)
    expect(reobserved.reobservationRequired).toBe(false)
    expect(reobserved.takeoverReason).toBeUndefined()
  })

  it('keeps a dispatched unknown result running until a successful observation', () => {
    const { runtime } = createRuntime()
    const task = runtime.startTask({ tabId: 'browser', goal: 'submit form' })

    const blocked = runtime.markActionResultUnknown(task.id, 'connection lost')
    expect(blocked).toMatchObject({
      status: 'running',
      reobservationRequired: true,
      actionResultUnknown: true,
    })

    const observed = runtime.markReobserved(task.id)
    expect(observed).toMatchObject({
      status: 'running',
      reobservationRequired: false,
      actionResultUnknown: false,
    })
  })

  it('finds the exact BrowserTask for an Agent run including terminal tasks', () => {
    const { runtime } = createRuntime()
    const first = runtime.startTask({
      tabId: 'browser-a',
      goal: 'first',
      correlation: {
        workspaceKey: null,
        conversationId: 'conversation-a',
        agentRunId: 'run-old',
        agentSessionRef: null,
        profileId: null,
      },
    })
    runtime.failTask(first.id, { reason: 'automation_unavailable' })
    runtime.startTask({
      tabId: 'browser-b',
      goal: 'second',
      correlation: {
        workspaceKey: null,
        conversationId: 'conversation-a',
        agentRunId: 'run-current',
        agentSessionRef: null,
        profileId: null,
      },
    })

    expect(runtime.getTaskForAgentRun('conversation-a', 'run-old')).toMatchObject({
      id: first.id,
      status: 'failed',
    })
  })

  it('adds the user-confirmed current origin when an account task is handed back', () => {
    const { runtime } = createRuntime()
    const task = runtime.startTask({
      tabId: 'browser',
      goal: 'continue on redirected provider page',
      correlation: {
        workspaceKey: '/workspace-a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentSessionRef: null,
        profileId: 'profile-a',
        accountId: 'account-a',
        allowedOrigins: ['https://accounts.example.com'],
      },
    })
    runtime.pauseForTakeover(task.id, '跨站身份确认')

    const resumed = runtime.resumeTask(task.id, 'https://console.example.net/application/1')

    expect(resumed.correlation?.allowedOrigins).toEqual([
      'https://accounts.example.com',
      'https://console.example.net',
    ])
    expect(resumed.reobservationRequired).toBe(true)
  })

  it('does not expand a structured affair origin boundary from a generic Browser resume', () => {
    const { runtime } = createRuntime()
    const task = runtime.startTask({
      tabId: 'browser',
      goal: 'publish article',
      correlation: {
        workspaceKey: '/workspace-a',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentSessionRef: null,
        profileId: 'profile-a',
        accountId: 'account-a',
        allowedOrigins: ['https://mp.csdn.net'],
        affairId: 'affair-a',
        affairAttemptId: 'attempt-a',
      },
    })
    runtime.pauseForTakeover(task.id, 'unknown page')

    const resumed = runtime.resumeTask(task.id, 'https://untrusted.example/path')

    expect(resumed.correlation?.allowedOrigins).toEqual(['https://mp.csdn.net'])
  })
})

describe('on-demand task grants', () => {
  const view = { tabId: 'page', browserViewRuntimeGeneration: 1, webContentsId: 41 }
  const correlation = {
    workspaceKey: '/local',
    conversationId: 'chat',
    agentRunId: 'run',
    agentSessionRef: 'ref',
    profileId: 'profile',
    accountId: 'account',
    ...view,
  }
  function setup() {
    const { runtime } = createRuntime()
    const task = runtime.startTask({ tabId: view.tabId, goal: 'offline', correlation })
    const controller = new AbortController()
    const owner = { ...correlation, session: controller.signal }
    return {
      runtime,
      task,
      owner,
      controller,
      acquire: () => runtime.grantAutomation(task.id, owner, view),
    }
  }
  it('pins the run, session, account and native view and rejects competing sessions', () => {
    const { runtime, task, owner, acquire } = setup()
    const first = acquire()
    expect(acquire().signal).toBe(first.signal)
    for (const invalid of [
      { agentRunId: 'stale' },
      { conversationId: 'other' },
      { workspaceKey: null },
      { session: new AbortController().signal },
    ])
      expect(() => runtime.grantAutomation(task.id, { ...owner, ...invalid }, view)).toThrow()
    for (const invalid of [
      { tabId: 'other' },
      { webContentsId: 42 },
      { browserViewRuntimeGeneration: 2 },
    ])
      expect(() => runtime.grantAutomation(task.id, owner, { ...view, ...invalid })).toThrow()
    expect(first.isCurrent()).toBe(true)
    runtime.updateCorrelation(task.id, { agentSessionRef: 'new-session' })
    expect(first.signal.aborted).toBe(true)
    expect(first.isCurrent()).toBe(false)
  })
  it('revokes before pause notifications, retains the account and makes resume a fresh grant', () => {
    const { runtime, task, acquire } = setup()
    const first = acquire()
    const observed: boolean[] = []
    runtime.onTaskChanged(() => observed.push(first.signal.aborted))
    runtime.pauseTask(task.id)
    expect(observed).toEqual([true])
    expect(acquire).toThrow()
    expect(() =>
      runtime.startTask({
        tabId: 'other',
        goal: 'test',
        correlation: { ...correlation, conversationId: 'other' },
      }),
    ).toThrow('账号')
    runtime.resumeTask(task.id)
    const second = acquire()
    expect(second.signal).not.toBe(first.signal)
    runtime.markActionResultUnknown(task.id)
    expect(second.signal.aborted).toBe(true)
    expect(runtime.getTask(task.id)?.reobservationRequired).toBe(true)
  })
  it.each(['dismissed', 'failed', 'timeout'])(
    'hands off an unexpected dialog (%s)',
    async (outcome) => {
      vi.useFakeTimers()
      try {
        const { runtime, task, acquire } = setup()
        const grant = acquire()
        const dismiss = vi.fn(async () => {
          if (outcome === 'failed') throw new Error('private dialog text')
          if (outcome === 'timeout') await new Promise<void>(() => {})
        })
        const pending = runtime.handleBackgroundDialog(
          task.id,
          grant.signal,
          grant.isCurrent,
          dismiss,
        )
        expect(dismiss).toHaveBeenCalledOnce()
        expect(grant.signal.aborted).toBe(false)
        await vi.advanceTimersByTimeAsync(5000)
        await pending
        expect(grant.signal.aborted).toBe(true)
        expect(runtime.getTask(task.id)).toMatchObject({
          status: 'paused',
          reobservationRequired: true,
          takeoverReason: expect.stringContaining(
            outcome === 'dismissed' ? '已取消' : '状态未确认',
          ),
        })
        expect(JSON.stringify(runtime.getTask(task.id))).not.toContain('private dialog text')
      } finally {
        vi.useRealTimers()
      }
    },
  )
  it.each(['cancel', 'resume', 'rebind', 'session'])(
    'ignores late dialog completion after %s',
    async (change) => {
      const { runtime, task, acquire, controller } = setup()
      const grant = acquire()
      let finish!: () => void
      const current = vi.fn(() => true)
      const pending = runtime.handleBackgroundDialog(
        task.id,
        grant.signal,
        current,
        () =>
          new Promise<void>((resolve) => {
            finish = resolve
          }),
      )
      if (change === 'cancel') runtime.cancelTask(task.id)
      if (change === 'resume') {
        runtime.pauseTask(task.id)
        runtime.resumeTask(task.id)
        acquire()
      }
      if (change === 'rebind') current.mockReturnValue(false)
      if (change === 'session') controller.abort()
      finish()
      await pending
      const stale = vi.fn()
      await runtime.handleBackgroundDialog(task.id, grant.signal, current, stale)
      expect(stale).not.toHaveBeenCalled()
      expect(runtime.getTask(task.id)?.status).toBe(change === 'cancel' ? 'cancelled' : 'running')
      expect(runtime.getTask(task.id)?.takeoverReason).toBeUndefined()
    },
  )
  it.each(['finish', 'fail', 'cancel', 'session', 'tab'] as const)('releases on %s', (reason) => {
    const { runtime, task, controller, acquire } = setup()
    const grant = acquire()
    if (reason === 'finish') runtime.finishTask(task.id)
    if (reason === 'fail') runtime.failTask(task.id, { reason: 'unknown', errorMessage: 'test' })
    if (reason === 'cancel') runtime.cancelTask(task.id)
    if (reason === 'session') controller.abort()
    if (reason === 'tab') runtime.cancelTasksForTab(view.tabId)
    expect(grant.signal.aborted).toBe(true)
    expect(grant.isCurrent()).toBe(false)
    expect(acquire).toThrow()
  })
})

describe('account recovery view ownership', () => {
  const view = { tabId: 'draft', browserViewRuntimeGeneration: 2, webContentsId: 10 }
  const owner = { conversationId: 'recover', agentRunId: 'run-2' }
  function setup(review = false) {
    const { runtime } = createRuntime()
    const lease = runtime.acquireAccountRecoveryLease({
      accountId: 'author',
      profileId: 'profile',
      affairId: 'affair',
      attemptId: 'attempt',
      executionGeneration: 2,
      launchOperationId: 'launch',
    })
    const active = vi.fn(() => true)
    const grant = runtime.grantRecoveryAutomation(
      lease,
      'project',
      view,
      active,
      review ? null : owner,
    )
    const task = runtime.startTask({
      tabId: view.tabId,
      goal: 'recover',
      correlation: {
        ...owner,
        workspaceKey: 'project',
        profileId: lease.profileId,
        agentSessionRef: null,
        webContentsId: view.webContentsId,
        browserViewRuntimeGeneration: view.browserViewRuntimeGeneration,
      },
    })
    const patch = {
      affairId: lease.affairId,
      affairAttemptId: lease.attemptId,
      affairExecutionGeneration: 2,
      affairLaunchOperationId: lease.launchOperationId,
      playwrightConnectionGeneration: 1,
      playwrightPageBindingGeneration: 1,
    }
    return { runtime, lease, grant, task, patch, active }
  }

  it.each([
    { agentRunId: 'foreign' },
    { conversationId: 'foreign' },
    { workspaceKey: 'other' },
    { agentSessionRef: 'foreign' },
    { webContentsId: 11 },
    { browserViewRuntimeGeneration: 3 },
    { affairExecutionGeneration: 3 },
    { affairLaunchOperationId: 'old' },
  ])('rejects mismatched recovery handoff %j', (invalid) => {
    const { runtime, lease, grant, task, patch } = setup()
    expect(() =>
      runtime.transferAccountRecoveryLeaseToTask(lease.id, task.id, { ...patch, ...invalid }),
    ).toThrow()
    expect(runtime.getTaskAutomationSignal(task.id)).toBeUndefined()
    expect(runtime.releaseAccountRecoveryLease(lease.id)).toBe(true)
    expect(grant.signal.aborted).toBe(true)
  })

  it('never promotes a read-only result review or a cancelled attempt', () => {
    for (const review of [true, false]) {
      const { runtime, lease, grant, task, patch, active } = setup(review)
      if (!review) active.mockReturnValue(false)
      expect(grant.isCurrent()).toBe(review)
      expect(() => runtime.transferAccountRecoveryLeaseToTask(lease.id, task.id, patch)).toThrow()
      runtime.releaseAccountRecoveryLease(lease.id)
      expect(grant.isCurrent()).toBe(false)
    }
  })

  it('keeps the grant across exact handoff and forward-only rebind, then revokes on session end', () => {
    const { runtime, lease, grant, task, patch } = setup()
    expect(() =>
      runtime.grantRecoveryAutomation(
        lease,
        'project',
        { ...view, tabId: 'other' },
        () => true,
        owner,
      ),
    ).toThrow()
    runtime.transferAccountRecoveryLeaseToTask(lease.id, task.id, patch)
    expect(runtime.releaseAccountRecoveryLease(lease.id)).toBe(false)
    expect(grant.taskId).toBe(task.id)
    const controller = new AbortController()
    const attach = (session: AbortSignal) =>
      runtime.grantAutomation(task.id, { ...owner, workspaceKey: 'project', session }, view)
    expect(attach(controller.signal).signal).toBe(grant.signal)
    expect(() => attach(new AbortController().signal)).toThrow()
    const next = { ...view, playwrightConnectionGeneration: 2, playwrightPageBindingGeneration: 2 }
    expect(() =>
      runtime.advanceAutomationBinding(task.id, new AbortController().signal, next),
    ).toThrow()
    runtime.advanceAutomationBinding(task.id, grant.signal, next)
    expect(() => runtime.advanceAutomationBinding(task.id, grant.signal, next)).toThrow()
    expect(grant.isCurrent()).toBe(true)
    controller.abort()
    expect(grant.isCurrent()).toBe(false)
    expect(runtime.getTaskAutomationSignal(task.id)).toBeUndefined()
    expect(() => runtime.acquireAccountRecoveryLease(lease)).toThrow()
    runtime.cancelTask(task.id)
    expect(runtime.acquireAccountRecoveryLease(lease).id).not.toBe(lease.id)
  })
})
