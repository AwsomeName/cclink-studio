import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
  readFile,
  writeFile,
  symlink,
  readdir,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { ManagedSite } from './managed-site'
import { FrontendRuntime } from './frontend-runtime'
import { frontendSchema } from '../../shared/ipc/personal-app-contract'
import { AppChoice } from './personal-project'
import { manageProject, projectRemote, reviewChoice, projectOrigin } from './project-app'
import {
  bindSpaceSource,
  assertAgentTarget,
  registerProjectSource,
  sourceDenyRules,
} from '../agent-core/tools/space-source-protection'
import type { CustomHost } from './custom-project'
vi.mock('electron', () => ({ app: { getPath: () => dir } }))
vi.mock('./personal-view', () => ({ compile: async () => ({ output: {} }) }))
let dir: string, root: string, spaces: WorkspaceStateService, release: () => void
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'app-project-')))
  root = join(dir, 'ordinary')
  await mkdir(root)
  const metadata = join(dir, 'choices')
  release = bindSpaceSource(() => join(dir, '个人'), { metadata, parent: join(dir, '自定义空间') })
  spaces = {
    customChoices: new AppChoice(metadata),
    listLocalWorkspaces: () => [{ workspacePath: root, projectId: 'id' }],
    getFixedSpaces: () => ({}),
    verifyLocalIdentity: vi.fn(),
    getActiveLocalWorkspace: () => ({ workspacePath: root, generation: 2 }),
  } as unknown as WorkspaceStateService
})
afterEach(async () => {
  release()
  await rm(dir, { force: true, recursive: true })
})
it('does not write or inspect Git for ordinary opens and refuses conflicting and linked source trees', async () => {
  expect(await manageProject(spaces, root, 'projectDetect')).toEqual({})
  expect(await readdir(root)).toEqual([])
  const app = join(root, '应用')
  await mkdir(app)
  await writeFile(join(app, 'keep'), 'original')
  await expect(manageProject(spaces, root, 'projectSeed')).rejects.toThrow('已有内容')
  await assertAgentTarget(join(app, 'keep'))
  await symlink(join(app, 'keep'), join(app, 'App.tsx'))
  await expect(manageProject(spaces, root, 'projectDetect')).rejects.toThrow('链接')
  expect(await readFile(join(app, 'keep'), 'utf8')).toBe('original')
})
it('does not trust an application marker, a skipped version or another project identity', async () => {
  await manageProject(spaces, root, 'projectInit')
  const app = join(root, '应用')
  await mkdir(app)
  const page = join(app, 'App.tsx')
  await writeFile(page, 'version 1')
  await manageProject(spaces, root, 'projectDismiss')
  expect(await manageProject(spaces, root, 'projectDetect')).toMatchObject({ dismissed: true })
  await writeFile(page, 'version 2')
  expect(await manageProject(spaces, root, 'projectDetect')).toMatchObject({ dismissed: false })
  expect(await reviewChoice(spaces, root)).toMatchObject({ enabled: false, approved: '' })
  await assertAgentTarget(page)
  expect(await spaces.customChoices.read(root)).toBe('')
  await spaces.customChoices.set(
    root,
    JSON.stringify({ project: true, id: 'another', enabled: false }),
  )
  await expect(reviewChoice(spaces, root)).rejects.toThrow('身份')
})
it.skipIf(process.platform !== 'darwin')(
  'never writes a template before old process policies are replaced',
  async () => {
    await manageProject(spaces, root, 'projectInit')
    sourceDenyRules()
    await expect(manageProject(spaces, root, 'projectSeed')).rejects.toThrow('完全退出')
    expect(await readdir(root)).toEqual(['.git'])
  },
)
it('leaves the project untouched when the template data directory conflicts', async () => {
  await manageProject(spaces, root, 'projectInit')
  const data = join(root, '资料')
  await writeFile(data, 'original')
  await expect(manageProject(spaces, root, 'projectSeed')).rejects.toThrow('资料目录')
  expect(await readFile(data, 'utf8')).toBe('original')
  await rm(data)
  await symlink(dir, data)
  await expect(manageProject(spaces, root, 'projectSeed')).rejects.toThrow('资料目录')
  expect(await readdir(root)).not.toContain('应用')
  await assertAgentTarget(join(root, '应用', 'App.tsx'))
})
it('refuses Git metadata redirected outside the project', async () => {
  await writeFile(join(root, '.git'), 'gitdir: ../external.git\n')
  await expect(manageProject(spaces, root, 'projectInit')).rejects.toThrow('独立的 .git')
  await expect(projectOrigin(root)).rejects.toThrow('独立的 .git')
})
it.skipIf(process.platform !== 'darwin')(
  'does not allow nested projects to claim protected sources',
  async () => {
    const outer = root
    const nested = join(root, '应用', 'nested')
    await mkdir(nested, { recursive: true })
    expect(registerProjectSource(outer)).toBe(true)
    expect(registerProjectSource(outer)).toBe(true)
    for (root of [
      nested,
      join(dir, '个人', '应用'),
      join(dir, '自定义空间', 'legacy', '应用'),
      join(dir, 'choices'),
    ]) {
      await mkdir(root, { recursive: true })
      await expect(manageProject(spaces, root, 'projectInit')).rejects.toThrow('重叠')
      expect(() => registerProjectSource(root)).toThrow()
      expect(await readdir(root)).not.toContain('.git')
    }
    root = join(dir, 'unrelated', '应用')
    await mkdir(root, { recursive: true })
    expect(await manageProject(spaces, root, 'projectInit')).toMatchObject({ git: true })
  },
)
it('refuses a fixed space and redacts embedded credentials', async () => {
  git('init', '--initial-branch=main')
  git('remote', 'add', 'origin', 'https://invalid:fixture@host.invalid/example')
  await expect(projectOrigin(root)).rejects.toThrow(
    /^请为 origin 使用不含凭据的 HTTPS 或 SSH 地址$/,
  )
  vi.spyOn(spaces, 'getFixedSpaces').mockReturnValue({
    personal: { workspacePath: root },
  } as ReturnType<typeof spaces.getFixedSpaces>)
  await expect(manageProject(spaces, root, 'projectInfo')).rejects.toThrow('普通本地项目')
})
it('binds an empty private repository once and keeps commits and push under user control', async () => {
  const origin = 'https://github.com/alice/team.git'
  const create = vi.fn(async () => ({ success: true, cloneUrl: origin }))
  const verify = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ fullName: 'alice/team' })
  const host = {
    gitBackupService: {
      getAccountStatus: async () => ({ tokenConfigured: true, username: 'alice' }),
      createPrivateRepository: create,
      assertPrivateRepository: verify,
    },
  } as unknown as CustomHost
  const input = {
    action: 'projectRemote',
    workspacePath: root,
    instance: crypto.randomUUID(),
    source: { kind: 'remote', account: 'alice', repo: 'team' },
  } as const
  await manageProject(spaces, root, 'projectInit')
  await expect(projectRemote(spaces, host, input)).rejects.toThrow('绑定未完成')
  expect(await projectRemote(spaces, host, input)).toEqual({ origin })
  expect(create).toHaveBeenCalledExactlyOnceWith('team', true, 'alice')
  expect(git('config', 'remote.origin.url')).toBe(origin)
  expect(git('for-each-ref', 'refs/heads')).toBe('')
})

it('only binds an existing verified empty private origin and never creates or uploads', async () => {
  const assertEmptyPrivateOrigin = vi
    .fn()
    .mockRejectedValueOnce(new Error('remote has data'))
    .mockResolvedValue(undefined)
  const createPrivateRepository = vi.fn()
  const host = {
    gitBackupService: {
      getAccountStatus: async () => ({ tokenConfigured: true, username: 'alice' }),
      assertEmptyPrivateOrigin,
      createPrivateRepository,
      assertPrivateRepository: async () => ({ fullName: 'alice/team' }),
    },
  } as unknown as CustomHost
  const input = {
    action: 'projectRemote',
    workspacePath: root,
    instance: crypto.randomUUID(),
    existing: true,
    source: { kind: 'remote', account: 'alice', repo: 'team' },
  } as const
  await manageProject(spaces, root, 'projectInit')
  await expect(projectRemote(spaces, host, input)).rejects.toThrow('关联失败')
  expect(git('remote')).toBe('')
  await projectRemote(spaces, host, input)
  expect(git('remote', 'get-url', 'origin')).toBe('https://github.com/alice/team.git')
  expect(git('config', 'branch.main.merge')).toBe('refs/heads/main')
  expect(git('for-each-ref', 'refs/heads')).toBe('')
  await expect(projectRemote(spaces, host, input)).rejects.toThrow('已有远端')
  expect(createPrivateRepository).not.toHaveBeenCalled()
})

it.skipIf(process.platform !== 'darwin')(
  'isolates frontend files, permissions, defaults and stale views',
  async () => {
    const close = vi.fn()
    const agent = vi.fn()
    const runtime = new FrontendRuntime(
      { isDestroyed: () => false } as never,
      spaces,
      {
        withAccess: (_: unknown, run: () => unknown) => run(),
        saveTextDocument: async ({ filePath, content }: { filePath: string; content: string }) => {
          await writeFile(filePath, content)
          return { status: 'saved' }
        },
      } as never,
      {
        agentBridge: { requestInternalText: agent },
        editorModule: { querySessionState: async () => ({}) },
      } as unknown as CustomHost,
      () => ({ create: async () => ({ close }) }) as never,
    )
    const project = { workspacePath: root, instance: crypto.randomUUID() }
    const add = { ...project, action: 'add', name: '看板', pin: true } as const
    expect((await runtime.handle(add)).error).toContain('Git')
    await manageProject(spaces, root, 'projectInit')
    const a = (await runtime.handle(add)).created!
    const b = (await runtime.handle({ ...add, name: '清单', pin: false })).created!
    expect(a.id).not.toEqual(b.id)
    const folder = join(root, '应用', '前端')
    const file = (id: string) => join(folder, id, 'App.tsx')
    await expect(assertAgentTarget(file(a.id))).rejects.toThrow('普通 Agent')
    await expect(assertAgentTarget(file(b.id))).rejects.toThrow('普通 Agent')
    const original = await readFile(file(b.id), 'utf8')
    await symlink(join(folder, a.id), join(folder, crypto.randomUUID()))
    const catalog = await runtime.handle({ ...project, action: 'list' })
    expect(catalog).toMatchObject({ pinned: a.id, invalid: 1 })
    expect(catalog.frontends).toHaveLength(2)
    const target = { ...project, instance: crypto.randomUUID(), frontendId: a.id }
    const edit = { ...target, action: 'customize', request: '修改标题' } as const
    expect(frontendSchema.safeParse({ ...edit, frontendId: '../other' }).success).toBe(false)
    expect((await runtime.handle({ ...target, action: 'preview' })).digest).toBeTruthy()
    expect((await runtime.handle(edit)).error).toContain('专用 Agent')
    await runtime.handle({ ...target, action: 'editor' })
    expect((await runtime.handle({ ...edit, frontendId: b.id })).error).toBeTruthy()
    expect(agent).not.toHaveBeenCalled()
    const patch = (file: string) =>
      JSON.stringify({ reply: '标题', edits: [{ file, before: '看板', after: '进度' }] })
    agent
      .mockResolvedValueOnce(patch('../' + b.id + '/App.tsx'))
      .mockResolvedValueOnce(patch('App.tsx'))
    expect((await runtime.handle(edit)).error).toBeTruthy()
    expect((await runtime.handle(edit)).edit?.paths).toEqual(['App.tsx'])
    expect(await readFile(file(a.id), 'utf8')).toContain('进度')
    expect(await readFile(file(b.id), 'utf8')).toBe(original)
    await manageProject(spaces, root, 'projectSeed')
    expect(await readFile(file(b.id), 'utf8')).toBe(original)
    Object.assign(spaces, {
      getActiveLocalWorkspace: () => ({ workspacePath: dir, generation: 3 }),
    })
    expect((await runtime.handle({ ...project, action: 'list' })).frontends).toBeUndefined()
    expect((await runtime.handle(edit)).error).toBeTruthy()
    expect(close).toHaveBeenCalledTimes(1)
  },
  30000,
)

it('starts a verified service without issuing a browser location and reuses it on explicit open', async () => {
  const runtime = new FrontendRuntime(
    { isDestroyed: () => false } as never,
    spaces,
    {} as never,
    {} as CustomHost,
    () => {
      throw Error('unexpected view')
    },
  )
  const revision = 'a'.repeat(64)
  const request = { workspacePath: root, instance: crypto.randomUUID(), generation: 2, revision }
  const input = { ...request, action: 'startServiceOnly' } as const
  const start = vi.spyOn(ManagedSite.prototype, 'start').mockResolvedValue(undefined)
  const check = vi.spyOn(ManagedSite.prototype, 'check').mockResolvedValue(undefined)
  const ready = vi.spyOn(ManagedSite.prototype, 'ready', 'get').mockReturnValue(true)
  const connect = vi.spyOn(ManagedSite.prototype, 'connect').mockReturnValue('fixture')
  Object.assign(runtime, {
    site: async () => ({
      revision,
      id: 'id',
      root,
      home: dir,
      cached: true,
      signed: {
        declaration: { release: 'managed-local-v1.0.0', name: 'demo', publisher: 'example/demo' },
        bytes: 42,
      },
    }),
  })
  try {
    expect(frontendSchema.safeParse(input).success).toBe(true)
    expect(frontendSchema.safeParse({ ...input, revision: undefined }).success).toBe(false)
    expect((await runtime.handle({ ...input, generation: 1 })).error).toBeTruthy()
    expect((await runtime.handle({ ...input, revision: 'b'.repeat(64) })).error).toBeTruthy()
    expect(start).not.toHaveBeenCalled()
    expect(
      (await runtime.handle({ ...request, action: 'startSite', onlyRunning: true })).error,
    ).toContain('已停止')
    expect(start).not.toHaveBeenCalled()
    expect(await runtime.handle(input)).toEqual({})
    expect(check).toHaveBeenCalledTimes(1)
    expect(connect).not.toHaveBeenCalled()
    expect(await runtime.handle({ ...request, action: 'startSite' })).toEqual({
      location: 'fixture',
    })
    expect(start).toHaveBeenCalledTimes(1)
    expect(connect).toHaveBeenCalledTimes(1)
    const catalog = await runtime.handle({
      workspacePath: root,
      instance: crypto.randomUUID(),
      action: 'list',
    })
    expect(catalog.managed?.events).toEqual([
      { at: expect.any(Number), message: '启动完成，已核验服务就绪' },
    ])
    expect(connect).toHaveBeenCalledTimes(1)
  } finally {
    for (const spy of [start, check, ready, connect]) spy.mockRestore()
  }
})

it('does not treat legacy registration, damaged metadata or another identity as enablement', async () => {
  const runtime = new FrontendRuntime(
    { isDestroyed: () => false } as never,
    spaces,
    {} as never,
    {} as CustomHost,
    () => {
      throw Error('unexpected view')
    },
  )
  await mkdir(join(root, '应用'))
  await writeFile(join(root, '应用', 'App.tsx'), 'test')
  const list = () =>
    runtime.handle({ workspacePath: root, instance: crypto.randomUUID(), action: 'list' })
  for (const saved of ['{', '{"id":"id","enabled":false}', '{"id":"other","enabled":true}']) {
    await spaces.customChoices.set(root, saved)
    expect(await list()).toMatchObject({
      legacy: true,
      legacyEnabled: false,
      checklistDeclared: false,
    })
  }
  await spaces.customChoices.set(root, '{"id":"id","enabled":true}')
  await writeFile(join(root, 'studio.space.json'), '{}')
  expect(await list()).toMatchObject({ legacy: true, legacyEnabled: true, checklistDeclared: true })
})
it('detaches a retained site on global activation and stops it only on project removal', () => {
  const runtime = new FrontendRuntime(
    { isDestroyed: () => false } as never,
    spaces,
    {} as never,
    {} as CustomHost,
    () => {
      throw Error('unexpected')
    },
  )
  const server = { ready: true, stop: vi.fn(), detach: vi.fn() }
  Object.assign(runtime, { sites: new Map([[root, { keepAlive: true, server }]]) })
  runtime.leave(root)
  expect(server.detach).toHaveBeenCalledOnce()
  expect(server.stop).not.toHaveBeenCalled()
  runtime.projectClosed(root)
  expect(server.stop).toHaveBeenCalledOnce()
})
