import { trackConversationEntry } from '../../agent-conversations/conversation-entry'
import { sessionPinCommand } from './session-pin-command'
import { clearSessionMarks, prepareMarkArchive } from '../../agent-conversations/session-pins'
import { sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import type { Command } from '../../../stores/command-store'
import { useCclinkStore } from '../../../stores/cclink-store'
import { useToastStore } from '../../../components/common/Toast'
import { remoteSessionBadge } from '../../cclink-remote/remote-session-rows'
import { remoteAgentComposerKey } from '../../cclink-remote/remote-message-queue-state'
import { closeSessionTabs, offerArchiveUndo } from './session-archive'
import { revealAgentChatAndFocus } from '../../agent-conversations/project-conversations'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../../stores/workspace-store'
import { sameWorkspaceIdentity, workspaceRefKey } from '@shared/workspace-ref'
import { openRemoteConversationInWorkbench } from '../../agent-conversations/conversation-workbench'
import type { CommandContext } from '../context-target'
import { inDock, sessionMenu } from './session-menu'

function remoteThreadTarget(context?: CommandContext) {
  return context?.target?.kind === 'remote-thread' ? context.target : null
}

function currentRemoteThread(context?: CommandContext) {
  const target = remoteThreadTarget(context)
  if (!target) return null
  return (
    useCclinkStore
      .getState()
      .sessions.find(
        (session) =>
          session.id === target.sessionId && sessionMatchesRemoteWorkspace(session, target.ref),
      ) ?? null
  )
}

function currentRemoteWorkspace(context?: CommandContext) {
  const target = remoteThreadTarget(context)
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (
    !target ||
    ref.kind !== 'remote' ||
    ref.transport !== 'cclink' ||
    workspaceRefKey(ref) !== target.workspaceKey
  )
    return null
  if (!sameWorkspaceIdentity(ref, target.ref)) return null
  return ref
}

function available(context?: CommandContext) {
  const session = currentRemoteThread(context)
  const ref = currentRemoteWorkspace(context)
  const busy = ref && session && remoteSessionBadge(useCclinkStore.getState(), ref, session)
  return {
    enabled: Boolean(ref && session && !busy),
    reason: busy ? '请先结束本轮任务' : '远程会话已不存在或项目已切换',
  }
}

/** Called only after an explicit delete confirmation, including from the right list. */
export async function deleteConfirmedRemoteThread(context: CommandContext) {
  const ref = currentRemoteWorkspace(context)
  const target = remoteThreadTarget(context)
  if (!ref || !target || !available(context).enabled) throw new Error('会话状态已变化，请重新确认')
  const workspace = captureActiveWorkspaceTarget()
  const deleted = await useCclinkStore.getState().deleteSession(ref, target.sessionId)
  if (!deleted) throw new Error(useCclinkStore.getState().error || '远程会话删除失败')
  clearSessionMarks(workspace, target.sessionId)
  closeSessionTabs(target)
}

export function createRemoteThreadContextCommands(): Command[] {
  return [
    sessionPinCommand('remote-thread', (ctx) => {
      const session = currentRemoteThread(ctx)
      return currentRemoteWorkspace(ctx) && session?.status !== 'archived' ? session : null
    }),
    {
      id: 'remoteAgent.openConversation',
      label: '打开会话',
      contextOnly: true,
      category: '远程会话',
      visible: (context) => Boolean(currentRemoteThread(context)),
      contextLabel: (context) =>
        currentRemoteThread(context)?.status === 'archived'
          ? inDock(context)
            ? '恢复会话'
            : '恢复并打开会话'
          : '打开会话',
      action: async (context) => {
        const session = currentRemoteThread(context)
        if (!session) throw new Error('远程会话已不存在')
        if (!currentRemoteWorkspace(context)) throw new Error('工作空间已切换')
        const workspaceTarget = captureActiveWorkspaceTarget()
        const selection = useCclinkStore.getState().selectedSessionId
        if (session.status === 'archived') {
          const restored = await useCclinkStore.getState().setSessionArchived(session.id, false)
          if (!restored) throw new Error(useCclinkStore.getState().error || '远程会话恢复失败')
          const current = useCclinkStore.getState().selectedSessionId
          if (
            !isWorkspaceTargetCurrent(workspaceTarget) ||
            !currentRemoteThread(context) ||
            (current !== session.id && current !== selection)
          )
            return
        }
        useCclinkStore.getState().selectSession(session.id)
        const selected = useCclinkStore.getState().selectedSessionId
        await trackConversationEntry(
          workspaceRefKey(workspaceTarget.ref),
          session.id,
          useCclinkStore.getState().loadMessages(session.id),
        )
        if (
          isWorkspaceTargetCurrent(workspaceTarget) &&
          selected === useCclinkStore.getState().selectedSessionId &&
          currentRemoteThread(context)
        )
          revealAgentChatAndFocus({
            shouldFocus: () =>
              isWorkspaceTargetCurrent(workspaceTarget) &&
              useCclinkStore.getState().selectedSessionId === session.id,
          })
      },
    },
    {
      id: 'remoteAgent.openConversationInWorkbench',
      label: '在中间 Tab 打开',
      contextLabel: (ctx) => (inDock(ctx) ? '在中间标签页打开' : '在中间 Tab 打开'),
      contextOnly: true,
      category: '远程会话',
      visible: (context) => {
        const session = currentRemoteThread(context)
        return Boolean(session && session.status !== 'archived')
      },
      action: (context) => {
        const target = remoteThreadTarget(context)
        const ref = currentRemoteWorkspace(context)
        if (!target || !ref || !openRemoteConversationInWorkbench(target.sessionId, ref)) {
          throw new Error('远程会话已不存在或工作空间已切换')
        }
      },
    },
    {
      id: 'remoteAgent.archiveConversation',
      label: '关闭会话',
      contextLabel: (ctx) => (inDock(ctx) ? '归档会话' : '关闭会话'),
      contextOnly: true,
      category: '远程会话',
      risk: 'destructive',
      visible: (context) => {
        const session = currentRemoteThread(context)
        return Boolean(session && session.status !== 'archived')
      },
      enabled: available,
      action: async (context) => {
        const ref = currentRemoteWorkspace(context)
        const session = currentRemoteThread(context)
        const target = remoteThreadTarget(context)
        if (
          !target ||
          !ref ||
          !session ||
          session.status === 'archived' ||
          !available(context).enabled
        )
          throw new Error('会话已变化，请重新操作')
        const workspace = captureActiveWorkspaceTarget()
        const store = useCclinkStore.getState()
        const selected = store.selectedSessionId === session.id
        const finishMarkArchive = prepareMarkArchive(workspace, session)
        if (!(await store.setSessionArchived(session.id, true)))
          throw new Error(useCclinkStore.getState().error || '归档失败')
        const restoreMarks = finishMarkArchive()
        const reopen = closeSessionTabs(target)
        if (!inDock(context)) return
        const fallback = useCclinkStore.getState().selectedSessionId
        const archived = currentRemoteThread(context)
        if (archived?.status !== 'archived') return
        offerArchiveUndo(
          workspace,
          async () => {
            const latest = currentRemoteThread(context)
            if (
              latest?.status !== 'archived' ||
              latest.updatedAt !== archived.updatedAt ||
              useCclinkStore.getState().session.user?.id !== store.session.user?.id
            )
              throw new Error('归档记录已变化')
            if (!(await store.setSessionArchived(session.id, false)))
              throw new Error(useCclinkStore.getState().error || '恢复失败')
            if (
              selected &&
              isWorkspaceTargetCurrent(workspace) &&
              useCclinkStore.getState().selectedSessionId === fallback
            )
              store.selectSession(session.id)
          },
          reopen && (() => reopen(() => openRemoteConversationInWorkbench(session.id, ref))),
          restoreMarks,
        )
      },
    },
    {
      id: 'remoteAgent.stopConversation',
      label: '停止运行',
      contextOnly: true,
      category: '远程会话',
      risk: 'destructive',
      visible: (context) => currentRemoteThread(context)?.status === 'active',
      enabled: (context) => {
        const ref = currentRemoteWorkspace(context)
        const target = remoteThreadTarget(context)
        return (
          !!ref &&
          !!target &&
          !useCclinkStore.getState().remoteControls[remoteAgentComposerKey(ref, target.sessionId)]
            ?.submitting
        )
      },
      action: async (context) => {
        const ref = currentRemoteWorkspace(context)
        const session = currentRemoteThread(context)
        if (!ref || session?.status !== 'active') throw new Error('远程任务已变化')
        if (!(await useCclinkStore.getState().stopAgentRun(ref, session.id)))
          throw new Error(useCclinkStore.getState().error || '停止失败')
        useToastStore.getState().show('远端已接受停止请求，等待任务结束', 'success')
      },
    },
    {
      id: 'remoteAgent.deleteConversation',
      label: '删除远程会话',
      contextOnly: true,
      category: '远程会话',
      risk: 'destructive',
      visible: (context) => Boolean(currentRemoteThread(context)),
      enabled: available,
      action: async (context) => {
        const session = currentRemoteThread(context)
        if (!context || !session || !available(context).enabled) throw new Error('会话已变化')
        const workspace = captureActiveWorkspaceTarget()
        const { response } = await window.cclinkStudio.dialog.showMessageBox({
          type: 'warning',
          title: '删除远程会话',
          message: '删除“' + session.name + '”？',
          detail: '远端会话及本地历史将移除，关联终端会关闭，无法撤销。',
          buttons: ['取消', '确认删除'],
          defaultId: 0,
          cancelId: 0,
        })
        if (response !== 1) return
        if (
          !isWorkspaceTargetCurrent(workspace) ||
          currentRemoteThread(context)?.updatedAt !== session.updatedAt
        )
          throw new Error('会话已变化，请重新确认')
        await deleteConfirmedRemoteThread(context)
      },
    },
  ]
}

export const remoteThreadMenuContributions = sessionMenu('remote-thread')
