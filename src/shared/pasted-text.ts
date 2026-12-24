// Text travels with the existing draft, queue and transcript. Neither remote transport
// can dereference a local path. Keep each original readable, including trailing blanks.
export interface PastedTextFile {
  id: number
  text: string
}

export function pastedTextName(id: number): string {
  return id === 1 ? '粘贴文本.txt' : `粘贴文本-${id}.txt`
}

export function pastedTextStats(text: string) {
  let chars = 0
  let lines = text ? 1 : 0
  let previous = ''
  for (const char of text) {
    chars++
    if (char === '\r' || (char === '\n' && previous !== '\r')) lines++
    previous = char
  }
  return { chars, lines }
}

export function isLongPaste(text: string): boolean {
  if (text.length >= 4000) return true // even if every code point is a surrogate pair
  const { chars, lines } = pastedTextStats(text)
  return chars >= 2000 || lines >= 40
}

const footer = '\n【文本附件结束 · '
const heading = (id: number) => `【附件：${pastedTextName(id)}】\n`

export function withPastedText(body: string, files: PastedTextFile[]): string {
  if (!files.length) return body
  const parts = body ? [body] : []
  for (const file of files) parts.push(heading(file.id) + file.text)
  // UTF-16 lengths let us walk backwards without interpreting delimiters in a log.
  return parts.join('\n\n') + footer + files.map((f) => f.id + ':' + f.text.length).join(',') + '】'
}

export function parsePastedText(value: string): { body: string; files: PastedTextFile[] } {
  const plain = { body: value, files: [] }
  if (!value.endsWith('】')) return plain
  let end = value.lastIndexOf(footer)
  if (end < 0) return plain
  const records = value.slice(end + footer.length, -1).split(',')
  const files: PastedTextFile[] = []
  let nextId = Number.MAX_SAFE_INTEGER
  for (const record of records.reverse()) {
    const match = /^([1-9]\d{0,14}):([1-9]\d{0,14})$/.exec(record)
    if (!match) return plain
    const id = Number(match[1])
    const start = end - Number(match[2])
    const label = heading(id)
    const offset = start - label.length
    if (id >= nextId || offset < 0 || !value.startsWith(label, offset)) return plain
    const text = value.slice(start, end)
    if (!isLongPaste(text)) return plain
    files.push({ id, text })
    nextId = id
    if (offset && (offset < 2 || value.slice(offset - 2, offset) !== '\n\n')) return plain
    end = offset ? offset - 2 : 0
  }
  return { body: value.slice(0, end), files: files.reverse() }
}

export function userCopyText(value: string): string {
  const { body, files } = parsePastedText(value)
  return files.length
    ? [...(body ? [body] : []), ...files.map((file) => file.text)].join('\n\n')
    : value
}

export function messageSummary(value: string): string {
  const { body, files } = parsePastedText(value)
  return body.trim() || !files.length ? body : files.map((f) => pastedTextName(f.id)).join('、')
}

// A thread list may only include the start of a message. Recognize a complete first
// heading for its title only. Never reconstruct a file from an incomplete preview.
export function threadPreviewSummary(value: string): string {
  const summary = messageSummary(value)
  if (summary !== value || !value.startsWith('【附件：')) return summary
  const number = /^【附件：粘贴文本-(\d{1,15})\.txt】/.exec(value)?.[1]
  const id = number ? Number(number) : 1
  return value.startsWith(heading(id)) ? pastedTextName(id) : value
}

// Status labels, inline image counts, @ completions and appended context belong to the body
// only. Anything after the closing line would turn the attachments back into plain text.
export function editPastedTextBody(value: string, edit: (body: string) => string): string {
  const { body, files } = parsePastedText(value)
  return withPastedText(edit(body), files)
}
