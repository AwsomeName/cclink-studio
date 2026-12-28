import { topicPlanSchema } from './promotion-topics'
import { z } from 'zod'
import { fsPathSchema } from './ipc/fs-schema'
import { assetKind, assetNameSchema } from './promotion-assets'

export const platforms = {
  zhihu: {
    name: '知乎',
    glyph: '知',
    color: '#1772f6',
    style: '问答体深度长文 · 逻辑拆解与实测对比',
  },
  xiaohongshu: {
    name: '小红书',
    glyph: '红',
    color: '#e53945',
    style: '口语化短文案 · 竖图与话题标签',
  },
  juejin: {
    name: '掘金',
    glyph: '掘',
    color: '#1e80ff',
    style: '开发者技术解析 · 架构原理与代码细节',
  },
  bilibili: {
    name: 'B站',
    glyph: 'B',
    color: '#db5480',
    style: '60 秒分镜口播脚本 · 投稿前需改写为图文动态',
  },
  wechat: {
    name: '公众号',
    glyph: '公',
    color: '#079756',
    style: '深度图文故事 · 清晰小标题与金句',
  },
  jike: { name: '即刻', glyph: '即', color: '#a87902', style: '产品进展短动态 · 200 字以内配动图' },
  csdn: { name: 'CSDN', glyph: 'C', color: '#c44231', style: '技术实践 · 分步教程与可复现示例' },
} as const
export type PlatformId = keyof typeof platforms
export const platformIds = Object.keys(platforms) as PlatformId[]
const platformId = z.enum(platformIds)
export const scheduledWritingId = (id: string) => 'schedule:' + id
export const manuscriptRoot = '宣发稿件'
export const writingFiles = { outline: '大纲.md', body: '正文.md' } as const
export type WritingMode = keyof typeof writingFiles
const mode = z.enum(['outline', 'body'])
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const title = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^[^\p{Cc}]+$/u)
const topicId = z.string().min(1).max(512)
export const topicSchema = z.strictObject({
  id: topicId,
  title,
  featureFolder: assetNameSchema.optional(),
  date: z.string().max(64).optional(),
  angle: z.string().max(2000).optional(),
  scheduled: z.boolean(),
})
export type WritingTopic = z.infer<typeof topicSchema>
const target = z.strictObject({ platformId, folder: assetNameSchema })
export type WritingTarget = z.infer<typeof target>
export function manuscriptPath({ platformId, folder }: WritingTarget) {
  return [manuscriptRoot, platforms[platformId].name, folder].join('/')
}
const hashes = z.strictObject({ outline: hash, body: hash })
const entry = target.extend({ topicId, final: hashes.optional() })
export const writingIndexSchema = z
  .strictObject({
    version: z.literal(1),
    topics: z.array(topicSchema),
    drafts: z.array(entry),
  })
  .refine(({ topics, drafts }) => {
    const ids = new Set(topics.map((t) => t.id))
    return (
      ids.size === topics.length &&
      drafts.every((d) => ids.has(d.topicId)) &&
      new Set(drafts.map((d) => manuscriptPath(d).normalize('NFC').toLowerCase())).size ===
        drafts.length &&
      new Set(drafts.map((d) => JSON.stringify([d.topicId, d.platformId]))).size === drafts.length
    )
  })
export type WritingIndex = z.infer<typeof writingIndexSchema>
export type Manuscript = WritingIndex['drafts'][number]
const text = z.string().max(2 * 1024 * 1024)
const document = z.strictObject({ content: text, hash })
const packet = z.strictObject({
  outline: document,
  body: document,
  files: z.array(z.string()),
  conversationId: z.string().regex(/^writing-[a-f0-9]{64}$/),
})
export type WritingPacket = z.infer<typeof packet>
export const writingTabSchema = target.extend({
  mode,
  topicId,
  outline: document.optional(),
  body: document.optional(),
})
export type WritingTabRef = z.infer<typeof writingTabSchema>
export const writingInputSchema = z.strictObject({
  workspacePath: fsPathSchema,
  command: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('scan') }),
    z.strictObject({
      action: z.literal('createTopic'),
      title,
      featureFolder: assetNameSchema.optional(),
    }),
    z.strictObject({ action: z.literal('create'), topicId, platformId }),
    z.strictObject({ action: z.literal('open'), target }),
    z.strictObject({ action: z.literal('save'), target, mode, content: text, expectedHash: hash }),
    z.strictObject({
      action: z.literal('insert'),
      target,
      featureFolder: assetNameSchema,
      name: assetNameSchema.refine((n) => !!assetKind(n)),
      revision: z.string().min(1).max(128),
      outdated: z.boolean().optional(),
    }),
    z.strictObject({ action: z.literal('finalize'), target, expected: hashes }),
  ]),
})
export const writingResultSchema = z.discriminatedUnion('success', [
  z.strictObject({
    success: z.literal(true),
    index: writingIndexSchema,
    warning: z.string().optional(),
    topicId: topicId.optional(),
    target: target.optional(),
    packet: packet.optional(),
    inserted: assetNameSchema.optional(),
  }),
  z.strictObject({
    success: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
])
export type WritingInput = z.infer<typeof writingInputSchema>
export type WritingResult = z.infer<typeof writingResultSchema>
export type WritingCommand = WritingInput['command']

export interface OutlineNode {
  heading: string
  points: string
  assets: string[]
}
export interface Outline {
  title: string
  audience: string
  angle: string
  nodes: OutlineNode[]
}
export const newNode = (): OutlineNode => ({ heading: '', points: '', assets: [] })
export function mediaLink(name: string) {
  const file = encodeURIComponent(name).replaceAll('(', '%28').replaceAll(')', '%29')
  const label = name.replaceAll('[', '\\[').replaceAll(']', '\\]')
  return (assetKind(name) === 'video' ? '' : '!') + '[' + label + '](./' + file + ')'
}
export function outlineMarkdown(outline: Outline) {
  const { title, audience, angle, nodes } = outline
  return (
    [
      '# ' + title,
      '',
      '- 目标读者：' + audience,
      '- 核心切入角度：' + angle,
      ...nodes.flatMap((n) => [
        '',
        '## ' + n.heading,
        ...n.points.split('\n').map((p) => '- ' + p),
        ...n.assets.map(mediaLink),
      ]),
    ].join('\n') + '\n'
  )
}
// Only round-trip the structured format. Never silently discard unfamiliar Markdown.
export function parseOutline(markdown: string): Outline | undefined {
  const normalized = markdown.replaceAll('\r\n', '\n')
  const [first, , audience, angle, ...lines] = normalized.split('\n')
  if (
    !first.startsWith('# ') ||
    !audience?.startsWith('- 目标读者：') ||
    !angle?.startsWith('- 核心切入角度：')
  )
    return
  const nodes: OutlineNode[] = []
  for (const line of lines) {
    if (!line) continue
    if (line.startsWith('## ')) {
      nodes.push({ ...newNode(), heading: line.slice(3) })
      continue
    }
    const node = nodes.at(-1)
    if (!node) return
    if (line.startsWith('- ')) node.points += line.slice(2) + '\n'
    else {
      const match = line.match(/\]\(\.\/([^/]+)\)$/)
      if (!match) return
      try {
        const name = decodeURIComponent(match[1])
        if (!assetNameSchema.safeParse(name).success || !assetKind(name)) return
        node.assets.push(name)
      } catch {
        return
      }
    }
  }
  nodes.forEach((n) => {
    n.points = n.points.slice(0, -1)
  })
  const outline = {
    title: first.slice(2),
    audience: audience.slice('- 目标读者：'.length),
    angle: angle.slice('- 核心切入角度：'.length),
    nodes,
  }
  return outlineMarkdown(outline) === normalized ? outline : undefined
}
export function bodyFramework(outline: Outline) {
  return (
    [
      '# ' + outline.title,
      ...outline.nodes.flatMap((n) => ['## ' + n.heading, n.points, ...n.assets.map(mediaLink)]),
    ].join('\n\n') + '\n'
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function schedule(content: string) {
  const value: unknown = JSON.parse(content)
  // Versioned plans must pass the same validation as S02. Legacy lists are read-only.
  if (isRecord(value) && 'version' in value) topicPlanSchema.parse(value)
  const rows = isRecord(value)
    ? (value.scheduled ?? value.scheduledTopics ?? value.topics ?? value.themes)
    : value
  if (!Array.isArray(rows)) throw Error('排期格式不正确')
  const topics: WritingTopic[] = []
  for (const row of rows) {
    if (!isRecord(row)) continue
    const feature = row.feature ?? row.featureFolder ?? row.featureId ?? row.folder
    const topic = topicSchema.safeParse({
      id: scheduledWritingId(String(row.id ?? row.topicId ?? row.title)),
      title: row.title,
      scheduled: true,
      featureFolder: feature || undefined,
      date: row.date ?? row.scheduledDate,
      angle: row.angle,
    })
    if (topic.success) topics.push(topic.data)
  }
  const selected =
    isRecord(value) && typeof value.draftTopicId === 'string'
      ? scheduledWritingId(value.draftTopicId)
      : undefined
  return {
    topics,
    skipped: rows.length - topics.length,
    selected: topics.find((t) => t.id === selected)?.id,
  }
}

export function mergeWritingTopics(index: WritingIndex, plan?: string, unreadable = false) {
  // Scheduled topics are read-only. Keep a fallback only for ones that already own a folder.
  const topics = new Map<string, WritingTopic>()
  const owners = new Set(index.drafts.map((d) => d.topicId))
  for (const topic of index.topics) {
    if (!topic.scheduled) topics.set(topic.id, topic)
    else if (owners.has(topic.id)) {
      // A removed schedule no longer supplies a date, but never orphan the user's files.
      topics.set(topic.id, { ...topic, scheduled: false, date: undefined })
    }
  }
  let warning: string | undefined
  let selected: string | undefined
  try {
    if (unreadable) throw Error()
    if (plan !== undefined) {
      const result = schedule(plan)
      selected = result.selected
      for (const topic of result.topics) topics.set(topic.id, topic)
      if (result.skipped) warning = '部分排期主题格式无效，已跳过。'
    }
  } catch {
    warning = '无法读取宣发/选题与排期.json，请检查格式与目录权限。'
  }
  return { topics, warning, selected }
}
export function initialOutline(topic: WritingTopic) {
  return outlineMarkdown({
    title: topic.title,
    audience: '',
    angle: topic.angle?.replace(/[\r\n]+/g, ' ') ?? '',
    nodes: [newNode()],
  })
}
export function writingFolder(topic: WritingTopic, uuid: string) {
  const slug = Array.from(topic.title.replace(/[/\\:*?"<>|.\s]+/gu, '-'))
    .slice(0, 36)
    .join('')
  const folder = slug + '-' + uuid.slice(0, 8)
  return folder
}
