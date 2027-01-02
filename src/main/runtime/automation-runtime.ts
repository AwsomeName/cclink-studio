import { kaggleComputeModule } from '../mcp/modules/kaggle-compute'
import { AppDevelopmentTools } from '../mcp/modules/app-development'
import { hostsIpcEvents } from '../../shared/ipc/hosts'
import { LocalDelegation } from '../session-delegation/local'
import { modalComputeModule } from '../mcp/modules/modal-compute'
import { cloudStorageModule } from '../mcp/modules/cloud-storage'
import { colabModule } from '../mcp/modules/colab-compute'
import { localBackendModule } from '../mcp/modules/local-backend'
import { cloudModule } from '../mcp/modules/cloud-services'
import { localHostingWorkspace } from '../local-backends/company-products'
import { isFixedSpacePath, findFixedSpaceRoleByPath } from '../../shared/fixed-spaces'
import { pdfReadModule } from '../pdf/pdf-read-module'
import { terminalReadModule } from '../terminal/terminal-mounts'
import { EdaToolModule } from '../mcp/modules/eda'
import { edaIpcEvents } from '../../shared/ipc/eda'
import { workspaceCommandModule } from '../agent-core/tools/workspace-command'
import { ownerCodexCommand } from '../agent-core/tools/owner-codex-command'
import { VideoToolModule } from '../mcp/modules/video'
import { startBrowserAutomation, stopBrowserAutomation } from './browser-automation'
import { McpToolHost } from '../mcp/tool-host'
import { BrowserToolModule } from '../mcp/modules/browser'
import { EditorToolModule } from '../mcp/modules/editor'
import { registerEditorIpc } from '../ipc/editor-ipc'
import { MeshyToolModule } from '../mcp/modules/meshy'
import { ImageGenerationToolModule } from '../mcp/modules/image-generation'
import { WebSearchToolModule } from '../mcp/modules/web-search'
import { FoodPurchaseToolModule } from '../mcp/modules/food-purchase'
import { AgyToolModule } from '../mcp/modules/agy'
import { AgyDelegationService } from '../agent/agy-delegation-service'
import { CodexHostDelegationService } from '../codexhost/codexhost-delegation-service'
import { isOwnOrigin } from '../codexhost/codexhost-origin'
import { CodexHostDelegateToolModule } from '../mcp/modules/codexhost-delegate'
import { SshHostsToolModule } from '../mcp/modules/ssh-hosts'
import { StudioSessionToolModule } from '../mcp/modules/session'
import { HardwareToolModule } from '../mcp/modules/hardware'
import { CadToolModule } from '../mcp/modules/cad'
import { AndroidToolModule } from '../mcp/modules/android'
import { AgentDeviceManager } from '../android/agent-device-manager'
import { AgentDeviceToolModule } from '../mcp/modules/agent-device'
import { DataSourceToolModule } from '../mcp/modules/data-source'
import { WebAffairToolModule } from '../mcp/modules/web-affairs'
import { WebResourceToolModule } from '../mcp/modules/web-resources'
import { ReminderToolModule } from '../mcp/modules/reminders'
import { ScheduledTaskToolModule } from '../mcp/modules/scheduled-task'
import type { ToolModule } from '../mcp/types'
import type { AgentCapabilityName } from '../../shared/agent-protocol'
import type { CclinkStudioRuntimeState } from './app-runtime'
import { runShutdownStep } from './shutdown'
import { ArticlePublishingBrowserPolicy } from '../article-publishing/article-publishing-browser-policy'

const browserCdpRecoverySmokeHandlers = new WeakMap<
  CclinkStudioRuntimeState,
  (message: unknown) => void
>()
const agyDelegationServices = new WeakMap<CclinkStudioRuntimeState, AgyDelegationService>()

export async function bootstrapAutomationRuntime(runtime: CclinkStudioRuntimeState): Promise<void> {
  if (
    !runtime.mainWindow ||
    !runtime.permissionManager ||
    !runtime.fileService ||
    !runtime.trustedRendererGuard
  ) {
    throw new Error('自动化 runtime 依赖的窗口、可信 renderer 或权限系统尚未初始化')
  }

  try {
    runtime.editorModule = new EditorToolModule(runtime.mainWindow, runtime.fileService)
    registerEditorIpc(runtime.editorModule, runtime.trustedRendererGuard)
    runtime.capabilities.ready('editor')
  } catch (error) {
    runtime.editorModule = null
    runtime.capabilities.failed('editor', error)
    console.error('[CCLink Studio] Editor 工具初始化失败:', error)
  }

  try {
    runtime.toolHost = new McpToolHost(
      runtime.permissionManager,
      runtime.mcpClientMgr ?? undefined,
      runtime.fileService.assertMachineBrowsable,
    )
    if (runtime.productRuns)
      runtime.toolHost.registerModule(new AppDevelopmentTools(runtime.productRuns))
    runtime.toolHost.registerModule(ownerCodexCommand)
    runtime.toolHost.registerModule(workspaceCommandModule)
    runtime.toolHost.registerModule(terminalReadModule(runtime))
    runtime.toolHost.registerModule(pdfReadModule(runtime.fileService))
    const codexHostDelegation = new CodexHostDelegationService({
      wake: runtime.sessionOpenCoordinator?.wake,
      notifyUnreadable: (id, message) => {
        runtime.scheduledTaskService?.reminders?.notifications.send(
          'notifyMessage',
          '远程委派需要核对',
          message,
          { kind: 'codexhost', id },
        )
      },
      changed: () => {
        const win = runtime.mainWindow
        if (win && !win.isDestroyed()) win.webContents.send(hostsIpcEvents.usageChanged)
      },
      connectionIdentity: (id) => runtime.codexHostConnections?.get(id)?.origin,
      provider: () => runtime.codexHostRemoteProvider,
      sessions: () => runtime.codexHostSessionService,
      hosts: () => runtime.hostService,
      isThisMachine: (machineId) => {
        const origin = runtime.codexHostConnections?.get(machineId)?.origin
        return !!origin && isOwnOrigin(origin)
      },
    })
    runtime.codexHostDelegation = codexHostDelegation
    runtime.toolHost.registerModule(new CodexHostDelegateToolModule(codexHostDelegation))
    runtime.toolHost.registerModule(new SshHostsToolModule(() => runtime.hostService))
    if (runtime.sessionOpenCoordinator) {
      const delegation = runtime.agentRuntimeStateStore
        ? new LocalDelegation(
            runtime.sessionOpenCoordinator.records,
            runtime.agentRuntimeStateStore,
            runtime.sessionOpenCoordinator,
            () => runtime.agentBridge,
          )
        : undefined
      runtime.toolHost.registerModule(
        new StudioSessionToolModule(runtime.sessionOpenCoordinator, delegation),
      )
    }
    runtime.cclinkRemoteService?.setToolAuthorizationHost(runtime.toolHost)
  } catch (error) {
    runtime.toolHost = null
    runtime.capabilities.failed('mcp', error)
    console.error('[CCLink Studio] MCP 工具主机创建失败:', error)
  }

  await startBrowserAutomation(runtime)
  if (runtime.playwrightBridge && !runtime.playwrightBridge.onDemand)
    registerBrowserCdpRecoverySmoke(runtime)

  if (!runtime.toolHost) return

  if (runtime.kaggleCompute)
    runtime.toolHost.registerModule(
      kaggleComputeModule(
        () => runtime.kaggleCompute,
        (path) => findFixedSpaceRoleByPath(runtime.workspaceStateService?.getFixedSpaces(), path),
      ),
    )
  if (runtime.modalCompute)
    runtime.toolHost.registerModule(modalComputeModule(() => runtime.modalCompute))
  if (runtime.cloudStorage)
    runtime.toolHost.registerModule(cloudStorageModule(() => runtime.cloudStorage))
  if (runtime.colab) runtime.toolHost.registerModule(colabModule(() => runtime.colab))
  const ordinary = (root: string) =>
    !!runtime.workspaceStateService &&
    !isFixedSpacePath(runtime.workspaceStateService.getFixedSpaces(), root)
  const openProject = (root: string) =>
    runtime.workspaceStateService?.isLocalProjectOpen(root) ?? false
  runtime.toolHost.registerModule(
    cloudModule(runtime.trustedRendererGuard, () => runtime.cloudService, ordinary, openProject),
  )
  runtime.toolHost.registerModule(
    localBackendModule(
      runtime.trustedRendererGuard,
      () => runtime.localBackends,
      (root) => localHostingWorkspace(runtime.workspaceStateService, root),
      openProject,
    ),
  )
  const articlePublishingBrowserPolicy =
    runtime.webAffairService && runtime.workspaceStateService
      ? new ArticlePublishingBrowserPolicy(
          runtime.webAffairService,
          async (workspacePath) =>
            runtime.workspaceStateService?.getLocalProjectId(workspacePath) ?? null,
          runtime.playwrightBridge,
          runtime.browserTaskRuntime,
          async (attemptId) =>
            runtime.articlePublishingService?.awaitBrowserRuntimeConvergence(attemptId),
          runtime.browserManager,
          runtime.publishingAdapter ?? undefined,
        )
      : null

  if (runtime.playwrightBridge) {
    registerToolModule(
      runtime,
      'browser',
      () =>
        new BrowserToolModule(
          runtime.playwrightBridge!,
          runtime.browserTaskRuntime,
          runtime.browserManager,
          runtime.webResourceService,
          articlePublishingBrowserPolicy,
          runtime.fileService,
          async (path) => runtime.workspaceStateService?.getLocalProjectId(path) ?? null,
        ),
    )
  }

  if (runtime.personalApp?.memory) runtime.toolHost.registerModule(runtime.personalApp.memory.agent)

  if (runtime.editorModule) {
    try {
      runtime.toolHost.registerModule(runtime.editorModule)
    } catch (error) {
      runtime.capabilities.degraded('editor', '编辑器可用，但 Agent 工具注册失败')
      console.error('[CCLink Studio] editor MCP 工具模块注册失败:', error)
    }
  }

  if (runtime.webAffairService) {
    try {
      runtime.toolHost.registerModule(
        new WebAffairToolModule(
          runtime.webAffairService,
          async (workspacePath) =>
            runtime.workspaceStateService?.getLocalProjectId(workspacePath) ?? null,
          articlePublishingBrowserPolicy,
          runtime.imageResearchService,
        ),
      )
    } catch (error) {
      console.error('[CCLink Studio] web-affairs MCP 工具模块注册失败:', error)
    }
  }

  if (runtime.webResourceService) {
    try {
      const execution =
        runtime.agentWebResourceLaunchCoordinator &&
        runtime.browserManager &&
        runtime.browserTaskRuntime
          ? {
              launchCoordinator: runtime.agentWebResourceLaunchCoordinator,
              browserManager: runtime.browserManager,
              browserTaskRuntime: runtime.browserTaskRuntime,
              webAffairService: runtime.webAffairService ?? undefined,
              resolveWorkspaceId: async (workspacePath: string) =>
                runtime.workspaceStateService?.getLocalProjectId(workspacePath) ?? null,
              articlePublishingBrowserPolicy: articlePublishingBrowserPolicy ?? undefined,
            }
          : undefined
      runtime.toolHost.registerModule(
        new WebResourceToolModule(runtime.webResourceService, execution),
      )
      console.log('[CCLink Studio] web-resources MCP 目录与受控打开工具模块已注册')
    } catch (error) {
      console.error('[CCLink Studio] web-resources MCP 工具模块注册失败:', error)
    }
  }

  if (runtime.webSearchService) {
    try {
      runtime.toolHost.registerModule(new WebSearchToolModule(runtime.webSearchService))
      console.log('[CCLink Studio] web-search MCP 工具模块已注册')
    } catch (error) {
      console.error('[CCLink Studio] web-search MCP 工具模块注册失败:', error)
    }
  }

  if (runtime.foodPurchaseService) {
    try {
      runtime.toolHost.registerModule(new FoodPurchaseToolModule(runtime.foodPurchaseService))
      console.log('[CCLink Studio] food-purchase MCP 工具模块已注册')
    } catch (error) {
      console.error('[CCLink Studio] food-purchase MCP 工具模块注册失败:', error)
    }
  }

  try {
    const agyDelegationService = new AgyDelegationService()
    runtime.toolHost.registerModule(new AgyToolModule(agyDelegationService))
    agyDelegationServices.set(runtime, agyDelegationService)
    console.log('[CCLink Studio] agy MCP 工具模块已注册')
  } catch (error) {
    console.error('[CCLink Studio] agy MCP 工具模块注册失败:', error)
  }

  // 视频创作: storyboard edits go through the video project service.
  if (runtime.toolHost && runtime.mediaProjectService && runtime.mediaAssetService) {
    try {
      runtime.toolHost.registerModule(
        new VideoToolModule(
          runtime.mediaProjectService,
          runtime.mediaAssetService,
          requireService(runtime.fileService),
        ),
      )
      console.log('[CCLink Studio] video MCP 工具模块已注册')
    } catch (error) {
      console.error('[CCLink Studio] video MCP 工具模块注册失败:', error)
    }
  }

  registerToolModule(
    runtime,
    'scheduled-task',
    () => new ScheduledTaskToolModule(requireService(runtime.scheduledTaskService)),
  )

  if (runtime.scheduledTaskService?.reminders) {
    try {
      runtime.toolHost?.registerModule(
        new ReminderToolModule(
          runtime.scheduledTaskService.reminders,
          undefined,
          (conversation, id) => runtime.agentBridge?.getRunStatus(conversation, id),
        ),
      )
    } catch (error) {
      console.error('[CCLink Studio] 提醒工具注册失败', error)
    }
  }

  registerToolModule(
    runtime,
    'meshy',
    () =>
      new MeshyToolModule(
        requireService(runtime.meshyService),
        requireService(runtime.fileService),
      ),
  )
  registerToolModule(
    runtime,
    'image-generation',
    () => new ImageGenerationToolModule(requireService(runtime.markdownIllustrationService)),
  )
  registerToolModule(
    runtime,
    'hardware',
    () =>
      new HardwareToolModule(
        requireService(runtime.hardwareService),
        requireService(runtime.fileService),
      ),
  )
  // KiCad schematic tools (ADR 0054). Registered only with their document service, and kept
  // apart from the hardware capability so a failure here never disables the hardware tools.
  if (
    runtime.toolHost &&
    runtime.kicadDocuments &&
    runtime.fileService &&
    runtime.symbolLibraries
  ) {
    try {
      runtime.toolHost.registerModule(
        new EdaToolModule(
          runtime.kicadDocuments,
          runtime.fileService,
          (request) => {
            const window = runtime.mainWindow
            if (window && !window.isDestroyed())
              window.webContents.send(edaIpcEvents.openFileRequest, request)
          },
          runtime.symbolLibraries,
        ),
      )
    } catch (error) {
      console.warn('[CCLink Studio] 原理图工具模块注册失败:', error)
    }
  }
  registerToolModule(
    runtime,
    'cad',
    () =>
      new CadToolModule(
        requireService(runtime.cadConversionService),
        requireService(runtime.cadModificationService),
        requireService(runtime.fileService),
        runtime.bambu,
      ),
  )
  registerToolModule(
    runtime,
    'data-source',
    () => new DataSourceToolModule(requireService(runtime.dataSourceService)),
  )
  registerToolModule(
    runtime,
    'android',
    () =>
      new AndroidToolModule(
        requireService(runtime.adbBridge),
        requireService(runtime.scrcpyBridge),
        requireService(runtime.fileService),
      ),
  )

  try {
    runtime.agentDeviceManager = new AgentDeviceManager(
      requireService(runtime.activeDeviceManager),
      requireService(runtime.adbBridge),
    )
    await runtime.agentDeviceManager.init()
    runtime.toolHost.registerModule(new AgentDeviceToolModule(runtime.agentDeviceManager))
    if (runtime.agentDeviceManager.isAvailable()) runtime.capabilities.ready('agent-device')
    else runtime.capabilities.unavailable('agent-device', '设备语义层当前不可用')
    console.log(
      `[CCLink Studio] agent-device 工具模块已注册 (available=${runtime.agentDeviceManager.isAvailable()})`,
    )
  } catch (error) {
    try {
      runtime.agentDeviceManager?.destroy()
    } catch {
      // 初始化失败后的释放仅做 best effort。
    }
    runtime.agentDeviceManager = null
    runtime.capabilities.failed('agent-device', error)
    console.error('[CCLink Studio] agent-device 工具模块初始化失败:', error)
  }

  try {
    for (const moduleId of runtime.settingsService?.getAll().disabledAgentToolModules ?? []) {
      runtime.toolHost.setModuleEnabled(moduleId, false)
    }

    const mcpPort = await runtime.toolHost.start()
    runtime.capabilities.ready('mcp')
    console.log(`[CCLink Studio] MCP server 已启动 (端口: ${mcpPort})`)
  } catch (error) {
    runtime.capabilities.failed('mcp', error)
    console.error('[CCLink Studio] MCP server 启动失败:', error)
  }
}

export async function shutdownAutomationRuntime(
  runtime: CclinkStudioRuntimeState,
  stopAgentStep = runShutdownStep,
): Promise<void> {
  unregisterBrowserCdpRecoverySmoke(runtime)
  const agyDelegationService = agyDelegationServices.get(runtime)
  agyDelegationServices.delete(runtime)
  await runShutdownStep('AgyDelegationService', () => agyDelegationService?.dispose())
  await runShutdownStep('EditorModule', () => runtime.editorModule?.destroy())
  await stopAgentStep('SessionOpenCoordinator', async () => {
    runtime.sessionOpenCoordinator?.dispose()
    await runtime.sessionOpenCoordinator?.records.flush()
  })
  await runShutdownStep('AgentDeviceManager', () => runtime.agentDeviceManager?.destroy())
  runtime.cclinkRemoteService?.setToolAuthorizationHost(null)
  await runShutdownStep('McpToolHost', () => runtime.toolHost?.stop())
  runtime.codexHostDelegation?.dispose()
  runtime.codexHostDelegation = undefined
  await runShutdownStep('CadModificationService', () => runtime.cadModificationService?.destroy())
  await runShutdownStep('PlaywrightBridge', () => stopBrowserAutomation(runtime))

  runtime.editorModule = null
  runtime.agentDeviceManager = null
  runtime.toolHost = null
  runtime.cadModificationService = null
}

function registerBrowserCdpRecoverySmoke(runtime: CclinkStudioRuntimeState): void {
  const token = process.env.CCLINK_STUDIO_BROWSER_CDP_RECOVERY_SMOKE_TOKEN
  if (
    process.env.CCLINK_STUDIO_BROWSER_CDP_RECOVERY_SMOKE !== '1' ||
    !process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH ||
    !token ||
    !process.send
  ) {
    return
  }
  unregisterBrowserCdpRecoverySmoke(runtime)
  const handler = (message: unknown): void => {
    if (!message || typeof message !== 'object') return
    const request = message as {
      type?: unknown
      token?: unknown
      generation?: unknown
    }
    if (
      request.type !== 'cclink-browser-cdp-recovery-disconnect' ||
      request.token !== token ||
      typeof request.generation !== 'number'
    ) {
      return
    }
    const generation = request.generation
    void (async () => {
      try {
        const bridge = runtime.playwrightBridge
        if (!bridge) throw new Error('PlaywrightBridge 不可用')
        await bridge.disconnectTransportForSmoke(generation)
        process.send?.({
          type: 'cclink-browser-cdp-recovery-disconnected',
          token,
          generation,
        })
      } catch (error) {
        process.send?.({
          type: 'cclink-browser-cdp-recovery-error',
          token,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    })()
  }
  process.on('message', handler)
  browserCdpRecoverySmokeHandlers.set(runtime, handler)
}

function unregisterBrowserCdpRecoverySmoke(runtime: CclinkStudioRuntimeState): void {
  const handler = browserCdpRecoverySmokeHandlers.get(runtime)
  if (!handler) return
  process.removeListener('message', handler)
  browserCdpRecoverySmokeHandlers.delete(runtime)
}

function registerToolModule(
  runtime: CclinkStudioRuntimeState,
  capability: AgentCapabilityName,
  createModule: () => ToolModule,
): boolean {
  if (!runtime.toolHost) return false
  if (runtime.capabilities.get(capability).state === 'failed') {
    console.warn(`[CCLink Studio] ${capability} 主服务已失败，跳过 MCP 工具模块注册`)
    return false
  }
  try {
    runtime.toolHost.registerModule(createModule())
    runtime.capabilities.ready(capability)
    console.log(`[CCLink Studio] ${capability} MCP 工具模块已注册`)
    return true
  } catch (error) {
    runtime.capabilities.failed(capability, error)
    console.error(`[CCLink Studio] ${capability} MCP 工具模块注册失败:`, error)
    return false
  }
}

function requireService<T>(service: T | null): T {
  if (!service) throw new Error('依赖服务未初始化')
  return service
}
