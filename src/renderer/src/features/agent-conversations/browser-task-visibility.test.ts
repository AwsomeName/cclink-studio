import { getBrowserDownloadActions } from '../browser/browser-download-actions'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserDownloadRecord, BrowserTaskRun } from '@shared/ipc/browser'
import {
  canDismissBrowserTask,
  dismissBrowserTask,
  downloadStatusLabel,
  getBrowserTaskCardActions,
  getDismissedBrowserTaskIds,
  hasInFlightDownload,
  hasUnsettledDownload,
  isBrowserTaskSuperseded,
  resetDismissedBrowserTasksForTests,
  selectDisplayedBrowserTaskDownloads,
  selectVisibleBrowserTask,
  shouldShowBrowserTask,
  subscribeDismissedBrowserTasks,
  type BrowserTaskConversationSnapshot,
} from './browser-task-visibility'

function makeTask(
  id: string,
  overrides: Partial<BrowserTaskRun> & {
    conversationId?: string | null
    agentRunId?: string | null
    affairId?: string
  } = {},
): BrowserTaskRun {
  const {
    conversationId = 'conv-1',
    agentRunId = 'run-1',
    affairId,
    correlation,
    ...rest
  } = overrides
  return {
    id,
    tabId: 'tab-1',
    goal: `Goal ${id}`,
    correlation:
      correlation !== undefined
        ? correlation
        : conversationId === null
          ? undefined
          : {
              workspaceKey: '/workspace',
              conversationId,
              agentRunId,
              agentSessionRef: 'session-ref',
              profileId: null,
              ...(affairId ? { affairId } : {}),
            },
    status: 'completed',
    startedAt: 1_000,
    endedAt: 1_500,
    downloadIds: [],
    ...rest,
  }
}

function makeDownload(
  id: string,
  overrides: Partial<BrowserDownloadRecord> = {},
): BrowserDownloadRecord {
  return {
    id,
    trigger: 'agent',
    retention: 'temporary',
    taskRunId: 'task-1',
    tabId: 'tab-1',
    workspaceKey: '/workspace',
    sourceUrl: `https://example.test/${id}`,
    suggestedFilename: `${id}.pdf`,
    status: 'completed',
    fileMissing: false,
    createdAt: 1_100,
    completedAt: 1_200,
    ...overrides,
  }
}

function makeConversation(
  overrides: Partial<BrowserTaskConversationSnapshot> = {},
): BrowserTaskConversationSnapshot {
  return {
    id: 'conv-1',
    activeRunId: null,
    lastRunId: 'run-1',
    lastRunStartedAt: 900,
    ...overrides,
  }
}

afterEach(() => {
  resetDismissedBrowserTasksForTests()
})

describe('browser-task-visibility', () => {
  it('切到自己的网页后仍显示当前会话的后台任务和接管原因', () => {
    const task = makeTask('agent', {
      tabId: 'background',
      status: 'paused',
      takeoverReason: '需要登录',
    })
    expect(
      selectVisibleBrowserTask({
        tasks: [task],
        activeBrowserTabId: 'personal',
        activeConversationBrowserTask: task,
        activeConversationId: 'conv-1',
        conversation: makeConversation(),
        downloadsById: {},
      }),
    ).toBe(task)
  })

  it('成功后立即隐藏，下载期间或下载失败时仍保留操作入口', () => {
    const input = {
      task: makeTask('success'),
      conversation: makeConversation(),
      activeConversationId: 'conv-1',
      downloadsById: {},
    }
    expect(shouldShowBrowserTask(input)).toBe(false)
    const stopped = makeTask('stopped', { status: 'cancelled', failureReason: 'user_interrupted' })
    expect(shouldShowBrowserTask({ ...input, task: stopped })).toBe(false)
    const interrupted = makeTask('interrupted', {
      status: 'cancelled',
      failureReason: 'tab_closed',
    })
    expect(shouldShowBrowserTask({ ...input, task: interrupted })).toBe(true)
    const task = makeTask('download', { downloadIds: ['d'] })
    for (const status of ['downloading', 'failed', 'completed'] as const) {
      expect(
        shouldShowBrowserTask({
          ...input,
          task,
          downloadsById: { d: makeDownload('d', { status }) },
        }),
      ).toBe(status !== 'completed')
    }
  })
  describe('手动关闭与模块级瞬时状态（目标 1）', () => {
    it('终态且无未结下载的任务允许关闭，点击关闭后跨会话/重挂载不再复活，新任务正常显示', () => {
      const listener = vi.fn()
      const unsubscribe = subscribeDismissedBrowserTasks(listener)
      const finished = makeTask('task-1', { status: 'failed' })
      const failed = makeTask('task-failed', { status: 'failed' })
      const cancelled = makeTask('task-cancelled', { status: 'cancelled' })
      const conversation = makeConversation()

      expect(canDismissBrowserTask(finished, {})).toBe(true)
      expect(canDismissBrowserTask(failed, {})).toBe(true)
      expect(canDismissBrowserTask(cancelled, {})).toBe(true)
      expect(
        shouldShowBrowserTask({
          task: finished,
          conversation,
          activeConversationId: 'conv-1',
          downloadsById: {},
        }),
      ).toBe(true)

      const beforeSnapshot = getDismissedBrowserTaskIds()
      dismissBrowserTask('task-1')
      dismissBrowserTask('task-1') // 幂等：重复关闭不重复通知
      expect(listener).toHaveBeenCalledTimes(1)
      expect(getDismissedBrowserTaskIds()).not.toBe(beforeSnapshot)
      expect(getDismissedBrowserTaskIds().has('task-1')).toBe(true)

      // 切到其他会话再切回、收起/展开或 side/center 切换后再次求值，均保持隐藏
      expect(
        selectVisibleBrowserTask({
          tasks: [finished],
          activeBrowserTabId: null,
          activeConversationBrowserTask: finished,
          activeConversationId: 'conv-1',
          conversation,
          downloadsById: {},
        }),
      ).toBeNull()
      expect(
        selectVisibleBrowserTask({
          tasks: [finished],
          activeBrowserTabId: 'tab-1',
          activeConversationBrowserTask: finished,
          activeConversationId: 'conv-1',
          conversation,
          downloadsById: {},
        }),
      ).toBeNull()

      // 同一会话后续产生的新任务（新 task.id）正常显示
      const nextTask = makeTask('task-2', {
        status: 'failed',
        agentRunId: 'run-2',
        startedAt: 2_100,
        endedAt: 2_500,
      })
      const nextConversation = makeConversation({
        activeRunId: null,
        lastRunId: 'run-2',
        lastRunStartedAt: 2_000,
      })
      expect(
        selectVisibleBrowserTask({
          tasks: [finished, nextTask],
          activeBrowserTabId: null,
          activeConversationBrowserTask: nextTask,
          activeConversationId: 'conv-1',
          conversation: nextConversation,
          downloadsById: {},
        }),
      ).toBe(nextTask)

      unsubscribe()
    })
  })

  describe('下一轮消息自动收起且结束后不弹回（目标 2）', () => {
    it('同一会话发出下一轮消息时自动隐藏终态旧卡片，且下一轮结束后（activeRunId 变 null）不弹回', () => {
      const task = makeTask('task-1', {
        status: 'failed',
        agentRunId: 'run-1',
        startedAt: 1_000,
        endedAt: 1_400,
      })

      // 当前轮次结束时仍显示
      const sameRunEnded = makeConversation({
        activeRunId: null,
        lastRunId: 'run-1',
        lastRunStartedAt: 900,
      })
      expect(isBrowserTaskSuperseded(task, sameRunEnded)).toBe(false)
      expect(
        shouldShowBrowserTask({
          task,
          conversation: sameRunEnded,
          activeConversationId: 'conv-1',
          downloadsById: {},
        }),
      ).toBe(true)

      // 下一轮运行中自动隐藏
      const nextRunActive = makeConversation({
        activeRunId: 'run-2',
        lastRunId: 'run-2',
        lastRunStartedAt: 2_000,
      })
      expect(isBrowserTaskSuperseded(task, nextRunActive)).toBe(true)
      expect(
        shouldShowBrowserTask({
          task,
          conversation: nextRunActive,
          activeConversationId: 'conv-1',
          downloadsById: {},
        }),
      ).toBe(false)

      // 下一轮结束后 activeRunId 变 null，lastRunId 保持 run-2，卡片不弹回
      const nextRunEnded = makeConversation({
        activeRunId: null,
        lastRunId: 'run-2',
        lastRunStartedAt: 2_000,
      })
      expect(isBrowserTaskSuperseded(task, nextRunEnded)).toBe(true)
      expect(
        shouldShowBrowserTask({
          task,
          conversation: nextRunEnded,
          activeConversationId: 'conv-1',
          downloadsById: {},
        }),
      ).toBe(false)

      // 后续若执行手动 /compact（compact- 前缀覆盖 lastRunId），已收起卡片同样不弹回
      const afterCompaction = makeConversation({
        activeRunId: null,
        lastRunId: 'compact-3000-abc',
        lastRunStartedAt: 3_000,
      })
      expect(isBrowserTaskSuperseded(task, afterCompaction)).toBe(true)
    })

    it('correlation.agentRunId 缺失时回退按 lastRunStartedAt > (endedAt ?? startedAt) 判定且不跨会话生效', () => {
      const legacyTask = makeTask('task-legacy', {
        status: 'failed',
        agentRunId: null,
        startedAt: 1_000,
        endedAt: 1_500,
      })

      expect(
        isBrowserTaskSuperseded(
          legacyTask,
          makeConversation({ activeRunId: null, lastRunId: 'run-1', lastRunStartedAt: 1_500 }),
        ),
      ).toBe(false)
      expect(
        isBrowserTaskSuperseded(
          legacyTask,
          makeConversation({ activeRunId: null, lastRunId: 'run-2', lastRunStartedAt: 1_501 }),
        ),
      ).toBe(true)
      expect(
        isBrowserTaskSuperseded(
          legacyTask,
          makeConversation({ id: 'conv-other', activeRunId: 'run-2', lastRunStartedAt: 2_000 }),
        ),
      ).toBe(false)
    })
  })

  describe('running / paused 与 paused + affairId 保护（目标 3）', () => {
    it('running 与 paused 任务不可关闭、不被下一轮自动收起', () => {
      const running = makeTask('task-running', { status: 'running', agentRunId: 'run-1' })
      const paused = makeTask('task-paused', { status: 'paused', agentRunId: 'run-1' })
      const nextConversation = makeConversation({
        activeRunId: 'run-2',
        lastRunId: 'run-2',
        lastRunStartedAt: 2_000,
      })
      dismissBrowserTask('task-running')
      dismissBrowserTask('task-paused')

      for (const task of [running, paused]) {
        expect(canDismissBrowserTask(task, {})).toBe(false)
        expect(isBrowserTaskSuperseded(task, nextConversation)).toBe(false)
        expect(
          shouldShowBrowserTask({
            task,
            conversation: nextConversation,
            activeConversationId: 'conv-1',
            downloadsById: {},
          }),
        ).toBe(true)
      }
    })

    it('paused && affairId 时隐藏「继续」按钮，普通 paused 保留「继续」', () => {
      const running = makeTask('task-running', { status: 'running' })
      const normalPaused = makeTask('task-paused', { status: 'paused' })
      const affairPaused = makeTask('task-affair-paused', {
        status: 'paused',
        affairId: 'affair-1',
      })
      const completed = makeTask('task-completed', { status: 'completed' })

      expect(getBrowserTaskCardActions(running).map((action) => action.id)).toEqual([
        'pause',
        'cancel',
      ])
      expect(getBrowserTaskCardActions(normalPaused).map((action) => action.id)).toEqual([
        'resume',
        'cancel',
      ])
      expect(getBrowserTaskCardActions(affairPaused).map((action) => action.id)).toEqual(['cancel'])
      expect(getBrowserTaskCardActions(completed)).toEqual([])
    })
  })

  describe('未结下载保护与超过 3 条下载的全量扫描（目标 4）', () => {
    it('已完成的临时下载不阻止关闭与自动收起，但展示行仍优先保留它', () => {
      const downloadsById: Record<string, BrowserDownloadRecord> = {
        d1: makeDownload('d1', { status: 'completed', retention: 'temporary', fileMissing: false }),
        d2: makeDownload('d2', { status: 'completed', retention: 'kept', fileMissing: false }),
        d3: makeDownload('d3', { status: 'failed', retention: 'temporary', fileMissing: false }),
        d4: makeDownload('d4', {
          status: 'cancelled',
          retention: 'discarded',
          fileMissing: false,
        }),
      }
      const task = makeTask('task-downloads', {
        status: 'completed',
        agentRunId: 'run-1',
        downloadIds: ['d1', 'd2', 'd3', 'd4'],
      })
      const nextConversation = makeConversation({
        activeRunId: null,
        lastRunId: 'run-2',
        lastRunStartedAt: 2_000,
      })

      expect(hasUnsettledDownload(task, downloadsById)).toBe(true)
      expect(hasInFlightDownload(task, downloadsById)).toBe(false)
      expect(canDismissBrowserTask(task, downloadsById)).toBe(true)
      expect(
        shouldShowBrowserTask({
          task,
          conversation: nextConversation,
          activeConversationId: 'conv-1',
          downloadsById,
        }),
      ).toBe(false)
      expect(
        selectDisplayedBrowserTaskDownloads(task, downloadsById, 3).map((item) => item.id),
      ).toEqual(['d1', 'd3', 'd4'])

      // 第 1 个临时文件若已保留或文件已在磁盘丢失，则不再视为未结下载
      const settledDownloads = {
        ...downloadsById,
        d1: makeDownload('d1', { status: 'completed', retention: 'temporary', fileMissing: true }),
      }
      expect(hasUnsettledDownload(task, settledDownloads)).toBe(false)
      expect(canDismissBrowserTask(task, settledDownloads)).toBe(true)
      expect(
        shouldShowBrowserTask({
          task,
          conversation: nextConversation,
          activeConversationId: 'conv-1',
          downloadsById: settledDownloads,
        }),
      ).toBe(false)
    })

    it.each(['downloading', 'pending'] as const)(
      '%s 状态的下载视为未结下载，禁止关闭与自动收起',
      (status) => {
        const downloadsById = {
          d1: makeDownload('d1', { status, retention: 'kept' }),
        }
        const task = makeTask('task-in-flight', {
          status: 'completed',
          agentRunId: 'run-1',
          downloadIds: ['d1'],
        })
        const nextConversation = makeConversation({
          activeRunId: 'run-2',
          lastRunId: 'run-2',
          lastRunStartedAt: 2_000,
        })

        expect(hasInFlightDownload(task, downloadsById)).toBe(true)
        expect(canDismissBrowserTask(task, downloadsById)).toBe(false)
        expect(
          shouldShowBrowserTask({
            task,
            conversation: nextConversation,
            activeConversationId: 'conv-1',
            downloadsById,
          }),
        ).toBe(true)
      },
    )
  })

  describe('激活 Browser Tab 时的跨会话可见性（目标 5）', () => {
    it('其他会话的任务（终态与 running/paused）都不在当前会话显示，当前会话在同 Tab 的任务不被遮挡', () => {
      const otherFinished = makeTask('other-finished', {
        tabId: 'tab-shared',
        conversationId: 'conv-other',
        status: 'completed',
        startedAt: 2_000,
      })
      const currentConversation = makeConversation({ id: 'conv-current' })

      expect(
        selectVisibleBrowserTask({
          tasks: [otherFinished],
          activeBrowserTabId: 'tab-shared',
          activeConversationBrowserTask: null,
          activeConversationId: 'conv-current',
          conversation: currentConversation,
          downloadsById: {},
        }),
      ).toBeNull()

      for (const activeStatus of ['running', 'paused'] as const) {
        const otherActive = makeTask(`other-${activeStatus}`, {
          tabId: 'tab-shared',
          conversationId: 'conv-other',
          status: activeStatus,
          startedAt: 3_000,
        })
        expect(
          selectVisibleBrowserTask({
            tasks: [otherFinished, otherActive],
            activeBrowserTabId: 'tab-shared',
            activeConversationBrowserTask: null,
            activeConversationId: 'conv-current',
            conversation: currentConversation,
            downloadsById: {},
          }),
        ).toBeNull()
        expect(
          selectVisibleBrowserTask({
            tasks: [otherFinished, otherActive],
            activeBrowserTabId: null,
            activeConversationBrowserTask: otherActive,
            activeConversationId: 'conv-current',
            conversation: currentConversation,
            downloadsById: {},
          }),
        ).toBeNull()
        const ownFinished = makeTask(`own-${activeStatus}`, {
          tabId: 'tab-shared',
          conversationId: 'conv-current',
          status: 'failed',
          startedAt: 1_500,
        })
        expect(
          selectVisibleBrowserTask({
            tasks: [otherFinished, otherActive, ownFinished],
            activeBrowserTabId: 'tab-shared',
            activeConversationBrowserTask: ownFinished,
            activeConversationId: 'conv-current',
            conversation: makeConversation({ id: 'conv-current', lastRunId: 'run-1' }),
            downloadsById: {},
          }),
        ).toBe(ownFinished)
      }

      // 无 correlation.conversationId 的历史/手动终态任务仍可在该 Browser Tab 下显示并手动关闭
      const manualFinished = makeTask('manual-finished', {
        tabId: 'tab-shared',
        conversationId: null,
        status: 'completed',
        startedAt: 4_000,
      })
      expect(
        selectVisibleBrowserTask({
          tasks: [manualFinished],
          activeBrowserTabId: 'tab-shared',
          activeConversationBrowserTask: null,
          activeConversationId: 'conv-current',
          conversation: currentConversation,
          downloadsById: {},
        }),
      ).toBe(manualFinished)
    })
  })

  describe('下载状态文案与允许动作矩阵（目标 6）', () => {
    it('按真实状态与保留策略输出准确状态标签，不再把失败/已取消误判为已丢失或已保留', () => {
      expect(
        downloadStatusLabel(
          makeDownload('discarded', {
            status: 'cancelled',
            retention: 'discarded',
            fileMissing: true,
          }),
        ),
      ).toBe('已丢弃')
      expect(
        downloadStatusLabel(makeDownload('failed-user', { status: 'failed', retention: 'kept' })),
      ).toBe('失败')
      expect(
        downloadStatusLabel(
          makeDownload('cancelled-user', { status: 'cancelled', retention: 'kept' }),
        ),
      ).toBe('已取消')
      expect(
        downloadStatusLabel(makeDownload('pending', { status: 'pending', retention: 'kept' })),
      ).toBe('等待中')
      expect(
        downloadStatusLabel(
          makeDownload('downloading-user', { status: 'downloading', retention: 'kept' }),
        ),
      ).toBe('下载中')
      expect(
        downloadStatusLabel(
          makeDownload('missing', {
            status: 'completed',
            retention: 'temporary',
            fileMissing: true,
          }),
        ),
      ).toBe('文件已丢失')
      expect(
        downloadStatusLabel(
          makeDownload('kept', { status: 'completed', retention: 'kept', fileMissing: false }),
        ),
      ).toBe('已保留')
      expect(
        downloadStatusLabel(
          makeDownload('temp', { status: 'completed', retention: 'temporary', fileMissing: false }),
        ),
      ).toBe('临时')
    })

    it('严格按下载状态、fileMissing 与 cancellable 返回动作按钮矩阵', () => {
      expect(
        getBrowserDownloadActions(
          makeDownload('temp-ok', {
            status: 'completed',
            retention: 'temporary',
            fileMissing: false,
          }),
        ),
      ).toEqual([
        { id: 'open', label: '打开' },
        { id: 'reveal', label: '定位' },
        { id: 'keep', label: '保留' },
        { id: 'save-as', label: '另存为' },
        { id: 'discard', label: '丢弃', tone: 'danger' },
      ])

      expect(
        getBrowserDownloadActions(
          makeDownload('kept-ok', {
            status: 'completed',
            retention: 'kept',
            fileMissing: false,
          }),
        ),
      ).toEqual([
        { id: 'open', label: '打开' },
        { id: 'reveal', label: '定位' },
        { id: 'save-as', label: '另存为' },
      ])

      // completed + fileMissing（含 temporary 与 kept）不给按钮，避免改写事实
      expect(
        getBrowserDownloadActions(
          makeDownload('temp-missing', {
            status: 'completed',
            retention: 'temporary',
            fileMissing: true,
          }),
        ),
      ).toEqual([])
      expect(
        getBrowserDownloadActions(
          makeDownload('kept-missing', {
            status: 'completed',
            retention: 'kept',
            fileMissing: true,
          }),
        ),
      ).toEqual([])

      // failed / cancelled / pending / discarded 无按钮
      for (const sample of [
        makeDownload('failed', { status: 'failed', retention: 'temporary' }),
        makeDownload('cancelled', { status: 'cancelled', retention: 'temporary' }),
        makeDownload('pending', { status: 'pending', retention: 'temporary' }),
        makeDownload('discarded', { status: 'completed', retention: 'discarded' }),
      ]) {
        expect(getBrowserDownloadActions(sample)).toEqual([])
      }

      // downloading 仅在 cancellable 为 true 时给「取消」按钮
      expect(
        getBrowserDownloadActions(
          makeDownload('dl-cancellable', { status: 'downloading', cancellable: true }),
        ),
      ).toEqual([{ id: 'cancel', label: '取消' }])
      expect(
        getBrowserDownloadActions(
          makeDownload('dl-not-cancellable', { status: 'downloading', cancellable: false }),
        ),
      ).toEqual([])
    })
  })
})

it('restores the last 200 dismissals on reload and starts empty in a new window session', async () => {
  const memory = new Map<string, string>()
  vi.stubGlobal('window', {
    sessionStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value),
      removeItem: (key: string) => memory.delete(key),
    },
  })
  try {
    for (let i = 0; i < 201; i++) dismissBrowserTask(String(i))
    vi.resetModules()
    const reloaded = await import('./browser-task-visibility')
    expect(reloaded.getDismissedBrowserTaskIds().size).toBe(200)
    const input = {
      task: makeTask('200', { downloadIds: ['previously-settled'] }),
      conversation: makeConversation(),
      activeConversationId: 'conv-1',
    }
    expect(reloaded.shouldShowBrowserTask({ ...input, downloadsById: {} })).toBe(false)
    expect(
      reloaded.shouldShowBrowserTask({
        ...input,
        downloadsById: {
          'previously-settled': makeDownload('previously-settled', { status: 'downloading' }),
        },
      }),
    ).toBe(true)
    expect(
      reloaded.shouldShowBrowserTask({
        ...input,
        downloadsById: { 'previously-settled': makeDownload('previously-settled') },
      }),
    ).toBe(false)
    expect(reloaded.getDismissedBrowserTaskIds().has('200')).toBe(true)
    expect(reloaded.getDismissedBrowserTaskIds().has('0')).toBe(false)
    memory.clear()
    vi.resetModules()
    expect((await import('./browser-task-visibility')).getDismissedBrowserTaskIds().size).toBe(0)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps a superseded task visible until each unknown download has been reconciled', () => {
  const task = makeTask('old', { downloadIds: ['cleared', 'late'] })
  const input = {
    task,
    conversation: makeConversation({ lastRunId: 'next', lastRunStartedAt: 2000 }),
    activeConversationId: 'conv-1',
  }
  expect(canDismissBrowserTask(task, { cleared: null })).toBe(false)
  expect(shouldShowBrowserTask({ ...input, downloadsById: { cleared: null } })).toBe(true)
  expect(
    canDismissBrowserTask(task, {
      cleared: null,
      late: makeDownload('late', { status: 'downloading' }),
    }),
  ).toBe(false)
  const settled = { cleared: null, late: makeDownload('late') }
  expect(canDismissBrowserTask(task, settled)).toBe(true)
  expect(shouldShowBrowserTask({ ...input, downloadsById: settled })).toBe(false)
})
