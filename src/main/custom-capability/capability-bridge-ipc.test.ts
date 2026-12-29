import { expect, it, vi } from 'vitest'
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import { CapabilityBridgeIpc, CapabilityStateBus } from './capability-bridge-ipc'
import type { BridgeResponse } from '../../shared/custom-capability/capability-bridge'

function setup() {
  const handle = vi.fn()
  const bridge = new CapabilityBridgeIpc({ handle, removeHandler: vi.fn() } as unknown as IpcMain)
  const invoke = handle.mock.calls[0][1] as (
    event: Partial<IpcMainInvokeEvent>,
    payload: unknown,
  ) => Promise<BridgeResponse>
  const sender = { id: 4, isDestroyed: () => false, mainFrame: {} } as WebContents
  const event = { sender, senderFrame: sender.mainFrame }
  const call = (payload: unknown = { type: 'getState' }) => invoke(event, payload)
  return { invoke, event, bridge, sender, call }
}
it('rejects foreign senders, subframes, claimed identity and obsolete generations', async () => {
  const { invoke, event, bridge, sender, call } = setup()
  const handler = vi.fn()
  expect(await call()).toMatchObject({ code: 'denied' })
  let generation = 1
  bridge.register({ sender, current: () => generation === 1, invoke: handler })
  expect(await invoke({ ...event, sender: { ...sender } as WebContents }, {})).toMatchObject({
    code: 'denied',
  })
  expect(await invoke({ ...event, senderFrame: null }, {})).toMatchObject({ code: 'denied' })
  expect(await call({ type: 'getState', id: 'other' })).toMatchObject({ code: 'invalid' })
  generation++
  expect(await call()).toMatchObject({ code: 'stale' })
  expect(handler).not.toHaveBeenCalled()
})
it('discards late responses and internal errors without exposing paths', async () => {
  const { bridge, sender, call } = setup()
  let active = true
  bridge.register({
    sender,
    current: () => active,
    invoke: async () => {
      throw Error('/private/file')
    },
  })
  expect(await call()).toEqual({ ok: false, code: 'unavailable', message: '服务暂不可用' })
  bridge.register({ sender, current: () => active, invoke: async () => 42 })
  const response = call()
  active = false
  expect(await response).toMatchObject({ code: 'stale' })
})
it.each([
  [{ type: 'getState' }, 60],
  [{ type: 'reportError', message: 'error' }, 5],
  [{ type: 'writeFile', path: 'a.txt', expectedHash: null, content: '' }, 5],
] as const)('rate limits %j', async (request, n) => {
  const { bridge, sender, call } = setup()
  bridge.register({ sender, current: () => true, invoke: async () => true })
  for (let i = 0; i < n; i++) expect(await call(request)).toMatchObject({ ok: true })
  expect(await call(request)).toMatchObject({ code: 'rate-limited' })
})
it('shallow merges by arrival, projects only selection and rejects invalid or excessive state', async () => {
  const emit = vi.fn(),
    persist = vi.fn()
  const bus = new CapabilityStateBus((p) => p === 'x', emit, persist)
  await bus.set({ a: 1, b: 2 }, 'main')
  await bus.set({ b: null, selection: { id: 'a', title: 'b', path: 'x' } }, 'sidebar')
  expect(bus.get()).toEqual({
    revision: 2,
    state: { a: 1, selection: { id: 'a', title: 'b', path: 'x' } },
  })
  expect(persist).toHaveBeenCalledTimes(1)
  expect(emit).toHaveBeenLastCalledWith({
    type: 'state-changed',
    payload: { ...bus.get(), source: 'sidebar' },
  })
  for (const key of ['constructor', '__proto__', 'prototype'])
    await expect(bus.set({ nested: [{ [key]: 1 }] }, 'host')).rejects.toMatchObject({
      code: 'invalid',
    })
  await expect(
    bus.set({ selection: { id: 'x', title: 'y', path: 'bad' } }, 'main'),
  ).rejects.toMatchObject({ code: 'denied' })
  await expect(
    bus.set({ nested: JSON.parse('['.repeat(11) + '0' + ']'.repeat(11)) }, 'main'),
  ).rejects.toThrow()
  await expect(bus.set({ x: '中'.repeat(23000) }, 'main')).rejects.toMatchObject({
    code: 'too-large',
  })
  expect(bus.get().revision).toBe(2)
})
