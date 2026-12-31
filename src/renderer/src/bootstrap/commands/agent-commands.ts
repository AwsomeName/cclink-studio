import { flushSync } from 'react-dom'
import { composerHandleOf } from '../../features/agent-composer/composer-handle'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { macShortcut } from '@shared/keybindings'
import {
  codexHostSteerReason,
  steerCodexHost,
} from '../../features/codexhost-workspace/codexhost-steer'
import type { Command } from '../../stores/command-store'
import { useAgentStore } from '../../stores/agent-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { revealSettingsAgent } from '../../stores/app-page-store'
import { useUIStore } from '../../stores/ui-store'
import { useCodexHostSessionStore } from '../../features/codexhost-workspace/codexhost-session-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import {
  activeProjectSource,
  revealAgentChatAndFocus,
  revealChatLayout,
  startProjectConversation,
  selectedProjectConversation,
} from '../../features/agent-conversations/project-conversations'
import {
  findAgentComposer,
  focusAgentComposer,
  scheduleAgentComposerFocus,
} from '../../features/markdown/markdown-navigation'
import { workspaceRefKey, workspaceRefLabel } from '@shared/workspace-ref'
import {
  AGENT_FOLLOW_UP,
  followUpUnavailableReason,
} from '../../features/agent-conversations/follow-up-actions'
import {
  createConversationRunController,
  isConversationSendPending,
} from '../../features/agent-conversations/conversation-run-controller'
import { createConversationTerminalCommands } from '../../features/terminal/conversation-terminal-command'
import { conversationBusyStatus } from '../../features/agent-conversations/conversation-state'
import { conversationWorkspaceKey } from '../../features/agent-conversations/conversation-workspace-state'
import { isWorkspaceStateRestoring } from '../../utils/workspace-state'

function commandConversation() {
  const state = useAgentStore.getState()
  const { ref } = captureActiveWorkspaceTarget()
  const source = activeProjectSource(ref)
  return selectedProjectConversation(state, ref, source)
}

/** The toolbar button owns availability and the import path; the shortcut only presses it. */
function captureTabButton(): HTMLButtonElement | null {
  const composer =
    document.activeElement?.closest('[data-agent-landmark="composer"]') ??
    findAgentComposer()?.element.closest('[data-agent-landmark="composer"]')
  return composer?.querySelector('[data-agent-action="captureActiveTab"]') ?? null
}

function focusedRuntimeButton() {
  const editor = composerHandleOf(document.activeElement)
  if (!editor?.isFocused() || editor.disabled || editor.isComposing) return
  return editor.element
    .closest('[data-agent-landmark="composer"]')
    ?.querySelector<HTMLButtonElement>('[data-agent-action="runtime"]')
}

function selectRuntimeSlot(position: number) {
  const button = focusedRuntimeButton()
  const menuId = button?.getAttribute('aria-controls')
  if (!button || !menuId || button.disabled) return
  // Resolve the focused composer's own portal in this event, before the session can change.
  // The menu owns the order, unavailable rows, approvals and in-flight handoffs.
  flushSync(() => button.click())
  const menu = document.getElementById(menuId)
  const options = menu?.querySelectorAll<HTMLButtonElement>('button[data-runtime-option]')
  if (!options?.length) return // Fixed runtimes show their reason in the menu.
  const option = options[position - 1]
  // A retained remote choice can still need confirmation after a permission change.
  if (!option || (option.ariaCurrent === 'true' && !option.dataset.runtimeNeedsConfirmation)) {
    button.click()
    if (!option) throw new Error(`当前会话没有第 ${position} 个算力位`)
    return
  }
  if (!option.disabled) option.click()
}

function resetUnavailableReason(): string | undefined {
  const { ref } = captureActiveWorkspaceTarget()
  if (ref.kind === 'remote') return '远程会话暂不支持重置'
  const state = useAgentStore.getState()
  const chat = commandConversation()
  if (
    !chat ||
    isWorkspaceStateRestoring() ||
    chat.runtime.location !== 'local' ||
    conversationWorkspaceKey(chat) !== workspaceRefKey(ref)
  )
    return '请先打开当前工作空间的本地会话'
  if (chat.archivedAt) return '请先恢复已归档会话'
  if (
    conversationBusyStatus(chat, state.pendingConfirmations) ||
    isConversationSendPending(chat.id)
  )
    return '请先结束本轮任务'
}

export function createAgentCommands(): Command[] {
  return [
    ...createConversationTerminalCommands(),
    ...[1, 2, 3, 4].map(
      (position): Command => ({
        id: `agent.runtimeSlot${position}`,
        ...macShortcut('agent', { code: `Digit${position}`, modifiers: ['primary'] }),
        label: `切换到第 ${position} 个算力位`,
        category: 'Agent',
        contextOnly: true,
        enabled: () => Boolean(focusedRuntimeButton()),
        action: () => selectRuntimeSlot(position),
      }),
    ),
    ...Object.entries(AGENT_FOLLOW_UP).map(
      ([action, definition]): Command => ({
        id: definition.id,
        label: definition.label,
        category: 'Agent',
        contextOnly: true,
        ...(action === 'supplement'
          ? {
              shortcutPolicy: {
                scope: 'agent' as const,
                inputPolicy: 'allow' as const,
                defaultBindings: [{ code: 'Enter', modifiers: ['primary' as const] }],
              },
            }
          : {}),
        enabled: (context) => {
          if (context.target?.kind === 'codexhost-thread') {
            const reason = codexHostSteerReason(
              context.target,
              action as keyof typeof AGENT_FOLLOW_UP,
            )
            return { enabled: !reason, reason: reason ?? undefined }
          }
          const target = context.target?.kind === 'thread' ? context.target : null
          const conversation = target
            ? useAgentStore.getState().conversations[target.conversationId]
            : undefined
          const reason =
            !target ||
            !conversation ||
            target.activeRunId !== conversation.activeRunId ||
            target.workspaceKey !== workspaceRefKey(captureActiveWorkspaceTarget().ref) ||
            (conversation.runtime.workspaceRef &&
              target.workspaceKey !== conversationWorkspaceKey(conversation))
              ? '原任务已结束或切换'
              : followUpUnavailableReason(conversation, action as keyof typeof AGENT_FOLLOW_UP)
          return { enabled: !reason, reason: reason ?? undefined }
        },
        action: async (context) => {
          if (context?.target?.kind === 'codexhost-thread')
            return steerCodexHost(context.target, action as keyof typeof AGENT_FOLLOW_UP)
          const target = context?.target?.kind === 'thread' ? context.target : null
          const conversation = target
            ? useAgentStore.getState().conversations[target.conversationId]
            : undefined
          if (!target || !conversation || target.activeRunId !== conversation.activeRunId)
            throw new Error('原任务已结束或切换')
          const reason = followUpUnavailableReason(
            conversation,
            action as keyof typeof AGENT_FOLLOW_UP,
          )
          if (reason) throw new Error(reason)
          const controller = createConversationRunController({ conversationId: conversation.id })
          const result =
            action === 'supplement' && !conversation.supplementViaRestart
              ? await controller.supplement(conversation.input, target.reference)
              : await controller.stopAndSend(conversation.input, target.reference)
          if (result.status === 'failed') throw new Error(result.error)
          if (result.status === 'ignored') throw new Error('目标任务或输入已变化，请重新检查')
        },
      }),
    ),
    {
      id: 'agent.showConversations',
      ...macShortcut('global'),
      label: '打开项目会话列表',
      category: 'Agent',
      action: () => {
        revealSettingsAgent()
        useUIStore.getState().showAgentSessions()
      },
    },
    {
      // Plain Enter on a blank workbench is routed here by the shortcut router. It is a fixed
      // interaction, not a configurable binding, so no shortcutPolicy is declared.
      id: 'agent.focusComposer',
      label: '聚焦对话输入框',
      category: 'Agent',
      enabled: () => ({
        enabled: !useWorkspaceStore.getState().committing && findAgentComposer() !== null,
        reason: '当前没有可用的对话输入框',
      }),
      action: () => focusAgentComposer(),
    },
    {
      id: 'agent.captureActiveTab',
      ...macShortcut('global', { code: 'KeyA', modifiers: ['primary', 'shift'] }),
      label: '截取当前标签页到对话输入框',
      category: 'Agent',
      enabled: () => {
        const button = captureTabButton()
        return {
          enabled: Boolean(button && !button.disabled),
          reason: button ? button.title : '请先打开对话输入框',
        }
      },
      action: () => captureTabButton()?.click(),
    },
    {
      id: 'agent.newConversation',
      ...macShortcut('global', { code: 'KeyN', modifiers: ['primary'] }),
      label: '新建项目会话',
      category: 'Agent',
      action: async () => {
        const target = captureActiveWorkspaceTarget()
        const activeWorkspaceRef = target.ref
        revealSettingsAgent()
        revealChatLayout()
        if (activeWorkspaceRef.kind === 'remote' && activeWorkspaceRef.transport === 'codexhost') {
          // CodexHost creates the session with its first message, so this only opens a blank draft.
          const key = workspaceRefKey(activeWorkspaceRef)!
          useCodexHostSessionStore.getState().select(activeWorkspaceRef, null)
          revealAgentChatAndFocus({
            shouldFocus: () =>
              isWorkspaceTargetCurrent(target) &&
              useCodexHostSessionStore.getState().workspaces[key]?.selectedSessionId === null,
          })
          return
        }
        if (activeWorkspaceRef.kind === 'remote') {
          const created = await useCclinkStore
            .getState()
            .createSession(activeWorkspaceRef, `会话 · ${workspaceRefLabel(activeWorkspaceRef)}`)
          if (
            isWorkspaceTargetCurrent(target) &&
            useCclinkStore.getState().selectedSessionId === created.id
          ) {
            revealAgentChatAndFocus({
              shouldFocus: () =>
                isWorkspaceTargetCurrent(target) &&
                useCclinkStore.getState().selectedSessionId === created.id,
            })
          }
          return
        }
        const conversationId = startProjectConversation(activeWorkspaceRef)
        const intent = captureWorkbenchIntent(activeWorkspaceRef)
        try {
          await window.cclinkStudio.agent.resetSession(conversationId)
        } finally {
          scheduleAgentComposerFocus({ shouldFocus: intent.current })
        }
      },
    },
    {
      id: 'agent.resetSession',
      label: '重置 Agent 会话',
      category: 'Agent',
      enabled: () => {
        const reason = resetUnavailableReason()
        return { enabled: !reason, reason }
      },
      action: async () => {
        const reason = resetUnavailableReason()
        if (reason) throw new Error(reason)
        const state = useAgentStore.getState()
        const chat = commandConversation()
        if (!chat) throw new Error('会话已切换')
        const target = captureActiveWorkspaceTarget()
        await window.cclinkStudio.agent.resetSession(chat.id)
        try {
          if (
            !isWorkspaceTargetCurrent(target) ||
            useAgentStore.getState().conversations[chat.id] !== chat
          )
            throw new Error('会话已变更，已保留聊天记录')
          await state.clearMessages(chat.id)
        } catch (error) {
          // Native reset succeeded even if the history write failed. Never resume the old session.
          const latest = useAgentStore.getState().conversations[chat.id]
          if (
            chat.sessionId &&
            latest?.sessionId === chat.sessionId &&
            !latest.activeRunId &&
            latest.lastRunId === chat.lastRunId
          )
            state.setSessionId(null, chat.id)
          throw error
        }
      },
    },
  ]
}
