import { canBorrowViewDebugger, serializeDebuggerAccess } from './browser-debugger-access'
import {
  clipboard,
  dialog,
  nativeImage,
  screen,
  shell,
  type BrowserWindow,
  type WebContents,
} from 'electron'
import { randomUUID } from 'node:crypto'
import type { ScreenshotScope, ScreenshotPreview, ScreenshotOutput } from '../../shared/ipc/browser'
import type { BrowserDownloadStore } from './browser-download-store'
import { saveBrowserImage } from './save-browser-image'

export function pageAddress(raw: string, external = false): URL {
  const url = URL.parse(raw)
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    throw new Error('当前页面没有可用的网页地址')
  if (external) {
    const secret =
      /^(?:code|.*token|id[_-]?token[_-]?hint|session(?:[_-]?id)?|ticket|password|passwd|(?:client[_-]?)?secret|signature|api[_-]?key|authorization|samlresponse|assertion)$/i
    // Hash routes and their return paths can both contain '?'. Inspect all keys
    // without dropping an earlier credential or changing the address we open.
    const fragment = new URLSearchParams(url.hash.slice(1).replaceAll('?', '&'))
    if (
      /\/(?:oauth2?|auth|login)\/callback(?:\/|$)/i.test(url.pathname) ||
      [...url.searchParams.keys(), ...fragment.keys()].some((k) => secret.test(k))
    ) {
      throw new Error('此网址可能包含登录凭证，不能交给系统浏览器')
    }
  }
  return url
}

export async function sharePageAddress(
  parent: BrowserWindow,
  raw: string,
  external: boolean,
  valid: () => boolean,
): Promise<boolean> {
  const url = pageAddress(raw, external)
  if (!external) {
    clipboard.writeText(url.href)
    return true
  }
  const result = await dialog.showMessageBox(parent, {
    type: 'question',
    buttons: ['取消', '打开'],
    cancelId: 0,
    defaultId: 0,
    message: '用系统浏览器打开 ' + url.host + '？',
    detail: '网址会交给默认浏览器。Studio 的登录状态不会同步，你可能需要重新登录。\n\n' + url.href,
  })
  if (result.response !== 1) return false
  if (!valid()) throw new Error('目标网页已变化，请重新打开')
  try {
    await shell.openExternal(url.href)
    return true
  } catch {
    throw new Error('无法打开系统浏览器，请尝试复制当前网址')
  }
}

export function checkShotSize(width: number, height: number): void {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 16384 ||
    height > 16384 ||
    width * height > 32_000_000
  )
    throw new Error('截图尺寸超出限制，请截取可见区域')
}

async function capturePng(
  wc: WebContents,
  parent: BrowserWindow,
  scope: ScreenshotScope,
): Promise<Buffer> {
  if (scope === 'visible') {
    const image = await wc.capturePage()
    if (image.isEmpty()) throw new Error('未能截取网页，请重试')
    return image.toPNG()
  }
  return serializeDebuggerAccess(wc.debugger, () => captureFullPage(wc, parent))
}

async function captureFullPage(wc: WebContents, parent: BrowserWindow): Promise<Buffer> {
  const cdp = wc.debugger
  // Restoring a native view may briefly hold a session. Never detach another owner's client.
  if (cdp.isAttached() && !canBorrowViewDebugger(cdp)) {
    await new Promise<void>((resolve) => {
      const released = () => {
        clearTimeout(timer)
        cdp.removeListener('detach', released)
        resolve()
      }
      const timer = setTimeout(released, 1200)
      cdp.once('detach', released)
    })
  }
  if (wc.isDestroyed()) throw new Error('网页已关闭')
  const borrowed = canBorrowViewDebugger(cdp)
  if (!borrowed && cdp.isAttached()) throw new Error('当前页正被调试，请改用可见区域截图')
  if (!borrowed) cdp.attach('1.3')
  let detached = false
  const onDetach = () => {
    detached = true
  }
  cdp.once('detach', onDetach)
  try {
    const { cssContentSize } = await cdp.sendCommand('Page.getLayoutMetrics')
    const width = Math.ceil(cssContentSize.width),
      height = Math.ceil(cssContentSize.height)
    const factor = screen.getDisplayMatching(parent.getBounds()).scaleFactor * wc.getZoomFactor()
    checkShotSize(width, height)
    checkShotSize(Math.ceil(width * factor), Math.ceil(height * factor))
    if (detached || (borrowed && !canBorrowViewDebugger(cdp)))
      throw new Error('调试会话已变化，请重试')
    const { data } = await cdp.sendCommand('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height, scale: 1 },
    })
    if (detached || (borrowed && !canBorrowViewDebugger(cdp)))
      throw new Error('调试会话已变化，请重试')
    return Buffer.from(data, 'base64')
  } finally {
    cdp.removeListener('detach', onDetach)
    if (!borrowed && !detached && !wc.isDestroyed() && cdp.isAttached()) cdp.detach()
  }
}

export class PageScreenshots {
  private pending?: {
    token: string
    tabId: string
    png: Buffer
    valid: () => boolean
    timer: ReturnType<typeof setTimeout>
  }
  private capturing = false
  clear(tabId?: string): void {
    if (!this.pending || (tabId && tabId !== this.pending.tabId)) return
    clearTimeout(this.pending.timer)
    this.pending = undefined
  }
  async preview(
    tabId: string,
    wc: WebContents,
    parent: BrowserWindow,
    scope: ScreenshotScope,
    valid: () => boolean,
  ): Promise<ScreenshotPreview> {
    if (this.capturing) throw new Error('正在截图，请稍候')
    this.capturing = true
    try {
      const png = await capturePng(wc, parent, scope)
      if (!valid()) throw new Error('网页已变化，请重新截图')
      if (png.length < 24 || png.length > 50 * 1024 * 1024)
        throw new Error('图片过大或不完整，请改用可见区域截图')
      const width = png.readUInt32BE(16),
        height = png.readUInt32BE(20)
      checkShotSize(width, height)
      const image = nativeImage.createFromBuffer(png)
      if (image.isEmpty()) throw new Error('截图为空，请重试')
      const preview = (width > 720 ? image.resize({ width: 720 }) : image).toDataURL()
      this.clear()
      const token = randomUUID()
      this.pending = { token, tabId, png, valid, timer: setTimeout(() => this.clear(), 5 * 60_000) }
      return { token, width, height, preview }
    } finally {
      this.capturing = false
    }
  }

  async output(
    tabId: string,
    token: string,
    output: ScreenshotOutput,
    parent: BrowserWindow,
    workspaceKey: string | null,
    store?: BrowserDownloadStore,
  ): Promise<void> {
    const shot = this.pending
    if (!shot || shot.token !== token || tabId !== shot.tabId) {
      if (output === 'discard') return
      throw new Error('预览已失效，请重新截图')
    }
    this.clear()
    if (output === 'discard') return
    if (!shot.valid()) throw new Error('网页已变化，请重新截图')
    if (output === 'copy') {
      clipboard.writeImage(nativeImage.createFromBuffer(shot.png))
      return
    }
    if (!store) throw new Error('下载服务不可用')
    const name = '网页截图-' + new Date().toISOString().replace(/\D/g, '').slice(0, 14)
    // A local source identifier keeps the page's private query out of download history.
    await saveBrowserImage(
      store,
      {
        sourceUrl: 'studio-screenshot://local/' + token,
        sourceTabId: tabId,
        workspaceKey,
        destination: 'downloads',
        suggestedTitle: name,
      },
      {
        fetch: async () =>
          new Response(new Uint8Array(shot.png), {
            headers: {
              'content-type': 'image/png',
              'content-disposition':
                "attachment; filename*=UTF-8''" + encodeURIComponent(name + '.png'),
            },
          }),
        choosePath: async (defaultPath) => {
          const choice = await dialog.showSaveDialog(parent, {
            defaultPath,
            properties: ['createDirectory', 'showOverwriteConfirmation'],
          })
          return choice.canceled ? undefined : choice.filePath
        },
      },
    )
  }
}
