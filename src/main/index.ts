import { externalOpenQueue } from './fs/external-open-queue'
import { fsIpcEvents } from '../shared/ipc/fs'
import { app, BrowserWindow, protocol, dialog } from 'electron'
import { initializeBrowserAutomationMode } from './playwright/browser-automation-mode'
import { DOCUMENT_SCHEME } from '../shared/ipc/remote'
import { MEDIA_SCHEME, projectMedia } from './fs/media-streams'
import { PRODUCT_MOCKUP_SCHEME, productMockupProtocol } from './fs/product-mockup-protocol'
import { join } from 'path'
import { createRequire } from 'node:module'
import {
  configureAppCommandLine,
  ensureSingleInstance,
  registerProcessErrorHandlers,
} from './runtime/app-lifecycle'
import { preparePackagedCheck } from './runtime/packaged-check-profile'
import { seedCheck, runPackagedCheck } from './runtime/packaged-self-check'
import { createRuntimeState } from './runtime/app-runtime'
import { bootstrapRuntime, rebuildRuntime } from './runtime/bootstrap-runtime'
import { shutdownRuntime } from './runtime/shutdown-runtime'
import { configureFixedUserDataPath, resolveMainUserDataOverride } from './runtime/user-data-path'
import { ensureWindowsKnownFolders } from './runtime/windows-known-folders'
import { parseBrowserAuthChildOptions } from './browser/browser-auth-contract'
import { configureBrowserAuthChildApp, runBrowserAuthChild } from './browser/browser-auth-child'
import { parseCleanBrowserChildOptions } from './browser/clean-browser-contract'
import { configureCleanBrowserChildApp, runCleanBrowserChild } from './browser/clean-browser-child'
import { parseBrowserHttpAuthChildOptions } from '../shared/ipc/browser-http-auth'
import {
  configureBrowserHttpAuthChildApp,
  runBrowserHttpAuthChild,
} from './browser/browser-http-auth-child'
import { parseTerminalBrowserOpenUrl } from './terminal/terminal-browser-launcher'
import { installMainDiagnosticCapture } from './diagnostics/main-diagnostic-log'
import { initRendererErrorStore } from './diagnostics/renderer-error-store'
import { initWorkspaceSwitchTrace } from './diagnostics/workspace-switch-trace-store'
import { initRuntimeLagSampler } from './diagnostics/runtime-lag-sampler'
import { networkProxyController } from './network/network-proxy'
import { installMediaPermissionPolicy } from './security/media-permission-policy'

installMainDiagnosticCapture()

const browserAuthChildOptions = parseBrowserAuthChildOptions(process.argv)
const browserHttpAuthChildOptions = parseBrowserHttpAuthChildOptions(process.argv)
const cleanBrowserChildOptions = parseCleanBrowserChildOptions(process.argv)

if (browserAuthChildOptions) {
  startBrowserAuthChild()
} else if (browserHttpAuthChildOptions) {
  startBrowserHttpAuthChild()
} else if (cleanBrowserChildOptions) {
  startCleanBrowserChild()
} else {
  startMainApplication()
}

function startBrowserHttpAuthChild(): void {
  configureBrowserHttpAuthChildApp(app, browserHttpAuthChildOptions!)
  registerProcessErrorHandlers()

  void app.whenReady().then(async () => {
    await runBrowserHttpAuthChild(browserHttpAuthChildOptions!)
  })
  app.on('window-all-closed', () => app.quit())
}

function startBrowserAuthChild(): void {
  configureBrowserAuthChildApp(app, browserAuthChildOptions!)
  registerProcessErrorHandlers()

  void app.whenReady().then(async () => {
    await runBrowserAuthChild(browserAuthChildOptions!)
  })
  app.on('window-all-closed', () => app.quit())
}

function startCleanBrowserChild(): void {
  configureCleanBrowserChildApp(app, cleanBrowserChildOptions!)
  registerProcessErrorHandlers()

  void app.whenReady().then(async () => {
    await runCleanBrowserChild(cleanBrowserChildOptions!)
  })
  app.on('window-all-closed', () => app.quit())
}

function startMainApplication(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'studio-capability',
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
    {
      scheme: 'studio-personal',
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
    { scheme: DOCUMENT_SCHEME, privileges: { standard: true, secure: true, corsEnabled: true } },
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } },
    { scheme: PRODUCT_MOCKUP_SCHEME, privileges: { standard: true, secure: true } },
  ])
  let check: ReturnType<typeof preparePackagedCheck>
  try {
    check = preparePackagedCheck(app.isPackaged)
  } catch (error) {
    console.error('Invalid packaged check environment', error)
    app.exit(1)
    return
  }
  if (check) {
    app.setPath('home', check.home)
    app.setPath('appData', check.home)
    app.setAppLogsPath(check.home)
    app.setPath('downloads', check.home)
  }
  ensureWindowsKnownFolders(app)
  configureFixedUserDataPath(app, resolveMainUserDataOverride(app.isPackaged))
  if (!ensureSingleInstance(app)) return
  initWorkspaceSwitchTrace({ userDataPath: app.getPath('userData'), appVersion: app.getVersion() })
  initRendererErrorStore({ userDataPath: app.getPath('userData'), appVersion: app.getVersion() })
  initRuntimeLagSampler({
    userDataPath: app.getPath('userData'),
    appVersion: app.getVersion(),
    getAppMetrics: () => (app.isReady() ? app.getAppMetrics() : []),
  })
  initializeBrowserAutomationMode(app.getPath('userData'))
  configureAppCommandLine(app)
  registerProcessErrorHandlers()
  networkProxyController.installSessionTracking(app)

  const runtime = createRuntimeState(!app.isPackaged)
  if (process.platform === 'darwin') {
    app.on('before-quit', (event) => {
      if (!runtime.mainWindow || !runtime.rendererWorkspaceStateFlush) return
      // 先保存主窗口。真正 closed 后会清空 mainWindow 并再次调用 app.quit()。
      event.preventDefault()
      runtime.rendererWorkspaceStateFlush.requestCloseAfterFlush()
    })
  }

  function showMainWindow(): void {
    const window = runtime.mainWindow
    if (!window || window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    if (process.platform === 'darwin') app.focus({ steal: true })
    window.show()
    window.focus()
  }

  installMediaPermissionPolicy(app, {
    allowDisplayCapture: (id) => runtime.captureTicket.allowed(id),
    mainWebContentsId: () => {
      const window = runtime.mainWindow
      return window && !window.isDestroyed() ? window.webContents.id : null
    },
  })
  const windowOptions = {
    preloadPath: join(__dirname, '../preload/index.js'),
    auxiliaryPreloadPath: join(__dirname, '../preload/auxiliary.js'),
    rendererUrl: process.env['ELECTRON_RENDERER_URL'],
    rendererHtmlPath: join(__dirname, '../renderer/index.html'),
  }

  let shutdownStarted = false
  let rebuilding: Promise<void> | undefined
  function ensureWindow() {
    // A Dock activation or queued Finder open must not restart services during quit.
    if (shutdownStarted) return Promise.resolve()
    if (runtime.mainWindow && !runtime.mainWindow.isDestroyed()) return Promise.resolve()
    return (rebuilding ??= rebuildRuntime(runtime).finally(() => {
      rebuilding = undefined
    }))
  }

  function wakeWorkbench() {
    void startup
      .then(async () => {
        await ensureWindow()
        if (shutdownStarted) return
        showMainWindow()
        // No paths on the notification channel. A trusted main frame fetches pending batches.
        runtime.mainWindow?.webContents.send(fsIpcEvents.externalOpenPending)
      })
      .catch((error) => console.error('[Finder] 无法唤起工作台', error))
  }
  if (process.platform === 'darwin') {
    app.on('open-file', (event, path) => {
      event.preventDefault()
      if (externalOpenQueue.isReturning(path)) {
        showMainWindow()
        void dialog.showMessageBox({
          type: 'info',
          message: '文件被系统返回到 Studio，请在 Finder 的「显示简介」中更改默认应用。',
        })
        return
      }
      externalOpenQueue.enqueue(path, wakeWorkbench)
    })
  }

  const startup = app.whenReady().then(async () => {
    protocol.handle(MEDIA_SCHEME, (request) =>
      request.url.startsWith(MEDIA_SCHEME + '://video/')
        ? projectMedia.respond(request)
        : (runtime.codexHostRemoteProvider?.media.respond(request) ??
          new Response(null, { status: 404 })),
    )
    protocol.handle(PRODUCT_MOCKUP_SCHEME, (request) => productMockupProtocol.respond(request))
    if (check) await seedCheck(check)
    await bootstrapRuntime(runtime, windowOptions)
    if (check) {
      await runPackagedCheck(runtime, check, windowOptions.rendererHtmlPath)
      app.quit()
      return
    }
    const updated = await runtime.updateService?.acknowledgeStartup(process.argv)
    if (updated && process.platform === 'darwin') runtime.enterFullscreenAfterUpdate?.()

    app.on('activate', async () => {
      if (shutdownStarted) return
      if (runtime.mainWindow && !runtime.mainWindow.isVisible()) {
        showMainWindow()
        return
      }
      if (BrowserWindow.getAllWindows().length === 0) {
        try {
          await ensureWindow()
        } catch (error) {
          console.error('[CCLink Studio] 窗口重建失败:', error)
        }
      }
    })

    app.on('second-instance', (_event, commandLine) => {
      const terminalUrl = parseTerminalBrowserOpenUrl(commandLine)
      if (terminalUrl) {
        runtime.browserAuthProcessService?.openExternalUrl(terminalUrl)
        return
      }
      showMainWindow()
    })
  })

  let checkFailed = false
  if (check)
    void startup.catch((error) => {
      checkFailed = true
      console.error('Packaged check failed', error)
      app.quit()
    })
  app.on('will-quit', async (event) => {
    event.preventDefault()
    // A second quit must never bypass a pending save or exit sync.
    if (shutdownStarted) return
    shutdownStarted = true
    console.log('[CCLink Studio] 开始优雅退出...')
    try {
      await shutdownRuntime(runtime)
      console.log('[CCLink Studio] 优雅退出完成')
    } catch (error) {
      console.error('[CCLink Studio] 优雅退出失败:', error)
    }
    if (process.platform === 'darwin') {
      try {
        createRequire(__filename)('./mac-quit.node')
      } catch {
        console.warn('[CCLink Studio] macOS 退出调度不可用，继续正常退出')
      }
    }
    app.exit(checkFailed ? 1 : 0)
  })

  app.on('window-all-closed', () => {
    app.quit()
  })
}
