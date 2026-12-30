import { createHash, randomUUID } from 'node:crypto'

const responseTerminals = new Set(['response.completed', 'response.incomplete', 'response.failed'])

// Inspect SSE data lines without rewriting the bytes forwarded to OpenCode.
export function responseObserver(
  model: string,
  observe: (event: unknown) => void,
  chat: boolean,
  onBalance?: () => void,
) {
  const fallback = randomUUID()
  const decoder = new TextDecoder()
  let line = ''
  let oversized = false
  let errorEvent = false
  // A terminal event ends the transport. Only OpenCode/ACP decides the turn outcome.
  let terminated = false

  function inspect(item: string) {
    if (!item || item === '\r') {
      errorEvent = false
      return
    }
    if (item.startsWith('event:')) {
      errorEvent = item.slice(6).trim() === 'error'
      return
    }
    if (!item.startsWith('data:')) return
    const data = item.slice(5).trim()
    if ((chat && data === '[DONE]') || (errorEvent && data)) {
      terminated = true
      return
    }
    if (!data.includes('"error"') && !data.includes(chat ? '"usage"' : 'response.')) return
    try {
      const event = JSON.parse(data)
      if (event.type === 'error' || (chat && event.error)) {
        terminated = true
        return
      }
      if (!chat) {
        if (!responseTerminals.has(event.type)) return
        terminated = true
      }
      const response = chat ? event : event.response
      const u = response?.usage
      if (!u) return
      if (u.opencode?.billing_source === 'balance') onBalance?.()
      observe({
        type: 'opencode_response_usage',
        model,
        ...(chat ? { chat: true } : {}),
        id: chat
          ? 'resp_' +
            createHash('sha256')
              .update(String(response.id || fallback))
              .digest('hex')
          : response.id,
        usage: {
          input_tokens: chat ? u.prompt_tokens : u.input_tokens,
          output_tokens: chat ? u.completion_tokens : u.output_tokens,
          cached_input_tokens: chat
            ? (u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens)
            : u.input_tokens_details?.cached_tokens,
          reasoning_output_tokens: chat
            ? u.completion_tokens_details?.reasoning_tokens
            : u.output_tokens_details?.reasoning_tokens,
        },
      })
    } catch {
      /* Ignore malformed JSON and keep ledger errors separate from transport state. */
    }
  }

  return {
    push(chunk: Uint8Array) {
      const lines = (line + decoder.decode(chunk, { stream: true })).split('\n')
      line = lines.pop() ?? ''
      for (const item of lines) {
        if (!oversized) inspect(item)
        oversized = false
      }
      if (line.length > 2 * 1024 * 1024) {
        line = ''
        oversized = true
      }
      return terminated
    },
    // Only a clean EOF delimits a line without a newline.
    finish() {
      const tail = line + decoder.decode()
      if (!oversized && tail) inspect(tail)
      line = ''
      return terminated
    },
  }
}
