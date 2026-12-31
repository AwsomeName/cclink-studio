import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import * as fs from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentRuntimeStateStore } from './agent-runtime-state-store'

vi.mock(import('node:fs/promises'), async (original) => ({ ...(await original()) }))

const temporaryDirectories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

describe('AgentRuntimeStateStore', () => {
  it('R3 keeps the latest reset pending until a fresh native session, even after pruning and handoff', async () => {
    const store = new AgentRuntimeStateStore()
    const conversationId = 'agent-1-chat',
      workspaceKey = null
    for (const runId of ['first', 'second']) {
      await store.beginRun({ conversationId, runId, workspaceKey })
      await store.clearConversation(conversationId, runId)
      expect(store.hasContextReset(conversationId)).toBe(true)
      await store.finishRun(conversationId, runId, 'cancelled')
      if (runId === 'second') {
        for (let i = 0; i < 501; i++) {
          await store.beginRun({ conversationId: 'other', workspaceKey, runId: String(i) })
          await store.finishRun('other', String(i), 'succeeded')
        }
        expect(store.getRun(conversationId, 'first')).toBeNull()
        expect(store.hasContextReset(conversationId)).toBe(true)
      }
      await store.beginRun({ conversationId, runId: 'retry-' + runId, workspaceKey })
      await store.rememberSession({
        conversationId,
        workspaceKey,
        sessionId: 'fresh-' + runId,
        compatibilityFingerprint: 'a'.repeat(64),
        runtimeBindingKey: 'codex',
        updatedAt: Date.now(),
      })
      await store.finishRun(conversationId, 'retry-' + runId, 'succeeded')
      await store.clearSession(conversationId)
      expect(store.hasContextReset(conversationId)).toBe(false)
    }
  })
  it('R2 retains the last context boundary when pruning old terminal runs', async () => {
    const store = new AgentRuntimeStateStore()
    await store.beginRun({ conversationId: 'chat', runId: 'reset', workspaceKey: null })
    await store.clearConversation('chat', 'reset')
    await store.finishRun('chat', 'reset', 'cancelled')
    for (let i = 0; i < 501; i++) {
      await store.beginRun({ conversationId: 'other', runId: String(i), workspaceKey: null })
      await store.finishRun('other', String(i), 'succeeded')
    }
    expect(store.hasContextReset('chat')).toBe(true)
    expect(store.hasContextReset('other')).toBe(false)
    expect(store.getRun('other', '0')).toBeNull()
  })
  it('R2 can admit new runs after 500 distinct resets and reload all boundaries', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'studio-agent-runtime-state-'))
    temporaryDirectories.push(directory)
    const file = join(directory, 'state.json')
    const runs = Array.from({ length: 500 }, (_, i) => ({
      conversationId: String(i),
      runId: 'reset',
      workspaceKey: null,
      contextReset: true,
      status: 'cancelled',
      startedAt: i,
      updatedAt: i,
      completedAt: i,
    }))
    await writeFile(file, JSON.stringify({ schemaVersion: 1, runs, sessions: [] }))
    const state = new AgentRuntimeStateStore(file)
    await state.load()
    await state.beginRun({ conversationId: '0', runId: 'next', workspaceKey: null })
    await state.finishRun('0', 'next', 'succeeded')
    const loaded = new AgentRuntimeStateStore(file)
    await loaded.load()
    expect(loaded.hasContextReset('0')).toBe(true)
    expect(loaded.getRun('0', 'next')?.status).toBe('succeeded')
  })

  it('keeps transient predictions out of concurrent writes and restart reconciliation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'studio-agent-runtime-state-'))
    temporaryDirectories.push(directory)
    const file = join(directory, 'state.json')
    const store = new AgentRuntimeStateStore(file)
    await store.load()
    await store.beginRun(
      { conversationId: 'private', runId: 'prediction', workspaceKey: null },
      true,
    )
    await store.beginRun({ conversationId: 'chat', runId: 'real', workspaceKey: '/project' })
    await store.markCancelling('private', 'prediction')
    await store.finishRun('chat', 'real', 'succeeded')
    expect(store.hasActiveRuns('private')).toBe(true)
    expect(await readFile(file, 'utf8')).not.toContain('prediction')
    const restored = new AgentRuntimeStateStore(file)
    await restored.load()
    expect(restored.latestRunId('private')).toBeUndefined()
    expect(restored.getRun('chat', 'real')?.status).toBe('succeeded')
    await store.finishRun('private', 'prediction', 'cancelled')
    expect(store.hasActiveRuns()).toBe(false)
  })

  it('atomically admits only one non-terminal run per conversation, including cancelling runs', async () => {
    const store = new AgentRuntimeStateStore()
    await store.beginRun({ conversationId: 'conversation-1', runId: 'run-1', workspaceKey: null })
    expect(store.hasActiveRuns('conversation-1')).toBe(true)
    expect(store.hasActiveRuns('conversation-2')).toBe(false)

    await expect(
      store.beginRun({ conversationId: 'conversation-1', runId: 'run-2', workspaceKey: null }),
    ).rejects.toThrow('run-1')

    await store.markCancelling('conversation-1', 'run-1')
    await expect(
      store.beginRun({ conversationId: 'conversation-1', runId: 'run-3', workspaceKey: null }),
    ).rejects.toThrow('run-1')

    await store.finishRun('conversation-1', 'run-1', 'cancelled')
    expect(store.hasActiveRuns('conversation-1')).toBe(false)
    await expect(
      store.beginRun({ conversationId: 'conversation-1', runId: 'run-4', workspaceKey: null }),
    ).resolves.toMatchObject({ status: 'running', runId: 'run-4' })
  })

  it('can retry a failed native-session removal before handing off ownership', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'studio-agent-runtime-state-'))
    temporaryDirectories.push(directory)
    const parent = join(directory, 'state'),
      moved = join(directory, 'moved')
    const file = join(parent, 'runtime.json')
    const store = new AgentRuntimeStateStore(file)
    await store.load()
    const id = 'owner-example-main'
    await store.rememberSession({
      conversationId: id,
      sessionId: 'old-native',
      workspaceKey: null,
      runtimeBindingKey: 'claude-code',
      compatibilityFingerprint: 'd'.repeat(64),
      updatedAt: 1,
    })
    await rename(parent, moved)
    await writeFile(parent, 'offline')
    await expect(store.clearSession(id)).rejects.toThrow()
    await rm(parent)
    await rename(moved, parent)
    await store.clearSession(id)
    const restarted = new AgentRuntimeStateStore(file)
    await restarted.load()
    expect(restarted.getSession(id)).toBeNull()
  })

  it('allows only the first terminal transition to publish a record', async () => {
    const store = new AgentRuntimeStateStore()
    await store.beginRun({ conversationId: 'conversation-1', runId: 'run-1', workspaceKey: null })

    await expect(store.finishRun('conversation-1', 'run-1', 'cancelled')).resolves.toMatchObject({
      status: 'cancelled',
    })
    await expect(store.finishRun('conversation-1', 'run-1', 'succeeded')).resolves.toBeNull()
    expect(store.getRun('conversation-1', 'run-1')).toMatchObject({ status: 'cancelled' })
  })

  it('persists terminal state and repairs an owned run as failed after a main-process restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'studio-agent-runtime-state-'))
    temporaryDirectories.push(directory)
    const filePath = join(directory, 'state.json')
    const first = new AgentRuntimeStateStore(filePath)
    await first.load()
    await first.beginRun({
      conversationId: 'conversation-1',
      runId: 'run-orphaned',
      workspaceKey: 'local:/workspace',
    })
    await first.flush()

    const restarted = new AgentRuntimeStateStore(filePath)
    await restarted.load()

    expect(restarted.getRun('conversation-1', 'run-orphaned')).toMatchObject({
      status: 'failed',
      errorCode: 'runtime_owner_lost',
      completedAt: expect.any(Number),
    })
    expect(JSON.parse(await readFile(filePath, 'utf8')).runs[0]).toMatchObject({
      status: 'failed',
      errorCode: 'runtime_owner_lost',
    })
  })
})

it('keeps worktree markers across native switches, history eviction and concurrent writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'studio-agent-runtime-state-'))
  temporaryDirectories.push(directory)
  const file = join(directory, 'state.json')
  const id = 'agent-1-child'
  const runs = Array.from({ length: 500 }, (_, i) => ({
    conversationId: i ? 'agent-2-other' : id,
    runId: String(i),
    workspaceKey: '/project',
    status: 'succeeded',
    startedAt: i,
    updatedAt: i,
    completedAt: i,
  }))
  await writeFile(file, JSON.stringify({ schemaVersion: 1, runs, sessions: [] }))
  const store = new AgentRuntimeStateStore(file)
  await store.load()
  expect(store.hasWorktree(id)).toBe(false)
  await Promise.all([
    store.setWorktree(id, true),
    store.beginRun({ conversationId: 'agent-2-other', runId: '500', workspaceKey: '/project' }),
    store.setWorktree('agent-3-child', true),
    store.rememberSession({
      conversationId: id,
      sessionId: 'native',
      workspaceKey: '/project',
      runtimeBindingKey: 'codex',
      compatibilityFingerprint: 'a'.repeat(64),
      updatedAt: 1,
    }),
  ])
  await store.clearSession(id)
  await store.clearConversation(id)
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  const restored = new AgentRuntimeStateStore(file)
  const loading = restored.load()
  await restored.load()
  expect(restored.hasWorktree(id)).toBe(true)
  await loading
  expect(restored.latestRunId(id)).toBeUndefined()
  expect(restored.getSession(id)).toBeNull()
  expect(restored.hasWorktree(id)).toBe(true)
  expect(restored.hasWorktree('agent-3-child')).toBe(true)
  await Promise.all([restored.setWorktree(id, false), restored.clearConversation(id)])
  expect(JSON.parse(await readFile(file, 'utf8')).worktreeConversations).toEqual(['agent-3-child'])
})

it('publishes marker changes only after successful persistence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'studio-agent-runtime-state-'))
  temporaryDirectories.push(directory)
  const file = join(directory, 'state.json')
  const store = new AgentRuntimeStateStore(file)
  await store.load()
  const id = 'agent-1-test'
  await store.setWorktree(id, true)
  await rm(file)
  await rename(directory, directory + '-moved')
  try {
    await writeFile(directory, 'offline')
    await expect(store.setWorktree(id, false)).rejects.toThrow()
    await expect(store.setWorktree('agent-2-test', true)).rejects.toThrow()
    expect(store.hasWorktree(id)).toBe(true)
    expect(store.hasWorktree('agent-2-test')).toBe(false)
  } finally {
    await rm(directory, { force: true })
    await rename(directory + '-moved', directory)
  }
  await store.clearConversation(id)
  expect(JSON.parse(await readFile(file, 'utf8')).worktreeConversations).toEqual([id])
})

describe('runtime ledger recovery', () => {
  const conversationId = 'agent-1-chat'
  const next = { conversationId, workspaceKey: '/project', runId: 'next' }
  const run = {
    ...next,
    runId: 'old',
    status: 'running',
    startedAt: 1,
    updatedAt: 1,
    completedAt: null,
    contextReset: true,
  }
  const session = {
    conversationId,
    sessionId: 'native',
    workspaceKey: '/project',
    compatibilityFingerprint: 'a'.repeat(64),
    runtimeBindingKey: 'codex',
    updatedAt: 1,
  }
  const snapshot = {
    schemaVersion: 1,
    runs: [run],
    sessions: [session],
    worktreeConversations: [conversationId],
  }
  const original = JSON.stringify(snapshot, null, 4) + '\n'

  async function seed(bytes: string | Buffer) {
    const directory = await mkdtemp(join(tmpdir(), 'studio-agent-runtime-state-'))
    temporaryDirectories.push(directory)
    const file = join(directory, 'state.json')
    await writeFile(file, bytes)
    return { file, store: new AgentRuntimeStateStore(file) }
  }

  async function checkBlocked(store: AgentRuntimeStateStore, file: string, bytes: string | Buffer) {
    await expect(store.beginRun(next)).rejects.toThrow('账本')
    expect(() => store.getSession(conversationId)).toThrow('账本')
    expect(() => store.setWorktree(conversationId, false)).toThrow('账本')
    expect(() => store.rememberSession(session)).toThrow('账本')
    await expect(store.clearConversation(conversationId)).rejects.toThrow('账本')
    expect(store.latestRunId(conversationId)).toBeUndefined()
    expect(store.contextProjection(conversationId)).toEqual({})
    await store.flush()
    expect(await readFile(file)).toEqual(Buffer.from(bytes))
  }

  async function retry(store: AgentRuntimeStateStore, file: string) {
    await store.load()
    expect(store.recoveryError).toBeUndefined()
    expect(store.getRun(conversationId, 'old')).toMatchObject({
      status: 'failed',
      errorCode: 'runtime_owner_lost',
    })
    await store.beginRun(next)
    await store.finishRun(conversationId, 'next', 'succeeded')
    const bytes = await readFile(file)
    const restarted = new AgentRuntimeStateStore(file)
    await restarted.load()
    expect(restarted.getSession(conversationId)).toEqual(session)
    expect(restarted.hasWorktree(conversationId)).toBe(true)
    expect(restarted.hasContextReset(conversationId)).toBe(true)
    expect(restarted.getRun(conversationId, 'old')?.errorCode).toBe('runtime_owner_lost')
    expect(restarted.getRun(conversationId, 'next')?.status).toBe('succeeded')
    expect(await readFile(file)).toEqual(bytes)
  }

  it.each(['EIO', 'EACCES', 'ENOENT'])(
    'protects a file already observed before readFile fails with %s',
    async (code) => {
      const { store, file } = await seed(original)
      vi.spyOn(fs, 'readFile').mockRejectedValueOnce(Object.assign(Error('read'), { code }))
      await store.load()
      await checkBlocked(store, file, original)
      expect(store.recoveryError).toContain(code)
      await retry(store, file)
    },
  )

  const backupPath = (file: string, bytes: string | Buffer) =>
    file + '.corrupt-' + createHash('sha256').update(bytes).digest('hex')

  it('does not replace a future ledger or interpret it as damaged v1 data', async () => {
    const bytes = JSON.stringify({ ...snapshot, schemaVersion: 2 })
    const { store, file } = await seed(bytes)
    await store.load()
    await checkBlocked(store, file, bytes)
    expect(store.recoveryError).toContain('版本')
    expect(await fs.readdir(dirname(file))).toEqual(['state.json'])
    await writeFile(file, original)
    await retry(store, file)
  })

  it('accepts old v1 records and ignores extra protocol fields, including projected boundaries', async () => {
    const roleRef = { roleId: 'default-assistant', version: 1 }
    const selection = {
      id: 'agent:connection:example',
      provider: 'anthropic',
      generation: 'v1',
      model: 'model',
      effort: 'default',
    }
    const { store, file } = await seed(
      JSON.stringify({
        schemaVersion: 1,
        extra: 1,
        runs: [
          {
            ...run,
            contextReset: undefined,
            contextBoundary: { sessionId: 'forged' },
            configurationReceipt: {
              conversationId,
              runId: 'old',
              roleRef,
              configurationRevision: 1,
              configurationFingerprint: null,
              runtimeSessionMode: 'new',
              skills: [],
            },
          },
          {
            ...run,
            runId: 'board',
            status: 'failed',
            completedAt: 2,
            boardDesign: true,
            permissionMode: 'auto',
            startRejected: true,
            contextEstablished: true,
          },
        ],
        sessions: [
          {
            ...session,
            runtimeBindingKey: 'claude-code',
            profileRef: { profileId: 'default-assistant', version: 1 },
            conversationConfiguration: { schemaVersion: 1, roleRef, revision: 1, updatedAt: 1 },
            selection: { ...selection, extra: true },
            branchPoints: [{ runId: 'branch', nativeId: 'point', extra: true }],
          },
          { ...session, conversationId: 'board', boardDesign: true, boardPath: '/project/board' },
        ],
      }),
    )
    await store.load()
    expect(store.getSession(conversationId)).toMatchObject({
      selection,
      branchPoints: [{ nativeId: 'point' }],
    })
    expect(store.getSession('board')?.boardPath).toBe('/project/board')
    expect(store.getRun(conversationId, 'old')?.contextBoundary?.sessionId).toBe('native')
    expect(store.getRun(conversationId, 'board')?.contextEstablished).toBe(true)
    expect(await fs.readdir(dirname(file))).toEqual(['state.json'])
    expect(await readFile(file, 'utf8')).not.toContain('contextBoundary')
    expect(store.recoveryWarning).toBeUndefined()
  })

  it.each([
    ['missing sessions', { sessions: undefined }, false],
    ['one invalid run', { runs: [run, {}] }, true],
    ['duplicate run', { runs: [run, run] }, false],
    ['two active runs', { runs: [run, { ...run, runId: 'other' }] }, false],
    ['invalid reset', { runs: [{ ...run, contextReset: 'yes' }] }, false],
    ['one invalid session', { sessions: [session, null] }, true],
    ['invalid selection', { sessions: [{ ...session, selection: {} }] }, false],
    ['ambiguous session', { sessions: [session, session] }, false],
    [
      'missing runtime binding',
      { sessions: [{ ...session, runtimeBindingKey: undefined }] },
      false,
    ],
    ['one invalid marker', { worktreeConversations: [conversationId, 1] }, true],
  ] as const)('backs up the exact bytes and isolates %s', async (_, changes, keep) => {
    const source = { ...snapshot, ...changes }
    const other = { ...session, conversationId: 'other', sessionId: 'still-trusted' }
    const bytes =
      JSON.stringify(
        {
          ...source,
          sessions: source.sessions && [...source.sessions, other],
        },
        null,
        4,
      ) + '\r\n'
    const { store, file } = await seed(bytes)
    await store.load()
    expect(store.recoveryError).toBeUndefined()
    const backup = backupPath(file, bytes)
    expect(store.recoveryWarning).toContain(backup)
    expect(await readFile(backup)).toEqual(Buffer.from(bytes))
    expect((await stat(backup)).mode & 0o777).toBe(0o600)
    if (source.sessions) expect(store.getSession('other')).toEqual(other)
    expect(store.getSession(conversationId)).toEqual(keep ? session : null)
    expect(store.hasWorktree(conversationId)).toBe(true)
    await store.beginRun(next)
    const restarted = new AgentRuntimeStateStore(file)
    await restarted.load()
    expect(restarted.getSession(conversationId)).toEqual(keep ? session : null)
    expect(restarted.getRun(conversationId, 'next')?.errorCode).toBe('runtime_owner_lost')
    expect(await fs.readdir(dirname(file))).toHaveLength(2)
  })

  it.each([original.slice(0, -5), Buffer.from([0xff, 0x00, 0x7b])])(
    'backs up unreadable JSON once and immediately allows a fresh run',
    async (bytes) => {
      const { store, file } = await seed(bytes)
      await store.load()
      const backup = backupPath(file, bytes)
      expect(store.getSession(conversationId)).toBeNull()
      expect(store.hasWorktree(conversationId)).toBe(false)
      expect(await readFile(backup)).toEqual(Buffer.from(bytes))
      const ino = (await stat(backup)).ino
      await store.beginRun(next)
      for (let i = 0; i < 2; i++) {
        const restarted = new AgentRuntimeStateStore(file)
        await restarted.load()
        expect(restarted.getRun(conversationId, 'next')?.errorCode).toBe('runtime_owner_lost')
        expect((await stat(backup)).ino).toBe(ino)
        expect(await fs.readdir(dirname(file))).toHaveLength(2)
      }
    },
  )

  it('leaves partial data intact when backup creation fails and retries on the same store', async () => {
    const bytes = JSON.stringify({ ...snapshot, sessions: [session, null] })
    const { store, file } = await seed(bytes)
    vi.spyOn(fs, 'open').mockRejectedValueOnce(Object.assign(Error('denied'), { code: 'EACCES' }))
    await store.load()
    await checkBlocked(store, file, bytes)
    expect(store.recoveryError).toContain('备份失败（EACCES）')
    expect(await fs.readdir(dirname(file))).toEqual(['state.json'])
    await retry(store, file)
    expect(await readFile(backupPath(file, bytes), 'utf8')).toBe(bytes)
  })

  it('never overwrites a conflicting backup or the original and retries after correction', async () => {
    const bytes = '{broken'
    const { store, file } = await seed(bytes)
    const backup = backupPath(file, bytes)
    await writeFile(backup, 'other', { mode: 0o600 })
    await store.load()
    await checkBlocked(store, file, bytes)
    expect(store.recoveryError).toContain('备份')
    expect(await readFile(backup, 'utf8')).toBe('other')
    await rm(backup)
    await store.load()
    await store.beginRun(next)
    expect(await readFile(backup, 'utf8')).toBe(bytes)
  })

  it('reuses the verified backup after interrupted replacement', async () => {
    const bytes = JSON.stringify({ ...snapshot, sessions: [session, null] })
    const { store, file } = await seed(bytes)
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(Error('full'), { code: 'ENOSPC' }))
    await store.load()
    await checkBlocked(store, file, bytes)
    const backup = backupPath(file, bytes)
    const ino = (await stat(backup)).ino
    const restarted = new AgentRuntimeStateStore(file)
    await retry(restarted, file)
    expect((await stat(backup)).ino).toBe(ino)
    expect(await fs.readdir(dirname(file))).toHaveLength(2)
  })

  it.each(['source', 'backup'])(
    'refuses replacement if the %s changes before rename',
    async (target) => {
      const bytes = '{"broken":'
      const { store, file } = await seed(bytes)
      const backup = backupPath(file, bytes)
      const originalOpen = fs.open
      vi.spyOn(fs, 'open').mockImplementation(async (path, flags, mode) => {
        const handle = await originalOpen(path, flags, mode)
        if (String(path).startsWith(file + '.') && !String(path).includes('.corrupt-'))
          await writeFile(target === 'source' ? file : backup, 'changed')
        return handle
      })
      await store.load()
      await checkBlocked(store, file, target === 'source' ? 'changed' : bytes)
    },
  )

  it.each(['EACCES', 'ENOSPC'])(
    'does not publish or cache a failed orphan repair (%s)',
    async (code) => {
      const { store, file } = await seed(original)
      const failure = Object.assign(Error('repair'), { code })
      const write =
        code === 'EACCES'
          ? vi.spyOn(fs, 'open').mockRejectedValueOnce(failure)
          : vi.spyOn(fs, 'rename').mockRejectedValueOnce(failure)
      await Promise.all([store.load(), store.load()])
      expect(write).toHaveBeenCalledOnce()
      await checkBlocked(store, file, original)
      expect(store.recoveryError).toContain(code)
      await retry(store, file)
    },
  )
})
