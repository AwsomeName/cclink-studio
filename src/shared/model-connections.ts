import { z } from 'zod'

export const modelProviders = ['deepseek', 'openai', 'opencode-go', 'anthropic'] as const
export const consumers = ['claude', 'opencode', 'search'] as const
export type ModelProvider = (typeof modelProviders)[number]
export type Consumer = (typeof consumers)[number]
export const consumerNames = {
  claude: '内置 Claude Code',
  opencode: '本机 OpenCode',
  search: '联网搜索',
}
export const providerNames = {
  deepseek: 'DeepSeek',
  openai: 'OpenAI',
  'opencode-go': 'OpenCode Go',
  anthropic: 'Anthropic',
}
export const providerDomains = {
  deepseek: 'api.deepseek.com',
  openai: 'api.openai.com',
  'opencode-go': 'opencode.ai',
  anthropic: 'api.anthropic.com',
}
export const providerConsumers: Record<ModelProvider, readonly Consumer[]> = {
  deepseek: consumers,
  openai: ['opencode'],
  'opencode-go': ['opencode'],
  anthropic: ['claude'],
}
export const connectionId = z.string().regex(/^agent:connection:[a-z0-9-]{1,64}$/)
const modelId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/\[\]-]{0,127}$/)
export const effortSchema = z.enum(['default', 'low', 'medium', 'high', 'xhigh', 'on', 'off'])
export const modelSelectionSchema = z
  .object({
    id: connectionId,
    provider: z.enum(modelProviders),
    generation: z.string().regex(/^[a-z0-9-]{1,80}$/),
    model: modelId,
    effort: effortSchema,
  })
  .strict()
export type ModelSelection = z.infer<typeof modelSelectionSchema>
export const connectionBinding = z
  .object({
    generation: modelSelectionSchema.shape.generation,
    model: modelId,
    effort: effortSchema,
    preferred: z.boolean(),
  })
  .strict()
export const storedConnection = z
  .object({
    id: connectionId,
    label: z
      .string()
      .trim()
      .min(1)
      .max(36)
      .regex(/^[^\x00-\x1f\x7f]+$/),
    provider: z.enum(modelProviders),
    rev: z.string().max(100),
    models: z.array(modelId).max(256),
    bindings: z
      .object({
        claude: connectionBinding.optional(),
        opencode: connectionBinding.optional(),
        search: connectionBinding.optional(),
      })
      .strict(),
  })
  .strict()
export type ModelConnection = z.infer<typeof storedConnection>
export function selectionOf(c: ModelConnection, consumer: Consumer): ModelSelection {
  const b = c.bindings[consumer]
  if (!b) throw Error('请先关联密钥')
  return {
    id: c.id,
    provider: c.provider,
    generation: b.generation,
    model: b.model,
    effort: b.effort,
  }
}
export const quotaWindow = z.object({
  status: z.enum(['ok', 'rate-limited']),
  percent: z.number().min(0).max(100),
  resetsAt: z.string().datetime({ offset: true }),
})
export const goUsage = z.object({ rolling: quotaWindow, weekly: quotaWindow, monthly: quotaWindow })
export type GoUsage = z.infer<typeof goUsage>
export type ConnectionState = {
  version: string
  items: ModelConnection[]
  quotas: Record<string, GoUsage>
  busy: boolean
}
const key = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .regex(/^[!-~]+$/)
const version = z.string().length(64)
const existing = { id: connectionId, version }
const usage = { ...existing, consumer: z.enum(consumers) }
/** 随新密钥一起启用的用途。省略时仅保存密钥，由用户之后再关联。 */
const newBinding = z
  .object({
    consumer: z.enum(consumers),
    preferred: z.boolean().optional(),
    model: modelId.optional(),
    effort: effortSchema.optional(),
  })
  .strict()
export type NewBinding = z.infer<typeof newBinding>
export const connectionActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status') }).strict(),
  z
    .object({
      action: z.literal('add'),
      version,
      provider: z.enum(modelProviders),
      label: storedConnection.shape.label,
      key,
      bindings: z.array(newBinding).max(consumers.length).optional(),
    })
    .strict(),
  z
    .object({ action: z.literal('rename'), ...existing, label: storedConnection.shape.label })
    .strict(),
  z.object({ action: z.literal('replace'), ...existing, key }).strict(),
  z.object({ action: z.literal('copy'), ...existing }).strict(),
  z.object({ action: z.literal('remove'), ...existing }).strict(),
  z.object({ action: z.literal('refresh'), ...existing }).strict(),
  z.object({ action: z.literal('quota'), ...existing }).strict(),
  z.object({ action: z.literal('unlink'), ...usage }).strict(),
  z
    .object({
      action: z.literal('bind'),
      ...usage,
      model: modelId.optional(),
      effort: effortSchema.optional(),
      preferred: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal('open'),
      provider: z.enum(modelProviders),
      page: z.enum(['keys', 'usage']),
    })
    .strict(),
])
export type ConnectionAction = z.infer<typeof connectionActionSchema>
export type ConnectionResult =
  | { success: true; state: ConnectionState }
  | { success: false; error: string }
export const linkPrefix = 'agent:connection:'
export function optionsFor(
  provider: ModelProvider,
  consumer: Consumer,
): ModelSelection['effort'][] {
  if (consumer !== 'opencode') return ['default']
  return provider === 'openai'
    ? ['default', 'low', 'medium', 'high', 'xhigh']
    : provider === 'deepseek'
      ? ['default', 'off', 'on']
      : ['default']
}
