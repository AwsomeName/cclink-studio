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

export const videoSettingsSchema = z
  .object({
    kind: z.enum(['footage', 'outline']),
    platforms: targets,
    mutedCopy: z.boolean(),
    sourceSeconds: z.number().min(0.1).max(86400).optional(),
    coverAt: z.number().min(0).max(86400).optional(),
    selectedScene: z.number().int().min(0).max(99),
    stage: z.enum(['storyboard', 'edit']),
  })
  .strict()
export type VideoSettings = z.infer<typeof videoSettingsSchema>
export const clipSchema = z
  .object({
    start: z.number().finite().min(0).max(86400),
    locked: z.boolean(),
    focus: z.number().min(0).max(1),
  })
  .strict()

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

export function videoAspects(platforms: VideoSettings['platforms']) {
  return [
    ...new Set(
      platforms.map((platform) =>
        platform === 'bilibili' || platform === 'web' ? ('16:9' as const) : ('9:16' as const),
      ),
    ),
  ]
}
