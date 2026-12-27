import { mkdtemp, readFile, rm, rename, writeFile } from 'node:fs/promises'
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
