import { chmod, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalRuntimeRef } from '../../shared/terminal'

const mockPaths = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => mockPaths.userDataDir,
  },
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, rename: vi.fn(fs.rename), writeFile: vi.fn(fs.writeFile) }
})

import { TerminalSessionStore } from './terminal-session-store'
import { terminalReadModule } from './terminal-mounts'
import { TerminalSessionRegistry } from './terminal-session-registry'
import { remoteWorkspaceRef } from '../../shared/workspace-ref'

let tempDir = ''
let store: TerminalSessionStore
let path: string

const runtime: TerminalRuntimeRef = {
  location: 'local',
  transport: 'local',
  backend: 'local-shell',
  workspaceRef: { kind: 'local', path: '/Users/apple/project' },
  cwd: '/Users/apple/project',
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'cclink-studio-terminal-session-'))
  mockPaths.userDataDir = tempDir
  path = join(tempDir, 'terminal-sessions.json')
  store = new TerminalSessionStore()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await store.flush()
  vi.useRealTimers()
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
})

describe('TerminalSessionStore', () => {
  it('binds a CodexHost PTY to one conversation and shares only its current output until revoked', async () => {
    const registry = new TerminalSessionRegistry()
    const { mounts } = registry
    mounts.remoteRevoke = vi.fn()
    mounts.remoteTarget = vi.fn()
    const ref = remoteWorkspaceRef(
      { endpointId: 'host', path: '/demo', workspaceId: '/demo' },
      'codexhost',
    )
    const target: TerminalRuntimeRef = {
      location: 'remote',
      transport: 'codexhost',
      backend: 'remote-shell',
      endpointId: ref.endpointId,
      cwd: ref.path,
      workspaceRef: ref,
    }
    const sessionId = 'pty'
    await store.upsertSession({ sessionId, runtime: target, status: 'running' })
    registry.register({ sessionId, runtime: target })
    mounts.attach(sessionId, 'tab')
    const key = mounts.mount(sessionId, 'tab', 'pending-remote', 'shell')
    const output = (data: string) =>
      store.appendExecutionEvent({
        kind: 'output',
        sessionId,
        stream: 'stdout',
        timestamp: Date.now(),
        data,
      })
    const read = () => mounts.snapshots(store, [key], 'chat', ref)[0]
    await store.appendCommand(sessionId, 'do not send raw input', 'user')
    await output('old\nTOKEN=private\n')
    expect(read).toThrow()
    for (const wrong of [
      { ...ref, endpointId: 'elsewhere' },
      { ...ref, path: '/other' },
      { ...ref, workspaceId: '/other' },
    ])
      expect(() => mounts.bindPending([key], 'other', wrong)).toThrow()
    mounts.bindPending([key], 'chat', ref)
    expect(read()).toMatchObject({
      output: 'old\n[已隐藏]',
      masked: 1,
      label: 'shell',
    })
    expect(() => mounts.bindPending([key], 'other', ref)).toThrow()
    mounts.clear(sessionId, store.outputBoundary(sessionId))
    await output('new\n')
    expect(read()?.output).toBe('new')
    await output('💡'.repeat(5000) + 'Z')
    expect(read()).toMatchObject({ truncated: true, output: expect.stringMatching(/^(?:💡)+Z$/u) })
    mounts.revoke(key)
    expect(read).toThrow()
    expect(mounts.remoteTarget).not.toHaveBeenCalled()
    expect(mounts.remoteRevoke).not.toHaveBeenCalled()
    const next = mounts.mount(sessionId, 'tab', 'chat')
    expect(mounts.snapshots(store, [next], 'chat', ref)).toHaveLength(1)
    mounts.close(sessionId)
    expect(() => mounts.snapshots(store, [next], 'chat', ref)).toThrow()
  })
  it('refuses to rebind persisted history through a reused id after restart', async () => {
    const original = new TerminalSessionStore()
    await original.upsertSession({ sessionId: 'collision', runtime })
    await original.appendCommand('collision', 'pwd', 'user')
    const restored = new TerminalSessionStore()
    await expect(
      restored.upsertSession({
        sessionId: 'collision',
        runtime: { ...runtime, workspaceRef: { kind: 'local', path: '/other' }, cwd: '/other' },
      }),
    ).rejects.toThrow('已绑定')
    expect(await new TerminalSessionStore().getSession('collision')).toMatchObject({
      runtime,
      lastCommand: 'pwd',
    })
  })
  it('persists terminal session records and output buffer', async () => {
    await store.upsertSession({
      sessionId: 'terminal-1',
      runtime,
      status: 'idle',
      now: 100,
      attachable: false,
    })
    await store.appendExecutionEvent({
      kind: 'started',
      sessionId: 'terminal-1',
      processId: 123,
      timestamp: 110,
    })
    await store.appendExecutionEvent({
      kind: 'output',
      sessionId: 'terminal-1',
      stream: 'stdout',
      data: 'hello\n',
      timestamp: 120,
    })

    await store.flush()
    const reloaded = new TerminalSessionStore()
    const sessions = await reloaded.listSessions()

    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({
      sessionId: 'terminal-1',
      status: 'running',
      attachable: true,
      processId: 123,
      workspaceKey: '/Users/apple/project',
    })
    expect(sessions[0].outputBuffer.map((line) => line.text)).toContain('hello\n')
  })

  it('persists only commands submitted through the controlled command path', async () => {
    await store.upsertSession({ sessionId: 'terminal-1', runtime })
    await store.appendCommand('terminal-1', 'pnpm test', 'user')

    const session = await store.getSession('terminal-1')
    expect(session?.lastCommand).toBe('pnpm test')
    expect(session?.commandHistory).toMatchObject([{ command: 'pnpm test', actor: 'user' }])
  })

  it('removes legacy raw input records that may contain sensitive terminal input', async () => {
    await writeFile(
      join(tempDir, 'terminal-sessions.json'),
      JSON.stringify({
        version: 1,
        updatedAt: 100,
        sessions: [
          {
            sessionId: 'terminal-1',
            runtime,
            status: 'running',
            createdAt: 100,
            updatedAt: 100,
            attachable: true,
            outputBuffer: [
              { id: 'input-1', kind: 'input', text: 'secret-password', timestamp: 100 },
              { id: 'output-1', kind: 'stdout', text: 'visible output\n', timestamp: 101 },
            ],
            commandHistory: [],
          },
        ],
      }),
      'utf-8',
    )

    const session = await store.getSession('terminal-1')

    expect(session?.outputBuffer).toMatchObject([{ kind: 'stdout', text: 'visible output\n' }])
    expect(await readFile(join(tempDir, 'terminal-sessions.json'), 'utf-8')).not.toContain(
      'secret-password',
    )
  })

  it('strips each ST or BEL terminated OSC independently before truncating', async () => {
    await store.upsertSession({ sessionId: 'pty', runtime })
    const st = '\x1b\\'
    const link = `\x1b]8;;https://example.com${st}正文\x1b]8;;${st}`
    const text = `前\x1b]0;title${st}标题后\n${link}后\x1b]2;title\x07尾`
    await store.appendOutputLine('pty', { kind: 'stdout', text, timestamp: 1 })
    await store.appendOutputLine('pty', {
      kind: 'stdout',
      text: link + 'x'.repeat(100_000),
      timestamp: 2,
    })
    await store.appendCommand('pty', link + 'y'.repeat(4000), 'user')
    const record = store.currentSession('pty')!
    expect(record.outputBuffer[0].text).toBe('前标题后\n正文后尾')
    expect(record.outputBuffer[1]).toMatchObject({
      truncated: true,
      text: '正文' + 'x'.repeat(99_998),
    })
    expect(record.commandHistory[0].command).toBe('正文' + 'y'.repeat(3998))
  })

  it('exposes output synchronously and flushes a burst in one atomic write', async () => {
    await store.upsertSession({ sessionId: 'pty', runtime })
    vi.useFakeTimers()
    vi.mocked(rename).mockClear()
    vi.mocked(writeFile).mockClear()
    const stringify = vi.spyOn(JSON, 'stringify')
    const lines = Array.from({ length: 300 }, (_, i) => `line-${i}\n`)
    const appends = lines.map((text, timestamp) =>
      store.appendOutputLine('pty', { kind: 'stdout', text, timestamp }),
    )
    const latest = store.currentSession('pty')!.outputBuffer.at(-1)!
    expect(latest.text).toBe(lines.at(-1))
    expect(store.outputBoundary('pty')).toBe(latest.id)
    await Promise.all(appends)
    expect((await store.listSessions())[0].outputBuffer).toHaveLength(lines.length)
    expect(vi.getTimerCount()).toBe(1)
    expect(writeFile).not.toHaveBeenCalled()
    await Promise.all([store.flush(), store.flush()])
    expect(stringify.mock.calls.filter(([value]) => value?.sessions)).toHaveLength(1)
    expect(writeFile).toHaveBeenCalledTimes(1)
    expect(writeFile).toHaveBeenCalledWith(
      expect.stringMatching(/\.tmp$/),
      expect.any(String),
      expect.objectContaining({ mode: 0o600, encoding: 'utf-8' }),
    )
    expect(rename).toHaveBeenCalledExactlyOnceWith(vi.mocked(writeFile).mock.calls[0][0], path)
    expect(vi.getTimerCount()).toBe(0)
    expect(JSON.parse(await readFile(path, 'utf8')).sessions[0].outputBuffer).toEqual(
      lines.map((text) => expect.objectContaining({ text })),
    )
  })

  it('flushes automatically and includes output arriving during an in-flight write', async () => {
    await store.upsertSession({ sessionId: 'pty', runtime })
    vi.useFakeTimers()
    vi.mocked(rename).mockClear()
    await store.appendOutputLine('pty', { kind: 'stdout', text: 'first', timestamp: 1 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(vi.getTimerCount()).toBe(0)
    await store.appendOutputLine('pty', { kind: 'stderr', text: 'tail', timestamp: 2 })
    await store.flush()
    expect(rename).toHaveBeenCalledTimes(2)
    expect(JSON.parse(await readFile(path, 'utf8')).sessions[0].outputBuffer).toMatchObject([
      { text: 'first' },
      { text: 'tail' },
    ])
  })

  it('keeps the previous file and retries the tail after a failed atomic replace', async () => {
    await store.upsertSession({ sessionId: 'pty', runtime })
    const before = await readFile(path, 'utf8')
    vi.useFakeTimers()
    await store.appendOutputLine('pty', { kind: 'stdout', text: 'tail', timestamp: 1 })
    vi.mocked(rename).mockRejectedValueOnce(new Error('replace failed'))
    await expect(store.flush()).rejects.toThrow('replace failed')
    expect(vi.getTimerCount()).toBe(0)
    expect(await readFile(path, 'utf8')).toBe(before)
    expect(await readdir(tempDir)).toEqual(['terminal-sessions.json'])
    await store.flush()
    expect(JSON.parse(await readFile(path, 'utf8')).sessions[0].outputBuffer).toMatchObject([
      { text: 'tail' },
    ])
  })

  it('drains pending output on state changes and reload without resurrecting cleared sessions', async () => {
    await store.upsertSession({ sessionId: 'pty', runtime })
    vi.useFakeTimers()
    const append = (text: string) =>
      store.appendOutputLine('pty', { kind: 'stdout', text, timestamp: 1 })
    const persisted = async () => JSON.parse(await readFile(path, 'utf8')).sessions
    await append('one')
    await store.patchSession({ sessionId: 'pty', status: 'running' })
    expect((await persisted())[0].outputBuffer).toHaveLength(1)
    await append('two')
    await store.upsertSession({ sessionId: 'other', runtime })
    expect((await persisted())[0].outputBuffer).toHaveLength(2)
    await append('three')
    await store.load()
    expect(store.currentSession('pty')?.outputBuffer).toHaveLength(3)
    await append('four')
    await store.clearSession('other')
    expect(await persisted()).toMatchObject([{ sessionId: 'pty', outputBuffer: expect.any(Array) }])
    expect((await persisted())[0].outputBuffer).toHaveLength(4)
    await append('five')
    await store.clearAll()
    expect(vi.getTimerCount()).toBe(0)
    expect(await persisted()).toEqual([])
  })

  it.skipIf(process.platform === 'win32')(
    'restricts legacy and replaced session files to 0600',
    async () => {
      await writeFile(path, '{"sessions":[]}')
      await chmod(path, 0o644)
      await store.load()
      expect((await stat(path)).mode & 0o777).toBe(0o600)
      await store.upsertSession({ sessionId: 'pty', runtime })
      expect((await stat(path)).mode & 0o777).toBe(0o600)
    },
  )

  it('marks exited sessions as non-attachable', async () => {
    await store.upsertSession({
      sessionId: 'terminal-1',
      runtime,
      status: 'running',
      attachable: true,
    })
    await store.appendExecutionEvent({
      kind: 'exit',
      sessionId: 'terminal-1',
      exitCode: 0,
      timestamp: 200,
    })

    const session = await store.getSession('terminal-1')
    expect(session).toMatchObject({
      status: 'exited',
      attachable: false,
      exitCode: 0,
      exitedAt: 200,
    })
  })
})

it('marks only app-ended live sessions, persists input and links across patches and reload', async () => {
  for (const sessionId of ['user', 'app'])
    await store.upsertSession({ sessionId, runtime, status: 'running' })
  await store.appendExecutionEvent({ kind: 'exit', sessionId: 'user', timestamp: 100, exitCode: 0 })
  await store.patchSession({ sessionId: 'app', resumedFromSessionId: 'user' })
  expect(store.currentSession('app')?.hasInput).toBe(false)
  await store.markInput('app')
  await store.markEndedByApp(['user', 'app'])
  await store.appendExecutionEvent({ kind: 'exit', sessionId: 'app', timestamp: 200 })
  await store.load()
  expect(store.currentSession('app')).toMatchObject({
    endedByApp: true,
    hasInput: true,
    resumedFromSessionId: 'user',
    status: 'exited',
  })
  expect(store.currentSession('user')?.endedByApp).toBeUndefined()
})

it('evicts output only from the oldest ended sessions at 32 MiB on load and exit', async () => {
  const chunk = { id: 'chunk', kind: 'stdout', text: '中'.repeat(30000), timestamp: 1 }
  const sessions = ['live', 'old', 'recent'].map((sessionId, i) => ({
    sessionId,
    runtime,
    status: i === 0 ? 'running' : 'exited',
    createdAt: i,
    updatedAt: i,
    outputBuffer: Array(130).fill(chunk),
  }))
  await writeFile(path, JSON.stringify({ sessions }))
  await store.load()
  expect(store.currentSession('old')?.outputBuffer).toEqual([])
  expect(store.currentSession('recent')?.outputBuffer.length).toBe(130)
  expect(store.currentSession('live')?.outputBuffer.length).toBe(130)
  for (let i = 0; i < 130; i++) await store.appendOutputLine('live', { ...chunk, kind: 'stdout' })
  await store.appendExecutionEvent({ kind: 'exit', sessionId: 'live', timestamp: 10 })
  expect(store.currentSession('recent')?.outputBuffer).toEqual([])
  expect(store.currentSession('live')?.outputBuffer.length).toBe(261)
})

it.each(['full', 'auto', 'strict'] as const)(
  'isolates replay from a %s Agent mounted on a resumed tab',
  async (permissionMode) => {
    const registry = new TerminalSessionRegistry()
    const { mounts } = registry
    const register = async (sessionId: string, text: string, resumedFromSessionId?: string) => {
      registry.register({ sessionId, runtime })
      await store.upsertSession({ sessionId, runtime, status: 'running', resumedFromSessionId })
      await store.appendExecutionEvent({
        kind: 'output',
        sessionId,
        stream: 'stdout',
        data: text,
        timestamp: 10,
      })
      mounts.attach(sessionId, 'tab')
      return mounts.mount(sessionId, 'tab', 'chat')
    }
    const old = await register('first', 'private old history')
    await store.appendExecutionEvent({ kind: 'exit', sessionId: 'first', timestamp: 11 })
    const current = await register('second', 'current only', 'first')
    const tool = terminalReadModule({
      terminalSessionRegistry: registry,
      terminalSessionStore: store,
    })
    const read = (key: string) =>
      tool.execute(
        'terminal_read_output',
        { ref: 't1' },
        {
          permissionMode,
          agentRunId: 'run',
          conversationId: 'chat',
          sessionEndSignal: new AbortController().signal,
          terminalMounts: [{ key, tabId: 'tab', ref: 't1' }],
          trustedWorkspace: {
            kind: 'local',
            workspaceKey: '/Users/apple/project',
            rootPath: '/Users/apple/project',
          },
        },
      )
    await expect(read(old)).rejects.toThrow('失效')
    expect(await read(current)).toMatchObject({ output: 'current only' })
    store.currentSession('second')!.runtime = { ...runtime, hostId: 'another-host' }
    await expect(read(current)).rejects.toThrow('终端已变化')
    expect(store.currentSession('second')?.outputBuffer.map((l) => l.text)).toEqual([
      'current only',
    ])
  },
)

it('coalesces cwd updates and persists only masked shell metadata without changing the bound root', async () => {
  const sessionId = 'l2'
  await store.upsertSession({ sessionId, runtime, status: 'running' })
  vi.useFakeTimers()
  vi.mocked(writeFile).mockClear()
  const shell = (patch: { cwd?: string; command?: string }) =>
    store.appendExecutionEvent({ kind: 'shell', sessionId, timestamp: 42, ...patch })
  for (let i = 0; i < 60; i++) await shell({ cwd: '/tmp/' + i })
  for (const cwd of ['', 'relative', '/nul\0']) await shell({ cwd })
  await shell({ command: ' echo PRIVATE' })
  const commands = [
    'echo OK',
    'export TOKEN=HIDDEN_token',
    'tool --password HIDDEN_password',
    'curl -H "X-API-Key: HIDDEN_key"',
    'echo "-----BEGIN RSA PRIVATE KEY-----\nHIDDEN_private\n-----END RSA PRIVATE KEY-----"',
    'gh auth --token=HIDDEN_last',
  ]
  for (const command of commands) await shell({ command })
  expect(writeFile).not.toHaveBeenCalled()
  expect(store.currentSession(sessionId)).toMatchObject({
    lastCwd: '/tmp/59',
    runtime,
    outputBuffer: [],
    lastCommand: 'gh auth --[已隐藏]',
  })
  await vi.advanceTimersByTimeAsync(250)
  await store.flush()
  expect(writeFile).toHaveBeenCalledOnce()
  expect(await readFile(path, 'utf8')).not.toMatch(/HIDDEN_|PRIVATE/)
  const restored = await new TerminalSessionStore().getSession(sessionId)
  expect(restored?.commandHistory).toHaveLength(commands.length)
  expect(restored?.commandHistory[0]).toMatchObject({
    command: 'echo OK',
    actor: 'user',
    timestamp: 42,
  })
  expect(restored?.commandHistory.slice(1).every((item) => item.command.includes('[已隐藏]'))).toBe(
    true,
  )
  expect(restored?.lastCwd).toBe('/tmp/59')
  expect(restored?.runtime.cwd).toBe(runtime.cwd)
})

it('keeps code blocks on the submitCommand path alone', async () => {
  const sessionId = 'block'
  await store.upsertSession({
    sessionId,
    runtime,
    codeBlockSource: { conversationId: 'c', messageId: 'm', contentIndex: 0, line: 1 },
  })
  await store.appendCommand(sessionId, 'pwd', 'user')
  await store.appendExecutionEvent({
    kind: 'shell',
    sessionId,
    timestamp: 3,
    cwd: '/bad',
    command: 'pwd',
  })
  expect(store.currentSession(sessionId)?.commandHistory).toHaveLength(1)
  expect(store.currentSession(sessionId)?.lastCwd).toBeUndefined()
})

it('strips split OSC across writes without mixing sessions, reset screens or legacy command metadata', async () => {
  for (const sessionId of ['a', 'b'])
    await store.upsertSession({ sessionId, runtime, status: 'running' })
  const output = (sessionId: string, data: string, reset = false) =>
    store.appendExecutionEvent({
      kind: 'output',
      sessionId,
      stream: 'stdout',
      data,
      reset,
      timestamp: 1,
    })
  await output('a', 'before\x1b')
  await output('a', ']52;HIDDEN_A')
  await output('b', 'visible')
  await output('a', 'HIDDEN_B\x1b')
  await output('a', '\\after\x9d2;HIDDEN_C\x9c\x1b[31mred')
  await output('b', '\x1b]0;HIDDEN_D')
  await output('b', 'reset', true)
  await store.flush()
  expect(await readFile(path, 'utf8')).not.toContain('HIDDEN')
  const text = (id: string) =>
    store
      .currentSession(id)
      ?.outputBuffer.map((l) => l.text)
      .join('')
  expect(text('a')).toBe('beforeafter\x1b[31mred')
  expect(text('b')).toBe('reset')
  const legacy = JSON.parse(await readFile(path, 'utf8'))
  legacy.sessions[0].lastCommand = 'export TOKEN=HIDDEN'
  legacy.sessions[0].commandHistory = Array(305).fill({ command: 'curl --password HIDDEN' })
  await writeFile(path, JSON.stringify(legacy))
  await store.load()
  expect(
    (await store.listSessions()).find((r) => r.commandHistory.length)?.commandHistory,
  ).toHaveLength(300)
  expect(await readFile(path, 'utf8')).not.toContain('HIDDEN')
})

it('protects live buffers over budget and live session metadata at the session limit', async () => {
  const line = { id: 'out', kind: 'stdout', text: 'x'.repeat(100000), timestamp: 1 }
  const sessions = Array.from({ length: 301 }, (_, i) => ({
    sessionId: String(i),
    runtime,
    status: i === 0 ? 'running' : 'exited',
    createdAt: i,
    updatedAt: i,
    outputBuffer: i === 0 ? Array(336).fill(line) : [line],
  }))
  for (const session of sessions.slice(2)) session.outputBuffer = []
  await writeFile(path, JSON.stringify({ sessions }))
  await store.load()
  expect(store.currentSession('0')?.outputBuffer).toHaveLength(336)
  expect(store.currentSession('1')).toBeNull()
  expect(await store.listSessions()).toHaveLength(300)
})
