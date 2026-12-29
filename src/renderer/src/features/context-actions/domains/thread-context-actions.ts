import { sessionIndependenceCommands } from './session-independence-command'
import { sessionPinCommand } from './session-pin-command'
import { prepareMarkArchive } from '../../agent-conversations/session-pins'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../../stores/workspace-store'
import { closeSessionTabs, offerArchiveUndo } from './session-archive'
import { conversationWorkspaceKey } from '../../agent-conversations/conversation-workspace-state'
import { isOwnerConversationId } from '@shared/legacy-owner'
import type { Command } from '../../../stores/command-store'
import { useAgentStore, type AgentConversationState } from '../../../stores/agent-store'
import { useToastStore } from '../../../components/common/Toast'
import type { CommandContext, ContextTarget } from '../context-target'
import { inDock, sessionMenu } from './session-menu'
import { copyTextToClipboard } from '../../../utils/clipboard'
import { createConversationRunController } from '../../agent-conversations/conversation-run-controller'
import {
  revealAgentChatAndFocus,
  selectedProjectConversation,
} from '../../agent-conversations/project-conversations'
import { buildAgentConversationContextDiagnosticMarkdown } from '../../diagnostics/conversation-context-diagnostics'
import { openConversationInWorkbench } from '../../agent-conversations/conversation-workbench'

import { conversationBusyStatus } from '../../agent-conversations/conversation-state'

import {
  currentLocalSession,
  openProjectConversation,
} from '../../agent-conversations/local-session-sidebar'

export function canStopThread(
  target: ContextTarget | undefined,
  current: Pick<AgentConversationState, 'activeRunId' | 'loading'> | undefined,
) {
  return Boolean(
    target?.kind === 'thread' &&
    target.activeRunId &&
    current?.activeRunId === target.activeRunId &&
    current.loading,
  )
}

async function archiveThread(context?: CommandContext) {
  const item = currentThread(context)
  const target = context?.target
  if (target?.kind !== 'thread' || !item || item.archivedAt) throw new Error('会话已不存在或已归档')
  const { id, updatedAt } = item
  const workspace = captureActiveWorkspaceTarget()
  const selected = useAgentStore.getState().activeConversationId === id
  const finishMarkArchive = prepareMarkArchive(workspace, item)
  await useAgentStore.getState().archiveConversation(id)
  const archivedAt = useAgentStore.getState().conversations[id]?.archivedAt
  if (!archivedAt) return
  const restoreMarks = finishMarkArchive()
  const reopen = closeSessionTabs(target)
  if (!inDock(context)) return
  const fallback = useAgentStore.getState().activeConversationId
  offerArchiveUndo(
    workspace,
    () =>
      useAgentStore.getState().restoreArchivedConversation(id, {
        archivedAt,
        updatedAt,
        activate: selected && useAgentStore.getState().activeConversationId === fallback,
      }),
    reopen && (() => reopen(() => openConversationInWorkbench(id))),
    restoreMarks,
  )
}

function threadId(context?: CommandContext): string | null {
  return context?.target?.kind === 'thread' ? context.target.conversationId : null
}

function currentThread(context?: CommandContext) {
  const id = threadId(context)
  const current = id ? useAgentStore.getState().conversations[id] : undefined
  if (
    current &&
    context?.target?.kind === 'thread' &&
    context.target.workspaceKey !== conversationWorkspaceKey(current)
  )
    return undefined
  return current
}

function canOpenProjectThread(context?: CommandContext): boolean {
  const thread = currentThread(context)
  return !!thread && !thread.archivedAt && !isOwnerConversationId(thread.id)
}

export function createThreadContextCommands(): Command[] {
  return [
    ...sessionIndependenceCommands('thread', (ctx) => {
      const chat = canOpenProjectThread(ctx) && currentThread(ctx)
      const session = chat && currentLocalSession(chat)
      return session && chat ? { session, hubSource: chat.hubSource } : null
    }),
    sessionPinCommand('thread', (ctx) => {
      return canOpenProjectThread(ctx) ? currentThread(ctx) : null
    }),
    {
      id: 'agent.openConversation',
      label: '打开会话',
      contextOnly: true,
      category: '会话',
      visible: canOpenProjectThread,
      action: (context) => {
        const id = threadId(context)
        const thread = currentThread(context)
        if (!id || !thread || !canOpenProjectThread(context))
          throw new Error('请选择已打开的项目临时会话')
        if (inDock(context))
          return openProjectConversation(thread, (shouldFocus) =>
            revealAgentChatAndFocus({ shouldFocus }),
          )
        const target = captureActiveWorkspaceTarget()
        useAgentStore.getState().switchConversation(id)
        revealAgentChatAndFocus({
          shouldFocus: () =>
            isWorkspaceTargetCurrent(target) &&
            selectedProjectConversation(
              useAgentStore.getState(),
              target.ref,
              thread.hubSource ?? undefined,
            )?.id === id,
        })
      },
    },
    {
      id: 'agent.renameConversation',
      label: '重命名',
      contextOnly: true,
      category: '会话',
      risk: 'local-write',
      enabled: (context) => Boolean(currentThread(context)),
      action: (context) => {
        const id = threadId(context)
        const title = context?.inputValue?.trim()
        if (!id || !title || !currentThread(context)) throw new Error('会话已不存在或名称为空')
        useAgentStore.getState().renameConversation(id, title)
      },
    },
    {
      id: 'agent.openConversationInWorkbench',
      label: '在中间 Tab 打开',
      contextLabel: (context) => (inDock(context) ? '在中间标签页打开' : '在中间 Tab 打开'),
      contextOnly: true,
      category: '会话',
      visible: canOpenProjectThread,
      action: (context) => {
        const id = threadId(context)
        if (!id || !openConversationInWorkbench(id)) throw new Error('会话已不存在或已关闭')
      },
    },
    {
      id: 'agent.stopConversationRun',
      label: '停止当前任务',
      contextLabel: (context) => (inDock(context) ? '停止运行' : '停止当前任务'),
      contextOnly: true,
      category: '会话',
      risk: 'destructive',
      visible: (context) => Boolean(currentThread(context)?.activeRunId),
      enabled: (context) => {
        return {
          enabled: canStopThread(context.target, currentThread(context)),
          reason: '该会话的运行任务已经变化或结束',
        }
      },
      action: async (context) => {
        const target = context?.target?.kind === 'thread' ? context.target : null
        const current = currentThread(context)
        if (!target || !canStopThread(target, current)) {
          throw new Error('会话运行任务已切换')
        }
        const result = await createConversationRunController({
          conversationId: target.conversationId,
        }).abort()
        if (result.status === 'failed') throw new Error(result.error)
        if (result.status !== 'accepted' || result.runId !== target.activeRunId) {
          throw new Error('当前任务未被停止')
        }
      },
    },
    {
      id: 'agent.copyConversationDiagnostics',
      label: '复制会话诊断',
      contextLabel: (context) => (inDock(context) ? '复制诊断信息' : '复制会话诊断'),
      contextOnly: true,
      category: '会话',
      action: async (context) => {
        const conversation = currentThread(context)
        if (!conversation) throw new Error('会话已不存在')
        await copyTextToClipboard(buildAgentConversationContextDiagnosticMarkdown(conversation))
        useToastStore.getState().show('会话诊断已复制', 'success')
      },
    },
    {
      id: 'agent.archiveConversation',
      label: '关闭会话',
      contextLabel: (context) => (inDock(context) ? '归档会话' : '关闭会话'),
      contextOnly: true,
      category: '会话',
      visible: (context) => Boolean(currentThread(context) && !currentThread(context)?.archivedAt),
      enabled: (context) => {
        const conversation = currentThread(context)
        const busy =
          conversation &&
          conversationBusyStatus(conversation, useAgentStore.getState().pendingConfirmations)
        return {
          enabled: Boolean(conversation && !busy),
          reason: busy
            ? inDock(context)
              ? busy === '待确认'
                ? '待确认'
                : '需先停止'
              : '会话' + busy + '，请先结束本轮任务'
            : undefined,
        }
      },
      action: archiveThread,
    },
    {
      id: 'agent.restoreConversation',
      label: '恢复到项目会话',
      contextLabel: (context) => (inDock(context) ? '恢复会话' : '恢复到项目会话'),
      contextOnly: true,
      category: '会话',
      visible: (context) => Boolean(currentThread(context)?.archivedAt),
      action: async (context) => {
        const id = threadId(context)
        const thread = currentThread(context)
        if (!id || !thread) throw new Error('会话已不存在')
        if (inDock(context)) {
          return openProjectConversation(thread, (shouldFocus) =>
            revealAgentChatAndFocus({ shouldFocus }),
          )
        }
        await useAgentStore.getState().restoreArchivedConversation(id)
      },
    },
  ]
}

export const threadMenuContributions = sessionMenu(
  'thread',
  (context) => currentThread(context)?.title ?? '',
)
