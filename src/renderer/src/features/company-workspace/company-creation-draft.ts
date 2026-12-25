import { z } from 'zod'
import { PLATFORM_SPECS, type CreationPlatformId } from './company-creation-core'

/**
 * 创作页的未定稿内容：每次改动立即同步写到本机，离开页面、刷新或重启后原样恢复。
 * 按工作空间路径区分。这里只是未提交的编辑现场，正式稿件仍是工作空间里的 Markdown 文件。
 */
const PREFIX = 'cclink.companyCreation.'

const ids = PLATFORM_SPECS.map((s) => s.id) as [CreationPlatformId, ...CreationPlatformId[]]
const fieldsSchema = z.object({
  title: z.string(),
  summary: z.string(),
  tags: z.array(z.string()),
})
export const candidateSchema = z.object({
  id: z.string(),
  label: z.string(),
  title: z.string(),
  body: z.string(),
})
export const suggestionsSchema = z.partialRecord(z.enum(ids), fieldsSchema)

const draftSchema = z.object({
  title: z.string().catch(''),
  pointsText: z.string().catch(''),
  sourcePath: z.string().catch(''),
  picked: z.array(z.string()).catch([]),
  body: z.string().catch(''),
  checked: z.array(z.enum(ids)).catch([]),
  fields: z.record(z.string(), fieldsSchema).catch({}),
  candidates: z.array(candidateSchema).catch([]),
  candidatesOrigin: z.enum(['agent', 'template']).catch('template'),
  suggestions: suggestionsSchema.catch({}),
  /** 最近一次已收进来的 Agent 任务，避免重复收取。 */
  takenJobId: z.string().catch(''),
})

export type CreationDraft = z.infer<typeof draftSchema>

export const emptyDraft = (): CreationDraft => draftSchema.parse({})

/** 单个字段损坏只丢该字段，其余照常恢复。 */
export function loadCreationDraft(root: string): CreationDraft {
  return draftSchema.safeParse(readStored('draft', root)).data ?? emptyDraft()
}

export function saveCreationDraft(root: string, draft: CreationDraft): boolean {
  return writeStored('draft', root, draft)
}

export function readStored(kind: 'draft' | 'job', root: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(`${PREFIX}${kind}:${root}`) ?? 'null')
  } catch {
    return null
  }
}

/** 返回是否写入成功；空间不足等失败由调用方告诉用户。 */
export function writeStored(kind: 'draft' | 'job', root: string, value: unknown): boolean {
  try {
    const key = `${PREFIX}${kind}:${root}`
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}
