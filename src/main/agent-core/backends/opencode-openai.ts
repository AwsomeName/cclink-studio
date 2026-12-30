import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import type { OpenCodeLease } from '../../runtime-components/opencode-manager'
import { queryGo, readProviderJson } from '../../credentials/provider-api'
import { recordMainDiagnosticLog } from '../../diagnostics/main-diagnostic-log'
import { goLimitMessage, transportError } from './opencode-failure'
import { responseObserver } from './opencode-stream'

// One turn, one model and one API route. Neither the CLI nor its tools receive the project key.
export async function openResponsesEndpoint(
  lease: OpenCodeLease,
  allowed: Set<string>,
  parent: AbortSignal,
  observe: (event: unknown) => void,
) {
  const lifetime = new AbortController()
  const turn = AbortSignal.any([parent, lifetime.signal])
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
    const started = performance.now()
    const client = new AbortController()
    const signal = AbortSignal.any([turn, client.signal])
    let stage: 'request' | 'quota' | 'authorization' | 'connect' | 'headers' | 'stream' = 'request'
    let quotaCode: string | undefined
    let status: number | null = null
    let bytes = 0
    let terminated = false
    let attempts = 0
    const fail = (category: string, message: string, code?: string) => {
      if (failure) return
      failure = message
      recordMainDiagnosticLog('warn', [
        '[OpenCode] 模型请求失败',
        {
          provider: lease.provider ?? 'openai',
          model: lease.model,
          stage,
          category,
          code: code ?? null,
          status,
          elapsedMs: Math.round(performance.now() - started),
          bytes,
          attempts,
        },
      ])
    }
    const reject = (message: string, category = 'invalid_request', code?: string) => {
      fail(category, message, code)
      if (res.destroyed) return
      if (res.headersSent) {
        res.destroy()
        return
      }
      // Do not let the CLI retry a possibly billed request on 429/5xx.
      res
        .writeHead(400, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: { message: failure, type: 'invalid_request_error' } }))
    }
    if (failure) return reject(failure)
    const disconnected = () => {
      if (!res.writableEnded) client.abort()
    }
    const aborted = () => {
      if (terminated) return
      if (parent.aborted) fail('cancelled', '本轮已取消')
      else fail('client_closed', 'OpenCode 客户端已断开')
    }
    res.once('close', disconnected)
    signal.addEventListener('abort', aborted, { once: true })
    try {
      signal.throwIfAborted()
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
        stage = 'authorization'
        const key = lease.key()
        stage = 'quota'
        const usage = await queryGo(key, signal, (httpStatus, received, error) => {
          status = httpStatus
          bytes = received
          quotaCode = transportError(error).code
        })
        signal.throwIfAborted()
        if (!usage || !lease.sessionTag)
          return reject('无法确认 Go 订阅用量，已暂停发送', 'quota_unknown')
        const limit = goLimitMessage(usage)
        if (limit) return reject(limit, 'quota_limit')
        status = null
        bytes = 0
        headers['x-opencode-session'] = lease.sessionTag
        headers['User-Agent'] = 'CCLink-Studio/OpenCode-' + lease.version
      }
      const payload = JSON.stringify(body)
      const upstream = AbortSignal.any([signal, AbortSignal.timeout(15 * 60 * 1000)])
      let response: Response
      for (;;) {
        upstream.throwIfAborted()
        if (failure) return reject(failure)
        stage = 'authorization'
        headers.Authorization = 'Bearer ' + lease.key()
        stage = 'headers'
        attempts++
        try {
          response = await fetch(url, {
            method: 'POST',
            redirect: 'error',
            headers,
            body: payload,
            signal: upstream,
          })
          break
        } catch (error) {
          if (attempts >= 3 || !transportError(error).unsent) throw error
          await delay(200 * attempts, undefined, { signal: upstream })
        }
      }
      status = response.status
      if (!response.ok || !response.body) {
        const reason = await readProviderJson(response, (size) => {
          bytes = size
        }).catch(() => null)
        const code = reason?.error?.code
        if (code === 'credit_balance_exhausted' || code === 'insufficient_quota')
          return reject('模型服务可用额度不足，请核对项目账单', 'insufficient_quota')
        if (response.status === 401 || response.status === 403)
          return reject('模型服务拒绝访问，请核对项目密钥和模型权限', 'access_denied')
        if (response.status === 429) return reject('模型服务请求受限，请稍后重试', 'rate_limited')
        return reject('模型服务请求失败 HTTP ' + response.status, 'http')
      }
      stage = 'stream'
      const stream = responseObserver(
        lease.model,
        observe,
        chat,
        go
          ? () => fail('balance', 'Go 本次使用了工作区余额，已暂停后续请求，请核对账单')
          : undefined,
      )
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      // Keep upstream teardown separate from the client socket. A pipeline would
      // destroy both on either error, masking which side disconnected first.
      const source = Readable.fromWeb(
        response.body as import('node:stream/web').ReadableStream<Uint8Array>,
        { signal: upstream },
      )
      for await (const chunk of source) {
        bytes += chunk.length
        terminated = stream.push(chunk)
        if (!res.write(chunk)) await once(res, 'drain', { signal: upstream })
      }
      terminated = stream.finish()
      if (!terminated) return reject('模型回复中途断开，未收到结束标记', 'truncated')
      res.end()
    } catch (error) {
      if (terminated) {
        if (!res.destroyed) res.end()
        return
      }
      const { code, unsent } = transportError(error)
      if (parent.aborted) return reject('本轮已取消', 'cancelled')
      if (client.signal.aborted || turn.aborted || req.aborted)
        return reject('OpenCode 客户端已断开', 'client_closed', code)
      if (stage === 'request') return reject('OpenCode 请求体解析失败', 'invalid_request')
      if (stage === 'authorization') return reject('模型服务授权已变更', 'authorization')
      if (stage === 'quota')
        return reject('无法确认 Go 订阅用量，已暂停发送', 'quota_unknown', quotaCode ?? code)
      if (stage === 'stream') {
        if (code === 'UND_ERR_BODY_TIMEOUT')
          return reject('接收模型回复超时', 'stream_timeout', code)
        return reject('模型回复中途断开', 'stream_interrupted', code)
      }
      if (unsent) {
        stage = 'connect'
        return reject('无法连接模型服务', 'connect', code)
      }
      if (
        code === 'UND_ERR_HEADERS_TIMEOUT' ||
        code === 'ETIMEDOUT' ||
        (error instanceof Error && error.name === 'TimeoutError')
      )
        return reject('等待模型服务响应超时', 'headers_timeout', code)
      return reject('等待模型服务响应时连接中断', 'headers_interrupted', code)
    } finally {
      res.off('close', disconnected)
      signal.removeEventListener('abort', aborted)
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
      if (lifetime.signal.aborted) return
      lifetime.abort()
      server.close()
      server.closeAllConnections()
    },
  }
}
