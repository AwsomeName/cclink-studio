import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  isLegacyRepository,
  memoryRequest,
  previewRepository,
  type MemoryRequest,
} from '../../shared/personal-memory'
import { GitWorkspaceService } from '../git/git-workspace-service'
import { GitBackupService } from '../git-backup/git-backup-service'
import { GitExecutor } from '../git-backup/git-executor'
import { GitHubClient } from '../git-backup/github-client'
import { PersonalMemory } from './service'
import { MemoryStore, saveNote } from './store'
import { MemorySync } from './sync'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
let root: string
let service: PersonalMemory | undefined
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'memory-bare-'))
})
afterEach(async () => {
  try {
    service?.sync.stop()
    await service?.sync.drain()
  } finally {
    service = undefined
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
    expect(await stat(root).catch(() => null)).toBeNull()
  }
})

const a = 'tester/a',
  b = 'tester/b',
  c = 'tester/c'
const url = (name: string) => 'https://github.com/' + name + '.git'
function bare(name: string) {
  const path = join(root, name.split('/')[1] + '.git')
  const run = (args: string[], input?: string) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      input,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim()
  run(['init', '--bare', '--initial-branch=main', path])
  const git = (args: string[], input?: string) => run(['-C', path, ...args], input)
  const blob = git(['hash-object', '-w', '--stdin'], 'private diary')
  const tree = git(['mktree'], '100644 blob ' + blob + '\tdiary.md\n')
  const ident = 'Test <fixture@example.org> 1700000000 +0000'
  const main = git(
    ['hash-object', '-t', 'commit', '-w', '--stdin'],
    'tree ' + tree + '\nauthor ' + ident + '\ncommitter ' + ident + '\n\ndiary\n',
  )
  const seed = (branch: string) => git(['update-ref', 'refs/heads/' + branch, main])
  seed('main')
  return {
    path,
    main,
    seed,
    tip: (branch: string) =>
      git(['for-each-ref', '--format=%(objectname)', 'refs/heads/' + branch]),
    show: (branch: string, file = 'memory.json') => git(['show', branch + ':' + file]),
  }
}
async function fixture(orphan = false) {
  const repos = { [a]: bare(a), [b]: bare(b), [c]: bare(c) }
  // Replace the transport URL only. Git itself reads, writes and checks the refs.
  const run = GitExecutor.prototype.run
  const transport = vi.spyOn(GitExecutor.prototype, 'run').mockImplementation(function (
    this: GitExecutor,
    cwd,
    args,
  ) {
    return run.call(
      this,
      cwd,
      args.map((value) => {
        if (
          !value.startsWith('https://') ||
          !args.some((arg) => ['ls-remote', 'fetch', 'push'].includes(arg))
        )
          return value
        const repo = Object.entries(repos).find(([name]) => url(name) === value)
        if (!repo) throw Error('unexpected remote')
        return repo[1].path
      }),
    )
  })
  const diary = { remoteUrl: url('tester/my-space'), pendingRemoteUrl: url('tester/next-space') }
  const spaces = {
    getFixedSpaces: () => ({ personal: { workspacePath: root, diaryRootConfirmed: true } }),
    getSnapshot: async () => ({ sections: { 'personal-diary-sync': diary } }),
    listLocalWorkspaces: () => [],
  } as never
  const auth = { username: 'tester', token: 'fixture-only' }
  const login = vi.fn(() => auth.username)
  const backup = new GitBackupService(
    { getAll: () => ({ gitBackupUsername: auth.username }) } as never,
    spaces,
    { resolveCredential: () => auth } as never,
    {
      githubClientFactory: (token) =>
        new GitHubClient(token, async (input) => {
          const path = new URL(input).pathname
          if (path === '/user') return Response.json({ login: login() })
          if (path.startsWith('/repos/'))
            return Response.json({
              full_name: path.slice(7),
              private: true,
              permissions: { push: true },
            })
          throw Error('unexpected API request')
        }),
    },
  )
  const git = new GitWorkspaceService(spaces, {
    resolveAuthentication: async () => auth,
    assertPrivateRepository: backup.assertPrivateRepository.bind(backup),
  })
  const file = join(root, 'memory.json')
  const empty = randomUUID()
  const folder = await new MemoryStore(file).update((data) => {
    const folder = data.folders[0]
    data.folders.push({ ...folder, id: empty, name: '归档' })
    folder.github = true
    if (!orphan) data.github.destination = a
    saveNote(
      data,
      {
        folder: folder.id,
        title: '写作',
        text: '先写结论',
        enabled: true,
        workspace: null,
        agent: null,
        inject: false,
      },
      '手写',
    )
    return folder.id
  })
  // Drive background retries explicitly, even on a slow machine.
  vi.spyOn(MemorySync.prototype, 'start').mockImplementation(() => {})
  const memory = (service = new PersonalMemory(file, spaces, {
    gitWorkspaceService: git,
    gitBackupService: backup,
    agentBridge: null,
  }))
  const call = (input: MemoryRequest) => memory.handle(memoryRequest.parse(input), '', () => true)
  const view = async (input: MemoryRequest = { op: 'list' }) => {
    const result = await call(input)
    if (!('view' in result)) throw Error(JSON.stringify(result))
    return result.view
  }
  const sync = async () => {
    memory.sync.sync('github')
    await memory.sync.drain()
    return view()
  }
  const change = async (repository: string | null, deleteBranch = true, folders = [folder]) => {
    const data = await view()
    return view({
      op: 'githubRepo',
      revision: data.revision,
      previous: previewRepository(data, data) ?? null,
      target: repository ? { kind: 'existing', account: 'tester', repository } : null,
      folders: repository ? folders : [],
      deleteBranch,
    })
  }
  const retry = async (repository: string) =>
    view({ op: 'githubCleanup', revision: (await view()).revision, repository, action: 'retry' })
  const { branch } = await view()
  return { repos, branch, folder, empty, diary, login, transport, view, sync, change, retry, file }
}

it('keeps a foreign diary branch without a local receipt on unbind and retry', async () => {
  const f = await fixture()
  const repo = f.repos[a]
  repo.seed(f.branch)
  const failed = await f.sync()
  expect(failed.github.error).toContain('其他文件')
  expect(failed.github.head).toBeUndefined()
  expect(failed.github.attempts).toEqual([])
  await f.change(null)
  const saved = await new MemoryStore(f.file).read()
  expect(saved.pendingCleanup?.[0].error).toContain('缺少本机同步回执')
  await expect(f.retry(a)).rejects.toThrow('缺少本机同步回执')
  expect(repo.tip(f.branch)).toBe(repo.main)
  expect(repo.show(f.branch, 'diary.md')).toBe('private diary')
  expect(f.transport.mock.calls.some(([, args]) => args.includes('push'))).toBe(false)
}, 30000)

it('checks the token owner for binding, background upload, deletion and retry even when the token can write', async () => {
  const f = await fixture()
  const initial = await f.sync()
  const head = initial.github.head
  expect(head).toMatch(/^[a-f0-9]{40}$/)
  f.login.mockReturnValue('different-user')
  f.transport.mockClear()
  await expect(f.change(b)).rejects.toThrow('不一致')
  await f.view({ op: 'remove', revision: initial.revision, id: initial.entries[0].id })
  await service!.sync.drain()
  expect((await f.view()).github.error).toContain('账号')
  const unbound = await f.change(null)
  expect(unbound.pendingCleanup?.[0].error).toContain('账号')
  await expect(f.retry(a)).rejects.toThrow('账号')
  expect(f.transport).not.toHaveBeenCalled()
  expect(f.repos[a].tip(f.branch)).toBe(head)
  expect(JSON.parse(f.repos[a].show(f.branch))).toHaveLength(1)
}, 30000)

it('rechecks identity immediately before changes to either ref', async () => {
  const f = await fixture()
  f.login.mockReturnValueOnce('tester').mockReturnValueOnce('different-user')
  expect((await f.sync()).github.error).toContain('账号')
  expect(f.repos[a].tip(f.branch)).toBe('')
  const verified = await f.sync()
  expect(verified.github.head).toBeTruthy()
  f.login.mockReturnValueOnce('tester').mockReturnValueOnce('different-user')
  expect((await f.change(null)).pendingCleanup?.[0].error).toContain('账号')
  expect(f.repos[a].tip(f.branch)).toBe(verified.github.head)
}, 30000)

it('never treats an empty selection as proof that a retained remote snapshot is empty', async () => {
  const f = await fixture()
  const first = await f.sync()
  const second = await f.change(b, false)
  expect(first.github.copies).toHaveLength(1)
  expect(second.github.copies).toHaveLength(1)
  const back = await f.change(a, true, [f.empty])
  expect(back.github.error).toContain('未核实')
  expect(back.github.absentAt).toBeUndefined()
  expect(back.github.head).toBeUndefined()
  expect(back.pendingCleanup).toMatchObject([{ repository: b, waitingFor: a }])
  expect((await f.sync()).github.error).toContain('未核实')
  await expect(f.retry(b)).rejects.toThrow('尚未核实')
  expect(JSON.parse(f.repos[a].show(f.branch))).toHaveLength(1)
  expect(f.repos[b].tip(f.branch)).toBe(second.github.head)
  const empty = await f.change(c, false, [])
  expect(empty.github.absentAt).toEqual(expect.any(Number))
  expect(empty.github.head).toBeUndefined()
  expect(f.repos[c].tip(f.branch)).toBe('')
}, 30000)

it('preserves orphaned checkboxes for preview but never uploads to the inferred diary', async () => {
  const f = await fixture(true)
  const before = await f.sync()
  expect(isLegacyRepository(before)).toBe(true)
  expect(before.repository).toBeUndefined()
  expect(previewRepository(before, before)).toBe('tester/my-space')
  expect(before.folders[0].github).toBe(true)
  expect(f.transport).not.toHaveBeenCalled()
  const next = await f.change(c, false)
  expect(next.folders[0].github).toBe(true)
  expect(next.github.copies).toHaveLength(1)
  expect(JSON.parse(f.repos[c].show(f.branch))).toHaveLength(1)
}, 30000)

it('releases A for retry after B fails and C is verified, deleting only the receipted ref', async () => {
  const f = await fixture()
  const first = await f.sync()
  f.repos[b].seed(f.branch)
  const second = await f.change(b)
  expect(second.github.error).toContain('其他文件')
  expect(second.pendingCleanup?.[0].waitingFor).toBe(b)
  expect(f.repos[a].tip(f.branch)).toBe(first.github.head)
  const third = await f.change(c, false)
  expect(third.github.copies).toHaveLength(1)
  expect(third.pendingCleanup).toEqual([{ repository: a, head: first.github.head }])
  expect((await f.retry(a)).pendingCleanup).toBeUndefined()
  expect(f.repos[a].tip(f.branch)).toBe('')
  expect(f.repos[a].tip('main')).toBe(f.repos[a].main)
  expect(f.repos[b].show(f.branch, 'diary.md')).toBe('private diary')
  expect(f.repos[c].tip(f.branch)).toBe(third.github.head)
}, 30000)

it('excludes both diary URLs even when only a pending URL exists', async () => {
  const f = await fixture()
  const before = await f.view()
  expect(before.pendingPersonalRepository).toBe('tester/next-space')
  await expect(f.change('tester/my-space')).rejects.toThrow('独立于')
  await expect(f.change(url('TESTER/NEXT-space'))).rejects.toThrow('独立于')
  f.diary.remoteUrl = ''
  await expect(f.change('tester/next-space')).rejects.toThrow('独立于')
  expect(f.login).not.toHaveBeenCalled()
  expect(f.transport).not.toHaveBeenCalled()
  expect((await f.view()).github).toEqual(before.github)
}, 30000)
