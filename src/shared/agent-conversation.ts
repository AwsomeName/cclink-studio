import type { AgentSkillRef } from './agent-skill'

export interface AgentConversationConfiguration {
  schemaVersion: 1
  revision: number
  updatedAt: number
}

export interface AgentRunConfigurationReceipt {
  conversationId: string
  runId: string
  configurationRevision: number
  configurationFingerprint: string | null
  runtimeSessionMode: 'new' | 'resumed'
  skills: AgentRunSkillReceipt[]
}

export interface AgentRunSkillReceipt {
  ref: AgentSkillRef
  contentHash: string
}

export function createDefaultAgentConversationConfiguration(
  updatedAt = Date.now(),
): AgentConversationConfiguration {
  return {
    schemaVersion: 1,
    revision: 1,
    updatedAt,
  }
}
