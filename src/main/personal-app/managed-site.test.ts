import { expect, it, vi } from 'vitest'
import { FrontendRuntime } from './frontend-runtime'
import { ManagedSite } from './managed-site'

vi.mock('electron', () => ({ app: {} }))

function siteWithChannel() {
  const ended = vi.fn()
  const verifyIdentity = vi.fn(async () => 'project')
  const site = new ManagedSite(
    { id: 'project', signed: { declaration: { schema: 3 }, expires: Date.now() + 60000 } } as never,
    {} as never,
    () => true,
    ended,
    verifyIdentity,
  )
  const ops: string[] = []
  const call = vi.fn(async (op: string): Promise<unknown> => {
    ops.push(op)
    if (op === 'issue') return { ticket: 'a'.repeat(64) }
    return { summary: { pending: 3, passed: 2, failed: 1 } }
  })
  Object.assign(site, { call })
  return { site, ops, call, ended, verifyIdentity }
}

it('checks grants without querying data or replacing the ticket in an ongoing read', async () => {
  const { site, ops, call } = siteWithChannel()
  const check = vi.fn(async () => {})
  await Promise.all([site.probe('a'), site.probe('a')])
  expect(ops).toEqual(['issue'])
  ops.length = 0
  const read = site.read('a', check)
  await Promise.all([read, site.probe('a'), site.read('a', check)])
  expect(ops).toEqual(['issue', 'tests.summary'])
  expect(check).toHaveBeenCalledTimes(3)
  await expect(read).resolves.toEqual({ pending: 3, passed: 2, failed: 1 })
  call.mockResolvedValueOnce({ error: 'denied' })
  const probe = site.probe('a')
  const next = site.read('a', check)
  await expect(probe).rejects.toThrow('撤销')
  await expect(next).rejects.toThrow('撤销')
  expect(call).toHaveBeenCalledTimes(4)
})

it('stops when the workspace identity changes and never hands out a new connection', async () => {
  const { site, ended, verifyIdentity } = siteWithChannel()
  verifyIdentity.mockResolvedValueOnce('other')
  await expect(site.check()).rejects.toThrow('停止')
  expect(ended).toHaveBeenCalledOnce()
  expect(() => site.connect()).toThrow('停止')
  await site.stop()
  expect(ended).toHaveBeenCalledOnce()
})

it('revokes every old connection on detach without stopping a retained site', async () => {
  const grant = vi.fn(() => 'session')
  const { site, ended } = siteWithChannel()
  Object.assign(site, {
    host: { browserManager: { localSites: { grant } } },
    port: 12345,
    child: { pid: 42 },
  })
  site.connect()
  const [first] = grant.mock.calls[0] as unknown as [{ valid: () => boolean; stopped: AbortSignal }]
  expect(first.valid()).toBe(true)
  site.detach()
  expect(first.stopped.aborted).toBe(true)
  expect(first.valid()).toBe(false)
  expect(ended).not.toHaveBeenCalled()
  expect(site.ready).toBe(true)
  site.connect()
  const [second] = grant.mock.calls[1] as unknown as [typeof first]
  expect(second.valid()).toBe(true)
  expect(first.valid()).toBe(false)
  Object.assign(site, { child: undefined })
  await site.stop()
  expect(second.stopped.aborted).toBe(true)
})

it('requires an explicit safe-to-leave response from every attached admin view', async () => {
  const { site } = siteWithChannel()
  const view = { isDestroyed: () => false, executeJavaScript: vi.fn(async () => true) }
  Object.assign(site, { port: 12345, adminViews: new Set([view]) })
  await site.checkLeave()
  view.executeJavaScript.mockResolvedValueOnce(false)
  await expect(site.checkLeave()).rejects.toThrow('未保存')
  view.executeJavaScript.mockRejectedValueOnce(Error())
  await expect(site.checkLeave()).rejects.toThrow('未保存')
  site.detach()
  await site.checkLeave()
})
it('revokes an in-flight report request when leaving the project', async () => {
  const { site, ops, call } = siteWithChannel()
  Object.assign(site, { port: 12345 })
  vi.spyOn(site, 'check').mockResolvedValue(undefined)
  const abort = new AbortController()
  call.mockImplementation(async (op) => {
    ops.push(op)
    if (op === 'tests.quality') {
      abort.abort()
      return { error: 'waiting' }
    }
    return { ok: true }
  })
  await expect(site.generateReport('digest', abort.signal, async () => {})).rejects.toThrow()
  expect(ops).toEqual(['quality.request', 'tests.quality', 'revoke'])
})

it('keeps a real site detached under the global workspace and stops it on strip removal', async () => {
  const { site, ended } = siteWithChannel()
  const runtime = new FrontendRuntime(
    {} as never,
    { customChoices: {}, getActiveLocalWorkspace: () => ({ workspacePath: null }) } as never,
    {} as never,
    {} as never,
    () => {
      throw Error('unexpected')
    },
  )
  const root = '/fixture'
  Object.assign(site, { port: 12345, child: { pid: 42 } })
  Object.assign(runtime, { sites: new Map([[root, { server: site, keepAlive: true }]]) })
  runtime.leave(root)
  expect(site.ready).toBe(true)
  expect(ended).not.toHaveBeenCalled()
  Object.assign(site, { child: undefined })
  runtime.projectClosed(root)
  await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce())
  expect(site.ready).toBe(false)
})
