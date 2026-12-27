import { z } from 'zod'
import { isAgy, type AgentRuntimeBinding } from './agent-runtime'

export const LOCAL_MODEL_RUNTIMES = ['agy', 'codex', 'claude-local', 'claude-code'] as const
export type LocalModelRuntimeKey = (typeof LOCAL_MODEL_RUNTIMES)[number]

/** Bounded model identifier accepted across settings, IPC, and local runtimes. */
export const AGENT_MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,127}$/

export const localModelRuntimeKeySchema = z.enum(LOCAL_MODEL_RUNTIMES)

export const agentModelIdSchema = z.string().trim().min(1).max(128).regex(AGENT_MODEL_ID_PATTERN)

export const defaultRuntimeModelsSchema = z
  .object({
    agy: agentModelIdSchema.optional(),
    codex: agentModelIdSchema.optional(),
    'claude-local': agentModelIdSchema.optional(),
    'claude-code': agentModelIdSchema.optional(),
  })
  .strict()

export type DefaultRuntimeModels = Partial<Record<LocalModelRuntimeKey, string>>

export interface AgentRuntimeModelOption {
  id: string
  displayName: string
  description?: string
  group?: string
  pool?: 'gemini' | 'claude-gpt'
  isDefault?: boolean
}

export interface AgentRuntimeModelCatalog<K extends string = LocalModelRuntimeKey> {
  runtimeKey: K
  status: 'ready' | 'unavailable' | 'failed'
  models: AgentRuntimeModelOption[]
  defaultModelId?: string | null
  /** Whether an already-created conversation supports live model switching. Defaults to true. */
  supportsLiveSwitch?: boolean
  error?: string
  fetchedAt: number
}

/** Transport-agnostic model catalog shared by local and remote Agent composers. */
export type AgentModelCatalog = AgentRuntimeModelCatalog<string>

export const LOCAL_MODEL_RUNTIME_LABELS: Record<LocalModelRuntimeKey, string> = {
  agy: '本机 agy',
  codex: '本机 Codex',
  'claude-local': '本机 Claude',
  'claude-code': 'Claude（Studio Key）',
}

export function localModelRuntimeKeyOf(
  binding?: AgentRuntimeBinding | null,
): LocalModelRuntimeKey | null {
  if (!binding) return null
  if (binding.kind === 'codex') return 'codex'
  if (binding.kind === 'claude-local') return 'claude-local'
  if (binding.kind === 'claude-code') {
    // A pinned ModelConnection already fixes the provider & model.
    return binding.selection ? null : 'claude-code'
  }
  if (isAgy(binding)) return 'agy'
  return null
}

export function normalizeDefaultRuntimeModels(value: unknown): DefaultRuntimeModels {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const record = value as Record<string, unknown>
  const normalized: DefaultRuntimeModels = {}
  for (const key of LOCAL_MODEL_RUNTIMES) {
    const candidate = record[key]
    if (typeof candidate !== 'string') continue
    const trimmed = candidate.trim()
    if (trimmed && AGENT_MODEL_ID_PATTERN.test(trimmed)) {
      normalized[key] = trimmed
    }
  }
  return normalized
}

export function normalizeConversationModelOverride(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || !AGENT_MODEL_ID_PATTERN.test(trimmed)) return undefined
  return trimmed
}

/**
 * Resolves the effective model ID for a conversation turn:
 * - `override === null`: explicitly follow the tool's own default
 * - `override === '<id>'`: explicit per-conversation model
 * - `override === undefined`: inherit Studio's persisted default for this runtime
 */
export function resolveEffectiveRuntimeModel(
  override: string | null | undefined,
  defaults: DefaultRuntimeModels | undefined,
  runtimeKey: LocalModelRuntimeKey | null,
): string | null {
  if (!runtimeKey) return null
  if (override === null) return null
  if (typeof override === 'string') {
    const trimmed = override.trim()
    if (trimmed && AGENT_MODEL_ID_PATTERN.test(trimmed)) return trimmed
  }
  const fallback = defaults?.[runtimeKey]?.trim()
  return fallback && AGENT_MODEL_ID_PATTERN.test(fallback) ? fallback : null
}

/** Short toolbar label so narrow composer layouts stay readable. */
export function compactRuntimeModelLabel(
  model: Pick<AgentRuntimeModelOption, 'id' | 'displayName'> | string,
): string {
  const raw = typeof model === 'string' ? model : model.displayName || model.id
  return raw
    .replace(/^Gemini\s+/i, '')
    .replace(/^Claude\s+/i, '')
    .replace(/\s*\((XHigh|High|Medium|Low)\)$/i, ' $1')
    .replace(/\bMedium\b/g, 'Med')
    .trim()
}
