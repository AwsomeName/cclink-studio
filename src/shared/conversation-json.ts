// Keep the normal JSON layout. Long strings are emitted between bounded
// structural pieces, so neither JSON.stringify nor TextEncoder sees the body.
export function inlineChars(structureChars: number) {
  return structureChars > 1024 * 1024 ? 64 : 4096
}
export const TEXT_SLICE = 128 * 1024

export function* quotedParts(text: string): Generator<string> {
  yield '"'
  for (let i = 0; i < text.length; ) {
    let end = Math.min(text.length, i + TEXT_SLICE)
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
    yield JSON.stringify(text.slice(i, end)).slice(1, -1)
    i = end
  }
  yield '"'
}

export function projectConversationJson<T = never>(
  value: unknown,
  select?: (entry: unknown) => T | undefined,
) {
  const fields: (T | string)[] = []
  let marker = ''
  let inline = 0
  const skeleton = JSON.stringify(value, (_key, entry: unknown) => {
    if (typeof entry === 'string' && entry.length <= inlineChars(inline)) {
      inline += entry.length
      return entry
    }
    const field = typeof entry === 'string' ? entry : select?.(entry)
    if (field === undefined) return entry
    marker ||= crypto.randomUUID()
    fields.push(field)
    return marker
  })
  return { skeleton, fields, marker }
}

export function* conversationJsonParts(value: unknown) {
  const { skeleton, fields, marker } = projectConversationJson(value)
  if (!fields.length) {
    yield skeleton
    return
  }
  const pieces = skeleton.split(JSON.stringify(marker))
  if (pieces.length !== fields.length + 1) throw Error('会话字段标识冲突')
  yield pieces[0]!
  for (const [index, field] of fields.entries()) {
    yield* quotedParts(field)
    yield pieces[index + 1]!
  }
}
