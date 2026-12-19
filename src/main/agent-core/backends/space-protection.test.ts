import { mkdtemp, realpath, writeFile, readFile, rm, mkdir, symlink, link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  bindSpaceSource,
  protectsProject,
  registerProjectSource,
  sourceDenyRules,
  assertAgentTarget,
  customReadRoots,
  spaceDenial,
} from '../tools/space-source-protection'
import { AgentToolAuthorizationBroker } from '../tools/agent-tool-authorization-broker'
import { FileService } from '../../fs/file-service'
import { runOwnerArgv } from './owner-shell-command'
import { codexPatchAllowed } from './local-codex-backend'
import { CodexAppServer } from './codex-app-server'
import { assertCodexPermissionBoundary } from './codex-runtime-policy'

let root: string, space: string, source: string, file: string, release: () => void
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'studio-space-guard-')))
  space = join(root, 'space')
  source = join(space, '应用')
  file = join(source, 'App.tsx')
  await mkdir(source, { recursive: true })
  await writeFile(file, 'original')
  await symlink(source, join(root, 'link'))
  // The active workspace changes during the profile tests. The personal root stays fixed.
  const personal = space
  release = bindSpaceSource(() => personal, {
    parent: join(root, '自定义空间'),
    metadata: join(root, 'choices'),
  })
})
afterEach(async () => {
  release()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})
it('denies ordinary and full access writes, moves, patches and symlink aliases, including from another workspace', async () => {
  await link(file, join(root, 'alias.tsx'))
  await expect(assertAgentTarget(join(root, 'alias.tsx'))).rejects.toThrow(spaceDenial)
  await writeFile(join(root, 'doc.md'), 'body')
  await link(join(root, 'doc.md'), join(root, 'doc-copy.md'))
  await assertAgentTarget(join(root, 'doc-copy.md'))
  const files = new FileService({ getActiveWorkspace: () => space })
  const broker = new AgentToolAuthorizationBroker({
    getMode: () => 'full',
    needsConfirmation: () => false,
    requestConfirmation: async () => true,
  })
  const trustedWorkspace = {
    kind: 'local' as const,
    rootPath: root,
    workspaceKey: root,
    machineAccess: { protectedRoots: [] },
  }
  const context = { conversationId: 'normal', trustedWorkspace }
  for (const [toolName, params] of [
    ['editor_write', { filePath: 'space/应用/App.tsx' }],
    ['Write', { file_path: file }],
    ['editor_move', { moves: [{ sourcePath: 'space', targetPath: 'new' }] }],
    ['Codex 文件修改', { changes: [{ path: file }] }],
    ['editor_save', { filePath: join(root, 'link', 'App.tsx') }],
  ] as const) {
    const res = await broker.authorizeClassifiedTool({
      toolName,
      params,
      riskLevel: 'write',
      context,
    })
    expect(res).toMatchObject({ behavior: 'deny', reason: spaceDenial })
  }
  for (const key of ['move_path', 'movePath']) {
    const change = { path: 'other.ts', kind: { type: 'update', [key]: 'link/New.tsx' } }
    expect(await codexPatchAllowed([change], root)).toBe(false)
  }
  await expect(assertAgentTarget(join(root, 'link', 'New.tsx'))).rejects.toThrow(spaceDenial)
  await expect(
    files.withAccess({ trustedWorkspace }, () =>
      files.saveTextDocument({ filePath: file, content: 'bad' }),
    ),
  ).rejects.toThrow(spaceDenial)
  await files.withAccess({ trustedWorkspace }, () =>
    files.saveTextDocument({ filePath: join(space, 'other.ts'), content: 'good' }),
  )
  expect(await readFile(file, 'utf8')).toBe('original')
  expect(await readFile(join(space, 'other.ts'), 'utf8')).toBe('good')
})
it.skipIf(process.platform !== 'darwin' || !process.env.STUDIO_SPACE_NATIVE)(
  'guards full access children with the real OS sandbox',
  async () => {
    const other = join(root, '自定义空间', '研究组')
    const alreadyRunning = runOwnerArgv(
      [
        '/bin/sh',
        '-c',
        'echo ready > ready; while [ ! -f go ]; do sleep 0.03; done; echo no > 自定义空间/研究组/应用/App.tsx',
      ],
      root,
      4000,
    )
    await vi.waitFor(async () =>
      expect(await readFile(join(root, 'ready'), 'utf8')).toContain('ready'),
    )
    await mkdir(join(other, '应用'), { recursive: true })
    const otherFile = join(other, '应用', 'App.tsx')
    await writeFile(otherFile, 'untouched')
    await writeFile(join(root, 'go'), '1')
    expect((await alreadyRunning).exitCode).not.toBe(0)
    expect(await readFile(otherFile, 'utf8')).toBe('untouched')
    await expect(assertAgentTarget(otherFile)).rejects.toThrow(spaceDenial)
    await expect(assertAgentTarget(other, true)).rejects.toThrow(spaceDenial)
    const now = await runOwnerArgv(
      ['/bin/sh', '-c', 'echo ok > doc.md; echo no > 应用/App.tsx; mv 应用 old'],
      other,
    )
    expect(now.exitCode).not.toBe(0)
    expect(await readFile(otherFile, 'utf8')).toBe('untouched')
    expect(await readFile(join(other, 'doc.md'), 'utf8')).toContain('ok')
    const result = await runOwnerArgv(
      [
        '/bin/sh',
        '-c',
        'echo ok > other.ts; echo bad > 应用/App.tsx; /bin/sh -c "echo bad > ../link/App.tsx"; ln 应用/App.tsx alias && echo bad > alias; mv 应用 renamed',
      ],
      space,
    )
    expect(result.exitCode).not.toBe(0)
    expect(await readFile(file, 'utf8')).toBe('original')
    expect(await readFile(join(space, 'other.ts'), 'utf8')).toContain('ok')
  },
)
it.skipIf(!process.env.STUDIO_SPACE_NATIVE).each(['personal', 'custom', 'project'])(
  'checks the real Codex named profile without a model request in %s space',
  async (kind) => {
    const personalSource = source
    if (kind !== 'personal') {
      space = join(root, kind === 'project' ? 'ordinary' : '自定义空间', '研究组')
      source = join(space, '应用')
      file = join(source, 'App.tsx')
      await mkdir(source, { recursive: true })
      await writeFile(file, 'original')
      if (kind === 'project') expect(registerProjectSource(space)).toBe(true)
    }
    const limits = Object.fromEntries(
      [personalSource, ...customReadRoots(space)].map((p) => [p, 'read' as const]),
    )
    const home = join(root, 'home')
    await mkdir(home)
    vi.stubEnv('CODEX_HOME', home)
    const server = new CodexAppServer(
      () => {},
      () => {},
    )
    const id = 'studio-source-test'
    try {
      await server.start(space, {
        id: 'command-test',
        filesystem: { ':root': 'read', [space]: 'write', ...limits },
      })
      const result = await server.request('thread/start', {
        cwd: space,
        runtimeWorkspaceRoots: [space],
        permissions: id,
        modelProvider: 'openai',
        approvalPolicy: 'untrusted',
        approvalsReviewer: 'user',
        config: {
          ['permissions.' + id]: {
            filesystem: {
              ':root': 'read',
              ':workspace_roots': {
                '.': 'write',
                '.git': 'read',
                '.agents': 'read',
                '.aws': 'read',
                '.codex': 'read',
              },
              ...limits,
            },
            network: { enabled: false },
          },
          'sandbox_workspace_write.writable_roots': [],
          'sandbox_workspace_write.network_access': false,
          'sandbox_workspace_write.exclude_tmpdir_env_var': true,
          'sandbox_workspace_write.exclude_slash_tmp': true,
        },
      })
      expect(result.activePermissionProfile).toMatchObject({ id })
      assertCodexPermissionBoundary(result, 'workspaceWrite')
      const command = await server.request('command/exec', {
        cwd: space,
        command: ['/bin/sh', '-c', 'echo ok > other.ts; echo bad > 应用/App.tsx'],
        permissionProfile: 'command-test',
      })
      expect(command.exitCode).not.toBe(0)
      expect(await readFile(file, 'utf8')).toBe('original')
      expect(await readFile(join(space, 'other.ts'), 'utf8')).toContain('ok')
    } finally {
      await server.stop()
    }
  },
  35000,
)

it.skipIf(process.platform !== 'darwin')(
  'project app protection covers other workspaces, aliases and persisted choices without restricting unrelated folders',
  async () => {
    const project = join(root, 'projects', 'new')
    const app = join(project, '应用')
    const other = join(root, 'ordinary', '应用')
    await mkdir(app, { recursive: true })
    await mkdir(other, { recursive: true })
    const page = join(app, 'App.tsx')
    await writeFile(page, 'original')
    await assertAgentTarget(page)
    expect(registerProjectSource(project)).toBe(true)
    expect(customReadRoots(root)).toContain(app)
    await assertAgentTarget(join(other, 'App.tsx'))
    await assertAgentTarget(join(project, 'docs.md'))
    await symlink(app, join(root, 'app-alias'))
    await link(page, join(root, 'hard'))
    for (const p of [
      app,
      page,
      join(root, 'app-alias', 'new.tsx'),
      join(root, 'hard'),
      project,
      join(root, 'projects'),
    ]) {
      await expect(assertAgentTarget(p, true)).rejects.toThrow(spaceDenial)
    }
    release()
    release = bindSpaceSource(() => space, {
      parent: join(root, '自定义空间'),
      metadata: join(root, 'choices'),
    })
    expect(protectsProject(project)).toBe(true)
    expect(sourceDenyRules().join(' ')).toContain(app)
    await expect(assertAgentTarget(page)).rejects.toThrow(spaceDenial)
  },
)
it.skipIf(process.platform !== 'darwin')(
  'project app enrollment defers when an old command profile cannot be retrofitted',
  async () => {
    const project = join(root, 'another')
    await mkdir(project)
    sourceDenyRules()
    expect(registerProjectSource(project)).toBe(false)
    expect(registerProjectSource(project)).toBe(false)
    expect(protectsProject(project)).toBe(false)
    await expect(assertAgentTarget(join(project, '应用', 'App.tsx'))).rejects.toThrow(spaceDenial)
  },
)
it.skipIf(process.platform !== 'darwin' || !process.env.STUDIO_SPACE_NATIVE)(
  'project app native child cannot change sources or move parents but can edit other project files',
  async () => {
    const project = join(root, '普通工作区')
    const app = join(project, '应用')
    await mkdir(app, { recursive: true })
    await writeFile(join(app, 'App.tsx'), 'original')
    await symlink(app, join(root, 'app-alias'))
    expect(registerProjectSource(project)).toBe(true)
    const result = await runOwnerArgv(
      [
        '/bin/sh',
        '-c',
        'echo ok > 普通工作区/file.md; echo bad > app-alias/App.tsx; echo bad > 普通工作区/应用/App.tsx; mv 普通工作区 moved',
      ],
      root,
    )
    expect(result.exitCode).not.toBe(0)
    expect(await readFile(join(app, 'App.tsx'), 'utf8')).toBe('original')
    expect(await readFile(join(project, 'file.md'), 'utf8')).toContain('ok')
  },
)
