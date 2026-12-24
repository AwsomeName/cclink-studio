import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseTerminalConfirmationRequest, parseTerminalExecutionEvent } from '@shared/ipc/terminal'
import {
  terminalExecutionLine,
  terminalExecutionPatch,
  terminalRuntimeMatchesWorkspace,
  type TerminalExecutionEvent,
} from '@shared/terminal'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { useTerminalStore } from '../stores/terminal-store'
import { terminalAccess, terminalInputBlockReason } from './terminal-access'
import { createTerminalSnapshotReplay } from './terminal-replay'
import { buildTerminalTabDraft, isInteractiveTerminalRuntime } from './terminal-tab'

const target = { endpointId: 'host-1', workspaceId: 'ws-1', path: '/remote/repo' }
const ref = remoteWorkspaceRef(target, 'codexhost')

beforeEach(() => useTerminalStore.setState({ accessBySessionId: {} }))

describe('CodexHost terminal contract', () => {
  it('binds the runtime strictly to its host, transport and path', () => {
    const { runtime } = buildTerminalTabDraft(ref).terminal
    expect(runtime).toMatchObject({ transport: 'codexhost', cwd: ref.path, endpointId: 'host-1' })
    expect(isInteractiveTerminalRuntime(runtime)).toBe(true)
    expect(terminalRuntimeMatchesWorkspace(runtime)).toBe(true)
    for (const patch of [
      { transport: 'cclink' as const },
      { endpointId: 'host-2' },
      { cwd: '/elsewhere' },
      { cwd: undefined },
      { workspaceRef: remoteWorkspaceRef(target, 'cclink') },
    ])
      expect(terminalRuntimeMatchesWorkspace({ ...runtime, ...patch })).toBe(false)
  })

  it('rejects a confirmation request whose runtime belongs to another host', () => {
    const { runtime } = buildTerminalTabDraft(ref).terminal
    const request = {
      id: 'request-1',
      terminalSessionId: 'session-1',
      createdAt: 1,
      expiresAt: 2,
      command: 'pwd',
      actor: 'user',
      risk: 'read',
      reason: '',
      runtime,
    }
    expect(parseTerminalConfirmationRequest(request)).toBe(request)
    expect(
      parseTerminalConfirmationRequest({
        ...request,
        runtime: { ...runtime, endpointId: 'host-2' },
      }),
    ).toBeNull()
  })

  it('validates control and snapshot events and keeps control out of history', () => {
    const base = { sessionId: 'session-1', timestamp: 1 }
    for (const control of ['writable', 'readonly', 'reconnecting'] as const) {
      const event: TerminalExecutionEvent = { ...base, kind: 'control', control }
      expect(parseTerminalExecutionEvent(event)).toBe(event)
      expect(terminalExecutionPatch(event)).toBeUndefined()
      expect(terminalExecutionLine(event)).toBeUndefined()
    }
    expect(parseTerminalExecutionEvent({ ...base, kind: 'control', control: 'owner' })).toBeNull()
    expect(parseTerminalExecutionEvent({ ...base, kind: 'control' })).toBeNull()
    const output = { ...base, kind: 'output', data: '', stream: 'stdout' }
    expect(parseTerminalExecutionEvent({ ...output, reset: true })).not.toBeNull()
    expect(parseTerminalExecutionEvent({ ...output, reset: 'yes' })).toBeNull()
  })
})

describe('CodexHost input access', () => {
  it('allows input only after an explicit writable receipt for that session', () => {
    const { terminal } = buildTerminalTabDraft(ref)
    const running = { ...terminal, status: 'running' as const }
    const control = (value: 'writable' | 'readonly' | 'reconnecting', sessionId: string) =>
      useTerminalStore
        .getState()
        .appendExecutionEvent({ kind: 'control', sessionId, control: value, timestamp: 1 })
    expect(terminalInputBlockReason(running)).toContain('正在连接')
    control('writable', 'another-session')
    expect(terminalInputBlockReason(running)).toContain('正在连接')
    control('writable', running.sessionId!)
    expect(terminalInputBlockReason(running)).toBeUndefined()
    control('readonly', running.sessionId!)
    expect(terminalInputBlockReason(running)).toContain('只读')
    control('reconnecting', running.sessionId!)
    expect(terminalInputBlockReason(running)).toContain('重连')
    expect(terminalAccess({ ...running, status: 'exited' })).toBe('exited')
  })

  it('leaves local and CCLink terminals unchanged', () => {
    for (const workspaceRef of [
      { kind: 'local' as const, path: '/repo' },
      remoteWorkspaceRef(target, 'cclink'),
    ])
      expect(terminalInputBlockReason(buildTerminalTabDraft(workspaceRef).terminal)).toBeUndefined()
  })
})

it('resets in-band and suppresses replies until every queued snapshot is parsed', () => {
  const callbacks: (() => void)[] = []
  const write = vi.fn((_data: string, callback?: () => void) => {
    if (callback) callbacks.push(callback)
  })
  const replay = createTerminalSnapshotReplay({ write })
  expect(replay.replaying()).toBe(false)
  replay.replace('first')
  replay.replace('second')
  expect(write.mock.calls.map(([data]) => data)).toEqual(['\x1bcfirst', '\x1bcsecond'])
  callbacks[0]()
  expect(replay.replaying()).toBe(true)
  callbacks[1]()
  expect(replay.replaying()).toBe(false)
})
