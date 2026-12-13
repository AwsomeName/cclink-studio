/**
 * What a Bot conversation keeps of a turn Studio dispatched to it.
 *
 * Studio sends the runtime the whole affair context, including the plan as one JSON line of a
 * hundred thousand characters and more. The conversation record is only for people to read: the
 * runtime already received the text from the main process, and the plan lives in the affair
 * record. Keeping the full text made every save of the conversation re-serialize megabytes, so
 * the record keeps the readable instructions and replaces bulk lines with a note of what was sent.
 */

/** Lines up to this long are kept as they are. */
const MAX_KEPT_LINE = 2000
/** Messages up to this long are kept as they are. */
const MAX_KEPT_TEXT = 8000
const MAX_GOAL = 300

export function compactOwnerDispatchText(text: string): string {
  if (text.length <= MAX_KEPT_TEXT) return text
  const lines = text.split('\n').map(compactLine)
  const kept = lines.join('\n')
  if (kept.length <= MAX_KEPT_TEXT) return kept
  return kept.slice(0, MAX_KEPT_TEXT) + omitted(kept.length - MAX_KEPT_TEXT)
}

function compactLine(line: string): string {
  if (line.length <= MAX_KEPT_LINE) return line
  const json = jsonObject(line)
  if (json) {
    const goal = typeof json.goal === 'string' ? json.goal.trim() : ''
    return (
      (goal ? '交办目标：' + clip(goal, MAX_GOAL) + '\n' : '') +
      '〔交办上下文 JSON 共 ' +
      line.length.toLocaleString('en-US') +
      ' 字，已发送给 Agent，会话中不保存；完整计划见交办记录〕'
    )
  }
  return line.slice(0, MAX_KEPT_LINE) + omitted(line.length - MAX_KEPT_LINE)
}

function jsonObject(line: string): Record<string, unknown> | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null
  try {
    const value: unknown = JSON.parse(trimmed)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max) + '…'
}

function omitted(count: number): string {
  return '…〔另有 ' + count.toLocaleString('en-US') + ' 字已发送给 Agent，会话中不保存〕'
}
