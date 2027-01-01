import { driveServer } from '../cloud-storage/transfer.test-support'
import { fixture as driveFixture } from '../cloud-storage/fixture.test-support'
import { cloudStorageModule } from '../mcp/modules/cloud-storage'
import { HardwareToolModule } from '../mcp/modules/hardware'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { handoffBinding } from '../../shared/agent-handoff'
import { AgentBridge } from '../agent/agent-bridge'
import { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import { PermissionManager } from '../mcp/permission'
import { McpToolHost } from '../agent-core/tools/tool-host'
import type { ToolExecutionContext, PermissionMode } from '../agent-core/tools/types'
import type {
  AgentSendOptions,
  AgentEventHandler,
  BackendConfig,
} from '../agent-core/backends/types'

const capture = vi.hoisted(() =>
  vi.fn<(type: BackendConfig['type'], options: AgentSendOptions) => void>(),
)
vi.mock('../agent/claude-code-detector', () => ({
  detectLocalClaudeForOwnLogin: async () => ({ installed: true, path: process.execPath }),
}))
vi.mock('../agent-core/backends/backend-factory', () => ({
  createBackend: (config: BackendConfig) => {
    let emit: AgentEventHandler
    return {
      onEvent: (fn: AgentEventHandler) => {
        emit = fn
      },
      setScope: vi.fn(),
      getStatus: () => ({ connected: false, sessionId: null }),
      getSessionId: () => null,
      setSessionId: vi.fn(),
      resetSession: vi.fn(),
      abort: vi.fn(),
      destroy: vi.fn(),
      sendMessage: async (_: string, o: AgentSendOptions) => {
        capture(config.type, o)
        emit('complete', { result: 'ok' })
      },
    }
  },
}))

// Only the provider transport is offline. Exercise real main-process turn issuance,
// loopback inventory, direct MCP calls, permission manager and filesystem effects.
describe.each([
  ['codex', 'codex', 'local-codex'],
  ['claude', 'claude-code', 'local-claude-code'],
  ['claude-local', 'claude-code', 'local-claude-code'],
  ['opencode', 'opencode', 'local-opencode'],
  ['agy', 'agy', 'local-agy'],
] as const)('%s managed authorization', (label, agentBackend, type) => {
  let root: string, bridge: AgentBridge, host: McpToolHost, port: number, manager: PermissionManager
  const prompt = vi.fn<PermissionManager['requestConfirmation']>(async () => false)
  const ref = { scope: 'project', taskId: 'task', stepId: 's1' } as const
  const id = 'bot-worker-' + randomUUID()
  let mode: 'readonly' | 'inplace-locked'
  beforeEach(async () => {
    capture.mockClear()
    prompt.mockClear()
    mode = 'inplace-locked'
    root = await mkdtemp(join(tmpdir(), 'bot-matrix-'))
    const window = { isDestroyed: () => false, webContents: { send: vi.fn() } } as never
    manager = new PermissionManager(window)
    vi.spyOn(manager, 'requestConfirmation').mockImplementation(prompt)
    vi.spyOn(manager, 'requestCommandDecision').mockImplementation(async (input) =>
      (await prompt(input)) ? 'approved' : 'denied',
    )
    host = new McpToolHost(manager)
    host.registerModule({
      name: 'fixture',
      tools: ['editor_read', 'editor_write', 'owner_command'].map((name) => ({
        name,
        description: name,
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: name === 'editor_read', destructiveHint: false },
      })),
      getExecutionPolicy: (name, p) =>
        name === 'owner_command' && p.command === 'sensitive'
          ? { userConfirmation: true, requireConfirmation: true, riskLevel: 'destructive' }
          : null,
      async execute(name, p, c) {
        if (c?.trustedWorkspace?.kind !== 'local') throw Error('expected local')
        const cwd = c.trustedWorkspace.rootPath
        if (name === 'owner_command')
          return execFileSync(process.execPath, ['-p', '6*7'], { cwd, encoding: 'utf8' }).trim()
        const path = String(p.filePath)
        if (name === 'editor_read') return readFile(path, 'utf8')
        await writeFile(path, 'ok')
        return 'written'
      },
    })
    port = await host.start()
    bridge = new AgentBridge(window, null, host, manager, {} as never, null, {
      getWorkspacePath: () => root,
      runtimeStateStore: new AgentRuntimeStateStore(),
      botDataRoot: join(root, 'data', 'bot'),
      apiKey: 'configured',
      claudeCodePath: process.execPath,
    })
    bridge.setBotSessionTakeoverGuard({
      getManagedSession: (key) =>
        key === id
          ? { ...ref, rootPath: root, managedBy: 'bot', mode, generation: 0, enabled: true }
          : undefined,
      assertDispatchable: vi.fn(),
      pauseOnUserTakeover: vi.fn(),
    })
  })
  afterEach(async () => {
    await bridge.destroy()
    await host.stop()
    await rm(root, { recursive: true, force: true })
  })
  const file = () => join(root, 'sample.txt')
  async function turn(permission: PermissionMode) {
    manager.setMode(permission)
    await bridge.startStudioRun({
      origin: 'bot-supervisor',
      conversationId: id,
      title: '督导',
      text: '核验',
      supervisorRef: ref,
      generation: 0,
      context: {
        workspaceRef: { kind: 'local', path: root },
        runtimeBinding: handoffBinding(label === 'claude' ? 'claude-code' : label),
      },
    })
    const [selected, o] = capture.mock.calls.at(-1)!
    expect(selected).toBe(type)
    expect(o.allowedTools).toBeUndefined()
    expect(o.verifiedBotWorker).toBe(true)
    expect(o.workspaceDeniedRoots).toEqual([join(root, 'data', 'bot')])
    expect(o.permissionMode).toBe(permission)
    expect(o.machineAccess).toBeUndefined()
    const context: ToolExecutionContext = {
      agentBackend,
      conversationId: o.conversationId,
      agentRunId: o.runId,
      permissionMode: o.permissionMode,
      workspaceAccess: o.workspaceAccess,
      trustedWorkspace: { kind: 'local', rootPath: o.workspacePath!, workspaceKey: root },
    }
    const token = host.createToolSession(context)
    async function rpc(method: string, params: object = {}) {
      const r = await fetch('http://127.0.0.1:' + port + '/mcp?session=' + token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      return (await r.json()).result
    }
    return {
      context,
      list: async () => (await rpc('tools/list')).tools.map((t: { name: string }) => t.name),
      call: (name: string, args: object = { filePath: file() }) =>
        rpc('tools/call', { name, arguments: args }),
    }
  }
  it('issues Drive reads to a managed worker and rechecks strict on retry', async () => {
    const f = await driveFixture()
    try {
      const server = driveServer()
      host.registerModule(cloudStorageModule(() => f.service))
      const worker = await turn('full')
      expect(await worker.list()).toContain('drive_list')
      expect((await worker.call('drive_list', {})).content[0].text).toContain('clip')
      await writeFile(join(root, 'out.mp4'), 'bot')
      const transport = await worker.call('drive_upload', {
        filePath: 'out.mp4',
        folderId: 'external',
        requestId: randomUUID(),
      })
      expect(transport.isError, transport.content[0].text).not.toBe(true)
      const { taskId } = JSON.parse(transport.content[0].text)
      await vi.waitFor(() => expect(f.service.queue.lookup(taskId).state).toBe('done'))
      expect([...server.data.values()][0].toString()).toBe('bot')
      const fileId = f.service.queue.lookup(taskId).fileId
      const result = await worker.call('drive_download', {
        fileId,
        destination: 'weights',
        requestId: randomUUID(),
      })
      expect(result.isError, result.content[0].text).not.toBe(true)
      const download = JSON.parse(result.content[0].text)
      await vi.waitFor(() => expect(f.service.queue.lookup(download.taskId).state).toBe('done'))
      expect(await readFile(join(root, 'weights', 'out.mp4'), 'utf8')).toBe('bot')
      expect(prompt).not.toHaveBeenCalled()
      const retry = await turn('strict')
      expect((await retry.call('drive_status', {})).isError).toBe(true)
      expect(prompt).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
      await f.close()
    }
  })
  it('full lists and executes reads, writes and a local command', async () => {
    const { call, list } = await turn('full')
    expect(await list()).toEqual(['editor_read', 'editor_write', 'owner_command'])
    expect((await call('editor_write')).isError).not.toBe(true)
    expect((await call('editor_read')).content[0].text).toContain('ok')
    expect((await call('owner_command', { command: 'calculate' })).content[0].text).toContain('42')
    expect(prompt).not.toHaveBeenCalled()
  })
  it('auto (formerly auto-except-destructive) and strict surface approvals without self-approval', async () => {
    const auto = await turn('auto')
    await auto.call('editor_write')
    expect(await readFile(file(), 'utf8')).toBe('ok')
    expect(prompt).not.toHaveBeenCalled()
    expect((await auto.call('owner_command', { command: 'sensitive' })).isError).toBe(true)
    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: id, riskLevel: 'destructive' }),
    )
    const strict = await turn('strict')
    expect((await strict.call('editor_write')).isError).toBe(true)
    expect((await strict.call('owner_command', { command: 'sensitive' })).isError).toBe(true)
    expect(prompt).toHaveBeenCalledTimes(3)
  })
  it('keeps full on the issued turn and signs the retry with strict', async () => {
    capture.mockImplementationOnce(() => manager.setMode('strict'))
    const first = await turn('full')
    expect(manager.getMode()).toBe('strict')
    expect((await first.call('editor_write')).isError).not.toBe(true)
    const retry = await turn('strict')
    expect((await retry.call('editor_write')).isError).toBe(true)
    expect(prompt).toHaveBeenCalledOnce()
  })
  it('revokes disabledAgentToolModules on list and direct call', async () => {
    const { call, list } = await turn('full')
    host.setModuleEnabled('fixture', false)
    expect(await list()).toEqual([])
    expect((await call('editor_write')).isError).toBe(true)
  })
  it('uses the host grant after takeover and enforces nested paths and hardware roots during dispatch', async () => {
    const write = vi.fn(),
      scan = vi.fn()
    const hardware = new HardwareToolModule({
      writeProductionReportMarkdown: write,
      scanWorkspace: scan,
    } as never)
    host.registerModule(hardware)
    const { context, call } = await turn('full')
    expect(host.hasFullLocalAccess(context)).toBe(false)
    const outside = join(root, '..', 'main')
    for (const name of ['hardware_scan_project', 'hardware_write_production_report']) {
      expect((await call(name, { workspacePath: outside })).isError).toBe(true)
      await expect(hardware.execute(name, { workspacePath: outside }, context)).rejects.toThrow(
        '工作目录',
      )
    }
    expect(write).not.toHaveBeenCalled()
    expect(scan).not.toHaveBeenCalled()
    await call('hardware_scan_project', { workspacePath: root })
    expect(scan).toHaveBeenCalledWith(root)
    for (const params of [
      { inputPath: outside },
      { packagePath: outside },
      { scenes: [{ assetPath: outside }] },
    ]) {
      expect((await call('editor_write', { filePath: file(), ...params })).isError).toBe(true)
    }
    await bridge.sendMessage('本人接管', id, {
      workspaceRef: { kind: 'local', path: root },
      interactiveLocalMessage: true,
    })
    const human = capture.mock.calls.at(-1)![1]
    expect(human.workspaceAccess).toBeUndefined()
    expect(
      host.hasFullLocalAccess({
        ...context,
        workspaceAccess: human.workspaceAccess,
        permissionMode: human.permissionMode,
      }),
    ).toBe(true)
  })
  it('rejects escapes and readonly writes even under full, and isolates every decision', async () => {
    const { call, context } = await turn('full')
    await symlink(tmpdir(), join(root, 'escape'))
    for (const filePath of [join(root, '..', randomUUID()), join(root, 'escape', randomUUID())]) {
      expect((await call('editor_write', { filePath })).isError).toBe(true)
      expect(
        (
          await host.authorizeSdkTool({
            toolName: 'Write',
            params: { file_path: filePath },
            context,
          })
        ).behavior,
      ).toBe('deny')
    }
    mode = 'readonly'
    const ro = await turn('full')
    await writeFile(file(), 'readonly')
    expect((await ro.call('editor_read')).content[0].text).toContain('readonly')
    expect(
      (
        await host.authorizeClassifiedTool({
          context: ro.context,
          toolName: 'Codex 文件修改',
          riskLevel: 'write',
          params: { changes: [{ path: file() }] },
        })
      ).behavior,
    ).toBe('deny')
    expect((await ro.call('editor_write')).isError).toBe(true)
    expect((await ro.call('owner_command', { command: 'calculate' })).isError).toBe(true)
    for (const permission of ['full', 'auto', 'strict'] as const) {
      manager.setMode(permission)
      await bridge.startStudioRun({
        origin: 'bot-supervisor',
        conversationId: 'bot-decide-' + randomUUID(),
        title: '决策',
        text: '拆步',
      })
      expect(capture.mock.calls.at(-1)?.[1]).toMatchObject({
        disableBuiltinTools: true,
        allowedTools: [],
        permissionMode: permission,
      })
    }
  })
})
