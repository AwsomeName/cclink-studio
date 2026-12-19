import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWechatConnection } from './wechat-connection'

afterEach(() => {
  vi.unstubAllGlobals()
})

function setup() {
  const inbox = vi.fn().mockResolvedValue({ kind: 'connected', handle: 'test-handle' })
  const installRuntimeResource = vi
    .fn()
    .mockResolvedValue({ success: true, status: { health: 'healthy' } })
  const repairRuntimeResource = vi
    .fn()
    .mockResolvedValue({ success: true, status: { health: 'healthy' } })
  vi.stubGlobal('window', {
    cclinkStudio: {
      wechat: { inbox },
      runtimeComponents: { installRuntimeResource, repairRuntimeResource },
    },
  })
  const store = createWechatConnection()
  return { inbox, installRuntimeResource, repairRuntimeResource, store }
}

describe('WeChat connection ownership', () => {
  it('does not request consent or install anything for an unsupported component', async () => {
    const { store, inbox, installRuntimeResource } = setup()
    await store.getState().connect('unavailable')
    expect(inbox).not.toHaveBeenCalled()
    expect(installRuntimeResource).not.toHaveBeenCalled()
  })
  it.each(['install', 'repair'] as const)(
    'keeps the status pending after %s and consent until the directory responds',
    async (action) => {
      const { store, inbox, installRuntimeResource, repairRuntimeResource } = setup()
      const task = store.getState().connect(action)
      expect(store.getState().busy).toBe('preparing')
      expect(inbox).not.toHaveBeenCalled()
      await task
      expect(
        action === 'install' ? installRuntimeResource : repairRuntimeResource,
      ).toHaveBeenCalledWith('wechat-readonly')
      expect(inbox).toHaveBeenCalledWith({ action: 'connect' })
      expect(store.getState().status).toBe('读取中')
      store.getState().end()
      expect(inbox).toHaveBeenLastCalledWith({ action: 'disconnect', handle: 'test-handle' })
      expect(store.getState().handle).toBe('')
    },
  )
  it('keeps consent closed after a failed integrity check or cancellation', async () => {
    const { store, inbox, installRuntimeResource } = setup()
    installRuntimeResource.mockResolvedValueOnce({ success: false, status: { health: 'damaged' } })
    await store.getState().connect('install')
    expect(store.getState().message).toMatch(/校验失败/)
    const task = store.getState().connect('install')
    store.getState().end()
    await task
    expect(store.getState().busy).toBe('idle')
    expect(inbox).not.toHaveBeenCalled()
  })
  it('releases late consent on project switch without starting queries', async () => {
    const { store, inbox, installRuntimeResource } = setup()
    const task = store.getState().connect('external')
    store.getState().end()
    await task
    expect(installRuntimeResource).not.toHaveBeenCalled()
    expect(inbox).toHaveBeenLastCalledWith({ action: 'disconnect', handle: 'test-handle' })
    expect(store.getState().status).toBe('未连接')
    expect(store.getState().handle).toBe('')
  })
})
