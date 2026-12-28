import type { ConversationBranches } from '../agent-conversations/conversation-branch'
import type { AgentMessage } from '../../types'
import type { ContextTarget } from './context-target'

type MessageTarget = Extract<ContextTarget, { kind: 'message' }>
type ResolveMessage = (target: MessageTarget) => {
  branches?: ConversationBranches
  message: AgentMessage
  quote?: (text: string) => void
} | null

// Like editor surfaces, register only a resolver for the live view. No message copies in menu targets.
const panels = new Map<string, ResolveMessage>()
export function registerMessagePanel(id: string, resolve: ResolveMessage) {
  panels.set(id, resolve)
  return () => {
    if (panels.get(id) === resolve) panels.delete(id)
  }
}
export function resolvePanelMessage(target: MessageTarget) {
  return target.panelId ? (panels.get(target.panelId)?.(target) ?? null) : null
}
