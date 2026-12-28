import { sanitizeDiagnosticText } from '../../shared/diagnostics'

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
  if (GRANT_LIKE.test(text)) return '记忆不能授予权限'
  return null
}
