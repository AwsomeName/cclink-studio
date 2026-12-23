import {
  CodexHostClient,
  CodexHostError,
  verifyCodexHostRpc,
  type CodexHostEventCursor,
} from './codexhost-client'
import type { CodexHostConnection } from './codexhost-connection-store'

// Keep the verified stream for the session service. The first hello and any replay
// in the same chunk must reach its normal cursor/reset handler, exactly once.
export async function checkRoute(
  connection: CodexHostConnection,
  cursor: CodexHostEventCursor | undefined,
  signal: AbortSignal,
) {
  const client = new CodexHostClient(connection)
  const stream = await client.openEvents(cursor, signal)
  const reader = stream.getReader()
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await verifyCodexHostRpc(client, signal)
    let text = ''
    const chunks: Uint8Array[] = []
    const decoder = new TextDecoder()
    while (!text.includes('\n')) {
      const next = await reader.read()
      if (next.done) throw new CodexHostError('unreachable', '事件通道已关闭')
      chunks.push(next.value)
      text += decoder.decode(next.value, { stream: true })
      if (text.length > 1_000_000) throw new CodexHostError('protocol', '事件过长')
      text = text.trimStart()
    }
    const hello = JSON.parse(text.slice(0, text.indexOf('\n')))
    if (hello?.type !== 'hello') throw new CodexHostError('protocol', '事件通道未就绪')
    signal.throwIfAborted()
    return {
      client,
      // The URL can survive a Host restart or a stale socket. Keep an old
      // stream only if it has already seen this generation and its events.
      caughtUp(current: CodexHostEventCursor | undefined) {
        return (
          !!current &&
          hello.reset !== true &&
          hello.cursor?.epoch === current.epoch &&
          Number.isSafeInteger(hello.cursor.sequence) &&
          hello.cursor.sequence <= current.sequence
        )
      },
      stream: new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk)
        },
        async pull(controller) {
          const next = await reader.read()
          if (next.done) controller.close()
          else controller.enqueue(next.value)
        },
        cancel,
      }),
    }
  } catch (error) {
    cancel()
    throw error
  }
}

export type VerifiedRoute = Awaited<ReturnType<typeof checkRoute>>
