import { createHash, randomUUID } from 'node:crypto'
import { open, type FileHandle } from 'node:fs/promises'
import { constants } from 'node:fs'
import { inlineChars, projectConversationJson, quotedParts } from '../../shared/conversation-json'
import { CONVERSATION_IPC_BYTES } from '../../shared/ipc/workspace-state'
import {
  parseAssembledConversation,
  workspaceStateConversationValueSchema,
} from '../../shared/ipc/workbench-contract'

const BLOCK = 256 * 1024
type Source = { path: string; version: string } | { handle: FileHandle }
async function version(handle: FileHandle) {
  const s = await handle.stat({ bigint: true })
  if (!s.isFile()) throw Error('会话文件无效')
  return [s.dev, s.ino, s.size, s.mtimeNs].join('/')
}

// Keep an incomplete JSON escape for the next block, including a possible
// partial unicode escape. TextDecoder already holds incomplete UTF-8 sequences.
function safeEnd(text: string) {
  const slash = text.lastIndexOf('\\')
  if (slash < 0 || slash < text.length - 5) return text.length
  let first = slash
  while (first && text[first - 1] === '\\') first--
  if ((slash - first) % 2) return text.length
  return slash === text.length - 1 || text[slash + 1] === 'u' ? slash : text.length
}
async function* readParts(handle: FileHandle, start: number, bytes: number) {
  const buffer = Buffer.alloc(Math.min(BLOCK, bytes))
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let tail = ''
  while (bytes > 0) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, bytes), start)
    if (!bytesRead) throw Error('会话文件读取中断')
    start += bytesRead
    bytes -= bytesRead
    const text = tail + decoder.decode(buffer.subarray(0, bytesRead), { stream: bytes > 0 })
    const cut = bytes ? safeEnd(text) : text.length
    tail = text.slice(cut)
    yield text.slice(0, cut)
  }
}

// Only this module can create ranges. No IPC value or on-disk object supplies
// file names, offsets or an instruction to splice unvalidated JSON.
export class ConversationText {
  readonly #source: Source
  constructor(
    source: Source,
    readonly offset: number,
    readonly bytes: number,
    readonly chars: number,
    private readonly digest: string,
  ) {
    this.#source = source
  }
  async *parts() {
    const source = this.#source
    const handle =
      'handle' in source
        ? source.handle
        : await open(source.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      if ('version' in source && source.version !== (await version(handle)))
        throw Error('会话文件已变化，请重新读取')
      const hash = createHash('sha256')
      for await (const part of readParts(handle, this.offset, this.bytes)) {
        hash.update(part)
        yield part
      }
      if (hash.digest('hex') !== this.digest) throw Error('会话文件校验失败')
    } finally {
      if ('path' in source) await handle.close()
    }
  }
  async text() {
    let result = ''
    for await (const part of this.parts()) result += decodePart(part)
    return result
  }
}

export function decodePart(part: string): string {
  try {
    return JSON.parse('"' + part + '"') as string
  } catch {
    throw new SyntaxError('会话文本编码错误')
  }
}

function closingQuote(text: string, start: number) {
  let i = text.indexOf('"', start)
  while (i >= 0) {
    let j = i
    while (j > start && text[j - 1] === '\\') j--
    if ((i - j) % 2 === 0) return i
    i = text.indexOf('"', i + 1)
  }
  return -1
}

// Leave JSON grammar, nesting, property names and numbers to JSON.parse.
// Only long string tokens are lifted out. Their contents are syntax checked
// incrementally before a range can participate in an atomic file replacement.
export async function readConversationJson(handle: FileHandle, path?: string, defer = true) {
  const source: Source = path ? { path, version: await version(handle) } : { handle }
  const marker = randomUUID()
  const fields = new Map<string, ConversationText>()
  let structure = '',
    position = 0,
    start = -1,
    chars = 0,
    small = ''
  let hash: ReturnType<typeof createHash> | undefined
  // Object keys must stay in the skeleton, even when many short values
  // already filled the inline budget. JSON.parse still validates the grammar.
  const containers: string[] = []
  let keyExpected = false
  let inline = 0
  const size = (await handle.stat()).size
  for await (const block of readParts(handle, 0, size)) {
    let i = 0
    while (i < block.length) {
      if (start < 0) {
        const openQuote = block.indexOf('"', i)
        const end = openQuote < 0 ? block.length : openQuote + 1
        const part = block.slice(i, end)
        structure += part
        position += Buffer.byteLength(part)
        i = end
        for (const token of part) {
          if (token === '{' || token === '[') containers.push(token)
          if (token === '}' || token === ']') containers.pop()
          if (token === '{' || token === ',') keyExpected = containers.at(-1) === '{'
          if (token === ':') keyExpected = false
        }
        if (openQuote >= 0) {
          start = position
          inline = keyExpected ? Infinity : inlineChars(structure.length)
        }
        continue
      }
      const quote = closingQuote(block, i)
      const part = block.slice(i, quote < 0 ? block.length : quote)
      position += Buffer.byteLength(part)
      chars += part.length
      if (!path && keyExpected && chars > 6 * 1024) throw Error('会话字段名过长')
      if (!hash && chars > inline) {
        hash = createHash('sha256').update(small)
        decodePart(small)
        small = ''
      }
      if (hash) {
        decodePart(part)
        hash.update(part)
      } else small += part
      if (quote < 0) break
      if (hash) {
        const key = marker + fields.size
        fields.set(
          key,
          new ConversationText(source, start, position - start, chars, hash.digest('hex')),
        )
        structure += key
        hash = undefined
      } else structure += small
      structure += '"'
      position++
      start = -1
      chars = 0
      small = ''
      i = quote + 1
    }
    if (!path && (structure.length > CONVERSATION_IPC_BYTES || fields.size > 100_000))
      throw Error('会话结构超出安全范围')
  }
  if (start >= 0 || position !== size) throw new SyntaxError('会话文本不完整')
  let result: unknown
  try {
    result = JSON.parse(structure)
  } catch {
    throw new SyntaxError('会话 JSON 无效')
  }
  if (!fields.size) return path ? result : parseAssembledConversation(result)
  // Bound the structure first. Compare IDs only after materializing metadata,
  // since a long conversation ID may itself still be a temporary marker.
  if (!path) workspaceStateConversationValueSchema.parse(result)
  // Only the contents of message fields can be deferred. Resolve the
  // envelope before validating it so placeholders cannot bypass ID checks.
  const root = result as { conversation?: unknown; conversations?: Record<string, unknown> }
  const conversation = path ? root?.conversation : Object.values(root?.conversations ?? {})[0]
  const messages = (conversation as { messages?: unknown[] } | undefined)?.messages
  const selected = new Set(Array.isArray(messages) ? messages : [])
  const stack = [{ item: result, payload: false }]
  const bindings: Array<() => void> = []
  let metadataBytes = 0
  while (stack.length) {
    const { item, payload } = stack.pop()!
    if (!item || typeof item !== 'object') continue
    for (const [key, entry] of Object.entries(item)) {
      const body =
        payload || (selected.has(item) && ['content', 'rawText', 'resources'].includes(key))
      if (typeof entry === 'string' && fields.has(entry)) {
        const field = fields.get(entry)!
        fields.delete(entry)
        const record = item as Record<string, unknown>
        if (body && defer)
          bindings.push(() => {
            record[key] = field
          })
        else {
          metadataBytes += field.bytes
          if (!path && metadataBytes > CONVERSATION_IPC_BYTES) throw Error('会话元数据超出安全范围')
          record[key] = await field.text()
        }
      } else if (entry && typeof entry === 'object') stack.push({ item: entry, payload: body })
    }
  }
  if (!path) parseAssembledConversation(result)
  for (const bind of bindings) bind()
  if (fields.size) throw new SyntaxError('会话字段名无效')
  return result
}

export function projectBody(value: unknown) {
  return projectConversationJson(value, (v) => (v instanceof ConversationText ? v : undefined))
}
export function bodyChars(value: unknown) {
  const { skeleton, fields, marker } = projectBody(value)
  let length = skeleton?.length ?? 0
  for (const field of fields) {
    length -= marker.length + 2
    if (field instanceof ConversationText) length += field.chars + 2
    else for (const part of quotedParts(field)) length += part.length
  }
  return length
}

export async function writeProjectedBody(path: string, projection: ReturnType<typeof projectBody>) {
  const { skeleton, fields, marker } = projection
  const parts = skeleton.split(JSON.stringify(marker))
  if (parts.length !== fields.length + 1) throw Error('会话字段标识冲突')
  const file = await open(path, 'wx', 0o600)
  try {
    await file.writeFile(parts[0]!)
    for (const [index, field] of fields.entries()) {
      if (typeof field === 'string') {
        for (const piece of quotedParts(field)) await file.writeFile(piece)
      } else {
        await file.writeFile('"')
        for await (const piece of field.parts()) await file.writeFile(piece)
        await file.writeFile('"')
      }
      await file.writeFile(parts[index + 1]!)
    }
    await file.sync()
  } finally {
    await file.close()
  }
}
