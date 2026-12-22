import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { CloudService } from './service'
import { CredentialService } from '../credentials/credential-service'
import {
  cloudWorkspaceInput,
  type CloudDraft,
  type CloudResult,
  type CloudSettingsInput,
} from '../../shared/ipc/cloud-services'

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
const file = 'cclink-staging-demo-api.yml'
const path = '.github/workflows/' + file
const old = '12345678-1234-4321-8123-123456789abc'
const fresh = '12345678-1234-4321-8123-123456789abd'
let creds: CredentialService, service: CloudService, workflow: string
let sha: string,
  version: string,
  operation: string,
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
  paths.dir = await mkdtemp(join(tmpdir(), 'cloud-test-'))
  workflow = await readFile('docs/features/cloudflare-worker.yml.example', 'utf8')
  creds = new CredentialService()
  await creds.load()
  await creds.setCredential({ id: 'git:github', kind: 'token', fields: { token: 'gitToken' } })
  service = create()
  sha = 'b'.repeat(40)
  version = old
  operation = ''
  health = 'success'
  posts = 0
  lose = false
  percentage = 100
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get('Authorization')
    if (init.redirect !== 'error') throw Error('redirect')
    if (url.startsWith('https://api.cloudflare.com/client/v4/accounts/' + account + '/')) {
      if (auth !== 'Bearer demoToken') return new Response('invalidToken', { status: 403 })
      const cf = (result: unknown) => Response.json({ success: true, result })
      if (url.endsWith('/workers/scripts')) return cf([{ id: 'demo-api' }])
      if (url.includes('/pages/projects?')) return cf([{ id: 'demo-site', name: 'website' }])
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
      operation = body.inputs.operation
      if (lose) throw Error('connection lost')
      return Response.json({ workflow_run_id: 72 })
    }
    if (url.endsWith('/actions/runs/72')) return Response.json(run)
    if (url.includes(file + '/runs?')) return Response.json({ workflow_runs: [run] })
    if (url.endsWith('/actions/runs/72/jobs?per_page=100'))
      return Response.json({ jobs: [{ steps: [{ name: 'CCLink health', conclusion: health }] }] })
    throw Error('unexpected request')
  })
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(paths.dir, { recursive: true, force: true })
})
async function bind() {
  ok(await service.settings(setup))
  const pipeline = ok(await service.workspace(scope, { action: 'pipeline', target })).pipeline!
  const { items } = ok(
    await service.workspace(scope, { action: 'bind', target: { ...target, pipeline } }),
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
  expect(failed.ok).toBe(false)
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
