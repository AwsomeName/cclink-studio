import { dirtyExternalEditors, confirmExternalEditorsOnQuit } from '../utils/close-tab'
import { useEffect } from 'react'
import { pendingConversationSends } from '../features/agent-conversations/conversation-run-controller'
import { flushAgentConversationWorkspaceState } from '../stores/agent-store'
import { hasUnlistedTaskEdits } from '../features/scheduled-tasks/scheduled-task-draft-registry'
import { useTabStore } from '../stores/tab-store'
import type { UpdateInstallImpact } from '@shared/update'
import type { WorkspaceStatePersistenceFailureCode } from '@shared/ipc/workspace-state'
import { recordRendererDiagnosticLog } from '../features/diagnostics/renderer-diagnostic-log'
import {
  flushPendingWorkspaceStateWrites,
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

/** 主进程关闭窗口前，确保 renderer 尚未送达的最终工作空间快照已经写盘。 */
export function useWorkspaceStateFlush(): void {
  useEffect(() => {
    const flushBeforeUnload = (): void => {
      void flushRemoteFileDrafts().catch((error: unknown) => {
        recordRendererDiagnosticLog('error', [
          '[RemoteDraftPersistence] beforeunload-flush-failed',
          error,
        ])
      })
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
        try {
          await flushAgentConversationWorkspaceState()
          await flushPendingWorkbenchTabWrites()
          await flushPendingWorkbenchBrowserWrites()
          await flushMarkdownAutosaves()
          await flushRemoteFileDrafts()
          await persistEditorDrafts()
          await flushPendingWorkspaceStateWrites()
          success = true
          recordRendererDiagnosticLog('info', ['[ConversationPersistence] shutdown-flush-complete'])
        } catch (error) {
          failureCode =
            error instanceof WorkspaceStatePersistenceError ? error.code : 'workspace_flush_failed'
          recordRendererDiagnosticLog('error', [
            '[ConversationPersistence] shutdown-flush-failed',
            error,
          ])
        } finally {
          window.cclinkStudio.workspaceState.acknowledgeFlush({
            requestId,
            success,
            ...(failureCode ? { failureCode } : {}),
            personalSpaceDirty: personalSpaceDirty(),
          })
        }
      })()
    })
    return () => {
      window.removeEventListener('beforeunload', flushBeforeUnload)
      unsubscribe()
    }
  }, [])
}
