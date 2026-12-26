import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { MemoryStore, editLibrary, saveNote } from './store'
import { MemoryAgent } from './agent'
import { MemorySync } from './sync'
import { PersonalMemory } from './service'
import { syncMemoryBranch, digest } from '../git/memory-branch'
import { GitExecutor } from '../git-backup/git-executor'
import {
  remaining,
  projectMemory,
  address,
  type Draft,
  type Deployment,
} from '../../shared/personal-memory'
import type { MemoryAccount } from './cloudflare'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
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
      editLibrary(
        s,
        { op: 'folder', revision: s.revision, folder, github: 'team/repo', cloudflare: address(d) },
        'team/repo',
      )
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
    gitWorkspaceService: { exportMemory: git, memoryRepository: async () => undefined },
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

it('works without initializing personal space and supports independent GitHub repository binding', async () => {
  const exportMemory = vi.fn(async () => 'b'.repeat(40))
  const memoryRepository = vi.fn(async (custom?: string) =>
    custom
      ? {
          root: 'personal-memory:' + custom,
          url: 'https://github.com/' + custom + '.git',
          repository: custom,
        }
      : undefined,
  )
  const service = new PersonalMemory(
    file,
    {
      getFixedSpaces: () => ({}),
      listLocalWorkspaces: () => [{ projectId: 'p-air', workspacePath: '/work/air-app' }],
      verifyLocalIdentity: async () => {},
    } as never,
    {
      gitWorkspaceService: { memoryRepository, exportMemory },
      agentBridge: null,
    },
  )
  try {
    const listed = await service.handle({ op: 'list' }, '', () => true)
    expect('view' in listed && listed.view.repository).toBeUndefined()
    if (!('view' in listed)) throw Error('expected view')

    // Reject URL with embedded credentials
    const bad = await service.handle(
      {
        op: 'githubRepo',
        revision: listed.view.revision,
        repository: 'https://tok@github.com/a/b',
      },
      '',
      () => true,
    )
    expect('error' in bad).toBe(true)

    // Bind independent repo via HTTPS URL
    const bound = await service.handle(
      {
        op: 'githubRepo',
        revision: listed.view.revision,
        repository: 'https://github.com/alice/my-memory.git',
      },
      '',
      () => true,
    )
    expect('view' in bound && bound.view.repository).toBe('alice/my-memory')
    expect('view' in bound && bound.view.githubRepository).toBe('alice/my-memory')
    if (!('view' in bound)) throw Error('expected view')

    // Save note and enable GitHub sync on folder without personal space
    const saved = await service.handle(
      { op: 'save', revision: bound.view.revision, draft: draft(bound.view.folders[0].id) },
      '',
      () => true,
    )
    if (!('view' in saved)) throw Error('expected view')
    const enabled = await service.handle(
      {
        op: 'folder',
        revision: saved.view.revision,
        folder: { ...saved.view.folders[0], github: true },
        github: 'alice/my-memory',
      },
      '',
      () => true,
    )
    expect('view' in enabled).toBe(true)
    await service.sync.drain()
    expect(exportMemory).toHaveBeenCalledWith(
      expect.objectContaining({
        repository: 'alice/my-memory',
        customRepository: 'alice/my-memory',
      }),
    )

    // Cannot switch repo while folder/copies are still bound to old repo
    const latest = await service.handle({ op: 'list' }, '', () => true)
    if (!('view' in latest)) throw Error('expected view')
    const blocked = await service.handle(
      { op: 'githubRepo', revision: latest.view.revision, repository: 'alice/other-memory' },
      '',
      () => true,
    )
    expect('error' in blocked && blocked.error).toContain('撤回原仓库')
  } finally {
    service.sync.stop()
  }
})
