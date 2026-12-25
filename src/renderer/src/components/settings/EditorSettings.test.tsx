// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import type { AppSettings } from '@shared/ipc/settings'
import { useSettingsStore } from '../../stores/settings-store'
import { EditorSettings } from './EditorSettings'

const set = vi.fn(async (partial: Partial<AppSettings>) => ({
  success: true,
  settings: { ...useSettingsStore.getState().settings, ...partial },
}))
const resetKey = vi.fn(async (key: keyof AppSettings) => ({
  success: true,
  settings: { ...useSettingsStore.getState().settings, [key]: DEFAULT_SETTINGS[key] },
}))

function Page() {
  const { settings, updateSettings, resetSetting } = useSettingsStore()
  return (
    <EditorSettings
      settings={settings}
      update={(partial) => void updateSettings(partial)}
      onReset={(key) => void resetSetting(key)}
    />
  )
}

let host: HTMLDivElement
let root: Root
const find = <T extends Element>(selector: string) => host.querySelector<T>(selector)!
const row = (key: string) => find<HTMLElement>(`[data-setting-key="${key}"]`)
const select = () => find<HTMLSelectElement>('#editor-font-preset')
const custom = () => host.querySelector<HTMLInputElement>('[aria-label="自定义字体族"]')
const click = (element: HTMLElement) => act(async () => element.click())
const render = async (settings: Partial<AppSettings> = {}) => {
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS, ...settings }, loading: false })
  await act(async () => root.render(<Page />))
}
const choose = (value: string) =>
  act(async () => {
    select().value = value
    select().dispatchEvent(new Event('change', { bubbles: true }))
  })
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(custom(), value)
    custom()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
const enter = (isComposing = false) =>
  act(async () => {
    custom()!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing }),
    )
  })
const apply = () =>
  click([...host.querySelectorAll('button')].find((button) => button.textContent === '应用')!)

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.assign(window, { cclinkStudio: { settings: { set, resetKey } } })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loading: true, error: null })
})

it('预设立即生效，自定义字体只在按 Enter 或点应用时提交', async () => {
  await render()
  expect(custom()).toBeNull()
  await choose('serif')
  expect(set).toHaveBeenCalledTimes(1)
  expect(select().value).toBe('serif')

  await choose('custom')
  expect(document.activeElement).toBe(custom())
  await type(' "LXGW WenKai", serif ')
  await enter(true)
  expect(set).toHaveBeenCalledTimes(1)
  await enter()
  expect(set).toHaveBeenLastCalledWith({ editorFontFamily: '"LXGW WenKai", serif' })
  expect(select().value).toBe('custom')
  expect(find('.editor-preview-bar').textContent).toContain('自定义字体 · 14px')

  await type('Menlo')
  await apply()
  expect(set).toHaveBeenLastCalledWith({ editorFontFamily: 'Menlo' })
  expect(set).toHaveBeenCalledTimes(3)
})

it('已保存的自定义字体直接显示；超长报错，空白恢复默认', async () => {
  await render({ editorFontFamily: 'Menlo' })
  expect(custom()!.value).toBe('Menlo')
  expect(document.activeElement).not.toBe(custom())
  await type('a'.repeat(1025))
  await apply()
  expect(find('[role="alert"]').textContent).toContain('1024')
  expect(set).not.toHaveBeenCalled()
  await type('   ')
  expect(host.querySelector('[role="alert"]')).toBeNull()
  await apply()
  expect(set).toHaveBeenCalledWith({ editorFontFamily: DEFAULT_SETTINGS.editorFontFamily })
  expect(select().value).toBe('system')
  expect(custom()).toBeNull()
})

it('默认字体下选择自定义后留空应用，回到系统默认且不写入', async () => {
  await render()
  await choose('custom')
  await apply()
  expect(select().value).toBe('system')
  expect(set).not.toHaveBeenCalled()
})

it('应用的字体与当前预设相同时回到该预设，不重复写入', async () => {
  await render()
  await choose('serif')
  await choose('custom')
  await type(` ${custom()!.value} `)
  await apply()
  expect(select().value).toBe('serif')
  expect(custom()).toBeNull()
  expect(set).toHaveBeenCalledTimes(1)
})

it('写入失败时保留自定义字体草稿，可直接重试', async () => {
  await render()
  await choose('custom')
  await type('Menlo')
  set.mockResolvedValueOnce({ success: false } as never)
  await apply()
  expect(select().value).toBe('custom')
  expect(custom()!.value).toBe('Menlo')
  await apply()
  expect(useSettingsStore.getState().settings.editorFontFamily).toBe('Menlo')
})

it('单项恢复默认会收起自定义输入框', async () => {
  await render({ editorFontFamily: 'Menlo' })
  await click(row('editorFontFamily').querySelector<HTMLElement>('.settings-reset-setting')!)
  expect(resetKey).toHaveBeenCalledWith('editorFontFamily')
  expect(select().value).toBe('system')
  expect(custom()).toBeNull()
})

it('同一轮连点字号不丢步，字号行只保留行内恢复', async () => {
  await render()
  const size = row('editorFontSize')
  const [minus, plus, reset] = size.querySelectorAll('button')
  expect(reset.disabled).toBe(true)
  await act(async () => {
    plus.click()
    plus.click()
    plus.click()
  })
  expect(size.querySelector('output')!.textContent).toBe('17px')
  expect(size.querySelector('.settings-reset-setting')).toBeNull()
  await click(minus)
  expect(size.querySelector('output')!.textContent).toBe('16px')
  await click(reset)
  expect(size.querySelector('output')!.textContent).toBe('14px')
})

it('兼容超出范围的历史字号', async () => {
  await render({ editorFontSize: 40 })
  const [minus, plus, reset] = row('editorFontSize').querySelectorAll('button')
  expect([minus.disabled, plus.disabled, reset.disabled]).toEqual([false, true, false])
  await click(minus)
  expect(row('editorFontSize').querySelector('output')!.textContent).toBe('24px')
})

it('开关写入对应设置，预览跟随换行', async () => {
  await render()
  for (const key of ['editorWordWrap', 'markdownAutoSave', 'showHiddenFiles'] as const) {
    await click(row(key).querySelector<HTMLElement>('[role="switch"]')!)
    expect(set).toHaveBeenLastCalledWith({ [key]: !DEFAULT_SETTINGS[key] })
  }
  expect(find('.editor-preview-canvas').classList.contains('wrap-off')).toBe(true)
  expect(find('.editor-preview-bar').textContent).toContain('不换行（横向滚动）')
})
