import { z } from 'zod'

export const dietKinds = ['水果', '蔬菜'] as const
export type DietKind = (typeof dietKinds)[number]

export interface DietItem {
  kind: DietKind
  name: string
  reason: string
  pick: string
}

export interface DietRecommendation {
  day: string
  timezone: string
  generatedAt: string
  items: DietItem[]
}

export interface DietToday {
  day: string
  timezone: string
  recommendation: DietRecommendation | null
  error?: string
}

export type DietResult<T> = { success: true; data: T } | { success: false; error: string }

/** Matches currency amounts like `3.5元`, `5 块`, `10块钱`, `¥9.9`, `12 ¥`, `5 rmb`. */
export const dietPricePattern = /(?:[¥￥]\s*\d|\d+(?:\.\d+)?\s*(?:元|块钱?|¥|￥|rmb))/i

const cleanText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !/[\u0000-\u001f]/.test(s), '不能包含控制字符')
    .refine((s) => !dietPricePattern.test(s), '不能包含价格数字')

export const dietItemSchema: z.ZodType<DietItem> = z.object({
  kind: z.enum(dietKinds),
  name: cleanText(12),
  reason: cleanText(60),
  pick: cleanText(60),
})

export const dietItemsSchema = z
  .array(dietItemSchema)
  .length(5)
  .refine(
    (items) =>
      items.filter((item) => item.kind === '水果').length === 3 &&
      items.filter((item) => item.kind === '蔬菜').length === 2,
    '须恰好包含 3 种水果和 2 种蔬菜',
  )
  .refine(
    (items) => new Set(items.map((item) => item.name)).size === items.length,
    '推荐名称不能重复',
  )

export const dietRecommendationSchema: z.ZodType<DietRecommendation> = z
  .object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    timezone: z.string().min(1).max(128),
    generatedAt: z.string().min(1).max(64),
    items: dietItemsSchema,
  })
  .strict()

const workspacePathSchema = z.string().min(1).max(4096)

export const dietWorkspaceInputSchema = z
  .object({
    workspacePath: workspacePathSchema,
  })
  .strict()
export type DietWorkspaceInput = z.infer<typeof dietWorkspaceInputSchema>

export const dietRecommendInputSchema = z
  .object({
    workspacePath: workspacePathSchema,
    refresh: z.boolean(),
  })
  .strict()
export type DietRecommendInput = z.infer<typeof dietRecommendInputSchema>
