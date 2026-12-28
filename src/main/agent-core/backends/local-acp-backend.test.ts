import { join } from 'node:path'
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGY_PROFILE, buildAcpEnvironment, LocalAcpBackend } from './local-acp-backend'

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

describe('text-only ACP runtime (agy)', () => {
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
