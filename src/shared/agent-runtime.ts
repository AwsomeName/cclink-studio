import { modelSelectionSchema, type ModelSelection } from './model-connections'
export type AgentRuntimeBinding =
  | { kind: 'codex' }
  | { kind: 'claude-code'; selection?: ModelSelection }
  | { kind: 'claude-local' }
  | { kind: 'acp'; implementationId: 'codex-acp' | 'agy' | 'opencode'; selection?: ModelSelection }

/** ADR 0028: conversations bound to the retired Codex ACP runtime keep history but cannot run. */
export const RETIRED_ACP_MESSAGE =
  'Codex ACP 已停用。请在运行时菜单切换到 Codex 或 Claude Code 后继续，历史消息会保留。'

/** Only the Codex ACP binding is retired; agy is a live text-only ACP runtime (ADR 0030). */
export const isRetiredRuntimeBinding = (binding?: AgentRuntimeBinding | null) =>
  binding?.kind === 'acp' && binding.implementationId === 'codex-acp'

export const OPEN_CODE_BINDING = { kind: 'acp', implementationId: 'opencode' } as const
export function isOpenCode(
  binding?: AgentRuntimeBinding | null,
): binding is typeof OPEN_CODE_BINDING & { selection?: ModelSelection } {
  return binding?.kind === 'acp' && binding.implementationId === 'opencode'
}
export function supportsAgentImages(binding: AgentRuntimeBinding, toolsDisabled = false) {
  return binding.kind !== 'acp' || (!toolsDisabled && isOpenCode(binding))
}

export const DEFAULT_AGENT_RUNTIME_BINDING: AgentRuntimeBinding = { kind: 'claude-code' }
/** Default for new local chats and the preferred engine of automatic tasks. Legacy data remains Claude. */
export const NEW_LOCAL_AGENT_RUNTIME_BINDING: AgentRuntimeBinding = { kind: 'codex' }

/** Runtimes whose Studio-owned session supports manual context compaction (Claude SDK /compact, Codex thread/compact/start). */
export function supportsManualCompaction(binding?: AgentRuntimeBinding | null): boolean {
  return (
    binding?.kind === 'claude-local' || binding?.kind === 'claude-code' || binding?.kind === 'codex'
  )
}

export function normalizeAgentRuntimeBinding(value: unknown): AgentRuntimeBinding {
  if (!value || typeof value !== 'object') return DEFAULT_AGENT_RUNTIME_BINDING
  const candidate = value as { kind?: unknown; implementationId?: unknown; selection?: unknown }
  const selection =
    candidate.selection === undefined ? undefined : modelSelectionSchema.parse(candidate.selection)
  if (candidate.kind === 'claude-code' && selection) return { kind: 'claude-code', selection }
  if (candidate.kind === 'claude-local') return { kind: 'claude-local' }
  if (candidate.kind === 'codex') return { kind: 'codex' }
  if (candidate.kind === 'acp' && candidate.implementationId === 'codex-acp') {
    return { kind: 'acp', implementationId: 'codex-acp' }
  }
  if (candidate.kind === 'acp' && candidate.implementationId === 'opencode')
    return selection ? { ...OPEN_CODE_BINDING, selection } : OPEN_CODE_BINDING
  if (candidate.kind === 'acp' && candidate.implementationId === 'agy') {
    return { kind: 'acp', implementationId: 'agy' }
  }
  return DEFAULT_AGENT_RUNTIME_BINDING
}

export function agentRuntimeBindingsEqual(
  left: AgentRuntimeBinding,
  right: AgentRuntimeBinding,
): boolean {
  const a = 'selection' in left ? left.selection : undefined
  const b = 'selection' in right ? right.selection : undefined
  return (
    left.kind === right.kind &&
    a?.id === b?.id &&
    a?.provider === b?.provider &&
    a?.generation === b?.generation &&
    a?.model === b?.model &&
    a?.effort === b?.effort &&
    (left.kind !== 'acp' ||
      (right.kind === 'acp' && left.implementationId === right.implementationId))
  )
}
