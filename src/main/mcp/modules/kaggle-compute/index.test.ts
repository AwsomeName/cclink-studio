import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, beforeEach, afterEach, vi, expect } from 'vitest'
import {
  parseAgentConfirmationRequest,
  type ToolConfirmationRequest,
} from '../../../../shared/ipc/agent'
import { McpToolHost } from '../../../agent-core/tools/tool-host'
import { PermissionManager } from '../../permission'
import type { ToolExecutionContext } from '../../types'
import { fixture, run } from '../../../kaggle-compute/fixture'
import type { KaggleComputeService } from '../../../kaggle-compute/service'
import { kaggleComputeModule } from './index'
let host: McpToolHost,
  mode: PermissionManager,
  service: KaggleComputeService,
  base: string,
  root: string,
  f: ReturnType<typeof fixture>
const confirm = vi.fn((_card: ToolConfirmationRequest) => true)
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'kg-auth-')))
  root = join(base, 'project')
  await mkdir(root)
  await writeFile(join(root, run.script), 'pass')
  f = fixture(root, base)
  service = f.service()
  await service.start()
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
  host.registerModule(
    kaggleComputeModule(
      () => service,
      (p) => (p === '/fixed' ? 'personal' : p === '/hosts' ? 'hosts' : null),
    ),
  )
})
afterEach(async () => {
  await host.stop()
  await service.stop()
  await rm(base, { recursive: true, force: true })
})
const workspace = (rootPath: string) => ({
  kind: 'local' as const,
  workspaceKey: rootPath,
  rootPath,
})
const issue = (extra: ToolExecutionContext = {}) =>
  host.createToolSession({
    agentBackend: 'codex',
    conversationId: randomUUID(),
    agentRunId: randomUUID(),
    trustedWorkspace: workspace(root),
    ...extra,
  })
async function call(token: string, name: string, params: Record<string, unknown> = {}) {
  const result = await host['handleToolCall'](
    'kaggle_' + name,
    params,
    host['toolSessions'].get(token)!,
  )
  const first = result.content[0]
  if (first.type !== 'text') throw Error()
  return { error: result.isError, text: first.text }
}
it.each(['codex', 'claude-code', 'opencode', 'agy'] as const)(
  'full executes scoped run, logs, pull and cleanup for %s',
  async (agentBackend) => {
    const t = issue({
      agentBackend,
      workspaceAccess: 'workspace',
      conversationId: 'bot-worker-' + randomUUID(),
    })
    expect(host.getToolSessionTools(t).map((tool) => tool.name)).toEqual([
      'kaggle_status',
      'kaggle_job_logs',
      'kaggle_run_job',
      'kaggle_job_manage',
    ])
    const result = await call(t, 'run_job', run)
    expect(result.error, result.text).toBeFalsy()
    expect(f.count('push')).toBe(1)
    const { id } = JSON.parse(result.text)
    f.state.status = 'COMPLETE'
    expect((await call(t, 'status')).text).toContain(id)
    expect((await call(t, 'job_logs', { id })).text).toContain('已隐藏')
    for (const action of ['pull', 'cleanup']) {
      const res = await call(t, 'job_manage', { action, id })
      expect(res.error, res.text).toBeFalsy()
    }
    expect(await readFile(join(root, 'results/out'), 'utf8')).toBe('42')
    expect(f.count('deleteKernel')).toBe(1)
    expect(confirm).not.toHaveBeenCalled()
  },
)
it.each(['auto', 'strict'] as const)('applies %s only to the next turn', async (next) => {
  const full = issue()
  mode.setMode(next)
  await call(full, 'run_job', run)
  expect(f.count('push')).toBe(1)
  expect(confirm).not.toHaveBeenCalled()
  const t = issue()
  mode.setMode('full')
  await call(t, 'status')
  expect(confirm).toHaveBeenCalledTimes(next === 'strict' ? 1 : 0)
  confirm.mockClear()
  confirm.mockReturnValueOnce(false)
  const job = { ...run, output: 'second' }
  expect((await call(t, 'run_job', job)).error).toBe(true)
  expect(f.count('push')).toBe(1)
  const result = await call(t, 'run_job', job)
  expect(result.error, result.text).toBeFalsy()
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(parseAgentConfirmationRequest(confirm.mock.calls[1][0])).toMatchObject({
    toolName: 'kaggle_run_job',
    allowAlways: false,
  })
  const { id } = JSON.parse(result.text)
  f.state.status = 'COMPLETE'
  for (const action of ['pull', 'cleanup']) {
    confirm.mockClear()
    confirm.mockReturnValueOnce(false)
    expect((await call(t, 'job_manage', { action, id })).error).toBe(true)
    expect(f.count(action === 'pull' ? 'publish' : 'deleteKernel')).toBe(0)
    const reply = await call(t, 'job_manage', { action, id })
    expect(reply.error, reply.text).toBeFalsy()
    expect(confirm).toHaveBeenCalledTimes(2)
  }
  await call(issue(), 'run_job', { ...job, output: 'third' })
  expect(f.count('push')).toBe(3)
  expect(confirm).toHaveBeenCalledTimes(2)
})
it('revokes stale tools even during permission review', async () => {
  const t = issue({ permissionMode: 'strict' })
  confirm.mockImplementationOnce(() => {
    host.setModuleEnabled('kaggle-compute', false)
    return true
  })
  expect((await call(t, 'run_job', run)).error).toBe(true)
  expect(host.getToolSessionTools(t)).toEqual([])
  expect((await call(t, 'status')).error).toBe(true)
  expect(f.count('push')).toBe(0)
})
it('rejects escapes, fixed spaces, remote runs, scope and other projects', async () => {
  for (const trustedWorkspace of [
    workspace('/fixed'),
    workspace('/hosts'),
    { kind: 'remote' as const, workspaceKey: 'remote' },
    { kind: 'global' as const, workspaceKey: null },
  ]) {
    const t = issue({ trustedWorkspace })
    expect(host.getToolSessionTools(t).some((tool) => tool.name === 'kaggle_run_job')).toBe(false)
    expect((await call(t, 'run_job', run)).error).toBe(true)
  }
  for (const extra of [
    { workspaceAccess: 'readonly' as const },
    { allowedTools: [] },
    { agentRunId: null },
  ])
    expect((await call(issue(extra), 'run_job', run)).error).toBe(true)
  for (const extra of [
    { script: '../evil.py' },
    { output: '/tmp/a' },
    { workspaceId: root },
    { public: true },
    { token: 'x' },
  ])
    expect((await call(issue(), 'run_job', { ...run, ...extra })).error).toBe(true)
  expect(f.count('push')).toBe(0)
  const { id } = JSON.parse((await call(issue(), 'run_job', run)).text)
  const other = issue({ trustedWorkspace: workspace('/other') })
  expect((await call(other, 'status')).text).not.toContain(id)
  expect((await call(other, 'job_logs', { id })).error).toBe(true)
  expect((await call(other, 'job_manage', { id, action: 'cleanup' })).error).toBe(true)
  const global = issue({ trustedWorkspace: { kind: 'global', workspaceKey: null } })
  expect((await call(global, 'status')).text).toContain(id)
  expect((await call(global, 'job_manage', { id, action: 'pull' })).error).toBe(true)
})
it('revalidates identity after approval', async () => {
  const t = issue({ permissionMode: 'strict' })
  confirm.mockImplementationOnce(() => {
    f.state.owner = 'bob'
    return true
  })
  expect((await call(t, 'run_job', run)).error).toBe(true)
  expect(f.count('push')).toBe(0)
})

it('isolates a previous project at the same path but keeps account cleanup', async () => {
  const { id } = JSON.parse((await call(issue(), 'run_job', run)).text)
  f.state.status = 'ERROR'
  await call(issue(), 'status')
  await rename(root, root + '-old')
  await mkdir(root)
  const t = issue({ workspaceAccess: 'workspace' })
  expect.soft((await call(t, 'status')).text).not.toContain(id)
  expect.soft((await call(t, 'job_logs', { id })).error).toBe(true)
  expect.soft((await call(t, 'job_manage', { id, action: 'cleanup' })).error).toBe(true)
  expect.soft(f.count('deleteKernel')).toBe(0)
  expect.soft(service.snapshot().jobs[0].open).toBe(false)
  const global = issue({ trustedWorkspace: workspace('/hosts') })
  expect((await call(global, 'job_manage', { id, action: 'cleanup' })).error).toBeFalsy()
  expect(f.count('deleteKernel')).toBe(1)
})
it('stops pending Agent writes after module disable while preserving the ready dataset', async () => {
  await writeFile(join(root, 'data'), 'x')
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'datasetStatus') host.setModuleEnabled('kaggle-compute', false)
    return impl(...args)
  })
  const t = issue()
  await call(t, 'run_job', { ...run, uploads: ['data'] })
  expect(host.getToolSessionTools(t)).toEqual([])
  expect(f.count('push')).toBe(0)
  expect(service.snapshot().jobs[0]).toMatchObject({ phase: 'LOCAL_FAILED', lock: undefined })
})
it('does not delete a dataset if disabled after kernel deletion', async () => {
  await writeFile(join(root, 'data'), 'x')
  const t = issue()
  const { id } = JSON.parse((await call(t, 'run_job', { ...run, uploads: ['data'] })).text)
  f.state.status = 'ERROR'
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'deleteKernel') host.setModuleEnabled('kaggle-compute', false)
    return impl(...args)
  })
  await call(t, 'job_manage', { id, action: 'cleanup' })
  expect(f.count('deleteDataset')).toBe(0)
  expect(service.snapshot().jobs[0]).toMatchObject({ cleanup: 'partial', kernelDeleted: true })
})
it('redacts naked secrets in the journal and MCP replies', async () => {
  const t = issue()
  const { id } = JSON.parse((await call(t, 'run_job', run)).text)
  f.state.status = 'ERROR'
  const impl = f.bridge.getMockImplementation()!
  const secrets = [
    'hf_' + 'z'.repeat(34),
    'sk-proj-example',
    'ghp_example',
    'Signature=abc',
    'API key: offline-example',
    "API key: '",
    'private-part',
    "'",
    'Authorization: Basic ',
    'dXNlcjpwYXNz',
    'Basic dTpw',
    'epoch 9 loss=0.25',
    'tokens=1024',
    'Basic CNN',
  ]
  f.bridge.mockImplementation(async (...args) =>
    args[0] === 'logs'
      ? { text: secrets.join('\n'), truncated: false, untrusted: true }
      : impl(...args),
  )
  const reply = await call(t, 'job_logs', { id })
  expect(reply.error).toBeFalsy()
  const saved = await readFile(join(base, 'jobs.json'), 'utf8')
  for (const safe of ['epoch 9 loss=0.25', 'tokens=1024', 'Basic CNN']) {
    expect.soft(reply.text).toContain(safe)
    expect.soft(saved).toContain(safe)
  }
  for (const secret of [...secrets.slice(0, 5), 'private-part', 'dXNlcjpwYXNz', 'dTpw']) {
    expect.soft(reply.text).not.toContain(secret)
    expect.soft(saved).not.toContain(secret)
  }
})
it('presents every upload on its own line across bounded summary rows', async () => {
  const uploads = [
    ...Array.from({ length: 12 }, (_, i) => i + 'x'.repeat(100)),
    'last-private-data.csv',
  ]
  for (const n of uploads) await writeFile(join(root, n), 'x')
  await call(issue({ permissionMode: 'auto' }), 'run_job', { ...run, uploads })
  const card = parseAgentConfirmationRequest(confirm.mock.calls[0][0])!
  const lines = card.summary.flatMap((row) => row.value.split('\n'))
  expect(lines).toEqual(expect.arrayContaining([run.script, ...uploads]))
  expect(f.count('push')).toBe(1)
})
it('refuses an undisplayable approval list before confirmation', async () => {
  const uploads = Array.from({ length: 63 }, (_, i) => i + 'x'.repeat(210))
  for (const n of uploads) await writeFile(join(root, n), 'x')
  const result = await call(issue({ permissionMode: 'strict' }), 'run_job', { ...run, uploads })
  expect(result.text).toContain('审批')
  expect(confirm).not.toHaveBeenCalled()
  expect(f.count('push')).toBe(0)
  const full = await call(issue(), 'run_job', { ...run, uploads })
  expect(full.error, full.text).toBeFalsy()
  expect(f.count('push')).toBe(1)
  expect(confirm).not.toHaveBeenCalled()
})
it('revokes the pending write at the SDK boundary even after re-enabling the module', async () => {
  const impl = f.bridge.getMockImplementation()!
  const send = vi.fn()
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'push') {
      host.setModuleEnabled('kaggle-compute', false)
      host.setModuleEnabled('kaggle-compute', true)
      try {
        args[4]!()
      } catch (e) {
        throw Object.assign(e as Error, { unsubmitted: true })
      }
      send()
    }
    return impl(...args)
  })
  const res = await call(issue(), 'run_job', run)
  expect(res.text).toContain('禁用')
  expect(send).not.toHaveBeenCalled()
  expect(service.snapshot().jobs[0].phase).toBe('LOCAL_FAILED')
})
it('checks the requested job without querying unrelated history', async () => {
  const t = issue()
  const first = JSON.parse((await call(t, 'run_job', run)).text)
  f.state.status = 'ERROR'
  await call(t, 'status')
  const second = JSON.parse((await call(t, 'run_job', { ...run, output: 'second' })).text)
  await call(t, 'status')
  f.bridge.mockClear()
  const result = await call(t, 'job_logs', { id: first.id })
  expect(result.error).toBeFalsy()
  expect(f.bridge.mock.calls.some(([op, p]) => op === 'status' && p.id === first.id)).toBe(true)
  expect(f.bridge.mock.calls.some(([, p]) => p.id === second.id)).toBe(false)
})
it('revokes pull before final publication', async () => {
  const t = issue()
  const { id } = JSON.parse((await call(t, 'run_job', run)).text)
  f.state.status = 'COMPLETE'
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    const result = await impl(...args)
    if (args[0] === 'output' && args[1].stage) host.setModuleEnabled('kaggle-compute', false)
    return result
  })
  await call(t, 'job_manage', { id, action: 'pull' })
  expect(f.count('publish')).toBe(0)
  await expect(readFile(join(root, 'results/out'))).rejects.toMatchObject({ code: 'ENOENT' })
})
it('uses the open project identity with the signed execution worktree', async () => {
  const work = join(base, 'worktree')
  await mkdir(work)
  await writeFile(join(work, run.script), 'work')
  const t = issue({
    trustedWorkspace: { ...workspace(work), workspaceKey: root, execution: 'session-worktree' },
  })
  const result = await call(t, 'run_job', run)
  expect(result.error, result.text).toBeFalsy()
  expect(f.bridge.mock.calls.find(([op]) => op === 'stage')![1].root).toBe(work)
  const { id } = JSON.parse(result.text)
  f.state.status = 'COMPLETE'
  expect((await call(t, 'job_manage', { id, action: 'pull' })).error).toBeFalsy()
  expect(await readFile(join(work, 'results/out'), 'utf8')).toBe('42')
  expect((await call(issue(), 'status')).text).not.toContain(id)
})
it('refuses changed inputs after confirmation before cloud writes', async () => {
  await writeFile(join(root, 'data'), 'abc')
  const impl = f.bridge.getMockImplementation()!
  let approved = false
  confirm.mockImplementationOnce(() => {
    approved = true
    return true
  })
  f.bridge.mockImplementation(async (...args) => {
    const result = await impl(...args)
    return approved && args[0] === 'stage'
      ? { ...(result as object), inputsHash: 'e'.repeat(64) }
      : result
  })
  await call(issue({ permissionMode: 'strict' }), 'run_job', { ...run, uploads: ['data'] })
  expect(approved).toBe(true)
  expect(f.count('createDataset')).toBe(0)
  expect(f.count('push')).toBe(0)
})
it.each(['status', 'job_logs'])(
  'does not expose the old %s while another probe is pending',
  async (name) => {
    const t = issue()
    const { id } = JSON.parse((await call(t, 'run_job', run)).text)
    f.state.status = 'ERROR'
    await call(t, 'job_manage', { id, action: 'cleanup' })
    expect(service.snapshot().jobs[0].cleanup).toBe('cleaned')
    const impl = f.bridge.getMockImplementation()!
    f.state.owner = 'bob'
    const releases: Array<() => void> = []
    f.bridge.mockImplementation(async (...args) => {
      if (args[0] === 'probe') await new Promise<void>((resolve) => releases.push(resolve))
      return impl(...args)
    })
    const a = call(t, name, { id })
    await vi.waitFor(() => expect(releases.length).toBe(1))
    const b = call(t, 'status')
    await vi.waitFor(() => expect(releases.length).toBe(2))
    const snap = service.request({ action: 'snapshot' })
    const log = service.request({ action: 'logs', id, mode: 'read' })
    const direct = service.snapshot()
    releases[0]()
    await new Promise((resolve) => setImmediate(resolve))
    releases[1]()
    const all = JSON.stringify([await a, await b, await snap, await log, direct])
    expect(all).not.toContain(id)
    expect(all).not.toContain('ok [已隐藏]')
    expect((await b).text).toContain('b***')
  },
)
it('aborts the live upload child on host revocation', async () => {
  await writeFile(join(root, 'data'), 'abc')
  const impl = f.bridge.getMockImplementation()!
  let aborted = false
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'createDataset') {
      host.setModuleEnabled('kaggle-compute', false)
      aborted = args[2].aborted
      throw Object.assign(Error('interrupted'), { unsubmitted: true })
    }
    return impl(...args)
  })
  await call(issue(), 'run_job', { ...run, uploads: ['data'] })
  expect(aborted).toBe(true)
  expect(f.count('push')).toBe(0)
})
it.each(['push', 'lost', 'pull', 'cleanup'])(
  'preserves the %s receipt during a concurrent status probe',
  async (action) => {
    const t = issue()
    const id =
      action === 'pull' || action === 'cleanup'
        ? JSON.parse((await call(t, 'run_job', run)).text).id
        : undefined
    f.state.status = action === 'pull' ? 'COMPLETE' : 'ERROR'
    const target = action === 'pull' ? 'publish' : action === 'cleanup' ? 'deleteKernel' : 'push'
    const impl = f.bridge.getMockImplementation()!
    let release!: () => void, entered!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    const probing = new Promise<void>((resolve) => {
      entered = resolve
    })
    let status: ReturnType<typeof call> | undefined
    f.bridge.mockImplementation(async (...args) => {
      if (args[0] === 'probe' && status) {
        entered()
        await pending
      }
      if (args[0] === target) {
        args[4]!()
        status = call(t, 'status')
        await probing
        if (action === 'lost') throw Error('timeout')
      }
      return impl(...args)
    })
    try {
      const result = id
        ? await call(t, 'job_manage', { id, action })
        : await call(t, 'run_job', run)
      const { job } = JSON.parse(await readFile(join(base, 'jobs.json'), 'utf8')).rows[0]
      expect(service.snapshot().jobs).toEqual([])
      expect(result.text).toContain(job.id)
      expect(result.text).toContain(
        action === 'lost' ? 'SUBMIT_UNKNOWN' : id ? 'TERMINAL' : 'TRACKING',
      )
      if (action === 'pull') expect(result.text).toContain('fetched')
      if (action === 'cleanup') expect(result.text).toContain('cleaned')
      expect(f.count(target)).toBe(1)
    } finally {
      release()
      await status
    }
  },
)
