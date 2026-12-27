import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { MemoryStore, editLibrary, saveNote } from './store'
import { MemoryAgent } from './agent'
import { MemorySync } from './sync'
import { PersonalMemory } from './service'
import { syncMemoryBranch, digest, type MemoryExport } from '../git/memory-branch'
import { GitExecutor } from '../git-backup/git-executor'
import { GitBackupService } from '../git-backup/git-backup-service'
import { GitHubClient } from '../git-backup/github-client'
import { CredentialService } from '../credentials/credential-service'
import { PlaintextCredentialStore } from '../credentials/plaintext-credential-store'
import { SettingsService } from '../settings/settings-service'
import {
  remaining,
  memoryRequest,
  type RepositoryChange,
  type MemoryRequest,
  projectMemory,
  address,
  type Draft,
  type Deployment,
} from '../../shared/personal-memory'
import type { MemoryAccount } from './cloudflare'
vi.mock('electron', () => ({ app: { getPath: () => root } }))
let root: string, file: string, store: MemoryStore
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'memory-tests-'))
  file = join(root, 'data.json')
  store = new MemoryStore(file)
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
const draft = (folder: string, text = '周报先写结论'): Draft => ({
  title: '写作',
  text,
  folder,
  enabled: true,
  workspace: null,
  agent: null,
  inject: false,
})
it('serializes initial creation, preserves source and rejects stale edits and damaged files', async () => {
  const [a, b] = await Promise.all([store.read(), store.read()])
  expect(a.installation).toBe(b.installation)
  const input = {
    op: 'save' as const,
    revision: a.revision,
    draft: draft(a.folders[0].id),
    file: 'notes.md',
  }
  await store.update((s) => editLibrary(s, input))
  await expect(store.update((s) => editLibrary(s, input))).rejects.toThrow(/变化/)
  const persisted = await new MemoryStore(file).read()
  expect(persisted.entries[0].source).toContain('notes.md')
  expect(persisted.folders[0]).toMatchObject({ github: false, cloudflare: false, search: false })
  await expect(
    store.update((s) => saveNote(s, draft(s.folders[0].id, 'password: example'), '手写')),
  ).rejects.toThrow()
  await writeFile(file, '{')
  await expect(new MemoryStore(file).read()).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe('{')
})
it('scopes search and injection to a verified run, revokes on edit and never restores disabled injection', async () => {
  const agent = new MemoryAgent(
    store,
    async (path) => path,
    () => true,
  )
  const turn = { conversation: 'c', run: 'r', root: 'A', agent: 'codex' as const }
  const ctx = {
    conversationId: 'c',
    agentRunId: 'r',
    trustedWorkspace: { kind: 'local' as const, rootPath: 'A', workspaceKey: 'A' },
  }
  await store.update((s) => {
    const f = s.folders[0]
    f.search = true
    saveNote(s, { ...draft(f.id), workspace: 'A', agent: 'codex', inject: true }, '手写')
    saveNote(s, { ...draft(f.id, '周报仅搜索'), workspace: 'A' }, '手写')
    saveNote(
      s,
      { ...draft(f.id, '周报长文' + '字'.repeat(3600)), inject: true, workspace: 'A' },
      '手写',
    )
  })
  const result = await agent.prepare(turn, 'c', '记住，先写结论')
  expect(agent.review('c', 'r', 'A')?.text).toBe('先写结论')
  expect(agent.review('c', 'r', 'B')).toBeUndefined()
  expect((await store.read()).entries).toHaveLength(3)
  expect(result.prompt).toContain('周报先写结论')
  expect(result.prompt).not.toContain('仅搜索')
  expect((await store.read()).uses.some((e) => e.mode === '预算省略')).toBe(true)
  expect(await agent.execute('personal_memory_search', { query: '周报' }, ctx)).toHaveLength(3)
  expect(agent.isVisible({ ...ctx, agentRunId: 'stale' })).toBe(false)
  expect(agent.isVisible({ ...ctx, ownerExecutionId: 'bot' })).toBe(false)
  const other = await agent.prepare({ ...turn, root: 'B' }, 'c', '周报')
  expect(other.reset).toBe(true)
  expect(other.prompt).not.toContain('周报')
  expect(
    await agent.execute(
      'personal_memory_search',
      { query: '周报' },
      { ...ctx, trustedWorkspace: { ...ctx.trustedWorkspace, rootPath: 'B' } },
    ),
  ).toEqual([])
  expect((await agent.prepare({ ...turn, agent: 'claude-local' }, 'c', '')).prompt).not.toContain(
    '先写结论',
  )
  for (const search of [false, true])
    await store.update((s) =>
      editLibrary(s, { op: 'folder', revision: s.revision, folder: { ...s.folders[0], search } }),
    )
  expect((await agent.prepare(turn, 'c', '')).prompt).toBe('')
  agent.end('c', 'r')
  await expect(agent.execute('personal_memory_search', { query: '周报' }, ctx)).rejects.toThrow()
})
const d: Deployment = {
  step: 5,
  existing: false,
  domain: 'example',
  name: 'studio-memory-' + 'a'.repeat(24),
  account: 'a'.repeat(32),
  email: 'user@example.org',
}
it('isolates four combinations, recovers lost upload receipts and prioritizes a removal on restart', async () => {
  await store.update((s) => {
    s.deploy = d
    s.githubRepository = 'team/repo'
    for (const [github, cloudflare] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ]) {
      const folder = {
        id: crypto.randomUUID(),
        name: String(github) + String(cloudflare),
        github,
        cloudflare,
        search: false,
      }
      editLibrary(s, {
        op: 'folder',
        revision: s.revision,
        folder,
        github: 'team/repo',
        cloudflare: address(d),
      })
      saveNote(s, draft(folder.id, folder.name), '本机路径')
    }
  })
  const data = await store.read()
  expect(projectMemory(data, 'github').map((e) => e.text)).toEqual(['truetrue', 'truefalse'])
  expect(projectMemory(data, 'cloudflare').map((e) => e.text)).toEqual(['truetrue', 'falsetrue'])
  const upload = vi
    .fn(async (_d: Deployment, _rev: number, body: string) => {
      expect(body).not.toContain('本机路径')
    })
    .mockRejectedValueOnce(Error('offline'))
  const git = vi.fn(async () => 'a'.repeat(40))
  const host = {
    gitWorkspaceService: {
      deleteMemoryBranch: vi.fn(),
      exportMemory: git,
      memoryRepository: async () => undefined,
    },
    cloudService: { memoryAccount: () => ({ publish: upload }) as unknown as MemoryAccount },
  }
  let sync = new MemorySync(store, host)
  sync.sync()
  await sync.drain()
  expect((await store.read()).github.copies).toHaveLength(2)
  expect((await store.read()).cloudflare.error).toBeTruthy()
  await store.update((s) =>
    editLibrary(s, {
      op: 'remove',
      revision: s.revision,
      id: s.entries.find((e) => e.text === 'falsetrue')!.id,
    }),
  )
  expect(remaining(await store.read(), 'cloudflare').remove).toHaveLength(1)
  const restored = new MemoryStore(file)
  sync = new MemorySync(restored, host)
  sync.sync()
  await sync.drain()
  expect(git).toHaveBeenCalledTimes(1)
  expect(upload.mock.calls[1][2]).toBe('[]')
  expect(upload.mock.calls[2][2]).not.toContain('falsetrue')
  expect((await restored.read()).cloudflare.copies).toHaveLength(1)
  expect(remaining(await restored.read(), 'cloudflare')).toEqual({ remove: [], send: [] })
})
it('uses the shared Git engine, verifies a dedicated branch, handles a lost receipt and leaves diary history alone', async () => {
  const repo = join(root, 'repo')
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim()
  git('init', '--initial-branch=main', repo)
  git(
    '-C',
    repo,
    '-c',
    'user.name=fixture',
    '-c',
    'user.email=a@example.org',
    'commit',
    '--allow-empty',
    '-m',
    'diary',
  )
  const main = git('-C', repo, 'rev-parse', 'main')
  const input = {
    repository: 'test/notes',
    branch: 'studio-memory-' + 'a'.repeat(16),
    body: '[{"title":"写作"}]',
    attempts: [] as string[],
    valid: () => true,
  }
  const ctx = { runner: new GitExecutor({ isolatedConfig: true, askPassDirectory: root }) }
  const head = await syncMemoryBranch(input, repo, ctx)
  expect(git('-C', repo, 'show', input.branch + ':memory.json')).toBe(input.body)
  await expect(syncMemoryBranch({ ...input, body: '[]' }, repo, ctx)).rejects.toThrow(/远端/)
  const next = await syncMemoryBranch(
    { ...input, attempts: [digest(input.body)], body: '[]' },
    repo,
    ctx,
  )
  expect(next).not.toBe(head)
  expect(git('-C', repo, 'show', input.branch + ':memory.json')).toBe('[]')
  expect(git('-C', repo, 'rev-parse', 'main')).toBe(main)
}, 120000)

it('uses one store for direct saves and proposals without granting search or sync', async () => {
  const agent = new MemoryAgent(
    store,
    async (p) => p,
    () => true,
  )
  await agent.prepare(
    { conversation: 'c', run: 'r', root: 'A', agent: 'opencode' },
    'c',
    '记住，先写结论',
  )
  const c = {
    permissionMode: 'full' as const,
    agentBackend: 'opencode' as const,
    browserAttachment: true as const,
    conversationId: 'c',
    agentRunId: 'r',
    confirmationGranted: true,
    backendToolNames: ['personal_memory_save'],
    trustedWorkspace: {
      kind: 'local' as const,
      rootPath: 'A',
      workspaceKey: 'A',
      fullLocalAccess: true as const,
    },
  }
  expect(agent.isVisible({ ...c, browserAttachment: undefined, forceVisibleBrowser: true })).toBe(
    false,
  )
  const save = (text: string) => agent.execute('personal_memory_save', { text }, c)
  await expect(
    agent.execute('personal_memory_save', { text: '先写结论' }, { ...c, permissionMode: 'auto' }),
  ).rejects.toThrow()
  await expect(save('token=demo')).rejects.toThrow()
  expect(await save('先写结论')).toMatchObject({ saved: true, searchable: false })
  await save('先写结论')
  expect(agent.review('c', 'r', 'A')).toBeUndefined()
  expect((await store.read()).entries).toMatchObject([
    { text: '先写结论', workspace: 'A', inject: false, source: 'Agent' },
  ])
  agent.end('c', 'r')
  await expect(save('结束后')).rejects.toThrow()
})

const oldRepo = 'alice/my-space'
const newRepo = 'alice/my-memory'
const head = 'a'.repeat(40)
const change: RepositoryChange = {
  op: 'githubRepo',
  revision: 1,
  previous: oldRepo,
  target: { kind: 'create', account: 'alice', repository: 'my-memory' },
  folders: [],
  deleteBranch: true,
}
async function legacy(explicit = false) {
  return store.update((s) => {
    const f = s.folders[0]
    f.github = f.search = f.cloudflare = true
    saveNote(s, { ...draft(f.id), inject: true }, '手写')
    const note = s.entries[0]
    if (explicit) s.githubRepository = oldRepo
    s.github = {
      destination: oldRepo,
      copies: [{ id: note.id, version: 1, at: 1 }],
      pending: [note.id],
      error: '旧错误',
      head,
      attempts: ['a'.repeat(64)],
    }
    s.cloudflare = {
      destination: address(d),
      copies: [...s.github.copies],
      pending: [],
      attempts: [],
    }
    return f.id
  })
}
function fixture(personal: string | null = oldRepo, accountService?: GitBackupService) {
  const git = {
    exportMemory: vi.fn(async (input: MemoryExport) =>
      input.body === '[]' && !input.head ? null : 'b'.repeat(40),
    ),
    deleteMemoryBranch: vi.fn(async () => {}),
    memoryRepository: async () =>
      personal
        ? { repository: personal, root: '/space', url: 'https://github.com/' + personal }
        : undefined,
  }
  const backup = {
    getAccountStatus: vi.fn(async () => ({
      tokenConfigured: true,
      username: 'alice',
      gitAvailable: true,
      gitVersion: null,
      connected: false,
    })),
    createPrivateRepository: vi.fn(async () => ({
      success: true,
      fullName: newRepo,
      cloneUrl: 'https://github.com/' + newRepo + '.git',
    })),
    assertPrivateRepository: vi.fn(async () => ({ fullName: newRepo })),
  }
  const service = new PersonalMemory(file, { listLocalWorkspaces: () => [] } as never, {
    gitWorkspaceService: git,
    gitBackupService: accountService ?? backup,
    agentBridge: null,
  })
  const call = (input: MemoryRequest) => service.handle(memoryRequest.parse(input), '', () => true)
  const view = async (input: MemoryRequest = { op: 'list' }) => {
    const result = await call(input)
    if (!('view' in result)) throw Error(JSON.stringify(result))
    return result.view
  }
  return { ...git, ...backup, view, call, sync: service.sync }
}

it.each([oldRepo, null])(
  'never defaults to a personal repository (%s), verifies an existing private URL and syncs only after selection',
  async (personal) => {
    const f = fixture(personal)
    try {
      const before = await f.view()
      expect(before.repository).toBeUndefined()
      expect(before.personalRepository).toBe(personal ?? undefined)
      const folder = { ...before.folders[0], github: true }
      expect(await f.call({ op: 'folder', revision: 1, folder, github: oldRepo })).toHaveProperty(
        'error',
      )
      const bind = (repository: string) =>
        f.call({
          ...change,
          previous: null,
          deleteBranch: false,
          target: { kind: 'existing', account: 'alice', repository },
        })
      for (const bad of [
        'https://tok@github.com/a/b',
        'http://github.com/user/repo',
        'https://github.com:8888/a/b',
        'alice/../repo',
        'alice/notes.git.git',
        ...(personal ? ['ALICE/My-Space.git'] : []),
      ]) {
        expect(await bind(bad)).toHaveProperty('error')
      }
      expect(f.assertPrivateRepository).not.toHaveBeenCalled()
      expect(await bind('https://github.com/alice/my-memory.git')).toMatchObject({
        view: { repository: newRepo, githubRepository: newRepo },
      })
      expect(f.assertPrivateRepository).toHaveBeenCalledWith(
        'https://github.com/alice/my-memory.git',
        undefined,
        'alice',
      )
      expect(f.createPrivateRepository).not.toHaveBeenCalled()
      await f.view({ op: 'save', revision: 2, draft: draft(folder.id) })
      await f.sync.drain()
      expect(f.exportMemory).toHaveBeenCalledOnce()
      expect(f.exportMemory).toHaveBeenCalledWith(
        expect.objectContaining({ body: '[]', repository: newRepo }),
      )
      expect((await f.view()).github.absentAt).toEqual(expect.any(Number))
      await f.view({ op: 'folder', revision: 3, folder, github: newRepo })
      await f.sync.drain()
      expect(f.exportMemory).toHaveBeenCalledWith(expect.objectContaining({ repository: newRepo }))
    } finally {
      f.sync.stop()
    }
  },
)

it('detaches the pinned legacy destination with exclusive creation, fresh receipts and a verified upload before cleanup', async () => {
  const id = await legacy()
  const f = fixture('alice/changed-diary')
  try {
    const before = await f.view()
    expect(before.repository).toBe(oldRepo)
    expect(before.githubRepository).toBeUndefined()
    let resume!: () => void
    const waiting = new Promise<void>((resolve) => {
      resume = resolve
    })
    f.exportMemory.mockImplementationOnce(async () => {
      await waiting
      return 'b'.repeat(40)
    })
    const pending = f.view({ ...change, folders: [id] })
    await vi.waitFor(() => expect(f.exportMemory).toHaveBeenCalledOnce())
    const during = await f.view()
    expect(during.githubProgress?.stage).toBe(2)
    expect(during.github.copies).toEqual([])
    expect(during.github.error).toBeUndefined()
    expect(during.github.head).toBeUndefined()
    expect(during.github.attempts).not.toContain('a'.repeat(64))
    expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
    expect(await f.call(change)).toHaveProperty('error')
    f.sync.sync('github')
    resume()
    const after = await pending
    expect(f.createPrivateRepository).toHaveBeenCalledWith('my-memory', true, 'alice')
    expect(f.assertPrivateRepository).toHaveBeenCalledBefore(f.exportMemory)
    expect(f.exportMemory).toHaveBeenCalledOnce()
    expect(f.exportMemory).toHaveBeenCalledWith(
      expect.objectContaining({
        repository: newRepo,
        branch: before.branch,
        head: undefined,
        body: JSON.stringify(projectMemory(before, 'github')),
      }),
    )
    expect(f.deleteMemoryBranch).toHaveBeenCalledWith(
      expect.objectContaining({ repository: oldRepo, head, branch: before.branch }),
    )
    expect(after.pendingCleanup).toBeUndefined()
    expect(after.github).toMatchObject({
      destination: newRepo,
      head: 'b'.repeat(40),
      pending: [],
      attempts: [],
      copies: [{ id: before.entries[0].id }],
    })
    expect(after.github.copies[0].at).toBeGreaterThan(1)
    expect(after.folders).toEqual(before.folders)
    expect(after.cloudflare).toEqual(before.cloudflare)
  } finally {
    f.sync.stop()
  }
})

it('respects an adjusted folder preview and the keep-branch choice for an explicit shared binding', async () => {
  await legacy(true)
  const id = crypto.randomUUID()
  await store.update((s) => {
    s.folders.push({ id, name: '项目', github: false, cloudflare: false, search: false })
    saveNote(s, draft(id, '只上传项目'), '手写')
  })
  const f = fixture()
  try {
    const result = await f.view({
      ...change,
      target: { kind: 'existing', account: 'alice', repository: newRepo },
      folders: [id],
      deleteBranch: false,
    })
    expect(result.folders.map((x) => x.github)).toEqual([false, true])
    expect(result.github.copies.map((x) => x.id)).toEqual([result.entries[0].id])
    expect(f.createPrivateRepository).not.toHaveBeenCalled()
    expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
    expect(result.pendingCleanup).toBeUndefined()
  } finally {
    f.sync.stop()
  }
})

it('keeps the source byte-for-byte unchanged on rejected targets, collisions, missing permissions and stale previews', async () => {
  await legacy()
  const before = await readFile(file, 'utf8')
  const f = fixture()
  try {
    const existing = (repository: string) =>
      f.call({ ...change, target: { kind: 'existing', account: 'alice', repository } })
    expect(await existing('Alice/MY-SPACE')).toHaveProperty('error')
    expect(await f.call({ ...change, revision: 2 })).toHaveProperty('error')
    expect(await f.call({ ...change, folders: [crypto.randomUUID()] })).toHaveProperty('error')
    expect(f.createPrivateRepository).not.toHaveBeenCalled()
    f.createPrivateRepository.mockResolvedValueOnce({ success: false, fullName: '', cloneUrl: '' })
    expect(await f.call(change)).toHaveProperty('error')
    f.assertPrivateRepository.mockRejectedValueOnce(Error('private details'))
    expect(await existing(newRepo)).toEqual({ error: '请核对私有仓库、写入权限与网络' })
    f.assertPrivateRepository.mockResolvedValueOnce({ fullName: 'alice/redirect' })
    expect(await existing(newRepo)).toHaveProperty('error')
    expect(f.exportMemory).not.toHaveBeenCalled()
    expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
    expect(await readFile(file, 'utf8')).toBe(before)
    expect(memoryRequest.safeParse({ ...change, branch: 'main' }).success).toBe(false)
  } finally {
    f.sync.stop()
  }
})

it.each([
  'clear',
  'switch',
  'replace token',
  'clear and restore',
  'replace credential',
  'remove and restore credential',
  'replace and restore credential',
  'clear and restore credentials',
  'reload credentials',
  'credential removal in flight',
])(
  'cancels creation without changing memory if the account changes during the name lookup (%s)',
  async (mutation) => {
    const folder = await legacy()
    const before = await readFile(file, 'utf8')
    const disk = new PlaintextCredentialStore()
    const credentials = new CredentialService(disk)
    const settings = new SettingsService(credentials)
    await settings.loadState()
    let startLookup!: () => void
    const lookupStarted = new Promise<void>((resolve) => {
      startLookup = resolve
    })
    let finishLookup!: (response: Response) => void
    const lookup = new Promise<Response>((resolve) => {
      finishLookup = resolve
    })
    const post = vi.fn()
    const backup = new GitBackupService(settings, {} as never, credentials, {
      gitClient: { detect: async () => ({ available: true, version: 'test' }) } as never,
      githubClientFactory: (token) =>
        new GitHubClient(token, async (url, init) => {
          const path = new URL(url).pathname
          if (path === '/user') return Response.json({ login: 'tester' })
          if (path === '/repos/tester/my-memory' && init?.method === 'GET') {
            startLookup()
            return lookup
          }
          if (path === '/user/repos' && init?.method === 'POST') post()
          throw Error('Unexpected GitHub request')
        }),
    })
    const account = { username: 'tester', token: 'initial-token' }
    expect((await backup.saveAccount(account)).success).toBe(true)
    const create = vi.spyOn(backup, 'createPrivateRepository')
    const f = fixture(oldRepo, backup)
    const setToken = (token: string) =>
      credentials.setCredential({ id: 'git:github', kind: 'token', fields: { token } })
    let releaseWrite: (() => void) | undefined
    let removal: Promise<unknown> | undefined
    try {
      const result = f.call({
        ...change,
        folders: [folder],
        target: { kind: 'create', account: 'tester', repository: 'my-memory' },
      })
      await lookupStarted
      if (mutation === 'clear' || mutation === 'clear and restore') {
        expect((await backup.clearAccount()).success).toBe(true)
        if (mutation === 'clear and restore')
          expect((await backup.saveAccount(account)).success).toBe(true)
      } else if (mutation === 'credential removal in flight') {
        const save = disk.save.bind(disk)
        const blocked = new Promise<void>((resolve) => {
          releaseWrite = resolve
        })
        const writing = new Promise<void>((resolve) => {
          vi.spyOn(disk, 'save').mockImplementationOnce(async (state) => {
            resolve()
            await blocked
            await save(state)
          })
        })
        removal = credentials.removeCredential('git:github')
        await writing
        expect(credentials.resolveCredential('git:github')?.token).toBe(account.token)
      } else if (mutation === 'reload credentials') {
        await credentials.reload()
      } else if (mutation === 'replace credential') {
        await setToken('replacement')
      } else if (mutation === 'remove and restore credential') {
        await credentials.removeCredential('git:github')
        await setToken(account.token)
      } else if (mutation === 'replace and restore credential') {
        await setToken('replacement')
        await setToken(account.token)
      } else if (mutation === 'clear and restore credentials') {
        await credentials.clearAll()
        await setToken(account.token)
      } else {
        expect(
          (
            await backup.saveAccount({
              username: mutation === 'switch' ? 'other' : 'tester',
              token: 'replacement',
            })
          ).success,
        ).toBe(true)
      }
      const saved = settings.getAll()
      const currentToken = credentials.resolveCredential('git:github')?.token
      finishLookup(Response.json({}, { status: 404 }))
      const reply = await result
      expect(post).not.toHaveBeenCalled()
      await expect(create.mock.results[0].value).resolves.toMatchObject({
        success: false,
        errorCode: 'ACCOUNT_NOT_CONFIGURED',
      })
      expect(reply).toMatchObject({ error: expect.stringContaining('账号') })
      if (removal) {
        // A new request would capture the latest revision while the old token is still readable.
        expect(await backup.createPrivateRepository('my-memory', true, 'tester')).toMatchObject({
          success: false,
          errorCode: 'ACCOUNT_NOT_CONFIGURED',
        })
        expect(post).not.toHaveBeenCalled()
      }
      expect(settings.getAll()).toEqual(saved)
      expect(credentials.resolveCredential('git:github')?.token).toBe(currentToken)
      expect(await readFile(file, 'utf8')).toBe(before)
      expect(f.exportMemory).not.toHaveBeenCalled()
      expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
    } finally {
      releaseWrite?.()
      finishLookup(Response.json({}, { status: 404 }))
      f.sync.stop()
      await f.sync.drain()
      await removal
    }
  },
)

it('keeps the original branch until the new upload has been verified, even on an explicit cleanup retry', async () => {
  const id = await legacy()
  const f = fixture()
  try {
    f.exportMemory.mockRejectedValueOnce(Error('offline'))
    const after = await f.view({ ...change, folders: [id] })
    expect(after.github.error).toBeTruthy()
    expect(after.github.copies).toEqual([])
    expect(after.pendingCleanup?.[0].waitingFor).toBe(newRepo)
    const retry = {
      op: 'githubCleanup',
      revision: 2,
      repository: oldRepo,
      action: 'retry',
    } as const
    expect(await f.call(retry)).toHaveProperty('error')
    expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
    f.sync.sync('github')
    await f.sync.drain()
    expect((await f.view(retry)).pendingCleanup).toBeUndefined()
    expect(f.deleteMemoryBranch).toHaveBeenCalledOnce()
  } finally {
    f.sync.stop()
  }
})

it.each(['retry', 'ignore'] as const)(
  'keeps the verified new target after deletion failure, persists pending cleanup and supports %s after restart',
  async (action) => {
    const id = await legacy()
    const f = fixture()
    try {
      f.deleteMemoryBranch.mockRejectedValueOnce(Error('offline'))
      const after = await f.view({ ...change, folders: [id] })
      expect(after.repository).toBe(newRepo)
      expect(after.github.copies).toHaveLength(1)
      expect(after.pendingCleanup).toEqual([
        { repository: oldRepo, head, error: expect.any(String) },
      ])
    } finally {
      f.sync.stop()
    }
    const restored = fixture()
    try {
      const input = { op: 'githubCleanup', revision: 2, repository: oldRepo, action } as const
      expect(await restored.call({ ...input, repository: 'alice/other' })).toHaveProperty('error')
      const after = await restored.view(input)
      expect(after.pendingCleanup).toBeUndefined()
      expect(after.repository).toBe(newRepo)
      expect(restored.exportMemory).not.toHaveBeenCalled()
      expect(restored.deleteMemoryBranch).toHaveBeenCalledTimes(action === 'retry' ? 1 : 0)
      expect(await restored.call(input)).toHaveProperty('error')
    } finally {
      restored.sync.stop()
    }
  },
)

it.each([true, false])(
  'unbinds and clears only GitHub selection and receipts (delete=%s)',
  async (deleteBranch) => {
    await legacy()
    const f = fixture()
    try {
      const before = await f.view()
      const result = await f.view({ ...change, target: null, deleteBranch })
      expect(result.repository).toBeUndefined()
      expect(result.githubRepository).toBeUndefined()
      expect(result.github).toEqual({ copies: [], pending: [], attempts: [] })
      expect(result.folders[0]).toEqual({ ...before.folders[0], github: false })
      expect(result.entries).toEqual(before.entries)
      expect(result.cloudflare).toEqual(before.cloudflare)
      expect(f.deleteMemoryBranch).toHaveBeenCalledTimes(deleteBranch ? 1 : 0)
      f.sync.sync('github')
      await f.sync.drain()
      expect(f.exportMemory).not.toHaveBeenCalled()
    } finally {
      f.sync.stop()
    }
  },
)

it('does not clear the source if an entry changes during GitHub verification', async () => {
  const id = await legacy()
  const f = fixture()
  try {
    f.assertPrivateRepository.mockImplementationOnce(async () => {
      await f.view({ op: 'save', revision: 1, draft: draft(id, '核验期间新增') })
      return { fullName: newRepo }
    })
    expect(await f.call({ ...change, folders: [id] })).toHaveProperty('error')
    const after = await f.view()
    expect(after.repository).toBe(oldRepo)
    expect(after.entries[0].text).toBe('核验期间新增')
    expect(after.github.head).toBe(head)
    expect(f.exportMemory).not.toHaveBeenCalled()
    expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
  } finally {
    await f.sync.drain()
    f.sync.stop()
  }
})

it('handles failed deletion on unbind without reactivating the diary or losing a previous cleanup', async () => {
  await legacy()
  const f = fixture()
  try {
    f.deleteMemoryBranch.mockRejectedValue(Error('offline'))
    const first = await f.view(change)
    expect(first.pendingCleanup?.[0].repository).toBe(oldRepo)
    const unbound = await f.view({
      ...change,
      previous: newRepo,
      target: null,
      revision: first.revision,
    })
    expect(unbound.repository).toBeUndefined()
    expect(unbound.pendingCleanup?.map((item) => item.repository)).toEqual([oldRepo, newRepo])
    expect(
      await f.call({ ...change, previous: null, revision: unbound.revision, deleteBranch: false }),
    ).toHaveProperty('error')
    const ignored = await f.view({
      op: 'githubCleanup',
      action: 'ignore',
      revision: unbound.revision,
      repository: newRepo,
    })
    expect(ignored.pendingCleanup?.map((item) => item.repository)).toEqual([oldRepo])
    expect(f.deleteMemoryBranch).toHaveBeenCalledTimes(2)
    expect(f.exportMemory).toHaveBeenCalledOnce()
  } finally {
    f.sync.stop()
  }
})

it.each([true, false])(
  'repairs an abandoned cleanup dependency at restart (current target verified=%s)',
  async (verified) => {
    await store.update((s) => {
      s.githubRepository = s.github.destination = newRepo
      if (verified) s.github.absentAt = Date.now()
      s.pendingCleanup = [{ repository: oldRepo, head, waitingFor: 'alice/abandoned' }]
    })
    const f = fixture()
    try {
      const restored = await f.view()
      expect(restored.pendingCleanup?.[0].waitingFor).toBe(verified ? undefined : newRepo)
      const retry = {
        op: 'githubCleanup',
        revision: restored.revision,
        repository: oldRepo,
        action: 'retry',
      } as const
      if (!verified) {
        expect(await f.call(retry)).toHaveProperty('error')
        expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
        f.sync.sync('github')
        await f.sync.drain()
      }
      expect((await f.view(retry)).pendingCleanup).toBeUndefined()
      expect(f.deleteMemoryBranch).toHaveBeenCalledOnce()
    } finally {
      f.sync.stop()
    }
  },
)
