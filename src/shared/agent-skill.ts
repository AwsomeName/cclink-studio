export interface AgentSkillRef {
  skillId: string
  version: number
}

export function agentSkillRefsEqual(
  left: AgentSkillRef | null | undefined,
  right: AgentSkillRef | null | undefined,
): boolean {
  return left?.skillId === right?.skillId && left?.version === right?.version
}

export type AgentSkillSource = 'builtin' | 'user' | 'workspace'

export interface AgentSkillSummary extends AgentSkillRef {
  name: string
  label: string
  description: string
  source: AgentSkillSource
  available: boolean
  unavailableReason?: string
  contentHash: string
}
