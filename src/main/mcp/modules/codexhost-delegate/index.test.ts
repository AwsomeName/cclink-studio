import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { McpToolHost, type ToolPermissionController } from '../../../agent-core/tools/tool-host'
import type { ToolExecutionContext } from '../../../agent-core/tools/types'
import { registerHostAgentExposure } from '../../../hosts/host-agent-exposure'
import type { PermissionMode } from '../../../../shared/settings-constants'
import type { CodexHostDelegationService } from '../../../codexhost/codexhost-delegation-service'
import { CodexHostSessionError } from '../../../codexhost/codexhost-session-service'
import { CodexHostDelegateToolModule } from './index'

const MAC_NORMAL = '11111111-1111-4111-8111-111111111111'
const MAC_PROD = '22222222-2222-4222-8222-222222222222'

function makeContext(
  permissionMode: PermissionMode,
  overrides: Partial<ToolExecutionContext> = {},
): ToolExecutionContext {
  return {
    agentBackend: 'codex',
    permissionMode,
    conversationId: 'conv-local-1',
    trustedWorkspace: {
      kind: 'local',
      rootPath: '/Users/apple/work/demo',
      workspaceKey: 'local:/Users/apple/work/demo',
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

describe('CodexHostDelegateToolModule unified authorization regression', () => {
  let mode: PermissionMode = 'full'
  let allowConfirm = true
  let production = new Set<string>()
  let onConfirm: (request: { summary?: Array<{ value: string }> }) => void = () => {}
  let unregisterExposure: (() => void) | undefined
  let requestConfirmation: ReturnType<typeof vi.fn>
  let service: {
    resolveTargetMachineId: ReturnType<typeof vi.fn>
    listAuthorizedHosts: ReturnType<typeof vi.fn>
    interruptSession: ReturnType<typeof vi.fn>
    startTask: ReturnType<typeof vi.fn>
  }
  let host: McpToolHost | null = null
  let port = 0

  beforeEach(async () => {
    mode = 'full'
    allowConfirm = true
    production = new Set([MAC_PROD])
    onConfirm = () => {}
    requestConfirmation = vi.fn(async (request) => {
      onConfirm(request)
      return allowConfirm
    })
    const permission: ToolPermissionController = {
      getMode: () => mode,
      needsConfirmation: (_tool, annotations) => mode === 'strict' && !annotations?.readOnlyHint,
      requestConfirmation,
      requestCommandDecision: async (request) => {
        onConfirm(request)
        return allowConfirm ? 'approved' : 'denied'
      },
    }
    unregisterExposure = registerHostAgentExposure({
      focusContext: () => '',
      environment: () => ({}),
      production: () => ({ known: true, any: false, match: () => null }),
      codexHostProduction: (machineId) =>
        production.has(machineId)
          ? { known: true, production: true, hostName: '线上生产机' }
          : { known: true, production: false, hostName: '副Mac-Pro' },
    })
    service = {
      resolveTargetMachineId: vi.fn((params: Record<string, unknown>) =>
        params.host === '线上生产机' ? MAC_PROD : MAC_NORMAL,
      ),
      listAuthorizedHosts: vi.fn(async () => [{ machineId: MAC_NORMAL, name: '副Mac-Pro' }]),
      interruptSession: vi.fn(async () => ({ status: 'interrupted' })),
      startTask: vi.fn(async () => ({
        sessionId: 'ch1:abc',
        machineId: MAC_NORMAL,
        machineName: '副Mac-Pro',
        workspacePath: '/repo',
        harness: 'codex',
        status: 'completed',
        link: 'online',
        turnCount: 1,
        reply: 'ok',
        recentCommands: [],
        changedFiles: [],
        pendingInteractions: [],
      })),
    }
    host = new McpToolHost(permission)
    host.registerModule(
      new CodexHostDelegateToolModule(service as unknown as CodexHostDelegationService),
    )
    port = await host.start()
  })

  afterEach(async () => {
    await host?.stop()
    host = null
    unregisterExposure?.()
  })

  it('passes the host-issued caller to interrupt so only its own wake is consumed', async () => {
    const path = '/local'
    const token = host!.createToolSession(
      makeContext('full', {
        conversationId: 'agent-1-parent',
        agentRunId: 'parent-turn',
        trustedWorkspace: { kind: 'local', rootPath: path, workspaceKey: path },
      }),
    )
    const result = await callMcp(port, token, 'tools/call', {
      name: 'codexhost_delegate_interrupt',
      arguments: { sessionId: 'remote', caller: { id: 'agent-1-other' } },
    })
    expect(result.result?.isError).not.toBe(true)
    expect(service.interruptSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'remote',
        caller: expect.objectContaining({ id: 'agent-1-parent', path, runId: 'parent-turn' }),
      }),
    )
  })

  it('executes directly in full mode on non-production hosts without prompting', async () => {
    mode = 'full'
    const token = host!.createToolSession(makeContext('full'))
    const res = await callMcp(port, token, 'tools/call', {
      name: 'codexhost_delegate_start',
      arguments: { host: '副Mac-Pro', project: 'demo', task: 'check build' },
    })
    expect(res.result?.isError).not.toBe(true)
    const body = JSON.parse(res.result?.content?.[0]?.text ?? '{}')
    expect(body).toMatchObject({ ok: true, status: 'completed' })
    expect(service.startTask).toHaveBeenCalledOnce()
    expect(requestConfirmation).not.toHaveBeenCalled()
  })

  it('requires explicit human confirmation on production hosts even in full mode', async () => {
    mode = 'full'
    const token = host!.createToolSession(makeContext('full'))
    allowConfirm = false
    const denied = await callMcp(port, token, 'tools/call', {
      name: 'codexhost_delegate_start',
      arguments: { host: '线上生产机', project: 'prod-api', task: 'check status' },
    })
    expect(denied.result?.isError).toBe(true)
    expect(service.startTask).not.toHaveBeenCalled()

    allowConfirm = true
    const ok = await callMcp(port, token, 'tools/call', {
      name: 'codexhost_delegate_start',
      arguments: { host: '线上生产机', project: 'prod-api', task: 'check status' },
    })
    expect(ok.result?.isError).not.toBe(true)
    expect(service.startTask).toHaveBeenCalledOnce()
  })

  it('follows auto and strict permission modes and mode switches across turns', async () => {
    // Strict mode: read-only allowed directly, write requires confirmation
    mode = 'strict'
    const strictToken = host!.createToolSession(makeContext('strict'))
    const listRes = await callMcp(port, strictToken, 'tools/call', {
      name: 'codexhost_hosts_list',
      arguments: {},
    })
    expect(listRes.result?.isError).not.toBe(true)
    expect(requestConfirmation).not.toHaveBeenCalled()

    allowConfirm = false
    const deniedWrite = await callMcp(port, strictToken, 'tools/call', {
      name: 'codexhost_delegate_start',
      arguments: { host: '副Mac-Pro', project: 'demo', task: 'run build' },
    })
    expect(deniedWrite.result?.isError).toBe(true)
    expect(service.startTask).not.toHaveBeenCalled()

    // Switch to full on next turn -> executes immediately
    mode = 'full'
    const fullToken = host!.createToolSession(makeContext('full'))
    const nextTurn = await callMcp(port, fullToken, 'tools/call', {
      name: 'codexhost_delegate_start',
      arguments: { host: '副Mac-Pro', project: 'demo', task: 'run build' },
    })
    expect(nextTurn.result?.isError).not.toBe(true)
    expect(service.startTask).toHaveBeenCalledOnce()
  })

  it('blocks disabled module and out-of-bounds remote or non-interactive contexts', async () => {
    // Remote workspace context (prevents cross-host delegation loops)
    const remoteContext = makeContext('full', {
      trustedWorkspace: {
        kind: 'remote',
        workspaceKey: `codexhost:${MAC_NORMAL}:/repo`,
      },
    })
    expect(
      host!.getToolsVisibleTo(remoteContext).some((t) => t.name === 'codexhost_delegate_start'),
    ).toBe(false)
    const remoteToken = host!.createToolSession(remoteContext)
    const remoteCall = await callMcp(port, remoteToken, 'tools/call', {
      name: 'codexhost_delegate_start',
      arguments: { host: '副Mac-Pro', project: 'demo', task: 'loop' },
    })
    expect(remoteCall.result?.isError).toBe(true)
    expect(service.startTask).not.toHaveBeenCalled()

    // Module disabled by user
    host!.setModuleEnabled('codexhost-delegate', false)
    const fullContext = makeContext('full')
    expect(
      host!.getToolsVisibleTo(fullContext).some((t) => t.name === 'codexhost_delegate_start'),
    ).toBe(false)
    const disabledToken = host!.createToolSession(fullContext)
    const disabledCall = await callMcp(port, disabledToken, 'tools/call', {
      name: 'codexhost_hosts_list',
      arguments: {},
    })
    expect(disabledCall.result?.isError).toBe(true)
  })

  it('shows the whole production task and refuses one too long to show', async () => {
    let shown = ''
    onConfirm = ({ summary = [] }) => {
      expect(summary.length).toBeLessThanOrEqual(16)
      expect(summary.every((row) => row.value.length <= 1024)).toBe(true)
      shown = summary.map((row) => row.value).join('')
    }
    const token = host!.createToolSession(makeContext('full'))
    const call = (task: string) =>
      callMcp(port, token, 'tools/call', {
        name: 'codexhost_delegate_start',
        arguments: { host: '线上生产机', project: 'p'.repeat(3_000), task },
      })
    await call('检查状态 '.repeat(200) + '最后删除数据库')
    expect(shown).toContain('最后删除数据库')
    expect(service.startTask).toHaveBeenCalledOnce()

    shown = ''
    const refused = await call('x'.repeat(10_001))
    expect(refused.result?.content?.[0]?.text).toContain('内容过长')
    expect(shown).toBe('')
    expect(service.startTask).toHaveBeenCalledOnce()
  })

  it('refuses when the host became production while an ordinary confirmation was open', async () => {
    mode = 'strict'
    onConfirm = () => production.add(MAC_NORMAL)
    const token = host!.createToolSession(makeContext('strict'))
    const res = await callMcp(port, token, 'tools/call', {
      name: 'codexhost_delegate_start',
      arguments: { host: '副Mac-Pro', project: 'demo', task: 'run build' },
    })
    expect(res.result?.content?.[0]?.text).toContain('CODEXHOST_DELEGATE_TARGET_CHANGED')
    expect(service.startTask).not.toHaveBeenCalled()
  })

  it('returns the created session when its first turn could not be confirmed', async () => {
    service.startTask.mockRejectedValue(
      new CodexHostSessionError('DELIVERY_UNKNOWN', '送达待核对', { createdSessionId: 'ch1:kept' }),
    )
    const token = host!.createToolSession(makeContext('full'))
    const res = await callMcp(port, token, 'tools/call', {
      name: 'codexhost_delegate_start',
      arguments: { host: '副Mac-Pro', project: 'demo', task: 'run build' },
    })
    expect(JSON.parse(res.result?.content?.[0]?.text ?? '{}')).toMatchObject({
      ok: false,
      reason: 'DELIVERY_UNKNOWN',
      sessionId: 'ch1:kept',
      actionHint: expect.stringContaining('不要直接重新发起'),
    })
  })
})
