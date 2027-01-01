import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fixture as colabFixture } from '../colab-compute/fixture.test-support'
import { fixture as kaggleFixture, run } from '../kaggle-compute/fixture'
import { ModalComputeService } from '../modal-compute/service'
import type { ModalBridge } from '../modal-compute/bridge'
import { ComputeQuitGuard } from './quit'

const show = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ dialog: { showMessageBox: show } }))

let f: Awaited<ReturnType<typeof colabFixture>>
let kg: ReturnType<typeof kaggleFixture>
let kaggle: ReturnType<typeof kg.service>
let modal: ModalComputeService
let guard: ComputeQuitGuard
const bridge = vi.fn<ModalBridge>()
const submit = (output = 'out') =>
  modal.request(
    { action: 'run', profile: 'dev', gpu: 'T4', minutes: 1, script: 'test.py', output },
    f.root,
  )
const push = (output = 'kg') =>
  kaggle.request({
    ...run,
    output,
    script: 'test.py',
    action: 'create',
    workspaceId: f.root,
    accountKey: kaggle.snapshot().accountKey!,
  })
const stops = () => bridge.mock.calls.filter(([input]) => input.action === 'stop')
const choose = (label: string) =>
  show.mockImplementationOnce(async ({ buttons }) => {
    const response = buttons.findIndex((b: string) => b.includes(label))
    expect(response).toBeGreaterThanOrEqual(0)
    return { response }
  })
beforeEach(async () => {
  show.mockReset().mockResolvedValue({ response: 0 })
  f = await colabFixture()
  kg = kaggleFixture(f.root, join(f.base, 'kg'))
  kaggle = kg.service()
  await kaggle.start()
  await kaggle.request({ action: 'refresh' })
  bridge.mockReset().mockImplementation(async ({ action, id }) => {
    if (action === 'profiles') return { profiles: ['dev'], profile: 'dev' }
    if (action === 'probe') return { account: 'a', environment: 'main', owner: 'alice' }
    if (action === 'run') return { sandboxId: id }
    return { sandboxId: id, status: 'stopped', released: true, logs: '', cacheReady: false }
  })
  modal = new ModalComputeService(join(f.base, 'modal'), vi.fn(), bridge)
  await modal.start()
  guard = new ComputeQuitGuard({ colab: f.service, modalCompute: modal, kaggleCompute: kaggle })
})
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all([modal.stop(), kaggle.stop()])
  await f.clean()
})
it('combines three providers once, fences submissions and releases only supported targets', async () => {
  f.sessions.set('external', 'ep')
  const id = (await submit()).snapshot.jobs[0].id
  expect((await push()).ok).toBe(true)
  show.mockImplementationOnce(async ({ buttons }) => {
    expect((await submit('late')).ok).toBe(false)
    expect((await push('late-kg')).ok).toBe(false)
    await expect(f.service.manage({ action: 'create', name: 'late', gpu: 'T4' })).rejects.toThrow()
    return { response: buttons.findIndex((b: string) => b.includes('停止')) }
  })
  expect(await Promise.all([guard.confirm(), guard.confirm()])).toEqual([true, true])
  expect(await guard.confirm()).toBe(true)
  expect(show).toHaveBeenCalledOnce()
  const { detail, buttons } = show.mock.calls[0][0]
  expect(detail).toMatch(/Modal.*1.*计费/)
  expect(detail).toMatch(/Kaggle.*1.*配额/)
  expect(detail).toMatch(/Colab.*外部实例/)
  expect(buttons[0]).toMatch(/Modal.*Colab/)
  expect(stops().map(([x]) => x.id)).toEqual([id])
  expect(f.sessions.size).toBe(0)
  expect(kg.count('push')).toBe(1)
  expect((await push('new-kg')).ok).toBe(false)
  expect((await submit('new')).ok).toBe(false)
})
it('opens Kaggle without stopping anything and resumes after cancel or update rollback', async () => {
  kg.state.fail = 'push'
  expect(await push()).toMatchObject({ code: 'SUBMIT_UNKNOWN' })
  kg.state.fail = 'probe'
  await kaggle.request({ action: 'refresh' })
  choose('打开 Kaggle')
  expect(await guard.confirm()).toBe(false)
  expect(kg.openUrl).toHaveBeenCalledWith('https://www.kaggle.com/code')
  expect(show.mock.calls[0][0].detail).toContain('状态未核实')
  expect(show.mock.calls[0][0].buttons).toHaveLength(3)
  kg.state.fail = ''
  await kaggle.request({ action: 'refresh' })
  choose('取消')
  expect(await guard.confirm()).toBe(false)
  expect((await push('again')).ok).toBe(true)
  choose('保留运行')
  expect(await guard.confirm()).toBe(true)
  guard.reset()
  expect((await submit()).ok).toBe(true)
  expect(stops()).toHaveLength(0)
  await f.service.manage({ action: 'create', name: 'dev', gpu: 'T4' })
})
it('reports only unverified Modal IDs, including lost submissions, and never trusts a stop request alone', async () => {
  const original = bridge.getMockImplementation()!
  const ok = (await submit()).snapshot.jobs[0].id
  bridge.mockImplementation(async (q, ...args) => {
    if (q.action === 'run') throw Error('offline')
    if (q.action === 'stop' && q.id !== ok)
      return { status: 'unknown', released: false, logs: '', cacheReady: false }
    return original(q, ...args)
  })
  const lost = (await submit('lost')).snapshot.jobs[0].id
  choose('停止并退出')
  expect(await guard.confirm()).toBe(false)
  expect(show.mock.calls[0][0].detail).toMatch(/Modal.*2.*状态未核实/)
  expect(show.mock.calls[1][0].detail).toContain(lost)
  expect(show.mock.calls[1][0].detail).not.toContain(ok)
  choose('保留运行')
  expect(await guard.confirm()).toBe(true)
  expect(stops()).toHaveLength(2)
})
it('never prompts for storage alone, a pre-push failure or a terminal kernel', async () => {
  const id = (await submit()).snapshot.jobs[0].id
  await modal.request({ action: 'stop', profile: 'dev', id })
  await push()
  kg.state.status = 'COMPLETE'
  await kaggle.request({ action: 'refresh' })
  expect(kaggle.snapshot().jobs[0].phase).toBe('TERMINAL')
  await writeFile(join(f.root, 'data'), 'test')
  kg.state.dataset = 'waiting'
  await kaggle.request({
    ...run,
    action: 'create',
    workspaceId: f.root,
    accountKey: kaggle.snapshot().accountKey!,
    script: 'test.py',
    uploads: ['data'],
    output: 'later',
  })
  expect(kaggle.snapshot().jobs[0].phase).toBe('DATASET_UNKNOWN')
  bridge.mockClear()
  kg.bridge.mockClear()
  expect(await guard.confirm()).toBe(true)
  expect(show).not.toHaveBeenCalled()
  expect(bridge).not.toHaveBeenCalled()
  expect(kg.bridge).not.toHaveBeenCalled()
})
it('bounds a stalled Colab query and lets the user keep local unverified work', async () => {
  await submit()
  f.config.blocked = 'sessions'
  vi.useFakeTimers()
  choose('保留运行')
  const quit = guard.confirm()
  await vi.advanceTimersByTimeAsync(2000)
  expect(show).toHaveBeenCalledOnce()
  expect(await quit).toBe(true)
  expect(show.mock.calls[0][0].detail).toContain('状态未核实')
})
it('pins the Colab account while a combined dialog is open', async () => {
  f.sessions.set('external', 'ep')
  await f.service.refresh()
  await submit()
  show.mockImplementationOnce(async () => {
    f.config.who = 'other@example.org'
    await f.service.refresh()
    return { response: 0 }
  })
  expect(await guard.confirm()).toBe(false)
  expect(f.sessions.size).toBe(1)
  expect(show.mock.calls[1][0].detail).toContain('账号')
})

it('retains a first external GPU observation when the usage query times out', async () => {
  f.sessions.set('external', 'ep')
  f.config.blocked = 'usage'
  vi.useFakeTimers()
  choose('保留运行')
  const quit = guard.confirm()
  await vi.advanceTimersByTimeAsync(2000)
  expect(await quit).toBe(true)
  expect(show.mock.calls[0]?.[0].detail).toMatch(/Colab.*状态未核实/)
})

it('blocks a Modal run and a Kaggle push already preparing when a quiet quit begins', async () => {
  const original = kg.bridge.getMockImplementation()!
  let resume!: () => void
  const wait = new Promise<void>((resolve) => {
    resume = resolve
  })
  kg.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'stage') await wait
    return original(...args)
  })
  bridge.mockImplementationOnce(async () => {
    await wait
    return { profiles: ['dev'], profile: 'dev' }
  })
  const requests = Promise.all([submit(), push()])
  try {
    await vi.waitFor(() => expect(kg.count('stage')).toBe(1))
    expect(await guard.confirm()).toBe(true)
    expect(show).not.toHaveBeenCalled()
  } finally {
    resume()
  }
  expect((await requests).map((r) => r.ok)).toEqual([false, false])
  expect(kg.count('push')).toBe(0)
  expect(bridge.mock.calls.some(([q]) => q.action === 'run')).toBe(false)
})
it('includes a Modal submission and Kaggle push awaiting receipts', async () => {
  const original = kg.bridge.getMockImplementation()!
  const originalModal = bridge.getMockImplementation()!
  let resume!: () => void
  const wait = new Promise<void>((resolve) => {
    resume = resolve
  })
  kg.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'push') await wait
    return original(...args)
  })
  bridge.mockImplementation(async (...args) => {
    if (args[0].action === 'run') await wait
    return originalModal(...args)
  })
  const requests = Promise.all([submit(), push()])
  try {
    await vi.waitFor(() => {
      expect(kg.count('push')).toBe(1)
      expect(bridge.mock.calls.some(([q]) => q.action === 'run')).toBe(true)
    })
    choose('保留运行')
    expect(await guard.confirm()).toBe(true)
    expect(show.mock.calls[0][0].detail).toMatch(/Modal.*1.*\n+Kaggle.*1/)
  } finally {
    resume()
    await requests
  }
})
it('aborts a stalled Modal stop and permits keep-and-quit without retrying the stop', async () => {
  const { id } = (await submit()).snapshot.jobs[0]
  const original = bridge.getMockImplementation()!
  bridge.mockImplementation(async (q, signal, ...args) => {
    if (q.action === 'stop')
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(Error('timeout')), { once: true }),
      )
    return original(q, signal, ...args)
  })
  vi.useFakeTimers()
  choose('停止并退出')
  const quit = guard.confirm()
  await vi.advanceTimersByTimeAsync(21000)
  expect(await quit).toBe(false)
  expect(show.mock.calls[1][0].detail).toContain(id)
  choose('保留运行')
  expect(await guard.confirm()).toBe(true)
  expect(stops()).toHaveLength(1)
})

it('refuses to stop a recorded Modal job after a profile changes ownership', async () => {
  const id = (await submit()).snapshot.jobs[0].id
  const original = bridge.getMockImplementation()!
  bridge.mockImplementation(async (q, ...args) =>
    q.action === 'probe'
      ? { account: 'a', environment: 'main', owner: 'other' }
      : original(q, ...args),
  )
  choose('停止并退出')
  expect(await guard.confirm()).toBe(false)
  expect(stops()).toHaveLength(0)
  expect(show.mock.calls[1][0].detail).toContain(id)
})
