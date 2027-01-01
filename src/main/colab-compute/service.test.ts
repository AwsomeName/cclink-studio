import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { readFile, symlink, link, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { ComputeQuitGuard } from '../cloud-compute/quit'
import { fixture } from './fixture.test-support'
import { colabState } from '../../shared/colab-compute'
import { ColabError } from './cli'
import { ColabComputeService } from './service'

const show = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ dialog: { showMessageBox: show } }))
let guard: ComputeQuitGuard
function confirmQuit(choose: () => Promise<number>) {
  show.mockImplementation(async ({ type }) => ({
    response: type === 'warning' ? await choose() : 0,
  }))
  return guard.confirm()
}
let f: Awaited<ReturnType<typeof fixture>>
beforeEach(async () => {
  f = await fixture()
  guard = new ComputeQuitGuard({ colab: f.service })
})
afterEach(async () => {
  await f.clean()
  vi.useRealTimers()
})
const job = { gpu: 'L4', script: 'test.py' } as const
describe('ColabComputeService', () => {
  it('fails closed on missing CLI, login challenges, unexpected formats and account changes', async () => {
    f.cli.mockRejectedValueOnce(new ColabError('CLI_UNAVAILABLE', 'missing'))
    expect((await f.service.refresh()).probe).toBe('CLI_UNAVAILABLE')
    f.config.who = 'expired'
    expect(await f.service.request({ action: 'create', gpu: 'T4', name: 'debug' })).toMatchObject({
      ok: false,
      code: 'AUTH_REQUIRED',
    })
    f.config.who = 'unrecognized'
    expect(await f.service.refresh()).toMatchObject({
      probe: 'PROBE_FAILED',
      diagnostic: expect.stringContaining('unrecognized'),
    })
    f.config.who = 'a@example.org'
    expect((await f.service.refresh()).account).toBe('a***@example.org')
    f.config.who = 'b@example.org'
    expect(await f.service.request({ action: 'stop_all' })).toMatchObject({
      ok: false,
      code: 'ACCOUNT_CHANGED',
    })
    expect(f.cli.mock.calls.some(([a]) => ['stop', 'new'].includes(a[0]))).toBe(false)
  })
  it('runs a single script, forces cleanup, persists only bounded metadata and policy', async () => {
    const result = await f.service.runJob(
      { ...job, script: join(f.root, 'test.py') },
      f.root,
      'codex',
    )
    expect(result.job.script).toBe('test.py')
    expect(result.job.status).toBe('succeeded')
    expect(f.cli.mock.calls.map(([a]) => a)).toContainEqual([
      'run',
      '-s',
      result.job.id,
      '--gpu',
      'L4',
      '--timeout',
      '0',
      '--',
      expect.stringMatching(/test\.py$/),
    ])
    expect(f.cli.mock.calls.map(([a]) => a)).toContainEqual(['stop', '-s', result.job.id])
    await f.service.request({ action: 'policy', policy: { minutes: 30, enabled: false } })
    const state = await readFile(join(f.directory, 'state.json'), 'utf8')
    expect(state).not.toMatch(/secret|token|sample|@|account|instances|usage|output|workspace/i)
    const saved = colabState.parse(JSON.parse(state))
    expect(saved.jobs[0].script).toBe('test.py')
    expect(state).not.toContain(f.root)
    for (const path of ['dir/test.py', 'dir\\test.py']) {
      saved.jobs[0].script = path
      expect(colabState.safeParse(saved).success).toBe(false)
    }
    delete saved.jobs[0].script
    await writeFile(join(f.directory, 'state.json'), JSON.stringify(saved))
    const restored = new ColabComputeService(f.directory, vi.fn(), f.cli)
    try {
      await restored.start(() => false)
      expect(restored.snapshot).toMatchObject({
        jobs: [{ status: 'succeeded' }],
        policy: { enabled: false, minutes: 30 },
      })
    } finally {
      await restored.stop()
    }
  })
  it('orchestrates transfer steps and cleans up on errors and cancellation', async () => {
    const input = {
      ...job,
      uploads: [{ local: 'test.py', remote: 'data' }],
      downloads: [{ remote: 'out', local: 'result' }],
    }
    expect((await f.service.runJob(input, f.root, 'agy')).ok).toBe(true)
    expect(await readFile(join(f.root, 'result'), 'utf8')).toBe('downloaded')
    expect(f.cli.mock.calls.find(([args]) => args[0] === 'exec')?.[0].slice(3, 6)).toEqual([
      '--timeout',
      '0',
      '-f',
    ])
    expect(
      f.cli.mock.calls
        .map(([a]) => a[0])
        .filter((n) => ['new', 'upload', 'exec', 'download', 'stop'].includes(n)),
    ).toEqual(['new', 'upload', 'exec', 'download', 'stop'])
    f.config.fail = 'upload'
    expect((await f.service.runJob(input, f.root, 'agy')).job.status).toBe('failed')
    expect(f.sessions.size).toBe(0)
    const c = new AbortController()
    f.config.hook = ([action]) => {
      if (action === 'run') c.abort()
    }
    expect((await f.service.runJob(job, f.root, 'codex', c.signal)).job.status).toBe('cancelled')
    expect(f.cli.mock.calls.filter(([a]) => a[0] === 'stop')).toHaveLength(3)
  })
  it('keeps cleanup_failed visible and retries by generated job ID', async () => {
    f.config.stopFail = true
    f.config.hook = ([action]) => {
      if (action === 'run') f.config.now += 12000
    }
    const { job: j } = await f.service.runJob(job, f.root, 'codex')
    expect(j.status).toBe('cleanup_failed')
    expect(f.service.needsQuitGuard).toBe(true)
    expect(j.endedAt).toBe(j.startedAt + 12000)
    f.config.now += 600000
    f.config.stopFail = false
    expect(await f.service.request({ action: 'retry', id: j.id })).toMatchObject({
      ok: true,
      snapshot: { jobs: [{ status: 'succeeded', endedAt: j.endedAt }] },
    })
    expect(f.sessions.size).toBe(0)
  })
  it('rejects escapes before renting, including existing and dangling symlinks', async () => {
    await symlink('..', join(f.root, 'outside'))
    await symlink('../missing', join(f.root, 'dangling'))
    for (const input of [
      { ...job, script: '../bad' },
      { ...job, uploads: [{ local: 'outside/foo', remote: 'x' }] },
      { ...job, downloads: [{ local: 'dangling', remote: 'out' }] },
    ]) {
      await expect(f.service.runJob(input, f.root, 'codex')).rejects.toMatchObject({
        code: 'INVALID_PATH',
      })
    }
    expect(f.cli).not.toHaveBeenCalled()
  })
  it('keeps training with logs alive without taking over external sessions, then releases after silence', async () => {
    f.sessions.set('external', 'ep-ext')
    await f.service.manage({ action: 'create', name: 'train', gpu: 'L4' })
    for (let i = 0; i < 3; i++) {
      f.config.now += 540000
      f.service.touch('colab:ep-train', 'output')
      f.service.touch('colab:ep-ext', 'output')
      await f.service.tick()
      expect(f.sessions.size).toBe(2)
    }
    expect(f.service.snapshot.instances.find((i) => i.endpoint === 'ep-ext')).toMatchObject({
      managed: false,
      lastActivity: 1000,
    })
    f.config.now += 599999
    await f.service.tick()
    expect(f.sessions.has('train')).toBe(true)
    f.config.now++
    await f.service.tick()
    expect([...f.sessions.keys()]).toEqual(['external'])
  })
  it('resets idle time on PTY input and respects the 10 minute boundary', async () => {
    await f.service.manage({ action: 'create', name: 'dev', gpu: 'T4' })
    f.config.now += 599999
    await f.service.tick()
    f.service.touch('colab:ep-dev')
    f.config.now += 599999
    await f.service.tick()
    expect(f.sessions.size).toBe(1)
    f.config.now++
    await f.service.tick()
    expect(f.sessions.size).toBe(0)
  })
  it('reconciles during long exec, protects its session, and interrupts it on release and quit', async () => {
    f.sessions.set('work', 'ep-work')
    await f.service.manage({ action: 'create', name: 'idle', gpu: 'L4' })
    f.config.blocked = 'exec'
    const work = f.service
      .manage({ action: 'exec', name: 'work', script: 'test.py' }, f.root)
      .catch(() => 'cancelled')
    await vi.waitFor(() => expect(f.cli.mock.calls.some(([a]) => a[0] === 'exec')).toBe(true))
    f.config.now += 610000
    await f.service.tick()
    expect([...f.sessions.keys()]).toEqual(['work'])
    expect(await confirmQuit(async () => 0)).toBe(true)
    expect(await work).toBe('cancelled')
    expect(f.sessions.size).toBe(0)
  })
  it('allows finally to drain when quitting during a short job', async () => {
    f.config.blocked = 'run'
    const active = f.service.runJob(job, f.root, 'opencode')
    await vi.waitFor(() => expect(f.cli.mock.calls.some(([a]) => a[0] === 'run')).toBe(true))
    expect(await confirmQuit(async () => 0)).toBe(true)
    expect((await active).job.status).toBe('cancelled')
    expect(f.cli.mock.calls.filter(([a]) => a[0] === 'stop').map(([a]) => a[1])).toEqual([
      '-s',
      '--all',
    ])
  })
  it('never assumes an external instance with no Studio activity is idle', async () => {
    f.sessions.set('external', 'lab')
    f.sessions.set('?', 'orphan')
    await f.service.refresh()
    f.config.now += 3600000
    await f.service.tick()
    expect(f.sessions.size).toBe(2)
  })
  it('never retries a cleanup or marks it resolved on a different account', async () => {
    f.config.stopFail = true
    const { job: j } = await f.service.runJob(job, f.root, 'codex')
    f.config.stopFail = false
    f.sessions.clear()
    f.config.who = 'other@example.org'
    await f.service.refresh()
    expect(await f.service.request({ action: 'retry', id: j.id })).toMatchObject({
      ok: false,
      code: 'ACCOUNT_CHANGED',
    })
    await f.service.manage({ action: 'stop_all' })
    expect(f.service.snapshot.jobs[0].status).toBe('cleanup_failed')
  })
  it('does not poll an idle background window or release when disabled', async () => {
    vi.useFakeTimers()
    await f.service.start(() => false)
    await f.service.refresh()
    f.cli.mockClear()
    await vi.advanceTimersByTimeAsync(60000)
    expect(f.cli).not.toHaveBeenCalled()
    f.sessions.set('a', 'a1')
    await f.service.request({ action: 'policy', policy: { enabled: false, minutes: 5 } })
    await f.service.refresh()
    f.config.now += 3600000
    await f.service.tick()
    expect(f.sessions.size).toBe(1)
  })
  it('guards quit, cancels on failure and checks orphan endpoints after stop --all', async () => {
    f.sessions.set('?', 'orphan')
    await f.service.refresh()
    expect(await confirmQuit(async () => 2)).toBe(false)
    f.config.stopFail = true
    expect(await confirmQuit(async () => 0)).toBe(false)
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'error' }))
    expect(f.service.needsQuitGuard).toBe(true)
    f.config.stopFail = false
    expect(await confirmQuit(async () => 0)).toBe(true)
    expect(f.cli.mock.calls.map(([a]) => a)).toContainEqual(['stop', '--all'])
    expect(f.cli.mock.calls.map(([a]) => a)).toContainEqual(['stop', '-s', 'orphan'])
    expect(f.sessions.size).toBe(0)
  })
  it('keeps sessions on explicit keep-and-quit', async () => {
    f.sessions.set('test', 'ep')
    await f.service.refresh()
    expect(await confirmQuit(async () => 1)).toBe(true)
    expect(f.sessions.size).toBe(1)
  })
})
it('passes script flags after the end of options and verifies automatic run teardown', async () => {
  f.config.hook = ([action, , id]) => {
    if (action === 'stop') {
      f.sessions.delete(id)
      throw Error("[colab] Session '" + id + "' not found.")
    }
  }
  const args = ['--keep', '--timeout', '3', 'two words']
  const result = await f.service.runJob({ ...job, args }, f.root, 'codex')
  expect(result.ok).toBe(true)
  expect(f.cli.mock.calls.find(([a]) => a[0] === 'run')?.[0].slice(5)).toEqual([
    '--timeout',
    '0',
    '--',
    expect.stringMatching(/test\.py$/),
    ...args,
  ])
})
it('does not swallow a missing-session error if the server still shows the instance', async () => {
  f.config.hook = ([action, , id]) => {
    if (action === 'stop') throw Error("[colab] Session '" + id + "' not found.")
  }
  expect((await f.service.runJob(job, f.root, 'codex')).job.status).toBe('cleanup_failed')
  const [name] = f.sessions.keys()
  await expect(f.service.manage({ action: 'stop', name })).rejects.toThrow('核实')
  f.config.hook = ([action, , id]) => {
    if (action === 'stop') {
      f.sessions.delete(id)
      throw Error("[colab] Session '" + id + "' not found.")
    }
  }
  await f.service.manage({ action: 'stop', name })
  expect(f.service.needsQuitGuard).toBe(false)
})
it('retains old GPU facts on incomplete probes, and clears only on a consistent result', async () => {
  f.sessions.set('dev', 'one')
  await f.service.refresh()
  f.sessions.clear()
  f.config.fail = 'usage'
  expect(await f.service.refresh()).toMatchObject({
    probe: 'PROBE_FAILED',
    instances: [{ endpoint: 'one' }],
  })
  expect(f.service.needsQuitGuard).toBe(true)
  expect(await confirmQuit(async () => 2)).toBe(false)
  f.config.fail = ''
  f.config.hook = ([action]) => {
    if (action === 'usage') f.sessions.set('?', 'new')
  }
  expect((await f.service.refresh()).probe).toBe('PROBE_FAILED')
  expect(f.service.needsQuitGuard).toBe(true)
  f.config.hook = () => {}
  f.sessions.clear()
  await f.service.refresh()
  expect(f.service.needsQuitGuard).toBe(false)
})
it('keeps a charge warning through failed post-create reconciliation, and resumes idle protection', async () => {
  f.config.hook = ([action]) => {
    if (action === 'new') f.config.fail = 'sessions'
  }
  await expect(f.service.manage({ action: 'create', gpu: 'L4', name: 'one' })).rejects.toThrow(
    '计费',
  )
  expect(f.service.snapshot.unverified).toBe(true)
  expect(f.service.needsQuitGuard).toBe(true)
  f.config.fail = ''
  expect(await f.service.refresh()).toMatchObject({
    unverified: false,
    instances: [{ managed: true }],
  })
  f.config.now += 600000
  await f.service.tick()
  expect(f.sessions.size).toBe(0)
})
it('protects a first partial observation and does not lose input during usage', async () => {
  f.sessions.set('dev', 'one')
  f.config.fail = 'usage'
  await f.service.refresh()
  expect(f.service.needsQuitGuard).toBe(true)
  f.config.fail = ''
  await f.service.refresh()
  f.service.touch('colab:one')
  f.config.now += 600000
  f.config.hook = ([action]) => {
    if (action === 'usage') f.service.touch('colab:one')
  }
  await f.service.tick()
  expect(f.sessions.size).toBe(1)
})
it('fences admission and idle stops while deciding once, and resumes after cancellation', async () => {
  await f.service.manage({ action: 'create', name: 'dev', gpu: 'T4' })
  f.config.now += 610000
  const choose = vi.fn(async () => {
    await f.service.tick()
    await expect(f.service.manage({ action: 'stop_all' })).rejects.toThrow()
    await expect(f.service.runJob(job, f.root, 'codex')).rejects.toThrow()
    return 2
  })
  const both = await Promise.all([confirmQuit(choose), confirmQuit(choose)])
  expect(both).toEqual([false, false])
  expect(choose).toHaveBeenCalledTimes(1)
  expect(f.sessions.size).toBe(1)
  await f.service.tick()
  expect(f.sessions.size).toBe(0)
  const exit = confirmQuit(choose)
  await expect(f.service.manage({ action: 'create', name: 'late', gpu: 'T4' })).rejects.toThrow()
  expect(await exit).toBe(true)
  await expect(f.service.runJob(job, f.root, 'codex')).rejects.toThrow()
})
it('aborts on service shutdown and lets finally release before returning', async () => {
  f.config.blocked = 'exec'
  const running = f.service.runJob(
    { ...job, uploads: [{ local: 'test.py', remote: 'file' }] },
    f.root,
    'codex',
  )
  await vi.waitFor(() => expect(f.cli.mock.calls.some(([a]) => a[0] === 'exec')).toBe(true))
  await f.service.stop()
  expect((await running).job.status).toBe('cancelled')
  expect(f.sessions.size).toBe(0)
  await expect(f.service.manage({ action: 'create', name: 'late', gpu: 'T4' })).rejects.toThrow()
})
it('rejects missing parents, notebook side effects, hard links and dangling outputs before any CLI call', async () => {
  await writeFile(join(f.root, 'test.ipynb'), '{}')
  await writeFile(join(f.base, 'outside'), 'unchanged')
  await link(join(f.base, 'outside'), join(f.root, 'alias'))
  await symlink('missing', join(f.root, 'dangling'))
  await symlink('..', join(f.root, 'outer'))
  for (const local of ['missing/file', 'alias', 'dangling', 'outer/new']) {
    await expect(
      f.service.runJob({ ...job, downloads: [{ local, remote: 'out' }] }, f.root, 'codex'),
    ).rejects.toMatchObject({ code: 'INVALID_PATH' })
    await expect(
      f.service.manage({ action: 'download', name: 'dev', local, remote: 'out' }, f.root),
    ).rejects.toMatchObject({ code: 'INVALID_PATH' })
  }
  await expect(
    f.service.manage({ action: 'exec', name: 'dev', script: 'test.ipynb' }, f.root),
  ).rejects.toMatchObject({ code: 'INVALID_PATH' })
  expect(f.cli).not.toHaveBeenCalled()
})
it('does not overwrite existing artifacts or leave staging directories on failed downloads', async () => {
  f.sessions.set('dev', 'one')
  f.config.fail = 'download'
  await expect(
    f.service.manage({ action: 'download', name: 'dev', remote: 'data', local: 'test.py' }, f.root),
  ).rejects.toThrow()
  expect(await readFile(join(f.root, 'test.py'), 'utf8')).toBe('print(1)')
  expect(await readdir(f.root)).toEqual(['test.py'])
})
it('retains a warning for positive usage when the first session listing fails', async () => {
  f.sessions.set('?', 'orphan')
  f.config.fail = 'sessions'
  expect(await f.service.refresh()).toMatchObject({ probe: 'PROBE_FAILED', unverified: true })
  expect(f.service.needsQuitGuard).toBe(true)
})
it('does not claim cleanup or stop an unrelated orphan after losing the local session', async () => {
  f.config.hook = ([action, , id]) => {
    if (action === 'stop') {
      f.sessions.delete(id)
      f.sessions.set('?', 'ambiguous')
      throw Error("[colab] Session '" + id + "' not found.")
    }
  }
  const result = await f.service.runJob(job, f.root, 'codex')
  expect(result.job.status).toBe('cleanup_failed')
  expect(f.sessions.get('?')).toBe('ambiguous')
  expect(f.service.needsQuitGuard).toBe(true)
})
it('pins a queued mutation to the account seen at dispatch', async () => {
  await f.service.refresh()
  f.config.who = 'new@example.org'
  const refresh = f.service.refresh()
  const add = f.service.manage({ action: 'create', name: 'a', gpu: 'L4' })
  await refresh
  await expect(add).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' })
  expect(f.sessions.size).toBe(0)
})
it('aborts queue draining on cancellation and allows a new operation afterwards', async () => {
  f.sessions.set('dev', 'one')
  const c = new AbortController()
  f.config.hook = ([action]) => {
    if (action === 'usage') c.abort()
  }
  await expect(f.service.manage({ action: 'stop_all' }, undefined, c.signal)).rejects.toThrow()
  expect(f.sessions.size).toBe(1)
  await f.service.manage({ action: 'stop_all' })
  expect(f.sessions.size).toBe(0)
})
