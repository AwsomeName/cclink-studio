import type { WebContents } from 'electron'
import { constants as bufferLimits } from 'node:buffer'
import { ZodError } from 'zod'
import { randomUUID } from 'node:crypto'
import { open, statfs, unlink, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  ConversationChunk,
  ConversationReadBatch,
  WorkspaceReadResult,
  WorkspaceStateSnapshot,
} from '../../shared/ipc/workspace-state'
import { MAX_CONVERSATION_TRANSFER_BYTES } from '../../shared/ipc/workspace-state'
import {
  ConversationLimitError,
  ConversationText,
  readConversationJson,
} from './conversation-json-file'

interface Scope {
  sender: WebContents
  workspace: string | null
  owner: string | null
}
interface Lease extends Scope {
  id: string
  busy: boolean
  timer: NodeJS.Timeout
  release: () => void
}
type Upload = Lease & {
  file: Promise<FileHandle>
  total: number
  offset: number
  frameBytes: number[] | undefined
}
type Download = Lease & { parts: AsyncGenerator<ConversationReadBatch>; sequence: number }

async function temporaryFile(total: number) {
  if (total > MAX_CONVERSATION_TRANSFER_BYTES) {
    // Larger histories need room for both staging and the atomic replacement.
    const { bavail, bsize } = await statfs(tmpdir())
    if (total * 2 > bavail * bsize) throw Error('会话暂存磁盘空间不足')
  }
  const path = join(tmpdir(), 'cclink-conversation-' + randomUUID() + '.tmp')
  const file = await open(path, 'wx+', 0o600)
  // macOS/Linux reclaim the file even on a crash. On Windows libuv opens
  // files with FILE_SHARE_DELETE, so deletion completes at handle close.
  try {
    await unlink(path)
  } catch (error) {
    await file.close()
    throw error
  }
  return file
}

// The body writer builds one JSON skeleton. Bound its retained structure
// across frames, charging nodes and file references too. Long payload bytes
// remain in the unlinked file and do not consume this budget.
function retainedCost(value: unknown): number {
  if (value instanceof ConversationText) return 256
  if (typeof value === 'string') return 16 + value.length
  if (!value || typeof value !== 'object') return 16
  let cost = 48
  for (const key of Object.keys(value)) {
    cost += key.length + retainedCost((value as Record<string, unknown>)[key])
  }
  return cost
}

type ParsedFrame = { conversations: Record<string, { id: string; messages: unknown[] }> }

async function readFrame(
  file: FileHandle,
  index: number,
  range?: { offset: number; bytes: number },
) {
  try {
    return (await readConversationJson(file, undefined, true, range)) as ParsedFrame
  } catch (error) {
    if (error instanceof ConversationLimitError) error.frameIndex = index
    if (error instanceof ZodError) {
      if (error.issues.some((issue) => issue.message.includes('结构过于复杂')))
        throw new ConversationLimitError('structure', '单批会话 JSON 结构过于复杂', index)
      if (error.issues.some((issue) => issue.message.includes('超过大小限制')))
        throw new ConversationLimitError('size', '单批会话元数据超过大小限制', index)
    }
    throw error
  }
}

async function readUpload(file: FileHandle, frames: number[] | undefined, active: () => boolean) {
  if (!frames) return readFrame(file, 0)
  let snapshot: ParsedFrame | undefined
  let target: ParsedFrame['conversations'][string] | undefined
  let offset = 0
  let budget = bufferLimits.MAX_STRING_LENGTH
  for (const [index, bytes] of frames.entries()) {
    if (!active()) throw Error('会话传输已中止')
    // parseAssembledConversation checks the envelope, id and every message
    // before file references are bound. No batch is independently committed.
    const frame = await readFrame(file, index, { offset, bytes })
    offset += bytes
    budget -= retainedCost(frame)
    if (budget < 0) throw new ConversationLimitError('structure', '会话合并结构超出内存预算')
    const entry = Object.values(frame.conversations)[0]!
    if (!target) {
      snapshot = frame
      target = entry
    } else {
      if (entry.id !== target.id) throw Error('会话分批标识不一致')
      for (const message of entry.messages) target.messages.push(message)
    }
  }
  if (!snapshot || offset !== (await file.stat()).size) throw Error('会话分批长度不匹配')
  return snapshot
}

export class ConversationChunks {
  private readonly uploads = new Set<Upload>()
  private readonly downloads = new Set<Download>()
  dispose() {
    for (const t of [...this.uploads, ...this.downloads]) t.release()
  }

  private lease<T extends Scope & { id: string }>(
    set: Set<NoInfer<T> & Lease>,
    input: T,
    close: () => void,
  ): T & Lease {
    const { sender } = input
    const release = () => {
      if (!set.delete(item)) return
      clearTimeout(item.timer)
      sender.removeListener('destroyed', release)
      sender.removeListener('render-process-gone', release)
      sender.removeListener('did-start-navigation', navigate)
      close()
    }
    const navigate = (event: Electron.WebContentsDidStartNavigationEventParams) => {
      if (event.isMainFrame && !event.isSameDocument) release()
    }
    const item = { ...input, busy: false, release, timer: setTimeout(release, 30000).unref() }
    sender.once('destroyed', release)
    sender.once('render-process-gone', release)
    sender.on('did-start-navigation', navigate)
    set.add(item)
    return item
  }

  async receive(scope: Scope, chunk: ConversationChunk, commit: (value: unknown) => Promise<void>) {
    const { offset, transferId, totalBytes, data } = chunk
    let t = [...this.uploads].find(
      (u) =>
        u.sender === scope.sender && u.workspace === scope.workspace && u.owner === scope.owner,
    )
    if (offset === 0) {
      if (t?.id === transferId || t?.busy) throw Error('会话分块重复或仍在处理')
      t?.release()
      if (this.uploads.size >= 8) throw Error('并行保存数量过多，请重试')
      const file = temporaryFile(totalBytes)
      t = this.lease(
        this.uploads,
        {
          ...scope,
          id: transferId,
          file,
          total: totalBytes,
          offset: 0,
          frameBytes: chunk.frameBytes,
        },
        () => {
          void file.then((f) => f.close()).catch(() => {})
        },
      )
    }
    if (!t || t.busy || t.id !== transferId || t.total !== totalBytes || t.offset !== offset)
      throw Error('会话分块中断或顺序错误')
    t.busy = true
    try {
      const file = await t.file
      await file.writeFile(data)
      t.offset += data.length
      if (!this.uploads.has(t)) throw Error('会话传输已中止')
      if (t.offset < totalBytes) {
        t.timer.refresh()
        return { receivedBytes: t.offset }
      }
      clearTimeout(t.timer)
      const value = await readUpload(file, t.frameBytes, () => this.uploads.has(t))
      if (!this.uploads.has(t)) throw Error('会话传输已中止')
      await commit(value)
      return { success: true }
    } catch (error) {
      t.release()
      throw error
    } finally {
      t.busy = false
      if (t.offset === totalBytes) t.release()
    }
  }

  // Replace only objects constructed by the file reader, never a path or
  // reference supplied by a renderer. The snapshot is fresh for this request.
  project(scope: Scope, snapshot: WorkspaceStateSnapshot): WorkspaceReadResult {
    const section = snapshot.sections.agentConversations
    if (!section) return snapshot
    const fields: ConversationText[] = []
    const id: string = randomUUID()
    const stack: unknown[] = [section]
    while (stack.length) {
      const node = stack.pop()
      if (!node || typeof node !== 'object') continue
      for (const [key, v] of Object.entries(node)) {
        if (v instanceof ConversationText) {
          const index = fields.push(v) - 1
          ;(node as Record<string, unknown>)[key] = id + ':' + index
        } else if (v && typeof v === 'object') stack.push(v)
      }
    }
    if (!fields.length) return snapshot
    if (this.downloads.size >= 8) throw Error('并行读取会话数量过多')
    const parts = ConversationText.download(fields)
    this.lease(this.downloads, { ...scope, id, parts, sequence: 0 }, () => {
      void parts.return(undefined).catch(() => {})
    })
    return { ...snapshot, conversationRead: { token: id, count: fields.length } }
  }

  async read(
    sender: WebContents,
    id: string,
    sequence: number,
    check: (workspace: string | null) => void,
  ) {
    const t = [...this.downloads].find((d) => d.sender === sender && d.id === id)
    if (!t || t.busy || t.sequence !== sequence) throw Error('会话读取中断或顺序错误')
    t.busy = true
    try {
      check(t.workspace)
      const part = await t.parts.next()
      if (part.done || !this.downloads.has(t)) throw Error('会话读取中断')
      t.sequence++
      if (part.value.last) t.release()
      else t.timer.refresh()
      return part.value
    } catch (error) {
      t.release()
      throw error
    } finally {
      t.busy = false
    }
  }
}
