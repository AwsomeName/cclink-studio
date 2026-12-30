import { workspaceRefKey } from '../../shared/workspace-ref'
import { isAbsolute, join } from 'node:path'
import { app, nativeTheme, screen } from 'electron'
import { BrowserManager, MAIN_BROWSER_HOST_ID } from '../browser/browser-manager'
import { BrowserTaskRuntime } from '../browser/browser-task-runtime'
import { BrowserDownloadStore } from '../browser/browser-download-store'
import { BrowserAuthProcessService } from '../browser/browser-auth-process-service'
import { registerBrowserIpc } from '../ipc/browser-ipc'
import { BrowserInstanceStore } from '../persistence/browser-instance-store'
import { registerDialogIpc } from '../ipc/dialog-ipc'
import { WindowRecorder } from '../recording/window-recorder'
import { registerWindowIpc } from '../ipc/window-ipc'
import { registerAndroidIpc, type PhoneDeliveryHost } from '../ipc/android-ipc'
import { PhoneBindingStore } from '../android/phone-binding-store'
import { KnownAndroidStore } from '../android/known-android-store'
import { phonePlatformForOrigin } from '../../shared/ipc/android-phone-apps'
import { AdbBridge } from '../android/adb-bridge'
import { ActiveDeviceManager } from '../android/active-device-manager'
import { PhysicalDeviceManager } from '../android/physical-device-manager'
import { ScrcpyBridge } from '../android/scrcpy-bridge'
import { registerPersonalizationIpc } from '../personalization/personalization-runtime'
import { installMacCommandMenu } from './mac-command-menu'
import { createVoiceBarView } from '../voice-bar/voice-bar-view'
import { createMainWindow } from './main-window'
import { installRendererHangMonitor } from '../diagnostics/renderer-hang-monitor'
import { getRuntimeLagSampler } from '../diagnostics/runtime-lag-sampler'
import { resolveMainRendererEntryUrl } from './main-window'
import {
  createTrustedRendererGuard,
  disposeTrustedIpcRegistrations,
} from '../ipc/trusted-renderer-guard'
import type { CclinkStudioRuntimeState } from './app-runtime'
import { runShutdownStep } from './shutdown'
import { WorkbenchWindowService } from '../workbench/workbench-window-service'
import { BrowserRecoveryHostRegistry } from '../workbench/browser-recovery-host-registry'
import { DetachableBrowserWindowController } from '../workbench/detachable-browser-window-controller'
import { createAuxiliaryBrowserWindow } from '../workbench/auxiliary-browser-window'
import { AgentWebResourceLaunchCoordinator } from '../web-resources/agent-web-resource-launch-coordinator'

interface CreateWindowRuntimeOptions {
  preloadPath: string
  auxiliaryPreloadPath?: string
  rendererUrl?: string
  rendererHtmlPath: string
}

export interface WindowCapabilityBootstrappers {
  browser: (runtime: CclinkStudioRuntimeState) => void
  android: (runtime: CclinkStudioRuntimeState) => void
}

export function createWindowRuntime(
  runtime: CclinkStudioRuntimeState,
  options: CreateWindowRuntimeOptions,
): void {
  nativeTheme.themeSource = runtime.settingsService?.getAll().themeSource ?? 'dark'
  runtime.mainWindow = createMainWindow({
    isDev: runtime.isDev,
    preloadPath: options.preloadPath,
    rendererUrl: options.rendererUrl,
    rendererHtmlPath: options.rendererHtmlPath,
    appZoomLevel: runtime.settingsService?.getAll().appZoomLevel ?? 0,
    title: runtime.personalizationService?.getAppearance().name,
  })
  if (!app.isPackaged && process.env.CCLINK_STUDIO_VOICE_BAR_PROBE === '1') {
    try {
      createVoiceBarView(runtime.mainWindow, join(__dirname, '../preload/voiceBarProbe.js'))
    } catch (error) {
      console.error('[VoiceBarProbe] 初始化失败', error)
    }
  }
  installRendererHangMonitor(runtime.mainWindow)
  getRuntimeLagSampler()?.attachMainWindow(runtime.mainWindow, () => {
    const windows = runtime.workbenchWindowService
    const detached = new Set(
      windows
        ?.getPlacementSnapshot()
        .filter((p) => p.windowId !== 'main')
        .map((p) => p.tabId),
    )
    return (
      runtime.browserManager?.diagnosticViews((tabId, workspace, host) => {
        if (host === 'main')
          return runtime.workbenchTabModel?.diagnosticPosition(tabId, workspace, detached) ?? null
        const placement = windows?.getPlacement(tabId)
        return placement?.windowId === host && placement.state === 'attached'
          ? placement.index + 1
          : null
      }) ?? []
    )
  })
  runtime.trustedRendererGuard = createTrustedRendererGuard(
    runtime.mainWindow,
    resolveMainRendererEntryUrl({
      isDev: runtime.isDev,
      preloadPath: options.preloadPath,
      rendererUrl: options.rendererUrl,
      rendererHtmlPath: options.rendererHtmlPath,
    }),
  )
  runtime.workbenchWindowService = new WorkbenchWindowService()
  const mainWorkbenchWindow = runtime.workbenchWindowService.registerWindow({
    windowId: 'main',
    role: 'main',
    workspaceKey: null,
  })
  runtime.mainWindow.webContents.on('did-finish-load', () => {
    try {
      runtime.workbenchWindowService?.markWindowReady('main', mainWorkbenchWindow.generation)
    } catch (error) {
      console.error('[WorkbenchWindow] 主窗口 ready 状态更新失败:', error)
    }
  })

  runtime.mainWindow.on('closed', () => {
    handleMainWindowClosed(runtime)
  })

  registerDialogIpc(runtime.mainWindow, runtime.trustedRendererGuard, () => runtime.fileService)
  runtime.windowRecorder = new WindowRecorder(
    runtime.mainWindow,
    () => runtime.workspaceStateService?.getActiveLocalWorkspace().workspacePath ?? null,
  )
  runtime.enterFullscreenAfterUpdate = registerWindowIpc(
    runtime.mainWindow,
    runtime.trustedRendererGuard,
    runtime.windowRecorder,
    installMacCommandMenu(runtime.mainWindow),
  )
  if (runtime.personalizationService) {
    // 启动页就要用到名称和图标，因此随窗口一起注册，不等后续服务。
    registerPersonalizationIpc(runtime.personalizationService, runtime.trustedRendererGuard)
    runtime.personalizationService.applyAppearance()
    void runtime.personalizationService
      .repairDesktopAlias()
      .catch((error) => console.warn('[Personalization] 桌面替身自检失败:', error))
  }
  bootstrapWindowCapabilities(runtime)
  if (
    runtime.browserManager &&
    runtime.workbenchTabModel &&
    runtime.workbenchWindowService &&
    runtime.trustedRendererGuard
  ) {
    runtime.browserRecoveryHosts = new BrowserRecoveryHostRegistry(runtime.browserManager)
    runtime.detachableBrowserWindows = new DetachableBrowserWindowController({
      mainWindow: runtime.mainWindow,
      browserManager: runtime.browserManager,
      setNightMode: async (browserNightMode) => {
        await runtime.settingsService!.set({ browserNightMode })
      },
      tabModel: runtime.workbenchTabModel,
      windowService: runtime.workbenchWindowService,
      trustedRenderers: runtime.trustedRendererGuard,
      recoveryHosts: runtime.browserRecoveryHosts,
      createAuxiliaryWindow: (_windowId, dropPoint) =>
        createAuxiliaryBrowserWindow({
          isDev: runtime.isDev,
          preloadPath: options.auxiliaryPreloadPath ?? options.preloadPath,
          rendererUrl: options.rendererUrl,
          rendererHtmlPath: options.rendererHtmlPath,
          dropPoint,
        }),
      getCursorScreenPoint: () => screen.getCursorScreenPoint(),
    })
    runtime.detachableBrowserWindows.registerIpc()
  }
}

export function handleMainWindowClosed(
  runtime: CclinkStudioRuntimeState,
  requestQuit: () => void = () => app.quit(),
): void {
  const mainEntry = runtime.workbenchWindowService?.getWindow('main')
  if (mainEntry && mainEntry.state !== 'closed' && mainEntry.state !== 'failed') {
    runtime.workbenchWindowService?.closeWindow('main')
  }
  runtime.mainWindow = null
  runtime.enterFullscreenAfterUpdate = null
  try {
    runtime.detachableBrowserWindows?.destroy()
  } catch (error) {
    console.error('[WorkbenchWindow] 主窗口关闭时释放辅助窗口失败:', error)
  }
  runtime.detachableBrowserWindows = null
  runtime.browserRecoveryHosts = null
  requestQuit()
}

/**
 * 设置主 renderer 缩放。Browser View 由 renderer 完成新布局后的 bounds 上报对齐；
 * 不能用旧 CSS bounds 乘新缩放系数做中间刷新，否则会先错位一次再跳回正确位置。
 */
export function applyWindowZoomLevel(runtime: CclinkStudioRuntimeState, zoomLevel: number): void {
  const mainWindow = runtime.mainWindow
  if (!mainWindow || mainWindow.isDestroyed()) return
  try {
    mainWindow.webContents.setZoomLevel(zoomLevel)
  } catch (error) {
    console.warn('[CCLink Studio] 应用界面缩放失败，保留当前缩放:', error)
  }
}

export async function destroyWindowRuntime(runtime: CclinkStudioRuntimeState): Promise<void> {
  await runShutdownStep('WindowRecorder', () => runtime.windowRecorder?.dispose())
  runtime.windowRecorder = null
  await runShutdownStep('AgentWebResourceLaunchCoordinator', () =>
    runtime.agentWebResourceLaunchCoordinator?.dispose(),
  )
  await runShutdownStep('DetachableBrowserWindowController', () =>
    runtime.detachableBrowserWindows?.destroy(),
  )
  await runShutdownStep('BrowserAuthProcessService', () =>
    runtime.browserAuthProcessService?.destroy(),
  )
  await runShutdownStep('BrowserManager', () => runtime.browserManager?.destroy())
  await runShutdownStep('Browser login diagnostics', () =>
    runtime.browserManager?.flushLoginTrace?.(),
  )
  await runShutdownStep('ScrcpyBridge', () => runtime.scrcpyBridge?.disconnect())
  await runShutdownStep('ActiveDeviceManager', () => runtime.activeDeviceManager?.destroy())
  await runShutdownStep('PhysicalDeviceManager', () => runtime.physicalDeviceManager?.disconnect())
  await runShutdownStep('IPC registrations', () =>
    disposeTrustedIpcRegistrations(runtime.trustedRendererGuard),
  )
  await runShutdownStep('MainWindow', () => {
    if (runtime.mainWindow && !runtime.mainWindow.isDestroyed()) runtime.mainWindow.destroy()
  })

  runtime.mainWindow = null
  runtime.enterFullscreenAfterUpdate = null
  runtime.detachableBrowserWindows = null
  runtime.browserRecoveryHosts = null
  runtime.workbenchWindowService = null
  runtime.trustedRendererGuard = null
  runtime.browserManager = null
  runtime.browserTaskRuntime = null
  runtime.agentWebResourceLaunchCoordinator = null
  runtime.browserDownloadStore = null
  runtime.browserAuthProcessService = null
  runtime.browserInstanceStore = null
  runtime.adbBridge = null
  runtime.scrcpyBridge = null
  runtime.activeDeviceManager = null
  runtime.physicalDeviceManager = null
  runtime.knownAndroidStore = null
}

export function bootstrapWindowCapabilities(
  runtime: CclinkStudioRuntimeState,
  overrides: Partial<WindowCapabilityBootstrappers> = {},
): void {
  if (!runtime.mainWindow || !runtime.settingsService || !runtime.trustedRendererGuard) {
    throw new Error('窗口能力依赖的主窗口、设置或可信 renderer 尚未初始化')
  }

  const bootstrappers: WindowCapabilityBootstrappers = {
    browser: bootstrapBrowserWindowCapability,
    android: bootstrapAndroidWindowCapability,
    ...overrides,
  }
  startWindowCapability(runtime, 'browser', bootstrappers.browser, '浏览器自动化尚未连接')
  startWindowCapability(runtime, 'android', bootstrappers.android, '未连接用户真机')
}

function bootstrapBrowserWindowCapability(runtime: CclinkStudioRuntimeState): void {
  const mainWindow = runtime.mainWindow
  const trustedRendererGuard = runtime.trustedRendererGuard
  if (!mainWindow || !trustedRendererGuard) throw new Error('Browser 窗口依赖尚未初始化')
  const settings = runtime.settingsService!.getAll()
  runtime.browserManager = new BrowserManager(mainWindow, {
    projectTabs: {
      owner: () => runtime.localIdentityService?.currentOwnerKey ?? null,
      verify: async (key, owner) => {
        if (
          !runtime.workspaceStateService ||
          runtime.localIdentityService?.currentOwnerKey !== owner
        )
          throw Error('未能核实本机项目归属')
        return (await runtime.workspaceStateService.registeredWorkIdentity(key, owner)).projectId
      },
      binding: (key, owner, id) => runtime.workbenchTabModel?.browserBinding(key, owner, id),
    },
    zoomMode: settings.defaultZoomMode,
    viewMode: settings.defaultDeviceMode,
    loginTrace: {
      file: join(app.getPath('userData'), 'browser-login-trace.json'),
      resolve: ({ accountId, profileId }) => {
        const service = runtime.webResourceService
        const id = accountId ?? service?.resolveAccountIdByProfile(profileId)
        const result = id && service?.resolveLaunch(id)
        if (!result || !result.success) return null
        return {
          accountId: result.data.webResourceRef.accountId,
          profileId: result.data.browserProfileId,
          entryUrl: result.data.entryUrl,
        }
      },
    },
  })
  const browser = runtime.browserManager
  browser.setBrowserNightMode(settings.browserNightMode)
  const offNightMode = runtime.settingsService!.onDidChange(({ browserNightMode }) => {
    if (runtime.browserManager !== browser || browser.browserNightMode === browserNightMode) return
    browser.setBrowserNightMode(browserNightMode)
    runtime.detachableBrowserWindows?.publishNightMode()
  })
  trustedRendererGuard.ipcRegistrations?.onDispose(offNightMode)
  void runtime.webResourceService
    ?.reconcileDrafts((profileId) => runtime.browserManager!.clearProfileData(profileId))
    .catch((error) => console.error('[CCLink Studio] 遗留网站账号草稿回收失败:', error))
  runtime.browserInstanceStore = new BrowserInstanceStore()
  void runtime.browserInstanceStore
    .load()
    .then(() => runtime.browserInstanceStore?.clear())
    .catch((error) => console.error('[CCLink Studio] Browser 实例状态加载失败:', error))
  runtime.browserManager.attachInstanceStore(runtime.browserInstanceStore)
  runtime.browserAuthProcessService = new BrowserAuthProcessService(
    mainWindow,
    runtime.browserManager,
    runtime.credentialService,
  )
  runtime.browserManager.attachBrowserAuthRequestHandler((request) =>
    runtime.browserAuthProcessService?.open(request),
  )
  runtime.browserManager.attachBrowserHttpAuthRequestHandler((request, callback) => {
    const service = runtime.browserAuthProcessService
    if (!service) {
      callback()
      return
    }
    service.openHttpBasic(request, callback)
  })
  runtime.browserTaskRuntime = new BrowserTaskRuntime(
    mainWindow,
    (tabId, channel, payload) =>
      runtime.browserManager?.sendToTabOwner(tabId, channel, payload) ?? false,
  )
  runtime.agentWebResourceLaunchCoordinator = new AgentWebResourceLaunchCoordinator(
    mainWindow,
    trustedRendererGuard,
  )
  runtime.browserDownloadStore = new BrowserDownloadStore(
    mainWindow,
    (workspaceKey) => resolveDownloadWorkspace(runtime.workspaceStateService, workspaceKey),
    (tabId, channel, payload) => {
      const manager = runtime.browserManager
      const sent = manager?.sendToTabOwner(tabId, channel, payload)
      // The main workbench also projects downloads started in a detached browser.
      return Boolean(sent && manager?.getViewOwnerWindowId(tabId) === MAIN_BROWSER_HOST_ID)
    },
    runtime.settingsService!,
  )
  runtime.browserManager.attachTaskRuntime(runtime.browserTaskRuntime)
  runtime.browserManager.attachDownloads(runtime.browserDownloadStore, runtime.browserTaskRuntime)
  void runtime.browserDownloadStore
    .load()
    .catch((error) => console.error('[CCLink Studio] Browser 下载状态加载失败:', error))
  runtime.browserManager.onViewDestroyed((tabId) =>
    runtime.browserTaskRuntime?.cancelTasksForTab(tabId, 'tab_closed'),
  )
  runtime.browserManager.onViewDestroyed((tabId) =>
    runtime.browserAuthProcessService?.cancelForTab(tabId),
  )
  const unsubscribe = runtime.workspaceStateService?.onActiveWorkspaceChanged(() => {
    const active = runtime.workspaceStateService?.getActivation()
    if (active) runtime.browserManager?.commitWorkspace(workspaceRefKey(active.ref))
  })
  if (unsubscribe) trustedRendererGuard.ipcRegistrations?.onDispose(unsubscribe)
  registerBrowserIpc(
    runtime.browserManager,
    trustedRendererGuard,
    runtime.browserInstanceStore,
    runtime.browserTaskRuntime,
    runtime.browserDownloadStore,
    () => runtime.playwrightBridge,
    runtime.workspaceStateService,
    () => runtime.fileService,
  )
}

export async function resolveDownloadWorkspace(
  workspace: CclinkStudioRuntimeState['workspaceStateService'],
  workspaceKey: string | null,
): Promise<string | null> {
  if (workspace && workspaceKey && isAbsolute(workspaceKey)) {
    const bound = await workspace.resolveLocalWorkspace(workspaceKey)
    if (bound.valid && bound.workspacePath === workspaceKey) {
      try {
        await workspace.assertWorkspaceOrigin(workspaceKey)
        return bound.workspacePath
      } catch {
        return null
      }
    }
  }
  return null
}

function bootstrapAndroidWindowCapability(runtime: CclinkStudioRuntimeState): void {
  const mainWindow = runtime.mainWindow
  const trustedRendererGuard = runtime.trustedRendererGuard
  if (!mainWindow || !trustedRendererGuard) throw new Error('Android 窗口依赖尚未初始化')
  runtime.adbBridge = new AdbBridge()
  runtime.scrcpyBridge = new ScrcpyBridge(mainWindow, async () => {
    const resource = await runtime.runtimeComponentManager?.acquireRuntimeResource('scrcpy-server')
    if (!resource) return null
    const path = resource?.files['scrcpy-server.jar']
    if (!path) {
      resource.release()
      return null
    }
    return {
      path,
      version: '2.3.1' as const,
      source: 'managed' as const,
      release: resource.release,
    }
  })
  runtime.activeDeviceManager = new ActiveDeviceManager()
  const mirror = runtime.scrcpyBridge
  runtime.activeDeviceManager.onChanged(() => {
    void mirror.disconnect()
  })
  runtime.physicalDeviceManager = new PhysicalDeviceManager(
    runtime.adbBridge,
    runtime.activeDeviceManager,
  )
  runtime.knownAndroidStore = new KnownAndroidStore(
    join(app.getPath('userData'), 'android', 'known-devices.json'),
  )
  registerAndroidIpc(
    runtime.adbBridge,
    mainWindow,
    runtime.scrcpyBridge,
    runtime.activeDeviceManager,
    runtime.physicalDeviceManager,
    trustedRendererGuard,
    runtime.fileService,
    createPhoneDeliveryHost(runtime),
    runtime.knownAndroidStore,
  )
  console.log('[CCLink Studio] Android 模块已注册（真机连接）')
}

/** 手机投递宿主：绑定归 PhoneBindingStore，进度只写 WebAffair。 */
function createPhoneDeliveryHost(runtime: CclinkStudioRuntimeState): PhoneDeliveryHost {
  return {
    bindings: new PhoneBindingStore(join(app.getPath('userData'), 'android-phone-bindings.json')),
    resolveWorkspaceId: async (workspacePath) =>
      (await runtime.workspaceStateService?.getLocalProjectId(workspacePath)) ?? null,
    accountPlatform: (accountId) => {
      const catalog = runtime.webResourceService?.getSnapshot()
      if (!catalog?.success) return { ok: false, message: '账号目录暂不可用' }
      const account = catalog.data.accounts.find((item) => item.id === accountId)
      if (!account || account.archivedAt || account.mergedIntoAccountId)
        return { ok: false, message: '账号不存在或已归档' }
      const website = catalog.data.websites.find((item) => item.id === account.websiteId)
      return { ok: true, platform: website ? phonePlatformForOrigin(website.origin) : null }
    },
    record: async (affair, workspaceId, report) => {
      const service = runtime.webAffairService
      if (!service) return { ok: false, message: '投递服务不可用' }
      const saved = await service.recordPhoneDeviceStep(
        affair.id,
        workspaceId,
        affair.updatedAt,
        report,
      )
      return saved.success ? { ok: true } : { ok: false, message: saved.error.message }
    },
    prepareAffair: async ({ workspacePath, workspaceId, affairId, checkMaterials }) => {
      const service = runtime.webAffairService
      if (!service) throw Error('工作空间或投递服务不可用')
      const result = service.getProjectSnapshot(workspaceId)
      const affair = result.success && result.data.affairs.find((item) => item.id === affairId)
      if (
        !affair ||
        !affair.phoneDelivery ||
        affair.workspaceRef.kind !== 'local' ||
        affair.workspaceRef.path !== workspacePath
      )
        throw Error('未找到当前工作空间的手机投递')
      const catalog = runtime.webResourceService?.getSnapshot()
      if (
        !catalog?.success ||
        !catalog.data.accounts.some(
          (item) =>
            item.id === affair.accountIds[0] &&
            item.principalId === affair.principalId &&
            !item.archivedAt &&
            !item.mergedIntoAccountId,
        )
      )
        throw Error('投递账号已不可用')
      if (!checkMaterials) return affair
      const checked = await runtime.articlePublishingService?.inspectSource(
        {
          workspaceRef: affair.workspaceRef,
          markdownPath: affair.materials[0].path,
          submission: affair.submission,
        },
        workspaceId,
      )
      if (!checked?.success || checked.data.blockers.length)
        throw Error('定稿或配图检查未通过，请重新核对')
      const expected = [
        checked.data.source.markdownPath,
        ...(checked.data.phoneImagePaths ??
          checked.data.assets
            .filter((asset) => asset.kind === 'local')
            .map((asset) => asset.sourcePath)),
      ]
      if (
        expected.length !== affair.materials.length ||
        expected.some((path, index) => path !== affair.materials[index].path)
      )
        throw Error('定稿配图已更改，请重新核对')
      return affair
    },
  }
}

function startWindowCapability(
  runtime: CclinkStudioRuntimeState,
  capability: 'browser' | 'android',
  bootstrap: (runtime: CclinkStudioRuntimeState) => void,
  unavailableReason: string,
): void {
  try {
    bootstrap(runtime)
    runtime.capabilities.unavailable(capability, unavailableReason)
  } catch (error) {
    resetWindowCapability(runtime, capability)
    runtime.capabilities.failed(capability, error)
    console.error(`[CCLink Studio] ${capability} 窗口能力初始化失败:`, error)
  }
}

function resetWindowCapability(
  runtime: CclinkStudioRuntimeState,
  capability: 'browser' | 'android',
): void {
  if (capability === 'browser') {
    try {
      runtime.browserAuthProcessService?.destroy()
    } catch {
      // 失败路径释放仅做 best effort。
    }
    try {
      runtime.browserManager?.destroy()
    } catch {
      // 失败路径释放仅做 best effort。
    }
    runtime.browserManager = null
    runtime.browserTaskRuntime = null
    runtime.browserDownloadStore = null
    runtime.browserAuthProcessService = null
    runtime.browserInstanceStore = null
    return
  }

  void runtime.scrcpyBridge?.disconnect().catch(() => undefined)
  try {
    runtime.activeDeviceManager?.destroy()
  } catch {
    // 失败路径释放仅做 best effort。
  }
  void runtime.physicalDeviceManager?.disconnect().catch(() => undefined)
  runtime.adbBridge = null
  runtime.scrcpyBridge = null
  runtime.activeDeviceManager = null
  runtime.physicalDeviceManager = null
  runtime.knownAndroidStore = null
}
