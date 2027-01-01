import {
  mkdtemp,
  mkdir,
  realpath,
  readFile,
  readdir,
  writeFile,
  symlink,
  rm,
  rename,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { fixture, run } from './fixture'
import type { KaggleComputeService } from './service'
import { CliMissing, redact } from './bridge'
import type { KaggleRun } from '../../shared/kaggle-compute'
let f: ReturnType<typeof fixture>, root: string, base: string, s: KaggleComputeService
const refresh = () => s.request({ action: 'refresh' })
const create = (extra: Partial<KaggleRun> = {}) =>
  s.request({
    action: 'create',
    accountKey: s.snapshot().accountKey!,
    workspaceId: root,
    ...run,
    ...extra,
  })
const job = (i = 0) => s.snapshot().jobs[i]
const manage = (action: 'pull' | 'cleanup', i = 0) =>
  s.request({
    action,
    accountKey: s.snapshot().accountKey!,
    id: job(i).id,
    jobRevision: job(i).jobRevision,
  })
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'kg-test-')))
  root = join(base, 'project')
  await mkdir(root)
  await writeFile(join(root, 'train.py'), 'pass')
  await writeFile(join(root, 'data'), 'abc')
  f = fixture(root, base)
  s = f.service()
  await s.start()
  await refresh()
})
afterEach(async () => {
  await s.stop()
  await rm(base, { recursive: true, force: true })
})
it.each(['failed', 'waiting', 'ready'])('push only after dataset ready %s', async (dataset) => {
  f.state.dataset = dataset
  const result = await create({ uploads: ['data'], dataset: 'user/external' })
  expect(f.count('push')).toBe(dataset === 'ready' ? 1 : 0)
  expect(result.ok).toBe(dataset === 'ready')
  if (dataset === 'waiting') expect(job().phase).toBe('DATASET_UNKNOWN')
})
it('does not resubmit on lost response or restart', async () => {
  f.state.fail = 'push'
  expect(await create()).toMatchObject({ ok: false, code: 'SUBMIT_UNKNOWN' })
  await s.stop()
  s = f.service()
  f.state.fail = 'status'
  await s.start()
  await refresh()
  expect(job().phase).toBe('SUBMIT_UNKNOWN')
  expect((await create({ output: 'results/sub' })).ok).toBe(false)
  f.state.fail = ''
  await refresh()
  expect(job().status).toBe('RUNNING')
  expect(f.count('push')).toBe(1)
  expect(await readFile(join(base, 'jobs.json'), 'utf8')).not.toContain('KGAT_')
})
it.each(['COMPLETE', 'ERROR', 'CANCEL_ACKNOWLEDGED'])(
  'uses only verified final status %s',
  async (end) => {
    await create()
    for (const status of ['QUEUED', 'RUNNING', 'CANCEL_REQUESTED']) {
      f.state.status = status
      await refresh()
      expect(job().status).toBe(status)
      expect(job().lock).toBeTruthy()
    }
    await s.request({ action: 'open-url', page: 'job', id: job().id })
    expect(f.openUrl).toHaveBeenCalledWith('https://www.kaggle.com/code/alice/' + job().id)
    f.state.status = 'NEW_SCRIPT'
    await refresh()
    expect(job().status).toBe('CANCEL_REQUESTED')
    expect(f.bridge.mock.calls.some(([op]) => op.includes('cancel'))).toBe(false)
    f.state.status = end
    await refresh()
    expect(job()).toMatchObject({ phase: 'TERMINAL', status: end })
    expect(await s.request({ action: 'logs', mode: 'read', id: job().id })).toMatchObject({
      log: { text: 'ok [已隐藏]' },
    })
  },
)
it('checks reference until terminal and resumes partial cleanup without touching external data', async () => {
  await create({ uploads: ['data'], dataset: 'other/external' })
  f.state.status = 'COMPLETE'
  await refresh()
  expect((await manage('cleanup')).ok).toBe(false)
  expect((await manage('pull')).ok).toBe(true)
  const parent = job().id
  await create({ resumeFrom: parent, output: 'next' })
  expect(job(1).lock).toContain('引用')
  expect((await manage('cleanup', 1)).ok).toBe(false)
  await refresh()
  f.state.fail = 'deleteDataset'
  expect((await manage('cleanup', 1)).ok).toBe(false)
  expect(job(1).cleanup).toBe('partial')
  f.state.fail = ''
  expect((await manage('cleanup', 1)).ok).toBe(true)
  expect(f.count('deleteKernel')).toBe(1)
  expect(f.count('deleteDataset')).toBe(2)
  expect(
    f.bridge.mock.calls
      .filter(([op]) => op === 'deleteDataset')
      .every(([, q]) => q.id === parent && !('dataset' in q)),
  ).toBe(true)
  expect(await readFile(join(root, 'results/out'), 'utf8')).toBe('42')
})
it('isolates account, project and replacement directory', async () => {
  await create()
  f.state.owner = 'bob'
  expect((await refresh()).snapshot.jobs).toHaveLength(0)
  f.state.owner = 'alice'
  f.state.status = 'COMPLETE'
  f.state.open = false
  await refresh()
  expect(job().open).toBe(false)
  expect(s.snapshot(base).jobs).toHaveLength(0)
  expect((await manage('pull')).ok).toBe(false)
  f.state.open = true
  await rename(root, root + '-old')
  await mkdir(root)
  expect((await manage('pull')).ok).toBe(false)
})
it('rejects upload symlinks, traversal, out of project and existing output', async () => {
  await symlink(join(root, 'train.py'), join(root, 'sym.py'))
  for (const script of ['sym.py', '../train.py', '/tmp/train.py'])
    expect((await create({ script })).ok).toBe(false)
  await mkdir(join(root, 'results'))
  expect((await create()).ok).toBe(false)
  expect(f.count('push')).toBe(0)
})
it('removes interrupted downloads, rejects links and existing empty directories', async () => {
  await create()
  f.state.status = 'COMPLETE'
  await refresh()
  f.state.fail = 'interrupted'
  expect((await manage('pull')).ok).toBe(false)
  f.state.fail = ''
  f.state.unsafe = true
  expect((await manage('pull')).ok).toBe(false)
  expect((await readdir(root)).sort()).toEqual(['data', 'train.py'])
  await mkdir(join(root, 'results'))
  expect((await manage('pull')).ok).toBe(false)
  expect(f.count('publish')).toBe(0)
})
it('preserves corrupt state and handles missing CLI', async () => {
  f.bridge.mockRejectedValueOnce(new CliMissing('missing'))
  expect((await refresh()).snapshot.health).toBe('missing')
  await s.stop()
  await writeFile(join(base, 'jobs.json'), 'bad')
  s = f.service()
  await s.start()
  expect(s.snapshot().health).toBe('failed')
  expect((await create()).ok).toBe(false)
  expect(await readFile(join(base, 'jobs.json'), 'utf8')).toBe('bad')
})
it('redacts headers, tokens, hex and private keys', () => {
  for (const text of [
    'Authorization: abc',
    'KGAT_foo',
    'KGRT_bar',
    'f'.repeat(32),
    '-----BEGIN PRIVATE KEY-----\n123',
  ])
    expect(redact(text)).toBe('[已隐藏]')
})

it('verifies external removal only after a terminal receipt', async () => {
  await create()
  f.state.missing = true
  await refresh()
  expect(job().kernelDeleted).toBe(false)
  f.state.missing = false
  f.state.status = 'COMPLETE'
  await refresh()
  expect(job().lock).toContain('取回')
  f.state.missing = true
  await refresh()
  await vi.waitFor(() => expect(job().cleanup).toBe('cleaned'))
  expect(f.count('deleteKernel')).toBe(0)
})
it('backs off on errors and closes a live log stream on account switch', async () => {
  await create()
  await refresh()
  const id = job().id
  await s.request({ action: 'logs', mode: 'follow', id })
  const stream = f.bridge.mock.calls.find(([op]) => op === 'logs')!
  expect(stream[2].aborted).toBe(false)
  f.state.fail = 'status'
  await refresh()
  expect(s['interval']).toBe(30000)
  f.state.owner = 'other'
  await refresh()
  expect(stream[2].aborted).toBe(true)
  expect((await s.request({ action: 'logs', id, mode: 'read' })).ok).toBe(false)
})
it('keeps terminal logs even when the output listing fails', async () => {
  await create()
  f.state.status = 'COMPLETE'
  f.state.fail = 'output'
  await refresh()
  expect(job().lock).toContain('取回')
  expect(await s.request({ action: 'logs', mode: 'read', id: job().id })).toMatchObject({
    log: { text: 'ok [已隐藏]' },
  })
})
it('invalidates writes from a previous account even with the same mask', async () => {
  const accountKey = s.snapshot().accountKey!
  f.state.owner = 'andrew'
  await refresh()
  expect(s.snapshot().maskedUser).toBe('a***')
  expect.soft(s.snapshot().accountKey).not.toBe(accountKey)
  expect((await s.request({ ...run, action: 'create', workspaceId: root, accountKey })).ok).toBe(
    false,
  )
  expect(f.count('push')).toBe(0)
})
it.each(['push', 'createDataset'])(
  'releases output after a confirmed %s preflight rejection',
  async (op) => {
    const impl = f.bridge.getMockImplementation()!
    f.bridge.mockImplementation(async (...args) => {
      if (args[0] === op) throw Object.assign(Error('preflight'), { unsubmitted: true })
      return impl(...args)
    })
    await create({ uploads: ['data'] })
    expect(job().phase).toBe('LOCAL_FAILED')
    if (op === 'push') expect(job().lock).toBeUndefined()
    f.bridge.mockImplementation(impl)
    expect((await create()).ok).toBe(true)
  },
)
it('rereads snapshots after stopping a live stream', async () => {
  await create()
  await refresh()
  const id = job().id
  await s.request({ action: 'logs', mode: 'follow', id })
  await vi.waitFor(() => expect(s['logs'].has(id)).toBe(true))
  await s.request({ action: 'logs', mode: 'stop', id })
  f.bridge.mockResolvedValueOnce({ text: 'fresh', untrusted: true, truncated: false })
  expect(await s.request({ action: 'logs', mode: 'snapshot', id })).toMatchObject({
    log: { text: 'fresh' },
  })
  expect(f.count('logs')).toBe(2)
})
it('reconciles web deletions independently without another delete request', async () => {
  await create({ uploads: ['data'] })
  f.state.status = 'COMPLETE'
  await refresh()
  f.state.missing = true
  await refresh()
  await vi.waitFor(() => expect(job().kernelDeleted).toBe(true))
  expect(job().cleanup).toBe('partial')
  f.state.dataset = 'deleted'
  await refresh()
  await vi.waitFor(() => expect(job()).toMatchObject({ datasetDeleted: true, cleanup: 'cleaned' }))
  expect(f.count('deleteDataset')).toBe(0)
})
it('returns active work without waiting for a slow historical lookup', async () => {
  await create()
  f.state.status = 'ERROR'
  await refresh()
  const old = job().id
  await create({ output: 'new' })
  f.state.status = 'RUNNING'
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'status' && args[1].id === old) await gate
    return impl(...args)
  })
  let returned = false
  const req = refresh().then(() => {
    returned = true
  })
  try {
    await vi.waitFor(() => expect(returned).toBe(true), { timeout: 500 })
    expect(job().status).toBe('RUNNING')
  } finally {
    release()
    await req
  }
})
it('rejects an account switch after Dataset creation and before push', async () => {
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'datasetStatus') f.state.owner = 'andrew'
    return impl(...args)
  })
  const result = await create({ uploads: ['data'] })
  expect(result.ok).toBe(false)
  expect(f.count('push')).toBe(0)
  expect(s.snapshot().jobs).toEqual([])
  f.state.owner = 'alice'
  await refresh()
  expect(job()).toMatchObject({ phase: 'LOCAL_FAILED', lock: undefined })
})
it('never substitutes a live fragment for a failed terminal log', async () => {
  await create()
  await refresh()
  const id = job().id
  await s.request({ action: 'logs', mode: 'follow', id })
  await vi.waitFor(async () =>
    expect(await s.request({ action: 'logs', id, mode: 'read' })).toHaveProperty('log.text'),
  )
  f.state.fail = 'logs'
  f.state.status = 'ERROR'
  await refresh()
  expect(await s.request({ action: 'logs', id, mode: 'snapshot' })).toMatchObject({ ok: false })
  f.state.fail = ''
  expect(await s.request({ action: 'logs', id, mode: 'snapshot' })).toHaveProperty('log.text')
})
it('releases the parent reference on confirmed refusal', async () => {
  await create()
  f.state.status = 'COMPLETE'
  await refresh()
  await manage('pull')
  const parent = job().id
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'push') throw Object.assign(Error('parent changed'), { unsubmitted: true })
    return impl(...args)
  })
  await create({ resumeFrom: parent, output: 'next' })
  expect(job().phase).toBe('LOCAL_FAILED')
  expect(job(1).lock).toBeUndefined()
})
it('keeps the kernel available for pull after a dataset-only deletion', async () => {
  await create({ uploads: ['data'] })
  f.state.status = 'COMPLETE'
  await refresh()
  f.state.dataset = 'deleted'
  await refresh()
  await vi.waitFor(() => expect(job().datasetDeleted).toBe(true))
  expect((await manage('pull')).ok).toBe(true)
  expect((await manage('cleanup')).ok).toBe(true)
  expect(f.count('deleteDataset')).toBe(0)
})
const journalPath = () => join(base, 'jobs.json')
const journal = async () => JSON.parse(await readFile(journalPath(), 'utf8'))
async function restart() {
  await s.stop()
  s = f.service()
  await s.start()
  await refresh()
}
function gate() {
  let release!: () => void
  const wait = new Promise<void>((r) => {
    release = r
  })
  return { wait, release }
}
it.each(['push', 'createDataset'])('checks closure at final %s handshake', async (op) => {
  const impl = f.bridge.getMockImplementation()!
  const sent = vi.fn()
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === op) {
      f.state.open = false
      args[4]!()
      sent()
    }
    return impl(...args)
  })
  await create(op === 'push' ? {} : { uploads: ['data'] })
  expect(sent).not.toHaveBeenCalled()
  expect(job().phase).toBe('LOCAL_FAILED')
})
it('probes afresh and discards a quota reply from the old account', async () => {
  await create()
  const pending = gate(),
    entered = gate(),
    impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'quota' && args[1].owner === 'alice') {
      entered.release()
      await pending.wait
      throw Error('old quota')
    }
    return impl(...args)
  })
  const old = s['refresh'](false)
  await entered.wait
  f.state.owner = 'bob'
  const fresh = refresh()
  try {
    await vi.waitFor(() => expect(s.snapshot().maskedUser).toBe('b***'), { timeout: 400 })
  } finally {
    pending.release()
    await Promise.all([old, fresh])
  }
  expect(s.snapshot()).toMatchObject({ health: 'ready', jobs: [] })
  expect(s.snapshot().diagnostic).toBeUndefined()
})
it('withdraws the projection when the bridge reports account mismatch', async () => {
  await create()
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'status') throw Error('账号已变化，请重新检测')
    return impl(...args)
  })
  await refresh()
  expect(s.snapshot().accountKey).toBeUndefined()
  expect(s.snapshot().jobs).toEqual([])
})
it('keeps storage failure ahead of a delayed probe', async () => {
  const accountKey = s.snapshot().accountKey!
  const pending = gate(),
    entered = gate()
  f.bridge.mockImplementationOnce(async () => {
    entered.release()
    await pending.wait
    return { owner: 'alice', version: '2', sdk: '1' }
  })
  const old = refresh()
  await entered.wait
  await mkdir(journalPath())
  await s.request({ ...run, workspaceId: root, action: 'create', accountKey })
  pending.release()
  await old
  expect(s.snapshot()).toMatchObject({
    health: 'failed',
    diagnostic: expect.stringContaining('保存失败'),
  })
})
it('cannot unfreeze a damaged journal by refreshing', async () => {
  await s.stop()
  await writeFile(journalPath(), 'broken')
  await restart()
  expect(s.snapshot().health).toBe('failed')
  expect((await create()).ok).toBe(false)
  expect(await readFile(journalPath(), 'utf8')).toBe('broken')
})
it('recovers a PUSHING journal without replay', async () => {
  await create()
  const j = await journal()
  j.rows[0].job.phase = 'PUSHING'
  delete j.rows[0].kernelId
  await writeFile(journalPath(), JSON.stringify(j))
  f.state.fail = 'status'
  await restart()
  expect(job().phase).toBe('SUBMIT_UNKNOWN')
  expect((await create()).ok).toBe(false)
  expect(f.count('push')).toBe(1)
})
it('does not reserve parent and output for an unknown dataset', async () => {
  await create()
  f.state.status = 'COMPLETE'
  await refresh()
  await manage('pull')
  f.state.fail = 'datasetStatus'
  await create({ uploads: ['data'], resumeFrom: job().id, output: 'child' })
  await restart()
  expect(job().phase).toBe('DATASET_UNKNOWN')
  expect(job(1).lock).toBeUndefined()
  expect((await create({ output: 'child' })).ok).toBe(true)
})
it('permits explicit cleanup after failed dataset ownership is verified', async () => {
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) =>
    args[0] === 'datasetStatus' ? { state: 'failed', datasetId: 15 } : impl(...args),
  )
  await create({ uploads: ['data'] })
  expect(f.count('push')).toBe(0)
  expect((await manage('cleanup')).ok).toBe(true)
  expect(f.count('deleteDataset')).toBe(1)
})
it('respects quota retry after', async () => {
  await create()
  f.state.fail = 'quota'
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'quota') throw Error('429 110')
    return impl(...args)
  })
  await refresh()
  expect(Number(Reflect.get(s['timer']!, '_idleTimeout'))).toBeGreaterThanOrEqual(109000)
})
it('retries a throttled dataset read with original authorization', async () => {
  const wait = vi.fn(async () => {})
  s['options'].wait = wait
  let first = true
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (first && args[0] === 'datasetStatus') {
      first = false
      throw Error('429 110')
    }
    return impl(...args)
  })
  expect((await create({ uploads: ['data'] })).ok).toBe(true)
  expect(wait).toHaveBeenCalledWith(110000, expect.anything())
  expect(f.count('push')).toBe(1)
})
it.each(['tree', 'manifest'])('checks download %s even for identical counts', async (field) => {
  await create()
  f.state.status = 'COMPLETE'
  await refresh()
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    const result = await impl(...args)
    return args[0] === 'output' && args[1].stage
      ? { ...(result as object), [field]: 'e'.repeat(64) }
      : result
  })
  expect((await manage('pull')).ok).toBe(false)
  expect(f.count('publish')).toBe(0)
})
it('discards stale history after foreground cleanup', async () => {
  await create()
  f.state.status = 'ERROR'
  await refresh()
  const pending = gate(),
    entered = gate(),
    impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'status') {
      entered.release()
      await pending.wait
      return { missing: true }
    }
    return impl(...args)
  })
  await refresh()
  await entered.wait
  try {
    expect((await manage('cleanup')).ok).toBe(true)
  } finally {
    pending.release()
    await s['historyTask']
  }
  expect(job().error).toBeUndefined()
  expect(job().cleanup).toBe('cleaned')
})
it('keeps publishing on lost rename receipt and retries verification after restart', async () => {
  await create()
  f.state.status = 'COMPLETE'
  await refresh()
  const impl = f.bridge.getMockImplementation()!
  let timeout = true
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'publish') {
      if (args[1].stage) await impl(...args)
      if (timeout) throw Error('timeout')
      return true
    }
    return impl(...args)
  })
  await manage('pull')
  expect(job().pull).toBe('publishing')
  await restart()
  expect(job().pull).toBe('publishing')
  timeout = false
  await refresh()
  expect(job().pull).toBe('fetched')
  expect(await readFile(join(root, 'results/out'), 'utf8')).toBe('42')
  expect(f.count('output')).toBe(2)
})
it('persists stage ownership before downloading and reclaims only that directory', async () => {
  await create()
  f.state.status = 'COMPLETE'
  await refresh()
  const impl = f.bridge.getMockImplementation()!
  const other = await mkdtemp(join(root, '.studio-kaggle-'))
  let saved = '',
    stage = ''
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'output' && args[1].stage) {
      stage = String(args[1].stage)
      saved = await readFile(journalPath(), 'utf8')
      await rename(stage, stage + '-saved')
      throw Error('crash')
    }
    return impl(...args)
  })
  await manage('pull')
  await rename(stage + '-saved', stage)
  await writeFile(journalPath(), saved)
  await restart()
  expect(await readdir(root)).toContain(other.split('/').at(-1))
  expect(await readdir(root)).not.toContain(stage.split('/').at(-1))
})
it('rechecks the renamed directory on the original account after switching back', async () => {
  await create()
  f.state.status = 'COMPLETE'
  await refresh()
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'publish') {
      if (!args[1].stage) return true
      await impl(...args)
      f.state.owner = 'bob'
      await refresh()
      return true
    }
    return impl(...args)
  })
  expect((await manage('pull')).ok).toBe(false)
  expect(s.snapshot().jobs).toEqual([])
  expect((await journal()).rows[0].job.pull).toBe('publishing')
  f.state.owner = 'alice'
  await restart()
  expect(job().pull).toBe('fetched')
  expect(f.bridge.mock.calls.filter(([op, p]) => op === 'publish' && p.stage)).toHaveLength(1)
})
it('does not reclaim a replacement at the registered stage path', async () => {
  await create()
  f.state.status = 'COMPLETE'
  await refresh()
  const impl = f.bridge.getMockImplementation()!
  let saved = '',
    stage = ''
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'output' && args[1].stage) {
      stage = String(args[1].stage)
      saved = await readFile(journalPath(), 'utf8')
      await rename(stage, stage + '-saved')
      await mkdir(stage)
      await writeFile(join(stage, 'keep'), 'mine')
      throw Error('crash')
    }
    return impl(...args)
  })
  await manage('pull')
  await writeFile(journalPath(), saved)
  await restart()
  expect(await readFile(join(stage, 'keep'), 'utf8')).toBe('mine')
})
it('drops late history even after switching back to the same account', async () => {
  await create()
  f.state.status = 'ERROR'
  await refresh()
  const pending = gate(),
    entered = gate(),
    impl = f.bridge.getMockImplementation()!
  let delayed = true
  f.bridge.mockImplementation(async (...args) => {
    if (delayed && args[0] === 'status') {
      entered.release()
      await pending.wait
      return { missing: true }
    }
    return impl(...args)
  })
  await refresh()
  await entered.wait
  const old = s['historyTask']
  try {
    delayed = false
    f.state.owner = 'bob'
    await refresh()
    f.state.owner = 'alice'
    await refresh()
  } finally {
    pending.release()
    await old
  }
  expect(job().kernelDeleted).toBe(false)
  expect(job().error).toBeUndefined()
})
it('guards the final rename handshake after download', async () => {
  await create()
  f.state.status = 'COMPLETE'
  await refresh()
  const impl = f.bridge.getMockImplementation()!
  const renamed = vi.fn()
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'publish' && args[1].stage) {
      f.state.open = false
      args[4]?.()
      renamed()
    }
    return impl(...args)
  })
  expect((await manage('pull')).ok).toBe(false)
  expect(renamed).not.toHaveBeenCalled()
})
it('denies the last handshake if the job revision changes', async () => {
  const impl = f.bridge.getMockImplementation()!
  const sent = vi.fn()
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'push') {
      s['rows'][0].job.jobRevision++
      args[4]!()
      sent()
    }
    return impl(...args)
  })
  expect((await create()).ok).toBe(false)
  expect(sent).not.toHaveBeenCalled()
})
it('never adopts a matching pre-existing dataset after preflight denial', async () => {
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'createDataset') throw Object.assign(Error('collision'), { unsubmitted: true })
    return impl(...args)
  })
  await create({ uploads: ['data'] })
  await restart()
  await s['historyTask']
  expect((await manage('cleanup')).ok).toBe(false)
  expect(f.count('datasetStatus')).toBe(0)
  expect(f.count('deleteDataset')).toBe(0)
})
it('refuses an old dataset id without local dispatch evidence', async () => {
  await create({ uploads: ['data'] })
  f.state.status = 'ERROR'
  await refresh()
  const saved = await journal()
  delete saved.rows[0].datasetSent
  await writeFile(journalPath(), JSON.stringify(saved))
  await restart()
  await s['historyTask']
  await manage('cleanup')
  expect(f.count('deleteDataset')).toBe(0)
})
it('redacts variants of API key but preserves basic training text', () => {
  for (const key of ['API key', 'Api   KEY', 'API_key', 'api-key', 'apikey']) {
    for (const sep of [':', ' = ', '  '])
      expect(redact(key + sep + 'offline-example')).not.toContain('offline-example')
  }
  expect(redact('Basic CNN epoch 1')).toBe('Basic CNN epoch 1')
  expect(redact('Basic dXNlcjpwYXNz')).not.toContain('dXNlcjpwYXNz')
})
it('persists dispatch before a lost dataset reply and only reconciles after restart', async () => {
  const impl = f.bridge.getMockImplementation()!
  f.bridge.mockImplementation(async (...args) => {
    if (args[0] === 'createDataset') {
      args[4]!()
      await args[5]!()
      expect((await journal()).rows[0].datasetSent).toBe(true)
      args[4]!()
      throw Error('lost reply')
    }
    return impl(...args)
  })
  await create({ uploads: ['data'] })
  expect(job().phase).toBe('DATASET_UNKNOWN')
  expect(job().error).toContain('lost reply')
  await restart()
  expect(job().phase).toBe('LOCAL_FAILED')
  expect(f.count('createDataset')).toBe(1)
  expect(f.count('push')).toBe(0)
  expect((await manage('cleanup')).ok).toBe(true)
  expect(f.count('deleteDataset')).toBe(1)
})
it('settles a missing dataset dispatch on refresh just as on restart', async () => {
  f.state.fail = 'createDataset'
  await create({ uploads: ['data'] })
  expect(job().phase).toBe('DATASET_UNKNOWN')
  await refresh()
  expect(job().phase).toBe('LOCAL_FAILED')
  const error = job().error
  expect((await journal()).rows[0].job.phase).toBe('LOCAL_FAILED')
  await restart()
  expect(job().error).toBe(error)
  expect(f.count('datasetStatus')).toBe(0)
  expect(f.count('push')).toBe(0)
})
