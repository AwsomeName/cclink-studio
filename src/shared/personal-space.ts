import { z } from 'zod'

// IDs address React pages only. They never resolve a file, IPC channel or command.
const builtin = z.enum([
  '今天',
  '主页',
  '日记',
  '计划',
  '事务',
  '文件',
  '科技日报',
  '定时整理',
  '财务',
  '健康',
  '饮食',
  '心理',
  '记忆',
  'Git',
  '应用',
])
const page = z.union([
  builtin,
  z.custom<`custom:${string}`>(
    (v) => typeof v === 'string' && /^custom:[a-z][a-z0-9-]{0,31}$/.test(v),
  ),
])
const label = z
  .string()
  .trim()
  .min(1)
  .max(16)
  .regex(/^[\p{L}\p{N} ·_-]+$/u)
  .refine((s) => s !== '个性化')
const entry = z
  .object({
    id: page,
    label: label.optional(),
    short: label.optional(),
    note: z.string().trim().min(1).max(240).optional(),
  })
  .strict()
export const spaceSchema = z
  .object({
    version: z.literal(1),
    home: page,
    calendar: z.boolean(),
    pages: z.array(entry).min(1).max(32),
  })
  .strict()
  .superRefine(({ pages, home }, ctx) => {
    for (const p of pages) {
      if (p.id.startsWith('custom:') && !p.label)
        ctx.addIssue({ code: 'custom', message: '自定义页面需要名称' })
      if (
        p.id !== 'Git' &&
        p.id !== '文件' &&
        [p.label, p.short].some((text) => text && ['文件', '同步'].includes(text))
      )
        ctx.addIssue({ code: 'custom', message: '文件和同步是保留名称' })
    }
    const ids = new Set(pages.map((p) => p.id))
    const labels = new Set(pages.map((p) => p.label ?? p.id))
    const visible = new Set(pages.map((p) => p.short ?? p.label ?? p.id))
    if (ids.size !== pages.length || labels.size !== pages.length || visible.size !== pages.length)
      ctx.addIssue({ code: 'custom', message: '页面 id 和名称不能重复' })
    if (!ids.has(home) || ['文件', 'Git'].includes(home))
      ctx.addIssue({ code: 'custom', message: '首页必须是导航中可打开的业务页' })
    if (
      pages.some(
        (p) =>
          ['文件', 'Git'].includes(p.id) &&
          (p.note ||
            p.short ||
            (p.label !== undefined && p.label !== (p.id === 'Git' ? '同步' : '文件'))),
      )
    )
      ctx.addIssue({ code: 'custom', message: '文件和同步的名称由 Studio 提供' })
  })
export type SpaceLayout = z.infer<typeof spaceSchema>
export type SpacePage = SpaceLayout['pages'][number]
