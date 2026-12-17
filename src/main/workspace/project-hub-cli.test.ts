import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HubOverview } from '../../shared/project-hub'
import { readGithubCliBoard } from './project-hub-cli'

const gh = vi.hoisted(() => ({ access: vi.fn(), exec: vi.fn() }))
vi.mock('node:child_process', () => ({ execFile: gh.exec }))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  access: gh.access,
}))
const revision = 'a'.repeat(40)
const ref = {
  defaultBranchRef: {
    name: 'main',
    target: {
      oid: revision,
      history: {
        nodes: [{ oid: revision, committedDate: '2026-12-16T00:00:00Z', messageHeadline: '提交' }],
      },
    },
  },
}
const repo = 'demo/hub'
const previous: HubOverview = {
  readerVersion: 2,
  directory: '',
  repository: repo,
  revision,
  projects: [
    { id: 'a', repo: 'demo/a', state: 'active', scope: 'A' },
    { id: 'b', repo: 'demo/b', state: 'active', scope: 'B' },
  ],
  changes: [],
  issues: [],
  histories: {},
  documents: {},
  files: [],
  posts: [],
  readAt: 1,
}
function reply(json: unknown, code = 0, stderr = '') {
  gh.exec.mockImplementationOnce((_file, _args, _opts, cb) =>
    cb(code ? { code } : null, JSON.stringify(json), stderr),
  )
}
function start() {
  reply({ login: 'alice' })
  reply({ data: { viewer: { login: 'alice' }, repository: ref } })
}
const load = () => readGithubCliBoard(new AbortController().signal, repo, undefined, previous)
beforeEach(() => {
  vi.resetAllMocks()
  gh.access.mockResolvedValue(undefined)
})
afterEach(() => vi.unstubAllEnvs())
it('runs only read-only gh requests, inherits no injected token, and preserves partial GraphQL results', async () => {
  vi.stubEnv('GH_TOKEN', 'fixture')
  vi.stubEnv('GITHUB_TOKEN', 'fixture')
  vi.stubEnv('GH_DEBUG', 'api')
  start()
  reply(
    { data: { viewer: { login: 'alice' }, r0: ref, r1: null }, errors: [{ type: 'NOT_FOUND' }] },
    1,
    'private stderr',
  )
  const data = await load()
  expect(data.cliLogin).toBe('alice')
  expect(data.histories['demo/a'].commits).toHaveLength(1)
  expect(data.histories['demo/b'].error).toContain('权限')
  expect(gh.exec).toHaveBeenCalledTimes(3)
  for (const [path, args, options] of gh.exec.mock.calls) {
    expect(path).toMatch(/[/\\]gh(\.exe)?$/)
    expect(args.slice(0, 3)).toEqual(['api', '--hostname', 'github.com'])
    expect(['user', 'graphql']).toContain(args[3])
    expect(options.shell).toBe(false)
    expect(options.env.GH_PROMPT_DISABLED).toBe('1')
    for (const key of ['GH_DEBUG', 'GH_TOKEN', 'GITHUB_TOKEN'])
      expect(options.env[key]).toBeUndefined()
  }
})
it('never sends a private repository name when gh is logged out, and suppresses command errors', async () => {
  reply({}, 1, 'HTTP 401 fixture-secret')
  await expect(load()).rejects.toThrow('gh auth login')
  expect(gh.exec).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(gh.exec.mock.calls[0][1])).not.toContain('demo')
})
it('aborts a refresh that changes accounts mid-batch', async () => {
  start()
  reply({ data: { viewer: { login: 'bob' }, r0: ref, r1: ref } })
  await expect(load()).rejects.toThrow('账号已切换')
})
it('does not execute an arbitrary PATH fallback when the CLI is missing', async () => {
  gh.access.mockRejectedValue(new Error('missing'))
  await expect(load()).rejects.toThrow('未找到 GitHub CLI')
  expect(gh.exec).not.toHaveBeenCalled()
})
it('retries one transient failure but never retries an auth failure', async () => {
  reply({}, 1, 'HTTP 502')
  start()
  reply({ data: { viewer: { login: 'alice' }, r0: ref, r1: ref } })
  expect((await load()).cliLogin).toBe('alice')
  expect(gh.exec).toHaveBeenCalledTimes(4)
})
it('does not pass raw command output or private response content through IPC', async () => {
  reply({}, 1, 'fixture-secret')
  await expect(load()).rejects.toThrow(
    /^GitHub CLI 读取账号失败（退出码 1），请检查网络和仓库权限。$/,
  )
})
