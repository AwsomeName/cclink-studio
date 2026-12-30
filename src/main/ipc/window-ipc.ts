/**
 * window-ipc — 窗口控制 IPC 处理器
 *
 * 提供窗口相关的 IPC channel：
 * - window:toggleFullscreen — 切换全屏
 * - window:setFullscreen    — 设置全屏并返回之前的状态
 * - window:toggleDevtools   — 切换开发者工具
 * - window:reload           — 重新加载窗口
 * - window:focusRenderer    — 从内嵌视图把原生焦点切回工作台
 */

import { app, nativeImage, nativeTheme, type BrowserWindow } from 'electron'
import { isLocalSiteContents } from '../browser/local-site'
import { isNativeOverlay } from '../workbench/native-overlay'
import { captureWindowPixels } from '../workbench/window-composite'
import type { WindowRecorder } from '../recording/window-recorder'
import { windowIpc, type MenuKeys } from '../../shared/ipc/window'
import { windowIpcEvents } from '../../shared/ipc/window'
import { keyChordFromKeyboardEvent, type KeyChord } from '../../shared/keybindings'
import type { TrustedRendererGuard } from './trusted-renderer-guard'
import { registerTrustedIpcContract } from './trusted-renderer-guard'

export function registerWindowIpc(
  mainWindow: BrowserWindow,
  trustedRendererGuard: TrustedRendererGuard,
  recorder?: WindowRecorder,
  syncMenuKeys?: (keys: MenuKeys) => void,
): () => void {
  registerTrustedIpcContract(windowIpc.setThemeSource, trustedRendererGuard, (event, theme) => {
    if (mainWindow.isDestroyed() || event.sender !== mainWindow.webContents)
      return { success: false } as const
    // Chromium 会同步更新已有和新建网页的 prefers-color-scheme，无需刷新页面。
    nativeTheme.themeSource = theme
    return {
      success: true,
      resolvedTheme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    } as const
  })
  registerTrustedIpcContract(windowIpc.syncMenuKeys, trustedRendererGuard, (event, keys) => {
    if (mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || !syncMenuKeys)
      return { success: false }
    syncMenuKeys(keys)
    return { success: true }
  })
  registerTrustedIpcContract(windowIpc.recording, trustedRendererGuard, (event, command) => {
    if (!recorder || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents)
      return { phase: 'failed' as const, message: '仅支持 Studio 主窗口录屏' }
    return recorder.command(command)
  })
  let shortcutCaptureSession: { id: string; expiresAt: number } | null = null
  let shortcutCaptureTimer: NodeJS.Timeout | null = null
  const clearShortcutCapture = (): void => {
    shortcutCaptureSession = null
    if (shortcutCaptureTimer) clearTimeout(shortcutCaptureTimer)
    shortcutCaptureTimer = null
  }

  const interceptNativeCaptureShortcut = (event: Electron.Event, input: Electron.Input): void => {
    if (
      input.type === 'keyDown' &&
      !input.isAutoRepeat &&
      (input.key === 'Escape' || input.code === 'Escape') &&
      input.meta &&
      !input.alt &&
      !input.control &&
      !input.shift &&
      mainWindow.isFullScreen()
    ) {
      // Notify the workbench even when the native key equivalent bypasses DOM keydown.
      mainWindow.webContents.send(windowIpcEvents.fullscreenExit)
    }
    const session = shortcutCaptureSession
    if (!session || Date.now() >= session.expiresAt || input.type !== 'keyDown') {
      if (session && Date.now() >= session.expiresAt) clearShortcutCapture()
      return
    }
    const primary = process.platform === 'darwin' ? input.meta : input.control
    if (
      !primary ||
      input.isComposing ||
      input.isAutoRepeat ||
      ![
        'KeyQ',
        'KeyW',
        'KeyH',
        'KeyM',
        'KeyZ',
        'KeyC',
        'KeyX',
        'KeyV',
        'KeyA',
        'KeyI',
        'KeyF',
      ].includes(input.code)
    )
      return
    const chord = keyChordFromKeyboardEvent(
      {
        code: input.code,
        metaKey: input.meta,
        ctrlKey: input.control,
        altKey: input.alt,
        shiftKey: input.shift,
      },
      process.platform === 'darwin',
    ) as KeyChord | null
    if (!chord) return
    event.preventDefault()
    mainWindow.webContents.send(windowIpcEvents.shortcutCaptureInput, {
      sessionId: session.id,
      chord,
    })
  }
  mainWindow.webContents.on('before-input-event', interceptNativeCaptureShortcut)
  mainWindow.on('blur', clearShortcutCapture)
  mainWindow.on('closed', clearShortcutCapture)

  const foreground = (): boolean =>
    !mainWindow.isDestroyed() &&
    mainWindow.isFocused() &&
    mainWindow.isVisible() &&
    !mainWindow.isMinimized()
  const notify = (): void => {
    if (!mainWindow.isDestroyed())
      mainWindow.webContents.send(windowIpcEvents.foregroundChanged, foreground())
  }
  mainWindow.on('focus', notify)
  mainWindow.on('blur', notify)
  mainWindow.on('minimize', notify)
  mainWindow.on('restore', notify)
  mainWindow.on('show', notify)
  mainWindow.on('hide', notify)
  registerTrustedIpcContract(windowIpc.isForeground, trustedRendererGuard, foreground)

  registerTrustedIpcContract(
    windowIpc.captureWorkbenchTab,
    trustedRendererGuard,
    async (event, rect) => {
      if (!foreground() || event.sender !== mainWindow.webContents || event.sender.isDestroyed())
        return null
      // CSS pixels -> window DIP. Round both edges inward to exclude adjacent panels.
      const zoom = event.sender.getZoomFactor()
      if (!Number.isFinite(zoom) || zoom <= 0) return null
      const { width, height } = mainWindow.getContentBounds()
      const x = Math.ceil(rect.x * zoom)
      const y = Math.ceil(rect.y * zoom)
      const right = Math.floor((rect.x + rect.width) * zoom)
      const bottom = Math.floor((rect.y + rect.height) * zoom)
      if (right > width || bottom > height || right <= x || bottom <= y) return null
      try {
        const { output, size } = await captureWindowPixels(
          mainWindow,
          {
            region: { x, y, width: right - x, height: bottom - y },
            canCapture: (contents) => !isLocalSiteContents(contents),
          },
          (view) => isNativeOverlay(mainWindow, view),
        )
        if (!foreground() || event.sender.isDestroyed() || event.sender.getZoomFactor() !== zoom)
          return null
        return nativeImage.createFromBitmap(output, size).toDataURL()
      } catch {
        return null
      }
    },
  )

  registerTrustedIpcContract(windowIpc.copyContextImage, trustedRendererGuard, (event, x, y) => {
    if (!foreground() || event.sender !== mainWindow.webContents || event.sender.isDestroyed())
      return { success: false }
    const zoom = event.sender.getZoomFactor()
    const { width, height } = mainWindow.getContentBounds()
    const left = Math.round(x * zoom)
    const top = Math.round(y * zoom)
    if (left >= width || top >= height) return { success: false }
    event.sender.copyImageAt(left, top)
    return { success: true }
  })

  // macOS updates isFullScreen() asynchronously. If the user reverses direction
  // during the animation, apply the latest request when the transition completes.
  let requestedFullscreen: boolean | null = null
  const setFullscreen = (fullscreen: boolean) => {
    if (mainWindow.isDestroyed()) return { success: false }
    const transitioning = requestedFullscreen !== null
    const previous = requestedFullscreen ?? mainWindow.isFullScreen()
    if (previous !== fullscreen) {
      requestedFullscreen = fullscreen
      if (!transitioning) mainWindow.setFullScreen(fullscreen)
    }
    return { success: true, fullscreen, previous }
  }
  const finishFullscreenTransition = (actual: boolean): void => {
    if (requestedFullscreen === null) return
    if (requestedFullscreen === actual) requestedFullscreen = null
    else mainWindow.setFullScreen(requestedFullscreen)
  }
  mainWindow.on('enter-full-screen', () => finishFullscreenTransition(true))
  mainWindow.on('leave-full-screen', () => {
    finishFullscreenTransition(false)
    if (requestedFullscreen !== true) mainWindow.webContents.send(windowIpcEvents.fullscreenExit)
  })

  registerTrustedIpcContract(windowIpc.toggleFullscreen, trustedRendererGuard, () => {
    if (mainWindow.isDestroyed()) return { success: false }
    return setFullscreen(!(requestedFullscreen ?? mainWindow.isFullScreen()))
  })

  registerTrustedIpcContract(windowIpc.setFullscreen, trustedRendererGuard, (_event, fullscreen) =>
    setFullscreen(fullscreen),
  )

  /** 切换开发者工具 */
  registerTrustedIpcContract(windowIpc.toggleDevtools, trustedRendererGuard, () => {
    if (mainWindow.isDestroyed()) return { success: false }
    mainWindow.webContents.toggleDevTools()
    return { success: true }
  })

  /** 重新加载窗口 */
  registerTrustedIpcContract(windowIpc.reload, trustedRendererGuard, () => {
    if (mainWindow.isDestroyed()) return { success: false }
    mainWindow.reload()
    return { success: true }
  })

  registerTrustedIpcContract(windowIpc.requestClose, trustedRendererGuard, () => {
    if (mainWindow.isDestroyed()) return { success: false }
    // 既有受信任的程序化关闭请求用于完整退出，保留保存和清理流程。
    if (process.platform === 'darwin') app.quit()
    else mainWindow.close()
    return { success: true }
  })

  registerTrustedIpcContract(windowIpc.focusRenderer, trustedRendererGuard, () => {
    if (mainWindow.isDestroyed()) return { success: false }
    mainWindow.webContents.focus()
    return { success: true }
  })

  registerTrustedIpcContract(
    windowIpc.setShortcutCaptureGuard,
    trustedRendererGuard,
    (_event, input) => {
      if (mainWindow.isDestroyed()) return { success: false }
      if (!input.active) {
        if (shortcutCaptureSession?.id === input.sessionId) clearShortcutCapture()
        return { success: true }
      }
      clearShortcutCapture()
      shortcutCaptureSession = { id: input.sessionId, expiresAt: Date.now() + input.timeoutMs }
      shortcutCaptureTimer = setTimeout(clearShortcutCapture, input.timeoutMs)
      return { success: true }
    },
  )

  console.log('[WindowIPC] 窗口控制 IPC 已注册')
  // 更新重启沿用手动切换的过渡状态，动画期间仍可退出全屏。
  return () => {
    if (mainWindow.isDestroyed() || mainWindow.isMinimized() || !mainWindow.isVisible()) return
    if (requestedFullscreen === null) setFullscreen(true)
  }
}
