import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { McpToolHost } from '../../../agent-core/tools/tool-host'
import type { ToolExecutionContext } from '../../../agent-core/tools/types'
import { PermissionManager } from '../../permission'
import { ColabError } from '../../../colab-compute/cli'
import { fixture } from '../../../colab-compute/fixture.test-support'
import { colabModule } from './index'

let f: Awaited<ReturnType<typeof fixture>>, host: McpToolHost, mode: PermissionManager, port: number
const confirm = vi.fn(async () => 'approved' as 'approved' | 'denied')
beforeEach(async () => {
  f = await fixture()
  const send = (_channel: string, request: { id: string; toolName: string }) => {
    if (request.id)
      void confirm().then((result) => mode.resolveConfirmation(request.id, result === 'approved'))
  }
  mode = new PermissionManager(
    { isDestroyed: () => false, webContents: { send } } as never,
    undefined,
    { approval: vi.fn() } as never,
  )
  mode.setMode('full')
  confirm.mockClear()
  host = new McpToolHost(mode)
  host.registerModule(colabModule(() => f.service))
  port = await host.start()
})
afterEach(async () => {
  try {
    await host.stop()
  } finally {
    await f.clean()
  }
})
function session(extra: Partial<ToolExecutionContext> = {}) {
  return host.createToolSession({
    conversationId: randomUUID(),
    agentRunId: randomUUID(),
    agentBackend: 'codex',
    trustedWorkspace: { kind: 'local', rootPath: f.root, workspaceKey: f.root },
    ...extra,
  })
}
async function rpc(t: string, name?: string, args: object = {}) {
  const r = await fetch('http://127.0.0.1:' + port + '/mcp?session=' + t, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: name ? 'tools/call' : 'tools/list',
      params: name ? { name, arguments: args } : {},
    }),
  })
  const { result } = await r.json()
  return name ? result.content[0].text : result.tools.map((v: { name: string }) => v.name)
}
it('advertises the single-script restriction on job arguments', () => {
  const tool = colabModule(() => f.service).tools.find((t) => t.name === 'colab_run_job')
  expect(tool?.description).toContain('args 仅在未传 uploads/downloads 的单脚本模式下可用')
})
const tool = 'colab_session_manage'
const create = { action: 'create', gpu: 'T4', name: 'test' }
it.each(['codex', 'claude-code', 'opencode', 'agy'] as const)(
  'executes full access via shared host for %s and project Bot',
  async (agentBackend) => {
    for (const ctx of [
      { agentBackend },
      {
        agentBackend,
        conversationId: 'bot-worker-' + randomUUID(),
        workspaceAccess: 'workspace' as const,
      },
    ]) {
      const t = session(ctx)
      expect(await rpc(t)).toEqual(['colab_status', 'colab_run_job', tool])
      expect(JSON.parse(await rpc(t, 'colab_status')).account).toBe('s***@example.org')
      expect(JSON.parse(await rpc(t, tool, create)).endpoint).toBe('ep-test')
      expect(f.sessions.size).toBe(1)
      await rpc(t, tool, { action: 'stop_all' })
      expect(f.sessions.size).toBe(0)
      expect(
        JSON.parse(await rpc(t, 'colab_run_job', { script: 'test.py', gpu: 'A100' })).job.status,
      ).toBe('succeeded')
      expect(confirm).not.toHaveBeenCalled()
    }
  },
)
it.each(['auto', 'strict'] as const)(
  'binds %s to the next turn and asks once per mutation',
  async (next) => {
    const first = session()
    mode.setMode(next)
    await rpc(first, tool, create)
    expect(confirm).not.toHaveBeenCalled()
    const second = session()
    mode.setMode('full')
    confirm.mockResolvedValueOnce('denied')
    await rpc(second, tool, { action: 'stop_all' })
    expect(f.sessions.size).toBe(1)
    await rpc(second, tool, { action: 'stop_all' })
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(f.sessions.size).toBe(0)
  },
)
it('checks paths, task scope, live disable and direct calls', async () => {
  const t = session()
  for (const args of [
    { script: '../x' },
    { script: 'test.py', downloads: [{ local: '../out', remote: 'out' }] },
  ]) {
    expect(await rpc(t, 'colab_run_job', { gpu: 'T4', ...args })).toContain('INVALID_PATH')
  }
  expect(await rpc(session({ allowedTools: [] }), tool, create)).toContain('未授权')
  await rpc(session({ workspaceAccess: 'readonly' }), tool, create)
  host.setModuleEnabled('colab-compute', false)
  expect(await rpc(session())).toEqual([])
  await rpc(t, tool, create)
  expect(f.sessions.size).toBe(0)
  expect(f.cli).not.toHaveBeenCalled()
})
it('refuses a replacement session or account while an approval card is open', async () => {
  f.sessions.set('test', 'original')
  await f.service.refresh()
  const t = session({ permissionMode: 'auto' })
  confirm.mockImplementationOnce(async () => {
    f.sessions.set('test', 'replacement')
    return 'approved'
  })
  await rpc(t, tool, { action: 'stop', name: 'test' })
  expect(f.sessions.get('test')).toBe('replacement')
  confirm.mockImplementationOnce(async () => {
    f.config.who = 'new@example.org'
    await f.service.refresh()
    return 'approved'
  })
  expect(await rpc(t, tool, { action: 'stop_all' })).toContain('ACCOUNT_CHANGED')
  expect(f.sessions.size).toBe(1)
})
it('reports missing CLI without attempting installation', async () => {
  f.cli.mockRejectedValueOnce(new ColabError('CLI_UNAVAILABLE', 'missing'))
  expect(JSON.parse(await rpc(session(), 'colab_status')).code).toBe('CLI_UNAVAILABLE')
  expect(f.cli).toHaveBeenCalledTimes(1)
})
it('returns structured missing-auth errors with no sign-in attempt', async () => {
  f.config.who = 'Not logged in'
  expect(JSON.parse(await rpc(session(), tool, create)).code).toBe('AUTH_REQUIRED')
  expect(f.cli.mock.calls.map(([a]) => a[0])).toEqual(['--version', 'whoami'])
})

it.each(['auto', 'strict'] as const)(
  'routes reads and denied short jobs through the real PermissionManager in %s',
  async (permissionMode) => {
    const t = session({ permissionMode })
    await rpc(t, 'colab_status')
    expect(confirm).toHaveBeenCalledTimes(permissionMode === 'strict' ? 1 : 0)
    confirm.mockClear()
    confirm.mockResolvedValueOnce('denied')
    const input = { script: 'test.py', gpu: 'L4' }
    await rpc(t, 'colab_run_job', input)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(f.service.snapshot.jobs).toEqual([])
    expect(JSON.parse(await rpc(t, 'colab_run_job', input)).ok).toBe(true)
    expect(confirm).toHaveBeenCalledTimes(2)
  },
)
it('rejects unknown fields, non-forwarded options and incompatible transfer args before rental', async () => {
  const t = session()
  for (const extra of [
    { args: ['--env=BAD'] },
    { args: ['--env', 'X=1'] },
    { args: ['a'], downloads: [{ local: 'out', remote: 'out' }] },
    { autoDestroy: false },
    { workspace: '/tmp' },
  ]) {
    await rpc(t, 'colab_run_job', { script: 'test.py', gpu: 'T4', ...extra })
  }
  await rpc(t, tool, { action: 'exec', name: 'test', script: 'test.py', args: ['bad'] })
  expect(f.cli).not.toHaveBeenCalled()
})
it('checks module disable again after the approval card', async () => {
  const t = session({ permissionMode: 'strict' })
  confirm.mockImplementationOnce(async () => {
    host.setModuleEnabled('colab-compute', false)
    return 'approved'
  })
  await rpc(t, tool, create)
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(f.cli).not.toHaveBeenCalled()
})
it('propagates turn cancellation to the real job finally path', async () => {
  const token = session()
  f.config.blocked = 'exec'
  const result = rpc(token, 'colab_run_job', {
    script: 'test.py',
    gpu: 'L4',
    uploads: [{ local: 'test.py', remote: 'data' }],
  })
  await vi.waitFor(() => expect(f.cli.mock.calls.some(([args]) => args[0] === 'exec')).toBe(true))
  await host.cancelToolSession(token)
  await result
  expect(f.service.snapshot.jobs[0].status).toBe('cancelled')
  expect(f.sessions.size).toBe(0)
})
