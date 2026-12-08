import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexHostSessionChangedEvent } from '../../shared/codexhost-session'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import { CodexHostError, type CodexHostClient } from './codexhost-client'
import type { CodexHostConnection } from './codexhost-connection-store'
import { CodexHostSessionService, harnessRoute } from './codexhost-session-service'
import { CodexHostSessionStore } from './codexhost-session-store'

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

describe('CodexHostSessionService', () => {
  let directory: string
  let store: CodexHostSessionStore
  let events: CodexHostSessionChangedEvent[]
  let client: {
    chat: ReturnType<typeof vi.fn>
    snapshot: ReturnType<typeof vi.fn>
    respond: ReturnType<typeof vi.fn>
    openEvents: ReturnType<typeof vi.fn>
  }
  let service: CodexHostSessionService

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'codexhost-session-'))
    store = new CodexHostSessionStore(directory)
    events = []
    client = {
      chat: vi.fn(async (method: string) =>
        method === 'thread/start' ? { thread: { id: 'th1' } } : { turn: { id: 't1' } },
      ),
      snapshot: vi.fn(async () => approvalSnapshot()),
      respond: vi.fn(async () => undefined),
      openEvents: vi.fn(async () => new ReadableStream()),
    }
    service = new CodexHostSessionService({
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

  it('refuses to start an AI until chat is enabled for the machine', async () => {
    await expect(service.createSession({ ref, harness: 'codex', text: 'hi' })).rejects.toThrow(
      '还没有开启对话',
    )
    expect(client.chat).not.toHaveBeenCalled()
    expect(service.listWorkspace(ref).chatEnabled).toBe(false)
  })

  it('creates a session on the workspace path, indexes it and starts the first turn', async () => {
    service.setChatEnabled(MACHINE, true)
    const session = await service.createSession({ ref, harness: 'codex', text: '写一个文件' })
    expect(client.chat).toHaveBeenNthCalledWith(1, 'thread/start', { cwd: '/w/proj' })
    expect(client.chat).toHaveBeenNthCalledWith(
      2,
      'turn/start',
      expect.objectContaining({ threadId: 'th1', input: [{ type: 'text', text: '写一个文件' }] }),
    )
    expect(session).toMatchObject({ id: 'th1', title: '写一个文件', harness: 'codex' })
    expect(service.listWorkspace(ref).sessions.map((item) => item.id)).toEqual(['th1'])
    expect(service.studioScopeThread(ref)).toBe('th1')
    expect(statSync(join(directory, 'codexhost', 'sessions.json')).mode & 0o777).toBe(0o600)
  })

  it('routes agy through its harness without a permission bypass', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'antigravity', text: 'pong' })
    expect(client.chat).toHaveBeenNthCalledWith(1, 'thread/start', {
      cwd: '/w/proj',
      model: harnessRoute({ harnessId: 'antigravity', permissionModeId: 'default' }),
    })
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
    await expect(service.interrupt('th1')).rejects.toThrow()
    client.snapshot.mockResolvedValueOnce({
      cursor: { epoch: 'e1', sequence: 9 },
      turnsPage: { data: [{ id: 't1', status: 'interrupted', items: [] }] },
      interactions: [],
    })
    expect((await service.readSession('th1')).turns[0]!.interruptReason).toBeUndefined()
  })

  it('marks a session removed only when the Host says the Thread is gone', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    client.snapshot.mockRejectedValueOnce(
      new CodexHostError('remote-error', 'model gpt-x not found'),
    )
    await expect(service.readSession('th1')).rejects.toThrow('model gpt-x not found')
    client.snapshot.mockRejectedValueOnce(
      new CodexHostError('remote-error', 'CodexHost：no rollout found for thread id th1'),
    )
    expect((await service.readSession('th1')).removed).toBe(true)
    client.snapshot.mockRejectedValueOnce(new CodexHostError('unreachable', 'thread not found'))
    await expect(service.readSession('th1')).rejects.toThrow('离线')
  })

  it('treats a second stop as already stopped', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    client.chat.mockRejectedValueOnce(
      new CodexHostError('remote-error', 'CodexHost：no active turn'),
    )
    await expect(service.interrupt('th1')).resolves.toBeUndefined()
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

  it('turns change notifications of its own sessions into renderer refreshes', async () => {
    service.setChatEnabled(MACHINE, true)
    await service.createSession({ ref, harness: 'codex', text: 'x' })
    const lines = [
      { type: 'hello', version: 1, cursor: { epoch: 'e1', sequence: 3 }, reset: true },
      { type: 'changed', cursor: { epoch: 'e1', sequence: 4 }, threadId: 'th1', method: 'x' },
      { type: 'changed', cursor: { epoch: 'e1', sequence: 5 }, threadId: 'other', method: 'x' },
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
    expect(JSON.stringify(events)).not.toContain(connection.token)
    service.watch([])
  })
})
