import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { McpToolHost, type ToolPermissionController } from '../../../agent-core/tools/tool-host'
import type { ToolExecutionContext } from '../../../agent-core/tools/types'
import { registerHostAgentExposure } from '../../../hosts/host-agent-exposure'
import type { PermissionMode } from '../../../../shared/settings-constants'
import type { CodexHostDelegationService } from '../../../codexhost/codexhost-delegation-service'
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
  let unregisterExposure: (() => void) | undefined
  let requestConfirmation: ReturnType<typeof vi.fn>
  let service: {
    resolveTargetMachineId: ReturnType<typeof vi.fn>
    listAuthorizedHosts: ReturnType<typeof vi.fn>
    startTask: ReturnType<typeof vi.fn>
  }
  let host: McpToolHost | null = null
  let port = 0

  beforeEach(async () => {
    mode = 'full'
    allowConfirm = true
    requestConfirmation = vi.fn(async () => allowConfirm)
    const permission: ToolPermissionController = {
      getMode: () => mode,
      needsConfirmation: (_tool, annotations) => mode === 'strict' && !annotations?.readOnlyHint,
      requestConfirmation,
      requestCommandDecision: async () => (allowConfirm ? 'approved' : 'denied'),
    }
    unregisterExposure = registerHostAgentExposure({
      inventory: () => '',
      environment: () => ({}),
      production: () => ({ known: true, any: false, match: () => null }),
      codexHostProduction: (machineId) =>
        machineId === MAC_PROD
          ? { known: true, production: true, hostName: '线上生产机' }
          : { known: true, production: false, hostName: '副Mac-Pro' },
    })
    service = {
      resolveTargetMachineId: vi.fn((params: Record<string, unknown>) =>
        params.host === '线上生产机' ? MAC_PROD : MAC_NORMAL,
      ),
      listAuthorizedHosts: vi.fn(async () => [{ machineId: MAC_NORMAL, name: '副Mac-Pro' }]),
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
})
