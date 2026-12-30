import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildAgentResourceContext } from '../../agent/resource-context'
import { DEFAULT_SETTINGS } from '../../settings/types'
import { StudioSessionToolModule } from '../../mcp/modules/session'
import { fixture } from '../../session-delegation/local-test-fixture'
import { expect, it, vi } from 'vitest'
import { McpToolHost } from '../tools/tool-host'
import { ownerCodexCommand } from '../tools/owner-codex-command'
import { openResponsesEndpoint } from './opencode-openai'
import { OpenCodeBackend } from './opencode-backend'
import { runOwnerShellCommand } from './owner-shell-command'
import { runMacOwnerCommand } from './macos-owner-command'

const closeSession = vi.hoisted(() => vi.fn())
const previous = vi.hoisted(() => vi.fn())
const prompt = vi.hoisted(() => vi.fn())
const sessionUpdate = vi.hoisted(() => ({ current: null as ((event: unknown) => void) | null }))
vi.mock('./owner-shell-command', () => ({ runOwnerShellCommand: vi.fn() }))
vi.mock('./macos-owner-command', () => ({
  macOwnerCommandPolicy: vi.fn(),
  runMacOwnerCommand: vi.fn(),
}))
vi.mock('./opencode-acp', () => ({
  openCodeSession: async (
    _lease: unknown,
    _signal: unknown,
    endpoint?: { update?: (event: unknown) => void },
  ) => {
    previous(endpoint)
    sessionUpdate.current = endpoint?.update ?? null
    return {
      sessionId: 'session',
      close: closeSession,
      connection: { agent: { request: prompt } },
    }
  },
}))

it('uses the turn grant for My Space commands, including a resumed chat with a mounted page', async () => {
  const host = new McpToolHost({
    needsConfirmation: () => true,
    requestConfirmation: async () => false,
  })
  host.registerModule(ownerCodexCommand)
  const local = await fixture()
  host.registerModule(new StudioSessionToolModule(local.open, local.service))
  vi.spyOn(host, 'getPort').mockReturnValue(12345)
  const create = vi.spyOn(host, 'createToolSession')
  const backend = new OpenCodeBackend(
    { manager: { acquire: async () => ({ release: vi.fn() }) } } as never,
    host,
  )
  prompt.mockImplementation(async () => {
    const context = create.mock.calls.at(-1)![0]
    if (!context.runOwnerCommand) throw Error('missing command')
    await context.runOwnerCommand('echo test', true)
    return { stopReason: 'end_turn' }
  })
  for (const permissionMode of ['auto', 'full', 'strict'] as const) {
    if (permissionMode === 'strict') host.setModuleEnabled('studio-session', false)
    await backend.sendMessage('test', {
      permissionMode,
      workspacePath: process.cwd(),
      conversationId: 'agent-default',
      runId: permissionMode,
      machineAccess: { protectedRoots: [] },
      interactiveLocalMessage: true,
      ...(permissionMode === 'full' ? { browserAttachment: true } : {}),
    })
    const context = create.mock.calls.at(-1)![0]
    expect(context.backendToolNames).toContain('owner_command')
    const text = prompt.mock.calls.at(-1)![1].prompt[0].text
    expect(text.includes('studio_studio_delegate_start')).toBe(permissionMode !== 'strict')
    expect(runOwnerShellCommand).toHaveBeenCalledTimes(permissionMode === 'auto' ? 0 : 1)
    expect(runMacOwnerCommand).toHaveBeenCalledTimes(permissionMode === 'strict' ? 2 : 1)
  }
})

it.each(['process', 'tools', 'failure'] as const)(
  'waits for OpenCode cleanup before resume (%s)',
  async (last) => {
    const host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation: async () => true,
    })
    host.registerModule(ownerCodexCommand)
    vi.spyOn(host, 'getPort').mockReturnValue(12345)
    const backend = new OpenCodeBackend(
      { manager: { acquire: async () => ({ release: vi.fn() }) } } as never,
      host,
    )
    const events = vi.fn()
    backend.onEvent(events)
    const send = (runId: string) =>
      backend.sendMessage(runId, {
        workspacePath: process.cwd(),
        conversationId: 'agent-default',
        runId,
        interactiveLocalMessage: true,
      })
    let finishPrompt!: () => void, finishTools!: () => void, finishProcess!: () => void
    prompt.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPrompt = () => resolve({ stopReason: 'end_turn' })
        }),
    )
    closeSession.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finishProcess = resolve
      })
      if (last === 'failure') throw Error('close failed')
    })
    const cancelTools = host.cancelToolSession.bind(host)
    const cancel = vi.spyOn(host, 'cancelToolSession')
    cancel.mockImplementationOnce(async (token) => {
      await cancelTools(token)
      await new Promise<void>((resolve) => {
        finishTools = resolve
      })
    })
    const first = send('original')
    await vi.waitFor(() => expect(finishPrompt).toBeDefined())
    const oldUpdate = sessionUpdate.current!
    const update = (text: string) => ({
      sessionId: 'session',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    })
    expect(events).not.toHaveBeenCalledWith(
      'system',
      expect.objectContaining({ supplementViaRestart: true }),
    )
    oldUpdate(update('original'))
    expect(events).toHaveBeenCalledWith(
      'system',
      expect.objectContaining({ subtype: 'supplement_ready', supplementViaRestart: true }),
    )
    const stopped = vi.fn()
    const abort = backend.abort().then(stopped)
    finishPrompt()
    await vi.waitFor(() => expect(finishTools).toBeDefined())
    const [release, finish] =
      last === 'tools' ? [finishProcess, finishTools] : [finishTools, finishProcess]
    release()
    await new Promise((resolve) => setImmediate(resolve))
    expect(stopped).not.toHaveBeenCalled()
    await expect(send('early')).rejects.toThrow('正在运行')
    finish()
    if (last === 'failure') {
      await expect(abort).rejects.toThrow('未能确认')
      await expect(backend.waitForTerminalCleanup()).rejects.toThrow('未能确认')
      await first
      return
    }
    await Promise.all([first, abort])
    expect(events).not.toHaveBeenCalledWith('complete', expect.anything())
    prompt.mockImplementationOnce(async () => {
      oldUpdate(update('late'))
      sessionUpdate.current!(update('replacement'))
      return { stopReason: 'end_turn' }
    })
    await send('replacement')
    expect(previous.mock.calls.at(-1)![0].previous).toBe('session')
    expect(events.mock.calls.filter(([type]) => type === 'complete')).toEqual([
      ['complete', expect.objectContaining({ result: 'replacement' })],
    ])
    expect(events.mock.calls.filter(([, data]) => data.supplementViaRestart)).toHaveLength(2)
  },
)

it('emits context_usage snapshot when OpenCode sends ACP usage_update', async () => {
  const host = new McpToolHost({
    needsConfirmation: () => false,
    requestConfirmation: async () => true,
  })
  host.registerModule(ownerCodexCommand)
  vi.spyOn(host, 'getPort').mockReturnValue(12345)
  const backend = new OpenCodeBackend(
    { manager: { acquire: async () => ({ model: 'gpt-5', release: vi.fn() }) } } as never,
    host,
  )
  const events: Array<{ type: string; data: unknown }> = []
  backend.onEvent((type, data) => events.push({ type, data }))
  prompt.mockImplementationOnce(async () => {
    sessionUpdate.current?.({
      sessionId: 'session',
      update: { sessionUpdate: 'usage_update', used: 12_000, size: 128_000 },
    })
    return { stopReason: 'end_turn' }
  })

  await backend.sendMessage('hello', {
    permissionMode: 'auto',
    workspacePath: process.cwd(),
    conversationId: 'agent-default',
    runId: 'run-usage',
    interactiveLocalMessage: true,
  })

  const usageEvent = events.find(
    (event) =>
      event.type === 'system' && (event.data as { subtype?: string })?.subtype === 'context_usage',
  )
  expect(usageEvent?.data).toMatchObject({
    subtype: 'context_usage',
    session_id: 'session',
    contextUsage: {
      totalTokens: 12_000,
      maxTokens: 128_000,
      percentage: 9.4,
      model: 'gpt-5',
    },
  })
})

it.each(['session-worktree', 'capability-definition'] as const)(
  '%s keeps OpenCode commands and tools in the checkout on new and resumed sessions',
  async (execution) => {
    const host = new McpToolHost({
      getMode: () => 'full',
      needsConfirmation: () => false,
      requestConfirmation: async () => false,
    })
    host.registerModule(ownerCodexCommand)
    vi.spyOn(host, 'getPort').mockReturnValue(12345)
    const create = vi.spyOn(host, 'createToolSession')
    const acquire = vi.fn(async () => ({ release: vi.fn() }))
    const backend = new OpenCodeBackend({ manager: { acquire } } as never, host)
    const resourceContext = await buildAgentResourceContext({
      message: '',
      scope: { kind: 'all' },
      browserTabId: null,
      settings: DEFAULT_SETTINGS,
      context: { workspaceRef: { kind: 'local', path: '/project' } },
    })
    const cwd = await realpath(tmpdir())
    resourceContext.workspace.rootPath = cwd
    for (const session of [null, 'session']) {
      prompt.mockImplementationOnce(async () => {
        const context = create.mock.calls.at(-1)![0]
        expect(context.trustedWorkspace).toMatchObject({
          workspaceKey: '/project',
          rootPath: cwd,
          execution,
        })
        await context.runOwnerCommand!('pwd', true)
        expect(runOwnerShellCommand).toHaveBeenLastCalledWith('pwd', cwd, undefined)
        return { stopReason: 'end_turn' }
      })
      await backend.sendMessage('test', {
        conversationId: 'agent-default',
        runId: 'r' + session,
        interactiveLocalMessage: true,
        resourceContext,
        permissionMode: 'full',
        execution,
      })
      expect(previous.mock.calls.at(-1)![0].previous).toBe(session)
      expect(acquire).toHaveBeenCalledWith(
        'agent-default',
        '/project',
        undefined,
        expect.anything(),
      )
    }
  },
)

it('spawns OpenCode ACP in its own empty directory', async () => {
  const { openCodeSession } =
    await vi.importActual<typeof import('./opencode-acp')>('./opencode-acp')
  const home = await realpath(await mkdtemp(join(tmpdir(), 'studio-acp-')))
  try {
    const executable = join(home, 'probe')
    await writeFile(
      executable,
      `#!${process.execPath}
const {writeFileSync}=require('node:fs')
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line)
 if(id===undefined)return
 let result
 if(method==='initialize') result={protocolVersion:params.protocolVersion,agentInfo:{name:'OpenCode',version:'test'},agentCapabilities:{mcpCapabilities:{http:true},sessionCapabilities:{resume:{}}}}
 else {
  writeFileSync('../cwd',JSON.stringify([process.cwd(),params.cwd]))
  result={sessionId:'ses_test',configOptions:[{id:'model',name:'model',type:'select',currentValue:'openai/test',options:[{name:'test',value:'openai/test'}]}]}
 }
 console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
})`,
      { mode: 0o700 },
    )
    const session = await openCodeSession(
      { home, executable, version: 'test', model: 'test', effort: 'default' },
      new AbortController().signal,
    )
    try {
      expect(JSON.parse(await readFile(join(home, 'cwd'), 'utf8'))).toEqual([
        join(home, 'empty'),
        join(home, 'empty'),
      ])
    } finally {
      await session.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
it('aborts the upstream fetch when closing a turn endpoint', async () => {
  const saved = globalThis.fetch
  let active: AbortSignal | undefined
  const endpoint = await openResponsesEndpoint(
    { model: 'test', key: () => 'fixture' } as never,
    new Set(['studio_test']),
    new AbortController().signal,
    () => {},
  )
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, options) => {
    active = options?.signal ?? undefined
    return new Promise((_, reject) =>
      active?.addEventListener('abort', () => reject(Error('stopped'))),
    )
  })
  try {
    const reply = saved(endpoint.url + '/responses', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + endpoint.token },
      body: JSON.stringify({
        model: 'test',
        stream: true,
        store: false,
        tools: [{ name: 'studio_test', type: 'function' }],
      }),
    }).catch(() => null)
    await vi.waitFor(() => expect(active).toBeDefined())
    endpoint.close()
    expect(active?.aborted).toBe(true)
    await reply
  } finally {
    upstream.mockRestore()
    endpoint.close()
  }
})

it.each(['complete', 'truncated', 'early ACP', 'quota'] as const)(
  'settles ACP with the actual proxy outcome (%s)',
  async (outcome) => {
    const host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation: async () => true,
    })
    host.registerModule(ownerCodexCommand)
    vi.spyOn(host, 'getPort').mockReturnValue(12345)
    const lease = {
      model: 'kimi-k2.6',
      provider: 'opencode-go',
      sessionTag: 'fixture',
      key: () => 'fixture',
      release: vi.fn(),
    }
    const finish = vi.fn()
    const backend = new OpenCodeBackend(
      {
        manager: { acquire: async () => lease },
        createUsageObserver: () => ({ observe: vi.fn(), finish }),
      } as never,
      host,
    )
    const events = vi.fn()
    backend.onEvent(events)
    const { c, service, state } = await fixture()
    const { sessionId, activeTurnId } = await service.submit(c, { task: '检查', wait: false })
    const localFetch = globalThis.fetch
    const resetsAt = '2099-05-01T00:00:00Z'
    const ok = { status: 'ok', percent: 1, resetsAt }
    const monthly = outcome === 'quota' ? { ...ok, percent: 100 } : ok
    const upstream = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        usage: { rolling: ok, weekly: ok, monthly },
      }),
    )
    let reset!: () => void
    upstream.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            const text =
              outcome === 'complete' ? 'data: [DONE]\n\n' : 'data: {"finish_reason":"stop"}\n\n'
            controller.enqueue(new TextEncoder().encode(text))
            reset = () => controller.error(Error('private upstream error'))
          },
        }),
      ),
    )
    vi.stubGlobal('fetch', upstream)
    prompt.mockImplementationOnce(async () => {
      const { url, token } = previous.mock.calls.at(-1)![0]
      const response = await localFetch(url + '/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token },
        body: JSON.stringify({
          model: lease.model,
          stream: true,
          messages: [],
          tools: [{ type: 'function', function: { name: 'studio_owner_command' } }],
        }),
      })
      if (!response.ok) throw Error('private ACP error')
      const reader = response.body!.getReader()
      await reader.read()
      if (outcome !== 'early ACP') {
        reset()
        await reader.read().catch(() => null)
      }
      return { stopReason: 'end_turn' }
    })
    try {
      const send = backend.sendMessage('检查', {
        workspacePath: process.cwd(),
        conversationId: sessionId,
        runId: activeTurnId,
        interactiveLocalMessage: true,
      })
      if (outcome === 'complete') {
        await send
        expect(events).toHaveBeenCalledWith(
          'complete',
          expect.objectContaining({ is_error: false }),
        )
        expect(finish).toHaveBeenCalledWith('succeeded')
      } else {
        const message =
          outcome === 'quota'
            ? 'Go 已达订阅限额（每月），预计本地时间 ' +
              new Date(resetsAt).toLocaleString('zh-CN', { hour12: false }) +
              ' 恢复，未改用其他连接'
            : outcome === 'early ACP'
              ? 'OpenCode 客户端已断开'
              : '模型回复中途断开'
        const error = await send.catch((e: Error) => e)
        expect(error).toMatchObject({ message })
        expect(finish).toHaveBeenCalledWith('failed')
        expect(events).not.toHaveBeenCalledWith('complete', expect.anything())
        await state.finishRun(sessionId, activeTurnId!, 'failed', {
          message: (error as Error).message,
        })
        expect(await service.read(c, sessionId)).toMatchObject({ status: 'failed', error: message })
      }
    } finally {
      vi.unstubAllGlobals()
    }
  },
)

it.each(['response.failed', 'error'])(
  'keeps ACP rejection after the %s terminal event',
  async (type) => {
    const host = new McpToolHost({
      needsConfirmation: () => false,
      requestConfirmation: async () => true,
    })
    host.registerModule(ownerCodexCommand)
    vi.spyOn(host, 'getPort').mockReturnValue(12345)
    const lease = { model: 'gpt-5', provider: 'openai', key: () => 'fixture', release: vi.fn() }
    const finish = vi.fn()
    const backend = new OpenCodeBackend(
      {
        manager: { acquire: async () => lease },
        createUsageObserver: () => ({ observe: vi.fn(), finish }),
      } as never,
      host,
    )
    const events = vi.fn()
    backend.onEvent(events)
    const localFetch = globalThis.fetch
    const text = 'data: ' + JSON.stringify({ type, message: 'private provider error' }) + '\n\n'
    const upstream = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(text))
    vi.stubGlobal('fetch', upstream)
    let received: string | undefined
    prompt.mockImplementationOnce(async () => {
      const { url, token } = previous.mock.calls.at(-1)![0]
      const response = await localFetch(url + '/responses', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token },
        body: JSON.stringify({
          model: lease.model,
          stream: true,
          store: false,
          tools: [{ type: 'function', name: 'studio_owner_command' }],
        }),
      })
      received = await response.text()
      throw Error('private ACP error')
    })
    try {
      await expect(
        backend.sendMessage('检查', {
          workspacePath: process.cwd(),
          conversationId: 'agent-default',
          runId: 'protocol-error',
          interactiveLocalMessage: true,
        }),
      ).rejects.toThrow('OpenCode 对话中断，请检查运行环境和会话记录')
      expect(received).toBe(text)
      expect(upstream).toHaveBeenCalledOnce()
      expect(finish).toHaveBeenCalledWith('failed')
      expect(events).not.toHaveBeenCalledWith('complete', expect.anything())
    } finally {
      vi.unstubAllGlobals()
    }
  },
)
