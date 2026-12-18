import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, realpath, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { AppChoice } from './personal-project'
import { createCustom, buildCustom, type CustomHost } from './custom-project'
import { customRequestSchema } from '../../shared/ipc/personal-app-contract'
vi.mock('electron', () => ({ app: { getPath: () => root } }))
vi.mock('./personal-view', () => ({ compile: async () => ({ output: {} }) }))
let root: string, spaces: WorkspaceStateService
const input = {
  action: 'create',
  name: '组',
  source: { kind: 'remote', account: 'alice', repo: 'team' },
} as const
const origin = 'https://github.com/alice/team.git'
const create = vi.fn(async () => ({ success: true, cloneUrl: origin }))
const verify = vi.fn(async () => ({ fullName: 'alice/team' }))
const host = {
  gitBackupService: {
    createPrivateRepository: create,
    assertPrivateRepository: verify,
    getAccountStatus: async () => ({ tokenConfigured: true, username: 'alice' }),
  },
} as unknown as CustomHost
beforeEach(async () => {
  vi.clearAllMocks()
  root = await realpath(await mkdtemp(join(tmpdir(), 'custom-repo-')))
  spaces = {
    personalRootPath: async () => join(root, '我的空间'),
    customChoices: new AppChoice(join(root, 'state')),
    getSnapshot: vi.fn(),
    getLocalProjectId: async () => 'new',
    verifyLocalIdentity: vi.fn(),
  } as unknown as WorkspaceStateService
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
it('resumes a verified exclusive create without another create, commit, push or overwrite', async () => {
  verify.mockRejectedValueOnce(new Error('offline'))
  await expect(createCustom(spaces, host, input)).rejects.toThrow(origin)
  expect(spaces.getSnapshot).not.toHaveBeenCalled()
  const result = await createCustom(spaces, host, input)
  expect(create).toHaveBeenCalledExactlyOnceWith('team', true, 'alice')
  expect(verify).toHaveBeenCalledTimes(2)
  const dir = result.root!
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  expect(git('config', 'remote.origin.url')).toBe(origin)
  expect(git('status', '--porcelain=v2', '--branch')).toContain('# branch.upstream origin/main')
  expect(git('for-each-ref', 'refs/heads')).toBe('')
}, 10000)
it('does not adopt a conflicting repository or retry an uncertain creation', async () => {
  create.mockRejectedValueOnce(Error('timeout'))
  await expect(createCustom(spaces, host, input)).rejects.toThrow('GitHub')
  await expect(createCustom(spaces, host, input)).rejects.toThrow('未重复创建')
  expect(create).toHaveBeenCalledTimes(1)
  expect(verify).not.toHaveBeenCalled()
  expect(spaces.getSnapshot).not.toHaveBeenCalled()
})
it('refuses resume if the original source was edited', async () => {
  verify.mockRejectedValueOnce(new Error('offline'))
  await expect(createCustom(spaces, host, input)).rejects.toThrow(origin)
  const file = join(root, '自定义空间', '组', '应用', 'App.tsx')
  await writeFile(file, 'new work')
  await expect(createCustom(spaces, host, input)).rejects.toThrow('已变化')
  expect(await readFile(file, 'utf8')).toBe('new work')
  expect(create).toHaveBeenCalledTimes(1)
})
it('rejects credentials in addresses, local sources, and data outside the grant area', async () => {
  for (const url of [
    'https://a:b@host/r',
    'file:///tmp/repo',
    'https://host/path?token=t',
    'ssh://a:b@host/repo',
    'https://host/path#token',
  ]) {
    expect(
      customRequestSchema.safeParse({ ...input, source: { kind: 'import', url } }).success,
    ).toBe(false)
  }
  for (const path of ['应用/App.tsx', '资料/../x.md', '.git/config', '资料/link/x.md']) {
    await expect(
      buildCustom({ '资料.ts': JSON.stringify([{ path, write: true }]) }),
    ).rejects.toThrow('文件路径')
  }
})
