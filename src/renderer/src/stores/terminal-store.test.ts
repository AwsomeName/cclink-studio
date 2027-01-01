import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalCommandConfirmationRequest } from '../types'
import { useTerminalStore } from './terminal-store'

function createRequest(id: string, command = 'rm -rf dist'): TerminalCommandConfirmationRequest {
  return {
    id,
    createdAt: 1_000,
    expiresAt: 61_000,
    terminalSessionId: 'terminal-1',
    workspaceKey: '/Users/apple/Desktop/CCLink Studio',
    command,
    actor: 'agent',
    risk: 'destructive',
    reason: '命令风险需要确认',
    cwd: '/Users/apple/Desktop/CCLink Studio',
    runtime: {
      location: 'local',
      transport: 'local',
      backend: 'local-shell',
      workspaceRef: {
        kind: 'local',
        path: '/Users/apple/Desktop/CCLink Studio',
      },
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})
beforeEach(() => {
  vi.stubGlobal('window', { cclinkStudio: { terminal: { access: vi.fn(async () => '') } } })
  useTerminalStore.getState().clearPendingConfirmations()
  useTerminalStore.getState().clearOutput('terminal-1')
})

describe('useTerminalStore', () => {
  it('projects execution events without resurrecting cleared sessions from a cache', () => {
    const store = useTerminalStore.getState()
    const snapshot = {
      sessionId: 'code',
      runtime: createRequest('test').runtime,
      status: 'idle' as const,
      createdAt: 1,
      updatedAt: 1,
      codeBlockSource: { conversationId: 'chat', messageId: 'message', contentIndex: 0, line: 0 },
    }
    store.mergeSessions([snapshot])
    store.appendExecutionEvent({ kind: 'started', sessionId: 'code', processId: 42, timestamp: 3 })
    store.mergeSessions([snapshot])
    expect(useTerminalStore.getState().sessions[0]).toMatchObject({
      status: 'running',
      processId: 42,
    })
    store.appendExecutionEvent({
      kind: 'exit',
      sessionId: 'code',
      exitCode: 143,
      signal: 'SIGTERM',
      timestamp: 4,
    })
    expect(useTerminalStore.getState().sessions[0]).toMatchObject({
      status: 'exited',
      exitCode: 143,
      signal: 'SIGTERM',
      exitedAt: 4,
      errorMessage: 'signal: SIGTERM',
      attachable: false,
    })
    store.appendExecutionEvent({ kind: 'started', sessionId: 'code', processId: 43, timestamp: 5 })
    expect(useTerminalStore.getState().sessions[0]).toMatchObject({
      status: 'running',
      signal: undefined,
      exitedAt: undefined,
      errorMessage: undefined,
      processId: 43,
    })
    store.mergeSessions([])
    expect(useTerminalStore.getState().sessions).toEqual([])
  })
  it('projects control per session without changing session status or output', () => {
    const store = useTerminalStore.getState()
    const event = { sessionId: 'remote-1', timestamp: 1 }
    const access = () => useTerminalStore.getState().accessBySessionId
    const { sessions, outputBySessionId } = store
    store.appendExecutionEvent({ ...event, kind: 'control', control: 'writable' })
    store.appendExecutionEvent({
      ...event,
      sessionId: 'remote-2',
      kind: 'control',
      control: 'readonly',
    })
    expect(access()).toMatchObject({ 'remote-1': 'writable', 'remote-2': 'readonly' })
    expect(useTerminalStore.getState().sessions).toBe(sessions)
    expect(useTerminalStore.getState().outputBySessionId).toBe(outputBySessionId)

    store.appendExecutionEvent({ ...event, kind: 'exit', exitCode: 0 })
    store.appendExecutionEvent({ ...event, kind: 'control', control: 'writable' })
    expect(access()['remote-1']).toBe('exited')
    store.appendExecutionEvent({ ...event, kind: 'started' })
    expect(access()['remote-1']).toBeUndefined()
  })

  it('replaces earlier output with a snapshot and appends what follows', () => {
    const store = useTerminalStore.getState()
    const output = (data: string, reset?: boolean) =>
      store.appendExecutionEvent({
        kind: 'output',
        sessionId: 'terminal-1',
        data,
        stream: 'stdout',
        reset,
        timestamp: 1,
      })
    output('one\n')
    output('one\ntwo\n', true)
    output('three\n')
    expect(
      useTerminalStore.getState().outputBySessionId['terminal-1'].map((line) => line.text),
    ).toEqual(['one\ntwo\n', 'three\n'])
  })

  it('adds and removes terminal confirmation requests', () => {
    const store = useTerminalStore.getState()

    store.addPendingConfirmation(createRequest('terminal-confirmation-1'))
    expect(useTerminalStore.getState().pendingConfirmations).toHaveLength(1)

    store.removePendingConfirmation('terminal-confirmation-1')
    expect(useTerminalStore.getState().pendingConfirmations).toEqual([])
  })

  it('replaces duplicate confirmation requests by id', () => {
    const store = useTerminalStore.getState()

    store.addPendingConfirmation(createRequest('terminal-confirmation-1', 'rm -rf dist'))
    store.addPendingConfirmation(createRequest('terminal-confirmation-1', 'sudo reboot'))

    expect(useTerminalStore.getState().pendingConfirmations).toHaveLength(1)
    expect(useTerminalStore.getState().pendingConfirmations[0].command).toBe('sudo reboot')
  })

  it('appends terminal output lines from execution events', () => {
    const store = useTerminalStore.getState()

    store.appendOutputLine({
      sessionId: 'terminal-1',
      kind: 'command',
      text: '$ pwd\n',
      timestamp: 1000,
    })
    store.appendExecutionEvent({
      kind: 'output',
      sessionId: 'terminal-1',
      data: '/workspace\n',
      stream: 'stdout',
      timestamp: 1001,
    })
    store.appendExecutionEvent({
      kind: 'exit',
      sessionId: 'terminal-1',
      exitCode: 0,
      timestamp: 1002,
    })

    expect(useTerminalStore.getState().outputBySessionId['terminal-1']).toMatchObject([
      { kind: 'command', text: '$ pwd\n' },
      { kind: 'stdout', text: '/workspace\n' },
      { kind: 'system', text: '\nTerminal 进程已退出，退出码 0\n' },
    ])
  })
})

it('keeps this session snapshot through remount and never restores it after a clear', () => {
  const store = useTerminalStore.getState()
  const record = {
    sessionId: 'active',
    resumedFromSessionId: 'old',
    runtime: createRequest('test').runtime,
    status: 'running' as const,
    createdAt: 0,
    updatedAt: 1,
    outputBuffer: [
      { kind: 'input' as const, text: 'private', timestamp: 0, id: '1' },
      { kind: 'stdout' as const, text: 'initial', timestamp: 1, id: '2' },
    ],
  }
  const lines = () => useTerminalStore.getState().outputBySessionId.active?.map((l) => l.text)
  store.restoreOutput('active', { ...record, sessionId: 'old' })
  expect(lines()).toBeUndefined()
  store.restoreOutput('active', record)
  store.appendExecutionEvent({
    kind: 'output',
    stream: 'stdout',
    sessionId: 'active',
    timestamp: 2,
    data: 'new',
  })
  store.appendExecutionEvent({
    kind: 'shell',
    sessionId: 'active',
    timestamp: 3,
    command: 'hidden',
  })
  store.restoreOutput('active', record)
  expect(lines()).toEqual(['initial', 'new'])
  store.clearOutput('active')
  store.restoreOutput('active', record)
  expect(lines()).toEqual([])
})
