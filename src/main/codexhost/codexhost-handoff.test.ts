import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
  'deleted-predecessor',
  'drop-before',
  'drop-receipt',
  'drop-verify',
  'drop-reconcile',
  'transient-owner',
  'completed-event',
  'interaction-event',
  'early-start',
  'hidden-empty',
  'late-receipt',
  'bad-receipt',
  'different-edge',
  'different-owner',
  'second-root',
  'thread not loaded',
  'no rollout',
  'thread not found',
  'existing-branch',
  'writer',
  'turn-event',
  'delta',
  'restart',
  'removed-during-read',
  'poll-error',
  'budget',
  'remote-error',
  'auth',
  'not-ready',
  'rate-limited',
  'unreachable',
  'not-logged-in',
  'danger-strict',
  'danger-auto',
  'danger-full',
  'other-empty',
  'cancel-target',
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
  let failOwnership = mode === 'ownership-failed' || mode === 'transient-owner'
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
  let events!: ReadableStreamDefaultController<Uint8Array>
  let gone = false,
    preexisting = false,
    removed = false,
    failPoll = false
  let targetSignal: AbortSignal | undefined
  const missing = ['thread not loaded', 'no rollout', 'thread not found'].includes(mode)
  const danger = mode.startsWith('danger-')
  const noRetry = [
    'auth',
    'not-ready',
    'rate-limited',
    'unreachable',
    'not-logged-in',
    'timeout',
  ].includes(mode)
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
  let sourceMissing = false
  const revokeDuringGap = async () => {
    sourceMissing = true
    await service['directory'].refresh(machine, ref.path)
    service.setChatEnabled(machine, false)
    service.setChatEnabled(machine, true)
    sourceMissing = false
    await service['directory'].refresh(machine, ref.path)
  }
  const changed = async (method: string, epoch = 'e', sequence = 2) => {
    events.enqueue(
      new TextEncoder().encode(
        JSON.stringify({
          type: 'changed',
          threadId: source.id,
          method,
          cursor: { epoch, sequence },
        }) + '\n',
      ),
    )
    await new Promise((resolve) => setImmediate(resolve))
  }
  const chat = vi.fn(async (method: string) => {
    if (method === 'turn/start') return { turnId: 'first-send' }
    if (mode === 'drop-receipt') await revokeDuringGap()
    if (mode === 'transient-owner') await service['directory'].refresh(machine, ref.path)
    if (mode === 'drop-reconcile') throw Error('lost')
    if (mode === 'late-receipt') {
      service.setChatEnabled(machine, false)
      service.setChatEnabled(machine, true)
    }
    if (mode === 'bad-receipt')
      return { threadId: 'next', handoff: { ...handoff, sourceThreadId: 'foreign' } }
    if (missing || mode === 'existing-branch') throw Error('timeout')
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
    manifest: vi.fn(async () => ({ version: '0.55.0' })),
    openEvents: async () =>
      new ReadableStream({
        start(c) {
          events = c
          c.enqueue(
            new TextEncoder().encode(
              JSON.stringify({
                type: 'hello',
                cursor:
                  mode === 'missing-cursor' || mode === 'restart'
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
      options?: { signal?: AbortSignal },
    ) => {
      calls.push(
        method + (params.threadId ? '/' + params.threadId : '') + (params.refresh ? '/fresh' : ''),
      )
      switch (method) {
        case 'codexhost/harness/plugins/list':
          return { plugins: [{ id: external }] }
        case 'codexhost/harness/inspect':
          if (mode === 'early-start' && checking) await changed('turn/started')
          if (mode === 'budget')
            return new Promise((_, reject) => {
              options?.signal?.addEventListener('abort', () =>
                reject(new CodexHostError('cancelled', 'aborted')),
              )
            })
          if (mode === 'not-logged-in') return { error: { code: 'authenticationRequired' } }
          if (
            mode === 'auth' ||
            mode === 'not-ready' ||
            mode === 'rate-limited' ||
            mode === 'unreachable' ||
            (mode === 'remote-error' && !params.refresh)
          )
            throw new CodexHostError(mode, 'private error')
          if (danger)
            return {
              status: 'ready',
              permissionModes: { modes: [{ id: 'default', dangerous: false }] },
            }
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
        case 'codexhost/thread/tree/read':
          if (mode === 'deleted-predecessor')
            return { parents: {}, handoffs: { [source.id]: { sourceThreadId: 'old' } } }
          throw Error(method)
        case 'thread/list':
          if (sourceMissing) return { data: [] }
          if (checking && mode === 'ok') await probe
          if (failPoll) {
            failPoll = false
            throw Error('transport')
          }
          if (params.cwd === '/other') return { data: [{ ...next, cwd: '/other' }] }
          if (removed || mode === 'late-receipt' || (mode === 'existing-branch' && !preexisting))
            return { data: [source] }
          if (preexisting) return { data: [source, next] }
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
          if (params.threadId === 'old')
            throw new CodexHostError('remote-error', 'thread not found')
          if (gone && params.threadId === source.id) throw new CodexHostError('remote-error', mode)
          if (mode === 'other-empty' && params.threadId?.startsWith('empty-'))
            throw new CodexHostError('remote-error', 'thread not found')
          if (params.threadId === 'next') {
            if (
              mode === 'drop-verify' &&
              calls.filter((m) => m === 'thread/read/next').length === 1
            )
              await revokeDuringGap()
            if (mode === 'removed-during-read') {
              await service['directory'].refresh(machine, ref.path)
              removed = true
              await service['directory'].refresh(machine, ref.path)
            }
            if (mode === 'cancel-target') {
              targetSignal = options?.signal
              await targetRead
            }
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
          if (mode === 'cancel-target') throw Error('ownership failed')
          if (mode === 'different-owner' && calls.filter((m) => m === method).length !== 2)
            return { threads: [{ threadId: 'next', harnessId: 'antigravity' }] }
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
          if (mode === 'deleted-predecessor' && params.threadId === source.id)
            return {
              handoff: {
                ...handoff,
                sourceThreadId: 'old',
                sourceHarnessId: external,
                targetHarnessId: 'codex',
              },
            }
          if (
            mode === 'drop-reconcile' &&
            params.threadId === 'next' &&
            calls.filter((m) => m === 'codexhost/thread/inspect/next').length === 1
          )
            await revokeDuringGap()
          return params.threadId === 'next' || params.threadId === 'other-9'
            ? {
                harnessId: destination,
                handoff:
                  mode === 'different-edge'
                    ? { ...handoff, createdAtMs: 41 }
                    : mode === 'mismatch'
                      ? { ...handoff, sourceThreadId: 'foreign' }
                      : handoff,
              }
            : {}
        default:
          throw Error(method)
      }
    },
    snapshot: async (id: string) => {
      calls.push('snapshot')
      if (id === source.id) {
        if (mode === 'drop-before') await revokeDuringGap()
        if (mode === 'turn-event') await changed('turn/started')
        if (mode === 'completed-event') await changed('turn/completed')
        if (mode === 'interaction-event') await changed('item/permissions/requestApproval')
        if (mode === 'delta' || mode === 'restart') await changed('item/agentMessage/delta')
        if (mode === 'restart') {
          await changed('item/agentMessage/delta', 'new', 3)
          await service.checkHandoff(ref)
        }
      }
      if (id === source.id && (mode === 'existing-branch' || mode === 'poll-error')) {
        preexisting = mode === 'existing-branch'
        failPoll = mode === 'poll-error'
        await service['directory'].refresh(machine, ref.path).catch(() => {})
      }
      if (mode === 'revoke') store.setChatEnabled(machine, false)
      if (mode === 'regrant') {
        service.setChatEnabled(machine, false)
        service.setChatEnabled(machine, true)
      }
      return {
        thread:
          id === 'next'
            ? next
            : mode === 'writer'
              ? { ...source, nativeSendError: 'active writer' }
              : source,
        configuration:
          danger && id === 'next' ? { effectivePermissionModeId: 'bypassPermissions' } : undefined,
        cursor: { epoch: mode === 'wrong-epoch' ? 'other' : 'e' },
        activeTurnId: mode === 'early-start' ? 'new' : mode === 'approval' ? 't' : undefined,
        turnsPage: { data: id === 'next' ? [] : [{ id: 't', status: 'completed', items: [] }] },
        interactions: [],
      }
    },
  }
  const service = new CodexHostSessionService({
    store,
    permissionMode: () =>
      [
        'full',
        'many',
        'lost',
        'after-write',
        'late-receipt',
        'bad-receipt',
        'danger-full',
        'transient-owner',
      ].includes(mode)
        ? 'full'
        : mode === 'danger-auto'
          ? 'auto'
          : 'strict',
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
    const dir = service['directory']
    if (mode === 'deleted-predecessor') {
      await service.checkHandoff(ref, sessionId)
      expect((await service.listWorkspace(ref)).sessions[0]).toMatchObject({
        handoffUnavailable: true,
        handoffSourceDeleted: true,
      })
      expect((await service.handoff(input)).handoff?.sourceId).toBe(sessionId)
      expect(chat).toHaveBeenCalledTimes(1)
      expect(chat).toHaveBeenCalledWith(
        'codexhost/thread/handoff',
        expect.objectContaining({ sourceThreadId: source.id, lastTurnId: 't' }),
        expect.anything(),
      )
      return
    }
    if (mode === 'hidden-empty') {
      const row = { ...target, machineId: machine, harness: 'codex' }
      dir.attach(
        row,
        handoffOf({ ...data, sourceHarnessId: external, targetHarnessId: 'codex' }, row)!,
      )
      service.removeSession(sessionKey(row))
      await dir.refresh(machine, ref.path)
      expect(calls).not.toContain('thread/read/target')
      return
    }
    if (mode === 'other-empty') {
      for (let i = 0; i < 9; i++) {
        const row = { ...target, id: 'empty-' + i, machineId: machine, harness: 'codex' }
        dir.attach(
          row,
          handoffOf({ ...data, sourceHarnessId: external, targetHarnessId: 'codex' }, row)!,
        )
      }
    }
    if (mode === 'budget') {
      vi.useFakeTimers()
      const settled = vi.fn()
      const outcome = service.handoff(input).then(settled, settled)
      await vi.advanceTimersByTimeAsync(1999)
      expect(calls).not.toContain('codexhost/harness/inspect/fresh')
      await vi.advanceTimersByTimeAsync(1)
      expect(calls).toContain('codexhost/harness/inspect/fresh')
      await vi.advanceTimersByTimeAsync(7999)
      expect(settled).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'FAILED', message: '远端检测超时' }),
      )
      await outcome
      const logs = getMainDiagnosticLogSnapshot()
        .entries.slice(-6)
        .map((e) => e.message)
        .join(' ')
      expect(logs).toContain('"stage":"cache","result":"timeout","durationMs":2000')
      expect(logs).toContain('"stage":"refresh","result":"timeout","durationMs":8000')
      expect(logs).not.toMatch(/private error|native-source|project|disposable-secret|claude-code/)
      expect(chat).not.toHaveBeenCalled()
      return
    }
    if (
      danger ||
      [
        'ok',
        'completed-event',
        'delta',
        'other-empty',
        'remote-error',
        'poll-error',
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
        ['refresh', 'remote-error'].includes(mode) ? 1 : 0,
      )
      expect(calls.filter((method) => method === 'thread/list')).toHaveLength(
        ['new-alias', 'poll-error'].includes(mode) ? 3 : 1,
      )
      expect(calls.filter((method) => method === 'thread/read/native-source')).toHaveLength(1)
      if (nativeTarget) {
        expect(calls.some((method) => method.startsWith('codexhost/harness/'))).toBe(false)
        expect(calls).toHaveLength(7)
      } else if (!['new-alias', 'poll-error'].includes(mode))
        expect(calls).toHaveLength(['refresh', 'remote-error'].includes(mode) ? 11 : 10)
      if (mode === 'poll-error')
        expect((await service.listWorkspace(ref)).listError).toBeUndefined()
      if (mode === 'other-empty') {
        expect(dir.get('empty-8')).toBeTruthy()
        await dir.refresh(machine, ref.path)
        expect(dir.get('empty-8')).toBeNull()
      }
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
      if (danger) expect(service['runtime'](sessionKey(result)).participated).toBe(true)
      if (mode === 'danger-full') {
        await expect(
          service.sendMessage({ sessionId: sessionKey(result), text: 'next' }),
        ).resolves.toMatchObject({ turnId: 'first-send' })
        expect(chat.mock.calls.map(([method]) => method)).toEqual([
          'codexhost/thread/handoff',
          'turn/start',
        ])
        return
      }
      await expect(
        service.sendMessage({ sessionId: sessionKey(result), text: 'next' }),
      ).rejects.toMatchObject({ code: 'UNATTENDED' })
    } else if (
      ['drop-receipt', 'drop-verify', 'drop-reconcile', 'transient-owner'].includes(mode)
    ) {
      await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
      const key = sessionKey({ ...target, machineId: machine, id: 'next' })
      if (mode === 'drop-reconcile')
        await expect(service.reconcileHandoff(sessionId)).rejects.toThrow()
      expect(service['runtimes'].get(key)?.participated).not.toBe(true)
      await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
      const matches = await service.reconcileHandoff(sessionId)
      expect(matches.map((m) => m.id)).toEqual(['next'])
      expect(service['coversFollowUps'](matches[0]!)).toBe(mode === 'transient-owner')
      expect(!!service['runtimes'].get(key)?.participated).toBe(mode === 'transient-owner')
    } else if (
      missing ||
      [
        'late-receipt',
        'bad-receipt',
        'different-edge',
        'different-owner',
        'existing-branch',
        'second-root',
        'removed-during-read',
        'cancel-target',
      ].includes(mode)
    ) {
      if (mode === 'second-root') await dir.refresh(machine, '/other')
      await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
      if (missing) {
        gone = true
        expect((await service.readSession(sessionId, false, false)).removed).toBe(true)
        if (mode === 'thread not found') {
          await service.forgetRemoved(sessionId)
          await dir.refresh(machine, ref.path)
        }
        gone = false
      }
      await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
      if (mode === 'cancel-target') expect(targetSignal?.aborted).toBe(true)
      else if (mode === 'removed-during-read') expect(dir.get('next')).toBeNull()
      else {
        const matches = await service.reconcileHandoff(sessionId)
        if (missing || mode === 'late-receipt' || mode === 'bad-receipt') {
          expect(matches.map((m) => m.id)).toEqual(['next'])
          expect(service['runtime'](sessionKey(matches[0]!)).participated).not.toBe(true)
        } else {
          expect(matches).toEqual([])
          await expect(service.handoff(input)).rejects.toMatchObject({ code: 'HANDOFF_UNKNOWN' })
        }
      }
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
      if (mode === 'lost' || mode === 'many') {
        expect(calls.filter((m) => m === 'codexhost/thread/inspect/next')).toHaveLength(
          mode === 'lost' ? 1 : 2,
        )
        if (mode === 'many')
          expect(calls.filter((m) => m === 'codexhost/thread/inspect/other-9')).toHaveLength(1)
      }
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
      const pending = service.handoff(input)
      if (
        [
          'turn-event',
          'early-start',
          'interaction-event',
          'drop-before',
          'restart',
          'wrong-epoch',
        ].includes(mode)
      )
        await expect(pending).rejects.toMatchObject({ code: 'STALE' })
      else if (mode === 'writer')
        await expect(pending).rejects.toMatchObject({ code: 'BUSY_ELSEWHERE' })
      else await expect(pending).rejects.toThrow()
      if (mode === 'early-start') expect(calls).toContain('snapshot')
      if (mode === 'restart') {
        expect(client.manifest).toHaveBeenCalled()
        expect((await service.listWorkspace(ref)).canHandoff).toBe(true)
      }
      if (mode === 'unsafe') {
        expect(calls).toContain('codexhost/harness/inspect/fresh')
        const logs = getMainDiagnosticLogSnapshot()
          .entries.slice(-5)
          .map((e) => e.message)
          .join(' ')
        expect(logs).toContain('"stage":"refresh","result":"unavailable"')
        expect(logs).toContain('"stage":"readiness","result":"unavailable"')
      }
      if (noRetry) expect(calls).not.toContain('codexhost/harness/inspect/fresh')
      expect(chat).not.toHaveBeenCalled()
      return
    }
    expect(chat).toHaveBeenCalledTimes(1)
    if (mode === 'wrong-owner' || mode === 'mismatch') {
      const log = getMainDiagnosticLogSnapshot()
        .entries.slice(-10)
        .map((e) => e.message)
        .join(' ')
      expect(log).toContain(
        mode === 'wrong-owner'
          ? '"stage":"ownership","result":"mismatch"'
          : '"stage":"inspect","result":"mismatch"',
      )
    }
  } finally {
    if (mode === 'budget') vi.useRealTimers()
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
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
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
        call: async (method: string) => {
          if (method === 'thread/list') return list()
          if (method === 'thread/read') throw new CodexHostError('remote-error', 'thread not found')
          return { parents: {} }
        },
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

it.each(['listed', 'archived', 'deleted', 'owner', 'cwd'])(
  'revalidates unlisted external receipts across cache recovery and pagination (%s)',
  async (status) => {
    const root = mkdtempSync(join(tmpdir(), 'host-switch-'))
    const row = { ...target, machineId: '0b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a11' }
    const thread = { id: row.id, cwd: row.workspacePath, modelProvider: 'codexhost' }
    const edge = handoffOf(data, row)!
    let phase = 'initial'
    const client = {
      call: vi.fn(async (method: string, params: { cursor?: string }) => {
        if (method === 'thread/list') {
          if (phase === 'listed')
            return params.cursor ? { data: [thread] } : { data: [], nextCursor: 'page-2' }
          return { data: [] }
        }
        if (method === 'thread/read') {
          if (phase === 'offline') throw new CodexHostError('unreachable', 'thread not found')
          if (phase === 'deleted') throw new CodexHostError('remote-error', 'thread not found')
          return {
            thread: {
              ...thread,
              archived: phase === 'archived',
              cwd: phase === 'cwd' ? '/foreign' : thread.cwd,
            },
          }
        }
        if (method === 'codexhost/thread/ownership/list')
          return {
            threads: [
              { threadId: row.id, harnessId: phase === 'owner' ? 'antigravity' : row.harness },
            ],
          }
        if (method === 'codexhost/thread/inspect') return { harnessId: row.harness, handoff: data }
        throw Error(method)
      }),
    }
    const open = () =>
      new CodexHostThreadDirectory({
        userDataPath: root,
        client: () => client as unknown as CodexHostClient,
        changed: () => {},
        reachable: () => true,
        describeError: () => '',
      })
    let dir = open()
    const refresh = async () => (await dir.refresh(row.machineId, row.workspacePath)).sessions
    try {
      await refresh()
      expect(dir.attach(row, edge, thread)).toBe(true)
      expect((await refresh())[0]?.handoff).toEqual(edge)
      phase = 'offline'
      expect((await refresh())[0]?.handoff).toEqual(edge)
      dir.dispose()
      dir = open()
      expect(await refresh()).toEqual([])
      expect(dir.get(row.id)).toBeNull()
      dir.dispose()
      dir = open()
      phase = 'restored'
      expect((await refresh())[0]?.handoff).toEqual(edge)
      phase = status
      if (status === 'listed') {
        expect((await refresh())[0]?.handoff).toEqual(edge)
        expect((await dir.more(row.machineId, row.workspacePath)).sessions[0]?.handoff).toEqual(
          edge,
        )
        phase = 'gone-from-list'
        client.call.mockClear()
      }
      expect(await refresh()).toEqual([])
      if (status === 'listed')
        expect(client.call.mock.calls.map(([m]) => m)).not.toContain('thread/read')
    } finally {
      dir.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  },
)

const native = { ...target, machineId: '0b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a11', harness: 'codex' }
const nativeMetadata = { ...data, sourceHarnessId: 'claude-code', targetHarnessId: 'codex' }
const nativeEdge = handoffOf(nativeMetadata, native)!

it.each([
  'unknown-parent',
  'deleted-parent',
  'archived-parent',
  'listed-parent',
  'alias',
  'cutoff',
  'inspect-retry',
])('restores only proven unlisted targets and worktree ancestors (%s)', async (mode) => {
  const root = mkdtempSync(join(tmpdir(), 'host-switch-'))
  const { machineId, workspacePath: path, id } = native
  const cwd = mode === 'alias' ? '/canonical/project' : path
  let proof = true,
    cold = false,
    attempts = 0
  const children = mode.endsWith('-parent')
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const call = vi.fn(
    async (method: string, p: { cwd?: string; threadId?: string; cursor?: string }) => {
      if (method === 'codexhost/thread/tree/read')
        return { parents: cold && children ? { child: id } : {} }
      if (method === 'thread/list') {
        if (p.cwd !== path) return { data: [] }
        if (mode === 'cutoff') {
          const offset = p.cursor ? 50 : 0
          return {
            data: Array.from({ length: 50 }, (_, i) => ({
              id: 'item-' + (i + offset),
              cwd,
              preview: 'recent',
              updatedAt: 1000 - i - offset,
            })),
            nextCursor: p.cursor ? null : 'next',
          }
        }
        if ((mode === 'listed-parent' && cold) || (mode === 'archived-parent' && !cold))
          return { data: [{ id, cwd, preview: 'listed' }] }
        return {
          data: mode === 'alias' && proof ? [{ id: 'proof', cwd, preview: 'verified alias' }] : [],
        }
      }
      if (method === 'thread/read') {
        if (p.threadId === 'child')
          return {
            thread: {
              id: 'child',
              preview: 'child',
              cwd: '/home/.codexhost-worktrees/project-123456789abc/feat',
            },
          }
        if (mode === 'alias' && !proof) await wait
        if (mode === 'unknown-parent') throw new CodexHostError('unreachable', 'offline')
        if (mode === 'deleted-parent') throw new CodexHostError('remote-error', 'thread not found')
        return { thread: { id, cwd, modelProvider: 'openai' } }
      }
      if (method === 'codexhost/thread/inspect') {
        if (mode === 'inspect-retry' && !attempts++) throw new CodexHostError('timeout', 'retry')
        return { handoff: nativeMetadata }
      }
      throw Error(method)
    },
  )
  const open = () =>
    new CodexHostThreadDirectory({
      userDataPath: root,
      client: () => ({ call }) as unknown as CodexHostClient,
      changed: () => {},
      reachable: () => true,
      describeError: () => '',
    })
  let dir = open()
  const refresh = () => dir.refresh(machineId, path)
  try {
    await refresh()
    if (mode === 'cutoff') await dir.more(machineId, path)
    expect(await dir.ownsCwd(machineId, path, cwd)).toBe(true)
    expect(dir.attach(native, nativeEdge)).toBe(true)
    dir.dispose()
    if (mode === 'cutoff') {
      const rows = JSON.parse(readFileSync(join(root, 'codexhost', 'remote-threads.json'), 'utf8'))
        .workspaces[0].sessions
      expect(rows).toHaveLength(100)
      expect(rows).toContainEqual(expect.objectContaining({ id, unlisted: true }))
    }
    cold = true
    proof = false
    dir = open()
    const first = refresh()
    await new Promise((resolve) => setImmediate(resolve))
    if (mode === 'alias') expect(dir.get(id)).toBeNull()
    release()
    const result = await first
    if (children) {
      expect(call.mock.calls.some(([m, p]) => m === 'thread/read' && p.threadId === 'child')).toBe(
        mode === 'listed-parent',
      )
      expect(!!dir.get('child')).toBe(mode === 'listed-parent')
    } else if (mode === 'cutoff') {
      expect(result.sessions.at(-1)?.id).toBe(id)
      expect(result.sessions[0]?.id).toBe('item-0')
    } else {
      expect(dir.matches(id)).toEqual([])
      proof = true
      await refresh()
      expect(dir.get(id)?.handoff).toEqual(nativeEdge)
    }
  } finally {
    release()
    dir.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

it.each(['queue', 'pause', 'forget', 'epoch', 'listed', 'removed'])(
  'isolates in-flight unlisted reads from directory updates (%s)',
  async (mode) => {
    const { machineId, workspacePath: path, id } = native
    const generation = new AbortController()
    let release!: () => void
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    let listed = false,
      lists = 0
    const reads: (AbortSignal | undefined)[] = []
    const client = {
      call: async (method: string, p: { threadId: string }, options?: { signal?: AbortSignal }) => {
        if (method === 'thread/list') {
          lists++
          return { data: listed ? [{ id, cwd: path, preview: 'listed' }] : [] }
        }
        if (method === 'thread/read') {
          reads.push(options?.signal)
          await wait
          return { thread: { id: p.threadId, cwd: path, archived: true } }
        }
        throw Error(method)
      },
    }
    const dir = new CodexHostThreadDirectory({
      client: () => client as unknown as CodexHostClient,
      // The stream can restart before the handoff capability check finishes.
      handoffSignal: (_, purpose) => (purpose === 'recheck' ? generation.signal : undefined),
      changed: () => {},
      reachable: () => true,
      describeError: () => '',
    })
    const refresh = (handoff = false) => dir.refresh(machineId, path, handoff)
    try {
      await refresh()
      dir.attach(native, nativeEdge)
      if (mode === 'queue')
        for (let i = 1; i < 9; i++) dir.attach({ ...native, id: 'other-' + i }, nativeEdge)
      const background = refresh()
      await new Promise((resolve) => setImmediate(resolve))
      expect(reads).toHaveLength(mode === 'queue' ? 4 : 1)
      const others: Promise<unknown>[] = []
      if (mode === 'queue' || mode === 'listed') {
        listed = mode === 'listed'
        let returned = false
        others.push(
          refresh(),
          refresh(true).then(() => {
            returned = true
          }),
        )
        await new Promise((resolve) => setImmediate(resolve))
        expect(returned).toBe(true)
        expect(lists).toBe(4)
        expect(reads).toHaveLength(mode === 'queue' ? 4 : 1)
      } else if (mode === 'removed') dir.forget(sessionKey(native))
      else {
        if (mode === 'pause') dir.pause(machineId)
        if (mode === 'epoch') generation.abort()
        if (mode === 'forget') dir.forgetMachine(machineId)
        expect(reads[0]?.aborted).toBe(true)
      }
      release()
      await Promise.all([background, ...others])
      if (mode === 'queue') expect(reads).toHaveLength(9)
      if (['queue', 'removed', 'forget'].includes(mode)) expect(dir.get(id)).toBeNull()
      else expect(dir.get(id)?.handoff).toEqual(nativeEdge)
    } finally {
      release()
      dir.dispose()
    }
  },
)
