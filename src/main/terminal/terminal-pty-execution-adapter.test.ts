import { describe, expect, it, vi } from 'vitest'
import type { TerminalRuntimeRef } from '../../shared/terminal'
import { PtyExecutionAdapter, type PtySpawnInput } from './terminal-pty-execution-adapter'

function createRuntime(): TerminalRuntimeRef {
  return {
    location: 'local',
    transport: 'local',
    backend: 'local-shell',
    workspaceRef: { kind: 'local', path: '/tmp' },
    cwd: '/tmp',
    shell: '/bin/zsh',
  }
}

function createMockPty(pid = 1234) {
  const dataListeners = new Set<(data: string) => void>()
  const exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>()
  return {
    pid,
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    onData: (listener: (data: string) => void) => {
      dataListeners.add(listener)
      return { dispose: () => dataListeners.delete(listener) }
    },
    onExit: (listener: (event: { exitCode: number; signal?: number }) => void) => {
      exitListeners.add(listener)
      return { dispose: () => exitListeners.delete(listener) }
    },
    emitData: (data: string) => {
      for (const listener of dataListeners) listener(data)
    },
    emitExit: (event: { exitCode: number; signal?: number }) => {
      for (const listener of exitListeners) listener(event)
    },
  }
}

describe('PtyExecutionAdapter', () => {
  it('adds the Git path default after merging inherited and session configuration', async () => {
    const spawnPty = vi.fn((_input: PtySpawnInput) => createMockPty())
    const adapter = new PtyExecutionAdapter({ spawnPty })
    vi.stubEnv('GIT_CONFIG_COUNT', '1')
    vi.stubEnv('GIT_CONFIG_KEY_0', 'color.ui')
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'auto')
    vi.stubEnv('GIT_CONFIG_KEY_1', undefined)
    vi.stubEnv('GIT_CONFIG_VALUE_1', undefined)
    try {
      await adapter.start({
        sessionId: 'terminal-git',
        runtime: createRuntime(),
        env: { GIT_CONFIG_VALUE_0: 'never' },
      })
      expect(spawnPty.mock.calls[0][0].env).toMatchObject({
        GIT_CONFIG_COUNT: '2',
        GIT_CONFIG_KEY_0: 'color.ui',
        GIT_CONFIG_VALUE_0: 'never',
        GIT_CONFIG_KEY_1: 'core.quotepath',
        GIT_CONFIG_VALUE_1: 'false',
      })
      expect(process.env.GIT_CONFIG_COUNT).toBe('1')
      expect(process.env.GIT_CONFIG_KEY_1).toBeUndefined()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.skipIf(process.platform === 'win32')(
    'runs a main-issued SSH launch with quoted arguments and the password only in env',
    async () => {
      const spawnPty = vi.fn((_input: PtySpawnInput) => createMockPty())
      const adapter = new PtyExecutionAdapter({ spawnPty })
      await adapter.start({
        sessionId: 'terminal-ssh',
        runtime: createRuntime(),
        env: { SSHPASS: "s3cret'x" },
        launch: { command: '/bin/sshpass', args: ['-e', 'ssh', "root@a'b"], notice: '提示' },
      })
      const input = spawnPty.mock.calls[0][0]
      const script = input.args?.join(' ') ?? ''
      expect(script).toContain('terminal-ssh')
      expect(script).toContain("'/bin/sshpass' '-e' 'ssh' 'root@a'")
      expect(script).toContain('提示')
      expect(script).not.toContain('s3cret')
      expect(input.env?.SSHPASS).toBe("s3cret'x")
    },
  )

  it('passes a required cwd unchanged to the OS even if it disappeared', async () => {
    const spawnPty = vi.fn((_input: PtySpawnInput) => {
      throw new Error('chdir failed')
    })
    const adapter = new PtyExecutionAdapter({ spawnPty })
    await expect(
      adapter.start({
        sessionId: 'missing-cwd',
        runtime: { ...createRuntime(), cwd: '/missing-studio-workspace' },
        requireCwd: true,
      }),
    ).rejects.toThrow('chdir failed')
    expect(spawnPty).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: '/missing-studio-workspace' }),
    )
    await expect(
      adapter.start({
        sessionId: 'no-cwd',
        runtime: { ...createRuntime(), cwd: undefined },
        requireCwd: true,
      }),
    ).rejects.toThrow('缺少工作空间目录')
    expect(spawnPty).toHaveBeenCalledTimes(1)
  })
  it('starts a local PTY with normalized size and emits output', async () => {
    const mockPty = createMockPty()
    const spawnPty = vi.fn((_input: PtySpawnInput) => mockPty)
    const adapter = new PtyExecutionAdapter({
      now: () => 100,
      spawnPty,
      browserEnvironment: {
        BROWSER: '/tmp/cclink-browser',
        npm_config_browser: "'/tmp/cclink-browser'",
        PATH: '/tmp/cclink-bin:/usr/bin',
      },
    })
    const events: unknown[] = []
    adapter.onEvent((event) => events.push(event))

    const result = await adapter.start({
      sessionId: 'terminal-1',
      runtime: createRuntime(),
      size: { columns: 120.8, rows: 31.2 },
    })

    expect(result).toEqual({ sessionId: 'terminal-1', status: 'running', processId: 1234 })
    expect(spawnPty).toHaveBeenCalledWith(
      expect.objectContaining({
        columns: 120,
        rows: 31,
        shell: expect.any(String),
        cwd: '/tmp',
        env: expect.objectContaining({
          CCLINK_STUDIO_TERMINAL_SESSION_ID: 'terminal-1',
          CCLINK_STUDIO_TERMINAL_RUNTIME: 'local',
          BROWSER: '/tmp/cclink-browser',
          npm_config_browser: "'/tmp/cclink-browser'",
          PATH: '/tmp/cclink-bin:/usr/bin',
        }),
      }),
    )
    if (process.platform !== 'win32') {
      const launchCommand = spawnPty.mock.calls[0]?.[0].args?.join(' ') ?? ''
      expect(launchCommand).toContain('CCLINK_STUDIO_TERMINAL_SESSION_ID')
      expect(launchCommand).toContain('terminal-1')
      expect(launchCommand).toContain("PATH='/tmp/cclink-bin:/usr/bin'")
      expect(launchCommand).toContain("BROWSER='/tmp/cclink-browser'")
      expect(launchCommand).toContain('npm_config_browser=')
      expect(launchCommand).toContain("'/bin/zsh' -l -i")
    }
    expect(events).toContainEqual({
      kind: 'started',
      sessionId: 'terminal-1',
      processId: 1234,
      timestamp: 100,
    })

    mockPty.emitData('hello')
    expect(events).toContainEqual({
      kind: 'output',
      sessionId: 'terminal-1',
      data: 'hello',
      stream: 'stdout',
      timestamp: 100,
    })
  })

  it('does not assume login flag support for a custom shell', async () => {
    const mockPty = createMockPty()
    const spawnPty = vi.fn((_input: PtySpawnInput) => mockPty)
    const adapter = new PtyExecutionAdapter({ spawnPty })

    await adapter.start({
      sessionId: 'terminal-custom-shell',
      runtime: { ...createRuntime(), shell: '/usr/local/bin/custom-shell' },
    })

    if (process.platform !== 'win32') {
      const launchCommand = spawnPty.mock.calls[0]?.[0].args?.join(' ') ?? ''
      expect(launchCommand).toContain("'/usr/local/bin/custom-shell' -i")
      expect(launchCommand).not.toContain("'/usr/local/bin/custom-shell' -l -i")
    }
  })

  it('writes, resizes, and terminates an existing PTY session', async () => {
    const mockPty = createMockPty()
    const adapter = new PtyExecutionAdapter({
      spawnPty: () => mockPty,
      wait: async () => undefined,
      terminateGraceMs: 0,
      terminateForceGraceMs: 0,
    })

    await adapter.start({ sessionId: 'terminal-1', runtime: createRuntime() })
    await adapter.write({ sessionId: 'terminal-1', data: 'pwd\r', actor: 'user' })
    await adapter.resize('terminal-1', { columns: 99, rows: 22 })
    await adapter.terminate('terminal-1')

    expect(mockPty.write).toHaveBeenCalledWith('pwd\r')
    expect(mockPty.resize).toHaveBeenCalledWith(99, 22)
    expect(mockPty.kill).toHaveBeenCalledWith(process.platform === 'win32' ? undefined : 'SIGHUP')
    expect(mockPty.kill).toHaveBeenCalledWith(process.platform === 'win32' ? undefined : 'SIGKILL')
  })
})
