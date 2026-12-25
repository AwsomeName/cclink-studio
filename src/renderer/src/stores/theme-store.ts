import { create } from 'zustand'
import { isThemeSource, type ThemeSource } from '@shared/ipc/window'

export type Theme = ThemeSource

const THEME_CACHE_KEY = 'cclink-studio-theme'
const THEME_MIGRATED_KEY = 'cclink-studio-theme-migrated-v1'

interface ThemeState {
  /** 用户选择的主题 */
  theme: Theme
  /** 实际生效的主题（system 模式下根据系统偏好解析） */
  resolvedTheme: 'dark' | 'light'

  // --- Actions ---
  setTheme: (theme: Theme) => void
}

/** 从 localStorage 读取首屏防闪烁缓存主题 */
function loadSavedTheme(): Theme {
  try {
    if (typeof localStorage === 'undefined') return 'dark'
    const saved = localStorage.getItem(THEME_CACHE_KEY)
    if (isThemeSource(saved)) return saved
  } catch {
    // localStorage 不可用
  }
  return 'dark'
}

function writeThemeCache(theme: Theme): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_CACHE_KEY, theme)
      localStorage.setItem(THEME_MIGRATED_KEY, '1')
    }
  } catch {
    // localStorage 不可用
  }
}

/** 根据系统偏好解析实际主题 */
function resolveTheme(theme: Theme): 'dark' | 'light' {
  if (theme !== 'system') return theme
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'dark'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** 应用主题到 DOM */
function applyTheme(resolved: 'dark' | 'light'): void {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-theme', resolved)
}

let nativeRevision = 0
async function syncNativeTheme(
  theme: Theme,
  onResolved: (resolved: 'dark' | 'light') => void,
): Promise<void> {
  if (typeof window === 'undefined' || !window.cclinkStudio?.window?.setThemeSource) return
  const request = ++nativeRevision
  try {
    const result = await window.cclinkStudio.window.setThemeSource(theme)
    if (request !== nativeRevision) return
    if (result.success) onResolved(result.resolvedTheme)
    else console.warn('[Theme] 主窗口未应用主题设置')
  } catch (error) {
    console.warn('[Theme] 原生主题同步失败', error)
  }
}

/**
 * 接收主进程 `AppSettings.themeSource` 变更（含启动加载与声明文件热同步）。
 * 首次升级时若 `localStorage` 存有非默认的旧版主题选择，返回该旧值供主进程一次性无损吸收。
 */
export function syncThemeFromSettings(
  themeSource: Theme | undefined,
  options: { fromInitialLoad?: boolean } = {},
): Theme | null {
  if (!isThemeSource(themeSource)) return null
  if (options.fromInitialLoad) {
    try {
      if (typeof localStorage !== 'undefined' && !localStorage.getItem(THEME_MIGRATED_KEY)) {
        const legacySaved = localStorage.getItem(THEME_CACHE_KEY)
        localStorage.setItem(THEME_MIGRATED_KEY, '1')
        if (isThemeSource(legacySaved) && legacySaved !== 'dark' && themeSource === 'dark') {
          const resolvedLegacy = resolveTheme(legacySaved)
          applyTheme(resolvedLegacy)
          useThemeStore.setState({ theme: legacySaved, resolvedTheme: resolvedLegacy })
          return legacySaved
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  writeThemeCache(themeSource)
  const current = useThemeStore.getState()
  const resolved = resolveTheme(themeSource)
  if (current.theme === themeSource && current.resolvedTheme === resolved) return null
  applyTheme(resolved)
  useThemeStore.setState({ theme: themeSource, resolvedTheme: resolved })
  void syncNativeTheme(themeSource, (nativeResolved) => {
    if (useThemeStore.getState().theme === 'system') {
      applyTheme(nativeResolved)
      useThemeStore.setState({ resolvedTheme: nativeResolved })
    }
  })
  return null
}

export const useThemeStore = create<ThemeState>((set, get) => {
  function updateSystemTheme(resolvedTheme: ThemeState['resolvedTheme']): void {
    if (get().theme !== 'system' || get().resolvedTheme === resolvedTheme) return
    applyTheme(resolvedTheme)
    set({ resolvedTheme })
  }

  const initial = loadSavedTheme()
  const resolved = resolveTheme(initial)

  // 初始化时应用首屏缓存主题
  applyTheme(resolved)
  void syncNativeTheme(initial, updateSystemTheme)

  // 监听系统主题变化（仅在 system 模式下生效）
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
    mediaQuery.addEventListener('change', () => updateSystemTheme(resolveTheme('system')))
  }

  return {
    theme: initial,
    resolvedTheme: resolved,

    setTheme: (theme) => {
      const nextResolved = resolveTheme(theme)
      applyTheme(nextResolved)
      writeThemeCache(theme)
      set({ theme, resolvedTheme: nextResolved })
      void syncNativeTheme(theme, updateSystemTheme)
      if (
        typeof window !== 'undefined' &&
        typeof window.cclinkStudio?.settings?.set === 'function'
      ) {
        void window.cclinkStudio.settings.set({ themeSource: theme }).catch((error) => {
          console.warn('[Theme] 持久化主题设置失败:', error)
        })
      }
    },
  }
})
