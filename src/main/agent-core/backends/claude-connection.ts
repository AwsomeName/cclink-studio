import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { providerDomains, type ModelSelection } from '../../../shared/model-connections'
import type { ModelConnections } from '../../credentials/model-connections'

const providerError: Record<number, string> = {
  401: 'authentication_error',
  402: 'billing_error',
  403: 'permission_error',
  404: 'not_found_error',
  408: 'timeout_error',
  504: 'timeout_error',
  429: 'rate_limit_error',
  529: 'overloaded_error',
}
export interface ClaudeConnection {
  registry: ModelConnections
  selection: ModelSelection
  label: string
}

// The SDK child only receives a short-lived local token. Never forward its URL or headers.
export async function openClaudeConnection(connection: ClaudeConnection, signal: AbortSignal) {
  const { registry, selection } = connection
  const { provider, model } = selection
  if (provider !== 'deepseek' && provider !== 'anthropic') throw Error('Claude Code 不支持此连接')
  const lease = registry.acquire('claude', selection)
  const token = randomUUID(),
    deep = provider === 'deepseek'
  const base = deep ? 'https://api.deepseek.com/anthropic' : 'https://api.anthropic.com'
  const local = new AbortController()
  const active = AbortSignal.any([local.signal, signal])
  const server = createServer(async (req, res) => {
    const path = req.url?.split('?')[0]
    if (
      req.method !== 'POST' ||
      !['/v1/messages', '/v1/messages/count_tokens'].includes(path ?? '') ||
      (req.headers['x-api-key'] !== token && req.headers.authorization !== 'Bearer ' + token)
    ) {
      res.writeHead(403).end()
      return
    }
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 32 * 1024 * 1024) {
          res.writeHead(413).end()
          return
        }
        chunks.push(chunk)
      }
      const input = JSON.parse(Buffer.concat(chunks).toString())
      if (!Array.isArray(input.messages) || typeof input.model !== 'string') {
        res.writeHead(400).end()
        return
      }
      // Keep CLI helper calls on the same configured and consented model.
      input.model = model
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
      }
      if (deep) headers.authorization = 'Bearer ' + lease.key()
      else {
        headers['x-api-key'] = lease.key()
        if (typeof req.headers['anthropic-beta'] === 'string')
          headers['anthropic-beta'] = req.headers['anthropic-beta']
      }
      const upstream = await fetch(base + path, {
        method: 'POST',
        headers,
        body: JSON.stringify(input),
        redirect: 'error',
        signal: AbortSignal.any([active, AbortSignal.timeout(900000)]),
      })
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel()
        const status = upstream.ok ? 502 : upstream.status
        res.writeHead(status, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            type: 'error',
            error: {
              type:
                providerError[status] ?? (status >= 500 ? 'api_error' : 'invalid_request_error'),
              message: '模型服务请求失败 HTTP ' + upstream.status,
            },
          }),
        )
        return
      }
      res.writeHead(200, {
        'content-type': input.stream ? 'text/event-stream' : 'application/json',
      })
      await pipeline(
        Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream<Uint8Array>),
        res,
        { signal: active },
      )
    } catch {
      if (!res.headersSent) res.writeHead(400).end()
      else res.destroy()
    }
  })
  const close = () => {
    local.abort()
    server.close()
    server.closeAllConnections()
    lease.release()
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    signal.throwIfAborted()
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('本机 Claude 连接未就绪')
    return {
      close,
      token,
      url: 'http://127.0.0.1:' + addr.port,
      provider: providerDomains[provider],
    }
  } catch (e) {
    close()
    throw e
  }
}
