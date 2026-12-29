// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
const button = (text: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!
const click = async (text: string) => {
  await act(async () => button(text).click())
}

function input(el: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
import { CclinkAgentHostPanel } from './CclinkAgentHostPanel'
import { useAgentHostStatusStore } from './cclink-agent-host-status'
import { CclinkPanel } from './CclinkPanel'
import { useCclinkStore } from '../../stores/cclink-store'
import type { CclinkAgentHostStatus } from '@shared/ipc/cclink-agent-host'
vi.mock('./remote-recovery', () => ({ watchCclinkHosts: () => undefined }))
vi.mock('./use-cclink-tim-component', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./use-cclink-tim-component')>()),
  useCclinkTimComponent: () => ({
    status: { health: 'healthy' },
    refresh: vi.fn(),
    uninstall: vi.fn(),
  }),
}))
function expandManagement() {
  const summary = host.querySelector<HTMLElement>('details > summary')!
  expect(summary.textContent).toContain('管理 Agent')
  act(() => summary.click())
  expect(summary.closest('details')?.open).toBe(true)
}
const base: CclinkAgentHostStatus = {
  supported: true,
  enabled: true,
  phase: 'unpaired',
  version: '1',
  detail: null,
  pendingVersion: null,
  lastCheckedAt: null,
  updateError: null,
  pairing: false,
  agentId: 'local',
}
it('配对成功等上线才出现，掉线隐藏，停止、重启和重置确认互斥', async () => {
  const api = {
    getStatus: async () => base,
    pair: async () => ({ success: true, status: { ...base, agentId: null, phase: 'starting' } }),
  }
  vi.stubGlobal('cclinkStudio', { cclinkAgentHost: api })
  await act(async () => root.render(<CclinkAgentHostPanel />))
  await click('输入配对码')
  input(host.querySelector('input[data-studio-credential]')!, 'CC-test')
  await click('确认配对并授权')
  expect(host.textContent).not.toContain('已配对。请回到发码设备')
  const phase = (phase: CclinkAgentHostStatus['phase']) =>
    act(() => useAgentHostStatusStore.getState().set({ ...base, phase }))
  act(() =>
    useAgentHostStatusStore
      .getState()
      .set({ ...base, phase: 'online', updateError: '版本读取失败' }),
  )
  expandManagement()
  expect(host.textContent).toContain('版本读取失败')
  expect(host.textContent).toContain('已配对。请回到发码设备')
  phase('waiting')
  expect(host.textContent).not.toContain('已配对。请回到发码设备')
  phase('online')
  expect(host.textContent).toContain('已配对。请回到发码设备')
  act(() =>
    useAgentHostStatusStore.getState().set({ ...base, phase: 'online', agentId: 'different' }),
  )
  expect(host.textContent).not.toContain('已配对。请回到发码设备')
  await click('重启 Agent')
  expect(button('确认重启')).toBeTruthy()
  await click('重置本机配对…')
  expect(button('确认重置').disabled).toBe(true)
  expect(button('确认重启')).toBeUndefined()
  act(() => host.querySelector<HTMLButtonElement>('[role=switch]')!.click())
  expect(button('确认停止')).toBeTruthy()
  expect(button('确认重置')).toBeUndefined()
})
it('未登录时配对是次按钮，在线退出与卸载互斥，退出被拒绝后可重试', async () => {
  vi.stubGlobal('cclinkStudio', { cclinkAgentHost: { getStatus: async () => base } })
  useCclinkStore.setState({
    initialized: true,
    initialize: vi.fn(),
    service: { configured: true } as NonNullable<
      ReturnType<typeof useCclinkStore.getState>['service']
    >,
    logout: vi.fn().mockRejectedValue(Error('退出失败')),
  })
  const pair = vi.fn()
  await act(async () => root.render(<CclinkPanel configuration onPair={pair} />))
  expect(button('＋ 配对新主机').classList.contains('st-primary')).toBe(false)
  await click('＋ 配对新主机')
  expect(pair).toHaveBeenCalledOnce()
  act(() =>
    useCclinkStore.setState({
      session: { loggedIn: true, user: null },
      realtime: { state: 'online' },
    }),
  )
  await click('退出本机账号…')
  await click('卸载组件')
  expect(button('确认退出')).toBeUndefined()
  expect(button('确认卸载')).toBeTruthy()
  await click('退出本机账号…')
  expect(button('确认卸载')).toBeUndefined()
  await click('确认退出')
  expect(host.textContent).toContain('退出失败')
  expect(button('退出本机账号…').disabled).toBe(false)
})

it('快捷重试也需在管理区外确认中断', async () => {
  const status = { ...base, phase: 'waiting' as const }
  const restart = vi.fn().mockResolvedValue({ success: true, status: base })
  vi.stubGlobal('cclinkStudio', { cclinkAgentHost: { getStatus: async () => status, restart } })
  await act(async () => root.render(<CclinkAgentHostPanel />))
  await click('重试')
  expect(restart).not.toHaveBeenCalled()
  expect(button('确认重启').closest('details')).toBeNull()
  await click('确认重启')
  expect(restart).toHaveBeenCalledOnce()
})
it('新的实时故障淘汰之前的检查成功，恢复时不再显示旧提示', async () => {
  const status = { ...base, phase: 'online' as const }
  vi.stubGlobal('cclinkStudio', {
    cclinkAgentHost: {
      getStatus: async () => status,
      checkForUpdate: async () => ({ success: true, status }),
    },
  })
  await act(async () => root.render(<CclinkAgentHostPanel />))
  expandManagement()
  await click('检查更新')
  expect(host.textContent).toContain('没有更新的版本')
  act(() =>
    useAgentHostStatusStore
      .getState()
      .set({ ...status, phase: 'waiting', detail: '网络失败，自动重试中' }),
  )
  expect(host.textContent).toContain('网络失败，自动重试中')
  expect(host.textContent).not.toContain('没有更新的版本')
  act(() => useAgentHostStatusStore.getState().set(status))
  expect(host.textContent).not.toContain('没有更新的版本')
})
async function connected() {
  vi.stubGlobal('cclinkStudio', { cclinkAgentHost: { getStatus: async () => base } })
  useCclinkStore.setState({
    initialized: true,
    initialize: vi.fn(),
    service: { configured: true } as NonNullable<
      ReturnType<typeof useCclinkStore.getState>['service']
    >,
    session: { loggedIn: true, user: null },
    realtime: { state: 'online' },
    serversStale: false,
    servers: [{ name: '工作机', id: 'workpc', status: 'online' }] as ReturnType<
      typeof useCclinkStore.getState
    >['servers'],
  })
  await act(async () => root.render(<CclinkPanel configuration />))
}
it('卸载明确提示隔离进程与本机缓存范围', async () => {
  await connected()
  await click('卸载组件')
  expect(host.textContent).toContain('结束隔离子进程')
  expect(host.textContent).toContain('删除本地缓存的腾讯 IM SDK v3.6.6')
})
it('打开主机移除对话框清除另一个确认', async () => {
  await connected()
  await click('卸载组件')
  expect(button('确认卸载')).toBeTruthy()
  await click('移除')
  expect(document.body.textContent).toContain('从账号删除')
  expect(button('确认卸载')).toBeUndefined()
})
it('离开托管页后完成的重启仍同步共享状态', async () => {
  let finish!: () => void
  const status = { ...base, phase: 'online' as const }
  vi.stubGlobal('cclinkStudio', {
    cclinkAgentHost: {
      getStatus: async () => status,
      restart: () =>
        new Promise((resolve) => {
          finish = () => resolve({ success: true, status: { ...base, phase: 'starting' } })
        }),
    },
  })
  function Indicator() {
    return (
      <span>
        {useAgentHostStatusStore((s) => s.status?.phase) === 'starting' ? '连接中' : '其他'}
      </span>
    )
  }
  await act(async () => root.render(<CclinkAgentHostPanel />))
  expandManagement()
  await click('重启 Agent')
  await click('确认重启')
  await act(async () => root.render(<Indicator />))
  await act(async () => finish())
  expect(host.textContent).toBe('连接中')
})

it('开启时轮询已启用即可停止，迟到的开启回执不恢复托管', async () => {
  const off = { ...base, enabled: false, phase: 'disabled' as const }
  let resume!: () => void
  const disable = vi.fn(async () => ({ success: true, status: off }))
  const enable = () =>
    new Promise((resolve) => {
      resume = () => resolve({ success: true, status: { ...base, phase: 'online' } })
    })
  vi.stubGlobal('cclinkStudio', {
    cclinkAgentHost: { getStatus: async () => off, disable, enable },
  })
  await act(async () => root.render(<CclinkAgentHostPanel />))
  const toggle = host.querySelector<HTMLButtonElement>('[role=switch]')!
  act(() => toggle.click())
  await click('开启')
  act(() => useAgentHostStatusStore.getState().set({ ...base, phase: 'installing' }))
  expect(toggle.disabled).toBe(false)
  act(() => toggle.click())
  await click('确认停止')
  expect(disable).toHaveBeenCalledOnce()
  await act(async () => resume())
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  expect(host.textContent).toContain('未开启')
})

it('等待重置时托管身份变化使确认失效', async () => {
  const status = { ...base, phase: 'online' }
  vi.stubGlobal('cclinkStudio', { cclinkAgentHost: { getStatus: async () => status } })
  await act(async () => root.render(<CclinkAgentHostPanel />))
  expandManagement()
  await click('重置本机配对…')
  expect(button('确认重置')).toBeTruthy()
  await act(async () => useAgentHostStatusStore.getState().set({ ...base, agentId: 'other' }))
  expect(button('确认重置')).toBeUndefined()
  expect(host.textContent).toContain('托管状态已变更')
})
