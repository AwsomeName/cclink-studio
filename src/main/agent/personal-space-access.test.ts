import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { issuePersonalSpaceAccess, retainMachineAccess } from './personal-space-access'

let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'studio-machine-access-')))
  await Promise.all(['personal', 'project', 'data'].map((name) => mkdir(join(root, name))))
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

const issue = (overrides: Partial<Parameters<typeof issuePersonalSpaceAccess>[0]> = {}) =>
  issuePersonalSpaceAccess({
    conversationId: 'chat-1',
    workspace: { kind: 'local', path: join(root, 'personal') },
    enabled: () => true,
    personalPath: () => join(root, 'personal'),
    protectedRoots: [join(root, 'data')],
    ...overrides,
  })

it('only retains automatic project access for a main-verified interactive takeover', async () => {
  const conversationId = 'bot-worker-unknown'
  const workspace = { kind: 'local' as const, path: join(root, 'project') }
  const params = { conversationId, workspace, automaticProjects: () => true }
  expect(await issue(params)).toBeUndefined()
  const grant = await issue({ ...params, verifiedWorker: true })
  expect(grant?.automaticProject).toBe(true)
  const context = {
    machineAccess: grant,
    workspaceRef: workspace,
    interactiveLocalMessage: true as const,
  }
  expect(retainMachineAccess(conversationId, context)).toBeUndefined()
  expect(retainMachineAccess(conversationId, context, true)).toBe(grant)
  expect(
    retainMachineAccess(conversationId, { ...context, interactiveLocalMessage: undefined }, true),
  ).toBeUndefined()
})
it('grants a plain conversation in My Space, also through a link to the same folder', async () => {
  const grant = { protectedRoots: [join(root, 'data')] }
  await expect(issue()).resolves.toEqual(grant)
  await symlink(join(root, 'personal'), join(root, 'alias'))
  await expect(issue({ personalPath: () => join(root, 'alias') })).resolves.toEqual(grant)
})

it.each([
  ['switch off', { enabled: () => false }],
  ['Bot chat', { conversationId: 'owner-desk-bot' }],
  ['article publishing', { conversationId: 'article-publishing-1' }],
  ['image research', { conversationId: 'image-research-1' }],
  ['no binding', { personalPath: () => null }],
  ['missing folder', { personalPath: () => '/nonexistent/my-space' }],
  [
    'unreadable binding',
    {
      personalPath: () => {
        throw new Error('state unavailable')
      },
    },
  ],
  ['global chat', { workspace: { kind: 'global' as const } }],
])('refuses %s', async (_name, overrides) => {
  await expect(issue(overrides)).resolves.toBeUndefined()
})

it('refuses another project', async () => {
  await expect(
    issue({ workspace: { kind: 'local', path: join(root, 'project') } }),
  ).resolves.toBeUndefined()
})

it('drops the grant from every restricted run', () => {
  const machineAccess = { protectedRoots: ['/data'] }
  expect(retainMachineAccess('chat-1', { machineAccess })).toBe(machineAccess)
  expect(retainMachineAccess('owner-desk-bot', { machineAccess })).toBeUndefined()
  for (const restriction of [
    { ownerExecutionId: 'run' },
    { articlePublishingPolicy: {} },
    { imageResearchPolicy: {} },
    { allowedTools: [] },
    { disableBuiltinTools: true },
  ])
    expect(
      retainMachineAccess('chat-1', { machineAccess, ...restriction } as never),
    ).toBeUndefined()
})

it('requires explicit automatic scope, keeps My Space independent and drops non-interactive grants', async () => {
  const workspace = { kind: 'local' as const, path: join(root, 'project') }
  const conversationId = 'agent-123-abc'
  const input = { workspace, conversationId, enabled: () => false }
  expect(await issue(input)).toBeUndefined()
  const automaticProjects = () => true
  expect(await issue({ conversationId, enabled: () => false, automaticProjects })).toBeUndefined()
  expect(
    await issue({ ...input, automaticProjects, conversationId: 'owner-desk-a' }),
  ).toBeUndefined()
  const machineAccess = await issue({ ...input, automaticProjects })
  expect(machineAccess).toEqual({ protectedRoots: [join(root, 'data')], automaticProject: true })
  const ctx = { machineAccess, workspaceRef: workspace, interactiveLocalMessage: true as const }
  expect(retainMachineAccess(conversationId, ctx)).toBe(machineAccess)
  for (const restrictions of [
    { interactiveLocalMessage: undefined },
    { automaticRuntime: true },
    { allowedTools: [] },
    { workspaceRef: { kind: 'global' as const } },
    { disableBuiltinTools: true },
    { ownerExecutionId: 'worker' },
  ]) {
    expect(retainMachineAccess(conversationId, { ...ctx, ...restrictions })).toBeUndefined()
  }
  expect(retainMachineAccess('internal-ai-review-123', ctx)).toBeUndefined()
})
