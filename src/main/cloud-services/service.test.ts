import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, readFile, realpath, writeFile } from 'node:fs/promises'
import { McpToolHost } from '../agent-core/tools/tool-host'
import { cloudModule } from '../mcp/modules/cloud-services'
import { captureProjectScope } from '../workspace/project-scope'
import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { CloudService, type CloudScope } from './service'
import { CredentialService } from '../credentials/credential-service'
import {
  cloudWorkspaceInput,
  cloudSettingsInput,
  type CloudDraft,
  type CloudResult,
  type CloudSettingsInput,
} from '../../shared/ipc/cloud-services'

// Keep loopback MCP on the real HTTP transport while the external APIs are stubbed.
const loopback = globalThis.fetch
const paths = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => paths.dir } }))
const scope = {
  root: '/project',
  directory: 'disk-1',
  generation: 2,
  current: () => true,
  checkOrigin: async () => {},
}
const other = { ...scope, root: '/else' }
const account = 'a'.repeat(32)
const setup: CloudSettingsInput = {
  action: 'save',
  account,
  alias: 'Demo',
  token: 'demoToken',
  verify: true,
}
const target: CloudDraft = {
  account,
  key: 'demo-api',
  kind: 'Worker',
  name: 'demo-api',
  alias: 'API',
  environment: 'staging',
}
let file: string, path: string
const old = '12345678-1234-4321-8123-123456789abc'
const fresh = '12345678-1234-4321-8123-123456789abd'
let creds: CredentialService, service: CloudService, workflow: string
let history: { version_id: string; percentage: number }[][], rollbackInput: string | undefined
let sha: string,
  version: string,
  operation: string,
  jobsUnavailable: boolean | 'empty',
  health: string,
  posts: number,
  lose: boolean,
  percentage: number
function create() {
  return new CloudService(join(paths.dir, 'state.json'), creds, async () => 'team/demo')
}
function ok(result: CloudResult) {
  if (!result.ok) throw Error(result.error)
  return result.value
}
beforeEach(async () => {
  file = 'cclink-staging-demo-api.yml'
  path = '.github/workflows/' + file
  paths.dir = await realpath(await mkdtemp(join(tmpdir(), 'cloud-test-')))
  workflow = await readFile('docs/features/cloudflare-worker.yml.example', 'utf8')
  creds = new CredentialService()
  await creds.load()
  await creds.setCredential({ id: 'git:github', kind: 'token', fields: { token: 'gitToken' } })
  service = create()
  sha = 'b'.repeat(40)
  version = old
  operation = ''
  jobsUnavailable = false
  health = 'success'
  posts = 0
  lose = false
  history = []
  rollbackInput = undefined
  percentage = 100
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get('Authorization')
    if (init.redirect !== 'error') throw Error('redirect')
    if (url.endsWith('/client/v4/graphql') && auth === 'Bearer demoToken')
      return Response.json({ data: { viewer: { accounts: [{ rows: [] }] } } })
    if (url.startsWith('https://api.cloudflare.com/client/v4/accounts/' + account + '/')) {
      if (auth !== 'Bearer demoToken') return new Response('invalidToken', { status: 403 })
      const cf = (result: unknown) => Response.json({ success: true, result })
      if (url.endsWith('/workers/observability/telemetry/query'))
        return cf({ events: { events: [] } })
      if (url.endsWith('/workers/scripts')) return cf([{ id: 'demo-api' }])
      if (url.includes('/pages/projects?'))
        return cf([
          {
            id: 'demo-site',
            name: 'website',
            canonical_deployment: { id: 'production-live', latest_stage: { status: 'success' } },
          },
        ])
      if (url.includes('/pages/projects/website/deployments?')) {
        const environment = new URL(url).searchParams.get('env')
        return cf([
          {
            id: environment + '-latest',
            project_id: 'demo-site',
            project_name: 'website',
            environment,
            created_on: '2026-12-02T00:00:00Z',
            latest_stage: { name: 'build', status: 'failure' },
          },
        ])
      }
      if (url.includes('/d1/database?'))
        return cf([{ uuid: 'db-uuid', name: 'my db', file_size: 40 }])
      if (url.endsWith('/workers/scripts/demo-api/deployments'))
        return cf({
          deployments: [
            {
              created_on: 'today',
              versions: [{ percentage, version_id: version }],
              annotations: {
                'workers/message': version === old ? 'previous' : 'CCLink ' + operation + ' ' + sha,
              },
            },
            ...history.map((versions) => ({ created_on: '2026-12-19', versions })),
          ],
        })
    }
    if (!url.startsWith('https://api.github.com/repos/team/demo/') || auth !== 'Bearer gitToken')
      return new Response(null, { status: 403 })
    const run = {
      id: 72,
      path,
      event: 'workflow_dispatch',
      display_title: 'CCLink ' + operation,
      head_sha: sha,
      status: 'completed',
      conclusion: health,
    }
    if (url.endsWith('/commits/main')) return Response.json({ sha })
    if (url.endsWith('actions/workflows/' + file)) return Response.json({ path, state: 'active' })
    if (url.endsWith('/contents/' + path + '?ref=' + sha))
      return Response.json({
        encoding: 'base64',
        content: Buffer.from(workflow).toString('base64'),
      })
    if (url.endsWith(file + '/dispatches') && init.method === 'POST') {
      posts++
      const body = JSON.parse(String(init.body))
      if (body.ref !== 'main' || body.inputs.sha !== sha || body.inputs.previous !== old)
        throw Error('wrong target')
      rollbackInput = body.inputs.rollback
      operation = body.inputs.operation
      if (lose) throw Error('connection lost')
      return Response.json({ workflow_run_id: 72 })
    }
    if (url.endsWith('/actions/runs/72')) return Response.json(run)
    if (url.includes(file + '/runs?')) {
      const head = new URL(url).searchParams.get('head_sha')
      const runs = [
        { ...run, id: 69, display_title: run.display_title + '-other' },
        { ...run, id: 70, path: '.github/workflows/other.yml' },
        { ...run, id: 71, event: 'push' },
        run,
      ]
      return Response.json({ workflow_runs: runs.filter((r) => !head || r.head_sha === head) })
    }
    if (jobsUnavailable === 'empty' && url.includes('/runs/72/jobs?'))
      return Response.json({ jobs: [] })
    if (jobsUnavailable && url.includes('/runs/72/jobs?'))
      return new Response(null, { status: 503 })
    if (url.endsWith('/actions/runs/72/jobs?per_page=100'))
      return Response.json({ jobs: [{ steps: [{ name: 'CCLink health', conclusion: health }] }] })
    throw Error('unexpected request')
  })
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(paths.dir, { recursive: true, force: true })
})
async function bind(project: CloudScope = scope) {
  ok(await service.settings(setup))
  const pipeline = ok(await service.workspace(project, { action: 'pipeline', target })).pipeline!
  const { items } = ok(
    await service.workspace(project, { action: 'bind', target: { ...target, pipeline } }),
  )
  return items[0].id
}
async function review(id: string) {
  return ok(await service.workspace(scope, { action: 'review', id })).review!.ticket
}

it('keeps unverified tokens offline, verifies before rotation and never returns secrets', async () => {
  ok(await service.settings({ ...setup, verify: false }))
  expect(await service.workspace(scope, { action: 'discover', account })).toMatchObject({
    ok: false,
    code: 'disconnected',
  })
  ok(await service.settings(setup))
  const failed = await service.settings({ ...setup, token: 'invalidToken' })
  expect(failed).toMatchObject({
    ok: false,
    checks: { account, Worker: 'unknown', accessApps: 'unknown' },
  })
  expect(ok(await service.settings({ action: 'list' })).checks).toBeUndefined()
  expect(
    cloudSettingsInput.safeParse({ action: 'openTokenPage', url: 'https://example.org' }).success,
  ).toBe(false)
  const state = ok(await service.workspace(scope, { action: 'discover', account }))
  expect(state.resources).toHaveLength(3)
  expect(JSON.stringify([failed, state])).not.toMatch(/demoToken|invalidToken|gitToken/)
})
it('isolates workspaces, rejects duplicates and leaves read-only bindings intact on disconnect', async () => {
  ok(await service.settings(setup))
  const row = ok(await service.workspace(scope, { action: 'bind', target })).items[0]
  expect(await service.workspace(scope, { action: 'review', id: row.id })).toMatchObject({
    ok: false,
    code: 'blocked',
  })
  expect(
    await service.workspace(scope, { action: 'bind', target: { ...target, alias: 'Other' } }),
  ).toMatchObject({ ok: false, code: 'duplicate' })
  expect(ok(await service.workspace(other, { action: 'list' })).items).toEqual([])
  expect((await service.workspace(other, { action: 'unbind', id: row.id })).ok).toBe(false)
  expect(
    await service.workspace({ ...scope, directory: 'disk-2' }, { action: 'list' }),
  ).toMatchObject({ ok: false, code: 'directory' })
  const next = create()
  expect(ok(await next.settings({ action: 'disconnect', account })).accounts[0].projects).toBe(1)
  expect((await next.workspace(scope, { action: 'status', id: row.id })).ok).toBe(false)
  expect(ok(await next.workspace(scope, { action: 'list' })).items[0].last?.version).toBe(old)
  expect(ok(await next.workspace(scope, { action: 'unbind', id: row.id })).items).toEqual([])
})
it('only authorizes a matching workflow for the foreground project and unchanged SHA and traffic', async () => {
  const id = await bind()
  let ticket = await review(id)
  expect(
    (await service.workspace({ ...scope, generation: 4 }, { action: 'deploy', ticket })).ok,
  ).toBe(false)
  ticket = await review(id)
  sha = 'c'.repeat(40)
  expect((await service.workspace(scope, { action: 'deploy', ticket })).ok).toBe(false)
  ticket = await review(id)
  version = fresh
  expect((await service.workspace(scope, { action: 'deploy', ticket })).ok).toBe(false)
  percentage = 60
  expect((await service.workspace(scope, { action: 'review', id })).ok).toBe(false)
  workflow = workflow.replace('STAGE: staging', 'STAGE: production')
  expect(await service.workspace(scope, { action: 'review', id })).toMatchObject({
    ok: false,
    code: 'mismatch',
  })
  expect(posts).toBe(0)
})
it.each([true, false])(
  'reconciles only the original run across restart (lost response %s)',
  async (drop) => {
    const id = await bind()
    const ticket = await review(id)
    expect(posts).toBe(0)
    lose = drop
    const [one, two] = await Promise.all([
      service.workspace(scope, { action: 'deploy', ticket }),
      service.workspace(scope, { action: 'deploy', ticket }),
    ])
    expect(ok(one).items[0].history[0].phase).toBe(drop ? 'unknown' : 'queued')
    expect(two.ok).toBe(false)
    const next = create()
    expect((await next.workspace(scope, { action: 'unbind', id })).ok).toBe(false)
    const check = async () =>
      ok(await next.workspace(scope, { action: 'status', id })).items[0].history[0]
    expect((await check()).phase).toBe('checking')
    version = fresh
    expect(await check()).toMatchObject({ run: 72, phase: 'verified', version })
    expect(posts).toBe(1)
    expect(await readFile(join(paths.dir, 'state.json'), 'utf8')).not.toMatch(/gitToken|demoToken/)
  },
)
it('finds the exact dispatch after a lost receipt and main advancing, without accepting the new SHA', async () => {
  const id = await bind()
  const reviewed = sha
  lose = true
  const result = ok(await service.workspace(scope, { action: 'deploy', ticket: await review(id) }))
  expect(result.items[0].history[0]).toMatchObject({ phase: 'unknown', operation, sha: reviewed })
  sha = 'c'.repeat(40)
  const checked = ok(await create().workspace(scope, { action: 'status', id }))
  expect(checked.items[0].history[0]).toMatchObject({
    operation,
    run: 72,
    sha: reviewed,
    phase: 'failed',
    result: '提交已变化',
  })
  expect(posts).toBe(1)
})
it('shows failed health despite a changed serving version', async () => {
  const id = await bind()
  ok(await service.workspace(scope, { action: 'deploy', ticket: await review(id) }))
  health = 'failure'
  version = fresh
  expect(
    ok(await service.workspace(scope, { action: 'status', id })).items[0].history[0].phase,
  ).toBe('abnormal')
})
it('rejects arbitrary deployment parameters and extra secrets', () => {
  expect(
    cloudWorkspaceInput.safeParse({
      action: 'deploy',
      ticket: old,
      sha,
      url: 'https://example.com',
    }).success,
  ).toBe(false)
  expect(
    cloudWorkspaceInput.safeParse({ action: 'bind', target: { ...target, token: 'demoToken' } })
      .success,
  ).toBe(false)
})

const historic = '12345678-1234-4321-8123-123456789abe'
const full = (version_id: string) => [{ version_id, percentage: 100 }]
it('filters out split and active versions, and revalidates the rollback before dispatch', async () => {
  const id = await bind()
  history = [
    full(old),
    [
      { version_id: historic, percentage: 50 },
      { version_id: fresh, percentage: 50 },
    ],
    full(fresh),
    full(fresh),
  ]
  expect(
    ok(await service.workspace(scope, { action: 'versions', id })).versions?.map((v) => v.version),
  ).toEqual([fresh])
  const propose = (rollback: string) => service.workspace(scope, { action: 'review', id, rollback })
  expect(await propose(historic)).toMatchObject({ ok: false, code: 'version' })
  const ticket = ok(await propose(fresh)).review!.ticket
  history = []
  expect(await service.workspace(scope, { action: 'deploy', ticket })).toMatchObject({
    ok: false,
    code: 'version',
  })
  history = [full(fresh)]
  workflow = workflow.replace('ROLLBACK:', 'UNUSED:')
  expect(await propose(fresh)).toMatchObject({ ok: false, code: 'unsupported' })
  workflow = workflow.replace(/ +rollback: .+\n/, '')
  expect(await propose(fresh)).toMatchObject({ ok: false, code: 'unsupported' })
  expect(await review(id)).toBeTruthy()
  expect(posts).toBe(0)
})

it('checks actual traffic against the rollback receipt, including after a restart', async () => {
  const id = await bind()
  history = [full(historic)]
  const ticket = ok(await service.workspace(scope, { action: 'review', id, rollback: historic }))
    .review!.ticket
  ok(await service.workspace(scope, { action: 'deploy', ticket }))
  expect(rollbackInput).toBe(historic)
  const check = async () =>
    ok(await create().workspace(scope, { action: 'status', id })).items[0].history[0]
  version = fresh
  expect(await check()).toMatchObject({ phase: 'checking', rollback: historic })
  expect((await service.workspace(scope, { action: 'review', id })).ok).toBe(false)
  version = historic
  expect(await check()).toMatchObject({ phase: 'verified', version: historic, rollback: historic })
  expect(posts).toBe(1)
})

it('scopes Agent proposals to an interactive local run and keeps execution tickets out of tools', async () => {
  const root = paths.dir
  let active = root
  const guard = {
    workspaceActivation: () => ({ workspacePath: active, generation: 2 }),
  } as unknown as TrustedRendererGuard
  const local = captureProjectScope(
    guard,
    root,
    () => true,
    () => true,
  )!
  const id = await bind(local)
  const mod = cloudModule(
    guard,
    () => service,
    () => true,
  )
  const ctx = {
    agentRunId: 'run',
    conversationId: 'chat',
    trustedWorkspace: { kind: 'local' as const, rootPath: root, workspaceKey: root },
  }
  const call = (action: string, extra: Record<string, string> = {}) =>
    mod.execute('cloud_service', { action, ...extra }, ctx)
  expect(mod.isVisible!(ctx)).toBe(true)
  expect(mod.isVisible!({ ...ctx, ownerExecutionId: 'owner' })).toBe(false)
  expect(mod.isVisible!({ ...ctx, trustedWorkspace: undefined })).toBe(false)
  const list = await call('list')
  expect(list).toMatchObject([{ id, canPropose: true }])
  expect(JSON.stringify(list)).not.toContain(account)
  await expect(call('deploy', { id })).rejects.toThrow()
  await expect(call('propose_rollback', { id })).rejects.toThrow()
  history = [full(historic)]
  const proposal = await call('propose_rollback', { id, version: historic })
  expect(proposal).toMatchObject({ rollback: historic })
  expect(JSON.stringify(proposal)).not.toMatch(/ticket|demoToken|gitToken/)
  const lookup = async (conversation = 'chat', run = 'run') =>
    ok(await service.workspace(local, { action: 'proposal', conversation, run })).review
  expect(await lookup('other')).toBeUndefined()
  expect(await lookup('chat', 'different')).toBeUndefined()
  const ticket = (await lookup())!.ticket
  const agent = { conversation: 'chat', run: 'run' }
  expect(await service.workspace({ ...local, agent }, { action: 'deploy', ticket })).toMatchObject({
    ok: false,
    code: 'permission',
  })
  ok(await service.workspace(local, { action: 'cancel', ticket }))
  expect(await lookup()).toBeUndefined()
  expect((await service.workspace(local, { action: 'deploy', ticket })).ok).toBe(false)
  await call('propose_deploy', { id })
  expect((await lookup())!.rollback).toBeUndefined()
  active = '/else'
  await expect(call('list')).rejects.toThrow()
  expect(posts).toBe(0)
})

it.each(['staging', 'production'] as const)(
  'uses the same Pages environment for %s status and logs',
  async (environment) => {
    ok(await service.settings(setup))
    const pages: CloudDraft = {
      ...target,
      kind: 'Pages',
      key: 'demo-site',
      name: 'website',
      environment,
    }
    const env = environment === 'staging' ? 'preview' : 'production'
    const row = ok(await service.workspace(scope, { action: 'bind', target: pages })).items[0]
    expect(row.last?.version).toBe(env + '-latest')
    const status = ok(await service.workspace(scope, { action: 'status', id: row.id })).items[0]
      .last
    expect(status?.summary).toContain('failure')
    expect(status?.version).toBe(env + '-latest')
    const logs = ok(await service.workspace(scope, { action: 'logs', id: row.id })).metrics?.logs
    expect(logs?.[0].text).toBe(env + ' · build · failure')
  },
)

it('keeps a deployed but failed run pending while health evidence is unavailable', async () => {
  const id = await bind()
  ok(await service.workspace(scope, { action: 'deploy', ticket: await review(id) }))
  health = 'failure'
  version = fresh
  jobsUnavailable = true
  const observed = ok(await service.workspace(scope, { action: 'status', id }))
  expect(observed.warnings?.[0]).toContain('503')
  expect(observed.items[0].history[0]).toMatchObject({ phase: 'checking', run: 72, version: fresh })
  const next = create()
  expect(await next.workspace(scope, { action: 'review', id })).toMatchObject({
    ok: false,
    code: 'blocked',
  })
  jobsUnavailable = 'empty'
  expect(ok(await next.workspace(scope, { action: 'status', id })).items[0].history[0].phase).toBe(
    'checking',
  )
  jobsUnavailable = false
  expect(ok(await next.workspace(scope, { action: 'status', id })).items[0].history[0].phase).toBe(
    'abnormal',
  )
  expect(posts).toBe(1)
})

it('withholds legacy production-only Pages snapshots until the selected environment refreshes', async () => {
  ok(await service.settings(setup))
  const pages: CloudDraft = { ...target, kind: 'Pages', key: 'demo-site', name: 'website' }
  const { id } = ok(await service.workspace(scope, { action: 'bind', target: pages })).items[0]
  const file = join(paths.dir, 'state.json')
  const state = JSON.parse(await readFile(file, 'utf8'))
  state.rows[0].last = { summary: '最近生产部署 · success', checked: Date.now(), version: 'prod' }
  await writeFile(file, JSON.stringify(state))
  const next = create()
  expect(ok(await next.workspace(scope, { action: 'list' })).items[0].last).toBeUndefined()
  ok(await next.workspace(scope, { action: 'status', id }))
  expect(ok(await create().workspace(scope, { action: 'list' })).items[0].last?.version).toBe(
    'preview-latest',
  )
})

it.each(['codex', 'claude-code', 'opencode'] as const)(
  'keeps %s Cloudflare discovery and list tied to the open project of the full-access turn',
  async (agentBackend) => {
    ok(await service.settings(setup))
    const rootPath = paths.dir
    let active = rootPath
    let open = true
    const workspace = vi.spyOn(service, 'workspace')
    const assertWorkspaceOrigin = vi.fn(async () => {})
    const requestConfirmation = vi.fn(async () => false)
    const host = new McpToolHost({ needsConfirmation: () => true, requestConfirmation })
    host.registerModule(
      cloudModule(
        {
          workspaceActivation: () => ({ workspacePath: active, generation: 1 }),
          assertWorkspaceOrigin,
        } as unknown as TrustedRendererGuard,
        () => service,
        () => true,
        (root) => open && root === rootPath,
      ),
    )
    try {
      const port = await host.start()
      const context = {
        conversationId: 'backend-' + 'a'.repeat(64),
        agentRunId: 'run',
        agentBackend,
        permissionMode: 'full' as const,
        trustedWorkspace: { kind: 'local' as const, rootPath, workspaceKey: rootPath },
      }
      const token = host.createToolSession(context)
      const call = async (t: string, name: string, args: Record<string, unknown>) => {
        const response = await loopback('http://127.0.0.1:' + port + '/mcp?session=' + t, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: args },
          }),
        })
        const { result } = (await response.json()) as {
          result: { content: { text: string }[]; isError?: boolean }
        }
        return result
      }
      const names = (t: string) => host.getToolSessionTools(t).map((tool) => tool.name)
      expect(names(token)).toEqual(['cloud_service', 'cloud_manage'])
      for (const permissionMode of ['auto', 'strict'] as const) {
        const limited = host.createToolSession({
          ...context,
          permissionMode,
          agentRunId: permissionMode,
        })
        expect(names(limited)).toEqual(['cloud_service'])
        const denied = await call(limited, 'cloud_manage', { action: 'accounts' })
        expect(denied.isError).toBe(true)
        expect(denied.content[0].text).toContain('完全访问')
      }
      const browser = host.createToolSession({
        ...context,
        forceVisibleBrowser: true,
        agentRunId: 'browser',
      })
      expect(names(browser)).toEqual([])
      expect(
        (await call(browser, 'cloud_manage', { action: 'accounts' })).content[0].text,
      ).toContain('绑定浏览器')
      active = '/another-project'
      expect((await call(token, 'cloud_manage', { action: 'accounts' })).content[0].text).toContain(
        account,
      )
      const resumed = host.createToolSession({
        ...context,
        browserAttachment: true,
        agentRunId: 'resumed',
      })
      expect(names(resumed)).toEqual(names(token))
      const discovery = await call(resumed, 'cloud_manage', { action: 'discover', account })
      expect(discovery.isError).toBeFalsy()
      const { resources } = JSON.parse(discovery.content[0].text)
      expect(resources.map((r: { kind: string }) => r.kind).sort()).toEqual([
        'D1',
        'Pages',
        'Worker',
      ])
      expect((await call(resumed, 'cloud_service', { action: 'list' })).content[0].text).toBe('[]')
      expect(workspace).toHaveBeenCalledTimes(3)
      expect(workspace).toHaveBeenCalledWith(expect.objectContaining({ root: rootPath }), {
        action: 'discover',
        account,
      })
      expect(assertWorkspaceOrigin).toHaveBeenCalledWith(rootPath)
      expect(requestConfirmation).not.toHaveBeenCalled()
      const id = old
      const missingDeploy = await call(resumed, 'cloud_manage', { action: 'deploy', id })
      expect(missingDeploy.isError).toBe(true)
      expect(missingDeploy.content[0].text).not.toContain('切回')
      expect((await call(resumed, 'cloud_service', { action: 'propose_deploy', id })).isError).toBe(
        true,
      )
      assertWorkspaceOrigin.mockRejectedValueOnce(Error('项目身份已变化'))
      expect((await call(token, 'cloud_manage', { action: 'accounts' })).content[0].text).toContain(
        '项目身份已变化',
      )
      open = false
      expect((await call(resumed, 'cloud_service', { action: 'list' })).content[0].text).toContain(
        '未打开',
      )
      expect((await call(token, 'cloud_manage', { action: 'accounts' })).isError).toBe(true)
      expect((await call(token, 'cloud_manage', { action: 'bind', target })).isError).toBe(true)
      expect(workspace).toHaveBeenCalledTimes(4)
    } finally {
      await host.stop()
    }
  },
)

it.each(['deploy', 'rollback'] as const)(
  'full local tools discover, bind, %s and verify with shared services',
  async (action) => {
    ok(await service.settings(setup))
    const root = paths.dir
    let active = root
    const guard = {
      workspaceActivation: () => ({ workspacePath: active, generation: 2 }),
    } as unknown as TrustedRendererGuard
    let open = true
    const mod = cloudModule(
      guard,
      () => service,
      () => true,
      (path) => open && path === root,
    )
    const ctx = {
      permissionMode: 'full' as const,
      agentBackend: 'codex' as const,
      confirmationGranted: true,
      conversationId: 'chat',
      agentRunId: 'run',
      trustedWorkspace: {
        kind: 'local' as const,
        rootPath: root,
        workspaceKey: root,
        fullLocalAccess: true as const,
      },
    }
    const call = (params: Record<string, unknown>) => mod.execute('cloud_manage', params, ctx)
    await expect(
      mod.execute('cloud_manage', { action: 'accounts' }, { ...ctx, permissionMode: 'strict' }),
    ).rejects.toThrow('完全访问')
    await expect(call({ action: 'accounts', permissionMode: 'full' })).rejects.toThrow()
    active = other.root
    expect(await mod.execute('cloud_service', { action: 'list' }, ctx)).toEqual([])
    expect(await call({ action: 'accounts' })).toMatchObject([{ account, alias: 'Demo' }])
    const found = await call({ action: 'discover', account })
    expect(found).toMatchObject({
      resources: expect.arrayContaining([
        expect.objectContaining({ key: target.key }),
        expect.objectContaining({ kind: 'Pages' }),
        expect.objectContaining({ kind: 'D1' }),
      ]),
    })
    expect(JSON.stringify(found)).not.toMatch(/demoToken|gitToken/)
    const readOnly = (await call({ action: 'bind', target })) as { id: string }
    expect(await mod.execute('cloud_service', { action: 'list' }, ctx)).toMatchObject([
      { id: readOnly.id },
    ])
    const query = (action: string) => mod.execute('cloud_service', { action, id: readOnly.id }, ctx)
    expect(await query('logs')).toMatchObject({ logs: [] })
    expect(await query('usage')).toMatchObject({ series: [] })
    expect(await query('versions')).toEqual(expect.any(Array))
    expect(await query('status')).toMatchObject({ environment: 'staging' })
    expect(await call({ action: 'unbind', id: readOnly.id })).toEqual({ unbound: readOnly.id })
    const { id } = (await call({ action: 'bind', target, enableDeployment: true })) as {
      id: string
    }
    history = [full(historic)]
    const params = { action, id, ...(action === 'rollback' ? { version: historic } : {}) }
    const result = await call(params)
    expect(result).toMatchObject({ operation: { phase: 'queued', run: 72 } })
    expect(JSON.stringify(result)).not.toMatch(/ticket|demoToken|gitToken/)
    await expect(call(params)).rejects.toThrow()
    expect(posts).toBe(1)
    version = action === 'rollback' ? historic : fresh
    expect(await mod.execute('cloud_service', { action: 'status', id }, ctx)).toMatchObject({
      history: [{ phase: 'verified', version }],
    })
    open = false
    await expect(call({ action: 'unbind', id })).rejects.toThrow('未打开')
    expect(ok(await service.workspace(other, { action: 'list' })).items).toEqual([])
  },
)

it('dispatches production once under full access and notifies only the owning workspace', async () => {
  file = file.replace('staging', 'production')
  path = '.github/workflows/' + file
  workflow = workflow.replaceAll('staging', 'production')
  const rootPath = paths.dir
  const changes = vi.fn()
  const off = service.onDidChange(changes)
  ok(await service.settings(setup))
  const mod = cloudModule(
    {
      workspaceActivation: () => ({ workspacePath: rootPath, generation: 1 }),
    } as unknown as TrustedRendererGuard,
    () => service,
    () => true,
  )
  const ctx = {
    agentBackend: 'codex' as const,
    agentRunId: 'production-run',
    conversationId: 'backend-' + 'a'.repeat(64),
    permissionMode: 'full' as const,
    confirmationGranted: true,
    trustedWorkspace: {
      kind: 'local' as const,
      rootPath,
      workspaceKey: rootPath,
      fullLocalAccess: true as const,
    },
  }
  const { id } = (await mod.execute(
    'cloud_manage',
    { action: 'bind', target: { ...target, environment: 'production' }, enableDeployment: true },
    ctx,
  )) as { id: string }
  expect(posts).toBe(0)
  expect((await service.workspace(other, { action: 'status', id })).ok).toBe(false)
  expect(await mod.execute('cloud_manage', { action: 'deploy', id }, ctx)).toMatchObject({
    operation: { phase: 'queued', run: 72 },
  })
  expect(posts).toBe(1)
  expect(changes.mock.calls.length).toBeGreaterThan(0)
  expect(changes.mock.calls.every((args) => args.length === 1 && args[0] === rootPath)).toBe(true)
  off()
})
