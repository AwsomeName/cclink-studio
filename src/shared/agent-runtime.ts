import { modelSelectionSchema, type ModelSelection } from './model-connections'
export type AgentRuntimeBinding =
  | { kind: 'codex' }
  | { kind: 'claude-code'; selection?: ModelSelection }
  | { kind: 'claude-local' }
  | { kind: 'acp'; implementationId: 'codex-acp' | 'agy' | 'opencode'; selection?: ModelSelection }

/** ADR 0028: conversations bound to the retired Codex ACP runtime keep history but cannot run. */
export const RETIRED_ACP_MESSAGE =
  'Codex ACP 已停用。请在运行时菜单切换到 Codex 或 Claude Code 后继续，历史消息会保留。'

/** Only the Codex ACP binding is retired; agy is live (ADR 0030, 0092). */
export const isRetiredRuntimeBinding = (binding?: AgentRuntimeBinding | null) =>
  binding?.kind === 'acp' && binding.implementationId === 'codex-acp'

export const OPEN_CODE_BINDING = { kind: 'acp', implementationId: 'opencode' } as const
export function isOpenCode(
  binding?: AgentRuntimeBinding | null,
): binding is typeof OPEN_CODE_BINDING & { selection?: ModelSelection } {
  return binding?.kind === 'acp' && binding.implementationId === 'opencode'
}
export const AGY_BINDING = { kind: 'acp', implementationId: 'agy' } as const
/** Oldest agy whose ACP server Studio supports. */
export const AGY_MIN_VERSION = '1.5.0'
export const versionAtLeast = (version: string, min: string) => {
  const a = version.split('.').map((n) => Number.parseInt(n, 10) || 0)
  const b = min.split('.').map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }
  return true
}
export function isAgy(binding?: AgentRuntimeBinding | null): binding is typeof AGY_BINDING {
  return binding?.kind === 'acp' && binding.implementationId === 'agy'
}
/** ACP runtimes a person can chat with; agy also keeps its separate text-only Bot steps. */
export function isInteractiveAcp(binding?: AgentRuntimeBinding | null) {
  return isOpenCode(binding) || isAgy(binding)
}
export function supportsAgentImages(binding: AgentRuntimeBinding, toolsDisabled = false) {
  return binding.kind !== 'acp' || (!toolsDisabled && isInteractiveAcp(binding))
}

export const DEFAULT_AGENT_RUNTIME_BINDING: AgentRuntimeBinding = { kind: 'claude-code' }
/** Default for new local chats and the preferred engine of automatic tasks. Legacy data remains Claude. */
export const NEW_LOCAL_AGENT_RUNTIME_BINDING: AgentRuntimeBinding = { kind: 'codex' }

/**
 * Runtimes whose Studio-owned session supports manual context compaction (Claude SDK /compact,
 * Codex thread/compact/start). OpenCode has no compact command over ACP. agy 1.6.4 accepts
 * `/compact` there, but the next turn is as large as before, so it is not offered.
 */
export function supportsManualCompaction(binding?: AgentRuntimeBinding | null): boolean {
  return (
    binding?.kind === 'claude-local' || binding?.kind === 'claude-code' || binding?.kind === 'codex'
  )
}

/** Claude's /compact takes a focus hint; Codex compaction has no such parameter. */
export function supportsCompactionFocus(binding?: AgentRuntimeBinding | null): boolean {
  return binding?.kind === 'claude-local' || binding?.kind === 'claude-code'
}

/**
 * Runtimes whose Studio-owned backend reports context window usage (Claude SDK getContextUsage,
 * Codex thread/tokenUsage/updated, ACP usage_update after every OpenCode and agy turn).
 */
export function supportsContextUsageReporting(binding?: AgentRuntimeBinding | null): boolean {
  return (
    binding?.kind === 'claude-local' ||
    binding?.kind === 'claude-code' ||
    binding?.kind === 'codex' ||
    isInteractiveAcp(binding)
  )
}

export function supportsLocalPromptSuggestion(binding?: AgentRuntimeBinding | null): boolean {
  return (
    binding?.kind === 'claude-local' ||
    binding?.kind === 'claude-code' ||
    binding?.kind === 'codex' ||
    isAgy(binding)
  )
}

export function promptSuggestionRuntimeKey(binding?: AgentRuntimeBinding | null): string {
  if (!binding) return DEFAULT_AGENT_RUNTIME_BINDING.kind
  return binding.kind === 'acp' ? binding.implementationId : binding.kind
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
