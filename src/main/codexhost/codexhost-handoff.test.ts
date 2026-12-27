import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { handoffOf, historyPage } from './codexhost-handoff'
import { sessionKey } from './codexhost-session-key'
import { CodexHostSessionService } from './codexhost-session-service'
import { CodexHostSessionStore } from './codexhost-session-store'
import { CodexHostError, type CodexHostClient } from './codexhost-client'
import { CodexHostThreadDirectory } from './codexhost-thread-directory'

const target = {
  id: 'target',
  machineId: 'host',
  workspacePath: '/project',
  harness: 'claude-code',
  title: 'Example',
  createdAt: 3,
  updatedAt: 4,
}
const data = {
  sourceThreadId: 'native-source',
  sourceHarnessId: 'codex',
  targetHarnessId: 'claude-code',
  totalTurns: 8,
  boundaryTurnNumber: 7,
  includedTurnNumbers: [6, 7],
  omittedTurns: 5,
  createdAtMs: 4,
  preview: 'sensitive preview',
}
it('exposes only a workspace-scoped source and validated boundary facts', () => {
  const edge = handoffOf(data, target)
  expect(edge).toEqual({
    sourceId: sessionKey({ ...target, id: data.sourceThreadId }),
    sourceHarness: 'codex',
    boundary: 7,
    included: 2,
    omitted: 5,
    createdAt: 4,
  })
  for (const patch of [
    { boundaryTurnNumber: 9 },
    { includedTurnNumbers: [8] },
    { sourceThreadId: 'target' },
    { targetHarnessId: 'antigravity' },
  ]) {
    expect(handoffOf({ ...data, ...patch }, target)).toBeUndefined()
  }
})
it('cuts off later turns, rejects overlapping pages, and strips extra protocol fields', () => {
  const edge = handoffOf(data, target)!
  const turn = (n: number) => ({
    turnNumber: n,
    messages: [
      { role: 'user', text: 'question', id: 'private-id' },
      { role: 'agent', text: 'answer' },
    ],
  })
  const page = { turns: [turn(7), turn(6)], nextBeforeTurn: 6, sourceHandoff: data }
  const result = historyPage(page, edge)
  expect(result.before).toBe(6)
  expect(result.turns.map((t) => t.id)).toEqual([edge.sourceId + '#6', edge.sourceId + '#7'])
  expect(JSON.stringify(result)).not.toMatch(/private-id|preview|native-source/)
  expect(() => historyPage({ ...page, turns: [turn(8)] }, edge)).toThrow()
  expect(() => historyPage(page, edge, 6)).toThrow()
})

it.each([
  'ok',
  'full',
  'empty-native',
  'lost',
  'after-write',
  'many',
  'changed',
  'wrong-project',
  'revoke',
  'regrant',
  'approval',
  'mismatch',
])('checks before and after the single write (%s)', async (mode) => {
  const root = mkdtempSync(join(tmpdir(), 'host-switch-'))
  const machine = '0b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a11'
  const ref = {
    kind: 'remote' as const,
    transport: 'codexhost' as const,
    endpointId: machine,
    workspaceId: '/project',
    path: '/project',
  }
  const store = new CodexHostSessionStore(root)
  const nativeTarget = mode === 'empty-native'
  const source = {
    id: 'native-source',
    cwd: ref.path,
    name: 'source',
    preview: 'one',
    modelProvider: nativeTarget ? 'codexhost' : 'openai',
  }
  const next = {
    ...source,
    id: 'next',
    modelProvider: nativeTarget ? 'openai' : 'codexhost',
    preview: '',
  }
  let failRead = nativeTarget || mode === 'after-write'
  const more =
    mode === 'many' ? Array.from({ length: 10 }, (_, i) => ({ ...next, id: 'other-' + i })) : []
  const handoff = {
    ...data,
    ...(nativeTarget ? { sourceHarnessId: 'claude-code', targetHarnessId: 'codex' } : {}),
    totalTurns: 1,
    boundaryTurnNumber: 1,
    includedTurnNumbers: [1],
    omittedTurns: 0,
  }
  const chat = vi.fn(async () => {
    if (mode === 'lost' || mode === 'many') throw Error('timeout')
    return { threadId: 'next', handoff }
  })
  const client = {
    supportsKnownTurns: true,
    openEvents: async () =>
      new ReadableStream({
        start(c) {
          c.enqueue(
            new TextEncoder().encode('{"type":"hello","cursor":{"epoch":"e","sequence":1}}\n'),
          )
        },
      }),
    chat,
    call: async (method: string, params: { threadId?: string }) => {
      switch (method) {
        case 'codexhost/harness/plugins/list':
          return { plugins: [{ id: 'claude-code' }] }
        case 'codexhost/harness/inspect':
          return { status: 'ready' }
        case 'thread/list':
          return {
            data: chat.mock.calls.length && !nativeTarget ? [next, ...more, source] : [source],
          }
        case 'thread/read':
          if (params.threadId === 'next' && failRead) {
            failRead = false
            if (mode === 'after-write')
              throw new CodexHostError('remote-error', 'inspect', { rpcCode: -32602 })
            throw Error('read interrupted')
          }
          return {
            thread:
              params.threadId === 'next'
                ? next
                : (more.find((row) => row.id === params.threadId) ?? source),
          }
        case 'codexhost/thread/ownership/list':
          return {
            threads: [
              { threadId: nativeTarget ? source.id : 'next', harnessId: 'claude-code' },
              ...more.map(({ id }) => ({ threadId: id, harnessId: 'claude-code' })),
            ],
          }
        case 'codexhost/thread/inspect':
          return params.threadId === 'next' || params.threadId === 'other-9'
            ? {
                harnessId: nativeTarget ? 'codex' : 'claude-code',
                handoff: mode === 'mismatch' ? { ...handoff, sourceThreadId: 'foreign' } : handoff,
              }
            : {}
        default:
          throw Error(method)
      }
    },
    snapshot: async (id: string) => {
      if (mode === 'revoke') store.setChatEnabled(machine, false)
      if (mode === 'regrant') {
        service.setChatEnabled(machine, false)
        service.setChatEnabled(machine, true)
      }
      return {
        thread: id === 'next' ? next : source,
        cursor: { epoch: 'e' },
        activeTurnId: mode === 'approval' ? 't' : undefined,
        turnsPage: { data: id === 'next' ? [] : [{ id: 't', status: 'completed', items: [] }] },
        interactions: [],
      }
    },
  }
  const service = new CodexHostSessionService({
    store,
    permissionMode: () =>
      ['full', 'many', 'lost', 'after-write'].includes(mode) ? 'full' : 'strict',
    connections: {
      list: () => [],
      get: () => ({
        id: machine,
        name: 'Test',
        origin: 'http://127.0.0.1:4410',
        token: 'disposable-secret-000000000000',
        addedAt: 1,
      }),
    },
    emit: () => {},
    createClient: () => client as unknown as CodexHostClient,
  })
  try {
    service.setChatEnabled(machine, true)
    service.watch([machine], [ref])
    await vi.waitFor(async () => expect((await service.listWorkspace(ref)).link).toBe('online'))
    const sessionId = sessionKey({ machineId: machine, workspacePath: ref.path, id: source.id })
    const input = {
      ref: mode === 'wrong-project' ? { ...ref, path: '/other' } : ref,
      sessionId,
      epoch: 'e',
      turnId: mode === 'changed' ? 'stale' : 't',
      completedTurnId: 't',
      target: nativeTarget ? ('codex' as const) : ('claude-code' as const),
    }
    if (mode === 'ok' || mode === 'full') {
      const result = await service.handoff(input)
      expect(result.handoff?.sourceId).toBe(sessionId)
      expect(chat).toHaveBeenCalledWith(
        'codexhost/thread/handoff',
        {
          sourceThreadId: source.id,
          lastTurnId: 't',
          targetHarnessId: 'claude-code',
          rebindWatches: false,
          rebindGroupMembers: false,
        },
        expect.anything(),
      )
      await expect(
        service.sendMessage({ sessionId: sessionKey(result), text: 'next' }),
      ).rejects.toMatchObject({ code: 'UNATTENDED' })
    } else if (nativeTarget || ['lost', 'mismatch', 'many', 'after-write'].includes(mode)) {
      await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
      await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
      if (mode === 'many') {
        await expect(service.reconcileHandoff(sessionId)).rejects.toThrow('候选较多')
        await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
      }
      const matches = await service.reconcileHandoff(sessionId)
      expect(matches).toHaveLength(mode === 'many' ? 2 : mode === 'mismatch' ? 0 : 1)
      for (const match of matches) {
        if (mode === 'many' || mode === 'lost' || mode === 'after-write')
          expect(service['coversFollowUps'](match)).toBe(mode === 'after-write')
      }
    } else {
      await expect(service.handoff(input)).rejects.toThrow()
      expect(chat).not.toHaveBeenCalled()
      return
    }
    expect(chat).toHaveBeenCalledTimes(1)
  } finally {
    service.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

it.each(['matched', 'unrelated', 'unfiltered'])(
  'only admits a Host-proven Darwin alias (%s)',
  async (mode) => {
    const path = '/var/demo'
    const source = { id: 'source', cwd: path, preview: 'request' }
    const external = {
      id: 'next',
      cwd: '/private' + path,
      modelProvider: 'codexhost',
      name: 'next',
    }
    const client = {
      manifest: async () => ({ platform: 'darwin' }),
      call: async (method: string, { cwd }: { cwd: string }) => {
        if (method === 'codexhost/thread/ownership/list')
          return { threads: [{ threadId: 'next', harnessId: 'claude-code' }] }
        if (cwd === path) return { data: [source] }
        if (cwd === '/private' + path)
          return { data: mode === 'unrelated' ? [external] : [source, external] }
        return { data: mode === 'unfiltered' ? [source] : [] }
      },
    }
    const directory = new CodexHostThreadDirectory({
      client: () => client as unknown as CodexHostClient,
      handoffSignal: () => new AbortController().signal,
      changed: () => {},
      reachable: () => true,
      describeError: () => '',
    })
    try {
      expect((await directory.list('machine', path)).sessions.some((s) => s.id === 'next')).toBe(
        mode === 'matched',
      )
      expect(await directory.ownsCwd('machine', path, external.cwd)).toBe(mode === 'matched')
    } finally {
      directory.dispose()
    }
  },
)

it('retains a verified empty native target until listed, and rechecks it after restart without a snapshot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'host-switch-'))
  const machineId = '0b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a11'
  const path = '/project'
  const row = { ...target, machineId, harness: 'codex' }
  const metadata = { ...data, sourceHarnessId: 'claude-code', targetHarnessId: 'codex' }
  const client = {
    call: vi.fn(async (method: string) => {
      if (method === 'thread/list') return { data: [] }
      if (method === 'thread/read')
        return { thread: { id: row.id, cwd: path, modelProvider: 'openai' } }
      if (method === 'codexhost/thread/inspect') return { handoff: metadata }
      throw Error(method)
    }),
  }
  const directory = () =>
    new CodexHostThreadDirectory({
      userDataPath: root,
      client: () => client as unknown as CodexHostClient,
      changed: () => {},
      reachable: () => true,
      describeError: () => '',
    })
  const a = directory()
  try {
    await a.list(machineId, path)
    const edge = handoffOf(metadata, row)!
    expect(a.attach(row, edge)).toBe(true)
    expect((await a.refresh(machineId, path)).sessions[0]?.handoff).toEqual(edge)
    const b = directory()
    try {
      expect((await b.refresh(machineId, path)).sessions[0]?.handoff).toEqual(edge)
    } finally {
      b.dispose()
    }
    expect(client.call).toHaveBeenCalledWith(
      'thread/read',
      expect.objectContaining({ threadId: row.id }),
    )
  } finally {
    a.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
