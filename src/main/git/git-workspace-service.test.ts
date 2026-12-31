import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 该文件会并行启动多组真实 Git 子进程；整套测试高负载下 5s 默认预算不足。
vi.setConfig({ testTimeout: 15_000, hookTimeout: 15_000 })

const execFileAsync = promisify(execFile)
const mockPaths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => mockPaths.userData },
}))

import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { GitExecutor } from '../git-backup/git-executor'
import { GitWorkspaceService } from './git-workspace-service'

let tempDir = ''

beforeEach(async () => {
  tempDir = await realpath(await mkdtemp(join(tmpdir(), 'cclink-studio-git-workspace-')))
  mockPaths.userData = join(tempDir, 'user-data')
  await mkdir(mockPaths.userData, { recursive: true })
})

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true })
})

describe('GitWorkspaceService', () => {
  it('shares only validated project settings and rejects malformed staged settings', async () => {
    const workspacePath = join(tempDir, 'portable-settings')
    await mkdir(join(workspacePath, '.cclink-studio'), { recursive: true })
    await git(workspacePath, ['init', '-b', 'main'])
    await git(workspacePath, ['config', 'user.name', 'Test'])
    await git(workspacePath, ['config', 'user.email', 'test@example.invalid'])
    await writeFile(join(workspacePath, 'README.md'), 'initial')
    await git(workspacePath, ['add', 'README.md'])
    await git(workspacePath, ['commit', '-m', 'initial'])
    const config = '.cclink-studio/workspace-settings.json'
    await writeFile(
      join(workspacePath, config),
      JSON.stringify({
        version: 1,
        name: 'Diary',
        type: 'diary',
        diary: { directory: '日记', timezone: 'UTC', taskIds: [] },
      }),
    )
    await writeFile(join(workspacePath, '.cclink-studio/project.json'), 'private identity')
    const service = createService(workspacePath)
    expect(service.operationVersion(workspacePath)).toBe(0)
    expect((await service.shareWorkspaceSettings(workspacePath)).success).toBe(true)
    expect(service.operationVersion(workspacePath)).toBe(1)
    expect((await gitOutput(workspacePath, ['diff', '--cached', '--name-only'])).trim()).toBe(
      config,
    )
    await writeFile(
      join(workspacePath, config),
      JSON.stringify({ version: 1, name: 'Diary', type: 'diary', token: 'must-not-share' }),
    )
    await git(workspacePath, ['add', '-f', config])
    const snapshot = await service.getSnapshot(workspacePath)
    expect(service.operationVersion(workspacePath)).toBe(1)
    const result = await service.commit({
      workspacePath,
      expectedRevision: snapshot.revision,
      message: 'blocked',
      pathsToStage: [],
    })
    expect(result.success).toBe(false)
    expect(service.operationVersion(workspacePath)).toBe(2)
    expect(await gitOutput(workspacePath, ['rev-list', '--count', 'HEAD'])).toBe('1\n')
  })

  it('reads branch, grouped changes and known line counts from a real repository', async () => {
    const workspacePath = join(tempDir, 'workspace')
    await mkdir(workspacePath)
    await git(workspacePath, ['init', '-b', 'main'])
    await git(workspacePath, ['config', 'user.name', 'Test User'])
    await git(workspacePath, ['config', 'user.email', 'test@example.com'])
    await writeFile(join(workspacePath, 'tracked.txt'), 'before\n', 'utf-8')
    await git(workspacePath, ['add', 'tracked.txt'])
    await git(workspacePath, ['commit', '-m', 'initial'])

    await writeFile(join(workspacePath, 'tracked.txt'), 'after\n', 'utf-8')
    await writeFile(join(workspacePath, 'staged.txt'), 'staged\n', 'utf-8')
    await writeFile(join(workspacePath, 'untracked.txt'), 'untracked\n', 'utf-8')
    await git(workspacePath, ['add', 'staged.txt'])

    const service = createService(workspacePath)
    const snapshot = await service.getSnapshot(workspacePath)

    expect(snapshot).toMatchObject({
      availability: 'available',
      repositoryRoot: await realpath(workspacePath),
      repositoryName: 'workspace',
      branch: 'main',
      detached: false,
      unborn: false,
      upstream: null,
      ahead: null,
      behind: null,
      changeCount: 3,
      stagedCount: 1,
      unstagedCount: 1,
      untrackedCount: 1,
      conflictedCount: 0,
      additions: 2,
      deletions: 1,
      lineStatsIncomplete: true,
    })

    await expect(
      service.getDiff({ workspacePath, path: 'tracked.txt', area: 'unstaged' }),
    ).resolves.toMatchObject({ content: expect.stringContaining('+after'), truncated: false })
    await expect(
      service.getDiff({ workspacePath, path: 'staged.txt', area: 'staged' }),
    ).resolves.toMatchObject({ content: expect.stringContaining('+staged'), truncated: false })
    await expect(
      service.getDiff({ workspacePath, path: 'untracked.txt', area: 'untracked' }),
    ).resolves.toMatchObject({ content: expect.stringContaining('@@ 新文件 @@') })
    await expect(
      service.getDiff({ workspacePath, path: '../outside.txt', area: 'untracked' }),
    ).resolves.toMatchObject({ error: '该变更已过期，请刷新后重试' })
  })

  it('does not expose a parent repository through a child workspace', async () => {
    const repositoryPath = join(tempDir, 'repository')
    const workspacePath = join(repositoryPath, 'packages', 'child')
    await mkdir(workspacePath, { recursive: true })
    await git(repositoryPath, ['init', '-b', 'main'])

    const snapshot = await createService(workspacePath).getSnapshot(workspacePath)

    expect(snapshot).toMatchObject({
      availability: 'repository-outside-workspace',
      repositoryRoot: await realpath(repositoryPath),
      errorCode: 'REPOSITORY_OUTSIDE_WORKSPACE',
    })
  })

  it('reports only the GitHub name of origin and never its credentials', async () => {
    const workspacePath = join(tempDir, 'github-origin')
    await mkdir(workspacePath)
    await git(workspacePath, ['init', '-b', 'main'])
    const service = createService(workspacePath)
    expect((await service.getSnapshot(workspacePath)).githubRepository).toBeNull()
    await git(workspacePath, [
      'remote',
      'add',
      'origin',
      'https://user:secret-token@github.com/org/demo.git',
    ])
    const snapshot = await service.getSnapshot(workspacePath)
    expect(snapshot.githubRepository).toBe('org/demo')
    expect(JSON.stringify(snapshot)).not.toContain('secret-token')
  })

  it('returns a normal capability state for non-repositories', async () => {
    const workspacePath = join(tempDir, 'plain-workspace')
    await mkdir(workspacePath)

    await expect(createService(workspacePath).getSnapshot(workspacePath)).resolves.toMatchObject({
      availability: 'not-repository',
      errorCode: 'NOT_A_REPOSITORY',
      changeCount: 0,
    })
  })

  it('reports the exact Git rule that still ignores a shared task definition', async () => {
    const workspacePath = join(tempDir, 'ignored-shared-task')
    const sharedDirectory = join(workspacePath, '.cclink-studio/shared/scheduled-tasks')
    await mkdir(sharedDirectory, { recursive: true })
    await git(workspacePath, ['init', '-b', 'main'])
    await writeFile(join(workspacePath, '.gitignore'), '.cclink-studio/\n', 'utf-8')
    const taskPath =
      '.cclink-studio/shared/scheduled-tasks/12345678-1234-1234-1234-123456789abc.json'
    await writeFile(join(workspacePath, taskPath), '{}\n', 'utf-8')

    const snapshot = await createService(workspacePath).getSnapshot(workspacePath)

    expect(snapshot.ignoredSharedTaskDefinitions).toEqual([
      { path: taskPath, rule: expect.stringContaining('.gitignore') },
    ])

    // A later "!" rule keeps the file, so nothing is reported any more.
    await writeFile(
      join(workspacePath, '.gitignore'),
      '/.cclink-studio/*\n!/.cclink-studio/shared/\n!/.cclink-studio/shared/scheduled-tasks/*.json\n',
      'utf-8',
    )
    const kept = await createService(workspacePath).getSnapshot(workspacePath)
    expect(kept.ignoredSharedTaskDefinitions ?? []).toEqual([])
  })

  it('commits existing staged content without absorbing an unselected partial worktree change', async () => {
    const workspacePath = join(tempDir, 'partial-workspace')
    await mkdir(workspacePath)
    await git(workspacePath, ['init', '-b', 'main'])
    await git(workspacePath, ['config', 'user.name', 'Test User'])
    await git(workspacePath, ['config', 'user.email', 'test@example.com'])
    await writeFile(join(workspacePath, 'partial.txt'), 'base\n', 'utf-8')
    await git(workspacePath, ['add', 'partial.txt'])
    await git(workspacePath, ['commit', '-m', 'initial'])
    await writeFile(join(workspacePath, 'partial.txt'), 'staged\n', 'utf-8')
    await git(workspacePath, ['add', 'partial.txt'])
    await writeFile(join(workspacePath, 'partial.txt'), 'unstaged\n', 'utf-8')

    const service = createService(workspacePath)
    const snapshot = await service.getSnapshot(workspacePath)
    const result = await service.commit({
      workspacePath,
      expectedRevision: snapshot.revision,
      message: 'keep partial staging',
      pathsToStage: [],
    })

    expect(result).toMatchObject({
      success: true,
      snapshot: { changeCount: 1, stagedCount: 0, unstagedCount: 1 },
    })
    expect(await gitOutput(workspacePath, ['show', 'HEAD:partial.txt'])).toBe('staged\n')
    expect(await readFile(join(workspacePath, 'partial.txt'), 'utf-8')).toBe('unstaged\n')
  })

  it('pushes only the current HEAD to the configured upstream without force', async () => {
    const workspacePath = join(tempDir, 'push-workspace')
    const remotePath = join(tempDir, 'remote.git')
    await mkdir(workspacePath)
    await git(tempDir, ['init', '--bare', remotePath])
    await git(workspacePath, ['init', '-b', 'main'])
    await git(workspacePath, ['config', 'user.name', 'Test User'])
    await git(workspacePath, ['config', 'user.email', 'test@example.com'])
    await writeFile(join(workspacePath, 'tracked.txt'), 'initial\n', 'utf-8')
    await git(workspacePath, ['add', 'tracked.txt'])
    await git(workspacePath, ['commit', '-m', 'initial'])
    await git(workspacePath, ['remote', 'add', 'origin', remotePath])
    await git(workspacePath, ['push', '-u', 'origin', 'main'])
    await writeFile(join(workspacePath, 'tracked.txt'), 'next\n', 'utf-8')

    const service = createService(workspacePath)
    const beforeCommit = await service.getSnapshot(workspacePath)
    const committed = await service.commit({
      workspacePath,
      expectedRevision: beforeCommit.revision,
      message: 'next',
      pathsToStage: ['tracked.txt'],
    })
    expect(committed).toMatchObject({ success: true, snapshot: { ahead: 1 } })

    const pushed = await service.push({
      workspacePath,
      expectedHeadOid: committed.snapshot.headOid!,
    })
    expect(pushed).toMatchObject({ success: true, message: 'Push 成功' })
    expect(
      await gitOutput(tempDir, ['--git-dir', remotePath, 'rev-parse', 'refs/heads/main']),
    ).toBe(`${committed.snapshot.headOid}\n`)
  })

  it('rejects stale confirmation and sensitive files without creating a commit', async () => {
    const workspacePath = join(tempDir, 'guarded-workspace')
    await mkdir(workspacePath)
    await git(workspacePath, ['init', '-b', 'main'])
    await git(workspacePath, ['config', 'user.name', 'Test User'])
    await git(workspacePath, ['config', 'user.email', 'test@example.com'])
    await writeFile(join(workspacePath, 'README.md'), 'initial\n', 'utf-8')
    await git(workspacePath, ['add', 'README.md'])
    await git(workspacePath, ['commit', '-m', 'initial'])
    await writeFile(join(workspacePath, '.env'), 'SECRET=value\n', 'utf-8')

    const service = createService(workspacePath)
    const staleSnapshot = await service.getSnapshot(workspacePath)
    await writeFile(join(workspacePath, 'later.txt'), 'later\n', 'utf-8')
    const staleResult = await service.commit({
      workspacePath,
      expectedRevision: staleSnapshot.revision,
      message: 'must be stale',
      pathsToStage: ['.env'],
    })
    expect(staleResult).toMatchObject({ success: false, message: expect.stringContaining('变化') })

    const latestSnapshot = await service.getSnapshot(workspacePath)
    const sensitiveResult = await service.commit({
      workspacePath,
      expectedRevision: latestSnapshot.revision,
      message: 'must reject sensitive file',
      pathsToStage: ['.env'],
    })
    expect(sensitiveResult).toMatchObject({
      success: false,
      message: expect.stringContaining('敏感文件'),
    })
    expect(await gitOutput(workspacePath, ['rev-list', '--count', 'HEAD'])).toBe('1\n')
  })

  it('blocks already tracked local CCLink Studio state even when ignore rules cannot help', async () => {
    const workspacePath = join(tempDir, 'tracked-local-state')
    await mkdir(join(workspacePath, '.cclink-studio', 'scheduled-tasks'), { recursive: true })
    await git(workspacePath, ['init', '-b', 'main'])
    await git(workspacePath, ['config', 'user.name', 'Test User'])
    await git(workspacePath, ['config', 'user.email', 'test@example.com'])
    await writeFile(join(workspacePath, 'README.md'), 'initial\n', 'utf-8')
    await git(workspacePath, ['add', 'README.md'])
    await git(workspacePath, ['commit', '-m', 'initial'])
    const localDefinition =
      '.cclink-studio/scheduled-tasks/12345678-1234-1234-1234-123456789abc.json'
    await writeFile(join(workspacePath, localDefinition), '{}\n', 'utf-8')
    await git(workspacePath, ['add', '-f', localDefinition])

    const service = createService(workspacePath)
    const snapshot = await service.getSnapshot(workspacePath)
    const result = await service.commit({
      workspacePath,
      expectedRevision: snapshot.revision,
      message: 'must not commit local state',
      pathsToStage: [],
    })

    expect(result).toMatchObject({
      success: false,
      message: expect.stringContaining('禁止进入 Git'),
    })
    expect(await gitOutput(workspacePath, ['rev-list', '--count', 'HEAD'])).toBe('1\n')
  })

  it('allows a shared task JSON path but blocks obvious secrets in its staged content', async () => {
    const workspacePath = join(tempDir, 'shared-task-content')
    const sharedDirectory = join(workspacePath, '.cclink-studio/shared/scheduled-tasks')
    await mkdir(sharedDirectory, { recursive: true })
    await git(workspacePath, ['init', '-b', 'main'])
    await git(workspacePath, ['config', 'user.name', 'Test User'])
    await git(workspacePath, ['config', 'user.email', 'test@example.com'])
    await writeFile(join(workspacePath, 'README.md'), 'initial\n', 'utf-8')
    await git(workspacePath, ['add', 'README.md'])
    await git(workspacePath, ['commit', '-m', 'initial'])
    const sharedPath =
      '.cclink-studio/shared/scheduled-tasks/12345678-1234-1234-1234-123456789abc.json'
    const sharedDefinition = {
      schemaVersion: 2,
      id: '12345678-1234-1234-1234-123456789abc',
      revision: 1,
      title: 'Shared task',
      instruction: 'Generate a report',
      schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' },
      resources: [{ kind: 'workspace' }],
      outputPolicy: {
        directory: 'docs',
        fileNameTemplate: 'report.md',
        mode: 'create-only',
      },
      createdAt: 1,
      updatedAt: 1,
    }
    await writeFile(
      join(workspacePath, sharedPath),
      `${JSON.stringify(sharedDefinition)}\n`,
      'utf-8',
    )
    const service = createService(workspacePath)
    const safeSnapshot = await service.getSnapshot(workspacePath)
    await expect(
      service.commit({
        workspacePath,
        expectedRevision: safeSnapshot.revision,
        message: 'safe shared task',
        pathsToStage: [sharedPath],
      }),
    ).resolves.toMatchObject({ success: true })

    await writeFile(join(workspacePath, sharedPath), '{"schemaVersion":2}\n', 'utf-8')
    const invalidSnapshot = await service.getSnapshot(workspacePath)
    await expect(
      service.commit({
        workspacePath,
        expectedRevision: invalidSnapshot.revision,
        message: 'must reject invalid shared task',
        pathsToStage: [sharedPath],
      }),
    ).resolves.toMatchObject({
      success: false,
      message: expect.stringContaining('格式不受支持'),
    })

    await writeFile(
      join(workspacePath, sharedPath),
      `${JSON.stringify({ ...sharedDefinition, revision: 2, instruction: 'token=abcdef123456' })}\n`,
      'utf-8',
    )
    const secretSnapshot = await service.getSnapshot(workspacePath)
    await expect(
      service.commit({
        workspacePath,
        expectedRevision: secretSnapshot.revision,
        message: 'must reject secret',
        pathsToStage: [sharedPath],
      }),
    ).resolves.toMatchObject({
      success: false,
      message: expect.stringContaining('Token'),
    })
  })

  it('blocks a forbidden path that exists only in an earlier outgoing commit', async () => {
    const workspacePath = join(tempDir, 'outgoing-history')
    const remotePath = join(tempDir, 'outgoing-history.git')
    await mkdir(join(workspacePath, '.cclink-studio', 'scheduled-task-results'), {
      recursive: true,
    })
    await git(tempDir, ['init', '--bare', remotePath])
    await git(workspacePath, ['init', '-b', 'main'])
    await git(workspacePath, ['config', 'user.name', 'Test User'])
    await git(workspacePath, ['config', 'user.email', 'test@example.com'])
    await writeFile(join(workspacePath, 'README.md'), 'initial\n', 'utf-8')
    await git(workspacePath, ['add', 'README.md'])
    await git(workspacePath, ['commit', '-m', 'initial'])
    await git(workspacePath, ['remote', 'add', 'origin', remotePath])
    await git(workspacePath, ['push', '-u', 'origin', 'main'])
    const forbiddenPath = '.cclink-studio/scheduled-task-results/private.md'
    await writeFile(join(workspacePath, forbiddenPath), 'private\n', 'utf-8')
    await git(workspacePath, ['add', '-f', forbiddenPath])
    await git(workspacePath, ['commit', '-m', 'accidental local result'])
    await rm(join(workspacePath, forbiddenPath))
    await git(workspacePath, ['add', '-u', '--', forbiddenPath])
    await git(workspacePath, ['commit', '-m', 'delete accidental result'])

    const service = createService(workspacePath)
    const snapshot = await service.getSnapshot(workspacePath)
    const result = await service.push({
      workspacePath,
      expectedHeadOid: snapshot.headOid!,
    })

    expect(result).toMatchObject({
      success: false,
      message: expect.stringContaining('待推送历史'),
    })
  })

  it('blocks invalid shared task content that exists only in outgoing history', async () => {
    const workspacePath = join(tempDir, 'invalid-shared-history')
    const remotePath = join(tempDir, 'invalid-shared-history.git')
    await mkdir(join(workspacePath, '.cclink-studio/shared/scheduled-tasks'), {
      recursive: true,
    })
    await git(tempDir, ['init', '--bare', remotePath])
    await git(workspacePath, ['init', '-b', 'main'])
    await git(workspacePath, ['config', 'user.name', 'Test User'])
    await git(workspacePath, ['config', 'user.email', 'test@example.com'])
    await writeFile(join(workspacePath, 'README.md'), 'initial\n', 'utf-8')
    await git(workspacePath, ['add', 'README.md'])
    await git(workspacePath, ['commit', '-m', 'initial'])
    await git(workspacePath, ['remote', 'add', 'origin', remotePath])
    await git(workspacePath, ['push', '-u', 'origin', 'main'])
    const sharedPath =
      '.cclink-studio/shared/scheduled-tasks/12345678-1234-1234-1234-123456789abc.json'
    await writeFile(join(workspacePath, sharedPath), '{"schemaVersion":2}\n', 'utf-8')
    await git(workspacePath, ['add', sharedPath])
    await git(workspacePath, ['commit', '-m', 'invalid shared definition'])
    await rm(join(workspacePath, sharedPath))
    await git(workspacePath, ['add', '-u', '--', sharedPath])
    await git(workspacePath, ['commit', '-m', 'delete invalid shared definition'])

    const service = createService(workspacePath)
    const snapshot = await service.getSnapshot(workspacePath)
    await expect(
      service.push({ workspacePath, expectedHeadOid: snapshot.headOid! }),
    ).resolves.toMatchObject({
      success: false,
      message: expect.stringContaining('无效项目配置或共享任务定义'),
    })
  })
})

describe('explicit HTTPS sync with a real upstream and second clone', () => {
  it.each(['fast-forward', 'merge', 'conflict', 'push-failure', 'protected-path'])(
    '%s',
    async (scenario) => {
      const root = join(tempDir, 'workspace')
      const other = join(tempDir, 'other')
      const bare = join(tempDir, 'upstream.git')
      const url = 'https://github.com/fixture/notes.git'
      const account = { username: 'fixture', token: 'test-only-value' }
      const resolveAuthentication = vi.fn(async (remoteUrl: string) =>
        remoteUrl === url ? account : null,
      )
      await git(tempDir, ['init', '--bare', '-b', 'main', bare])
      await git(tempDir, ['clone', bare, root])
      const save = async (cwd: string, path: string, content: string) => {
        await writeFile(join(cwd, path), content)
        await git(cwd, ['add', '--', path])
        await git(cwd, [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.invalid',
          'commit',
          '-m',
          content,
        ])
      }
      await git(root, ['config', 'user.name', 'Test'])
      await git(root, ['config', 'user.email', 'test@example.invalid'])
      await save(root, 'base.md', 'initial')
      await git(root, ['push', '-u', 'origin', 'main'])
      await git(tempDir, ['clone', bare, other])
      if (scenario === 'protected-path') {
        await mkdir(join(other, '.cclink-studio'), { recursive: true })
        await save(other, '.cclink-studio/project.json', 'remote identity')
      } else await save(other, 'base.md', 'remote')
      await git(other, ['push'])
      if (scenario !== 'fast-forward')
        await save(root, scenario === 'conflict' ? 'base.md' : 'local.md', 'local')
      const before = await gitOutput(root, ['rev-parse', 'HEAD'])
      const incoming = await gitOutput(other, ['rev-parse', 'HEAD'])
      await git(root, ['remote', 'set-url', 'origin', url])
      const run = GitExecutor.prototype.run
      let rejectPush = scenario === 'push-failure'
      // Only redirect transport in this fixture. Index, merge, abort and push run real Git.
      const transport = vi.spyOn(GitExecutor.prototype, 'run').mockImplementation(function (
        this: GitExecutor,
        cwd,
        args,
        auth,
      ) {
        const network = args.findIndex((arg) => arg === 'push' || arg === 'fetch')
        if (network < 0) return run.call(this, cwd, args, auth)
        expect(auth).toEqual(account)
        if (rejectPush && args[network] === 'push') return Promise.reject(Error('offline'))
        const redirected = [
          ...args.slice(0, network),
          '-c',
          'protocol.file.allow=always',
          '-c',
          `url.${bare}.insteadOf=${url}`,
          ...args.slice(network),
        ]
        return run.call(this, cwd, redirected, auth)
      })
      try {
        const service = createService(root, { resolveAuthentication })
        const sync = async () =>
          service.sync({
            workspacePath: root,
            expectedRevision: (await service.getSnapshot(root)).revision,
          })
        const result = await sync()
        if (scenario === 'protected-path') {
          expect(result).toMatchObject({
            success: false,
            message: expect.stringContaining('禁止共享'),
          })
          expect(await gitOutput(root, ['rev-parse', 'HEAD'])).toBe(before)
          return
        }
        if (scenario === 'conflict') {
          expect(result).toMatchObject({
            success: false,
            errorCode: 'MERGE_CONFLICT',
            conflictPaths: ['base.md'],
            snapshot: { changeCount: 0 },
          })
          expect(await gitOutput(root, ['rev-parse', 'HEAD'])).toBe(before)
          expect(await gitOutput(root, ['status', '--porcelain'])).toBe('')
          await expect(git(root, ['rev-parse', '--verify', 'MERGE_HEAD'])).rejects.toThrow()
          return
        }
        if (scenario === 'push-failure') {
          expect(result).toMatchObject({
            success: false,
            errorCode: 'PUSH_FAILED',
            message: expect.stringContaining('本地提交与拉取已保留'),
          })
          expect(await gitOutput(bare, ['rev-parse', 'main'])).toBe(incoming)
          rejectPush = false
          expect((await sync()).success).toBe(true)
        } else expect(result.success, result.message).toBe(true)
        if (scenario === 'fast-forward')
          expect(await gitOutput(root, ['rev-parse', 'HEAD'])).toBe(incoming)
        else {
          expect(await gitOutput(root, ['rev-parse', 'HEAD^1'])).toBe(before)
          expect(await gitOutput(root, ['rev-parse', 'HEAD^2'])).toBe(incoming)
        }
        expect(await gitOutput(root, ['rev-parse', 'HEAD'])).toBe(
          await gitOutput(bare, ['rev-parse', 'main']),
        )
        expect(await service.getSnapshot(root)).toMatchObject({
          ahead: 0,
          behind: 0,
          changeCount: 0,
        })
      } finally {
        transport.mockRestore()
      }
    },
    60_000,
  )
})

it('reads saved sync state without assembling conversation bodies', async () => {
  const getSnapshot = vi.fn()
  const getWorkbenchSnapshot = vi.fn(async () => ({
    sections: { 'project-sync': { remoteUrl: 'https://github.com/a/b' } },
  }))
  const service = new GitWorkspaceService({ getSnapshot, getWorkbenchSnapshot } as never)
  await service.getSyncPrefs('/project')
  await service.getProjectSyncState('/project')
  await service.listSyncEvents('/project')
  expect(getWorkbenchSnapshot).toHaveBeenCalledTimes(3)
  expect(getSnapshot).not.toHaveBeenCalled()
})

function createService(
  workspacePath: string,
  options: ConstructorParameters<typeof GitWorkspaceService>[1] = {},
): GitWorkspaceService {
  const workspaceStateService = {
    getSnapshot: async () => ({ sections: {} }),
    getWorkbenchSnapshot: async () => ({ sections: {} }),
    setSection: async () => {},
    resolveLocalWorkspace: async (requestedPath: string) => ({
      valid: requestedPath === workspacePath,
      workspacePath,
    }),
  } as unknown as WorkspaceStateService
  return new GitWorkspaceService(workspaceStateService, {
    runner: new GitExecutor({ askPassDirectory: join(tempDir, 'askpass') }),
    now: () => new Date('2026-08-17T10:00:00.000Z'),
    ...options,
  })
}

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, { cwd })
}

async function gitOutput(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync('git', args, { cwd })
  return String(result.stdout)
}

describe('commitPaths (ADR 0035)', () => {
  const folder = '短工作 [1]'

  async function prepareDirectory(tracked: string[]) {
    const root = join(tempDir, 'work')
    const dir = join(root, folder)
    await mkdir(dir, { recursive: true })
    await git(root, ['init', '-b', 'main'])
    await git(root, ['config', 'user.name', 'Studio Test'])
    await git(root, ['config', 'user.email', 'test@example.invalid'])
    for (const name of tracked) await writeFile(join(dir, name), name)
    await git(root, ['add', '.'])
    await git(root, ['commit', '--allow-empty', '-m', 'initial'])
    await writeFile(join(root, '其他.md'), 'staged outside')
    await writeFile(join(dir, '说明.md'), 'staged inside')
    await git(root, ['add', '.'])
    await writeFile(join(dir, '说明.md'), 'working copy')
    return { root, dir }
  }

  it.each(['add', 'modify', 'rename', 'delete', 'secret'])(
    'rejects a sensitive directory change (%s) without touching HEAD, index or working files',
    async (change) => {
      const tracked =
        change === 'rename' ? ['旧 文件'] : ['modify', 'delete'].includes(change) ? ['.env'] : []
      const { root, dir } = await prepareDirectory(tracked)
      const name = change === 'secret' ? '.cclink-studio/workspace-brief.json' : '.env'
      const target = join(dir, name)
      if (change === 'rename') await rename(join(dir, '旧 文件'), target)
      else if (change === 'delete') await rm(target)
      else if (change === 'secret') {
        await mkdir(join(dir, '.cclink-studio'))
        await writeFile(
          target,
          JSON.stringify({ version: 1, summary: 'token=fixture123', facts: [] }),
        )
      } else await writeFile(target, 'changed')

      const head = await gitOutput(root, ['rev-parse', 'HEAD'])
      const index = await gitOutput(root, ['ls-files', '--stage', '-z'])
      const contents = change === 'delete' ? null : await readFile(target)
      const result = await createService(root).commitPaths({
        workspacePath: root,
        paths: [dir],
        message: 'blocked',
      })
      expect(result).toMatchObject({ success: false, commit: null })
      expect(result.message).toContain(folder + '/' + name)
      expect(result.message).toContain(change === 'secret' ? 'Token' : '敏感文件')
      expect(result.message).not.toContain('fixture123')
      expect(await gitOutput(root, ['rev-parse', 'HEAD'])).toBe(head)
      expect(await gitOutput(root, ['ls-files', '--stage', '-z'])).toBe(index)
      expect(
        (await readdir(join(root, '.git'))).filter((file) => file.startsWith('index.')),
      ).toEqual([])
      expect(await readFile(join(dir, '说明.md'), 'utf8')).toBe('working copy')
      expect(await readFile(join(root, '其他.md'), 'utf8')).toBe('staged outside')
      if (contents) expect(await readFile(target)).toEqual(contents)
      else await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
      if (change === 'rename')
        await expect(readFile(join(dir, '旧 文件'))).rejects.toMatchObject({ code: 'ENOENT' })
    },
  )

  it('commits ordinary directory deletions and renames without unrelated staged files', async () => {
    const { root, dir } = await prepareDirectory(['旧 文件', '删除.md'])
    await writeFile(join(root, '.env'), 'staged separately')
    await git(root, ['add', '.env'])
    await rename(join(dir, '旧 文件'), join(dir, '新 文件'))
    await rm(join(dir, '删除.md'))
    const result = await createService(root).commitPaths({
      workspacePath: root,
      paths: [dir],
      message: 'rename and delete',
    })
    expect(result.success).toBe(true)
    expect(await gitOutput(root, ['ls-tree', '-rz', '--name-only', 'HEAD'])).toBe(
      folder + '/新 文件\0' + folder + '/说明.md\0',
    )
    expect(await gitOutput(root, ['show', 'HEAD:' + folder + '/新 文件'])).toBe('旧 文件')
    expect(await gitOutput(root, ['show', 'HEAD:' + folder + '/说明.md'])).toBe('working copy')
    expect(await gitOutput(root, ['diff', '--cached', '--name-only', '-z'])).toBe('.env\0其他.md\0')
    expect(await gitOutput(root, ['show', ':.env'])).toBe('staged separately')
  })

  it('requires the current task revision, scope and trailer on the active branch after restart', async () => {
    const root = join(tempDir, 'receipt')
    await mkdir(root)
    const path = join(root, '稿件[1].work.md')
    const input = {
      workspacePath: root,
      taskId: '1234',
      paths: [path],
      taskHash: createHash('sha256').update('done').digest('hex'),
    }
    const verify = () => createService(root).verifyWorkCommit(input)
    expect((await verify()).state).toBe('not-repository')
    await git(root, ['init', '-b', 'main'])
    await git(root, ['config', 'user.name', 'Studio Test'])
    await git(root, ['config', 'user.email', 'test@example.invalid'])
    await writeFile(path, 'done')
    await writeFile(join(root, 'other'), 'out of scope')
    await git(root, ['add', '.'])
    await git(root, ['commit', '-m', 'Studio-Work: 1234'])
    expect((await verify()).state).toBe('unverified')
    await writeFile(path, 'pending')
    await git(root, ['commit', '-am', 'not a receipt'])
    expect((await verify()).state).toBe('unverified')
    await writeFile(path, 'done')
    await git(root, ['commit', '-am', 'Studio-Work: 1234'])
    const head = (await gitOutput(root, ['rev-parse', 'HEAD'])).trim()
    await git(root, ['commit', '--allow-empty', '-m', 'unrelated'])
    expect(await verify()).toEqual({ state: 'committed', commit: head })
    expect((await createService(root).verifyWorkCommit({ ...input, taskId: '123' })).state).toBe(
      'unverified',
    )
    expect(
      (await createService(root).verifyWorkCommit({ ...input, taskHash: '0'.repeat(64) })).state,
    ).toBe('unverified')
  })
  it('limits the commit to a literal task path even when its title contains brackets', async () => {
    const root = join(tempDir, 'literal')
    await mkdir(root)
    await git(root, ['init', '-b', 'main'])
    await git(root, ['config', 'user.name', 'Studio Test'])
    await git(root, ['config', 'user.email', 'test@example.invalid'])
    const path = join(root, 'draft[1].work.md')
    await writeFile(path, 'done')
    await writeFile(join(root, 'draft1.work.md'), 'unrelated')
    const result = await createService(root).commitPaths({
      workspacePath: root,
      paths: [path],
      message: 'Studio-Work: 1234',
    })
    expect(result.success).toBe(true)
    expect(await gitOutput(root, ['ls-tree', '--name-only', 'HEAD'])).toBe('draft[1].work.md\n')
  })

  it('commits only the given paths and leaves other staged and modified files alone', async () => {
    const workspacePath = join(tempDir, 'paths-workspace')
    await mkdir(join(workspacePath, '任务'), { recursive: true })
    await git(workspacePath, ['init', '-b', 'main'])
    await git(workspacePath, ['config', 'user.name', 'Test User'])
    await git(workspacePath, ['config', 'user.email', 'test@example.com'])
    await writeFile(join(workspacePath, '需求说明.md'), 'v1\n', 'utf-8')
    await writeFile(join(workspacePath, '别的.md'), 'v1\n', 'utf-8')
    await git(workspacePath, ['add', '.'])
    await git(workspacePath, ['commit', '-m', 'initial'])

    await writeFile(join(workspacePath, '需求说明.md'), 'v2\n', 'utf-8')
    await writeFile(join(workspacePath, '任务', '整理.work.md'), 'task\n', 'utf-8')
    await writeFile(join(workspacePath, '别的.md'), 'staged by user\n', 'utf-8')
    await git(workspacePath, ['add', '别的.md'])
    await writeFile(join(workspacePath, '未跟踪.txt'), 'x\n', 'utf-8')

    const service = createService(workspacePath)
    const result = await service.commitPaths({
      workspacePath,
      paths: [join(workspacePath, '需求说明.md'), join(workspacePath, '任务', '整理.work.md')],
      message: '整理需求说明\n\nStudio-Work: 1234',
    })
    expect(result).toMatchObject({ success: true })
    expect(result.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(
      (
        await gitOutput(workspacePath, [
          '-c',
          'core.quotepath=false',
          'show',
          '--name-only',
          '--format=',
          'HEAD',
        ])
      )
        .trim()
        .split('\n')
        .sort(),
    ).toEqual(['任务/整理.work.md', '需求说明.md'].sort())
    // The user's own staged change stays staged and uncommitted.
    expect(
      await gitOutput(workspacePath, [
        '-c',
        'core.quotepath=false',
        'diff',
        '--cached',
        '--name-only',
      ]),
    ).toBe('别的.md\n')
    expect(await gitOutput(workspacePath, ['show', 'HEAD:别的.md'])).toBe('v1\n')

    const again = await service.commitPaths({
      workspacePath,
      paths: [join(workspacePath, '需求说明.md')],
      message: 'nothing',
    })
    expect(again).toMatchObject({ success: false, message: '这些文件没有需要提交的改动' })
    const outside = await service.commitPaths({
      workspacePath,
      paths: [join(tempDir, 'elsewhere.md')],
      message: 'x',
    })
    expect(outside.success).toBe(false)
  })
})
