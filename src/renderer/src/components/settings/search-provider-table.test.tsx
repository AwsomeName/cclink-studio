// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_POLICY,
  SEARCH_IDS,
  type WebSearchStatus,
} from '@shared/web-search/web-search-types'
import { SearchProviderTable } from './search-provider-table'
import { WebSearchConnectionForm } from './web-search-settings'

const usage = { month: '2027-01', search: 3000, fetch: 10, failed: 15, bySource: {} }
const baseStatus: WebSearchStatus = {
  usage,
  monthlyLimit: 5000,
  policy: DEFAULT_POLICY,
  providers: SEARCH_IDS.map((id) => ({ id, enabled: false, configured: false, keyless: false })),
  state: 'disabled',
  enabled: false,
  keySource: 'own',
  agentKeyAvailable: false,
  ownKeyConfigured: false,
  resultCount: 10,
  backends: { codex: true, claudeCode: false, owner: true },
}

const noop = vi.fn(async () => undefined)
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', {
    webSearch: {
      saveSettings: vi.fn(async () => ({ success: true })),
      verify: vi.fn(async () => ({ success: true, data: { success: true, message: 'ok' } })),
      provider: vi.fn(async () => ({ success: true })),
    },
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('SearchProviderTable', () => {
  const renderTable = async (snapshot = baseStatus, failed = false) => {
    await act(async () =>
      root.render(
        <SearchProviderTable
          status={snapshot}
          order={snapshot.policy.order}
          move={noop}
          accountPicker={null}
          accountActions={null}
          failed={failed}
          refresh={noop}
          setMode={noop}
          keysByProvider={{}}
          setKeys={noop}
          clearNotice={noop}
          busy=""
          dirty={false}
          managed={false}
          action={noop}
        />,
      ),
    )
  }

  it('shows single monthly usage column with search/fetch tooltip, omits history month switcher, and handles cap states', async () => {
    await renderTable()
    expect(host.querySelector('.ws-months')).toBeNull()
    const cells = Array.from(host.querySelectorAll('tbody td.ws-num'))
    expect(cells.map((c) => c.textContent)).toEqual(['—', '—', '—', '—', '3,010'])
    expect(cells[4].getAttribute('title')).toContain('搜索 3,000 次 · 读取 10 次')

    const footer = () => host.querySelector('tfoot')!.textContent
    expect(footer()).toContain('剩 1,990 次')

    await renderTable({ ...baseStatus, monthlyLimit: 3000 })
    expect(footer()).toContain('剩 0 次')
    expect(host.querySelector('progress')?.value).toBe(100)
    expect(host.querySelector('progress')?.className).toContain('is-full')

    await renderTable({ ...baseStatus, monthlyLimit: 0 })
    expect(footer()).toContain('不限次数')
    expect(host.querySelector('progress')).toBeNull()
  })

  it('shows retry button when usage status failed to load', async () => {
    const refresh = vi.fn()
    await act(async () =>
      root.render(
        <SearchProviderTable
          status={baseStatus}
          order={DEFAULT_POLICY.order}
          move={noop}
          accountPicker={null}
          accountActions={null}
          failed={true}
          refresh={refresh}
          setMode={noop}
          keysByProvider={{}}
          setKeys={noop}
          clearNotice={noop}
          busy=""
          dirty={false}
          managed={false}
          action={noop}
        />,
      ),
    )
    expect(host.querySelector('tfoot')?.textContent).toContain('用量读取失败')
    await act(async () => host.querySelector<HTMLButtonElement>('tfoot button')!.click())
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})

describe('WebSearchConnectionForm', () => {
  it('pins limit-reached alert with focus shortcut, removes duplicate Ask Agent drawer, and toggles concurrency field by strategy', async () => {
    const limitStatus: WebSearchStatus = {
      ...baseStatus,
      monthlyLimit: 3000,
      state: 'limit-reached',
      reason: '本月已达 3000 次上限',
      providers: baseStatus.providers.map((p) =>
        p.id === 'deepseek'
          ? { ...p, enabled: true, configured: true, verifiedAt: '2027-01-01' }
          : p,
      ),
    }

    await act(async () =>
      root.render(
        <WebSearchConnectionForm
          status={limitStatus}
          accountPicker={null}
          accountActions={null}
          searchFailed={false}
          managed={true}
          onChanged={noop}
          onBusyChange={noop}
          onDirtyChange={noop}
        />,
      ),
    )

    // 1. 置顶告警条与“调高上限”快捷聚焦
    expect(host.querySelector('.ws-top-alert')?.textContent).toContain('本月已达 3000 次上限')
    expect(host.textContent).not.toContain('问 Agent')
    expect(host.textContent).toContain('0 家可用')
    expect(host.querySelector('.ws-route-preview')?.textContent).toContain('暂停调用')

    const jumpBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '调高上限',
    )!
    await act(async () => {
      jumpBtn.click()
    })
    const limitInput = host.querySelector<HTMLInputElement>('input[type="number"]')!
    expect(document.activeElement).toBe(limitInput)

    // 2. 按序优先（默认）时不显示“并发上限”；切到“并发搜索”后才显示
    expect(host.textContent).not.toContain('并发上限')
    const parallelBtn = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.ws-strategies button'),
    ).find((b) => b.textContent?.includes('并发搜索'))!
    await act(async () => {
      parallelBtn.click()
    })
    expect(host.textContent).toContain('并发上限')

    // 3. 切回原策略后 dirty 自动清空（不再误锁表格验证与保存按钮）
    const priorityBtn = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.ws-strategies button'),
    ).find((b) => b.textContent?.includes('按序优先'))!
    await act(async () => {
      priorityBtn.click()
    })
    const saveBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === '保存全局设置',
    )!
    expect(saveBtn.disabled).toBe(true)
  })

  it('does not show false no-provider warning when single strategy selects an unverified channel while another channel is ready, and keeps popover open for data-keep-popover buttons', async () => {
    const readyStatus: WebSearchStatus = {
      ...baseStatus,
      state: 'ready',
      enabled: true,
      policy: { ...DEFAULT_POLICY, strategy: 'single', single: 'tavily' },
      providers: baseStatus.providers.map((p) =>
        p.id === 'deepseek'
          ? { ...p, enabled: true, configured: true, verifiedAt: '2027-01-01' }
          : p,
      ),
    }

    await act(async () =>
      root.render(
        <WebSearchConnectionForm
          status={readyStatus}
          accountPicker={null}
          accountActions={
            <button type="button" data-keep-popover="true">
              解除搜索关联
            </button>
          }
          searchFailed={false}
          managed={true}
          onChanged={noop}
          onBusyChange={noop}
          onDirtyChange={noop}
        />,
      ),
    )

    expect(host.querySelector('.ws-top-alert')).toBeNull()
    expect(host.querySelector('.ws-route-preview')?.textContent).toContain(
      '仅用服务「Tavily」尚未验证或已停用',
    )

    const pop = host.querySelector(
      '[aria-label="DeepSeek 更多操作"] + .ws-pop',
    ) as HTMLDivElement & { hidePopover?: () => void }
    const hideSpy = vi.fn()
    pop.hidePopover = hideSpy
    const unlinkBtn = Array.from(pop.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === '解除搜索关联',
    )!
    await act(async () => {
      unlinkBtn.click()
    })
    expect(hideSpy).not.toHaveBeenCalled()
  })

  it('prunes draft cleanly when reverted so background status refreshes do not re-dirty, and ignores whitespace-only API key input', async () => {
    const onDirtyChange = vi.fn()
    const onAccountMenuClose = vi.fn()

    await act(async () =>
      root.render(
        <WebSearchConnectionForm
          status={baseStatus}
          accountPicker={null}
          accountActions={null}
          onAccountMenuClose={onAccountMenuClose}
          searchFailed={false}
          managed={true}
          onChanged={noop}
          onBusyChange={noop}
          onDirtyChange={onDirtyChange}
        />,
      ),
    )

    // 切到并发搜索再切回按序优先，同时修改默认结果数 -> policy 应被单独裁剪，不覆盖后台刷新的策略
    const parallelBtn = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.ws-strategies button'),
    ).find((b) => b.textContent?.includes('并发搜索'))!
    const priorityBtn = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.ws-strategies button'),
    ).find((b) => b.textContent?.includes('按序优先'))!
    const countSelect = Array.from(host.querySelectorAll<HTMLSelectElement>('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === '20'),
    )!
    await act(async () => {
      countSelect.value = '20'
      countSelect.dispatchEvent(new Event('change', { bubbles: true }))
      parallelBtn.click()
    })
    await act(async () => {
      priorityBtn.click()
    })

    // 模拟后台刷新带来新策略：未改动的 policy 应跟随最新状态，且改回默认结果数后完全恢复非脏态
    const refreshedStatus: WebSearchStatus = {
      ...baseStatus,
      policy: { ...DEFAULT_POLICY, strategy: 'agent' },
    }
    await act(async () =>
      root.render(
        <WebSearchConnectionForm
          status={refreshedStatus}
          accountPicker={null}
          accountActions={null}
          onAccountMenuClose={onAccountMenuClose}
          searchFailed={false}
          managed={true}
          onChanged={noop}
          onBusyChange={noop}
          onDirtyChange={onDirtyChange}
        />,
      ),
    )
    const agentBtn = Array.from(
      host.querySelectorAll<HTMLButtonElement>('.ws-strategies button'),
    ).find((b) => b.textContent?.includes('Agent 自选'))!
    expect(agentBtn.getAttribute('aria-pressed')).toBe('true')
    await act(async () => {
      countSelect.value = '10'
      countSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const saveBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === '保存全局设置',
    )!
    expect(saveBtn.disabled).toBe(true)

    // 仅输入空格到 Exa API Key 不应触发脏态
    onDirtyChange.mockClear()
    const exaInput = host.querySelector<HTMLInputElement>('input[aria-label="Exa API Key"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(exaInput, '   ')
      exaInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(onDirtyChange).not.toHaveBeenCalledWith(true)

    // Popover 原生 toggle closed 事件触发 onAccountMenuClose
    const pop = host.querySelector('[aria-label="DeepSeek 更多操作"] + .ws-pop')!
    const toggleEv = new Event('toggle')
    Object.defineProperty(toggleEv, 'newState', { value: 'closed' })
    await act(async () => {
      pop.dispatchEvent(toggleEv)
    })
    expect(onAccountMenuClose).toHaveBeenCalledTimes(1)
  })
})

it('keeps free ordering as a draft and avoids replacing a You.com key without confirmation', async () => {
  const snapshot: WebSearchStatus = {
    ...baseStatus,
    state: 'ready',
    enabled: true,
    policy: { ...DEFAULT_POLICY, order: [...SEARCH_IDS], single: 'deepseek' },
    providers: baseStatus.providers.map((r) => ({
      ...r,
      enabled: true,
      configured: true,
      verifiedAt: 'ok',
      cooldown: r.id === 'exa' ? { status: 429, until: Date.now() + 60000 } : undefined,
    })),
  }
  await act(async () =>
    root.render(
      <WebSearchConnectionForm
        status={snapshot}
        accountPicker={null}
        accountActions={null}
        searchFailed={false}
        managed
        onChanged={noop}
        onBusyChange={noop}
        onDirtyChange={noop}
      />,
    ),
  )
  const button = (name: string) =>
    Array.from(host.querySelectorAll('button')).find((b) => b.textContent === name)!
  expect(Array.from(host.querySelectorAll('.ws-tier'), (el) => el.textContent)).toEqual([
    '按量付费',
    '账户计费',
    '含免费额度',
    '含免费额度',
    '含免费额度',
  ])
  expect(host.querySelector('.ws-route-preview')!.textContent).toContain('跳过 · Exa HTTP 429')
  vi.mocked(window.cclinkStudio.webSearch.provider).mockResolvedValueOnce({
    success: false,
    error: '已取消切换连接',
  })
  const select = host.querySelector<HTMLSelectElement>('[aria-label="You.com 连接方式"]')!
  await act(async () => {
    select.value = 'free'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => button('验证并替换').click())
  expect(host.textContent).toContain('已取消切换连接')
  expect(window.cclinkStudio.webSearch.provider).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'verify', id: 'you', keyless: true }),
  )
  await act(async () => button('一键应用免费优先排序').click())
  expect(host.querySelector('tbody .ws-channel')?.textContent).toContain('You.com')
  expect(window.cclinkStudio.webSearch.saveSettings).not.toHaveBeenCalled()
  await act(async () => button('保存全局设置').click())
  expect(window.cclinkStudio.webSearch.saveSettings).toHaveBeenCalledWith(
    expect.objectContaining({ policy: { ...DEFAULT_POLICY, single: 'deepseek' } }),
  )
  expect(window.cclinkStudio.webSearch.provider).toHaveBeenCalledOnce()
})
