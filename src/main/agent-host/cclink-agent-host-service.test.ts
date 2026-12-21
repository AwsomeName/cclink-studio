import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cclinkAgentHostIpcContracts } from '../../shared/ipc/cclink-agent-host-contract'
import { CclinkAgentHostService } from './cclink-agent-host-service'
import type { AgentPackageStore } from './cclink-agent-package'
import { hasWorkProcesses, type ProcessRow } from './cclink-agent-process'

class FakeChild extends EventEmitter {
  pid = 4242
  exitCode: number | null = null
  signalCode: string | null = null
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  kill = vi.fn(() => {
    this.end(0)
    return true
  })
  end(code: number): void {
    this.exitCode = code
    this.emit('exit', code)
  }
  online(): void {
    this.stdout.emit(
      'data',
      Buffer.from('  ✓ Online as agent-1\n[Presence] online reason=im_login\n'),
    )
  }
}

describe('CclinkAgentHostService', () => {
  let root: string
  let latest: string | Error
  let installed: Set<string>
  let paired: number
  let credentials: string | undefined
  let pingCode: string
  let pairCode: number
  let startCode: number
  let pairOutput: string
  let versionWorks: boolean
  let children: FakeChild[]
  let launched: string[]
  let running: ProcessRow | null
  let rows: ProcessRow[]
  let clock: number
  let run: ReturnType<typeof vi.fn>
  let services: CclinkAgentHostService[]

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
    root = await mkdtemp(join(tmpdir(), 'agent-host-'))
    await writeFile(join(root, 'shim-source.cjs'), '')
    latest = '1.0.0'
    installed = new Set()
    paired = 1
    credentials = undefined
    pingCode = 'NETWORK_ERROR'
    pairCode = 0
    startCode = 0
    pairOutput = ''
    versionWorks = true
    children = []
    launched = []
    running = null
    rows = []
    clock = 1_000_000
    services = []
    run = vi.fn(async (target: { packageRoot: string }, args: string[]) => {
      if (args[0] === '--version')
        return { code: 0, output: versionWorks ? target.packageRoot : 'broken' }
      if (args[0] === 'status')
        return {
          code: 0,
          output: `log\n${JSON.stringify({
            paired_clients: { count: paired },
            credentials: { status: credentials ?? (paired ? 'valid' : 'missing') },
          })}\n`,
        }
      if (args[0] === 'ping')
        return { code: 1, output: JSON.stringify({ ok: false, code: pingCode }) }
      if (args[0] === 'pair') return { code: pairCode, output: pairOutput }
      return { code: startCode, output: '' }
    })
  })
  afterEach(async () => {
    for (const service of services) await service.shutdown()
    vi.useRealTimers()
    await rm(root, { recursive: true, force: true })
  })

  function create(): CclinkAgentHostService {
    const store = {
      packageRoot: (version: string) => `/agents/${version}`,
      latest: async () => {
        if (latest instanceof Error) throw latest
        return { version: latest, tarball: '', integrity: '' }
      },
      isInstalled: async (version: string) => installed.has(version),
      install: async ({ version }: { version: string }) => void installed.add(version),
      prune: async () => undefined,
    } as unknown as AgentPackageStore
    const service = new CclinkAgentHostService({
      root,
      supported: true,
      store,
      components: { nodePtyRoot: '', claudeAgentSdkRoot: '', fileHelper: '' },
      shimSource: join(root, 'shim-source.cjs'),
      placeComponents: async () => [],
      run: run as never,
      spawnDaemon: (target) => {
        launched.push(target.packageRoot)
        const child = new FakeChild()
        children.push(child)
        return child as unknown as ChildProcess
      },
      findRunning: async () => running,
      processes: async () => rows,
      now: () => clock,
    })
    services.push(service)
    return service
  }

  /** Lets queued background work, including real file writes, finish. */
  async function settle(service: CclinkAgentHostService): Promise<void> {
    for (let i = 0; i < 4; i += 1) await (service as unknown as { queue: Promise<unknown> }).queue
  }

  it('does nothing, not even a version check, until it is turned on', async () => {
    const service = create()
    await service.initialize()
    expect(service.getStatus()).toMatchObject({ enabled: false, phase: 'disabled', version: null })
    expect(run).not.toHaveBeenCalled()
  })

  it('downloads, waits for a pairing code, then connects', async () => {
    paired = 0
    const service = create()
    expect((await service.enable()).status).toMatchObject({ phase: 'unpaired', version: '1.0.0' })
    expect(launched).toEqual([])

    pairOutput = '  Enter Setup Code:   ✗ Setup Code expired\nSetup failed: Error: at x.js\n'
    expect(await service.pair('CC-SECRET@prod')).toMatchObject({
      success: false,
      error: '配对码已过期，请在另一台 Studio 或手机上重新生成。',
    })

    pairOutput = '✗ AGENT_LIMIT'
    expect((await service.pair('CC-SECRET@prod')).error).toContain('主机名额已满')
    pairOutput = '✗ Setup Code already used'
    expect((await service.pair('CC-SECRET@prod')).error).toContain('已使用')
    pairOutput = '✗ Unexpected response with CC-SECRET@prod'
    expect((await service.pair('CC-SECRET@prod')).error).toMatch(/^未能确认配对[^@]*$/)
    paired = 1
    pairOutput = 'Setup complete.\n  ✓ Pairing saved.\n'
    expect((await service.pair('CC-SECRET@prod')).success).toBe(true)
    children[0].online()
    expect(service.getStatus().phase).toBe('online')
    // The code reaches the Agent on standard input only.
    const pairCall = run.mock.calls.find(([, args]) => args[0] === 'pair')!
    expect(pairCall[1]).toEqual(['pair'])
    expect(pairCall[2]).toBe('CC-SECRET@prod\n')
    expect(await readFile(join(root, 'state.json'), 'utf8')).not.toContain('SECRET')
  })

  it.each([
    [0, '✗ Setup Code 已过期\n  ✓ Pairing saved.\n', '已过期'],
    [
      0,
      '✗ Cloud pairing succeeded, but the Agent could not save its local state.\n  ✓ Pairing saved.\n',
      '本机未保存',
    ],
    [0, '  ✓ Pairing saved.\n', '未能确认配对'],
    [1, 'Setup complete.\n  ✓ Pairing saved.\n', '未能确认配对'],
  ] as const)('rejects a misleading receipt (exit %i, %s)', async (code, output, message) => {
    const service = create()
    await service.enable()
    children[0].online()
    pairCode = code
    pairOutput = output
    expect(await service.pair('CC-SECRET@prod')).toMatchObject({
      success: false,
      error: expect.stringContaining(message),
    })
    expect(service.getStatus().phase).toBe('online')
    expect(children[0].kill).not.toHaveBeenCalled()
  })

  it('waits for cloud presence, handles a failed heartbeat and recovers without a second daemon', async () => {
    const service = create()
    await service.enable()
    const child = children[0]
    child.stdout.emit('data', Buffer.from('  ✓ Online as agent-1\n[Presence] on'))
    expect(service.getStatus().phase).toBe('starting')
    child.stderr.emit('data', Buffer.from('warning\n'))
    child.stdout.emit('data', Buffer.from('line reason=im_login\n'))
    expect(service.getStatus().phase).toBe('online')
    child.stderr.emit('data', Buffer.from('[Presence] online failed reason=heartbeat: timeout\n'))
    expect(service.getStatus().phase).toBe('waiting')
    await vi.advanceTimersByTimeAsync(60_000)
    await settle(service)
    child.stdout.emit('data', Buffer.from('[Presence] online reason=heartbeat\n'))
    expect(service.getStatus().phase).toBe('online')
    expect(children).toHaveLength(1)
  })

  it('requires a usable local identity after a successful setup', async () => {
    paired = 0
    const service = create()
    await service.enable()
    pairOutput = 'Setup complete.\n  ✓ Pairing saved.\n'
    expect(await service.pair('CC-SECRET@prod')).toMatchObject({ success: false })
    expect(children).toHaveLength(0)
  })

  it('never rolls back a version that reaches the heartbeat but loses the network', async () => {
    const service = create()
    await service.enable()
    children[0].online()
    latest = '1.1.0'
    await service.checkForUpdate()
    await service.restart()
    for (const child of [1, 2]) {
      children[child].stderr.emit(
        'data',
        Buffer.from('[Presence] online failed reason=im_login: timeout\n'),
      )
      children[child].end(1)
      await settle(service)
      expect(service.getStatus()).toMatchObject({ phase: 'waiting', version: latest })
      await vi.advanceTimersByTimeAsync(15_000)
      await settle(service)
    }
    children[3].online()
    expect(service.getStatus()).toMatchObject({ phase: 'online', version: latest })
  })

  it.each([0, 1])(
    'retries startup without reusing the code after a verified save (pair exit %i)',
    async (code) => {
      paired = 0
      const service = create()
      await service.enable()
      paired = 1
      startCode = 1
      pairCode = code
      pairOutput = 'Setup complete.\n  ✓ Pairing saved.\n  Starting Agent...\n'
      expect(await service.pair('CC-SECRET@prod')).toMatchObject({
        success: false,
        status: { phase: 'waiting' },
      })
      expect(children).toHaveLength(0)
      startCode = 0
      await vi.advanceTimersByTimeAsync(5_000)
      await settle(service)
      expect(children).toHaveLength(1)
      expect(run.mock.calls.filter(([, args]) => args[0] === 'pair')).toHaveLength(1)
    },
  )

  it('stops retrying on confirmed expiry and never consumes another code against the old identity', async () => {
    credentials = 'expired'
    startCode = 1
    pingCode = 'TOKEN_EXPIRED'
    const service = create()
    expect(await service.enable()).toMatchObject({
      success: false,
      status: { phase: 'failed', detail: expect.stringContaining('已过期') },
    })
    run.mockClear()
    await vi.advanceTimersByTimeAsync(600_000)
    await settle(service)
    expect(run).not.toHaveBeenCalled()
    expect((await service.pair('CC-SECRET@prod')).success).toBe(false)
    expect(run.mock.calls.some(([, args]) => ['pair', 'reset'].includes(args[0]))).toBe(false)
    paired = 0
    credentials = 'missing'
    expect((await service.restart()).status.phase).toBe('unpaired')
  })

  it('restores the enabled host on next launch, renews and restarts after an unexpected exit', async () => {
    const first = create()
    await first.enable()
    await first.shutdown()
    credentials = 'expired'
    const next = create()
    await next.initialize()
    await settle(next)
    expect(next.getStatus().phase).toBe('starting')
    // Renewal never needs the cloud ping; the only ping later is the one that learns the host id.
    expect(run.mock.calls.some(([, args]) => args[0] === 'ping')).toBe(false)
    children[1].online()
    expect(next.getStatus().phase).toBe('online')
    children[1].end(1)
    await settle(next)
    await vi.advanceTimersByTimeAsync(5_000)
    await settle(next)
    children[2].online()
    expect(next.getStatus().phase).toBe('online')
    const pings = run.mock.calls.filter(([, args]) => args[0] === 'ping')
    expect(pings.every(([, args]) => args.join(' ') === 'ping --json')).toBe(true)
    expect(pings.length).toBeLessThanOrEqual(2)
  })

  it('does not credit another client joining while this code is rejected', async () => {
    const service = create()
    await service.enable()
    const original = run.getMockImplementation()!
    run.mockImplementation(async (target, args) => {
      if (args[0] === 'pair') {
        paired++
        return { code: 1, output: '✗ Setup Code 已过期' }
      }
      return original(target, args)
    })
    expect(await service.pair('CC-SECRET@prod')).toMatchObject({
      success: false,
      error: expect.stringContaining('已过期'),
    })
  })

  it('accepts an explicit re-pair receipt with unchanged client count', async () => {
    const service = create()
    await service.enable()
    pairOutput = '  Validating...\n  ✓ Paired client: Demo Mac\n  Total clients: 1\n'
    expect((await service.pair('CC-SECRET@prod')).success).toBe(true)
  })

  it('switches to a new version only when no remote work is running', async () => {
    const service = create()
    await service.enable()
    children[0].online()
    latest = '1.1.0'
    expect((await service.checkForUpdate()).status.pendingVersion).toBe('1.1.0')

    await vi.advanceTimersByTimeAsync(30_000)
    await settle(service)
    expect(launched).toHaveLength(1) // a message could have arrived moments ago

    clock += 10 * 60_000
    rows = [{ pid: 9, ppid: 4242, command: 'claude' }]
    await vi.advanceTimersByTimeAsync(30_000)
    await settle(service)
    expect(launched).toHaveLength(1)

    rows = [{ pid: 9, ppid: 4242, command: '/x/src/utility-worker.js' }]
    await vi.advanceTimersByTimeAsync(30_000)
    await settle(service)
    expect(launched).toEqual(['/agents/1.0.0', '/agents/1.1.0'])
    expect(service.getStatus()).toMatchObject({ version: '1.1.0', pendingVersion: null })
  })

  it('returns to the previous version when the new one keeps crashing, and skips it', async () => {
    const service = create()
    await service.enable()
    children[0].online()
    latest = '1.1.0'
    await service.checkForUpdate()
    await service.restart()
    children[1].end(1)
    await settle(service)
    expect(service.getStatus().phase).toBe('waiting')
    await vi.advanceTimersByTimeAsync(5_000)
    await settle(service)
    children[2].end(1)
    await settle(service)
    expect(launched.at(-1)).toBe('/agents/1.0.0')
    expect((await service.checkForUpdate()).status).toMatchObject({
      version: '1.0.0',
      pendingVersion: null,
      updateError: '1.1.0 无法启动，已退回 1.0.0',
    })
    latest = '1.1.1'
    expect((await service.checkForUpdate()).status.pendingVersion).toBe('1.1.1')
  })

  it('never blames the version for network trouble', async () => {
    installed.add('1.0.0')
    await writeFile(
      join(root, 'state.json'),
      JSON.stringify({ enabled: true, current: '1.0.0', previous: '0.9.0', skipped: null }),
    )
    latest = new Error('offline')
    startCode = 1
    const service = create()
    await service.initialize()
    await settle(service)
    for (let i = 0; i < 3; i += 1) {
      await vi.advanceTimersByTimeAsync(300_000)
      await settle(service)
    }
    expect(service.getStatus()).toMatchObject({ phase: 'waiting', version: '1.0.0' })
    startCode = 0
    await vi.advanceTimersByTimeAsync(300_000)
    await settle(service)
    expect(launched).toEqual(['/agents/1.0.0'])
  })

  it('rejects a version that cannot run here and keeps the working one', async () => {
    const service = create()
    await service.enable()
    latest = '2.0.0'
    versionWorks = false
    expect(await service.checkForUpdate()).toMatchObject({
      success: false,
      status: { version: '1.0.0', pendingVersion: null },
    })
  })

  it('follows `latest` back to an older version', async () => {
    latest = '1.1.0'
    const service = create()
    await service.enable()
    latest = '1.0.0'
    expect((await service.checkForUpdate()).status.pendingVersion).toBe('1.0.0')
  })

  it('leaves an Agent the user runs alone', async () => {
    running = { pid: 77, ppid: 1, command: 'node /usr/lib/chatcc-agent/src/index.js --daemon' }
    const service = create()
    expect((await service.enable()).status.phase).toBe('conflict')
    expect(launched).toEqual([])
    running = null
    await service.restart()
    expect(launched).toHaveLength(1)
  })

  it('stops the Agent when turned off and stays off', async () => {
    const service = create()
    await service.enable()
    expect((await service.disable()).status).toMatchObject({ enabled: false, phase: 'disabled' })
    expect(children[0].kill).toHaveBeenCalledWith('SIGTERM')
    await vi.advanceTimersByTimeAsync(600_000)
    expect(launched).toHaveLength(1)
  })

  it('handles update and restart requests from the phone', async () => {
    const service = create()
    await service.enable()
    latest = '1.1.0'
    children[0].emit('message', { type: 'cclink-studio:update-requested' })
    await settle(service)
    expect(service.getStatus().pendingVersion).toBe('1.1.0')
    children[0].emit('message', { type: 'cclink-studio:restart-requested' })
    await settle(service)
    expect(launched).toEqual(['/agents/1.0.0', '/agents/1.1.0'])
  })

  it("learns this computer's host id from the Agent's own ping, also while turned off", async () => {
    const ping = run.getMockImplementation()!
    run.mockImplementation(async (target: { packageRoot: string }, args: string[]) =>
      args[0] === 'ping'
        ? { code: 1, output: 'x\n' + JSON.stringify({ ok: false, agent_id: 'agent_mbp_9f3a' }) }
        : ping(target, args),
    )
    const service = create()
    expect((await service.identify()).agentId).toBeNull()
    expect(run).not.toHaveBeenCalled()
    await service.enable()
    children[0].online()
    await vi.waitFor(() => expect(service.getStatus().agentId).toBe('agent_mbp_9f3a'))
    await service.disable()
    expect((await service.identify()).agentId).toBe('agent_mbp_9f3a')
    // A ping that crashed says nothing about the identity: keep the known one.
    run.mockImplementation(async (target: { packageRoot: string }, args: string[]) =>
      args[0] === 'ping' ? { code: null, output: '' } : ping(target, args),
    )
    expect((await service.identify()).agentId).toBe('agent_mbp_9f3a')
    // A definite report without an identity (never paired, or reset) clears it.
    run.mockImplementation(async (target: { packageRoot: string }, args: string[]) =>
      args[0] === 'ping'
        ? { code: 1, output: JSON.stringify({ ok: false, code: 'NO_CREDENTIALS' }) }
        : ping(target, args),
    )
    expect((await service.identify()).agentId).toBeNull()
  })

  it('resets the local pairing only for its own Agent, then waits for a new code', async () => {
    const service = create()
    await service.enable()
    running = { pid: 77, ppid: 1, command: '/usr/local/bin/chatcc --daemon' }
    expect((await service.resetPairing()).error).toContain('自行管理')
    expect(run.mock.calls.some(([, args]) => args[0] === 'reset')).toBe(false)
    running = null
    paired = 0
    const result = await service.resetPairing()
    expect(result).toMatchObject({ success: true, status: { phase: 'unpaired', agentId: null } })
    expect(children[0].kill).toHaveBeenCalledWith('SIGTERM')
    expect(run.mock.calls.find(([, args]) => args[0] === 'reset')?.[1]).toEqual(['reset', '--yes'])
  })
})

it('counts anything the Agent started as work, except its own helper', () => {
  const row = (ppid: number, command: string): ProcessRow => ({ pid: 1, ppid, command })
  expect(hasWorkProcesses([row(5, '/a/utility-worker.js'), row(6, 'claude')], 5)).toBe(false)
  expect(hasWorkProcesses([row(5, '/bin/zsh')], 5)).toBe(true)
})

it('rejects a malformed pairing code without repeating it', () => {
  const { pair } = cclinkAgentHostIpcContracts
  expect(pair.parseArgs([' CC-AB12CD@prod-1 '])).toEqual(['CC-AB12CD@prod-1'])
  for (const value of ['SECRET', 'CC-AB12CD', 'CC-A@x y', 'CC-AB12\nCD@prod', 5])
    expect(() => pair.parseArgs([value])).toThrow(/^配对码格式不正确/)
})
