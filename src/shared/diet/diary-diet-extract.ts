import { z } from 'zod'

/** 一次提取请求里的日记数；页面按这个分批，边提取边显示。 */
export const DIET_EXTRACT_BATCH = 8

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export const dietExtractInputSchema = z
  .object({
    workspacePath: z.string().min(1).max(4096),
    diaries: z
      .array(z.object({ date: day, path: z.string().min(1).max(1024) }).strict())
      .min(1)
      .max(DIET_EXTRACT_BATCH),
    /** 用户点了「再试一次」：重新处理上次失败的日记。 */
    retry: z.boolean(),
  })
  .strict()
export type DietExtractInput = z.infer<typeof dietExtractInputSchema>

/** 日记正文里写到的饮食；text 只由日记原文片段组成。 */
export interface DietExtractRow {
  diaryDate: string
  date: string
  text: string
}
export interface DietExtractResult {
  rows: DietExtractRow[]
  /** 没能提取时的原因；已有的 rows 仍然有效。 */
  error?: string
}
