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

import { NetworkProxySettings } from './NetworkProxySettings'
import { useSettingsStore } from '../../stores/settings-store'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
async function proxy() {
  const settings = { ...DEFAULT_SETTINGS, networkProxyMode: 'core' as const }
  useSettingsStore.setState({ ...useSettingsStore.getInitialState(), settings })
  const status = {
    available: true,
    installedVersion: '1',
    subscriptionHost: 'proxy.local',
    phase: 'stopped',
    runningVersion: null,
    nodeCount: 0,
    restarts: 0,
    mixedPort: null,
    selected: null,
  }
  const getNetworkProxyStatus = vi.fn(async () => ({
    mode: useSettingsStore.getState().settings.networkProxyMode,
    proxyUrl: null,
    appliedAt: null,
    sessionCount: 1,
  }))
  const clearProxyCoreSubscription = vi
    .fn()
    .mockResolvedValue({ success: true, status: { ...status, subscriptionHost: null } })
  const set = vi
    .fn()
    .mockResolvedValue({ success: true, settings: { ...settings, networkProxyMode: 'off' } })
  vi.stubGlobal('cclinkStudio', {
    runtimeComponents: { listRuntimeResources: async () => [] },
    settings: {
      getProxyCoreStatus: async () => ({ ...status }),
      getNetworkProxyStatus,
      clearProxyCoreSubscription,
      set,
    },
  })
  function Page() {
    return <NetworkProxySettings settings={useSettingsStore((s) => s.settings)} />
  }
  await act(async () => root.render(<Page />))
  await click('删除')
  expect(host.textContent).toContain('将改为关闭代理，按本机原有设置联网')
  return { set, settings, status, getNetworkProxyStatus, clearProxyCoreSubscription }
}
it('内核模式先关闭再删除，失败不删，完成后刷新父级，读取拒绝可重试', async () => {
  const { set: updateSettings, clearProxyCoreSubscription, getNetworkProxyStatus } = await proxy()
  updateSettings.mockImplementationOnce(async () => {
    getNetworkProxyStatus.mockRejectedValueOnce(Error('读取失败'))
    return { success: false, error: '切换失败' }
  })
  await click('确认删除')
  expect(clearProxyCoreSubscription).not.toHaveBeenCalled()
  expect(host.textContent).toContain('切换失败')
  await click('重试读取代理状态')
  await click('删除')
  expect(host.textContent).not.toContain('切换失败')
  await click('确认删除')
  expect(updateSettings).toHaveBeenLastCalledWith({ networkProxyMode: 'off' })
  expect(clearProxyCoreSubscription).toHaveBeenCalledTimes(1)
  expect(updateSettings.mock.invocationCallOrder[1]).toBeLessThan(
    clearProxyCoreSubscription.mock.invocationCallOrder[0],
  )
  expect(getNetworkProxyStatus.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
    clearProxyCoreSubscription.mock.invocationCallOrder[0],
  )
  expect(host.textContent).toContain('已关闭：Studio 不接管网络')
})
it('关闭代理回执晚于离页仍删除目标订阅', async () => {
  const { set, settings, clearProxyCoreSubscription } = await proxy()
  let finish!: () => void
  set.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({ success: true, settings: { ...settings, networkProxyMode: 'off' } })
      }),
  )
  await click('确认删除')
  await act(async () => root.render(<p>其他栏目</p>))
  await act(async () => finish())
  expect(useSettingsStore.getState().settings.networkProxyMode).toBe('off')
  expect(clearProxyCoreSubscription).toHaveBeenCalledOnce()
  expect(host.textContent).toBe('其他栏目')
})
it.each(['模式', '订阅'])('确认前%s变化不覆盖直连也不删替换的订阅', async (kind) => {
  const { set, settings, status, clearProxyCoreSubscription } = await proxy()
  if (kind === '模式')
    await act(async () =>
      useSettingsStore.setState({ settings: { ...settings, networkProxyMode: 'direct' } }),
    )
  else status.subscriptionHost = 'replacement.local'
  if (button('确认删除')) await click('确认删除')
  expect(set).not.toHaveBeenCalled()
  expect(clearProxyCoreSubscription).not.toHaveBeenCalled()
  expect(host.textContent).toContain('已变更')
  if (kind === '模式') expect(host.textContent).toContain('已生效：全部直连')
})
it('关闭成功后删除失败显示部分完成', async () => {
  const { status, clearProxyCoreSubscription } = await proxy()
  clearProxyCoreSubscription.mockResolvedValue({ success: false, error: '删除失败', status })
  await click('确认删除')
  expect(host.textContent).toContain('已关闭：Studio 不接管网络')
  expect(host.textContent).toContain('删除失败')
  expect(useSettingsStore.getState().settings.networkProxyMode).toBe('off')
})

it('卸载后不再轮询或把过期的内核检测结果带到另一页', async () => {
  let finish!: () => void
  const listProxyCoreNodes = vi.fn()
  const getProxyCoreStatus = () =>
    new Promise((resolve) => {
      finish = () => resolve({ phase: 'running', available: true })
    })
  vi.stubGlobal('cclinkStudio', {
    runtimeComponents: { listRuntimeResources: async () => [] },
    settings: {
      getProxyCoreStatus,
      listProxyCoreNodes,
      getNetworkProxyStatus: async () => ({ mode: 'core' }),
    },
  })
  await act(async () =>
    root.render(
      <NetworkProxySettings settings={{ ...DEFAULT_SETTINGS, networkProxyMode: 'core' }} />,
    ),
  )
  await act(async () => root.render(<p>其他设置</p>))
  await act(async () => finish())
  expect(host.textContent).toBe('其他设置')
  expect(listProxyCoreNodes).not.toHaveBeenCalled()
})

it('节点列表读取失败仍可管理订阅与重启，重试后能选节点', async () => {
  const listProxyCoreNodes = vi
    .fn()
    .mockResolvedValueOnce({ success: false, error: '节点列表离线' })
    .mockResolvedValue({ success: true, nodes: [{ name: '节点甲' }] })
  vi.stubGlobal('cclinkStudio', {
    runtimeComponents: { listRuntimeResources: async () => [] },
    settings: {
      getNetworkProxyStatus: async () => ({ mode: 'core' }),
      getProxyCoreStatus: async () => ({
        available: true,
        installedVersion: '1',
        subscriptionHost: 'proxy.local',
        phase: 'running',
        runningVersion: '1',
        nodeCount: 1,
      }),
      listProxyCoreNodes,
    },
  })
  await act(async () =>
    root.render(
      <NetworkProxySettings settings={{ ...DEFAULT_SETTINGS, networkProxyMode: 'core' }} />,
    ),
  )
  expect(host.textContent).toContain('节点列表离线')
  expect(host.textContent).toContain('proxy.local')
  expect(button('重启内核').matches(':disabled')).toBe(false)
  expect(button('删除').matches(':disabled')).toBe(false)
  await click('重试读取节点')
  expect(host.textContent).toContain('节点甲')
  expect(host.textContent).not.toContain('节点列表离线')
})

it('应用回执成功但实际代理故障时只显示运行故障', async () => {
  const settings = { ...DEFAULT_SETTINGS, networkProxyMode: 'off' as const }
  useSettingsStore.setState({ settings, updateSettings: vi.fn().mockResolvedValue(true) })
  vi.stubGlobal('cclinkStudio', {
    settings: {
      getNetworkProxyStatus: vi
        .fn()
        .mockResolvedValueOnce({ mode: 'off' })
        .mockResolvedValue({ mode: 'direct', error: '实际应用失败' }),
    },
  })
  await act(async () => root.render(<NetworkProxySettings settings={settings} />))
  const mode = host.querySelector<HTMLSelectElement>('[aria-label=代理模式]')!
  act(() => {
    mode.value = 'direct'
    mode.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await click('应用')
  expect(host.textContent).toContain('实际应用失败')
  expect(host.textContent).not.toContain('已保存。浏览器使用当前生效设置')
})

it('手动代理热更新按地址和绕过列表复核，旧测试和旧状态不再显示', async () => {
  const first = 'http://127.0.0.1:7890',
    next = 'http://127.0.0.1:7891'
  const settings = {
    ...DEFAULT_SETTINGS,
    networkProxyMode: 'manual' as const,
    networkProxyUrl: first,
  }
  useSettingsStore.setState({ settings })
  const runtime = (proxyUrl: string) => ({
    mode: 'manual',
    proxyUrl,
    sessionCount: 1,
    appliedAt: null,
  })
  const getNetworkProxyStatus = vi
    .fn()
    .mockResolvedValueOnce(runtime(first))
    .mockResolvedValue(runtime(next))
  const entry = {
    url: 'https://example.org',
    ok: true,
    status: 200,
    durationMs: 10,
    label: '旧测试',
  }
  const testNetworkProxy = vi.fn().mockResolvedValue({ status: runtime(first), entries: [entry] })
  vi.stubGlobal('cclinkStudio', { settings: { getNetworkProxyStatus, testNetworkProxy } })
  function Page() {
    return <NetworkProxySettings settings={useSettingsStore((s) => s.settings)} />
  }
  await act(async () => root.render(<Page />))
  await click('测试连接')
  expect(host.textContent).toContain('旧测试')
  let finish!: () => void
  getNetworkProxyStatus.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(runtime(next))
      }),
  )
  const latest = { ...settings, networkProxyUrl: next }
  await act(async () => useSettingsStore.setState({ settings: latest }))
  expect(host.textContent).not.toContain('已生效：' + first)
  expect(host.textContent).not.toContain('旧测试')
  expect(button('测试连接').matches(':disabled')).toBe(true)
  await act(async () => finish())
  expect(host.textContent).toContain('已生效：' + next)
  testNetworkProxy.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ status: runtime(next), entries: [entry] })
      }),
  )
  await click('测试连接')
  await act(async () =>
    useSettingsStore.setState({ settings: { ...latest, networkProxyBypass: '*.example.org' } }),
  )
  await act(async () => finish())
  expect(host.textContent).not.toContain('旧测试')
  expect(getNetworkProxyStatus).toHaveBeenCalledTimes(3)
  expect(button('测试连接').matches(':disabled')).toBe(false)
})
