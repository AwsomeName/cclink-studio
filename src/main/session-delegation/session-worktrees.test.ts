import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { expect, it, vi } from 'vitest'
import type {
  AgentOpenSessionRequest,
  AgentOpenSessionResult,
} from '../../shared/ipc/agent-session-open'
import { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import { SessionOpenCoordinator } from '../agent/session-open-coordinator'
import { hashText, WorkspaceWorktreeService } from '../git/workspace-worktree-service'
import { withAuthorization } from '../mcp/modules/session/authorization-fixture'
import { SessionWorktreeRegistry, type SessionWorktreeBinding } from './session-worktrees'

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'M5a',
      GIT_COMMITTER_NAME: 'M5a',
      GIT_AUTHOR_EMAIL: 'test@example.org',
      GIT_COMMITTER_EMAIL: 'test@example.org',
    },
  }).trim()
}

const sourceId = 'agent-1-parent'
function request(root: string, worktree = 'test') {
  const requestId = randomUUID()
  const id = 'agent-' + requestId
  const input = { projectRoot: root, sourceId, requestId, worktree }
  const open = vi.fn(
    async (): Promise<AgentOpenSessionResult> => ({
      ok: true,
      requestId,
      sessionId: id,
      mode: 'draft',
    }),
  )
  return { id, requestId, input, open }
}

async function setup(home: string) {
  const root = join(home, 'repo'),
    data = join(home, 'data'),
    parent = join(home, 'trees')
  const directory = join(data, 'session-worktrees')
  const file = (id: string) => join(directory, hashText(id) + '.json')
  const read = (id: string): SessionWorktreeBinding => JSON.parse(readFileSync(file(id), 'utf8'))
  const put = (id: string, value: unknown) => writeFileSync(file(id), JSON.stringify(value))
  mkdirSync(data)
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  writeFileSync(join(root, 'a'), 'one')
  writeFileSync(join(root, '.gitignore'), '.env\nnode_modules/\n')
  git(root, 'add', 'a', '.gitignore')
  git(root, 'commit', '-qm', 'initial')
  const head = git(root, 'rev-parse', 'HEAD')
  const unused = vi.fn(async (_root: string, _id: string) => true)
  const owner = 'local:owner'
  const deleted = new Set<string>()
  const retained = vi.fn()
  const busy = vi.fn(() => false)
  const absent = vi.fn(
    async (path: string, key: string, id: string) =>
      path === root && key === owner && deleted.has(id),
  )
  const removeResumptions = vi.fn(async (_id: string) => {})
  let enabled = false
  function enableDeletion() {
    enabled = true
  }
  async function restart() {
    const state = new AgentRuntimeStateStore(join(data, 'state.json'))
    await state.load()
    const registry = new SessionWorktreeRegistry(data, state, {
      parent,
      unused,
      owner: () => (enabled ? owner : undefined),
      absent,
      busy,
      retained,
      removeResumptions,
    })
    await registry.load()
    return { state, registry }
  }
  const { registry, state } = await restart()
  async function create(name?: string) {
    const { id, input, open } = request(root, name)
    const result = await registry.create(input, open)
    return { id, ...result }
  }
  return {
    root,
    home,
    parent,
    data,
    directory,
    file,
    read,
    put,
    head,
    restart,
    unused,
    owner,
    deleted,
    absent,
    busy,
    retained,
    removeResumptions,
    enableDeletion,
    registry,
    state,
    create,
  }
}

// Keep teardown in the operation's own finally. A Vitest fixture can otherwise
// remove the repo on timeout while an outstanding Git call is still settling.
function test(
  name: string,
  use: (context: { repo: Awaited<ReturnType<typeof setup>> }) => Promise<void>,
  timeout = 30000,
) {
  it(
    name,
    async () => {
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'studio-m5a-')))
      try {
        const repo = await setup(home)
        try {
          await use({ repo })
        } finally {
          for (const row of git(repo.root, 'worktree', 'list', '--porcelain', '-z')
            .split('\0\0')
            .slice(1)
            .filter(Boolean)) {
            const path = row.split('\0')[0].slice('worktree '.length)
            expect(path.startsWith(repo.parent + sep)).toBe(true)
            git(repo.root, 'worktree', 'remove', '--force', path)
          }
        }
      } finally {
        vi.restoreAllMocks()
        rmSync(home, { recursive: true, force: true })
        expect(existsSync(home)).toBe(false)
      }
    },
    timeout,
  )
}

test('loads ready bindings with or without markers and isolates lost, mismatched or damaged registrations', async ({
  repo,
}) => {
  const { registry, root, file, read, put, state, restart } = repo
  expect(await registry.resolve(sourceId, root)).toEqual({ kind: 'unbound' })
  const { id, tree } = await repo.create()
  const binding = read(id)
  expect(binding).toEqual({
    version: 1,
    conversationId: id,
    projectRoot: root,
    state: 'ready',
    tree,
    createdAt: expect.any(Number),
  })
  expect(statSync(file(id)).mode & 0o777).toBe(0o600)
  expect(readdirSync(repo.directory)).toEqual([hashText(id) + '.json'])
  await state.setWorktree(id, false)
  const fresh = await restart()
  expect(fresh.registry.isBound(id)).toBe(true)
  expect(await fresh.registry.resolve(id, root)).toEqual({ kind: 'bound', tree, cwd: tree.path })
  await state.setWorktree(id, true)
  for (const phase of ['preparing', 'failed', 'releasing']) {
    put(id, { ...binding, state: phase })
    await expect((await restart()).registry.resolve(id, root)).rejects.toMatchObject({
      reason: 'worktree',
      message: expect.stringContaining(tree.path),
    })
    await expect(registry.resolve(id, root)).rejects.toThrow(tree.branch)
  }
  for (const change of [
    { projectRoot: repo.home },
    { conversationId: sourceId },
    { tree: undefined },
    { version: 2 },
    { tree: { ...tree, branch: 'delegate/other' } },
    { tree: { ...tree, path: root } },
    { extra: 'bad' },
  ]) {
    put(id, { ...binding, ...change })
    await expect(registry.resolve(id, root)).rejects.toMatchObject({ reason: 'worktree' })
  }
  put(id, { ...binding, tree: { ...tree, base: 'broken' } })
  await expect(registry.resolve(id, root)).rejects.toThrow(tree.branch)
  await expect(registry.resolve(id, root)).rejects.toThrow(tree.path)
  writeFileSync(file(id), '{')
  const other = (await restart()).registry
  await expect(other.resolve(id, root)).rejects.toThrow('损坏')
  expect(await other.resolve(sourceId, root)).toEqual({ kind: 'unbound' })
  rmSync(file(id))
  symlinkSync(join(repo.data, 'state.json'), file(id))
  await expect(registry.resolve(id, root)).rejects.toThrow('损坏')
  rmSync(file(id))
  await expect((await restart()).registry.resolve(id, root)).rejects.toThrow(
    '独立目录的登记已丢失，未在主目录运行',
  )
})

test('rechecks real Git branch, working directory and project on every resolution', async ({
  repo,
}) => {
  const { registry, root, home } = repo
  const { id, tree } = await repo.create()
  await expect(registry.resolve(id, home)).rejects.toMatchObject({ reason: 'worktree' })
  const link = join(tree.path, '.git')
  renameSync(link, link + '-real')
  symlinkSync(link + '-real', link)
  try {
    await expect(registry.resolve(id, root)).rejects.toThrow('失效')
  } finally {
    rmSync(link)
    renameSync(link + '-real', link)
  }
  git(tree.path, 'switch', '-q', '--detach')
  await expect(registry.resolve(id, root)).rejects.toThrow('失效')
  git(root, 'worktree', 'remove', tree.path)
  await expect(registry.resolve(id, root)).rejects.toThrow('失效')
})

test('opens only after durable publication, then preserves the binding on failed or uncertain first submission', async ({
  repo,
}) => {
  const { root, registry, state, read } = repo
  await state.beginRun({ conversationId: sourceId, workspaceKey: root, runId: 'parent' })
  const startStudioRun = vi.fn(async () => {
    throw Error('提交结果不明')
  })
  const events: string[] = []
  const open: SessionOpenCoordinator = new SessionOpenCoordinator({
    worktrees: registry,
    state: () => state,
    bridge: () => ({ startStudioRun }) as never,
    getWindow: () =>
      ({
        isDestroyed: () => false,
        webContents: {
          send: (_: string, req: AgentOpenSessionRequest) => {
            const sessionId = 'agent-' + req.requestId
            expect(req.worktree).toBe(read(sessionId).tree!.branch)
            events.push(read(sessionId).state)
            open.resolveOpenSession({
              requestId: req.requestId,
              ok: true,
              mode: 'draft',
              sessionId,
            })
          },
        },
      }) as never,
  })
  try {
    for (const phase of ['prepare', 'start']) {
      const { id, input, requestId } = request(root, phase)
      const result = await open.requestOpenSession(
        {
          workspaceKey: root,
          workspaceKind: 'local',
          sourceConversationId: sourceId,
          prompt: '提交',
          harness: 'codex',
          focus: false,
          send: true,
        },
        {
          requestId,
          runId: phase,
          check: vi.fn(),
          withBinding: async (reserved, dispatch) => {
            expect(reserved).toBe(requestId)
            return (await registry.create(input, dispatch)).result
          },
          prepare: async () => {
            events.push(phase)
            if (phase === 'prepare') throw Error('启动前失败')
          },
        },
      )
      expect(result).toMatchObject({ ok: false, sessionId: id, mode: 'draft' })
      expect(state.hasWorktree(id)).toBe(true)
      expect((await registry.resolve(id, root)).kind).toBe('bound')
    }
    expect(events).toEqual(['ready', 'prepare', 'ready', 'start'])
    expect(startStudioRun).toHaveBeenCalledOnce()
  } finally {
    open.dispose()
  }
})

test('restarts after each creation boundary without starting AI, changing Git or falling back', async ({
  repo,
}) => {
  const { root, state, registry, put, read, file, restart } = repo
  const { id, input, open } = request(root)
  const original = WorkspaceWorktreeService.prototype.create
  const phases: string[] = []
  async function interrupted(phase: string) {
    const fresh = await restart()
    expect(fresh.state.hasWorktree(id)).toBe(true)
    await expect(fresh.registry.resolve(id, root)).rejects.toMatchObject({ reason: 'worktree' })
    if (phase !== 'marker') {
      expect(read(id).plannedBranch).toBe('delegate/test')
      await expect(fresh.registry.resolve(id, root)).rejects.toThrow('delegate/test')
    }
    expect(open).not.toHaveBeenCalled()
    phases.push(phase)
  }
  const mark = state.setWorktree.bind(state)
  vi.spyOn(state, 'setWorktree').mockImplementation(async (key, bound) => {
    await mark(key, bound)
    if (bound && key === id && !existsSync(file(id))) await interrupted('marker')
  })
  vi.spyOn(WorkspaceWorktreeService.prototype, 'create').mockImplementationOnce(async function (
    this: WorkspaceWorktreeService,
    ...args
  ) {
    expect(read(id).state).toBe('preparing')
    await interrupted('preparing')
    const tree = await original.apply(this, args)
    await interrupted('git')
    expect(existsSync(tree.path)).toBe(true)
    return tree
  })
  await registry.create(input, async () => {
    const fresh = await restart()
    expect((await fresh.registry.resolve(id, root)).kind).toBe('bound')
    phases.push('ready')
    return open()
  })
  expect(phases).toEqual(['marker', 'preparing', 'git', 'ready'])
  expect(open).toHaveBeenCalledOnce()
  put(id, { ...read(id), state: 'preparing' })
  const fresh = await restart()
  expect(read(id).state).toBe('preparing')
  const next = request(root, 'next')
  await fresh.registry.create(next.input, next.open)
  expect(existsSync(file(id))).toBe(false)
  expect(fresh.state.hasWorktree(id)).toBe(false)
  expect(git(root, 'branch', '--list', 'delegate/test')).toBe('')
})

test('uses a durable project cache, excludes dependencies and uses the initiator HEAD unless overridden', async ({
  repo,
}) => {
  const { root, parent, head, registry } = repo
  writeFileSync(join(root, 'a'), 'dirty')
  mkdirSync(join(root, 'node_modules'))
  const { tree, id, warning } = await repo.create('Ab.d_1-2')
  expect(tree.branch).toBe('delegate/Ab.d_1-2')
  expect(tree.path.startsWith(join(parent, hashText(root).slice(0, 12), 'session-worktree-'))).toBe(
    true,
  )
  expect(tree.base).toBe(head)
  expect(existsSync(join(tree.path, 'node_modules'))).toBe(false)
  expect(readFileSync(join(tree.path, 'a'), 'utf8')).toBe('one')
  expect(warning).toContain('未提交的改动不在新目录中')
  expect(warning).toContain('node_modules')
  git(tree.path, 'commit', '-qm', 'second', '--allow-empty')
  const commit = git(tree.path, 'rev-parse', 'HEAD')
  for (const base of [undefined, 'main']) {
    const { input, open } = request(root, base ?? 'nested')
    const nested = await registry.create({ ...input, base, sourceId: id }, open)
    expect(nested.tree.base).toBe(base ? head : commit)
  }
})

test('rejects invalid parameters, unborn or non-root repositories and rolls back a failed checkout', async ({
  repo,
}) => {
  const { root, registry, state, home } = repo
  const { input, open, id } = request(root)
  const child = join(root, 'sub'),
    empty = join(home, 'empty')
  mkdirSync(child)
  mkdirSync(empty)
  git(empty, 'init', '-q')
  for (const change of [
    ...['', '../bad', '-option', 'a..b', 'end.', 'a.lock', 'x'.repeat(49), 'foo/bar', 'a\nb'].map(
      (worktree) => ({ worktree }),
    ),
    { worktree: undefined, base: 'main' },
    { reuseSession: true },
    { base: '--help' },
    { base: 'no-commit' },
    { projectRoot: home },
    { projectRoot: child },
    { projectRoot: empty },
    { sourceId: 'owner-test' },
    { requestId: '../a' },
  ]) {
    await expect(registry.create({ ...input, ...change }, open)).rejects.toMatchObject({
      reason: 'worktree',
    })
    expect(state.hasWorktree(id)).toBe(false)
    expect(existsSync(repo.file(id))).toBe(false)
  }
  expect(open).not.toHaveBeenCalled()
  expect(git(root, 'branch', '--list', 'delegate/*')).toBe('')
  expect(git(root, 'worktree', 'list')).not.toContain('session-worktree-')
})

test('compensates only an explicit refusal, protecting dirty, ignored, unmerged and moved heads', async ({
  repo,
}) => {
  const { root, registry, state, file, read } = repo
  git(root, 'switch', '-qc', 'other')
  git(root, 'commit', '--allow-empty', '-qm', 'not merged')
  git(root, 'switch', '-q', 'main')
  for (const name of ['clean', 'unmerged', 'modified', 'untracked', 'ignored', 'moved']) {
    const { id, input, requestId } = request(root, name)
    const { tree } = await registry.create(
      { ...input, base: name === 'unmerged' ? 'other' : 'main' },
      async () => {
        const path = read(id).tree!.path
        if (name === 'modified') writeFileSync(join(path, 'a'), 'user')
        if (name === 'untracked') writeFileSync(join(path, 'extra'), 'user')
        if (name === 'ignored') writeFileSync(join(path, '.env'), 'local')
        if (name === 'moved') git(path, 'commit', '--allow-empty', '-qm', 'unrelated')
        return { requestId, ok: false, code: 'CREATE_FAILED' }
      },
    )
    expect(existsSync(file(id))).toBe(false)
    expect(state.hasWorktree(id)).toBe(false)
    expect(existsSync(tree.path)).toBe(!['clean', 'unmerged'].includes(name))
    expect(!!git(root, 'branch', '--list', tree.branch)).toBe(name !== 'clean')
  }
}, 60000)

test('fences timed-out drafts, retries only idle failed trees on next creation, never on startup', async ({
  repo,
}) => {
  const { root, registry, state, read, restart } = repo
  const trees: { id: string; tree: NonNullable<SessionWorktreeBinding['tree']> }[] = []
  repo.unused.mockResolvedValue(false).mockResolvedValueOnce(true)
  for (const name of ['clean', 'dirty', 'active', 'draft']) {
    const { id, input, requestId } = request(root, name)
    const { tree } = await registry.create(input, async () => {
      if (name !== 'clean') writeFileSync(join(read(id).tree!.path, '.env'), 'preserve')
      return { requestId, ok: false, code: 'TIMEOUT' }
    })
    expect(read(id).state).toBe('failed')
    expect(state.hasWorktree(id)).toBe(true)
    expect(existsSync(tree.path)).toBe(name !== 'clean')
    trees.push({ id, tree })
  }
  for (const { tree } of trees.slice(1)) rmSync(join(tree.path, '.env'))
  repo.unused.mockClear().mockImplementation(async (_, id) => id !== trees[3].id)
  const fresh = await restart()
  expect(repo.unused).not.toHaveBeenCalled()
  for (const { id } of trees)
    await expect(fresh.registry.resolve(id, root)).rejects.toMatchObject({ reason: 'worktree' })
  expect(existsSync(trees[1].tree.path)).toBe(true)
  await fresh.state.beginRun({ conversationId: trees[2].id, runId: 'active', workspaceKey: root })
  const next = request(root, 'next')
  await fresh.registry.create(next.input, next.open)
  expect(existsSync(trees[1].tree.path)).toBe(false)
  expect(existsSync(trees[2].tree.path)).toBe(true)
  expect(existsSync(trees[3].tree.path)).toBe(true)
  expect(repo.unused).toHaveBeenCalledTimes(2)
  expect(fresh.state.hasWorktree(trees[1].id)).toBe(true)
  await expect(fresh.registry.resolve(trees[1].id, root)).rejects.toThrow('失效')
}, 60000)

test('serializes duplicate names and the last slot, counting inherited directories only once', async ({
  repo,
}) => {
  const { root, registry } = repo
  const first = await Promise.allSettled([repo.create('same'), repo.create('same')])
  expect(first.map((item) => item.status)).toEqual(['fulfilled', 'rejected'])
  expect(first[1]).toMatchObject({
    reason: { reason: 'worktree', message: expect.stringContaining('换名') },
  })
  if (first[0].status !== 'fulfilled') throw Error('missing first checkout')
  const { id, tree } = first[0].value
  const child = 'agent-2-branch'
  for (let i = 0; i < 2; i++)
    expect(await registry.inherit(id, child, root)).toMatchObject({ kind: 'bound', cwd: tree.path })
  for (let i = 2; i <= 7; i++) await repo.create('tree' + i)
  const last = await Promise.allSettled([repo.create('eighth'), repo.create('ninth')])
  expect(last.map((item) => item.status)).toEqual(['fulfilled', 'rejected'])
  expect(last[1]).toMatchObject({
    reason: { reason: 'worktree', message: expect.stringContaining('8') },
  })
  expect(git(root, 'branch', '--list', 'delegate/*').split('\n')).toHaveLength(8)
  await registry.releaseInherited(child, root)
  await registry.releaseInherited(child, root)
  expect((await registry.resolve(child, root)).kind).toBe('unbound')
  await expect(registry.releaseInherited(id, root)).rejects.toThrow('最后一个')
  expect(await registry.resolve(id, root)).toMatchObject({ kind: 'bound', cwd: tree.path })
}, 30000)

it('exposes only M5b start parameters and refuses conflicting or forged options through the real authorization broker', () =>
  withAuthorization(async (f) => {
    for (const mode of ['full', 'strict', 'auto', 'full'] as const) {
      const token = await f.nextTurn(mode)
      const start = (await f.inventory(token)).find((t) => t.name === 'studio_delegate_start') as {
        name: string
        inputSchema: { properties: object }
      }
      expect(Object.keys(start.inputSchema.properties).sort()).toEqual([
        'base',
        'harness',
        'reuseSession',
        'task',
        'timeoutMs',
        'wait',
        'watch',
        'worktree',
      ])
      expect(JSON.stringify(start)).toContain('worktree')
      f.decide('allow')
      const before = await f.effects()
      for (const extra of [
        { worktree: 'valid', reuseSession: true },
        { base: 'main' },
        { requestId: randomUUID() },
      ])
        expect(
          await f.call(token, 'studio_delegate_start', { task: 'test', ...extra }),
        ).toMatchObject({ code: 'INVALID_INPUT' })
      expect(await f.effects()).toEqual({ ...before, executed: before.executed + 3 })
    }
  }))

test('keeps the marker and withdraws stale ready state if a timeout cannot be persisted', async ({
  repo,
}) => {
  const { root, registry, state, file, read, restart } = repo
  const { id, input, requestId } = request(root)
  let path = ''
  await expect(
    registry.create(input, async () => {
      path = read(id).tree!.path
      vi.spyOn(
        registry as unknown as { write: (binding: SessionWorktreeBinding) => Promise<void> },
        'write',
      ).mockRejectedValueOnce(Error('disk full'))
      return { ok: false, requestId, code: 'TIMEOUT' }
    }),
  ).rejects.toMatchObject({ reason: 'worktree' })
  expect(state.hasWorktree(id)).toBe(true)
  expect(existsSync(file(id))).toBe(false)
  expect(existsSync(path)).toBe(true)
  await expect((await restart()).registry.resolve(id, root)).rejects.toThrow('登记已丢失')
})

test('rolls back a failed ready publication without dispatch and refuses to replay a published request', async ({
  repo,
}) => {
  const { root, registry, state, file } = repo
  const { id, input, open } = request(root)
  const store = registry as unknown as { write: (binding: SessionWorktreeBinding) => Promise<void> }
  const write = store.write.bind(store)
  vi.spyOn(store, 'write').mockImplementationOnce(write).mockRejectedValueOnce(Error('disk full'))
  await expect(registry.create(input, open)).rejects.toMatchObject({ reason: 'worktree' })
  expect(open).not.toHaveBeenCalled()
  expect(state.hasWorktree(id)).toBe(false)
  expect(existsSync(file(id))).toBe(false)
  expect(git(root, 'branch', '--list', 'delegate/test')).toBe('')
  await registry.create(input, open)
  await expect(registry.create(input, open)).rejects.toMatchObject({ reason: 'worktree' })
  expect(open).toHaveBeenCalledOnce()
}, 30000)

test('keeps the crash fence when only the planned branch is known, never claims a same-name checkout', async ({
  repo,
}) => {
  const { root, registry, put, read, restart } = repo
  const { id, input, open } = request(root)
  let preparing: SessionWorktreeBinding | undefined
  const create = WorkspaceWorktreeService.prototype.create
  vi.spyOn(WorkspaceWorktreeService.prototype, 'create').mockImplementationOnce(async function (
    this: WorkspaceWorktreeService,
    ...args
  ) {
    const tree = await create.apply(this, args)
    preparing = read(id)
    return tree
  })
  const { tree } = await registry.create(input, open)
  expect(preparing).toMatchObject({ state: 'preparing', plannedBranch: tree.branch })
  expect(preparing?.tree).toBeUndefined()
  put(id, preparing)
  const fresh = await restart()
  const next = request(root, 'another')
  await fresh.registry.create(next.input, next.open)
  expect(fresh.state.hasWorktree(id)).toBe(true)
  expect(existsSync(tree.path)).toBe(true)
  expect(git(root, 'branch', '--list', tree.branch)).toContain(tree.branch)
  await expect((await restart()).registry.resolve(id, root)).rejects.toThrow(tree.branch)
})

test('preserves an already visible draft and an unknown open even when Git is clean', async ({
  repo,
}) => {
  const { root, registry, state, unused, read, restart } = repo
  unused.mockResolvedValue(false)
  const saved = []
  for (const code of ['CREATE_FAILED', 'TIMEOUT'] as const) {
    const { id, input, requestId } = request(root, code)
    const { tree } = await registry.create(input, async () => ({ ok: false, requestId, code }))
    expect(unused).toHaveBeenCalledWith(root, id, sourceId)
    expect(read(id)).toMatchObject({ state: 'failed', sourceId })
    expect(state.hasWorktree(id)).toBe(true)
    expect(existsSync(tree.path)).toBe(true)
    saved.push({ id, tree })
  }
  unused.mockRejectedValue(Error('index offline'))
  const fresh = await restart()
  const next = request(root, 'next')
  await fresh.registry.create(next.input, next.open)
  for (const { id, tree } of saved) {
    await expect(fresh.registry.resolve(id, root)).rejects.toThrow(tree.branch)
    expect(existsSync(tree.path)).toBe(true)
  }
})

test('keeps hidden index flags during compensation and recovery, including unchanged files', async ({
  repo,
}) => {
  const { root, registry, read, restart } = repo
  const saved = []
  for (const flag of ['assume-unchanged', 'skip-worktree']) {
    const { id, input, requestId } = request(root, flag)
    const { tree } = await registry.create(input, async () => {
      const path = read(id).tree!.path
      git(path, 'update-index', '--' + flag, 'a')
      if (flag === 'skip-worktree') writeFileSync(join(path, 'a'), 'hidden edit')
      return { ok: false, requestId, code: flag === 'skip-worktree' ? 'TIMEOUT' : 'CREATE_FAILED' }
    })
    expect(existsSync(tree.path)).toBe(true)
    saved.push(tree)
  }
  const next = request(root, 'next')
  await (await restart()).registry.create(next.input, next.open)
  expect(git(saved[0].path, 'ls-files', '-v', 'a')).toBe('h a')
  expect(git(saved[1].path, 'ls-files', '-v', 'a')).toBe('S a')
  expect(readFileSync(join(saved[1].path, 'a'), 'utf8')).toBe('hidden edit')
}, 60000)

test('rejects symlinked cache and registration directories and rechecks a changed binding after Git', async ({
  repo,
}) => {
  const { root, parent, home, directory, registry, read, put } = repo
  const other = join(home, 'elsewhere')
  mkdirSync(other)
  symlinkSync(other, parent)
  await expect(repo.create()).rejects.toMatchObject({ reason: 'worktree' })
  expect(readdirSync(other)).toEqual([])
  rmSync(parent)
  const { id } = await repo.create()
  const ready = read(id)
  const check = WorkspaceWorktreeService.prototype.assertTree
  vi.spyOn(WorkspaceWorktreeService.prototype, 'assertTree').mockImplementationOnce(async function (
    this: WorkspaceWorktreeService,
    ...args
  ) {
    await check.apply(this, args)
    put(id, { ...ready, state: 'failed' })
  })
  await expect(registry.resolve(id, root)).rejects.toMatchObject({ reason: 'worktree' })
  renameSync(directory, directory + '-real')
  symlinkSync(other, directory)
  await expect(registry.resolve(sourceId, root)).rejects.toMatchObject({ reason: 'worktree' })
  await expect(repo.create('new')).rejects.toMatchObject({ reason: 'worktree' })
  expect(readdirSync(other)).toEqual([])
})

test('counts cumulative edits and only this turn, including reversions, commits and truncation', async ({
  repo,
}) => {
  const { id, tree } = await repo.create()
  const { root, registry } = repo
  await registry.beginTurn(id, 'first', root, tree)
  writeFileSync(join(tree.path, 'a'), 'two')
  git(tree.path, 'commit', '-qam', 'by agent')
  writeFileSync(join(tree.path, 'untracked'), 'extra')
  await registry.finishTurn(id, 'first')
  expect(registry.turnFacts(id, root, 'first')).toMatchObject({
    worktree: tree,
    changedFiles: ['a', 'untracked'],
    totalChangedFiles: 2,
  })
  await registry.beginTurn(id, 'second', root, tree)
  writeFileSync(join(tree.path, 'a'), 'one')
  await registry.finishTurn(id, 'second')
  expect(registry.turnFacts(id, root, 'second')).toMatchObject({
    changedFiles: ['a'],
    totalChangedFiles: 1,
  })
  await registry.beginTurn(id, 'third', root, tree)
  for (let n = 0; n < 201; n++) writeFileSync(join(tree.path, 'new' + n), 'file')
  await registry.finishTurn(id, 'third')
  expect(registry.turnFacts(id, root, 'third')).toMatchObject({
    totalChangedFiles: 202,
    changedFiles: expect.objectContaining({ length: 200 }),
    warning: expect.stringContaining('截断'),
  })
  const fail = vi
    .spyOn(WorkspaceWorktreeService.prototype, 'snapshot')
    .mockRejectedValueOnce(Error('private'))
  try {
    await registry.beginTurn(id, 'failed', root, tree)
    await registry.finishTurn(id, 'failed')
    expect(registry.turnFacts(id, root, 'failed')).toMatchObject({
      changedFiles: [],
      warning: expect.stringContaining('失败'),
    })
  } finally {
    fail.mockRestore()
  }
})

test('reports committed ignored paths and hidden edits without copying contents to turn facts', async ({
  repo,
}) => {
  const { registry, root } = repo
  const { id, tree } = await repo.create()
  const cwd = tree.path
  await registry.beginTurn(id, 'commit', root, tree)
  writeFileSync(join(cwd, '.env'), 'private-sample')
  git(cwd, 'add', '-f', '.env')
  git(cwd, 'commit', '-qm', 'tracked')
  await registry.finishTurn(id, 'commit')
  expect(registry.turnFacts(id, root, 'commit')).toMatchObject({
    changedFiles: ['.env'],
    totalChangedFiles: 1,
  })
  git(cwd, 'update-index', '--skip-worktree', 'a')
  git(cwd, 'update-index', '--assume-unchanged', '.env')
  const flags = git(cwd, 'ls-files', '-v')
  await registry.beginTurn(id, 'edit', root, tree)
  writeFileSync(join(cwd, 'a'), 'private-sample'.repeat(700000))
  writeFileSync(join(cwd, '.env'), 'private-sample-edited')
  expect(git(cwd, 'status', '--porcelain')).toBe('')
  await registry.finishTurn(id, 'edit')
  const facts = registry.turnFacts(id, root, 'edit')
  expect(facts).toMatchObject({ changedFiles: ['.env', 'a'], totalChangedFiles: 2 })
  expect(JSON.stringify(facts)).not.toContain('private-sample')
  expect(git(cwd, 'ls-files', '-v')).toBe(flags)
})

test('never accepts the project itself as a split execution root even from a malformed ready entry', async ({
  repo,
}) => {
  const { id, tree } = await repo.create()
  repo.put(id, { ...repo.read(id), tree: { ...tree, path: repo.root } })
  const { registry } = await repo.restart()
  expect(registry.isBound(id)).toBe(true)
  expect(registry.matches(id, repo.root, repo.root)).toBe(false)
  await expect(registry.resolve(id, repo.root)).rejects.toMatchObject({ reason: 'worktree' })
  expect(registry.matches(id, repo.root, repo.root)).toBe(false)
})

test('retains edits, untracked and every kind of ignored file, notifies once and frees slots', async ({
  repo,
}) => {
  const { root, registry, owner, deleted, retained, state, file } = repo
  repo.enableDeletion()
  writeFileSync(join(root, '.git/info/exclude'), 'config.local\n*.opaque\n')
  for (const [i, name] of [
    'a',
    'untracked',
    '.env',
    'config.local',
    'node_modules/pkg',
    'other.opaque',
  ].entries()) {
    const { id, tree } = await repo.create('case' + i)
    if (name.includes('/')) mkdirSync(join(tree.path, 'node_modules'))
    writeFileSync(join(tree.path, name), 'private contents')
    deleted.add(id)
    await registry.conversationDeleted(root, owner, id)
    await registry.conversationDeleted(root, owner, id)
    expect(readFileSync(join(tree.path, name), 'utf8')).toBe('private contents')
    expect(git(root, 'rev-parse', tree.branch)).toBe(repo.head)
    expect(state.hasWorktree(id)).toBe(false)
    expect(existsSync(file(id))).toBe(false)
    expect(retained).toHaveBeenCalledTimes(i + 1)
    expect(retained).toHaveBeenLastCalledWith(tree, true)
    expect(JSON.stringify(retained.mock.calls)).not.toContain('private contents')
  }
}, 60000)

test('removes clean checkouts but only deletes merged tips, including a custom unmerged base', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { root, owner, registry, deleted, retained, state } = repo
  const side = git(root, 'commit-tree', 'HEAD^{tree}', '-p', repo.head, '-m', 'side')
  for (const name of ['base', 'unmerged', 'merged', 'unchanged']) {
    const { id, input, open } = request(root, name)
    const { tree } = await registry.create(
      { ...input, base: name === 'base' ? side : undefined },
      open,
    )
    if (name === 'merged' || name === 'unmerged')
      git(tree.path, 'commit', '--allow-empty', '-qm', name)
    const tip = git(tree.path, 'rev-parse', 'HEAD')
    if (name === 'merged') git(root, 'merge', '--ff-only', tree.branch)
    await state.beginRun({ conversationId: id, runId: name, workspaceKey: root })
    await state.finishRun(id, name, 'succeeded')
    deleted.add(id)
    await registry.conversationDeleted(root, owner, id)
    expect(existsSync(tree.path)).toBe(false)
    if (name === 'base' || name === 'unmerged') {
      expect(git(root, 'rev-parse', tree.branch)).toBe(tip)
      expect(retained).toHaveBeenLastCalledWith(tree, false)
    } else expect(git(root, 'branch', '--list', tree.branch)).toBe('')
  }
  expect(retained).toHaveBeenCalledTimes(2)
}, 60000)

test('serializes shared deletion and releases the final binding only once even for simultaneous deletes', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { root, owner, deleted, registry, read, state } = repo
  const original = WorkspaceWorktreeService.prototype.removeIf
  const remove = vi
    .spyOn(WorkspaceWorktreeService.prototype, 'removeIf')
    .mockImplementation(async function (this: WorkspaceWorktreeService, ...args) {
      const last = state.worktreeIds()
      expect(last).toHaveLength(1)
      expect(read(last[0]!)).toMatchObject({ state: 'releasing', releaseHead: repo.head })
      return original.apply(this, args)
    })
  for (const mode of ['serial', 'parallel']) {
    const { id, tree } = await repo.create(mode)
    const branch = 'agent-3-' + mode
    await registry.inherit(id, branch, root)
    deleted.add(id)
    const first = registry.conversationDeleted(root, owner, id)
    if (mode === 'serial') {
      await first
      expect(state.hasWorktree(id)).toBe(false)
      expect(await registry.resolve(branch, root)).toMatchObject({ cwd: tree.path })
      expect(remove).not.toHaveBeenCalled()
    }
    deleted.add(branch)
    await Promise.all([first, registry.conversationDeleted(root, owner, branch)])
    expect(state.worktreeIds()).toEqual([])
    expect(existsSync(tree.path)).toBe(false)
    expect(git(root, 'branch', '--list', tree.branch)).toBe('')
  }
  expect(remove).toHaveBeenCalledTimes(2)
})

test('rejects a mismatched owner or project, present conversation and active run; clears resumptions even for unbound parents', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { root, owner, registry, deleted, state, removeResumptions } = repo
  const { id, tree } = await repo.create()
  await registry.conversationDeleted(root, owner, id)
  deleted.add(id)
  await registry.conversationDeleted(root, 'local:other', id)
  await registry.conversationDeleted(repo.home, owner, id)
  await state.beginRun({ conversationId: id, runId: 'active', workspaceKey: root })
  await registry.conversationDeleted(root, owner, id)
  expect(removeResumptions).not.toHaveBeenCalled()
  expect(await registry.resolve(id, root)).toMatchObject({ cwd: tree.path })
  deleted.add(sourceId)
  await registry.conversationDeleted(root, owner, sourceId)
  expect(removeResumptions).toHaveBeenCalledWith(sourceId)
  await state.finishRun(id, 'active', 'cancelled')
  await repo.create('retry')
  expect(existsSync(tree.path)).toBe(false)
})

test('rechecks checkout, tip and occupancy inside the Git lock and preserves missing or unverifiable trees', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { registry, owner, root, deleted, retained } = repo
  const original = WorkspaceWorktreeService.prototype.removeIf
  for (const mode of ['switch', 'commit', 'occupied', 'missing', 'unknown']) {
    const { id, tree } = await repo.create(mode)
    const other = join(repo.parent, 'other')
    if (mode === 'missing') git(root, 'worktree', 'remove', tree.path)
    else if (mode === 'unknown')
      vi.spyOn(WorkspaceWorktreeService.prototype, 'inspect').mockRejectedValueOnce(
        Error('unavailable'),
      )
    else
      vi.spyOn(WorkspaceWorktreeService.prototype, 'removeIf').mockImplementationOnce(
        async function (this: WorkspaceWorktreeService, project, ref, decide) {
          return original.call(this, project, ref, (status) => {
            const choice = decide(status)
            if (mode === 'switch') git(tree.path, 'switch', '-qc', 'manual')
            if (mode === 'commit') git(tree.path, 'commit', '--allow-empty', '-qm', 'late')
            if (mode === 'occupied') {
              git(root, 'worktree', 'add', '-q', '--detach', other, tree.branch)
              git(other, 'symbolic-ref', 'HEAD', 'refs/heads/' + tree.branch)
            }
            return choice
          })
        },
      )
    deleted.add(id)
    await registry.conversationDeleted(root, owner, id)
    expect(existsSync(tree.path)).toBe(mode !== 'missing')
    expect(git(root, 'branch', '--list', tree.branch)).toContain(tree.branch)
    expect(retained).toHaveBeenLastCalledWith(tree, mode !== 'missing')
  }
}, 60000)

test('does not treat a damaged or missing shared binding as the last checkout', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { root, owner, registry, deleted, file } = repo
  const { id, tree } = await repo.create()
  const other = 'agent-2-other'
  await registry.inherit(id, other, root)
  rmSync(file(other))
  deleted.add(id)
  await (await repo.restart()).registry.conversationDeleted(root, owner, id)
  expect(existsSync(tree.path)).toBe(true)
  expect(git(root, 'rev-parse', tree.branch)).toBe(tree.base)
})

test('recovers exactly once on creation after interruptions before and after releasing, Git cleanup, and marker removal', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { root, owner, deleted, read, file, restart, absent } = repo
  for (const stage of ['before', 'after', 'removed', 'marker', 'finished']) {
    const { registry, state } = await restart()
    const { input, open, id } = request(root, stage)
    const { tree } = await registry.create(input, open)
    const store = registry as unknown as {
      write: (binding: SessionWorktreeBinding) => Promise<void>
      retire: (binding: SessionWorktreeBinding, owner: string) => Promise<void>
    }
    const write = store.write.bind(store)
    if (stage === 'before' || stage === 'after')
      vi.spyOn(store, 'write').mockImplementationOnce(async (binding) => {
        if (stage === 'after') await write(binding)
        throw Error('exit')
      })
    if (stage === 'removed') vi.spyOn(store, 'retire').mockRejectedValueOnce(Error('exit'))
    if (stage === 'marker' || stage === 'finished') {
      const mark = state.setWorktree.bind(state)
      vi.spyOn(state, 'setWorktree').mockImplementationOnce(async (...args) => {
        expect(existsSync(file(id))).toBe(false)
        if (stage === 'finished') await mark(...args)
        throw Error('exit')
      })
    }
    deleted.add(id)
    await expect(registry.conversationDeleted(root, owner, id)).rejects.toMatchObject({
      reason: 'worktree',
    })
    const present = ['before', 'after'].includes(stage)
    if (present || stage === 'removed')
      expect(read(id).state).toBe(stage === 'before' ? 'ready' : 'releasing')
    expect(existsSync(tree.path)).toBe(present)
    absent.mockClear()
    const fresh = await restart()
    expect(absent).not.toHaveBeenCalled()
    expect(fresh.state.hasWorktree(id)).toBe(stage !== 'finished')
    expect(existsSync(tree.path)).toBe(present)
    const next = request(root, 'next' + stage)
    await fresh.registry.create(next.input, next.open)
    expect(existsSync(tree.path)).toBe(false)
    expect(existsSync(file(id))).toBe(false)
    expect(existsSync(file(id) + '.released')).toBe(false)
    expect(fresh.state.hasWorktree(id)).toBe(false)
    expect(git(root, 'branch', '--list', tree.branch)).toBe('')
    expect(repo.retained).not.toHaveBeenCalled()
    expect(absent.mock.calls.filter(([, , key]) => key === id).length).toBeLessThanOrEqual(2)
  }
}, 60000)

test('serializes ninth creation with retirement, counts retained directories as free and does not retry until creation', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { root, registry, owner, deleted } = repo
  const first = await repo.create('one')
  for (let n = 2; n <= 8; n++) await repo.create('tree' + n)
  writeFileSync(join(first.tree.path, '.env'), 'local')
  deleted.add(first.id)
  const [, last] = await Promise.all([
    registry.conversationDeleted(root, owner, first.id),
    repo.create('ninth'),
  ])
  expect(existsSync(first.tree.path)).toBe(true)
  expect(repo.state.worktreeIds()).toHaveLength(8)
  expect(last.tree.branch).toBe('delegate/ninth')
  await expect(repo.create('tenth')).rejects.toThrow('8')
  expect(repo.retained).toHaveBeenCalledOnce()
}, 60000)

test('never reaps an unpublished native draft, rechecks a released tip after restart and retries an orphan only once per creation', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { root, registry, owner, deleted, absent, put, read, head } = repo
  const { id, tree } = await repo.create('draft')
  const child = 'agent-3-draft'
  await registry.inherit(id, child, root)
  deleted.add(child)
  await repo.create('parallel')
  expect(registry.isBound(child)).toBe(true)
  await registry.conversationDeleted(root, owner, child)
  put(id, { ...read(id), state: 'releasing', releaseHead: head })
  git(tree.path, 'commit', '--allow-empty', '-qm', 'late change')
  deleted.add(id)
  const fresh = await repo.restart()
  const next = request(root, 'retry')
  absent.mockClear().mockImplementation(async (_, __, key) => {
    if (key === id && absent.mock.calls.filter(([, , k]) => k === id).length === 1)
      throw Error('offline')
    return deleted.has(key)
  })
  const check = vi.spyOn(WorkspaceWorktreeService.prototype, 'removeIf')
  await fresh.registry.create(next.input, next.open)
  expect(existsSync(tree.path)).toBe(true)
  expect(git(root, 'rev-parse', tree.branch)).not.toBe(head)
  expect(check).not.toHaveBeenCalled()
  const last = request(root, 'final')
  await fresh.registry.create(last.input, last.open)
  expect(check).toHaveBeenCalledOnce()
  expect(existsSync(tree.path)).toBe(true)
  expect(fresh.state.hasWorktree(id)).toBe(false)
  expect(repo.retained).toHaveBeenCalledExactlyOnceWith(tree, true)
})

it('keeps deletion, marker changes and worktree projection out of model arguments in every mode', () =>
  withAuthorization(async (f) => {
    const deleted = vi.spyOn(f.open.worktrees!, 'conversationDeleted')
    const marker = vi.spyOn(f.state, 'setWorktree')
    f.decide('allow')
    for (const mode of ['full', 'strict', 'auto', 'full'] as const) {
      const token = await f.nextTurn(mode)
      const before = await f.effects()
      const forged = [
        { delegationWorktree: 'delegate/display' },
        { ownerKey: 'other', conversationId: f.c.id },
        { state: 'releasing', releaseHead: 'a'.repeat(40) },
        { conversationHistoryMutation: { type: 'delete-conversation', conversationId: f.c.id } },
      ]
      for (const fields of forged)
        expect(
          await f.call(token, 'studio_delegate_start', { task: 'edit', ...fields }),
        ).toMatchObject({ code: 'INVALID_INPUT' })
      expect(await f.effects()).toEqual({ ...before, executed: before.executed + forged.length })
    }
    expect(deleted).not.toHaveBeenCalled()
    expect(marker).not.toHaveBeenCalled()
  }))

test('never resumes removal against a replacement checkout at the same path, branch and tip', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { root, deleted, put, read, head, restart } = repo
  const { id, tree } = await repo.create('reused')
  put(id, { ...read(id), state: 'releasing', releaseHead: head })
  deleted.add(id)
  git(root, 'worktree', 'remove', tree.path)
  git(root, 'branch', '-d', tree.branch)
  git(root, 'worktree', 'add', '-qb', tree.branch, tree.path, head)
  const fresh = await restart()
  const next = request(root, 'next')
  await fresh.registry.create(next.input, next.open)
  expect(existsSync(tree.path)).toBe(true)
  expect(git(root, 'rev-parse', tree.branch)).toBe(head)
  expect(fresh.state.hasWorktree(id)).toBe(false)
  expect(repo.retained).toHaveBeenCalledExactlyOnceWith(tree, true)
})

test('retains a checkout if hidden flags appear during the locked decision', async ({ repo }) => {
  repo.enableDeletion()
  const { root, deleted, owner, registry } = repo
  const original = WorkspaceWorktreeService.prototype.removeIf
  const { id, tree } = await repo.create('hidden')
  deleted.add(id)
  vi.spyOn(WorkspaceWorktreeService.prototype, 'removeIf').mockImplementationOnce(async function (
    this: WorkspaceWorktreeService,
    project,
    ref,
    decide,
  ) {
    return original.call(this, project, ref, (status) => {
      const choice = decide(status)
      git(tree.path, 'update-index', '--skip-worktree', 'a')
      return choice
    })
  })
  await registry.conversationDeleted(root, owner, id)
  expect(existsSync(tree.path)).toBe(true)
  expect(git(tree.path, 'ls-files', '-v', 'a')).toBe('S a')
})

test('retains nested ignored files and files excluded only by the user’s global Git config', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { root, owner, registry, deleted, home } = repo
  const config = join(home, 'global.config')
  const excludes = join(home, 'ignore')
  writeFileSync(excludes, '*.private\n')
  git(root, 'config', '--file', config, 'core.excludesFile', excludes)
  for (const [i, name] of [
    'deep/config/.env',
    'nested/node_modules/pkg/data',
    'deep/local.private',
  ].entries()) {
    const { id, tree } = await repo.create('nested' + i)
    const path = join(tree.path, name)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, 'preserve')
    if (name.endsWith('.private')) {
      expect(
        execFileSync('git', ['check-ignore', name], {
          cwd: tree.path,
          env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' },
          encoding: 'utf8',
        }).trim(),
      ).toBe(name)
      expect(git(tree.path, 'status', '--porcelain', '--untracked-files=all')).toContain(
        '?? ' + name,
      )
    }
    deleted.add(id)
    await registry.conversationDeleted(root, owner, id)
    expect(readFileSync(path, 'utf8')).toBe('preserve')
    expect(git(root, 'rev-parse', tree.branch)).toBe(tree.base)
  }
})

test('keeps the branch after a crash between directory removal and branch handling, even if reused', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { root, deleted, put, read, head, restart, retained } = repo
  for (const stage of ['missing', 'replaced', 'branchonly', 'directoryonly', 'legacy']) {
    const { id, input, open } = request(root, stage)
    const { tree } = await (await restart()).registry.create(input, open)
    const binding = read(id)
    if (stage === 'legacy') delete binding.checkout
    put(id, { ...binding, state: 'releasing', releaseHead: head })
    if (stage === 'branchonly') git(tree.path, 'switch', '-q', '--detach')
    else if (stage !== 'legacy') git(root, 'worktree', 'remove', tree.path)
    if (stage === 'replaced' || stage === 'branchonly') {
      git(root, 'branch', '-d', tree.branch)
      git(root, 'branch', tree.branch, head)
    }
    if (stage === 'branchonly') git(tree.path, 'switch', '-q', tree.branch)
    if (stage === 'directoryonly') git(root, 'worktree', 'add', '-q', tree.path, tree.branch)
    deleted.add(id)
    const fresh = await restart()
    const next = request(root, 'next' + stage)
    await fresh.registry.create(next.input, next.open)
    const exists = stage !== 'missing' && stage !== 'replaced'
    expect(existsSync(tree.path)).toBe(exists)
    expect(git(root, 'rev-parse', tree.branch)).toBe(head)
    expect(fresh.state.hasWorktree(id)).toBe(false)
    expect(retained).toHaveBeenLastCalledWith(tree, exists)
  }
  expect(retained).toHaveBeenCalledTimes(5)
}, 60000)

test('rechecks a newly busy session after the locked decision and rejects another project’s unbound parent', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { root, deleted, owner, registry, busy, state, removeResumptions } = repo
  await state.beginRun({ conversationId: sourceId, runId: 'foreign', workspaceKey: repo.home })
  await state.finishRun(sourceId, 'foreign', 'succeeded')
  deleted.add(sourceId)
  await registry.conversationDeleted(root, owner, sourceId)
  expect(removeResumptions).not.toHaveBeenCalled()
  const { id, tree } = await repo.create('latebusy')
  deleted.add(id)
  const original = WorkspaceWorktreeService.prototype.removeIf
  vi.spyOn(WorkspaceWorktreeService.prototype, 'removeIf').mockImplementationOnce(async function (
    this: WorkspaceWorktreeService,
    project,
    ref,
    decide,
  ) {
    return original.call(this, project, ref, (status) => {
      const choice = decide(status)
      busy.mockReturnValue(true)
      return choice
    })
  })
  await registry.conversationDeleted(root, owner, id)
  expect(busy).toHaveReturnedWith(true)
  expect(existsSync(tree.path)).toBe(true)
  expect(state.hasWorktree(id)).toBe(true)
  expect(git(root, 'rev-parse', tree.branch)).toBe(tree.base)
})

test('fences main-directory fallback and deletion while runtime markers are unverifiable', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { id, tree } = await repo.create()
  const file = join(repo.data, 'state.json')
  const original = readFileSync(file)
  writeFileSync(file, '{"schemaVersion":2}')
  repo.deleted.add(id)
  const { state, registry } = await repo.restart()
  await expect(registry.resolve(sourceId, repo.root)).rejects.toThrow('账本')
  await expect(registry.resolve(id, repo.home)).rejects.toThrow('账本')
  await expect(registry.conversationDeleted(repo.root, repo.owner, id)).rejects.toThrow('账本')
  expect(repo.removeResumptions).not.toHaveBeenCalled()
  expect(repo.read(id).state).toBe('ready')
  expect(existsSync(tree.path)).toBe(true)
  expect(readFileSync(file, 'utf8')).toBe('{"schemaVersion":2}')
  writeFileSync(file, original)
  await state.load()
  await expect(registry.resolve(id, repo.home)).rejects.toThrow('当前项目不符')
  expect(await registry.resolve(id, repo.root)).toMatchObject({ kind: 'bound', cwd: tree.path })
})

test('a registration alone can verify the project but cannot authorize Git cleanup after a ledger reset', async ({
  repo,
}) => {
  repo.enableDeletion()
  const { id, tree } = await repo.create()
  const sibling = 'agent-2-other'
  await repo.registry.inherit(id, sibling, repo.root)
  rmSync(repo.file(sibling))
  const file = join(repo.data, 'state.json')
  writeFileSync(file, '{')
  const { registry, state } = await repo.restart()
  expect(state.hasWorktree(id)).toBe(false)
  expect(state.recoveryWarning).toContain('备份')
  await expect(registry.resolve(id, repo.home)).rejects.toThrow('当前项目不符')
  expect(await registry.resolve(id, repo.root)).toMatchObject({ kind: 'bound', cwd: tree.path })
  repo.deleted.add(id)
  await registry.conversationDeleted(repo.root, repo.owner, id)
  expect(existsSync(tree.path)).toBe(true)
  expect(git(repo.root, 'rev-parse', tree.branch)).toBe(tree.base)
})
