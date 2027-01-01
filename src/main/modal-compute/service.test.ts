import {
  mkdtemp,
  realpath,
  rename,
  readFile,
  writeFile,
  rm,
  symlink,
  readdir,
  mkdir,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { modalRequest, type ModalRun } from '../../shared/modal-compute'
import { ModalComputeService } from './service'
import { Unsubmitted, type ModalBridge } from './bridge'
let root: string,
  base: string,
  service: ModalComputeService,
  state: { owner: string; opened: boolean; done: boolean; fail: string }
const run: ModalRun = {
  action: 'run',
  profile: 'team',
  gpu: 'T4',
  minutes: 5,
  script: 'hello.py',
  uploads: ['input.txt'],
  output: 'output/result',
}
const refresh = { action: 'refresh', profile: 'team' } as const
const call = vi.fn<ModalBridge>(async ({ action, stage, profile }) => {
  if (action === state.fail) throw Error('offline as-ExampleHidden')
  switch (action) {
    case 'profiles':
      return { profiles: ['team', 'other'], profile: 'team' }
    case 'probe':
      return { account: profile, environment: 'main', owner: state.owner + profile }
    case 'run':
      expect((await readdir(String(stage))).sort()).toEqual(['hello.py', 'input.txt'])
      return { sandboxId: 'sb-1' }
    case 'stop':
    case 'status':
      return {
        sandboxId: 'sb-1',
        status: action === 'stop' ? 'stopped' : state.done ? 'succeeded' : 'running',
        released: action === 'stop' || state.done,
        logs: 'ok ak-ExampleHidden',
        cacheReady: false,
      }
    case 'fetch':
      await writeFile(join(String(stage), 'answer.txt'), '42')
      return { files: ['answer.txt'] }
    case 'clean':
      return {}
    default:
      throw Error('unexpected')
  }
})
const count = (action: string) => call.mock.calls.filter(([i]) => i.action === action).length
async function create() {
  service = new ModalComputeService(
    join(base, 'state'),
    () => {},
    call,
    (path) => path === root && state.opened,
  )
  await service.start()
}
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'studio-test-modal-'))
  root = join(await realpath(base), 'project')
  await mkdir(root)
  await writeFile(join(root, 'hello.py'), 'print(42)')
  await writeFile(join(root, 'input.txt'), 'input')
  state = { owner: 'user', opened: true, done: false, fail: '' }
  call.mockClear()
  await create()
})
afterEach(async () => {
  try {
    await service.stop()
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
it('recovers a lost receipt once and retries only the download after a restart', async () => {
  state.fail = 'run'
  const res = await service.request(run, root)
  expect(res.ok).toBe(false)
  expect(JSON.stringify(res)).not.toContain('ExampleHidden')
  const id = res.snapshot.jobs[0].id
  expect(JSON.parse(await readFile(join(base, 'state/jobs.json'), 'utf8'))[0].job.id).toBe(id)
  await service.stop()
  state.fail = 'fetch'
  state.done = true
  await create()
  const status = await service.request(refresh, root)
  expect(status.snapshot.jobs[0]).toMatchObject({
    id,
    released: true,
    status: 'succeeded',
    fetched: false,
  })
  expect(JSON.stringify(status)).not.toContain('ExampleHidden')
  expect(count('clean')).toBe(0)
  expect((await service.request({ action: 'clean', profile: 'team', id }, root)).ok).toBe(false)
  state.fail = ''
  const result = await service.request({ action: 'fetch', profile: 'team', id }, root)
  expect(result.snapshot.jobs[0]).toMatchObject({
    id,
    files: ['answer.txt'],
    fetched: true,
    cleaned: true,
  })
  expect(await readFile(join(root, run.output, 'answer.txt'), 'utf8')).toBe('42')
  expect(count('run')).toBe(1)
  expect(count('clean')).toBe(1)
})
it('blocks an account change and keeps other projects and profiles separate', async () => {
  const { snapshot } = await service.request(run, root)
  const id = snapshot.jobs[0].id
  expect((await service.request({ action: 'snapshot' }, base)).snapshot.jobs).toHaveLength(0)
  expect(
    (await service.request({ ...refresh, profile: 'other' }, root)).snapshot.jobs,
  ).toHaveLength(0)
  state.owner = 'changed'
  expect((await service.request({ action: 'stop', profile: 'team', id }, root)).ok).toBe(false)
  expect(count('stop')).toBe(0)
  state.owner = 'user'
  await service.request(refresh, root)
  expect(
    (await service.request({ action: 'stop', profile: 'team', id }, root)).snapshot.jobs[0],
  ).toMatchObject({ status: 'stopped', released: true })
})
it('waits for the original project and never overwrites local files', async () => {
  const id = (await service.request(run, root)).snapshot.jobs[0].id
  state.done = true
  state.opened = false
  await service.tick()
  expect(count('fetch')).toBe(0)
  state.opened = true
  await writeFile(join(root, run.output), 'keep')
  expect((await service.request({ action: 'fetch', id, profile: 'team' }, root)).ok).toBe(false)
  expect(await readFile(join(root, run.output), 'utf8')).toBe('keep')
  expect(count('clean')).toBe(0)
})
it('rejects hidden files, links, credentials, oversized quotes and invalid inputs before submission', async () => {
  for (const script of ['../hello.py', 'foo/.env.py', '/hello.py', 'bad\\file.py']) {
    expect(modalRequest.safeParse({ ...run, script }).success).toBe(false)
  }
  expect(modalRequest.safeParse({ ...run, minutes: 61 }).success).toBe(false)
  await symlink(join(root, 'input.txt'), join(root, 'alias'))
  await writeFile(join(root, 'secret.pem'), 'fixture')
  for (const uploads of [['alias'], ['secret.pem']])
    expect((await service.request({ ...run, uploads }, root)).ok).toBe(false)
  expect((await service.request({ ...run, budgetUsd: 0.04 }, root)).ok).toBe(false)
  expect(count('run')).toBe(0)
})

it('does not poll or resubmit a definitive pre-allocation failure', async () => {
  call
    .mockImplementationOnce(async () => ({ profiles: ['team'] }))
    .mockImplementationOnce(async () => ({
      account: 'team',
      environment: 'main',
      owner: 'userteam',
    }))
    .mockRejectedValueOnce(new Unsubmitted('镜像构建失败'))
  const result = await service.request(run, root)
  expect(result.ok).toBe(false)
  expect(result.snapshot.jobs[0]).toMatchObject({ status: 'failed', released: true, cleaned: true })
  await service.tick()
  expect(count('status')).toBe(0)
})

it('reserves pending output across retries, nested paths and CLI profiles, even without a receipt', async () => {
  state.fail = 'run'
  await service.request(run, root)
  state.fail = ''
  for (const output of [run.output, run.output + '/nested', 'output']) {
    const retry = await service.request({ ...run, profile: 'other', output }, root)
    expect(retry.ok).toBe(false)
    expect(retry.snapshot.jobs).toEqual([])
  }
  expect(count('run')).toBe(1)
  expect(await readdir(join(root, 'output'))).toEqual([])
})

it('serializes conflicting submissions and reserves finished results until retrieval', async () => {
  const results = await Promise.all([service.request(run, root), service.request(run, root)])
  expect(results.filter((result) => result.ok)).toHaveLength(1)
  expect(results.find((result) => !result.ok)?.error).toContain('结果目录与已有任务重叠')
  expect(count('run')).toBe(1)
  state.done = true
  await service.request(refresh, root)
  expect((await service.request(run, root)).ok).toBe(false)
  expect(count('run')).toBe(1)
  await service.tick()
  expect(count('fetch')).toBe(1)
})

it('does not allow an earlier queued refresh to retarget a pending submission', async () => {
  await service.request(refresh, root)
  state.owner = 'new'
  const [, response] = await Promise.all([
    service.request(refresh, root),
    service.request(run, root),
  ])
  expect(response.ok).toBe(false)
  expect(count('run')).toBe(0)
})

it('isolates a broken status lookup, leaving other jobs controllable and retaining the original ID', async () => {
  const first = (await service.request(run, root)).snapshot.jobs[0].id
  const second = (await service.request({ ...run, output: 'out2' }, root)).snapshot.jobs[0].id
  const normal = call.getMockImplementation()!
  call.mockImplementation(async (input, signal) => {
    if (input.action === 'status' && input.id === second) throw Error('status unavailable')
    return normal(input, signal)
  })
  try {
    const result = await service.request(refresh, root)
    expect(result.snapshot.ready).toBe(true)
    expect(count('status')).toBe(2)
    expect(result.snapshot.jobs[0]).toMatchObject({
      id: second,
      status: 'unknown',
      released: false,
    })
    expect((await service.request({ action: 'stop', profile: 'team', id: first }, root)).ok).toBe(
      true,
    )
  } finally {
    call.mockImplementation(normal)
  }
})

it('does not silently select the first shared profile when there is no default', async () => {
  call.mockResolvedValueOnce({ profiles: ['team', 'other'] })
  const result = await service.request({ action: 'refresh' }, root)
  expect(result.snapshot.ready).toBe(false)
  expect(result.snapshot.profiles).toEqual(['team', 'other'])
  expect(count('probe')).toBe(0)
})

it('protects paths before creating output directories', async () => {
  await service.stop()
  service = new ModalComputeService(
    join(base, 'state'),
    () => {},
    call,
    () => true,
    async (path) => {
      if (path.startsWith(join(root, 'protected'))) throw Error('protected')
      return path
    },
  )
  expect((await service.request({ ...run, output: 'protected/sub/result' }, root)).ok).toBe(false)
  expect(await readdir(root)).not.toContain('protected')
  expect(count('run')).toBe(0)
})

it('does not expose logs, reuse or manage an original job from a replacement directory', async () => {
  const id = (await service.request(run, root)).snapshot.jobs[0].id
  await rename(root, root + '-previous')
  await mkdir(root)
  expect(
    (await service.request({ action: 'snapshot', profile: 'team' }, root)).snapshot.jobs,
  ).toEqual([])
  expect((await service.request(refresh, root)).snapshot.jobs).toEqual([])
  expect((await service.request({ action: 'stop', profile: 'team', id }, root)).ok).toBe(false)
  expect(count('stop')).toBe(0)
})
it('rejects a stale draft even after another client has refreshed a same-named CLI profile', async () => {
  const draft = (await service.request(refresh, root)).snapshot
  state.owner = 'different'
  const latest = (await service.request(refresh, root)).snapshot
  expect(latest.accountRevision).not.toEqual(draft.accountRevision)
  expect((await service.request({ ...run, accountRevision: draft.accountRevision }, root)).ok).toBe(
    false,
  )
  expect(count('run')).toBe(0)
})
it('redetects a delayed checkpoint on refresh without reopening a released GPU', async () => {
  const normal = call.getMockImplementation()!
  let committed = false
  call.mockImplementation(async (input, signal) => {
    if (input.action === 'status')
      return {
        sandboxId: 'sb-1',
        status: 'interrupted',
        released: true,
        logs: 'end',
        cacheReady: committed,
        reason: 'timeout',
      }
    return normal(input, signal)
  })
  try {
    await service.request({ ...run, keepCache: true }, root)
    const first = (await service.request(refresh, root)).snapshot.jobs[0]
    expect(first.cacheReady).toBe(false)
    committed = true
    const latest = (await service.request(refresh, root)).snapshot.jobs[0]
    expect(latest).toMatchObject({
      cacheReady: true,
      endedAt: first.endedAt,
      released: true,
      status: 'interrupted',
    })
    expect(count('run')).toBe(1)
  } finally {
    call.mockImplementation(normal)
  }
})

it('warns about unverified storage but does not poll for a GPU which was never requested', async () => {
  call
    .mockResolvedValueOnce({ profiles: ['team'] })
    .mockResolvedValueOnce({ account: 'team', environment: 'main', owner: 'userteam' })
    .mockRejectedValueOnce(new Unsubmitted('存储请求超时', true))
  const result = await service.request({ ...run, keepCache: true }, root)
  const job = result.snapshot.jobs[0]
  expect(job).toMatchObject({ unsubmitted: true, cleaned: false, released: true, status: 'failed' })
  expect(job.error).toContain('cclink-' + job.id)
  await service.tick()
  await service.request(refresh, root)
  expect((await service.request({ action: 'clean', profile: 'team', id: job.id }, root)).ok).toBe(
    false,
  )
  expect(count('clean')).toBe(0)
  expect(count('status')).toBe(0)
})
