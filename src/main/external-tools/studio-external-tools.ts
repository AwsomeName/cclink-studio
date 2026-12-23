import { requireIdleHost } from '../codexhost/codexhost-desktop-install'
import { signedFreeroutingRelease } from './freerouting-component'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { app, dialog, shell, type BrowserWindow } from 'electron'
import { EXTERNAL_TOOLS, type ExternalToolId } from '../../shared/external-tools'
import { AdbBridge } from '../android/adb-bridge'
import type { MediaRenderService } from '../media-production/media-render-service'
import type { SettingsService } from '../settings/settings-service'
import {
  createExternalToolProbes,
  type ExternalToolProbeDependencies,
} from './external-tool-probes'
import { ExternalToolService } from './external-tool-service'
import { userAppRelease } from './user-app-catalog'
import { UserAppInstaller } from './user-app-installer'

export interface StudioExternalToolsDependencies extends Pick<
  ExternalToolProbeDependencies,
  'workspace' | 'files'
> {
  settings: () => SettingsService | null
  mediaRender: () => MediaRenderService | null
  adbBridge: () => AdbBridge | null
  mainWindow: () => BrowserWindow | null
}

/** Picking `FreeCAD.app` itself is the natural choice in Finder; use the command line inside it. */
const FREECAD_INSIDE_APP = [
  'Contents/Resources/bin/freecadcmd',
  'Contents/Resources/bin/FreeCADCmd',
  'Contents/MacOS/FreeCADCmd',
  'Contents/MacOS/FreeCAD',
]

export function createStudioExternalToolService(
  deps: StudioExternalToolsDependencies,
): ExternalToolService {
  let ownAdb: AdbBridge | null = null
  const installer = new UserAppInstaller({
    stateDir: join(app.getPath('userData'), 'external-tools'),
    studioDir: app.getPath('userData'),
    beforeReplace: (_id, path) => requireIdleHost(path),
    trash: (path) => shell.trashItem(path),
  })
  return new ExternalToolService({
    workspaceGeneration: () => deps.workspace().generation,
    installer: {
      release: (id) => (id === 'freerouting' ? signedFreeroutingRelease() : userAppRelease(id)),
      install: (release, signal, onProgress) => installer.install(release, signal, onProgress),
      uninstall: (toolId) => installer.uninstall(toolId),
      readReceipt: (toolId) => installer.readReceipt(toolId),
    },
    systemInstall: async (toolId) => {
      if (toolId !== 'git' || process.platform !== 'darwin') {
        throw new Error(`${EXTERNAL_TOOLS[toolId].name} 没有可调起的系统安装程序`)
      }
      await openCommandLineToolsInstaller()
    },
    probes: createExternalToolProbes({
      files: deps.files,
      workspace: deps.workspace,
      freecadPath: () => deps.settings()?.getAll().freecadPath,
      mediaRender: deps.mediaRender,
      // Discovery only; a bridge of our own when Android automation hasn't started.
      adbBridge: () => deps.adbBridge() ?? (ownAdb ??= new AdbBridge()),
    }),
    choosePath: async (toolId: ExternalToolId) => {
      if (!EXTERNAL_TOOLS[toolId].pathConfigurable || toolId !== 'freecad') {
        throw new Error(`${EXTERNAL_TOOLS[toolId].name} 不支持手动选择路径`)
      }
      const settings = deps.settings()
      if (!settings) throw new Error('设置服务尚未启动')
      const options = {
        title: '选择 FreeCAD',
        buttonLabel: '使用这个 FreeCAD',
        properties: ['openFile' as const],
      }
      const window = deps.mainWindow()
      const result =
        window && !window.isDestroyed()
          ? await dialog.showOpenDialog(window, options)
          : await dialog.showOpenDialog(options)
      const picked = result.canceled ? undefined : result.filePaths[0]
      if (!picked) return null
      const executable = picked.endsWith('.app') ? await insideApp(picked) : picked
      await settings.set({ freecadPath: executable })
      return executable
    },
    openWebsite: (toolId) => shell.openExternal(EXTERNAL_TOOLS[toolId].website),
  })
}

async function insideApp(bundle: string): Promise<string> {
  for (const relative of FREECAD_INSIDE_APP) {
    const candidate = join(bundle, relative)
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      /* next */
    }
  }
  // Saved anyway, so the card shows exactly which path was rejected.
  return join(bundle, FREECAD_INSIDE_APP[0])
}

/** Apple's own installer window; it needs no password from Studio and the user confirms there. */
function openCommandLineToolsInstaller(): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      '/usr/bin/xcode-select',
      ['--install'],
      { timeout: 15_000 },
      (error, stdout, stderr) => {
        if (!error) return resolve()
        const output = `${stderr}${stdout}`
        if (/already installed/i.test(output)) {
          reject(new Error('Apple 命令行工具已经装好；点“重新检测”'))
          return
        }
        reject(
          new Error(`无法打开 Apple 的安装窗口：${(output || error.message).trim().slice(0, 200)}`),
        )
      },
    )
  })
}
