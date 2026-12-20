import { z } from 'zod'

export const areas = ['intro', 'progress', 'next', 'resources', 'memo'] as const
export type Area = (typeof areas)[number]
const area = z.enum(areas)
const content = z.string().trim().max(2400)
export const memoryRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read') }),
  z.object({ action: z.literal('check') }),
  z.object({ action: z.literal('refresh') }),
  z.object({ action: z.literal('stop') }),
  z.object({ action: z.literal('enable'), enabled: z.boolean() }),
  z.object({
    action: z.literal('edit'),
    area,
    text: content,
    locked: z.boolean(),
    revision: z.number().int(),
  }),
])
export type MemoryRequest = z.infer<typeof memoryRequest>
export const memoryItem = z.object({ area, text: content.min(1), source: z.string().max(500) })
export const memorySchema = z.object({
  version: z.literal(1),
  enabled: z.boolean().optional(),
  revision: z.number(),
  updated: z.number(),
  digest: z.string(),
  fingerprints: z.array(z.string()).optional(),
  locked: z.array(area),
  items: z.array(memoryItem).max(60),
})
export type Memory = z.infer<typeof memorySchema>
export interface MemoryCheck {
  at: number
  manual: boolean
  directories: number
  files: number
  conversations: number
  generations: number
  readMs: number
  totalMs: number
  outcome: 'updated' | 'unchanged' | 'failed' | 'cancelled' | 'protected' | 'empty'
}
export type MemoryView = Memory & {
  check?: MemoryCheck
  paths: Record<string, 'dir' | 'file'>
  error?: string
}
