// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TechDailySettingsSection } from './TechDailySettingsSection'

const openTab = vi.fn()
vi.mock('../../stores/tab-store', () => ({ useTabStore: { getState: () => ({ openTab }) } }))
const workspaceRef = { kind: 'local' as const, path: '/personal' }
const ok = (data: unknown) => ({ success: true, data })
const settings = {
  enabled: true,
  search_provider: 'web_search',
  generate_at: '06:10',
  catch_up: true,
  freshness_days: 3,
  keep_undated: true,
  results_per_query: 8,
  daily_call_limit: 5,
  domains: [],
  exclude_keywords: [],
}
const snapshot = {
  settings,
  status: 'saved',
  filePath: '科技日报/设置.yaml',
  revision: 'v1',
  queryCount: 9,
}
const today = new Date()
today.setHours(9, 25, 0, 0)
const status = {
  provider: settings.search_provider,
  dailyCallLimit: settings.daily_call_limit,
  ready: true,
  providers: {
    web_search: { ready: true, route: 'Exa → DeepSeek · 跳过 You.com HTTP 429' },
    searxng: { ready: true },
  },
  nextAuto: { at: today.toISOString(), trigger: 'scheduled' },
  callsToday: 0,
}
const api = {
  getSettings: vi.fn(),
  getStatus: vi.fn(),
  getSearxng: vi.fn(),
  saveSettings: vi.fn(),
  collect: vi.fn(),
  testSearxng: vi.fn(),
  saveSearxng: vi.fn(),
}
let node: HTMLDivElement
let root: ReturnType<typeof createRoot>
const render = () =>
  act(async () => root.render(<TechDailySettingsSection workspaceRef={workspaceRef} />))
const details = () => node.querySelector<HTMLDetailsElement>('details[aria-label="科技日报设置"]')!
const summary = () => details().querySelector('summary')!
const toggle = () => act(async () => summary().click())
const button = (name: string) =>
  [...node.querySelectorAll('button')].find((b) => b.textContent === name)!
const field = (name: string) => node.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!
const click = (name: string) => act(async () => (field(name) ?? button(name)).click())
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', { techDaily: api })
  vi.resetAllMocks()
  api.getSettings.mockResolvedValue(ok(snapshot))
  api.getStatus.mockResolvedValue(ok(status))
  api.getSearxng.mockResolvedValue(ok({ engines: ['bing'], baseUrl: 'https://search.example' }))
  node = document.createElement('div')
  root = createRoot(node)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it('uses a native summary, preserves drafts and reports the effective defaults without rereading', async () => {
  api.getSettings.mockResolvedValue(ok({ ...snapshot, status: 'missing' }))
  await render()
  expect(details().open).toBe(false)
  expect(details().firstElementChild).toBe(summary())
  expect(summary().querySelector('button,input')).toBeNull()
  const initial = summary().textContent
  expect(initial).toContain('已启用')
  expect(initial).toContain('跟随 Studio 联网搜索')
  expect(initial).toContain('下一次：今天 09:25')
  await toggle()
  expect(details().open).toBe(true)
  await click('开启科技日报')
  await click('使用 SearXNG 远程服务')
  await toggle()
  await toggle()
  expect(summary().textContent).toBe(initial)
  expect(field('开启科技日报').checked).toBe(false)
  expect(field('使用 SearXNG 远程服务').checked).toBe(true)
  expect(button('试采一轮').disabled).toBe(true)
  for (const fn of [api.getSettings, api.getStatus, api.getSearxng])
    expect(fn).toHaveBeenCalledOnce()
})

it('separates disabled, not-ready and catch-up scheduling from provider readiness', async () => {
  api.getSettings.mockResolvedValueOnce(
    ok({ ...snapshot, settings: { ...settings, enabled: false } }),
  )
  api.getStatus.mockResolvedValueOnce(ok({ ...status, nextAuto: undefined, autoOff: 'disabled' }))
  await render()
  expect(summary().querySelector('.workspace-settings-badge')!.textContent).toBe('未启用')
  expect(summary().querySelector('.warn')).toBeNull()
  expect(summary().textContent).toContain('跟随 Studio 联网搜索')
  expect(summary().textContent).not.toContain('09:25')
  await toggle()
  api.getStatus.mockResolvedValueOnce(ok({ ...status, nextAuto: undefined, autoOff: 'not-ready' }))
  await click('重新读取')
  expect(summary().textContent).toContain('自动生成尚未就绪')
  expect(summary().textContent).not.toContain('06:10')
  api.getStatus.mockResolvedValueOnce(
    ok({ ...status, ready: false, nextAuto: { ...status.nextAuto, trigger: 'catch-up' } }),
  )
  await click('重新读取')
  expect(summary().textContent).toContain('今天 09:25 补生成今天的')
  expect(button('试采一轮').disabled).toBe(true)
})

it('opens invalid settings without claiming the fallback is active', async () => {
  api.getSettings.mockResolvedValueOnce(ok({ ...snapshot, status: 'invalid', error: '解析失败' }))
  await render()
  expect(details().open).toBe(true)
  expect(summary().textContent).toContain('设置无效')
  expect(summary().textContent).not.toMatch(/已启用|跟随 Studio 联网搜索|09:25/)
  expect(node.querySelector('[role=alert]')!.textContent).toContain('解析失败')
  expect(button('保存科技日报设置').disabled).toBe(true)
})
it('opens on an initial read failure', async () => {
  api.getSearxng.mockRejectedValueOnce(Error('读取失败'))
  await render()
  expect(details().open).toBe(true)
  expect(node.querySelector('[role=alert]')!.textContent).toBe('读取失败')
})

it('retries save with revision and never pairs a saved provider with stale scheduling', async () => {
  await render()
  await toggle()
  await click('使用 SearXNG 远程服务')
  api.testSearxng.mockResolvedValueOnce(
    ok({
      ok: true,
      message: '连接成功',
      query: 'AI',
      durationMs: 500,
      engines: {},
      sample: [],
      testedAt: today.toISOString(),
    }),
  )
  await click('测试连接')
  expect(node.textContent).toContain('连接成功')
  api.saveSettings.mockResolvedValueOnce({ success: false, error: '写入失败' })
  await click('保存科技日报设置')
  expect(button('保存科技日报设置').disabled).toBe(false)
  expect(node.querySelector('[role=alert]')!.textContent).toBe('写入失败')
  expect(summary().textContent).toContain('跟随 Studio 联网搜索')
  api.saveSettings.mockResolvedValueOnce(
    ok({ ...snapshot, revision: 'v2', settings: { ...settings, search_provider: 'searxng' } }),
  )
  api.getStatus.mockRejectedValueOnce(Error('状态读取失败'))
  await click('保存科技日报设置')
  expect(api.saveSettings).toHaveBeenLastCalledWith({
    workspacePath: workspaceRef.path,
    revision: 'v1',
    options: expect.objectContaining({ search_provider: 'searxng' }),
  })
  expect(summary().textContent).toContain('SearXNG')
  expect(summary().textContent).not.toContain('09:25')
  expect(button('试采一轮').disabled).toBe(true)
  expect(button('重新读取').disabled).toBe(false)
  expect(node.querySelector('[role=alert]')!.textContent).toBe('状态读取失败')
})

it('confirms trial cost, keeps all 11 columns and preserves nested samples on reopen', async () => {
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
  vi.stubGlobal('confirm', confirm)
  await render()
  await toggle()
  await click('试采一轮')
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('最多搜索 5 个词'))
  expect(api.collect).not.toHaveBeenCalled()
  api.collect.mockResolvedValueOnce(
    ok({
      provider: 'web_search',
      requests: 1,
      durationMs: 1000,
      articles: 1,
      dated: 1,
      inserted: 1,
      updated: 0,
      mergedAcrossDomains: 0,
      domains: [
        {
          id: 'a',
          name: '技术',
          requests: 1,
          raw: 1,
          denied: 0,
          invalid: 0,
          engineRejected: 0,
          excluded: 0,
          stale: 0,
          guarded: 0,
          mergedInDomain: 0,
          kept: 1,
          undated: 0,
        },
      ],
      samples: [{ url: 'https://example.com', title: '测试样本', domain: 'a' }],
    }),
  )
  await click('试采一轮')
  expect(api.collect).toHaveBeenCalledExactlyOnceWith({
    workspacePath: workspaceRef.path,
    revision: 'v1',
  })
  const result = node.querySelector('[aria-label="试采结果"]')!
  expect(result.querySelectorAll('.techdaily-table-wrap th')).toHaveLength(11)
  expect(result.querySelector('th:last-child')!.textContent).toBe('无日期')
  expect(result.querySelectorAll('td')).toHaveLength(11)
  await act(async () => result.querySelector('summary')!.click())
  await toggle()
  await toggle()
  expect(node.querySelector('.techdaily-collect details[open] a')!.textContent).toBe('测试样本')
  expect(api.getStatus).toHaveBeenCalledTimes(2)
})

it('updates the summary and unlocks trial collection only after the save and status refresh', async () => {
  await render()
  await toggle()
  await click('使用 SearXNG 远程服务')
  expect(button('试采一轮').disabled).toBe(true)
  expect(node.textContent).toContain('修改尚未保存，生成时仍使用「跟随 Studio 联网搜索」')
  api.saveSettings.mockResolvedValueOnce(
    ok({ ...snapshot, revision: 'v2', settings: { ...settings, search_provider: 'searxng' } }),
  )
  api.getStatus.mockResolvedValueOnce(
    ok({ ...status, provider: 'searxng', nextAuto: undefined, autoOff: 'not-ready' }),
  )
  await click('保存科技日报设置')
  expect(button('试采一轮').disabled).toBe(false)
  expect(node.textContent).toContain('已保存到 科技日报/设置.yaml')
  expect(node.textContent).not.toContain('修改尚未保存')
  await toggle()
  expect(summary().textContent).toContain('SearXNG')
  expect(summary().textContent).toContain('自动生成尚未就绪')
  expect(api.getSettings).toHaveBeenCalledOnce()
})

const trialResult = {
  provider: 'web_search',
  requests: 1,
  durationMs: 100,
  articles: 0,
  dated: 0,
  inserted: 0,
  updated: 0,
  mergedAcrossDomains: 0,
  domains: [],
  samples: [],
}
const connectionResult = {
  message: '连接失败',
  query: 'AI',
  durationMs: 100,
  engines: {},
  sample: [],
  testedAt: today.toISOString(),
}

it.each(['试采一轮', '测试连接'])(
  'reveals only newly returned failures after collapsing during %s',
  async (action) => {
    vi.stubGlobal('confirm', () => true)
    const trial = action === '试采一轮'
    const request = trial ? api.collect : api.testSearxng
    await render()
    await toggle()
    if (!trial) await click('使用 SearXNG 远程服务')
    for (const failed of [true, false]) {
      let finish!: () => void
      const result = trial
        ? { ...trialResult, stoppedReason: failed ? '全部搜索失败' : undefined }
        : { ...connectionResult, ok: !failed, message: failed ? '连接失败' : '连接成功' }
      request.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(ok(result))
          }),
      )
      await click(action)
      await toggle()
      expect(details().open).toBe(false)
      await act(async () => finish())
      expect(details().open).toBe(failed)
      if (failed) {
        expect(details().textContent).toContain(trial ? '全部搜索失败' : '连接失败')
        await toggle()
        await render()
        expect(details().open).toBe(false)
        await toggle()
      }
    }
  },
)

it.each([
  { provider: 'searxng', autoOff: 'disabled', nextAuto: undefined },
  { provider: 'searxng' },
  { autoOff: 'disabled', nextAuto: undefined },
  { autoOff: 'invalid-settings', nextAuto: undefined },
  { dailyCallLimit: 3 },
])('reports inconsistent status %j without rereading over an edited draft', async (change) => {
  vi.stubGlobal('confirm', () => true)
  await render()
  await toggle()
  let finish!: () => void
  api.collect.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(ok(trialResult))
      }),
  )
  api.getStatus.mockResolvedValueOnce(ok({ ...status, ...change }))
  await click('试采一轮')
  await click('保留无日期的结果')
  await act(async () => finish())
  expect(summary().textContent).not.toMatch(/已启用|跟随 Studio 联网搜索|尚未就绪|09:25/)
  expect(summary().textContent).toContain('重新读取')
  expect(field('保留无日期的结果').checked).toBe(false)
  expect(api.getSettings).toHaveBeenCalledOnce()
  expect(api.getStatus).toHaveBeenCalledTimes(2)
})

it('flags a disabled snapshot with an active schedule separately from the disabled badge', async () => {
  api.getSettings.mockResolvedValueOnce(
    ok({ ...snapshot, settings: { ...settings, enabled: false } }),
  )
  await render()
  expect(summary().querySelector('.warn')!.textContent).toContain('重新读取')
  expect(summary().textContent).not.toContain('09:25')
})

function pendingReply() {
  let finish!: (result: unknown) => void
  const promise = new Promise((resolve) => {
    finish = resolve
  })
  return { promise, finish }
}

it('ignores a late full read after saving new settings and refreshing their schedule', async () => {
  await render()
  await toggle()
  const old = pendingReply()
  api.getSearxng.mockReturnValueOnce(old.promise)
  await click('重新读取')
  await click('使用 SearXNG 远程服务')
  const at = new Date(today)
  at.setHours(16, 45)
  api.saveSettings.mockResolvedValueOnce(
    ok({
      ...snapshot,
      revision: 'v2',
      settings: { ...settings, search_provider: 'searxng', generate_at: '16:45' },
    }),
  )
  api.getStatus.mockResolvedValueOnce(
    ok({ ...status, provider: 'searxng', nextAuto: { ...status.nextAuto, at: at.toISOString() } }),
  )
  await click('保存科技日报设置')
  await toggle()
  await act(async () => old.finish(ok({ engines: ['old'] })))
  expect(summary().textContent).toContain('SearXNG')
  expect(summary().textContent).toContain('16:45')
  expect(field('每天生成时间').value).toBe('16:45')
  expect(field('使用 SearXNG 远程服务').checked).toBe(true)
  expect(details().open).toBe(false)
})

it.each([true, false])(
  'only the latest reread may return data or errors (older success: %s)',
  async (success) => {
    await render()
    await toggle()
    const old = pendingReply()
    api.getStatus.mockReturnValueOnce(old.promise)
    await click('重新读取')
    api.getSearxng.mockResolvedValueOnce(ok({ engines: ['new'], baseUrl: 'https://new.example' }))
    await click('重新读取')
    await click('使用 SearXNG 远程服务')
    await toggle()
    await act(async () => old.finish(success ? ok(status) : { success: false, error: '过期错误' }))
    expect(details().open).toBe(false)
    expect(node.textContent).not.toContain('过期错误')
    expect(summary().textContent).toContain('09:25')
    expect(field('SearXNG 服务地址')?.value).toBe('https://new.example')
  },
)

it('keeps web search settings usable during a status refresh and after its failure, until recovery', async () => {
  vi.stubGlobal('confirm', () => true)
  await render()
  await toggle()
  await click('打开联网搜索设置')
  expect(openTab).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ settingsSection: 'connections:web-search' }),
  )
  const pending = pendingReply()
  api.collect.mockResolvedValueOnce(ok(trialResult))
  api.getStatus.mockReturnValueOnce(pending.promise)
  await click('试采一轮')
  expect(summary().textContent).toContain('正在读取状态')
  expect(details().textContent).not.toMatch(/09:25|自动生成尚未就绪/)
  await click('打开联网搜索设置')
  await act(async () => pending.finish({ success: false, error: '调度服务不可用' }))
  expect(summary().textContent).toContain('状态读取失败')
  expect(node.textContent).toContain('渠道状态读取失败')
  expect(details().textContent).not.toMatch(/09:25|自动生成尚未就绪|本机 Agent 启动后开始计时/)
  expect(node.querySelector('[role=alert]')!.textContent).toContain('调度服务不可用')
  expect(button('试采一轮').disabled).toBe(true)
  await click('打开联网搜索设置')
  expect(openTab).toHaveBeenCalledTimes(3)
  expect(openTab).toHaveBeenLastCalledWith(
    expect.objectContaining({ settingsSection: 'connections:web-search' }),
  )
  await click('重新读取')
  expect(summary().textContent).toContain('09:25')
  expect(button('试采一轮').disabled).toBe(false)
})

it.each([ok({ ...connectionResult, ok: false }), { success: false, error: '连接测试失败' }])(
  'does not expand on a failed SearXNG test after switching back to Studio: %j',
  async (reply) => {
    await render()
    await toggle()
    await click('使用 SearXNG 远程服务')
    const pending = pendingReply()
    api.testSearxng.mockReturnValueOnce(pending.promise)
    await click('测试连接')
    await click('跟随 Studio 联网搜索')
    await toggle()
    await act(async () => pending.finish(reply))
    expect(details().open).toBe(false)
    expect(field('跟随 Studio 联网搜索').checked).toBe(true)
  },
)

it('uses Studio before first save and confirms the real route and budget without a DeepSeek estimate', async () => {
  api.getSettings.mockResolvedValueOnce(ok({ ...snapshot, status: 'missing', revision: null }))
  await render()
  await toggle()
  expect(field('跟随 Studio 联网搜索').checked).toBe(true)
  expect(button('试采一轮').disabled).toBe(true)
  expect(node.querySelectorAll('input[name="techdaily-provider"]')).toHaveLength(2)
  expect(node.textContent).toContain('自动和手动生成默认跟随 Studio 联网搜索')
  expect(node.textContent).not.toContain('旧版兼容')
  expect(node.textContent).toContain('跳过 You.com HTTP 429')
  api.saveSettings.mockResolvedValueOnce(
    ok({ ...snapshot, settings: { ...settings, search_provider: 'web_search' } }),
  )
  api.getStatus.mockResolvedValueOnce(ok({ ...status, provider: 'web_search' }))
  await click('保存科技日报设置')
  const confirm = vi.fn(() => false)
  vi.stubGlobal('confirm', confirm)
  await click('试采一轮')
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('单轮最多 5 次上游请求'))
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Exa → DeepSeek'))
  expect(confirm).not.toHaveBeenCalledWith(expect.stringContaining('$'))
})
