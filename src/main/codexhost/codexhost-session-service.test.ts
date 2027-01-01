import { CodexHostSessionNotifications } from './codexhost-session-notifications'
import { capabilityPrompt } from '../../shared/custom-capability/capability-prompt'
import { userRequest } from './codexhost-session-projection'
import { SnapshotTurns, knownTurns, restoreTurns } from './codexhost-snapshot-turns'
import { sessionKey, projectSession } from './codexhost-session-key'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { mkdir, realpath, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  parseCodexHostSessionChangedEvent,
  type CodexHostSessionChangedEvent,
} from '../../shared/codexhost-session'
import { withMessageParts } from '../../shared/message-parts'
import { workspaceRefKey, type RemoteWorkspaceRef } from '../../shared/workspace-ref'
import {
  CodexHostIdentityError,
  CodexHostError,
  CodexHostTooLargeError,
  type CodexHostClient,
} from './codexhost-client'
import type { CodexHostConnection } from './codexhost-connection-store'
import {
  CodexHostSessionService,
  harnessRoute,
  parseCodexHostModelCatalog,
} from './codexhost-session-service'
import { CodexHostSessionStore } from './codexhost-session-store'
import { CodexHostThreadDirectory } from './codexhost-thread-directory'
import { RelayFailure } from './relay-v2-transport'

const MACHINE = '0b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a11'
const connection: CodexHostConnection = {
  id: MACHINE,
  name: 'Mac',
  origin: 'http://127.0.0.1:4410',
  token: 'secret-token-never-returned-0000',
  addedAt: 1,
}
const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: MACHINE,
  workspaceId: '/w/proj',
  path: '/w/proj',
  label: 'proj',
}

function approvalSnapshot(epoch = 'e1') {
  return {
    cursor: { epoch, sequence: 3 },
    activeTurnId: 't1',
    turnsPage: {
      data: [
        {
          id: 't1',
          status: 'inProgress',
          startedAt: 1,
          items: [
            { id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'write it' }] },
            { id: 'c', type: 'commandExecution', command: 'printf hi > a', status: 'inProgress' },
          ],
        },
      ],
    },
    interactions: [
      {
        requestId: 'r1',
        kind: 'approval',
        request: { method: 'item/commandExecution/requestApproval' },
        interaction: {
          title: 'Allow?',
          description: 'printf hi > a',
          subject: { turnId: 't1' },
          actions: [
            { id: 'accept', label: 'Allow once', effect: 'allowOnce' },
            { id: 'cancel', label: 'Cancel', effect: 'deny' },
          ],
        },
      },
    ],
  }
}

function structuredApproval(extra: Record<string, unknown> = {}) {
  const snapshot = approvalSnapshot()
  const entry = snapshot.interactions[0]!
  const params = {
    threadId: 'th1',
    turnId: 't1',
    itemId: 'c',
    command: 'printf hi > a',
    cwd: ref.path,
    ...extra,
  }
  return { ...snapshot, interactions: [{ ...entry, request: { ...entry.request, params } }] }
}

describe('CodexHostSessionService', () => {
  let directory: string
  let store: CodexHostSessionStore
  let events: CodexHostSessionChangedEvent[]
  let client: {
    call: ReturnType<typeof vi.fn>
    chat: ReturnType<typeof vi.fn>
    snapshot: ReturnType<typeof vi.fn>
    respond: ReturnType<typeof vi.fn>
    openEvents: ReturnType<typeof vi.fn>
  }
  const bindTerminalMounts = vi.fn()
  const terminalContext = vi.fn()
  const promptSuggestion = vi.fn()
  const onNewSessionAction = vi.fn()
  const authorize = vi.fn()
  const onTurnSettled = vi.fn()
  const sendNotice = vi.fn(() => 'ok')
  let notifications: CodexHostSessionNotifications
  let fullAccess = false
  let permissionModeOverride: 'strict' | 'auto' | 'full' | undefined | null = null
  let service: CodexHostSessionService

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'codexhost-session-'))
    store = new CodexHostSessionStore(directory)
    events = []
    client = {
      call: vi.fn(async (method: string) =>
        method.endsWith('/list') ? { plugins: [{ id: 'antigravity' }] } : { status: 'ready' },
      ),
      chat: vi.fn(async (method: string) =>
        method === 'thread/start' ? { thread: { id: 'th1' } } : { turn: { id: 't1' } },
      ),
      snapshot: vi.fn(async () => approvalSnapshot()),
      respond: vi.fn(async () => undefined),
      openEvents: vi.fn(async () => new ReadableStream()),
    }
    fullAccess = false
    permissionModeOverride = null
    authorize.mockReset().mockResolvedValue({ behavior: 'allow' })
    promptSuggestion.mockReset()
    onNewSessionAction.mockReset()
    notifications = new CodexHostSessionNotifications({
      send: sendNotice.mockClear(),
      fullAccess: () => fullAccess,
    })
    service = new CodexHostSessionService({
      notifications,
      bindTerminalMounts: bindTerminalMounts.mockReset(),
      terminalContext: terminalContext.mockReset(),
      promptSuggestion,
      onNewSessionAction,
      random: () => 0.5,
      authorize,
      onTurnSettled: onTurnSettled.mockClear(),
      permissionMode: () =>
        permissionModeOverride === null ? (fullAccess ? 'full' : 'auto') : permissionModeOverride,
      connections: {
        list: () => [],
        get: (id) => (id === MACHINE ? connection : null),
      },
      store,
      emit: (event) => events.push(event),
      createClient: () => client as unknown as CodexHostClient,
    })
  })
  afterEach(() => {
    service.dispose()
    rmSync(directory, { recursive: true, force: true })
  })

  it('R04 rechecks access after plugin listing before inspecting a runtime', async () => {
    const check = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementation(() => {
        throw Error('withdrawn')
      })
    await expect(service.listHarnesses(MACHINE, false, check)).rejects.toThrow('withdrawn')
    expect(client.call.mock.calls.map(([method]) => method)).toEqual([
      'codexhost/harness/plugins/list',
    ])
  })

  it('sends exactly the approved text and rechecks after thread creation', async () => {
    service.setChatEnabled(MACHINE, true)
    const text = '[CCLink Studio 跨主机任务] 完整任务'
    const check = vi.fn()
    await service.createSession({ ref, harness: 'codex', text, check })
    expect(check).toHaveBeenCalledTimes(2)
    expect(client.chat).toHaveBeenCalledWith(
      'turn/start',
      expect.objectContaining({ input: [{ type: 'text', text }] }),
    )
    expect(promptSuggestion).not.toHaveBeenCalled()
  })

  it('O14 reads and continues a thread through a real directory symlink, never a different project', async () => {
    const alias = join(directory, 'alias')
    const project = join(directory, 'project')
    await mkdir(project)
    await symlink(project, alias, 'dir')
    const physical = await realpath(alias)
    expect(physical).not.toBe(alias)
    service.setChatEnabled(MACHINE, true)
    const thread = { id: 'th1', cwd: alias, preview: '检查构建' }
    let cwd = physical
    let unfiltered = true
    client.call.mockImplementation(async (method, params) => {
      if (method === 'thread/list') {
        const matches = (await realpath(params.cwd).catch(() => null)) === physical
        return { data: matches || unfiltered ? [thread] : [], nextCursor: null }
      }
      if (method === 'thread/read') return { thread: { ...thread, cwd } }
      return {}
    })
    client.chat.mockResolvedValueOnce({ thread })
    client.snapshot.mockImplementation(async () => ({
      thread: { ...thread, cwd },
      cursor: { epoch: 'e1' },
      turnsPage: { data: [{ id: 't1', status: 'completed', items: [] }] },
    }))
    const created = await service.createSession({
      ref: { ...ref, path: alias, workspaceId: alias },
      harness: 'codex',
      text: '检查构建',
      check: () => {},
    })
    expect(client.chat).toHaveBeenCalledWith('thread/start', { cwd: alias })
    const sessionId = sessionKey(created)
    // Even a matching Thread ID cannot prove an alias on a Host ignoring cwd.
    await expect(service.readSession(sessionId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    unfiltered = false
    expect((await service.readSession(sessionId, false, true)).session.workspacePath).toBe(alias)
    client.chat.mockResolvedValueOnce({ turn: { id: 't2' } })
    const send = () =>
      service.sendMessage({ sessionId, text: '继续', previousTurn: 't1', check: () => {} })
    await expect(send()).resolves.toMatchObject({ turnId: 't2' })
    cwd = await realpath(directory)
    await expect(service.readSession(sessionId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(send()).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(client.chat).toHaveBeenCalledTimes(3)
  })

  it('records a Studio child before sending and projects the note after restart', async () => {
    service.setChatEnabled(MACHINE, true)
    client.chat.mockImplementation(async (method: string) => {
      if (method === 'thread/start') return { thread: { id: 'th1' } }
      expect(new CodexHostSessionStore(directory).get('th1')?.studioDelegated).toBe(true)
      return { turn: { id: 't1' } }
    })
    const created = await service.createSession({
      ref,
      harness: 'codex',
      text: 'child',
      studioDelegation: true,
    })
    expect(projectSession(created)).toMatchObject({ studioDelegated: true })
    expect(new CodexHostSessionStore(directory).get(sessionKey(created))?.studioDelegated).toBe(
      true,
    )
  })

  it('requests native full access only for dedicated reporting threads', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession(
      { ref, harness: 'codex', text: '汇报', delegatedMode: 'full' },
      true,
    )
    expect(store.get('th1')?.studioDelegated).toBeUndefined()
    expect(client.chat).toHaveBeenCalledWith('thread/start', {
      cwd: ref.path,
      permissions: ':danger-full-access',
      approvalPolicy: 'never',
    })
  })
  it('O14 retries an unloaded delegated thread but recognizes a deleted one', async () => {
    service.setChatEnabled(MACHINE, true)
    const created = await service.createSession({ ref, harness: 'codex', text: '检查构建' })
    const read = () => service.readSession(sessionKey(created), false, 'delegation')
    client.snapshot.mockRejectedValueOnce(new CodexHostError('remote-error', 'thread not loaded'))
    await expect(read()).rejects.toMatchObject({ code: 'STALE' })
    await expect(read()).resolves.toMatchObject({ activeTurnId: 't1' })
    client.snapshot.mockRejectedValueOnce(new CodexHostError('remote-error', 'thread not found'))
    await expect(read()).resolves.toMatchObject({ removed: true })
  })

  it('does not send if access changes while creating the thread', async () => {
    service.setChatEnabled(MACHINE, true)
    const check = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw Error('授权失效')
      })
    await expect(
      service.createSession({ ref, harness: 'codex', text: 'test', check }),
    ).rejects.toThrow()
    expect(client.chat.mock.calls.map((c) => c[0])).toEqual(['thread/start'])
  })

  it('keeps a pinned stream when the UI stops watching, and closes it after the last release', async () => {
    const first = service.pinMachine(MACHINE)
    const second = service.pinMachine(MACHINE)
    await vi.waitFor(() => expect(client.openEvents).toHaveBeenCalled())
    service.watch([])
    first()
    first()
    expect(service.linkDiagnostics(MACHINE).state).not.toBe('idle')
    service.watch([MACHINE])
    second()
    expect(service.linkDiagnostics(MACHINE).state).not.toBe('idle')
    service.watch([])
    expect(service.linkDiagnostics(MACHINE).state).toBe('idle')
    // One removed machine must not break a wait that covers several.
    expect(() => service.pinMachine('removed')()).not.toThrow()
  })

  it('binds a new session before a failed first preflight, so the same mounts work on retry', async () => {
    service.setChatEnabled(MACHINE, true)
    const terminalMounts = [crypto.randomUUID()]
    const sessionId = sessionKey({ id: 'th1', machineId: MACHINE, workspacePath: ref.path })
    bindTerminalMounts.mockImplementationOnce(() => {
      expect(store.get(sessionId)).toBeTruthy()
      service.setChatEnabled(MACHINE, false)
    })
    await expect(
      service.createSession({ ref, harness: 'codex', text: 'first', terminalMounts }),
    ).rejects.toMatchObject({ delivery: { createdSessionId: sessionId } })
    expect(bindTerminalMounts).toHaveBeenCalledWith(terminalMounts, sessionId, ref)
    expect(terminalContext).not.toHaveBeenCalled()
    service.setChatEnabled(MACHINE, true)
    client.snapshot.mockResolvedValue({
      cursor: { epoch: 'e1', sequence: 4 },
      turnsPage: { data: [] },
    })
    terminalContext.mockReturnValueOnce([{ output: 'after retry' }])
    await service.sendMessage({ sessionId, text: 'retry', terminalMounts })
    expect(client.chat.mock.calls.at(-1)![1].input[0].text).toContain('after retry')
    expect(bindTerminalMounts).toHaveBeenCalledTimes(1)
  })

  it('keeps explicit terminal selections separate from the request and never reads the PTY for them', async () => {
    service.setChatEnabled(MACHINE, true)
    const selection = 'only selected\nline 2'
    const session = await service.createSession({
      ref,
      harness: 'codex',
      text: 'analyse',
      terminalSelections: [selection],
    })
    const sent = () => client.chat.mock.calls.at(-1)![1].input[0].text
    expect(sent()).toContain(JSON.stringify(selection))
    expect(session.title).toBe('analyse')
    expect(terminalContext).not.toHaveBeenCalled()
    expect(bindTerminalMounts).not.toHaveBeenCalled()
    client.snapshot.mockResolvedValue({
      cursor: { epoch: 'e1', sequence: 4 },
      turnsPage: { data: [] },
    })
    terminalContext.mockReturnValueOnce([{ output: 'live output' }])
    await service.sendMessage({
      sessionId: sessionKey(session),
      text: 'again',
      terminalSelections: [selection],
      terminalMounts: [crypto.randomUUID()],
    })
    expect(sent()).toContain(JSON.stringify(selection))
    expect(sent()).toContain('live output')
    expect(terminalContext).toHaveBeenCalledOnce()
  })

  it('reads at dispatch for first and later turns, keeps terminal data out of titles and stops on revoke', async () => {
    service.setChatEnabled(MACHINE, true)
    const terminalMounts = [crypto.randomUUID()]
    terminalContext
      .mockReturnValueOnce([{ output: 'first output' }])
      .mockReturnValueOnce([{ output: 'latest output' }])
    const session = await service.createSession({
      ref,
      harness: 'codex',
      text: 'analyse',
      terminalMounts,
    })
    const sessionId = sessionKey(session)
    expect(session.title).toBe('analyse')
    expect(terminalContext).toHaveBeenCalledWith(
      terminalMounts,
      sessionId,
      expect.objectContaining({ endpointId: MACHINE, path: ref.path, transport: 'codexhost' }),
    )
    const lastText = () => client.chat.mock.calls.at(-1)![1].input[0].text
    expect(lastText()).toContain('first output')
    expect(lastText()).not.toContain(terminalMounts[0])
    client.snapshot.mockResolvedValue({
      cursor: { epoch: 'e1', sequence: 4 },
      turnsPage: { data: [] },
    })
    await service.sendMessage({ sessionId, text: 'again', terminalMounts })
    expect(terminalContext).toHaveBeenLastCalledWith(
      terminalMounts,
      sessionId,
      expect.objectContaining({ path: ref.path }),
    )
    expect(lastText()).toContain('latest output')
    expect(lastText()).not.toContain('first output')
    client.snapshot.mockResolvedValueOnce({
      cursor: { epoch: 'e1', sequence: 5 },
      turnsPage: {
        data: [
          {
            id: 't1',
            status: 'completed',
            items: [
              { type: 'userMessage', id: 'u', content: [{ type: 'text', text: lastText() }] },
            ],
          },
        ],
      },
    })
    const projected = await service.readSession(sessionId)
    expect(projected.turns[0]?.items[0]).toMatchObject({ kind: 'user', text: 'again' })
    const before = client.chat.mock.calls.length
    terminalContext.mockImplementation(() => {
      throw Error('终端挂载已失效')
    })
    await expect(
      service.sendMessage({ sessionId, text: 'revoked', terminalMounts }),
    ).rejects.toThrow('终端挂载已失效')
    expect(client.chat).toHaveBeenCalledTimes(before)
    await service.sendMessage({ sessionId, text: 'plain' })
    expect(lastText()).not.toContain('output')
    expect(terminalContext).toHaveBeenCalledTimes(3)
  })

  it.each(['completed', 'failed', 'interrupted', 'unknown', 'supplemented'])(
    'separates prompt metadata and delivers only a live owned successful Host turn (%s)',
    async (status) => {
      const publish = vi.fn()
      const bind = vi.fn(() => ({ signal: new AbortController().signal, publish }))
      promptSuggestion.mockReturnValue(bind)
      service.setChatEnabled(MACHINE, true)
      const session = await service.createSession({ ref, harness: 'codex', text: '检查布局' })
      expect(promptSuggestion).toHaveBeenCalledWith(sessionKey(session), workspaceRefKey(ref))
      expect(bind).toHaveBeenCalledWith('t1')
      const input = client.chat.mock.calls[1]![1].input
      expect(input[0].text).toContain('.cache/agent-artifacts/')
      expect(input[0].text).toContain('[[CCLINK_NEXT:')
      const snapshot = (state: string, text: string) => ({
        cursor: { epoch: 'e1', sequence: 4 },
        activeTurnId: state === 'inProgress' ? 't1' : undefined,
        turnsPage: {
          data: [
            {
              id: 't1',
              status: state === 'supplemented' ? 'completed' : state,
              items: [
                { type: 'userMessage', id: 'u', content: input },
                { type: 'agentMessage', id: 'a', text },
                ...(state === 'supplemented'
                  ? [
                      {
                        type: 'userMessage',
                        id: 'u2',
                        content: [{ type: 'text', text: '改查宽屏' }],
                      },
                    ]
                  : []),
              ],
            },
          ],
        },
      })
      client.snapshot.mockResolvedValue(snapshot('inProgress', '已检查。\n[[CCLINK_NE'))
      const live = await service.readSession(sessionKey(session))
      expect(live.turns[0]?.items).toEqual([
        { kind: 'user', id: 'u', text: '检查布局' },
        { kind: 'assistant', id: 'a', text: '已检查。' },
      ])
      expect(publish).not.toHaveBeenCalled()
      client.snapshot.mockResolvedValue(snapshot(status, '已检查。\n[[CCLINK_NEXT:再检查窄屏]]'))
      const view = await service.readSession(sessionKey(session))
      expect(JSON.stringify(view)).not.toContain('再检查窄屏')
      await service.readSession(sessionKey(session))
      expect(publish.mock.calls).toEqual(status === 'completed' ? [['再检查窄屏']] : [])
    },
  )

  it('triggers onNewSessionAction once only on completed turns with explicit new-session intent', async () => {
    service.setChatEnabled(MACHINE, true)
    const session = await service.createSession({
      ref,
      harness: 'codex',
      text: '新开一个会话，我单独讨论 claude-agent-sdk 的问题',
    })
    const input = client.chat.mock.calls[1]![1].input
    expect(input[0].text).toContain('[Studio 新建会话提示]')
    const actionPayload = JSON.stringify({
      title: 'Claude SDK 评估',
      prompt: '检查主进程中的 claude-agent-sdk 引用',
      send: true,
    })
    client.snapshot.mockResolvedValue({
      cursor: { epoch: 'e1', sequence: 5 },
      turnsPage: {
        data: [
          {
            id: 't1',
            status: 'completed',
            items: [
              { type: 'userMessage', id: 'u1', content: input },
              {
                type: 'agentMessage',
                id: 'a1',
                text: `已为你新开会话。\n[[CCLINK_NEW_SESSION:${actionPayload}]]`,
              },
            ],
          },
        ],
      },
    })

    const view = await service.readSession(sessionKey(session))
    expect(view.turns[0]?.items).toEqual([
      { kind: 'user', id: 'u1', text: '新开一个会话，我单独讨论 claude-agent-sdk 的问题' },
      { kind: 'assistant', id: 'a1', text: '已为你新开会话。' },
    ])
    // Re-reading history must not trigger a second time.
    await service.readSession(sessionKey(session))
    expect(onNewSessionAction).toHaveBeenCalledTimes(1)
    expect(onNewSessionAction).toHaveBeenCalledWith({
      workspaceKey: workspaceRefKey(ref),
      sourceConversationId: sessionKey(session),
      permissionMode: 'auto',
      action: {
        title: 'Claude SDK 评估',
        prompt: '检查主进程中的 claude-agent-sdk 引用',
        send: true,
      },
    })

    // Ordinary turn without new-session intent must NEVER trigger even if reply emits marker.
    onNewSessionAction.mockClear()
    client.chat.mockResolvedValueOnce({ turn: { id: 't2' } })
    await service.sendMessage({ sessionId: sessionKey(session), text: '总结一下 README' })
    const ordinaryInput = client.chat.mock.calls[2]![1].input
    expect(ordinaryInput[0].text).not.toContain('[Studio 新建会话提示]')
    client.snapshot.mockResolvedValue({
      cursor: { epoch: 'e1', sequence: 6 },
      turnsPage: {
        data: [
          {
            id: 't2',
            status: 'completed',
            items: [
              { type: 'userMessage', id: 'u2', content: ordinaryInput },
              {
                type: 'agentMessage',
                id: 'a2',
                text: `总结完成。\n[[CCLINK_NEW_SESSION:${actionPayload}]]`,
              },
            ],
          },
        ],
      },
    })
    await service.readSession(sessionKey(session))
    expect(onNewSessionAction).not.toHaveBeenCalled()

    // Mid-turn switch to strict mode must report strict permissionMode on completion.
    onNewSessionAction.mockClear()
    client.chat.mockResolvedValueOnce({ turn: { id: 't3' } })
    await service.sendMessage({
      sessionId: sessionKey(session),
      text: '帮我开一个窗口单独讨论安全边界',
    })
    const strictInput = client.chat.mock.calls[3]![1].input
    expect(strictInput[0].text).toContain('[Studio 新建会话提示]')
    permissionModeOverride = 'strict'
    client.snapshot.mockResolvedValue({
      cursor: { epoch: 'e1', sequence: 7 },
      turnsPage: {
        data: [
          {
            id: 't3',
            status: 'completed',
            items: [
              { type: 'userMessage', id: 'u3', content: strictInput },
              {
                type: 'agentMessage',
                id: 'a3',
                text: `已准备好。\n[[CCLINK_NEW_SESSION:${actionPayload}]]`,
              },
            ],
          },
        ],
      },
    })
    await service.readSession(sessionKey(session))
    expect(onNewSessionAction).toHaveBeenCalledTimes(1)
    expect(onNewSessionAction).toHaveBeenCalledWith(
      expect.objectContaining({
        permissionMode: 'strict',
      }),
    )
  })

  describe('verified incremental snapshots', () => {
    const done = {
      id: 'past',
      status: 'completed',
      startedAt: 0,
      fingerprint: 'f',
      items: [{ type: 'agentMessage', id: 'answer', text: 'first' }],
    }
    const stub = { id: done.id, status: done.status, fingerprint: 'f', unchanged: true, items: [] }
    const known = { knownTurns: [{ id: done.id, fingerprint: 'f' }] }
    function snapshot(...data: unknown[]) {
      return {
        thread: { id: 'th1', cwd: ref.path },
        cursor: { epoch: 'e1', sequence: 3 },
        turnsPage: { data },
      }
    }
    let hello: () => void
    let change: (method: string, sequence: number, turnId?: string) => void
    beforeEach(async () => {
      store.upsert({
        id: 'th1',
        machineId: MACHINE,
        workspacePath: ref.path,
        title: 'test',
        createdAt: 1,
        updatedAt: 1,
        harness: 'codex',
      })
      Object.assign(client, { supportsKnownTurns: true })
      client.openEvents.mockResolvedValue(
        new ReadableStream({
          start(controller) {
            change = (method, sequence, turnId) => {
              const event = {
                type: 'changed',
                threadId: 'th1',
                turnId,
                method,
                cursor: { epoch: 'e1', sequence },
              }
              controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'))
            }
            hello = () =>
              controller.enqueue(
                new TextEncoder().encode(
                  JSON.stringify({
                    type: 'hello',
                    reset: true,
                    cursor: { epoch: 'e1', sequence: 1 },
                  }) + '\n',
                ),
              )
          },
        }),
      )
      service.watch([MACHINE])
      hello()
      await vi.waitFor(() => expect(events.at(-1)?.link).toBe('online'))
      client.snapshot.mockResolvedValueOnce(snapshot(done))
      await service.readSession('th1', false)
      expect(client.snapshot).toHaveBeenCalledWith('th1', { knownTurns: [] })
    })

    it('keeps fresh model configuration with cached turns on a recent read', async () => {
      client.snapshot.mockResolvedValueOnce({
        ...snapshot(stub),
        configuration: {
          effectiveModel: { id: 'x', serviceTier: 'priority' },
          resolvedModelLabel: 'Fast X',
        },
      })
      expect(await service.readSession('th1', false)).toMatchObject({
        effectiveModel: 'x priority',
        resolvedModelLabel: 'Fast X',
      })
      expect(client.snapshot).toHaveBeenLastCalledWith('th1', known)
    })

    it('restores only offered rows, keeps approvals live, and replaces changed fingerprints', async () => {
      const current = approvalSnapshot()
      const live = { ...current.turnsPage.data[0], fingerprint: 'ignore' }
      client.snapshot.mockResolvedValueOnce({ ...current, ...snapshot(live, stub) })
      const view = await service.readSession('th1')
      expect(client.snapshot).toHaveBeenLastCalledWith('th1', known)
      expect(view.turns.map((t) => t.state)).toEqual(['completed', 'waiting-approval'])
      expect(view.turns[0]?.items).toEqual([{ kind: 'assistant', id: 'answer', text: 'first' }])
      expect(view.interactions.map((i) => i.requestId)).toEqual(['r1'])
      client.snapshot.mockResolvedValueOnce(
        snapshot({ ...done, fingerprint: 'new', items: [{ ...done.items[0], text: 'second' }] }),
      )
      const updated = await service.readSession('th1')
      expect(client.snapshot).toHaveBeenLastCalledWith('th1', known)
      expect(updated.interactions).toEqual([])
      expect(updated.turns).toHaveLength(1)
      expect(updated.turns[0]?.items[0]).toMatchObject({ text: 'second' })
      client.snapshot.mockResolvedValueOnce(snapshot())
      expect((await service.readSession('th1')).turns).toEqual([])
      expect(client.snapshot).toHaveBeenLastCalledWith('th1', {
        knownTurns: [{ id: 'past', fingerprint: 'new' }],
      })
    })

    it('recovers a bad delta once without retrying a write or accepting placeholders on a full read', async () => {
      client.snapshot
        .mockResolvedValueOnce(snapshot({ ...stub, fingerprint: 'wrong' }))
        .mockResolvedValueOnce(snapshot(done))
      expect((await service.readSession('th1')).turns[0]?.items).toHaveLength(1)
      expect(client.snapshot).toHaveBeenLastCalledWith('th1', { knownTurns: [] })
      client.snapshot
        .mockResolvedValueOnce({ ...snapshot(stub), cursor: { epoch: 'other' } })
        .mockResolvedValueOnce(snapshot(stub))
      await expect(service.readSession('th1')).rejects.toMatchObject({ code: 'FAILED' })
      expect(client.snapshot).toHaveBeenCalledTimes(5)
      expect(client.chat).not.toHaveBeenCalled()
    })

    it('isolates notification exceptions and observes only scoped, committed reads', async () => {
      const spy = vi.spyOn(notifications, 'observe').mockImplementationOnce(() => {
        throw Error('notification')
      })
      client.snapshot.mockResolvedValueOnce(snapshot(done))
      const view = await service.readSession('th1', false)
      expect(view.session.id).toBe('th1')
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          session: expect.objectContaining({ id: sessionKey(view.session) }),
        }),
        'e1',
        true,
      )
    })
    it('coalesces open thread events, ignores text and cancels a covered approval read', async () => {
      service.watch([MACHINE], [ref])
      client.snapshot.mockResolvedValueOnce(snapshot(done))
      await service.readSession('th1', false)
      vi.useFakeTimers()
      try {
        const count = client.snapshot.mock.calls.length
        change('item/agentMessage/delta', 4)
        await vi.advanceTimersByTimeAsync(300)
        expect(client.snapshot).toHaveBeenCalledTimes(count)
        client.snapshot.mockResolvedValueOnce(snapshot({ ...done, id: 'short' }))
        change('turn/started', 5, 'short')
        change('turn/completed', 6, 'short')
        change('turn/completed', 7, 'short')
        await vi.advanceTimersByTimeAsync(300)
        expect(client.snapshot).toHaveBeenCalledTimes(count + 1)
        expect(sendNotice).toHaveBeenCalledWith(
          'notifySuccess',
          '远程 Agent 已回复',
          expect.any(String),
          {
            kind: 'codexhost',
            workspaceKey: workspaceRefKey(ref),
            id: sessionKey(store.get('th1')!),
          },
        )
        change('item/commandExecution/requestApproval', 8)
        change('interaction/updated', 9)
        await vi.advanceTimersByTimeAsync(20)
        client.snapshot.mockResolvedValueOnce({
          ...approvalSnapshot(),
          thread: { id: 'th1', cwd: ref.path },
        })
        await service.readSession('th1', false)
        await vi.advanceTimersByTimeAsync(300)
        expect(client.snapshot).toHaveBeenCalledTimes(count + 2)
        expect(sendNotice).toHaveBeenCalledTimes(2)
      } finally {
        vi.useRealTimers()
      }
    })

    function delayReply() {
      let release!: (value: unknown) => void
      let fail!: (error: Error) => void
      const reply = new Promise((resolve, reject) => {
        release = resolve
        fail = reject
      })
      return { reply, release, fail }
    }

    it.each(['snapshot', 'missing thread', 'history'])(
      'keeps the latest busy state and fingerprints after a late %s',
      async (stage) => {
        const { reply, release, fail } = delayReply()
        const observed = vi.spyOn(notifications, 'observe')
        const older = { ...snapshot(stub), cursor: { epoch: 'e1', sequence: 4 } }
        const delayed = vi.fn(() => reply)
        if (stage === 'history') {
          client.snapshot.mockResolvedValueOnce({
            ...older,
            turnsPage: { ...older.turnsPage, nextCursor: 'next' },
          })
          client.call.mockResolvedValueOnce({}).mockImplementationOnce(delayed)
        } else client.snapshot.mockImplementationOnce(delayed)
        const earlier = service.readSession('th1')
        await vi.waitFor(() => expect(delayed).toHaveBeenCalledOnce())
        const current = {
          ...snapshot({ ...done, fingerprint: 'fresh' }),
          activeTurnId: 'active',
          cursor: { epoch: 'e1', sequence: 5 },
        }
        client.snapshot.mockResolvedValueOnce(current)
        await service.readSession('th1', false)
        expect(service.connectionBusy(MACHINE)).toBe(true)
        if (stage === 'missing thread') fail(new CodexHostError('remote-error', 'thread not found'))
        else release(stage === 'history' ? { data: [] } : older)
        await expect(earlier).rejects.toMatchObject({ code: 'STALE' })
        expect(observed).toHaveBeenCalledOnce()
        expect(service.connectionBusy(MACHINE)).toBe(true)
        client.snapshot.mockResolvedValueOnce(current)
        await service.readSession('th1', false)
        expect(client.snapshot).toHaveBeenLastCalledWith('th1', {
          knownTurns: [{ id: done.id, fingerprint: 'fresh' }],
        })
        expect(client.snapshot).toHaveBeenCalledTimes(4)
      },
    )

    it.each([
      { owned: false, laterApproval: true },
      { owned: true, laterApproval: true },
      { owned: false, laterApproval: false },
      { owned: true, laterApproval: false },
    ])(
      'rechecks only newer events at the original deadline %j',
      async ({ owned, laterApproval }) => {
        vi.useFakeTimers()
        try {
          if (owned) {
            service.setChatEnabled(MACHINE, true)
            client.snapshot.mockResolvedValueOnce(snapshot(stub))
            await service.sendMessage({ sessionId: 'th1', text: 'test' })
          }
          const id = owned ? 't1' : 'running'
          client.snapshot.mockResolvedValueOnce({
            ...snapshot({ id, status: 'inProgress', items: [] }),
            activeTurnId: id,
          })
          await service.readSession('th1', false, false)
          change('turn/completed', 4)
          await vi.advanceTimersByTimeAsync(100)
          const { reply, release } = delayReply()
          client.snapshot.mockReturnValueOnce(reply)
          const reading = service.readSession('th1', false, false)
          await vi.advanceTimersByTimeAsync(10)
          const reads = client.snapshot.mock.calls.length
          if (laterApproval) {
            change('item/commandExecution/requestApproval', 5)
            change('interaction/updated', 6)
            await vi.advanceTimersByTimeAsync(0)
            client.snapshot.mockResolvedValueOnce({
              ...approvalSnapshot(),
              thread: { id: 'th1', cwd: ref.path },
              cursor: { epoch: 'e1', sequence: 6 },
            })
          }
          release({ ...snapshot({ ...done, id }), cursor: { epoch: 'e1', sequence: 4 } })
          await reading
          await vi.advanceTimersByTimeAsync(139)
          expect(client.snapshot).toHaveBeenCalledTimes(reads)
          await vi.advanceTimersByTimeAsync(1)
          expect(service.connectionBusy(MACHINE)).toBe(laterApproval)
          await vi.advanceTimersByTimeAsync(250)
          expect(client.snapshot).toHaveBeenCalledTimes(reads + Number(laterApproval))
          expect(client.respond).not.toHaveBeenCalled()
        } finally {
          vi.useRealTimers()
        }
      },
    )

    it('lets an already dispatched recheck land after retiring the earlier owned turn', async () => {
      vi.useFakeTimers()
      try {
        service.setChatEnabled(MACHINE, true)
        client.snapshot.mockResolvedValueOnce(snapshot(stub))
        await service.sendMessage({ sessionId: 'th1', text: 'test' })
        const terminal = delayReply()
        const approval = delayReply()
        client.snapshot.mockReturnValueOnce(terminal.reply).mockReturnValueOnce(approval.reply)
        const reading = service.readSession('th1', false)
        change('item/commandExecution/requestApproval', 5)
        await vi.advanceTimersByTimeAsync(250)
        expect(client.snapshot).toHaveBeenCalledTimes(4)
        terminal.release(snapshot({ ...done, id: 't1' }))
        await reading
        approval.release({ ...approvalSnapshot(), cursor: { epoch: 'e1', sequence: 5 } })
        await vi.advanceTimersByTimeAsync(0)
        expect(service.connectionBusy(MACHINE)).toBe(true)
        expect(client.respond).not.toHaveBeenCalled()
        expect(client.chat).toHaveBeenCalledOnce()
      } finally {
        vi.useRealTimers()
      }
    })

    it('does not restore a running turn when its review finishes after completion', async () => {
      service.setChatEnabled(MACHINE, true)
      client.snapshot
        .mockResolvedValueOnce(snapshot(stub))
        .mockResolvedValueOnce(structuredApproval())
      await service.sendMessage({ sessionId: 'th1', text: 'write it' })
      const decision = delayReply()
      authorize.mockReturnValueOnce(decision.reply)
      const earlier = service.readSession('th1')
      await vi.waitFor(() => expect(authorize).toHaveBeenCalledOnce())
      client.snapshot.mockResolvedValueOnce(snapshot({ ...done, id: 't1' }))
      await service.readSession('th1', false)
      expect(service.connectionBusy(MACHINE)).toBe(false)
      decision.release({ behavior: 'allow' })
      await expect(earlier).rejects.toMatchObject({ code: 'STALE' })
      expect(service.connectionBusy(MACHINE)).toBe(false)
      expect(client.respond).not.toHaveBeenCalled()
    })

    it('never reuses a page across a reset even if the epoch string is unchanged', async () => {
      const start = events.length
      hello()
      await vi.waitFor(() => expect(events.length).toBeGreaterThan(start))
      client.snapshot.mockResolvedValueOnce(snapshot(done))
      await service.readSession('th1')
      expect(client.snapshot).toHaveBeenLastCalledWith('th1', { knownTurns: [] })
    })

    it('bounds retained pages and keeps projects, active rows and evicted offers separate', () => {
      const cache = new SnapshotTurns('e1', Buffer.byteLength(JSON.stringify(done)))
      cache.remember('a', snapshot(done))
      const page = cache.get('a')
      cache.remember('b', snapshot(done))
      expect(cache.get('a')).toBeUndefined()
      expect(knownTurns(cache.get('b'))).toEqual(known.knownTurns)
      expect(restoreTurns(snapshot(stub), page)).toEqual(snapshot(done))
      expect(restoreTurns(snapshot(stub), cache.get('a'))).toBeUndefined()
      expect(restoreTurns({ ...snapshot(stub), activeTurnId: done.id }, page)).toBeUndefined()
      cache.remember('b', snapshot({ ...done, fingerprint: 'x'.repeat(129) }))
      expect(cache.get('b')).toBeUndefined()
    })

    it('uses the same hints for preflight, but still requires live permission and an exact receipt', async () => {
      service.setChatEnabled(MACHINE, true)
      const send = () => service.sendMessage({ sessionId: 'th1', text: 'test' })
      client.snapshot.mockResolvedValueOnce({ ...snapshot(stub), activeTurnId: 'other' })
      await expect(send()).rejects.toMatchObject({ code: 'BUSY' })
      expect(client.snapshot).toHaveBeenLastCalledWith('th1', known)
      client.snapshot.mockResolvedValueOnce({
        ...snapshot(stub),
        configuration: { effectivePermissionModeId: ':full' },
      })
      await expect(send()).rejects.toMatchObject({ code: 'UNATTENDED' })
      expect(client.chat).not.toHaveBeenCalled()
      client.snapshot.mockResolvedValueOnce(snapshot(stub))
      client.chat.mockRejectedValueOnce(new CodexHostError('timeout', 'lost'))
      await expect(send()).rejects.toMatchObject({ code: 'DELIVERY_UNKNOWN' })
      client.snapshot.mockResolvedValueOnce(snapshot(stub))
      expect((await service.readSession('th1')).delivery?.state).toBe('unknown')
      await expect(send()).rejects.toMatchObject({ code: 'DELIVERY_UNKNOWN' })
      const clientId = client.chat.mock.calls[0]![1].clientUserMessageId
      client.snapshot.mockResolvedValueOnce(
        snapshot(
          { id: 'new', status: 'completed', items: [{ type: 'userMessage', clientId }] },
          stub,
        ),
      )
      expect((await service.readSession('th1')).delivery).toMatchObject({
        state: 'accepted',
        turnId: 'new',
        messageId: clientId,
      })
      expect(client.chat).toHaveBeenCalledTimes(1)
    })
  })

  it('keeps same-named Host threads apart in storage, dispatch, events and removal', async () => {
    const a = {
      machineId: MACHINE,
      workspacePath: ref.path,
      id: 'same',
      title: 'A',
      harness: 'codex',
      createdAt: 1,
      updatedAt: 1,
    }
    const b = { ...a, machineId: '0b7f6c62-55a5-4a0d-9d7e-2f5a7f0c1a22', title: 'B' }
    const c = { ...a, workspacePath: '/other', title: 'C' }
    for (const session of [a, b, c]) store.upsert(session)
    const key = sessionKey(a)
    expect(new Set([a, b, c].map(projectSession).map((row) => row.id)).size).toBe(3)
    expect(store.get('same')).toBeNull()
    await expect(service.readSession('same')).rejects.toThrow('归属冲突')
    service.updateSession({ sessionId: key, annotation: 'note-a', archived: true })
    expect(new CodexHostSessionStore(directory).get(key)?.annotation).toBe('note-a')
    expect(store.get(sessionKey(b))?.annotation).toBeUndefined()
    expect(
      service.projectEvent({ machineId: b.machineId, link: 'online', sessionIds: ['same'] })
        .sessionIds,
    ).toEqual([sessionKey(b)])
    client.call.mockResolvedValue({ data: [], nextCursor: null })
    client.snapshot.mockResolvedValueOnce({ thread: { id: 'same', cwd: '/other' } })
    await expect(service.readSession(key)).rejects.toThrow('不属于当前项目')
    expect(client.snapshot).toHaveBeenCalledWith('same')
    service.removeSession(key)
    expect(store.list(MACHINE, ref.path)).toEqual([])
    expect(store.list(MACHINE, c.workspacePath)).toEqual([c])
    service.forgetMachine(MACHINE)
    expect(store.list(b.machineId, b.workspacePath)).toEqual([b])
  })

  it('only sends a home draft into a fresh scoped read-only thread and rejects unrelated approvals even under full access', async () => {
    const input = { ref, purpose: 'create-home' as const, harness: 'codex', text: '# 测试首页' }
    fullAccess = true
    await expect(service.createSession(input)).rejects.toThrow('开启对话')
    service.setChatEnabled(MACHINE, true)
    const isolated = {
      thread: { id: 'th1', cwd: ref.path },
      configuration: { effectivePermissionModeId: ':read-only' },
    }
    client.snapshot.mockResolvedValueOnce({ ...isolated, thread: { id: 'th1', cwd: '/foreign' } })
    await expect(service.createSession(input)).rejects.toThrow('未发送草稿')
    expect(JSON.stringify(client.chat.mock.calls)).not.toContain(input.text)
    client.snapshot.mockResolvedValueOnce(isolated)
    await service.createSession(input)
    expect(JSON.stringify(client.chat.mock.calls)).not.toContain('.cache/agent-artifacts/')
    expect(client.chat).toHaveBeenLastCalledWith(
      'turn/start',
      expect.objectContaining({
        permissions: ':read-only',
        approvalPolicy: 'on-request',
      }),
    )
    client.snapshot.mockResolvedValue(structuredApproval())
    await service.readSession('th1')
    await expect(
      service.respond({ sessionId: 'th1', requestId: 'r1', actionId: 'accept' }),
    ).rejects.toThrow('审批命令')
    expect(client.respond).not.toHaveBeenCalled()
    await service.respond({ sessionId: 'th1', requestId: 'r1', actionId: 'cancel' })
    expect(client.respond).toHaveBeenCalledTimes(1)
  })

  it('auto-approves normal follow-up turns in a create-home session and ordinary read-only threads under full access', async () => {
    fullAccess = true
    service.setChatEnabled(MACHINE, true)
    const readOnly = { effectivePermissionModeId: ':read-only' }
    const readOnlyApproval = (turnId: string, requestId: string, threadId = 'th1') => {
      const base = structuredApproval({ threadId, turnId })
      const entry = base.interactions[0]!
      return {
        ...base,
        thread: { id: threadId, cwd: ref.path },
        configuration: readOnly,
        activeTurnId: turnId,
        turnsPage: {
          data: [
            {
              id: turnId,
              status: 'inProgress',
              items: [
                { id: 'c', type: 'commandExecution', command: 'printf hi > a', cwd: ref.path },
              ],
            },
          ],
        },
        interactions: [
          {
            ...entry,
            requestId,
            interaction: {
              ...entry.interaction,
              subject: { turnId },
            },
          },
        ],
      }
    }
    client.snapshot.mockResolvedValueOnce({
      thread: { id: 'th1', cwd: ref.path },
      configuration: readOnly,
      turnsPage: { data: [] },
      interactions: [],
    })
    await service.createSession({
      ref,
      purpose: 'create-home',
      harness: 'codex',
      text: '# 测试首页',
    })
    expect(store.participation(sessionKey(store.get('th1')!))).toBe('home')
    // Turn 1 completes; user then continues chatting in the same open session.
    client.snapshot.mockResolvedValueOnce({
      cursor: { epoch: 'e1', sequence: 2 },
      thread: { id: 'th1', cwd: ref.path },
      configuration: readOnly,
      activeTurnId: null,
      turnsPage: { data: [{ id: 't1', status: 'completed', items: [] }] },
      interactions: [],
    })
    client.chat.mockResolvedValueOnce({ turn: { id: 't2' } })
    await service.sendMessage({ sessionId: 'th1', text: '把 STUDIO_HOME.md 更新一版' })
    expect(store.participation(sessionKey(store.get('th1')!))).toBe('sent')

    client.snapshot.mockResolvedValue(readOnlyApproval('t2', 'r2'))
    const view = await service.readSession('th1')
    expect(view.interactions).toEqual([])
    expect(view.approval?.protected).toBeFalsy()
    expect(client.respond).toHaveBeenCalledTimes(1)

    // After a Studio restart, the upgraded session stays covered on Host-initiated follow-ups too.
    service.dispose()
    service = new CodexHostSessionService({
      permissionMode: () => (fullAccess ? 'full' : 'strict'),
      connections: { list: () => [], get: () => connection },
      store,
      emit: () => {},
      createClient: () => client as unknown as CodexHostClient,
    })
    client.snapshot.mockResolvedValue(readOnlyApproval('t3', 'r3'))
    const afterRestart = await service.readSession('th1')
    expect(afterRestart.interactions).toEqual([])
    expect(afterRestart.approval?.protected).toBeFalsy()
    expect(client.respond).toHaveBeenCalledTimes(2)

    // Switching to strict applies on the next turn (ADR 0080) and surfaces the approval card.
    fullAccess = false
    client.snapshot.mockResolvedValueOnce({
      cursor: { epoch: 'e1', sequence: 4 },
      thread: { id: 'th1', cwd: ref.path },
      configuration: readOnly,
      activeTurnId: null,
      turnsPage: { data: [{ id: 't3', status: 'completed', items: [] }] },
      interactions: [],
    })
    client.chat.mockResolvedValueOnce({ turn: { id: 't4' } })
    await service.sendMessage({ sessionId: 'th1', text: '再检查一次' })
    client.snapshot.mockResolvedValue(readOnlyApproval('t4', 'r4'))
    const strictView = await service.readSession('th1')
    expect(strictView.interactions).toHaveLength(1)
    expect(client.respond).toHaveBeenCalledTimes(2)
  })

  it('upgrades legacy 0.3.49 protected create-home sessions on user follow-up without loosening startReview', async () => {
    fullAccess = true
    service.setChatEnabled(MACHINE, true)
    const readOnly = { effectivePermissionModeId: ':read-only' }
    const homeSession = {
      id: 'legacy-home',
      machineId: MACHINE,
      workspacePath: ref.path,
      title: '创建项目首页 STUDIO_HOME.md',
      harnessName: 'Codex',
      harness: 'codex' as const,
      createdAt: 1,
      updatedAt: 1,
    }
    store.upsert(homeSession)
    store.annotate(sessionKey(homeSession), { participation: 'protected' })

    client.snapshot.mockResolvedValueOnce({
      cursor: { epoch: 'e1', sequence: 2 },
      thread: { id: 'legacy-home', cwd: ref.path },
      configuration: readOnly,
      activeTurnId: null,
      turnsPage: { data: [{ id: 't1', status: 'completed', items: [] }] },
      interactions: [],
    })
    client.chat.mockResolvedValueOnce({ turn: { id: 't2' } })
    await service.sendMessage({ sessionId: 'legacy-home', text: '继续更新首页' })
    expect(store.participation(sessionKey(homeSession))).toBe('sent')

    const baseHome = structuredApproval({ threadId: 'legacy-home', turnId: 't2' })
    client.snapshot.mockResolvedValue({
      ...baseHome,
      thread: { id: 'legacy-home', cwd: ref.path },
      configuration: readOnly,
      activeTurnId: 't2',
      turnsPage: {
        data: [
          {
            id: 't2',
            status: 'inProgress',
            items: [{ id: 'c', type: 'commandExecution', command: 'printf hi > a', cwd: ref.path }],
          },
        ],
      },
      interactions: [
        {
          ...baseHome.interactions[0]!,
          interaction: {
            ...baseHome.interactions[0]!.interaction,
            subject: { turnId: 't2' },
          },
        },
      ],
    })
    const homeView = await service.readSession('legacy-home')
    expect(homeView.interactions).toEqual([])
    expect(homeView.approval?.protected).toBeFalsy()
    expect(client.respond).toHaveBeenCalledTimes(1)

    // A startReview session stays protected and never auto-approves under full access.
    client.chat.mockResolvedValueOnce({ thread: { id: 'rev1', cwd: '/scratch' } })
    client.snapshot.mockResolvedValueOnce({ configuration: readOnly })
    client.chat.mockResolvedValueOnce({ turn: { id: 'rt1' } })
    await service.startReview({ machineId: MACHINE, text: 'review text' })
    expect(store.participation(sessionKey(store.get('rev1')!))).toBe('protected')
    const baseReview = structuredApproval({ threadId: 'rev1', turnId: 'rt1' })
    client.snapshot.mockResolvedValue({
      ...baseReview,
      thread: { id: 'rev1', cwd: '/scratch' },
      configuration: readOnly,
      activeTurnId: 'rt1',
      interactions: [
        {
          ...baseReview.interactions[0]!,
          requestId: 'rr1',
          interaction: {
            ...baseReview.interactions[0]!.interaction,
            subject: { turnId: 'rt1' },
          },
        },
      ],
    })
    const reviewView = await service.readSession('rev1')
    expect(reviewView.interactions).toHaveLength(1)
    expect(reviewView.approval?.protected).toBe(true)
    expect(client.respond).toHaveBeenCalledTimes(1)
  })

  it('does not send material when cancelled during read-only thread setup', async () => {
    service.setChatEnabled(MACHINE, true)
    const controller = new AbortController()
    client.chat.mockResolvedValueOnce({ thread: { id: 'th1', cwd: '/scratch' } })
    client.snapshot.mockImplementationOnce(async () => {
      controller.abort()
      return { configuration: { effectivePermissionModeId: ':read-only' } }
    })
    await expect(
      service.startReview({ machineId: MACHINE, text: 'private material' }, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(client.chat).toHaveBeenCalledTimes(1)
    expect(store.get('th1')).toBeFalsy()
  })

  it('sends only reviewed text after confirming read-only isolation, even under full access', async () => {
    const input = { machineId: MACHINE, text: 'private material' }
    await expect(service.startReview(input)).rejects.toThrow('开启对话')
    fullAccess = true
    service.setChatEnabled(MACHINE, true)
    const start = { thread: { id: 'th1', cwd: '/scratch' } }
    client.chat.mockResolvedValueOnce(start)
    await expect(service.startReview(input)).rejects.toThrow('未发送')
    expect(JSON.stringify(client.chat.mock.calls)).not.toContain(input.text)
    client.chat.mockResolvedValueOnce(start)
    client.snapshot.mockResolvedValueOnce({
      configuration: { effectivePermissionModeId: ':read-only' },
    })
    await expect(service.startReview(input)).resolves.toEqual({ sessionId: 'th1', turnId: 't1' })
    expect(client.chat).toHaveBeenLastCalledWith(
      'turn/start',
      expect.objectContaining({
        input: [{ type: 'text', text: input.text }],
        sandboxPolicy: { type: 'readOnly' },
        approvalPolicy: 'never',
      }),
    )
    await service.readSession('th1')
    expect(client.respond).not.toHaveBeenCalled()
  })
  it('keeps a remote reference after a lost acknowledgement without resending', async () => {
    service.setChatEnabled(MACHINE, true)
    client.chat
      .mockResolvedValueOnce({ thread: { id: 'th1', cwd: '/scratch' } })
      .mockRejectedValueOnce(Error('offline'))
    client.snapshot.mockResolvedValueOnce({
      configuration: { effectivePermissionModeId: ':read-only' },
    })
    await expect(service.startReview({ machineId: MACHINE, text: 'review' })).resolves.toEqual({
      sessionId: 'th1',
    })
    expect(store.get('th1')?.machineId).toBe(MACHINE)
    expect(client.chat).toHaveBeenCalledTimes(2)
  })

  it('never sends the first turn to a different project returned by the Host', async () => {
    service.setChatEnabled(MACHINE, true)
    client.chat.mockResolvedValueOnce({ thread: { id: 'wrong-root', cwd: '/foreign' } })
    await expect(
      service.createSession({ ref, harness: 'codex', text: 'private' }),
    ).rejects.toThrow()
    expect(client.chat).toHaveBeenCalledTimes(1)
    expect(store.get('wrong-root')).toBeNull()
  })

  it('preserves orphaned legacy notes without assigning them to a later Host', () => {
    store.annotate('shared', { annotation: 'orphaned note' })
    const reopened = new CodexHostSessionStore(directory)
    reopened.upsert({
      id: 'shared',
      machineId: MACHINE,
      workspacePath: ref.path,
      harness: 'codex',
      title: 'new',
      createdAt: 1,
      updatedAt: 1,
    })
    expect(new CodexHostSessionStore(directory).get('shared')?.annotation).toBeUndefined()
    expect(
      readFileSync(join(directory, 'codexhost', 'session-notes.json.v1.bak'), 'utf8'),
    ).toContain('orphaned note')
  })

  it('renames, annotates, archives and removes a session only in Studio', async () => {
    service.setChatEnabled(MACHINE, true)
    const session = await service.createSession({ ref, harness: 'codex', text: 'hi' })
    client.chat.mockClear()
    service.updateSession({ sessionId: session.id, title: 'Plan', annotation: 'mine' })
    service.updateSession({ sessionId: session.id, archived: true })
    // Survives a restart, and an older Studio can still parse the strict index.
    const reopened = new CodexHostSessionStore(directory).get(session.id)
    expect(reopened).toMatchObject({ title: 'Plan', annotation: 'mine' })
    expect(reopened?.archivedAt).toBeGreaterThan(0)
    const index = readFileSync(join(directory, 'codexhost', 'sessions.json'), 'utf8')
    expect(index).not.toMatch(/annotation|archivedAt|Plan/)
    expect(statSync(join(directory, 'codexhost', 'session-notes.json')).mode & 0o777).toBe(0o600)
    store.touch(session.id)
    service.updateSession({ sessionId: session.id, archived: false, annotation: '' })
    expect(store.get(session.id)?.archivedAt).toBeUndefined()
    expect(store.get(session.id)?.annotation).toBeUndefined()

    service.removeSession(session.id)
    expect((await service.listWorkspace(ref)).sessions).toEqual([])
    expect(new CodexHostSessionStore(directory).list(MACHINE, ref.path)).toEqual([])
    // Notes do not depend on the index: they survive for Threads it does not hold.
    store.annotate('elsewhere', { annotation: 'kept' })
    store.forget(session.id)
    const notes = readFileSync(join(directory, 'codexhost', 'session-notes.json'), 'utf8')
    expect(notes).toContain('kept')
    expect(notes).not.toContain(session.id)
    expect(client.chat).not.toHaveBeenCalled()
  })

  it('persists seenTurnId in session-notes across restarts without inheriting across handoff', async () => {
    service.setChatEnabled(MACHINE, true)
    const session = await service.createSession({ ref, harness: 'codex', text: 'hi' })
    expect(session.seenTurnId).toBe('')
    expect(new CodexHostSessionStore(directory).get(session.id)?.seenTurnId).toBe('')

    const updated = service.updateSession({ sessionId: session.id, seenTurnId: 'turn-1' })
    expect(updated.seenTurnId).toBe('turn-1')
    const reopened = new CodexHostSessionStore(directory)
    expect(reopened.get(session.id)?.seenTurnId).toBe('turn-1')
    expect(readFileSync(join(directory, 'codexhost', 'sessions.json'), 'utf8')).not.toContain(
      'seenTurnId',
    )

    // Handed-off segments keep independent read cursors instead of inheriting the predecessor's turn ID.
    const { seenTurnId: _ignored, ...base } = session
    const handedOff = reopened.withNotes({ ...base, id: 'next-segment', title: 'Next' }, [
      sessionKey(session),
    ])
    expect(handedOff.seenTurnId).toBeUndefined()

    // sendMessage must check fresh persisted state after startTurn instead of clobbering a concurrent seenTurnId.
    store.forget(session.id)
    store.upsert({ ...base, id: 'ext-1' })
    const extKey = sessionKey({ ...base, id: 'ext-1' })
    client.snapshot.mockResolvedValueOnce({
      thread: { id: 'ext-1', cwd: ref.path, title: 'ext' },
      turnsPage: { data: [] },
    })
    client.chat.mockImplementationOnce(async () => {
      service.updateSession({ sessionId: extKey, seenTurnId: 'prev-turn' })
      return { turn: { id: 'turn-2' } }
    })
    await service.sendMessage({ sessionId: extKey, text: 'follow-up' })
    expect(store.get(extKey)?.seenTurnId).toBe('prev-turn')

    // readSession returns the latest persisted seenTurnId even if annotated while snapshot is in flight.
    client.snapshot.mockImplementationOnce(async () => {
      service.updateSession({ sessionId: extKey, seenTurnId: 'turn-2' })
      return {
        thread: { id: 'ext-1', cwd: ref.path, title: 'ext' },
        turnsPage: { data: [] },
      }
    })
    const read = await service.readSession(extKey, false, false)
    expect(read.session.seenTurnId).toBe('turn-2')
  })

  it('refuses to start an AI until chat is enabled for the machine', async () => {
    await expect(service.createSession({ ref, harness: 'codex', text: 'hi' })).rejects.toThrow(
      '还没有开启对话',
    )
    expect(client.chat).not.toHaveBeenCalled()
    expect((await service.listWorkspace(ref)).chatEnabled).toBe(false)
  })

  it('sends images as data-URL input and refuses them for runtimes not known to take images', async () => {
    service.setChatEnabled(MACHINE, true)
    const image = {
      id: 'img1',
      name: 'a.png',
      mediaType: 'image/png' as const,
      data: 'iVBORw0K',
      size: 6,
    }
    const session = await service.createSession({
      ref,
      harness: 'codex',
      text: '',
      images: [image],
    })
    expect(client.chat).toHaveBeenNthCalledWith(
      2,
      'turn/start',
      expect.objectContaining({
        input: [{ type: 'image', url: 'data:image/png;base64,iVBORw0K' }],
      }),
    )
    expect(session.title).toBe('图片')
    expect(session.turnId).toBe('t1')
    client.snapshot.mockResolvedValue({
      cursor: { epoch: 'e1', sequence: 4 },
      turnsPage: { data: [] },
    })
    await expect(
      service.sendMessage({ sessionId: 'th1', text: '看图', images: [image] }),
    ).resolves.toEqual({ turnId: 't1' })
    expect(client.chat).toHaveBeenLastCalledWith(
      'turn/start',
      expect.objectContaining({
        input: [
          { type: 'text', text: expect.stringMatching(/^看图\n[\s\S]*\.cache\/agent-artifacts\//) },
          { type: 'image', url: 'data:image/png;base64,iVBORw0K' },
        ],
      }),
    )
    client.chat.mockClear()
    await expect(
      service.createSession({ ref, harness: 'opencode', text: 'x', images: [image] }),
    ).rejects.toThrow('暂不支持发送图片')
    expect(client.chat).not.toHaveBeenCalled()
    await expect(service.sendMessage({ sessionId: 'th1', text: ' ' })).rejects.toThrow('不能为空')
  })

  it('rebuilds scoped previews from history and binds path-only echoes to the original send', async () => {
    service.setChatEnabled(MACHINE, true)
    const data =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
    const png = 'data:image/png;base64,' + data
    const gif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
    const session = await service.createSession({
      ref,
      harness: 'codex',
      text: '',
      images: [
        {
          id: 'img',
          name: 'sent.png',
          mediaType: 'image/png',
          size: Buffer.from(data, 'base64').length,
          data,
        },
      ],
    })
    const key = sessionKey(session)
    const user = (id: string, ...content: unknown[]) => ({ id, type: 'userMessage', content })
    const file = { type: 'localImage', path: '/h/.codex/attachments/a.png' }
    const turn = (id: string, ...items: unknown[]) => ({ id, status: 'completed', items })
    const old = turn(
      't0',
      user('u', { type: 'image', url: gif }, file, { type: 'image', url: png }),
    )
    client.snapshot.mockResolvedValue({
      turnsPage: {
        data: [turn('t2', user('u', file)), turn('t1', user('u', file), user('extra', file)), old],
      },
    })
    const view = await service.readSession(key)
    const [history, sent, another] = view.turns
    const original = history.items[0]
    if (original.kind !== 'user') throw Error('missing user')
    const [first, missing, last] = original.imageAssetIds!
    expect(missing).toBeNull()
    expect(service.readMessageImage(key, first!)).toBe(gif)
    expect(service.readMessageImage(key, last!)).toBe(png)
    expect(
      service.readMessageImage(sessionKey({ ...session, workspacePath: '/other' }), last!),
    ).toBeUndefined()
    expect(sent.items[0]).toMatchObject({ images: 1, imageAssetIds: [last] })
    expect(sent.items[1]).not.toHaveProperty('imageAssetIds')
    expect(another.items[0]).not.toHaveProperty('imageAssetIds')
    expect(JSON.stringify(view)).not.toMatch(/base64|attachments|sent.png/)
    expect(JSON.stringify(store.list(MACHINE, ref.path))).not.toMatch(/base64|imageAssetIds/)
    service.credentialsChanged(MACHINE)
    expect(service.readMessageImage(key, last!)).toBeUndefined()
    client.call.mockImplementation(async (method: string) =>
      method === 'thread/read' ? { thread: { status: { type: 'notLoaded' } } } : { data: [old] },
    )
    expect((await service.readSession(key)).turns[0].items[0]).toEqual(original)
    expect(service.readMessageImage(key, last!)).toBe(png)
    service.removeSession(key)
    expect(service.readMessageImage(key, last!)).toBeUndefined()
  })

  it('only restores a path-only preview after an ambiguous send has one exact receipt', async () => {
    service.setChatEnabled(MACHINE, true)
    const key = sessionKey(await service.createSession({ ref, harness: 'codex', text: 'start' }))
    const data = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
    client.snapshot.mockResolvedValue({ turnsPage: { data: [] } })
    client.chat.mockRejectedValueOnce(new CodexHostError('timeout', 'lost'))
    await expect(
      service.sendMessage({
        sessionId: key,
        text: '',
        images: [
          {
            id: 'i',
            name: 'a.gif',
            mediaType: 'image/gif',
            data,
            size: Buffer.from(data, 'base64').length,
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'DELIVERY_UNKNOWN' })
    const clientId = client.chat.mock.calls.at(-1)![1].clientUserMessageId
    const turn = (id: string) => ({
      id,
      status: 'completed',
      items: [
        {
          id: 'u',
          type: 'userMessage',
          clientId,
          content: [{ type: 'localImage', path: 'host-only' }],
        },
      ],
    })
    client.snapshot.mockResolvedValueOnce({ turnsPage: { data: [turn('a'), turn('b')] } })
    const ambiguous = await service.readSession(key)
    expect(ambiguous.delivery?.state).toBe('unknown')
    for (const row of ambiguous.turns) expect(row.items[0]).not.toHaveProperty('imageAssetIds')
    client.snapshot.mockResolvedValueOnce({ turnsPage: { data: [turn('b')] } })
    const confirmed = await service.readSession(key)
    expect(confirmed.delivery?.state).toBe('accepted')
    expect(confirmed.turns[0].items[0]).toMatchObject({
      imageAssetIds: [expect.stringMatching(/\.gif$/)],
    })
  })

  it('never loads remote URLs, paths, unsupported or oversized images into the preview', async () => {
    service.setChatEnabled(MACHINE, true)
    const session = await service.createSession({ ref, harness: 'codex', text: 'hello' })
    const invalid = [
      'https://example.org/test.png',
      'file:///test.jpg',
      'data:image/svg+xml;base64,PHN2Zy8+',
      'data:image/png;base64,AQID',
      'data:image/png;base64,' + Buffer.alloc(6 * 1024 * 1024).toString('base64'),
    ]
    client.snapshot.mockResolvedValue({
      turnsPage: {
        data: [
          {
            id: 't',
            status: 'completed',
            items: [
              {
                id: 'u',
                type: 'userMessage',
                content: invalid.map((url) => ({ type: 'image', url })),
              },
            ],
          },
        ],
      },
    })
    const view = await service.readSession(sessionKey(session))
    expect(view.turns[0].items[0]).toEqual({ kind: 'user', id: 'u', text: '', images: 5 })
  })

  it('shows only the typed words and an image count for a file-wrapped image message', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'hi' })
    client.snapshot.mockResolvedValue({
      cursor: { epoch: 'e1', sequence: 1 },
      turnsPage: {
        data: [
          {
            id: 't1',
            status: 'completed',
            items: [
              {
                id: 'u',
                type: 'userMessage',
                content: [
                  {
                    type: 'text',
                    text: '# Files mentioned by the user:\n\n## a.png: /h/.codex/attachments/a.png\nImage attachment: true\n\n## My request:\n什么颜色？',
                  },
                  { type: 'localImage', path: '/h/.codex/attachments/a.png' },
                ],
              },
            ],
          },
        ],
      },
    })
    const view = await service.readSession('th1')
    expect(view.turns[0]?.items[0]).toEqual({
      kind: 'user',
      id: 'u',
      text: '什么颜色？',
      images: 1,
    })
  })

  it.each(['full', 'auto', 'strict'] as const)(
    'keeps normal %s transport, attachments, and binds exactly once on the accepted first capability turn',
    async (mode) => {
      service.setChatEnabled(MACHINE, true)
      permissionModeOverride = mode
      const binding = { capabilityId: 'cards', mode: 'design' as const }
      const commit = vi.fn(async () => {})
      const remotePrompt = vi.fn(async (_ref: RemoteWorkspaceRef, _id: string, text: string) =>
        capabilityPrompt(text, { ...binding, name: 'Cards', instructionsHash: null }),
      )
      service['options'].capabilities = {
        captureBinding: async () => ({ binding, check: () => {}, commit }),
        remotePrompt,
      }
      const session = await service.createSession({
        ref,
        harness: 'codex',
        capability: binding,
        text: '看看',
        terminalSelections: ['terminal'],
        images: [{ id: 'img1', name: 'a.png', mediaType: 'image/png', data: 'iVBORw0K', size: 6 }],
      })
      expect(commit).toHaveBeenCalledExactlyOnceWith(sessionKey(session))
      expect(client.chat).toHaveBeenNthCalledWith(1, 'thread/start', { cwd: ref.path })
      const wire = client.chat.mock.calls.at(-1)![1]
      expect(wire.input[0].text).toContain('terminal')
      expect(wire.input[0].text).toContain('定制模式')
      expect(userRequest(wire.input[0].text)).toBe('看看')
      expect(wire.input[1].type).toBe('image')
      expect(wire).not.toHaveProperty('permissions')
      expect(wire).not.toHaveProperty('approvalPolicy')
      permissionModeOverride = mode === 'strict' ? 'full' : 'strict'
      client.snapshot.mockResolvedValue({
        cursor: { epoch: 'e1', sequence: 4 },
        turnsPage: { data: [] },
      })
      await service.sendMessage({ sessionId: sessionKey(session), text: '再来' })
      expect(userRequest(client.chat.mock.calls.at(-1)![1].input[0].text)).toBe('再来')
      expect(remotePrompt).toHaveBeenCalledTimes(2)
      expect(commit).toHaveBeenCalledTimes(1)
    },
  )
  it('keeps the Host chat gate and never binds rejected first messages', async () => {
    const binding = { capabilityId: 'cards', mode: 'work' as const }
    const commit = vi.fn(async () => {})
    service['options'].capabilities = {
      captureBinding: async () => ({ binding, check: () => {}, commit }),
      remotePrompt: async (_ref, _id, text) => text,
    }
    const create = () =>
      service.createSession({ ref, harness: 'codex', text: 'hi', capability: binding })
    await expect(create()).rejects.toThrow()
    expect(client.chat).not.toHaveBeenCalled()
    service.setChatEnabled(MACHINE, true)
    client.chat
      .mockResolvedValueOnce({ thread: { id: 'th1' } })
      .mockRejectedValueOnce(Error('rejected'))
    await expect(create()).rejects.toThrow()
    expect(commit).not.toHaveBeenCalled()
  })
  it('creates a session on the workspace path, indexes it and starts the first turn', async () => {
    service.setChatEnabled(MACHINE, true)
    const session = await service.createSession({ ref, harness: 'codex', text: '写一个文件' })
    expect(client.call).not.toHaveBeenCalled()
    expect(client.chat).toHaveBeenNthCalledWith(1, 'thread/start', { cwd: '/w/proj' })
    expect(client.chat).toHaveBeenNthCalledWith(
      2,
      'turn/start',
      expect.objectContaining({
        threadId: 'th1',
        input: [
          {
            type: 'text',
            text: expect.stringMatching(/^写一个文件\n[\s\S]*\.cache\/agent-artifacts\//),
          },
        ],
      }),
    )
    expect(session).toMatchObject({ id: 'th1', title: '写一个文件', harness: 'codex' })
    expect((await service.listWorkspace(ref)).sessions.map((item) => item.id)).toEqual(['th1'])
    expect(service.studioScopeThread(ref)).toBe('th1')
    expect(statSync(join(directory, 'codexhost', 'sessions.json')).mode & 0o777).toBe(0o600)
  })

  it('titles an attachment-only session by file name and still sends the full text', async () => {
    service.setChatEnabled(MACHINE, true)
    const text = withMessageParts({
      body: '',
      refs: [],
      files: [{ id: 1, text: '日志\n'.repeat(40) }],
    })
    const session = await service.createSession({ ref, harness: 'codex', text })
    expect(session.title).toBe('粘贴文本.txt')
    expect(client.chat).toHaveBeenCalledWith(
      'turn/start',
      expect.objectContaining({ input: [{ type: 'text', text: expect.stringContaining(text) }] }),
    )
  })

  const steer = {
    ref,
    sessionId: 'th1',
    turnId: 't1',
    epoch: 'e1',
    content: '只看登录',
    messageId: 'f7bd09ac-b7e9-49b8-97ce-083c77f206f3',
  }
  it('checks ownership, machine consent and epoch before sending one correction, without answering approvals', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'A' })
    await service.readSession('th1')
    client.chat.mockClear().mockResolvedValue({ turnId: 't1' })
    await expect(
      service.steer({ ...steer, ref: { ...ref, path: '/other' } }),
    ).rejects.toMatchObject({ code: 'STALE' })
    await expect(service.steer({ ...steer, turnId: 'old' })).rejects.toMatchObject({
      code: 'STALE',
    })
    client.snapshot.mockResolvedValueOnce(approvalSnapshot('e2'))
    await expect(service.steer({ ...steer, messageId: 'wrong-epoch' })).rejects.toMatchObject({
      code: 'STALE',
    })
    service.setChatEnabled(MACHINE, false)
    await expect(service.steer(steer)).rejects.toThrow('开启对话')
    service.setChatEnabled(MACHINE, true)
    expect(await service.steer(steer)).toEqual({ status: 'received' })
    expect(await service.steer(steer)).toEqual({ status: 'received' })
    expect(client.chat).toHaveBeenCalledTimes(1)
    expect(client.chat).toHaveBeenCalledWith('turn/steer', {
      threadId: 'th1',
      expectedTurnId: 't1',
      clientUserMessageId: steer.messageId,
      input: [
        {
          type: 'text',
          text: expect.stringMatching(/^只看登录\n[\s\S]*\.cache\/agent-artifacts\//),
          text_elements: [],
        },
      ],
    })
    expect(client.respond).not.toHaveBeenCalled()
  })
  it('requires strict targeting on external hosts and distinguishes a confirmed replacement', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'antigravity', text: 'A' })
    await service.readSession('th1')
    client.chat.mockClear().mockResolvedValue({ turnId: 't2', delivery: 'newTurn' })
    await expect(service.steer(steer)).rejects.toThrow('锁定')
    expect(client.chat).not.toHaveBeenCalled()
    client.snapshot.mockResolvedValue({
      ...approvalSnapshot(),
      thread: { codexhostSupportsStrictSteer: true },
    })
    expect(await service.steer({ ...steer, messageId: 'next' })).toEqual({
      status: 'received',
      replacementTurnId: 't2',
    })
    expect(client.chat).toHaveBeenCalledWith(
      'turn/steer',
      expect.objectContaining({ codexhostSteerStrictTarget: true, expectedTurnId: 't1' }),
    )
  })
  it('does not convert an uncertain delivery to a queued or replacement message', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'A' })
    await service.readSession('th1')
    client.chat.mockClear().mockResolvedValue({ turnId: 'wrong' })
    expect(await service.steer(steer)).toMatchObject({ status: 'unknown' })
    expect(await service.steer({ ...steer, messageId: 'next' })).toMatchObject({
      status: 'rejected',
    })
    expect(client.chat).toHaveBeenCalledTimes(1)
  })
  it('routes agy through its harness without a permission bypass', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'antigravity', text: 'pong' })
    expect(client.chat).toHaveBeenNthCalledWith(1, 'thread/start', {
      cwd: '/w/proj',
      model: harnessRoute({ harnessId: 'antigravity', permissionModeId: 'default' }),
    })
  })

  it('inspects all plugins concurrently and expires stalled inspections after eight seconds', async () => {
    vi.useFakeTimers()
    try {
      const plugins = Array.from({ length: 21 }, (_, i) => ({ id: 'plugin-' + i }))
      client.call.mockImplementation(async (method, params, options) => {
        if (method.endsWith('/list')) return { plugins }
        if (params.harnessId === 'plugin-0')
          return new Promise((_, reject) =>
            options.signal.addEventListener('abort', () => reject(new Error('aborted'))),
          )
        return { status: 'ready' }
      })
      const result = service.listHarnesses(MACHINE)
      await vi.advanceTimersByTimeAsync(0)
      expect(client.call).toHaveBeenCalledTimes(22)
      await vi.advanceTimersByTimeAsync(8000)
      const options = await result
      expect(options[1]).toMatchObject({ ready: false, reason: '远端检测超时' })
      expect(options.filter((option) => option.ready)).toHaveLength(21)
    } finally {
      vi.useRealTimers()
    }
  })

  it('distinguishes missing commands and authentication, only enabling Claude after a safe fresh inspection', async () => {
    const harnessId = 'claude-code'
    const plugins = [{ id: harnessId }]
    const responses = [
      { status: 'notInstalled', error: { stage: 'resolve-executable', message: 'private path' } },
      { status: 'error', error: { code: 'authenticationRequired', message: 'private account' } },
      { status: 'ready', permissionModes: { modes: [{ id: 'default', dangerous: true }] } },
      { status: 'ready', permissionModes: { modes: [{ id: 'default' }] } },
    ]
    client.call.mockImplementation(async (method) =>
      method.endsWith('/list') ? { plugins } : responses.shift(),
    )
    expect((await service.listHarnesses(MACHINE))[1]).toMatchObject({
      ready: false,
      reason: '远端 CodexHost 找不到 claude 命令，请检查被控端的 CLI 路径',
    })
    expect(client.call).toHaveBeenLastCalledWith(
      'codexhost/harness/inspect',
      { harnessId },
      expect.anything(),
    )
    expect((await service.listHarnesses(MACHINE, true))[1]).toMatchObject({
      ready: false,
      reason: '请在被控端登录该 CLI 后刷新',
    })
    expect(client.call).toHaveBeenLastCalledWith(
      'codexhost/harness/inspect',
      { harnessId, refresh: true },
      expect.anything(),
    )
    expect((await service.listHarnesses(MACHINE, true))[1]).toMatchObject({
      ready: false,
      reason: '远端默认权限跳过审批',
    })
    expect((await service.listHarnesses(MACHINE, true))[1]).toMatchObject({
      id: harnessId,
      ready: true,
    })
    expect(client.chat).not.toHaveBeenCalled()
  })

  it('retries only invalid refresh parameters, never a failed authentication or timeout', async () => {
    const plugins = [{ id: 'claude-code' }]
    client.call
      .mockResolvedValueOnce({ plugins })
      .mockRejectedValueOnce(
        new CodexHostError('remote-error', 'invalid params', { rpcCode: -32602 }),
      )
      .mockResolvedValueOnce({ status: 'ready' })
    expect((await service.listHarnesses(MACHINE, true))[1].ready).toBe(true)
    expect(client.call.mock.calls.slice(1).map((call) => call[1])).toEqual([
      { harnessId: 'claude-code', refresh: true },
      { harnessId: 'claude-code' },
    ])
    client.call
      .mockClear()
      .mockResolvedValueOnce({ plugins })
      .mockRejectedValueOnce(new CodexHostError('timeout', 'timeout'))
    expect((await service.listHarnesses(MACHINE, true))[1].reason).toBe('远端检测超时')
    expect(client.call).toHaveBeenCalledTimes(2)
    client.call
      .mockClear()
      .mockResolvedValueOnce({ plugins })
      .mockRejectedValueOnce(new CodexHostError('auth', 'auth'))
    await expect(service.listHarnesses(MACHINE, true)).rejects.toThrow()
    expect(client.call).toHaveBeenCalledTimes(2)
  })

  it('discovers only bounded conversation IDs and uses the inspected default on creation', async () => {
    const plugins = [
      { id: 'cursor-cli', name: 'Cursor CLI' },
      { id: 'codex-usage', kind: 'usage' },
      { id: 'bad/id' },
      { id: 'a'.repeat(129) },
      { id: 'missing' },
    ]
    client.call.mockImplementation(async (method: string, { harnessId }: { harnessId?: string }) =>
      method.endsWith('/list')
        ? { plugins }
        : harnessId === 'missing'
          ? { status: 'notInstalled' }
          : {
              status: 'ready',
              permissionModes: { defaultModeId: 'agent', modes: [{ id: 'agent' }] },
            },
    )
    expect(await service.listHarnesses(MACHINE)).toEqual([
      { id: 'codex', name: 'Codex', ready: true, verified: true },
      { id: 'cursor-cli', name: 'Cursor CLI', ready: true, verified: false },
      {
        id: 'missing',
        name: 'missing',
        ready: false,
        verified: false,
        reason: '远端 CodexHost 未找到 CLI',
      },
    ])
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'cursor-cli', text: 'hello' })
    expect(client.chat).toHaveBeenCalledWith('thread/start', {
      cwd: ref.path,
      model: harnessRoute({ harnessId: 'cursor-cli', permissionModeId: 'agent' }),
    })
    // Reload from disk, including a v1 entry written before display names existed.
    store.upsert({
      id: 'old',
      harness: 'antigravity',
      workspacePath: ref.path,
      machineId: MACHINE,
      title: 'old',
      createdAt: 1,
      updatedAt: 1,
    })
    const restored = new CodexHostSessionStore(directory)
    expect(restored.get('old')?.harness).toBe('antigravity')
    expect(restored.get('th1')).toMatchObject({ harness: 'cursor-cli', harnessName: 'Cursor CLI' })
    plugins.splice(0)
    await expect(
      service.createSession({ ref, harness: 'cursor-cli', text: 'again' }),
    ).rejects.toThrow('不支持')
  })

  it.each(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'])(
    'automatically answers %s once across concurrent refreshes in full mode',
    async (method) => {
      fullAccess = true
      service.setChatEnabled(MACHINE, true)
      const snapshot = approvalSnapshot()
      snapshot.interactions[0]!.request.method = method
      client.snapshot.mockResolvedValue(snapshot)
      await service.createSession({ ref, harness: 'codex', text: 'test' })
      const views = await Promise.all([
        service.readSession('th1'),
        service.readSession('th1', false),
      ])
      expect(client.respond).toHaveBeenCalledTimes(1)
      expect(client.respond).toHaveBeenCalledWith({
        threadId: 'th1',
        epoch: 'e1',
        requestId: 'r1',
        result: { decision: 'accept' },
      })
      for (const view of views) {
        expect(view.interactions).toEqual([])
        expect(view.turns[0]?.state).toBe('running')
      }
      // A restarted Host asks anew. Full access still covers it, with the new epoch.
      client.snapshot.mockResolvedValue(approvalSnapshot('e2'))
      await service.readSession('th1')
      await service.readSession('th1')
      expect(client.respond).toHaveBeenCalledTimes(2)
      expect(client.respond).toHaveBeenLastCalledWith(expect.objectContaining({ epoch: 'e2' }))
    },
  )

  function followUp(id = 't2') {
    const base = approvalSnapshot()
    const entry = pluginApproval(7, false)
    return {
      ...base,
      activeTurnId: id,
      turnsPage: {
        data: [
          { ...base.turnsPage.data[0]!, id, startedAt: 2 },
          { id: 't1', status: 'completed', startedAt: 1, items: [] },
        ],
      },
      interactions: [
        {
          ...entry,
          request: { ...entry.request, params: { ...entry.request.params, turnId: id } },
        },
      ],
    }
  }

  async function startClaude() {
    service.setChatEnabled(MACHINE, true)
    client.call.mockResolvedValueOnce({ plugins: [{ id: 'claude-code' }] })
    await service.createSession({ ref, harness: 'claude-code', text: 'delegate' })
  }

  it.each(['allow', 'allowOnce', 'allow_once', 'accept'])(
    'recovers the unknown → Bash sequence with a missing interaction ID and %s',
    async (effect) => {
      fullAccess = true
      await startClaude()
      const snapshot = followUp()
      Object.assign(snapshot.turnsPage.data[1]!, { status: undefined })
      const bash = pluginApproval(71, true)
      bash.request.params.turnId = ''
      Object.assign(bash.interaction, {
        title: 'Bash',
        description: 'Find the supported way to drive the app',
        actions: [
          { id: 'allowForSession', effect: 'allowForSession' },
          { id: 'ok', effect },
          { id: 'deny', effect: 'deny' },
        ],
      })
      client.snapshot.mockResolvedValue({ ...snapshot, activeTurnId: '', interactions: [bash] })
      const view = await service.readSession('th1')
      expect(view.turns.map((t) => t.state)).toEqual(['unknown', 'running'])
      expect(view.activeTurnId).toBe('t2')
      expect(view.interactions).toEqual([])
      expect(client.respond).toHaveBeenCalledWith({
        threadId: 'th1',
        epoch: 'e1',
        requestId: 71,
        result: { action: 'accept', content: { actionId: 'ok' } },
      })
    },
  )

  it('does not borrow a different thread, conflicting turn, or persistent grant', async () => {
    fullAccess = true
    await startClaude()
    const wrong = pluginApproval(1, true)
    wrong.threadId = 'foreign'
    const conflict = pluginApproval(2, true)
    Object.assign(conflict.interaction, { subject: { turnId: 'other' } })
    const permanent = pluginApproval(3, true)
    permanent.interaction.actions = [{ id: 'allowForSession', effect: 'allowForSession' }]
    client.snapshot.mockResolvedValue({
      ...approvalSnapshot(),
      interactions: [wrong, conflict, permanent],
    })
    const view = await service.readSession('th1')
    expect(view.interactions).toEqual([])
    expect(view.approval?.notice).toBeTruthy()
    expect(client.respond).not.toHaveBeenCalled()
  })

  it('routes a plugin command without a turn ID through the broker and respects a denial', async () => {
    fullAccess = true
    await startClaude()
    const entry = pluginApproval(42, true)
    Object.assign(entry.request.params, { turnId: '', input: { command: 'ssh prod' } })
    client.snapshot.mockResolvedValue({ ...approvalSnapshot(), interactions: [entry] })
    authorize.mockResolvedValue({ behavior: 'deny', reason: '生产主机' })
    const view = await service.readSession('th1')
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        permissionMode: 'full',
        operation: expect.objectContaining({
          toolName: 'Bash',
          params: expect.objectContaining({ command: 'ssh prod' }),
        }),
      }),
    )
    expect(client.respond).toHaveBeenCalledWith(
      expect.objectContaining({ result: { action: 'accept', content: { actionId: 'deny' } } }),
    )
    expect(view.approval?.notice).toBe('生产主机')
    expect(view.interactions).toEqual([])
  })

  it('uses an id-only one-shot action while preserving a simultaneous question', async () => {
    fullAccess = true
    await startClaude()
    const approval = pluginApproval(0, true)
    Object.assign(approval.interaction, {
      actions: [{ id: 'allowForSession' }, { id: 'allow_once' }],
    })
    const question = { ...pluginApproval('question', true), kind: 'question' }
    client.snapshot.mockResolvedValue({ ...approvalSnapshot(), interactions: [approval, question] })
    const view = await service.readSession('th1')
    expect(client.respond).toHaveBeenCalledOnce()
    expect(client.respond).toHaveBeenCalledWith(
      expect.objectContaining({
        result: { action: 'accept', content: { actionId: 'allow_once' } },
      }),
    )
    expect(view.interactions.map((item) => item.requestId)).toEqual(['question'])
  })

  it.each(['running', 'waitingApproval', 'waiting-approval', 'inProgress'])(
    'infers the only live %s row with no approval turn ID',
    async (status) => {
      fullAccess = true
      await startClaude()
      const next = followUp()
      next.turnsPage.data[0]!.status = status
      next.interactions[0]!.request.params.turnId = ''
      client.snapshot.mockResolvedValue({ ...next, activeTurnId: '' })
      expect((await service.readSession('th1')).activeTurnId).toBe('t2')
      expect(client.respond).toHaveBeenCalledOnce()
    },
  )

  it.each(['strict', 'full'] as const)(
    'accepts an interaction before its history row after %s',
    async (mode) => {
      permissionModeOverride = mode
      await startClaude()
      permissionModeOverride = 'full'
      const next = followUp()
      next.turnsPage.data.shift()
      Object.assign(next.turnsPage.data[0]!, { status: mode === 'full' ? 'inProgress' : undefined })
      client.snapshot.mockResolvedValue({ ...next, activeTurnId: '' })
      const view = await service.readSession('th1')
      expect(view.activeTurnId).toBe('t2')
      expect(client.respond).toHaveBeenCalledOnce()
    },
  )

  it('only answers an explicit owned request in a mixed snapshot with no live row', async () => {
    fullAccess = true
    await startClaude()
    const other = pluginApproval(1, true)
    other.request.params.turnId = 'other'
    const missing = pluginApproval(2, true)
    missing.request.params.turnId = ''
    const own = pluginApproval(3, true)
    own.request.params.turnId = 't1'
    client.snapshot.mockResolvedValue({
      ...approvalSnapshot(),
      activeTurnId: null,
      turnsPage: { data: [] },
      interactions: [other, missing, own],
    })
    expect((await service.readSession('th1')).activeTurnId).toBe('t1')
    expect(client.respond).toHaveBeenCalledOnce()
    expect(client.respond).toHaveBeenCalledWith(expect.objectContaining({ requestId: 3 }))
  })

  it('responds on the owned turn with only the interaction ID and no live row', async () => {
    fullAccess = true
    await startClaude()
    client.snapshot.mockResolvedValue({
      ...approvalSnapshot(),
      activeTurnId: null,
      turnsPage: { data: [] },
    })
    expect((await service.readSession('th1')).activeTurnId).toBe('t1')
    expect(client.respond).toHaveBeenCalledOnce()
  })

  it.each([true, false])(
    'checks every command form before using the actual native id, production=%s',
    async (production) => {
      fullAccess = true
      await startOwned()
      const snap = structuredApproval({
        command: ' echo ok ',
        input: { command: ['bash', '-lc', production ? 'ssh prod' : 'echo complete'] },
      })
      const item = snap.interactions[0]!.interaction
      Object.assign(item.subject, { command: 'echo display…' })
      Object.assign(item, {
        actions: [
          { id: 'allowForSession', kind: 'allow_once' },
          { id: 'policy-once-7', kind: 'allow_once' },
          { id: 'decline', effect: 'deny' },
        ],
      })
      authorize.mockImplementation(async ({ operation }) => ({
        behavior: operation.params.command === 'ssh prod' ? 'deny' : 'allow',
      }))
      client.snapshot.mockResolvedValue(snap)
      await service.readSession('th1')
      expect(authorize.mock.calls.map(([r]) => r.operation.params.command)).toEqual(
        expect.arrayContaining([
          'echo ok',
          'echo display…',
          production ? 'ssh prod' : 'echo complete',
        ]),
      )
      expect(client.respond).toHaveBeenCalledWith(
        expect.objectContaining({ result: { decision: production ? 'decline' : 'policy-once-7' } }),
      )
    },
  )

  it('shares each parallel response while a second snapshot is in flight', async () => {
    fullAccess = true
    await startClaude()
    let release!: () => void
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    client.respond.mockReturnValueOnce(waiting)
    client.snapshot.mockResolvedValue({
      ...approvalSnapshot(),
      interactions: [pluginApproval(1, true), pluginApproval(2, false)],
    })
    const views = Promise.all([service.readSession('th1'), service.readSession('th1')])
    await vi.waitFor(() => expect(client.respond).toHaveBeenCalledTimes(2))
    release()
    expect((await views).every((v) => !v.interactions.length)).toBe(true)
    expect(client.respond).toHaveBeenCalledTimes(2)
  })

  it.each(['same', 'replaced', 'ended', 'epoch', 'persistent failure'] as const)(
    'only retries a full response after a fresh matching snapshot: %s',
    async (scenario) => {
      fullAccess = true
      await startClaude()
      const snapshot = followUp()
      const fresh = followUp()
      if (scenario === 'replaced')
        Object.assign(fresh.interactions[0]!.interaction, { title: 'Other' })
      if (scenario === 'ended') fresh.interactions = []
      if (scenario === 'epoch') fresh.cursor.epoch = 'new'
      client.snapshot.mockResolvedValueOnce(snapshot).mockResolvedValue(fresh)
      const timeout = new CodexHostError('timeout', 'late')
      if (scenario === 'persistent failure') client.respond.mockRejectedValue(timeout)
      else client.respond.mockRejectedValueOnce(timeout)
      const view = await service.readSession('th1')
      expect(view.interactions).toEqual([])
      expect(client.respond).toHaveBeenCalledTimes(
        scenario === 'persistent failure' ? 3 : scenario === 'same' ? 2 : 1,
      )
      if (scenario === 'same') expect(view.approval?.outcome).toBe('完全访问')
      else expect(view.approval?.notice).toBeTruthy()
    },
  )

  it('recovers on reconnect after both the reply and verification read timed out', async () => {
    fullAccess = true
    await startClaude()
    const timeout = new CodexHostError('timeout', 'connection lost')
    client.snapshot
      .mockResolvedValueOnce(followUp())
      .mockRejectedValueOnce(timeout)
      .mockResolvedValue(followUp())
    client.respond.mockRejectedValueOnce(timeout)
    expect((await service.readSession('th1')).approval?.notice).toBeTruthy()
    expect(client.respond).toHaveBeenCalledOnce()
    const view = await service.readSession('th1')
    expect(view.interactions).toEqual([])
    expect(view.approval?.outcome).toBe('完全访问')
    expect(client.respond).toHaveBeenCalledTimes(2)
  })

  it.each(['full', 'strict'] as const)(
    'preserves the delegating run mode %s across a switch',
    async (delegatedMode) => {
      fullAccess = delegatedMode !== 'full'
      service.setChatEnabled(MACHINE, true)
      client.call.mockResolvedValueOnce({ plugins: [{ id: 'claude-code' }] })
      await service.createSession({
        ref,
        harness: 'claude-code',
        text: 'delegate',
        check: () => {},
        delegatedMode,
      })
      const view = await service.readSession('th1', false, 'delegation')
      expect(view.approval?.mode).toBe(delegatedMode)
      expect(client.respond).toHaveBeenCalledTimes(delegatedMode === 'full' ? 1 : 0)
    },
  )

  it('covers the turn a finished delegation starts in full mode, once', async () => {
    fullAccess = true
    await startClaude()
    client.snapshot.mockResolvedValue(followUp())
    const views = await Promise.all([service.readSession('th1'), service.readSession('th1')])
    expect(client.respond).toHaveBeenCalledOnce()
    expect(client.respond).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 7, result: { action: 'accept', content: {} } }),
    )
    for (const view of views) {
      expect(view.interactions).toEqual([])
      expect(view.approval).toMatchObject({ mode: 'full', owned: true })
    }
  })

  // CodexHost 0.55 stores a turn Claude started by itself under a new ID once it ends.
  function rekeyed(live: string, stored: string[], requestId: number) {
    const snapshot = followUp(live)
    snapshot.turnsPage.data.splice(
      1,
      0,
      ...stored.map((id) => ({ ...snapshot.turnsPage.data[1]!, id, startedAt: 2 })),
    )
    Object.assign(snapshot.interactions[0]!, { requestId })
    return snapshot
  }

  it.each(['idle read between', 'no idle read'])(
    'covers consecutive self-started turns the Host stores under new IDs: %s',
    async (between) => {
      fullAccess = true
      await startClaude()
      const stored: string[] = []
      for (const n of [1, 2, 3]) {
        const snapshot = rekeyed('live-' + n, stored, n)
        client.snapshot.mockResolvedValue(snapshot)
        const view = await service.readSession('th1')
        expect(view.interactions).toEqual([])
        expect(view.approval).toMatchObject({ mode: 'full', owned: true })
        stored.unshift('stored-' + n)
        if (between === 'no idle read') continue
        const ended = rekeyed('live-' + n, stored, n)
        ended.turnsPage.data.shift()
        client.snapshot.mockResolvedValue({ ...ended, activeTurnId: null, interactions: [] })
        await service.readSession('th1')
        expect(service.connectionBusy(MACHINE)).toBe(false)
      }
      expect(client.respond.mock.calls.map(([r]) => r.requestId)).toEqual([1, 2, 3])
    },
  )

  it('covers a follow-up when the previous turn is no longer listed', async () => {
    fullAccess = true
    await startClaude()
    const snapshot = followUp()
    snapshot.turnsPage.data.pop()
    client.snapshot.mockResolvedValue(snapshot)
    expect((await service.readSession('th1')).approval).toMatchObject({ mode: 'full', owned: true })
    expect(client.respond).toHaveBeenCalledOnce()
  })

  it('does not take a just-sent turn for ended before a snapshot has shown it', async () => {
    permissionModeOverride = 'strict'
    await startClaude()
    client.snapshot.mockResolvedValue({
      ...approvalSnapshot(),
      activeTurnId: null,
      turnsPage: { data: [] },
      interactions: [],
    })
    await service.readSession('th1')
    permissionModeOverride = 'full'
    client.snapshot.mockResolvedValue({ ...approvalSnapshot(), interactions: [] })
    expect((await service.readSession('th1')).approval).toMatchObject({
      mode: 'strict',
      owned: true,
    })
  })

  it('releases a stopped self-started turn stored under a new ID, and covers the next one', async () => {
    fullAccess = true
    await startClaude()
    client.snapshot.mockResolvedValue({ ...rekeyed('live-1', [], 1), interactions: [] })
    await service.readSession('th1')
    await service.interrupt({ ref, sessionId: 'th1', turnId: 'live-1', epoch: 'e1' })
    client.snapshot.mockResolvedValue(rekeyed('live-1', [], 1))
    expect((await service.readSession('th1')).approval?.outcome).toBe('未自动应答：本轮正在停止')
    expect(client.respond).not.toHaveBeenCalled()
    const ended = rekeyed('live-1', ['stored-1'], 1)
    ended.turnsPage.data.shift()
    client.snapshot.mockResolvedValue({ ...ended, activeTurnId: null, interactions: [] })
    await service.readSession('th1')
    expect(service.connectionBusy(MACHINE)).toBe(false)
    client.snapshot.mockResolvedValue(rekeyed('live-2', ['stored-1'], 2))
    await service.readSession('th1')
    expect(client.respond).toHaveBeenCalledOnce()
  })

  it.each([
    ['auto', '本轮未绑定完全访问'],
    ['archived', '会话已归档、未开启对话或仅供查看'],
  ])('reports why a turn was not covered: %s', async (reason, text) => {
    fullAccess = reason !== 'auto'
    await startClaude()
    const snapshot = followUp()
    if (reason === 'archived') service.updateSession({ sessionId: 'th1', archived: true })
    client.snapshot.mockResolvedValue(snapshot)
    expect((await service.readSession('th1')).approval).toMatchObject({
      owned: false,
      outcome: '未自动应答：' + text,
    })
  })

  it.each(['strict', 'auto'] as const)(
    'honors the next full turn after an unknown %s turn',
    async (mode) => {
      permissionModeOverride = mode
      await startClaude()
      permissionModeOverride = 'full'
      client.snapshot.mockResolvedValue({
        ...approvalSnapshot(),
        interactions: [pluginApproval('manual', false)],
      })
      expect((await service.readSession('th1')).interactions).toHaveLength(1)
      expect(client.respond).not.toHaveBeenCalled()
      const snapshot = followUp()
      Object.assign(snapshot.turnsPage.data[1]!, { status: undefined })
      client.snapshot.mockResolvedValue(snapshot)
      const view = await service.readSession('th1')
      expect(view.approval).toMatchObject({ mode: 'full', owned: true })
      expect(view.interactions).toEqual([])
      expect(client.respond).toHaveBeenCalledOnce()
    },
  )

  it('covers a follow-up when the Host cannot tell how the previous turn ended', async () => {
    fullAccess = true
    await startClaude()
    const snapshot = followUp()
    // The read that would have retired t1 was missed, so t2 is the first thing seen after it.
    Object.assign(snapshot.turnsPage.data[1]!, { codexhostTurnOutcome: { status: 'unknown' } })
    client.snapshot.mockResolvedValue(snapshot)
    const view = await service.readSession('th1')
    expect(view.turns[0]?.state).toBe('unknown')
    expect(view.interactions).toEqual([])
    expect(view.approval).toMatchObject({ mode: 'full', owned: true })
    expect(client.respond).toHaveBeenCalledOnce()
  })

  it.each([undefined, 'running', 'inProgress'])(
    'honors a new live turn without claiming success for status %s',
    async (status) => {
      fullAccess = true
      await startClaude()
      const snapshot = followUp()
      Object.assign(snapshot.turnsPage.data[1]!, {
        status,
        ...(status === 'inProgress' ? { codexhostTurnOutcome: { status: 'unknown' } } : {}),
      })
      client.snapshot.mockResolvedValue(snapshot)
      const view = await service.readSession('th1')
      expect(view.approval?.owned).toBe(true)
      expect(client.respond).toHaveBeenCalledOnce()
      expect(view.interactions).toEqual([])
      expect(view.turns[0]?.state).toBe(status === 'inProgress' ? 'running' : 'unknown')
    },
  )

  it.each(['strict', 'auto', 'unset', 'chat off', 'epoch', 'restart'] as const)(
    'binds a follow-up at its first eligible read: %s',
    async (first) => {
      fullAccess = true
      await startClaude()
      const snapshot = followUp()
      client.snapshot.mockResolvedValue({ ...snapshot, interactions: [] })
      if (first === 'unset') permissionModeOverride = undefined
      else if (first === 'chat off') {
        permissionModeOverride = 'strict'
        service.setChatEnabled(MACHINE, false)
      } else permissionModeOverride = first === 'auto' ? 'auto' : 'strict'
      await service.readSession('th1')
      permissionModeOverride = 'full'
      if (first === 'chat off') service.setChatEnabled(MACHINE, true)
      if (first === 'epoch') snapshot.cursor.epoch = 'e2'
      if (first === 'restart') {
        service.dispose()
        service = new CodexHostSessionService(service['options'])
      }
      client.snapshot.mockResolvedValue(snapshot)
      const locked = first === 'strict' || first === 'auto'
      expect((await service.readSession('th1')).approval?.owned).toBe(!locked)
      expect(client.respond).toHaveBeenCalledTimes(locked ? 0 : 1)
    },
  )

  it.each(['thread not loaded', 'thread not found', 'Studio restart', 'lost ACK', 'unmatched ACK'])(
    'retains participation only for a transient external thread error: %s',
    async (message) => {
      fullAccess = true
      service.setChatEnabled(MACHINE, true)
      client.call.mockImplementation(async (method: string) =>
        method === 'thread/list'
          ? {
              data: [
                {
                  id: 'th1',
                  cwd: ref.path,
                  preview: 'external',
                  createdAt: 1,
                  updatedAt: 1,
                  modelProvider: 'codexhost',
                },
              ],
            }
          : { threads: [{ threadId: 'th1', harnessId: 'claude-code' }] },
      )
      await service.listWorkspace(ref)
      client.snapshot.mockResolvedValueOnce({ activeTurnId: null, turnsPage: { data: [] } })
      if (message.endsWith('ACK')) {
        client.chat.mockRejectedValueOnce(new CodexHostError('timeout', 'offline'))
        await expect(
          service.sendMessage({ sessionId: 'th1', text: 'continue' }),
        ).rejects.toMatchObject({ code: 'DELIVERY_UNKNOWN' })
        const messageId = client.chat.mock.calls.at(-1)![1].clientUserMessageId
        service.dispose()
        service = new CodexHostSessionService({
          ...service['options'],
          store: new CodexHostSessionStore(directory),
        })
        await service.listWorkspace(ref)
        const snapshot = followUp()
        Object.assign(snapshot.turnsPage.data[1]!, {
          items: [
            { type: 'userMessage', clientId: message === 'lost ACK' ? messageId : 'unrelated' },
          ],
        })
        client.snapshot.mockResolvedValue(snapshot)
        expect((await service.readSession('th1')).approval?.owned).toBe(message === 'lost ACK')
        expect(client.respond).toHaveBeenCalledTimes(message === 'lost ACK' ? 1 : 0)
        return
      }
      await service.sendMessage({ sessionId: 'th1', text: 'continue' })
      expect(store.get('th1')).toBeNull()
      client.snapshot.mockResolvedValueOnce({ ...approvalSnapshot(), interactions: [] })
      expect((await service.readSession('th1')).activeTurnId).toBe('t1')
      expect(service.connectionBusy(MACHINE)).toBe(true)
      if (message === 'Studio restart') {
        service.dispose()
        service = new CodexHostSessionService({
          ...service['options'],
          store: new CodexHostSessionStore(directory),
        })
        await service.listWorkspace(ref)
      } else {
        client.snapshot.mockRejectedValueOnce(new CodexHostError('remote-error', message))
        await service.readSession('th1')
      }
      expect(service.connectionBusy(MACHINE)).toBe(false)
      client.snapshot.mockResolvedValue(followUp())
      const recovered = message !== 'thread not found'
      expect((await service.readSession('th1')).approval?.owned).toBe(recovered)
      expect(client.respond).toHaveBeenCalledTimes(recovered ? 1 : 0)
    },
  )

  describe('background turn recovery', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })
    const tick = (ms = 250) => vi.advanceTimersByTimeAsync(ms)
    async function connect() {
      let push!: (event: object) => void
      let sequence = 0
      client.openEvents.mockImplementation(
        async () =>
          new ReadableStream({
            start(controller) {
              push = (event) =>
                controller.enqueue(
                  new TextEncoder().encode(
                    JSON.stringify({ ...event, cursor: { epoch: 'e1', sequence: ++sequence } }) +
                      '\n',
                  ),
                )
              push({ type: 'hello' })
            },
          }),
      )
      service.watch([MACHINE], [ref])
      await tick()
      return (method: string) =>
        push(
          method === 'reset'
            ? { type: 'hello', reset: true }
            : { type: 'changed', threadId: 'th1', method },
        )
    }

    it.each(['success', 'revoked', 'exhausted'])(
      'recovers lost reply and verification without more events: %s',
      async (scenario) => {
        fullAccess = true
        await startClaude()
        const failure = new CodexHostError('timeout', 'offline')
        client.snapshot
          .mockResolvedValueOnce(followUp())
          .mockRejectedValueOnce(failure)
          .mockResolvedValue(followUp())
        client.respond.mockRejectedValueOnce(failure)
        if (scenario === 'exhausted') client.respond.mockRejectedValue(failure)
        await service.readSession('th1')
        expect(client.respond).toHaveBeenCalledOnce()
        if (scenario === 'revoked') service.setChatEnabled(MACHINE, false)
        await tick(30000)
        expect(client.respond).toHaveBeenCalledTimes(
          scenario === 'success' ? 2 : scenario === 'revoked' ? 1 : 3,
        )
        expect(client.snapshot.mock.calls.length).toBeLessThanOrEqual(4)
      },
    )

    it.each(['inProgress', 'running', 'waiting-approval', 'waitingApproval'])(
      'bounds unattended handoff recovery after a strict turn with status %s',
      async (status) => {
        const settles = status.startsWith('waiting')
        permissionModeOverride = 'strict'
        await startClaude()
        permissionModeOverride = 'full'
        const stale = followUp()
        stale.turnsPage.data[1]!.status = status
        client.snapshot.mockResolvedValueOnce(stale).mockResolvedValue(settles ? followUp() : stale)
        await service.readSession('th1')
        expect(client.respond).not.toHaveBeenCalled()
        await tick(30000)
        expect(client.respond).toHaveBeenCalledTimes(settles ? 1 : 0)
        expect(client.snapshot).toHaveBeenCalledTimes(settles ? 2 : 3)
      },
    )

    it.each([
      'unknown',
      'completed',
      'interrupted',
      'timeout',
      'rejected',
      'missing receipt',
      'same turn',
    ] as const)('defers a racing follow-up and reads again after steer: %s', async (result) => {
      permissionModeOverride = 'strict'
      await startClaude()
      client.snapshot.mockResolvedValue({
        ...approvalSnapshot(),
        thread: { id: 'th1', codexhostSupportsStrictSteer: true },
        interactions: [],
      })
      await connect()
      permissionModeOverride = 'full'
      let settle!: (result: object) => void
      client.chat.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settle = (value) => (value instanceof Error ? reject(value) : resolve(value))
          }),
      )
      const pending = service.steer(steer)
      await tick(0)
      const next = followUp()
      if (result === 'unknown')
        Object.assign(next.turnsPage.data[1]!, { codexhostTurnOutcome: { status: 'unknown' } })
      if (result === 'interrupted') next.turnsPage.data[1]!.status = 'interrupted'
      client.snapshot.mockResolvedValue(next)
      await service.readSession('th1')
      expect(client.respond).not.toHaveBeenCalled()
      client.snapshot.mockClear()
      const replacement = ['unknown', 'completed', 'interrupted'].includes(result)
      if (result === 'timeout' || result === 'rejected')
        settle(new CodexHostError(result === 'timeout' ? 'timeout' : 'incompatible', result))
      else if (result === 'missing receipt') settle({})
      else
        settle(
          replacement
            ? { turnId: 't2', delivery: 'newTurn' }
            : { turnId: 't1', delivery: 'activeTurn' },
        )
      await pending
      await tick()
      expect(client.snapshot).toHaveBeenCalledOnce()
      expect(client.respond).toHaveBeenCalledTimes(replacement ? 0 : 1)
      expect((await service.readSession('th1')).approval?.mode).toBe(
        replacement ? 'strict' : 'full',
      )
    })

    it.each(['timeout', 'unreachable', 'rate-limited', 'auth'] as const)(
      'bounds background retries: %s',
      async (code) => {
        fullAccess = true
        await startClaude()
        client.snapshot.mockRejectedValue(new CodexHostError(code, code))
        await connect()
        await tick(30000)
        const transient = code === 'timeout' || code === 'unreachable'
        expect(client.snapshot).toHaveBeenCalledTimes(transient ? 3 : 1)
        expect(client.respond).not.toHaveBeenCalled()
      },
    )

    it.each(['recover', 'read', 'revoke'])('stops a retry after %s', async (action) => {
      fullAccess = true
      await startClaude()
      client.snapshot
        .mockRejectedValueOnce(new CodexHostError('timeout', 'lost'))
        .mockResolvedValue(followUp())
      await connect()
      await tick(500)
      expect(client.snapshot).toHaveBeenCalledOnce()
      if (action === 'read') await service.readSession('th1')
      if (action === 'revoke') service.setChatEnabled(MACHINE, false)
      await tick(10000)
      expect(client.snapshot).toHaveBeenCalledTimes(action === 'revoke' ? 1 : 2)
      expect(client.respond).toHaveBeenCalledTimes(action === 'revoke' ? 0 : 1)
    })

    it('recovers four approvals once after missing the terminal read of a Host-started turn', async () => {
      fullAccess = true
      await startClaude()
      client.snapshot.mockResolvedValue({ ...approvalSnapshot(), interactions: [] })
      const push = await connect()
      client.snapshot.mockResolvedValue({ ...followUp(), interactions: [] })
      push('turn/started')
      await tick()
      expect(service['runtime'](sessionKey(store.get('th1')!)).automaticTurn?.id).toBe('t2')
      client.snapshot.mockRejectedValueOnce(new CodexHostError('timeout', 'missed end'))
      push('turn/completed')
      await tick()
      const next = followUp('t3')
      Object.assign(next.turnsPage.data[1]!, {
        id: 't2',
        codexhostTurnOutcome: { status: 'unknown' },
      })
      next.interactions = [1, 2, 3, 4].map((requestId) => ({ ...next.interactions[0]!, requestId }))
      client.snapshot
        .mockRejectedValueOnce(new CodexHostError('unreachable', 'missed approvals'))
        .mockResolvedValue(next)
      push('turn/started')
      push('mcpServer/elicitation/request')
      await tick()
      await tick(10000)
      expect(client.respond.mock.calls.map(([r]) => r.requestId)).toEqual([1, 2, 3, 4])
      expect((await service.readSession('th1')).interactions).toEqual([])
      expect(client.respond).toHaveBeenCalledTimes(4)
    })

    it.each(['lag', 'reconnect'])(
      'uses directory activity after %s without probing idle threads',
      async (reason) => {
        fullAccess = true
        await startClaude()
        store.upsert({ ...store.get('th1')!, id: 'idle' })
        let active = false
        client.call.mockImplementation(async (method: string) => {
          if (method === 'thread/list')
            return {
              data: ['th1', 'idle', 'external'].map((id) => ({
                id,
                cwd: ref.path,
                preview: id,
                createdAt: 1,
                updatedAt: 1,
                status: { type: active && id !== 'idle' ? 'active' : 'idle' },
              })),
            }
          return { plugins: [] }
        })
        await service.listWorkspace(ref)
        client.snapshot.mockResolvedValue({ ...followUp(), activeTurnId: null, interactions: [] })
        const push = await connect()
        expect(service.connectionBusy(MACHINE)).toBe(false)
        client.snapshot.mockClear().mockResolvedValue(followUp())
        active = true
        if (reason === 'lag') for (let i = 0; i < 20; i++) push('reset')
        else {
          service.watch([])
          await connect()
        }
        await tick(4000)
        // The trailing resync now sees an owned turn. Neither pass may probe idle or external rows.
        expect(client.snapshot.mock.calls.map(([id]) => id)).toEqual(
          reason === 'lag' ? ['th1', 'th1'] : ['th1'],
        )
        expect(client.respond).toHaveBeenCalledOnce()
      },
    )
  })

  it.each(['auto', 'chat off', 'archived', 'only viewed', 'review'])(
    'does not answer an ineligible follow-up: %s',
    async (reason) => {
      fullAccess = reason !== 'auto'
      await startClaude()
      const snapshot = followUp()
      if (reason === 'chat off') service.setChatEnabled(MACHINE, false)
      if (reason === 'archived') service.updateSession({ sessionId: 'th1', archived: true })
      if (reason === 'only viewed') {
        const session = store.get('th1')!
        store.annotate(sessionKey(session), {
          participation: undefined,
          seenTurnId: 'old',
          annotation: 'seen',
        })
        service.dispose()
        vi.spyOn(store, 'get').mockReturnValue(null)
        service = new CodexHostSessionService({
          permissionMode: () => 'full',
          connections: { list: () => [], get: () => connection },
          store,
          emit: () => {},
          createClient: () => client as unknown as CodexHostClient,
        })
        vi.spyOn(
          service as unknown as { session: () => typeof session },
          'session',
        ).mockReturnValue(session)
      }
      if (reason === 'review') {
        // As after a restart of an older Studio: no persisted participation, only the Host
        // still knows that the review thread is read-only.
        store.annotate(sessionKey(store.get('th1')!), { participation: undefined })
        service.dispose()
        service = new CodexHostSessionService({
          permissionMode: () => 'full',
          connections: { list: () => [], get: () => connection },
          store,
          emit: () => {},
          createClient: () => client as unknown as CodexHostClient,
        })
        Object.assign(snapshot, { configuration: { effectivePermissionModeId: ':read-only' } })
      }
      client.snapshot.mockResolvedValue(snapshot)
      const view = await service.readSession('th1')
      expect(view.interactions).toHaveLength(reason === 'auto' || reason === 'review' ? 1 : 0)
      expect((await service.readSession('th1', false, false)).interactions).toHaveLength(1)
      expect(client.respond).not.toHaveBeenCalled()
    },
  )

  it('does not resume answering a turn the user is stopping', async () => {
    fullAccess = true
    await startClaude()
    client.snapshot.mockResolvedValue({ ...followUp(), interactions: [] })
    await service.readSession('th1')
    await service.interrupt({ ref, sessionId: 'th1', turnId: 't2', epoch: 'e1' })
    const incomplete = followUp()
    Object.assign(incomplete.turnsPage.data[0]!, { status: undefined })
    client.snapshot.mockResolvedValueOnce(incomplete).mockResolvedValue(followUp())
    await service.readSession('th1')
    await service.readSession('th1')
    expect(client.respond).not.toHaveBeenCalled()
    Object.assign(incomplete.turnsPage.data[0]!, { status: 'interrupted' })
    client.snapshot.mockResolvedValue({ ...incomplete, activeTurnId: null, interactions: [] })
    await service.readSession('th1')
    expect(service.connectionBusy(MACHINE)).toBe(false)
  })

  it('covers a turn whose start acknowledgement was lost', async () => {
    fullAccess = true
    service.setChatEnabled(MACHINE, true)
    client.chat.mockImplementation(async (method: string) => {
      if (method === 'thread/start') return { thread: { id: 'th1' } }
      throw new CodexHostError('timeout', 'lost')
    })
    await expect(
      service.createSession({ ref, harness: 'codex', text: 'write it' }),
    ).rejects.toMatchObject({ code: 'DELIVERY_UNKNOWN' })
    expect((await service.readSession('th1')).interactions).toEqual([])
    expect(client.respond).toHaveBeenCalledOnce()
  })

  it('keeps the running permission when a correction opens a new turn', async () => {
    fullAccess = true
    await startClaude()
    client.snapshot.mockResolvedValue({
      ...approvalSnapshot(),
      thread: { id: 'th1', codexhostSupportsStrictSteer: true },
      interactions: [],
    })
    await service.readSession('th1')
    fullAccess = false
    client.chat.mockResolvedValue({ turnId: 't2', delivery: 'newTurn' })
    expect(await service.steer(steer)).toEqual({ status: 'received', replacementTurnId: 't2' })
    client.snapshot.mockResolvedValue(followUp())
    expect((await service.readSession('th1')).interactions).toEqual([])
    expect(client.respond).toHaveBeenCalledOnce()
  })

  it('answers a follow-up in the background, without the session being open', async () => {
    fullAccess = true
    await startClaude()
    let push!: (event: unknown) => void
    client.openEvents.mockImplementation(
      async () =>
        new ReadableStream({
          start(controller) {
            push = (event) =>
              controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'))
          },
        }),
    )
    service.watch([MACHINE])
    await vi.waitFor(() => expect(push).toBeTypeOf('function'))
    push({ type: 'hello', cursor: { epoch: 'e1', sequence: 1 } })
    // The turn started here ends and nobody has the session open.
    client.snapshot.mockResolvedValue({ ...followUp(), activeTurnId: null, interactions: [] })
    await service.readSession('th1')
    client.snapshot.mockResolvedValue(followUp())
    push({
      type: 'changed',
      cursor: { epoch: 'e1', sequence: 2 },
      threadId: 'th1',
      method: 'mcpServer/elicitation/request',
    })
    await vi.waitFor(() => expect(client.respond).toHaveBeenCalledOnce(), { timeout: 3000 })
  })

  it('auto-approves delegated child, nested grandchild, and handed-off sessions in full mode', async () => {
    fullAccess = true
    service.setChatEnabled(MACHINE, true)
    const keyOf = (id: string, workspacePath = ref.path, machineId = MACHINE) =>
      sessionKey({ id, machineId, workspacePath })
    store.upsert({
      id: 'parent',
      machineId: MACHINE,
      workspacePath: ref.path,
      title: '设置重构',
      harness: 'antigravity',
      createdAt: 1,
      updatedAt: 1,
    })
    const makeRow = (
      id: string,
      extra: Partial<import('../../shared/codexhost-session').CodexHostSessionSummary> = {},
    ): import('../../shared/codexhost-session').CodexHostSessionSummary => ({
      id,
      machineId: MACHINE,
      workspacePath: ref.path,
      title: id,
      harness: 'claude-code',
      createdAt: 2,
      updatedAt: 2,
      ...extra,
    })
    const rows = new Map<string, import('../../shared/codexhost-session').CodexHostSessionSummary>([
      [keyOf('child'), makeRow('child', { delegation: { parentId: keyOf('parent') } })],
      [keyOf('grandchild'), makeRow('grandchild', { delegation: { parentId: keyOf('child') } })],
      [
        keyOf('handed'),
        makeRow('handed', {
          handoff: {
            sourceId: keyOf('parent'),
            sourceHarness: 'antigravity',
            boundary: 1,
            included: 1,
            omitted: 0,
            createdAt: 2,
          },
        }),
      ],
      [
        keyOf('handed-child'),
        makeRow('handed-child', { delegation: { parentId: keyOf('handed') } }),
      ],
    ])
    const dir = (
      service as unknown as {
        directory: { get: (id: string) => unknown; matches: (id: string) => unknown[] }
      }
    ).directory
    vi.spyOn(dir, 'get').mockImplementation((id) => rows.get(id) ?? null)
    vi.spyOn(dir, 'matches').mockImplementation((id) =>
      [...rows.values()].filter((r) => r.id === id || keyOf(r.id) === id),
    )

    for (const id of ['child', 'grandchild', 'handed', 'handed-child']) {
      client.respond.mockClear()
      client.snapshot.mockResolvedValue({
        ...followUp(),
        thread: { id, cwd: ref.path },
        interactions: [
          {
            ...followUp().interactions[0]!,
            requestId: 'req-' + id,
            threadId: id,
            request: {
              ...followUp().interactions[0]!.request,
              params: {
                ...followUp().interactions[0]!.request.params,
                threadId: id,
              },
            },
          },
        ],
      })
      const view = await service.readSession(keyOf(id))
      expect(view.interactions).toEqual([])
      expect(client.respond).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: id, requestId: 'req-' + id }),
      )
    }
  })

  it('keeps the title Studio gave a session until the Host reports one of its own', async () => {
    service.setChatEnabled(MACHINE, true)
    store.upsert({
      id: 'mine',
      machineId: MACHINE,
      workspacePath: ref.path,
      title: '出现了未命名会话',
      harness: 'claude-code',
      createdAt: 1,
      updatedAt: 1,
    })
    const named: Record<string, string> = {}
    client.call.mockImplementation(async (method: string) =>
      method === 'thread/list'
        ? {
            data: ['mine', 'foreign'].map((id) => ({
              id,
              cwd: ref.path,
              createdAt: 1,
              updatedAt: 1,
              modelProvider: 'codexhost',
              preview: '',
              ...(named[id] ? { name: named[id] } : {}),
            })),
            nextCursor: null,
          }
        : {},
    )
    const titles = async () =>
      Object.fromEntries((await service.listWorkspace(ref)).sessions.map((s) => [s.id, s.title]))
    expect(await titles()).toEqual({ mine: '出现了未命名会话', foreign: '未命名会话' })

    named['mine'] = '主机标题'
    await service['directory'].refresh(MACHINE, ref.path)
    expect((await titles())['mine']).toBe('主机标题')
  })

  it('auto-approves a delegated child in the background when discovery lands after its approval event', async () => {
    fullAccess = true
    service.setChatEnabled(MACHINE, true)
    store.upsert({
      id: 'parent',
      machineId: MACHINE,
      workspacePath: ref.path,
      title: '设置重构',
      harness: 'antigravity',
      createdAt: 1,
      updatedAt: 1,
    })
    let listedChild = false
    client.call.mockImplementation(async (method: string) => {
      if (method === 'codexhost/harness/plugins/list') {
        return { plugins: [{ id: 'claude-code' }] }
      }
      if (method === 'thread/list') {
        return {
          data: [
            { id: 'parent', cwd: ref.path, createdAt: 1, updatedAt: 1, status: { type: 'idle' } },
            ...(listedChild
              ? [
                  {
                    id: 'child',
                    cwd: ref.path,
                    createdAt: 2,
                    updatedAt: 2,
                    modelProvider: 'codexhost',
                    status: { type: 'active' },
                  },
                ]
              : []),
          ],
          nextCursor: null,
        }
      }
      if (method === 'codexhost/thread/tree/read') {
        return { parents: listedChild ? { child: 'parent' } : {}, handoffs: {} }
      }
      if (method === 'codexhost/thread/ownership/list') {
        return { threads: [{ threadId: 'child', harnessId: 'claude-code' }] }
      }
      if (method === 'thread/read') {
        return { thread: { id: 'child', cwd: ref.path, status: { type: 'active' } } }
      }
      return { status: 'ready' }
    })
    client.snapshot.mockResolvedValue({
      ...followUp(),
      thread: { id: 'child', cwd: ref.path },
      interactions: [
        {
          ...followUp().interactions[0]!,
          requestId: 'r-bg-child',
          threadId: 'child',
          request: {
            ...followUp().interactions[0]!.request,
            params: { ...followUp().interactions[0]!.request.params, threadId: 'child' },
          },
        },
      ],
    })
    let push!: (event: unknown) => void
    client.openEvents.mockImplementation(
      async () =>
        new ReadableStream({
          start(controller) {
            push = (event) =>
              controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'))
          },
        }),
    )
    service.watch([MACHINE], [ref])
    await service.listWorkspace(ref)
    await vi.waitFor(() => expect(push).toBeTypeOf('function'))
    push({ type: 'hello', cursor: { epoch: 'e1', sequence: 1 } })

    // Approval arrives before directory knows about `child` or its parent edge.
    listedChild = true
    push({
      type: 'changed',
      cursor: { epoch: 'e1', sequence: 2 },
      threadId: 'child',
      method: 'mcpServer/elicitation/request',
    })
    await vi.waitFor(
      () =>
        expect(client.respond).toHaveBeenCalledWith(
          expect.objectContaining({ threadId: 'child', requestId: 'r-bg-child' }),
        ),
      { timeout: 4000 },
    )
  })

  it('refreshes delegation tree once when an already-listed unlinked child requests approval, without polling elsewhere threads', async () => {
    fullAccess = true
    service.setChatEnabled(MACHINE, true)
    store.upsert({
      id: 'parent',
      machineId: MACHINE,
      workspacePath: ref.path,
      title: '设置重构',
      harness: 'antigravity',
      createdAt: 1,
      updatedAt: 1,
    })
    let hasEdge = false
    client.call.mockImplementation(async (method: string) => {
      if (method === 'codexhost/harness/plugins/list') {
        return { plugins: [{ id: 'claude-code' }] }
      }
      if (method === 'thread/list') {
        return {
          data: [
            { id: 'parent', cwd: ref.path, createdAt: 1, updatedAt: 1, status: { type: 'idle' } },
            {
              id: 'child',
              cwd: ref.path,
              createdAt: 2,
              updatedAt: 2,
              modelProvider: 'codexhost',
              status: { type: 'active' },
            },
          ],
          nextCursor: null,
        }
      }
      if (method === 'codexhost/thread/tree/read') {
        return { parents: hasEdge ? { child: 'parent' } : {}, handoffs: {} }
      }
      if (method === 'codexhost/thread/ownership/list') {
        return { threads: [{ threadId: 'child', harnessId: 'claude-code' }] }
      }
      if (method === 'thread/read') {
        return { thread: { id: 'child', cwd: ref.path, status: { type: 'active' } } }
      }
      return { status: 'ready' }
    })
    client.snapshot.mockResolvedValue({
      ...followUp(),
      thread: { id: 'child', cwd: ref.path },
      interactions: [
        {
          ...followUp().interactions[0]!,
          requestId: 'r-late-edge',
          threadId: 'child',
          request: {
            ...followUp().interactions[0]!.request,
            params: { ...followUp().interactions[0]!.request.params, threadId: 'child' },
          },
        },
      ],
    })
    let push!: (event: unknown) => void
    client.openEvents.mockImplementation(
      async () =>
        new ReadableStream({
          start(controller) {
            push = (event) =>
              controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'))
          },
        }),
    )
    service.watch([MACHINE], [ref])
    await service.listWorkspace(ref)
    await vi.waitFor(() => expect(push).toBeTypeOf('function'))
    push({ type: 'hello', cursor: { epoch: 'e1', sequence: 1 } })

    // `child` is already listed, but its delegation edge only becomes visible on the next tree read.
    hasEdge = true
    push({
      type: 'changed',
      cursor: { epoch: 'e1', sequence: 2 },
      threadId: 'child',
      method: 'mcpServer/elicitation/request',
    })
    await vi.waitFor(
      () =>
        expect(client.respond).toHaveBeenCalledWith(
          expect.objectContaining({ threadId: 'child', requestId: 'r-late-edge' }),
        ),
      { timeout: 4000 },
    )

    // Once runtime exists (or is marked elsewhere), non-pending directory updates must not re-read.
    const snapshotsBefore = client.snapshot.mock.calls.length
    ;(
      service as unknown as {
        scheduleDiscoveredFollowUps: (machineId: string, ids: string[] | 'all') => void
      }
    ).scheduleDiscoveredFollowUps(MACHINE, ['child'])
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(client.snapshot.mock.calls.length).toBe(snapshotsBefore)
  })

  it('still refreshes tree on approval after unlisted turn/started, and adopts an already-opened waiting handoff once its edge lands', async () => {
    fullAccess = true
    service.setChatEnabled(MACHINE, true)
    store.upsert({
      id: 'parent',
      machineId: MACHINE,
      workspacePath: ref.path,
      title: '设置重构',
      harness: 'antigravity',
      createdAt: 1,
      updatedAt: 1,
    })
    let listedChild = false
    let hasChildEdge = false
    client.call.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'codexhost/harness/plugins/list') {
        return { plugins: [{ id: 'claude-code' }] }
      }
      if (method === 'thread/list') {
        return {
          data: [
            { id: 'parent', cwd: ref.path, createdAt: 1, updatedAt: 1, status: { type: 'idle' } },
            {
              id: 'handed',
              cwd: ref.path,
              createdAt: 2,
              updatedAt: 2,
              modelProvider: 'codexhost',
              status: { type: 'active' },
            },
            ...(listedChild
              ? [
                  {
                    id: 'child',
                    cwd: ref.path,
                    createdAt: 3,
                    updatedAt: 3,
                    modelProvider: 'codexhost',
                    status: { type: 'active' },
                  },
                ]
              : []),
          ],
          nextCursor: null,
        }
      }
      if (method === 'codexhost/thread/tree/read') {
        return { parents: hasChildEdge ? { child: 'parent' } : {}, handoffs: {} }
      }
      if (method === 'codexhost/thread/ownership/list') {
        return {
          threads: [
            { threadId: 'handed', harnessId: 'claude-code' },
            ...(listedChild ? [{ threadId: 'child', harnessId: 'claude-code' }] : []),
          ],
        }
      }
      if (method === 'thread/read') {
        return {
          thread: {
            id: String(params?.threadId ?? 'child'),
            cwd: ref.path,
            status: { type: 'active' },
          },
        }
      }
      return { status: 'ready' }
    })
    client.snapshot.mockImplementation(async (threadId: string) => ({
      ...followUp(),
      thread: { id: threadId, cwd: ref.path },
      interactions: [
        {
          ...followUp().interactions[0]!,
          requestId: 'req-' + threadId,
          threadId,
          request: {
            ...followUp().interactions[0]!.request,
            params: { ...followUp().interactions[0]!.request.params, threadId },
          },
        },
      ],
    }))
    let push!: (event: unknown) => void
    client.openEvents.mockImplementation(
      async () =>
        new ReadableStream({
          start(controller) {
            push = (event) =>
              controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'))
          },
        }),
    )
    service.watch([MACHINE], [ref])
    await service.listWorkspace(ref)
    await vi.waitFor(() => expect(push).toBeTypeOf('function'))
    push({ type: 'hello', cursor: { epoch: 'e1', sequence: 1 } })

    // 1) `child` emits turn/started while unlisted -> listed without edge -> then emits approval when edge exists.
    listedChild = true
    push({
      type: 'changed',
      cursor: { epoch: 'e1', sequence: 2 },
      threadId: 'child',
      method: 'turn/started',
    })
    await vi.waitFor(
      async () =>
        expect((await service.listWorkspace(ref)).sessions.some((s) => s.id === 'child')).toBe(
          true,
        ),
      { timeout: 3000 },
    )
    expect(client.respond).not.toHaveBeenCalled()

    hasChildEdge = true
    push({
      type: 'changed',
      cursor: { epoch: 'e1', sequence: 3 },
      threadId: 'child',
      method: 'mcpServer/elicitation/request',
    })
    await vi.waitFor(
      () =>
        expect(client.respond).toHaveBeenCalledWith(
          expect.objectContaining({ threadId: 'child', requestId: 'req-child' }),
        ),
      { timeout: 4000 },
    )

    // 2) User already opened `handed` while waiting for approval BEFORE its handoff edge was attached.
    const handedKey = sessionKey({ id: 'handed', machineId: MACHINE, workspacePath: ref.path })
    const parentKey = sessionKey({ id: 'parent', machineId: MACHINE, workspacePath: ref.path })
    expect((await service.readSession(handedKey)).interactions).toEqual([])
    expect((await service.readSession(handedKey, false, false)).interactions).toHaveLength(1)
    const dir = (
      service as unknown as {
        directory: {
          attach: (
            target: import('../../shared/codexhost-session').CodexHostSessionSummary,
            edge: NonNullable<
              import('../../shared/codexhost-session').CodexHostSessionSummary['handoff']
            >,
          ) => boolean
        }
      }
    ).directory
    expect(
      dir.attach(
        {
          id: 'handed',
          machineId: MACHINE,
          workspacePath: ref.path,
          title: 'handed',
          harness: 'claude-code',
          createdAt: 2,
          updatedAt: 2,
        },
        {
          sourceId: parentKey,
          sourceHarness: 'antigravity',
          boundary: 1,
          included: 1,
          omitted: 0,
          createdAt: 2,
        },
      ),
    ).toBe(true)
    await vi.waitFor(
      () =>
        expect(client.respond).toHaveBeenCalledWith(
          expect.objectContaining({ threadId: 'handed', requestId: 'req-handed' }),
        ),
      { timeout: 4000 },
    )
  })

  it.each([
    'auto',
    'strict',
    'chat-disabled',
    'archived',
    'external-lineage',
    'review-parent',
    'cycle',
    'other-workspace',
  ] as const)('does not auto-approve a delegated child when blocked by %s', async (reason) => {
    const mode: import('../../shared/settings-constants').PermissionMode =
      reason === 'auto' ? 'auto' : reason === 'strict' ? 'strict' : 'full'
    service.dispose()
    service = new CodexHostSessionService({
      permissionMode: () => mode,
      connections: { list: () => [], get: (id) => (id === MACHINE ? connection : null) },
      store,
      emit: () => {},
      createClient: () => client as unknown as CodexHostClient,
    })
    service.setChatEnabled(MACHINE, reason !== 'chat-disabled')
    const keyOf = (id: string, workspacePath = ref.path) =>
      sessionKey({ id, machineId: MACHINE, workspacePath })
    const parentWorkspace = reason === 'other-workspace' ? '/w/other' : ref.path
    if (reason !== 'external-lineage' && reason !== 'cycle') {
      store.upsert({
        id: 'parent',
        machineId: MACHINE,
        workspacePath: parentWorkspace,
        title: 'parent',
        harness: 'codex',
        createdAt: 1,
        updatedAt: 1,
      })
    }
    if (reason === 'review-parent') {
      ;(
        service as unknown as {
          runtime: (id: string) => { participated?: boolean }
        }
      ).runtime(keyOf('parent')).participated = false
    }
    const makeRow = (
      id: string,
      parentId?: string,
      workspacePath = ref.path,
    ): import('../../shared/codexhost-session').CodexHostSessionSummary => ({
      id,
      machineId: MACHINE,
      workspacePath,
      title: id,
      harness: 'claude-code',
      createdAt: 2,
      updatedAt: 2,
      ...(parentId ? { delegation: { parentId } } : {}),
    })
    const rows = new Map<string, import('../../shared/codexhost-session').CodexHostSessionSummary>()
    if (reason === 'cycle') {
      rows.set(keyOf('child'), makeRow('child', keyOf('peer')))
      rows.set(keyOf('peer'), makeRow('peer', keyOf('child')))
    } else {
      rows.set(keyOf('parent', parentWorkspace), makeRow('parent', undefined, parentWorkspace))
      rows.set(keyOf('child'), makeRow('child', keyOf('parent', parentWorkspace)))
    }
    if (reason === 'archived') store.annotate(keyOf('child'), { archivedAt: 100 })
    const dir = (
      service as unknown as {
        directory: { get: (id: string) => unknown; matches: (id: string) => unknown[] }
      }
    ).directory
    vi.spyOn(dir, 'get').mockImplementation((id) => rows.get(id) ?? null)
    vi.spyOn(dir, 'matches').mockImplementation((id) =>
      [...rows.values()].filter((r) => r.id === id || keyOf(r.id, r.workspacePath) === id),
    )
    client.snapshot.mockResolvedValue({
      ...followUp(),
      thread: { id: 'child', cwd: ref.path },
      interactions: [
        {
          ...followUp().interactions[0]!,
          requestId: 'r-blocked',
          threadId: 'child',
          request: {
            ...followUp().interactions[0]!.request,
            params: { ...followUp().interactions[0]!.request.params, threadId: 'child' },
          },
        },
      ],
    })
    const view = await service.readSession(keyOf('child'))
    expect(view.interactions).toHaveLength(mode === 'full' ? 0 : 1)
    expect((await service.readSession(keyOf('child'), false, false)).interactions).toHaveLength(1)
    expect(client.respond).not.toHaveBeenCalled()
  })

  function pluginApproval(requestId: number | string, actionId: boolean) {
    return {
      requestId,
      threadId: 'th1',
      kind: 'approval',
      request: {
        method: 'mcpServer/elicitation/request',
        params: {
          threadId: 'th1',
          turnId: 't1',
          requestedSchema: { type: 'object', properties: actionId ? { actionId: {} } : {} },
        },
      },
      interaction: {
        actions: [
          { id: 'allowOnce', effect: 'allowOnce' },
          { id: 'deny', effect: 'deny' },
        ],
      },
    }
  }

  it.each(['claude-code', 'antigravity'])(
    'answers numeric %s requests once without confusing them with string IDs',
    async (harness) => {
      fullAccess = true
      service.setChatEnabled(MACHINE, true)
      client.call.mockResolvedValueOnce({ plugins: [{ id: harness }] })
      await service.createSession({ ref, harness, text: 'test' })
      const entry = pluginApproval(-1000004, false)
      const other = pluginApproval('-1000004', true)
      client.snapshot.mockResolvedValue({
        ...approvalSnapshot(),
        interactions: [entry, { ...other, interaction: { actions: [] } }],
      })
      const views = await Promise.all([service.readSession('th1'), service.readSession('th1')])
      expect(client.respond).toHaveBeenCalledTimes(1)
      expect(client.respond).toHaveBeenCalledWith({
        threadId: 'th1',
        epoch: 'e1',
        requestId: -1000004,
        result: { action: 'accept', content: {} },
      })
      for (const view of views) {
        expect(view.interactions).toEqual([])
        expect(view.approval?.notice).toContain('尚未确认')
        expect(view.turns[0]?.state).toBe('waiting-approval')
      }
    },
  )

  it('keeps external approvals manual outside full mode and rejects stale or coerced IDs', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'antigravity', text: 'test' })
    client.snapshot.mockResolvedValue({
      ...approvalSnapshot(),
      interactions: [pluginApproval(0, true)],
    })
    const view = await service.readSession('th1')
    expect(view.turns[0]?.state).toBe('waiting-approval')
    expect(view.interactions[0]).toMatchObject({ requestId: 0, turnId: 't1', native: false })
    const reply = { sessionId: 'th1', epoch: 'e1', requestId: 0, actionId: 'allowOnce' }
    await expect(service.respond({ ...reply, requestId: '0' })).rejects.toThrow('失效')
    await expect(service.respond({ ...reply, epoch: 'old' })).rejects.toThrow('失效')
    expect(client.respond).not.toHaveBeenCalled()
    await service.respond(reply)
    expect(client.respond).toHaveBeenCalledWith({
      threadId: 'th1',
      epoch: 'e1',
      requestId: 0,
      result: { action: 'accept', content: { actionId: 'allowOnce' } },
    })
  })

  async function startOwned() {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'write it' })
    client.snapshot.mockResolvedValue(structuredApproval())
  }

  it('waits for ownership if a request arrives before turn/start acknowledges', async () => {
    service.setChatEnabled(MACHINE, true)
    let resolveStart!: (value: unknown) => void
    const pending = new Promise((resolve) => {
      resolveStart = resolve
    })
    client.chat.mockImplementation(async (method) =>
      method === 'thread/start' ? { thread: { id: 'th1' } } : pending,
    )
    client.snapshot.mockResolvedValue(structuredApproval())
    const start = service.createSession({ ref, harness: 'codex', text: 'write it' })
    await vi.waitFor(() => expect(client.chat).toHaveBeenCalledTimes(2))
    const reading = service.readSession('th1')
    await vi.waitFor(() => expect(client.snapshot).toHaveBeenCalled())
    expect(authorize).not.toHaveBeenCalled()
    resolveStart({ turn: { id: 't1' } })
    await start
    expect((await reading).interactions).toEqual([])
    expect(client.respond).toHaveBeenCalledOnce()
  })

  it.each(['add', 'update', 'delete'])(
    'shares the complete Codex patch for %s and declines to infer missing changes',
    async (type) => {
      await startOwned()
      const snapshot = structuredApproval()
      const change = { kind: { type }, path: 'tmp/build.log', diff: '-old' }
      const turn = snapshot.turnsPage.data[0]!
      Object.assign(turn.items[1]!, { type: 'fileChange', changes: [change] })
      snapshot.interactions[0]!.request.method = 'item/fileChange/requestApproval'
      client.snapshot.mockResolvedValue(snapshot)
      await service.readSession('th1')
      expect(authorize).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: {
            toolName: 'Codex 文件修改',
            params: { changes: [change] },
            workspacePath: ref.path,
            riskLevel: type === 'delete' ? 'destructive' : 'write',
          },
        }),
      )
      expect(client.respond).toHaveBeenCalledOnce()
      snapshot.interactions[0]!.requestId = 'r2'
      change.path = '../outside'
      expect((await service.readSession('th1')).interactions).toHaveLength(1)
      change.path = 'tmp/build.log'
      change.diff = ''
      expect((await service.readSession('th1')).interactions).toHaveLength(1)
      expect(authorize).toHaveBeenCalledOnce()
    },
  )

  it('routes a verified operation through the shared policy once, even across background reads', async () => {
    await startOwned()
    const views = await Promise.all([service.readSession('th1'), service.readSession('th1', false)])
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: ['write it'],
        runId: 't1',
        operation: {
          toolName: 'Bash',
          workspacePath: ref.path,
          params: { command: 'printf hi > a', cwd: ref.path },
        },
      }),
    )
    expect(client.respond).toHaveBeenCalledTimes(1)
    expect(client.respond).toHaveBeenCalledWith({
      threadId: 'th1',
      requestId: 'r1',
      epoch: 'e1',
      result: { decision: 'accept' },
    })
    for (const v of views) expect(v.interactions).toEqual([])
  })
  it.each([
    { cwd: '/outside' },
    { threadId: 'other' },
    { turnId: 'other' },
    { grantRoot: '/' },
    { truncated: true },
    { additionalPermissions: { network: true } },
    { command: 'rm foo' },
  ])('keeps unverifiable request %j manual', async (extra) => {
    await startOwned()
    client.snapshot.mockResolvedValue(structuredApproval(extra))
    expect((await service.readSession('th1')).interactions).toHaveLength(1)
    expect(authorize).not.toHaveBeenCalled()
    expect(client.respond).not.toHaveBeenCalled()
  })
  it('sends the starting mode to the reviewer after the next setting changes', async () => {
    await startOwned()
    fullAccess = true
    client.snapshot.mockResolvedValue(structuredApproval())
    await service.readSession('th1')
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'auto' }))
  })
  it.each(['revoke', 'epoch', 'other', 'changed'])(
    'discards late approval after %s',
    async (change) => {
      await startOwned()
      authorize.mockImplementationOnce(async ({ signal }) => {
        if (change === 'revoke') service.setChatEnabled(MACHINE, false)
        if (change === 'epoch') client.snapshot.mockResolvedValue(approvalSnapshot('e2'))
        if (change === 'other')
          client.snapshot.mockResolvedValue({ ...structuredApproval(), activeTurnId: 't2' })
        if (change === 'changed')
          client.snapshot.mockResolvedValue(structuredApproval({ command: 'rm bad' }))
        return { behavior: 'allow', aborted: signal.aborted }
      })
      await service.readSession('th1')
      expect(authorize).toHaveBeenCalledOnce()
      expect(client.respond).not.toHaveBeenCalled()
    },
  )
  it('sends only the offered cancellation on review denial', async () => {
    await startOwned()
    authorize.mockResolvedValue({ behavior: 'deny', reason: '审核超时' })
    const view = await service.readSession('th1')
    expect(view.approval?.notice).toContain('审核超时')
    expect(client.respond).toHaveBeenCalledWith(
      expect.objectContaining({ result: { decision: 'cancel' } }),
    )
  })
  it('does not retry an uncertain approval or poison future snapshots', async () => {
    await startOwned()
    client.respond.mockRejectedValueOnce(new Error('timeout'))
    await service.readSession('th1')
    expect((await service.readSession('th1')).interactions).toHaveLength(1)
    expect(client.respond).toHaveBeenCalledOnce()
  })
  it('never interrupts a new turn on receipt of a stale stop', async () => {
    await startOwned()
    await service.readSession('th1')
    client.snapshot.mockResolvedValue({ ...approvalSnapshot(), activeTurnId: 't2' })
    await expect(
      service.interrupt({ ref, sessionId: 'th1', turnId: 't1', epoch: 'e1' }),
    ).rejects.toMatchObject({ code: 'STALE' })
    expect(client.chat).not.toHaveBeenCalledWith('turn/interrupt', expect.anything())
  })
  it('consumes the confirmed stop only once for the exact interrupted turn', async () => {
    await startOwned()
    await service.readSession('th1')
    const afterStop = { turnId: 't1', epoch: 'e1' }
    await service.interrupt({ ref, sessionId: 'th1', ...afterStop })
    const input = { sessionId: 'th1', text: 'next', afterStop }
    await expect(service.sendMessage(input)).rejects.toMatchObject({ code: 'BUSY' })
    client.snapshot.mockResolvedValue({
      cursor: { epoch: 'e1' },
      turnsPage: { data: [{ id: 't1', status: 'interrupted', items: [] }] },
    })
    await service.sendMessage(input)
    await expect(service.sendMessage(input)).rejects.toMatchObject({ code: 'STALE' })
  })

  it('keeps questions visible without inventing answers or answering another client', async () => {
    fullAccess = true
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'test' })
    client.snapshot.mockResolvedValue({
      ...approvalSnapshot(),
      interactions: [
        {
          requestId: 'q',
          kind: 'question',
          interaction: {
            turnId: 't1',
            questions: [{ id: 'request', type: 'text', prompt: 'Why?' }],
          },
        },
      ],
    })
    const view = await service.readSession('th1')
    expect(view.interactions[0]?.questions?.[0]?.prompt).toBe('Why?')
    expect(view.turns[0]?.state).toBe('waiting-question')
    client.snapshot.mockResolvedValue({ ...approvalSnapshot(), activeTurnId: 'other' })
    await service.readSession('th1')
    expect(client.respond).not.toHaveBeenCalled()
  })

  it('projects approvals and labels a denied turn as stopped by the denial', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'write it' })
    const view = await service.readSession('th1')
    expect(view.turns[0]).toMatchObject({ state: 'waiting-approval' })
    expect(view.interactions[0]).toMatchObject({ requestId: 'r1', native: true })

    await service.respond({ sessionId: 'th1', requestId: 'r1', actionId: 'cancel' })
    expect(client.respond).toHaveBeenCalledWith({
      epoch: 'e1',
      threadId: 'th1',
      requestId: 'r1',
      result: { decision: 'cancel' },
    })
    client.snapshot.mockResolvedValueOnce({
      cursor: { epoch: 'e1', sequence: 9 },
      turnsPage: { data: [{ id: 't1', status: 'interrupted', items: [] }] },
      interactions: [],
    })
    const after = await service.readSession('th1')
    expect(after.turns[0]).toMatchObject({ state: 'interrupted', interruptReason: 'denied' })
  })

  it('refuses an out-of-list harness before creating a thread', async () => {
    service.setChatEnabled(MACHINE, true)
    await expect(
      service.createSession({ ref, harness: 'unlisted' as never, text: 'hi' }),
    ).rejects.toThrow('不支持')
    expect(client.chat).not.toHaveBeenCalled()
  })

  it('uses the remote plugin inspection and locks Claude Code to default permission', async () => {
    service.setChatEnabled(MACHINE, true)
    client.call
      .mockResolvedValueOnce({ plugins: [{ id: 'claude-code' }] })
      .mockResolvedValueOnce({ status: 'notInstalled' })
    await expect(
      service.createSession({ ref, harness: 'claude-code', text: 'hi' }),
    ).rejects.toThrow('未就绪')
    expect(client.chat).not.toHaveBeenCalled()
    client.call
      .mockResolvedValueOnce({ plugins: [{ id: 'claude-code' }] })
      .mockResolvedValueOnce({ status: 'ready' })
    await service.createSession({ ref, harness: 'claude-code', text: 'hi' })
    expect(client.chat).toHaveBeenCalledWith('thread/start', {
      cwd: ref.path,
      model: harnessRoute({ harnessId: 'claude-code', permissionModeId: 'default' }),
    })
  })

  it('rejects a stale question reply when the same ID now denotes an approval', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'test' })
    const snapshot = approvalSnapshot()
    const approval = snapshot.interactions[0]!
    client.snapshot.mockResolvedValue({
      ...snapshot,
      interactions: [
        {
          ...approval,
          request: { method: 'mcpServer/elicitation/request' },
          interaction: {
            ...approval.interaction,
            actions: [{ id: 'answer', label: 'Allow', effect: 'allowOnce' }],
          },
        },
      ],
    })
    await expect(
      service.respond({
        sessionId: 'th1',
        requestId: 'r1',
        epoch: 'e1',
        actionId: 'answer',
        answers: { step: ['跳过'] },
      }),
    ).rejects.toMatchObject({ code: 'STALE' })
    expect(client.respond).not.toHaveBeenCalled()
  })

  it('resumes the original turn on a free-form skip without selecting a choice', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'hi' })
    const pending = {
      ...approvalSnapshot(),
      interactions: [
        {
          kind: 'question',
          requestId: 'q',
          interaction: {
            turnId: 't1',
            questions: [
              {
                id: 'step',
                type: 'choice',
                prompt: '进度',
                allowOther: true,
                options: [{ label: '已验收' }],
              },
            ],
          },
        },
      ],
    }
    client.snapshot.mockResolvedValue(pending)
    const view = await service.readSession('th1')
    expect(view.turns[0]?.state).toBe('waiting-question')
    expect(view.interactions[0]?.questions?.[0]?.freeText).toBe(true)
    const reply = '跳过本次提问，请继续执行。'
    const input = {
      sessionId: 'th1',
      requestId: 'q',
      epoch: 'e1',
      actionId: 'answer',
      answers: { step: [reply] },
      questionTurnId: 't1',
    }
    // A card rendered without a turn must not match a later turn with the same request ID.
    await expect(service.respond({ ...input, questionTurnId: undefined })).rejects.toMatchObject({
      code: 'STALE',
    })
    await expect(service.respond({ ...input, questionTurnId: 'previous' })).rejects.toMatchObject({
      code: 'STALE',
    })
    await expect(service.respond({ ...input, epoch: undefined })).rejects.toMatchObject({
      code: 'STALE',
    })
    expect(client.respond).not.toHaveBeenCalled()
    await service.respond(input)
    expect(client.respond).toHaveBeenCalledWith({
      threadId: 'th1',
      requestId: 'q',
      epoch: 'e1',
      result: { answers: { step: { answers: [reply] } } },
    })
    client.snapshot.mockResolvedValue({ ...pending, interactions: [] })
    expect((await service.readSession('th1')).turns[0]).toMatchObject({
      id: 't1',
      state: 'running',
    })
    await expect(service.respond(input)).rejects.toMatchObject({ code: 'STALE' })
    expect(client.respond).toHaveBeenCalledTimes(1)
  })

  it('answers a multiple-choice and text card only in its displayed epoch', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'hi' })
    client.snapshot.mockResolvedValue({
      ...approvalSnapshot(),
      interactions: [
        {
          kind: 'question',
          requestId: 'q',
          interaction: {
            type: 'question',
            turnId: 't1',
            questions: [
              {
                type: 'choice',
                id: 'choices',
                prompt: 'Select',
                multiple: true,
                options: [
                  { label: 'one', value: '1' },
                  { label: 'two', value: '2' },
                ],
              },
              { type: 'text', id: 'note', prompt: 'Explain' },
            ],
          },
        },
      ],
    })
    const view = await service.readSession('th1')
    expect(view.turns[0]?.state).toBe('waiting-question')
    const input = {
      sessionId: 'th1',
      requestId: 'q',
      actionId: 'answer',
      epoch: 'e1',
      questionTurnId: 't1',
      answers: { choices: ['one', 'two'], note: ['okay'] },
    }
    await expect(service.respond({ ...input, epoch: 'old' })).rejects.toThrow('失效')
    await expect(service.respond({ ...input, answers: { choices: ['missing'] } })).rejects.toThrow(
      '回答',
    )
    expect(client.respond).not.toHaveBeenCalled()
    await service.respond({ ...input, epoch: 'e1' })
    expect(client.respond).toHaveBeenCalledWith({
      threadId: 'th1',
      requestId: 'q',
      epoch: 'e1',
      result: { answers: { choices: { answers: ['one', 'two'] }, note: { answers: ['okay'] } } },
    })
  })

  it.each([true, false])(
    'denies the external tool without interrupting the turn (actionId schema %s)',
    async (schema) => {
      service.setChatEnabled(MACHINE, true)
      await service.createSession({ ref, harness: 'antigravity', text: 'hi' })
      const snapshot = approvalSnapshot()
      const entry = snapshot.interactions[0]!
      client.snapshot.mockResolvedValue({
        ...snapshot,
        interactions: [
          {
            ...entry,
            request: {
              method: 'mcpServer/elicitation/request',
              params: { requestedSchema: { properties: schema ? { actionId: {} } : {} } },
            },
          },
        ],
      })
      expect((await service.readSession('th1')).interactions[0]?.actions[1]?.stopsTurn).toBe(false)
      await service.respond({ sessionId: 'th1', requestId: 'r1', actionId: 'cancel' })
      expect(client.respond).toHaveBeenCalledWith(
        expect.objectContaining({
          result: schema
            ? { action: 'accept', content: { actionId: 'cancel' } }
            : { action: 'decline' },
        }),
      )
      expect(client.chat).not.toHaveBeenCalledWith('turn/interrupt', expect.anything())
    },
  )

  it('recovers older turns beyond the snapshot window without duplicating messages', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'hi' })
    const snapshot = approvalSnapshot()
    client.snapshot.mockResolvedValue({
      ...snapshot,
      turnsPage: { ...snapshot.turnsPage, nextCursor: 'history' },
    })
    client.call.mockResolvedValue({
      data: [
        { id: 'older', startedAt: 0, status: 'completed', items: [] },
        snapshot.turnsPage.data[0],
      ],
      nextCursor: null,
    })
    expect((await service.readSession('th1')).turns.map((t) => t.id)).toEqual(['older', 't1'])
  })

  it('refreshes history when a new turn shifts the snapshot behind the same offset cursor', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'hi' })
    const turn = (n: number) => ({ id: 't' + n, startedAt: n, status: 'completed', items: [] })
    let latest = 7
    const rows = () => Array.from({ length: latest }, (_, i) => turn(latest - i))
    client.snapshot.mockImplementation(async () => ({
      cursor: { epoch: 'e1' },
      turnsPage: { data: rows().slice(0, 5), nextCursor: '5' },
    }))
    const history = vi.fn(() => ({ data: rows().slice(5) }))
    client.call.mockImplementation(async (method: string) =>
      method === 'thread/turns/list' ? history() : {},
    )
    const read = async () => (await service.readSession('th1')).turns.map((t) => t.id)
    const original = await read()
    expect(await read()).toEqual(original)
    expect(history).toHaveBeenCalledOnce()
    latest++
    expect(await read()).toEqual([...original, 't8'])
    expect(history).toHaveBeenCalledTimes(2)
  })

  it('keeps undated history before the latest reply in the requested page order', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'hi' })
    const snapshot = approvalSnapshot()
    client.snapshot.mockResolvedValue({
      ...snapshot,
      turnsPage: { ...snapshot.turnsPage, nextCursor: 'history' },
    })
    client.call.mockResolvedValue({
      data: ['previous', 'oldest'].map((id) => ({ id, status: 'completed', items: [] })),
    })
    const read = async () => (await service.readSession('th1')).turns.map((t) => t.id)
    expect(await read()).toEqual(['oldest', 'previous', 't1'])
    client.call.mockResolvedValueOnce({ thread: { status: { type: 'notLoaded' } } })
    expect(await read()).toEqual(['oldest', 'previous'])
  })

  it('marks turns that were too large to read in full', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'hi' })
    const snapshot = approvalSnapshot()
    client.snapshot.mockResolvedValue({
      ...snapshot,
      turnsPage: { ...snapshot.turnsPage, nextCursor: 'history' },
    })
    client.call.mockImplementation(async (_method: string, params: Record<string, unknown>) => {
      if (params?.['itemsView'] === 'full') throw new CodexHostTooLargeError()
      return {
        data: [{ id: 'huge', startedAt: 0, status: 'completed', itemsView: 'summary', items: [] }],
        nextCursor: null,
      }
    })
    const { turns } = await service.readSession('th1')
    expect(turns.map((turn) => [turn.id, turn.summaryOnly])).toEqual([
      ['huge', true],
      ['t1', undefined],
    ])
  })

  it.each([
    ['relay-v2://' + 'a'.repeat(26) + '@ws.chost.dev', false],
    ['https://office.r.chost.dev', true],
  ] as const)('reserves setup time for Relay v2 only (%s)', async (origin, abortEarly) => {
    vi.useFakeTimers()
    const isolated = new CodexHostSessionService({
      random: () => 0.5,
      store,
      connections: { list: () => [], get: () => ({ ...connection, origin }) },
      emit: (event) => events.push(event),
      createClient: () => client as unknown as CodexHostClient,
    })
    try {
      client.openEvents.mockImplementationOnce(
        (_cursor: unknown, signal: AbortSignal) =>
          new Promise<ReadableStream<Uint8Array>>((resolve, reject) => {
            const timer = setTimeout(
              () =>
                resolve(
                  new ReadableStream({
                    start(controller) {
                      controller.enqueue(
                        new TextEncoder().encode(
                          '{"type":"hello","cursor":{"epoch":"e","sequence":1}}\n',
                        ),
                      )
                    },
                  }),
                ),
              9000,
            )
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer)
                reject(signal.reason)
              },
              { once: true },
            )
          }),
      )
      isolated.watch([MACHINE])
      await vi.advanceTimersByTimeAsync(5001)
      expect(client.openEvents.mock.calls[0][1].aborted).toBe(abortEarly)
      if (!abortEarly) {
        await vi.advanceTimersByTimeAsync(4000)
        expect(events.at(-1)?.link).toBe('online')
        expect(client.openEvents).toHaveBeenCalledOnce()
      }
    } finally {
      isolated.dispose()
      vi.useRealTimers()
    }
  })

  it('releases the old connection when a watched host is removed, without entering connecting again', async () => {
    let saved = true
    const removedEvents: CodexHostSessionChangedEvent[] = []
    const isolated = new CodexHostSessionService({
      random: () => 0.5,
      store,
      connections: { list: () => [], get: () => (saved ? connection : null) },
      emit: (event) => removedEvents.push(event),
      createClient: () => client as unknown as CodexHostClient,
    })
    try {
      isolated.watch([MACHINE])
      saved = false
      removedEvents.length = 0
      isolated.credentialsChanged(MACHINE)
      expect(removedEvents.map((event) => event.link)).toEqual(['idle'])
      expect(client.openEvents).toHaveBeenCalledTimes(1)
    } finally {
      isolated.dispose()
    }
  })

  it('stops LAN attempts while this machine is offline, shares wake and checks, and honors Retry-After', async () => {
    vi.useFakeTimers()
    let online = false
    let resume!: () => void
    const offResume = vi.fn()
    const isolated = new CodexHostSessionService({
      connections: {
        list: () => [],
        get: () => ({ ...connection, origin: 'http://192.168.1.20:4410' }),
      },
      networkOnline: () => online,
      onResume: (cb) => {
        resume = cb
        return offResume
      },
      random: () => 0.5,
      store,
      emit: (event) => events.push(event),
      createClient: () => client as unknown as CodexHostClient,
    })
    try {
      client.openEvents.mockRejectedValueOnce(
        new CodexHostError('rate-limited', 'slow', { retryAfterSec: 30 }),
      )
      isolated.watch([MACHINE])
      resume()
      await vi.advanceTimersByTimeAsync(120000)
      expect(client.openEvents).not.toHaveBeenCalled()
      expect(events.at(-1)).toMatchObject({ link: 'offline', localOffline: true })
      online = true
      await vi.advanceTimersByTimeAsync(1000)
      resume()
      expect(() => isolated.retryConnection(MACHINE)).toThrow('限流')
      await vi.advanceTimersByTimeAsync(29999)
      expect(client.openEvents).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(1)
      expect(client.openEvents).toHaveBeenCalledTimes(2)
      isolated.retryConnection(MACHINE)
      resume()
      expect(client.openEvents).toHaveBeenCalledTimes(2)
    } finally {
      isolated.dispose()
      vi.useRealTimers()
    }
    expect(offResume).toHaveBeenCalledOnce()
  })

  it('replaces a rate-limit notice when an already offline host loses the local network', async () => {
    vi.useFakeTimers()
    let online = true
    const isolated = new CodexHostSessionService({
      connections: {
        list: () => [],
        get: () => ({ ...connection, origin: 'http://192.168.1.20:4410' }),
      },
      networkOnline: () => online,
      random: () => 0.5,
      store,
      emit: (event) => events.push(event),
      createClient: () => client as unknown as CodexHostClient,
    })
    try {
      client.openEvents.mockRejectedValueOnce(
        new CodexHostError('rate-limited', 'slow', { retryAfterSec: 30 }),
      )
      isolated.watch([MACHINE])
      await vi.advanceTimersByTimeAsync(16000)
      expect(events.at(-1)).toMatchObject({ link: 'offline', rateLimited: true })
      online = false
      await vi.advanceTimersByTimeAsync(15000)
      expect(events.at(-1)).toMatchObject({ link: 'offline', localOffline: true })
      expect(events.at(-1)).not.toHaveProperty('retryAt')
      expect(events.at(-1)).not.toHaveProperty('rateLimited')
      expect(client.openEvents).toHaveBeenCalledOnce()
      online = true
      await vi.advanceTimersByTimeAsync(1000)
      expect(client.openEvents).toHaveBeenCalledTimes(2)
    } finally {
      isolated.dispose()
      vi.useRealTimers()
    }
  })

  it('bounds ten minutes of hello then EOF flapping with two workspaces on one machine', async () => {
    vi.useFakeTimers()
    try {
      client.openEvents.mockImplementation(
        async () =>
          new ReadableStream({
            start(c) {
              c.enqueue(
                new TextEncoder().encode('{"type":"hello","cursor":{"epoch":"e","sequence":1}}\n'),
              )
              setTimeout(() => c.close(), 3000)
            },
          }),
      )
      service.watch([MACHINE, MACHINE])
      await vi.advanceTimersByTimeAsync(600_000)
      const diagnostics = service.linkDiagnostics(MACHINE)
      expect(diagnostics.retries).toBeLessThanOrEqual(16)
      expect(diagnostics.retries).toBe(11)
      expect(events.filter((event) => event.refreshFiles)).toHaveLength(2)
      expect(
        events.filter((event) => event.link === 'online' && event.deferBackground),
      ).toHaveLength(9)
      expect(client.openEvents).toHaveBeenCalledTimes(diagnostics.retries + 1)
      expect(diagnostics).toMatchObject({ lastDisconnect: 'stream-eof' })
      service.watch([])
      const count = client.openEvents.mock.calls.length
      await vi.advanceTimersByTimeAsync(90_000)
      expect(client.openEvents).toHaveBeenCalledTimes(count)
    } finally {
      service.dispose()
      vi.useRealTimers()
    }
  })

  it('stops pagination on disconnect and never treats an incomplete history as a lost thread', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'hi' })
    const page = {
      ...approvalSnapshot(),
      turnsPage: { ...approvalSnapshot().turnsPage, nextCursor: 'more' },
    }
    client.snapshot.mockResolvedValue(page)
    client.call.mockImplementation(async (method: string) => {
      if (method === 'thread/turns/list') throw new CodexHostError('timeout', 'old page')
      return { plugins: [] }
    })
    expect(await service.readSession('th1')).toMatchObject({
      historyIncomplete: true,
      activeTurnId: 't1',
    })
    service.watch([MACHINE])
    let started!: () => void
    const pending = new Promise<void>((resolve) => {
      started = resolve
    })
    client.call.mockImplementation(
      async (method: string, _params: unknown, options?: { signal: AbortSignal }) => {
        if (method !== 'thread/turns/list') return { plugins: [] }
        started()
        return new Promise((_, reject) =>
          options!.signal.addEventListener('abort', () =>
            reject(new CodexHostError('cancelled', 'cancelled')),
          ),
        )
      },
    )
    const history = service.readSession('th1')
    await pending
    expect((await service.readSession('th1', false)).activeTurnId).toBe('t1')
    service.watch([])
    await expect(history).rejects.toThrow('cancelled')
  })

  it('keeps a confirmed thread on a lost first receipt and only releases the matching message', async () => {
    service.setChatEnabled(MACHINE, true)
    client.chat
      .mockResolvedValueOnce({ thread: { id: 'th1', cwd: ref.path } })
      .mockRejectedValueOnce(new CodexHostError('timeout', 'lost'))
    const create = service.createSession({ ref, harness: 'codex', text: 'hi' })
    await expect(create).rejects.toMatchObject({
      code: 'DELIVERY_UNKNOWN',
      delivery: {
        createdSessionId: expect.stringMatching(/^ch1:/),
        pendingMessageId: expect.any(String),
      },
    })
    const row = store.list(MACHINE, ref.path)[0]!
    const key = sessionKey(row)
    const messageId = client.chat.mock.calls[1][1].clientUserMessageId
    expect(() => service.resolveDelivery(key, 'wrong')).toThrow('状态已变化')
    await expect(service.sendMessage({ sessionId: key, text: 'hi' })).rejects.toMatchObject({
      code: 'DELIVERY_UNKNOWN',
    })
    service.resolveDelivery(key, messageId)
    expect(client.chat).toHaveBeenCalledTimes(2)
    client.snapshot.mockResolvedValue({
      thread: { id: row.id, cwd: ref.path },
      turnsPage: { data: [] },
    })
    await service.sendMessage({ sessionId: key, text: 'hi' })
    expect(client.snapshot).toHaveBeenCalledWith('th1')
    expect(client.chat.mock.calls.map((row) => row[0])).toEqual([
      'thread/start',
      'turn/start',
      'turn/start',
    ])
    expect(client.chat.mock.calls[2][1].clientUserMessageId).not.toBe(messageId)
  })

  it('resumes background reads once and restores the first retry delay after a stable connection', async () => {
    vi.useFakeTimers()
    let close!: () => void
    client.openEvents.mockImplementation(
      async () =>
        new ReadableStream({
          start(c) {
            c.enqueue(
              new TextEncoder().encode(
                JSON.stringify({ type: 'hello', cursor: { epoch: 'e', sequence: 1 } }) + '\n',
              ),
            )
            close = () => c.close()
          },
        }),
    )
    try {
      service.watch([MACHINE])
      await vi.advanceTimersByTimeAsync(0)
      for (const wait of [1000, 2000, 30000]) {
        close()
        await vi.advanceTimersByTimeAsync(wait)
      }
      expect(events.at(-1)).toMatchObject({ link: 'online', deferBackground: true })
      await vi.advanceTimersByTimeAsync(60000)
      expect(events.at(-1)).toMatchObject({ link: 'online', refreshFiles: true })
      close()
      await vi.advanceTimersByTimeAsync(0)
      expect(events.at(-1)?.retryAt).toBe(Date.now() + 1000)
    } finally {
      service.dispose()
      vi.useRealTimers()
    }
  })
  it('does not infer a free thread from a missing snapshot', async () => {
    service.setChatEnabled(MACHINE, true)
    const created = await service.createSession({ ref, harness: 'codex', text: 'first' })
    client.chat.mockClear()
    client.snapshot.mockResolvedValue({})
    await expect(
      service.sendMessage({ sessionId: sessionKey(created), text: 'next' }),
    ).rejects.toThrow('未发送')
    expect(client.chat).not.toHaveBeenCalled()
  })
  it('separates preflight, lost receipt, and missing turn ID without blind resends', async () => {
    service.setChatEnabled(MACHINE, true)
    store.upsert({
      id: 'th1',
      harness: 'codex',
      workspacePath: ref.path,
      machineId: MACHINE,
      title: 'test',
      createdAt: 1,
      updatedAt: 1,
    })
    const send = () => service.sendMessage({ sessionId: 'th1', text: 'same' })
    client.snapshot.mockResolvedValue({ cursor: { epoch: 'e' }, turnsPage: { data: [] } })
    client.snapshot.mockRejectedValueOnce(new CodexHostError('timeout', 'slow'))
    await expect(send()).rejects.toThrow('未发送')
    expect(client.chat).not.toHaveBeenCalled()
    client.chat.mockRejectedValueOnce(new CodexHostError('timeout', 'slow'))
    await expect(send()).rejects.toMatchObject({ code: 'DELIVERY_UNKNOWN' })
    const id = client.chat.mock.calls[0][1].clientUserMessageId
    const blocked = send()
    await expect(blocked).rejects.toMatchObject({ code: 'DELIVERY_UNKNOWN' })
    await expect(blocked).rejects.not.toHaveProperty('delivery.pendingMessageId')
    await expect(blocked).rejects.toMatchObject({ previousDeliveryUnknown: true })
    expect(client.chat).toHaveBeenCalledOnce()
    const receipt = (clientId: string) => ({
      cursor: { epoch: 'e' },
      turnsPage: {
        data: [
          {
            id: 'turn2',
            status: 'completed',
            items: [
              { type: 'userMessage', id: 'u', clientId, content: [{ type: 'text', text: 'same' }] },
            ],
          },
        ],
      },
    })
    client.snapshot.mockResolvedValueOnce(receipt('different'))
    expect((await service.readSession('th1')).delivery?.state).toBe('unknown')
    client.snapshot.mockResolvedValueOnce(receipt(id))
    expect((await service.readSession('th1')).delivery?.state).toBe('accepted')
    client.chat.mockResolvedValueOnce({})
    await expect(send()).rejects.toMatchObject({ code: 'DELIVERY_UNKNOWN' })
    expect(client.chat).toHaveBeenCalledTimes(2)
  })

  it('reopens the stream only for the current Host disconnect, not a single read timeout or an old reply', async () => {
    vi.useFakeTimers()
    try {
      store.upsert({
        id: 'th1',
        harness: 'codex',
        workspacePath: ref.path,
        machineId: MACHINE,
        title: 'test',
        createdAt: 1,
        updatedAt: 1,
      })
      client.openEvents.mockImplementation(
        async () =>
          new ReadableStream({
            start(c) {
              c.enqueue(
                new TextEncoder().encode('{"type":"hello","cursor":{"epoch":"e","sequence":1}}\n'),
              )
            },
          }),
      )
      service.watch([MACHINE])
      await vi.advanceTimersByTimeAsync(0)
      client.call.mockRejectedValueOnce(new CodexHostError('timeout', 'slow'))
      await expect(service.readSession('th1')).rejects.toThrow('请求超时')
      expect(events.at(-1)?.link).toBe('online')
      let rejectOld!: (reason: Error) => void
      client.call.mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectOld = reject
        }),
      )
      const old = service.readSession('th1')
      client.call.mockRejectedValueOnce(new CodexHostError('not-ready', 'CH is disconnected'))
      await expect(service.readSession('th1')).rejects.toMatchObject({ code: 'OFFLINE' })
      await vi.advanceTimersByTimeAsync(0)
      expect(events.at(-1)?.link).toBe('reconnecting')
      await vi.advanceTimersByTimeAsync(1000)
      expect(events.at(-1)).toMatchObject({ link: 'online', sessionIds: 'all', refreshFiles: true })
      rejectOld(new CodexHostError('not-ready', 'CH is disconnected'))
      await expect(old).rejects.toThrow('尚未就绪')
      await vi.advanceTimersByTimeAsync(2000)
      expect(client.openEvents).toHaveBeenCalledTimes(2)
      expect(client.chat).not.toHaveBeenCalled()
    } finally {
      service.dispose()
      vi.useRealTimers()
    }
  })

  it('requests a file refresh when the service changes epoch without losing its event stream', async () => {
    let send!: (epoch: string) => void
    client.openEvents.mockResolvedValueOnce(
      new ReadableStream({
        start(c) {
          send = (epoch) =>
            c.enqueue(
              new TextEncoder().encode(
                JSON.stringify({ type: 'hello', cursor: { epoch, sequence: 1 } }) + '\n',
              ),
            )
        },
      }),
    )
    service.watch([MACHINE])
    send('first')
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('online'))
    const previous = events.length
    send('second')
    await vi.waitFor(() => expect(events.length).toBeGreaterThan(previous))
    expect(events.at(-1)).toMatchObject({ link: 'online', sessionIds: 'all', refreshFiles: true })
  })

  it('ignores a late hello from an old stream after replacing credentials', async () => {
    let resolve!: (value: ReadableStream<Uint8Array>) => void
    client.openEvents
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r
          }),
      )
      .mockRejectedValueOnce(new CodexHostError('auth', 'expired'))
    service.watch([MACHINE])
    service.credentialsChanged(MACHINE)
    await vi.waitFor(() => expect(events.at(-1)?.link).toBe('auth-failed'))
    const cancel = vi.fn()
    resolve(
      new ReadableStream({
        start(c) {
          c.enqueue(
            new TextEncoder().encode('{"type":"hello","cursor":{"epoch":"old","sequence":1}}\n'),
          )
        },
        cancel,
      }),
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(events.at(-1)?.link).toBe('auth-failed')
    expect(cancel).toHaveBeenCalled()
  })

  it('does not reconnect a different host at the saved address', async () => {
    vi.useFakeTimers()
    try {
      client.openEvents.mockRejectedValue(new CodexHostIdentityError())
      service.watch([MACHINE])
      await vi.advanceTimersByTimeAsync(30000)
      expect(() => service.retryConnection(MACHINE)).toThrow('身份')
      await vi.advanceTimersByTimeAsync(30000)
      expect(service.linkDiagnostics(MACHINE).state).toBe('identity-mismatch')
      expect(client.openEvents).toHaveBeenCalledTimes(1)
    } finally {
      service.dispose()
      vi.useRealTimers()
    }
  })

  it('manual reconnect respects Retry-After', async () => {
    vi.useFakeTimers()
    try {
      client.openEvents.mockRejectedValue(
        new CodexHostError('rate-limited', 'later', { retryAfterSec: 45 }),
      )
      service.watch([MACHINE])
      await vi.advanceTimersByTimeAsync(16000)
      expect(events.at(-1)).toMatchObject({
        link: 'offline',
        retryAt: Date.now() + 29000,
        rateLimited: true,
      })
      expect(() => service.retryConnection(MACHINE)).toThrow('限流')
      await vi.advanceTimersByTimeAsync(28000)
      expect(client.openEvents).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1000)
      expect(client.openEvents).toHaveBeenCalledTimes(2)
    } finally {
      service.dispose()
      vi.useRealTimers()
    }
  })

  it.each(['same', 'epoch', 'origin', 'token', 'peer'])(
    'scopes handoff readiness across a %s reconnect',
    async (mode) => {
      vi.useFakeTimers()
      const saved = { ...connection }
      const manifest = vi
        .fn()
        .mockResolvedValueOnce({ version: '0.55.0' })
        .mockResolvedValue({ version: '0.54.0' })
      Object.assign(client, { manifest, supportsKnownTurns: false })
      let close!: () => void
      let epoch = 'e1'
      client.openEvents.mockImplementation(
        async () =>
          new ReadableStream({
            start(controller) {
              close = () => controller.close()
              controller.enqueue(
                new TextEncoder().encode(
                  JSON.stringify({ type: 'hello', cursor: { epoch, sequence: 1 } }) + '\n',
                ),
              )
            },
          }),
      )
      try {
        service.watch([MACHINE])
        await vi.advanceTimersByTimeAsync(0)
        expect(await service.checkHandoff(ref)).toBe(true)
        close()
        await vi.advanceTimersByTimeAsync(0)
        expect((await service.listWorkspace(ref)).canHandoff).toBe(false)
        if (mode === 'epoch') epoch = 'e2'
        if (mode === 'origin') connection.origin = 'http://127.0.0.1:4411'
        if (mode === 'token') connection.token = 'replacement'
        if (mode === 'peer') connection.studioPeer = true
        await vi.advanceTimersByTimeAsync(3000)
        expect(service.linkDiagnostics(MACHINE).state).toBe('online')
        expect(await service.checkHandoff(ref)).toBe(mode === 'same')
        expect(manifest).toHaveBeenCalledTimes(mode === 'same' || mode === 'peer' ? 1 : 2)
      } finally {
        service.dispose()
        delete connection.studioPeer
        Object.assign(connection, saved)
        vi.useRealTimers()
      }
    },
  )

  it('rejects a late capability probe across an in-band Host restart and allows fresh verification', async () => {
    let hello!: (epoch: string) => void
    let resolve!: (value: unknown) => void
    const manifest = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done
          }),
      )
      .mockResolvedValue({ version: '0.55.0' })
    Object.assign(client, { manifest })
    client.openEvents.mockResolvedValue(
      new ReadableStream({
        start(controller) {
          hello = (epoch) =>
            controller.enqueue(
              new TextEncoder().encode(
                JSON.stringify({ type: 'hello', cursor: { epoch, sequence: 1 } }) + '\n',
              ),
            )
        },
      }),
    )
    service.watch([MACHINE])
    hello('e1')
    await vi.waitFor(() => expect(service.linkDiagnostics(MACHINE).epoch).toBe('e1'))
    const pending = service.checkHandoff(ref)
    hello('e2')
    await vi.waitFor(() => expect(service.linkDiagnostics(MACHINE).epoch).toBe('e2'))
    resolve({ version: '0.55.0' })
    expect(await pending).toBe(false)
    expect(await service.checkHandoff(ref)).toBe(true)
    expect(manifest).toHaveBeenCalledTimes(2)
  })

  it('replays from the final event cursor across reconnecting, offline and online', async () => {
    vi.useFakeTimers()
    try {
      const frame = (sequence: number) =>
        new TextEncoder().encode(
          JSON.stringify({ type: 'hello', reset: false, cursor: { epoch: 'e', sequence } }) + '\n',
        )
      client.openEvents
        .mockResolvedValueOnce(
          new ReadableStream({
            start(c) {
              c.enqueue(frame(2))
              c.close()
            },
          }),
        )
        .mockRejectedValue(new CodexHostError('unreachable', 'offline'))
      service.watch([MACHINE])
      await vi.advanceTimersByTimeAsync(16000)
      expect(events.map((e) => e.link)).toContain('reconnecting')
      expect((await service.listWorkspace(ref)).link).toBe('offline')
      client.openEvents.mockResolvedValueOnce(
        new ReadableStream({
          start(c) {
            c.enqueue(frame(3))
          },
        }),
      )
      await vi.advanceTimersByTimeAsync(16000)
      expect(client.openEvents).toHaveBeenLastCalledWith(
        { epoch: 'e', sequence: 2 },
        expect.anything(),
      )
      expect(events.at(-1)).toMatchObject({ link: 'online', sessionIds: 'all' })
    } finally {
      service.dispose()
      vi.useRealTimers()
    }
  })

  it('resumes at the last processed event when a replay disconnects before its hello target', async () => {
    vi.useFakeTimers()
    const stream = (...lines: string[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(lines.join('\n') + '\n'))
          controller.close()
        },
      })
    const target = '{"type":"hello","cursor":{"epoch":"e","sequence":9}}'
    client.openEvents
      .mockResolvedValueOnce(stream('{"type":"hello","cursor":{"epoch":"e","sequence":2}}'))
      .mockResolvedValueOnce(stream(target))
      .mockResolvedValueOnce(
        stream(target, '{"type":"changed","cursor":{"epoch":"e","sequence":3}}'),
      )
    try {
      service.watch([MACHINE])
      await vi.advanceTimersByTimeAsync(33000)
      expect(client.openEvents.mock.calls.map(([cursor]) => cursor)).toEqual([
        undefined,
        { epoch: 'e', sequence: 2 },
        { epoch: 'e', sequence: 2 },
        { epoch: 'e', sequence: 3 },
      ])
    } finally {
      service.dispose()
      vi.useRealTimers()
    }
  })

  it('defers directory work for both leading and trailing lag resyncs while flapping', async () => {
    vi.useFakeTimers()
    const note = vi.spyOn(CodexHostThreadDirectory.prototype, 'noteEvent')
    const projected = vi.fn()
    const unsubscribe = service.subscribe(projected)
    let push!: (event: Record<string, unknown>) => void
    let drops = 3
    client.openEvents.mockImplementation(
      async () =>
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder()
            push = (event) => controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'))
            push({ type: 'hello', cursor: { epoch: 'e', sequence: 1 } })
            if (drops-- > 0) controller.close()
          },
        }),
    )
    try {
      service.watch([MACHINE])
      await vi.advanceTimersByTimeAsync(33000)
      expect(events.at(-1)).toMatchObject({ link: 'online', deferBackground: true })
      projected.mockClear()
      note.mockClear()
      push({ type: 'changed', method: 'thread/started' })
      for (const sequence of [2, 3])
        push({ type: 'hello', reset: true, cursor: { epoch: 'e', sequence } })
      await vi.advanceTimersByTimeAsync(1500)
      expect(note).not.toHaveBeenCalled()
      expect(projected).toHaveBeenCalledTimes(2)
      for (const [event] of projected.mock.calls)
        expect(event).toMatchObject({ link: 'online', sessionIds: 'all', deferBackground: true })
    } finally {
      unsubscribe()
      note.mockRestore()
      service.dispose()
      vi.useRealTimers()
    }
  })

  it('resumes a watched machine after replacing rejected credentials', async () => {
    client.openEvents.mockRejectedValueOnce(new CodexHostError('auth', '令牌失效'))
    service.watch([MACHINE])
    await vi.waitFor(async () =>
      expect((await service.listWorkspace(ref)).link).toBe('auth-failed'),
    )
    client.openEvents.mockResolvedValueOnce(
      new ReadableStream({
        start(c) {
          c.enqueue(
            new TextEncoder().encode(
              JSON.stringify({ type: 'hello', cursor: { epoch: 'new', sequence: 1 } }) + '\n',
            ),
          )
        },
      }),
    )
    service.credentialsChanged(MACHINE)
    await vi.waitFor(async () => expect((await service.listWorkspace(ref)).link).toBe('online'))
    expect(events.at(-1)?.sessionIds).toBe('all')
  })

  it('marks a turn running before a Host restart as interrupted by the restart', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'long' })
    await service.readSession('th1')
    client.snapshot.mockResolvedValueOnce({
      cursor: { epoch: 'e2', sequence: 1 },
      turnsPage: { data: [{ id: 't1', status: 'interrupted', items: [] }] },
      interactions: [],
    })
    const view = await service.readSession('th1')
    expect(view.turns[0]).toMatchObject({ interruptReason: 'host-restart' })
  })

  it('never reports an unknown outcome as completed', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    client.snapshot.mockResolvedValueOnce({
      cursor: { epoch: 'e1', sequence: 1 },
      turnsPage: {
        data: [
          { id: 't1', status: 'completed', codexhostTurnOutcome: { status: 'unknown' }, items: [] },
        ],
      },
      interactions: [],
    })
    expect((await service.readSession('th1')).turns[0]!.state).toBe('unknown')
  })

  it('keeps an explicit unknown outcome over interrupted or failed', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    for (const status of ['interrupted', 'failed']) {
      client.snapshot.mockResolvedValueOnce({
        cursor: { epoch: 'e1', sequence: 1 },
        turnsPage: {
          data: [{ id: 't1', status, codexhostTurnOutcome: { status: 'unknown' }, items: [] }],
        },
        interactions: [],
      })
      expect((await service.readSession('th1')).turns[0]!.state).toBe('unknown')
    }
  })

  it('only labels Codex cancel as stopping the turn; decline does not', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    const snapshot = approvalSnapshot()
    snapshot.interactions[0]!.request.method = 'item/fileChange/requestApproval'
    snapshot.interactions[0]!.interaction.actions = [
      { id: 'accept', label: 'Allow', effect: 'allowOnce' },
      { id: 'decline', label: 'Decline', effect: 'deny' },
      { id: 'cancel', label: 'Cancel', effect: 'deny' },
    ]
    client.snapshot.mockResolvedValue(snapshot)
    const view = await service.readSession('th1')
    expect(view.interactions[0]!.actions.map((action) => action.stopsTurn)).toEqual([
      false,
      false,
      true,
    ])
    await service.respond({ sessionId: 'th1', requestId: 'r1', actionId: 'decline' })
    client.snapshot.mockResolvedValue({
      cursor: { epoch: 'e1', sequence: 9 },
      turnsPage: { data: [{ id: 't1', status: 'interrupted', items: [] }] },
      interactions: [],
    })
    expect((await service.readSession('th1')).turns[0]!.interruptReason).toBeUndefined()
  })

  it('forgets the denial when CodexHost did not take the answer', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    client.respond.mockRejectedValueOnce(new CodexHostError('timeout', 'slow'))
    await expect(
      service.respond({ sessionId: 'th1', requestId: 'r1', actionId: 'cancel' }),
    ).rejects.toThrow()
    client.snapshot.mockResolvedValueOnce({
      cursor: { epoch: 'e1', sequence: 9 },
      turnsPage: { data: [{ id: 't1', status: 'interrupted', items: [] }] },
      interactions: [],
    })
    expect((await service.readSession('th1')).turns[0]!.interruptReason).toBeUndefined()
  })

  it('forgets the stop reason when the interrupt failed', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    client.chat.mockRejectedValueOnce(new CodexHostError('timeout', 'slow'))
    await service.readSession('th1')
    await expect(
      service.interrupt({ sessionId: 'th1', ref, turnId: 't1', epoch: 'e1' }),
    ).rejects.toThrow()
    client.snapshot.mockResolvedValueOnce({
      cursor: { epoch: 'e1', sequence: 9 },
      turnsPage: { data: [{ id: 't1', status: 'interrupted', items: [] }] },
      interactions: [],
    })
    expect((await service.readSession('th1')).turns[0]!.interruptReason).toBeUndefined()
  })

  it('distinguishes temporary unloading from an authoritative missing thread', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    client.snapshot.mockRejectedValueOnce(new CodexHostError('remote-error', 'thread not loaded'))
    expect(await service.readSession('th1')).not.toHaveProperty('threadDeleted', true)
    client.snapshot.mockRejectedValueOnce(new CodexHostError('remote-error', 'thread not found'))
    expect(await service.readSession('th1')).toHaveProperty('threadDeleted', true)
  })

  it('forgets only a confirmed removed thread in the local index', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    await expect(service.forgetRemoved('th1')).rejects.toThrow('仍然存在')
    client.snapshot.mockRejectedValueOnce(new CodexHostError('remote-error', 'thread not found'))
    const calls = client.chat.mock.calls.length
    await service.forgetRemoved('th1')
    expect(store.get('th1')).toBeNull()
    expect(client.chat).toHaveBeenCalledTimes(calls)
  })

  it('marks a session removed only when the Host says the Thread is gone', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    client.snapshot.mockRejectedValueOnce(
      new CodexHostError('remote-error', 'model gpt-x not found'),
    )
    await expect(service.readSession('th1')).rejects.toThrow('model gpt-x not found')
    expect(service.connectionBusy(MACHINE)).toBe(true)
    client.snapshot.mockRejectedValueOnce(
      new CodexHostError('remote-error', 'CodexHost：no rollout found for thread id th1'),
    )
    expect((await service.readSession('th1')).removed).toBe(true)
    expect(service.connectionBusy(MACHINE)).toBe(false)
    client.snapshot.mockRejectedValueOnce(new CodexHostError('unreachable', 'thread not found'))
    await expect(service.readSession('th1')).rejects.toMatchObject({
      code: 'OFFLINE',
      message: '本次请求未能连接到 CodexHost',
    })
  })

  it('ignores a stale missing-thread reply after changing credentials', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    await service.readSession('th1', false, false)
    client.snapshot.mockRejectedValueOnce(new CodexHostError('remote-error', 'thread not found'))
    const pending = service.readSession('th1')
    service.credentialsChanged(MACHINE)
    await expect(pending).rejects.toMatchObject({ code: 'STALE' })
    expect(service.connectionBusy(MACHINE)).toBe(true)
  })

  it('treats a second stop as already stopped', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    client.chat.mockRejectedValueOnce(
      new CodexHostError('remote-error', 'CodexHost：no active turn'),
    )
    await service.readSession('th1')
    await expect(
      service.interrupt({ sessionId: 'th1', ref, turnId: 't1', epoch: 'e1' }),
    ).resolves.toBeUndefined()
  })

  it('asks for a refresh when an approval meets a restarted Host', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    client.respond.mockRejectedValueOnce(
      new CodexHostError(
        'remote-error',
        'Host generation changed, refresh the pending interaction',
      ),
    )
    await expect(
      service.respond({ sessionId: 'th1', requestId: 'r1', actionId: 'accept' }),
    ).rejects.toThrow('已重启')
  })

  it('rechecks a background session on completion before allowing a connection switch', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    await service.readSession('th1', false, false)
    service.permissionsChanged(MACHINE)
    expect(service.connectionBusy(MACHINE)).toBe(true)
    let send!: (event: unknown) => void
    client.openEvents.mockResolvedValueOnce(
      new ReadableStream({
        start(controller) {
          send = (event) =>
            controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'))
        },
      }),
    )
    service.watch([MACHINE])
    send({ type: 'hello', cursor: { epoch: 'e1', sequence: 3 } })
    await vi.waitFor(() => expect(client.snapshot).toHaveBeenCalledTimes(2))
    expect(service.connectionBusy(MACHINE)).toBe(true)
    client.snapshot.mockResolvedValueOnce({
      cursor: { epoch: 'e1', sequence: 4 },
      turnsPage: { data: [{ id: 't1', status: 'completed', items: [] }] },
      interactions: [],
    })
    send({
      type: 'changed',
      method: 'turn/completed',
      threadId: 'th1',
      cursor: { epoch: 'e1', sequence: 4 },
    })
    await vi.waitFor(() => expect(service.connectionBusy(MACHINE)).toBe(false))
    expect(client.respond).not.toHaveBeenCalled()
  })

  it('turns change notifications of its own sessions into renderer refreshes', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    const lines = [
      { type: 'hello', version: 1, cursor: { epoch: 'e1', sequence: 3 }, reset: true },
      { type: 'changed', cursor: { epoch: 'e1', sequence: 4 }, threadId: 'th1', method: 'x' },
      {
        type: 'changed',
        cursor: { epoch: 'e1', sequence: 5 },
        threadId: 'other',
        method: 'turn/completed',
      },
      {
        type: 'changed',
        cursor: { epoch: 'e1', sequence: 6 },
        threadId: 'th1',
        method: 'turn/completed',
      },
    ]
    client.openEvents.mockResolvedValueOnce(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(lines.map((l) => JSON.stringify(l)).join('\n') + '\n'),
          )
        },
      }),
    )
    service.watch([MACHINE])
    await vi.waitFor(() => expect(events.some((event) => event.link === 'online')).toBe(true))
    await vi.waitFor(() =>
      expect(
        events.some((event) => Array.isArray(event.sessionIds) && event.sessionIds[0] === 'th1'),
      ).toBe(true),
    )
    expect(JSON.stringify(events)).not.toContain('other')
    expect(onTurnSettled).toHaveBeenCalledExactlyOnceWith(MACHINE, [ref.path])
    expect(JSON.stringify(events)).not.toContain(connection.token)
    service.watch([])
  })

  it('adds the context window without delaying the conversation, and stops asking an older host', async () => {
    store.upsert({
      id: 'th1',
      harness: 'codex',
      workspacePath: ref.path,
      machineId: MACHINE,
      title: 'usage',
      createdAt: 1,
      updatedAt: 1,
    })
    client.openEvents.mockImplementation(
      async () =>
        new ReadableStream({
          start(controller) {
            const hello = { type: 'hello', version: 1, cursor: { epoch: 'e1', sequence: 1 } }
            controller.enqueue(new TextEncoder().encode(JSON.stringify(hello) + '\n'))
          },
        }),
    )
    client.snapshot.mockImplementation(async () => ({ ...approvalSnapshot(), interactions: [] }))
    const fallback = client.call.getMockImplementation()!
    let usage: () => Promise<unknown> = async () => ({
      usage: { contextUsedTokens: 64_600, contextWindowTokens: 258_400 },
    })
    const asked = () =>
      client.call.mock.calls.filter(([method]) => method === 'codexhost/thread/usage/inspect')
    client.call.mockImplementation(async (method: string) =>
      method === 'codexhost/thread/usage/inspect' ? usage() : fallback(method),
    )
    service.watch([MACHINE])
    await vi.waitFor(() => expect(service.linkDiagnostics(MACHINE).state).toBe('online'))
    events.length = 0

    const key = sessionKey({ id: 'th1', machineId: MACHINE, workspacePath: ref.path })
    expect((await service.readSession(key)).contextUsage).toBeUndefined()
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({ sessionIds: ['th1'], contentOnly: true }),
      ),
    )
    expect((await service.readSession(key)).contextUsage).toMatchObject({
      totalTokens: 64_600,
      percentage: 25,
    })

    usage = async () => {
      throw new CodexHostError('incompatible', 'unsupported', { rpcCode: -32601 })
    }
    await vi.waitFor(async () => {
      await service.readSession(key)
      expect(asked().length).toBeGreaterThan(2)
    })
    const count = asked().length
    await service.readSession(key)
    expect(asked()).toHaveLength(count)
  })

  it('coalesces high-frequency streaming deltas into contentOnly events and flushes immediately on turn/completed', async () => {
    vi.useFakeTimers()
    let push!: (event: Record<string, unknown>) => void
    try {
      store.upsert({
        id: 'th1',
        harness: 'codex',
        workspacePath: ref.path,
        machineId: MACHINE,
        title: 'stream',
        createdAt: 1,
        updatedAt: 1,
      })
      client.openEvents.mockImplementation(
        async () =>
          new ReadableStream({
            start(controller) {
              const encoder = new TextEncoder()
              push = (event) => controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'))
              push({ type: 'hello', version: 1, cursor: { epoch: 'e1', sequence: 1 } })
            },
          }),
      )
      service.watch([MACHINE])
      await vi.advanceTimersByTimeAsync(0)
      events.length = 0

      for (let seq = 2; seq <= 11; seq++) {
        push({
          type: 'changed',
          cursor: { epoch: 'e1', sequence: seq },
          threadId: 'th1',
          method: 'item/agentMessage/delta',
        })
      }
      await vi.advanceTimersByTimeAsync(0)
      // Leading event fires immediately, remaining 9 deltas coalesce into one trailing emit.
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ sessionIds: ['th1'], contentOnly: true })
      expect(parseCodexHostSessionChangedEvent(events[0])?.contentOnly).toBe(true)

      await vi.advanceTimersByTimeAsync(100)
      expect(events).toHaveLength(2)
      expect(events[1]).toMatchObject({ sessionIds: ['th1'], contentOnly: true })

      // A delta arriving right after a trailing flush stays in cooldown instead of double-firing.
      push({
        type: 'changed',
        cursor: { epoch: 'e1', sequence: 12 },
        threadId: 'th1',
        method: 'item/agentMessage/delta',
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(events).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(100)
      expect(events).toHaveLength(3)
      // Once idle for a full cooldown window, the next delta fires immediately again.
      await vi.advanceTimersByTimeAsync(100)

      // Another delta during cooldown followed by turn/completed flushes immediately without waiting 100 ms.
      push({
        type: 'changed',
        cursor: { epoch: 'e1', sequence: 13 },
        threadId: 'th1',
        method: 'item/agentMessage/delta',
      })
      push({
        type: 'changed',
        cursor: { epoch: 'e1', sequence: 14 },
        threadId: 'th1',
        method: 'item/agentMessage/delta',
      })
      push({
        type: 'changed',
        cursor: { epoch: 'e1', sequence: 15 },
        threadId: 'th1',
        method: 'turn/completed',
      })
      await vi.advanceTimersByTimeAsync(0)
      // Seq 13 leading + seq 15 immediate flush (absorbing seq 14).
      expect(events).toHaveLength(5)
      expect(events[4]).toMatchObject({ sessionIds: ['th1'], contentOnly: true, urgent: true })
      expect(parseCodexHostSessionChangedEvent(events[4])?.urgent).toBe(true)
      expect(parseCodexHostSessionChangedEvent(events[0])?.urgent).toBeUndefined()
      await vi.advanceTimersByTimeAsync(200)
      expect(events).toHaveLength(5)
    } finally {
      service.dispose()
      vi.useRealTimers()
    }
  })

  it('coalesces in-band same-epoch lag resets without reloading files, wiping turn cache, or aborting in-flight reads', async () => {
    vi.useFakeTimers()
    const invalidateFileAccess = vi.fn()
    const localEvents: CodexHostSessionChangedEvent[] = []
    const localService = new CodexHostSessionService({
      connections: {
        list: () => [],
        get: (id) => (id === MACHINE ? connection : null),
      },
      store,
      emit: (event) => localEvents.push(event),
      createClient: () => client as unknown as CodexHostClient,
      invalidateFileAccess,
      random: () => 0.5,
    })
    let push!: (event: Record<string, unknown>) => void
    try {
      store.upsert({
        id: 'th1',
        harness: 'codex',
        workspacePath: ref.path,
        machineId: MACHINE,
        title: 'stream',
        createdAt: 1,
        updatedAt: 1,
      })
      Object.assign(client, { supportsKnownTurns: true })
      client.openEvents.mockResolvedValueOnce(
        new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder()
            push = (event) => controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'))
            push({ type: 'hello', version: 1, reset: true, cursor: { epoch: 'e1', sequence: 1 } })
          },
        }),
      )
      localService.watch([MACHINE])
      await vi.advanceTimersByTimeAsync(0)
      expect(invalidateFileAccess).toHaveBeenCalledTimes(1)

      const doneTurn = {
        id: 'past',
        status: 'completed',
        startedAt: 0,
        fingerprint: 'fp-1',
        items: [{ type: 'agentMessage', id: 'a1', text: 'cached' }],
      }
      client.snapshot.mockResolvedValueOnce({
        thread: { id: 'th1', cwd: ref.path },
        cursor: { epoch: 'e1', sequence: 2 },
        turnsPage: { data: [doneTurn] },
      })
      await localService.readSession('th1', false)
      expect(client.snapshot).toHaveBeenLastCalledWith('th1', { knownTurns: [] })

      let releaseRead!: (value: unknown) => void
      client.snapshot.mockReturnValueOnce(
        new Promise((resolve) => {
          releaseRead = resolve
        }),
      )
      const inFlight = localService.readSession('th1', false)
      await vi.advanceTimersByTimeAsync(0)
      expect(client.snapshot).toHaveBeenLastCalledWith('th1', {
        knownTurns: [{ id: 'past', fingerprint: 'fp-1' }],
      })

      localEvents.length = 0
      invalidateFileAccess.mockClear()

      // Burst of 5 in-band same-epoch lag resets with advancing sequence numbers.
      // A pending streaming delta during the same cooldown must still flush rather than be dropped.
      push({
        type: 'changed',
        cursor: { epoch: 'e1', sequence: 10 },
        threadId: 'th1',
        method: 'item/agentMessage/delta',
      })
      push({
        type: 'changed',
        cursor: { epoch: 'e1', sequence: 11 },
        threadId: 'th1',
        method: 'item/agentMessage/delta',
      })
      await vi.advanceTimersByTimeAsync(0)
      localEvents.length = 0

      for (const sequence of [20, 45, 70, 95, 120]) {
        push({ type: 'hello', version: 1, reset: true, cursor: { epoch: 'e1', sequence } })
      }
      await vi.advanceTimersByTimeAsync(0)

      // Leading sync emits once without refreshFiles, does not invalidate file access, and keeps in-flight read alive.
      expect(invalidateFileAccess).not.toHaveBeenCalled()
      expect(localEvents).toHaveLength(1)
      expect(localEvents[0]).toMatchObject({ link: 'online', sessionIds: 'all' })
      expect(localEvents[0]?.refreshFiles).toBeUndefined()
      expect(localService.linkDiagnostics(MACHINE)).toMatchObject({
        resets: 1,
        lagResets: 5,
      })

      releaseRead({
        thread: { id: 'th1', cwd: ref.path },
        cursor: { epoch: 'e1', sequence: 120 },
        turnsPage: { data: [{ ...doneTurn, unchanged: true, items: [] }] },
      })
      const view = await inFlight
      expect(view.turns[0]?.items[0]).toMatchObject({ text: 'cached' })

      // Pending contentOnly delta flushes at 100 ms without being wiped by lag resync.
      await vi.advanceTimersByTimeAsync(100)
      expect(localEvents).toHaveLength(2)
      expect(localEvents[1]).toMatchObject({
        link: 'online',
        sessionIds: ['th1'],
        contentOnly: true,
      })

      // Trailing coalesced lag sync fires once after the 1500 ms cooldown.
      await vi.advanceTimersByTimeAsync(1400)
      expect(localEvents).toHaveLength(3)
      expect(localEvents[2]).toMatchObject({ link: 'online', sessionIds: 'all' })
      expect(localEvents[2]?.refreshFiles).toBeUndefined()
      expect(invalidateFileAccess).not.toHaveBeenCalled()

      // SnapshotTurns cache is still warm after the same-epoch lag resets.
      client.snapshot.mockResolvedValueOnce({
        thread: { id: 'th1', cwd: ref.path },
        cursor: { epoch: 'e1', sequence: 121 },
        turnsPage: { data: [{ ...doneTurn, unchanged: true, items: [] }] },
      })
      await localService.readSession('th1', false)
      expect(client.snapshot).toHaveBeenLastCalledWith('th1', {
        knownTurns: [{ id: 'past', fingerprint: 'fp-1' }],
      })

      // A genuine epoch change still triggers full reset, file refresh, and cache clear.
      push({ type: 'hello', version: 1, reset: true, cursor: { epoch: 'e2', sequence: 1 } })
      await vi.advanceTimersByTimeAsync(0)
      expect(invalidateFileAccess).toHaveBeenCalledTimes(1)
      expect(localEvents.at(-1)).toMatchObject({
        link: 'online',
        sessionIds: 'all',
        refreshFiles: true,
      })
      expect(localService.linkDiagnostics(MACHINE)).toMatchObject({
        resets: 2,
        lagResets: 5,
      })
      client.snapshot.mockResolvedValueOnce({
        thread: { id: 'th1', cwd: ref.path },
        cursor: { epoch: 'e2', sequence: 1 },
        turnsPage: { data: [doneTurn] },
      })
      await localService.readSession('th1', false)
      expect(client.snapshot).toHaveBeenLastCalledWith('th1', { knownTurns: [] })
    } finally {
      localService.dispose()
      vi.useRealTimers()
    }
  })

  it.each([
    ['relay backpressure', new RelayFailure('backpressure'), 'stream-relay-backpressure'],
    ['relay offline', new RelayFailure('offline'), 'stream-relay-offline'],
    ['oversized NDJSON line', new Error('event line too long'), 'stream-line-too-long'],
    [
      'socket reset cause code',
      Object.assign(new TypeError('terminated'), { cause: { code: 'ECONNRESET' } }),
      'stream-econnreset',
    ],
    [
      'nested undici cause code',
      Object.assign(new TypeError('terminated'), {
        cause: Object.assign(new Error('other side closed'), { cause: { code: 'ECONNRESET' } }),
      }),
      'stream-econnreset',
    ],
    ['terminated fetch stream', new TypeError('terminated'), 'stream-terminated'],
  ])('classifies stream disconnect for %s as %s', async (_label, failure, expected) => {
    vi.useFakeTimers()
    try {
      client.openEvents
        .mockResolvedValueOnce(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  JSON.stringify({ type: 'hello', cursor: { epoch: 'e1', sequence: 1 } }) + '\n',
                ),
              )
              controller.error(failure)
            },
          }),
        )
        .mockResolvedValue(new ReadableStream())
      service.watch([MACHINE])
      await vi.advanceTimersByTimeAsync(0)
      expect(service.linkDiagnostics(MACHINE).lastDisconnect).toBe(expected)
    } finally {
      service.dispose()
      vi.useRealTimers()
    }
  })

  it('lists remote models via codexhost/harness/inspect for native Codex and external agy with fallback', async () => {
    client.call.mockImplementation(async (method, params) => {
      if (method === 'codexhost/harness/inspect' && params?.['harnessId'] === 'antigravity') {
        return {
          status: 'ready',
          capabilities: { configuration: { selectModel: true } },
          catalog: {
            defaultModel: { id: 'gemini-4-neon' },
            models: [
              { ref: { id: 'gemini-4-neon' }, label: 'Gemini Neon (High)' },
              {
                ref: { id: 'claude-sonnet-4-6' },
                label: 'Claude Sonnet 4.6',
                resolvedModelLabel: 'Anthropic Sonnet 4.6',
              },
            ],
          },
        }
      }
      if (method === 'codexhost/harness/inspect' && params?.['harnessId'] === 'codex') {
        return {
          status: 'ready',
          capabilities: { configuration: { selectModel: false } },
          catalog: {
            defaultModel: { id: 'gpt-5.4' },
            models: [
              {
                ref: { id: 'gpt-5.4' },
                label: 'GPT-5.4',
                fastModel: { id: 'gpt-5.4', serviceTier: 'priority' },
              },
            ],
          },
        }
      }
      throw new CodexHostError('remote-error', 'Method not found', { rpcCode: -32601 })
    })

    const agyCatalog = await service.listModels({ ref, harness: 'antigravity' })
    expect(agyCatalog.status).toBe('ready')
    expect(agyCatalog.supportsLiveSwitch).toBe(true)
    expect(agyCatalog.defaultModelId).toBe('gemini-4-neon')
    expect(agyCatalog.models).toEqual([
      expect.objectContaining({
        id: 'gemini-4-neon',
        displayName: 'Gemini Neon (High)',
        group: 'Gemini 系列',
        pool: 'gemini',
        isDefault: true,
      }),
      expect.objectContaining({
        id: 'claude-sonnet-4-6',
        displayName: 'Claude Sonnet 4.6',
        description: 'Anthropic Sonnet 4.6',
        group: 'Claude / GPT 系列',
        pool: 'claude-gpt',
      }),
    ])

    const codexCatalog = await service.listModels({ ref, harness: 'codex', force: true })
    expect(codexCatalog.status).toBe('ready')
    expect(codexCatalog.supportsLiveSwitch).toBe(false)
    expect(codexCatalog.models.map((item) => item.id)).toEqual(['gpt-5.4', 'gpt-5.4 priority'])

    const legacy = await service.listModels({ ref, harness: 'legacy-tool' })
    expect(legacy.status).toBe('unavailable')
    expect(legacy.error).toContain('暂不支持')
  })

  it('passes selected model on createSession for native Codex and external harnesses', async () => {
    service.setChatEnabled(MACHINE, true)
    client.call.mockImplementation(async (method) => {
      if (method === 'codexhost/harness/plugins/list') {
        return { plugins: [{ id: 'antigravity', name: 'Antigravity' }] }
      }
      if (method === 'codexhost/harness/inspect') {
        return {
          status: 'ready',
          permissionModes: { defaultModeId: 'default', modes: [{ id: 'default' }] },
        }
      }
      return {}
    })

    await service.createSession({
      ref,
      harness: 'codex',
      model: 'gpt-5.4 priority',
      text: 'hello codex',
    })
    expect(client.chat).toHaveBeenCalledWith('thread/start', {
      cwd: '/w/proj',
      model: { id: 'gpt-5.4', serviceTier: 'priority' },
    })

    client.chat.mockClear()
    client.chat.mockImplementation(async (method) =>
      method === 'thread/start'
        ? { thread: { id: 'th2', cwd: '/w/proj' } }
        : { turn: { id: 't2' } },
    )
    await service.createSession({
      ref,
      harness: 'antigravity',
      model: 'gemini-4-neon',
      text: 'hello agy',
    })
    expect(client.chat).toHaveBeenCalledWith('thread/start', {
      cwd: '/w/proj',
      model: harnessRoute({
        harnessId: 'antigravity',
        model: { id: 'gemini-4-neon' },
        permissionModeId: 'default',
      }),
    })

    await expect(
      service.createSession({
        purpose: 'create-home',
        ref,
        harness: 'codex',
        model: 'gpt-5.4',
        text: 'home',
      }),
    ).rejects.toThrow('首页创建仅支持当前项目的 Codex 文本会话')
  })

  it('switches an existing session model via codexhost/thread/model/select with guards and error mapping', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    client.chat.mockClear()
    client.chat.mockResolvedValueOnce({
      effectiveModel: { id: 'gpt-5.4', serviceTier: 'priority' },
      resolvedModelLabel: 'GPT-5.4 (Fast)',
    })

    const result = await service.selectModel({
      sessionId: 'th1',
      ref,
      model: 'gpt-5.4 priority',
    })
    expect(client.chat).toHaveBeenCalledWith('codexhost/thread/model/select', {
      threadId: 'th1',
      model: { id: 'gpt-5.4', serviceTier: 'priority' },
    })
    expect(result).toEqual({
      effectiveModel: 'gpt-5.4 priority',
      resolvedModelLabel: 'GPT-5.4 (Fast)',
    })

    client.chat.mockRejectedValueOnce(
      new CodexHostError('remote-error', 'Method not found', { rpcCode: -32601 }),
    )
    await expect(service.selectModel({ sessionId: 'th1', ref, model: 'gpt-5.4' })).rejects.toThrow(
      '不支持在已有会话中切换模型',
    )

    client.chat.mockRejectedValueOnce(
      new CodexHostError('remote-error', 'sessionBusy: active turn'),
    )
    await expect(
      service.selectModel({ sessionId: 'th1', ref, model: 'gpt-5.4' }),
    ).rejects.toMatchObject({ code: 'BUSY' })

    service.setChatEnabled(MACHINE, false)
    await expect(
      service.selectModel({ sessionId: 'th1', ref, model: 'gpt-5.4' }),
    ).rejects.toMatchObject({ code: 'CHAT_DISABLED' })
  })

  it.each(['claude-code', 'custom-ai'])(
    'deduplicates %s models and validates tiered defaults',
    (harness) => {
      const catalog = parseCodexHostModelCatalog(
        harness,
        {
          status: 'ready',
          catalog: {
            defaultModel: 'x ultrafast',
            models: [
              null,
              { ref: 'x', label: 'X', fastModel: { id: 'x', serviceTier: 'ultrafast' } },
              { ref: 'x', fastModel: 'x ultrafast' },
              { ref: 'bad tier' },
              { ref: 'y', fastModel: { id: 'y', serviceTier: 'invalid' } },
            ],
          },
        },
        123,
      )
      expect(catalog.models).toEqual([
        { id: 'x', displayName: 'X' },
        { id: 'x ultrafast', displayName: 'X (Ultrafast)', isDefault: true },
        { id: 'y', displayName: 'y' },
      ])
      expect(catalog.defaultModelId).toBe('x ultrafast')
      expect(
        parseCodexHostModelCatalog(
          harness,
          { status: 'ready', catalog: { models: {}, defaultModel: 'bad tier' } },
          0,
        ),
      ).toMatchObject({ status: 'unavailable', defaultModelId: null, models: [] })
    },
  )

  it('handles real legacy inspect errors, refresh fallback and caller timeout without enabling chat', async () => {
    const input = { ref, harness: 'codex' }
    client.call.mockRejectedValueOnce(
      new CodexHostError('incompatible', 'old', { rpcCode: -32601 }),
    )
    expect(await service.listModels(input)).toMatchObject({
      status: 'unavailable',
      supportsLiveSwitch: false,
    })
    const invalid = new CodexHostError('remote-error', 'old params', { rpcCode: -32602 })
    client.call
      .mockRejectedValueOnce(invalid)
      .mockResolvedValueOnce({ status: 'ready', catalog: { models: [{ ref: 'x' }] } })
    expect((await service.listModels({ ...input, force: true })).status).toBe('ready')
    expect(client.call).toHaveBeenLastCalledWith(
      'codexhost/harness/inspect',
      { harnessId: 'codex', cwd: ref.path },
      expect.anything(),
    )
    client.call.mockRejectedValueOnce(invalid)
    expect((await service.listModels(input)).status).toBe('unavailable')
    vi.useFakeTimers()
    try {
      client.call.mockImplementationOnce(
        (_method, _params, { signal }) =>
          new Promise((_, reject) =>
            signal.addEventListener('abort', () =>
              reject(new CodexHostError('cancelled', 'cancelled')),
            ),
          ),
      )
      const pending = service.listModels(input)
      await vi.advanceTimersByTimeAsync(15000)
      expect(await pending).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('超时'),
      })
    } finally {
      vi.useRealTimers()
    }
    expect(service.isChatEnabled(MACHINE)).toBe(false)
    expect(client.chat).not.toHaveBeenCalled()
  })

  it('rejects daily report draft preparation before probing a chat-disabled machine', async () => {
    await expect(
      service.reportingRuntime(ref, ['codex'], new AbortController().signal),
    ).rejects.toMatchObject({ code: 'CHAT_DISABLED' })
    expect(client.call).not.toHaveBeenCalled()
    expect(client.chat).not.toHaveBeenCalled()
  })

  it('never retries model writes or falls back to a silent model on bad parameters', async () => {
    const input = { ref, harness: 'codex', model: 'x', text: 'hi' }
    await expect(service.createSession(input)).rejects.toMatchObject({ code: 'CHAT_DISABLED' })
    service.setChatEnabled(MACHINE, true)
    await expect(service.createSession({ ...input, model: '' })).rejects.toThrow('无效')
    const invalid = new CodexHostError('remote-error', 'invalid params', { rpcCode: -32602 })
    client.chat.mockRejectedValueOnce(invalid)
    await expect(service.createSession(input)).rejects.toThrow('模型')
    expect(client.chat).toHaveBeenCalledTimes(1)
    await service.createSession(input)
    const target = { sessionId: 'th1', ref, model: 'x' }
    client.chat.mockClear()
    await expect(
      service.selectModel({ ...target, ref: { ...ref, path: '/other' } }),
    ).rejects.toMatchObject({ code: 'STALE' })
    client.chat.mockRejectedValueOnce(invalid)
    await expect(service.selectModel(target)).rejects.toThrow('模型')
    client.chat.mockRejectedValueOnce(
      new CodexHostError('remote-error', 'sessionBusy', { rpcCode: -32602 }),
    )
    await expect(service.selectModel(target)).rejects.toMatchObject({ code: 'BUSY' })
    client.chat.mockRejectedValueOnce(new CodexHostError('timeout', 'timeout'))
    await expect(service.selectModel(target)).rejects.toMatchObject({ code: 'OFFLINE' })
    expect(events.at(-1)?.sessionIds).toEqual(['th1'])
    expect(client.chat).toHaveBeenCalledTimes(3)
  })

  it('serializes switches and rejects a late receipt after chat permission is revoked', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'hi' })
    const target = { sessionId: 'th1', ref, model: 'x' }
    let finish!: () => void
    client.chat.mockClear().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ effectiveModel: 'x' })
        }),
    )
    const pending = service.selectModel(target)
    expect(service.connectionBusy(MACHINE)).toBe(true)
    await expect(service.sendMessage({ sessionId: 'th1', text: 'concurrent' })).rejects.toThrow(
      '正在切换模型',
    )
    await expect(service.selectModel(target)).rejects.toMatchObject({ code: 'BUSY' })
    service.setChatEnabled(MACHINE, false)
    finish()
    await expect(pending).rejects.toMatchObject({ code: 'CHAT_DISABLED' })
    expect(client.chat).toHaveBeenCalledTimes(1)
    service.setChatEnabled(MACHINE, true)
    client.chat.mockResolvedValueOnce({ effectiveModel: { id: 'bad tier' } })
    await expect(service.selectModel(target)).rejects.toThrow('标识无效')
    client.chat.mockResolvedValueOnce({})
    expect(await service.selectModel(target)).not.toHaveProperty('effectiveModel')
    expect(events.at(-1)?.sessionIds).toEqual(['th1'])
  })

  it('preserves unloaded thread configuration without requesting a live snapshot', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'hi' })
    client.call
      .mockResolvedValueOnce({
        thread: {
          status: { type: 'notLoaded' },
          configuration: { effectiveModel: 'x', resolvedModelLabel: 'Actual X' },
        },
      })
      .mockResolvedValueOnce({ data: [] })
    expect(await service.readSession('th1', false)).toMatchObject({
      effectiveModel: 'x',
      resolvedModelLabel: 'Actual X',
    })
    expect(client.snapshot).not.toHaveBeenCalled()
  })
})
