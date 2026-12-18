import { mkdtemp, realpath, writeFile, readFile, rm, mkdir, symlink, link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  bindSpaceSource,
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
  release = bindSpaceSource(() => space, {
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
it.skipIf(!process.env.STUDIO_SPACE_NATIVE).each(['personal', 'custom'])(
  'checks the real Codex named profile without a model request in %s space',
  async (kind) => {
    const personalSource = source
    if (kind === 'custom') {
      space = join(root, '自定义空间', '研究组')
      source = join(space, '应用')
      file = join(source, 'App.tsx')
      await mkdir(source, { recursive: true })
      await writeFile(file, 'original')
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
