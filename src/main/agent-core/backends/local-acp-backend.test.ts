import { join } from 'node:path'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGY_PROFILE,
  probeAcpRuntime,
  buildAcpEnvironment,
  LocalAcpBackend,
  AgySessionConfig,
  connectAcp,
  resolveAcpExecutable,
  resolveAgySessionModel,
  classifyAcpSessionOpenError,
} from './local-acp-backend'

const temporaryDirectories: string[] = []
const textOnly = { disableBuiltinTools: true, allowedTools: [] as string[] }

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  )
})

async function fakeBackend(agentName = AGY_PROFILE.agentName, delegate = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-acp-fake-')))
  temporaryDirectories.push(root)
  const executable = join(root, 'fake-agy.mjs')
  await writeFile(executable, FAKE_AGY.replace('__NAME__', agentName), { mode: 0o700 })
  const events: Array<{ type: string; data: unknown }> = []
  const backend = new LocalAcpBackend({
    profile: AGY_PROFILE,
    delegation: delegate ? { mode: 'edit', fullAccess: true, projectRoot: root } : undefined,
    workspaceRoot: join(root, 'workspaces'),
    resolveExecutable: async () => executable,
  })
  backend.onEvent((type, data) => events.push({ type, data }))
  return { backend, events, root }
}

it.each(['WRITE', 'FOREIGN_WRITE', 'PERMANENT_WRITE'])(
  'binds full ACP delegation to the active session and one-shot option for %s',
  async (command) => {
    const { backend, events } = await fakeBackend(AGY_PROFILE.agentName, true)
    try {
      await backend.sendMessage(command)
      expect(events.find((e) => e.type === 'complete')?.data).toMatchObject({
        result: command === 'WRITE' ? 'allow' : 'cancelled',
      })
    } finally {
      await backend.destroy()
    }
  },
)
it.runIf(process.env.CCLINK_AGY_CONFIG_SMOKE === '1')(
  'checks installed agy through the Studio ACP negotiator without a prompt',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-agy-config-')))
    temporaryDirectories.push(root)
    console.info('ACP scratch', root)
    const signal = AbortSignal.timeout(30000)
    const exe = await resolveAcpExecutable(AGY_PROFILE)
    const { child, connection } = await connectAcp(
      AGY_PROFILE,
      exe!,
      root,
      {
        onPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
        onUpdate: () => {},
        onExit: () => {},
      },
      { signal, detached: true, environment: { TMPDIR: root } },
    )
    const abort = () => connection.close(Error('timeout'))
    signal.addEventListener('abort', abort, { once: true })
    try {
      const { agent } = connection
      const opened = await agent.request('session/new', { cwd: root, mcpServers: [] })
      const config = new AgySessionConfig()
      const initial = resolveAgySessionModel(opened).effectiveModel
      console.info('initial model', initial)
      await config.apply(agent, opened.sessionId, opened, true, undefined, signal)
      for (const target of [
        'gemini-4-carbon-medium',
        'gemini-4-carbon-high',
        'gemini-4-carbon',
        'gemini-4-carbon-medium',
        undefined,
      ]) {
        const model = await config.apply(agent, opened.sessionId, undefined, false, target, signal)
        console.info('requested', target ?? 'default', 'verified', model)
        expect(model).toBe(
          target === 'gemini-4-carbon' ? 'gemini-4-carbon-high' : (target ?? initial),
        )
      }
      await expect(
        config.apply(agent, opened.sessionId, undefined, false, 'retired-model-x', signal),
      ).rejects.toThrow('切换 agy 模型失败')
      await agent.request('session/close', { sessionId: opened.sessionId }).catch(() => {})
    } finally {
      signal.removeEventListener('abort', abort)
      connection.close()
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill('SIGKILL')
        }
        await exited
      }
    }
  },
  40000,
)

describe('text-only ACP runtime (agy)', () => {
  it.each([
    ['401 auth', '未登录'],
    ['unknown session', '已过期'],
    ['ETIMEDOUT', '网络异常'],
    ['已退出（code=1）', 'code=1'],
    ['internal', '恢复失败'],
  ])('only exposes safe session errors for %s', (reason, expected) => {
    for (const label of ['agy', 'OpenCode']) {
      const message = classifyAcpSessionOpenError(
        Error(reason + ': http://127.0.0.1:1/mcp?session=secret Bearer private'),
        'resume',
        label,
        '登录',
      ).message
      expect(message).toContain(expected)
      expect(message).not.toMatch(/127\.0|secret|Bearer|private/)
    }
  })
  it.each([
    ['echo "Error:  network unavailable" >&2; exit 1', 'failed'],
    ['echo "gemini-4-carbon  Carbon" ; exit 1', 'failed'],
    ['echo "Error:  network unavailable" >&2', 'failed'],
    ['echo "not logged in" >&2; exit 1', 'not-logged-in'],
    ['echo "gemini-4-carbon  Carbon"', 'ready'],
  ])('R1 judges model readiness from successful stdout only %s', async (command, state) => {
    const { root } = await fakeBackend()
    const executable = join(root, 'fake-agy.mjs')
    await writeFile(
      executable,
      '#!/bin/sh\nif [ "$1" = --version ]; then echo 1.6.4; exit 0; fi\n' + command + '\n',
    )
    const result = await probeAcpRuntime({ ...AGY_PROFILE, locations: () => [executable] })
    expect(result.state).toBe(state)
    expect(result.message).not.toContain('network unavailable')
  })
  it('cancels a stalled handshake and drains its process group on destroy', async () => {
    const { backend, root } = await fakeBackend()
    const file = join(root, 'ready')
    await writeFile(
      join(root, 'fake-agy.mjs'),
      // Only signal readiness once the subprocess has received initialize.
      '#!/bin/sh\nIFS= read -r request || exit 1\nprintf "%s" "$$" > ' +
        JSON.stringify(file) +
        '\nexec /bin/sleep 60\n',
    )
    const pending = backend.sendMessage('never prompt', textOnly)
    try {
      await vi.waitFor(
        async () => expect(await readFile(file, 'utf8')).toMatch(/^[1-9]\d*$/),
        10000,
      )
      const pid = Number(await readFile(file, 'utf8'))
      await backend.destroy()
      await pending
      expect(() => process.kill(-pid, 0)).toThrow()
      expect(await readdir(join(root, 'workspaces'))).toEqual([])
    } finally {
      await backend.destroy()
    }
  }, 15000)
  it('retains an unavailable native session without sending a new prompt', async () => {
    const { backend, events } = await fakeBackend()
    backend.setSessionId('original')
    try {
      await expect(backend.sendMessage('no fallback', textOnly)).rejects.toThrow('已过期')
      expect(backend.getSessionId()).toBe('original')
      expect(events).toEqual([])
    } finally {
      await backend.destroy()
    }
  })
  it('refuses turns that would carry tools', async () => {
    const backend = new LocalAcpBackend({
      profile: AGY_PROFILE,
      workspaceRoot: '/must-not-create',
      resolveExecutable: async () => '/must-not-start',
    })
    await expect(backend.sendMessage('hello')).rejects.toThrow('纯文本步骤')
    expect(backend.getStatus().connected).toBe(false)
    await backend.destroy()
  })

  it('passes no Studio secrets to the runtime', () => {
    const saved = process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_API_KEY = 'must-not-leak'
    try {
      const environment = buildAcpEnvironment()
      expect(environment).not.toHaveProperty('ANTHROPIC_API_KEY')
      expect(environment.HOME).toBeTruthy()
      expect(environment.NO_PROXY).toBe(environment.no_proxy)
      expect(environment.NO_PROXY?.split(',')).toEqual(
        expect.arrayContaining(['127.0.0.1', 'localhost', '::1']),
      )
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_API_KEY
      else process.env.ANTHROPIC_API_KEY = saved
    }
  })

  it('answers text in its own empty workspace and removes it afterwards', async () => {
    const { backend, events, root } = await fakeBackend()
    await backend.sendMessage('hello', { conversationId: 'owner-x-a', runId: 'r1', ...textOnly })
    expect(backend.getSessionId()).toBe('fake-session-1')
    const complete = events.find((e) => e.type === 'complete')?.data as { result: string }
    expect(complete.result).toMatch(new RegExp('^cwd=' + join(root, 'workspaces', 'agy-')))
    expect(await readdir(join(root, 'workspaces'))).toHaveLength(1)
    await backend.destroy()
    expect(await readdir(join(root, 'workspaces'))).toHaveLength(0)
  })

  it('stops the turn when the runtime calls a tool that never asks permission', async () => {
    const { backend, events } = await fakeBackend()
    await expect(backend.sendMessage('READ', textOnly)).rejects.toThrow(/调用了工具（read/)
    expect(events.some((e) => e.type === 'complete')).toBe(false)
    await backend.destroy()
  })

  it('rejects an isolated tool_call_update even without a preceding tool_call', async () => {
    const { backend, events } = await fakeBackend()
    try {
      await expect(backend.sendMessage('UPDATE', textOnly)).rejects.toThrow(/调用了工具/)
      expect(events.some((e) => e.type === 'complete')).toBe(false)
    } finally {
      await backend.destroy()
    }
  })

  it('rejects permission requests and stops the turn', async () => {
    const { backend } = await fakeBackend()
    await expect(backend.sendMessage('WRITE', textOnly)).rejects.toThrow(/调用了工具（edit/)
    await backend.destroy()
  })

  it('cancels a running turn without completing it', async () => {
    const { backend, events } = await fakeBackend()
    await backend.start()
    const pending = backend.sendMessage('WAIT', textOnly)
    await vi.waitFor(() => expect(backend.getStatus().connected).toBe(true))
    await backend.abort()
    await pending
    expect(events.some((e) => e.type === 'complete')).toBe(false)
    await backend.destroy()
  })

  it('refuses a server that is not the expected implementation', async () => {
    const { backend } = await fakeBackend('Some Other Agent')
    await expect(backend.sendMessage('hello', textOnly)).rejects.toThrow('ACP 实现不匹配')
    await backend.destroy()
  })

  it('emits context_usage when the ACP server sends usage_update', async () => {
    const { backend, events } = await fakeBackend()
    await backend.sendMessage('USAGE', textOnly)
    const usageEvent = events.find(
      (e) => e.type === 'system' && (e.data as { subtype?: string })?.subtype === 'context_usage',
    )
    expect(usageEvent?.data).toMatchObject({
      subtype: 'context_usage',
      session_id: 'fake-session-1',
      contextUsage: {
        totalTokens: 16_000,
        maxTokens: 200_000,
        percentage: 8,
      },
    })
    await backend.destroy()
  })
})

const FAKE_AGY = `#!/usr/bin/env node
import readline from 'node:readline'

const lines = readline.createInterface({ input: process.stdin })
let pendingPromptId = null
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n')
const update = (sessionId, u) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: u } })

lines.on('line', (line) => {
  const message = JSON.parse(line)
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: {
      protocolVersion: 1,
      agentInfo: { name: '__NAME__', version: '1.5.18' },
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
      authMethods: [{ id: 'oauth-personal', name: 'Google' }]
    } })
  } else if(message.method==='session/resume'){
    send({jsonrpc:'2.0',id:message.id,error:{code:-32002,message:'unknown session secret'}})
  } else if (message.method === 'session/new') {
    send({ jsonrpc: '2.0', id: message.id, result: { sessionId: 'fake-session-1' } })
  } else if (message.method === 'session/prompt') {
    pendingPromptId = message.id
    const sid = message.params.sessionId
    const text = message.params.prompt[0]?.text ?? ''
    if (text.includes('WAIT')) return
    if (text.includes('READ')) {
      update(sid, { sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'read', title: 'File secret.txt', status: 'in_progress' })
      return
    }
    if (text.includes('WRITE')) {
      send({ jsonrpc: '2.0', id: 'permission-1', method: 'session/request_permission', params: {
        sessionId: text.includes('FOREIGN') ? 'different' : sid,
        toolCall: { toolCallId: 't2', kind: 'edit', title: 'File probe.txt' },
        options: [
          { optionId: 'always', name: 'Allow always', kind: 'allow_always' },
          ...(text.includes('PERMANENT') ? [] : [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }]),
          { optionId: 'reject', name: 'Reject once', kind: 'reject_once' }
        ]
      } })
      return
    }
    if (text.includes('UPDATE')) {
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
    }
    if (text.includes('USAGE')) {
      update(sid, { sessionUpdate: 'usage_update', used: 16000, size: 200000 })
    }
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'cwd=' + process.cwd() } })
    send({ jsonrpc: '2.0', id: pendingPromptId, result: { stopReason: 'end_turn' } })
    pendingPromptId = null
  } else if (message.id === 'permission-1') {
    if (pendingPromptId === null) return
    update('fake-session-1', {sessionUpdate:'agent_message_chunk',content:{type:'text',text:message.result?.outcome?.optionId ?? message.result?.outcome?.outcome}})
    send({ jsonrpc: '2.0', id: pendingPromptId, result: { stopReason: 'end_turn' } })
    pendingPromptId = null
  } else if (message.method === 'session/cancel' && pendingPromptId !== null) {
    send({ jsonrpc: '2.0', id: pendingPromptId, result: { stopReason: 'cancelled' } })
    pendingPromptId = null
  } else if (message.method === 'session/close') {
    send({ jsonrpc: '2.0', id: message.id, result: {} })
  }
})
`
