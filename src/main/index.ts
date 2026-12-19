import { app, BrowserWindow, protocol } from 'electron'
import { DOCUMENT_SCHEME } from '../shared/ipc/remote'
import { MEDIA_SCHEME } from './codexhost/codexhost-media'
import { join } from 'path'
import {
  configureAppCommandLine,
  ensureSingleInstance,
  registerProcessErrorHandlers,
} from './runtime/app-lifecycle'
import { createRuntimeState } from './runtime/app-runtime'
import { bootstrapRuntime, rebuildRuntime } from './runtime/bootstrap-runtime'
import { shutdownRuntime } from './runtime/shutdown-runtime'
import { configureFixedUserDataPath, resolveMainUserDataOverride } from './runtime/user-data-path'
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
      scheme: 'studio-personal',
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
    { scheme: DOCUMENT_SCHEME, privileges: { standard: true, secure: true, corsEnabled: true } },
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } },
  ])
  configureFixedUserDataPath(app, resolveMainUserDataOverride(app.isPackaged))
  if (!ensureSingleInstance(app)) return
  initWorkspaceSwitchTrace({ userDataPath: app.getPath('userData'), appVersion: app.getVersion() })
  initRuntimeLagSampler({
    userDataPath: app.getPath('userData'),
    appVersion: app.getVersion(),
    getAppMetrics: () => (app.isReady() ? app.getAppMetrics() : []),
  })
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
    if (!window.isVisible()) window.show()
    window.focus()
  }

  installMediaPermissionPolicy(app, {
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

  void app.whenReady().then(async () => {
    protocol.handle(
      MEDIA_SCHEME,
      (request) =>
        runtime.codexHostRemoteProvider?.media.respond(request) ??
        new Response(null, { status: 404 }),
    )
    await bootstrapRuntime(runtime, windowOptions)
    const updated = await runtime.updateService?.acknowledgeStartup(process.argv)
    if (updated && process.platform === 'darwin') runtime.enterFullscreenAfterUpdate?.()

    app.on('activate', async () => {
      if (runtime.mainWindow && !runtime.mainWindow.isVisible()) {
        showMainWindow()
        return
      }
      if (BrowserWindow.getAllWindows().length === 0) {
        try {
          await rebuildRuntime(runtime)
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

  let shutdownStarted = false

  async function gracefulShutdown(): Promise<void> {
    if (shutdownStarted) return
    shutdownStarted = true

    console.log('[CCLink Studio] 开始优雅退出...')
    await shutdownRuntime(runtime)
    console.log('[CCLink Studio] 优雅退出完成')
  }

  app.on('will-quit', async (event) => {
    event.preventDefault()
    try {
      await gracefulShutdown()
    } catch (error) {
      console.error('[CCLink Studio] 优雅退出失败:', error)
    }
    app.exit(0)
  })

  app.on('window-all-closed', () => {
    app.quit()
  })
}
