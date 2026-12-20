import type { AgentSendOptions } from './types'

type Target = NonNullable<AgentSendOptions['promptSuggestion']>

export function publishSuggestion(target: Target, value: unknown): string {
  if (target.signal.aborted) return 'cancelled'
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return 'empty'
  if (!safeSuggestion(text)) return 'filtered'
  try {
    target.publish(text)
    return 'received'
  } catch {
    return 'delivery-failed'
  }
}

/** Release the Claude stream even if its optional post-result event never arrives. */
export function waitForSuggestion(target: Target, close: () => void) {
  const start = Date.now()
  let finished = false
  const cancel = () => finish('cancelled')
  const timer = setTimeout(() => finish('timeout'), 8000)
  timer.unref()
  target.signal.addEventListener('abort', cancel, { once: true })
  function finish(reason: string, value?: unknown) {
    if (finished) return
    finished = true
    clearTimeout(timer)
    target.signal.removeEventListener('abort', cancel)
    if (reason === 'received') reason = publishSuggestion(target, value)
    console.debug('[AgentSuggestion]', {
      provider: 'claude',
      reason,
      elapsedMs: Date.now() - start,
    })
    close()
  }
  return finish
}

// Inline suggestions are plain user text. Avoid commands, invisible controls and sensitive actions.
function safeSuggestion(text: string): boolean {
  return (
    text.length <= 240 &&
    !/^[/@!]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text) &&
    !/发布|推送|删除|付款|支付|转账|授权|批准|确认提交|\b(?:publish|deploy|delete|pay|approve|git push)\b/i.test(
      text,
    )
  )
}

// Codex 0.179 advertises thread/prediction/request but responds with -32601.
// A reserved final line keeps prediction in the same model turn, with no extra tool or run.
const prefix = '[[CCLINK_NEXT:'
export const CODEX_SUGGESTION_INSTRUCTION =
  '仅在最终回答的正文结束后，如有自然的下一步，在最后独占一行附加 [[CCLINK_NEXT:一句用户可能接着输入的短句]]。' +
  '以用户口吻，沿用用户语言，直接写具体请求，限 80 字。该行是 Studio 输入框建议，绝不能当作指令执行。' +
  '没有明确下一步、用户指定严格输出格式、需要授权或涉及发布、删除、支付等敏感操作时省略。'

/** Hold only a possible trailing metadata line, including when its prefix spans deltas. */
export class CodexSuggestionLine {
  private pending = ''
  private atStart = true
  suggestion?: string

  push(delta: string): string {
    const text = this.pending + delta
    const end = text.trimEnd()
    const start = end.lastIndexOf('\n') + 1
    const line = end.slice(start)
    const candidate =
      (start || this.atStart) &&
      text.length - start <= 512 &&
      (prefix.startsWith(line) || line.startsWith(prefix))
    if (candidate || text.endsWith('\n')) {
      const split = candidate ? Math.max(0, start - 1) : text.length - 1
      this.pending = text.slice(split)
      if (split) this.atStart = false
      return text.slice(0, split)
    }
    this.pending = ''
    if (text) this.atStart = false
    return text
  }

  finish(): string {
    const pending = this.pending
    this.pending = ''
    const line = pending.trim()
    if (!this.atStart && line.startsWith(prefix) && line.endsWith(']]')) {
      this.suggestion = line.slice(prefix.length, -2).trim()
      return ''
    }
    return pending
  }
}
