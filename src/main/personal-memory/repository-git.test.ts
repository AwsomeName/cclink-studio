import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, rename, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isLegacyRepository, memoryRequest, type MemoryRequest } from '../../shared/personal-memory'
import { GitWorkspaceService } from '../git/git-workspace-service'
import { GitBackupService } from '../git-backup/git-backup-service'
import { GitExecutor } from '../git-backup/git-executor'
import { GitHubClient } from '../git-backup/github-client'
import { PersonalMemory } from './service'
import { MemoryStore, saveNote } from './store'
import { MemorySync } from './sync'

vi.mock('electron', () => ({ app: { getPath: () => root } }))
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
function bare(name: string, empty = false, format = 'sha1') {
  const path = join(root, name.split('/')[1] + '.git')
  const run = (args: string[], input?: string) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      input,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim()
  run(['init', '--bare', '--initial-branch=main', '--object-format=' + format, path])
  const git = (args: string[], input?: string) => run(['-C', path, ...args], input)
  const blob = git(['hash-object', '-w', '--stdin'], 'private diary')
  const tree = git(['mktree'], '100644 blob ' + blob + '\tdiary.md\n')
  const ident = 'Test <fixture@example.org> 1700000000 +0000'
  const main = git(
    ['hash-object', '-t', 'commit', '-w', '--stdin'],
    'tree ' + tree + '\nauthor ' + ident + '\ncommitter ' + ident + '\n\ndiary\n',
  )
  const seed = (branch: string) => git(['update-ref', 'refs/heads/' + branch, main])
  if (!empty) seed('main')
  return {
    path,
    git,
    main,
    seed,
    tip: (branch: string) =>
      git(['for-each-ref', '--format=%(objectname)', 'refs/heads/' + branch]),
    show: (branch: string, file = 'memory.json') => git(['show', branch + ':' + file]),
  }
}
async function fixture(orphan = false, emptyRemote = false, timer = false, format = 'sha1') {
  const repos = { [a]: bare(a, emptyRemote, format), [b]: bare(b), [c]: bare(c) }
  // Replace the transport URL only. Git itself reads, writes and checks the refs.
  const hooks: {
    beforePush?: (args: string[]) => Promise<void>
    afterPush?: () => Promise<void>
    beforeApi?: (path: string) => void
  } = {}
  const run = GitExecutor.prototype.run
  const transport = vi.spyOn(GitExecutor.prototype, 'run').mockImplementation(async function (
    this: GitExecutor,
    cwd,
    args,
    authentication,
  ) {
    if (args.includes('push')) await hooks.beforePush?.(args)
    const result = await run.call(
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
      authentication,
    )
    if (args.includes('push')) await hooks.afterPush?.()
    return result
  })
  const diary = {
    repository: undefined as string | undefined,
    remoteUrl: url('tester/my-space'),
    pendingRemoteUrl: url('tester/next-space'),
  }
  const diarySnapshot = vi.fn(async () => ({ sections: { 'personal-diary-sync': diary } }))
  const spaces = {
    getFixedSpaces: () => ({ personal: { workspacePath: root, diaryRootConfirmed: true } }),
    getWorkbenchSnapshot: diarySnapshot,
    listLocalWorkspaces: () => [],
  } as never
  const auth = { username: 'tester', token: 'fixture-only', id: 1 }
  const mutation = { revision: 1, pending: false, status: 'ready' }
  const ids: Record<string, number> = { [a]: 10, [b]: 20, [c]: 30 }
  const defaults: Record<string, string> = {}
  const login = vi.fn(() => auth.username)
  const hashRequests: string[] = []
  const internal = new Set<string>()
  const backup = new GitBackupService(
    { getAll: () => ({ gitBackupUsername: auth.username }) } as never,
    spaces,
    {
      resolveCredential: () => auth,
      getMutationState: () => mutation,
      getStatus: () => mutation,
    } as never,
    {
      githubClientFactory: (token) =>
        new GitHubClient(token, async (input) => {
          const path = new URL(input).pathname
          hooks.beforeApi?.(path)
          if (path === '/user') return Response.json({ login: login(), id: auth.id })
          if (path.endsWith('/hash-algorithm')) {
            hashRequests.push(path)
            return Response.json({
              hash_algorithm: path === '/repos/' + a + '/hash-algorithm' ? format : 'sha1',
            })
          }
          if (path.startsWith('/repos/'))
            return Response.json({
              full_name: path.slice(7),
              id: ids[path.slice(7)],
              visibility: internal.has(path.slice(7)) ? 'internal' : 'private',
              default_branch: defaults[path.slice(7)] ?? 'main',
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
    if (!orphan) {
      data.githubRepository = data.github.destination = a
      data.github.origin = 'independent'
      data.github.identity = { account: 'tester', accountId: 1, repositoryId: 10 }
    }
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
  if (!timer) vi.spyOn(MemorySync.prototype, 'start').mockImplementation(() => {})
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
  const preview = async (
    revision: number,
    repository?: string,
    parentId?: string,
    repositoryId?: number,
  ) => {
    const result = await call({
      op: 'githubPreview',
      revision,
      account: 'tester',
      repository,
      parentId,
      repositoryId,
    })
    if (!('githubPreview' in result)) throw Error(JSON.stringify(result))
    return result.githubPreview
  }
  const change = async (repository: string | null, deleteBranch = true, folders = [folder]) => {
    const data = await view()
    return view({
      op: 'githubRepo',
      previewId: repository ? (await preview(data.revision, repository)).id : undefined,
      revision: data.revision,
      previous: data.repository ?? null,
      target: repository ? { kind: 'existing', account: 'tester', repository } : null,
      folders: repository ? folders : [],
      deleteBranch,
    })
  }
  const retry = async (repository: string) =>
    view({ op: 'githubCleanup', revision: (await view()).revision, repository, action: 'retry' })
  const { branch } = await view()
  return {
    hooks,
    preview,
    hashRequests,
    internal,
    auth,
    mutation,
    ids,
    defaults,
    diarySnapshot,
    repos,
    branch,
    folder,
    empty,
    diary,
    login,
    transport,
    view,
    sync,
    change,
    retry,
    file,
  }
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
  expect(back.github.error).toBeUndefined()
  expect(back.github.absentAt).toBeUndefined()
  expect(back.github.head).not.toEqual(first.github.head)
  expect(back.github.copies).toEqual([])
  expect(back.pendingCleanup).toBeUndefined()
  expect(JSON.parse(f.repos[a].show(f.branch))).toHaveLength(0)
  expect(f.repos[b].tip(f.branch)).toBe('')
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
  expect(before.personalRepository).toBe('tester/my-space')
  await expect(
    f.view({
      op: 'githubRepo',
      revision: before.revision,
      previous: before.personalRepository!,
      target: null,
      deleteBranch: false,
      folders: [],
    }),
  ).rejects.toThrow('请重新预览')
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
  expect(third.pendingCleanup).toMatchObject([
    {
      repository: a,
      head: first.github.head,
      migration: { repository: c, head: third.github.head },
    },
  ])
  expect(third.pendingCleanup?.[0].waitingFor).toBeUndefined()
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

it('protects the default branch of an initially empty repository and rechecks the destination before retry', async () => {
  const f = await fixture(false, true)
  const first = await f.sync()
  const ref = 'refs/heads/' + f.branch
  expect(f.transport.mock.calls.find(([, args]) => args.includes('push'))?.[1]).toContain(
    '--force-with-lease=' + ref + ':',
  )
  expect(
    f.transport.mock.calls
      .filter(([, args]) => args.includes('push'))
      .every(([, , auth]) => auth?.token === 'fixture-only' && !!auth.assertCurrent),
  ).toBe(true)
  f.defaults[a] = f.branch
  expect(
    await service!.handle({ op: 'githubInspect', revision: first.revision }, '', () => true),
  ).toEqual({ defaultBranch: true })
  const next = await f.change(b)
  expect(next.pendingCleanup?.[0].error).toContain('默认分支')
  f.defaults[a] = 'main'
  f.repos[b].git(['update-ref', '-d', ref])
  await expect(f.retry(a)).rejects.toThrow('新仓')
  expect(f.repos[a].tip(f.branch)).toBe(first.github.head)
  f.repos[b].git(['update-ref', ref, next.github.head!])
  f.ids[b]++
  await expect(f.retry(a)).rejects.toThrow('身份')
  f.ids[b]--
  f.ids[a]++
  await expect(f.retry(a)).rejects.toThrow('身份')
  f.ids[a]--
  expect((await f.retry(a)).pendingCleanup).toBeUndefined()
  expect(f.repos[a].tip(f.branch)).toBe('')
}, 30000)

it('keeps exact ownership through unbind and rebind, refusing an external same-tree commit', async () => {
  const f = await fixture()
  const first = await f.sync()
  await f.change(null, false)
  const bound = await f.change(a, false, [])
  expect(bound.github.head).not.toBe(first.github.head)
  expect(JSON.parse(f.repos[a].show(f.branch))).toEqual([])
  await f.change(null, false)
  const git = f.repos[a].git
  const raw = git(['cat-file', 'commit', bound.github.head!])
  const other = git(['hash-object', '-w', '-t', 'commit', '--stdin'], raw + ' external\n')
  git(['update-ref', 'refs/heads/' + f.branch, other])
  expect((await f.change(a, false, [])).github.error).toContain('已被修改')
  expect((await f.change(null)).pendingCleanup?.[0].error).toContain('已被修改')
  expect(f.repos[a].tip(f.branch)).toBe(other)
}, 30000)

it('never dispatches a canceled snapshot, even when canceled inside the executor after origin checks', async () => {
  const f = await fixture()
  f.hooks.beforePush = async () => {
    delete f.hooks.beforePush
    const data = await f.view()
    await f.view({
      op: 'folder',
      folder: { ...data.folders[0], github: false },
      revision: data.revision,
    })
  }
  const final = await f.sync()
  expect(final.folders[0].github).toBe(false)
  expect(final.github.absentAt).toBeTruthy()
  expect(f.repos[a].tip(f.branch)).toBe('')
  expect(f.repos[a].git(['rev-list', '--all'])).toBe(f.repos[a].main)
}, 30000)

it('withdraws an already dispatched upload even when its receipt was lost', async () => {
  const f = await fixture()
  f.hooks.afterPush = async () => {
    delete f.hooks.afterPush
    const data = await f.view()
    expect(data.github.intent?.commit).toBe(f.repos[a].tip(f.branch))
    await f.view({
      op: 'folder',
      folder: { ...data.folders[0], github: false },
      revision: data.revision,
    })
    throw Error('lost response')
  }
  const final = await f.sync()
  expect(final.github.intent).toBeUndefined()
  expect(final.github.head).toBe(f.repos[a].tip(f.branch))
  expect(JSON.parse(f.repos[a].show(f.branch))).toEqual([])
}, 30000)

it('refuses an absent ref after tip read on upload and a changed tip before deletion', async () => {
  const f = await fixture()
  const first = await f.sync()
  const ref = 'refs/heads/' + f.branch
  f.hooks.beforePush = async (args) => {
    expect(args).toContain('--force-with-lease=' + ref + ':' + first.github.head)
    f.repos[a].git(['update-ref', '-d', ref])
  }
  await f.view({ op: 'remove', revision: first.revision, id: first.entries[0].id })
  await service!.sync.drain()
  expect((await f.view()).github.error).toBeTruthy()
  expect(f.repos[a].tip(f.branch)).toBe('')
  f.repos[a].git(['update-ref', ref, first.github.head!])
  f.hooks.beforePush = async () => {
    f.repos[a].seed(f.branch)
  }
  expect((await f.change(null)).pendingCleanup?.[0].error).toBeTruthy()
  expect(f.repos[a].tip(f.branch)).toBe(f.repos[a].main)
}, 30000)

it('requires the original account and repository through cleanup and retries, including same-name replacement', async () => {
  const f = await fixture()
  const first = await f.sync()
  f.hooks.beforeApi = (path) => {
    if (path === '/repos/' + b && f.repos[b].tip(f.branch)) {
      delete f.hooks.beforeApi
      Object.assign(f.auth, { username: 'bob', token: 'another-fixture', id: 2 })
    }
  }
  const next = await f.change(b)
  expect(next.github.identity).toEqual({ account: 'tester', accountId: 1, repositoryId: 20 })
  expect(next.pendingCleanup?.[0].identity).toEqual(first.github.identity)
  expect(next.pendingCleanup?.[0].error).toContain('账号')
  await expect(f.retry(a)).rejects.toThrow('账号')
  f.auth.username = 'tester'
  await expect(f.retry(a)).rejects.toThrow('身份')
  f.auth.id = 1
  f.mutation.pending = true
  await expect(f.retry(a)).rejects.toThrow('账号')
  expect(f.repos[a].tip(f.branch)).toBe(first.github.head)
  expect(f.repos[b].tip(f.branch)).toBe(next.github.head)
  f.mutation.pending = false
  expect((await f.retry(a)).pendingCleanup).toBeUndefined()
}, 30000)

it.each(['pending', 'revision', 'conflict'] as const)(
  'blocks credential %s at actual push dispatch and on delete',
  async (mode) => {
    const f = await fixture()
    const invalidate = async () => {
      if (mode === 'pending') f.mutation.pending = true
      else if (mode === 'revision') f.mutation.revision += 2
      else f.mutation.status = 'conflict'
    }
    f.hooks.beforePush = invalidate
    expect((await f.sync()).github.error).toContain('账号')
    expect(f.repos[a].tip(f.branch)).toBe('')
    delete f.hooks.beforePush
    f.mutation.pending = false
    f.mutation.status = 'ready'
    const verified = await f.sync()
    expect(verified.github.head).toBeTruthy()
    f.hooks.beforePush = invalidate
    expect((await f.change(null)).pendingCleanup?.[0].error).toContain('账号')
    expect(f.repos[a].tip(f.branch)).toBe(verified.github.head)
  },
  30000,
)

it('isolates new diary conflicts, excludes unavailable diary bindings and still unbinds locally', async () => {
  const f = await fixture()
  f.diary.pendingRemoteUrl = url(a)
  const conflict = await f.sync()
  expect(conflict.github.error).toContain('重合')
  expect(isLegacyRepository(conflict)).toBe(false)
  f.diarySnapshot.mockRejectedValue(Error('moved'))
  await expect(f.change(b)).rejects.toThrow('日记仓库')
  expect((await f.change(null, false)).repository).toBeUndefined()
  expect(f.repos[a].tip(f.branch)).toBe('')
})

it('rejects cleanup of an inferred diary and never releases a canceled migration through unrelated empty binding', async () => {
  const f = await fixture(true)
  await expect(f.change(b)).rejects.toThrow('推测')
  await f.change(a, false)
  f.repos[b].seed(f.branch)
  expect((await f.change(b)).pendingCleanup?.[0].waitingFor).toBe(b)
  const unbound = await f.change(null, false)
  expect(unbound.pendingCleanup?.[0].manual).toBe(true)
  const empty = await f.change(c, false, [])
  expect(empty.github.absentAt).toBeTruthy()
  await expect(f.retry(a)).rejects.toThrow('自行核对')
  expect(f.repos[a].tip(f.branch)).toBeTruthy()
  const ignored = await f.view({
    op: 'githubCleanup',
    repository: a,
    revision: empty.revision,
    action: 'ignore',
  })
  expect(ignored.pendingCleanup).toBeUndefined()
}, 30000)

it('stops uploads to same-name replacements after checking an empty repository', async () => {
  const f = await fixture(true)
  const first = await f.change(a, false, [])
  expect(first.github.absentAt).toBeTruthy()
  f.ids[a]++
  await f.view({
    op: 'folder',
    revision: first.revision,
    folder: { ...first.folders[0], github: true },
    github: a,
  })
  await service!.sync.drain()
  expect((await f.view()).github.error).toContain('身份')
  expect(f.repos[a].tip(f.branch)).toBe('')
})

it('shares the timer slot with manual switches, cleanup and unbind', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    const f = await fixture(false, false, true)
    let entered!: () => void, release!: () => void
    const start = new Promise<void>((resolve) => {
      entered = resolve
    })
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    f.hooks.beforePush = async () => {
      entered()
      await waiting
    }
    vi.advanceTimersByTime(5000)
    try {
      await start
      await expect(f.change(b)).rejects.toThrow('正在同步')
      await expect(f.change(null)).rejects.toThrow('正在同步')
      await expect(f.retry(b)).rejects.toThrow('正在同步')
    } finally {
      release()
    }
    await service!.sync.drain()
    expect(f.repos[a].tip(f.branch)).toBeTruthy()
  } finally {
    vi.useRealTimers()
  }
}, 30000)

it('uploads, reads and cleans a SHA-256 installation ref with exact leases', async () => {
  const f = await fixture(false, true, false, 'sha256')
  const first = await f.sync()
  expect(f.hashRequests).toContain('/repos/tester/a/hash-algorithm')
  expect(first.github.head).toMatch(/^[0-9a-f]{64}$/)
  await f.view({ op: 'remove', revision: first.revision, id: first.entries[0].id })
  await service!.sync.drain()
  expect(f.repos[a].show(f.branch)).toBe('[]')
  const next = await f.change(null)
  expect(next.pendingCleanup).toBeUndefined()
  expect(f.repos[a].tip(f.branch)).toBe('')
}, 30000)

it('persists intent before deleting and resumes safely after the local completion write fails', async () => {
  const f = await fixture()
  const first = await f.sync()
  const backup = f.file + '.previous'
  f.hooks.afterPush = async () => {
    delete f.hooks.afterPush
    await rename(f.file, backup)
    await mkdir(f.file)
  }
  const result = await f.change(null)
  expect(result.pendingCleanup?.[0].head).toBe(first.github.head)
  expect(f.repos[a].tip(f.branch)).toBe('')
  await rm(f.file, { recursive: true })
  await rename(backup, f.file)
  const restored = await new MemoryStore(f.file).read()
  expect(restored.pendingCleanup?.[0].identity).toEqual(first.github.identity)
  f.transport.mockClear()
  expect((await f.retry(a)).pendingCleanup).toBeUndefined()
  expect(f.transport.mock.calls.some(([, args]) => args.includes('push'))).toBe(false)
}, 30000)

it('reconciles a lost withdrawal even if reselecting the folder matches the previous local manifest', async () => {
  const f = await fixture()
  const first = await f.sync()
  f.hooks.afterPush = async () => {
    delete f.hooks.afterPush
    expect(f.repos[a].show(f.branch)).toBe('[]')
    const data = await f.view()
    await f.view({ op: 'folder', revision: data.revision, folder: first.folders[0], github: a })
    throw Error('lost response')
  }
  await f.view({
    op: 'folder',
    revision: first.revision,
    folder: { ...first.folders[0], github: false },
  })
  await service!.sync.drain()
  const final = await f.view()
  expect(final.github.intent).toBeUndefined()
  expect(final.github.head).toBe(f.repos[a].tip(f.branch))
  expect(final.github.head).not.toBe(first.github.head)
  expect(JSON.parse(f.repos[a].show(f.branch))).toHaveLength(1)
}, 30000)

it('rejects a full account replacement and a credential change while binding, before updating local state', async () => {
  const f = await fixture()
  f.hooks.beforeApi = (path) => {
    if (path === '/repos/' + b) f.mutation.revision += 2
  }
  await expect(f.change(b)).rejects.toThrow('账号')
  delete f.hooks.beforeApi
  Object.assign(f.auth, { username: 'bob', token: 'bob-fixture', id: 2 })
  await expect(f.change(b)).rejects.toThrow('账号')
  expect((await f.view()).repository).toBe(a)
  expect(f.transport).not.toHaveBeenCalled()
  expect((await f.sync()).github.error).toContain('账号')
  expect(f.repos[a].tip(f.branch)).toBe('')
})

it('pins account and repository through the first preview, manual URL check and legacy migration', async () => {
  const f = await fixture(true)
  const { revision } = await f.view()
  const account = await f.preview(revision)
  expect(account.accountId).toBe(1)
  const manual = await f.preview(revision, url(b), account.id)
  expect(manual.repositoryId).toBe(20)
  const bind = (previewId?: string) =>
    f.view({
      op: 'githubRepo',
      revision,
      previewId,
      previous: null,
      folders: [f.folder],
      deleteBranch: false,
      target: { kind: 'existing', account: 'tester', repository: url(b) },
    })
  await expect(bind()).rejects.toThrow('重新预览')
  await expect(bind(account.id)).rejects.toThrow('重新预览')
  f.ids[b] = 77
  await expect(f.preview(revision, b, account.id, 77)).rejects.toThrow('身份')
  await expect(f.preview(revision, b, account.id, 20)).rejects.toThrow('身份')
  await expect(bind(manual.id)).rejects.toThrow('身份')
  f.ids[b] = 20
  f.auth.id = 2
  await expect(f.preview(revision, b, account.id)).rejects.toThrow('身份')
  await expect(bind(manual.id)).rejects.toThrow('身份')
  await expect(
    f.view({
      op: 'githubRepo',
      revision,
      previewId: account.id,
      previous: null,
      folders: [f.folder],
      deleteBranch: false,
      target: { kind: 'create', account: 'tester', repository: 'b' },
    }),
  ).rejects.toThrow('身份')
  f.auth.id = 1
  f.mutation.revision += 2
  await expect(bind(manual.id)).rejects.toThrow('重新预览')
  expect((await f.view()).repository).toBeUndefined()
  expect(f.transport).not.toHaveBeenCalled()
  const confirmed = await f.change(b, false)
  expect(confirmed.github.identity).toEqual({ account: 'tester', accountId: 1, repositoryId: 20 })
  expect(confirmed.github.copies).toHaveLength(1)
}, 30000)

it('rejects an internal repository on preview, confirmation and subsequent upload', async () => {
  const f = await fixture()
  const { revision } = await f.view()
  const preview = await f.preview(revision, b)
  f.internal.add(b)
  await expect(f.preview(revision, b)).rejects.toThrow('私有仓库')
  await expect(
    f.view({
      op: 'githubRepo',
      revision,
      previous: a,
      previewId: preview.id,
      target: { kind: 'existing', account: 'tester', repository: b },
      folders: [f.folder],
      deleteBranch: true,
    }),
  ).rejects.toThrow('私有仓库')
  f.internal.add(a)
  expect((await f.sync()).github.error).toContain('私有仓库')
  expect(f.transport).not.toHaveBeenCalled()
})

it.each([
  ['remoteUrl', 'git@github.com:TESTER/a'],
  ['remoteUrl', 'git@github.com:tester/a.git'],
  ['pendingRemoteUrl', 'ssh://git@github.com/tester/a.git'],
  ['pendingRemoteUrl', 'ssh://git@github.com/TESTER/a'],
  ['repository', 'Tester/A'],
] as const)('excludes %s %s both at admission and before upload', async (field, address) => {
  const f = await fixture()
  f.diary[field] = address
  await expect(f.preview((await f.view()).revision, a)).rejects.toThrow('独立于')
  expect((await f.sync()).github.error).toContain('重合')
  expect(f.transport).not.toHaveBeenCalled()
  f.diary[field] = address.replace(/\/a/i, '/b')
  await expect(f.change(b)).rejects.toThrow('独立于')
  expect((await f.view()).repository).toBe(a)
})

it('refuses a renamed source masquerading as a different destination before any binding change', async () => {
  const f = await fixture()
  f.ids[b] = f.ids[a]
  const before = await f.view()
  await expect(f.change(b)).rejects.toThrow('身份相同')
  expect((await f.view()).revision).toBe(before.revision)
  expect((await f.view()).github).toEqual(before.github)
  expect(f.transport).not.toHaveBeenCalled()
})

it('does not accept orphaned child previews after evicting a picker', async () => {
  const f = await fixture()
  const { revision } = await f.view()
  const parent = await f.preview(revision)
  const child = await f.preview(revision, b, parent.id)
  for (let i = 0; i < 63; i++) await f.preview(revision)
  await expect(f.preview(revision, b, parent.id)).rejects.toThrow('重新预览')
  await expect(
    f.view({
      op: 'githubRepo',
      revision,
      previewId: child.id,
      previous: a,
      deleteBranch: true,
      target: { kind: 'existing', account: 'tester', repository: b },
      folders: [f.folder],
    }),
  ).rejects.toThrow('重新预览')
  expect((await f.view()).repository).toBe(a)
  expect(f.transport).not.toHaveBeenCalled()
})

it('checks the destination after reading the source and invalidates stale success when it changes', async () => {
  const f = await fixture()
  const first = await f.sync()
  const ref = 'refs/heads/' + f.branch
  f.hooks.beforeApi = (path) => {
    if (path === '/repos/' + a && f.repos[b].tip(f.branch)) {
      delete f.hooks.beforeApi
      f.repos[b].git(['update-ref', '-d', ref])
    }
  }
  const broken = await f.change(b)
  expect(broken.github.error).toContain('新仓')
  expect(broken.pendingCleanup?.[0].waitingFor).toBe(b)
  expect(f.repos[a].tip(f.branch)).toBe(first.github.head)
  const restored = await new MemoryStore(f.file).read()
  expect(restored.pendingCleanup?.[0].waitingFor).toBe(b)
  f.repos[b].git(['update-ref', ref, broken.github.head!])
  f.diary.pendingRemoteUrl = 'ssh://git@ssh.github.com:443/tester/b.git'
  await expect(f.retry(a)).rejects.toThrow('重合')
  expect(f.repos[a].tip(f.branch)).toBe(first.github.head)
  f.diary.pendingRemoteUrl = ''
  const verified = await f.sync()
  expect(verified.github.error).toBeUndefined()
  expect(verified.pendingCleanup?.[0].waitingFor).toBeUndefined()
  expect((await f.retry(a)).pendingCleanup).toBeUndefined()
  expect(f.repos[a].tip(f.branch)).toBe('')
}, 30000)

it.each([true, false])(
  'rebinds a retained but manually removed ref without reusing its receipts (empty=%s)',
  async (empty) => {
    const f = await fixture()
    const first = await f.sync()
    await f.change(b, false)
    f.repos[a].git(['update-ref', '-d', 'refs/heads/' + f.branch, first.github.head!])
    const rebound = await f.change(a, false, empty ? [f.empty] : [f.folder])
    expect(rebound.github.error).toBeUndefined()
    expect(rebound.github.retainedHead).toBeUndefined()
    expect(rebound.github.copies).toHaveLength(empty ? 0 : 1)
    if (empty) {
      expect(rebound.github.absentAt).toBeTruthy()
      expect(f.repos[a].tip(f.branch)).toBe('')
    } else expect(rebound.github.head).toBe(f.repos[a].tip(f.branch))
  },
  30000,
)

it('blocks the reverse diary binding at rest and during admission, then releases the old name', async () => {
  const f = await fixture()
  await expect(service!.assertDiaryDestination(['TESTER/A'])).rejects.toThrow('独立日记仓库')
  let entered!: () => void, release!: () => void
  const lookup = new Promise<void>((resolve) => {
    entered = resolve
  })
  const resume = new Promise<void>((resolve) => {
    release = resolve
  })
  f.hooks.beforePush = async () => {
    entered()
    await resume
  }
  const changing = f.change(b, false)
  try {
    await lookup
    await expect(service!.assertDiaryDestination([b])).rejects.toThrow('独立日记仓库')
    await service!.assertDiaryDestination([c])
  } finally {
    release()
  }
  await changing
  await service!.assertDiaryDestination([a])
  await expect(service!.assertDiaryDestination([b])).rejects.toThrow('独立日记仓库')
}, 30000)
