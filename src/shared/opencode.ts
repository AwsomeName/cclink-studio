import { z } from 'zod'

export const OPEN_CODE_KEY = 'agent:opencode:openai'
export const openCodeEfforts = ['default', 'low', 'medium', 'high', 'xhigh'] as const
export const openCodeActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status') }).strict(),
  z.object({ action: z.literal('open'), page: z.enum(['keys', 'usage', 'credits']) }).strict(),
  z.object({ action: z.literal('install') }).strict(),
  z.object({ action: z.literal('cancel') }).strict(),
  z.object({ action: z.literal('check') }).strict(),
  z
    .object({
      action: z.literal('verify'),
      key: z
        .string()
        .trim()
        .min(1)
        .max(2048)
        .regex(/^[!-~]+$/),
    })
    .strict(),
  z.object({ action: z.literal('remove') }).strict(),
  z
    .object({
      action: z.literal('select'),
      model: z.string().regex(/^gpt-[\w.-]{1,100}$/),
      effort: z.enum(openCodeEfforts),
    })
    .strict(),
])
export type OpenCodeAction = z.infer<typeof openCodeActionSchema>
export type OpenCodeSettings = Extract<OpenCodeAction, { action: 'select' }>
export interface OpenCodeStatus {
  version?: string
  available?: string
  phase?: string
  percent?: number
  error?: string
  configured: boolean
  models: string[]
  model?: string
  effort: import('./model-connections').ModelSelection['effort']
  selection?: import('./model-connections').ModelSelection
  account?: string
  active: boolean
}
