import { z } from 'zod'
import { sanitizeDiagnosticText } from '../diagnostics'

/**
 * Owner memory (ADR 0040): what an Owner remembers across affairs. Rules change later behaviour and
 * need the user's confirmation; facts take effect at once and can be removed. Work state, secrets
 * and permissions never belong here.
 */
export const memoryKind = z.enum(['rule', 'fact'])
export type MemoryKind = z.infer<typeof memoryKind>
export const memoryTrust = z.enum(['user', 'external'])
export const memoryEntry = z.object({
  id: z.string().regex(/^M-\d{1,6}$/),
  kind: memoryKind,
  text: z.string().max(300),
  status: z.enum(['pending', 'active', 'removed']),
  trust: memoryTrust,
  /** Where it came from: an affair id and a short note, never content from outside. */
  source: z.object({ affairId: z.string().uuid().nullable(), note: z.string().max(120) }),
  version: z.number().int().positive(),
  createdAt: z.number(),
  updatedAt: z.number(),
})
export type MemoryEntry = z.infer<typeof memoryEntry>
export const memoryProposal = z.object({
  kind: memoryKind,
  text: z.string().trim().min(1).max(300),
  trust: memoryTrust,
  source: z.object({ affairId: z.string().uuid().nullable(), note: z.string().max(120) }),
})
export type MemoryProposal = z.infer<typeof memoryProposal>
export type MemoryInjection = { text: string; used: Array<{ id: string; version: number }> }

const KEY_LIKE =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[abp]-[A-Za-z0-9-]{10,})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/
/** Memory grants nothing: anything that reads as a permission is refused (ADR 0040 §3). */
const GRANT_LIKE =
  /(以后|今后|之后|一律|都|总是)\s*(可以|允许|无需|不用|不必)\s*(你\s*)?(直接|自动)?\s*(确认|询问|问我|批准|经我同意)?.{0,6}(发布|发送|付款|支付|删除|提交|执行脚本|运行脚本|提权)|(给你|授予你?|向你)(授权|权限)|权限级别|完全访问|代批/

/** Why a proposal cannot be remembered, or null when it can. */
export function memoryRejection(text: string): string | null {
  if (
    KEY_LIKE.test(text) ||
    sanitizeDiagnosticText(text, Math.max(text.length, 10_000)).includes('[REDACTED]')
  )
    return '看起来包含密钥或凭证，记忆里不存秘密'
  if (GRANT_LIKE.test(text)) return '记忆不能授予权限；权限只能在 Bot 看板里由你修改'
  return null
}

export const MEMORY_TIDY_THRESHOLD = 20
export const memoryTidyChange = z
  .object({
    action: z.enum(['merge', 'rewrite', 'delete']),
    ids: z.array(memoryEntry.shape.id).min(1).max(100),
    text: z.string().trim().max(300),
  })
  .strict()
export type MemoryTidyChange = z.infer<typeof memoryTidyChange>
export interface MemoryTidyPlan {
  token: string
  changes: MemoryTidyChange[]
}
