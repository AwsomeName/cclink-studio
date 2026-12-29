import { mkdtemp, readFile, rm, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentRuntimeStateStore } from './agent-runtime-state-store'

const temporaryDirectories: string[] = []

afterEach(async () => {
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
