import { z } from 'zod'

const targets = z
  .array(z.enum(['bilibili', 'douyin', 'wechat-video', 'xiaohongshu', 'web']))
  .min(1)
  .max(5)
  .refine((values) => new Set(values).size === values.length)
const path = z.string().min(1).max(4096)
export const videoStartSchema = z
  .object({
    workspacePath: path,
    title: z.string().trim().min(1).max(120),
    parent: z.string().trim().min(1).max(1024),
    platforms: targets,
    mutedCopy: z.boolean(),
    materials: z.array(path).max(40),
    start: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('empty') }).strict(),
      z.object({ kind: z.literal('footage'), path }).strict(),
      z
        .object({
          kind: z.literal('outline'),
          sections: z.array(z.string().trim().min(1).max(1000)).min(1).max(100),
        })
        .strict(),
    ]),
  })
  .strict()
export type VideoStart = z.infer<typeof videoStartSchema>

export const regionSchema = z.enum(['画面', '工作区', '检查栏', '对话', '输入区'])
export const cueSchema = z
  .object({
    at: z.number().finite().min(0).max(86400),
    text: z.string().trim().min(1).max(120),
    region: regionSchema,
    checked: z.boolean().default(false),
  })
  .strict()
export type VideoCue = z.infer<typeof cueSchema>
const percent = z.number().finite().min(0).max(100)
const boxSchema = z
  .object({ left: percent, top: percent, right: percent, bottom: percent })
  .strict()
  .refine((b) => b.right - b.left >= 2 && b.bottom - b.top >= 2, '请留出有效的画面范围')
export const frameSchema = z
  .object({ box: boxSchema, split: percent.optional(), mask: boxSchema.optional() })
  .strict()
  .refine(
    (f) => f.split === undefined || (f.split >= f.box.left + 5 && f.split <= f.box.right - 5),
    '分栏线应在画面内',
  )
export type VideoFrame = z.infer<typeof frameSchema>
export const fullFrame: VideoFrame = { box: { left: 0, top: 0, right: 100, bottom: 100 } }
export function frameRegions(f: VideoFrame, portrait: boolean) {
  const b = f.box
  if (!portrait || !f.split) return [b]
  return [
    { ...b, right: f.split },
    { ...b, left: f.split },
  ]
}

export const readingSchema = z
  .object({
    at: z.number().finite().min(0).max(86400),
    label: z.string().trim().min(1).max(32),
    value: z
      .string()
      .trim()
      .regex(/^-?\d{1,15}(?:\.\d+)?$/),
  })
  .strict()
export type VideoReading = z.infer<typeof readingSchema>

// Time is measured from the evidence frame, never from the preceding cut.
export function readingSeconds(text: string) {
  const weight = Array.from(text.replace(/\s/g, '')).reduce(
    (n, c) => n + (/[\x00-\x7f]/.test(c) ? 0.6 : 1),
    0,
  )
  return Math.max(1.5, Math.ceil((weight * 10) / 7) / 10)
}

type CaptionScene = Pick<
  import('./media-project-types').MediaProjectScene,
  'clip' | 'durationSeconds' | 'subtitle' | 'assetId'
>

// The checker and the SRT writer must use the same visible intervals (including the end card).
export function captionIntervals(scene: CaptionScene, cta = '') {
  const start = scene.clip?.start ?? 0
  const events = [{ at: start, text: scene.subtitle }, ...(scene.clip?.cues ?? [])]
  return events.flatMap((cue, i) => {
    const end = events[i + 1]?.at ?? start + scene.durationSeconds
    const text = [cue.text.trim(), cta.trim()].filter(Boolean).join('\n')
    return text && end > cue.at ? [{ at: cue.at, end, text }] : []
  })
}

function coversReading(cue: VideoCue, reading: VideoReading) {
  return (
    cue.at === reading.at &&
    cue.text
      .split(/[，,。；;、\n]/)
      .some(
        (clause) =>
          clause.includes(reading.label) &&
          (clause.match(/-?\d+(?:\.\d+)?/g) ?? []).some((v) => v === reading.value),
      )
  )
}
export function checkCaptions(
  scenes: CaptionScene[],
  readings: VideoReading[],
  sourceId: string | undefined,
  cta = '',
) {
  const problems = scenes.flatMap((scene, i) =>
    captionIntervals(scene, i === scenes.length - 1 ? cta : '').flatMap(({ at, end, text }) => {
      const minimum = readingSeconds(text)
      return end - at + 1e-6 < minimum
        ? [{ at, minimum, end: Math.ceil((at + minimum - 1e-6) * 10) / 10 }]
        : []
    }),
  )
  const missing = readings.filter(
    (r) =>
      !scenes.some(
        (s) =>
          s.clip &&
          s.assetId === sourceId &&
          r.at >= s.clip.start &&
          r.at < s.clip.start + s.durationSeconds &&
          s.clip.cues?.some((c) => coversReading(c, r)),
      ),
  )
  return { problems, missing }
}
export const videoOutlineChapterSchema = z
  .object({
    id: z.string().min(1).max(64),
    title: z.string().trim().min(1).max(160),
    summary: z.string().max(1200).optional(),
    sceneIds: z.array(z.string().min(1).max(64)).max(100).optional(),
  })
  .strict()
export type VideoOutlineChapter = z.infer<typeof videoOutlineChapterSchema>

export const videoOutlineSchema = z
  .object({
    source: z.enum(['ai-inferred', 'user-authored']),
    goal: z.string().max(600).optional(),
    chapters: z.array(videoOutlineChapterSchema).max(50),
  })
  .strict()
export type VideoOutline = z.infer<typeof videoOutlineSchema>

export const videoSettingsSchema = z
  .object({
    kind: z.enum(['footage', 'outline']),
    platforms: targets,
    mutedCopy: z.boolean(),
    frame: frameSchema.optional(),
    ambient: z.boolean().optional(),
    audioMuted: z.boolean().optional(),
    bgmMuted: z.boolean().optional(),
    summary: z.string().max(1200).optional(),
    readings: z.array(readingSchema).max(40).optional(),
    reviewTimes: z.array(z.number().finite().min(0).max(86400)).max(48).optional(),
    sourceSeconds: z.number().min(0.1).max(86400).optional(),
    coverAt: z.number().min(0).max(86400).optional(),
    selectedScene: z.number().int().min(0).max(99),
    stage: z.enum(['storyboard', 'edit']),
    activeVersionId: z.string().min(1).max(64).optional(),
    viewMode: z.enum(['video', 'outline']).optional(),
    outline: videoOutlineSchema.optional(),
  })
  .strict()
export type VideoSettings = z.infer<typeof videoSettingsSchema>
export const clipSchema = z
  .object({
    start: z.number().finite().min(0).max(86400),
    locked: z.boolean(),
    cues: z.array(cueSchema).max(30).optional(),
    reason: z.string().max(200).optional(),
    focus: z.number().min(0).max(1),
    audioMuted: z.boolean().optional(),
  })
  .strict()

// Source timestamps stay absolute. A cue on a split belongs only to the right clip.
export function trimClip(clip: z.infer<typeof clipSchema>, start: number, end: number) {
  return { ...clip, start, cues: clip.cues?.filter((c) => c.at >= start && c.at < end - 1e-8) }
}

export function videoFolderName(title: string) {
  return (
    title
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+/, '')
      .slice(0, 60)
      .trim() || '未命名视频'
  )
}

export function nextVideoFolder(parent: string, title: string, exists: (key: string) => boolean) {
  const base = parent + '/' + videoFolderName(title)
  let path = base
  for (let index = 2; exists(path); index++) path = base + '-' + index
  return path
}

export function platformAspectRatio(platform: VideoSettings['platforms'][number]): '16:9' | '9:16' {
  return platform === 'bilibili' || platform === 'web' ? '16:9' : '9:16'
}

export function videoAspects(platforms: VideoSettings['platforms']) {
  return [...new Set(platforms.map((platform) => platformAspectRatio(platform)))]
}

export const previewSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('open'),
      workspacePath: path,
      projectId: z.string().uuid(),
      assetId: z.string().uuid(),
    })
    .strict(),
  z.object({ action: z.literal('close'), id: z.string().uuid() }).strict(),
])
export type PreviewInput = z.infer<typeof previewSchema>
export type PreviewResult = { id: string; url: string } | null

export const videoVoiceSchema = z
  .object({
    workspacePath: path,
    projectId: z.string().uuid(),
    expectedRevision: z.number().int().positive(),
    versionId: z.string().min(1).max(64).optional(),
  })
  .strict()
export type VideoVoiceInput = z.infer<typeof videoVoiceSchema>
