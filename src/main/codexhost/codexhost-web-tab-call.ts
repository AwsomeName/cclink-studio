import { z } from 'zod'

const id = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}\p{Cf}\s]+$/u)
const metadata = z.object({
  threadId: id,
  callId: id,
  'x-codex-turn-metadata': z.object({ thread_id: id, turn_id: id }),
})

// Only opaque references issued for this page observation can cross this boundary.
// Resolving them, checking the page identity and filtering any output stay local.
const operation = z.discriminatedUnion('name', [
  z.strictObject({ name: z.literal('browser_extract'), arguments: z.strictObject({}) }),
  z.strictObject({
    name: z.literal('browser_click'),
    arguments: z.strictObject({ ref: z.string().uuid() }),
  }),
])
export const webTabCall = z.strictObject({ threadId: id, turnId: id, callId: id, operation })
export type WebTabCall = z.infer<typeof webTabCall>

export function parseWebTabCall(meta: unknown, request: unknown): WebTabCall {
  const parsed = metadata.parse(meta)
  const turn = parsed['x-codex-turn-metadata']
  if (turn.thread_id !== parsed.threadId) throw Error('网页请求的会话不匹配')
  return webTabCall.parse({
    threadId: parsed.threadId,
    turnId: turn.turn_id,
    callId: parsed.callId,
    operation: request,
  })
}

// One handler for one locally initiated turn on one authenticated connection.
// The caller binds it to a BrowserTask, never to a renderer-supplied tab or the active page.
export function bindWebTabTurn<T>(scope: {
  threadId: string
  turnId: string
  mode: 'read' | 'operate'
  signal: AbortSignal
  isCurrent: () => boolean
  execute: (op: WebTabCall['operation']) => Promise<T>
}) {
  const consumed = new Set<string>()
  let busy = false
  function check() {
    if (scope.signal.aborted || !scope.isCurrent()) throw Error('本轮网页授权已失效')
  }
  return async (raw: unknown): Promise<T> => {
    check()
    const call = webTabCall.parse(raw)
    if (call.threadId !== scope.threadId || call.turnId !== scope.turnId)
      throw Error('网页请求不属于本轮')
    if (consumed.has(call.callId) || consumed.size >= 256) throw Error('网页请求重复或已达本轮上限')
    consumed.add(call.callId)
    if (busy) throw Error('请先核对上一个网页操作的结果')
    if (scope.mode !== 'operate' && call.operation.name !== 'browser_extract')
      throw Error('本轮只允许查看网页')
    busy = true
    try {
      const result = await scope.execute(call.operation)
      check()
      return result
    } finally {
      busy = false
    }
  }
}
