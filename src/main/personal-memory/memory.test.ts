import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { MemoryStore, editLibrary, saveNote } from './store'
import { MemoryAgent } from './agent'
import { MemorySync } from './sync'
import { PersonalMemory } from './service'
import { syncMemoryBranch, type MemoryExport, type MemoryCleanup } from '../git/memory-branch'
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
  type PushIntent,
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
  await agent.confirmSent('c', 'r')
  expect((await store.read()).uses.some((e) => e.mode === '预算省略')).toBe(true)
  expect(await agent.execute('personal_memory_search', { query: '周报' }, ctx)).toMatchObject({
    results: expect.arrayContaining([expect.objectContaining({ via: 'local' })]),
    cloud: 'disabled',
  })
  expect(agent.isVisible({ ...ctx, agentRunId: 'stale' })).toBe(false)
  expect(agent.isVisible({ ...ctx, ownerExecutionId: 'bot' })).toBe(false)
  const other = await agent.prepare({ ...turn, root: 'B' }, 'c', '周报')
  expect(other.reset).toBe(true)
  await agent.confirmReset('c')
  expect(other.prompt).not.toContain('周报')
  expect(
    await agent.execute(
      'personal_memory_search',
      { query: '周报' },
      { ...ctx, trustedWorkspace: { ...ctx.trustedWorkspace, rootPath: 'B' } },
    ),
  ).toEqual({ results: [], cloud: 'disabled' })
  expect((await agent.prepare({ ...turn, agent: 'claude-local' }, 'c', '')).prompt).not.toContain(
    '先写结论',
  )
  for (const search of [false, true])
    await store.update((s) =>
      editLibrary(s, { op: 'folder', revision: s.revision, folder: { ...s.folders[0], search } }),
    )
  expect((await agent.prepare(turn, 'c', '')).prompt).toContain('personal_memory_search')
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
        knowledge: false,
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
  await store.update((s) => {
    s.github.identity = identity
    s.github.origin = 'independent'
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
    gitBackupService: { accountSnapshot } as unknown as GitBackupService,
    gitWorkspaceService: {
      verifyMemoryBranch: vi.fn(),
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
  let intent: PushIntent | undefined
  const input = {
    repository: 'test/notes',
    branch: 'studio-memory-' + 'a'.repeat(16),
    body: '[{"title":"写作"}]',
    repositoryId: 12,
    recordAttempt: async (value: PushIntent) => {
      intent = value
    },
    valid: () => true,
  }
  const ctx = { runner: new GitExecutor({ isolatedConfig: true, askPassDirectory: root }) }
  const head = await syncMemoryBranch(input, repo, ctx)
  expect(git('-C', repo, 'show', input.branch + ':memory.json')).toBe(input.body)
  await expect(syncMemoryBranch({ ...input, body: '[]' }, repo, ctx)).rejects.toThrow(/远端/)
  expect(intent).toEqual({
    repositoryId: 12,
    ref: 'refs/heads/' + input.branch,
    previous: null,
    commit: head,
  })
  for (const partial of [
    { repositoryId: 13 },
    { ref: 'refs/heads/other' },
    { previous: 'a'.repeat(40) },
    { commit: 'c'.repeat(40) },
  ]) {
    await expect(
      syncMemoryBranch({ ...input, intent: { ...intent!, ...partial }, body: '[]' }, repo, ctx),
    ).rejects.toThrow(/未核实/)
  }
  const next = await syncMemoryBranch({ ...input, intent, body: '[]' }, repo, ctx)
  expect(next).not.toBe(head)
  expect(git('-C', repo, 'show', input.branch + ':memory.json')).toBe('[]')
  expect(git('-C', repo, 'rev-parse', 'main')).toBe(main)
}, 120000)

it('only enables management for the verified fixed binding and notifies the UI after durable writes', async () => {
  const workspacePath = join(root, '记忆')
  const identity = { workspacePath, projectId: 'management' }
  const registeredWorkIdentity = vi.fn(async (_path: string, owner: string) => {
    if (owner !== 'local-owner') throw Error('unregistered')
    return identity
  })
  const notify = vi.fn()
  const memory = new PersonalMemory(
    file,
    {
      getFixedSpaces: () => ({ memory: identity }),
      registeredWorkIdentity,
      listLocalWorkspaces: (owner: string) => (owner === 'local-owner' ? [identity] : []),
    } as never,
    {
      gitWorkspaceService: null,
      localIdentityService: { currentOwnerKey: 'local-owner' },
      agentBridge: { getRunStatus: () => ({ status: 'running' }) } as never,
    },
    notify,
  )
  const sync = vi.spyOn(memory.sync, 'sync')
  const c = {
    conversationId: 'local',
    agentRunId: 'r',
    agentBackend: 'codex' as const,
    trustedWorkspace: {
      kind: 'local' as const,
      workspaceKey: workspacePath,
      rootPath: workspacePath,
      fullLocalAccess: true as const,
    },
    permissionMode: 'full' as const,
    confirmationGranted: true,
  }
  try {
    await memory.agent.prepare(
      { root: workspacePath, conversation: 'local', run: 'r', agent: 'codex' },
      'local',
      '整理',
    )
    await memory.agent.execute(
      'personal_memory_folder',
      { revision: 1, name: '临时', search: false },
      c,
    )
    expect(registeredWorkIdentity).toHaveBeenCalledWith(workspacePath, 'local-owner')
    expect(notify).toHaveBeenCalledOnce()
    expect(sync).toHaveBeenCalledOnce()
    const response = await memory.handle({ op: 'list' }, workspacePath, () => true)
    if (!('view' in response)) throw Error('未获取记忆库')
    expect(response.view.workspaces).toEqual([{ id: identity.projectId, path: workspacePath }])
    expect(response.view.folders[1]).toMatchObject({
      name: '临时',
      search: false,
      github: false,
      cloudflare: false,
    })
    await memory.agent.execute(
      'personal_memory_delete',
      { revision: response.view.revision, kind: 'folder', id: response.view.folders[1].id },
      c,
    )
    expect((await store.read()).folders).toHaveLength(1)
    expect(notify).toHaveBeenCalledTimes(2)
    identity.projectId = 'changed'
    await expect(memory.agent.execute('personal_memory_library', {}, c)).rejects.toThrow()
  } finally {
    memory.sync.stop()
    await memory.sync.drain()
  }
})

it('manages private entries and folders through revisioned edits, preserving sync and rejecting untrusted content', async () => {
  const changed = vi.fn()
  let bound = true
  const agent = new MemoryAgent(
    store,
    async () => 'fixed',
    () => true,
    {
      matches: (path, id) => bound && path === root && id === 'fixed',
      workspaces: () => [{ id: 'A', path: '/work/A' }],
      changed,
    },
  )
  const turn = { conversation: 'chat', run: 'manage', root, agent: 'claude-local' as const }
  const context = {
    permissionMode: 'full' as const,
    agentBackend: 'claude-code' as const,
    conversationId: 'chat',
    agentRunId: 'manage',
    confirmationGranted: true,
    trustedWorkspace: {
      kind: 'local' as const,
      rootPath: root,
      workspaceKey: root,
      fullLocalAccess: true as const,
    },
  }
  const call = (op: string, params: Record<string, unknown> = {}) =>
    agent.execute('personal_memory_' + op, params, context)
  await agent.prepare(turn, 'chat', '整理')
  const initial = await store.read()
  const first = initial.folders[0].id
  await expect(call('save', { text: '绕过' })).rejects.toThrow()
  await expect(
    call('folder', { revision: 1, name: '私人', search: true, github: true }),
  ).rejects.toThrow()
  await call('folder', { revision: 1, name: '私人', search: false })
  const folder = (await store.read()).folders[1].id
  for (const text of ['password=example', 'token:fake', '当前任务进度：50%']) {
    await expect(call('edit', { revision: 2, draft: draft(folder, text) })).rejects.toThrow()
  }
  await expect(
    call('edit', { revision: 2, draft: { ...draft(folder), workspace: 'unknown' } }),
  ).rejects.toThrow()
  await expect(
    call('edit', { revision: 2, draft: { ...draft(folder), inject: true } }),
  ).rejects.toThrow()
  await call('edit', { revision: 2, draft: draft(folder) })
  const id = (await store.read()).entries[0].id
  await expect(call('delete', { kind: 'note', revision: 2, id })).rejects.toThrow(/变化/)
  expect(await call('library')).toMatchObject({
    revision: 3,
    entries: [{ id, version: 1 }],
    workspaces: [{ id: 'A' }],
  })
  expect(await call('library', { id })).toMatchObject({
    note: { ...draft(folder), id },
    recent: [],
  })
  await call('folder', { revision: 3, id: folder, name: '写作', search: true })
  const edit = { ...draft(folder, '写作偏好'), inject: true, agent: 'codex', workspace: 'A' }
  await call('edit', { revision: 4, id, draft: edit })
  expect((await store.read()).entries[0]).toMatchObject({ ...edit, version: 3 })
  await call('delete', { kind: 'folder', id: folder, revision: 5 })
  expect((await store.read()).entries[0]).toMatchObject({
    folder: first,
    inject: false,
    version: 4,
  })
  await call('edit', { revision: 6, id, draft: { ...draft(first), enabled: false } })
  await call('delete', { kind: 'note', id, revision: 7 })
  expect((await store.read()).entries).toEqual([])
  expect(changed).toHaveBeenCalledTimes(7)
  bound = false
  await expect(call('library')).rejects.toThrow()
})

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

const identity = { account: 'alice', accountId: 10, repositoryId: 11 }
const accountSnapshot = () => ({
  generation: '1/1',
  username: 'alice',
  token: 'fixture-only',
  verify: async () => 10,
  assertCurrent: () => {},
  expectAccount: () => {},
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
      identity,
      origin: 'diary',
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
    verifyMemoryBranch: vi.fn(async () => {}),
    exportMemory: vi.fn(async (input: MemoryExport) =>
      input.body === '[]' && !input.head ? null : 'b'.repeat(40),
    ),
    deleteMemoryBranch: vi.fn(async (input: MemoryCleanup) => {
      await input.beforeDelete?.()
    }),
    memoryRepository: async () =>
      personal
        ? { repository: personal, root: '/space', url: 'https://github.com/' + personal }
        : undefined,
  }
  const backup = {
    accountSnapshot,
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
      repositoryId: 12,
      cloneUrl: 'https://github.com/' + newRepo + '.git',
    })),
    assertPrivateRepository: vi.fn<GitBackupService['assertPrivateRepository']>(async () => ({
      fullName: newRepo,
      repositoryId: 12,
      accountId: 10,
    })),
  }
  const service = new PersonalMemory(file, { listLocalWorkspaces: () => [] } as never, {
    gitWorkspaceService: git,
    gitBackupService: accountService ?? backup,
    agentBridge: null,
  })
  const raw = (input: MemoryRequest) => service.handle(memoryRequest.parse(input), '', () => true)
  const call = async (input: MemoryRequest) => {
    if (input.op === 'githubRepo' && input.target && !input.previewId) {
      const result = await raw({
        op: 'githubPreview',
        revision: input.revision,
        account: input.target.account,
        repository: input.target.kind === 'existing' ? input.target.repository : undefined,
      })
      if (!('githubPreview' in result)) return result
      return raw({ ...input, previewId: result.githubPreview.id })
    }
    return raw(input)
  }
  const view = async (input: MemoryRequest = { op: 'list' }) => {
    const result = await call(input)
    if (!('view' in result)) throw Error(JSON.stringify(result))
    return result.view
  }
  return { ...git, ...backup, git, view, call, raw, sync: service.sync }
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
        expect.objectContaining({ username: 'alice' }),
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
    expect(f.createPrivateRepository).toHaveBeenCalledWith(
      'my-memory',
      true,
      'alice',
      expect.any(Object),
    )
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
    s.folders.push({
      id,
      name: '项目',
      github: false,
      cloudflare: false,
      knowledge: false,
      search: false,
    })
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
    f.createPrivateRepository.mockResolvedValueOnce({
      success: false,
      fullName: '',
      cloneUrl: '',
      repositoryId: 0,
    })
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
    await store.update((s) => {
      s.github.identity!.account = 'tester'
    })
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
          if (path === '/user') return Response.json({ login: 'tester', id: 10 })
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
      expect(after.pendingCleanup).toMatchObject([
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
      expect(restored.verifyMemoryBranch).toHaveBeenCalledTimes(action === 'retry' ? 1 : 0)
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
  'quarantines an unprovable legacy cleanup dependency at restart (current target verified=%s)',
  async (verified) => {
    await store.update((s) => {
      s.githubRepository = s.github.destination = newRepo
      if (verified) s.github.absentAt = Date.now()
      s.pendingCleanup = [{ repository: oldRepo, head, waitingFor: 'alice/abandoned' }]
    })
    const f = fixture()
    try {
      const restored = await f.view()
      expect(restored.pendingCleanup?.[0].manual).toBe(true)
      const retry = {
        op: 'githubCleanup',
        revision: restored.revision,
        repository: oldRepo,
        action: 'retry',
      } as const
      expect(await f.call(retry)).toHaveProperty('error')
      expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
      expect((await f.view({ ...retry, action: 'ignore' })).pendingCleanup).toBeUndefined()
    } finally {
      f.sync.stop()
    }
  },
)

it.each(['before', 'after', 'unrelated', 'revoked reuse', 'public'] as const)(
  'guards repository POST, visibility, and final result (%s)',
  async (mode) => {
    const credentials = new CredentialService(new PlaintextCredentialStore())
    const settings = new SettingsService(credentials)
    await settings.loadState()
    const post = vi.fn()
    const modelChange = async () => {
      const before = credentials.getMutationState('git:github')
      await credentials.updateConnections(['agent:default'], (records) => {
        records['agent:default'] = {
          kind: 'api-key',
          fields: { apiKey: 'model-fixture' },
          updatedAt: new Date().toISOString(),
        }
      })
      expect(credentials.getMutationState('git:github')).toEqual(before)
      await expect(
        credentials.updateConnections(['agent:default'], (records) => {
          delete records['git:github']
        }),
      ).rejects.toThrow('其他凭证')
      await expect(credentials.updateConnections(['git:github'], () => {})).rejects.toThrow('范围')
    }
    const repo = {
      id: 12,
      name: 'my-memory',
      private: mode !== 'public',
      permissions: { push: true },
      full_name: newRepo,
      clone_url: 'https://github.com/' + newRepo + '.git',
    }
    let valid = true
    const backup = new GitBackupService(settings, {} as never, credentials, {
      githubClientFactory: (token) =>
        new GitHubClient(token, async (url, init) => {
          const path = new URL(url).pathname
          if (path === '/user') return Response.json({ login: 'alice', id: 10 })
          if (path === '/repos/' + newRepo) {
            if (mode === 'before') valid = false
            if (mode === 'unrelated') await modelChange()
            if (mode === 'revoked reuse') {
              await credentials.removeCredential('git:github')
              return Response.json(repo)
            }
            return Response.json({}, { status: 404 })
          }
          if (path === '/user/repos' && init?.method === 'POST') {
            post()
            if (mode === 'after') valid = false
            return Response.json(repo, { status: 201 })
          }
          throw Error('unexpected GitHub endpoint')
        }),
    })
    await backup.saveAccount({ username: 'alice', token: 'fixture-only' })
    const result = await backup.createPrivateRepository(
      'my-memory',
      mode !== 'revoked reuse',
      'alice',
      { authorization: backup.accountSnapshot('alice'), valid: () => valid },
    )
    expect(post).toHaveBeenCalledTimes(['before', 'revoked reuse'].includes(mode) ? 0 : 1)
    expect(result.success).toBe(mode === 'unrelated')
    if (mode === 'after') expect(result.error).toContain('已新建 alice/my-memory，尚未绑定')
    if (mode === 'before') expect(result.error).toContain('重新预览')
    if (mode === 'public') expect(result.error).toContain('私有')
    if (mode === 'revoked reuse') expect(result.errorCode).toBe('ACCOUNT_NOT_CONFIGURED')
  },
)

it('refuses missing Git or oversized projections before creating or switching', async () => {
  const folder = await legacy()
  const f = fixture()
  try {
    const request = { ...change, folders: [folder] }
    f.getAccountStatus.mockResolvedValueOnce({
      username: 'alice',
      tokenConfigured: true,
      connected: false,
      gitAvailable: false,
      gitVersion: null,
    })
    expect(await f.call(request)).toMatchObject({ error: expect.stringContaining('Git 不可用') })
    await f.sync.drain()
    f.sync.stop()
    await store.update((s) => {
      for (let i = 0; i < 16; i++) saveNote(s, draft(folder, '字'.repeat(32000)), '手写')
    })
    const full = fixture()
    try {
      expect(await full.call(request)).toMatchObject({ error: expect.stringContaining('1.5 MB') })
      expect(full.createPrivateRepository).not.toHaveBeenCalled()
      expect((await full.view()).repository).toBe(oldRepo)
    } finally {
      full.sync.stop()
    }
    expect(f.createPrivateRepository).not.toHaveBeenCalled()
    const offline = new PersonalMemory(file, { listLocalWorkspaces: () => [] } as never, {
      agentBridge: null,
      gitWorkspaceService: null,
    })
    try {
      expect(await offline.handle(change, '', () => true)).toMatchObject({
        error: expect.stringContaining('Git 服务未就绪'),
      })
    } finally {
      offline.sync.stop()
    }
  } finally {
    f.sync.stop()
  }
})

it('requires explicit upgrade of old identities and never grants deletion from legacy attempts', async () => {
  await legacy(true)
  await store.update((s) => {
    delete s.github.identity
    delete s.github.origin
  })
  const f = fixture(null)
  try {
    f.sync.sync('github')
    await f.sync.drain()
    expect(f.exportMemory).not.toHaveBeenCalled()
    expect(await f.call(change)).toHaveProperty('error')
    expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
    const result = await f.view({ ...change, deleteBranch: false })
    expect(result.github.identity?.repositoryId).toBe(12)
    expect(result.pendingCleanup).toBeUndefined()
    expect((await new MemoryStore(file).read()).retained).toBeUndefined()
  } finally {
    f.sync.stop()
  }
})

it('retains the admission generation through asynchronous diary reads, unbind persistence and cleanup retry', async () => {
  const folder = await legacy()
  const credentials = new CredentialService(new PlaintextCredentialStore())
  const settings = new SettingsService(credentials)
  await settings.loadState()
  const backup = new GitBackupService(settings, {} as never, credentials, {
    gitClient: { detect: async () => ({ available: true, version: 'test' }) } as never,
    githubClientFactory: (token) =>
      new GitHubClient(token, async (url) => {
        if (new URL(url).pathname === '/user') return Response.json({ login: 'alice', id: 10 })
        return Response.json({
          id: 12,
          full_name: newRepo,
          private: true,
          permissions: { push: true },
        })
      }),
  })
  const account = { username: 'alice', token: 'fixture-only' }
  expect((await backup.saveAccount(account)).success).toBe(true)
  const f = fixture(oldRepo, backup)
  const restore = async () => {
    await credentials.removeCredential('git:github')
    await credentials.setCredential({
      id: 'git:github',
      kind: 'token',
      fields: { token: account.token },
    })
  }
  try {
    const preview = await f.raw({
      op: 'githubPreview',
      account: 'alice',
      revision: 1,
      repository: newRepo,
    })
    if (!('githubPreview' in preview)) throw Error('missing preview')
    const diary = f.git.memoryRepository
    vi.spyOn(f.git, 'memoryRepository').mockImplementationOnce(async () => {
      await restore()
      return diary()
    })
    expect(
      await f.raw({
        ...change,
        target: { kind: 'existing', account: 'alice', repository: newRepo },
        folders: [folder],
        previewId: preview.githubPreview.id,
      }),
    ).toMatchObject({ error: expect.stringContaining('账号') })
    expect((await f.view()).repository).toBe(oldRepo)
    expect(f.exportMemory).not.toHaveBeenCalled()
    expect(f.deleteMemoryBranch).not.toHaveBeenCalled()

    const update = MemoryStore.prototype.update
    vi.spyOn(MemoryStore.prototype, 'update').mockImplementationOnce(async function (
      this: MemoryStore,
      edit,
      check,
    ) {
      const saved = await update.call(this, edit, check)
      await restore()
      return saved
    })
    const unbound = await f.view({ ...change, target: null })
    expect(unbound.repository).toBeUndefined()
    expect(unbound.pendingCleanup?.[0].error).toContain('账号')
    expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
    const read = MemoryStore.prototype.read
    vi.spyOn(MemoryStore.prototype, 'read').mockImplementationOnce(async function (
      this: MemoryStore,
    ) {
      await restore()
      return read.call(this)
    })
    const retry = {
      op: 'githubCleanup',
      action: 'retry',
      repository: oldRepo,
      revision: unbound.revision,
    } as const
    expect(await f.raw(retry)).toMatchObject({ error: expect.stringContaining('账号') })
    expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
    expect((await f.view(retry)).pendingCleanup).toBeUndefined()
    expect(f.deleteMemoryBranch).toHaveBeenCalledOnce()
  } finally {
    vi.restoreAllMocks()
    f.sync.stop()
  }
})

it('does not reacquire credentials during the first sync read and keeps offline local unbind available', async () => {
  await legacy(true)
  await store.update((data) => {
    data.github.origin = 'independent'
    data.github.copies = []
  })
  const credentials = new CredentialService(new PlaintextCredentialStore())
  const settings = new SettingsService(credentials)
  await settings.loadState()
  const backup = new GitBackupService(settings, {} as never, credentials, {
    gitClient: { detect: async () => ({ available: true, version: 'test' }) } as never,
  })
  await backup.saveAccount({ username: 'alice', token: 'fixture-only' })
  const f = fixture(null, backup)
  try {
    const read = MemoryStore.prototype.read
    vi.spyOn(MemoryStore.prototype, 'read').mockImplementationOnce(async function (
      this: MemoryStore,
    ) {
      await credentials.removeCredential('git:github')
      await credentials.setCredential({
        id: 'git:github',
        kind: 'token',
        fields: { token: 'fixture-only' },
      })
      return read.call(this)
    })
    f.sync.sync('github')
    await f.sync.drain()
    expect((await f.view()).github.error).toContain('账号')
    expect(f.exportMemory).not.toHaveBeenCalled()
    await credentials.removeCredential('git:github')
    const capture = vi.spyOn(backup, 'accountSnapshot')
    const local = await f.view({ ...change, target: null, deleteBranch: false })
    expect(local.repository).toBeUndefined()
    expect(capture).not.toHaveBeenCalled()
    expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
  } finally {
    vi.restoreAllMocks()
    f.sync.stop()
  }
})

it('does not invalidate an in-flight Cloudflare snapshot or Agent rights on local GitHub detach', async () => {
  await legacy(true)
  await store.update((data) => {
    data.deploy = d
    data.cloudflare.copies = []
    data.entries[0].workspace = 'A'
    data.entries[0].agent = 'codex'
  })
  const agent = new MemoryAgent(
    store,
    async (path) => path,
    () => true,
  )
  const turn = { conversation: 'chat', root: 'A', run: 'turn', agent: 'codex' as const }
  const ctx = {
    conversationId: turn.conversation,
    agentRunId: turn.run,
    trustedWorkspace: { kind: 'local' as const, rootPath: 'A', workspaceKey: 'A' },
  }
  const initial = await agent.prepare(turn, turn.conversation, '')
  const publish = vi.fn(
    async (_d: Deployment, revision: number, _body: string, valid: () => boolean) => {
      await sync.changeRepository(
        { ...change, revision, target: null, deleteBranch: false },
        () => true,
        async () => ({}),
      )
      expect(valid()).toBe(true)
    },
  )
  const sync = new MemorySync(store, {
    gitWorkspaceService: null,
    cloudService: { memoryAccount: () => ({ publish }) as unknown as MemoryAccount },
  })
  sync.sync('cloudflare')
  await sync.drain()
  expect(publish).toHaveBeenCalledOnce()
  const after = await store.read()
  expect(after.github.destination).toBeUndefined()
  expect(after.cloudflare.copies[0]?.id).toBe(after.entries[0].id)
  expect(await agent.execute('personal_memory_search', { query: '周报' }, ctx)).toMatchObject({
    results: [expect.objectContaining({ via: 'local' })],
    cloud: 'disabled',
  })
  expect((await agent.prepare(turn, turn.conversation, '')).prompt).toEqual(initial.prompt)
  expect((await agent.prepare({ ...turn, root: 'B' }, turn.conversation, '')).prompt).toBe('')
})

it('recovers a failed empty migration after restart without using the source success receipt', async () => {
  await legacy()
  const f = fixture()
  try {
    f.exportMemory.mockRejectedValueOnce(Error('offline'))
    const after = await f.view(change)
    expect(after.github.absentAt).toBeUndefined()
    expect(after.pendingCleanup?.[0].waitingFor).toBe(newRepo)
    expect(f.deleteMemoryBranch).not.toHaveBeenCalled()
  } finally {
    f.sync.stop()
  }
  const restored = fixture()
  try {
    restored.sync.sync('github')
    await restored.sync.drain()
    const latest = await restored.view()
    expect(latest.github.absentAt).toBeTruthy()
    expect(latest.pendingCleanup?.[0].migration?.absentAt).toBe(latest.github.absentAt)
    expect(restored.deleteMemoryBranch).not.toHaveBeenCalled()
    expect(
      (
        await restored.view({
          op: 'githubCleanup',
          repository: oldRepo,
          action: 'retry',
          revision: latest.revision,
        })
      ).pendingCleanup,
    ).toBeUndefined()
    expect(restored.verifyMemoryBranch).toHaveBeenCalledOnce()
  } finally {
    restored.sync.stop()
  }
})

const ordinary = { conversation: 'session', run: 'run', agent: 'codex' as const, root: 'A' }
async function injected() {
  await store.update((s) => {
    s.folders[0].search = true
    saveNote(s, { ...draft(s.folders[0].id), inject: true }, '手写')
  })
  const agent = new MemoryAgent(
    store,
    async (root) => root,
    () => true,
  )
  await agent.prepare(ordinary, 'session', '')
  await agent.confirmSent('session', 'run')
  return agent
}
it('preserves unavailable sessions until a confirmed revocation, then resets once', async () => {
  const agent = await injected()
  const good = await store.read()
  await writeFile(file, '{')
  for (let i = 0; i < 2; i++) {
    expect(await agent.prepare(ordinary, 'session', '')).toMatchObject({
      reset: false,
      prompt: '',
      unavailable: true,
    })
    expect(
      agent.isVisible({
        conversationId: 'session',
        agentRunId: 'run',
        trustedWorkspace: { kind: 'local', rootPath: 'A', workspaceKey: 'A' },
      }),
    ).toBe(false)
  }
  good.entries[0].enabled = false
  await writeFile(file, JSON.stringify(good))
  for (const [attempt, reset] of [true, true, false].entries()) {
    expect((await agent.prepare(ordinary, 'session', '')).reset).toBe(reset)
    if (attempt === 1) await agent.confirmReset('session')
  }
})
it('recomputes after a concurrent revision without resetting on edits', async () => {
  const agent = await injected()
  const read = store.read.bind(store)
  vi.spyOn(store, 'read').mockImplementationOnce(async () => {
    const snapshot = await read()
    await store.update((s) => {
      saveNote(s, { ...draft(s.folders[0].id, '改写'), inject: true }, '手写', s.entries[0].id)
      s.revision++
    })
    return snapshot
  })
  const result = await agent.prepare(ordinary, 'session', '')
  expect(result.reset).toBe(false)
  expect(result.prompt).toContain('以下记忆已更新，旧版作废')
  expect(result.prompt?.match(/改写/g)).toHaveLength(1)
  expect(Object.values((await store.read()).sessions)[0]).toHaveLength(1)
  agent.end('session', 'run')
  expect((await agent.prepare(ordinary, 'session', '')).prompt).toContain('旧版作废')
  await agent.confirmSent('session', 'run')
  expect((await agent.prepare(ordinary, 'session', '')).prompt).not.toContain('旧版作废')
})
it('keeps oversized revisions pending and consumes management receipts only once', async () => {
  const agent = await injected()
  const id = await store.update((s) => {
    const e = s.entries[0]
    saveNote(s, draft(e.folder, '字'.repeat(4000)), '手写', e.id)
    return e.id
  })
  for (let i = 0; i < 2; i++) {
    const result = await agent.prepare(ordinary, 'session', '')
    expect(result.prompt).toContain(id)
    expect(result.prompt!.length).toBeLessThan(3501)
    expect(Object.values((await store.read()).sessions)[0][0].version).toBe(1)
  }
  const admin = new MemoryAgent(
    store,
    async (r) => r,
    () => true,
    { matches: () => true, workspaces: () => [], changed: () => {} },
  )
  for (const [attempt, reset] of [true, true, false].entries()) {
    expect((await admin.prepare(ordinary, 'session', '')).reset).toBe(reset)
    if (attempt === 1) await admin.confirmReset('session')
  }
})
it.each(['disable', 'move', 'toggle', 'agent', 'workspace', 'delete'])(
  'revokes once on %s',
  async (change) => {
    const agent = await injected()
    await store.update((s) => {
      const f = s.folders[0],
        e = s.entries[0]
      const second = { ...f, id: crypto.randomUUID(), name: '工作' }
      s.folders.push(second)
      if (change === 'toggle')
        for (const search of [false, true])
          editLibrary(s, { op: 'folder', folder: { ...f, search }, revision: s.revision })
      else if (change === 'delete') editLibrary(s, { op: 'remove', id: e.id, revision: s.revision })
      else
        saveNote(
          s,
          {
            ...draft(change === 'move' ? second.id : f.id),
            enabled: change !== 'disable',
            workspace: change === 'workspace' ? 'A' : null,
            agent: change === 'agent' ? 'codex' : null,
          },
          '手写',
          e.id,
        )
    })
    for (const [attempt, reset] of [true, true, false].entries()) {
      expect((await agent.prepare(ordinary, 'session', '')).reset).toBe(reset)
      if (attempt === 1) await agent.confirmReset('session')
    }
  },
)
it('normalizes drafts and refreshes both folder names without changing note versions', async () => {
  const s = await store.read()
  const f = {
    ...s.folders[0],
    id: crypto.randomUUID(),
    github: true,
    cloudflare: true,
    name: '工作',
  }
  s.folders.push(f)
  saveNote(s, draft(f.id), '手写')
  const e = s.entries[0]
  saveNote(s, draft(f.id, ' 周报先写结论 '), '手写', e.id)
  const targets = ['github', 'cloudflare'] as const
  for (const t of targets) {
    s[t].copies = [{ id: e.id, version: 1, at: Date.now() }]
    expect(remaining(s, t).send).toHaveLength(0)
  }
  editLibrary(s, { op: 'folder', revision: s.revision, folder: { ...f, name: '新名称' } })
  expect(e.version).toBe(1)
  for (const t of targets) expect(remaining(s, t).send[0]?.folder).toBe('新名称')
})

it('does not resend text on inject off and cannot clear a revocation by searching again', async () => {
  const agent = await injected()
  await store.update((s) => saveNote(s, draft(s.folders[0].id), '手写', s.entries[0].id))
  const next = await agent.prepare(ordinary, 'session', '')
  expect(next.reset).toBe(false)
  expect(next.prompt).not.toContain('周报')
  for (const search of [false, true])
    await store.update((s) =>
      editLibrary(s, { op: 'folder', revision: s.revision, folder: { ...s.folders[0], search } }),
    )
  await agent.execute(
    'personal_memory_search',
    { query: '周报' },
    {
      conversationId: 'session',
      agentRunId: 'run',
      trustedWorkspace: { kind: 'local', rootPath: 'A', workspaceKey: 'A' },
    },
  )
  expect((await agent.prepare(ordinary, 'session', '')).reset).toBe(true)
  await agent.confirmReset('session')
  expect((await agent.prepare(ordinary, 'session', '')).reset).toBe(false)
})
it('rejects forged, closed, custom and stale foreground projects before test search', async () => {
  const memory = { workspacePath: '/memory', projectId: 'mem' }
  const project = { workspacePath: '/p', projectId: 'A' }
  let open = true,
    custom = false
  const identity = vi.fn(async (path: string) => (path === '/p' ? project : memory))
  const service = new PersonalMemory(
    file,
    {
      getFixedSpaces: () => ({ memory }),
      listLocalWorkspaces: () => [memory, project],
      registeredWorkIdentity: identity,
      hostingIdentity: async () => memory.projectId,
      isLocalProjectOpen: () => open,
      getWorkspaceSettings: async () => ({
        customSpace: custom,
        status: 'saved',
        settings: { type: 'general' },
      }),
    } as never,
    { agentBridge: null, gitWorkspaceService: null },
  )
  try {
    const test = (workspace: string, current = true, root = '/memory') =>
      service.handle(
        { op: 'searchTest', workspace, query: '结论', revision: 1, agent: 'codex' },
        root,
        () => current,
      )
    for (const request of [test('invalid'), test('mem'), test('A', false), test('A', true, '/p')])
      expect(await request).toHaveProperty('error')
    open = false
    expect(await test('A')).toHaveProperty('error')
    open = true
    custom = true
    expect(await test('A')).toHaveProperty('error')
    expect(identity).not.toHaveBeenCalled()
    custom = false
    expect(await test('A')).toMatchObject({ error: expect.stringContaining('未启用') })
    service.agent.bindModuleEnabled(() => true)
    expect(await test('A')).toMatchObject({ error: expect.stringContaining('索引就绪') })
    expect(identity.mock.calls.every(([path]) => path === project.workspacePath)).toBe(true)
  } finally {
    service.sync.stop()
    await service.sync.drain()
  }
})
