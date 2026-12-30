import { BrowserWindow } from 'electron'
import { pathToFileURL } from 'node:url'
import { appDisplayName } from './app-metadata'
import { installRendererContextMenu } from '../browser/browser-context-menu'
import { isAllowedMainRendererUrl } from '../ipc/trusted-renderer-guard'
import { syncWindowsTitleBar, titleBarOptions } from './windows-title-bar'

const TOP_BAR_HEIGHT = 49

interface CreateMainWindowOptions {
  isDev: boolean
  preloadPath: string
  rendererUrl?: string
  rendererHtmlPath: string
  appZoomLevel?: number
  /** 用户自定义的工作台名称；空串或缺省时使用默认名称 */
  title?: string
}

/** 创建 CCLink Studio 主窗口并加载 renderer，不负责业务 runtime 装配。 */
export function createMainWindow(options: CreateMainWindowOptions): BrowserWindow {
  const rendererEntryUrl = resolveMainRendererEntryUrl(options)
  const window = new BrowserWindow({
    width: 1400,
    height: 900,
    show: false,
    title: options.title || appDisplayName(options.isDev),
    ...titleBarOptions(TOP_BAR_HEIGHT),
    webPreferences: {
      preload: options.preloadPath,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  syncWindowsTitleBar(window, TOP_BAR_HEIGHT)
  installMainRendererCsp(window, rendererEntryUrl, options.isDev)
  installRendererContextMenu(window, window.webContents, () =>
    isAllowedMainRendererUrl(window.webContents.getURL(), rendererEntryUrl),
  )
  window.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedMainRendererUrl(targetUrl, rendererEntryUrl)) event.preventDefault()
  })
  // 标题由主进程统一决定，不让页面 <title> 覆盖自定义名称。
  window.on('page-title-updated', (event) => event.preventDefault())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.setZoomLevel(options.appZoomLevel ?? 0)

  // 内嵌网页导航也可能触发 ready-to-show。只在启动时展示一次，避免重新激活后台窗口。
  window.once('ready-to-show', () => {
    if (!window.isDestroyed() && !window.isVisible()) window.show()
  })

  if (options.isDev && options.rendererUrl) {
    void window.loadURL(options.rendererUrl)
  } else {
    void window.loadFile(options.rendererHtmlPath)
  }

  return window
}

export function resolveMainRendererEntryUrl(options: CreateMainWindowOptions): string {
  if (options.isDev && options.rendererUrl) return options.rendererUrl
  return pathToFileURL(options.rendererHtmlPath).href
}

export function buildMainRendererCsp(rendererEntryUrl: string, isDev: boolean): string {
  const entry = new URL(rendererEntryUrl)
  const developmentSources = isDev
    ? ` ${entry.origin} ${entry.protocol === 'https:' ? 'wss:' : 'ws:'}//${entry.host}`
    : ''
  const scriptSources = isDev ? "'self' 'unsafe-inline'" : "'self'"
  return [
    "default-src 'self'",
    `script-src ${scriptSources}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' data: blob: studio-remote-media:",
    "font-src 'self' data:",
    `connect-src 'self'${developmentSources}`,
    "worker-src 'self' blob:",
    "frame-src 'self' data: blob: studio-product-mockup:",
    'object-src data:',
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
}

function installMainRendererCsp(
  window: BrowserWindow,
  rendererEntryUrl: string,
  isDev: boolean,
): void {
  const csp = buildMainRendererCsp(rendererEntryUrl, isDev)
  const entry = new URL(rendererEntryUrl)
  const urls = entry.protocol === 'file:' ? ['file:///*'] : [`${entry.origin}/*`]
  const webRequest = window.webContents.session.webRequest
  webRequest.onHeadersReceived({ urls }, (details, callback) => {
    if (
      details.resourceType !== 'mainFrame' ||
      !isAllowedMainRendererUrl(details.url, rendererEntryUrl)
    ) {
      callback({ responseHeaders: details.responseHeaders })
      return
    }
    const responseHeaders = { ...details.responseHeaders }
    for (const key of Object.keys(responseHeaders)) {
      if (key.toLowerCase() === 'content-security-policy') delete responseHeaders[key]
    }
    responseHeaders['Content-Security-Policy'] = [csp]
    // 界面卡死时允许主进程采集 JS 调用栈（webFrameMain.collectJavaScriptCallStack）。
    responseHeaders['Document-Policy'] = ['include-js-call-stacks-in-crash-reports']
    callback({ responseHeaders })
  })
  window.on('closed', () => webRequest.onHeadersReceived(null))
}
