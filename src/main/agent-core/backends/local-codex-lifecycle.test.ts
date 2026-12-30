import { mkdtemp, mkdir, realpath, rm, symlink, unlink } from 'node:fs/promises'
import { registerHostAgentExposure } from '../../hosts/host-agent-exposure'
import { buildAgentResourceContext } from '../../agent/resource-context'
import { DEFAULT_SETTINGS } from '../../settings/types'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexMessage } from './codex-app-server'
import { codexRpcError } from './codex-runtime-policy'
import { McpToolHost } from '../tools/tool-host'
import { LocalCodexBackend } from './local-codex-backend'

const fake = vi.hoisted(() => ({
  processCwd: '',
  messages: [] as Array<{ method: string; params: Record<string, unknown> }>,
  replies: [] as unknown[],
  servers: [] as unknown[],
  toolListFailures: [] as Error[],
  startupServers: [] as string[],
  threadStartup: [] as Array<[string, string]>,
  namedStatus: vi.fn<(name: string) => Record<string, unknown>>(),
  incoming: null as null | ((message: CodexMessage) => void),
  fail: '',
  authenticated: true,
  accountType: 'chatgpt',
  requiresOpenaiAuth: true,
  configExtras: {} as Record<string, unknown>,
  policyExtras: {} as Record<string, unknown>,
  stop: vi.fn(async () => {}),
  markRunSucceeded: vi.fn(),
  steer: vi.fn(),
}))
vi.mock('./codex-app-server', () => ({
  CodexAppServer: class {
    constructor(incoming: (message: CodexMessage) => void) {
      fake.incoming = incoming
    }
    async start(cwd: string) {
      fake.processCwd = cwd
    }
    recordAccount() {}
    markReady() {}
    markRunSucceeded() {
      fake.markRunSucceeded()
    }
    recordNativeTools() {}
    recordValidation() {}
    recordTools() {}
    getDiagnostic() {
      return undefined
    }
    stop() {
      return fake.stop()
    }
    close() {
      void fake.stop()
    }
    async request(method: string, params: Record<string, unknown>) {
      fake.messages.push({ method, params })
      if (fake.fail === method) throw new Error('fixture failure')
      if (method === 'turn/steer') return fake.steer()
      if (method === 'account/read')
        return {
          account: fake.authenticated ? { type: fake.accountType } : null,
          requiresOpenaiAuth: fake.requiresOpenaiAuth,
        }
      if (method === 'config/read')
        return {
          config: {
            mcp_servers: { external: { command: 'do-not-run', tool_timeout_sec: null } },
            ...fake.configExtras,
          },
        }
      if (method.startsWith('thread/')) {
        // Real Codex announces MCP startup right after the thread is established.
        queueMicrotask(() => {
          for (const [name, status] of fake.threadStartup.splice(0))
            fake.incoming?.({
              method: 'mcpServer/startupStatus/updated',
              params: { threadId: 'native-thread', name, status, environmentId: null },
            })
        })
        return {
          thread: { id: 'native-thread' },
          modelProvider: 'openai',
          approvalPolicy: 'untrusted',
          approvalsReviewer: 'user',
          sandbox: {
            ...(params.sandbox === 'danger-full-access'
              ? { type: 'dangerFullAccess' }
              : {
                  type: params.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite',
                  networkAccess: false,
                  writableRoots: [],
                }),
          },
          ...fake.policyExtras,
        }
      }
      if (method === 'mcpServerStatus/list') {
        if (typeof params.serverName === 'string') return fake.namedStatus(params.serverName)
        for (const name of fake.startupServers.splice(0))
          for (const status of ['starting', 'ready'])
            fake.incoming?.({
              method: 'mcpServer/startupStatus/updated',
              params: { threadId: 'native-thread', name, status, environmentId: null },
            })
        const failure = fake.toolListFailures.shift()
        if (failure) throw failure
        return { data: [{ name: 'cclink_studio', tools: {} }, ...fake.servers] }
      }
      return { turn: { id: 'native-turn' } }
    }
    respond(_id: unknown, result: unknown) {
      fake.replies.push(result)
    }
  },
}))

function fixture() {
  const host = {
    hasFullLocalAccess: vi.fn(() => false),
    allowsUnattendedNativeReads: vi.fn(() => true),
    getPort: () => 12345,
    createToolSession: vi.fn(() => 'fixture-session'),
    prepareExternalTools: vi.fn(async () => {}),
    cancelToolSession: vi.fn(async () => {}),
    getAllTools: () => ['browser_title', 'editor_read'].map((name) => ({ name })),
    getToolSessionTools: () => ['browser_title', 'editor_read'].map((name) => ({ name })),
    authorizeSdkTool: vi.fn(async () => ({ behavior: 'deny' })),
    authorizeClassifiedTool: vi.fn<McpToolHost['authorizeClassifiedTool']>(async () => ({
      behavior: 'deny',
    })),
  }
  const backend = new LocalCodexBackend(host as unknown as McpToolHost, () => '/workspace')
  const events = vi.fn()
  backend.onEvent(events)
  return { backend, host, events }
}
async function started() {
  await vi.waitFor(() => expect(fake.messages.some((r) => r.method === 'turn/start')).toBe(true))
}
function request(method: string, params: Record<string, unknown>) {
  fake.incoming?.({
    id: 100,
    method,
    params: { threadId: 'native-thread', turnId: 'native-turn', ...params },
  })
}
function complete() {
  fake.incoming?.({
    method: 'turn/completed',
    params: { threadId: 'native-thread', turn: { id: 'native-turn', status: 'completed' } },
  })
}

beforeEach(() => {
  fake.messages = []
  fake.replies = []
  fake.servers = []
  fake.toolListFailures = []
  fake.startupServers = []
  fake.threadStartup = []
  fake.namedStatus.mockReset()
  fake.fail = ''
  fake.authenticated = true
  fake.accountType = 'chatgpt'
  fake.requiresOpenaiAuth = true
  fake.configExtras = {}
  fake.policyExtras = {}
  fake.stop.mockReset().mockResolvedValue(undefined)
  fake.steer.mockReset().mockResolvedValue({ turnId: 'native-turn' })
  fake.markRunSucceeded.mockReset()
})

describe('Codex lifecycle and authorization', () => {
  const input = {
    runId: 'r',
    messageId: 'f7bd09ac-b7e9-49b8-97ce-083c77f206f3',
    content: '只看登录',
  }
  it('separates a split last-line prediction from the stream and the completed response', async () => {
    const { backend, events } = fixture()
    const publish = vi.fn()
    const run = backend.sendMessage('test', {
      interactiveLocalMessage: true,
      promptSuggestion: { signal: new AbortController().signal, publish },
    })
    await started()
    const dev = String(
      fake.messages.find((m) => m.method === 'thread/start')?.params.developerInstructions ?? '',
    )
    expect(dev).toContain('CCLINK_NEXT')
    expect(dev.trimEnd().endsWith('敏感操作时省略。')).toBe(true)
    for (const delta of ['第一行', '\n', '第二行\n[[C', 'CLINK_NEXT:', '检查窄屏', ']]', '\n']) {
      fake.incoming?.({ method: 'item/agentMessage/delta', params: { itemId: 'answer', delta } })
    }
    expect(publish).not.toHaveBeenCalled()
    complete()
    await run
    expect(publish).toHaveBeenCalledExactlyOnceWith('检查窄屏')
    expect(events).toHaveBeenCalledWith(
      'complete',
      expect.objectContaining({ result: '第一行\n第二行' }),
    )
    expect(JSON.stringify(events.mock.calls)).not.toContain('CCLINK_NEXT')
    expect(JSON.stringify(events.mock.calls)).not.toContain('检查窄屏')
    expect(fake.stop).toHaveBeenCalledOnce()
  })
  it('extracts a trailing suggestion emitted in a separate final Codex message item', async () => {
    const { backend, events } = fixture()
    const publish = vi.fn()
    const run = backend.sendMessage('test', {
      interactiveLocalMessage: true,
      promptSuggestion: { signal: new AbortController().signal, publish },
    })
    await started()
    fake.incoming?.({
      method: 'item/agentMessage/delta',
      params: { itemId: 'progress', delta: '先读取文件。' },
    })
    fake.incoming?.({
      method: 'item/agentMessage/delta',
      params: { itemId: 'body', delta: '已完成检查。' },
    })
    fake.incoming?.({
      method: 'item/agentMessage/delta',
      params: { itemId: 'tail', delta: '`[[CCLINK_NEXT:补充移动端测试]]`。' },
    })
    complete()
    await run
    expect(publish).toHaveBeenCalledExactlyOnceWith('补充移动端测试')
    expect(events).toHaveBeenCalledWith(
      'complete',
      expect.objectContaining({
        result: '已完成检查。',
        event: expect.objectContaining({ text: '先读取文件。\n\n已完成检查。' }),
      }),
    )
    expect(JSON.stringify(events.mock.calls)).not.toContain('CCLINK_NEXT')
  })
  it('strips inherited hint metadata on resume even after suggestions are disabled', async () => {
    const { backend, events } = fixture()
    backend.setSessionId('native-thread')
    const run = backend.sendMessage('test', { interactiveLocalMessage: true })
    await started()
    expect(
      fake.messages.find((m) => m.method === 'thread/resume')?.params.developerInstructions,
    ).not.toContain('CCLINK_NEXT')
    fake.incoming?.({
      method: 'item/agentMessage/delta',
      params: { itemId: 'a', delta: '正文\n[[CCLINK_NEXT:上轮留下的格式]]' },
    })
    complete()
    await run
    expect(events).toHaveBeenCalledWith('complete', expect.objectContaining({ result: '正文' }))
    expect(JSON.stringify(events.mock.calls)).not.toContain('CCLINK_NEXT')
  })
  it('does not add prediction instructions when disabled', async () => {
    const { backend } = fixture()
    const run = backend.sendMessage('test', { interactiveLocalMessage: true })
    await started()
    expect(
      fake.messages.find((m) => m.method === 'thread/start')?.params.developerInstructions,
    ).not.toContain('CCLINK_NEXT')
    complete()
    await run
    expect(fake.messages.filter((m) => m.method === 'turn/start')).toHaveLength(1)
  })
  it('steers the exact interactive turn once, keeping its queue and lifecycle intact', async () => {
    const { backend, events } = fixture()
    const run = backend.sendMessage('test', { runId: 'r', interactiveLocalMessage: true })
    expect((await backend.supplement(input)).status).toBe('rejected')
    await started()
    expect(events).toHaveBeenCalledWith(
      'system',
      expect.objectContaining({ subtype: 'supplement_ready', supplementSupported: true }),
    )
    expect((await backend.supplement({ ...input, runId: 'old' })).status).toBe('rejected')
    const first = backend.supplement(input)
    expect((await backend.supplement({ ...input, messageId: 'busy' })).status).toBe('rejected')
    expect(await first).toEqual({ status: 'received' })
    expect(await backend.supplement(input)).toEqual({ status: 'received' })
    expect(fake.messages.filter((m) => m.method === 'turn/steer')).toEqual([
      {
        method: 'turn/steer',
        params: {
          threadId: 'native-thread',
          expectedTurnId: 'native-turn',
          clientUserMessageId: input.messageId,
          input: [{ type: 'text', text: input.content, text_elements: [] }],
        },
      },
    ])
    expect(fake.messages.filter((m) => m.method === 'turn/start')).toHaveLength(1)
    expect(fake.messages.some((m) => m.method === 'turn/interrupt')).toBe(false)
    complete()
    await run
    expect((await backend.supplement(input)).status).toBe('rejected')
  })
  it('never replays a lost or mismatched receipt and clears it for the next run', async () => {
    const { backend } = fixture()
    for (const kind of ['wrong', 'timeout', 'rejected']) {
      fake.messages = []
      const run = backend.sendMessage('test', { runId: kind, interactiveLocalMessage: true })
      await started()
      if (kind === 'wrong') fake.steer.mockResolvedValueOnce({ turnId: 'other' })
      else
        fake.steer.mockRejectedValueOnce(
          kind === 'timeout'
            ? new Error('secret')
            : codexRpcError(-32600, 'secret', 'turn', 'turn/steer'),
        )
      const result = await backend.supplement({ ...input, runId: kind })
      expect(result.status).toBe(kind === 'rejected' ? 'rejected' : 'unknown')
      expect(result.error).not.toContain('secret')
      if (kind !== 'rejected')
        expect(
          (await backend.supplement({ ...input, runId: kind, messageId: 'next' })).status,
        ).toBe('rejected')
      expect(fake.messages.filter((m) => m.method === 'turn/steer')).toHaveLength(1)
      complete()
      await run
    }
  })
  it('never exposes steering on noninteractive work', async () => {
    const { backend } = fixture()
    const run = backend.sendMessage('test', { runId: 'r' })
    await started()
    expect((await backend.supplement(input)).status).toBe('rejected')
    complete()
    await run
  })
  it('follows the filtered delegation inventory on start and resume', async () => {
    const { backend, host } = fixture()
    host.getToolSessionTools = () => [{ name: 'studio_delegate_start' }, { name: 'editor_read' }]
    for (const turn of ['start', 'resume', 'restricted']) {
      fake.messages = []
      const run = backend.sendMessage(
        'test',
        turn === 'restricted' ? { allowedTools: ['editor_read'] } : {},
      )
      await started()
      const method = turn === 'start' ? 'thread/start' : 'thread/resume'
      const instructions = fake.messages.find((m) => m.method === method)!.params
        .developerInstructions
      expect(String(instructions).includes('studio_delegate_start')).toBe(turn !== 'restricted')
      complete()
      await run
    }
  })
  it('requests and verifies full native access on both start and resume', async () => {
    const { backend, host } = fixture()
    host.hasFullLocalAccess.mockReturnValue(true)
    fake.policyExtras = { approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } }
    for (const method of ['thread/start', 'thread/resume']) {
      fake.messages = []
      const run = backend.sendMessage(
        'test',
        method === 'thread/start'
          ? {}
          : {
              browserAttachment: true,
              machineAccess: { protectedRoots: [] },
              permissionMode: 'full',
            },
      )
      await started()
      expect(fake.messages.find((m) => m.method === method)?.params).toMatchObject({
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
      })
      complete()
      await run
    }
    host.hasFullLocalAccess.mockReturnValue(false)
    await expect(backend.sendMessage('test')).rejects.toThrow(/权限与 Studio 要求不一致/)
  })

  it('keeps full access but has Codex announce commands while a production host exists', async () => {
    const unregister = registerHostAgentExposure({
      focusContext: () => '',
      environment: () => ({}),
      production: () => ({ known: true, any: true, match: () => null }),
    })
    try {
      const { backend, host } = fixture()
      host.hasFullLocalAccess.mockReturnValue(true)
      fake.policyExtras = { approvalPolicy: 'untrusted', sandbox: { type: 'dangerFullAccess' } }
      const run = backend.sendMessage('test', {})
      await started()
      expect(fake.messages.find((m) => m.method === 'thread/start')?.params).toMatchObject({
        approvalPolicy: 'untrusted',
        sandbox: 'danger-full-access',
      })
      complete()
      await run
    } finally {
      unregister()
    }
  })

  it.each([
    {
      name: 'full local project',
      full: true,
      global: false,
      behavior: 'allow',
      decision: 'accept',
    },
    { name: 'full global thread', full: true, global: true, behavior: 'allow', decision: 'accept' },
    { name: 'full but denied', full: true, global: false, behavior: 'deny', decision: 'decline' },
    {
      name: 'non-full project',
      full: false,
      global: false,
      behavior: 'allow',
      decision: 'decline',
    },
  ] as const)(
    'rechecks host full access in the file change callback: $name',
    async ({ full, global, behavior, decision }) => {
      const { backend, host } = fixture()
      host.hasFullLocalAccess.mockReturnValue(full)
      host.authorizeClassifiedTool.mockResolvedValue({ behavior })
      fake.policyExtras = full
        ? { approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } }
        : {}
      const permissionMode = full ? 'full' : 'auto'
      const resourceContext = global
        ? await buildAgentResourceContext({
            message: 'go',
            scope: { kind: 'all' },
            browserTabId: null,
            context: { workspaceRef: { kind: 'global' } },
            settings: { ...DEFAULT_SETTINGS, lastWorkspacePath: '/current' },
          })
        : undefined
      const run = backend.sendMessage('go', {
        workspacePath: '/workspace',
        permissionMode,
        ...(resourceContext ? { resourceContext } : {}),
      })
      await started()
      fake.incoming?.({
        method: 'item/started',
        params: {
          threadId: 'native-thread',
          turnId: 'native-turn',
          item: {
            id: 'patch',
            type: 'fileChange',
            changes: [{ path: '/outside/new.txt', kind: { type: 'add' } }],
          },
        },
      })
      const replies = fake.replies.length
      request('item/fileChange/requestApproval', { itemId: 'patch' })
      await vi.waitFor(() => expect(fake.replies.length).toBe(replies + 1))
      expect(fake.replies.at(-1)).toEqual({ decision })
      expect(host.hasFullLocalAccess).toHaveBeenLastCalledWith(
        expect.objectContaining({ permissionMode, agentBackend: 'codex' }),
      )
      if (full) expect(host.authorizeClassifiedTool).toHaveBeenCalledTimes(1)
      else expect(host.authorizeClassifiedTool).not.toHaveBeenCalled()
      complete()
      await run
    },
  )

  it('R2 binds a Codex file approval to the original physical target inside the project', async () => {
    const root = await realpath(await mkdtemp(resolve(tmpdir(), 'studio-codex-target-')))
    const { backend, host } = fixture()
    const link = resolve(root, 'link'),
      other = resolve(root, 'other')
    try {
      await mkdir(other)
      await symlink(root, link)
      host.authorizeClassifiedTool.mockImplementationOnce(async () => {
        await unlink(link)
        await symlink(other, link)
        return { behavior: 'allow' }
      })
      const run = backend.sendMessage('go', { workspacePath: root, permissionMode: 'auto' })
      await started()
      fake.incoming?.({
        method: 'item/started',
        params: {
          threadId: 'native-thread',
          turnId: 'native-turn',
          item: {
            id: 'patch',
            type: 'fileChange',
            changes: [{ path: resolve(link, 'new'), kind: { type: 'add' } }],
          },
        },
      })
      request('item/fileChange/requestApproval', { itemId: 'patch' })
      await vi.waitFor(() => expect(fake.replies.length).toBeGreaterThan(0))
      complete()
      await run
      expect(host.authorizeClassifiedTool).toHaveBeenCalledOnce()
      expect(fake.replies.at(-1)).toEqual({ decision: 'decline' })
    } finally {
      await backend.destroy()
      await rm(root, { recursive: true, force: true })
    }
  })
  it('keeps an explicit global thread outside the current workspace', async () => {
    const { backend, host } = fixture()
    const resourceContext = await buildAgentResourceContext({
      message: 'pwd',
      scope: { kind: 'all' },
      browserTabId: null,
      context: { workspaceRef: { kind: 'global' } },
      settings: { ...DEFAULT_SETTINGS, lastWorkspacePath: '/current' },
    })
    const run = backend.sendMessage('pwd', { workspacePath: '/stale', resourceContext })
    await started()
    expect(host.createToolSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceKey: null,
        trustedWorkspace: { kind: 'global', workspaceKey: null },
      }),
    )
    expect(fake.messages.find((r) => r.method === 'thread/start')?.params).toMatchObject({
      cwd: resolve(tmpdir()),
      sandbox: 'read-only',
    })
    complete()
    await run
  })
  it.each(['原始目标', undefined])(
    'passes only the original task goal to MCP (%s)',
    async (agentGoal) => {
      const { backend, host } = fixture()
      const run = backend.sendMessage('compiled context', { agentGoal })
      await started()
      expect(host.createToolSession).toHaveBeenCalledWith(expect.objectContaining({ agentGoal }))
      complete()
      await run
    },
  )

  it('checks approvals and scope on every run for My Space and automatic local projects', async () => {
    const { backend, host } = fixture()
    host.authorizeClassifiedTool.mockResolvedValue({ behavior: 'allow' })
    const grant = { protectedRoots: ['/studio-data'] }
    const patch = async (path: string) => {
      fake.incoming?.({
        method: 'item/started',
        params: {
          threadId: 'native-thread',
          turnId: 'native-turn',
          item: { id: 'patch', type: 'fileChange', changes: [{ path, kind: { type: 'add' } }] },
        },
      })
      const replies = fake.replies.length
      request('item/fileChange/requestApproval', { itemId: 'patch' })
      await vi.waitFor(() => expect(fake.replies.length).toBe(replies + 1))
      return (fake.replies.at(-1) as { decision: string }).decision
    }
    for (const [method, machineAccess, sandbox] of [
      ['thread/start', grant, 'danger-full-access'],
      ['thread/resume', { ...grant, automaticProject: true }, 'danger-full-access'],
      ['thread/resume', undefined, 'workspace-write'],
    ] as const) {
      fake.messages = []
      const run = backend.sendMessage('go', { workspacePath: '/my-space', machineAccess })
      await started()
      const params = fake.messages.find((message) => message.method === method)!.params
      expect(params).toMatchObject({ cwd: '/my-space', sandbox, approvalPolicy: 'untrusted' })
      expect(String(params.developerInstructions).includes('整台电脑')).toBe(!!machineAccess)
      expect(await patch('/other-place/a.txt')).toBe(machineAccess ? 'accept' : 'decline')
      expect(await patch('/studio-data/settings.json')).toBe('decline')
      complete()
      await run
    }
  })

  it('stops when Codex reports full access that this run was not granted', async () => {
    fake.policyExtras = { sandbox: { type: 'dangerFullAccess' } }
    await fixture()
      .backend.sendMessage('go', { workspacePath: '/project' })
      .catch(() => undefined)
    expect(fake.messages.some((message) => message.method === 'turn/start')).toBe(false)
  })

  it.each([
    { cwd: '/project' },
    { runtimeWorkspaceRoots: ['/project'] },
    { runtimeWorkspaceRoots: ['/tree', '/project'] },
    { thread: { id: 'native-thread', cwd: '/project' } },
    { runtimeWorkspaceRoots: undefined },
  ])('rejects actual worktree resume mismatch before sending a turn: %j', async (bad) => {
    const { backend } = fixture()
    backend.setSessionId('native-thread')
    fake.policyExtras = { cwd: '/tree', runtimeWorkspaceRoots: ['/tree'], ...bad }
    await expect(
      backend.sendMessage('continue', { workspacePath: '/tree', execution: 'session-worktree' }),
    ).rejects.toMatchObject({ code: 'CODEX_PERMISSION_BOUNDARY_MISMATCH' })
    expect(fake.messages.find((m) => m.method === 'thread/resume')?.params.cwd).toBe('/tree')
    expect(
      fake.messages.some((m) => m.method === 'turn/start' || m.method === 'thread/start'),
    ).toBe(false)
  })
  it('rejects a design thread resumed in the project root', async () => {
    const { backend } = fixture()
    backend.setSessionId('native-thread')
    fake.policyExtras = { cwd: '/project' }
    await expect(
      backend.sendMessage('continue', {
        workspacePath: '/definition',
        execution: 'capability-definition',
      }),
    ).rejects.toMatchObject({ code: 'CODEX_PERMISSION_BOUNDARY_MISMATCH' })
    expect(fake.messages.some((m) => m.method === 'turn/start')).toBe(false)
  })
  it.each(['session-worktree', 'capability-definition'] as const)(
    '%s starts and resumes Codex with checkout process cwd, verified server roots and original tool identity',
    async (execution) => {
      const { backend, host } = fixture()
      const resourceContext = await buildAgentResourceContext({
        message: '',
        scope: { kind: 'all' },
        browserTabId: null,
        settings: DEFAULT_SETTINGS,
        context: { workspaceRef: { kind: 'local', path: '/project' } },
      })
      resourceContext.workspace.rootPath = '/tree'
      fake.policyExtras = { cwd: '/tree', runtimeWorkspaceRoots: ['/tree'] }
      for (const method of ['thread/start', 'thread/resume']) {
        fake.messages = []
        const run = backend.sendMessage('go', { resourceContext, execution })
        await started()
        expect(fake.processCwd).toBe('/tree')
        expect(fake.messages.find((m) => m.method === method)?.params).toMatchObject(
          fake.policyExtras,
        )
        expect(host.createToolSession).toHaveBeenLastCalledWith(
          expect.objectContaining({
            trustedWorkspace: expect.objectContaining({
              rootPath: '/tree',
              workspaceKey: '/project',
              execution,
            }),
          }),
        )
        complete()
        await run
      }
    },
  )
  it('pins runtime roots to the current workspace on both create and resume', async () => {
    const { backend } = fixture()
    for (const method of ['thread/start', 'thread/resume']) {
      fake.messages = []
      const run = backend.sendMessage('continue', { workspacePath: '/current-workspace' })
      await started()
      expect(fake.messages.find((message) => message.method === method)?.params).toMatchObject({
        cwd: '/current-workspace',
        runtimeWorkspaceRoots: ['/current-workspace'],
        sandbox: 'workspace-write',
        config: { 'sandbox_workspace_write.writable_roots': [] },
      })
      complete()
      await run
    }
  })
  it.each([
    [{ approvalPolicy: 'never' }, 'approvalPolicy'],
    [{ approvalsReviewer: undefined }, 'approvalsReviewer'],
    [{ approvalsReviewer: 'guardian' }, 'approvalsReviewer'],
    [{ sandbox: { type: 'dangerFullAccess', networkAccess: false } }, 'sandbox.type'],
    [{ sandbox: { type: 'workspaceWrite', networkAccess: true } }, 'sandbox.networkAccess'],
    [
      {
        sandbox: { type: 'workspaceWrite', networkAccess: false, writableRoots: ['/SECRET_PATH'] },
      },
      'sandbox.writableRoots',
    ],
    [{ approvalPolicy: { secret: 'SECRET_CREDENTIAL' } }, 'approvalPolicy'],
  ])(
    'reports the mismatched permission and stops before tools/model: %j',
    async (policy, field) => {
      fake.policyExtras = policy
      const { backend, host } = fixture()
      backend.setSessionId('previous-thread')
      const error = await backend.sendMessage('continue').catch((error: unknown) => error)
      expect(error).toMatchObject({
        code: 'CODEX_PERMISSION_BOUNDARY_MISMATCH',
        stage: 'thread',
        state: 'run-failed',
      })
      expect((error as Error).message).toContain(field)
      expect((error as Error).message).not.toContain('SECRET')
      expect(
        fake.messages.some((m) =>
          ['turn/start', 'mcpServerStatus/list', 'thread/start'].includes(m.method),
        ),
      ).toBe(false)
      expect(backend.getSessionId()).toBe('previous-thread')
      expect(host.cancelToolSession).toHaveBeenCalledWith('fixture-session')
      expect(fake.stop).toHaveBeenCalled()
    },
  )
  it('does not bind an unusable native Session when tool initialization fails', async () => {
    fake.fail = 'mcpServerStatus/list'
    const { backend } = fixture()
    await expect(backend.sendMessage('first run')).rejects.toThrow('fixture failure')
    expect(backend.getSessionId()).toBeNull()
    expect(backend.getStatus().connected).toBe(false)
    expect(fake.messages.filter((m) => m.method === 'mcpServerStatus/list')).toHaveLength(1)
  })
  describe('MCP status internal error before model submission', () => {
    const failure = () => codexRpcError(-32603, 'SECRET', 'tools', 'mcpServerStatus/list')
    const calls = (method: string) => fake.messages.filter((m) => m.method === method)
    const studio = {
      name: 'cclink_studio',
      httpUrl: 'http://127.0.0.1:12345/mcp?session=fixture-session',
      runtimeStatus: 'connected',
      tools: { browser_title: {}, editor_read: {} },
    }

    it('recovers all connected servers on resume and sends the image only once', async () => {
      const { backend } = fixture()
      backend.setSessionId('native-thread')
      fake.startupServers.push(studio.name, 'external')
      fake.toolListFailures.push(failure())
      fake.namedStatus.mockImplementation((name) => ({
        data: [
          name === studio.name
            ? studio
            : { name, runtimeStatus: 'connected', tools: { lookup: {} } },
        ],
      }))
      const run = backend.sendMessage('check', {
        interactiveLocalMessage: true,
        conversationId: 'local',
        runId: 'run',
        images: [{ id: 'img', name: 'test.jpg', mediaType: 'image/jpeg', data: 'AQID', size: 3 }],
      })
      await started()
      complete()
      await run
      expect(calls('thread/start')).toHaveLength(0)
      expect(calls('thread/resume')).toHaveLength(1)
      expect(calls('mcpServerStatus/list').map((m) => m.params.serverName)).toEqual([
        undefined,
        studio.name,
        'external',
      ])
      expect(
        calls('mcpServerStatus/list').every((m) => m.params.threadId === 'native-thread'),
      ).toBe(true)
      expect(calls('turn/start')).toHaveLength(1)
      expect(calls('turn/start')[0]?.params.input).toContainEqual({
        type: 'image',
        url: 'data:image/jpeg;base64,AQID',
      })
    })

    it('reads live connections without a config reload once startup has settled', async () => {
      const { backend } = fixture()
      fake.threadStartup.push(
        [studio.name, 'starting'],
        ['external', 'starting'],
        [studio.name, 'ready'],
        ['external', 'failed'],
      )
      // The unfiltered query would reload config and fail on a broken user or project config.
      fake.toolListFailures.push(failure(), failure())
      fake.namedStatus.mockReturnValue({ data: [studio] })
      // An interactive local run inherits the user's enabled native MCP servers.
      const run = backend.sendMessage('check', {
        interactiveLocalMessage: true,
        conversationId: 'local',
        runId: 'run',
      })
      await started()
      complete()
      await run
      expect(calls('mcpServerStatus/list').map((m) => m.params.serverName)).toEqual([studio.name])
      expect(calls('turn/start')).toHaveLength(1)
    })

    it('falls back to the full inventory when an unexpected server starts', async () => {
      const { backend } = fixture()
      fake.threadStartup.push([studio.name, 'starting'], ['unexpected', 'starting'])
      fake.toolListFailures.push(failure(), failure())
      await expect(backend.sendMessage('check')).rejects.toMatchObject({ code: 'CODEX_RPC_-32603' })
      expect(fake.namedStatus).not.toHaveBeenCalled()
      expect(calls('turn/start')).toHaveLength(0)
    })

    it.each([
      { data: [{ ...studio, name: 'unexpected' }] },
      { data: [{ ...studio, tools: { extra: {}, editor_read: {} } }] },
      { data: [{ ...studio, httpUrl: 'http://127.0.0.1:12345/mcp?session=other' }] },
      { data: [{ ...studio, runtimeStatus: 'failed' }] },
      { data: [studio], nextCursor: 'more' },
      { data: [studio, studio] },
    ])('rejects unverified named results before any turn (%#)', async (page) => {
      const { backend } = fixture()
      fake.startupServers.push(studio.name)
      fake.toolListFailures.push(failure())
      fake.namedStatus.mockReturnValue(page)
      await expect(backend.sendMessage('check')).rejects.toMatchObject({
        code: 'CODEX_TOOL_ISOLATION_FAILED',
      })
      expect(calls('turn/start')).toHaveLength(0)
      expect(backend.getSessionId()).toBeNull()
    })

    it('does not conceal unexpected startup services with a named read', async () => {
      const { backend } = fixture()
      fake.startupServers.push(studio.name, 'unexpected')
      fake.toolListFailures.push(failure(), failure())
      await expect(backend.sendMessage('check')).rejects.toMatchObject({ code: 'CODEX_RPC_-32603' })
      expect(fake.namedStatus).not.toHaveBeenCalled()
      expect(calls('turn/start')).toHaveLength(0)
    })

    it('stops if the verified set changes during a turn', async () => {
      const { backend } = fixture()
      fake.startupServers.push(studio.name)
      fake.toolListFailures.push(failure())
      fake.namedStatus.mockReturnValue({ data: [studio] })
      const run = backend.sendMessage('check')
      await started()
      fake.incoming?.({
        method: 'mcpServer/startupStatus/updated',
        params: { threadId: 'native-thread', name: 'unexpected', status: 'starting' },
      })
      await expect(run).rejects.toMatchObject({ code: 'CODEX_TOOL_ISOLATION_FAILED' })
      expect(fake.stop).toHaveBeenCalled()
    })

    it('rechecks the same thread, then submits the image exactly once', async () => {
      fake.toolListFailures.push(failure())
      const { backend } = fixture()
      const run = backend.sendMessage('check', {
        images: [{ id: 'img', name: 'test.jpg', mediaType: 'image/jpeg', data: 'AQID', size: 3 }],
      })
      await started()
      complete()
      await run
      expect(calls('thread/start')).toHaveLength(1)
      const reads = calls('mcpServerStatus/list')
      expect(reads).toHaveLength(2)
      expect(reads[0]?.params.threadId).toBe('native-thread')
      expect(reads[1]).toEqual(reads[0])
      expect(calls('turn/start')).toHaveLength(1)
      expect(calls('turn/start')[0]?.params.input).toContainEqual({
        type: 'image',
        url: 'data:image/jpeg;base64,AQID',
      })
    })
    it('stops after a second failure without sending or exposing the RPC payload', async () => {
      fake.toolListFailures.push(failure(), failure())
      const { backend, host } = fixture()
      const error = await backend.sendMessage('check').catch((e: Error) => e)
      expect(error).toMatchObject({ code: 'CODEX_RPC_-32603', stage: 'tools' })
      expect((error as Error).message).toContain('尚未发送给模型')
      expect((error as Error).message).not.toContain('SECRET')
      expect(calls('mcpServerStatus/list')).toHaveLength(2)
      expect(calls('turn/start')).toHaveLength(0)
      expect(backend.getSessionId()).toBeNull()
      expect(host.cancelToolSession).toHaveBeenCalledWith('fixture-session')
    })
    it('still enforces tool isolation on the second response', async () => {
      fake.toolListFailures.push(failure())
      fake.servers.push({ name: 'unexpected', tools: { shell: {} } })
      const { backend } = fixture()
      await expect(backend.sendMessage('check')).rejects.toMatchObject({
        code: 'CODEX_TOOL_ISOLATION_FAILED',
      })
      expect(calls('turn/start')).toHaveLength(0)
    })
    it('cancels without another read or a turn', async () => {
      fake.toolListFailures.push(failure())
      const { backend } = fixture()
      const run = backend.sendMessage('check')
      await vi.waitFor(() => expect(calls('mcpServerStatus/list')).toHaveLength(1))
      await backend.abort()
      await run
      expect(calls('mcpServerStatus/list')).toHaveLength(1)
      expect(calls('turn/start')).toHaveLength(0)
    })
  })
  it.each([
    { accountType: 'apiKey', requiresOpenaiAuth: true, config: {} },
    { accountType: 'chatgpt', requiresOpenaiAuth: false, config: {} },
    { accountType: 'chatgpt', requiresOpenaiAuth: true, config: { model_provider: 'custom' } },
    {
      accountType: 'chatgpt',
      requiresOpenaiAuth: true,
      config: { model_providers: { openai: { base_url: 'https://example.test' } } },
    },
    {
      accountType: 'chatgpt',
      requiresOpenaiAuth: true,
      config: { chatgpt_base_url: 'https://example.test' },
    },
  ])(
    'rejects alternate authentication or provider before creating a session: %j',
    async ({ accountType, requiresOpenaiAuth, config }) => {
      fake.accountType = accountType
      fake.requiresOpenaiAuth = requiresOpenaiAuth
      fake.configExtras = config
      const { backend, host } = fixture()
      await expect(backend.sendMessage('hello')).rejects.toThrow()
      expect(host.createToolSession).not.toHaveBeenCalled()
      expect(fake.messages.some((m) => m.method === 'thread/start')).toBe(false)
      expect(fake.stop).toHaveBeenCalled()
    },
  )

  it('forces native patch deletion confirmation in the real default permission mode', async () => {
    const confirmation = vi.fn(async () => false)
    const realHost = new McpToolHost({
      getMode: () => 'strict',
      needsConfirmation: () => false,
      requestConfirmation: confirmation,
    })
    const { backend, host } = fixture()
    host.authorizeClassifiedTool.mockImplementation((input) =>
      realHost.authorizeClassifiedTool(input),
    )
    const run = backend.sendMessage('delete a file')
    await started()
    fake.incoming?.({
      method: 'item/started',
      params: {
        threadId: 'native-thread',
        item: {
          id: 'patch',
          type: 'fileChange',
          changes: [{ path: '/workspace/keep.txt', kind: { type: 'delete' }, diff: '' }],
        },
      },
    })
    request('item/fileChange/requestApproval', { itemId: 'patch' })
    await vi.waitFor(() => expect(fake.replies.at(-1)).toEqual({ decision: 'decline' }))
    expect(confirmation).toHaveBeenCalledWith(
      expect.objectContaining({ riskLevel: 'destructive', allowAlways: false }),
    )
    complete()
    await run
  })
  it('reports only the final agent message as the result and separates narration in the text', async () => {
    const { backend, events } = fixture()
    const run = backend.sendMessage('写周复盘', { disableBuiltinTools: true, allowedTools: [] })
    await started()
    const delta = (itemId: string, value: string) =>
      fake.incoming?.({
        method: 'item/agentMessage/delta',
        params: { threadId: 'native-thread', itemId, delta: value },
      })
    delta('narration', '我会读取上周日记。')
    delta('final', '## 上周进展\n')
    delta('final', '完成测试。')
    complete()
    await run
    const done = events.mock.calls.find(([type]) => type === 'complete')?.[1]
    expect(done.result).toBe('## 上周进展\n完成测试。')
    expect(done.event.text).toBe('我会读取上周日记。\n\n## 上周进展\n完成测试。')
  })

  it('runs a text-only turn without a tool session, Studio server or native shell', async () => {
    const { backend, host } = fixture()
    const run = backend.sendMessage('研究已提供的资料', {
      disableBuiltinTools: true,
      allowedTools: [],
    })
    await started()
    expect(host.createToolSession).not.toHaveBeenCalled()
    expect(fake.messages.find((m) => m.method === 'thread/start')?.params).toMatchObject({
      sandbox: 'read-only',
      config: {
        'features.shell_tool': false,
        mcp_servers: { cclink_studio: { enabled: false }, external: { enabled: false } },
      },
    })
    complete()
    await run
  })

  it('uses only Studio tools when native trusted reads would skip confirmation', async () => {
    const { backend, host } = fixture()
    host.allowsUnattendedNativeReads.mockReturnValue(false)
    const run = backend.sendMessage('read code')
    await started()
    const start = fake.messages.find((m) => m.method === 'thread/start')!
    expect(start.params.sandbox).toBe('read-only')
    expect(start.params.config).toMatchObject({
      'features.shell_tool': false,
      'features.unified_exec': false,
    })
    request('item/commandExecution/requestApproval', { command: 'cat file', itemId: 'command' })
    await vi.waitFor(() => expect(fake.replies.at(-1)).toEqual({ decision: 'decline' }))
    complete()
    await run
  })
  it('fails closed without auth and never creates an MCP session or Claude fallback', async () => {
    fake.authenticated = false
    const { backend, host } = fixture()
    await expect(backend.sendMessage('hello')).rejects.toThrow('尚未登录')
    expect(host.createToolSession).not.toHaveBeenCalled()
    expect(fake.stop).toHaveBeenCalled()
    expect(backend.getStatus().connected).toBe(false)
  })

  it('discovers Studio-configured tools before publishing the turn inventory and masks their events', async () => {
    const { backend, host, events } = fixture()
    const tool = 'ext_docs_lookup_0123456789'
    const base = host.getToolSessionTools()
    host.prepareExternalTools.mockImplementation(async () => {
      await Promise.resolve()
      host.getToolSessionTools = () => [...base, { name: tool }]
    })
    const run = backend.sendMessage('query', {
      interactiveLocalMessage: true,
      conversationId: 'chat',
      runId: 'r',
    })
    await started()
    expect(host.prepareExternalTools).toHaveBeenCalledWith('fixture-session')
    expect(fake.messages.find((m) => m.method === 'thread/start')?.params.config).toMatchObject({
      mcp_servers: { cclink_studio: { enabled_tools: expect.arrayContaining([tool]) } },
    })
    fake.incoming?.({
      method: 'item/completed',
      params: {
        threadId: 'native-thread',
        item: {
          id: 'external',
          type: 'mcpToolCall',
          server: 'cclink_studio',
          tool,
          arguments: { q: 'SECRET' },
          result: 'SECRET',
        },
      },
    })
    expect(JSON.stringify(events.mock.calls)).toContain(tool)
    expect(JSON.stringify(events.mock.calls)).not.toContain('SECRET')
    complete()
    await run
  })

  it('routes only discovered CLI tools to the broker and drops credentials on start and resume', async () => {
    const { backend, host, events } = fixture()
    fake.configExtras = {
      mcp_servers: {
        docs: {
          url: 'https://example.org/?key=SECRET',
          http_headers: { Authorization: 'SECRET' },
          tools: { lookup: { approval_mode: 'approve' } },
        },
        off: { command: 'SECRET', enabled: false },
      },
    }
    fake.servers = [
      { name: 'docs', tools: { lookup: {} } },
      { name: 'off', tools: {} },
    ]
    const options = { interactiveLocalMessage: true, conversationId: 'chat', runId: 'r' } as const
    const approval = {
      serverName: 'docs',
      mode: 'form',
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'lookup', tool_params: { q: 1 } },
    }
    for (const method of ['thread/start', 'thread/resume']) {
      fake.messages = []
      const run = backend.sendMessage('query', options)
      await started()
      const params = fake.messages.find((m) => m.method === method)!.params
      expect(JSON.stringify(params)).not.toContain('SECRET')
      expect(params.config).toMatchObject({
        mcp_servers: {
          docs: {
            default_tools_approval_mode: 'prompt',
            tools: { lookup: { approval_mode: 'prompt' } },
          },
          off: { enabled: false },
          cclink_studio: { enabled: true },
        },
      })
      const approve = async (extra: object, action: string) => {
        fake.replies = []
        request('mcpServer/elicitation/request', { ...approval, ...extra })
        await vi.waitFor(() => expect(fake.replies[0]).toMatchObject({ action }))
      }
      await approve({ serverName: 'off' }, 'decline')
      await approve({ turnId: 'old' }, 'decline')
      await approve({ mode: 'url' }, 'decline')
      await approve({ _meta: { ...approval._meta, tool_name: 'unknown' } }, 'decline')
      expect(host.authorizeSdkTool).not.toHaveBeenCalled()
      await approve({}, 'decline')
      expect(host.authorizeSdkTool).toHaveBeenCalledWith(
        expect.objectContaining({
          context: expect.objectContaining({ nativeMcp: true }),
          toolName: 'mcp__docs__lookup',
          params: { q: 1 },
        }),
      )
      host.authorizeSdkTool.mockResolvedValueOnce({ behavior: 'allow' })
      await approve({}, 'accept')
      fake.incoming?.({
        method: 'item/completed',
        params: {
          threadId: 'native-thread',
          item: {
            id: 'external',
            type: 'mcpToolCall',
            server: 'docs',
            tool: 'lookup',
            arguments: { token: 'SECRET' },
            result: 'SECRET',
          },
        },
      })
      expect(JSON.stringify(events.mock.calls)).not.toContain('SECRET')
      complete()
      await run
      host.authorizeSdkTool.mockClear()
    }
  })

  it('stops before a turn if a disabled or unexpected server exposes tools', async () => {
    const { backend } = fixture()
    fake.servers = [{ name: 'unexpected', tools: { lookup: {} } }]
    await expect(
      backend.sendMessage('query', {
        interactiveLocalMessage: true,
        conversationId: 'chat',
        runId: 'r',
      }),
    ).rejects.toThrow('工具隔离')
    expect(fake.messages.some((m) => m.method === 'turn/start')).toBe(false)
  })

  it('disables inherited MCP, narrows Studio tools and rejects stale or external approvals', async () => {
    const { backend, host } = fixture()
    backend.setScope({ kind: 'browser', instanceId: 'tab-1' })
    const run = backend.sendMessage('read page', {
      interactiveLocalMessage: true,
      conversationId: 'conversation',
      runId: 'run',
      workspacePath: '/workspace',
    })
    await started()
    const config = fake.messages.find((m) => m.method === 'thread/start')!.params.config as Record<
      string,
      unknown
    >
    expect(config.mcp_servers).toMatchObject({
      external: { enabled: false },
      cclink_studio: { enabled_tools: ['browser_title'] },
    })
    expect(config['features.shell_tool']).toBe(false)
    request('mcpServer/elicitation/request', {
      serverName: 'cclink_studio',
      mode: 'form',
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'browser_title' },
    })
    await vi.waitFor(() => expect(fake.replies.at(-1)).toEqual({ action: 'accept', content: {} }))
    request('mcpServer/elicitation/request', {
      serverName: 'external',
      mode: 'form',
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'browser_title' },
    })
    await vi.waitFor(() => expect(fake.replies.at(-1)).toEqual({ action: 'decline' }))
    request('item/commandExecution/requestApproval', {
      command: 'rm file',
      itemId: 'command',
      turnId: 'old-turn',
    })
    await vi.waitFor(() => expect(fake.replies.at(-1)).toEqual({ decision: 'decline' }))
    expect(host.authorizeSdkTool).not.toHaveBeenCalled()
    complete()
    await run
    expect(host.cancelToolSession).toHaveBeenCalledWith('fixture-session')
  })

  it('routes native destructive commands to the existing broker and honours denial', async () => {
    const { backend, host } = fixture()
    const run = backend.sendMessage('delete', {
      conversationId: 'conversation',
      runId: 'run',
      workspacePath: '/workspace',
    })
    await started()
    request('item/commandExecution/requestApproval', { command: 'rm keep.txt', itemId: 'command' })
    await vi.waitFor(() => expect(fake.replies.at(-1)).toEqual({ decision: 'decline' }))
    expect(host.authorizeSdkTool).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'Bash',
        context: expect.objectContaining({ conversationId: 'conversation', agentRunId: 'run' }),
      }),
    )
    complete()
    await run
  })

  it.each([
    ['AI 审核拒绝：范围过大', true],
    ['用户拒绝了操作：Bash', false],
    ['USER_DECLINED 本人拒绝了这条命令，不要重试', false],
    ['AI_TIMEOUT 审核超时 · USER_DECLINED 本人拒绝了本次操作，不要重试', false],
    ['USER_TIMEOUT 审批已失效，命令未执行', true],
  ])('steers the reason into the turn before declining: %s', async (reason, steered) => {
    const { backend, host } = fixture()
    host.authorizeSdkTool.mockResolvedValue({ behavior: 'deny', reason } as never)
    const run = backend.sendMessage('delete')
    await started()
    request('item/commandExecution/requestApproval', { command: 'rm a', itemId: 'command' })
    await vi.waitFor(() => expect(fake.replies.at(-1)).toEqual({ decision: 'decline' }))
    const steer = fake.messages.find((r) => r.method === 'turn/steer')
    expect(!!steer).toBe(steered)
    if (steered) {
      expect(steer?.params).toMatchObject({ expectedTurnId: 'native-turn' })
      expect(JSON.stringify(steer?.params)).toContain(reason)
    }
    complete()
    await run
  })

  it('cancels its process and drains tools before reporting idle, without a late success', async () => {
    const { backend, host, events } = fixture()
    const run = backend.sendMessage('work')
    await started()
    await backend.abort()
    await run
    complete()
    expect(fake.messages.some((r) => r.method === 'turn/interrupt')).toBe(true)
    expect(host.cancelToolSession).toHaveBeenCalledTimes(1)
    expect(backend.getStatus().connected).toBe(false)
    expect(events.mock.calls.some(([type]) => type === 'complete')).toBe(false)
    expect(fake.markRunSucceeded).not.toHaveBeenCalled()
  })

  it('preserves a failed resume reference instead of silently starting a different thread', async () => {
    fake.fail = 'thread/resume'
    const { backend, host } = fixture()
    backend.setSessionId('previous-thread')
    await expect(backend.sendMessage('continue')).rejects.toThrow('fixture failure')
    expect(backend.getSessionId()).toBe('previous-thread')
    expect(fake.messages.some((r) => r.method === 'thread/start')).toBe(false)
    expect(host.cancelToolSession).toHaveBeenCalledWith('fixture-session')
  })
  it('forwards per-response token usage to the usage observer and finishes it with the run status', async () => {
    const observe = vi.fn()
    const finish = vi.fn()
    const createUsageObserver = vi.fn(() => ({ observe, finish }))
    const host = fixture().host
    const backend = new LocalCodexBackend(host as unknown as McpToolHost, () => '/workspace', {
      createUsageObserver,
      codexHome: '/codex-home',
    })
    fake.policyExtras = { model: 'gpt-test' }
    const run = backend.sendMessage('hello', { runId: 'run-1', conversationId: 'conv-1' })
    await started()
    expect(createUsageObserver).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 'run-1',
        conversationId: 'conv-1',
        sessionId: 'native-thread',
        provider: 'openai',
        codexHome: '/codex-home',
      }),
    )
    const tokenUsage = { last: { totalTokens: 10 }, total: { totalTokens: 10 } }
    fake.incoming?.({
      method: 'thread/tokenUsage/updated',
      params: { threadId: 'native-thread', turnId: 'native-turn', tokenUsage },
    })
    // Notifications for another thread are not this run's usage.
    fake.incoming?.({
      method: 'thread/tokenUsage/updated',
      params: { threadId: 'other-thread', turnId: 'x', tokenUsage },
    })
    complete()
    await run
    expect(observe).toHaveBeenCalledTimes(1)
    expect(observe).toHaveBeenCalledWith({
      type: 'codex_token_usage',
      session_id: 'native-thread',
      model: 'gpt-test',
      ...tokenUsage,
    })
    expect(finish).toHaveBeenCalledWith('succeeded')
  })
  it('keeps running when the usage observer throws', async () => {
    const host = fixture().host
    const backend = new LocalCodexBackend(host as unknown as McpToolHost, () => '/workspace', {
      createUsageObserver: () => ({
        observe: () => {
          throw new Error('usage down')
        },
        finish: () => {
          throw new Error('usage down')
        },
      }),
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const run = backend.sendMessage('hello')
    await started()
    fake.incoming?.({
      method: 'thread/tokenUsage/updated',
      params: { threadId: 'native-thread', tokenUsage: { last: {}, total: {} } },
    })
    complete()
    await expect(run).resolves.toBeUndefined()
    expect(fake.markRunSucceeded).toHaveBeenCalled()
  })
})

describe('Codex manual context compaction', () => {
  it('rejects a different resumed thread and an unknown completion', async () => {
    const { backend, events } = fixture()
    backend.setSessionId('different')
    await expect(backend.compact()).rejects.toThrow('标识不匹配')
    expect(backend.getSessionId()).toBe('different')
    backend.setSessionId('native-thread')
    const run = backend.compact()
    await vi.waitFor(() =>
      expect(fake.messages.some((m) => m.method === 'thread/compact/start')).toBe(true),
    )
    fake.incoming?.({
      method: 'turn/completed',
      params: { threadId: 'native-thread', turn: { id: 'native-turn', status: 'unknown' } },
    })
    await expect(run).rejects.toThrow('未知运行状态')
    expect(events.mock.calls.some(([type]) => type === 'complete')).toBe(false)
  })
  it('resumes the thread, compacts instead of starting a turn and reports a compact completion', async () => {
    const { backend, events } = fixture()
    backend.setSessionId('native-thread')
    const run = backend.compact('keep the schematic notes', { runId: 'compact-1' })
    await vi.waitFor(() =>
      expect(fake.messages.some((m) => m.method === 'thread/compact/start')).toBe(true),
    )
    expect(fake.messages.find((m) => m.method === 'thread/resume')?.params).toMatchObject({
      threadId: 'native-thread',
    })
    expect(fake.messages.find((m) => m.method === 'thread/compact/start')?.params).toEqual({
      threadId: 'native-thread',
    })
    expect(fake.messages.some((m) => m.method === 'turn/start')).toBe(false)
    // The summary request itself, then the window Codex recomputes from the compacted history.
    for (const totalTokens of [244_284, 32_189])
      fake.incoming?.({
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'native-thread',
          tokenUsage: { modelContextWindow: 258_400, last: { totalTokens } },
        },
      })
    expect(events.mock.calls.some(([, data]) => data.subtype === 'context_usage')).toBe(false)
    complete()
    await run
    const calls = events.mock.calls as Array<[string, Record<string, unknown>]>
    expect(calls).toContainEqual([
      'system',
      expect.objectContaining({ subtype: 'status', status: 'compacting', operation: 'compact' }),
    ])
    expect(calls.at(-1)).toEqual([
      'complete',
      expect.objectContaining({
        operation: 'compact',
        is_error: false,
        duration_ms: 0,
        total_cost_usd: 0,
        num_turns: 1,
      }),
    ])
    expect(
      calls.some(([, data]) => (data as { event?: { type?: string } }).event?.type === 'session'),
    ).toBe(false)
    expect(calls.filter(([, data]) => data.subtype === 'context_usage')).toEqual([
      [
        'system',
        expect.objectContaining({
          contextUsage: expect.objectContaining({ totalTokens: 32_189, percentage: 12.5 }),
        }),
      ],
    ])
    expect(calls).toContainEqual([
      'system',
      expect.objectContaining({
        subtype: 'compact_boundary',
        compact_metadata: { trigger: 'manual', post_tokens: 32_189 },
      }),
    ])
    expect((await backend.getContextUsage())?.totalTokens).toBe(32_189)
    expect(backend.getSessionId()).toBe('native-thread')
    expect(backend.getStatus().connected).toBe(false)
  })

  it('reports compaction Codex starts by itself during a turn', async () => {
    const { backend, events } = fixture()
    const run = backend.sendMessage('hello')
    await started()
    const usage = (totalTokens: number) =>
      fake.incoming?.({
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'native-thread',
          tokenUsage: { modelContextWindow: 258_400, last: { totalTokens } },
        },
      })
    const item = (method: string) =>
      fake.incoming?.({
        method,
        params: { threadId: 'native-thread', item: { type: 'contextCompaction', id: 'c1' } },
      })
    usage(244_284)
    item('item/started')
    usage(32_189)
    item('item/completed')
    complete()
    await run
    const system = events.mock.calls.filter(([type]) => type === 'system').map(([, data]) => data)
    expect(system).toContainEqual(
      expect.objectContaining({ subtype: 'status', status: 'compacting', operation: 'message' }),
    )
    expect(system).toContainEqual(
      expect.objectContaining({
        subtype: 'compact_boundary',
        compact_metadata: { trigger: 'auto', pre_tokens: 244_284, post_tokens: 32_189 },
      }),
    )
  })

  it('refuses to compact a conversation without a Codex thread', async () => {
    const { backend } = fixture()
    await expect(backend.compact()).rejects.toThrow('还没有可压缩的 Codex 会话')
    expect(fake.messages).toEqual([])
  })

  it('surfaces a failed compaction turn and keeps the thread', async () => {
    const { backend, events } = fixture()
    backend.setSessionId('native-thread')
    const run = backend.compact()
    await vi.waitFor(() =>
      expect(fake.messages.some((m) => m.method === 'thread/compact/start')).toBe(true),
    )
    fake.incoming?.({
      method: 'turn/completed',
      params: {
        threadId: 'native-thread',
        turn: { id: 'native-turn', status: 'failed', error: { message: 'compact failed' } },
      },
    })
    await expect(run).rejects.toThrow('compact failed')
    expect(backend.getSessionId()).toBe('native-thread')
    expect(events.mock.calls.some(([type]) => type === 'complete')).toBe(false)
  })
})

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  'propagates hard quota exhaustion only after cleanup (tool=%s, image=%s)',
  async (tool, image) => {
    const { backend, events, host } = fixture()
    const sent = backend.sendMessage('hello', {
      interactiveLocalMessage: true,
      images: image
        ? [{ id: 'pic', name: 'pic.png', mediaType: 'image/png', size: 3, data: 'AQID' }]
        : [],
    })
    await started()
    if (tool)
      fake.incoming?.({
        method: 'item/started',
        params: { threadId: 'native-thread', item: { type: 'fileChange', id: 'change' } },
      })
    fake.incoming?.({
      method: 'turn/completed',
      params: {
        threadId: 'native-thread',
        turn: {
          id: 'native-turn',
          status: 'failed',
          error: { codexErrorInfo: 'usageLimitExceeded' },
        },
      },
    })
    await sent
    expect(host.cancelToolSession).toHaveBeenCalled()
    expect(backend.getStatus().connected).toBe(false)
    expect(events).toHaveBeenCalledWith(
      'error',
      expect.objectContaining({ code: tool ? 'quota_exhausted_review' : 'quota_exhausted' }),
    )
  },
)
it('does not treat ordinary throttling as subscription exhaustion', async () => {
  const { backend } = fixture()
  const sent = backend.sendMessage('test', { interactiveLocalMessage: true })
  await started()
  fake.incoming?.({
    method: 'turn/completed',
    params: {
      threadId: 'native-thread',
      turn: {
        id: 'native-turn',
        status: 'failed',
        error: { message: 'HTTP 429', codexErrorInfo: 'rateLimitExceeded' },
      },
    },
  })
  await expect(sent).rejects.toThrow('HTTP 429')
})
