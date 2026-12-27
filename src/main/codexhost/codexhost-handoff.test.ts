import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getMainDiagnosticLogSnapshot } from '../diagnostics/main-diagnostic-log'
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
  'agy',
  'missing-cursor',
  'stream-epoch',
  'alias-failed',
  'ownership-failed',
  'cached-ready-rejected',
  'invalid-target',
  'native',
  'refresh',
  'unsafe',
  'timeout',
  'wrong-owner',
  'wrong-cwd',
  'new-alias',
  'source-archived',
  'target-archived',
  'wrong-epoch',
  'unlisted-source',
  'revoke-target',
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
  const nativeTarget = mode === 'empty-native' || mode === 'native'
  const external = mode === 'agy' ? ('antigravity' as const) : ('claude-code' as const)
  const destination = nativeTarget ? ('codex' as const) : external
  const source = {
    id: 'native-source',
    cwd: ref.path,
    name: 'source',
    preview: 'one',
    modelProvider: nativeTarget ? 'codexhost' : 'openai',
  }
  let failAlias = mode === 'alias-failed'
  let failOwnership = mode === 'ownership-failed'
  const next = {
    ...source,
    id: 'next',
    cwd: mode === 'new-alias' || failAlias ? '/canonical/project' : ref.path,
    modelProvider: nativeTarget ? 'openai' : 'codexhost',
    preview: '',
  }
  let failRead = mode === 'empty-native' || mode === 'after-write'
  const more =
    mode === 'many' ? Array.from({ length: 10 }, (_, i) => ({ ...next, id: 'other-' + i })) : []
  const handoff = {
    ...data,
    sourceHarnessId: nativeTarget ? external : 'codex',
    targetHarnessId: destination,
    totalTurns: 1,
    boundaryTurnNumber: 1,
    includedTurnNumbers: [1],
    omittedTurns: 0,
  }
  const calls: string[] = []
  let checking = false
  let releaseProbe!: () => void
  let releaseTarget!: () => void
  const probe = new Promise<void>((resolve) => {
    releaseProbe = resolve
  })
  const targetRead = new Promise<void>((resolve) => {
    releaseTarget = resolve
  })
  const chat = vi.fn(async () => {
    calls.push('handoff')
    if (mode === 'cached-ready-rejected')
      throw new CodexHostError('remote-error', 'private failure', { rpcCode: -32603 })
    if (mode === 'invalid-target')
      throw new CodexHostError('remote-error', 'invalid params', { rpcCode: -32602 })
    if (mode === 'lost' || mode === 'many') throw Error('timeout')
    return { threadId: 'next', handoff }
  })
  const client = {
    supportsKnownTurns: true,
    openEvents: async () =>
      new ReadableStream({
        start(c) {
          c.enqueue(
            new TextEncoder().encode(
              JSON.stringify({
                type: 'hello',
                cursor:
                  mode === 'missing-cursor'
                    ? undefined
                    : { epoch: mode === 'stream-epoch' ? 'stream' : 'e', sequence: 1 },
              }) + '\n',
            ),
          )
        },
      }),
    chat,
    call: async (
      method: string,
      params: { threadId?: string; refresh?: boolean; cwd?: string },
    ) => {
      calls.push(
        method + (params.threadId ? '/' + params.threadId : '') + (params.refresh ? '/fresh' : ''),
      )
      switch (method) {
        case 'codexhost/harness/plugins/list':
          return { plugins: [{ id: external }] }
        case 'codexhost/harness/inspect':
          if (mode === 'cached-ready-rejected' && params.refresh) return { status: 'notInstalled' }
          if (mode === 'refresh' && !params.refresh) return { status: 'notInstalled' }
          if (mode === 'unsafe')
            return {
              status: 'ready',
              permissionModes: { modes: [{ id: 'default', dangerous: true }] },
            }
          if (mode === 'timeout') throw new CodexHostError('timeout', 'private error')
          if (checking && mode === 'ok') await probe
          return { status: 'ready' }
        case 'thread/list':
          if (params.cwd?.endsWith('/.cclink-no-such-folder')) return { data: [] }
          if (mode === 'wrong-cwd' || mode === 'cached-ready-rejected') return { data: [source] }
          if (chat.mock.calls.length && failAlias) {
            failAlias = false
            throw new CodexHostError('remote-error', 'alias', { rpcCode: -32602 })
          }
          if (checking && mode === 'unlisted-source') return { data: [] }
          return {
            data: chat.mock.calls.length && !nativeTarget ? [next, ...more, source] : [source],
          }
        case 'thread/read':
          if (params.threadId === 'next') {
            if (mode === 'ok') await targetRead
            if (mode === 'wrong-cwd') return { thread: { ...next, cwd: '/other' } }
            if (mode === 'target-archived') return { thread: { ...next, archived: true } }
          } else if (mode === 'source-archived') return { thread: { ...source, archived: true } }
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
          if (chat.mock.calls.length && failOwnership) {
            failOwnership = false
            throw new CodexHostError('remote-error', 'ownership', { rpcCode: -32601 })
          }
          if (mode === 'wrong-owner')
            return { threads: [{ threadId: 'next', harnessId: 'antigravity' }] }
          if (mode === 'revoke-target') store.setChatEnabled(machine, false)
          return {
            threads: [
              { threadId: nativeTarget ? source.id : 'next', harnessId: external },
              ...more.map(({ id }) => ({ threadId: id, harnessId: 'claude-code' })),
            ],
          }
        case 'codexhost/thread/inspect':
          return params.threadId === 'next' || params.threadId === 'other-9'
            ? {
                harnessId: destination,
                handoff: mode === 'mismatch' ? { ...handoff, sourceThreadId: 'foreign' } : handoff,
              }
            : {}
        default:
          throw Error(method)
      }
    },
    snapshot: async (id: string) => {
      calls.push('snapshot')
      if (mode === 'revoke') store.setChatEnabled(machine, false)
      if (mode === 'regrant') {
        service.setChatEnabled(machine, false)
        service.setChatEnabled(machine, true)
      }
      return {
        thread: id === 'next' ? next : source,
        cursor: { epoch: mode === 'wrong-epoch' ? 'other' : 'e' },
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
      target: destination,
    }
    service['directory'].pause(machine)
    await service['directory'].refresh(machine, ref.path)
    calls.length = 0
    checking = true
    if (
      [
        'ok',
        'full',
        'refresh',
        'new-alias',
        'agy',
        'native',
        'missing-cursor',
        'stream-epoch',
      ].includes(mode)
    ) {
      const pending = service.handoff(input)
      if (mode === 'ok') {
        await vi.waitFor(() =>
          expect(calls).toEqual(
            expect.arrayContaining(['thread/list', 'codexhost/harness/inspect']),
          ),
        )
        expect(calls).not.toContain('snapshot')
        releaseProbe()
        await vi.waitFor(() =>
          expect(calls).toEqual(
            expect.arrayContaining([
              'thread/read/next',
              'codexhost/thread/inspect/next',
              'codexhost/thread/ownership/list',
            ]),
          ),
        )
        expect(service['directory'].get('next')).toBeNull()
        releaseTarget()
      }
      const result = await pending
      const stages = getMainDiagnosticLogSnapshot()
        .entries.slice(-8)
        .map((e) => e.message)
      expect(stages.join(' ')).not.toMatch(
        /native-source|project|preview|disposable-secret|claude-code/,
      )
      expect(stages.at(-1)).toMatch(/"stage":"total","result":"ok","durationMs":\d+/)
      expect(calls.filter((method) => method.endsWith('/fresh'))).toHaveLength(
        mode === 'refresh' ? 1 : 0,
      )
      expect(calls.filter((method) => method === 'thread/list')).toHaveLength(
        mode === 'new-alias' ? 3 : 1,
      )
      expect(calls.filter((method) => method === 'thread/read/native-source')).toHaveLength(1)
      if (nativeTarget) {
        expect(calls.some((method) => method.startsWith('codexhost/harness/'))).toBe(false)
        expect(calls).toHaveLength(7)
      } else if (mode !== 'new-alias') expect(calls).toHaveLength(mode === 'refresh' ? 11 : 10)
      const beforeOpen = calls.length
      expect(
        (await service.listWorkspace(ref)).sessions.find((row) => row.id === 'next')?.handoff,
      ).toEqual(result.handoff)
      expect(calls).toHaveLength(beforeOpen)
      expect(result.handoff?.sourceId).toBe(sessionId)
      expect(chat).toHaveBeenCalledWith(
        'codexhost/thread/handoff',
        {
          sourceThreadId: source.id,
          lastTurnId: 't',
          targetHarnessId: destination,
          rebindWatches: false,
          rebindGroupMembers: false,
        },
        expect.anything(),
      )
      await expect(
        service.sendMessage({ sessionId: sessionKey(result), text: 'next' }),
      ).rejects.toMatchObject({ code: 'UNATTENDED' })
    } else if (mode === 'invalid-target') {
      await expect(service.handoff(input)).rejects.toMatchObject({
        code: 'FAILED',
        message: expect.stringContaining('刷新远端 AI 状态'),
      })
    } else if (mode === 'cached-ready-rejected') {
      await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
      expect(calls).not.toContain('codexhost/harness/inspect/fresh')
      await expect(service.reconcileHandoff(sessionId)).rejects.toMatchObject({
        code: 'HANDOFF_UNKNOWN',
        message: expect.stringContaining('找不到 claude'),
      })
      expect(calls).toContain('codexhost/harness/inspect/fresh')
      await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
    } else if (['wrong-cwd', 'target-archived', 'wrong-owner', 'revoke-target'].includes(mode)) {
      await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
      expect(service['directory'].get('next')).toBeNull()
      if (mode === 'revoke-target') {
        await expect(service.handoff(input)).rejects.toMatchObject({ code: 'CHAT_DISABLED' })
        store.setChatEnabled(machine, true)
      }
      await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
    } else if (
      nativeTarget ||
      ['lost', 'mismatch', 'many', 'after-write', 'alias-failed', 'ownership-failed'].includes(mode)
    ) {
      await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
      await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
      if (mode === 'many') {
        await expect(service.reconcileHandoff(sessionId)).rejects.toThrow('候选较多')
        await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
      }
      const matches = await service.reconcileHandoff(sessionId)
      if (['alias-failed', 'ownership-failed'].includes(mode)) {
        expect(matches[0]?.id).toBe('next')
        expect(matches[0]?.handoff?.sourceId).toBe(sessionId)
      }
      expect(matches).toHaveLength(mode === 'many' ? 2 : mode === 'mismatch' ? 0 : 1)
      for (const match of matches) {
        if (mode === 'many' || mode === 'lost' || mode === 'after-write')
          expect(service['coversFollowUps'](match)).toBe(mode === 'after-write')
      }
    } else {
      await expect(service.handoff(input)).rejects.toThrow()
      if (mode === 'unsafe') expect(calls).toContain('codexhost/harness/inspect/fresh')
      if (mode === 'timeout') expect(calls).not.toContain('codexhost/harness/inspect/fresh')
      expect(chat).not.toHaveBeenCalled()
      return
    }
    expect(chat).toHaveBeenCalledTimes(1)
  } finally {
    releaseProbe()
    releaseTarget()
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

it('keeps a verified receipt across an older in-flight list, then resumes normal reconciliation', async () => {
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const list = vi.fn(async () => {
    if (list.mock.calls.length === 2) await blocked
    return { data: [] }
  })
  const directory = new CodexHostThreadDirectory({
    client: () =>
      ({
        call: async (method: string) => (method === 'thread/list' ? list() : { parents: {} }),
      }) as unknown as CodexHostClient,
    changed: () => {},
    reachable: () => true,
    describeError: () => '',
  })
  try {
    const refresh = () => directory.refresh(target.machineId, target.workspacePath)
    await refresh()
    const stale = refresh()
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    const edge = handoffOf(data, target)!
    expect(
      directory.attach(target, edge, {
        id: target.id,
        cwd: target.workspacePath,
        modelProvider: 'codexhost',
      }),
    ).toBe(true)
    release()
    expect((await stale).sessions[0]?.handoff).toEqual(edge)
    expect((await refresh()).sessions).toEqual([])
  } finally {
    release()
    directory.dispose()
  }
})

it.each(['archived', 'deleted'])(
  'removes an unlisted native receipt only on confirmed %s status',
  async (status) => {
    const row = { ...target, harness: 'codex' }
    const edge = handoffOf(
      { ...data, sourceHarnessId: 'claude-code', targetHarnessId: 'codex' },
      row,
    )!
    let offline = true
    const directory = new CodexHostThreadDirectory({
      client: () =>
        ({
          call: async (method: string) => {
            if (method === 'thread/list') return { data: [] }
            if (method === 'thread/read') {
              if (offline) throw new CodexHostError('unreachable', 'thread not found')
              if (status === 'deleted') throw new CodexHostError('remote-error', 'thread not found')
              return { thread: { id: row.id, cwd: row.workspacePath, archived: true } }
            }
            throw Error(method)
          },
        }) as unknown as CodexHostClient,
      changed: () => {},
      reachable: () => true,
      describeError: () => '',
    })
    try {
      const refresh = () => directory.refresh(row.machineId, row.workspacePath)
      await refresh()
      expect(directory.attach(row, edge, { id: row.id, cwd: row.workspacePath })).toBe(true)
      expect((await refresh()).sessions[0]?.handoff).toEqual(edge)
      offline = false
      expect((await refresh()).sessions).toEqual([])
      expect(directory.get(sessionKey(row))).toBeNull()
    } finally {
      directory.dispose()
    }
  },
)
