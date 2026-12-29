import { sanitizeDiagnosticText } from './diagnostics'

export function unwrapRemoteIpcErrorMessage(error: unknown): string {
  let message = error instanceof Error ? error.message : String(error)
  const wrapper =
    /^((?:发送失败|任务失败|上下文压缩失败)[:：]\s*)?Error invoking remote method '[^']+':\s*(?:[A-Za-z0-9_]*Error:\s*)?/
  while (wrapper.test(message)) message = message.replace(wrapper, '$1')
  // Redact before truncating or persisting. Handle the two-word authorization
  // value before the generic assignment scrubber consumes its scheme.
  return sanitizeDiagnosticText(
    message
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
      .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[REDACTED]@'),
    Number.MAX_SAFE_INTEGER,
  )
}

// Keep an unchanged typed error intact. Rebuild unsafe messages without the original stack or cause.
export function sanitizedAgentError(error: unknown): Error {
  const message = unwrapRemoteIpcErrorMessage(error)
  if (!(error instanceof Error)) return Error(message)
  if (error.message === message) return error
  const safe = new Error(message)
  if ('code' in error) Object.assign(safe, { code: error.code })
  return safe
}
