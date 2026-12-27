import { localDelegationPrompt } from '../../../agent-core/runtime/local-delegation-guidance'
import { fixture } from '../../../session-delegation/local-test-fixture'
import { delegateNames } from './delegate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { McpToolHost, type ToolPermissionController } from '../../../agent-core/tools/tool-host'
import type { PermissionMode, ToolExecutionContext } from '../../../agent-core/tools/types'
import type { SessionOpenCoordinator } from '../../../agent/session-open-coordinator'
import { StudioSessionToolModule } from './index'

function makeContext(
  permissionMode: PermissionMode,
  overrides: Partial<ToolExecutionContext> = {},
): ToolExecutionContext {
  return {
    agentBackend: 'codex',
    permissionMode,
    conversationId: 'agent-1-source',
    agentRunId: 'run-1',
    trustedWorkspace: {
      kind: 'local',
      rootPath: '/workspace/demo',
      workspaceKey: '/workspace/demo',
      ...(permissionMode === 'full' ? { fullLocalAccess: true } : {}),
    },
    ...overrides,
  }
}

async function callMcp(
  port: number,
  token: string,
  method: 'tools/list' | 'tools/call',
  params: Record<string, unknown> = {},
) {
  const res = await fetch(`http://127.0.0.1:${port}/mcp?session=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  return (await res.json()) as {
    result?: {
      isError?: boolean
      tools?: Array<{ name: string }>
      content?: Array<{ type: string; text?: string }>
    }
    error?: { code: number; message: string }
  }
}

describe('StudioSessionToolModule unified authorization regression', () => {
  let mode: PermissionMode = 'full'
  let allowConfirm = true
  let requestConfirmation: ReturnType<typeof vi.fn>
  let requestOpenSession: ReturnType<typeof vi.fn>
  let host: McpToolHost | null = null
  let port = 0
  let local: Awaited<ReturnType<typeof fixture>>

  beforeEach(async () => {
    mode = 'full'
    allowConfirm = true
    requestConfirmation = vi.fn(async () => allowConfirm)
    const permission: ToolPermissionController = {
      getMode: () => mode,
      needsConfirmation: (_toolName, annotations, options) => {
        const effective = options?.permissionMode ?? mode
        if (effective === 'full') return false
        if (effective === 'strict') return !annotations?.readOnlyHint
        return Boolean(annotations?.destructiveHint)
      },
      requestConfirmation:
        requestConfirmation as unknown as ToolPermissionController['requestConfirmation'],
    }
    requestOpenSession = vi.fn(async (input) => ({
      requestId: 'req-1',
      ok: true,
      mode: input.send ? ('started' as const) : ('draft' as const),
      sessionId: 'conv-new',
      focused: true,
    }))
    local = await fixture()
    host = new McpToolHost(permission)
    host.registerModule(
      new StudioSessionToolModule(
        {
          requestOpenSession,
        } as unknown as SessionOpenCoordinator,
        local.service,
      ),
    )
    port = await host.start()
  })

  afterEach(async () => {
    await host?.stop()
    host = null
  })

  it('authorizes all five tools through the broker on each turn and runs the local adapter', async () => {
    const call = (
      token: string,
      name = 'studio_delegate_start',
      args: Record<string, unknown> = { task: '检查', wait: false },
    ) => callMcp(port, token, 'tools/call', { name, arguments: args })
    for (const next of ['full', 'auto', 'strict', 'full'] as const) {
      mode = next
      allowConfirm = false
      const token = host!.createToolSession(makeContext(mode))
      const names = (await callMcp(port, token, 'tools/list')).result!.tools!.map((t) => t.name)
      expect(names).toEqual(expect.arrayContaining(delegateNames))
      const res = await call(token)
      if (mode === 'strict') {
        expect(res.result?.isError).toBe(true)
        continue
      }
      const result = JSON.parse(res.result!.content![0].text!)
      expect(result).toMatchObject({ ok: true, status: 'running' })
      const read = await call(token, 'studio_delegate_read', { sessionId: result.sessionId })
      expect(JSON.parse(read.result!.content![0].text!)).toMatchObject({
        ok: true,
        status: 'running',
      })
    }
    expect(local.startStudioRun).toHaveBeenCalledTimes(3)
    expect(requestConfirmation).toHaveBeenCalledOnce()
    const token = host!.createToolSession(makeContext('full'))
    const forged = await call(token, 'studio_delegate_start', { task: '检查', project: '/other' })
    expect(JSON.parse(forged.result!.content![0].text!)).toMatchObject({
      ok: false,
      code: 'INVALID_INPUT',
    })
    for (const override of [
      {
        trustedWorkspace: {
          kind: 'local' as const,
          workspaceKey: '/other',
          rootPath: '/workspace/demo',
        },
      },
      { conversationId: 'owner-desk-x' },
      { conversationId: 'bot-worker-x' },
      { trustedWorkspace: { kind: 'global' as const, workspaceKey: null } },
      {},
    ]) {
      if (!Object.keys(override).length) host!.setModuleEnabled('studio-session', false)
      const denied = host!.createToolSession(makeContext('full', override))
      const names = (await callMcp(port, denied, 'tools/list')).result!.tools!.map((t) => t.name)
      for (const name of delegateNames) {
        expect(names).not.toContain(name)
        expect((await call(denied, name)).result?.isError).toBe(true)
      }
    }
    expect(local.startStudioRun).toHaveBeenCalledTimes(3)
  })

  it.each(['agy', 'codex', 'claude-code', 'claude-local', 'opencode'] as const)(
    'lists and executes the same five tools for %s and hides them when disabled',
    async (harness) => {
      // Both Claude credential modes use the same Claude Code transport and broker identity.
      const context = makeContext('full', {
        agentBackend: harness === 'claude-local' ? 'claude-code' : harness,
      })
      const token = host!.createToolSession(context)
      const tools = (await callMcp(port, token, 'tools/list')).result!.tools!
      expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(delegateNames))
      expect(localDelegationPrompt(tools)).toContain('studio_delegate_start')
      const call = async (verb: string, args: Record<string, unknown>) => {
        const result = await callMcp(port, token, 'tools/call', {
          name: 'studio_delegate_' + verb,
          arguments: args,
        })
        expect(result.result?.isError).not.toBe(true)
        return JSON.parse(result.result!.content![0].text!)
      }
      const { sessionId } = await call('start', { task: '检查', wait: false })
      expect(await call('interrupt', { sessionId })).toMatchObject({ status: 'interrupted' })
      expect(await call('wait', { sessionIds: [sessionId] })).toMatchObject({ allSettled: true })
      expect(await call('send', { sessionId, message: '请继续', wait: false })).toMatchObject({
        status: 'running',
        sessionId,
      })
      expect(await call('read', { sessionId })).toMatchObject({ status: 'running', sessionId })
      host!.setModuleEnabled('studio-session', false)
      const disabled = host!.createToolSession(context)
      const hidden = (await callMcp(port, disabled, 'tools/list')).result!.tools!
      expect(localDelegationPrompt(hidden)).toBe('')
      for (const name of delegateNames) {
        expect(hidden.map((t) => t.name)).not.toContain(name)
        const denied = await callMcp(port, disabled, 'tools/call', {
          name,
          arguments: { sessionId },
        })
        expect(denied.result?.isError).toBe(true)
      }
      expect(local.startStudioRun).toHaveBeenCalledTimes(2)
      expect(requestConfirmation).not.toHaveBeenCalled()
    },
  )

  it('executes directly in full access mode without confirmation', async () => {
    mode = 'full'
    const token = host!.createToolSession(makeContext('full'))
    const list = await callMcp(port, token, 'tools/list')
    expect(list.result?.tools?.map((t) => t.name)).toContain('studio_new_session')

    const res = await callMcp(port, token, 'tools/call', {
      name: 'studio_new_session',
      arguments: {
        title: 'Claude SDK 讨论',
        prompt: '核查 @anthropic-ai/claude-agent-sdk 依赖',
        send: true,
        harness: 'agy',
      },
    })

    expect(res.result?.isError).not.toBe(true)
    expect(requestConfirmation).not.toHaveBeenCalled()
    expect(requestOpenSession).toHaveBeenCalledWith({
      workspaceKind: 'local',
      workspaceKey: '/workspace/demo',
      sourceConversationId: 'agent-1-source',
      title: 'Claude SDK 讨论',
      prompt: '核查 @anthropic-ai/claude-agent-sdk 依赖',
      send: true,
      harness: 'antigravity',
      focus: true,
    })
  })

  it('executes in auto mode and enforces confirmation after switching to strict mode on next turn', async () => {
    mode = 'auto'
    const autoToken = host!.createToolSession(makeContext('auto'))
    const autoRes = await callMcp(port, autoToken, 'tools/call', {
      name: 'studio_new_session',
      arguments: { prompt: '开始讨论架构', send: true },
    })
    expect(autoRes.result?.isError).not.toBe(true)
    expect(requestConfirmation).not.toHaveBeenCalled()
    expect(requestOpenSession).toHaveBeenCalledTimes(1)

    // Switch to strict mode on the next turn: confirmation is now required.
    mode = 'strict'
    allowConfirm = false
    const strictToken = host!.createToolSession(makeContext('strict'))
    const deniedRes = await callMcp(port, strictToken, 'tools/call', {
      name: 'studio_new_session',
      arguments: { prompt: '开始讨论架构', send: true },
    })
    expect(deniedRes.result?.isError).toBe(true)
    expect(requestConfirmation).toHaveBeenCalledTimes(1)
    expect(requestOpenSession).toHaveBeenCalledTimes(1)

    // Approved in strict mode executes cleanly.
    allowConfirm = true
    const approvedRes = await callMcp(port, strictToken, 'tools/call', {
      name: 'studio_new_session',
      arguments: { prompt: '开始讨论架构', send: true },
    })
    expect(approvedRes.result?.isError).not.toBe(true)
    expect(requestOpenSession).toHaveBeenCalledTimes(2)
  })

  it('denies execution and hides tool when module is disabled', async () => {
    mode = 'full'
    host!.setModuleEnabled('studio-session', false)
    const token = host!.createToolSession(makeContext('full'))

    const list = await callMcp(port, token, 'tools/list')
    expect(list.result?.tools?.map((t) => t.name) ?? []).not.toContain('studio_new_session')

    const res = await callMcp(port, token, 'tools/call', {
      name: 'studio_new_session',
      arguments: { prompt: '讨论问题', send: true },
    })
    expect(res.result?.isError).toBe(true)
    expect(requestOpenSession).not.toHaveBeenCalled()
  })

  it('rejects non-local, scheduled, and invalid-harness requests', async () => {
    mode = 'full'

    // Global (non-local) workspace
    const globalToken = host!.createToolSession(
      makeContext('full', {
        trustedWorkspace: { kind: 'global', workspaceKey: null, fullLocalAccess: true },
      }),
    )
    const globalList = await callMcp(port, globalToken, 'tools/list')
    expect(globalList.result?.tools?.map((t) => t.name) ?? []).not.toContain('studio_new_session')
    const globalRes = await callMcp(port, globalToken, 'tools/call', {
      name: 'studio_new_session',
      arguments: { prompt: 'hello' },
    })
    expect(globalRes.result?.isError).toBe(true)

    // Scheduled background task
    const scheduledToken = host!.createToolSession(
      makeContext('full', {
        scheduledTaskPolicy: {
          taskId: 'task-1',
          runId: 'srun-1',
          allowedTools: [],
          allowNetwork: false,
        } as never,
      }),
    )
    const scheduledList = await callMcp(port, scheduledToken, 'tools/list')
    expect(scheduledList.result?.tools?.map((t) => t.name) ?? []).not.toContain(
      'studio_new_session',
    )
    const scheduledRes = await callMcp(port, scheduledToken, 'tools/call', {
      name: 'studio_new_session',
      arguments: { prompt: 'hello' },
    })
    expect(scheduledRes.result?.isError).toBe(true)

    // Unsupported local harness (cursor-cli is remote CodexHost only)
    const localToken = host!.createToolSession(makeContext('full'))
    const badHarness = await callMcp(port, localToken, 'tools/call', {
      name: 'studio_new_session',
      arguments: { prompt: 'hello', harness: 'cursor-cli' },
    })
    expect(JSON.parse(badHarness.result?.content?.[0]?.text ?? '{}')).toMatchObject({
      ok: false,
      code: 'INVALID_INPUT',
    })
    expect(requestOpenSession).not.toHaveBeenCalled()
  })
})
