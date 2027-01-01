// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { RemoteDesktopTab } from './RemoteDesktopTab'
import { useDesktopSessionStore } from './desktop-session-store'

const viewers: EventTarget[] = []
const sendCredentials = vi.fn()
vi.mock('@novnc/novnc', () => ({
  default: class extends EventTarget {
    capabilities = {}
    constructor() {
      super()
      viewers.push(this)
    }
    focus = vi.fn()
    blur = vi.fn()
    disconnect = vi.fn()
    sendCredentials = sendCredentials
  },
}))
vi.mock('../../utils/workbench-tab-model', () => ({
  flushPendingWorkbenchTabWrites: async () => {},
  syncWorkbenchTabProjection: vi.fn(),
}))
const device = {
  id: 'd',
  host: 'mini.local',
  name: 'Mini',
  port: 5901,
  savedCredential: true,
  updatedAt: 1,
}
const hostKey = 'codexhost:m'
const tab: Tab = {
  id: 'desk',
  title: '远程桌面',
  icon: '',
  type: 'remote-desktop',
  workspaceRef: remoteWorkspaceRef(
    { endpointId: 'm', endpointName: '主机', workspaceId: 'w', path: '/w' },
    'codexhost',
  ),
  desktopTarget: { hostKey, deviceId: device.id },
}
const api = {
  open: vi.fn(),
  bindHost: vi.fn(),
  saveDevice: vi.fn(),
  hostTarget: vi.fn(),
  listDevices: vi.fn(),
  savedCredential: vi.fn(),
}
const initial = useTabStore.getState()
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', {
    remoteDesktop: api,
    window: { onFullscreenExit: () => () => {} },
  })
  api.listDevices.mockResolvedValue([device])
  api.hostTarget.mockResolvedValue({
    device: null,
    candidates: ['10.1.2.3', 'mini.local'],
    reason: null,
  })
  api.open.mockImplementation(() => new Promise(() => {}))
  api.saveDevice.mockResolvedValue(device)
  api.bindHost.mockResolvedValue(true)
  api.savedCredential.mockResolvedValue({ username: 'user', password: 'fixture' })
  useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  useTabStore.setState(initial, true)
  useDesktopSessionStore.setState({ sessions: {}, connectRequests: {} })
  viewers.length = 0
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})
async function render(desktopTarget = tab.desktopTarget, active = true) {
  await act(async () =>
    root.render(
      <React.StrictMode>
        <RemoteDesktopTab tab={{ ...tab, desktopTarget }} active={active} />
      </React.StrictMode>,
    ),
  )
}
async function emit(name: string, detail = {}) {
  await act(async () => {
    viewers.at(-1)!.dispatchEvent(new CustomEvent(name, { detail }))
  })
}
const input = () => host.querySelector<HTMLInputElement>('input[placeholder="mac-mini.local"]')!
it('restores to a form and consumes a single explicit connection request under StrictMode', async () => {
  await render()
  expect(useDesktopSessionStore.getState().sessions[tab.id].mode).toBe('vnc')
  expect(input().value).toBe('mini.local')
  expect(api.open).not.toHaveBeenCalled()
  await act(async () => useDesktopSessionStore.getState().requestConnect(tab.id, device))
  await vi.waitFor(() => expect(api.open).toHaveBeenCalledOnce())
  expect(api.saveDevice).not.toHaveBeenCalled()
  expect(useTabStore.getState().tabs[0].desktopTarget).toEqual(tab.desktopTarget)
  expect(useDesktopSessionStore.getState().takeRequest(tab.id)).toBeUndefined()
  expect(api.bindHost).not.toHaveBeenCalled()
  await emit('connect')
  expect(api.bindHost).toHaveBeenCalledExactlyOnceWith(api.open.mock.calls[0][0].sessionId)
})
it('keeps a pre-mount request, prompts for missing credentials and never binds failed authentication', async () => {
  useDesktopSessionStore.getState().requestConnect(tab.id, { ...device, savedCredential: false })
  await render()
  await vi.waitFor(() => expect(api.open).toHaveBeenCalledOnce())
  await emit('credentialsrequired', { types: ['username', 'password'] })
  expect(host.textContent).toContain('屏幕共享认证')
  await emit('securityfailure')
  await emit('disconnect')
  expect(api.bindHost).not.toHaveBeenCalled()
  expect(api.savedCredential).not.toHaveBeenCalled()
})
it('autofills once and switches to manual entry on rejection', async () => {
  useDesktopSessionStore.getState().requestConnect(tab.id, device)
  await render()
  await vi.waitFor(() => expect(api.open).toHaveBeenCalledOnce())
  await emit('credentialsrequired', { types: ['password'] })
  await emit('credentialsrequired', { types: ['password'] })
  expect(sendCredentials).toHaveBeenCalledOnce()
  await emit('securityfailure')
  await emit('disconnect')
  expect(host.textContent).toContain('已保存的密码未通过认证')
  expect(api.bindHost).not.toHaveBeenCalled()
  await act(async () => useDesktopSessionStore.getState().requestConnect(tab.id, device))
  await vi.waitFor(() => expect(api.open).toHaveBeenCalledTimes(2))
  await emit('credentialsrequired', { types: ['password'] })
  expect(host.textContent).toContain('屏幕共享认证')
  expect(api.savedCredential).toHaveBeenCalledOnce()
})
it('drops a background request instead of retrying on activation', async () => {
  useDesktopSessionStore.getState().requestConnect(tab.id, device)
  await render(tab.desktopTarget, false)
  await render()
  expect(api.open).not.toHaveBeenCalled()
  expect(useDesktopSessionStore.getState().takeRequest(tab.id)).toBeUndefined()
})
it('preserves user input while candidates arrive', async () => {
  let resolve!: (value: unknown) => void
  api.hostTarget.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    }),
  )
  await render({ hostKey })
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input(),
      'my.local',
    )
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => resolve({ device: null, candidates: ['mini.local'], reason: null }))
  expect(input().value).toBe('my.local')
  expect(host.querySelector('datalist option')?.getAttribute('value')).toBe('mini.local')
  expect(host.textContent).toContain('『主机』')
})
it('preselects an existing device by candidate, including its port and password', async () => {
  await render({ hostKey })
  expect(input().value).toBe(device.host)
  expect(host.textContent).toContain('5901')
  expect(host.textContent).toContain('本机已保存')
  expect(api.open).not.toHaveBeenCalled()
})
it('keeps the binding intent during legacy migration', async () => {
  await render({ hostKey, host: device.host })
  expect(useTabStore.getState().tabs[0].desktopTarget).toEqual(tab.desktopTarget)
  expect(api.saveDevice).toHaveBeenCalledOnce()
})
it('leaves the form usable when lookup fails', async () => {
  api.hostTarget.mockRejectedValueOnce(new Error('unavailable'))
  await render({ hostKey })
  expect(host.textContent).toContain('未能读取主机信息')
  expect(input().disabled).toBe(false)
})

it.each(['unchanged', 'host', 'port'])(
  'keeps the selected identity among duplicate endpoints unless edited (%s)',
  async (change) => {
    const second = { ...device, id: 'second', name: 'Second' }
    api.listDevices.mockResolvedValue([device, second])
    api.saveDevice.mockResolvedValue(second)
    await act(async () =>
      root.render(
        <RemoteDesktopTab tab={{ ...tab, desktopMode: 'vnc', desktopTarget: undefined }} active />,
      ),
    )
    const select = host.querySelector('select')!
    await act(async () => {
      select.value = second.id
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(input().value).toBe(device.host)
    if (change !== 'unchanged') {
      const field =
        change === 'host' ? input() : host.querySelector<HTMLInputElement>('input[type=number]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          field,
          change === 'host' ? 'other.local' : '5902',
        )
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    await act(async () => {
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(api.saveDevice).toHaveBeenCalledWith(
      expect.objectContaining({ id: change === 'unchanged' ? second.id : null, name: second.name }),
    )
    if (change === 'unchanged') expect(api.open.mock.calls[0][0].deviceId).toBe(second.id)
  },
)
