import { app, BrowserWindow } from 'electron'
import { ordinaryAgentChat } from '../../shared/agent-handoff'
import { flushFailureText } from '../../shared/ipc/workspace-state'
import type { UpdateInstallImpact } from '../../shared/update'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import { inspectTerminalActivities, type ListProcesses } from '../terminal/terminal-activity'
import { workspaceRefLabel } from '../../shared/workspace-ref'
import {
  UpdateQuitCancelled,
  UpdateInstallFlushError,
  type UpdateInstallLifecycle,
} from './update-installer'

const PATIENT_FLUSH_TIMEOUT_MS = 30_000

export function createUpdateInstallLifecycle(
  runtime: CclinkStudioRuntimeState,
): UpdateInstallLifecycle {
  return {
    inspect: async () => {
      const acknowledgement = await runtime.rendererWorkspaceStateFlush?.requestInstallReadiness()
      if (!acknowledgement?.success || !acknowledgement.updateInstallImpacts)
        throw new Error('Renderer readiness unavailable')
      const main = await inspectMainUpdateImpacts(runtime)
      const renderer = acknowledgement.updateInstallImpacts.filter((impact) => {
        // Never treat a renderer-supplied impact as authority to terminate anything.
        if (impact.run || impact.terminal) throw new Error('Invalid renderer impact')
        const send = impact.pendingSend
        return !(
          impact.kind === 'agent' &&
          send &&
          main.some(
            ({ run }) => run?.conversationId === send.conversationId && run.runId === send.runId,
          )
        )
      })
      return [...renderer, ...main]
    },
    acquire: async () => {
      const agent = runtime.agentBridge
      if (agent && !(await agent.beginConfigurationChange())) throw new Error('Agent became active')
      const resumeScheduler = runtime.scheduledTaskService?.pauseForUpdate()
      if (runtime.scheduledTaskService && !resumeScheduler) {
        agent?.endConfigurationChange()
        throw new Error('Scheduled task became active')
      }
      const coordinator = runtime.rendererWorkspaceStateFlush
      const resume = () => {
        agent?.endConfigurationChange()
        resumeScheduler?.()
      }
      try {
        if (!coordinator || !(await coordinator.prepareUpdateQuit()))
          throw new UpdateQuitCancelled()
      } catch (error) {
        resume()
        throw error
      }
      return () => {
        coordinator.cancelUpdateQuit()
        resume()
      }
    },
    flush: async (options) => {
      const coordinator = runtime.rendererWorkspaceStateFlush
      const rendererOutcome = await coordinator?.requestFlush(
        false,
        options?.patient ? PATIENT_FLUSH_TIMEOUT_MS : undefined,
      )
      if (rendererOutcome !== 'flushed') {
        const detail =
          rendererOutcome === 'timeout'
            ? '保存还没在限定时间内完成，不代表有内容没保存。请等工作台空闲后重试。'
            : coordinator?.failureDetail
        console.error('[UpdateService] 安装前保存失败:', rendererOutcome, detail)
        throw new UpdateInstallFlushError(
          rendererOutcome === 'agent_conversations_too_large'
            ? 'agent_conversations_too_large'
            : 'workspace_flush_failed',
          detail,
        )
      }
      let step = ''
      try {
        // Installation is fail-closed; normal shutdown's best-effort wrappers are deliberately not used here.
        step = '工作现场'
        await runtime.workspaceStateService?.flush()
        step = 'Agent 运行记录'
        await runtime.agentRuntimeStateStore?.flush()
        step = '定时任务'
        await runtime.scheduledTaskService?.flush()
        step = '媒体项目'
        await runtime.mediaProjectService?.flush()
        step = '媒体素材'
        await runtime.mediaAssetService?.flush()
        step = '视频生成记录'
        await runtime.videoGenerationService?.flush()
        step = '媒体渲染记录'
        await runtime.mediaRenderService?.flush()
        step = '文章发布进度'
        await runtime.webAffairService?.flush()
        step = '网页资源'
        await runtime.webResourceService?.flush()
      } catch (error) {
        console.error('[UpdateService] 安装前保存失败:', step, error)
        const reason = flushFailureText(error instanceof Error ? error.message : '').slice(0, 200)
        throw new UpdateInstallFlushError(
          'workspace_flush_failed',
          `没存上的是：${step}。原因：${reason || '未知错误'}。`,
        )
      }
    },
    quit: () => {
      const coordinator = runtime.rendererWorkspaceStateFlush
      if (!coordinator) throw new UpdateQuitCancelled()
      coordinator.commitUpdateQuit()
      // Installing an update should not wait on My Space's network round.
      runtime.skipPersonalSpaceExitSync = true
      app.quit()
    },
  }
}

export async function inspectMainUpdateImpacts(
  runtime: CclinkStudioRuntimeState,
  listProcesses?: ListProcesses,
): Promise<UpdateInstallImpact[]> {
  const impacts: UpdateInstallImpact[] = []
  const block = (kind: UpdateInstallImpact['kind'], label: string, detail: string): void => {
    impacts.push({ kind, severity: 'blocked', label, detail })
  }
  if (BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed()).length > 1)
    block('editor', '还有独立工作台或辅助窗口', '请先保存并关闭其他窗口，避免遗失工作现场。')
  const terminals = await inspectTerminalImpacts(runtime, listProcesses)
  const scheduled = runtime.scheduledTaskService?.getRuntimeStatus()
  const drained = await runtime.agentBridge?.drainPromptSuggestion?.()
  if (drained === false) block('agent', '正在取消下一句建议', '请等待预测释放后重试安装。')
  const runs = runtime.agentRuntimeStateStore?.activeRuns() ?? []
  for (const run of runs) {
    const { conversationId, runId, startedAt, workspaceKey, status } = run
    if (status !== 'running' && status !== 'cancelling') continue
    const source = conversationId.startsWith('scheduled-task:')
      ? 'scheduled'
      : runtime.botSupervisor?.isBotManagedSession(conversationId)
        ? 'bot'
        : ordinaryAgentChat(conversationId)
          ? 'chat'
          : 'other'
    const eligible =
      source === 'chat' ||
      (source === 'scheduled' &&
        scheduled?.runningRunId === runId &&
        conversationId === 'scheduled-task:' + runId &&
        !!workspaceKey)
    const canStop = eligible && !!runtime.agentBridge?.canAbortRun(conversationId, runId)
    const kind = source === 'scheduled' ? '定时任务' : source === 'bot' ? 'Bot' : 'Agent'
    const project = run.workspaceKey
      ? workspaceRefLabel({ kind: 'local', path: run.workspaceKey })
      : '未归档'
    const started = new Date(run.startedAt).toLocaleTimeString('zh-CN', { hour12: false })
    const state =
      run.status === 'cancelling'
        ? canStop
          ? '上次停止未确认，可以重新尝试。'
          : '正在停止，请稍后重试。'
        : '正在运行，请等任务结束或在对应项目中停止。'
    impacts.push({
      kind: 'agent',
      severity: 'blocked',
      label: (kind + ' · ' + project).slice(0, 256),
      detail: started + ' 开始，' + state,
      run: { conversationId, runId, workspaceKey, startedAt, status, source, canStop },
    })
  }
  if (!runs.length && runtime.agentBridge?.hasActiveWork())
    block('agent', 'Agent 正在切换或收尾', '请稍后重试安装。')
  if (runtime.cclinkRemoteService?.hasActiveWork())
    block('agent', '远程任务或上传尚未结束', '请等待远程操作结束后再安装。')
  impacts.push(...terminals)
  if (
    runtime.browserTaskRuntime
      ?.listTasks()
      .some((task) => !['completed', 'failed', 'cancelled'].includes(task.status))
  )
    block('browser', '浏览器任务尚未结束', '请先完成或取消浏览器任务。')
  if (
    runtime.browserDownloadStore
      ?.listDownloads()
      .some((download) => ['pending', 'downloading'].includes(download.status))
  )
    block('browser', '浏览器正在下载文件', '请等待下载完成，或自行取消。')
  if (
    scheduled?.queuedCount ||
    (scheduled?.runningRunId &&
      !runs.some((run) => run.conversationId === 'scheduled-task:' + scheduled.runningRunId))
  )
    block('long_task', '定时任务正在执行或排队', '请等任务结束后重试。')
  if (
    runtime.mediaProjectService?.hasActiveWork() ||
    runtime.mediaRenderService?.hasActiveWork() ||
    runtime.videoGenerationService?.hasActiveWork() ||
    runtime.imageGenerationService?.hasActiveWork()
  )
    block('long_task', '生成或渲染任务尚未结束', '请等待任务完成后再安装。')
  return impacts
}

/** Idle shells end with the app, as on any quit; only terminals with work in them block. */
async function inspectTerminalImpacts(
  runtime: CclinkStudioRuntimeState,
  listProcesses?: ListProcesses,
): Promise<UpdateInstallImpact[]> {
  const sessions = runtime.terminalSessionRegistry?.list() ?? []
  if (sessions.length === 0) return []
  const activities = await inspectTerminalActivities(sessions, listProcesses)
  return sessions.flatMap((session): UpdateInstallImpact[] => {
    const activity = activities.get(session.sessionId)
    if (!activity || activity.state === 'idle') return []
    const command = activity.command ? `：${activity.command}` : ''
    const what =
      activity.state === 'busy'
        ? `正在运行${command}`
        : activity.state === 'awaiting-confirmation'
          ? `有命令等你确认${command}`
          : session.runtime.location === 'remote'
            ? '远程终端，无法判断里面是否有命令在跑'
            : '无法判断里面是否有命令在跑'
    const where = session.runtime.cwd ? `${session.runtime.cwd.slice(0, 1_000)}\n` : ''
    return [
      {
        kind: 'terminal',
        severity: 'blocked',
        label: `终端 · ${workspaceRefLabel(session.runtime.workspaceRef)}`.slice(0, 256),
        detail: `${where}${what}`,
        terminal: {
          sessionId: session.sessionId,
          canEnd: activity.state !== 'awaiting-confirmation' && session.processId !== undefined,
        },
      },
    ]
  })
}
