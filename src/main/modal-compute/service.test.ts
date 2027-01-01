import {
  mkdtemp,
  copyFile,
  chmod,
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

it('aggregates host jobs by verified owner and allows closed-project stop and cleanup only on the host', async () => {
  const other = join(await realpath(base), 'other')
  await mkdir(other)
  await writeFile(join(other, 'hello.py'), 'print(1)')
  await writeFile(join(other, 'input.txt'), 'test')
  await service.stop()
  let opened = true
  service = new ModalComputeService(
    join(base, 'state'),
    () => {},
    call,
    () => opened,
  )
  await service.start()
  const first = (await service.request(run, root)).snapshot.jobs[0]
  const second = (await service.request({ ...run, workspaceId: other })).snapshot.jobs[0]
  expect(first.workspaceId).toBeUndefined()
  expect(
    (await service.request({ action: 'snapshot' }, root)).snapshot.jobs.map((j) => j.id),
  ).toEqual([first.id])
  expect((await service.request({ action: 'stop', profile: 'team', id: second.id }, root)).ok).toBe(
    false,
  )
  opened = false
  const all = (await service.request({ action: 'refresh' })).snapshot
  expect(all.jobs.map((j) => j.workspaceId)).toEqual([other, root])
  const denied = await service.request(refresh, root)
  expect(denied).toMatchObject({ ok: false, snapshot: { jobs: [] } })
  expect((await service.request({ ...run, workspaceId: root, output: 'different' })).ok).toBe(false)
  const target = { profile: 'team', id: second.id, accountRevision: all.accountRevision }
  expect((await service.request({ action: 'stop', ...target })).ok).toBe(true)
  expect((await service.request({ action: 'clean', ...target })).ok).toBe(true)
  expect(count('clean')).toBe(1)
  expect(count('stop')).toBe(1)
  state.done = true
  await service.tick()
  const pending = { profile: 'team', id: first.id }
  expect(await service.request({ action: 'fetch', ...pending })).toMatchObject({
    ok: false,
    error: expect.stringContaining('不会重跑 GPU'),
  })
  expect((await service.request({ action: 'clean', ...pending })).ok).toBe(false)
  expect(count('fetch')).toBe(0)
  opened = true
  await rename(root, root + '-old')
  await mkdir(root)
  await writeFile(join(root, 'hello.py'), 'print(1)')
  await writeFile(join(root, 'input.txt'), 'test')
  expect((await service.request({ action: 'fetch', ...pending })).ok).toBe(false)
  expect((await service.request({ ...run, workspaceId: root, sourceId: first.id })).ok).toBe(false)
  expect(count('fetch')).toBe(0)
  expect(count('run')).toBe(2)
  state.owner = 'new'
  expect((await service.request(refresh)).snapshot.jobs).toEqual([])
})

it('persists verified defaults and guardrails atomically, rechecks stale quotes and never follows a viewed profile', async () => {
  const before = (await service.request({ action: 'refresh' })).snapshot
  expect(before.profile).toBe('team')
  const guardrail = { maxMinutes: 4, defaultBudgetUsd: 0.05, spendLimitConfirmed: true }
  const [a, b] = await Promise.all([
    service.request({ action: 'setDefault', profile: 'other' }),
    service.request({
      action: 'setGuardrail',
      profile: 'team',
      accountRevision: before.accountRevision,
      guardrail,
    }),
  ])
  expect(a.ok && b.ok).toBe(true)
  const config = { defaultProfile: 'other', guardrail }
  expect(JSON.parse(await readFile(join(base, 'state/config.json'), 'utf8'))).toMatchObject(config)
  expect((await service.request(refresh)).snapshot.profile).toBe('team')
  expect(await service.resolveProfile()).toBe('other')
  await service.stop()
  await create()
  expect((await service.request({ action: 'refresh' }, root)).snapshot).toMatchObject({
    config: { ...config, guardrail: { ...guardrail, spendLimitConfirmed: false } },
    profile: 'other',
  })
  for (const input of [
    run,
    { ...run, expectedGuardrail: before.config.guardrail },
    { ...run, gpu: 'A100-80GB' as const, minutes: 4 },
    { ...run, minutes: 4, budgetUsd: 1 },
  ])
    expect((await service.request(input, root)).ok).toBe(false)
  expect(count('run')).toBe(0)
  expect((await service.request({ ...run, minutes: 4 }, root)).ok).toBe(true)
  state.fail = 'probe'
  expect((await service.request({ action: 'setDefault', profile: 'team' })).ok).toBe(false)
  expect(await service.resolveProfile()).toBe('other')
  expect(
    modalRequest.safeParse({
      action: 'setGuardrail',
      profile: 'team',
      guardrail: { ...guardrail, maxMinutes: 61 },
    }).success,
  ).toBe(false)
})

it('validates the CLI path before saving and passes the selected entry to every bridge operation', async () => {
  const path = join(root, 'modal')
  const interpreter = join(root, 'python')
  for (const cliPath of ['modal', '/bin/sh', root, path, root + '/../project/modal', path + '\n']) {
    expect((await service.request({ action: 'setCli', cliPath })).ok).toBe(false)
  }
  await writeFile(path, '#!/bin/sh\nexit 0', { mode: 0o755 })
  expect((await service.request({ action: 'setCli', cliPath: path })).ok).toBe(false)
  expect(count('profiles')).toBe(0)
  await writeFile(path, '#!' + interpreter + '\nfrom modal.__main__ import main\n')
  await symlink('/bin/sh', interpreter)
  expect((await service.request({ action: 'setCli', cliPath: path })).ok).toBe(false)
  await rm(interpreter)
  await writeFile(interpreter, '#!/bin/sh\nexit 0', { mode: 0o755 })
  expect((await service.request({ action: 'setCli', cliPath: path })).ok).toBe(false)
  await rm(interpreter)
  await copyFile('/bin/sh', interpreter)
  expect((await service.request({ action: 'setCli', cliPath: path })).ok).toBe(false)
  await rm(interpreter)
  await symlink('/usr/bin/python3', interpreter)
  await chmod(path, 0o777)
  expect((await service.request({ action: 'setCli', cliPath: path })).ok).toBe(false)
  await chmod(path, 0o755)
  const bin = join(root, 'bin')
  await mkdir(bin)
  const link = join(bin, 'modal')
  await symlink(path, link)
  const selected = await service.request({ action: 'setCli', cliPath: link })
  expect(selected.snapshot.config.cliPath).toBe(path)
  await rm(link)
  await symlink('/bin/sh', link)
  expect((await service.request({ action: 'setCli', cliPath: link })).ok).toBe(false)
  expect((await service.request(refresh)).snapshot.config.cliPath).toBe(path)
  expect((await service.request({ action: 'setCli', cliPath: path })).ok).toBe(true)
  const submitted = await service.request(run, root)
  expect(submitted.snapshot.config.cliPath).toBeUndefined()
  expect(submitted.ok).toBe(true)
  expect(call.mock.calls.every((args) => args[2] === path)).toBe(true)
  expect(
    (await service.request({ action: 'setCli', cliPath: '/bin/sh' })).snapshot.config.cliPath,
  ).toBe(path)
  expect((await service.request({ action: 'setCli' })).snapshot.config.cliPath).toBeUndefined()
})

it('checks the original workspace origin on host fetch and rerun but not on a remote stop', async () => {
  await service.stop()
  let replaced = false
  service = new ModalComputeService(
    join(base, 'state'),
    () => {},
    call,
    () => true,
    undefined,
    async () => {
      if (replaced) throw Error('原项目来源已变化')
    },
  )
  await service.start()
  const a = (await service.request({ ...run, workspaceId: root })).snapshot.jobs[0]
  const b = (await service.request({ ...run, workspaceId: root, output: 'next' })).snapshot.jobs[0]
  replaced = true
  expect((await service.request({ action: 'stop', profile: 'team', id: a.id })).ok).toBe(true)
  state.done = true
  await service.request(refresh)
  expect(await service.request({ action: 'fetch', profile: 'team', id: b.id })).toMatchObject({
    ok: false,
    error: '原项目来源已变化',
  })
  expect(
    await service.request({ ...run, workspaceId: root, sourceId: a.id, output: 'third' }),
  ).toMatchObject({ ok: false, error: '原项目来源已变化' })
  expect(count('run')).toBe(2)
  expect(count('fetch')).toBe(0)
})

it('keeps recovery and stop available after malformed configuration without silently charging with fallback limits', async () => {
  const { id } = (await service.request(run, root)).snapshot.jobs[0]
  await service.stop()
  await writeFile(join(base, 'state/config.json'), '{ "cliPath":"as-private"')
  await create()
  const { snapshot } = await service.request(refresh)
  expect(snapshot.configWarning).toContain('护栏')
  expect(JSON.stringify(snapshot)).not.toContain('as-private')
  expect((await service.request({ action: 'stop', profile: 'team', id })).ok).toBe(true)
  expect((await service.request(run, root)).ok).toBe(false)
  expect(count('run')).toBe(1)
  const updated = await service.request({
    action: 'setGuardrail',
    profile: 'team',
    guardrail: snapshot.config.guardrail,
    accountRevision: snapshot.accountRevision,
  })
  expect(updated.ok).toBe(true)
  expect(updated.snapshot.configWarning).toBeUndefined()
  expect((await service.request(run, root)).ok).toBe(true)
})

it('reserves the same physical destination across nested projects and accepts distinct paths', async () => {
  await service.stop()
  service = new ModalComputeService(join(base, 'state'), () => {}, call)
  await service.start()
  const child = join(root, 'child')
  await mkdir(child)
  await writeFile(join(child, 'hello.py'), 'print(1)')
  await writeFile(join(child, 'input.txt'), 'test')
  expect((await service.request({ ...run, output: 'child/output/result' }, root)).ok).toBe(true)
  expect((await service.request({ ...run, output: 'output/result/nested' }, child)).ok).toBe(false)
  expect((await service.request({ ...run, output: 'output/result2' }, child)).ok).toBe(true)
})

it('refuses to publish a staged download if the project closes in the last file guard', async () => {
  await service.stop()
  service = new ModalComputeService(
    join(base, 'state'),
    () => {},
    call,
    () => state.opened,
    async (path) => {
      if (count('fetch') > 0) state.opened = false
      return path
    },
  )
  await service.start()
  const { id } = (await service.request(run, root)).snapshot.jobs[0]
  state.done = true
  await service.request(refresh)
  expect((await service.request({ action: 'fetch', profile: 'team', id })).ok).toBe(false)
  expect(await readdir(join(root, 'output'))).toEqual([])
  expect(count('clean')).toBe(0)
})

it('does not treat a different account as having checked the platform limit', async () => {
  const original = (await service.request(refresh)).snapshot
  const guardrail = { ...original.config.guardrail, spendLimitConfirmed: true }
  await service.request({
    action: 'setGuardrail',
    profile: 'team',
    guardrail,
    accountRevision: original.accountRevision,
  })
  expect((await service.request(refresh)).snapshot.config.guardrail.spendLimitConfirmed).toBe(true)
  state.owner = 'different'
  expect((await service.request(refresh)).snapshot.config.guardrail.spendLimitConfirmed).toBe(false)
})

it('checks the approval directory and implicit profile again inside the execution queue', async () => {
  const { snapshot, directory } = await service.prepareMutation('team', root)
  const input = { ...run, accountRevision: snapshot.accountRevision }
  const binding = { directory, implicit: true }
  call.mockResolvedValueOnce({ profiles: ['team', 'other'], profile: 'other' })
  expect(await service.request(input, root, undefined, binding)).toMatchObject({
    ok: false,
    error: expect.stringContaining('默认计费工作区'),
  })
  await rename(root, root + '-old')
  await mkdir(root)
  await writeFile(join(root, 'hello.py'), 'print(1)')
  await writeFile(join(root, 'input.txt'), 'test')
  expect(await service.request(input, root, undefined, binding)).toMatchObject({
    ok: false,
    error: expect.stringContaining('原项目目录已变化'),
  })
  expect(count('run')).toBe(0)
})

it('does not report secrets from CLI diagnostics or silently choose a profile', async () => {
  call.mockRejectedValueOnce(
    Error('Authorization: example-secret\nCookie: private-value\nhttps://alice:example@host'),
  )
  await expect(service.resolveProfile()).rejects.not.toThrow(/example-secret|private-value|alice/)
  call.mockResolvedValueOnce({ profiles: ['a', 'b'] })
  await expect(service.resolveProfile()).rejects.toThrow('指定默认计费工作区')
  expect(count('probe')).toBe(0)
})
