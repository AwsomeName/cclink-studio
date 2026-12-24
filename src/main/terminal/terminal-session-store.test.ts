import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

import { TerminalSessionStore } from './terminal-session-store'
import { TerminalSessionRegistry } from './terminal-session-registry'
import { remoteWorkspaceRef } from '../../shared/workspace-ref'

let tempDir = ''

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
})

afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
})

describe('TerminalSessionStore', () => {
  it('binds a CodexHost PTY to one conversation and shares only its current output until revoked', async () => {
    const store = new TerminalSessionStore()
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
    const store = new TerminalSessionStore()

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
    const store = new TerminalSessionStore()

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

    const store = new TerminalSessionStore()
    const session = await store.getSession('terminal-1')

    expect(session?.outputBuffer).toMatchObject([{ kind: 'stdout', text: 'visible output\n' }])
    expect(await readFile(join(tempDir, 'terminal-sessions.json'), 'utf-8')).not.toContain(
      'secret-password',
    )
  })

  it('serializes concurrent output persistence into valid JSON', async () => {
    const store = new TerminalSessionStore()
    await store.upsertSession({ sessionId: 'terminal-1', runtime })

    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        store.appendOutputLine('terminal-1', {
          kind: 'stdout',
          text: `line-${index}\n`,
          timestamp: 200 + index,
        }),
      ),
    )

    const persisted = JSON.parse(
      await readFile(join(tempDir, 'terminal-sessions.json'), 'utf-8'),
    ) as { sessions: Array<{ outputBuffer: unknown[] }> }
    expect(persisted.sessions[0].outputBuffer).toHaveLength(20)
  })

  it('marks exited sessions as non-attachable', async () => {
    const store = new TerminalSessionStore()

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
