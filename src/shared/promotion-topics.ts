import type { RemoteWorkspaceRef } from './workspace-ref'
import type { Manuscript, ManuscriptPlatform } from './article-publishing/submission'
import type { WebAffairProjectSnapshot } from './web-affairs/web-affair-types'
export type RemotePublication = {
  root: string
  manuscript: Manuscript
  source: string
  version: string
}
export type RemoteSelection = { path: string; platform: ManuscriptPlatform; version?: string }
import { z } from 'zod'
import { assetNameSchema, type PromotionAssetSummary } from './promotion-assets'
import { defineIpcCall } from './ipc/contract'

export const topicPlatforms = ['知乎', '小红书', '掘金', 'B站', '公众号'] as const
const platforms = z
  .array(z.enum(topicPlatforms))
  .max(topicPlatforms.length)
  .refine((items) => new Set(items).size === items.length)
const feature = assetNameSchema.nullable()
const date = z.iso.date()
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const id = z.uuid()
const topic = z.strictObject({
  title: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .regex(/^[^\p{Cc}]+$/u),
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
  assetHash: defineIpcCall<[RemoteWorkspaceRef, string], { hash: string; size: number }>(
    'promotion:assetHash',
    'workspace',
  ),
  snapshot: defineIpcCall<[RemoteWorkspaceRef, RemoteSelection], RemotePublication>(
    'promotion:snapshot',
    'workspace',
  ),
  history: defineIpcCall<
    [RemoteWorkspaceRef],
    { root: string; snapshot: WebAffairProjectSnapshot }
  >('promotion:history', 'workspace'),
  command: defineIpcCall<[string, TopicCommand], TopicResult>(
    'promotionTopics:command',
    'local-root',
  ),
} as const
export const promotionTopicsIpcEvents = { changed: 'promotionTopics:changed' } as const
export interface PromotionTopicsApi {
  assetHash(ref: RemoteWorkspaceRef, path: string): Promise<{ hash: string; size: number }>
  snapshot(ref: RemoteWorkspaceRef, selection: RemoteSelection): Promise<RemotePublication>
  history(ref: RemoteWorkspaceRef): Promise<{ root: string; snapshot: WebAffairProjectSnapshot }>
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

export function emptyTopicPlan(): TopicPlan {
  return {
    version: 1,
    enabled: false,
    time: '09:00',
    lastGeneratedDate: null,
    lastSource: null,
    generation: 0,
    summary: '',
    candidates: [],
    scheduled: [],
    draftTopicId: null,
  }
}
export function applyChange(
  plan: TopicPlan,
  cmd: Exclude<TopicCommand, { type: 'read' | 'generate' }>,
  today: string,
  randomUUID: () => string,
) {
  switch (cmd.type) {
    case 'settings':
      plan.enabled = cmd.enabled
      plan.time = cmd.time
      return
    case 'create':
      plan.scheduled.push({ ...cmd.topic, id: randomUUID(), status: 'ready' })
      return
    case 'adopt':
    case 'skip': {
      const index = plan.candidates.findIndex((c) => c.id === cmd.id)
      if (index < 0) throw Error('推荐题目已更新或处理，请刷新。')
      const [{ id, title, angle, feature, platforms }] = plan.candidates.splice(index, 1)
      if (cmd.type === 'adopt')
        plan.scheduled.push({
          id,
          title,
          angle,
          feature,
          platforms,
          date: nextTopicDate(today, plan.scheduled),
          status: 'ready',
        })
      return
    }
  }
  const topic = plan.scheduled.find((t) => t.id === cmd.id)
  if (!topic) throw Error('主题已移出排期，请刷新。')
  if (cmd.type === 'handoff') {
    if (!topic.platforms.length) throw Error('请先勾选目标平台。')
    topic.status = 'handed'
    plan.draftTopicId = topic.id
  } else if (cmd.type === 'remove') {
    plan.scheduled = plan.scheduled.filter((t) => t.id !== cmd.id)
    if (plan.draftTopicId === cmd.id) plan.draftTopicId = null
  } else {
    topic.date = cmd.date
    topic.platforms = cmd.platforms
  }
}
