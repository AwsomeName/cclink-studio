// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import {
  DEFAULT_POLICY,
  SEARCH_IDS,
  type WebSearchStatus,
} from '@shared/web-search/web-search-types'
import { SearchProviderTable } from './search-provider-table'

const usage = { month: '2027-01', search: 3000, fetch: 10, failed: 15, bySource: {} }
const status: WebSearchStatus = {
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
const getUsage = vi.fn()
const history = {
  success: true,
  data: {
    ...usage,
    month: '2026-12',
    search: 5,
    fetch: 4,
    byProvider: { tavily: { search: 5, fetch: 4, failed: 1 } },
  },
}
const noop = vi.fn()
let host: HTMLDivElement
let root: Root
const render = async (snapshot = status) => {
  await act(async () =>
    root.render(
      <SearchProviderTable
        status={snapshot}
        order={DEFAULT_POLICY.order}
        move={noop}
        accountPicker={null}
        accountActions={null}
        failed={false}
        refresh={noop}
        agent={null}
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
const footer = () => host.querySelector('tfoot')!.textContent
const totals = () =>
  Array.from(host.querySelectorAll('tbody .ws-total'), (cell) => cell.textContent)
async function select(i: number) {
  await act(async () => host.querySelectorAll<HTMLButtonElement>('.ws-months button')[i].click())
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', { webSearch: { getUsage: getUsage.mockReset() } })
  host = document.createElement('div')
  root = createRoot(host)
  await render()
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
})
it('keeps legacy counts under DeepSeek and applies the cap once, including zero and over-limit cases', async () => {
  expect(totals()).toEqual(['3,010', '—', '—', '—', '—'])
  expect(footer()).toContain('剩 1,990 次')
  await render({ ...status, monthlyLimit: 3000 })
  expect(footer()).toContain('剩 0 次')
  expect(host.querySelector('progress')?.value).toBe(100)
  await render({ ...status, monthlyLimit: 0 })
  expect(footer()).toContain('不限次数')
  expect(host.querySelector('progress')).toBeNull()
  expect(getUsage).not.toHaveBeenCalled()
})
it('reads December across a year boundary and keeps unverified usage independent from the current cap', async () => {
  getUsage.mockResolvedValueOnce(history)
  await select(1)
  expect(getUsage).toHaveBeenCalledWith('2026-12')
  expect(totals()).toEqual(['—', '—', '9', '—', '—'])
  expect(footer()).not.toMatch(/上限|剩|重置/)
  await select(0)
  expect(footer()).toContain('剩 1,990 次')
})
it('ignores late history responses, distinguishes failure from no record and retries', async () => {
  let finish!: (value: typeof history) => void
  getUsage
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce({
      success: true,
      data: { month: '2026-12', search: 0, fetch: 0, failed: 0, bySource: {} },
    })
  await select(1)
  expect(footer()).toContain('正在读取')
  await select(0)
  await act(async () => finish(history))
  expect(footer()).toContain('剩 1,990 次')
  await select(1)
  expect(footer()).toContain('读取失败')
  await act(async () => host.querySelector<HTMLButtonElement>('tfoot button')!.click())
  expect(footer()).toContain('暂无记录')
  expect(totals()).toEqual(['—', '—', '—', '—', '—'])
})
