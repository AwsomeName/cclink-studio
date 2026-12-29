import {
  BrowserWindow,
  desktopCapturer,
  screen,
  systemPreferences,
  type NativeImage,
} from 'electron'
import type {
  CaptureAccess,
  CaptureListResult,
  CaptureSource,
} from '../../shared/ipc/local-capture'
import { macWindows } from './mac-windows'

export function access(): CaptureAccess {
  if (process.platform !== 'darwin') return 'granted'
  try {
    return systemPreferences.getMediaAccessStatus('screen')
  } catch {
    return 'unknown'
  }
}
function studioWindows() {
  return new Set(
    BrowserWindow.getAllWindows()
      .filter((w) => !w.isDestroyed())
      .map((w) => w.getMediaSourceId().split(':')[1]),
  )
}
function encode(image: NativeImage | null, icon = false) {
  try {
    if (!image || image.isEmpty()) return null
    return icon
      ? 'data:image/png;base64,' + image.toPNG().toString('base64')
      : 'data:image/jpeg;base64,' + image.toJPEG(70).toString('base64')
  } catch {
    return null
  }
}
export function containsStudio(win: BrowserWindow, displayId: string) {
  return !!displayId && String(screen.getDisplayMatching(win.getBounds()).id) === displayId
}

export async function listSources(win: BrowserWindow): Promise<CaptureListResult> {
  const status = access()
  if (status !== 'granted') return { ok: false, reason: 'permission', access: status }
  try {
    const [sources, windows] = await Promise.all([
      desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 320, height: 200 },
        fetchWindowIcons: true,
      }),
      process.platform === 'darwin' ? macWindows() : [],
    ])
    const own = studioWindows()
    const displays = screen.getAllDisplays()
    const primary = screen.getPrimaryDisplay()
    const result: CaptureSource[] = []
    let monitors = 0,
      apps = 0
    for (const source of sources) {
      const { id, display_id } = source
      const monitor = id.startsWith('screen:')
      const number = id.split(':')[1]
      const meta = monitor ? undefined : windows.find((w) => w.id === Number(number))
      if (!monitor && (own.has(number) || meta?.pid === process.pid)) continue
      const display = monitor ? displays.find((d) => String(d.id) === display_id) : undefined
      const appName = monitor ? '本机屏幕' : (meta?.app.trim() ?? '').slice(0, 200)
      const title = (
        monitor
          ? display?.label.trim() || '显示器 ' + (monitors + 1)
          : source.name.trim() || appName
      ).slice(0, 200)
      if (!title || (monitor ? ++monitors > 16 : ++apps > 80)) continue
      result.push({
        id,
        kind: monitor ? 'display' : 'window',
        title,
        appName,
        width: display?.size.width ?? meta?.w ?? null,
        height: display?.size.height ?? meta?.h ?? null,
        thumbnail: encode(source.thumbnail),
        icon: encode(source.appIcon, true),
        containsStudio: monitor && containsStudio(win, display_id),
        primary: display?.id === primary.id,
      })
    }
    return { ok: true, sources: result, canFocus: process.platform === 'darwin' }
  } catch {
    return { ok: false, reason: 'failed', access: access() }
  }
}

export async function lookupSource(id: string) {
  const monitor = id.startsWith('screen:')
  const sources = await desktopCapturer.getSources({
    types: [monitor ? 'screen' : 'window'],
    thumbnailSize: { width: 0, height: 0 },
  })
  if (!monitor && studioWindows().has(id.split(':')[1])) return undefined
  return sources.find((s) => s.id === id)
}
export async function sourceVisible(id: string): Promise<boolean | null> {
  try {
    return access() === 'granted' ? !!(await lookupSource(id)) : null
  } catch {
    return null
  }
}
