import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexHostError, type CodexHostClient } from './codexhost-client'
import { CodexHostSessionService } from './codexhost-session-service'
import { CodexHostSessionStore } from './codexhost-session-store'
import { sessionKey } from './codexhost-session-key'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'

const machineId = '0b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a11'
const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: machineId,
  path: '/project',
  workspaceId: '/project',
}
const connection = {
  id: machineId,
  name: 'Mac',
  origin: 'http://127.0.0.1:4410',
  token: 'unused-test-token',
  addedAt: 1,
}
const key = (id: string) => sessionKey({ machineId, workspacePath: ref.path, id })
const input = { sessionId: key('source'), turnId: '1' }
function turn(n: number, prefix = '') {
  return {
    id: prefix + n,
    status: 'completed',
    items: [
      { id: prefix + 'q', type: 'userMessage', content: [{ type: 'text', text: 'city ' + n }] },
      { id: prefix + 'a', type: 'agentMessage', text: 'answer ' + n },
    ],
  }
}
type Row = Record<string, unknown>
const dirs: string[] = []
const services: CodexHostSessionService[] = []
afterEach(() => {
  for (const service of services.splice(0)) service.dispose()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function fixture(harness = 'codex') {
  const dir = mkdtempSync(join(tmpdir(), 'branch-test-'))
  dirs.push(dir)
  const native = harness === 'codex'
  const folder = join(dir, 'codexhost')
  const store = new CodexHostSessionStore(dir)
  store.setChatEnabled(machineId, true)
  const source = {
    machineId,
    workspacePath: ref.path,
    id: 'source',
    harness,
    title: '城市',
    createdAt: 1,
    updatedAt: 1,
  }
  store.upsert(source)
  const thread = (id: string) => ({
    id,
    cwd: ref.path,
    name: '城市',
    modelProvider: native ? 'openai' : 'codexhost',
    ...(id === 'source' ? {} : { forkedFromId: 'source' }),
  })
  const configuration = {
    effectivePermissionModeId: native ? ':workspace' : 'default',
    effectiveModel: { id: 'model' },
  }
  const page = (id: string, data: Row[]) => ({
    thread: thread(id),
    configuration,
    turnsPage: { data },
    interactions: [],
  })
  const before: Row = page('source', [turn(3), turn(2), turn(1)])
  const after: Row = page('child', [turn(1, 'new')])
  const snapshot = vi.fn(async (id: string) => (id === 'source' ? before : after))
  const chat = vi.fn(async (): Promise<Row> => ({ thread: after.thread }))
  const rows: Row[] = [thread('source')]
  const call = vi.fn(async (method: string, params: Row): Promise<Row> => {
    if (method === 'thread/read') return { thread: thread(String(params.threadId)) }
    if (method === 'thread/list') return { data: rows, nextCursor: null }
    if (method === 'codexhost/thread/ownership/list')
      return {
        threads: (params.threadIds as string[]).map((threadId) => ({
          threadId,
          harnessId: harness,
        })),
      }
    if (method === 'codexhost/thread/tree/read') return { parents: {} }
    return {}
  })
  const start = (db: CodexHostSessionStore) => {
    const service = new CodexHostSessionService({
      connections: { get: () => connection, list: () => [] },
      store: db,
      emit: () => {},
      createClient: () => ({ chat, snapshot, call }) as unknown as CodexHostClient,
    })
    services.push(service)
    return service
  }
  return {
    dir,
    folder,
    rows,
    store,
    start,
    service: start(store),
    before,
    after,
    chat,
    call,
    snapshot,
    thread,
    configuration,
  }
}

it('keeps ordinary read-only threads branchable with the same profile and approval protection', async () => {
  const { service, configuration, chat, after, thread } = fixture()
  configuration.effectivePermissionModeId = ':read-only'
  const source = await service.readSession(input.sessionId)
  expect(source.approval?.protected).toBe(true)
  expect(source.fork).not.toBe(false)
  const branch = await service.branchSession(input)
  expect(chat).toHaveBeenCalledExactlyOnceWith('thread/fork', {
    threadId: 'source',
    lastTurnId: '1',
    excludeTurns: true,
    deferGoalContinuation: true,
    permissions: ':read-only',
  })
  const child = await service.readSession(key(branch.id))
  expect(child.approval?.protected).toBe(true)
  expect(child.fork).not.toBe(false)
  after.thread = thread('widened')
  after.configuration = { ...configuration, effectivePermissionModeId: ':workspace' }
  await expect(service.branchSession(input)).rejects.toThrow('权限档与来源不一致')
})

it.each(['review', 'create-home'] as const)(
  'does not offer or execute forks of completed %s sessions',
  async (purpose) => {
    const { service, chat, snapshot, store } = fixture()
    const thread = { id: 'special', cwd: ref.path, modelProvider: 'openai' }
    const configuration = { effectivePermissionModeId: ':read-only' }
    chat.mockResolvedValueOnce({ thread }).mockResolvedValueOnce({ turn: { id: '1' } })
    snapshot.mockResolvedValueOnce({ thread, configuration, turnsPage: { data: [] } })
    if (purpose === 'review') await service.startReview({ machineId, text: '评审材料' })
    else await service.createSession({ ref, harness: 'codex', purpose, text: '# 首页' })
    snapshot.mockResolvedValue({
      thread,
      configuration,
      turnsPage: { data: [turn(1)] },
      interactions: [],
    })
    const sessionId = key(thread.id)
    expect(store.participation(sessionId)).toBe(purpose === 'review' ? 'protected' : 'home')
    expect(await service.readSession(sessionId)).toMatchObject({
      fork: false,
      forkBlock: 'protected',
      turns: [{ state: 'completed' }],
    })
    await expect(service.branchSession({ sessionId, turnId: '1' })).rejects.toThrow('普通会话')
    expect(chat).toHaveBeenCalledTimes(2)
  },
)

describe.each(['codex', 'claude-code'])('Host branch %s', (harness) => {
  it.each([1, 2, 3])('verifies inclusive boundary %i despite reassigned IDs', async (n) => {
    const { service, after, chat, folder } = fixture(harness)
    after.turnsPage = { data: Array.from({ length: n }, (_, i) => turn(n - i, 'new')) }
    const child = await service.branchSession({ ...input, turnId: String(n) })
    expect(chat).toHaveBeenCalledExactlyOnceWith('thread/fork', {
      threadId: 'source',
      lastTurnId: String(n),
      excludeTurns: true,
      ...(harness === 'codex' ? { permissions: ':workspace', deferGoalContinuation: true } : {}),
    })
    expect(child).toMatchObject({
      id: 'child',
      harness,
      title: '⑂ 城市 · 分支 1',
      branch: { sourceId: key('source'), turnId: String(n), boundaryTurnId: 'new' + n },
    })
    expect(readFileSync(join(folder, 'sessions.json'), 'utf8')).not.toContain('boundaryTurnId')
  })
})
it('paginates both sides, comparing the common summary for older turns', async () => {
  const { service, before, after, call } = fixture()
  before.turnsPage = { data: [turn(3)], nextCursor: 'older' }
  after.turnsPage = { data: [turn(2, 'new')], nextCursor: 'first' }
  call
    .mockResolvedValueOnce({ data: [turn(2), { ...turn(1), itemsView: 'summary' }] })
    .mockResolvedValueOnce({ data: [turn(1, 'new')] })
  expect((await service.branchSession({ ...input, turnId: '2' })).branch?.boundaryTurnId).toBe(
    'new2',
  )
})
it.each([
  ['wrong history', { turnsPage: { data: [turn(2)] } }],
  ['too long', { turnsPage: { data: [turn(2), turn(1)] } }],
  ['empty', { turnsPage: { data: [] } }],
  [
    'wrong permission',
    {
      configuration: { effectivePermissionModeId: ':danger-full-access', effectiveModel: 'model' },
    },
  ],
  [
    'wrong model',
    { configuration: { effectivePermissionModeId: ':workspace', effectiveModel: 'other' } },
  ],
  ['wrong cwd', { thread: { id: 'child', forkedFromId: 'source', cwd: '/other' } }],
  ['wrong origin', { thread: { id: 'child', forkedFromId: 'other', cwd: '/project' } }],
  ['same thread', { thread: { id: 'source', cwd: '/project' } }],
] as const)('does not bind or delete an unverified branch (%s)', async (_, change) => {
  const { service, after, store, chat } = fixture()
  Object.assign(after, change)
  await expect(service.branchSession(input)).rejects.toThrow('核对远端会话列表')
  expect(store.get('child')).toBeNull()
  expect(chat).toHaveBeenCalledTimes(1)
})
it.each([
  { activeTurnId: 't' },
  { queue: { items: [{}] } },
  { interactions: [{ kind: 'approval' }] },
  { interactions: [{ kind: 'question' }] },
  { thread: { id: 'source', cwd: '/wrong' } },
  { thread: { id: 'other', cwd: '/project' } },
  { configuration: {} },
  { configuration: { history: { fork: false } } },
  { turnsPage: { data: [{ ...turn(1), itemsView: 'summary' }] } },
  { turnsPage: { data: [{ ...turn(1), status: 'failed' }] } },
  { turnsPage: { data: [turn(2)] } },
])('rejects invalid or busy source before writing %#', async (change) => {
  const { service, before, chat } = fixture()
  Object.assign(before, change)
  await expect(service.branchSession(input)).rejects.toThrow()
  expect(chat).not.toHaveBeenCalled()
})
it.each([
  [-32076, '不支持分支'],
  [-32080, '检查点'],
  [-32079, '原生会话'],
  [-32081, '保存分支'],
  [-32602, '分支参数'],
  [-32601, '升级'],
] as const)('maps %i', async (code, reason) => {
  const { service, chat } = fixture('claude-code')
  chat.mockRejectedValue(new CodexHostError('remote-error', 'private', { rpcCode: code }))
  await expect(service.branchSession(input)).rejects.toThrow(reason)
  expect(chat).toHaveBeenCalledTimes(1)
})
it.each(['timeout', 'unreachable'] as const)(
  'never retries after %s, blocks concurrent writes',
  async (code) => {
    const { service, chat } = fixture()
    chat.mockRejectedValue(new CodexHostError(code, 'lost'))
    const results = await Promise.allSettled([
      service.branchSession(input),
      service.branchSession(input),
    ])
    expect(results).toMatchObject([
      { reason: { code: 'THREAD_UNKNOWN', message: expect.stringContaining('核对远端会话列表') } },
      { reason: { code: 'BUSY' } },
    ])
    expect(chat).toHaveBeenCalledTimes(1)
  },
)
it('honours the chat gate, pending deliveries, archives and protected sessions', async () => {
  const { service, store, chat } = fixture()
  store.setChatEnabled(machineId, false)
  await expect(service.branchSession(input)).rejects.toMatchObject({ code: 'CHAT_DISABLED' })
  store.setChatEnabled(machineId, true)
  for (const patch of [
    { pendingMessageId: machineId },
    { pendingMessageId: undefined, archivedAt: 1 },
    { archivedAt: undefined, participation: 'protected' as const },
  ]) {
    store.annotate(input.sessionId, patch)
    await expect(service.branchSession(input)).rejects.toThrow()
  }
  expect(chat).not.toHaveBeenCalled()
})
it('reads old notes, restores scoped edges only with Host proof and numbers siblings', async () => {
  const { service, dir, folder, start, after, rows, thread, call } = fixture()
  writeFileSync(
    join(folder, 'session-notes.json'),
    JSON.stringify({ schemaVersion: 1, notes: { [key('source')]: { annotation: 'old' } } }),
  )
  const db = new CodexHostSessionStore(dir)
  expect(db.get('source')?.annotation).toBe('old')
  const running = start(db)
  await running.branchSession(input)
  after.thread = thread('sibling')
  expect((await running.branchSession(input)).title).toBe('⑂ 城市 · 分支 2')
  rows.push(
    { ...thread('child'), forkedFromId: null },
    { ...thread('sibling'), attachedToThreadId: 'source' },
    { ...thread('other'), forkedFromId: undefined },
  )
  service.dispose()
  const restarted = start(new CodexHostSessionStore(dir))
  const list = (await restarted.listWorkspace(ref)).sessions
  expect(call).toHaveBeenCalledWith('thread/read', { threadId: 'child', includeTurns: false })
  expect(list.find((s) => s.id === 'child')?.branch).toEqual({
    sourceId: key('source'),
    turnId: '1',
    boundaryTurnId: 'new1',
  })
  for (const id of ['sibling', 'other'])
    expect(list.find((s) => s.id === id)?.branch).toBeUndefined()
})

it('restores a managed worktree fork only along a verified same-cwd Host chain', async () => {
  const { dir, service, start, thread, before, after, call, chat } = fixture()
  const cwd = '/home/.codexhost/worktrees/project-123456789abc/feature'
  const source = { ...thread('source'), cwd }
  const child = { ...thread('child'), cwd }
  before.thread = source
  after.thread = child
  call.mockImplementation(async (method, params) => {
    if (method === 'thread/list') return { data: [{ ...thread('root'), forkedFromId: null }] }
    if (method === 'codexhost/thread/tree/read') return { parents: { source: 'root' } }
    if (method === 'thread/read') return { thread: params.threadId === 'source' ? source : child }
    return {}
  })
  await service.listWorkspace(ref)
  const created = await service.branchSession(input)
  expect(created.worktree).toBe('feature')
  expect(chat).toHaveBeenCalledWith(
    'thread/fork',
    expect.not.objectContaining({ cwd: expect.anything() }),
  )
  const sessions = (await start(new CodexHostSessionStore(dir)).listWorkspace(ref)).sessions
  expect(sessions.find((s) => s.id === 'child')).toMatchObject({
    worktree: 'feature',
    branch: { sourceId: key('source'), turnId: '1' },
  })
  child.cwd = cwd + '-different'
  const invalid = (await start(new CodexHostSessionStore(dir)).listWorkspace(ref)).sessions
  expect(invalid.find((s) => s.id === 'child')?.branch).toBeUndefined()
})

it('never infers a branch from a handoff or delegation', async () => {
  const { service, thread, call } = fixture()
  call.mockImplementation(async (method) =>
    method === 'thread/list'
      ? { data: [thread('source'), thread('delegate'), thread('handoff')] }
      : { parents: { delegate: 'source' }, handoffs: { handoff: {} } },
  )
  const list = (await service.listWorkspace(ref)).sessions
  expect(list.find((s) => s.id === 'delegate')?.delegation?.parentId).toBe(key('source'))
  expect(list.find((s) => s.id === 'handoff')?.handoffUnavailable).toBe(true)
  expect(list.every((s) => !s.branch)).toBe(true)
})

it('forks a fork using its own remapped turn and immediate source', async () => {
  const { service, after, before, thread, snapshot, chat } = fixture()
  await service.branchSession(input)
  Object.assign(before, after)
  after.thread = { ...thread('nested'), forkedFromId: 'child' }
  after.turnsPage = { data: [turn(1, 'nested')] }
  snapshot.mockImplementation(async (id) => (id === 'child' ? before : after))
  const nested = await service.branchSession({ sessionId: key('child'), turnId: 'new1' })
  expect(chat).toHaveBeenLastCalledWith(
    'thread/fork',
    expect.objectContaining({ threadId: 'child', lastTurnId: 'new1' }),
  )
  expect(nested.branch).toEqual({
    sourceId: key('child'),
    turnId: 'new1',
    boundaryTurnId: 'nested1',
  })
})
it.each([':danger-full-access', ':codexhost-approve-for-me'])(
  'carries native Host mode %s without model or path overrides',
  async (mode) => {
    const { configuration, service, chat } = fixture()
    configuration.effectivePermissionModeId = mode
    await service.branchSession(input)
    expect(chat).toHaveBeenCalledExactlyOnceWith('thread/fork', {
      threadId: 'source',
      lastTurnId: '1',
      deferGoalContinuation: true,
      excludeTurns: true,
      ...(mode === ':danger-full-access'
        ? { permissions: mode }
        : {
            permissions: ':workspace',
            approvalPolicy: 'on-request',
            approvalsReviewer: 'auto_review',
          }),
    })
  },
)
