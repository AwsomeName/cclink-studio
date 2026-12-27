import { parseRecordingCommand, type RecordingCommand, type RecordingSnapshot } from '../recording'
import { isValidKeyChord, type KeyChord, type ShortcutModifier } from '../keybindings'
import { defineIpcInvoke, defineNoArgsIpc } from './contract'
import { isBoundedIpcEventPayload } from './event-payload'

export interface WindowOperationResult {
  success: boolean
}

export interface WorkbenchCaptureRect {
  x: number
  y: number
  width: number
  height: number
}

export type ThemeSource = 'dark' | 'light' | 'system'
type ThemeSourceResult = { success: true; resolvedTheme: 'dark' | 'light' } | { success: false }

export function isThemeSource(value: unknown): value is ThemeSource {
  return value === 'dark' || value === 'light' || value === 'system'
}

export interface ToggleFullscreenResult extends WindowOperationResult {
  fullscreen?: boolean
}

export interface SetFullscreenResult extends ToggleFullscreenResult {
  /** Window state before this call, so a caller can restore what the user had. */
  previous?: boolean
}

export interface ShortcutCaptureGuardInput {
  sessionId: string
  active: boolean
  timeoutMs: number
}

export interface ShortcutCaptureInputEvent {
  sessionId: string
  chord: KeyChord
}

export function parseShortcutCaptureInputEvent(value: unknown): ShortcutCaptureInputEvent | null {
  if (
    !isBoundedIpcEventPayload(value) ||
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    return null
  }
  const input = value as { sessionId?: unknown; chord?: unknown }
  if (typeof input.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.sessionId)) {
    return null
  }
  if (!input.chord || typeof input.chord !== 'object' || Array.isArray(input.chord)) return null
  const chord = input.chord as { code?: unknown; modifiers?: unknown }
  if (
    typeof chord.code !== 'string' ||
    !Array.isArray(chord.modifiers) ||
    chord.modifiers.some((modifier) => typeof modifier !== 'string')
  ) {
    return null
  }
  const parsedChord: KeyChord = {
    code: chord.code,
    modifiers: chord.modifiers as ShortcutModifier[],
  }
  if (!isValidKeyChord(parsedChord)) return null
  return value as ShortcutCaptureInputEvent
}

// Native menu click targets are fixed. The renderer supplies keyboard labels only.
export const menuCommandIds = [
  'agent.newConversation',
  'workbench.newTab',
  'editor.newMarkdown',
  'file.openLocal',
  'folder.browseLocal',
  'editor.selectAll',
  'terminal.newTab',
  'workbench.closeTab',
  'workbench.reopenClosedTab',
  'workbench.save',
  'workbench.saveAs',
  'workbench.find',
  'workbench.showCommands',
  'settings.open',
  'preferences.openKeybindings',
  'view.zoomIn',
  'view.zoomOut',
  'view.zoomReset',
  'view.toggleFullscreen',
  'browser.reload',
  'browser.zoomIn',
  'browser.zoomOut',
  'browser.zoomReset',
  'window.toggleDevtools',
] as const
export type MenuCommandId = (typeof menuCommandIds)[number]
export type MenuKeys = Partial<Record<MenuCommandId, string>>
export function isMenuCommand(value: unknown): value is MenuCommandId {
  return menuCommandIds.some((id) => id === value)
}
export interface WindowApiContract {
  setThemeSource: (theme: ThemeSource) => Promise<ThemeSourceResult>
  syncMenuKeys: (keys: MenuKeys) => Promise<WindowOperationResult>
  onMenuCommand: (callback: (command: MenuCommandId) => void) => () => void
  copyContextImage: () => Promise<WindowOperationResult>
  captureWorkbenchTab: (tabId: string) => Promise<string | null>
  recording: (command: RecordingCommand) => Promise<RecordingSnapshot>
  toggleFullscreen: () => Promise<ToggleFullscreenResult>
  setFullscreen: (fullscreen: boolean) => Promise<SetFullscreenResult>
  toggleDevtools: () => Promise<WindowOperationResult>
  reload: () => Promise<WindowOperationResult>
  requestClose: () => Promise<WindowOperationResult>
  isForeground: () => Promise<boolean>
  onFullscreenExit: (callback: () => void) => () => void
  onForegroundChanged: (callback: (active: boolean) => void) => () => void
  focusRenderer: () => Promise<WindowOperationResult>
  setShortcutCaptureGuard: (input: ShortcutCaptureGuardInput) => Promise<WindowOperationResult>
  onShortcutCaptureInput: (callback: (event: ShortcutCaptureInputEvent) => void) => () => void
}

export const windowIpc = {
  setThemeSource: defineIpcInvoke<[ThemeSource], ThemeSourceResult>(
    'window:setThemeSource',
    (args) => {
      if (args.length !== 1 || !isThemeSource(args[0])) throw new Error('无效的主题设置')
      return [args[0]]
    },
  ),
  syncMenuKeys: defineIpcInvoke<[MenuKeys], WindowOperationResult>(
    'window:syncMenuKeys',
    (args) => {
      const keys = args[0]
      if (
        args.length !== 1 ||
        !keys ||
        typeof keys !== 'object' ||
        Array.isArray(keys) ||
        Object.entries(keys).some(
          ([id, key]) =>
            !isMenuCommand(id) ||
            typeof key !== 'string' ||
            key.length > 44 ||
            /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(key),
        )
      )
        throw new Error('无效的菜单键位')
      return [keys as MenuKeys]
    },
  ),
  captureWorkbenchTab: defineIpcInvoke<[WorkbenchCaptureRect], string | null>(
    'window:captureWorkbenchTab',
    (args) => {
      const rect = args[0] as WorkbenchCaptureRect
      if (
        args.length !== 1 ||
        !rect ||
        typeof rect !== 'object' ||
        Array.isArray(rect) ||
        Object.keys(rect).length !== 4 ||
        ![rect.x, rect.y, rect.width, rect.height].every(
          (n) => Number.isSafeInteger(n) && n >= 0 && n <= 100_000,
        ) ||
        !rect.width ||
        !rect.height
      )
        throw new Error('无效的标签页截图区域')
      return [rect]
    },
  ),
  copyContextImage: defineIpcInvoke<[number, number], WindowOperationResult>(
    'window:copyContextImage',
    (args) => {
      if (
        args.length !== 2 ||
        !args.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100_000)
      )
        throw new Error('无效的图片位置')
      return [args[0] as number, args[1] as number]
    },
  ),
  recording: defineIpcInvoke<[RecordingCommand], RecordingSnapshot>(
    'window:recording',
    parseRecordingCommand,
  ),
  toggleFullscreen: defineNoArgsIpc<ToggleFullscreenResult>('window:toggleFullscreen'),
  setFullscreen: defineIpcInvoke<[boolean], SetFullscreenResult>('window:setFullscreen', (args) => {
    if (args.length !== 1 || typeof args[0] !== 'boolean') {
      throw new Error('window:setFullscreen 需要 1 个布尔参数')
    }
    return [args[0]]
  }),
  toggleDevtools: defineNoArgsIpc<WindowOperationResult>('window:toggleDevtools'),
  reload: defineNoArgsIpc<WindowOperationResult>('window:reload'),
  requestClose: defineNoArgsIpc<WindowOperationResult>('window:requestClose'),
  isForeground: defineNoArgsIpc<boolean>('window:isForeground'),
  focusRenderer: defineNoArgsIpc<WindowOperationResult>('window:focusRenderer'),
  setShortcutCaptureGuard: defineIpcInvoke<[ShortcutCaptureGuardInput], WindowOperationResult>(
    'window:setShortcutCaptureGuard',
    (args) => {
      if (args.length !== 1) throw new Error('window:setShortcutCaptureGuard 需要 1 个参数')
      const input = args[0]
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('快捷键录制保护参数无效')
      }
      const candidate = input as Partial<ShortcutCaptureGuardInput>
      if (
        typeof candidate.sessionId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(candidate.sessionId) ||
        typeof candidate.active !== 'boolean' ||
        typeof candidate.timeoutMs !== 'number' ||
        !Number.isInteger(candidate.timeoutMs) ||
        candidate.timeoutMs < 1_000 ||
        candidate.timeoutMs > 60_000
      ) {
        throw new Error('快捷键录制保护参数无效')
      }
      return [candidate as ShortcutCaptureGuardInput]
    },
  ),
} as const

export const windowIpcEvents = {
  menuCommand: 'window:menuCommand',
  fullscreenExit: 'window:fullscreenExit',
  foregroundChanged: 'window:foregroundChanged',
  shortcutCaptureInput: 'window:shortcutCaptureInput',
} as const
