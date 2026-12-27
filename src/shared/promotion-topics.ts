import { z } from 'zod'
import { assetNameSchema, type PromotionAssetSummary } from './promotion-assets'
import { defineIpcCall } from './ipc/contract'

export const topicPlatforms = ['知乎', '小红书', '掘金', 'B站', '公众号'] as const
const platforms = z
  .array(z.enum(topicPlatforms))
  .max(topicPlatforms.length)
  .refine((items) => new Set(items).size === items.length)
const feature = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^/\\\p{Cc}]+$/u)
  .nullable()
const date = z.iso.date()
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const id = z.uuid()
const topic = z.strictObject({
  title: z.string().trim().min(1).max(240),
  angle: z.string().trim().max(1200),
  feature,
  platforms,
})
const candidate = topic.extend({ id, reason: z.string().max(500) })
const scheduled = topic.extend({ id, date, status: z.enum(['ready', 'handed']) })
export const topicPlanSchema = z
  .strictObject({
    version: z.literal(1),
    enabled: z.boolean(),
    time,
    lastGeneratedDate: date.nullable(),
    lastSource: z.enum(['manual', 'daily']).nullable(),
    generation: z.number().int().nonnegative(),
    summary: z.string().max(500),
    // A daily batch has at most five entries. A feature refresh retains other features.
    candidates: z.array(candidate).max(5000),
    scheduled: z.array(scheduled).max(5000),
    draftTopicId: id.nullable(),
  })
  .refine((p) => {
    const ids = [...p.candidates, ...p.scheduled].map((t) => t.id)
    return (
      new Set(ids).size === ids.length &&
      (!p.draftTopicId || p.scheduled.some((t) => t.id === p.draftTopicId && t.status === 'handed'))
    )
  })

export const topicCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('read') }),
  z.strictObject({ type: z.literal('generate'), feature: assetNameSchema.optional() }),
  z.strictObject({ type: z.literal('settings'), enabled: z.boolean(), time }),
  z.strictObject({ type: z.literal('adopt'), id }),
  z.strictObject({ type: z.literal('skip'), id }),
  z.strictObject({ type: z.literal('create'), topic: topic.extend({ date }) }),
  z.strictObject({ type: z.literal('edit'), id, date, platforms }),
  z.strictObject({ type: z.literal('remove'), id }),
  z.strictObject({ type: z.literal('handoff'), id }),
])
export type TopicCommand = z.infer<typeof topicCommand>
export type TopicPlan = z.infer<typeof topicPlanSchema>
export type ScheduledTopic = z.infer<typeof scheduled>
export type TopicCandidate = z.infer<typeof candidate>
export type TopicPlatform = (typeof topicPlatforms)[number]
export type TopicFeature = PromotionAssetSummary & { count: number }
export type TopicSnapshot = TopicPlan & {
  today: string
  features: TopicFeature[]
  assetNotice?: string
  scheduleNotice?: string
}
export type TopicResult =
  | { ok: true; data: TopicSnapshot }
  | { ok: false; code: 'invalid' | 'unavailable'; message: string }
export const promotionTopicsIpc = {
  command: defineIpcCall<[string, TopicCommand], TopicResult>(
    'promotionTopics:command',
    'local-root',
  ),
} as const
export const promotionTopicsIpcEvents = { changed: 'promotionTopics:changed' } as const
export interface PromotionTopicsApi {
  command(workspacePath: string, command: TopicCommand): Promise<TopicResult>
  onChanged(listener: (workspacePath: string) => void): () => void
}

// Perform calendar arithmetic on date labels, independent of DST and UTC offsets.
export function shiftTopicDay(day: string, delta: number) {
  const stamp = new Date(day)
  stamp.setUTCDate(stamp.getUTCDate() + delta)
  return stamp.toISOString().slice(0, 10)
}
export function nextTopicDate(today: string, topics: ScheduledTopic[]) {
  const taken = new Set(topics.map((item) => item.date))
  let day = shiftTopicDay(today, 1)
  while (taken.has(day)) day = shiftTopicDay(day, 1)
  return day
}
