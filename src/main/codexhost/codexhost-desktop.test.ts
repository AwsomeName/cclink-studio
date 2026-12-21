import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import { CodexHostDesktop, hostLaunchEnvironment, launchEnvironment } from './codexhost-desktop'
import * as detector from '../agent/claude-code-detector'
import * as installation from './codexhost-desktop-install'
import { computeSlotsContracts } from '../../shared/ipc/compute-slots-contract'

const launcher = {
  node: '/tools/bin/node',
  cli: '/tools/cli',
  binary: '/tools/bin/codexhost',
  runtime: '/tools/app/host-runtime.mjs',
  version: '0.41.0',
}
const closed = {
  desktop: '/Applications/Codex.app/Contents/MacOS/Codex',
  launcher,
  conflict: false,
  running: false,
  managed: false,
  host: true,
}
const ok = () => true
const running = { ...closed, running: true }
const enabled = { ...running, managed: true }
it('only appends the verified Desktop directory, rediscovering it on every launch', async () => {
  const detect = vi.spyOn(detector, 'detectLocalClaudeForOwnLogin')
  const verify = vi.spyOn(installation, 'safeFile')
  try {
    for (const version of ['1.0.0', '1.0.1']) {
      const dir = join(
        homedir(),
        'Library/Application Support/Claude/claude-code',
        version,
        'hash/claude.app/Contents/MacOS',
      )
      const path = join(dir, 'claude')
      detect.mockResolvedValueOnce({ installed: true, path, source: 'known-path' })
      verify.mockResolvedValueOnce(path)
      const env = await hostLaunchEnvironment(launcher.node)
      expect(verify).toHaveBeenCalledWith(path, true)
      expect(env.CODEXHOST_CLAUDE_COMMAND).toBe(path)
      expect(env.PATH).toBe(launchEnvironment(launcher.node).PATH + ':' + dir)
      expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    }
    detect.mockResolvedValueOnce({ installed: true, path: '/project/claude', source: 'shell-path' })
    expect(await hostLaunchEnvironment(launcher.node)).toEqual(launchEnvironment(launcher.node))
  } finally {
    detect.mockRestore()
    verify.mockRestore()
  }
})
it('only accepts inspect and open with no paths, processes, or remote targets', () => {
  for (const input of [
    ['quit'],
    ['launch'],
    ['open', 1],
    [{ action: 'open', path: 'fake' }],
    ['open', { host: 'air' }],
    [],
  ])
    expect(() => computeSlotsContracts.localDesktop.parseArgs(input)).toThrow()
  expect(computeSlotsContracts.localDesktop.parseArgs(['inspect'])).toEqual(['inspect'])
  expect(computeSlotsContracts.localDesktop.parseArgs(['open'])).toEqual(['open'])
})
it('requires the exact version and installation for live services', () => {
  const host = { runtime: launcher.runtime, version: launcher.version, pid: 15 }
  const web = { ...host, runtime: '/tools/app/web-server.mjs' }
  expect(installation.sameInstallation(launcher, host, web)).toBe(true)
  expect(installation.sameInstallation(launcher, { ...host, version: '0.40.0' })).toBe(false)
  expect(
    installation.sameInstallation(launcher, { ...host, runtime: '/other/app/host-runtime.mjs' }),
  ).toBe(false)
  expect(installation.sameInstallation(launcher, host, { ...web, runtime: host.runtime })).toBe(
    false,
  )
})
it('does not inherit remote bootstrap, Node injection, or private environment', () => {
  const env = launchEnvironment(launcher.node)
  expect(env.PATH?.split(':')[0]).toBe('/tools/bin')
  expect(env.CODEXHOST_WEB_SERVICE).toBe('0')
  for (const name of [
    'NODE_OPTIONS',
    'CODEX_INSTALL_DIR',
    'CODEXHOST_DATA_DIR',
    'ELECTRON_RUN_AS_NODE',
    'OPENAI_API_KEY',
  ])
    expect(env).not.toHaveProperty(name)
})
it('rejects unsafe or unnecessary launch and never tries to stop a running desktop', async () => {
  const launch = vi.fn()
  for (const check of [
    running,
    enabled,
    { ...closed, launcher: undefined },
    { ...closed, desktop: undefined },
    { ...closed, conflict: true },
  ]) {
    const service = new CodexHostDesktop(async () => check, launch, 'darwin')
    await service.run('open', ok)
  }
  expect(launch).not.toHaveBeenCalled()
})
it('coalesces simultaneous opens, rechecks the result, and never exposes local paths', async () => {
  const inspect = vi.fn().mockResolvedValueOnce(closed).mockResolvedValue(enabled)
  const launch = vi.fn().mockResolvedValue('exited')
  const service = new CodexHostDesktop(inspect, launch, 'darwin')
  const first = service.run('open', ok)
  expect(await service.run('open', ok)).toEqual({ state: 'starting' })
  expect(await first).toEqual({ state: 'managed', host: 'running', version: launcher.version })
  expect(launch).toHaveBeenCalledExactlyOnceWith(launcher, expect.any(Function))
})
it('refuses a stale request after disposal or loss of trust during inspection', async () => {
  const launch = vi.fn()
  const service = new CodexHostDesktop(async () => closed, launch, 'darwin')
  await service.run('open', vi.fn().mockReturnValueOnce(true).mockReturnValue(false))
  const pending = service.run('open', ok)
  service.dispose()
  await pending
  expect(launch).not.toHaveBeenCalled()
})
it.each([
  ['error', 'failed'],
  ['exited', 'unconfirmed'],
])('reports %s without optimistic success or duplicate dispatch', async (outcome, state) => {
  const launch = vi.fn().mockResolvedValue(outcome)
  const service = new CodexHostDesktop(async () => closed, launch, 'darwin')
  expect((await service.run('open', ok)).state).toBe(state)
  await service.run('open', ok)
  expect(launch).toHaveBeenCalledTimes(1)
})
it('does not forward process output and does nothing on unsupported platforms', async () => {
  const inspect = vi.fn().mockRejectedValue(new Error('private path and credentials'))
  expect(await new CodexHostDesktop(inspect, vi.fn(), 'linux').run('open', ok)).toEqual({
    state: 'unsupported',
  })
  expect(inspect).not.toHaveBeenCalled()
  expect(await new CodexHostDesktop(inspect, vi.fn(), 'darwin').run('open', ok)).toEqual({
    state: 'unknown',
  })
})

it('invokes a launcher directly without a shell, passing launch once and no remote bootstrap', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-desktop-test-'))
  try {
    const cli = join(root, 'fixture launcher.cjs')
    await writeFile(
      cli,
      `require('fs').appendFileSync(require('path').join(__dirname,'result'),JSON.stringify([process.argv.slice(2),process.env.CODEXHOST_WEB_SERVICE]))`,
    )
    const fixture = { ...closed, launcher: { ...launcher, node: process.execPath, cli } }
    const service = new CodexHostDesktop(async () => fixture, undefined, 'darwin')
    expect((await service.run('open', ok)).state).toBe('unconfirmed')
    expect(JSON.parse(await readFile(join(root, 'result'), 'utf8'))).toEqual([['launch'], '0'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps a timed-out launch locked until the child actually exits', async () => {
  vi.useFakeTimers()
  try {
    let settle!: (value: 'exited') => void
    const launch = vi.fn(
      () =>
        new Promise<'exited'>((resolve) => {
          settle = resolve
        }),
    )
    const service = new CodexHostDesktop(async () => closed, launch, 'darwin')
    const pending = service.run('open', ok)
    await vi.advanceTimersByTimeAsync(31000)
    expect((await pending).state).toBe('unconfirmed')
    expect((await service.run('inspect', ok)).state).toBe('starting')
    expect((await service.run('open', ok)).state).toBe('starting')
    expect(launch).toHaveBeenCalledTimes(1)
    settle('exited')
    await vi.advanceTimersByTimeAsync(0)
    expect((await service.run('inspect', ok)).state).toBe('closed')
  } finally {
    vi.useRealTimers()
  }
})
