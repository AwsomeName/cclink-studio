// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import {
  renderReminder,
  type ReminderDocument,
  type ReminderView,
} from '@shared/scheduled-task/reminder'
import { ReminderPanel } from './ReminderPanel'
import { ReminderFromReply } from './ReminderForm'
import { request, useReminderFocus } from './reminder-navigation'

vi.mock('../../stores/settings-store', () => ({
  useSettingsStore: (sel: (s: unknown) => unknown) => sel({ settings: {} }),
}))
vi.mock('../../stores/app-page-store', () => ({ useAppPageStore: {} }))
vi.mock('../workspace-open/diary-ai', () => ({ askAi: vi.fn() }))
vi.mock('./reminder-navigation', async () => ({
  useReminderFocus: (await import('zustand')).create(() => ({ version: 0 })),
  request: vi.fn(),
}))
let root: ReturnType<typeof createRoot>
let node: HTMLDivElement
let item: ReminderView
const a = { id: 'a', rule: '每天 10:30', text: '喝水' },
  b = { id: 'b', rule: '每天 11:30', text: '午餐' }
const click = async (label: string) => {
  const button = Array.from(node.querySelectorAll('button')).find((x) => x.textContent === label)!
  await act(async () => button.click())
}
beforeEach(async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  node = document.createElement('div')
  root = createRoot(node)
  const doc: ReminderDocument = {
    title: '日程',
    id: crypto.randomUUID(),
    cclink: 'reminder/1',
    timezone: 'Asia/Shanghai',
    rows: [a, b],
  }
  item = {
    scope: '/work',
    file: doc.id + '.reminder.md',
    doc,
    raw: renderReminder(doc),
    revision: 'a'.repeat(64),
    enabled: true,
    upcoming: [],
  }
  useReminderFocus.setState({ target: undefined, version: 0 })
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async () => ({
      ok: true,
      items: [item],
      projects: ['/work', '/other'],
      issues: [],
    }))
  await act(async () => root.render(<ReminderPanel />))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
it.each(['移除此项', '移除计划'])(
  'invalidates %s when another writer updates the file',
  async (label) => {
    await click(label)
    expect(node.textContent).toContain('确认移除')
    const doc = { ...item.doc!, rows: [b] }
    item = { ...item, doc, raw: renderReminder(doc), revision: 'b'.repeat(64) }
    await act(async () => {
      useReminderFocus.setState({ version: 1 })
    })
    expect(node.textContent).not.toContain('确认移除')
    expect(node.textContent).not.toContain('undefined')
    expect(node.textContent).toContain('午餐')
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'remove' }))
  },
)
it('removes a row by saving the original revision, never by deleting the document', async () => {
  await click('移除此项')
  await click('确认移除')
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'save',
      revision: item.revision,
      raw: renderReminder({ ...item.doc!, rows: [b] }),
    }),
  )
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'remove' }))
})
it('retains draft, revision and Agent edit guard across notification navigation and remount', async () => {
  await click('打开文档')
  const input = node.querySelector('textarea')!
  const draft = item.raw + '草稿内容'
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, draft)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(input.value).toBe(draft)
  await act(async () => {
    useReminderFocus.setState({
      target: { scope: '/other', file: 'other.reminder.md', row: 'x', kind: 'plan' },
    })
  })
  expect(node.querySelector('textarea')).toBeNull()
  expect(request).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: 'editing', value: false }),
  )
  await act(async () => root.render(null))
  const revision = item.revision
  item = { ...item, revision: 'b'.repeat(64) }
  await act(async () => root.render(<ReminderPanel project="/work" />))
  expect(node.querySelector('textarea')?.value).toBe(draft)
  await click('保存文档')
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'save', revision, raw: draft }),
  )
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: 'editing', value: false }))
})

it('renders grouped preferences above plans, shows test notice bar, and toggles troubleshoot', async () => {
  const html = node.innerHTML
  expect(html.indexOf('通知偏好')).toBeGreaterThan(-1)
  expect(html.indexOf('通知偏好')).toBeLessThan(html.indexOf('提醒计划'))
  expect(node.textContent).toContain('提醒计划触发')
  expect(node.textContent).toContain('Agent 与 Bot 通知')
  expect(node.textContent).toContain('显示通知正文')
  expect(node.querySelector('.rem-troubleshoot-box')).toBeNull()

  vi.mocked(request).mockResolvedValueOnce({ ok: true, items: [], projects: [], issues: [] })
  await click('发送测试通知')
  expect(node.querySelector('.rem-notice-bar')?.textContent).toContain('已发送测试桌面通知')

  await click('收不到通知？查看排查')
  expect(node.querySelector('.rem-troubleshoot-box')?.textContent).toContain('Mac 系统设置 → 通知')
})

it('renders a single create button in empty state and hides preferences in project mode', async () => {
  vi.mocked(request).mockResolvedValue({ ok: true, items: [], projects: ['/work'], issues: [] })
  await act(async () => {
    useReminderFocus.setState((s) => ({ version: s.version + 1 }))
  })
  const createButtons = Array.from(node.querySelectorAll('button')).filter(
    (b) => b.textContent?.trim() === '新建提醒',
  )
  expect(createButtons).toHaveLength(1)
  expect(node.querySelector('.rem-empty-card')).not.toBeNull()

  await act(async () => root.render(<ReminderPanel project="/work" />))
  expect(node.textContent).not.toContain('通知偏好')
  expect(node.querySelector('.rem-page-header')).toBeNull()
})

it('distinguishes filtered-empty state, prefills scope in create form, and styles reply button', async () => {
  const select = node.querySelector<HTMLSelectElement>('select[aria-label="按归属筛选"]')!
  await act(async () => {
    select.value = '/other'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(node.textContent).toContain('当前归属下暂无提醒计划')
  expect(node.textContent).toContain('查看全部归属')

  await click('新建提醒')
  // 表单展开时头部不重复展示“新建提醒”按钮，且默认归属继承当前筛选项目
  const createButtons = Array.from(node.querySelectorAll('button')).filter(
    (b) => b.textContent?.trim() === '新建提醒',
  )
  expect(createButtons).toHaveLength(0)
  const formSelect = node.querySelector<HTMLSelectElement>('.rem-form-card select')!
  expect(formSelect.value).toBe('/other')

  await act(async () => root.render(<ReminderFromReply text={'| 09:30 | 晨会 |'} />))
  const replyBtn = node.querySelector('button')
  expect(replyBtn?.className).toContain('rem-btn')
})

it('keeps scope filter select in sync when notification targets an unlisted project', async () => {
  await act(async () => {
    useReminderFocus.setState({
      version: 2,
      target: { kind: 'plan', scope: '/archived-project', file: 'old.reminder.md', row: '1' },
    })
  })
  const select = node.querySelector<HTMLSelectElement>('select[aria-label="按归属筛选"]')!
  expect(select.value).toBe('/archived-project')
  expect(select.selectedOptions[0]?.textContent).toContain('archived-project')
  expect(node.textContent).toContain('当前归属下暂无提醒计划')
})

it('collapses empty project reminders when collapsible and expands on create or focus', async () => {
  vi.mocked(request).mockResolvedValue({ ok: true, items: [], projects: ['/work'], issues: [] })
  await act(async () => root.render(<ReminderPanel project="/work" collapsible />))
  expect(node.querySelector('details.workspace-settings-disclosure')).not.toBeNull()
  expect(node.textContent).toContain('项目提醒')
  expect(node.textContent).toContain('暂无本项目提醒')

  await click('新建提醒')
  expect(node.querySelector('details.workspace-settings-disclosure')).toBeNull()
  expect(node.querySelector('.rem-form-card')).not.toBeNull()

  await act(async () => root.render(<ReminderPanel key="focus" project="/work" collapsible />))
  expect(node.querySelector('details.workspace-settings-disclosure')).not.toBeNull()
  await act(async () => {
    useReminderFocus.setState({
      version: 3,
      target: { kind: 'plan', scope: '/work', file: 'a.reminder.md', row: '1' },
    })
  })
  expect(node.querySelector('details.workspace-settings-disclosure')).toBeNull()
})

it('keeps native summary and creation separate and supports opening and reclosing', async () => {
  vi.mocked(request).mockResolvedValue({ ok: true, items: [], projects: ['/work'], issues: [] })
  await act(async () => root.render(<ReminderPanel project="/work" collapsible />))
  const details = node.querySelector('details')!
  const summary = details.querySelector('summary')!
  expect(summary.querySelector('button')).toBeNull()
  await act(async () => summary.click())
  expect(details.open).toBe(true)
  await act(async () => summary.click())
  expect(details.open).toBe(false)
  await click('新建提醒')
  expect(node.querySelector('.rem-form-card')).not.toBeNull()
})

it('keeps loading, errors, issues and orphaned in-memory drafts visible', async () => {
  await click('打开文档')
  vi.mocked(request).mockResolvedValue({ ok: true, items: [], projects: ['/work'], issues: [] })
  await act(async () => root.render(<ReminderPanel project="/work" collapsible />))
  expect(node.querySelector('details')).toBeNull()
  expect(node.textContent).toContain('未保存的提醒草稿')
  vi.mocked(request).mockResolvedValueOnce({
    ok: true,
    items: [],
    projects: [],
    issues: ['计划损坏'],
  })
  await act(async () => root.render(<ReminderPanel project="/issues" collapsible />))
  expect(node.querySelector('[role=alert]')?.textContent).toContain('计划损坏')
  vi.mocked(request).mockRejectedValueOnce(Error('读取失败'))
  await act(async () => root.render(<ReminderPanel project="/error" collapsible />))
  expect(node.querySelector('[role=alert]')?.textContent).toContain('读取失败')
  vi.mocked(request).mockReturnValueOnce(new Promise(() => {}))
  await act(async () => root.render(<ReminderPanel project="/loading" collapsible />))
  expect(node.querySelector('[role=status]')?.textContent).toContain('正在读取')
  expect(node.querySelector('details')).toBeNull()
})
