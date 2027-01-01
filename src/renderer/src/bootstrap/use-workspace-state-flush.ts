import { installRemoteConversationPersistence } from './remote-conversation-persistence'
import { flushRemoteConversationDrafts } from '../features/agent-conversations/remote-draft-flush'
import { stopArchiveDeletion } from '../features/agent-conversations/delete-archived-sessions'
import { dirtyExternalEditors, confirmExternalEditorsOnQuit } from '../utils/close-tab'
import { useEffect } from 'react'
import { pendingConversationSends } from '../features/agent-conversations/conversation-run-controller'
import {
  flushAgentConversationWorkspaceState,
  useAgentStore,
  useConversationSaveStatusStore,
} from '../stores/agent-store'
import { hasUnlistedTaskEdits } from '../features/scheduled-tasks/scheduled-task-draft-registry'
import { useTabStore } from '../stores/tab-store'
import type { UpdateInstallImpact } from '@shared/update'
import {
  flushFailureText,
  type WorkspaceStatePersistenceFailureCode,
} from '@shared/ipc/workspace-state'
import { recordRendererDiagnosticLog } from '../features/diagnostics/renderer-diagnostic-log'
import {
  flushPendingWorkspaceStateWrites,
  useWorkspacePersistenceStore,
  WorkspaceStatePersistenceError,
} from '../utils/workspace-state'
import { flushRemoteFileDrafts } from '../utils/remote-file-draft-registry'
import { flushPendingWorkbenchTabWrites } from '../utils/workbench-tab-model'
import { flushPendingWorkbenchBrowserWrites } from '../utils/workbench-browser-state'
import { persistEditorDrafts } from '../stores/editor-store'
import { flushMarkdownAutosaves } from '../features/markdown/markdown-autosave'
import { useFixedSpacesStore } from '../features/workspace-open/fixed-spaces-store'

/** An unsaved tab holds a file inside My Space; quitting then leaves the upload for later. */
function personalSpaceDirty(): boolean {
  const root = useFixedSpacesStore.getState().spaces?.personal?.workspacePath
  if (!root) return false
  return useTabStore
    .getState()
    .tabs.some((tab) => tab.dirty && !!tab.filePath && tab.filePath.startsWith(root + '/'))
}

export function inspectRendererUpdateImpacts(): UpdateInstallImpact[] {
  const impacts: UpdateInstallImpact[] = []
  const { tabs } = useTabStore.getState()
  if (hasUnlistedTaskEdits(tabs)) {
    impacts.push({
      kind: 'editor',
      severity: 'blocked',
      label: '定时任务有未保存的修改',
      detail: '请返回对应项目保存或自行关闭任务草稿，再安装更新。',
    })
  }
  for (const tab of tabs) {
    if (tab.dirty)
      impacts.push({
        kind: 'editor',
        severity: 'blocked',
        editorTabId: tab.id,
        label: tab.title.slice(0, 256) || '未保存文档',
        detail: '请先保存或自行关闭未保存的文档，再安装更新。',
      })
  }
  // Restored conversations can still say "running" long after their runtime has exited.
  // Main checks live runs across all workspaces. Only pending sends originate here.
  for (const { conversationId, runId } of pendingConversationSends()) {
    impacts.push({
      kind: 'agent',
      severity: 'blocked',
      ...(runId ? { pendingSend: { conversationId, runId } } : {}),
      label: 'Agent 消息正在发送',
      detail: '请等消息发送完成后再试。',
    })
  }
  if (impacts.length > 128)
    return [
      {
        kind: 'long_task',
        severity: 'blocked',
        label: '待处理事项过多',
        detail: '请先保存文档或等待任务结束后重试。',
      },
    ]
  return impacts
}

type FlushStep =
  | '会话'
  | '标签页'
  | '网页标签'
  | 'Markdown 文档'
  | '远程会话草稿和队列'
  | '远程文件草稿'
  | '文档草稿'

function projectLabel(workspaceKey: string | null): string {
  if (!workspaceKey) return '未归属项目'
  if (!workspaceKey.startsWith('/')) return '远程项目'
  return `项目「${workspaceKey.split('/').filter(Boolean).at(-1) ?? workspaceKey}」`
}

/** Names what was not saved. The failing project may not be open, so no banner shows it. */
export function describeFlushFailure(step: FlushStep, error: unknown): string {
  const places: string[] = []
  if (step === '会话') {
    const { conversations } = useAgentStore.getState()
    for (const [key, status] of Object.entries(useConversationSaveStatusStore.getState().buckets)) {
      const workspaceKey = (JSON.parse(key) as [string | null, string | null])[1]
      const titles = status.failedConversationIds.map(
        (id) => `《${(conversations[id]?.title.trim() || '新会话').slice(0, 40)}》`,
      )
      if (titles.length)
        places.push(
          `${projectLabel(workspaceKey)}的会话${titles.slice(0, 2).join('、')}` +
            (titles.length > 2 ? `等 ${titles.length} 个` : ''),
        )
    }
  } else if (step === '文档草稿') {
    for (const [key, section] of Object.entries(useWorkspacePersistenceStore.getState().sections)) {
      const [, workspaceKey, name] = JSON.parse(key) as [string | null, string | null, string]
      if (name === 'editorDrafts' && section.error)
        places.push(`${projectLabel(workspaceKey)}的文档草稿`)
    }
  }
  const next =
    step === '会话' && places.length ? '请打开该项目，在会话面板点“重试保存”后再试。' : ''
  const what =
    places.slice(0, 3).join('；') + (places.length > 3 ? `等 ${places.length} 处` : '') || step
  const reason = flushFailureText(error instanceof Error ? error.message : '').slice(0, 200)
  return `没存上的是：${what}。原因：${reason || '未知错误'}。${next}`
}

/** 主进程关闭窗口前，确保 renderer 尚未送达的最终工作空间快照已经写盘。 */
export function useWorkspaceStateFlush(): void {
  useEffect(() => {
    const disposeDrafts = installRemoteConversationPersistence()
    const flushBeforeUnload = (): void => {
      void Promise.all([flushRemoteFileDrafts(), flushRemoteConversationDrafts()]).catch(
        (error: unknown) => {
          recordRendererDiagnosticLog('error', [
            '[RemoteDraftPersistence] beforeunload-flush-failed',
            error,
          ])
        },
      )
    }
    window.addEventListener('beforeunload', flushBeforeUnload)
    const unsubscribe = window.cclinkStudio.workspaceState.onFlushRequest((requestId) => {
      if (requestId.startsWith('update-inspect:')) {
        window.cclinkStudio.workspaceState.acknowledgeFlush({
          requestId,
          success: true,
          updateInstallImpacts: inspectRendererUpdateImpacts(),
        })
        return
      }
      stopArchiveDeletion()
      void (async () => {
        if (requestId.startsWith('quit:')) {
          const tabs = dirtyExternalEditors()
          if (tabs.length) {
            const decision = (closeDecision: 'asking' | 'continue' | 'cancelled') =>
              window.cclinkStudio.workspaceState.acknowledgeFlush({
                requestId,
                success: false,
                closeDecision,
              })
            decision('asking')
            if (!(await confirmExternalEditorsOnQuit(tabs).catch(() => false)))
              return decision('cancelled')
            decision('continue')
          }
        }
        let success = false
        let failureCode: WorkspaceStatePersistenceFailureCode | undefined
        let failureDetail: string | undefined
        let step: FlushStep = '会话'
        try {
          await flushAgentConversationWorkspaceState()
          step = '标签页'
          await flushPendingWorkbenchTabWrites()
          step = '网页标签'
          await flushPendingWorkbenchBrowserWrites()
          step = 'Markdown 文档'
          await flushMarkdownAutosaves()
          step = '远程文件草稿'
          await flushRemoteFileDrafts()
          step = '文档草稿'
          await persistEditorDrafts()
          await flushPendingWorkspaceStateWrites()
          step = '远程会话草稿和队列'
          await flushRemoteConversationDrafts()
          success = true
          recordRendererDiagnosticLog('info', ['[ConversationPersistence] shutdown-flush-complete'])
        } catch (error) {
          failureCode =
            error instanceof WorkspaceStatePersistenceError ? error.code : 'workspace_flush_failed'
          failureDetail = describeFlushFailure(step, error)
          recordRendererDiagnosticLog('error', [
            '[ConversationPersistence] shutdown-flush-failed',
            step,
            error,
          ])
        } finally {
          window.cclinkStudio.workspaceState.acknowledgeFlush({
            requestId,
            success,
            ...(failureCode ? { failureCode } : {}),
            ...(failureDetail ? { failureDetail } : {}),
            personalSpaceDirty: personalSpaceDirty(),
          })
        }
      })()
    })
    return () => {
      window.removeEventListener('beforeunload', flushBeforeUnload)
      unsubscribe()
      disposeDrafts?.()
    }
  }, [])
}
