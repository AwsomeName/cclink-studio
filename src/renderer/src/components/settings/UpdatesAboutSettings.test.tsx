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
  useUpdateStore.setState(initial)
  useContextMenuStore.getState().hide()
  host.remove()
  vi.unstubAllGlobals()
})
const button = (text: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!
const click = async (text: string) => {
  await act(async () => button(text).click())
}

import { UpdatesSettings } from './UpdatesSettings'
import { AboutSettings } from './AboutSettings'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import { isAutomaticInstallPhase, updatePhaseSchema } from '@shared/update'
import { useUpdateStore } from '../../stores/update-store'
const initial = useUpdateStore.getState()

const page = <UpdatesSettings settings={DEFAULT_SETTINGS} update={vi.fn()} onReset={vi.fn()} />
it('全部十三个阶段显示真实状态，安装中不能检查或切换通道', async () => {
  const labels = [
    '未启用更新源',
    '尚未检查',
    '正在检查更新',
    '发现新版本',
    '正在下载',
    '正在校验下载文件',
    '已就绪，等待安装',
    '正在检查安装程序',
    '正在复制更新文件',
    '正在验证更新',
    '正在保存工作空间',
    '正在安装',
    '更新失败',
  ]
  expect(updatePhaseSchema.options).toHaveLength(labels.length)
  for (const [i, phase] of updatePhaseSchema.options.entries()) {
    await act(async () => {
      useUpdateStore.setState({
        hydrated: true,
        snapshot: {
          ...initial.snapshot,
          phase,
          progress:
            phase === 'downloading'
              ? { fraction: 0.33, totalBytes: 100, downloadedBytes: 33, bytesPerSecond: 2048 }
              : null,
        },
      })
      root.render(page)
    })
    expect(host.querySelector('[role=status]')?.textContent).toBe(labels[i])
    if (phase === 'downloading') expect(host.textContent).toContain('33% · 2 KB/s')
    if (isAutomaticInstallPhase(phase)) {
      expect(button('检查更新').disabled).toBe(true)
      expect(button('查看更新与安装…')).toBeUndefined()
      expect(host.querySelector('select')?.matches(':disabled')).toBe(true)
    }
  }
  const checked = { ...initial.snapshot, lastCheckedAt: '2026-12-01T00:00:00Z' }
  act(() =>
    useUpdateStore.setState({
      snapshot: initial.snapshot,
      check: vi.fn(async () => {
        useUpdateStore.setState({ snapshot: checked })
        return { ok: true, snapshot: checked }
      }),
    }),
  )
  await click('检查更新')
  expect(host.textContent).toContain('已是最新版本')
  act(() => useUpdateStore.setState({ snapshot: { ...initial.snapshot, ignoredVersion: '1.2.3' } }))
  expect(host.textContent).toContain('已忽略 v1.2.3')
})
it('检查失败可以再次检查，通道保存等待回执', async () => {
  let reject!: (e: Error) => void
  vi.stubGlobal('cclinkStudio', {
    settings: {
      set: () =>
        new Promise((resolve) => {
          reject = (e) => resolve({ success: false, error: e.message })
        }),
    },
  })
  const update = useSettingsStore.getState().updateSettings
  useUpdateStore.setState({ hydrated: true, check: vi.fn().mockRejectedValue(Error('离线')) })
  await act(async () =>
    root.render(<UpdatesSettings settings={DEFAULT_SETTINGS} update={update} onReset={vi.fn()} />),
  )
  await click('检查更新')
  expect(host.textContent).toContain('离线')
  expect(button('检查更新').disabled).toBe(false)
  const select = host.querySelector('select')!
  act(() => {
    select.value = 'beta'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(select.matches(':disabled')).toBe(true)
  await act(async () => reject(Error('保存失败')))
  expect(select.matches(':disabled')).toBe(false)
  expect(host.textContent).not.toContain('离线')
  expect(host.textContent).toContain('保存失败')
  expect(useSettingsStore.getState().error).toBeNull()
})
it('写入失败不显示成功，重试后等待剪贴板真实完成', async () => {
  const writeText = vi.fn().mockRejectedValueOnce(Error('不允许')).mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  await act(async () => root.render(<AboutSettings navigate={vi.fn()} />))
  await click('复制版本信息')
  expect(host.textContent).toContain('复制失败')
  expect(host.textContent).not.toContain('已复制')
  await click('复制版本信息')
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining('GPL-3.0-only'))
  expect(host.textContent).toContain('已复制版本信息')
})

it('切换测试通道后保留测试风险，未检查时不显示最新', async () => {
  useUpdateStore.setState({ hydrated: true })
  const update = vi.fn(async () => true)
  const render = (updateTrack: 'stable' | 'beta') => (
    <UpdatesSettings
      settings={{ ...DEFAULT_SETTINGS, updateTrack }}
      update={update}
      onReset={vi.fn()}
    />
  )
  await act(async () => root.render(render('stable')))
  const select = host.querySelector('select')!
  await act(async () => {
    select.value = 'beta'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(update).toHaveBeenCalledWith({ updateTrack: 'beta' })
  await act(async () => {
    useUpdateStore.setState({
      snapshot: { ...initial.snapshot, track: 'beta', lastCheckedAt: null },
    })
    root.render(render('beta'))
  })
  expect(host.textContent).toContain('测试风险')
  expect(host.textContent).toContain('尚未检查')
  expect(host.textContent).not.toContain('已是最新')
  expect(host.querySelectorAll('select')).toHaveLength(1)
})

it('稍后提醒的空闲快照仅显示检查时间，不能宣称最新', async () => {
  useUpdateStore.setState({ hydrated: true, snapshot: { ...initial.snapshot, phase: 'available' } })
  await act(async () => root.render(page))
  act(() =>
    useUpdateStore.setState({
      snapshot: { ...initial.snapshot, lastCheckedAt: '2026-12-01T00:00:00Z' },
    }),
  )
  expect(host.textContent).not.toContain('已是最新版本')
  expect(host.textContent).toContain('上次检查')
  expect(button('检查更新').disabled).toBe(false)
})
it('待安装仅能打开安装面板，不能空跑检查', async () => {
  useUpdateStore.setState({
    hydrated: true,
    snapshot: { ...initial.snapshot, phase: 'readyToInstall' },
  })
  await act(async () => root.render(page))
  expect(button('检查更新').disabled).toBe(true)
  await click('查看更新与安装…')
  expect(useUpdateStore.getState().panelOpen).toBe(true)
})

import { useSettingsStore } from '../../stores/settings-store'
import { useCommandStore } from '../../stores/command-store'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { ContextMenuHost } from '../../features/context-actions/ContextMenuHost'
import { useMenuContributionRegistry } from '../../features/context-actions/menu-contribution-registry'
import {
  settingsMenuContributions,
  createSettingsContextCommands,
} from '../../features/context-actions/domains/settings-context-actions'
function registerMenu() {
  useMenuContributionRegistry.getState().registerContributions(settingsMenuContributions)
  useCommandStore.getState().registerCommands(createSettingsContextCommands())
}
function menuReset() {
  const row = host.querySelector('[data-setting-key=updateTrack] .settings-label')!
  act(() => {
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
  })
  const target = useContextMenuStore.getState().target!
  expect(target).toMatchObject({ kind: 'setting', settingKey: 'updateTrack', modified: true })
  return host.querySelector<HTMLButtonElement>('[data-context-action="settings.reset-current"]')!
}
it('五个自动安装阶段均禁止右键恢复更新通道', async () => {
  const resetKey = vi.fn(async () => ({ success: true, settings: DEFAULT_SETTINGS }))
  vi.stubGlobal('cclinkStudio', { settings: { resetKey } })
  registerMenu()
  for (const phase of updatePhaseSchema.options.filter(isAutomaticInstallPhase)) {
    await act(async () => {
      useUpdateStore.setState({
        hydrated: true,
        snapshot: { ...initial.snapshot, phase, track: 'beta' },
      })
      root.render(
        <>
          {' '}
          <ContextMenuHost />
          <UpdatesSettings
            settings={{ ...DEFAULT_SETTINGS, updateTrack: 'beta' }}
            update={vi.fn()}
            onReset={vi.fn()}
          />
        </>,
      )
    })
    expect(menuReset().disabled).toBe(true)
    const target = useContextMenuStore.getState().target!
    expect(
      (
        await useCommandStore
          .getState()
          .executeCommand('settings.resetCurrent', { source: 'context-menu', target })
      ).ok,
    ).toBe(false)
    expect(resetKey).not.toHaveBeenCalled()
  }
})
it.each(['按钮', '右键'])('%s恢复通道与保存共用锁，失败替换成功且清除顶栏错误', async (entry) => {
  let finish!: () => void
  const resetKey = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ success: false, error: '重置失败' })
      }),
  )
  vi.stubGlobal('cclinkStudio', {
    settings: {
      resetKey,
      set: async () => ({ success: true, settings: { ...DEFAULT_SETTINGS, updateTrack: 'beta' } }),
    },
  })
  useSettingsStore.setState({ settings: DEFAULT_SETTINGS })
  useUpdateStore.setState({ hydrated: true })
  registerMenu()
  function Page() {
    return (
      <UpdatesSettings
        settings={useSettingsStore((s) => s.settings)}
        update={useSettingsStore.getState().updateSettings}
        onReset={(key) => void useSettingsStore.getState().resetSetting(key)}
      />
    )
  }
  await act(async () =>
    root.render(
      <>
        <Page />
        <ContextMenuHost />
      </>,
    ),
  )
  const select = host.querySelector('select')!
  await act(async () => {
    select.value = 'beta'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(host.textContent).toContain('已切换更新通道')
  const reset = host.querySelector<HTMLButtonElement>('.settings-reset-setting')!
  if (entry === '按钮') act(() => reset.click())
  else {
    const item = menuReset()
    await act(async () => item.click())
  }
  expect(select.matches(':disabled')).toBe(true)
  act(() => reset.click())
  expect(resetKey).toHaveBeenCalledTimes(1)
  await act(async () => finish())
  expect(host.querySelector('fieldset [role=alert]')?.textContent).toContain('重置失败')
  expect(host.textContent).not.toContain('已切换更新通道')
  expect(useSettingsStore.getState().error).toBeNull()
  expect(select.matches(':disabled')).toBe(false)
})
