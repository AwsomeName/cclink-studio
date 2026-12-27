import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const execFileAsync = promisify(execFile)
const mockPaths = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => mockPaths.userDataDir },
}))

import { GitClient } from './git-client'
import { GitExecutor } from './git-executor'

let tempDir = ''

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'cclink-studio-git-client-'))
  mockPaths.userDataDir = tempDir
})

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true })
})

describe('GitClient', () => {
  it('initializes, commits and pushes to a local bare remote', async () => {
    const workspacePath = join(tempDir, 'workspace')
    const remotePath = join(tempDir, 'remote.git')
    await Promise.all([mkdir(workspacePath), execFileAsync('git', ['init', '--bare', remotePath])])

    const client = new GitClient(
      new GitExecutor({ askPassDirectory: join(tempDir, 'askpass'), timeoutMs: 20_000 }),
    )
    expect((await client.detect()).available).toBe(true)
    await client.initialize(workspacePath)
    await client.ensureLocalExcludes(workspacePath)
    const excludePath = (
      await execFileAsync('git', ['rev-parse', '--git-path', 'info/exclude'], {
        cwd: workspacePath,
      })
    ).stdout
      .toString()
      .trim()
    expect(await readFile(join(workspacePath, excludePath), 'utf-8')).toContain(
      '!/.cclink-studio/shared/scheduled-tasks/*.json',
    )
    const sharedTaskDirectory = join(workspacePath, '.cclink-studio/shared/scheduled-tasks')
    const localTaskDirectory = join(workspacePath, '.cclink-studio/scheduled-tasks')
    await Promise.all([
      mkdir(sharedTaskDirectory, { recursive: true }),
      mkdir(localTaskDirectory, { recursive: true }),
    ])
    const taskFileName = '12345678-1234-1234-1234-123456789abc.json'
    await writeFile(join(sharedTaskDirectory, taskFileName), '{}\n', 'utf-8')
    await writeFile(join(localTaskDirectory, taskFileName), '{}\n', 'utf-8')
    const candidates = await execFileAsync(
      'git',
      ['ls-files', '--others', '--exclude-standard', '-z'],
      { cwd: workspacePath },
    )
    expect(candidates.stdout.toString().split('\0')).toContain(
      `.cclink-studio/shared/scheduled-tasks/${taskFileName}`,
    )
    expect(candidates.stdout.toString()).not.toContain('.cclink-studio/scheduled-tasks/')
    await writeFile(join(workspacePath, 'README.md'), '# backup\n', 'utf-8')
    expect(await client.hasChanges(workspacePath)).toBe(true)
    await client.stageAll(workspacePath)
    await client.commit(workspacePath, 'CCLink backup test')
    await client.setRemote(workspacePath, 'cclink-backup', remotePath)
    const branch = await client.currentBranch(workspacePath)
    const selected = await client.branchHead(workspacePath, branch)
    await writeFile(join(workspacePath, 'README.md'), 'later change')
    await client.stageAll(workspacePath)
    await client.commit(workspacePath, 'later local revision')
    await client.push(workspacePath, 'cclink-backup', branch, selected)

    const { stdout } = await execFileAsync('git', [
      '--git-dir',
      remotePath,
      'show',
      'refs/heads/main:README.md',
    ])
    expect(stdout).toBe('# backup\n')
    expect(await client.knownRemoteBase(workspacePath, 'cclink-backup', branch)).toBe(selected)
    const replacement = join(tempDir, 'empty.git')
    await execFileAsync('git', ['init', '--bare', replacement])
    await client.setRemote(workspacePath, 'cclink-backup', replacement)
    expect(await client.knownRemoteBase(workspacePath, 'cclink-backup', branch)).toBeNull()
  })
})

it('refuses an alternate push URL before handing the saved GitHub credential to Git', async () => {
  const git = new GitExecutor({ askPassDirectory: tempDir })
  const client = new GitClient(git)
  const githubUrl = 'https://github.com/me/repo.git'
  const run = vi
    .spyOn(git, 'run')
    .mockResolvedValueOnce({ stdout: githubUrl + '\nhttps://example.org/other.git\n', stderr: '' })
  await expect(
    client.push(tempDir, 'cclink-backup', 'main', 'a'.repeat(40), {
      username: 'me',
      token: 'fixture-only',
      githubUrl,
    }),
  ).rejects.toThrow('推送地址')
  expect(run).toHaveBeenCalledOnce()
  expect(run.mock.calls[0][2]).toBeUndefined()
})

it.skipIf(process.platform === 'win32')(
  'keeps credentials out of local Git commands and scrubs network output',
  async () => {
    const gitPath = join(tempDir, 'test-git')
    await writeFile(
      gitPath,
      '#!/bin/sh\nif test -n "$CCLINK_GIT_TOKEN"; then echo "authenticated $CCLINK_GIT_TOKEN"; else echo local; fi\n',
      { mode: 0o700 },
    )
    const git = new GitExecutor({ gitPath, askPassDirectory: tempDir })
    const auth = { username: 'me', token: 'fixture-only' }
    expect(
      (
        await git.run(tempDir, ['-c', 'user.name=Studio', 'config', '--get', 'push'], auth)
      ).stdout.trim(),
    ).toBe('local')
    expect(
      (
        await git.run(tempDir, ['--literal-pathspecs', '-c', 'user.name=Studio', 'ls-remote'], auth)
      ).stdout.trim(),
    ).toBe('authenticated [REDACTED]')
  },
)
