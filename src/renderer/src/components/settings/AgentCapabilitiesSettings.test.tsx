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
import { AgentCapabilitiesSettings } from './AgentCapabilitiesSettings'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
vi.mock('../AiReviews', () => ({ AiReviews: () => null }))
it('按项目启停，放弃、删除、复制互斥，拒绝保存后保留输入并解锁', async () => {
  const agent = {
    getCapabilities: async () => [],
    listToolModules: async () => [],
    listMcpServers: async () =>
      ['one', 'two'].map((name) => ({
        name,
        serverId: name,
        transport: 'stdio',
        command: 'start',
        enabled: false,
        credentialConfigured: false,
        credentialMissing: false,
        envKeys: [],
        headerNames: [],
      })),
    updateMcpServer: vi.fn().mockResolvedValue(false),
  }
  vi.stubGlobal('cclinkStudio', { agent })
  await act(async () =>
    root.render(<AgentCapabilitiesSettings settings={DEFAULT_SETTINGS} updateSettings={vi.fn()} />),
  )
  expect(host.querySelector('[data-server] [role=switch]')).toBeNull()
  await click('编辑')
  const name = host.querySelector<HTMLInputElement>('.agent-mcp-form input')!
  input(name, 'changed')
  await act(async () =>
    host.querySelectorAll<HTMLButtonElement>('[data-server=two] button')[1].click(),
  )
  expect(button('放弃草稿')).toBeTruthy()
  await click('删除')
  expect(button('放弃草稿')).toBeUndefined()
  expect(button('确认删除')).toBeTruthy()
  await click('复制')
  expect(button('确认删除')).toBeUndefined()
  await click('保存')
  expect(host.querySelector('[role=alert]')?.textContent).toContain('保存失败')
  expect(button('保存').matches(':disabled')).toBe(false)
  expect(name.value).toBe('changed')
  expect(button('确认复制')).toBeUndefined()
})

import { useSettingsStore } from '../../stores/settings-store'
it('新预设只定位一次，切换下一句建议失败后焦点仍在当前开关', async () => {
  const agent = {
    getCapabilities: async () => [],
    listToolModules: async () => [],
    listMcpServers: async () => [
      { name: 'docs', transport: 'http', url: 'https://mcp.context7.com/mcp' },
    ],
  }
  vi.stubGlobal('cclinkStudio', { agent })
  useSettingsStore.setState({ updateSettings: async () => false })
  await act(async () =>
    root.render(
      <AgentCapabilitiesSettings
        request={{ preset: 'context7' }}
        settings={DEFAULT_SETTINGS}
        updateSettings={vi.fn()}
      />,
    ),
  )
  expect(document.activeElement).toBe(host.querySelector('[data-server=docs]'))
  const toggle = host.querySelector<HTMLButtonElement>('[aria-label="下一句建议"]')!
  toggle.focus()
  await act(async () => toggle.click())
  expect(host.textContent).toContain('设置未保存')
  expect(document.activeElement).toBe(toggle)
})
it('刷新失败仍可查看上次的服务，不得用旧配置提交', async () => {
  const agent = {
    getCapabilities: async () => [],
    listToolModules: async () => [],
    listMcpServers: vi
      .fn()
      .mockResolvedValueOnce([{ name: 'retained', transport: 'stdio', command: 'start' }])
      .mockRejectedValue(Error('暂时离线')),
  }
  vi.stubGlobal('cclinkStudio', { agent })
  await act(async () =>
    root.render(<AgentCapabilitiesSettings settings={DEFAULT_SETTINGS} updateSettings={vi.fn()} />),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('[title=刷新运行状态]')!.click())
  expect(host.textContent).toContain('暂时离线')
  expect(host.textContent).toContain('retained')
  expect(button('编辑').matches(':disabled')).toBe(true)
})

import { DEFAULT_POLICY } from '@shared/web-search/web-search-types'
it('联网搜索保存前重读，只改当前开关，读取失败不提交旧配置', async () => {
  const base = {
    state: 'ready',
    enabled: true,
    monthlyLimit: 100,
    keySource: 'agent',
    resultCount: 5,
    policy: DEFAULT_POLICY,
    providers: [],
    agentKeyAvailable: true,
    ownKeyConfigured: false,
    usage: { month: '2026-12', search: 0, fetch: 0, failed: 0 },
    backends: { codex: true, agy: false, claudeCode: false },
  }
  const fresh = { ...base, monthlyLimit: 250, backends: { ...base.backends, agy: true } }
  const getStatus = vi
    .fn()
    .mockResolvedValueOnce({ success: true, data: base })
    .mockResolvedValueOnce({ success: false, error: '刷新联网配置失败' })
    .mockResolvedValue({ success: true, data: fresh })
  const saveSettings = vi.fn(async (data) => ({ success: true, data: { ...fresh, ...data } }))
  const agent = {
    getCapabilities: async () => [],
    listToolModules: async () => [
      { id: 'web-search', label: '联网', tools: [], toolCount: 0, enabled: true },
    ],
    listMcpServers: async () => [],
  }
  vi.stubGlobal('cclinkStudio', { agent, webSearch: { getStatus, saveSettings } })
  await act(async () =>
    root.render(<AgentCapabilitiesSettings settings={DEFAULT_SETTINGS} updateSettings={vi.fn()} />),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('[title="展开工具列表"]')!.click())
  const toggle = host.querySelector<HTMLButtonElement>('[aria-label=Codex]')!
  await act(async () => toggle.click())
  expect(host.textContent).toContain('刷新联网配置失败')
  expect(saveSettings).not.toHaveBeenCalled()
  await act(async () => toggle.click())
  expect(saveSettings).toHaveBeenCalledWith(
    expect.objectContaining({
      monthlyLimit: 250,
      backends: { codex: false, agy: true, claudeCode: false },
    }),
  )
  expect(host.querySelector('[aria-label="agy"]')?.getAttribute('aria-checked')).toBe('true')
  let resume!: () => void
  getStatus.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resume = () => resolve({ success: true, data: base })
      }),
  )
  await act(async () => toggle.click())
  await act(async () => root.render(<p>其他栏目</p>))
  await act(async () => resume())
  expect(saveSettings).toHaveBeenCalledTimes(1)
})

it.each(['放弃草稿', '保存', '确认删除', '确认复制'])(
  'MCP %s 前重新识别同名替换，保留原草稿',
  async (label) => {
    const servers = ['one', 'two'].map((name) => ({
      name,
      serverId: name,
      transport: 'stdio',
      command: 'start',
      enabled: false,
      credentialConfigured: false,
      credentialMissing: false,
      envKeys: [],
      headerNames: [],
    }))
    const write = vi.fn(async () => true)
    vi.stubGlobal('cclinkStudio', {
      agent: {
        getCapabilities: async () => [],
        listToolModules: async () => [],
        listMcpServers: async () => servers.map((s) => ({ ...s })),
        updateMcpServer: write,
        removeMcpServer: write,
        copyMcpServer: write,
      },
    })
    await act(async () =>
      root.render(
        <AgentCapabilitiesSettings settings={DEFAULT_SETTINGS} updateSettings={vi.fn()} />,
      ),
    )
    await click('编辑')
    input(host.querySelector('.agent-mcp-form input')!, 'draft')
    if (label === '放弃草稿')
      await act(async () =>
        host.querySelectorAll<HTMLButtonElement>('[data-server=two] button')[1].click(),
      )
    if (label.startsWith('确认')) await click(label.slice(2))
    const i = label === '放弃草稿' ? 1 : 0
    servers[i] = {
      ...servers[i],
      serverId: label === '保存' ? servers[i].serverId : 'replacement',
      command: 'new',
    }
    await click(label)
    expect(write).not.toHaveBeenCalled()
    expect(host.querySelector('[role=alert]')?.textContent).toContain('重新选择')
    expect(host.querySelector<HTMLInputElement>('.agent-mcp-form input')?.value).toBe('draft')
  },
)
