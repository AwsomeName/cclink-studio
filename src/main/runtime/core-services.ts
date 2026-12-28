import { registerRemotePromotion } from '../promotion/remote-ipc'
import { migrateLegacyAffair } from '../work-task/legacy-affair'
import { isFixedSpacePath } from '../../shared/fixed-spaces'
import { CloudService } from '../cloud-services/service'
import { registerCloudServicesIpc } from '../cloud-services/cloud-services-ipc'
import { AiReviews } from '../agent-core/tools/ai-review'
import { agentIpcEvents } from '../../shared/ipc/agent'
import { isWorkTaskPath } from '../../shared/work-task/work-task-file'
import { registerEdaIpc } from '../eda/eda-ipc'
import { KicadFootprintLibraries } from '../eda/kicad-footprint-library'
import { KicadSymbolLibraries } from '../eda/kicad-symbol-library'
import { KicadDocumentService } from '../eda/kicad-document-service'
import { KicadCli } from '../kicad/kicad-cli'
import { edaIpcEvents } from '../../shared/ipc/eda'
import { BuiltinAgentRoleRegistry } from '../agent/agent-profile-registry'
import { affairStatus } from '../../shared/owner/affair-status'
import { homeLabel, homeOrPersonal, sameHome } from '../../shared/owner/affair'
import {
  applyNetworkRouting,
  getProxyCoreService,
  installProxyCoreService,
} from '../network/network-routing'
import { createProxyCoreService } from '../network/proxy-core-factory'
import { registerNetworkProxyIpc } from '../network/network-proxy-ipc'
import { app, dialog, nativeTheme, net, powerMonitor, shell, type Event } from 'electron'
import { basename, join, resolve } from 'node:path'
import {
  companySyncHooks,
  countCompanyRows,
  describeRecordConflict,
} from '../company-sync/company-sync'
import { readWorkspaceSettings } from '../workspace/workspace-settings-files'
import { LocalIdentityService } from '../identity/local-identity-service'
import { registerIdentityIpc } from '../identity/identity-ipc'
import { FileService } from '../fs/file-service'
import { registerFsIpc } from '../fs/fs-ipc'
import { registerAltiumIpc } from '../altium/altium-ipc'
import { ProjectOpsService } from '../project-ops/project-ops-service'
import { registerProjectOpsIpc } from '../project-ops/project-ops-ipc'
import { WebResourceService } from '../web-resources/web-resource-service'
import { registerWebResourceIpc } from '../web-resources/web-resource-ipc'
import { WebAffairService } from '../web-affairs/web-affair-service'
import { registerWebAffairIpc } from '../web-affairs/web-affair-ipc'
import {
  createPublicationMetricsService,
  registerPublicationMetricsIpc,
} from '../publication-metrics/publication-metrics-ipc'
import { createWebServiceStartupFailure } from '../diagnostics/web-service-startup-error'
import { webAffairsIpcEvents } from '../../shared/web-affairs/web-affair'
import { ArticlePublishingService } from '../article-publishing/article-publishing-service'
import {
  getDefaultPublishingAdapterRegistry,
  PublishingAdapter,
} from '../article-publishing/publishing-adapter'
import { OfficialPublishingPackManager } from '../article-publishing/pack/pack-manager'
import {
  bootstrapOfficialPublishingPack,
  resolveOfficialPackVerifyOptions,
} from '../article-publishing/pack/pack-bootstrap'
import { ImageResearchService } from '../image-research/image-research-service'
import { registerArticlePublishingIpc } from '../article-publishing/article-publishing-ipc'
import { registerWechatIPC } from '../ipc/wechat-ipc'
import { SettingsService } from '../settings/settings-service'
import { activateInstalledManagedClaude, registerSettingsIpc } from '../settings/settings-ipc'
import { SettingsWorkspaceSyncService } from '../settings/settings-workspace-sync'
import {
  attachBotDefaultsSyncAdapter,
  attachDataAndCloudSyncAdapter,
  attachMcpServersSyncAdapter,
  attachModelsAndProvidersSyncAdapter,
  attachRemoteAndHostsSyncAdapter,
  attachRolesSyncAdapter,
  attachWebSearchSyncAdapter,
} from '../settings/settings-domain-sync-adapters'
import { settingsIpcEvents } from '../../shared/ipc/settings'
import { bindSpaceSource } from '../agent-core/tools/space-source-protection'
import { PersonalAppRuntime } from '../personal-app/personal-app-runtime'
import { createPersonalizationService } from '../personalization/personalization-runtime'
import { CredentialService } from '../credentials/credential-service'
import { registerCredentialsIpc } from '../credentials/credentials-ipc'
import { PermissionManager } from '../mcp/permission'
import { McpClientManager } from '../mcp/client-manager'
import { registerAgentIpc } from '../ipc/agent-ipc'
import { SessionOpenCoordinator } from '../agent/session-open-coordinator'
import { SessionWorktreeRegistry } from '../session-delegation/session-worktrees'
import { issuePersonalSpaceAccess } from '../agent/personal-space-access'
import { isUpdateFinalizing } from '../../shared/update'
import { registerUpdaterIpc } from '../ipc/updater-ipc'
import { WorkspaceStateService } from '../workspace/workspace-state-service'
import { affairHomes } from '../owner/affair-homes'
import { studioPairingIpcEvents } from '../../shared/ipc/studio-pairing'
import { workspaceStateIpcEvents } from '../../shared/ipc/workspace-state'
import { draftRemoteHome } from '../workspace/remote-home-draft'
import { registerWorkspaceStateIpc } from '../workspace/workspace-state-ipc'
import { registerCodexRecoveryIpc } from '../codex-recovery/codex-recovery-ipc'
import { registerOfficialIpc } from '../ipc/official-ipc'
import { loadOfficialIntegration } from '../official/official-integration-loader'
import { createOfficialIntegrationFallback } from '../official/official-integration-loader'
import { createTrustedIpcRegistrar } from '../ipc/trusted-renderer-guard'
import { getAgentCapabilities, getAgentToolModules } from './agent-capabilities'
import { GitBackupService } from '../git-backup/git-backup-service'
import { registerGitBackupIpc } from '../git-backup/git-backup-ipc'
import { GitWorkspaceService } from '../git/git-workspace-service'
import { registerGitIpc } from '../git/git-ipc'
import type { CclinkStudioRuntimeState } from './app-runtime'
import { bootstrapOptionalMainServices } from './optional-main-services'
import { runShutdownStep } from './shutdown'
import { registerDiagnosticsIpc } from '../ipc/diagnostics-ipc'
import { UsageLedgerService } from '../usage/usage-ledger-service'
import {
  createManagedClaudeSdkBridge,
  installDefaultClaudeTransport,
} from '../agent-core/runtime/claude-transport'
import { testClaudeModelConnection } from '../agent/claude-model-connection-test'
import { GitHubReleaseProvider } from '../update/github-release-provider'
import { NoopUpdateProvider } from '../update/noop-update-provider'
import { UpdateService } from '../update/update-service'
import { ScheduledTaskService } from '../scheduled-task/scheduled-task-service'
import { registerPromotionTopics } from '../promotion/topic-ipc'
import { registerScheduledTaskIpc } from '../scheduled-task/scheduled-task-ipc'
import { ownerToolAuthority } from '../owner/owner-tool-authority'
import { selectedProjectSubdir } from '../owner/owner-write-directories'
import { setOwnerAffairWriteHost } from '../agent-core/tools/owner-affair-write-guard'
import { ownerDirectoryIpcEvents } from '../../shared/ipc/owner-directory'
import { OwnerRuntime } from '../owner/owner-runtime'
import { OwnerProfileService } from '../owner/owner-profiles'
import { canonicalDeskFiles } from '../owner/owner-desk-files'
import { OwnerIdentityContext } from '../owner/owner-identity-context'
import { OwnerAffairTools } from '../mcp/modules/owner-affair'
import { OwnerMemoryTools } from '../mcp/modules/owner-memory'
import { ownerMemoryIpcEvents } from '../../shared/ipc/owner-memory'
import { ownerProfileIpcEvents } from '../../shared/ipc/owner-profile'
import { registerOwnerMemory, registerOwnerProfiles } from '../owner/owner-profile-ipc'
import { OwnerMemoryService } from '../owner/owner-memory'
import { AffairDirectoryService, type AffairProject } from '../owner/affair-directory'
import {
  registerOwnerDirectories,
  registerOwnerPreferences,
  registerOwnerSources,
} from '../owner/directory-ipc'
import {
  OwnerPreferences,
  ownerFixedFailure,
  ownerRuntimePlan,
  ownerRuntimeReason,
} from '../owner/owner-preferences'
import { registerOwnerWeb } from '../owner/web-evidence'
import { OWNER_WEB_EXTRA } from '../../shared/ipc/owner-web'
import { OwnerSourceDirectories } from '../owner/source-directories'
import { OwnerSourceFiles } from '../owner/source-files'
import { registerOwnerReadme } from '../owner/read-public-readme'
import { registerModelUsageIpc } from '../usage/model-usage-ipc'
import { MacDmgVerifier, installationLocation } from '../update/mac-dmg-verifier'
import { MacUpdateInstaller } from '../update/mac-update-installer'
import { createUpdateInstallLifecycle } from '../update/update-install-lifecycle'
import { applyWindowZoomLevel } from './window-runtime'
import { RendererWorkspaceStateFlushCoordinator } from '../workspace/renderer-workspace-state-flush'
import { RuntimeComponentManager } from '../runtime-components/runtime-component-manager'
import { registerRuntimeComponentsIpc } from '../runtime-components/runtime-components-ipc'
import { createStudioExternalToolService } from '../external-tools/studio-external-tools'
import {
  createCclinkAgentHostService,
  registerCclinkAgentHostIpc,
} from '../agent-host/cclink-agent-host-runtime'
import { CclinkAuthService } from '../cclink-remote/auth-service'
import { CclinkRemoteService } from '../cclink-remote/cclink-remote-service'
import { TimTransport } from '../cclink-remote/tim-transport'
import { TimWorkerAdapter } from '../cclink-remote/tim-worker-adapter'
import { CclinkRuntimeStateStore } from '../cclink-remote/runtime-state-store'
import { registerCclinkRemoteIpc } from '../cclink-remote/cclink-remote-ipc'
import { getCclinkServiceUrl } from '../cclink-remote/service-config'
import { AgentRoleRegistry } from '../agent/agent-role-registry'
import { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import { MediaProjectService } from '../media-production/media-project-service'
import { registerMediaProjectIpc } from '../media-production/media-project-ipc'
import { StoryboardProposalService } from '../media-production/storyboard-proposal-service'
import { MediaAssetService } from '../media-production/media-asset-service'
import { MediaImageGenerationService } from '../media-production/media-image-generation-service'
import { MediaSearchService } from '../media-production/media-search-service'
import { JimengVideoProvider } from '../media-production/providers/jimeng-video-provider'
import { VideoGenerationService } from '../media-production/video-generation-service'
import { registerVideoGenerationIpc } from '../media-production/video-generation-ipc'
import {
  MediaRenderService,
  mediaRenderDependencies,
} from '../media-production/media-render-service'
import { studioFfmpegPath } from '../external-tools/user-app-catalog'
import { registerMediaRenderIpc } from '../media-production/media-render-ipc'
import { WorkbenchTabModel } from '../workbench/workbench-tab-model'
import { registerWorkbenchTabModelIpc } from '../workbench/workbench-tab-model-ipc'
import { BrowserBookmarkModel } from '../workbench/browser-bookmark-model'
import { CompanyAccountsService } from '../company-accounts/company-accounts-service'
import { GitExecutor } from '../git-backup/git-executor'
import { readSyncOrigin } from '../git/sync-origin'
import { remoteDiaryNames } from '../git/git-fast-forward'
import { DiaryChangeTracker } from '../workspace/diary-change-tracker'
import { registerCompanyAccountsIpc } from '../company-accounts/company-accounts-ipc'
import { WebSearchService } from '../web-search/web-search-service'
import { registerWebSearchIpc } from '../web-search/web-search-ipc'
import { StudioPairing } from '../studio-pairing/pairing'
import { withStudioDevices } from '../studio-pairing/client'
import { registerPairing } from '../studio-pairing/ipc'
import { CodexHostConnectionStore } from '../codexhost/codexhost-connection-store'
import { CodexHostSlotAdapter } from '../codexhost/codexhost-slot-adapter'
import { CodexHostRemoteProvider } from '../codexhost/codexhost-remote-provider'
import { convertRemoteStep } from '../cad/remote-step-conversion'
import { registerCodexHostWorkspaceIpc } from '../codexhost/codexhost-workspace-ipc'
import { scopedSessionId } from '../codexhost/codexhost-session-key'
import { CodexHostSessionService } from '../codexhost/codexhost-session-service'
import { CodexHostSessionStore } from '../codexhost/codexhost-session-store'
import {
  registerCodexHostSessionIpc,
  sendCodexHostSessionChanged,
} from '../codexhost/codexhost-session-ipc'
import { registerRemoteProviderIpc } from '../remote/remote-provider-ipc'
import { ComputeSlotService } from '../compute-slots/compute-slot-service'
import { registerComputeSlotsIpc } from '../compute-slots/compute-slots-ipc'
import { LocalClaudeQuotaStore } from '../compute-slots/local-claude-quota-store'
import { LocalSlotAdapter } from '../compute-slots/local-slot-adapter'
import { TechDailyService } from '../techdaily/techdaily-service'
import { registerTechDailyIpc } from '../techdaily/techdaily-ipc'
import { DietService } from '../diet/diet-service'
import { registerDietIpc } from '../diet/diet-ipc'
import type { AiText } from '../techdaily/ai-json'
import { DiaryDietExtractor } from '../diet/diary-diet-extractor'
import { FoodPurchaseService } from '../diet/food-purchase-service'
import { BotSupervisorRuntime } from '../bot-supervisor/bot-supervisor-runtime'
import { BotWorktreeManager } from '../bot-supervisor/bot-worktree-manager'
import { BotAffairBridge } from '../bot-supervisor/bot-affair-bridge'
import { BotDecisionRunner } from '../bot-supervisor/bot-decision-runner'
import { registerBotSupervisorIpc, notifySupervisor } from '../bot-supervisor/bot-supervisor-ipc'
import { ProjectAffairHarness } from '../work-task/project-affair-harness'
import { notifyWorkTask, registerWorkTaskIpc } from '../work-task/work-task-ipc'
import { LongtermTaskService } from '../work-task/longterm-task-service'
import { PublishingTaskFollower } from '../work-task/publishing-task-follower'
import { WorkTaskService } from '../work-task/work-task-service'
import { WorkTaskAgentBinding } from '../work-task/work-task-agent-binding'
import { SEARXNG_CREDENTIAL_ID } from '../../shared/techdaily/techdaily-types'
import { defaultDiaryTimezone } from '../../shared/personal-diary-source'
import { WEB_SEARCH_OWN_CREDENTIAL_ID } from '../../shared/web-search/web-search-types'

const TECHDAILY_FLOW_ID = 'techdaily'

export async function bootstrapStateServices(runtime: CclinkStudioRuntimeState): Promise<void> {
  runtime.agentRuntimeStateStore ??= new AgentRuntimeStateStore(
    join(app.getPath('userData'), 'agent-runtime', 'state.json'),
  )
  await runtime.agentRuntimeStateStore.load()
  console.log('[CCLink Studio] Agent run 状态账本已初始化')

  try {
    runtime.agentRoleRegistry = new AgentRoleRegistry()
    await runtime.agentRoleRegistry.load()
    console.log('[CCLink Studio] 本地角色注册表已初始化')
  } catch (error) {
    runtime.agentRoleRegistry = null
    console.error(
      '[CCLink Studio] 本地角色注册表初始化失败，内置角色与其他本地能力继续启动:',
      error,
    )
  }

  runtime.credentialService = new CredentialService()
  await runtime.credentialService.load()
  console.log('[CCLink Studio] 本地凭证服务已初始化')

  runtime.settingsService = new SettingsService(runtime.credentialService)
  await runtime.settingsService.loadState()
  console.log('[CCLink Studio] 设置系统已初始化')

  runtime.personalizationService = createPersonalizationService(
    runtime.settingsService,
    () => runtime.mainWindow,
  )
  await runtime.personalizationService.load()

  const restoredDefaultRole = await runtime.agentRoleRegistry?.restoreArchivedDefault(
    runtime.settingsService.getAll().defaultAgentRoleRef,
  )
  if (restoredDefaultRole) {
    if (restoredDefaultRole.success && restoredDefaultRole.role) {
      console.warn(
        `[CCLink Studio] 已恢复旧版本中被归档的新会话默认角色: ${restoredDefaultRole.role.roleId}`,
      )
    } else {
      console.error(
        '[CCLink Studio] 无法恢复旧版本中被归档的新会话默认角色:',
        restoredDefaultRole.error,
      )
    }
  }

  runtime.runtimeComponentManager = new RuntimeComponentManager(
    join(app.getPath('userData'), 'runtime-components'),
    { credentials: runtime.credentialService ?? undefined },
  )
  installDefaultClaudeTransport(
    createManagedClaudeSdkBridge(() => runtime.runtimeComponentManager!.resolveManagedClaudeSdk()),
  )
  try {
    await runtime.runtimeComponentManager.initialize()
    const { ModelConnections } = await import('../credentials/model-connections')
    const settings = runtime.settingsService
    const manager = runtime.runtimeComponentManager.openCode
    if (runtime.credentialService && settings) {
      runtime.credentialService.connections = new ModelConnections(
        runtime.credentialService,
        () => settings.legacyConnection(),
        () => manager.legacyPreferences,
      )
      await manager.loadPreferences()
    }
    console.log('[CCLink Studio] Runtime 组件管理器已初始化')
  } catch (error) {
    console.error('[CCLink Studio] Runtime 组件管理器初始化失败，工作台将继续降级启动:', error)
  }

  installProxyCoreService(
    createProxyCoreService(runtime.runtimeComponentManager, runtime.credentialService),
  )
  // 必须早于浏览器、Agent、Terminal 启动，保证它们第一次联网就走所选路线。
  // 内置内核在后台启动：内核失败只影响 Studio 走代理的请求，不阻塞工作台。
  await applyNetworkRouting(runtime.settingsService.getAll(), { waitForCore: false })

  runtime.workspaceStateService = new WorkspaceStateService(
    (id, sessionId) =>
      !runtime.agentBridge ||
      runtime.agentRuntimeStateStore?.getSession(id)?.sessionId === sessionId,
    () => runtime.credentialService?.resolveCredential('git:github')?.token ?? null,
  )
  await runtime.workspaceStateService.loadState()
  runtime.settingsWorkspaceSync = new SettingsWorkspaceSyncService({
    getSettings: () => runtime.settingsService!.getAll(),
    applyExternalUpdate: async (partial) => {
      if (runtime.settingsExternalApplier) {
        return runtime.settingsExternalApplier(partial)
      }
      try {
        const updated = await runtime.settingsService!.applyValidatedFileSync(partial)
        await applyNetworkRouting(updated, { waitForCore: false })
        return { ok: true }
      } catch (error) {
        return {
          ok: false,
          code: 'APPLY_FAILED',
          message: error instanceof Error ? error.message : String(error),
        }
      }
    },
    onDiagnosticsChanged: (diagnostics) => {
      const win = runtime.mainWindow
      const settings = runtime.settingsService?.getAll()
      if (win && !win.isDestroyed() && settings) {
        win.webContents.send(settingsIpcEvents.changed, {
          settings,
          diagnostics,
          source: 'file-sync',
        })
      }
    },
  })
  runtime.workspaceStateService.setSettingsWorkspaceReadyListener((settingsRoot) =>
    runtime.settingsWorkspaceSync?.attach(settingsRoot),
  )
  if (runtime.workspaceStateService.getFixedSpaces().settings) {
    try {
      await runtime.workspaceStateService.resolveFixedSpace('settings')
    } catch (error) {
      console.warn('[CCLink Studio] 设置固定空间目录暂不可用，已降级使用 userData 快照:', error)
    }
  }
  // Native process policies are fixed at launch. Cover the canonical folder even
  // when an Agent starts before the first-use wizard creates the personal space.
  const personalRoot = await runtime.workspaceStateService.personalRootPath()
  bindSpaceSource(
    () =>
      process.platform === 'darwin'
        ? personalRoot
        : runtime.workspaceStateService?.getFixedSpaces().personal?.workspacePath,
    {
      parent: join(personalRoot, '..', '自定义空间'),
      metadata: join(app.getPath('userData'), 'custom-workspaces'),
    },
  )
  runtime.workbenchTabModel = new WorkbenchTabModel(runtime.workspaceStateService)
  runtime.browserBookmarkModel = new BrowserBookmarkModel(runtime.workspaceStateService)
  // lastWorkspacePath is only a boot candidate. The renderer resolves it
  // and prepares the tree before going through the normal activation IPC.
  console.log('[CCLink Studio] 工作台状态服务已初始化')

  runtime.diaryChangeTracker = new DiaryChangeTracker(
    join(app.getPath('userData'), 'diary-change-reports.json'),
  )
  const draftSyncRunner = new GitExecutor({ isolatedConfig: true, timeoutMs: 20_000 })
  runtime.scheduledTaskService = new ScheduledTaskService(runtime.workspaceStateService, {
    lookupNotificationRun: (id, runId) => runtime.agentRuntimeStateStore?.getRun(id, runId),
    settings: () => runtime.settingsService!.getAll(),
    beforeDiaryDraft: async (root, folder) => {
      const snapshot = await runtime.workspaceStateService!.getSnapshot(root)
      const saved = snapshot.sections['personal-diary-sync'] as
        | import('../../shared/git').GitTransferSnapshot
        | undefined
      if (saved?.pendingRemoteUrl) throw Error('同步位置变更待核对，请先打开同步页。')
      if (!saved?.remoteUrl) return []
      const origin = await readSyncOrigin(
        async (args) => (await draftSyncRunner.run(root, args)).stdout,
        saved,
      )
      if (origin.issue) throw Error(origin.issue.message)
      return remoteDiaryNames(draftSyncRunner, root, folder, origin.url ?? saved.remoteUrl)
    },
    // The editor module is created later with the window; look it up at call time.
    editorSessionState: async (filePath) =>
      runtime.editorModule
        ? runtime.editorModule.querySessionState(filePath)
        : { open: false, dirty: false, conflict: false },
    getLocalOwnerKey: async () => {
      const identity = await runtime.localIdentityService?.ensureIdentity()
      return identity ? `local:${identity.localId}` : null
    },
  })
  const scheduledTasks = runtime.scheduledTaskService
  runtime.workspaceStateService.setDiaryTemplateReader((root) =>
    scheduledTasks.readDiaryTemplate(root),
  )
  await runtime.scheduledTaskService.load()
  console.log('[CCLink Studio] 定时任务定义与本机启用状态已初始化（尚未启动调度）')

  runtime.mediaAssetService = new MediaAssetService(runtime.workspaceStateService)
  runtime.mediaProjectService = new MediaProjectService(
    runtime.workspaceStateService,
    Date.now,
    runtime.mediaAssetService,
    runtime.mediaAssetService.locator,
    studioFfmpegPath(app.getPath('userData')),
  )
  console.log('[CCLink Studio] 宣发视频工程服务已初始化')

  runtime.usageLedgerService = new UsageLedgerService()
  void runtime.usageLedgerService.modelUsage.initialize().catch(() => undefined)
  runtime.videoGenerationService = new VideoGenerationService(
    runtime.mediaProjectService,
    runtime.mediaAssetService,
    new JimengVideoProvider(() => {
      try {
        const credential = runtime.credentialService?.resolveCredential('extension:jimeng:default')
        return {
          accessKeyId: credential?.accessKeyId ?? '',
          secretAccessKey: credential?.secretAccessKey ?? '',
        }
      } catch {
        return { accessKeyId: '', secretAccessKey: '' }
      }
    }),
    () => runtime.usageLedgerService,
  )
  runtime.mediaRenderService = new MediaRenderService(
    runtime.mediaProjectService,
    mediaRenderDependencies({ studioExecutable: studioFfmpegPath(app.getPath('userData')) }),
  )
  console.log('[CCLink Studio] 用量统计服务已初始化')
}

export async function shutdownStateServices(runtime: CclinkStudioRuntimeState): Promise<void> {
  runtime.mediaProjectIpcUnsubscribe?.()
  runtime.mediaProjectIpcUnsubscribe = null
  await runShutdownStep('CclinkAgentHostService', () => runtime.cclinkAgentHostService?.shutdown())
  runtime.cclinkAgentHostService = null
  await runShutdownStep('ProxyCoreService', async () => {
    await getProxyCoreService()?.stop()
  })
  await runShutdownStep('Reminders', () => runtime.scheduledTaskService?.stopReminders?.())
  await runShutdownStep('ScheduledTaskService', () => runtime.scheduledTaskService?.flush())
  await runShutdownStep('MediaProjectService', () => runtime.mediaProjectService?.flush())
  await runShutdownStep('MediaAssetService', () => runtime.mediaAssetService?.flush())
  await runShutdownStep('VideoGenerationService', () => runtime.videoGenerationService?.flush())
  await runShutdownStep('MediaRenderService', () => runtime.mediaRenderService?.flush())
  runtime.workspaceStateService?.stopHubReads()
  await runShutdownStep('SettingsWorkspaceSyncService', () =>
    runtime.settingsWorkspaceSync?.dispose(),
  )
  await runShutdownStep('WorkspaceStateService', () => runtime.workspaceStateService?.flush())
  await runShutdownStep('UsageLedgerService', () => runtime.usageLedgerService?.flush())
  await runShutdownStep('AgentRoleRegistry', () => runtime.agentRoleRegistry?.flush())
  await runShutdownStep('AgentRuntimeStateStore', () => runtime.agentRuntimeStateStore?.flush())
  runtime.personalizationService = null
  runtime.workspaceStateService?.setSettingsWorkspaceReadyListener(undefined)
  runtime.workspaceStateService?.setBriefChangeListener(undefined)
  runtime.workspaceStateService = null
  runtime.settingsDomainSyncCleanup?.()
  runtime.settingsDomainSyncCleanup = null
  runtime.settingsWorkspaceSync = null
  runtime.settingsExternalApplier = null
  runtime.workbenchTabModel = null
  runtime.browserBookmarkModel = null
  runtime.scheduledTaskService = null
  runtime.mediaProjectService = null
  runtime.mediaAssetService = null
  runtime.videoGenerationService = null
  runtime.mediaRenderService = null
  runtime.usageLedgerService = null
  runtime.settingsService = null
  runtime.cloudService = undefined
  runtime.credentialService = null
  runtime.runtimeComponentManager?.openCode.dispose()
  runtime.runtimeComponentManager = null
  runtime.agentRoleRegistry = null
  runtime.agentRuntimeStateStore = null
}

export async function bootstrapMainProcessServices(
  runtime: CclinkStudioRuntimeState,
): Promise<void> {
  if (
    !runtime.mainWindow ||
    !runtime.settingsService ||
    !runtime.credentialService ||
    !runtime.trustedRendererGuard
  ) {
    throw new Error('主窗口、可信 renderer、凭证或设置系统尚未初始化')
  }

  runtime.fileService = new FileService({
    assertWorkspaceOrigin: (root) => runtime.workspaceStateService!.assertWorkspaceOrigin(root),
    getActiveWorkspace: () =>
      runtime.workspaceStateService?.getActiveLocalWorkspace().workspacePath ?? null,
    listRegisteredWorkspaces: () =>
      runtime.workspaceStateService?.listRegisteredWorkspacePaths() ?? [],
    relocationJournalPath: join(app.getPath('userData'), 'file-relocation-journal.json'),
    linkedDirectoryGrantsPath: join(app.getPath('userData'), 'linked-directory-grants.json'),
    // ADR 0082: the workbench browses the whole local disk, except Studio's own data.
    machineBrowse: { protectedRoots: [app.getPath('userData')] },
    hasInactiveEditorDraft: async (path) => {
      const identity = await runtime.localIdentityService?.ensureIdentity()
      if (!identity || !runtime.workspaceStateService) throw Error('无法核验本机用户的草稿')
      return runtime.workspaceStateService.hasInactiveEditorDraft(path, 'local:' + identity.localId)
    },
    confirmExternalWrite: async (_rendererId, path) => {
      const window = runtime.mainWindow
      if (!window || window.isDestroyed()) return false
      const result = await dialog.showMessageBox(window, {
        type: 'question',
        message: '保存到项目外的文件？',
        detail: `${path}\n\n这个文件不在当前项目内，保存会直接改写它。`,
        buttons: ['保存', '取消'],
        defaultId: 0,
        cancelId: 1,
        checkboxLabel: '本次打开期间不再询问此文件',
        checkboxChecked: false,
      })
      if (result.response !== 0) return false
      return result.checkboxChecked ? 'session' : 'once'
    },
  })

  runtime.personalApp = new PersonalAppRuntime(
    runtime.mainWindow,
    runtime.workspaceStateService!,
    runtime.fileService,
    runtime.trustedRendererGuard,
    runtime,
  )
  runtime.workspaceStateService!.setBriefChangeListener((path) => {
    const win = runtime.mainWindow
    if (win && !win.isDestroyed()) win.webContents.send(workspaceStateIpcEvents.briefChanged, path)
  })
  registerWorkspaceStateIpc(
    runtime.workspaceStateService!,
    runtime.trustedRendererGuard,
    runtime.settingsService,
    runtime.fileService,
    () => runtime.companyWorkspaceService,
    async (source) => {
      const result = await runtime.scheduledTaskService?.inspect(source.workspacePath)
      if (!result?.success) throw Error('原任务状态不可用，保持原关联')
      if (
        result.tasks.some(
          (task) =>
            source.taskIds.includes(task.definition.id) &&
            (task.activation.enabled ||
              ['queued', 'running'].includes(task.latestRun?.status ?? '')),
        )
      )
        throw Error('原关联仍有启用或运行的任务，请先在原任务中暂停并核对输出位置')
    },
    () => runtime.diaryChangeTracker,
    async (prompt, signal) => {
      if (!runtime.agentBridge) throw Error('本机 Agent 尚未就绪')
      return runtime.agentBridge.requestInternalText({
        purpose: 'workspace-brief',
        prompt,
        signal,
        timeoutMs: 150000,
      })
    },
    async (root) => {
      const identity = await runtime.localIdentityService?.ensureIdentity()
      if (!identity) throw Error('无法核验本机用户')
      return {
        ownerKey: 'local:' + identity.localId,
        workspace: runtime.workspaceStateService!,
        busy: (id) => !!runtime.agentRuntimeStateStore?.getActiveRun(id),
        task: async (path) => {
          if (isWorkTaskPath(path)) {
            const work = await workTaskService.read(path, root)
            const properties = work.document?.properties
            return properties
              ? ['工作 ' + work.relativePath, properties.title + ' · ' + properties.status]
              : null
          }
          const task = await longtermTaskService.read(path, root)
          return task.document
            ? ['长期任务 ' + task.relativePath, task.document.properties.title]
            : null
        },
        affairs: async () =>
          (await ownerAffairs.list()).items
            .filter((a) => a.workspaceHome?.kind === 'local' && a.workspaceHome.path === root)
            .slice(0, 8)
            .map((a) => [
              '交办 ' + a.id,
              a.title +
                ' · ' +
                (a.paused ? '暂停' : a.result ? '有回执' : a.confirmed ? '已确认' : '待确认') +
                ' · ' +
                a.updated,
            ]),
      }
    },
    async (input) => {
      const identity = await runtime.localIdentityService?.ensureIdentity()
      if (!identity) throw Error('无法核验本机用户')
      if (input.action === 'summary') {
        const ref = await runtime.workspaceStateService!.registeredWorkIdentity(
          input.path,
          'local:' + identity.localId,
        )
        return { success: true, affairs: runtime.webAffairService?.inspectWork(ref.projectId) }
      }
      return runtime.workspaceStateService!.withBackgroundWorkScope(
        input.path,
        input.workspaceId,
        input.closed,
        'local:' + identity.localId,
        async (verify) => {
          switch (input.action) {
            case 'check':
              break
            case 'inspect':
              return {
                success: true,
                affairs: runtime.webAffairService?.inspectWork(input.workspaceId),
              }
            case 'archive': {
              if (!runtime.webAffairService) throw Error('网页事务暂不可用')
              const result = await runtime.webAffairService.archiveWork(input, verify)
              if (!result.success) throw Error(result.error.message)
              break
            }
            case 'stop-task':
              if (!runtime.scheduledTaskService) throw Error('定时任务暂不可用')
              await runtime.scheduledTaskService.stopWorkspaceTask(input, verify)
              break
          }
          return { success: true }
        },
      )
    },
    (ref, signal, generate) =>
      draftRemoteHome(
        ref,
        signal,
        ref.transport === 'codexhost'
          ? runtime.codexHostRemoteProvider
          : runtime.cclinkRemoteService,
        runtime.codexHostSessionService,
        generate,
      ),
    (ref) => {
      if (ref.transport === 'cclink')
        return !!runtime.cclinkRemoteService?.canActivateWorkspace(ref)
      const paired = runtime.codexHostRemoteProvider
        ?.listMachines()
        .some((m) => m.id === ref.endpointId)
      return paired
        ? ref.workspaceId === ref.path
        : !!runtime.workspaceStateService?.hasOfflineProjection(ref)
    },
  )
  registerCodexRecoveryIpc(runtime.workspaceStateService!, runtime.trustedRendererGuard, {
    canAccess: (rendererId, path) =>
      runtime.fileService?.canActivateWorkspace(rendererId, path) ?? false,
    isConversationBusy: (id) => Boolean(runtime.agentRuntimeStateStore?.getActiveRun(id)),
  })
  registerWorkbenchTabModelIpc(
    runtime.workbenchTabModel!,
    runtime.browserBookmarkModel!,
    runtime.trustedRendererGuard,
  )
  runtime.rendererWorkspaceStateFlush = new RendererWorkspaceStateFlushCoordinator(
    runtime.mainWindow,
    runtime.trustedRendererGuard,
    {
      isDev: runtime.isDev,
      hideOnClose: process.platform === 'darwin',
      canQuit: async () => (await runtime.personalApp?.canQuit()) ?? true,
    },
  )
  console.log('[CCLink Studio] 工作台状态 IPC 已注册')

  try {
    runtime.companyAccountsService = new CompanyAccountsService(
      () => runtime.workspaceStateService?.getActiveLocalWorkspace().workspacePath ?? null,
      async ({ prompt, workspacePath }) => {
        if (!runtime.agentBridge) throw new Error('本地 Agent 尚未就绪')
        return runtime.agentBridge.requestInternalText({
          purpose: 'company-accounts-classification',
          prompt,
          workspacePath,
        })
      },
    )
    registerCompanyAccountsIpc(() => runtime.companyAccountsService, runtime.trustedRendererGuard)
    console.log('[CCLink Studio] 公司账目 IPC 已注册')
  } catch (error) {
    runtime.companyAccountsService = null
    console.error('[CCLink Studio] 公司账目能力初始化失败，其他本地能力继续启动:', error)
  }

  try {
    const readKey = (id: string): string | null => {
      try {
        return runtime.credentialService?.resolveCredential(id)?.apiKey?.trim() || null
      } catch {
        return null
      }
    }
    runtime.webSearchService = new WebSearchService({
      statePath: join(app.getPath('userData'), 'web-search', 'state.json'),
      resolveAgentKey: () =>
        runtime.settingsService?.getAll().provider === 'deepseek' ? readKey('agent:default') : null,
      credentials: runtime.credentialService ?? undefined,
      resolveOwnKey: () => readKey(WEB_SEARCH_OWN_CREDENTIAL_ID),
    })
    await runtime.webSearchService.load()
    runtime.credentialService?.connections?.attachSearch(runtime.webSearchService)
    registerWebSearchIpc(() => runtime.webSearchService, runtime.trustedRendererGuard)
    console.log('[CCLink Studio] 联网搜索 IPC 已注册')
  } catch (error) {
    runtime.webSearchService = null
    console.error('[CCLink Studio] 联网搜索初始化失败，其他本地能力继续启动:', error)
  }

  const issueMachineAccess = (
    conversationId: string,
    workspace: import('../../shared/workspace-ref').WorkspaceRef,
  ) =>
    issuePersonalSpaceAccess({
      verifiedWorker: runtime.botSupervisor?.isBotManagedSession(conversationId),
      conversationId,
      workspace,
      enabled: () => runtime.settingsService!.getAll().personalSpaceFullAccess,
      automaticProjects: () => runtime.settingsService!.getAll().autoProjectAccess === 'machine',
      personalPath: () =>
        runtime.workspaceStateService!.getFixedSpaces().personal?.workspacePath ?? null,
      protectedRoots: [app.getPath('userData')],
    })
  const sessionOpenCoordinator = new SessionOpenCoordinator({
    worktrees: new SessionWorktreeRegistry(
      app.getPath('userData'),
      runtime.agentRuntimeStateStore!,
      {
        owner: () => runtime.localIdentityService?.currentOwnerKey ?? undefined,
        busy: (id) => runtime.agentBridge?.isBusy(id) ?? true,
        absent: async (root, owner, id) => {
          const service = runtime.workspaceStateService
          const coordinator = runtime.sessionOpenCoordinator
          if (!service || !coordinator || !(await service.conversationAbsent(root, owner, id)))
            return false
          return (await coordinator.inspect(id, root)) === null
        },
        removeResumptions: async (id) => {
          await runtime.sessionOpenCoordinator?.records.removeResumptions(id)
        },
        retained: (tree, directory) => {
          runtime.scheduledTaskService?.reminders?.notifications.send(
            'notifyMessage',
            directory ? '已保留独立目录和分支' : '已回收独立目录，保留分支',
            tree.branch + ' · ' + tree.path,
            { kind: 'unavailable' },
          )
        },
        unused: async (root, id, sourceId) => {
          const owner = runtime.localIdentityService?.currentOwnerKey
          const coordinator = runtime.sessionOpenCoordinator
          if (!owner || !coordinator || !runtime.workspaceStateService || !sourceId) return false
          // An unavailable or mismatched index can also return an empty set.
          // Require a positive match for the originating project conversation.
          const indexed = await coordinator.indexed(root, [sourceId, id])
          if (!indexed.has(sourceId) || indexed.has(id)) return false
          return (
            (await coordinator.inspect(id, root)) === null &&
            runtime.localIdentityService?.currentOwnerKey === owner
          )
        },
      },
    ),
    indexed: async (root, ids) => {
      const owner = runtime.localIdentityService?.currentOwnerKey
      if (!owner || !runtime.workspaceStateService) return new Set()
      return runtime.workspaceStateService.indexedConversationIds(root, owner, ids)
    },
    recordsFile: join(app.getPath('userData'), 'session-delegation.json'),
    enabled: (origin) =>
      runtime.toolHost?.isModuleEnabled(
        origin === 'local' ? 'studio-session' : 'codexhost-delegate',
      ) === true,
    notifyRemoteWaiting: (id, status) => {
      runtime.scheduledTaskService?.reminders?.notifications.send(
        'notifyApproval',
        status === 'waiting_question' ? '远程委派等待回答' : '远程委派等待审批',
        '点击打开远程子会话并处理。',
        { kind: 'codexhost', id },
      )
    },
    notify: (parent, count, reason) => {
      const explanation = {
        fanout: '委派数量已达上限，请等待已有任务结束或发一条消息继续。',
        budget: '自动推进次数已用完，请查看后发一条消息继续。',
        burst: '自动推进过于频繁，请查看后发一条消息继续。',
        circuit: '连续两批失败，请查看后发一条消息继续。',
        stopped: '发起会话已停止。',
        closed: '发起会话已关闭或无法核验。',
        unavailable: '无法核验送达状态。',
      }[reason]
      runtime.scheduledTaskService?.reminders?.notifications.send(
        'notifyMessage',
        '会话委派已暂停',
        count + ' 项委派需要查看。' + explanation,
        { kind: 'conversation', id: parent.id, workspaceKey: parent.path },
      )
    },
    bridge: () => runtime.agentBridge,
    state: () => runtime.agentRuntimeStateStore,
    issueAccess: issueMachineAccess,
    getWindow: () => runtime.mainWindow,
  })
  // Reconcile interrupted claims against the startup run history before any new run
  // can reuse an id or evict the last success. A bad file disables delegation only.
  await sessionOpenCoordinator.records.load().catch(() => {
    console.warn('[SessionDelegation]', { outcome: 'restore-failed' })
  })
  runtime.sessionOpenCoordinator = sessionOpenCoordinator
  runtime.workspaceStateService?.onConversationDeleted(
    ({ workspaceKey, ownerKey, conversationId }) => {
      if (workspaceKey && ownerKey && ownerKey === runtime.localIdentityService?.currentOwnerKey)
        return sessionOpenCoordinator.worktrees?.conversationDeleted(
          workspaceKey,
          ownerKey,
          conversationId,
        )
    },
  )

  try {
    // Read-only compute-slot board. Construction only reads local config: no probe at startup.
    const codexHostConnections = new CodexHostConnectionStore(
      app.getPath('userData'),
      (id) => {
        runtime.codexHostRemoteProvider?.reset(id)
        runtime.terminalExecutionAdapter?.invalidateCodexHost(id)
        runtime.codexHostDelegation?.invalidateMachine(id)
        runtime.codexHostSessionService?.credentialsChanged(id)
        if (!codexHostConnections.get(id)) {
          void runtime.hostService?.removeCodexHostPolicy(id).catch(() => {})
        }
      },
      (id) => runtime.codexHostSessionService?.connectionBusy(id) ?? false,
    )
    runtime.codexHostConnections = codexHostConnections
    runtime.studioPairing = new StudioPairing(app.getPath('userData'), (id) => {
      const win = runtime.mainWindow
      if (win && !win.isDestroyed()) win.webContents.send(studioPairingIpcEvents.devicesChanged)
      runtime.codexHostRemoteProvider?.reset(id)
      runtime.codexHostSessionService?.credentialsChanged(id)
    })
    const workspaceConnections = withStudioDevices(codexHostConnections, runtime.studioPairing)
    const codexHostAdapter = new CodexHostSlotAdapter(
      codexHostConnections,
      fetch,
      Date.now,
      process.platform,
      (connection) =>
        codexHostSessions.canProbe(connection.id)
          ? codexHostSessions.createClient(connection)
          : null,
    )
    // ADR 0045: same connection store; the provider is the only reader of tokens for files.
    const codexHostSessions = new CodexHostSessionService({
      bindTerminalMounts: (keys, conversationId, ref) => {
        const mounts = runtime.terminalSessionRegistry?.mounts
        if (!mounts) throw Error('终端服务不可用，请移除挂载后重试')
        mounts.bindPending(keys, conversationId, ref)
      },
      terminalContext: (keys, conversationId, ref) => {
        const mounts = runtime.terminalSessionRegistry?.mounts
        const store = runtime.terminalSessionStore
        if (!mounts || !store) throw Error('终端服务不可用，请移除挂载后重试')
        return mounts.snapshots(store, keys, conversationId, ref)
      },
      routes: codexHostConnections.routes,
      promptSuggestion: (id, key) => runtime.agentBridge?.remotePromptSuggestion(id, key),
      onNewSessionAction: ({ workspaceKey, sourceConversationId, action, permissionMode }) => {
        // Strict mode never auto-submits a remote first turn; downgrade to prefilled draft.
        const send = permissionMode === 'strict' ? false : action.send
        void sessionOpenCoordinator
          .requestOpenSession({
            workspaceKind: 'codexhost',
            workspaceKey,
            sourceConversationId,
            ...(action.title ? { title: action.title } : {}),
            ...(action.prompt ? { prompt: action.prompt } : {}),
            send,
            ...(action.harness ? { harness: action.harness } : {}),
            focus: true,
          })
          .catch((error) => {
            console.warn('[CodexHost] 触发新建会话失败:', error)
          })
      },
      permissionMode: () => runtime.permissionManager?.getMode(),
      authorize: (input) =>
        runtime.toolHost?.authorizeRemoteTurn(input) ?? Promise.resolve({ behavior: 'confirm' }),
      networkOnline: () => net.isOnline(),
      onResume: (wake) => {
        powerMonitor.on('resume', wake)
        return () => powerMonitor.removeListener('resume', wake)
      },
      invalidateFileAccess: (id) => {
        runtime.codexHostRemoteProvider?.reset(id)
        runtime.terminalExecutionAdapter?.invalidateCodexHost(id)
      },
      onChatDisabled: (id) => runtime.codexHostDelegation?.invalidateMachine(id),
      onTurnSettled: (id) => runtime.computeSlotService?.noteAgentRunSettled(`codexhost:${id}`),
      ...workspaceConnections,
      store: new CodexHostSessionStore(app.getPath('userData')),
      userDataPath: app.getPath('userData'),
      emit: (event) =>
        sendCodexHostSessionChanged(
          () => runtime.mainWindow,
          codexHostSessions.projectEvent(event),
        ),
    })
    runtime.codexHostSessionService = codexHostSessions
    runtime.codexHostRemoteProvider = new CodexHostRemoteProvider({
      connections: workspaceConnections.connections,
      createClient: codexHostSessions.createClient,
      checkAccess: (id) => codexHostSessions.checkAccess(id),
      verifyProjects: (connection) => codexHostSessions.verifyProjects(connection),
      studioScopeThread: (ref) => codexHostSessions.studioScopeThread(ref),
      convertStep: (bytes, fileName) =>
        convertRemoteStep(runtime.cadConversionService, bytes, fileName),
    })
    const quota = new LocalClaudeQuotaStore(app.getPath('userData'))
    runtime.localClaudeQuota = quota
    runtime.computeSlotService = new ComputeSlotService(
      [
        new LocalSlotAdapter(
          () => ({
            apiKeyConfigured: runtime.settingsService?.getSecretStatus().apiKeyConfigured ?? false,
            provider: runtime.settingsService?.getAll().provider ?? 'anthropic',
          }),
          { subscription: quota },
        ),
        codexHostAdapter,
      ],
      codexHostAdapter,
      undefined,
      undefined,
      quota,
    )
    registerComputeSlotsIpc(
      () => runtime.computeSlotService,
      runtime.trustedRendererGuard,
      runtime.mainWindow,
      (id) => codexHostSessions.retryConnection(id),
    )
  } catch (error) {
    runtime.computeSlotService = null
    console.error('[CCLink Studio] 运行时额度看板初始化失败，其他本地能力继续启动:', error)
  }
  // Registered even when a provider failed: its own workspaces then report unavailable (ADR 0045).
  registerPairing(() => runtime.studioPairing, runtime.trustedRendererGuard)
  registerCodexHostWorkspaceIpc(
    () => runtime.codexHostRemoteProvider,
    runtime.trustedRendererGuard,
    (id) => runtime.codexHostSessionService?.prepareMachine(id),
  )
  registerCodexHostSessionIpc(
    () => runtime.codexHostSessionService,
    runtime.trustedRendererGuard,
    (id) => {
      sessionOpenCoordinator.wake.takeover(id, 'codexhost')
      runtime.codexHostDelegation?.takeover(id)
    },
  )
  const resolveProvider = (
    transport: import('../../shared/workspace-ref').RemoteWorkspaceTransport,
  ) => (transport === 'codexhost' ? runtime.codexHostRemoteProvider : runtime.cclinkRemoteService)
  const checkRemotePublication = registerRemotePromotion(
    runtime,
    app.getPath('home'),
    resolveProvider,
  )
  registerRemoteProviderIpc(
    resolveProvider,
    runtime.trustedRendererGuard,
    () => runtime.browserManager?.documents,
  )

  try {
    const credentials = (): NonNullable<typeof runtime.credentialService> => {
      if (!runtime.credentialService) throw new Error('凭证存储不可用')
      return runtime.credentialService
    }
    runtime.techDailyService = new TechDailyService({
      dataDirectory: join(app.getPath('userData'), 'techdaily'),
      personalRoot: () => {
        try {
          return runtime.workspaceStateService?.getFixedSpaces().personal?.workspacePath ?? null
        } catch {
          return null
        }
      },
      deepSeek: {
        search: (input, options) => {
          if (!runtime.webSearchService) throw new Error('联网搜索当前不可用')
          return runtime.webSearchService.search(input, options)
        },
        unavailableReason: () => {
          const status = runtime.webSearchService?.getStatus()
          if (!status) return '联网搜索当前不可用'
          if (!status.providers.some((r) => r.id === 'deepseek' && r.enabled && r.verifiedAt))
            return '请先在联网搜索中启用 DeepSeek'
          return status.state === 'ready' ? null : (status.reason ?? '联网搜索不可用')
        },
      },
      credentials: {
        resolve: (id) => {
          try {
            return runtime.credentialService?.resolveCredential(id) ?? null
          } catch {
            return null
          }
        },
        set: async (id, fields) => {
          await credentials().setCredential({ id, kind: 'basic', fields })
        },
        remove: async (id) => {
          if (credentials().resolveCredential(id)) await credentials().removeCredential(id)
        },
      },
      credentialId: SEARXNG_CREDENTIAL_ID,
      // Text-only, no tools: the AI only reads candidate text and returns JSON.
      ai: async (purpose, prompt, timeoutMs) => {
        if (!runtime.agentBridge) throw new Error('本机 AI 未就绪')
        return runtime.agentBridge.requestInternalText({ purpose, prompt, timeoutMs })
      },
      fetchPage: async (url) => {
        if (!runtime.webSearchService) throw new Error('联网搜索当前不可用')
        return (await runtime.webSearchService.fetchPage({ url }, { source: 'techdaily' })).content
      },
      timezone: async (root) =>
        (await readWorkspaceSettings(root, 'diary')).settings.diary?.timezone ??
        defaultDiaryTimezone,
      onScheduleChanged: () => runtime.scheduledTaskService?.refreshBuiltInFlows(),
      nextAuto: () => {
        const plan = runtime.scheduledTaskService?.getBuiltInFlowPlan(TECHDAILY_FLOW_ID)
        return plan ? { at: plan.dueAt, trigger: plan.trigger } : null
      },
    })
    const techDaily = runtime.techDailyService
    // ADR 0029: the scheduled task service decides when; TechDailyService decides whether.
    runtime.scheduledTaskService?.registerBuiltInFlow({
      id: TECHDAILY_FLOW_ID,
      readSchedule: () => techDaily.readAutoSchedule(),
      trigger: async (trigger) => {
        const skipped = await techDaily.autoGenerate(trigger)
        console.log(
          `[CCLink Studio] 科技日报自动生成（${trigger}）：${skipped ? `跳过，${skipped}` : '已开始'}`,
        )
      },
    })
    // My Space bound after the scheduler started: plan (and catch up) without waiting 5 minutes.
    runtime.workspaceStateService?.onFixedSpacesChanged(() => {
      void runtime.scheduledTaskService?.refreshBuiltInFlows()
    })
    registerTechDailyIpc(() => runtime.techDailyService, runtime.trustedRendererGuard)
    console.log('[CCLink Studio] 科技日报 IPC 已注册')
  } catch (error) {
    runtime.techDailyService = null
    console.error('[CCLink Studio] 科技日报初始化失败，其他本地能力继续启动:', error)
  }

  try {
    const personalRoot = (): string | null => {
      try {
        return runtime.workspaceStateService?.getFixedSpaces().personal?.workspacePath ?? null
      } catch {
        return null
      }
    }
    const ai: AiText = async (purpose, prompt, timeoutMs) => {
      if (!runtime.agentBridge) throw new Error('本机 AI 未就绪')
      return runtime.agentBridge.requestInternalText({ purpose, prompt, timeoutMs })
    }
    const purchases = new FoodPurchaseService(personalRoot)
    runtime.foodPurchaseService = purchases
    runtime.diaryDietExtractor = new DiaryDietExtractor({
      dataDirectory: join(app.getPath('userData'), 'diet'),
      readDiary: async (workspacePath, path) => {
        if (!runtime.workspaceStateService) throw new Error('工作区服务未就绪')
        const input = { action: 'read' as const, path, workspacePath }
        return (await runtime.workspaceStateService.diaryDocument(input)).content
      },
      assertPersonalRoot: (path) => {
        if (!purchases.isPersonalRoot(path)) throw new Error('只在“我的空间”中可用')
      },
      ai,
    })
    runtime.dietService = new DietService({
      dataDirectory: join(app.getPath('userData'), 'diet'),
      personalRoot,
      timezone: async (root) =>
        (await readWorkspaceSettings(root, 'diary')).settings.diary?.timezone ??
        defaultDiaryTimezone,
      ai,
    })
    registerDietIpc(
      () => runtime.dietService,
      () => runtime.diaryDietExtractor,
      () => runtime.foodPurchaseService,
      runtime.trustedRendererGuard,
    )
    console.log('[CCLink Studio] 饮食推荐 IPC 已注册')
  } catch (error) {
    runtime.dietService = null
    runtime.foodPurchaseService = null
    runtime.diaryDietExtractor = null
    console.error('[CCLink Studio] 饮食推荐初始化失败，其他本地能力继续启动:', error)
  }

  registerScheduledTaskIpc(
    runtime.scheduledTaskService!,
    runtime.trustedRendererGuard,
    runtime.mainWindow,
  )
  console.log('[CCLink Studio] 定时任务 IPC 已注册')
  registerOwnerReadme(
    runtime.trustedRendererGuard,
    async (type, pinned, ownerId) => {
      const bridge = runtime.agentBridge
      if (!bridge) return { ok: false, error: 'Agent 服务未就绪' }
      let plan: ReturnType<typeof ownerRuntimePlan> | undefined
      try {
        const profile = ownerId ? await ownerProfiles.get(ownerId) : undefined
        if (ownerId && !profile) return { ok: false, error: 'Bot 不存在' }
        plan = type
          ? ownerRuntimePlan(
              type,
              await ownerPreferences.runtimeOrder(type, profile?.runtimeOverride),
              pinned,
            )
          : undefined
        const selected = await bridge.selectAgentForNewSession(plan?.order)
        const binding = selected.binding
        const kind =
          binding.kind === 'acp'
            ? binding.implementationId === 'agy'
              ? ('agy' as const)
              : null
            : binding.kind
        if (!kind) return { ok: false, error: '不支持的 Agent：' + binding.kind }
        console.info('[Owner] 新会话选用 Agent', { type, plan, kind, reason: selected.reason })
        return {
          ok: true,
          kind,
          reason: type && plan ? ownerRuntimeReason(type, plan, kind) : selected.reason,
        }
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e)
        return {
          ok: false,
          error: type && plan?.fixed ? ownerFixedFailure(type, plan, error) : error,
        }
      }
    },
    () => runtime.credentialService?.resolveCredential('git:github')?.token ?? null,
  )
  const ownerRegistry = join(app.getPath('userData'), 'owner-directories')
  const personalSpace = async () => {
    const spaces = await runtime.workspaceStateService!.ensurePersonalSpace(
      runtime.settingsService?.getAll().defaultWorkspacePath,
      { createDefault: false },
    )
    if (!spaces.personal) throw Error('请先设置个人空间目录')
    return spaces.personal.workspacePath
  }
  const pickDirectory = async (title: string, buttonLabel: string, defaultPath?: string) => {
    const window = runtime.mainWindow
    const options = {
      title,
      buttonLabel,
      defaultPath,
      properties: ['openDirectory' as const, 'createDirectory' as const],
    }
    const result =
      window && !window.isDestroyed()
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options)
    return result.canceled ? undefined : result.filePaths[0]
  }
  // Sources and preferences reference each other lazily: grants count for settings,
  // registered directories as grant candidates.
  let ownerSources: OwnerSourceDirectories | null = null
  const ownerPreferences = new OwnerPreferences(
    ownerRegistry,
    () => pickDirectory('登记常用参考目录', '登记此目录'),
    (dev, ino) => ownerSources?.grantedAffairs(dev, ino) ?? Promise.resolve(0),
  )
  const homes = affairHomes({
    spaces: () => runtime.workspaceStateService!.getFixedSpaces(),
    resolve: (path) => runtime.workspaceStateService!.resolveProjectFolder(path),
    projectId: (path) => runtime.workspaceStateService!.getLocalProjectId(path),
    find: (path, projectId) => runtime.workspaceStateService!.locateProject(path, projectId),
  })
  const builtinRoles = new BuiltinAgentRoleRegistry()
  const ownerRoles = () => runtime.agentRoleRegistry ?? builtinRoles
  const ownerProfiles: OwnerProfileService = new OwnerProfileService(
    join(app.getPath('userData'), 'owners'),
    personalSpace,
    homes,
    (ids) => ownerAffairs.migrateOwnerHomes(ids),
    () => runtime.workspaceStateService!.getActiveLocalWorkspace(),
    (ref) =>
      ownerRoles()
        .list()
        .some(
          (role) => !role.archived && role.roleId === ref.roleId && role.version === ref.version,
        ),
    (id, commit) => ownerRuntime.changeRole(id, commit),
    Date.now,
    (id) => ownerMemory.purgeArchived(id),
    (...args) => ownerAffairs.deletionGate(...args),
  )
  const ownerMemory: OwnerMemoryService = new OwnerMemoryService(
    join(app.getPath('userData'), 'owners'),
    (id) => ownerProfiles.location(id),
    Date.now,
    (id, commit) => ownerRuntime.forgetOwnerSessions(id, commit),
    (id) => {
      if (runtime.mainWindow && !runtime.mainWindow.isDestroyed())
        runtime.mainWindow.webContents.send(ownerMemoryIpcEvents.changed, id)
    },
    async (prompt) => {
      if (!runtime.agentBridge) throw Error('本机 AI 未就绪')
      return runtime.agentBridge.requestInternalText({ purpose: 'owner-memory-tidy', prompt })
    },
  )
  registerOwnerMemory(runtime.trustedRendererGuard, ownerMemory)
  // Projects whose 交办 folders are listed (ADR 0053 §4): the company, every Bot's project and the
  // local projects opened before. My Space is added by the service itself.
  const affairProjects = async (): Promise<AffairProject[]> => {
    const list: AffairProject[] = []
    const company = runtime.workspaceStateService?.getFixedSpaces().company
    if (company)
      list.push({
        root: company.workspacePath,
        home: {
          kind: 'company',
          projectId: company.projectId,
          label: basename(company.workspacePath),
        },
      })
    for (const home of await ownerProfiles.projectHomes()) {
      if (home.kind !== 'local' && home.kind !== 'company') continue
      const at = await homes.locate(home).catch(() => undefined)
      if (at?.path && (at.status === 'here' || at.status === 'moved'))
        list.push({ root: at.path, home })
    }
    for (const w of runtime.workspaceStateService?.listLocalWorkspaces() ?? [])
      list.push({
        root: w.workspacePath,
        home: {
          kind: 'local',
          path: w.workspacePath,
          projectId: w.projectId ?? null,
          label: basename(w.workspacePath),
        },
      })
    return list
  }
  const ownerAffairs = new AffairDirectoryService(
    join(app.getPath('userData'), 'affairs'),
    personalSpace,
    affairProjects,
    async (id) => {
      const owner = await ownerProfiles.get(id)
      return owner?.status === 'active' ? owner.workspaceHome : undefined
    },
    homes,
    (id) => ownerRuntime.forgetAffairSessions(id),
    {
      running: () =>
        (runtime.agentRuntimeStateStore?.activeRuns() ?? []).flatMap((run) =>
          run.conversationId.startsWith('owner-desk-') && run.workspaceKey
            ? [
                {
                  ownerId: run.conversationId.slice('owner-desk-'.length),
                  workspace: run.workspaceKey,
                },
              ]
            : [],
        ),
      active: (id) => !!runtime.agentRuntimeStateStore?.getActiveRun('owner-desk-' + id),
      release: async (id) => {
        if (!runtime.agentBridge) throw Error('Agent 服务未就绪，未能确认主聊天结束')
        await runtime.agentBridge.releaseOwnerDesk('owner-desk-' + id)
      },
    },
    {
      privateRoots: async () => {
        const personal = await personalSpace()
        return [join(personal, 'Owner'), app.getPath('userData')]
      },
      sourceGrants: async (id) => (await ownerSources?.selections(id)) ?? [],
      workActive: (id) =>
        !ownerRuntime.work.interrupted(id) ||
        !!ownerRuntime.work.activeQuestion(id) ||
        (runtime.agentRuntimeStateStore?.activeRuns() ?? []).some((run) =>
          run.conversationId.startsWith('owner-' + id + '-'),
        ),
    },
    ownerProfiles,
    async (id) => (await ownerProfiles.get(id))?.affairOverride,
    ownerRegistry,
    (entry) => console.log('[Owner] 交办迁入项目（ADR 0053）', entry),
  )
  runtime.ownerIdentity = new OwnerIdentityContext({
    profile: (id) => ownerProfiles.get(id),
    description: (id) => ownerProfiles.description(id),
    memory: (id, query) => ownerMemory.inject(id, query),
    role: (ref) => {
      try {
        const registry = ownerRoles()
        const role = registry.resolve(ref)
        return [
          role.label,
          registry.buildSystemInstructions(role),
          ...(role.boundaries ?? []),
        ].join('\n')
      } catch {
        return undefined
      }
    },
    deskFiles: async (id) => {
      const [workspace, folders, personal] = await Promise.all([
        ownerProfiles.deskPath(id),
        ownerAffairs.deskFolders(id),
        personalSpace(),
      ])
      return canonicalDeskFiles(workspace, personal, app.getPath('userData'), folders)
    },
  })
  runtime.agentBridge?.setOwnerIdentity(runtime.ownerIdentity)
  runtime.ownerMemoryTools = new OwnerMemoryTools(ownerMemory, async ({ ownerId, affairId }) => {
    if ((await ownerProfiles.get(ownerId))?.status !== 'active') return false
    if (!affairId) return true
    const affair = await ownerAffairs.read(affairId)
    return affair.ownerId === ownerId && !affair.directory?.error
  })
  ownerSources = new OwnerSourceDirectories(
    ownerRegistry,
    ownerAffairs,
    () => pickDirectory('选择本事务的只读参考目录', '选择此目录'),
    (rootId) => ownerPreferences.reference(rootId),
  )
  const ownerRuntime: OwnerRuntime = new OwnerRuntime({
    identity: runtime.ownerIdentity,
    activeRuns: () => runtime.agentRuntimeStateStore?.activeRuns() ?? [],
    affairs: ownerAffairs,
    profiles: ownerProfiles,
    bridge: () => runtime.agentBridge ?? null,
    window: () => runtime.mainWindow ?? null,
    sessionsFile: join(app.getPath('userData'), 'owners', 'sessions.json'),
  })
  runtime.ownerRuntime = ownerRuntime
  const stopOwnerAffairRuns = (id: string) => ownerRuntime.stopAffairRuns(id)
  runtime.ownerAffairTools = new OwnerAffairTools(
    ownerAffairs,
    (a) => ownerRuntime.saved(a, true),
    async (title, context) => {
      const permissions = runtime.permissionManager
      if (!permissions) return false
      const run = context.conversationId
        ? context.agentRunId
          ? runtime.agentRuntimeStateStore?.getRun(context.conversationId, context.agentRunId)
          : runtime.agentRuntimeStateStore?.getActiveRun(context.conversationId)
        : undefined
      const permissionMode = run?.permissionMode ?? context.permissionMode ?? permissions.getMode()
      if (permissionMode === 'full') return true
      return permissions.requestConfirmation({
        conversationId: context.conversationId,
        runId: context.agentRunId ?? run?.runId,
        permissionMode,
        toolName: 'owner_affair_propose_revision',
        params: {},
        riskLevel: 'write',
        allowAlways: false,
        guard: '先暂停「' + title + '」并提交修订提议？',
        summary: [{ label: '操作', value: '停止在途执行；修订内容仍须在交办页采纳。' }],
      })
    },
    async (id) => {
      await stopOwnerAffairRuns(id)
      await ownerRuntime.waitForPausedWork(id)
    },
  )
  ownerRuntime.register(runtime.trustedRendererGuard)
  void ownerRuntime.ready().catch((e) => console.warn('[OwnerRuntime] 初始化读取失败', e))
  const keepOwnerCache = (a: import('../../shared/owner/affair').Affair) => ownerRuntime.saved(a)
  registerOwnerProfiles(
    runtime.trustedRendererGuard,
    ownerProfiles,
    (profile) =>
      ownerAffairs.resumeDisabledOwnerAffairs(profile, (affair) =>
        ownerRuntime.saved(affair, true),
      ),
    ownerRuntime,
    ownerAffairs,
    ownerMemory,
    (id) => {
      if (runtime.mainWindow && !runtime.mainWindow.isDestroyed())
        runtime.mainWindow.webContents.send(ownerProfileIpcEvents.changed, id)
    },
    () => ownerPreferences.deskSlot(),
  )
  runtime.workspaceStateService?.setOwnerDeskArchiveLookup((id) => ownerProfiles.deskArchivedAt(id))
  const expireBotArchives = () =>
    void ownerProfiles.deleted().catch((e) => console.warn('[OwnerProfiles] 归档清理失败', e))
  expireBotArchives()
  const archiveTimer = setInterval(expireBotArchives, 60 * 60 * 1000)
  archiveTimer.unref()
  runtime.ownerArchiveTimer = archiveTimer
  registerOwnerDirectories(
    runtime.trustedRendererGuard,
    ownerAffairs,
    async (id) => {
      await stopOwnerAffairRuns(id)
      await ownerRuntime.waitForPausedWork(id)
    },
    keepOwnerCache,
    ownerProfiles.list(),
    async (id) => {
      const a = await ownerAffairs.read(id)
      if (a.closedAt || !a.ownerId) throw Error('请选择有负责 Bot 的开放事务')
      const root = await ownerProfiles.deskPath(a.ownerId)
      const picked = await pickDirectory('选择 Bot 所在项目内的可写子目录', '加入方案', root)
      return picked ? selectedProjectSubdir(root, picked) : null
    },
    (id) =>
      void ownerRuntime
        .ready()
        .then(() => ownerRuntime.work.research(id))
        .catch((error) => console.warn('[OwnerRuntime] 恢复事务失败', id, error)),
    ownerRuntime.work.serializeDecision,
  )
  setOwnerAffairWriteHost({
    authority: (context) =>
      ownerToolAuthority(
        context,
        ownerProfiles,
        ownerAffairs,
        personalSpace,
        app.getPath('userData'),
      ),
    audit: async (authority, text) => {
      if (authority.affairId) {
        keepOwnerCache(
          await ownerAffairs.recordApproval(
            authority.affairId,
            authority.ownerId,
            text,
            authority.memoryOnly,
          ),
        )
        if (runtime.mainWindow && !runtime.mainWindow.isDestroyed())
          runtime.mainWindow.webContents.send(ownerDirectoryIpcEvents.changed, authority.affairId)
      }
      console.log('[OwnerAuthorization]', text)
    },
    engaged: async () => {
      const [affairs, { items: owners }] = await Promise.all([
        ownerAffairs.engaged(),
        ownerProfiles.list(),
      ])
      return affairs.map((a) => ({
        ...a,
        ownerName: owners.find((p) => p.id === a.ownerId)?.name ?? 'Bot',
      }))
    },
    pause: async (affairId, change) => {
      keepOwnerCache(await ownerAffairs.setPaused(affairId, '你暂停了（会话要修改这件事务）'))
      // ADR 0038 §6: the change is signed in the affair's record; the Owner checks it on resume.
      const conversation = change.conversationId || '会话'
      keepOwnerCache(
        await ownerAffairs.note(
          affairId,
          '你通过会话（' +
            conversation +
            '）修改了 ' +
            change.paths.join('、') +
            '；Bot 已暂停，恢复后按约定核对这处改动',
        ),
      )
      await stopOwnerAffairRuns(affairId)
      const window = runtime.mainWindow
      if (window && !window.isDestroyed())
        window.webContents.send(ownerDirectoryIpcEvents.changed, affairId)
    },
  })
  const ownerFiles = new OwnerSourceFiles(ownerRegistry, ownerAffairs, ownerSources)
  registerOwnerSources(runtime.trustedRendererGuard, ownerSources, ownerFiles, async (req) => {
    const permissions = runtime.permissionManager
    if (!permissions) return 'denied'
    const run = runtime.agentRuntimeStateStore?.getActiveRun(req.conversationId)
    if ((run?.permissionMode ?? permissions.getMode()) === 'full') return 'approved'
    return permissions.requestDecision({
      conversationId: req.conversationId,
      runId: run?.runId,
      permissionMode: run?.permissionMode,
      toolName: 'owner_read_local_file',
      params: { path: req.path },
      riskLevel: 'read',
      allowAlways: false,
      reason: 'Bot 想读取一个不在本事务参考目录中的文件',
    })
  })
  registerOwnerWeb(
    runtime.trustedRendererGuard,
    () => runtime.webSearchService,
    async (req) => {
      const permissions = runtime.permissionManager
      if (!permissions) return 'denied'
      const run = runtime.agentRuntimeStateStore?.getActiveRun(req.conversationId)
      if ((run?.permissionMode ?? permissions.getMode()) === 'full') return 'approved'
      return permissions.requestDecision({
        conversationId: req.conversationId,
        runId: run?.runId,
        permissionMode: run?.permissionMode,
        toolName: 'owner_web_more',
        params: { used: req.used, limit: req.limit, extra: OWNER_WEB_EXTRA },
        riskLevel: 'read',
        allowAlways: false,
        reason: '本事务的联网次数已用完，Bot 想追加 ' + OWNER_WEB_EXTRA + ' 次',
      })
    },
  )
  registerOwnerPreferences(runtime.trustedRendererGuard, ownerPreferences)
  registerModelUsageIpc(runtime.usageLedgerService!.modelUsage, runtime.trustedRendererGuard)

  runtime.mediaProjectIpcUnsubscribe?.()
  runtime.mediaProjectIpcUnsubscribe = registerMediaProjectIpc(
    runtime.mediaProjectService!,
    runtime.trustedRendererGuard,
    runtime.mainWindow,
    new StoryboardProposalService(() => runtime.agentBridge),
    runtime.mediaAssetService!,
    new MediaImageGenerationService(
      runtime.mediaProjectService!,
      runtime.mediaAssetService!,
      () => runtime.imageGenerationService,
      () => runtime.usageLedgerService,
    ),
    new MediaSearchService(runtime.mediaAssetService!, () => {
      try {
        return (
          runtime.credentialService?.resolveCredential('extension:pexels:default')?.apiKey ?? ''
        )
      } catch {
        return ''
      }
    }),
    async () => {
      if (!runtime.videoVoiceFactory) throw Error('请在组件管理中安装 Kokoro 本地朗读')
      return runtime.videoVoiceFactory()
    },
  )
  console.log('[CCLink Studio] 宣发视频工程 IPC 已注册')

  registerVideoGenerationIpc(runtime.videoGenerationService!, runtime.trustedRendererGuard)
  console.log('[CCLink Studio] 宣发视频云端任务 IPC 已注册')

  registerMediaRenderIpc(runtime.mediaRenderService!, runtime.trustedRendererGuard)
  console.log('[CCLink Studio] 宣发视频本地渲染 IPC 已注册')

  runtime.diagnosticsIpcCleanup = registerDiagnosticsIpc(
    runtime.trustedRendererGuard,
    () =>
      runtime.codexHostRemoteProvider?.diagnosticLines(
        (id) =>
          runtime.codexHostSessionService?.linkDiagnostics(id) ?? { state: 'idle', retries: 0 },
      ) ?? [],
    () => runtime.browserManager?.browserLoginReport() ?? Promise.resolve(['- 浏览器未启动']),
  )
  console.log('[CCLink Studio] 诊断日志 IPC 已注册')

  registerRuntimeComponentsIpc(runtime.runtimeComponentManager!, runtime.trustedRendererGuard, {
    beginManagedClaudeMutation: async () => {
      const agentBridge = runtime.agentBridge
      if (!agentBridge) return () => undefined
      if (!(await agentBridge.beginConfigurationChange())) return null
      return () => agentBridge.endConfigurationChange()
    },
    isManagedClaudeSelected: () =>
      runtime.settingsService?.getRuntimeSettings().claudeRuntimeSource === 'managed',
    activateManagedClaude: (version) =>
      activateInstalledManagedClaude(
        version,
        runtime.settingsService!,
        runtime.claudeRuntimeManager,
        runtime.agentBridge,
        async () => {
          const { bootstrapAgentRuntime } = await import('./agent-runtime')
          await bootstrapAgentRuntime(runtime)
        },
      ),
    beforeUninstallRuntimeResource: async (componentId) => {
      if (componentId === 'cclink-tim-sdk') {
        await runtime.cclinkRemoteService?.disconnect()
      }
    },
    externalTools: createStudioExternalToolService({
      files: runtime.fileService,
      workspace: () => {
        const service = runtime.workspaceStateService!
        const active = service.getActiveLocalWorkspace()
        return active.workspacePath &&
          isFixedSpacePath(service.getFixedSpaces(), active.workspacePath)
          ? { ...active, workspacePath: null }
          : active
      },
      settings: () => runtime.settingsService,
      mediaRender: () => runtime.mediaRenderService,
      adbBridge: () => runtime.adbBridge,
      mainWindow: () => runtime.mainWindow,
    }),
  })
  console.log('[CCLink Studio] Runtime 组件管理 IPC 已注册')

  runtime.cclinkAgentHostService = createCclinkAgentHostService()
  registerCclinkAgentHostIpc(runtime.cclinkAgentHostService, runtime.trustedRendererGuard)
  void runtime.cclinkAgentHostService
    .initialize()
    .catch((error) => console.error('[CCLink Agent] 启动失败，不影响本地功能:', error))

  try {
    const cclinkStateRoot = join(app.getPath('userData'), 'cclink-remote')
    runtime.cclinkAuthService = new CclinkAuthService(getCclinkServiceUrl(), cclinkStateRoot)
    runtime.cclinkAuthService.initialize()
    const runtimeComponents = runtime.runtimeComponentManager
    runtime.cclinkRemoteService = new CclinkRemoteService(
      runtime.cclinkAuthService,
      getCclinkServiceUrl(),
      new CclinkRuntimeStateStore(cclinkStateRoot, [
        join(
          app.getPath('appData'),
          app.isPackaged ? 'CCLink Studio Commercial' : 'CCLink Studio Commercial Dev',
          'cclink-state.json',
        ),
      ]),
      () =>
        new TimTransport(
          new TimWorkerAdapter({
            acquireSdkEntry: async () => {
              const lease = await runtimeComponents?.acquireRuntimeResource('cclink-tim-sdk')
              const entryPath = lease?.files['index.js']
              if (!lease || !entryPath) {
                lease?.release()
                return null
              }
              return { entryPath, release: lease.release }
            },
          }),
        ),
      (id, key) => runtime.agentBridge?.remotePromptSuggestion(id, key),
    )
    await runtime.cclinkRemoteService.initialize()
    runtime.cclinkIpcUnsubscribe = registerCclinkRemoteIpc(
      runtime.mainWindow,
      runtime.cclinkRemoteService,
      runtime.trustedRendererGuard,
    )
    console.log('[CCLink Studio] CCLink 远程入口已注册（按需登录）')
  } catch (error) {
    runtime.cclinkAuthService = null
    runtime.cclinkRemoteService = null
    console.error('[CCLink Studio] CCLink 远程入口初始化失败，本地能力继续启动:', error)
  }

  try {
    runtime.localIdentityService = new LocalIdentityService()
    await runtime.localIdentityService.ensureIdentity()
    registerIdentityIpc(runtime.localIdentityService, runtime.trustedRendererGuard)
    console.log('[CCLink Studio] 本地身份系统已初始化')
  } catch (error) {
    runtime.localIdentityService = null
    console.error('[CCLink Studio] 本地身份系统初始化失败，其他本地能力继续启动:', error)
  }

  try {
    registerPromotionTopics(
      runtime.workspaceStateService!,
      runtime.scheduledTaskService!,
      runtime.fileService,
      runtime.trustedRendererGuard,
      runtime.mainWindow,
      runtime.localIdentityService?.currentOwnerKey ?? null,
    )
  } catch (error) {
    console.error('[CCLink Studio] 选题与排期初始化失败，其他本地能力继续启动:', error)
  }

  try {
    runtime.officialIntegration = await loadOfficialIntegration()
    await runtime.officialIntegration.registerMainServices?.({
      isDev: runtime.isDev,
      mainWindow: runtime.mainWindow,
      settingsService: runtime.settingsService,
      workspaceStateService: runtime.workspaceStateService!,
    })
    await runtime.officialIntegration.registerIpc?.({
      isDev: runtime.isDev,
      mainWindow: runtime.mainWindow,
      settingsService: runtime.settingsService,
      workspaceStateService: runtime.workspaceStateService!,
      ipc: createTrustedIpcRegistrar(runtime.trustedRendererGuard),
    })
  } catch (error) {
    runtime.officialIntegration = createOfficialIntegrationFallback()
    console.error('[CCLink Studio] 官方集成初始化失败，已回退到 OSS no-op:', error)
  }
  registerOfficialIpc(runtime.officialIntegration, runtime.trustedRendererGuard)
  console.log(
    `[CCLink Studio] 官方集成接口已注册 (id=${runtime.officialIntegration.id}, profile=${runtime.officialIntegration.buildProfile})`,
  )

  registerFsIpc(runtime.fileService, runtime.settingsService, runtime.trustedRendererGuard)
  registerAltiumIpc(runtime.fileService, runtime.trustedRendererGuard)
  // ADR 0054: the only owner of open KiCad schematics; KiCad runs headless for checks.
  const symbolLibraries = new KicadSymbolLibraries()
  runtime.symbolLibraries = symbolLibraries
  const fileService = runtime.fileService
  runtime.kicadDocuments = new KicadDocumentService(
    {
      withAccess: (context, operation) => fileService.withAccess(context, operation),
      readTextDocument: (path) => fileService.readTextDocument(path),
      saveTextDocument: (input) => fileService.saveTextDocument(input),
      // Exclusive create: a new schematic never replaces an existing file.
      statFile: (path) => fileService.stat(path),
      writeNewFile: (path, content) =>
        fileService.writeAuthorizedFile(path, content, { exclusive: true }),
    },
    new KicadCli(),
    (event) => {
      const window = runtime.mainWindow
      if (window && !window.isDestroyed())
        window.webContents.send(edaIpcEvents.documentChanged, event)
    },
    Date.now,
    symbolLibraries,
    new KicadFootprintLibraries(),
  )
  registerEdaIpc(
    runtime.kicadDocuments,
    runtime.trustedRendererGuard,
    symbolLibraries,
    runtime.fileService,
  )
  console.log('[CCLink Studio] 文件系统 IPC 已注册')
  // ADR 0035: short work (.work.md). Git is looked up lazily so a Git failure only disables
  // the commit on completion, not the task files themselves.
  const workTaskService = new WorkTaskService(runtime.fileService)
  runtime.workTaskAgentBinding = new WorkTaskAgentBinding({
    storePath: join(app.getPath('userData'), 'work-task-sessions.json'),
    service: workTaskService,
    files: runtime.fileService,
  })
  runtime.publishingTaskFollower = new PublishingTaskFollower({
    service: workTaskService,
    binding: runtime.workTaskAgentBinding,
    getAffair: (affairId) => {
      const snapshot = runtime.webAffairService?.getSnapshot()
      return snapshot?.success
        ? (snapshot.data.affairs.find((affair) => affair.id === affairId) ?? null)
        : null
    },
  })
  const longtermTaskService = new LongtermTaskService(
    runtime.fileService,
    () => runtime.scheduledTaskService ?? null,
  )
  const taskFiles = runtime.fileService
  const userData = app.getPath('userData')
  const notifyAffair = (root: string) => {
    affairBridge.changed(root)
    notifyWorkTask(runtime.mainWindow ?? null, root)
  }
  const affairs = new ProjectAffairHarness(
    workTaskService.affairs,
    join(userData, 'project-affair-receipts'),
    (role, prompt, signal) => {
      if (!runtime.agentBridge) throw Error('AI 尚未就绪')
      return runtime.agentBridge.requestInternalText({
        purpose: 'affair-' + role,
        prompt,
        signal,
        timeoutMs: 120000,
      })
    },
    notifyAffair,
    runtime.scheduledTaskService ?? undefined,
  )
  const affairBridge = new BotAffairBridge(workTaskService, affairs, runtime.workTaskAgentBinding)
  const supervisor = (runtime.botSupervisor = new BotSupervisorRuntime({
    scope: 'project',
    userData,
    trees: new BotWorktreeManager(
      join(
        app.getPath('home'),
        process.platform === 'darwin' ? 'Library/Caches' : '.cache',
        'cclink-studio',
        'bot-worktrees',
      ),
      userData,
      app.getPath('temp'), // Only validate existing pre-migration registrations here.
    ),
    decisions: new BotDecisionRunner(() => {
      if (!runtime.agentBridge) throw Error('AI 尚未就绪')
      return runtime.agentBridge
    }),
    affairs: affairBridge,
    changed: (id, task) => notifySupervisor(runtime.mainWindow ?? null, id, task),
  }))
  if (runtime.agentBridge) supervisor.attach(runtime.agentBridge)
  const workspace = runtime.workspaceStateService!
  const activateBot = () => {
    const root = workspace.getActiveLocalWorkspace().workspacePath
    if (!root || isFixedSpacePath(workspace.getFixedSpaces(), root)) return
    const id = workspace
      .listLocalWorkspaces()
      .find((entry) => entry.workspacePath === root)?.projectId
    if (id)
      try {
        supervisor.open(id, root)
      } catch {
        console.warn('[Bot] 项目身份或本机状态异常，未恢复督导')
      }
  }
  registerBotSupervisorIpc({
    runtime: supervisor,
    fileService: taskFiles,
    guard: runtime.trustedRendererGuard,
    projectId: async (root) =>
      isFixedSpacePath(workspace.getFixedSpaces(), root) ? null : workspace.getLocalProjectId(root),
  })
  const stopWorkTask = registerWorkTaskIpc({
    migrate: async (root, id, revision) => {
      const path = await ownerAffairs.migrateProject(root, id, revision, (source) =>
        migrateLegacyAffair(taskFiles, source),
      )
      await ownerRuntime.reload()
      return path
    },
    scheduler: runtime.scheduledTaskService ?? undefined,
    affairs,
    notify: notifyAffair,
    generateReview: (prompt, signal) => {
      if (!runtime.agentBridge) throw Error('AI 尚未就绪，请稍后再试或使用本地操作')
      return runtime.agentBridge.requestInternalText({
        purpose: 'custom-review',
        prompt,
        signal,
        timeoutMs: 90000,
      })
    },
    publishing: runtime.publishingTaskFollower,
    longterm: longtermTaskService,
    service: workTaskService,
    fileService: runtime.fileService,
    git: () => runtime.gitWorkspaceService ?? null,
    binding: runtime.workTaskAgentBinding,
    getMainWindow: () => runtime.mainWindow ?? null,
    guard: runtime.trustedRendererGuard,
  })
  const offBot = workspace.onActiveWorkspaceChanged(activateBot)
  activateBot()
  runtime.workTaskCleanup = async () => {
    offBot()
    await supervisor.stop()
    await stopWorkTask()
  }
  longtermTaskService.start()

  try {
    runtime.gitWorkspaceService = new GitWorkspaceService(runtime.workspaceStateService!, {
      assertDiaryDestination: async (names) => {
        if (!runtime.personalApp) throw Error('暂时无法核对个人记忆仓库')
        await runtime.personalApp.memory.assertDiaryDestination(names)
      },
      decide: async (prompt) => {
        if (!runtime.agentBridge) throw Error('AI 未就绪，请稍后继续同步')
        return runtime.agentBridge.requestInternalText({
          purpose: 'diary-sync',
          prompt,
          timeoutMs: 90000,
        })
      },
      resolveAuthentication: async (remoteUrl) =>
        runtime.gitBackupService?.getAuthenticationForRemote(remoteUrl) ?? null,
      companyPreview: async (root) => {
        const { settings } = await readWorkspaceSettings(root)
        if (settings.type !== 'company') return undefined
        const ledger = join(root, '.cclink-studio', 'company-accounts')
        return countCompanyRows({
          company: {
            path: join(root, '.cclink-studio', 'company-workspace', 'company.sqlite'),
            create: async () => {},
          },
          accounts: {
            path: join(ledger, 'accounts.sqlite'),
            documents: '',
            create: async () => {},
          },
        })
      },
      projectHooks: async (root) => {
        const { settings } = await readWorkspaceSettings(root)
        if (settings.type !== 'company') return undefined
        const workspaceId = await runtime.workspaceStateService?.getLocalProjectId(root)
        if (!workspaceId) return undefined
        const target = { workspacePath: root, workspaceId }
        const ledger = join(root, '.cclink-studio', 'company-accounts')
        const hooks = companySyncHooks(root, {
          company: {
            path: join(root, '.cclink-studio', 'company-workspace', 'company.sqlite'),
            create: async () => {
              if (!runtime.companyWorkspaceService) throw Error('公司服务未就绪')
              await runtime.companyWorkspaceService.ensureDatabaseForSync(target)
            },
          },
          accounts: {
            path: join(ledger, 'accounts.sqlite'),
            documents: join(ledger, 'documents'),
            create: async () => {
              if (!runtime.companyAccountsService) throw Error('公司账目服务未就绪')
              runtime.companyAccountsService.initializeForWorkspace(root)
            },
          },
          changed: () => void runtime.companyWorkspaceService?.notifySynced(target).catch(() => {}),
        })
        return { ...hooks, describeRecordConflict }
      },
      backupRemote: async (root) => {
        const status = await runtime.gitBackupService?.getProjectStatus(root)
        return status?.bound && !status.error ? status.remoteUrl : null
      },
      assertPrivateRepository: async (...args) => {
        if (!runtime.gitBackupService) throw Error('GitHub 账号服务未就绪')
        return runtime.gitBackupService.assertPrivateRepository(...args)
      },
    })
    registerGitIpc(runtime.gitWorkspaceService, runtime.trustedRendererGuard, runtime.fileService)
    console.log('[CCLink Studio] Git 工作空间状态服务已初始化')
  } catch (error) {
    runtime.gitWorkspaceService = null
    console.error('[CCLink Studio] Git 状态服务初始化失败，其他本地能力继续启动:', error)
  }

  try {
    runtime.gitBackupService = new GitBackupService(
      runtime.settingsService,
      runtime.workspaceStateService!,
      runtime.credentialService,
    )
    await runtime.gitBackupService.load()
    registerGitBackupIpc(runtime.gitBackupService, runtime.trustedRendererGuard)
    console.log('[CCLink Studio] 手动 Git 备份服务已初始化')
  } catch (error) {
    runtime.gitBackupService = null
    console.error('[CCLink Studio] Git 备份服务初始化失败，其他本地能力继续启动:', error)
  }

  runtime.projectOpsService = new ProjectOpsService()
  registerProjectOpsIpc(runtime.projectOpsService, runtime.trustedRendererGuard)
  console.log('[CCLink Studio] 项目运营 IPC 已注册')

  runtime.webServiceStartupFailures = {}
  try {
    runtime.webResourceService = new WebResourceService()
    await runtime.webResourceService.load()
    console.log('[CCLink Studio] 网站与账号服务已初始化')
  } catch (error) {
    runtime.webResourceService = null
    runtime.webServiceStartupFailures['web-resources'] = createWebServiceStartupFailure(
      'web-resources',
      error,
    )
    console.error('[CCLink Studio] 网站与账号服务初始化失败，其他本地能力继续启动:', error)
  }
  registerWebResourceIpc(
    () => runtime.webResourceService,
    () => runtime.projectOpsService,
    () => runtime.workspaceStateService,
    runtime.trustedRendererGuard,
    () => runtime.browserManager,
    () => runtime.webServiceStartupFailures['web-resources'],
  )
  console.log('[CCLink Studio] 网站与账号 IPC 已注册')

  try {
    runtime.webAffairService = new WebAffairService(
      () => {
        const result = runtime.webResourceService?.getSnapshot()
        return result?.success ? result.data : null
      },
      undefined,
      undefined,
      (affairId, revision) => {
        // 文章发布短工作只跟随网页事务的真实执行事实（ADR 0035）。
        void runtime.publishingTaskFollower?.affairChanged(affairId)
        if (!runtime.mainWindow?.isDestroyed()) {
          runtime.mainWindow?.webContents.send(webAffairsIpcEvents.changed, {
            affairId,
            revision,
          })
        }
      },
      (_workspaceId, accountId) =>
        runtime.webResourceService?.resolveLaunch(accountId) ?? {
          success: false,
          error: { code: 'SERVICE_UNAVAILABLE', message: '网站与账号服务尚未就绪' },
        },
    )
    await runtime.webAffairService.load()
    console.log('[CCLink Studio] 事务服务已初始化')
  } catch (error) {
    runtime.webAffairService = null
    runtime.webServiceStartupFailures['web-affairs'] = createWebServiceStartupFailure(
      'web-affairs',
      error,
    )
    console.error('[CCLink Studio] 事务服务初始化失败，其他本地能力继续启动:', error)
  }
  registerWebAffairIpc(
    () => runtime.webAffairService,
    runtime.trustedRendererGuard,
    () => runtime.browserTaskRuntime,
    () => runtime.workspaceStateService,
    () => runtime.imageResearchService,
    () => runtime.webServiceStartupFailures['web-affairs'],
  )
  console.log('[CCLink Studio] 事务 IPC 已注册')

  const sharedPublishingRegistry = getDefaultPublishingAdapterRegistry()
  runtime.publishingAdapter = new PublishingAdapter(sharedPublishingRegistry)
  runtime.articlePublishingService =
    runtime.fileService && runtime.webAffairService
      ? new ArticlePublishingService(
          runtime.fileService,
          runtime.webAffairService,
          undefined,
          {
            checkRemotePublication,
            confirmSubmission: async (publishing, path) => {
              const win = runtime.mainWindow
              const context = runtime.workspaceStateService?.getActiveLocalWorkspace()
              const catalog = runtime.webResourceService?.getSnapshot()
              if (!win || win.isDestroyed() || context?.workspacePath !== path || !catalog?.success)
                return false
              const account = catalog.data.accounts.find(
                (item) =>
                  item.id === publishing.accountId && !item.archivedAt && !item.mergedIntoAccountId,
              )
              const website = catalog.data.websites.find((site) => site.id === account?.websiteId)
              if (!account || !website) return false
              const result = await dialog.showMessageBox(win, {
                type: 'question',
                title: '授权公开发布',
                message: '允许 Studio 在核验后公开发布这篇稿件？',
                detail: [
                  website.name + ' · ' + account.label,
                  '《' + publishing.fields.title + '》',
                  publishing.source.markdownPath,
                  publishing.assets.length + ' 个正文图片资源',
                  '仅限此账号与已保存的稿件及平台字段。',
                ].join('\n'),
                buttons: ['取消', '本人授权本次公开发布'],
                defaultId: 0,
                cancelId: 0,
              })
              const current = runtime.workspaceStateService?.getActiveLocalWorkspace()
              const latest = runtime.webResourceService?.getSnapshot()
              return (
                result.response === 1 &&
                current?.workspacePath === path &&
                current.generation === context.generation &&
                !!latest?.success &&
                latest.data.revision === catalog.data.revision
              )
            },
            getAgentBridge: () => runtime.agentBridge,
            getBrowserManager: () => runtime.browserManager,
            getBrowserTaskRuntime: () => runtime.browserTaskRuntime,
            getPlaywrightBridge: () => runtime.playwrightBridge,
          },
          undefined,
          runtime.publishingAdapter,
        )
      : null
  void resolveOfficialPackVerifyOptions({
    isPackaged: app.isPackaged,
    hostVersion: app.getVersion(),
    env: process.env,
  })
    .then((verifyOptions) => {
      const packManager = new OfficialPublishingPackManager({
        registry: sharedPublishingRegistry,
        verifyOptions,
        isBusy: () => runtime.articlePublishingService?.hasActiveRuntimes() ?? false,
      })
      runtime.officialPublishingPackManager = packManager
      runtime.officialPublishingPackIdleUnsubscribe =
        runtime.articlePublishingService?.onIdle(() => {
          packManager.applyPendingIfIdle()
        }) ?? null
      return bootstrapOfficialPublishingPack({
        manager: packManager,
        userDataPath: app.getPath('userData'),
        env: process.env,
      })
    })
    .catch((error) => {
      console.warn('[ArticlePublishingPack] 外置适配包初始化失败，保持默认回退:', error)
    })
  registerArticlePublishingIpc(
    () => runtime.articlePublishingService,
    () => runtime.workspaceStateService,
    runtime.trustedRendererGuard,
  )
  console.log('[CCLink Studio] 文章发布 IPC 已注册')

  const publicationMetricsService = createPublicationMetricsService(runtime)
  registerPublicationMetricsIpc(() => publicationMetricsService, runtime.trustedRendererGuard)

  runtime.imageResearchService = runtime.webAffairService
    ? new ImageResearchService(runtime.webAffairService, {
        getAgentBridge: () => runtime.agentBridge,
        getBrowserManager: () => runtime.browserManager,
        getBrowserTaskRuntime: () => runtime.browserTaskRuntime,
      })
    : null

  try {
    registerWechatIPC(runtime.trustedRendererGuard, runtime.runtimeComponentManager)
    console.log('[CCLink Studio] 微信格式转换 IPC 已注册')
  } catch (error) {
    console.error('[CCLink Studio] 微信格式转换 IPC 注册失败，其他本地能力继续启动:', error)
  }

  runtime.permissionManager = new PermissionManager(
    runtime.mainWindow,
    new AiReviews(
      join(app.getPath('userData'), 'ai-reviews.json'),
      (input) => {
        if (!runtime.agentBridge) throw Error('审核不可用')
        return runtime.agentBridge.requestInternalText(input)
      },
      () => {
        const win = runtime.mainWindow
        if (win && !win.isDestroyed()) win.webContents.send(agentIpcEvents.reviewsChanged, true)
      },
    ),
    runtime.scheduledTaskService?.reminders?.notifications,
  )
  sessionOpenCoordinator.connectPermissions(runtime.permissionManager)
  runtime.permissionManager.setMode(runtime.settingsService.getAll().permissionMode)

  runtime.mcpClientMgr = new McpClientManager(runtime.credentialService, undefined, {
    activeProject: () => {
      const service = runtime.workspaceStateService
      const root = service?.getActiveLocalWorkspace().workspacePath
      return service && root && !isFixedSpacePath(service.getFixedSpaces(), root) ? root : null
    },
  })
  await runtime.mcpClientMgr.loadFromConfig()

  registerAgentIpc({
    resumptions: sessionOpenCoordinator.wake.resumptions,
    onConversationClosed: (id) => runtime.codexHostDelegation?.closeConversation(id),
    messageImageRoot: join(app.getPath('userData'), 'agent-message-images'),
    readTransientMessageImage: (id, assetId) =>
      scopedSessionId(id)
        ? (runtime.codexHostSessionService?.readMessageImage(id, assetId) ?? null)
        : undefined,
    trustedRendererGuard: runtime.trustedRendererGuard,
    getAgentBridge: () => runtime.agentBridge,
    getAgentRuntimeStateStore: () => runtime.agentRuntimeStateStore,
    getAgentRoleRegistry: () => runtime.agentRoleRegistry,
    getDefaultAgentRoleRef: () => runtime.settingsService!.getAll().defaultAgentRoleRef,
    permissionManager: runtime.permissionManager,
    resolveSessionView: (response) => runtime.sessionOpenCoordinator?.resolveSessionView(response),
    resolveSessionList: (response) => runtime.sessionOpenCoordinator?.resolveSessionList(response),
    resolveOpenSession: (response) => runtime.sessionOpenCoordinator?.resolveOpenSession(response),
    getSettingsService: () => runtime.settingsService,
    getMcpClientMgr: () => runtime.mcpClientMgr,
    getCapabilities: () => getAgentCapabilities(runtime),
    getToolModules: () => getAgentToolModules(runtime),
    resolveAffairReference: async (id, conversationId, workspace) => {
      if (
        workspace.kind !== 'local' ||
        (conversationId.startsWith('owner-') && !conversationId.startsWith('owner-desk-'))
      )
        throw Error('请在交办所属项目的普通会话或负责 Bot 的主聊天中挂载引用')
      const a = await ownerAffairs.read(id).catch(() => {
        throw Error('交办引用已不可用')
      })
      const location = await homes.locate(homeOrPersonal(a.workspaceHome))
      if (
        (location.status !== 'here' && location.status !== 'moved') ||
        location.path !== workspace.path
      )
        throw Error('只能挂载当前会话所属项目的交办')
      if (conversationId.startsWith('owner-desk-') && conversationId !== 'owner-desk-' + a.ownerId)
        throw Error('交办负责人已变化，请重新打开交办页并选择负责 Bot 的主聊天')
      const profile = a.ownerId ? await ownerProfiles.get(a.ownerId) : undefined
      if (
        conversationId.startsWith('owner-desk-') &&
        (!profile || !sameHome(profile.workspaceHome, a.workspaceHome))
      )
        throw Error('这件交办不在负责 Bot 所在项目')
      const work = ownerRuntime.work.snapshot()
      const active = work.busy.includes(id) || !!work.answering[id]
      return {
        title: a.title,
        status: a.paused?.reason ?? affairStatus(a, active)[0],
        ownerId: a.ownerId ?? null,
        ownerName: profile?.name ?? '待指派',
        homeLabel: homeLabel(homeOrPersonal(a.workspaceHome)),
      }
    },
    ownerDeskPath: (id) => ownerProfiles.deskPath(id),
    issueMachineAccess,
    getActiveLocalWorkspace: () => runtime.workspaceStateService!.getActiveLocalWorkspace(),
    resolveLocalWorkspace: (workspacePath) =>
      runtime.workspaceStateService!.resolveLocalWorkspace(workspacePath),
    setToolModuleEnabled: async (moduleId, enabled) => {
      if (!runtime.toolHost?.setModuleEnabled(moduleId, enabled)) {
        return { success: false, error: `未找到工具模块: ${moduleId}` }
      }
      const disabled = new Set(runtime.settingsService!.getAll().disabledAgentToolModules)
      if (enabled) disabled.delete(moduleId)
      else disabled.add(moduleId)
      await runtime.settingsService!.set({ disabledAgentToolModules: Array.from(disabled) })
      return { success: true }
    },
  })

  const mutateAgentCredentials = registerSettingsIpc(
    runtime.settingsService,
    runtime.trustedRendererGuard,
    runtime.permissionManager,
    () => runtime.agentBridge,
    () => runtime.toolHost,
    () => runtime.claudeRuntimeManager,
    async () => {
      const { bootstrapAgentRuntime } = await import('./agent-runtime')
      await bootstrapAgentRuntime(runtime)
    },
    (level) => applyWindowZoomLevel(runtime, level),
    (input) =>
      testClaudeModelConnection({
        ...input,
        createUsageObserver: runtime.usageLedgerService?.startModelRun,
      }),
    async (track) => {
      await runtime.updateService?.setTrack(track)
    },
    (settings) => applyNetworkRouting(settings),
    () => runtime.browserDownloadStore,
    runtime.personalizationService?.handleSettingsReset.bind(runtime.personalizationService),
    {
      getMainWindow: () => runtime.mainWindow,
      applyThemeSource: (theme) => {
        nativeTheme.themeSource = theme
      },
      getWorkspaceSync: () => runtime.settingsWorkspaceSync,
      registerExternalApplier: (applier) => {
        runtime.settingsExternalApplier = applier
      },
    },
  )
  registerNetworkProxyIpc(runtime.trustedRendererGuard, () => runtime.settingsService!.getAll())
  console.log('[CCLink Studio] 设置 IPC 已注册')
  runtime.cloudService ??= new CloudService(
    join(app.getPath('userData'), 'cloud-services.json'),
    runtime.credentialService,
  )
  registerCloudServicesIpc(
    runtime.trustedRendererGuard,
    runtime.cloudService,
    (root) =>
      !!runtime.workspaceStateService &&
      !isFixedSpacePath(runtime.workspaceStateService.getFixedSpaces(), root),
  )
  registerCredentialsIpc(
    runtime.credentialService,
    runtime.trustedRendererGuard,
    mutateAgentCredentials,
  )
  console.log('[CCLink Studio] 本地凭证 IPC 已注册')

  const architecture = process.arch === 'arm64' ? 'arm64' : null
  const provider =
    process.platform === 'darwin' && architecture
      ? new GitHubReleaseProvider()
      : new NoopUpdateProvider()
  const currentAppBundlePath = resolve(app.getPath('exe'), '..', '..', '..')
  const dmgInspector =
    app.isPackaged && process.platform === 'darwin' && architecture
      ? new MacDmgVerifier({
          currentAppBundlePath,
        })
      : undefined
  const installerCandidate = dmgInspector
    ? new MacUpdateInstaller({
        currentAppBundlePath,
        currentVersion: app.getVersion(),
        cacheRoot: join(app.getPath('userData'), 'updates'),
        helperPath: join(process.resourcesPath, 'update-helper', 'cclink-update-helper'),
        verifier: dmgInspector,
      })
    : undefined
  const installationTrust = (await installerCandidate?.installationTrust()) ?? 'unknown'
  const installer = installationTrust === 'official' ? installerCandidate : undefined
  runtime.updateService = new UpdateService({
    currentVersion:
      !app.isPackaged && process.env['CCLINK_STUDIO_UPDATE_CURRENT_VERSION']
        ? process.env['CCLINK_STUDIO_UPDATE_CURRENT_VERSION']
        : app.getVersion(),
    architecture: architecture ?? 'arm64',
    systemVersion:
      process.platform === 'darwin'
        ? (
            process as NodeJS.Process & {
              getSystemVersion(): string
            }
          ).getSystemVersion()
        : '0.0.0',
    cacheRoot: join(app.getPath('userData'), 'updates'),
    provider,
    initialTrack: runtime.settingsService.getAll().updateTrack,
    automaticChecks: app.isPackaged,
    installationTrust,
    ...installationLocation(currentAppBundlePath),
    dmgInspector,
    openPath: dmgInspector ? (path) => shell.openPath(path) : undefined,
    installer,
    installLifecycle: dmgInspector ? createUpdateInstallLifecycle(runtime) : undefined,
    confirmOpenWithUnsavedWork: dmgInspector
      ? async (failureCode) => {
          const messageBoxOptions: Electron.MessageBoxOptions = {
            type: 'warning',
            title: '工作现场尚未安全保存',
            message:
              failureCode === 'agent_conversations_too_large'
                ? '有 Agent 会话没存上，是否仍要打开安装包？'
                : '草稿或工作现场尚未保存成功，是否仍要打开安装包？',
            detail:
              failureCode === 'agent_conversations_too_large'
                ? '建议先在会话面板点“重试保存”。现在覆盖安装或退出当前版本会丢失这些会话的最新内容。'
                : '建议先保存文档或在会话面板点“重试保存”。现在覆盖安装或退出当前版本会丢失未存上的最新内容。',
            buttons: ['先不打开', '仍要打开'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          }
          const { response } =
            runtime.mainWindow && !runtime.mainWindow.isDestroyed()
              ? await dialog.showMessageBox(runtime.mainWindow, messageBoxOptions)
              : await dialog.showMessageBox(messageBoxOptions)
          return response === 1
        }
      : undefined,
    pendingInstallStartup: process.argv.some((value) =>
      /^--cclink-update=[0-9a-f-]{36}$/.test(value),
    ),
  })
  await runtime.updateService.start()
  const unsubscribeUpdaterIpc = registerUpdaterIpc(
    runtime.updateService,
    runtime.mainWindow,
    runtime.trustedRendererGuard,
  )
  const inputGuard = (event: Event): void => {
    if (runtime.updateService && isUpdateFinalizing(runtime.updateService.getSnapshot().phase))
      event.preventDefault()
  }
  const updateWebContents = runtime.mainWindow.webContents
  updateWebContents.on('before-input-event', inputGuard)
  runtime.updateSnapshotUnsubscribe = () => {
    unsubscribeUpdaterIpc()
    if (!updateWebContents.isDestroyed())
      updateWebContents.removeListener('before-input-event', inputGuard)
  }
  console.log(`[CCLink Studio] 更新服务已初始化 (provider=${provider.id})`)

  await bootstrapOptionalMainServices(runtime)

  runtime.settingsDomainSyncCleanup?.()
  runtime.settingsDomainSyncCleanup = null
  if (runtime.settingsWorkspaceSync) {
    const sync = runtime.settingsWorkspaceSync
    const domainCleanups: Array<() => void> = []
    if (runtime.settingsService) {
      domainCleanups.push(
        attachModelsAndProvidersSyncAdapter(sync, {
          settingsService: runtime.settingsService,
          modelConnections: runtime.credentialService?.connections ?? null,
          openCode: runtime.runtimeComponentManager?.openCode ?? null,
          applyLegacyClaudeUpdate: async (partial) => {
            if (runtime.settingsExternalApplier) {
              return runtime.settingsExternalApplier(partial)
            }
            try {
              await runtime.settingsService!.applyValidatedFileSync(partial)
              return { ok: true }
            } catch (error) {
              return {
                ok: false,
                code: 'APPLY_FAILED',
                message: error instanceof Error ? error.message : String(error),
              }
            }
          },
        }),
      )
    }
    if (runtime.webSearchService) {
      domainCleanups.push(attachWebSearchSyncAdapter(sync, runtime.webSearchService))
    }
    if (runtime.mcpClientMgr) {
      domainCleanups.push(attachMcpServersSyncAdapter(sync, runtime.mcpClientMgr))
    }
    domainCleanups.push(attachBotDefaultsSyncAdapter(sync, ownerPreferences))
    if (runtime.agentRoleRegistry) {
      domainCleanups.push(attachRolesSyncAdapter(sync, runtime.agentRoleRegistry))
    }
    if (runtime.hostService) {
      domainCleanups.push(
        attachRemoteAndHostsSyncAdapter(sync, {
          hostService: runtime.hostService,
          codexHostConnections: runtime.codexHostConnections,
        }),
      )
    }
    domainCleanups.push(
      attachDataAndCloudSyncAdapter(sync, {
        dataSourceService: runtime.dataSourceService,
        cloudService: runtime.cloudService ?? null,
      }),
    )
    runtime.settingsDomainSyncCleanup = () => {
      for (const cleanup of domainCleanups) cleanup()
    }
  }
}

export async function shutdownMainProcessServices(
  runtime: CclinkStudioRuntimeState,
): Promise<void> {
  runtime.settingsDomainSyncCleanup?.()
  runtime.settingsDomainSyncCleanup = null
  if (runtime.ownerArchiveTimer) clearInterval(runtime.ownerArchiveTimer)
  runtime.ownerArchiveTimer = null
  await runShutdownStep('OwnerRuntime', () => runtime.ownerRuntime?.dispose())
  runtime.ownerRuntime = null
  runtime.ownerAffairTools = null
  runtime.ownerMemoryTools = null
  runtime.ownerIdentity = null
  await runShutdownStep('WorkTask', () => runtime.workTaskCleanup?.())
  runtime.workTaskCleanup = null
  runtime.botSupervisor = null
  runtime.workTaskAgentBinding = null
  runtime.publishingTaskFollower = null
  await runShutdownStep('CodexDiagnostics', () => runtime.diagnosticsIpcCleanup?.())
  runtime.diagnosticsIpcCleanup = null
  await runShutdownStep('RendererWorkspaceStateFlush', async () => {
    const outcome = await runtime.rendererWorkspaceStateFlush?.requestFlush()
    if (outcome) console.log(`[WorkspaceStateService] renderer 退出快照: ${outcome}`)
  })
  // Drafts and autosaves are on disk now; one bounded try to upload My Space (not for updates).
  await runShutdownStep('PersonalSpaceExitSync', async () => {
    if (runtime.skipPersonalSpaceExitSync) return
    const result = await runtime.gitWorkspaceService?.syncPersonalSpaceOnExit({
      dirty: runtime.rendererWorkspaceStateFlush?.personalSpaceDirty === true,
    })
    if (result) console.log(`[GitWorkspaceService] 退出前同步我的空间: ${result.outcome}`)
  })
  runtime.rendererWorkspaceStateFlush?.dispose()
  runtime.rendererWorkspaceStateFlush = null
  runtime.updateSnapshotUnsubscribe?.()
  runtime.updateSnapshotUnsubscribe = null
  await runShutdownStep('UpdateService', () => runtime.updateService?.stop())
  runtime.cclinkIpcUnsubscribe?.()
  runtime.cclinkIpcUnsubscribe = null
  // Terminate owned PTYs while their host connections are still available.
  await runShutdownStep('TerminalExecutionAdapter', async () => {
    const sessions = runtime.terminalSessionRegistry?.list() ?? []
    await Promise.allSettled(
      sessions.map((session) => runtime.terminalExecutionAdapter?.terminate(session.sessionId)),
    )
    runtime.terminalExecutionAdapter?.dispose()
  })
  await runShutdownStep('CclinkRemoteService', () => runtime.cclinkRemoteService?.destroy())
  // Closes the CodexHost change streams only; remote turns keep running (ADR 0045 §7).
  await runShutdownStep('StudioPairing', () => runtime.studioPairing?.dispose())
  await runShutdownStep('CodexHostSessionService', () => runtime.codexHostSessionService?.dispose())
  await runShutdownStep('PermissionManager', () => runtime.permissionManager?.destroy())
  await runShutdownStep('TerminalConfirmationService', () =>
    runtime.terminalConfirmationService?.destroy(),
  )
  await runShutdownStep('TerminalExecutionEventSubscription', () => {
    runtime.terminalExecutionEventUnsubscribe?.()
    runtime.terminalExecutionEventUnsubscribe = null
  })
  await runShutdownStep('TerminalSessionRegistry', () => runtime.terminalSessionRegistry?.clear())
  await runShutdownStep('ArticlePublishingService', () => {
    runtime.officialPublishingPackIdleUnsubscribe?.()
    runtime.officialPublishingPackIdleUnsubscribe = null
    runtime.officialPublishingPackManager = null
    runtime.publishingAdapter = null
    runtime.articlePublishingService?.dispose()
  })
  await runShutdownStep('ImageResearchService', () => runtime.imageResearchService?.dispose())
  await runShutdownStep('WebAffairService', () => runtime.webAffairService?.flush())
  await runShutdownStep('WebResourceService', () => runtime.webResourceService?.flush())

  runtime.localIdentityService = null
  runtime.cclinkAuthService = null
  runtime.cclinkRemoteService = null
  runtime.officialIntegration = null
  await runShutdownStep('PersonalApp', () => runtime.personalApp?.dispose())
  runtime.personalApp = null
  runtime.fileService = null
  runtime.gitWorkspaceService = null
  runtime.gitBackupService = null
  runtime.projectOpsService = null
  runtime.webResourceService = null
  runtime.webAffairService = null
  runtime.webServiceStartupFailures = {}
  runtime.articlePublishingService = null
  runtime.imageResearchService = null
  runtime.permissionManager = null
  runtime.mcpClientMgr = null
  runtime.cadConversionService = null
  runtime.cadModificationService?.destroy()
  runtime.cadModificationService = null
  runtime.hardwareService = null
  runtime.dataSourceService = null
  runtime.companyAccountsService = null
  runtime.webSearchService = null
  // Aborts in-flight probes (HTTP requests and local CLI child processes).
  void runtime.computeSlotService?.dispose()
  runtime.computeSlotService = null
  runtime.techDailyService?.close()
  runtime.techDailyService = null
  runtime.dietService = null
  runtime.foodPurchaseService = null
  runtime.diaryDietExtractor = null
  runtime.meshyService = null
  runtime.imageGenerationService = null
  runtime.markdownIllustrationService = null
  runtime.terminalAuditStore = null
  runtime.terminalSessionStore = null
  runtime.terminalConfirmationService = null
  runtime.terminalSessionRegistry = null
  runtime.terminalExecutionAdapter = null
  runtime.terminalExecutionEventUnsubscribe = null
  runtime.terminalCommandOrchestrator = null
  runtime.updateService = null
}
