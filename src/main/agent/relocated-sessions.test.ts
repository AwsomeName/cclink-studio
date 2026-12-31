import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let root = tmpdir()
vi.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'userData' ? join(root, 'userData') : root) },
}))

import { createDefaultAgentConversationConfiguration } from '../../shared/agent-conversation'
import { localOwnership } from '../session-delegation/local'
import { WorkspaceStateService } from '../workspace/workspace-state-service'
import { AgentBridge } from './agent-bridge'
import { AgentRuntimeStateStore } from './agent-runtime-state-store'
import { relocateProjectSessions } from './relocated-sessions'

const id = 'agent-1-chat'
const owner = 'local:user'
const agy = { kind: 'acp', implementationId: 'agy' } as const
const folder = (path: string) => path.normalize('NFC').replace(/[^a-zA-Z0-9]/g, '-')

describe('sessions of a renamed project', () => {
  let oldPath: string
  let newPath: string
  let api: string
  let stateFile: string

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-moved-')))
    oldPath = join(root, 'original')
    newPath = join(root, '生信研究')
    api = join(root, 'claude-api')
    stateFile = join(root, 'state.json')
    await mkdir(join(root, 'userData'))
    await mkdir(oldPath)
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'claude-home'))
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  const open = async () => {
    const store = new AgentRuntimeStateStore(stateFile)
    await store.load()
    return store
  }
  async function record(
    store: AgentRuntimeStateStore,
    fingerprint = 'a'.repeat(64),
    runtimeBindingKey = 'acp:agy',
    workspaceKey = oldPath,
  ) {
    await store.beginRun({ conversationId: id, runId: 'run-1', workspaceKey })
    await store.rememberSession({
      conversationId: id,
      sessionId: 'native-1',
      compatibilityFingerprint: fingerprint,
      workspaceKey,
      runtimeBindingKey,
      updatedAt: 1,
    })
    await store.finishRun(id, 'run-1', 'succeeded')
  }
  const bridgeFor = (runtimeStateStore: AgentRuntimeStateStore) =>
    new AgentBridge(
      { isDestroyed: () => false, webContents: { send: vi.fn() } } as never,
      null,
      { getPort: () => 1, isModuleEnabled: () => true, getAllTools: () => [] } as never,
      { getMode: () => 'auto' } as never,
      {} as never,
      null,
      { runtimeStateStore } as never,
    )
  const restore = async (bridge: AgentBridge, fingerprint: string, path: string) =>
    bridge.restoreConversation(
      id,
      'native-1',
      createDefaultAgentConversationConfiguration(),
      fingerprint,
      [],
      agy,
      path,
    )
  async function project() {
    const service = new WorkspaceStateService()
    await service.loadState()
    const conversation = {
      id,
      title: '历史',
      createdAt: 1,
      updatedAt: 2,
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'acp',
        workspaceRef: { kind: 'local', path: oldPath },
      },
      messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    }
    await service.setSection(
      oldPath,
      'agentConversations',
      {
        schemaVersion: 2,
        conversations: { [id]: conversation },
        conversationOrder: [id],
        activeConversationId: id,
      },
      owner,
    )
    return service
  }

  it.each([false, true])(
    'restores through the real workspace and bridge (already half migrated: %s)',
    async (halfMigrated) => {
      const service = await project()
      const store = await open()
      const bridge = bridgeFor(store)
      try {
        await bridge.restoreConversation(
          id,
          null,
          createDefaultAgentConversationConfiguration(),
          null,
          [],
          agy,
          oldPath,
        )
        const fingerprint = bridge.getStatus(id).sessionCompatibilityFingerprint!
        await record(store, fingerprint)
        await rename(oldPath, newPath)
        // v0.3.62 moved the visible history but not the main-process ownership.
        if (halfMigrated) await service.getSnapshot(newPath, owner)
        await expect(restore(bridge, fingerprint, newPath)).rejects.toThrow('无法在当前工作区')

        service.setProjectConversationsListener((path, ids) =>
          relocateProjectSessions(store, bridge, api, ids, path),
        )
        await service.getSnapshot(newPath, owner)
        await restore(bridge, fingerprint, newPath)
        expect(bridge.getStatus(id).sessionId).toBe('native-1')
        expect(localOwnership(store, id, newPath)).toBe(true)
        // Survives a restart.
        expect((await open()).getSession(id)?.workspaceKey).toBe(newPath)
      } finally {
        await bridge.destroy()
      }
    },
  )

  it('never moves a session to a copy while the original project exists', async () => {
    const store = await open()
    await record(store)
    await cp(oldPath, newPath, { recursive: true })
    expect(await relocateProjectSessions(store, null, api, [id], newPath)).toEqual([])
    expect(store.getSession(id)?.workspaceKey).toBe(oldPath)
  })

  it('leaves other conversations, live runs, worktrees and unplugged disks alone', async () => {
    const store = await open()
    await record(store)
    await rename(oldPath, newPath)
    expect(await relocateProjectSessions(store, null, api, ['agent-2-other'], newPath)).toEqual([])
    await store.beginRun({ conversationId: id, runId: 'live', workspaceKey: oldPath })
    expect(await relocateProjectSessions(store, null, api, [id], newPath)).toEqual([])
    await store.finishRun(id, 'live', 'cancelled')
    await store.setWorktree(id, true)
    expect(await relocateProjectSessions(store, null, api, [id], newPath)).toEqual([])
    await store.setWorktree(id, false)
    expect(await relocateProjectSessions(store, null, api, [id], newPath)).toEqual([id])

    const disk = new AgentRuntimeStateStore()
    await record(disk, undefined, undefined, '/Volumes/cclink-not-mounted/project')
    expect(await relocateProjectSessions(disk, null, api, [id], newPath)).toEqual([])
  })

  it.each([
    ['claude-local', 'claude-home'],
    ['claude-code', 'claude-api'],
  ])('copies the %s transcript without touching the original', async (binding, profile) => {
    const store = await open()
    await record(store, undefined, binding)
    const projects = join(root, profile, 'projects')
    const source = join(projects, folder(oldPath), 'native-1.jsonl')
    await mkdir(join(source, '..'), { recursive: true })
    await writeFile(source, 'history')
    await rename(oldPath, newPath)
    expect(await relocateProjectSessions(store, null, api, [id], newPath)).toEqual([id])
    const target = join(projects, folder(newPath), 'native-1.jsonl')
    expect(await readFile(target, 'utf8')).toBe('history')
    expect(await readFile(source, 'utf8')).toBe('history')
  })

  it('keeps the old binding for a retry when the transcript cannot be copied', async () => {
    const store = await open()
    await record(store, undefined, 'claude-code')
    const projects = join(api, 'projects')
    await mkdir(join(projects, folder(oldPath)), { recursive: true })
    await writeFile(join(projects, folder(oldPath), 'native-1.jsonl'), 'history')
    await writeFile(join(projects, folder(newPath)), 'not a directory')
    await rename(oldPath, newPath)
    expect(await relocateProjectSessions(store, null, api, [id], newPath)).toEqual([])
    await rm(join(projects, folder(newPath)))
    expect(await relocateProjectSessions(store, null, api, [id], newPath)).toEqual([id])
  })
})
