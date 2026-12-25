/**
 * SettingsStore — 应用设置 Zustand store
 *
 * 通过 IPC 与主进程 SettingsService 通信，管理应用设置的读取和写入。
 */

import { create } from 'zustand'
import type {
  AppSettings,
  SettingsChangedEvent,
  SettingsSyncDiagnosticsSnapshot,
} from '@shared/ipc/settings'
import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import {
  APP_ZOOM_LEVEL_STEP,
  clampAppZoomLevel,
  clampEditorFontSize,
} from '@shared/settings-constants'
import { syncThemeFromSettings } from './theme-store'

type AppSettingKey = Extract<keyof AppSettings, string>

interface SettingsState {
  /** 当前设置 */
  settings: AppSettings
  /** 声明式设置空间同步诊断状态 */
  syncDiagnostics: SettingsSyncDiagnosticsSnapshot | null
  /** 每次收到主进程 file-sync 变更事件时递增，驱动领域设置子面板实时刷新 */
  fileSyncRevision: number
  /** 是否正在加载 */
  loading: boolean
  /** 权限模式写入正在进行（跨挂载点共享，防止并发重复提交） */
  permissionSaving: boolean
  /** 最近一次操作错误 */
  error: string | null

  /** 从主进程加载设置 */
  loadSettings: () => Promise<void>
  /** 接收主进程推送的设置与热同步诊断变更 */
  applyChangedEvent: (event: SettingsChangedEvent) => void
  /** 更新部分设置 */
  updateSettings: (partial: Partial<AppSettings>) => Promise<boolean>
  /** 恢复默认设置 */
  resetSettings: () => Promise<void>
  /** 重置单个设置到默认值 */
  resetSetting: (key: AppSettingKey) => Promise<boolean>
  /** 清除错误 */
  clearError: () => void
  /** 内部：设置权限保存中状态 */
  setPermissionSaving: (saving: boolean) => void
}

/**
 * 数值步进与恢复默认共用的串行队列。恢复请求若直接发出，仍在排队的步进会在它之后
 * 用旧值继续计算，把刚恢复的值改掉。
 */
let numericWrites: Promise<unknown> = Promise.resolve()

function enqueueNumericWrite<T>(write: () => Promise<T>): Promise<T> {
  const task = numericWrites.then(write)
  numericWrites = task.catch(() => undefined)
  return task
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: { ...DEFAULT_SETTINGS },
  syncDiagnostics: null,
  fileSyncRevision: 0,
  loading: true,
  permissionSaving: false,
  error: null,

  loadSettings: async () => {
    try {
      const api = window.cclinkStudio.settings
      const [settings, syncDiagnostics] = await Promise.all([
        api.getAll(),
        typeof api.getSyncDiagnostics === 'function'
          ? api.getSyncDiagnostics().catch(() => null)
          : Promise.resolve(null),
      ])
      const legacyTheme = syncThemeFromSettings(settings.themeSource, { fromInitialLoad: true })
      set({
        settings: legacyTheme ? { ...settings, themeSource: legacyTheme } : settings,
        syncDiagnostics,
        loading: false,
        error: null,
      })
      if (legacyTheme) {
        void get().updateSettings({ themeSource: legacyTheme })
      }
    } catch (err) {
      console.error('[SettingsStore] 加载设置失败:', err)
      set({ loading: false, error: String(err) })
    }
  },

  applyChangedEvent: (event) => {
    syncThemeFromSettings(event.settings.themeSource)
    set((state) => ({
      settings: event.settings,
      syncDiagnostics: event.diagnostics,
      fileSyncRevision:
        event.source === 'file-sync' ? state.fileSyncRevision + 1 : state.fileSyncRevision,
    }))
  },

  updateSettings: async (partial) => {
    try {
      const result = await window.cclinkStudio.settings.set(partial)
      if (result.success && result.settings) {
        syncThemeFromSettings(result.settings.themeSource)
        set({ settings: result.settings, error: null })
        return true
      }
      set({ error: result.error ?? '未知错误' })
      return false
    } catch (err) {
      console.error('[SettingsStore] 更新设置失败:', err)
      set({ error: String(err) })
      return false
    }
  },

  resetSettings: async () => {
    try {
      const result = await enqueueNumericWrite(() => window.cclinkStudio.settings.reset())
      if (result.success && result.settings) {
        syncThemeFromSettings(result.settings.themeSource)
        set({ settings: result.settings, error: result.warning ?? null })
        return
      }
      set({ error: result.error ?? '未知错误' })
    } catch (err) {
      console.error('[SettingsStore] 重置设置失败:', err)
      set({ error: String(err) })
    }
  },

  resetSetting: async (key) => {
    try {
      const reset = () => window.cclinkStudio.settings.resetKey(key)
      const result = await (key === 'appZoomLevel' || key === 'editorFontSize'
        ? enqueueNumericWrite(reset)
        : reset())
      if (result.success && result.settings) {
        syncThemeFromSettings(result.settings.themeSource)
        set({ settings: result.settings, error: null })
        return true
      }
      set({ error: result.error ?? '未知错误' })
      return false
    } catch (err) {
      console.error('[SettingsStore] 单项重置失败:', err)
      set({ error: String(err) })
      return false
    }
  },

  clearError: () => set({ error: null }),
  setPermissionSaving: (saving) => set({ permissionSaving: saving }),
}))

/**
 * 数值设置的串行写入。连续操作时上一次写入尚未返回，store 中仍是旧值；
 * 任务真正开始时才以 store 中最新确认的值计算目标，失败不会污染后续步进。
 */
function createSettingQueue(
  key: 'appZoomLevel' | 'editorFontSize',
  clamp: (value: number) => number,
  failureMessage: string,
): (resolveValue: (confirmed: number) => number) => Promise<void> {
  return (resolveValue) =>
    enqueueNumericWrite(async () => {
      const store = useSettingsStore.getState()
      const target = clamp(resolveValue(store.settings[key]))
      const success = await store.updateSettings({ [key]: target })
      if (!success) throw new Error(useSettingsStore.getState().error ?? failureMessage)
    })
}

const enqueueZoom = createSettingQueue('appZoomLevel', clampAppZoomLevel, '应用缩放更新失败')
const enqueueEditorFontSize = createSettingQueue(
  'editorFontSize',
  clampEditorFontSize,
  '编辑器字号更新失败',
)

/** 应用缩放唯一写入口：视图快捷键与外观设置共用，超出上下限时夹紧。 */
export function updateAppZoomLevel(level: number): Promise<void> {
  return enqueueZoom(() => level)
}

/** 按固定步长放大（1）或缩小（-1）。 */
export function stepAppZoomLevel(direction: 1 | -1): Promise<void> {
  return enqueueZoom((confirmed) => confirmed + direction * APP_ZOOM_LEVEL_STEP)
}

/** 设置编辑器字号，超出范围时夹紧。 */
export function updateEditorFontSize(size: number): Promise<void> {
  return enqueueEditorFontSize(() => size)
}

/** 编辑器字号增大（1）或减小（-1）1px。 */
export function stepEditorFontSize(direction: 1 | -1): Promise<void> {
  return enqueueEditorFontSize((confirmed) => confirmed + direction)
}
