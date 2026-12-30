import { nativeTheme, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'

/** 与 renderer 的 --bg-titlebar 对应；高度比顶栏少 1px，露出底部分隔线。 */
function overlay(height: number) {
  return nativeTheme.shouldUseDarkColors
    ? { color: '#191c22', symbolColor: '#d4d4d4', height }
    : { color: '#e9edf3', symbolColor: '#333333', height }
}

/** Mac 沿用 hiddenInset；Windows 用系统自带的最小化、最大化和关闭按钮。 */
export function titleBarOptions(
  height: number,
  platform: NodeJS.Platform = process.platform,
): Pick<BrowserWindowConstructorOptions, 'titleBarStyle' | 'titleBarOverlay'> {
  if (platform !== 'win32') return { titleBarStyle: 'hiddenInset' }
  return { titleBarStyle: 'hidden', titleBarOverlay: overlay(height) }
}

/** 切换深浅主题时，同步系统按钮区域的颜色。 */
export function syncWindowsTitleBar(
  window: BrowserWindow,
  height: number,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== 'win32') return
  const update = () => {
    if (!window.isDestroyed()) window.setTitleBarOverlay(overlay(height))
  }
  nativeTheme.on('updated', update)
  window.once('closed', () => nativeTheme.off('updated', update))
}
