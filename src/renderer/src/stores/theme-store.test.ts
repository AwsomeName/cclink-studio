import { afterEach, describe, expect, it, vi } from 'vitest'
import { useThemeStore } from './theme-store'

describe('useThemeStore', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('启动时同步已保存的主题，跟随系统时不把媒体查询结果写回原生主题', async () => {
    vi.resetModules()
    const setThemeSource = vi.fn().mockResolvedValue({ success: true, resolvedTheme: 'dark' })
    const media = { matches: false, addEventListener: vi.fn() }
    vi.stubGlobal('window', {
      matchMedia: () => media,
      cclinkStudio: { window: { setThemeSource } },
    })
    vi.stubGlobal('localStorage', { getItem: () => 'light', setItem: vi.fn() })
    const { useThemeStore: store } = await import('./theme-store')
    expect(setThemeSource).toHaveBeenCalledExactlyOnceWith('light')
    store.getState().setTheme('dark')
    store.getState().setTheme('system')
    await Promise.resolve()
    expect(store.getState().resolvedTheme).toBe('dark')
    media.addEventListener.mock.calls[0][1]()
    expect(store.getState().resolvedTheme).toBe('light')
    expect(setThemeSource.mock.calls).toEqual([['light'], ['dark'], ['system']])
    store.getState().setTheme('system')
    store.getState().setTheme('light')
    await Promise.resolve()
    expect(store.getState().resolvedTheme).toBe('light')
  })

  it('可在非 DOM 测试环境导入并更新主题状态', () => {
    useThemeStore.getState().setTheme('light')
    expect(useThemeStore.getState().theme).toBe('light')
    expect(useThemeStore.getState().resolvedTheme).toBe('light')

    useThemeStore.getState().setTheme('dark')
    expect(useThemeStore.getState().theme).toBe('dark')
    expect(useThemeStore.getState().resolvedTheme).toBe('dark')
  })
})
