import { createHash, hash as digest, randomUUID } from 'node:crypto'
import { open, type FileHandle } from 'node:fs/promises'
import { constants } from 'node:fs'
import { inlineChars, projectConversationJson, quotedParts } from '../../shared/conversation-json'
import {
  CONVERSATION_IPC_BYTES,
  type ConversationReadBatch,
} from '../../shared/ipc/workspace-state'
import {
  parseAssembledConversation,
  workspaceStateConversationValueSchema,
} from '../../shared/ipc/workbench-contract'

const BLOCK = 256 * 1024
const WINDOW_BYTES = 1024 * 1024
const WINDOW_FIELDS = 512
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
async function* readParts(handle: FileHandle, start: number, bytes: number, block = BLOCK) {
  const buffer = Buffer.alloc(Math.min(block, bytes))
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
    readonly digest: string,
  ) {
    this.#source = source
  }
  private async openSource() {
    const source = this.#source
    if ('handle' in source) return source.handle
    const handle = await open(source.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      if (source.version !== (await version(handle))) throw Error('会话文件已变化，请重新读取')
      return handle
    } catch (error) {
      await handle.close()
      throw error
    }
  }
  async *parts(block = BLOCK) {
    const handle = await this.openSource()
    try {
      const hash = createHash('sha256')
      for await (const part of readParts(handle, this.offset, this.bytes, block)) {
        hash.update(part)
        yield part
      }
      if (hash.digest('hex') !== this.digest) throw Error('会话文件校验失败')
    } finally {
      if ('path' in this.#source) await handle.close()
    }
  }

  // Only coalesce ranges from the same parsed file. Traversal may run backwards
  // or skip intervening metadata. Never emit the bytes between fields.
  static async readWindow(fields: (ConversationText | string)[], start: number) {
    const first = fields[start]
    if (!(first instanceof ConversationText) || first.bytes > WINDOW_BYTES)
      throw Error('会话读取区间无效')
    let low = first.offset
    let high = low + first.bytes
    let total = first.bytes
    let end = start + 1
    while (end < fields.length && end - start < WINDOW_FIELDS) {
      const next = fields[end]!
      if (typeof next === 'string' || next.#source !== first.#source) break
      const left = Math.min(low, next.offset)
      const right = Math.max(high, next.offset + next.bytes)
      if (right - left > WINDOW_BYTES || total + next.bytes > WINDOW_BYTES) break
      low = left
      high = right
      total += next.bytes
      end++
    }
    const buffer = Buffer.allocUnsafe(high - low)
    const handle = await first.openSource()
    try {
      for (let pos = 0; pos < buffer.length; ) {
        const { bytesRead } = await handle.read(buffer, pos, buffer.length - pos, low + pos)
        if (!bytesRead) throw Error('会话文件读取中断')
        pos += bytesRead
      }
    } finally {
      if ('path' in first.#source) await handle.close()
    }
    const values: string[] = []
    for (let i = start; i < end; i++) {
      const field = fields[i] as ConversationText
      const from = field.offset - low
      const raw = buffer.subarray(from, from + field.bytes)
      if (digest('sha256', raw) !== field.digest) throw Error('会话文件校验失败')
      values.push(raw.toString('utf8'))
    }
    return values
  }

  static async *download(fields: ConversationText[]): AsyncGenerator<ConversationReadBatch> {
    for (let index = 0; index < fields.length; ) {
      const field = fields[index]!
      if (field.bytes > WINDOW_BYTES) {
        for await (const part of field.parts(WINDOW_BYTES))
          yield { parts: [{ index, text: decodePart(part) }], last: false }
        index++
      } else {
        const values = await this.readWindow(fields, index)
        const parts = values.map((raw, i) => ({ index: index + i, text: decodePart(raw) }))
        index += values.length
        yield { parts, last: false }
      }
    }
    // A streamed field checks its digest only after its final piece.
    yield { parts: [], last: true }
  }
}

export function decodePart(part: string): string {
  // A literal with neither JSON escapes nor forbidden code units already is
  // its decoded value. Escapes and invalid literals still go through JSON.parse.
  if (!/["\\\u0000-\u001f]/.test(part)) return part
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

// One bounded, single-use index for an immediate reread after a streamed merge.
// Never retain message text, project paths, handles or the JSON skeleton.
type Range = Pick<ConversationText, 'offset' | 'bytes' | 'chars' | 'digest'>
type WriteIndex = { version: string; checksum: string; size: number; ranges: Range[] }
let recentWrite: WriteIndex | undefined

async function readIndexedStructure(
  handle: FileHandle,
  size: number,
  marker: string,
  index: WriteIndex,
) {
  recentWrite = undefined
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(WINDOW_BYTES)
  const pieces: Buffer[] = []
  let i = 0
  for (let pos = 0; pos < size; ) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(size - pos, buffer.length), pos)
    if (!bytesRead) throw Error('会话文件读取中断')
    hash.update(buffer.subarray(0, bytesRead))
    const end = pos + bytesRead
    let cursor = pos
    while (cursor < end) {
      const range = index.ranges[i]
      const stop = range ? Math.min(end, range.offset) : end
      if (stop > cursor) pieces.push(Buffer.from(buffer.subarray(cursor - pos, stop - pos)))
      if (!range || stop === end) break
      if (range.offset >= pos) pieces.push(Buffer.from(marker + i))
      cursor = range.offset + range.bytes
      if (cursor <= end) i++
    }
    pos = end
  }
  // Check even the bytes skipped above. A mismatch requires the normal parser.
  if (hash.digest('hex') !== index.checksum) return
  return { structure: Buffer.concat(pieces).toString('utf8'), ranges: index.ranges }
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
  const indexed =
    'version' in source && recentWrite?.version === source.version && recentWrite.size === size
      ? await readIndexedStructure(handle, size, marker, recentWrite)
      : undefined
  if (indexed) {
    structure = indexed.structure
    for (const [i, { offset, bytes, chars, digest }] of indexed.ranges.entries())
      fields.set(marker + i, new ConversationText(source, offset, bytes, chars, digest))
    position = size
  }
  for await (const block of readParts(handle, 0, size - position)) {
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
      // Most tool results fit inside one block. Avoid allocating a streaming
      // hash and hashing an empty prefix for every such field.
      let checksum: string | undefined
      if (!hash && chars > inline && quote >= 0 && !small.length) {
        decodePart(part)
        checksum = digest('sha256', part)
      } else {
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
        checksum = hash?.digest('hex')
        hash = undefined
      }
      if (checksum) {
        const key = marker + fields.size
        fields.set(key, new ConversationText(source, start, position - start, chars, checksum))
        structure += key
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
  const metadata: ConversationText[] = []
  const targets: { record: Record<string, unknown>; key: string }[] = []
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
          metadata.push(field)
          targets.push({ record, key })
          record[key] = ''
        }
      } else if (entry && typeof entry === 'object') stack.push({ item: entry, payload: body })
    }
  }
  if (metadata.length) {
    for await (const batch of ConversationText.download(metadata)) {
      for (const { index, text } of batch.parts) {
        const { record, key } = targets[index]!
        record[key] = (record[key] as string) + text
      }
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
    const ranges: Range[] = []
    let offset = 0
    const hash =
      skeleton.length <= 1024 * 1024 &&
      fields.length <= 8192 &&
      fields.reduce((n, f) => n + (typeof f === 'string' ? f.length : f.bytes), 0) > 8 * 1024 * 1024
        ? createHash('sha256')
        : undefined
    const record = ({ bytes, chars, digest }: Omit<Range, 'offset'>) => {
      offset += Buffer.byteLength(parts[ranges.length]!) + 1
      ranges.push({ offset, bytes, chars, digest })
      offset += bytes + 1
    }
    const write = async (text: string) => {
      const bytes = Buffer.from(text)
      hash?.update(bytes)
      await file.writeFile(bytes)
    }
    // Preserve the original JSON escapes for verified disk ranges. Coalesce
    // punctuation, small values and skeleton pieces in the private staging file.
    let pending = parts[0]!
    for (let index = 0; index < fields.length; ) {
      const field = fields[index]!
      if (typeof field === 'string') {
        const checksum = hash && createHash('sha256')
        let bytes = 0
        let chars = 0
        for (const piece of quotedParts(field)) {
          // quotedParts emits the two delimiters separately. A quote in
          // content is always escaped, so cannot be a standalone delimiter.
          if (checksum && piece !== '"') {
            checksum.update(piece)
            bytes += Buffer.byteLength(piece)
            chars += piece.length
          }
          pending += piece
          if (pending.length >= BLOCK) {
            await write(pending)
            pending = ''
          }
        }
        if (checksum) record({ bytes, chars, digest: checksum.digest('hex') })
        pending += parts[++index]!
      } else if (field.bytes > WINDOW_BYTES) {
        if (hash) record(field)
        await write(pending + '"')
        for await (const piece of field.parts()) await write(piece)
        pending = '"' + parts[++index]!
      } else {
        const values = await ConversationText.readWindow(fields, index)
        for (const value of values) {
          if (hash) record(fields[index] as ConversationText)
          pending += '"' + value + '"' + parts[++index]!
        }
      }
      if (pending.length >= BLOCK) {
        await write(pending)
        pending = ''
      }
    }
    if (pending) await write(pending)
    await file.sync()
    if (hash) {
      const size = offset + Buffer.byteLength(parts[fields.length]!)
      const stamp = await version(file).catch(() => undefined)
      if (stamp) recentWrite = { version: stamp, checksum: hash.digest('hex'), size, ranges }
    }
  } finally {
    await file.close()
  }
}
