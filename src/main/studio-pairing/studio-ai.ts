import { z } from 'zod'
import { CodexHostClient, record } from '../codexhost/codexhost-client'
import {
  discoverLocalCodexHost,
  readLocalCodexHostToken,
} from '../codexhost/codexhost-local-discovery'
import { checked, type Folder } from './files'

export type AIChannel = Awaited<ReturnType<typeof openAI>>
const id = z.string().min(1).max(256)
const message = z
  .array(
    z.union([
      z.object({ type: z.literal('text'), text: z.string().max(512000) }),
      z.object({
        type: z.literal('image'),
        url: z.string().regex(/^data:image\/(png|jpeg|webp|gif);base64,/u),
      }),
    ]),
  )
  .min(1)
  .max(24)

// Separate, per-connection consent. Only threads started by this grant are addressable.
export async function openAI(
  folder: Folder,
  userData: string,
  threads: string[],
  save: () => void,
  emit: (event: unknown) => Promise<unknown>,
) {
  const ready = await discoverLocalCodexHost()
  if (!ready) throw new Error()
  const credentials = await readLocalCodexHostToken(ready.origin)
  const client = new CodexHostClient(credentials)
  await client.manifest()
  const abort = new AbortController()
  const { signal } = abort
  let stream: AbortController | undefined
  async function events() {
    stream?.abort()
    const current = (stream = new AbortController())
    const reader = (await client.openEvents(undefined, current.signal)).getReader()
    const decoder = new TextDecoder()
    void (async () => {
      let buffer = ''
      while (!current.signal.aborted) {
        const chunk = await reader.read()
        if (chunk.done) break
        buffer += decoder.decode(chunk.value, { stream: true })
        if (buffer.length > 1048576) throw new Error()
        const lines = buffer.split('\n')
        buffer = lines.pop()!
        for (const line of lines) {
          if (!line.trim()) continue
          const { type, threadId, cursor, method } = record(JSON.parse(line))
          if (type === 'hello') await emit({ type, cursor, reset: true })
          if (type === 'changed' && typeof threadId === 'string' && threads.includes(threadId))
            await emit({ type, threadId, cursor, method })
        }
      }
    })()
      .catch(() => {})
      .finally(() => {
        if (!current.signal.aborted) void emit(null).catch(() => {})
        current.abort()
      })
  }
  return {
    close() {
      abort.abort()
      stream?.abort()
    },
    async request(value: unknown): Promise<unknown> {
      signal.throwIfAborted()
      const { method, params } = record(value)
      const args = record(params)
      if (method === 'events') return events()
      if (method === 'codexhost/harness/plugins/list') return { plugins: [] }
      if (method === 'thread/start' || method === 'thread/list') {
        const cwd = z.string().max(4096).parse(args.cwd)
        if (!(await checked(folder, cwd, userData)).isDirectory()) throw new Error()
        if (method === 'thread/start') {
          if (threads.length >= 512) throw new Error()
          const result = await client.chat(method, { cwd }, { signal })
          const thread = record(result.thread)
          if (thread.cwd !== undefined && thread.cwd !== cwd) throw new Error()
          threads.push(id.parse(thread.id))
          save()
          return { thread }
        }
        const list = record(
          await client.call(
            method,
            {
              cwd,
              archived: false,
              limit: 100,
              cursor: args.cursor,
              sortKey: 'updated_at',
              sortDirection: 'desc',
            },
            { signal },
          ),
        )
        return {
          data: (Array.isArray(list.data) ? list.data : []).filter(
            (t) => record(t).cwd === cwd && threads.includes(String(record(t).id)),
          ),
          nextCursor: list.nextCursor,
        }
      }
      const threadId = id.parse(args.threadId)
      if (!threads.includes(threadId)) throw new Error()
      switch (method) {
        case 'thread/read':
          return client.call(method, { threadId, includeTurns: false }, { signal })
        case 'thread/turns/list':
          return client.call(
            method,
            { threadId, limit: 100, cursor: args.cursor, direction: args.direction },
            { signal },
          )
        case 'snapshot':
          return client.snapshot(threadId, { signal })
        case 'respond': {
          const requestId = id.or(z.int()).parse(args.requestId)
          const snap = await client.snapshot(threadId, { signal })
          if (
            !Array.isArray(snap.interactions) ||
            !snap.interactions.some((i) => record(i).requestId === requestId)
          )
            throw new Error()
          return client.respond(
            { threadId, requestId, epoch: id.parse(args.epoch), result: args.result },
            { signal },
          )
        }
        case 'turn/interrupt':
          return client.chat(method, { threadId, turnId: id.parse(args.turnId) }, { signal })
        case 'turn/start':
        case 'turn/steer':
          return client.chat(
            method,
            {
              threadId,
              input: message.parse(args.input),
              clientUserMessageId: id.parse(args.clientUserMessageId),
              ...(method === 'turn/steer' ? { expectedTurnId: id.parse(args.expectedTurnId) } : {}),
            },
            { signal },
          )
        default:
          throw new Error()
      }
    },
  }
}
