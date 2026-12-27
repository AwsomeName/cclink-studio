import { app, BrowserWindow } from 'electron'
import { ordinaryAgentChat } from '../../shared/agent-handoff'
import { isOwnerConversationId } from '../../shared/owner/profile'
import type { UpdateInstallImpact } from '../../shared/update'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import { inspectTerminalActivities, type ListProcesses } from '../terminal/terminal-activity'
import { workspaceRefLabel } from '../../shared/workspace-ref'
import { UpdateInstallFlushError, type UpdateInstallLifecycle } from './update-installer'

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
      return () => {
        agent?.endConfigurationChange()
        resumeScheduler?.()
      }
    },
    flush: async () => {
      const rendererOutcome = await runtime.rendererWorkspaceStateFlush?.requestFlush()
      if (rendererOutcome !== 'flushed') {
        throw new UpdateInstallFlushError(
          rendererOutcome === 'agent_conversations_too_large'
            ? 'agent_conversations_too_large'
            : 'workspace_flush_failed',
        )
      }
      try {
        // Installation is fail-closed; normal shutdown's best-effort wrappers are deliberately not used here.
        await runtime.workspaceStateService?.flush()
        await runtime.agentRuntimeStateStore?.flush()
        await runtime.scheduledTaskService?.flush()
        await runtime.mediaProjectService?.flush()
        await runtime.mediaAssetService?.flush()
        await runtime.videoGenerationService?.flush()
        await runtime.mediaRenderService?.flush()
        await runtime.webAffairService?.flush()
        await runtime.webResourceService?.flush()
      } catch {
        throw new UpdateInstallFlushError('workspace_flush_failed')
      }
    },
    quit: () => {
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
      : isOwnerConversationId(conversationId)
        ? 'bot'
        : ordinaryAgentChat(conversationId)
          ? 'chat'
          : 'other'
    const eligible =
      source === 'chat' ||
      conversationId.startsWith('owner-desk-') ||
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
