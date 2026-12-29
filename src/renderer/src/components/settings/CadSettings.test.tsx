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

import { CadSettings } from './CadSettings'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
it('丢弃旧检测，保留路径，清理前确认，拒绝后重新清理并刷新计数', async () => {
  let resolve!: () => void
  const getBackendStatus = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = () => done({ available: true, version: 'stale' })
        }),
    )
    .mockResolvedValue({ kind: 'none' })
  const clearCache = vi
    .fn()
    .mockRejectedValueOnce(Error('目录忙'))
    .mockResolvedValue({ entryCount: 0, bytes: 0, cachePath: '/cache' })
  vi.stubGlobal('cclinkStudio', {
    cad: {
      getBackendStatus,
      getCacheStatus: async () => ({ entryCount: 1, bytes: 1, cachePath: '/cache' }),
      clearCache,
    },
  })
  for (const cadBackend of ['local-freecad', 'none'] as const)
    await act(async () =>
      root.render(
        <CadSettings
          settings={{ ...DEFAULT_SETTINGS, freecadPath: '/bin/free', cadBackend }}
          update={vi.fn()}
          onReset={vi.fn()}
        />,
      ),
    )
  await act(async () => resolve())
  expect(host.textContent).not.toContain('stale')
  expect(host.querySelectorAll('[data-setting-key]').length).toBe(4)
  expect(host.querySelector<HTMLInputElement>('[title="/bin/free"]')?.disabled).toBe(true)
  await click('清理缓存')
  expect(clearCache).not.toHaveBeenCalled()
  await click('确认清理')
  expect(host.textContent).toContain('目录忙')
  await click('清理缓存')
  expect(host.textContent).not.toContain('目录忙')
  await click('确认清理')
  expect(host.textContent).toContain('0 项')
})

it('清理中不能修改缓存设置，清理完成展示最新条数', async () => {
  let finish!: () => void
  const cache = { entryCount: 3, bytes: 1, cachePath: '/cache' }
  const update = vi.fn().mockResolvedValue(true)
  vi.stubGlobal('cclinkStudio', {
    cad: {
      getBackendStatus: async () => ({ kind: 'none' }),
      getCacheStatus: async () => cache,
      clearCache: () =>
        new Promise((resolve) => {
          finish = () => resolve({ ...cache, entryCount: 0 })
        }),
    },
  })
  await act(async () =>
    root.render(<CadSettings settings={DEFAULT_SETTINGS} update={update} onReset={vi.fn()} />),
  )
  await click('清理缓存')
  await click('确认清理')
  await act(async () => host.querySelector<HTMLButtonElement>('[role=switch]')!.click())
  await act(async () => finish())
  expect(update).not.toHaveBeenCalled()
  expect(host.textContent).toContain('0 项')
  expect(host.textContent).toContain('转换缓存已清理')
})
it('缓存设置保存不抢占后端检测，刷新失败可查看上次结果并重试', async () => {
  let finish!: () => void
  const update = vi.fn().mockResolvedValue(true)
  const getBackendStatus = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ kind: 'local-freecad', available: true, version: 'vCAD' })
        }),
    )
    .mockRejectedValueOnce(Error('后端忙'))
    .mockResolvedValue({ kind: 'none' })
  vi.stubGlobal('cclinkStudio', {
    cad: {
      getBackendStatus,
      getCacheStatus: async () => ({ entryCount: 3, bytes: 1, cachePath: '/cache' }),
    },
  })
  await act(async () =>
    root.render(<CadSettings settings={DEFAULT_SETTINGS} update={update} onReset={vi.fn()} />),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('[role=switch]')!.click())
  await act(async () => finish())
  expect(update).toHaveBeenCalledOnce()
  expect(host.textContent).toContain('vCAD')
  await click('刷新')
  expect(host.textContent).toContain('后端忙')
  expect(host.textContent).toContain('vCAD')
  await click('检测')
  expect(host.textContent).not.toContain('后端忙')
})

it('恢复单项时撤销清理确认，失败留在缓存卡片', async () => {
  vi.stubGlobal('cclinkStudio', {
    settings: { resetKey: async () => ({ success: false, error: '恢复缓存上限失败' }) },
    cad: {
      getBackendStatus: async () => ({ kind: 'none' }),
      getCacheStatus: async () => ({ entryCount: 1, bytes: 1, cachePath: '/cache' }),
    },
  })
  await act(async () =>
    root.render(
      <CadSettings
        settings={{ ...DEFAULT_SETTINGS, cadCacheLimitMb: DEFAULT_SETTINGS.cadCacheLimitMb + 1 }}
        update={vi.fn()}
        onReset={vi.fn()}
      />,
    ),
  )
  await click('清理缓存')
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[data-setting-key=cadCacheLimitMb] button.settings-reset-setting',
      )!
      .click(),
  )
  expect(button('确认清理')).toBeUndefined()
  expect(host.textContent).toContain('恢复缓存上限失败')
})
