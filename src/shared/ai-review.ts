import { z } from 'zod'

export const verdictSchema = z
  .object({
    decision: z.enum(['allow', 'deny']),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .regex(/^[^\r\n]+$/),
  })
  .strict()
export const reviewSchema = verdictSchema.extend({
  decision: z.enum(['allow', 'deny', 'pending']),
  time: z.number(),
  conversationId: z.string(),
  tool: z.string(),
  summary: z.string().max(500),
  durationMs: z.number(),
})
export type ReviewRow = z.infer<typeof reviewSchema>
