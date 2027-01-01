import { createHash, hash as digest, randomUUID } from 'node:crypto'
import { copyFile, open, rm, truncate, type FileHandle } from 'node:fs/promises'
import { constants } from 'node:fs'
import { inlineChars, projectConversationJson, quotedParts } from '../../shared/conversation-json'
import {
  CONVERSATION_IPC_BYTES,
  type ConversationReadBatch,
} from '../../shared/ipc/workspace-state'
import {
  parseAssembledConversation,
  streamedConversationSchema,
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

// Bounded indexes of recent streamed writes, for the reread and the tail-only
// rewrite of the next save. Several long conversations can be saving in turn.
// Never retain message text, project paths, handles or the JSON skeleton.
type Range = Pick<ConversationText, 'offset' | 'bytes' | 'chars' | 'digest'>
/** `chain` identifies every byte of the file before `offset`, which follows `fields` fields. */
type Mark = { fields: number; offset: number; chain: string }
type WriteIndex = {
  version: string
  /** One digest per WINDOW_BYTES, so an unchanged prefix keeps its digests. */
  blocks: string[]
  size: number
  ranges: Range[]
  marks: Mark[]
}
const INDEX_FIELDS = 65_536
const INDEX_TOTAL_FIELDS = 100_000
const recentWrites = new Map<string, WriteIndex>()

function rememberWrite(index: WriteIndex) {
  recentWrites.delete(index.version)
  recentWrites.set(index.version, index)
  let total = 0
  for (const entry of recentWrites.values()) total += entry.ranges.length
  for (const [key, entry] of recentWrites) {
    if (recentWrites.size === 1 || (total <= INDEX_TOTAL_FIELDS && recentWrites.size <= 8)) break
    recentWrites.delete(key)
    total -= entry.ranges.length
  }
}

async function readBlock(handle: FileHandle, buffer: Buffer, pos: number, bytes: number) {
  for (let done = 0; done < bytes; ) {
    const { bytesRead } = await handle.read(buffer, done, bytes - done, pos + done)
    if (!bytesRead) throw Error('会话文件读取中断')
    done += bytesRead
  }
  return buffer.subarray(0, bytes)
}

class BlockDigests {
  private hash = createHash('sha256')
  private used = 0
  constructor(private readonly blocks: string[] = []) {}
  update(bytes: Buffer) {
    for (let i = 0; i < bytes.length; ) {
      const part = bytes.subarray(i, i + WINDOW_BYTES - this.used)
      this.hash.update(part)
      this.used += part.length
      i += part.length
      if (this.used === WINDOW_BYTES) this.close()
    }
  }
  private close() {
    this.blocks.push(this.hash.digest('hex'))
    this.hash = createHash('sha256')
    this.used = 0
  }
  finish() {
    if (this.used) this.close()
    return this.blocks
  }
}

async function readIndexedStructure(
  handle: FileHandle,
  size: number,
  marker: string,
  index: WriteIndex,
) {
  const buffer = Buffer.allocUnsafe(WINDOW_BYTES)
  const pieces: Buffer[] = []
  let i = 0
  for (let pos = 0; pos < size; ) {
    const block = await readBlock(handle, buffer, pos, Math.min(size - pos, buffer.length))
    // Check even the bytes skipped below. A mismatch requires the normal parser.
    if (digest('sha256', block) !== index.blocks[pos / WINDOW_BYTES]) {
      recentWrites.delete(index.version)
      return
    }
    const end = pos + block.length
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
  return { structure: Buffer.concat(pieces).toString('utf8'), ranges: index.ranges }
}

export class ConversationLimitError extends Error {
  constructor(
    readonly reason: 'structure' | 'size',
    message: string,
    public frameIndex?: number,
  ) {
    super(message)
  }
}

// Leave JSON grammar, nesting, property names and numbers to JSON.parse.
// Only long string tokens are lifted out. Their contents are syntax checked
// incrementally before a range can participate in an atomic file replacement.
export async function readConversationJson(
  handle: FileHandle,
  path?: string,
  defer = true,
  frame?: { offset: number; bytes: number },
) {
  const source: Source = path ? { path, version: await version(handle) } : { handle }
  const marker = randomUUID()
  const fields = new Map<string, ConversationText>()
  let structure = '',
    position = frame?.offset ?? 0,
    start = -1,
    chars = 0,
    small = ''
  let hash: ReturnType<typeof createHash> | undefined
  // Object keys must stay in the skeleton, even when many short values
  // already filled the inline budget. JSON.parse still validates the grammar.
  const containers: string[] = []
  let keyExpected = false
  let inline = 0
  const size = frame ? position + frame.bytes : (await handle.stat()).size
  // Avoid a range, digest and download slot per short text block. Only
  // inline extra bytes for bounded frames and the first 64 MiB of a history.
  const dense =
    size <= 64 * 1024 * 1024 && (path || (frame && frame.bytes <= CONVERSATION_IPC_BYTES))
  const recent = 'version' in source ? recentWrites.get(source.version) : undefined
  const indexed =
    recent?.size === size ? await readIndexedStructure(handle, size, marker, recent) : undefined
  if (indexed) {
    structure = indexed.structure
    for (const [i, { offset, bytes, chars, digest }] of indexed.ranges.entries())
      fields.set(marker + i, new ConversationText(source, offset, bytes, chars, digest))
    position = size
  }
  for await (const block of readParts(handle, position, size - position)) {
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
          inline = keyExpected
            ? Infinity
            : Math.max(dense ? 256 : 64, inlineChars(structure.length + (frame?.offset ?? 0)))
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
      throw new ConversationLimitError('structure', '会话结构超出安全范围')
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
  if (!path) streamedConversationSchema.parse(result)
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
          if (!path && metadataBytes > CONVERSATION_IPC_BYTES)
            throw new ConversationLimitError('size', '会话元数据超出安全范围')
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

type Projection = ReturnType<typeof projectBody>
type Chain = ReturnType<typeof createHash>

function escapedDigest(field: string): Omit<Range, 'offset'> {
  const checksum = createHash('sha256')
  let bytes = 0
  let chars = 0
  for (const piece of quotedParts(field)) {
    // quotedParts emits the two delimiters separately. A quote in
    // content is always escaped, so cannot be a standalone delimiter.
    if (piece === '"') continue
    checksum.update(piece)
    bytes += Buffer.byteLength(piece)
    chars += piece.length
  }
  return { bytes, chars, digest: checksum.digest('hex') }
}

function extendChain(chain: Chain, part: string, field: Omit<Range, 'offset'>) {
  chain.update(`${part.length}:`).update(part).update(`${field.bytes}:${field.digest}`)
}

/** Longest marked prefix of the indexed file that the projection would write unchanged. */
function unchangedPrefix(index: WriteIndex, parts: string[], fields: Projection['fields']) {
  const chain = createHash('sha256')
  let found: { mark: number; chain: Chain } | undefined
  let next = 0
  for (let i = 0; i < fields.length && next < index.marks.length; i++) {
    const field = fields[i]!
    const old = index.ranges[i]
    if (!old || (typeof field === 'string' ? field.length > old.chars : field.bytes !== old.bytes))
      break
    const range = typeof field === 'string' ? escapedDigest(field) : field
    if (range.digest !== old.digest) break
    extendChain(chain, parts[i]!, range)
    const mark = index.marks[next]!
    if (mark.fields !== i + 1) continue
    if (chain.copy().digest('hex') !== mark.chain) break
    found = { mark: next++, chain: chain.copy() }
  }
  return found
}

/** Copy-on-write clone of `base`, cut after the bytes that this save does not change. */
async function cloneUnchangedPrefix(
  path: string,
  base: string,
  parts: string[],
  fields: Projection['fields'],
) {
  const source = await open(base, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
    () => undefined,
  )
  if (!source) return
  try {
    const index = recentWrites.get(await version(source))
    const prefix = index && unchangedPrefix(index, parts, fields)
    if (!index || !prefix) return
    const { offset, fields: count } = index.marks[prefix.mark]!
    if (offset < WINDOW_BYTES) return
    // Darwin libuv rejects FICLONE_FORCE. A normal copy is still an isolated file.
    await copyFile(
      base,
      path,
      (process.platform === 'darwin'
        ? constants.COPYFILE_FICLONE
        : constants.COPYFILE_FICLONE_FORCE) | constants.COPYFILE_EXCL,
    )
    // Check the block that is cut against its known digest before extending it.
    const block = Math.floor(offset / WINDOW_BYTES)
    const start = block * WINDOW_BYTES
    const digests = new BlockDigests(index.blocks.slice(0, block))
    const clone = await open(path, 'r')
    try {
      if ((await clone.stat()).size !== index.size) throw Error('会话文件已变化')
      const bytes = Math.min(WINDOW_BYTES, index.size - start)
      const tail = await readBlock(clone, Buffer.allocUnsafe(bytes), start, bytes)
      if (digest('sha256', tail) !== index.blocks[block]) throw Error('会话文件校验失败')
      digests.update(tail.subarray(0, offset - start))
    } finally {
      await clone.close()
    }
    await truncate(path, offset)
    return {
      offset,
      digests,
      chain: prefix.chain,
      ranges: index.ranges.slice(0, count),
      marks: index.marks.slice(0, prefix.mark + 1),
      replaced: index.version,
    }
  } catch {
    // Any doubt about the clone falls back to writing the complete file.
    await rm(path, { force: true })
    return
  } finally {
    await source.close()
  }
}

/** `base` is the verified current file. Its unchanged leading bytes are cloned, not rewritten. */
export async function writeProjectedBody(path: string, projection: Projection, base?: string) {
  const { skeleton, fields, marker } = projection
  const parts = skeleton.split(JSON.stringify(marker))
  if (parts.length !== fields.length + 1) throw Error('会话字段标识冲突')
  const indexable =
    skeleton.length <= 8 * 1024 * 1024 &&
    fields.length <= INDEX_FIELDS &&
    fields.reduce((n, f) => n + (typeof f === 'string' ? f.length : f.bytes), 0) > 8 * 1024 * 1024
  const kept = indexable && base ? await cloneUnchangedPrefix(path, base, parts, fields) : undefined
  const file = await open(path, kept ? 'a' : 'wx', 0o600)
  try {
    const ranges: Range[] = kept?.ranges ?? []
    const marks: Mark[] = kept?.marks ?? []
    let offset = kept?.offset ?? 0
    const digests = indexable ? (kept?.digests ?? new BlockDigests()) : undefined
    const chain = kept?.chain ?? createHash('sha256')
    const record = (field: Omit<Range, 'offset'>) => {
      const part = parts[ranges.length]!
      extendChain(chain, part, field)
      offset += Buffer.byteLength(part) + 1
      ranges.push({ offset, bytes: field.bytes, chars: field.chars, digest: field.digest })
      offset += field.bytes + 1
      const last = marks.at(-1)
      if (ranges.length - (last?.fields ?? 0) >= 16 || offset - (last?.offset ?? 0) >= WINDOW_BYTES)
        marks.push({ fields: ranges.length, offset, chain: chain.copy().digest('hex') })
    }
    const write = async (text: string) => {
      const bytes = Buffer.from(text)
      digests?.update(bytes)
      await file.writeFile(bytes)
    }
    // Preserve the original JSON escapes for verified disk ranges. Coalesce
    // punctuation, small values and skeleton pieces in the private staging file.
    let pending = parts[ranges.length]!
    for (let index = ranges.length; index < fields.length; ) {
      const field = fields[index]!
      if (typeof field === 'string') {
        if (digests) record(escapedDigest(field))
        for (const piece of quotedParts(field)) {
          pending += piece
          if (pending.length >= BLOCK) {
            await write(pending)
            pending = ''
          }
        }
        pending += parts[++index]!
      } else if (field.bytes > WINDOW_BYTES) {
        if (digests) record(field)
        await write(pending + '"')
        for await (const piece of field.parts()) await write(piece)
        pending = '"' + parts[++index]!
      } else {
        const values = await ConversationText.readWindow(fields, index)
        for (const value of values) {
          if (digests) record(fields[index] as ConversationText)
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
    if (digests) {
      const size = offset + Buffer.byteLength(parts[fields.length]!)
      const stamp = await version(file).catch(() => undefined)
      if (stamp) {
        if (kept) recentWrites.delete(kept.replaced)
        rememberWrite({ version: stamp, blocks: digests.finish(), size, ranges, marks })
      }
    }
  } finally {
    await file.close()
  }
}
