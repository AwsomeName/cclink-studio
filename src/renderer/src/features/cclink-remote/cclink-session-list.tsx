import type { CclinkRemoteSession } from '@shared/cclink'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useCclinkStore, useCommandStore } from '../../stores'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { writeRemoteConversationDragData } from '../agent-conversations/conversation-workbench'
import { sessionRowActions } from '../agent-conversations/local-session-sidebar'
import { ProjectSessionList } from '../agent-conversations/project-session-list'
import { deleteConfirmedRemoteThread } from '../context-actions/domains/remote-thread-context-actions'
import { remoteThreadTargetFor, useRemoteSessionRows } from './remote-session-rows'

/** Row menu and drag of a CCLink session, in the dock and the right-hand list. */
export const cclinkSessionRowActions = (ref: RemoteWorkspaceRef, session: CclinkRemoteSession) =>
  sessionRowActions(
    remoteThreadTargetFor(ref, session.id),
    session.status === 'archived'
      ? undefined
      : (event) => writeRemoteConversationDragData(event.dataTransfer, session.id, ref),
  )

/** The right-hand「项目会话列表」of a CCLink workspace. */
export function CclinkSessionsList({
  workspaceRef,
  onOpened,
}: {
  workspaceRef: RemoteWorkspaceRef
  /** Called after a conversation opened, so a list shown in place can return to the chat. */
  onOpened?: () => void
}): React.ReactElement {
  const { rows, error, loading } = useRemoteSessionRows(workspaceRef)
  return (
    <ProjectSessionList
      workspaceRef={workspaceRef}
      searchHint="搜索项目会话标题、状态或设备"
      rows={rows.map((row) => ({
        ...row,
        actions: cclinkSessionRowActions(workspaceRef, row.session),
      }))}
      loading={loading}
      error={error}
      describe={({ row: { session, stopping } }) => {
        const context = {
          source: 'toolbar' as const,
          target: remoteThreadTargetFor(workspaceRef, session.id),
        }
        const run = async (command: string, failed: string): Promise<void> => {
          const result = await useCommandStore.getState().executeCommand(command, context)
          if (!result.ok) throw new Error(result.message || failed)
        }
        const count = `${session.messageCount} 条消息`
        return {
          preview: count,
          meta: count,
          removal: {
            label: '删除远程会话',
            question: `删除「${session.name}」？`,
            consequence: '远端会话及本地历史将移除，关联终端会关闭，无法撤销。',
            confirm: '确认删除',
            done: '远程会话已删除',
            retryable: true,
          },
          stopping,
          // Only a run the remote reports can be stopped; the badge also covers one still being
          // handed over.
          onStop:
            session.status === 'active'
              ? () => run('remoteAgent.stopConversation', '停止失败')
              : undefined,
          onOpen: async () => {
            const workspace = captureActiveWorkspaceTarget()
            await run('remoteAgent.openConversation', '打开会话失败')
            if (
              isWorkspaceTargetCurrent(workspace) &&
              useCclinkStore.getState().selectedSessionId === session.id
            )
              onOpened?.()
          },
          onArchive: () => run('remoteAgent.archiveConversation', '归档失败'),
          onRestore: async () => {
            if (!(await useCclinkStore.getState().setSessionArchived(session.id, false)))
              throw new Error(useCclinkStore.getState().error || '恢复失败')
          },
          onDelete: () => deleteConfirmedRemoteThread(context),
        }
      }}
    />
  )
}
