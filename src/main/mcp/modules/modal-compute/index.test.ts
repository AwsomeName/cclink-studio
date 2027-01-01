import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  parseAgentConfirmationRequest,
  type ToolConfirmationRequest,
} from '../../../../shared/ipc/agent'
import type { ModalSnapshot } from '../../../../shared/modal-compute'
import { McpToolHost } from '../../../agent-core/tools/tool-host'
import { ModalComputeService } from '../../../modal-compute/service'
import { PermissionManager } from '../../permission'
import type { ToolExecutionContext } from '../../types'
import { modalComputeModule } from './index'

const profile = 'personal'
const id = 'studio-' + 'a'.repeat(24)
const job = {
  profile,
  gpu: 'T4',
  minutes: 5,
  script: 'train.py',
  uploads: ['data/input.csv'],
  output: 'results',
}
const rootPath = '/synthetic/project'
const names = ['modal_status', 'modal_estimate', 'modal_run_job', 'modal_job_manage']
let host: McpToolHost, mode: PermissionManager, snapshot: ModalSnapshot
const confirm = vi.fn((_card: ToolConfirmationRequest) => true)
const request = vi.fn<ModalComputeService['request']>()
let service: ModalComputeService | undefined

beforeEach(() => {
  snapshot = {
    config: { guardrail: { maxMinutes: 15, defaultBudgetUsd: 1, spendLimitConfirmed: false } },
    profiles: [profile, 'team'],
    profile,
    ready: true,
    account: 'example',
    accountRevision: 'a'.repeat(24),
    environment: 'dev',
    jobs: [],
  }
  request.mockReset().mockImplementation(async () => ({ ok: true as const, snapshot }))
  confirm.mockClear()
  const send = (_channel: string, card: ToolConfirmationRequest) => {
    if (card.id) mode.resolveConfirmation(card.id, confirm(card), true)
  }
  mode = new PermissionManager(
    { isDestroyed: () => false, webContents: { send } } as never,
    undefined,
    { approval: vi.fn() } as never,
  )
  mode.setMode('full')
  host = new McpToolHost(mode)
  service = {
    profileSnapshot: (name: string) => ({ ...snapshot, profile: name }),
    prepareMutation: async (name: string) => ({
      snapshot: { ...snapshot, profile: name },
      directory: 'original',
    }),
    resolveProfile: async () => snapshot.config.defaultProfile ?? profile,
    request,
  } as unknown as ModalComputeService
  host.registerModule(modalComputeModule(() => service))
})
afterEach(() => host.stop())

function issue(extra: ToolExecutionContext = {}) {
  return host.createToolSession({
    conversationId: randomUUID(),
    agentRunId: randomUUID(),
    agentBackend: 'codex',
    trustedWorkspace: {
      kind: 'local',
      workspaceKey: 'project-key',
      rootPath,
      execution: 'session-worktree',
    },
    ...extra,
  })
}

// Exercise real session inventory, broker, and dispatch in memory without a loopback listener.
async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const result = await host['handleToolCall'](name, args, host['toolSessions'].get(token)!)
  const first = result.content[0]
  if (first.type !== 'text') throw Error('expected an MCP text result')
  return { error: result.isError, text: first.text }
}

it.each(['codex', 'claude-code', 'opencode', 'agy'] as const)(
  'executes the advertised full-access tools on the original project for %s and project Bot',
  async (agentBackend) => {
    for (const token of [
      issue({ agentBackend }),
      issue({
        agentBackend,
        conversationId: 'bot-worker-' + randomUUID(),
        workspaceAccess: 'workspace',
      }),
    ]) {
      const tools = host.getToolSessionTools(token)
      expect(tools.map((tool) => tool.name)).toEqual(names)
      expect(JSON.stringify(tools)).not.toContain('workspaceId')
      expect(tools.find((t) => t.name === 'modal_run_job')?.inputSchema.required).toEqual(
        expect.arrayContaining(['script', 'gpu', 'output']),
      )
      request.mockClear()
      const quote = await call(token, 'modal_estimate', { gpu: 'T4', minutes: 5 })
      expect(JSON.parse(quote.text)).toMatchObject({ estimatedGpuUsd: 0.045 })
      expect(request).not.toHaveBeenCalled()
      expect(JSON.parse((await call(token, 'modal_status', { profile: 'team' })).text)).toEqual({
        ok: true,
        snapshot,
      })
      expect(request).toHaveBeenLastCalledWith(
        { action: 'refresh', profile: 'team' },
        rootPath,
        expect.any(AbortSignal),
      )
      expect(JSON.parse((await call(token, 'modal_run_job', job)).text).ok).toBe(true)
      expect(request).toHaveBeenLastCalledWith(
        {
          action: 'run',
          ...job,
          expectedGuardrail: snapshot.config.guardrail,
          budgetUsd: 1,
          accountRevision: snapshot.accountRevision,
        },
        rootPath,
        expect.any(AbortSignal),
        { directory: 'original', implicit: false },
      )
      for (const action of ['stop', 'fetch', 'clean']) {
        const args = { profile, action, id }
        expect((await call(token, 'modal_job_manage', args)).error).toBeFalsy()
        expect(request).toHaveBeenLastCalledWith(
          { ...args, accountRevision: snapshot.accountRevision },
          rootPath,
          expect.any(AbortSignal),
          { directory: 'original', implicit: false },
        )
      }
      expect(request).toHaveBeenCalledTimes(5)
      expect(confirm).not.toHaveBeenCalled()
    }
  },
)

it.each(['auto', 'strict'] as const)(
  'uses the captured %s mode, with exactly one broker decision per mutation',
  async (next) => {
    const full = issue()
    mode.setMode(next)
    await call(full, 'modal_run_job', job)
    expect(request).toHaveBeenCalledOnce()
    expect(confirm).not.toHaveBeenCalled()
    const scoped = issue()
    mode.setMode('full')
    await call(scoped, 'modal_status')
    await call(scoped, 'modal_estimate', { gpu: 'L4', minutes: 5 })
    expect(confirm).toHaveBeenCalledTimes(next === 'strict' ? 2 : 0)
    for (const [name, input] of [
      ['modal_run_job', job],
      ...['stop', 'fetch', 'clean'].map(
        (action) => ['modal_job_manage', { action, profile, id }] as const,
      ),
    ] as const) {
      confirm.mockClear()
      request.mockClear()
      confirm.mockReturnValueOnce(false)
      expect((await call(scoped, name, input)).error).toBe(true)
      expect(request).not.toHaveBeenCalled()
      for (let i = 0; i < 2; i++) expect((await call(scoped, name, input)).error).toBeFalsy()
      expect(request).toHaveBeenCalledTimes(2)
      expect(confirm).toHaveBeenCalledTimes(3)
      expect(parseAgentConfirmationRequest(confirm.mock.calls[0][0])).toMatchObject({
        toolName: name,
        allowAlways: false,
      })
    }
    confirm.mockClear()
    await call(issue(), 'modal_run_job', job)
    expect(confirm).not.toHaveBeenCalled()
  },
)

it('rejects stale calls after disable, including during an approval', async () => {
  const token = issue({ permissionMode: 'strict' })
  confirm.mockImplementationOnce(() => {
    host.setModuleEnabled('modal-compute', false)
    return true
  })
  expect((await call(token, 'modal_run_job', job)).error).toBe(true)
  for (const t of [token, issue()]) {
    expect(host.getToolSessionTools(t)).toEqual([])
    expect((await call(t, 'modal_status')).error).toBe(true)
    expect((await call(t, 'modal_run_job', job)).error).toBe(true)
  }
  expect(request).not.toHaveBeenCalled()
})

it('enforces project, task and read-only limits even for direct full-access calls', async () => {
  for (const token of [
    issue({ trustedWorkspace: { kind: 'remote', workspaceKey: 'other' } }),
    issue({ trustedWorkspace: { kind: 'global', workspaceKey: null } }),
    issue({ trustedWorkspace: undefined }),
    issue({ agentRunId: null }),
    issue({ allowedTools: [] }),
    issue({ agentScope: { kind: 'editor' } }),
  ]) {
    expect(host.getToolSessionTools(token)).toEqual([])
    expect((await call(token, 'modal_run_job', job)).error).toBe(true)
  }
  const read = issue({ workspaceAccess: 'readonly' })
  expect((await call(read, 'modal_run_job', job)).text).toContain('只读')
  expect((await call(read, 'modal_job_manage', { profile, id, action: 'fetch' })).error).toBe(true)
  expect(request).not.toHaveBeenCalled()
  expect((await call(read, 'modal_status')).error).toBeFalsy()
})

it('rejects workspace overrides, path escapes, malformed limits and disguised mutations before approval', async () => {
  const token = issue({ permissionMode: 'strict' })
  for (const name of names)
    expect((await call(token, name, { workspaceId: 'another' })).error).toBe(true)
  for (const fields of [
    { workspaceId: 'another' },
    { rootPath: '/other' },
    { accountRevision: '0'.repeat(24) },
    { action: 'stop' },
    { script: '../x.py' },
    { uploads: ['.env'] },
    { uploads: ['/other/a'] },
    { output: 'a/../b' },
    { minutes: 61 },
    { budgetUsd: 0 },
  ])
    expect((await call(token, 'modal_run_job', { ...job, ...fields })).error).toBe(true)
  expect((await call(token, 'modal_status', { action: 'run' })).error).toBe(true)
  expect((await call(token, 'modal_job_manage', { action: 'run', profile, id })).error).toBe(true)
  expect(
    (await call(token, 'modal_job_manage', { action: 'stop', profile, id, workspaceId: 'other' }))
      .error,
  ).toBe(true)
  expect(request).not.toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
})

it('pins the billing identity during an approval and passes service errors through without retry', async () => {
  const token = issue({ permissionMode: 'auto' })
  confirm.mockImplementationOnce(() => {
    snapshot.environment = 'other'
    return true
  })
  expect((await call(token, 'modal_run_job', job)).text).toContain('环境已变化')
  expect(request).not.toHaveBeenCalled()
  const failure = { ok: false as const, error: '提交状态待核实', snapshot }
  request.mockResolvedValueOnce(failure)
  expect(JSON.parse((await call(token, 'modal_run_job', job)).text)).toEqual(failure)
  expect(request).toHaveBeenCalledOnce()
})

it('cancels an in-flight request through the original turn signal', async () => {
  const token = issue()
  request.mockImplementationOnce(async (_input, _root, signal) => {
    await new Promise<void>((resolve) =>
      signal!.addEventListener('abort', () => resolve(), { once: true }),
    )
    return { ok: false as const, error: 'cancelled', snapshot }
  })
  const active = call(token, 'modal_run_job', job)
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
  await host.cancelToolSession(token)
  expect((await active).error).toBe(true)
  expect(request.mock.calls[0][2]?.aborted).toBe(true)
  expect(request).toHaveBeenCalledOnce()
})

it('forwards session end without issuing a second stop request', async () => {
  const token = issue()
  await call(token, 'modal_run_job', job)
  const signal = request.mock.calls[0][2]
  expect(signal?.aborted).toBe(false)
  host.releaseToolSession(token)
  expect(signal?.aborted).toBe(true)
  expect(request).toHaveBeenCalledOnce()
})

it('does not advertise an unavailable service or add it mid-turn', async () => {
  const previous = service
  service = undefined
  const missing = issue()
  expect(host.getToolSessionTools(missing)).toEqual([])
  service = previous
  expect((await call(missing, 'modal_status')).error).toBe(true)
  const live = issue()
  service = undefined
  expect((await call(live, 'modal_run_job', job)).error).toBe(true)
  expect(request).not.toHaveBeenCalled()
})

it('keeps estimates and long upload lists within the confirmation IPC contract', async () => {
  const uploads = Array.from({ length: 64 }, (_, i) => 'data/' + i + 'a'.repeat(500))
  const token = issue({ permissionMode: 'auto' })
  confirm.mockReturnValueOnce(false)
  await call(token, 'modal_run_job', { ...job, uploads })
  const card = parseAgentConfirmationRequest(confirm.mock.calls[0][0])
  const preview = card?.summary.map((row) => row.value).join('\n')
  expect(preview).toContain('personal · example · dev')
  expect(preview).toContain('$0.045')
  expect(preview).toContain('未显示')
  expect(request).not.toHaveBeenCalled()
})

it('uses the shared service to isolate jobs by project and verified profile without invoking a CLI', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'modal-mcp-'))
  let local: ModalComputeService | undefined
  try {
    const root = await realpath(dir)
    const project = join(root, 'project')
    const other = join(root, 'other')
    await mkdir(project)
    await mkdir(other)
    await writeFile(join(project, 'demo.py'), 'print(1)')
    await writeFile(join(other, 'private.txt'), 'fixture')
    await symlink(join(other, 'private.txt'), join(project, 'link.txt'))
    const bridge = vi.fn(async (input: Record<string, unknown>) => {
      switch (input.action) {
        case 'profiles':
          return { profiles: [profile, 'team'], profile }
        case 'probe':
          return { account: input.profile, environment: 'dev', owner: input.profile }
        case 'run':
          return { sandboxId: 'fixture-sandbox' }
        case 'status':
          return {
            sandboxId: 'fixture-sandbox',
            status: 'succeeded',
            released: true,
            cacheReady: false,
            logs: 'done',
          }
        case 'fetch':
          await writeFile(join(String(input.stage), 'result.txt'), 'example output')
          return { files: ['result.txt'] }
        case 'clean':
          return {}
        default:
          throw Error('Unexpected operation')
      }
    })
    local = new ModalComputeService(join(root, 'state'), () => {}, bridge)
    service = local
    const projectTurn = (path: string) =>
      issue({ trustedWorkspace: { kind: 'local', workspaceKey: path, rootPath: path } })
    const original = projectTurn(project)
    const args = { ...job, script: 'demo.py', uploads: [] }
    const submit = async (extra: object) =>
      JSON.parse((await call(original, 'modal_run_job', { ...args, ...extra })).text)
    expect((await submit({ uploads: ['link.txt'] })).ok).toBe(false)
    expect((await call(original, 'modal_run_job', { ...args, budgetUsd: 0.01 })).text).toContain(
      '超过本次预算',
    )
    expect(JSON.parse((await call(original, 'modal_status')).text).snapshot.profile).toBe(profile)
    const result = await submit({ profile: undefined, minutes: undefined })
    expect(result.ok).toBe(true)
    const [record] = result.snapshot.jobs
    expect(record).toMatchObject({ profile, minutes: 15, budgetUsd: 1, status: 'running' })
    expect(record.workspaceId).toBeUndefined()
    const count = bridge.mock.calls.length
    const read = issue({
      workspaceAccess: 'readonly',
      trustedWorkspace: { kind: 'local', workspaceKey: project, rootPath: project },
    })
    const view = await call(read, 'modal_status', { profile })
    expect(JSON.parse(view.text)).toMatchObject({
      ok: true,
      snapshot: { jobs: [{ id: record.id, status: 'succeeded', released: true, fetched: false }] },
    })
    expect(bridge.mock.calls.slice(count).map(([input]) => input.action)).toEqual([
      'profiles',
      'probe',
      'status',
    ])
    const output = join(project, job.output, 'result.txt')
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' })
    // The service's own tick performs automatic retrieval, never the read-only MCP call.
    await local.tick()
    await local.tick()
    expect(bridge.mock.calls.slice(count + 3).map(([input]) => input.action)).toEqual([
      'fetch',
      'clean',
    ])
    expect(await readFile(output, 'utf8')).toBe('example output')
    const refreshed = await call(read, 'modal_status', { profile })
    expect(JSON.parse(refreshed.text).snapshot.jobs[0]).toMatchObject({
      id: record.id,
      fetched: true,
      files: ['result.txt'],
    })
    for (const [turn, selected] of [
      [original, 'team'],
      [projectTurn(other), profile],
    ]) {
      const attempt = await call(turn, 'modal_job_manage', {
        action: 'stop',
        profile: selected,
        id: record.id,
      })
      expect(JSON.parse(attempt.text)).toMatchObject({ ok: false, snapshot: { jobs: [] } })
    }
    await local.request({ action: 'setDefault', profile: 'team' })
    expect(JSON.parse((await call(read, 'modal_status')).text).snapshot).toMatchObject({
      profile: 'team',
      jobs: [],
    })
    const denied = await call(original, 'modal_job_manage', { action: 'stop', id: record.id })
    expect(JSON.parse(denied.text)).toMatchObject({
      ok: false,
      snapshot: { profile: 'team', jobs: [] },
    })
    expect(bridge.mock.calls.filter(([input]) => input.action === 'run')).toHaveLength(1)
    expect(bridge.mock.calls.some(([input]) => input.action === 'stop')).toBe(false)
    expect(confirm).not.toHaveBeenCalled()
  } finally {
    try {
      await local?.stop()
    } finally {
      await rm(dir, { recursive: true, force: true })
      await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  }
})

it('fills omitted profile and limits from main, never accepts model-provided approval metadata', async () => {
  snapshot.config = {
    defaultProfile: 'team',
    guardrail: { maxMinutes: 7, defaultBudgetUsd: 0.3, spendLimitConfirmed: true },
  }
  const token = issue()
  const input = { script: 'train.py', gpu: 'T4', output: 'result' }
  expect((await call(token, 'modal_run_job', input)).error).toBeFalsy()
  expect(request).toHaveBeenLastCalledWith(
    expect.objectContaining({ profile: 'team', minutes: 7, budgetUsd: 0.3 }),
    rootPath,
    expect.any(AbortSignal),
    { directory: 'original', implicit: true },
  )
  await call(token, 'modal_job_manage', { action: 'stop', id })
  expect(request).toHaveBeenLastCalledWith(
    expect.objectContaining({ profile: 'team', action: 'stop' }),
    rootPath,
    expect.any(AbortSignal),
    { directory: 'original', implicit: true },
  )
  expect(
    (await call(token, 'modal_run_job', { ...input, expectedGuardrail: snapshot.config.guardrail }))
      .error,
  ).toBe(true)
  expect((await call(token, 'modal_run_job', { ...input, gpu: 'A100-80GB' })).text).toContain(
    '超过本次预算',
  )
  expect(request).toHaveBeenCalledTimes(2)
})

it.each([{ minutes: 16 }, { budgetUsd: 2 }])(
  'requires one explicit host decision for an exception %j',
  async (extra) => {
    const input = { ...job, ...extra }
    const full = issue()
    expect((await call(full, 'modal_run_job', input)).text).toContain('超出默认护栏')
    expect(request).not.toHaveBeenCalled()
    for (const permissionMode of ['strict', 'auto'] as const) {
      const token = issue({ permissionMode })
      request.mockClear()
      confirm.mockClear()
      confirm.mockReturnValueOnce(false)
      expect((await call(token, 'modal_run_job', input)).error).toBe(true)
      expect(request).not.toHaveBeenCalled()
      const card = parseAgentConfirmationRequest(confirm.mock.calls[0][0])
      expect(card?.summary[0].label).toBe('超出默认护栏')
      expect(card?.allowAlways).toBe(false)
      expect((await call(token, 'modal_run_job', input)).error).toBeFalsy()
      expect(request).toHaveBeenCalledOnce()
      expect(confirm).toHaveBeenCalledTimes(2)
    }
  },
)

it('does not retarget an implicit profile while approval is pending', async () => {
  confirm.mockImplementationOnce(() => {
    snapshot.config.defaultProfile = 'team'
    return true
  })
  const result = await call(issue({ permissionMode: 'strict' }), 'modal_run_job', {
    ...job,
    profile: undefined,
  })
  expect(result.text).toContain('默认计费工作区已变化')
  expect(request).not.toHaveBeenCalled()
})

it('binds even a cold first approval to the verified account and refuses a same-name CLI change', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'modal-first-approval-'))
  let owner = 'first'
  const bridge = vi.fn(async (input: Record<string, unknown>) => {
    if (input.action === 'profiles') return { profiles: [profile], profile }
    if (input.action === 'probe') return { account: 'workspace', owner, environment: 'main' }
    if (input.action === 'run') return { sandboxId: 'sb-1' }
    throw Error('unexpected')
  })
  const local = new ModalComputeService(join(dir, 'state'), () => {}, bridge)
  try {
    const path = await realpath(dir)
    await writeFile(join(path, 'train.py'), 'print(42)')
    service = local
    const token = issue({
      permissionMode: 'strict',
      trustedWorkspace: { kind: 'local', workspaceKey: path, rootPath: path },
    })
    confirm.mockImplementationOnce(() => {
      owner = 'different'
      return true
    })
    const result = await call(token, 'modal_run_job', {
      script: 'train.py',
      gpu: 'T4',
      output: 'out',
    })
    expect(confirm.mock.calls[0][0].summary?.[0].value).toContain('workspace · main')
    expect(result.text).toContain('账号已变化')
    expect(bridge.mock.calls.filter(([args]) => args.action === 'run')).toHaveLength(0)
  } finally {
    await local.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
