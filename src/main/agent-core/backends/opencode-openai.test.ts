import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  getMainDiagnosticLogSnapshot,
  resetMainDiagnosticLogForTest,
} from '../../diagnostics/main-diagnostic-log'
import { openResponsesEndpoint } from './opencode-openai'
import { responseObserver } from './opencode-stream'

const localFetch = globalThis.fetch
const upstream = vi.fn<typeof fetch>()
const encode = (text: string) => new TextEncoder().encode(text)
const done = 'data: [DONE]\n\n'
const usage =
  'data: {"id":"private-id","choices":[{"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":3}}\n\n'
const ok = { status: 'ok', percent: 1, resetsAt: '2099-06-01T00:00:00Z' }
const quota = { rolling: ok, weekly: ok, monthly: ok }
const secret = 'private-key'
let endpoint: Awaited<ReturnType<typeof openResponsesEndpoint>>
beforeEach(() => {
  resetMainDiagnosticLogForTest()
  vi.stubGlobal('fetch', upstream.mockReset())
})
afterEach(() => {
  endpoint?.close()
  vi.unstubAllGlobals()
  resetMainDiagnosticLogForTest()
})

async function proxy(provider: 'opencode-go' | 'deepseek' | 'openai' = 'deepseek') {
  const parent = new AbortController()
  const observe = vi.fn()
  const model =
    provider === 'opencode-go' ? 'kimi-k2.6' : provider === 'deepseek' ? 'deepseek-flash' : 'gpt-5'
  endpoint = await openResponsesEndpoint(
    {
      executable: '',
      home: '',
      version: 'test',
      provider,
      model,
      effort: 'default',
      key: () => secret,
      sessionTag: 'private-session',
      release: vi.fn(),
    },
    new Set(['studio_test']),
    parent.signal,
    observe,
  )
  const chat = provider !== 'openai'
  const body = JSON.stringify({
    model,
    stream: true,
    store: false,
    messages: [{ content: 'private-prompt' }],
    tools: [{ type: 'function', name: 'studio_test', function: { name: 'studio_test' } }],
  })
  const send = (payload = body) =>
    localFetch(endpoint.url + (chat ? '/chat/completions' : '/responses'), {
      method: 'POST',
      headers: { authorization: 'Bearer ' + endpoint.token },
      body: payload,
    })
  return { send, parent, observe }
}

function transport(code: string) {
  return new TypeError('private-stderr', { cause: Object.assign(Error('private-error'), { code }) })
}
function stream(text: string) {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const cancel = vi.fn()
  upstream.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(c) {
          controller = c
          c.enqueue(encode(text))
        },
        cancel,
      }),
    ),
  )
  return { controller, cancel }
}
function log() {
  const entries = getMainDiagnosticLogSnapshot().entries
  expect(entries).toHaveLength(1)
  expect(entries[0].message).not.toMatch(/private-|Bearer|authorization/i)
  return JSON.parse(entries[0].message.slice(entries[0].message.indexOf('{')))
}

it.each(['client', 'upstream'] as const)(
  'keeps chat usage and success when %s disconnects after [DONE]',
  async (side) => {
    const { send, observe } = await proxy()
    const { controller, cancel } = stream(usage + 'data: [DO')
    const reader = (await send()).body!.getReader()
    expect((await reader.read()).value).toEqual(encode(usage + 'data: [DO'))
    controller.enqueue(encode('NE]\r\n\r\n'))
    expect((await reader.read()).value).toEqual(encode('NE]\r\n\r\n'))
    if (side === 'client') {
      await reader.cancel()
      await vi.waitFor(() => expect(cancel).toHaveBeenCalled())
    } else {
      controller.error(transport('ECONNRESET'))
      expect((await reader.read()).done).toBe(true)
    }
    expect(observe).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        chat: true,
        usage: expect.objectContaining({ input_tokens: 2, output_tokens: 3 }),
      }),
    )
    expect(endpoint.failure()).toBeUndefined()
    expect(getMainDiagnosticLogSnapshot().entries).toEqual([])
  },
)

it('recognizes split Responses completion independently of usage', async () => {
  const { send, observe } = await proxy('openai')
  const { controller } = stream('data: {"type":"response.comp')
  const reader = (await send()).body!.getReader()
  await reader.read()
  controller.enqueue(encode('leted","response":{"id":"resp_1"}}\n\n'))
  await reader.read()
  controller.error(transport('UND_ERR_SOCKET'))
  expect((await reader.read()).done).toBe(true)
  expect(observe).not.toHaveBeenCalled()
  expect(endpoint.failure()).toBeUndefined()
  const inspect = responseObserver('gpt-5', observe, false)
  expect(
    inspect.push(
      encode(
        'data: {"type":"response.completed","response":{"id":"resp_2","usage":{"input_tokens":8}}}\n\n',
      ),
    ),
  ).toBe(true)
  expect(observe).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'resp_2', usage: expect.objectContaining({ input_tokens: 8 }) }),
  )
})

it.each(['deepseek', 'openai'] as const)(
  'fails clean EOF without the %s terminal event',
  async (provider) => {
    const { send } = await proxy(provider)
    upstream.mockResolvedValueOnce(
      new Response(
        provider === 'deepseek'
          ? usage + 'data: {"content":"[DONE]"}\n\ndata: [DON'
          : 'data: {"type":"response.output_text.delta","delta":"response.failed response.completed error"}\n\n' +
              done,
      ),
    )
    await send()
      .then((r) => r.text())
      .catch(() => null)
    expect(endpoint.failure()).toContain('中途断开')
    expect(log().category).toBe('truncated')
  },
)

it('attributes premature client close to OpenCode and stops the upstream', async () => {
  const { send } = await proxy()
  const { cancel } = stream(usage)
  const reader = (await send()).body!.getReader()
  await reader.read()
  await reader.cancel()
  await vi.waitFor(() => expect(cancel).toHaveBeenCalled())
  expect(endpoint.failure()).toBe('OpenCode 客户端已断开')
  expect(log().category).toBe('client_closed')
})

it.each(['ECONNRESET', 'ECONNREFUSED', 'private-code'])(
  'never replays after receiving stream bytes (%s)',
  async (code) => {
    const { send } = await proxy()
    const data = 'data: {"content":"private-reply 你好"}\n\n'
    const { controller } = stream(data)
    const reader = (await send()).body!.getReader()
    await reader.read()
    controller.error(transport(code))
    await expect(reader.read()).rejects.toThrow()
    expect(endpoint.failure()).toBe('模型回复中途断开')
    expect((await send()).status).toBe(400)
    expect(upstream).toHaveBeenCalledTimes(1)
    expect(log()).toMatchObject({
      provider: 'deepseek',
      model: 'deepseek-flash',
      stage: 'stream',
      category: 'stream_interrupted',
      status: 200,
      elapsedMs: expect.any(Number),
      bytes: Buffer.byteLength(data),
      code: code === 'private-code' ? null : code,
    })
  },
)

it('retries only definite connection failures and delivers once', async () => {
  const { send } = await proxy()
  upstream
    .mockRejectedValueOnce(transport('ENOTFOUND'))
    .mockRejectedValueOnce(transport('ECONNREFUSED'))
    .mockResolvedValueOnce(new Response(done))
  expect(await (await send()).text()).toBe(done)
  expect(upstream).toHaveBeenCalledTimes(3)
  expect(endpoint.failure()).toBeUndefined()
  expect(getMainDiagnosticLogSnapshot().entries).toEqual([])
})
it('bounds connection timeout retries', async () => {
  const { send } = await proxy()
  upstream.mockRejectedValue(transport('UND_ERR_CONNECT_TIMEOUT'))
  expect((await send()).status).toBe(400)
  expect(endpoint.failure()).toBe('无法连接模型服务')
  expect(upstream).toHaveBeenCalledTimes(3)
  expect(log()).toMatchObject({ category: 'connect', code: 'UND_ERR_CONNECT_TIMEOUT', attempts: 3 })
})
it('cancels during retry backoff', async () => {
  const { send, parent } = await proxy()
  upstream.mockRejectedValue(transport('ECONNREFUSED'))
  const response = send()
  await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(1))
  parent.abort()
  expect((await response).status).toBe(400)
  expect(endpoint.failure()).toBe('本轮已取消')
  expect(log().category).toBe('cancelled')
  expect(upstream).toHaveBeenCalledTimes(1)
})
it.each(['UND_ERR_HEADERS_TIMEOUT', 'ETIMEDOUT', 'ECONNRESET', 'UND_ERR_SOCKET', 'private-code'])(
  'does not retry ambiguous fetch failure %s',
  async (code) => {
    const { send } = await proxy()
    upstream.mockRejectedValue(transport(code))
    expect((await send()).status).toBe(400)
    expect(upstream).toHaveBeenCalledTimes(1)
    expect(endpoint.failure()).toContain(code.includes('TIME') ? '超时' : '连接中断')
    expect(log().code).toBe(code === 'private-code' ? null : code)
  },
)
it.each([429, 503])('masks HTTP %i from CLI and blocks replay', async (status) => {
  const { send } = await proxy()
  upstream.mockResolvedValue(
    Response.json({ error: { message: 'private-reply', code: 'private-code' } }, { status }),
  )
  expect((await send()).status).toBe(400)
  expect((await send()).status).toBe(400)
  expect(upstream).toHaveBeenCalledTimes(1)
  expect(log().status).toBe(status)
})
it('distinguishes invalid JSON without sending the request', async () => {
  const { send } = await proxy()
  expect((await send('private-prompt')).status).toBe(400)
  expect(endpoint.failure()).toContain('请求体解析失败')
  expect(upstream).not.toHaveBeenCalled()
  expect(log().stage).toBe('request')
})
it('reports every exceeded Go window and the latest of their reset instants', async () => {
  const { send } = await proxy('opencode-go')
  const latest = '2099-02-01T00:01:00Z'
  upstream.mockResolvedValueOnce(
    Response.json({
      usage: {
        rolling: { ...ok, percent: 100, resetsAt: '2099-02-01T06:00:00+08:00' },
        weekly: { ...ok, status: 'rate-limited', resetsAt: latest },
        monthly: ok,
      },
    }),
  )
  expect((await send()).status).toBe(400)
  expect(endpoint.failure()).toContain('滚动、每周')
  expect(endpoint.failure()).not.toContain('每月')
  expect(endpoint.failure()).toContain(new Date(latest).toLocaleString('zh-CN', { hour12: false }))
  expect(upstream).toHaveBeenCalledTimes(1)
  expect(log().category).toBe('quota_limit')
})
it('preserves Go balance cutoff and ledger even after a trailing reset', async () => {
  const { send, observe } = await proxy('opencode-go')
  upstream.mockResolvedValueOnce(Response.json({ usage: quota }))
  const { controller } = stream(
    'data: {"usage":{"opencode":{"billing_source":"balance"},"prompt_tokens":7}}\n\n' + done,
  )
  const reader = (await send()).body!.getReader()
  await reader.read()
  controller.error(transport('ECONNRESET'))
  await reader.read()
  expect(observe).toHaveBeenCalledOnce()
  expect(endpoint.failure()).toContain('工作区余额')
  expect((await send()).status).toBe(400)
  expect(upstream).toHaveBeenCalledTimes(2)
  expect(log().category).toBe('balance')
})

it.each(['unreachable', 'forbidden', 'invalid'])(
  'fails closed when Go usage is %s',
  async (mode) => {
    const { send } = await proxy('opencode-go')
    if (mode === 'unreachable') upstream.mockRejectedValue(transport('ECONNREFUSED'))
    else
      upstream.mockResolvedValue(
        new Response('private-reply', { status: mode === 'forbidden' ? 403 : 200 }),
      )
    expect((await send()).status).toBe(400)
    expect(endpoint.failure()).toBe('无法确认 Go 订阅用量，已暂停发送')
    expect(upstream).toHaveBeenCalledTimes(1)
    expect(log()).toMatchObject({
      stage: 'quota',
      category: 'quota_unknown',
      status: mode === 'unreachable' ? null : mode === 'forbidden' ? 403 : 200,
      code: mode === 'unreachable' ? 'ECONNREFUSED' : null,
      bytes: mode === 'invalid' ? Buffer.byteLength('private-reply') : 0,
    })
  },
)

it('does not replay a mixed connection failure or assume the first error applies to every address', async () => {
  const { send } = await proxy()
  const mixed = new AggregateError([transport('ECONNREFUSED'), transport('ECONNRESET')])
  upstream.mockRejectedValue(new TypeError('private-error', { cause: mixed }))
  expect((await send()).status).toBe(400)
  expect(upstream).toHaveBeenCalledTimes(1)
  expect(log().category).toBe('headers_interrupted')
})

it('records cancellation instead of blaming either side for interrupted streaming', async () => {
  const { send, parent } = await proxy()
  const { cancel } = stream(usage)
  const reader = (await send()).body!.getReader()
  await reader.read()
  parent.abort()
  await expect(reader.read()).rejects.toThrow()
  expect(cancel).toHaveBeenCalledOnce()
  expect(endpoint.failure()).toBe('本轮已取消')
  expect(log()).toMatchObject({ stage: 'stream', category: 'cancelled', status: 200 })
})

it.each([
  ['deepseek', 'data: [DONE]'],
  ['openai', 'data: {"type":"response.completed"}'],
  ['openai', 'data: {"type":"response.failed","response":{"error":{"message":"private-error"}}}'],
  ['openai', 'data: {"type":"error","message":"private-error"}'],
  ['deepseek', 'event: error\r\ndata: {"message":"private-error"}'],
  ['deepseek', 'data: {"error":{"message":"private-error"}}'],
] as const)('uses normal EOF to delimit the last %s line %s', async (provider, text) => {
  const { send } = await proxy(provider)
  upstream.mockResolvedValueOnce(new Response(text))
  expect(await (await send()).text()).toBe(text)
  expect(endpoint.failure()).toBeUndefined()
  expect(getMainDiagnosticLogSnapshot().entries).toEqual([])
})

it('records response.incomplete usage once at EOF across a split UTF-8 character', async () => {
  const { send, observe } = await proxy('openai')
  const text =
    'data: {"type":"response.incomplete","response":{"id":"resp_3","usage":{"input_tokens":7,"output_tokens":2},"text":"中"}}'
  const bytes = encode(text)
  const split = bytes.indexOf(0xe4) + 1
  upstream.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.slice(0, split))
          controller.enqueue(bytes.slice(split))
          controller.close()
        },
      }),
    ),
  )
  expect(await (await send()).text()).toBe(text)
  expect(endpoint.failure()).toBeUndefined()
  expect(observe).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      id: 'resp_3',
      usage: expect.objectContaining({ input_tokens: 7, output_tokens: 2 }),
    }),
  )
})

it.each([
  ['deepseek', 'data: [DONE]'],
  ['openai', 'data: {"type":"response.incomplete","response":{"usage":{"input_tokens":1}}}'],
  ['openai', 'data: {"type":"response.failed"'],
  ['openai', 'event: error\ndata: {"message":"private'],
] as const)('never flushes an unterminated %s line on reset (%s)', async (provider, text) => {
  const { send, observe } = await proxy(provider)
  const { controller } = stream(text)
  const reader = (await send()).body!.getReader()
  expect((await reader.read()).value).toEqual(encode(text))
  controller.error(transport('ECONNRESET'))
  await expect(reader.read()).rejects.toThrow()
  expect(endpoint.failure()).toBe('模型回复中途断开')
  expect(log().category).toBe('stream_interrupted')
  expect(observe).not.toHaveBeenCalled()
})

it('flushes decoder bytes before checking the final marker and resets empty SSE event names', () => {
  const chat = responseObserver('deepseek-flash', vi.fn(), true)
  expect(chat.push(encode('event: error\r\n\r\ndata: {"choices":[]}\n\ndata: [DONE]'))).toBe(false)
  expect(chat.push(Uint8Array.of(0xe4))).toBe(false)
  expect(chat.finish()).toBe(false)
})
