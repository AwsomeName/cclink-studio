import { mkdtemp, realpath, writeFile, readFile, rm, mkdir, symlink, link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindSpaceSource, assertAgentTarget, spaceDenial } from '../tools/space-source-protection'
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
  release = bindSpaceSource(() => space)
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
it.skipIf(!process.env.STUDIO_SPACE_NATIVE)(
  'checks the real Codex named profile without a model request',
  async () => {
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
        filesystem: { ':root': 'read', [space]: 'write', [source]: 'read' },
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
              [source]: 'read',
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
