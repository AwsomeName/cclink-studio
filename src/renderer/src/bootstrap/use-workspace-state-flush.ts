import { dirtyExternalEditors, confirmExternalEditorsOnQuit } from '../utils/close-tab'
import { useEffect } from 'react'
import { flushAgentConversationWorkspaceState, useAgentStore } from '../stores/agent-store'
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
              label: tab.title.slice(0, 256) || '未保存文档',
              detail: '请先保存或自行关闭未保存的文档，再安装更新。',
            })
        }
        for (const conversation of Object.values(useAgentStore.getState().conversations)) {
          if (
            ['starting', 'running', 'cancelling'].includes(conversation.runStatus ?? '') ||
            ['connecting', 'streaming'].includes(conversation.backendState)
          ) {
            impacts.push({
              kind: 'agent',
              severity: 'blocked',
              label: 'Agent 任务尚未结束',
              detail: '请等待任务完成，或自行停止后重试。',
            })
          }
        }
        window.cclinkStudio.workspaceState.acknowledgeFlush({
          requestId,
          success: true,
          updateInstallImpacts: impacts.slice(0, 128),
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
