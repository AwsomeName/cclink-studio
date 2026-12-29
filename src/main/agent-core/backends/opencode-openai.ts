import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import type { OpenCodeLease } from '../../runtime-components/opencode-manager'

import { queryGo } from '../../credentials/provider-api'
import { createHash } from 'node:crypto'
// Forward bytes unchanged. Only pass the final response ID and numeric usage to the ledger.
export function usageStream(
  model: string,
  observe: (event: unknown) => void,
  chat = false,
  onBalance?: () => void,
) {
  const fallback = randomUUID()
  let line = ''
  const decoder = new TextDecoder()
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const lines = (line + decoder.decode(chunk, { stream: true })).split('\n')
      line = lines.pop() ?? ''
      if (line.length > 2 * 1024 * 1024) line = ''
      for (const item of lines) {
        if (!item.startsWith('data:') || !item.includes(chat ? '"usage"' : 'response.completed'))
          continue
        try {
          const event = JSON.parse(item.slice(5))
          if (chat) {
            const u = event.usage
            if (!u) continue
            if (u.opencode?.billing_source === 'balance') onBalance?.()
            observe({
              type: 'opencode_response_usage',
              chat: true,
              model,
              id:
                'resp_' +
                createHash('sha256')
                  .update(String(event.id || fallback))
                  .digest('hex'),
              usage: {
                input_tokens: u.prompt_tokens,
                output_tokens: u.completion_tokens,
                cached_input_tokens:
                  u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens,
                reasoning_output_tokens: u.completion_tokens_details?.reasoning_tokens,
              },
            })
            continue
          }
          const { type, response } = event
          if (type !== 'response.completed' || !response?.usage) continue
          const u = response.usage
          observe({
            type: 'opencode_response_usage',
            model,
            id: response.id,
            usage: {
              input_tokens: u.input_tokens,
              output_tokens: u.output_tokens,
              cached_input_tokens: u.input_tokens_details?.cached_tokens,
              reasoning_output_tokens: u.output_tokens_details?.reasoning_tokens,
            },
          })
        } catch {
          /* Missing usage must not break a turn. */
        }
      }
      done(null, chunk)
    },
  })
}

// One turn, one model and one API route. Neither the CLI nor its tools receive the project key.
export async function openResponsesEndpoint(
  lease: OpenCodeLease,
  allowed: Set<string>,
  parent: AbortSignal,
  observe: (event: unknown) => void,
) {
  const lifetime = new AbortController()
  const signal = AbortSignal.any([parent, lifetime.signal])
  const token = randomUUID()
  const go = lease.provider === 'opencode-go'
  const chat = go || lease.provider === 'deepseek'
  const path = chat ? '/v1/chat/completions' : '/v1/responses'
  const url = go
    ? 'https://opencode.ai/inference/go/openai/v1/chat/completions'
    : chat
      ? 'https://api.deepseek.com/chat/completions'
      : 'https://api.openai.com/v1/responses'
  let failure: string | undefined
  const server = createServer(async (req, res) => {
    if (
      req.method !== 'POST' ||
      req.url !== path ||
      req.headers.authorization !== 'Bearer ' + token
    ) {
      res.writeHead(403).end()
      return
    }
    const reject = (message: string) => {
      failure = message
      if (res.headersSent) {
        res.destroy()
        return
      }
      // Do not let the CLI retry a possibly billed request on 429/5xx.
      res
        .writeHead(400, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: { message, type: 'invalid_request_error' } }))
    }
    if (failure) return reject(failure)
    try {
      let size = 0
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        size += chunk.length
        if (size > 32 * 1024 * 1024) return reject('OpenCode 请求过大')
        chunks.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString()) as {
        model?: string
        tools?: { type: string; name: string; function?: { name?: string } }[]
        tool_choice?: string | { function?: { name?: string } }
        stream_options?: { include_usage: boolean }
        thinking?: { type: string }
        messages?: unknown[]
        stream?: boolean
        store?: boolean
      }
      if (
        body.model !== lease.model ||
        body.stream !== true ||
        (chat ? body.store === true || !Array.isArray(body.messages) : body.store !== false)
      )
        return reject('OpenCode 请求模型或存储设置不匹配')
      if (
        !Array.isArray(body.tools) ||
        !body.tools.length ||
        body.tools.some(
          (t) => t.type !== 'function' || !allowed.has(chat ? (t.function?.name ?? '') : t.name),
        )
      )
        return reject('OpenCode 工具列表不符合当前权限，未发送请求')
      if (chat) {
        if (
          typeof body.tool_choice === 'object' &&
          !allowed.has(body.tool_choice?.function?.name ?? '')
        )
          return reject('工具选择不符合授权')
        if (JSON.stringify(body.messages).includes('"image_url"'))
          return reject('此连接尚不支持图片，请移除附件')
        body.stream_options = { include_usage: true }
        if (!go && lease.effort !== 'default')
          body.thinking = { type: lease.effort === 'on' ? 'enabled' : 'disabled' }
      }
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (go) {
        const usage = await queryGo(lease.key(), signal).catch(() => null)
        if (!usage || !lease.sessionTag) return reject('无法确认 Go 订阅用量，已暂停发送')
        if (Object.values(usage).some((m) => m.status !== 'ok' || m.percent >= 100))
          return reject('Go 已达订阅限额，未改用其他连接')
        headers['x-opencode-session'] = lease.sessionTag
        headers['User-Agent'] = 'CCLink-Studio/OpenCode-' + lease.version
      }
      headers.Authorization = 'Bearer ' + lease.key()
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(15 * 60 * 1000)]),
      })
      if (!response.ok || !response.body) {
        const reason = (await response.json().catch(() => null)) as {
          error?: { code?: string }
        } | null
        const code = reason?.error?.code
        if (code === 'credit_balance_exhausted' || code === 'insufficient_quota')
          return reject('模型服务可用额度不足，请核对项目账单')
        if (response.status === 401 || response.status === 403)
          return reject('模型服务拒绝访问，请核对项目密钥和模型权限')
        if (response.status === 429) return reject('模型服务请求受限，请稍后重试')
        return reject('模型服务请求失败 HTTP ' + response.status)
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      await pipeline(
        Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>),
        usageStream(
          lease.model,
          observe,
          chat,
          go
            ? () => {
                failure = 'Go 本次使用了工作区余额，已暂停后续请求，请核对账单'
              }
            : undefined,
        ),
        res,
        { signal },
      )
    } catch {
      reject('模型服务请求中断，请检查网络与调用记录')
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw Error('OpenCode 连接初始化失败')
  }
  return {
    token,
    url: 'http://127.0.0.1:' + address.port + '/v1',
    failure: () => failure,
    close: () => {
      lifetime.abort()
      server.close()
      server.closeAllConnections()
    },
  }
}
