import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  parseCodexHostSessionChangedEvent,
  type CodexHostSessionChangedEvent,
} from '../../shared/codexhost-session'
import { withMessageParts } from '../../shared/message-parts'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import { CodexHostError, CodexHostClient } from './codexhost-client'
import type { CodexHostConnection } from './codexhost-connection-store'
import { CodexHostSessionService } from './codexhost-session-service'
import { CodexHostSessionStore } from './codexhost-session-store'
import { projectSession, sessionKey } from './codexhost-session-key'
import {
  CodexHostThreadDirectory,
  isUserThread,
  managedWorktree,
} from './codexhost-thread-directory'

/** ADR 0058, against a Host that answers like CodexHost 0.41.0 was measured to. */

const MACHINES = ['0b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a11', '1b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a22']
const MACHINE = MACHINES[0]!
const workspace = (path = '/w/proj', endpointId = MACHINE): RemoteWorkspaceRef => ({
  kind: 'remote',
  transport: 'codexhost',
  endpointId,
  workspaceId: path,
  path,
})
const ref = workspace()
type Thread = Record<string, unknown> & { id: string; updatedAt: number }
const NOW_SEC = 1_800_000_000

const thread = (id: string, updatedAt: number, extra: Record<string, unknown> = {}): Thread => ({
  id,
  cwd: '/w/proj',
  preview: `first words of ${id}`,
  name: null,
  originator: 'Codex Desktop',
  source: 'vscode',
  threadSource: null,
  parentThreadId: null,
  ephemeral: false,
  modelProvider: 'openai',
  status: { type: 'notLoaded' },
  createdAt: updatedAt,
  updatedAt: NOW_SEC - 100_000 + updatedAt,
  ...extra,
})

class FakeHost {
  threads: Thread[] = []
  turns: Record<string, Record<string, unknown>[]> = {}
  filters = true
  harnesses = new Map<string, string>()
  /** Threads another program on that computer has open for writing. */
  held = new Set<string>()
  snapshotExtra: Record<string, unknown> = {
    configuration: { effectivePermissionModeId: ':read-only' },
  }
  /** Answer of `codexhost/thread/tree/read`; a Host without the method answers `incompatible`. */
  tree: { parents: Record<string, string>; handoffs?: Record<string, unknown> } | null = null
  failure: Error | null = null
  events: ReadableStreamDefaultController<Uint8Array> | null = null

  call = vi.fn(async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    if (this.failure) throw this.failure
    if (method === 'codexhost/harness/plugins/list') return { plugins: [] }
    if (method === 'thread/list') {
      const at = params['cursor'] ? Number(String(params['cursor']).split(':')[1]) : 0
      if (Number.isNaN(at))
        throw new CodexHostError('remote-error', 'CodexHost：thread/list cursor does not match')
      const limit = params['limit'] as number
      const rows = this.threads
        .filter(
          (item) =>
            !this.filters ||
            item['cwd'] === params['cwd'] ||
            (item['cwd'] === '/real/proj' && params['cwd'] === '/w/proj'),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
      return {
        data: rows.slice(at, at + limit),
        nextCursor: rows.length > at + limit ? `c:${at + limit}` : null,
      }
    }
    if (method === 'codexhost/thread/ownership/list')
      return {
        threads: (params['threadIds'] as string[]).map((threadId) => ({
          threadId,
          owner: 'external',
          harnessId: this.harnesses.get(threadId) ?? 'claude-code',
        })),
      }
    if (method === 'codexhost/thread/tree/read') {
      if (this.tree) return this.tree
      throw new CodexHostError('incompatible', method)
    }
    const found = this.threads.find((item) => item.id === params['threadId'])
    if (!found) throw new CodexHostError('remote-error', 'CodexHost：thread not loaded: x')
    if (method === 'thread/read') return { thread: found }
    if (method === 'thread/turns/list')
      return { data: (this.turns[found.id] ?? []).slice(0, params['limit'] as number) }
    throw new CodexHostError('incompatible', method)
  })
  snapshot = vi.fn(async (id: string) => ({
    cursor: { epoch: 'e1', sequence: 1 },
    thread: {
      ...this.threads.find((item) => item.id === id),
      ...(this.held.has(id)
        ? { nativeSendError: `thread ${id} already has an active writer` }
        : {}),
    },
    turnsPage: { data: this.turns[id] ?? [] },
    ...this.snapshotExtra,
  }))
  chat = vi.fn(async (_method: string, _params: Record<string, unknown>) => ({
    turn: { id: 'new' },
  }))
  respond = vi.fn()
  openEvents = vi.fn(
    async () =>
      new ReadableStream<Uint8Array>({
        start: (controller) => {
          this.events = controller
          this.send({ type: 'hello', cursor: { epoch: 'e1', sequence: 1 } })
        },
      }),
  )
  send(event: unknown): void {
    this.events!.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'))
  }
}

describe('CodexHost remote Threads', () => {
  let directory: string
  let store: CodexHostSessionStore
  let hosts: Map<string, FakeHost>
  let host: FakeHost
  let events: CodexHostSessionChangedEvent[]
  let service: CodexHostSessionService

  const connection = (id: string): CodexHostConnection => ({
    id,
    name: 'Mac',
    origin: 'http://127.0.0.1:4410',
    token: 'secret-token',
    addedAt: 1,
  })
  const start = (fetchImpl?: typeof fetch): CodexHostSessionService =>
    new CodexHostSessionService({
      random: () => 0.5,
      connections: {
        list: () => [],
        get: (id) => (hosts.has(id) ? connection(id) : null),
      },
      store,
      userDataPath: directory,
      emit: (event) => events.push(event),
      createClient: (connection, onHostFailure) =>
        fetchImpl
          ? new CodexHostClient({ ...connection, fetchImpl, onHostFailure })
          : (hosts.get(connection.id) as unknown as CodexHostClient),
    })
  const ids = async (target = ref) =>
    (await service.listWorkspace(target)).sessions.map((session) => session.id)

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW_SEC * 1000 })
    directory = mkdtempSync(join(tmpdir(), 'codexhost-threads-'))
    store = new CodexHostSessionStore(directory)
    hosts = new Map(MACHINES.map((id) => [id, new FakeHost()]))
    host = hosts.get(MACHINE)!
    events = []
    service = start()
    service.setChatEnabled(MACHINE, true)
  })
  afterEach(() => {
    service.dispose()
    vi.useRealTimers()
    rmSync(directory, { recursive: true, force: true })
  })

  it('lists every client’s user Threads, newest first, with their title and origin', async () => {
    host.threads = [
      thread('desk', 1),
      thread('web', 3, { originator: 'codexhost_web', name: 'Named' }),
      thread('ext', 2, { modelProvider: 'codexhost', originator: undefined }),
    ]
    const list = await service.listWorkspace(ref)
    expect(list.sessions).toMatchObject([
      { id: 'web', title: 'Named', origin: 'codexhost', harness: 'codex' },
      { id: 'ext', origin: 'codexhost', harness: 'claude-code', harnessName: 'Claude Code' },
      { id: 'desk', title: 'first words of desk', origin: 'codex-desktop' },
    ])
    expect(list).toMatchObject({ hasMore: false, cached: false })
    expect(host.snapshot).not.toHaveBeenCalled()
  })

  it.each([
    'older',
    'external',
    'source-owner',
    'wrong-owner',
    'wrong-cwd',
    'hidden',
    'archived',
    'unloaded',
    'page-race',
    'disconnect',
  ])('rechecks the selected Claude handoff without consuming the next page (%s)', async (mode) => {
    const scoped = (id: string) => sessionKey({ machineId: MACHINE, workspacePath: ref.path, id })
    const source = thread('old', mode === 'source-owner' ? 99 : 1, {
      modelProvider: 'codexhost',
      ...(mode === 'archived' && { archived: true }),
      ...(mode === 'wrong-cwd' && { cwd: '/other' }),
    })
    host.harnesses.set('old', mode === 'wrong-owner' ? 'claude-code' : 'antigravity')
    host.tree = { parents: {}, handoffs: { current: { sourceThreadId: 'old' } } }
    host.threads = [
      thread('current', 100, { modelProvider: 'codexhost' }),
      ...Array.from({ length: 50 }, (_, i) => thread('t' + i, i + 2)),
      source,
    ]
    if (mode === 'hidden') store.annotate(scoped('old'), { hidden: true })
    const original = host.call.getMockImplementation()!
    let ready = mode === 'older'
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    Object.assign(host, { supportsKnownTurns: true })
    host.call.mockImplementation(async (method, params) => {
      if (method === 'codexhost/thread/ownership/list' && mode === 'external' && !ready)
        return { threads: [] }
      if (method === 'codexhost/thread/ownership/list' && mode === 'source-owner' && !ready)
        return { threads: [{ threadId: 'current', harnessId: 'claude-code' }] }
      if (method === 'codexhost/thread/inspect' && params.threadId === 'current') {
        if (!ready) throw new CodexHostError('timeout', 'inspect')
        return {
          harnessId: 'claude-code',
          handoff: {
            sourceThreadId: 'old',
            sourceHarnessId: 'antigravity',
            targetHarnessId: 'claude-code',
            totalTurns: 2,
            boundaryTurnNumber: 2,
            includedTurnNumbers: [2],
            omittedTurns: 1,
            createdAtMs: 1,
          },
        }
      }
      if (method === 'thread/read' && mode === 'unloaded')
        throw new CodexHostError('remote-error', 'thread not loaded')
      if (method === 'thread/read' && (mode === 'page-race' || mode === 'disconnect')) {
        await pending
        return { thread: { ...source, name: 'stale' } }
      }
      return original(method, params)
    })
    service.watch([MACHINE], [ref])
    await service.listWorkspace(ref)
    await vi.advanceTimersByTimeAsync(0)
    expect((await service.listWorkspace(ref)).sessions[0]?.handoffUnavailable).toBe(true)
    if (mode === 'older')
      expect(service['directory'].get('current')?.handoff?.sourceId).toBe(scoped('old'))
    ready = true
    const checking = service.checkHandoff(ref, scoped('current'))
    await vi.advanceTimersByTimeAsync(0)
    if (mode === 'page-race' || mode === 'disconnect') {
      expect(host.call).toHaveBeenCalledWith(
        'thread/read',
        { threadId: 'old', includeTurns: false },
        expect.anything(),
      )
      if (mode === 'page-race') await service.listWorkspace(ref, { more: true })
      else service['directory'].pause(MACHINE)
    }
    release()
    await checking
    const list = await service.listWorkspace(ref)
    expect(list.hasMore).toBe(mode !== 'page-race')
    expect(host.snapshot).not.toHaveBeenCalled()
    expect(host.chat).not.toHaveBeenCalled()
    if (mode === 'page-race' || mode === 'source-owner') {
      expect(list.sessions[0]?.handoff?.sourceId).toBe(scoped('old'))
      expect(list.sessions.find((s) => s.id === 'old')?.title).toBe('first words of old')
    } else if (mode === 'older' || mode === 'external') {
      expect(list.sessions[0]?.handoff?.sourceId).toBe(scoped('old'))
      expect(list.sessions[0]?.handoffUnavailable).toBeUndefined()
      expect(list.sessions).toHaveLength(51)
      expect(list.sessions.at(-1)?.id).toBe('old')
      expect((await service.listWorkspace(ref, { more: true })).sessions).toHaveLength(52)
    } else {
      expect(list.sessions[0]?.handoffUnavailable).toBe(true)
      expect(list.sessions[0]?.handoffSourceDeleted).toBeUndefined()
      expect(list.sessions.map((s) => s.id)).not.toContain('old')
      if (mode === 'hidden')
        expect(host.call.mock.calls.some(([m]) => m === 'thread/read')).toBe(false)
    }
  })

  describe('handoff titles', () => {
    const blank = (id: string, time: number) =>
      thread(id, time, { modelProvider: 'codexhost', preview: '' })
    const title = async () =>
      (await service.listWorkspace(ref)).sessions.find((s) => s.id === 'target')!.title
    async function attachChain() {
      const { sessions } = await service.listWorkspace(ref)
      for (let i = 0; i < sessions.length - 1; i++) {
        const source = sessions[i + 1]
        expect(
          service['directory'].attach(sessions[i], {
            sourceId: sessionKey(source),
            sourceHarness: source.harness,
            boundary: 1,
            included: 1,
            omitted: 0,
            createdAt: sessions[i].createdAt,
          }),
        ).toBe(true)
      }
    }

    it('follows the nearest usable title until the Host names the target, even after a note', async () => {
      host.harnesses.set('middle', 'antigravity')
      const middle = blank('middle', 2)
      const target = blank('target', 3)
      host.threads = [thread('source', 1, { name: '原段' }), middle, target]
      await attachChain()
      expect(await title()).toBe('原段')
      service.updateSession({ sessionId: 'target', annotation: '只改标注' })
      middle.name = '最近一段'
      await service['directory'].refresh(MACHINE, ref.path)
      expect(await title()).toBe('最近一段')
      target.name = '目标标题'
      await service['directory'].refresh(MACHINE, ref.path)
      expect(await title()).toBe('目标标题')
      expect(
        readFileSync(join(directory, 'codexhost', 'session-notes.json'), 'utf8'),
      ).not.toContain('"title"')
    })

    it('keeps manual names ahead of automatic titles, nearest segment first', async () => {
      const target = blank('target', 2)
      host.threads = [thread('source', 1), target]
      await attachChain()
      service.updateSession({ sessionId: 'source', title: '来源改名' })
      expect(await title()).toBe('来源改名')
      target.name = '主机标题'
      await service['directory'].refresh(MACHINE, ref.path)
      expect(await title()).toBe('来源改名')
      service.updateSession({ sessionId: 'target', title: '目标改名' })
      expect(await title()).toBe('目标改名')
    })

    it('uses a local first line for a blank source and prefers the target’s own first line', async () => {
      host.harnesses.set('source', 'antigravity')
      host.threads = [blank('source', 1), blank('target', 2)]
      await attachChain()
      expect(await title()).toBe('未命名会话')
      const { sessions } = await service.listWorkspace(ref)
      const [target, source] = sessions
      store.upsert({ ...source, title: '来源首句' })
      expect(await title()).toBe('来源首句')
      store.upsert({ ...target, title: '目标首句' })
      expect(await title()).toBe('目标首句')
    })
  })

  it('uses the file name for attachment-only thread previews, even when truncated', async () => {
    const preview = withMessageParts({
      body: '',
      refs: [],
      files: [{ id: 2, text: '日志\n'.repeat(40) }],
    })
    host.threads = [
      thread('full', 3, { preview }),
      thread('short', 2, { preview: preview.slice(0, 40) }),
      thread('named', 1, { preview, name: '我的标题' }),
    ]
    expect((await service.listWorkspace(ref)).sessions).toMatchObject([
      { id: 'full', title: '粘贴文本-2.txt' },
      { id: 'short', title: '粘贴文本-2.txt' },
      { id: 'named', title: '我的标题' },
    ])
  })

  it('leaves out scope Threads, sub-agents and Studio’s own background work', async () => {
    host.threads = [
      thread('ok', 1),
      thread('scope', 9, { preview: '' }),
      thread('child', 8, { parentThreadId: 'ok' }),
      thread('role', 7, { agentNickname: 'Ada' }),
      thread('source', 6, { source: { subAgent: 'review' } }),
      thread('kind', 5, { threadSource: 'subagent' }),
      thread('temp', 4, { ephemeral: true }),
      thread('bot', 3, { originator: 'cclink_studio', preview: '你是本事务的负责人。' }),
      thread('quote', 2, { preview: '你是本事务的负责人，这句话怎么改？' }),
    ]
    expect(await ids()).toEqual(['quote', 'ok'])
  })

  it('loads older pages, keeps them, and starts over when the Host rejects the position', async () => {
    host.threads = Array.from({ length: 120 }, (_, i) => thread(`t${i}`, i))
    expect(await ids()).toHaveLength(50)
    const second = await service.listWorkspace(ref, { more: true })
    expect(second.sessions).toHaveLength(100)
    expect(second.hasMore).toBe(true)
    expect(await ids()).toHaveLength(100)
    const last = await service.listWorkspace(ref, { more: true })
    expect(last.sessions).toHaveLength(120)
    expect(new Set(last.sessions.map((item) => item.id)).size).toBe(120)
    expect(last.hasMore).toBe(false)

    service.dispose()
    service = start()
    await service.listWorkspace(ref)
    await vi.waitFor(async () => expect((await service.listWorkspace(ref)).cached).toBe(false))
    host.call.mockImplementationOnce(async () => {
      throw new CodexHostError('remote-error', 'thread/list cursor does not match the query')
    })
    expect((await service.listWorkspace(ref, { more: true })).sessions).toHaveLength(50)
  })

  describe('pinned sessions beyond the first page', () => {
    const scoped = (id: string) => sessionKey({ machineId: MACHINE, workspacePath: '/w/proj', id })
    const pinned = [scoped('t5')]
    const list = async (pins = pinned) =>
      (await service.listWorkspace(ref, { pinned: pins })).sessions.map((session) => session.id)
    const pages = () => host.call.mock.calls.filter(([, params]) => params['cursor']).length

    beforeEach(() => {
      host.threads = Array.from({ length: 120 }, (_, i) => thread(`t${i}`, i))
    })

    it('stay listed after a restart, without a moment in which they are gone', async () => {
      await list()
      expect(await list()).toContain('t5')
      expect(await list()).toHaveLength(51)

      service.dispose()
      service = start()
      const seen: boolean[] = [(await list()).includes('t5')]
      await vi.waitFor(async () => {
        const answer = await service.listWorkspace(ref, { pinned })
        seen.push(answer.sessions.some((session) => session.id === 't5'))
        expect(answer.cached).toBe(false)
      })
      await vi.advanceTimersByTimeAsync(0)
      seen.push((await list()).includes('t5'))
      expect(seen).not.toContain(false)
      // Older sessions still load from where the first page ended.
      const more = await service.listWorkspace(ref, { more: true, pinned })
      expect(more.sessions).toHaveLength(101)
      expect(service.linkDiagnostics(MACHINE).sessions).toEqual({
        rows: 101,
        more: 1,
        pinned: 1,
        pinnedMissing: 0,
        restarts: 1,
      })
    })

    it('appear when the pins arrive after the first read, and tell the list', async () => {
      expect(await list([])).not.toContain('t5')
      events.length = 0
      await list()
      await vi.waitFor(async () => expect(await list()).toContain('t5'))
      expect(events.length).toBeGreaterThan(0)
    })

    it('go away when the Host no longer has them, and are searched for only once', async () => {
      await list()
      host.threads = host.threads.filter((item) => item.id !== 't5')
      service.dispose()
      service = start()
      await list()
      await vi.waitFor(async () => expect(await list()).not.toContain('t5'))
      const before = pages()
      service.watch([MACHINE], [ref])
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await list()).not.toContain('t5')
      expect(pages()).toBe(before)
    })

    it('are tried again after a failed search', async () => {
      await list([])
      const answer = host.call.getMockImplementation()!
      host.call.mockImplementation(async (method, params) => {
        if (params['cursor']) throw new CodexHostError('unreachable', 'offline')
        return answer(method, params)
      })
      await list()
      await vi.advanceTimersByTimeAsync(0)
      expect(await list()).not.toContain('t5')
      host.call.mockImplementation(answer)
      await vi.waitFor(async () => expect(await list()).toContain('t5'))
    })

    it('bring along the segment a pinned conversation went on in', async () => {
      host.tree = { parents: {}, handoffs: { t9: { sourceThreadId: 't5', createdAtMs: 1 } } }
      await list()
      expect(await list()).toEqual(expect.arrayContaining(['t5', 't9']))
    })
  })

  it('keeps machines and projects apart, aliases together, and refuses foreign Threads', async () => {
    host.threads = [
      thread('here', 1),
      thread('alias', 2, { cwd: '/real/proj' }),
      thread('sibling', 3, { cwd: '/w/proj-2' }),
      thread('nested', 4, { cwd: '/w/proj/sub' }),
    ]
    hosts.get(MACHINES[1]!)!.threads = [thread('other-mac', 5)]
    expect(await ids()).toEqual(['alias', 'here'])
    expect(await ids(workspace('/w/proj', MACHINES[1]))).toEqual(['other-mac'])
    await expect(service.readSession('sibling')).rejects.toThrow('找不到这个会话')
    await expect(service.sendMessage({ sessionId: 'sibling', text: 'x' })).rejects.toThrow()
    expect((await service.readSession('alias')).session.id).toBe('alias')
    // Moved to another folder after it was listed.
    host.threads.find((item) => item.id === 'here')!['cwd'] = '/secret'
    await expect(service.readSession('here')).rejects.toThrow('不属于当前项目')
    await expect(service.sendMessage({ sessionId: 'here', text: 'x' })).rejects.toThrow(
      '不属于当前项目',
    )
    expect(host.chat).not.toHaveBeenCalled()
  })

  it('accepts only the exact folder from a Host that ignores the filter', async () => {
    host.filters = false
    host.threads = [thread('here', 1, { cwd: '/w/proj/' }), thread('x', 2, { cwd: '/else' })]
    expect(await ids()).toEqual(['here'])
  })

  it('reads an unloaded Thread without taking it from the client that wrote it', async () => {
    host.threads = [thread('desk', 1)]
    host.turns['desk'] = [
      {
        id: 't1',
        status: 'completed',
        startedAt: 1,
        completedAt: 2,
        items: [{ id: 'a', type: 'agentMessage', text: 'from Desktop' }],
      },
    ]
    await service.listWorkspace(ref)
    const view = await service.readSession('desk')
    expect(view.turns).toMatchObject([{ state: 'completed', items: [{ text: 'from Desktop' }] }])
    expect(host.snapshot).not.toHaveBeenCalled()
    host.threads[0]!['status'] = { type: 'idle' }
    await service.readSession('desk')
    expect(host.snapshot).toHaveBeenCalledTimes(1)
  })

  it('continues the same Thread', async () => {
    host.threads = [thread('desk', 1)]
    await service.listWorkspace(ref)
    await service.sendMessage({ sessionId: 'desk', text: 'go on' })
    expect(host.chat).toHaveBeenCalledTimes(1)
    expect(host.chat).toHaveBeenCalledWith(
      'turn/start',
      expect.objectContaining({
        threadId: 'desk',
        input: [
          {
            type: 'text',
            text: expect.stringMatching(/^go on\n[\s\S]*\.cache\/agent-artifacts\//),
          },
        ],
      }),
    )
  })

  it('does not send into a Thread that is held, running, or allowed to act without asking', async () => {
    host.threads = [thread('desk', 1)]
    await service.listWorkspace(ref)
    const send = (allowUnattended?: boolean) =>
      service.sendMessage({ sessionId: 'desk', text: 'x', allowUnattended })
    host.held.add('desk')
    await expect(send()).rejects.toMatchObject({ code: 'BUSY_ELSEWHERE' })
    host.held.clear()
    host.snapshotExtra = { activeTurnId: 't1' }
    await expect(send(true)).rejects.toMatchObject({ code: 'BUSY' })
    // The lock can also be lost between the check and the send.
    host.snapshotExtra = { configuration: { effectivePermissionModeId: ':workspace' } }
    host.chat.mockRejectedValueOnce(
      new CodexHostError('remote-error', 'thread desk already has an active writer'),
    )
    await expect(send()).rejects.toMatchObject({ code: 'BUSY_ELSEWHERE' })
    host.chat.mockClear()

    service.dispose()
    service = start()
    await service.listWorkspace(ref)
    for (const extra of [
      { configuration: { effectivePermissionModeId: ':danger-full-access' } },
      { configuration: { effectivePermissionModeId: ':codexhost-approve-for-me' } },
      {},
    ]) {
      host.snapshotExtra = extra
      await expect(send()).rejects.toMatchObject({ code: 'UNATTENDED' })
    }
    expect(host.chat).not.toHaveBeenCalled()
    await send(true)
    await send()
    expect(host.chat).toHaveBeenCalledTimes(2)
  })

  it('follows a turn run by another program until it ends', async () => {
    host.threads = [thread('desk', 99_990)]
    host.turns['desk'] = [
      { id: 't1', status: 'interrupted', startedAt: 1, completedAt: null, items: [] },
    ]
    service.watch([MACHINE], [ref])
    await service.listWorkspace(ref)
    await vi.advanceTimersByTimeAsync(10)
    expect((await service.readSession('desk')).turns[0]?.state).toBe('running-elsewhere')
    await expect(
      service.interrupt({ sessionId: 'desk', ref, turnId: 'turn', epoch: 'e1' }),
    ).rejects.toMatchObject({ code: 'BUSY_ELSEWHERE' })
    events.length = 0
    await vi.advanceTimersByTimeAsync(5_100)
    expect(events).toContainEqual(expect.objectContaining({ sessionIds: ['desk'] }))
    host.turns['desk'] = [
      { id: 't1', status: 'completed', startedAt: 1, completedAt: 2, items: [] },
    ]
    expect((await service.readSession('desk')).turns[0]?.state).toBe('completed')
    events.length = 0
    await vi.advanceTimersByTimeAsync(10_000)
    expect(events).toEqual([])
  })

  it('does not call an old unfinished turn running', async () => {
    host.threads = [thread('desk', 1)]
    host.turns['desk'] = [
      { id: 't1', status: 'interrupted', startedAt: 1, completedAt: null, items: [] },
    ]
    await service.listWorkspace(ref)
    expect((await service.readSession('desk')).turns[0]?.state).toBe('interrupted')
  })

  it('finds new, changed and archived Threads by polling, and stops when the project closes', async () => {
    host.threads = [thread('a', 1), thread('b', 2)]
    service.watch([MACHINE], [ref])
    expect(await ids()).toEqual(['b', 'a'])
    await vi.advanceTimersByTimeAsync(10)
    events.length = 0
    host.threads.push(thread('new', 5))
    await vi.advanceTimersByTimeAsync(5_100)
    expect(events).toEqual([expect.objectContaining({ sessionIds: ['new'] })])
    expect(await ids()).toEqual(['new', 'b', 'a'])
    host.threads = host.threads.filter((item) => item.id !== 'b')
    host.threads.find((item) => item.id === 'a')!.updatedAt = NOW_SEC
    await vi.advanceTimersByTimeAsync(5_100)
    expect(await ids()).toEqual(['a', 'new'])
    service.watch([MACHINE], [])
    host.call.mockClear()
    // The machine is still watched. Keep its stream alive while no project needs polling.
    await vi.advanceTimersByTimeAsync(60_000)
    host.events!.enqueue(new TextEncoder().encode('\n'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(host.call).not.toHaveBeenCalled()
  })

  it('checks a live stream once after concurrent timeouts and never replays the send', async () => {
    let reachable = true
    const methods: string[] = []
    const fetchImpl: typeof fetch = async (url, init) => {
      if (String(url).includes('/events')) return new Response(await host.openEvents())
      const method = JSON.parse(String(init?.body ?? '{}')).method ?? 'manifest'
      methods.push(method)
      if (method === 'codexhost/harness/plugins/list' && reachable)
        return Response.json({ result: { plugins: [] } })
      return new Promise((_, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    }
    service.dispose()
    service = start(fetchImpl)
    service.watch([MACHINE])
    await vi.advanceTimersByTimeAsync(0)
    const client = service.createClient(connection(MACHINE))
    const transient = expect(client.snapshot('desk')).rejects.toMatchObject({ code: 'timeout' })
    await vi.advanceTimersByTimeAsync(15_000)
    await transient
    expect(service.linkDiagnostics(MACHINE).state).toBe('online')
    expect(host.openEvents).toHaveBeenCalledTimes(1)

    methods.length = 0
    reachable = false
    const send = expect(client.chat('turn/start', {})).rejects.toMatchObject({ code: 'timeout' })
    const home = expect(client.manifestDetails()).rejects.toMatchObject({ code: 'timeout' })
    await vi.advanceTimersByTimeAsync(15_000)
    await Promise.all([send, home])
    expect(parseCodexHostSessionChangedEvent(events.at(-1))?.link).toBe('checking')
    host.send({ type: 'hello', cursor: { epoch: 'e1', sequence: 2 } })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(service.linkDiagnostics(MACHINE).state).toBe('reconnecting')
    expect(methods).toEqual(['turn/start', 'manifest', 'codexhost/harness/plugins/list'])
    reachable = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(events.at(-1)).toMatchObject({ link: 'online', refreshFiles: true })
    expect(methods.filter((method) => method === 'turn/start')).toHaveLength(1)
  })

  it('recognizes a disconnected RPC inside HTTP 200 and stops repeated manual retries', async () => {
    service.dispose()
    service = start(async (url) => {
      if (String(url).includes('/events')) return new Response(await host.openEvents())
      if (String(url).includes('/snapshot'))
        return Response.json({ error: { code: -32090, message: 'CH is disconnected' } })
      return Response.json({ result: { plugins: [] } })
    })
    service.watch([MACHINE])
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 2; i++) {
      await expect(
        service.createClient(connection(MACHINE)).snapshot('desk'),
      ).rejects.toMatchObject({ code: 'not-ready' })
      await vi.advanceTimersByTimeAsync(0)
      expect(service.linkDiagnostics(MACHINE).state).toBe('reconnecting')
      service.retryConnection(MACHINE)
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(host.openEvents).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2000)
    expect(host.openEvents).toHaveBeenCalledTimes(3)
  })
  it('honors Retry-After when the check after a network failure is rate-limited', async () => {
    let limited = false
    service.dispose()
    service = start(async (url) => {
      if (String(url).includes('/events')) return new Response(await host.openEvents())
      if (String(url).includes('/manifest')) throw new TypeError('unreachable')
      if (limited) return new Response(null, { status: 429, headers: { 'Retry-After': '25' } })
      return Response.json({ result: { plugins: [] } })
    })
    service.watch([MACHINE])
    await vi.advanceTimersByTimeAsync(0)
    limited = true
    const client = service.createClient(connection(MACHINE))
    await expect(client.manifestDetails()).rejects.toMatchObject({ code: 'unreachable' })
    await vi.advanceTimersByTimeAsync(0)
    expect(events.at(-1)).toMatchObject({
      link: 'reconnecting',
      rateLimited: true,
      retryAt: Date.now() + 25_000,
    })
    await vi.advanceTimersByTimeAsync(24_999)
    expect(host.openEvents).toHaveBeenCalledTimes(1)
    limited = false
    await vi.advanceTimersByTimeAsync(1)
    expect(service.linkDiagnostics(MACHINE).state).toBe('online')
  })

  it('rejects replayed hello while RPC is disconnected, then restores lists and files once', async () => {
    let disconnected = false
    let opens = 0
    const methods: string[] = []
    const fetchImpl: typeof fetch = async (url, init) => {
      if (String(url).includes('/events')) {
        opens++
        return new Response(await host.openEvents())
      }
      const { method } = JSON.parse(String(init?.body))
      methods.push(method)
      if (disconnected)
        return Response.json(
          { error: { message: 'CH is disconnected; reconnect before submitting an operation' } },
          { status: 400 },
        )
      return Response.json({ result: method === 'thread/list' ? { data: [] } : { plugins: [] } })
    }
    service.dispose()
    service = start(fetchImpl)
    service.watch([MACHINE], [ref])
    await service.listWorkspace(ref)
    await vi.advanceTimersByTimeAsync(50)
    expect(service.linkDiagnostics(MACHINE).state).toBe('online')
    // No conversation selected: the directory poll alone has to invalidate the live stream.
    disconnected = true
    events.length = 0
    await vi.advanceTimersByTimeAsync(20_100)
    expect(service.linkDiagnostics(MACHINE).state).toBe('offline')
    expect(events.some((e) => e.link === 'online' || e.refreshFiles)).toBe(false)
    expect(opens).toBe(5) // Initial stream and retries after 1, 2, 4 and 8 seconds.
    const previous = methods.length
    await ids()
    expect(methods).toHaveLength(previous)
    disconnected = false
    await vi.advanceTimersByTimeAsync(16_100)
    expect(events.filter((e) => e.refreshFiles)).toEqual([
      expect.objectContaining({ link: 'online', sessionIds: 'all' }),
    ])
    expect(methods.slice(previous)).toEqual([
      'codexhost/harness/plugins/list',
      'codexhost/thread/tree/read',
      'thread/list',
    ])
    expect((await service.listWorkspace(ref)).listError).toBeUndefined()
  })

  it('reads the list again soon after an event of a Thread it does not know', async () => {
    service.watch([MACHINE], [ref])
    await service.listWorkspace(ref)
    await vi.advanceTimersByTimeAsync(10)
    host.threads = [thread('phone', 5)]
    host.send({
      type: 'changed',
      method: 'turn/started',
      threadId: 'phone',
      cursor: { epoch: 'e1', sequence: 2 },
    })
    await vi.advanceTimersByTimeAsync(700)
    expect(await ids()).toEqual(['phone'])
  })

  it('shows the last list offline and confirms it when the computer is back', async () => {
    host.threads = [thread('desk', 1)]
    await service.listWorkspace(ref)
    const cache = join(directory, 'codexhost', 'remote-threads.json')
    expect(statSync(cache).mode & 0o777).toBe(0o600)
    expect(readFileSync(cache, 'utf8')).not.toContain('secret-token')
    service.dispose()
    service = start()
    host.failure = new CodexHostError('unreachable', 'down')
    expect(await service.listWorkspace(ref)).toMatchObject({
      cached: true,
      sessions: [{ id: 'desk' }],
    })
    await vi.advanceTimersByTimeAsync(10)
    expect((await service.listWorkspace(ref)).listError).toBeTruthy()
    host.failure = null
    host.threads.push(thread('later', 2))
    service.watch([MACHINE], [ref])
    await vi.advanceTimersByTimeAsync(10)
    const list = await service.listWorkspace(ref)
    expect(list).toMatchObject({ cached: false, sessions: [{ id: 'later' }, { id: 'desk' }] })
    expect(list.listError).toBeUndefined()
  })

  it('falls back to Studio’s own sessions on a Host without the list', async () => {
    const own = { id: 'own', machineId: MACHINE, workspacePath: '/w/proj', title: 'Own' }
    store.upsert({ ...own, harness: 'codex', createdAt: 1, updatedAt: 1 })
    host.failure = new CodexHostError('incompatible', 'no method')
    expect(await service.listWorkspace(ref)).toMatchObject({
      sessions: [{ id: 'own', origin: 'studio' }],
      listError: expect.stringContaining('版本过旧'),
    })
    // Once that computer answers, it decides: the Thread was deleted there.
    host.failure = null
    expect(await ids()).toEqual([])
  })

  it('keeps Studio’s title, note and hidden mark for any client’s Thread', async () => {
    host.threads = [thread('desk', 1), thread('gone', 2)]
    await service.listWorkspace(ref)
    service.updateSession({ sessionId: 'desk', title: 'Mine', annotation: 'note' })
    service.removeSession('gone')
    expect((await service.listWorkspace(ref)).sessions).toMatchObject([
      { id: 'desk', title: 'Mine', annotation: 'note' },
    ])
    service.forgetMachine(MACHINE)
    expect(readFileSync(join(directory, 'codexhost', 'session-notes.json'), 'utf8')).not.toContain(
      'desk',
    )
    expect(readFileSync(join(directory, 'codexhost', 'remote-threads.json'), 'utf8')).not.toContain(
      'desk',
    )
  })

  describe('delegated sessions', () => {
    const scoped = (id: string) => sessionKey({ machineId: MACHINE, workspacePath: '/w/proj', id })
    const tree = '/Users/me/.codexhost/worktrees/proj-0123456789ab/fix-login'
    const calls = (method: string) => host.call.mock.calls.filter(([name]) => name === method)
    const find = async (id: string) =>
      (await service.listWorkspace(ref)).sessions.find((session) => session.id === id)

    it('takes the parent from the Host’s records and hands out scoped keys only', async () => {
      host.threads = [thread('root', 1), thread('task', 2), thread('cli', 3), thread('self', 4)]
      host.tree = { parents: { task: 'root', cli: 'client:local-cli', self: 'self' } }
      const { sessions } = await service.listWorkspace(ref)
      const by = Object.fromEntries(sessions.map((row) => [row.id, row.delegation]))
      expect(by).toEqual({
        root: undefined,
        task: { parentId: scoped('root') },
        cli: { client: 'local-cli' },
        self: undefined,
      })
      const shown = JSON.stringify(projectSession(sessions.find((row) => row.id === 'task')!))
      expect(shown).not.toMatch(/"(?:root|task)"/)
    })

    it('lists as before on a Host without the tree, and does not keep asking it', async () => {
      host.threads = [thread('root', 1), thread('task', 2)]
      expect(await ids()).toEqual(['task', 'root'])
      service.watch([MACHINE], [ref])
      await vi.advanceTimersByTimeAsync(10_000)
      const before = calls('thread/list').length
      await vi.advanceTimersByTimeAsync(130_000)
      expect(await ids()).toEqual(['task', 'root'])
      expect(calls('thread/list').length).toBeGreaterThan(before + 2)
      // Asked again only after a reconnect, never by the poll.
      expect(calls('codexhost/thread/tree/read').length).toBeLessThanOrEqual(
        host.openEvents.mock.calls.length + 1,
      )
    })

    it('finds a task in a managed worktree through its parent, without showing its path', async () => {
      host.threads = [
        thread('root', 1),
        thread('task', 2, { cwd: tree }),
        thread('foreign', 3, { cwd: '/w/other' }),
        thread('stray', 4, { cwd: tree }),
      ]
      host.tree = { parents: { task: 'root', foreign: 'root', stray: 'unknown' } }
      expect(await ids()).toEqual(['task', 'root'])
      const task = await find('task')
      expect(task).toMatchObject({
        worktree: 'fix-login',
        delegation: { parentId: scoped('root') },
      })
      expect(JSON.stringify(task)).not.toContain('.codexhost')
      expect(
        readFileSync(join(directory, 'codexhost', 'remote-threads.json'), 'utf8'),
      ).not.toContain('"task"')
      // Reading it is allowed for that Thread alone.
      await expect(service.readSession('task')).resolves.toBeTruthy()
    })

    it('keeps every worktree task listed when there are more than one refresh reads', async () => {
      const tasks = Array.from({ length: 70 }, (_, i) => `task${i}`)
      const move = (id: string, updatedAt: number) => thread(id, updatedAt, { cwd: tree })
      host.threads = [thread('root', 1), ...tasks.map((id, i) => move(id, i + 2))]
      host.tree = { parents: Object.fromEntries(tasks.map((id) => [id, 'root'])) }
      const directory = new CodexHostThreadDirectory({
        client: () => host as unknown as CodexHostClient,
        reachable: () => true,
        changed: vi.fn(),
        describeError: () => 'err',
      })
      const refresh = async () =>
        new Map(
          (await directory.refresh(MACHINE, '/w/proj')).sessions.map((row) => [row.id, row.title]),
        )
      // Each refresh reads a limited number, new ones first, and drops none it did not get to.
      const sizes: number[] = []
      for (let i = 0; i < 5; i += 1) sizes.push((await refresh()).size)
      expect(sizes).toEqual([31, 61, 71, 71, 71])
      // The reads take turns, so a change to any of them still arrives.
      host.threads = host.threads.map((item) => ({ ...item, name: `new ${item.id}` }))
      for (let i = 0; i < 2; i += 1) await refresh()
      const titles = await refresh()
      expect(tasks.filter((id) => titles.get(id) !== `new ${id}`)).toEqual([])
      // An unloaded task is still there; one the Host no longer records is not.
      host.threads = host.threads.filter(({ id }) => id === 'root')
      for (let i = 0; i < 3; i += 1) expect((await refresh()).size).toBe(71)
      host.tree = { parents: {} }
      expect((await refresh()).size).toBe(1)
    })

    it('still hides helper Threads the Host happens to record', () => {
      const child = thread('child', 1, { parentThreadId: 'root' })
      expect(isUserThread(child)).toBe(false)
      expect(isUserThread(child, false, 'other')).toBe(false)
      expect(isUserThread(child, false, 'root')).toBe(true)
      for (const extra of [
        { ephemeral: true },
        { agentRole: 'reviewer' },
        { source: { subAgent: 'review' } },
        { threadSource: 'subagent' },
      ])
        expect(isUserThread({ ...child, ...extra }, false, 'root')).toBe(false)
    })

    it('accepts only worktrees CodexHost made for this repository', () => {
      expect(managedWorktree(tree, '/w/proj')).toBe('fix-login')
      expect(managedWorktree(tree, '/w/other')).toBeUndefined()
      expect(managedWorktree(tree + '/../../x', '/w/proj')).toBeUndefined()
      expect(managedWorktree('/w/worktrees/proj-0123456789ab/x', '/w/proj')).toBeUndefined()
    })

    it('does not re-emit spurious changes on every refresh for rows carrying an attached handoff', async () => {
      const changed = vi.fn()
      const call = vi.fn(async (method: string) => {
        if (method === 'thread/list') {
          return {
            data: [
              {
                id: 'th1',
                cwd: '/w/proj',
                preview: 'hello',
                createdAt: 100,
                updatedAt: 200,
                status: { type: 'idle' },
              },
            ],
            nextCursor: null,
          }
        }
        throw new CodexHostError('incompatible', 'no tree')
      })
      const dir = new CodexHostThreadDirectory({
        client: () => ({ call }) as unknown as CodexHostClient,
        reachable: () => true,
        changed,
        describeError: () => 'err',
      })
      const initial = await dir.list(MACHINE, '/w/proj')
      expect(initial.sessions).toHaveLength(1)
      const edge = {
        sourceId: scoped('prev'),
        sourceHarness: 'claude-code',
        boundary: 1,
        included: 1,
        omitted: 0,
        createdAt: 150,
      }
      expect(dir.attach(initial.sessions[0]!, edge)).toBe(true)
      changed.mockClear()

      const refreshed = await dir.refresh(MACHINE, '/w/proj')
      expect(refreshed.sessions[0]?.handoff).toEqual(edge)
      expect(changed).not.toHaveBeenCalled()
    })

    it('still attaches an inspected handoff edge when a streaming refresh replaced the row in flight', async () => {
      const changed = vi.fn()
      let updatedAt = 200
      let releaseInspect!: (value: unknown) => void
      const inspectPromise = new Promise((resolve) => {
        releaseInspect = resolve
      })
      const call = vi.fn(async (method: string) => {
        if (method === 'thread/list') {
          return {
            data: [
              {
                id: 'th1',
                cwd: '/w/proj',
                preview: 'hello',
                createdAt: 100,
                updatedAt,
                status: { type: 'running' },
              },
            ],
            nextCursor: null,
          }
        }
        if (method === 'codexhost/thread/inspect') return inspectPromise
        throw new CodexHostError('incompatible', 'no tree')
      })
      const ac = new AbortController()
      const dir = new CodexHostThreadDirectory({
        client: () => ({ call }) as unknown as CodexHostClient,
        reachable: () => true,
        handoffSignal: () => ac.signal,
        changed,
        describeError: () => 'err',
      })
      await dir.list(MACHINE, '/w/proj')
      dir.inspectOpen(MACHINE)
      // Streaming update replaces the Row object while inspectHandoff is still in flight.
      updatedAt = 205
      await dir.refresh(MACHINE, '/w/proj')

      dir.inspectOpen(MACHINE)
      await vi.advanceTimersByTimeAsync(0)
      expect(
        call.mock.calls.filter(([method]) => method === 'codexhost/thread/inspect'),
      ).toHaveLength(1)
      changed.mockClear()
      releaseInspect({
        harnessId: 'codex',
        handoff: {
          sourceThreadId: 'prev',
          sourceHarnessId: 'claude-code',
          targetHarnessId: 'codex',
          totalTurns: 1,
          boundaryTurnNumber: 1,
          includedTurnNumbers: [1],
          omittedTurns: 0,
          createdAtMs: 150,
        },
      })
      await vi.advanceTimersByTimeAsync(0)
      const after = await dir.list(MACHINE, '/w/proj')
      expect(after.sessions[0]?.handoff).toMatchObject({
        sourceId: scoped('prev'),
        sourceHarness: 'claude-code',
        boundary: 1,
      })
      expect(changed).toHaveBeenCalledTimes(1)
      expect(dir.attach(after.sessions[0]!, after.sessions[0]!.handoff!)).toBe(true)
      expect(changed).toHaveBeenCalledTimes(1)
    })

    it('does not treat a tree-named handoff as standalone before inspect and retries a missing edge', async () => {
      let named = false
      const controller = new AbortController()
      const inspect = vi.fn().mockResolvedValue({})
      const call = async (method: string) => {
        if (method === 'thread/list')
          return {
            data: [{ id: 'one', cwd: '/w/proj', preview: 'hello', updatedAt: 1 }],
            nextCursor: null,
          }
        if (method === 'codexhost/thread/tree/read')
          return { parents: {}, handoffs: named ? { one: {} } : {} }
        if (method === 'codexhost/thread/inspect') return inspect()
        throw new CodexHostError('incompatible', 'unexpected')
      }
      const dir = new CodexHostThreadDirectory({
        client: () => ({ call }) as unknown as CodexHostClient,
        reachable: () => true,
        handoffSignal: () => controller.signal,
        changed: vi.fn(),
        describeError: () => 'err',
      })
      await dir.list(MACHINE, '/w/proj')
      dir.inspectOpen(MACHINE)
      await vi.advanceTimersByTimeAsync(0)
      named = true
      expect((await dir.refresh(MACHINE, '/w/proj')).sessions[0]?.handoffUnavailable).toBe(true)
      dir.inspectOpen(MACHINE)
      await vi.advanceTimersByTimeAsync(0)
      dir.inspectOpen(MACHINE)
      await vi.advanceTimersByTimeAsync(0)
      expect(inspect).toHaveBeenCalledTimes(3)
      const row = dir.get('one')!
      dir.attach(row, {
        sourceId: scoped('prev'),
        sourceHarness: 'claude-code',
        boundary: 1,
        included: 1,
        omitted: 0,
        createdAt: 1,
      })
      expect(dir.get('one')?.handoffUnavailable).toBeUndefined()
      dir.dispose()
    })

    it.each(['reject', 'abort', 'close'])(
      'retries a replaced row after %s without re-inspecting negative results',
      async (mode) => {
        let controller = new AbortController()
        let updatedAt = 1
        let settle!: () => void
        const inspect = vi
          .fn()
          .mockImplementationOnce(
            () =>
              new Promise((resolve, reject) => {
                settle = () => (mode === 'reject' ? reject(new Error('offline')) : resolve({}))
              }),
          )
          .mockResolvedValue({})
        const call = async (method: string) => {
          if (method === 'thread/list')
            return {
              data: [{ id: 'one', cwd: '/w/proj', preview: 'hello', updatedAt }],
              nextCursor: null,
            }
          if (method === 'codexhost/thread/inspect') return inspect()
          throw new CodexHostError('incompatible', 'no tree')
        }
        const dir = new CodexHostThreadDirectory({
          client: () => ({ call }) as unknown as CodexHostClient,
          reachable: () => true,
          handoffSignal: () => controller.signal,
          changed: vi.fn(),
          describeError: () => 'err',
        })
        await dir.list(MACHINE, '/w/proj')
        dir.inspectOpen(MACHINE)
        updatedAt++
        await dir.refresh(MACHINE, '/w/proj')
        if (mode === 'abort') controller.abort()
        if (mode === 'close') dir.keepOpen([])
        settle()
        await vi.advanceTimersByTimeAsync(0)
        controller = new AbortController()
        await dir.list(MACHINE, '/w/proj')
        dir.inspectOpen(MACHINE)
        await vi.advanceTimersByTimeAsync(0)
        updatedAt++
        await dir.refresh(MACHINE, '/w/proj')
        dir.inspectOpen(MACHINE)
        await vi.advanceTimersByTimeAsync(0)
        expect(inspect).toHaveBeenCalledTimes(2)
        dir.dispose()
      },
    )
  })
})
