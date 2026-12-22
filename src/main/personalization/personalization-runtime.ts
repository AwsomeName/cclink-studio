import { app, BrowserWindow, dialog, nativeImage, shell, systemPreferences } from 'electron'
import { join, resolve } from 'node:path'
import { personalizationIpcContracts } from '../../shared/ipc/personalization-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import { macFinderAlias } from './finder-alias'
import { ICON_SOURCE_EXTENSIONS, renderIconFromFile } from './icon-image'
import { PersonalizationService, type PersonalizationSettingsPort } from './personalization-service'

/** 界面里最大显示 96pt，Retina 下 256 像素足够；原始 1024 图只给 Dock 和替身用。 */
const RENDERER_ICON_SIZE = 256

export function createPersonalizationService(
  settings: PersonalizationSettingsPort,
  getMainWindow: () => BrowserWindow | null,
): PersonalizationService {
  const appBundlePath = currentAppBundlePath()
  const defaultName = app.getName()
  let dockCustomized = false
  return new PersonalizationService({
    settings,
    directory: join(app.getPath('userData'), 'personalization'),
    desktopDirectory: app.getPath('desktop'),
    defaultName,
    appBundlePath,
    aliasUnsupportedReason: aliasUnsupportedReason(process.platform, appBundlePath),
    alias: macFinderAlias,
    dockTile: appBundlePath
      ? {
          resize: (png) =>
            nativeImage
              .createFromBuffer(png)
              .resize({ width: 512, height: 512, quality: 'best' })
              .toPNG(),
          notify: () =>
            systemPreferences.postNotification('com.cclink.studio.dock-icon-changed', {}, true),
        }
      : undefined,
    renderIcon: renderIconFromFile,
    toDataUrl: (png) => {
      const image = nativeImage.createFromBuffer(png)
      if (image.isEmpty()) throw new Error('图标文件已损坏')
      return image
        .resize({ width: RENDERER_ICON_SIZE, height: RENDERER_ICON_SIZE, quality: 'best' })
        .toDataURL()
    },
    apply: ({ name, iconPng }) => {
      const window = getMainWindow()
      if (window && !window.isDestroyed()) window.setTitle(name || defaultName)
      if (!app.dock) return
      if (iconPng) {
        app.dock.setIcon(nativeImage.createFromBuffer(iconPng))
        dockCustomized = true
      } else if (dockCustomized) {
        // 空图片让系统改回应用包自带图标；从未自定义过时不触碰 Dock。
        app.dock.setIcon(nativeImage.createEmpty())
        dockCustomized = false
      }
    },
  })
}

function currentAppBundlePath(): string | null {
  if (process.platform !== 'darwin' || !app.isPackaged) return null
  return resolve(app.getPath('exe'), '..', '..', '..')
}

export function aliasUnsupportedReason(
  platform: NodeJS.Platform,
  appBundlePath: string | null,
): string | null {
  if (platform !== 'darwin') return '桌面替身只支持 macOS'
  if (!appBundlePath) return '开发模式没有可供双击打开的应用，请在安装版中创建桌面替身'
  if (appBundlePath.includes('/AppTranslocation/') || appBundlePath.startsWith('/Volumes/'))
    return '请先把 Studio 拖到「应用程序」文件夹并重新打开，再创建桌面替身'
  return null
}

export function registerPersonalizationIpc(
  service: PersonalizationService,
  guard: TrustedRendererGuard,
): void {
  registerTrustedIpcContract(personalizationIpcContracts.getAppearance, guard, () =>
    service.getAppearance(),
  )
  registerTrustedIpcContract(personalizationIpcContracts.getDesktopAlias, guard, () =>
    service.getDesktopAlias(),
  )
  registerTrustedIpcContract(personalizationIpcContracts.chooseIcon, guard, async (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    if (!parent) return { success: false, error: '设置窗口已关闭' }
    const selected = await dialog.showOpenDialog(parent, {
      title: '选择工作台图标',
      buttonLabel: '选择',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ICON_SOURCE_EXTENSIONS }],
    })
    if (selected.canceled || !selected.filePaths.length) return { success: true, canceled: true }
    try {
      return { success: true, ...(await service.prepareIcon(selected.filePaths[0])) }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : '图片处理失败' }
    }
  })
  registerTrustedIpcContract(personalizationIpcContracts.save, guard, async (_event, input) => {
    try {
      return await service.save(input)
    } catch (error) {
      console.error('[Personalization] 保存失败:', error)
      return { success: false, error: '保存失败，原来的名称和图标没有改变' }
    }
  })
  registerTrustedIpcContract(
    personalizationIpcContracts.createDesktopAlias,
    guard,
    (_event, action) => service.createDesktopAlias(action),
  )
  registerTrustedIpcContract(personalizationIpcContracts.revealDesktopAlias, guard, async () => {
    const path = await service.locateDesktopAlias().catch(() => null)
    if (!path) return { success: false, error: '没有找到替身，它可能已被删除' }
    shell.showItemInFolder(path)
    return { success: true }
  })
}
