import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { workspaceStateApi } from '../../preload/local-ops-api'
import { registerWorkspaceStateIpc } from './workspace-state-ipc'
import { WorkspaceStateService } from './workspace-state-service'
import * as bodies from './conversation-body-store'

const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  profile: '',
}))
vi.mock('electron', () => ({
  app: { getPath: () => ipc.profile },
  ipcMain: {
    handle: (name: string, handler: (...args: any[]) => any) => ipc.handlers.set(name, handler),
  },
  ipcRenderer: {
    invoke: (name: string, ...args: unknown[]) => ipc.handlers.get(name)!({ sender }, ...args),
  },
}))
const sender = Object.assign(new EventEmitter(), { id: 55 })
const owner = 'local:frames'

// Exercise the actual renderer, preload, trusted IPC handlers and body store.
// Only the Electron process boundary is in memory.
async function fixture() {
  const { persistWorkspaceSectionNow } = await vi.importActual<{
    persistWorkspaceSectionNow: (
      section: string,
      snapshot: unknown,
      key: null,
      owner: string,
    ) => Promise<unknown>
  }>('@/utils/workspace-state')
  const { markConversationDelta } = await vi.importActual<{
    markConversationDelta: (entry: unknown, messages: unknown[], baseline: () => unknown[]) => void
  }>('@/features/agent-conversations/conversation-save-batches')
  ipc.profile = await mkdtemp(join(tmpdir(), 'studio-frames-'))
  let service: WorkspaceStateService | undefined
  const writes = vi.spyOn(bodies, 'writeConversationBody')
  const upload = vi.spyOn(workspaceStateApi, 'saveConversationChunk')
  const direct = vi.spyOn(workspaceStateApi, 'setSection')
  vi.stubGlobal('window', { cclinkStudio: { workspaceState: workspaceStateApi } })
  async function flush() {
    if (!service) return
    await service.flush()
    // The Documents diagnostic copy runs independently of the workspace queue.
    await vi.waitFor(() => expect(service!['recoveryDiagnostics']['documentWriting']).toBe(false))
  }
  return {
    writes,
    upload,
    direct,
    async restart() {
      await flush()
      service = new WorkspaceStateService()
      await service.loadState()
      registerWorkspaceStateIpc(service, { assert: () => {}, isTrusted: () => true } as never)
    },
    save(messages: unknown[], baseline?: unknown[], other = false) {
      const c = { id: 'c', updatedAt: baseline ? 2 : 1, messages }
      markConversationDelta(c, messages, () => baseline ?? [])
      const extra = other ? { good: { id: 'good', messages: [{ id: 'ok', content: [] }] } } : {}
      return persistWorkspaceSectionNow(
        'agentConversations',
        {
          schemaVersion: 2,
          conversations: { c, ...extra },
          conversationOrder: ['c', ...Object.keys(extra)],
          activeConversationId: 'c',
        },
        null,
        owner,
      )
    },
    async verify(expected: unknown[]) {
      const snapshot = await workspaceStateApi.get(null, owner)
      const section = snapshot.sections.agentConversations as {
        conversations: { c: { messages: unknown[] } }
      }
      const actual = section.conversations.c.messages
      expect(actual).toHaveLength(expected.length)
      // Compare each complete message without building a second history-sized string or diff.
      expect(actual.findIndex((m, i) => JSON.stringify(m) !== JSON.stringify(expected[i]))).toBe(-1)
    },
    async close() {
      sender.emit('destroyed')
      await flush()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      await rm(ipc.profile, { recursive: true, force: true })
    },
  }
}

it.each([
  [3000, 100], // 120,000 strings
  [5000, 100], // 200,000 strings
  [9700, 64], // >32 MiB inline skeleton and >1,000,000 nodes
])(
  'round trips %i messages of 40 text blocks (%i chars) through restart and a delta',
  async (count, chars) => {
    const f = await fixture()
    try {
      await f.restart()
      const messages = Array.from({ length: count }, (_, i) => ({
        id: String(i),
        role: 'assistant',
        timestamp: i + 1,
        content: Array.from({ length: 40 }, (_, k) => ({
          type: 'text',
          text: (i + '-' + k).padEnd(chars, 'x'),
        })),
      }))
      await expect(f.save(messages)).resolves.toEqual([['c', expect.any(String), 1]])
      expect(f.upload.mock.calls[0]![2].frameBytes!.length).toBeGreaterThan(1)
      expect(f.writes).toHaveBeenCalledOnce()
      f.upload.mockClear()
      f.writes.mockClear()
      await f.restart()
      await f.verify(messages)
      const next = [
        ...messages,
        { id: 'last', role: 'assistant', content: [{ type: 'text', text: '增量🙂' }] },
      ]
      await expect(f.save(next, messages)).resolves.toEqual([['c', expect.any(String), 2]])
      expect(f.writes).toHaveBeenCalledOnce()
      expect(f.upload).not.toHaveBeenCalled()
      const delta = f.direct.mock.calls.at(-1)![2] as { conversations: { c: unknown } }
      expect(delta.conversations.c).toMatchObject({ messageDelta: true, messages: [next.at(-1)] })
      await f.restart()
      await f.verify(next)
    } finally {
      await f.close()
    }
  },
  30000,
)

it('validates metadata per frame, preserves deferred offsets and refuses an oversized message once', async () => {
  const f = await fixture()
  try {
    await f.restart()
    const { conversationSaveReport } = await vi.importActual<{
      conversationSaveReport: () => string[]
    }>('@/features/diagnostics/conversation-save-stats')
    const messages = Array.from({ length: 6 }, (_, i) => ({
      id: String(i),
      extra: String(i).repeat(6 * 1024 * 1024),
      content: [{ type: 'text', text: ('line 🙂' + i).repeat(1024) }],
    }))
    await f.save(messages)
    await f.restart()
    await f.verify(messages)
    f.upload.mockClear()
    f.writes.mockClear()
    const bad = [
      { id: 'first', content: [] },
      { id: 'bad', content: [], extra: 'x'.repeat(32 * 1024 * 1024 + 1) },
    ]
    const failure = {
      code: 'agent_conversations_too_large',
      failedConversationIds: ['c'],
      message: expect.stringContaining('元数据'),
    }
    await expect(f.save(bad, undefined, true)).rejects.toMatchObject(failure)
    expect(f.upload).toHaveBeenCalled()
    expect(f.writes.mock.calls.map(([, id]) => id)).toEqual(['good'])
    expect(conversationSaveReport().join(' ')).toContain('size × 1')
    f.upload.mockClear()
    await expect(f.save(bad, undefined, true)).rejects.toMatchObject(failure)
    await expect(
      f.save([...bad, { id: 'tail', content: [] }], undefined, true),
    ).rejects.toMatchObject(failure)
    expect(f.upload).not.toHaveBeenCalled()
    await f.restart()
    await f.verify(messages)
    const repaired = [...messages, { id: 'bad', content: [], extra: 'ok' }]
    await f.save(repaired, messages)
    await f.verify(repaired)
  } finally {
    await f.close()
  }
}, 30000)

it('rejects a forged frame table or mixed identities before committing any prefix', async () => {
  const f = await fixture()
  try {
    await f.restart()
    const send = (id: string, adjust = 0) => {
      const frame = (key: string) =>
        JSON.stringify({
          conversations: { [key]: { id: key, messages: [{ id: 'a', content: [] }] } },
        })
      const first = frame('c')
      const next = frame(id)
      const data = new TextEncoder().encode(first + next)
      return workspaceStateApi.saveConversationChunk(null, owner, {
        transferId: crypto.randomUUID(),
        offset: 0,
        totalBytes: data.length,
        data,
        frameBytes: [first.length, next.length + adjust],
      })
    }
    expect(await send('c', -1)).toMatchObject({ success: false, rejectionReason: 'contract' })
    expect(await send('other')).toMatchObject({ success: false, rejectionReason: 'transfer' })
    expect(f.writes).not.toHaveBeenCalled()
    expect(sender.listenerCount('destroyed')).toBe(0)
  } finally {
    await f.close()
  }
})

it('rejects a single over-budget message before transport and reports its category', async () => {
  const f = await fixture()
  try {
    await f.restart()
    const { conversationSaveReport } = await vi.importActual<{
      conversationSaveReport: () => string[]
    }>('@/features/diagnostics/conversation-save-stats')
    await expect(
      f.save([{ id: 'over', content: Array(1_000_000).fill(null) }]),
    ).rejects.toMatchObject({
      code: 'agent_conversations_too_large',
      message: expect.stringContaining('100 万节点'),
    })
    expect(f.upload).not.toHaveBeenCalled()
    expect(f.direct).not.toHaveBeenCalled()
    expect(conversationSaveReport().join(' ')).toContain('structure × 1')
  } finally {
    await f.close()
  }
})
