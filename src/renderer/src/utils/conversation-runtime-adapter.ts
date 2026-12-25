import { handoffKindOf, handoffLabels } from '@shared/agent-handoff'
import { isInteractiveAcp } from '@shared/agent-runtime'
import type { AgentConversationState } from '../stores/agent-store'
export type ConversationRuntimeAdapterKind = 'local-agent'

export type ConversationRuntimeAdapterStatus =
  | 'ready'
  | 'busy'
  | 'offline'
  | 'error'
  | 'cached'
  | 'archived'

export interface ConversationRuntimeAdapterMeta {
  kind: ConversationRuntimeAdapterKind
  title: string
  subtitle: string
  chips: string[]
  badge: string
  status: ConversationRuntimeAdapterStatus
}

export type ConversationRuntimeAdapterMetaResult = ConversationRuntimeAdapterMeta

function localStatus(conversation: AgentConversationState): ConversationRuntimeAdapterStatus {
  if (conversation.archivedAt) return 'archived'
  if (conversation.loading || conversation.backendState === 'streaming') return 'busy'
  if (conversation.backendState === 'error') return 'error'
  if (conversation.backendState === 'disconnected') return 'offline'
  return 'ready'
}

function localBadge(status: ConversationRuntimeAdapterStatus): string {
  switch (status) {
    case 'busy':
      return '执行中'
    case 'error':
      return '出错'
    case 'offline':
      return '未连接'
    case 'archived':
      return '已归档'
    case 'ready':
    default:
      return '可对话'
  }
}

function backendLabel(backend: AgentConversationState['runtime']['backend']): string {
  switch (backend) {
    case 'codex':
      return 'Codex'
    case 'claude-code':
      return 'Claude Code'
    case 'custom':
      return '自定义后端'
    case 'cclink-studio-agent':
    default:
      return 'CCLink Studio Agent'
  }
}

export function getLocalAgentConversationMeta(
  conversation: AgentConversationState,
  subtitle: string,
  chips: string[],
): ConversationRuntimeAdapterMeta {
  const status = localStatus(conversation)
  return {
    kind: 'local-agent',
    title: conversation.title === '新会话' ? '新工作会话' : conversation.title,
    subtitle,
    chips: [
      ...chips,
      isInteractiveAcp(conversation.runtimeBinding)
        ? handoffLabels[handoffKindOf(conversation.runtimeBinding)!]
        : conversation.runtimeBinding?.kind === 'claude-local'
          ? '本机 Claude'
          : conversation.runtimeBinding?.kind === 'claude-code'
            ? 'Claude Code'
            : backendLabel(conversation.runtime.backend),
      ...(conversation.sessionId ? [`Session ${conversation.sessionId.slice(0, 8)}`] : []),
    ],
    badge: localBadge(status),
    status,
  }
}
