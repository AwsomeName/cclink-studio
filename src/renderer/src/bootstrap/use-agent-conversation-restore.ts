import { isOwnerConversationId } from '@shared/legacy-owner'
import { useEffect, useRef } from 'react'
import { useAgentStore, type AgentConversationState } from '../stores/agent-store'
import type { AgentConversationConfiguration } from '@shared/agent-conversation'
import type { AgentSkillRef } from '@shared/agent-skill'
import { DEFAULT_AGENT_RUNTIME_BINDING, type AgentRuntimeBinding } from '@shared/agent-runtime'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { localSuggestionSource } from '../features/agent-conversations/payload'
import { installConversationMessageQueue } from '../features/agent-conversations/conversation-message-queue'
import { watchOpenRemoteProjects } from '../features/cclink-remote/remote-recovery'
import { installRemoteMessageQueue } from '../features/cclink-remote/remote-message-queue'

export function collectRestorableAgentSessions(
  conversations: Record<string, AgentConversationState>,
  conversationOrder: string[],
): Array<{
  conversationId: string
  sessionId: string | null
  sessionCompatibilityFingerprint: string | null
  configuration: AgentConversationConfiguration
  skills: AgentSkillRef[]
  runtimeBinding: AgentRuntimeBinding
  workspaceRef?: WorkspaceRef
}> {
  return conversationOrder.flatMap((conversationId) => {
    if (isOwnerConversationId(conversationId)) return []
    const conversation = conversations[conversationId]
    if (
      !conversation ||
      conversation.archivedAt ||
      conversation.runtime.location !== 'local' ||
      conversation.runtime.workspaceRef?.kind === 'remote'
    )
      return []
    if (conversation.sessionId) {
      if (!conversation.sessionCompatibilityFingerprint) return []
    } else {
      // After a handoff there may be history but no native session yet. Restore only the
      // verified local binding so manual prediction can use the selected backend on restart.
      if (
        conversation.runtime.workspaceRef?.kind !== 'local' ||
        !conversation.messages.some((m) => m.role === 'assistant' && m.id !== 'welcome') ||
        !localSuggestionSource(conversation)?.manualTurns
      )
        return []
    }
    return [
      {
        conversationId,
        sessionId: conversation.sessionId ?? null,
        sessionCompatibilityFingerprint: conversation.sessionId
          ? (conversation.sessionCompatibilityFingerprint ?? null)
          : null,
        configuration: conversation.configuration,
        skills: conversation.mountedSkills,
        runtimeBinding: conversation.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING,
        workspaceRef: conversation.runtime.workspaceRef,
      },
    ]
  })
}

/** 在 WorkspaceState hydrate 后恢复本地会话及有历史回复的项目绑定，不依赖某个面板是否挂载。 */
export function useAgentConversationRestore(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    const disposeLocal = installConversationMessageQueue()
    const disposeRemote = installRemoteMessageQueue()
    const stopRecovery = watchOpenRemoteProjects()
    return () => {
      disposeLocal()
      stopRecovery()
      disposeRemote()
    }
  }, [enabled])
  // 只订阅可恢复会话的签名：直接订阅 conversations 会让 App 根组件随每个流式 token 重渲染整个工作台。
  const restoreSignature = useAgentStore((state) =>
    collectRestorableAgentSessions(state.conversations, state.conversationOrder)
      .map((session) => `${session.conversationId}=${agentSessionRestoreKey(session)}`)
      .join('\n'),
  )
  const restoredSessionsRef = useRef<Map<string, string>>(new Map())

  useEffect(() => {
    if (!enabled) return

    const { conversations, conversationOrder } = useAgentStore.getState()
    const sessions = collectRestorableAgentSessions(conversations, conversationOrder)
    const liveConversationIds = new Set(sessions.map((session) => session.conversationId))
    for (const conversationId of restoredSessionsRef.current.keys()) {
      if (!liveConversationIds.has(conversationId)) {
        restoredSessionsRef.current.delete(conversationId)
      }
    }

    for (const session of sessions) {
      const restoreKey = agentSessionRestoreKey(session)
      if (restoredSessionsRef.current.get(session.conversationId) === restoreKey) continue
      restoredSessionsRef.current.set(session.conversationId, restoreKey)
      void window.cclinkStudio.agent
        .restoreConversation(
          session.conversationId,
          session.sessionId,
          session.configuration,
          session.sessionCompatibilityFingerprint,
          session.skills,
          session.runtimeBinding,
          session.workspaceRef,
        )
        .catch((error) => {
          if (restoredSessionsRef.current.get(session.conversationId) !== restoreKey) return
          const message = error instanceof Error ? error.message : String(error)
          useAgentStore
            .getState()
            .addSystemMessage(
              `旧 Runtime Session 恢复失败：${message}。未自动创建新会话。`,
              session.conversationId,
            )
        })
    }
  }, [restoreSignature, enabled])
}

function agentSessionRestoreKey(
  session: ReturnType<typeof collectRestorableAgentSessions>[number],
): string {
  const skillKey = session.skills.map((skill) => `${skill.skillId}@${skill.version}`).join(',')
  const runtimeKey =
    session.runtimeBinding.kind === 'acp'
      ? `acp:${session.runtimeBinding.implementationId}`
      : session.runtimeBinding.kind
  const workspaceKey = session.workspaceRef ? workspaceRefKey(session.workspaceRef) : 'unbound'
  return `${session.sessionId}:${session.sessionCompatibilityFingerprint}:${session.configuration.revision}:${skillKey}:${runtimeKey}:${workspaceKey}`
}
