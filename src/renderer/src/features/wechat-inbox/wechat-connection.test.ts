// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { localWorkspaceRef, remoteWorkspaceRef, globalWorkspaceRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { createWechatConnection, invoke, useWechatConnection } from './wechat-connection'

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
  vi.stubGlobal('cclinkStudio', {
    wechat: { inbox },
    runtimeComponents: { installRuntimeResource, repairRuntimeResource },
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
    'stops after %s until the user explicitly connects',
    async (action) => {
      const { store, inbox, installRuntimeResource, repairRuntimeResource } = setup()
      const task = store.getState().connect(action)
      expect(store.getState().busy).toBe('preparing')
      expect(inbox).not.toHaveBeenCalled()
      await task
      expect(
        action === 'install' ? installRuntimeResource : repairRuntimeResource,
      ).toHaveBeenCalledWith('wechat-readonly')
      expect(inbox).not.toHaveBeenCalled()
      expect(store.getState()).toMatchObject({ busy: 'idle', handle: '', status: '未连接' })
      await store.getState().connect('managed')
      expect(inbox).toHaveBeenCalledExactlyOnceWith({ action: 'connect' })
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
  it('does not treat a transient IPC error as revoked consent', async () => {
    const { inbox } = setup()
    inbox.mockRejectedValueOnce(new Error('interrupted'))
    const result = await invoke({ action: 'sessions', handle: 'test-handle' })
    expect(result.kind).toBe('error')
    expect(result).not.toHaveProperty('disconnected', true)
  })
  it('keeps the same handle across workspace switches and disconnects on unmount', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const { inbox } = setup()
    let connection!: ReturnType<typeof useWechatConnection>
    function Workbench() {
      useWorkspaceStore((s) => s.activeWorkspaceRef)
      connection = useWechatConnection()
      return null
    }
    const root = createRoot(document.createElement('div'))
    const previous = useWorkspaceStore.getState().activeWorkspaceRef
    try {
      act(() => root.render(createElement(Workbench)))
      await connection.getState().connect('managed')
      for (const activeWorkspaceRef of [
        localWorkspaceRef('/settings'),
        localWorkspaceRef('/project'),
        remoteWorkspaceRef({ endpointId: 'fixture', workspaceId: 'test', path: '/remote' }),
        globalWorkspaceRef(),
      ]) {
        act(() => useWorkspaceStore.setState({ activeWorkspaceRef }))
        expect(connection.getState().handle).toBe('test-handle')
        expect(inbox).toHaveBeenCalledExactlyOnceWith({ action: 'connect' })
      }
    } finally {
      act(() => root.unmount())
      useWorkspaceStore.setState({ activeWorkspaceRef: previous })
    }
    expect(inbox).toHaveBeenLastCalledWith({ action: 'disconnect', handle: 'test-handle' })
  })
  it('releases late consent after the connection is ended without starting queries', async () => {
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
