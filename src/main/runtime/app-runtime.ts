import type { CustomCapabilityService } from '../custom-capability/custom-capability-service'
import type { CapabilityViewManager } from '../custom-capability/capability-view-manager'
import type { CloudService } from '../cloud-services/service'
import type { KicadSymbolLibraries } from '../eda/kicad-symbol-library'
import type { KicadDocumentService } from '../eda/kicad-document-service'
import type { LocalClaudeQuotaStore } from '../compute-slots/local-claude-quota-store'
import type { CompanyWorkspaceService } from '../company-workspace/company-workspace-service'
import type { WindowRecorder } from '../recording/window-recorder'
import type { BrowserWindow } from 'electron'
import type { BrowserManager } from '../browser/browser-manager'
import type { BrowserTaskRuntime } from '../browser/browser-task-runtime'
import type { BrowserDownloadStore } from '../browser/browser-download-store'
import type { BrowserAuthProcessService } from '../browser/browser-auth-process-service'
import type { BrowserInstanceStore } from '../persistence/browser-instance-store'
import type { PlaywrightBridge } from '../playwright/playwright-bridge'
import type { AgentBridge } from '../agent/agent-bridge'
import type { SessionOpenCoordinator } from '../agent/session-open-coordinator'
import type { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import type { ClaudeRuntimeManager } from '../agent/claude-runtime-manager'
import type { McpToolHost } from '../mcp/tool-host'
import type { PermissionManager } from '../mcp/permission'
import type { McpClientManager } from '../mcp/client-manager'
import type { LocalIdentityService } from '../identity/local-identity-service'
import type { EditorToolModule } from '../mcp/modules/editor'
import type { AdbBridge } from '../android/adb-bridge'
import type { AgentDeviceManager } from '../android/agent-device-manager'
import type { ActiveDeviceManager } from '../android/active-device-manager'
import type { PhysicalDeviceManager } from '../android/physical-device-manager'
import type { KnownAndroidStore } from '../android/known-android-store'
import type { ScrcpyBridge } from '../android/scrcpy-bridge'
import type { SettingsService } from '../settings/settings-service'
import type {
  ExternalSettingsApplyOutcome,
  SettingsWorkspaceSyncService,
} from '../settings/settings-workspace-sync'
import type { CredentialService } from '../credentials/credential-service'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import type { MeshyService } from '../meshy/meshy-service'
import type { ImageGenerationService } from '../image-generation/image-generation-service'
import type { MarkdownIllustrationService } from '../image-generation/markdown-illustration-service'
import type { UsageLedgerService } from '../usage/usage-ledger-service'
import type { ProjectOpsService } from '../project-ops/project-ops-service'
import type { WebResourceService } from '../web-resources/web-resource-service'
import type { AgentWebResourceLaunchCoordinator } from '../web-resources/agent-web-resource-launch-coordinator'
import type { WebAffairService } from '../web-affairs/web-affair-service'
import type { ArticlePublishingService } from '../article-publishing/article-publishing-service'
import type { PublishingAdapter } from '../article-publishing/publishing-adapter'
import type { OfficialPublishingPackManager } from '../article-publishing/pack/pack-manager'
import type { ImageResearchService } from '../image-research/image-research-service'
import type { HardwareService } from '../hardware/hardware-service'
import type { CadConversionService } from '../cad/cad-conversion-service'
import type { CadModificationService } from '../cad/cad-modification-service'
import type { DataSourceService } from '../data-source/data-source-service'
import type { CompanyAccountsService } from '../company-accounts/company-accounts-service'
import type { WebSearchService } from '../web-search/web-search-service'
import type { ComputeSlotService } from '../compute-slots/compute-slot-service'
import type { ProjectRollupService } from '../project-rollup/project-rollup-service'
import type { TechDailyService } from '../techdaily/techdaily-service'
import type { DietService } from '../diet/diet-service'
import type { DiaryDietExtractor } from '../diet/diary-diet-extractor'
import type { FoodPurchaseService } from '../diet/food-purchase-service'
import type { TerminalAuditStore } from '../terminal/terminal-audit-store'
import type { TerminalConfirmationService } from '../terminal/terminal-confirmation-service'
import type { TerminalSessionRegistry } from '../terminal/terminal-session-registry'
import type { TerminalSessionStore } from '../terminal/terminal-session-store'
import type { TerminalCommandOrchestrator } from '../terminal/terminal-command-orchestrator'
import type { CompositeTerminalExecutionAdapter } from '../terminal/terminal-composite-execution-adapter'
import type { OfficialIntegration } from '../official/official-integration'
import type { GitBackupService } from '../git-backup/git-backup-service'
import type { GitWorkspaceService } from '../git/git-workspace-service'
import type { FileService } from '../fs/file-service'
import type { TrustedRendererRegistry } from '../ipc/trusted-renderer-guard'
import type { UpdateService } from '../update/update-service'
import type { ScheduledTaskService } from '../scheduled-task/scheduled-task-service'
import { RuntimeCapabilityRegistry } from './capability-registry'
import type { WebServiceName, WebServiceStartupFailure } from '../../shared/web-service-startup'
import type { ServiceRegistry } from './service-registry'
import type { RendererWorkspaceStateFlushCoordinator } from '../workspace/renderer-workspace-state-flush'
import type { RuntimeComponentManager } from '../runtime-components/runtime-component-manager'
import type { CclinkAuthService } from '../cclink-remote/auth-service'
import type { CodexHostConnectionStore } from '../codexhost/codexhost-connection-store'
import type { CodexHostRemoteProvider } from '../codexhost/codexhost-remote-provider'
import type { StudioPairing } from '../studio-pairing/pairing'
import type { CodexHostSessionService } from '../codexhost/codexhost-session-service'
import type { CclinkRemoteService } from '../cclink-remote/cclink-remote-service'
import type { BuiltinAgentSkillRegistry } from '../agent/agent-skill-registry'
import type { MediaProjectService } from '../media-production/media-project-service'
import type { MediaAssetService } from '../media-production/media-asset-service'
import type { VideoGenerationService } from '../media-production/video-generation-service'
import type { MediaRenderService } from '../media-production/media-render-service'
import type { PersonalAppRuntime } from '../personal-app/personal-app-runtime'
import type { PersonalizationService } from '../personalization/personalization-service'
import type { CclinkAgentHostService } from '../agent-host/cclink-agent-host-service'
import type { WorkbenchTabModel } from '../workbench/workbench-tab-model'
import type { WorkbenchWindowService } from '../workbench/workbench-window-service'
import type { BrowserBookmarkModel } from '../workbench/browser-bookmark-model'
import type { BrowserRecoveryHostRegistry } from '../workbench/browser-recovery-host-registry'
import type { DiaryChangeTracker } from '../workspace/diary-change-tracker'
import type { DetachableBrowserWindowController } from '../workbench/detachable-browser-window-controller'
import { CaptureTicket } from '../local-capture/capture-ticket'

export interface CclinkStudioRuntimeState {
  captureTicket: CaptureTicket
  isDev: boolean
  capabilities: RuntimeCapabilityRegistry
  serviceRegistry: ServiceRegistry | null
  mainWindow: BrowserWindow | null
  enterFullscreenAfterUpdate: (() => void) | null
  browserManager: BrowserManager | null
  browserTaskRuntime: BrowserTaskRuntime | null
  browserDownloadStore: BrowserDownloadStore | null
  browserAuthProcessService: BrowserAuthProcessService | null
  browserInstanceStore: BrowserInstanceStore | null
  playwrightBridge: PlaywrightBridge | null
  agentBridge: AgentBridge | null
  agentRuntimeStateStore: AgentRuntimeStateStore | null
  agentSkillRegistry: BuiltinAgentSkillRegistry | null
  claudeRuntimeManager: ClaudeRuntimeManager | null
  runtimeComponentManager: RuntimeComponentManager | null
  toolHost: McpToolHost | null
  permissionManager: PermissionManager | null
  mcpClientMgr: McpClientManager | null
  localIdentityService: LocalIdentityService | null
  bambu?: import('../cad/product-design/open-bambu').BambuOpenService
  projectFiles?: import('../fs/project-files').ProjectFiles
  fileService: FileService | null
  editorModule: EditorToolModule | null
  productRuns?: import('../fs/product-runs').ProductRuns
  sessionOpenCoordinator: SessionOpenCoordinator | null
  adbBridge: AdbBridge | null
  activeDeviceManager: ActiveDeviceManager | null
  physicalDeviceManager: PhysicalDeviceManager | null
  knownAndroidStore: KnownAndroidStore | null
  agentDeviceManager: AgentDeviceManager | null
  scrcpyBridge: ScrcpyBridge | null
  settingsService: SettingsService | null
  settingsWorkspaceSync: SettingsWorkspaceSyncService | null
  settingsDomainSyncCleanup: (() => void) | null
  settingsExternalApplier:
    | ((
        partial: Partial<import('../settings/types').AppSettings>,
      ) => Promise<ExternalSettingsApplyOutcome>)
    | null
  customCapabilities: {
    binding?: import('../custom-capability/capability-agent-binding').CapabilityAgentBinding
    service: CustomCapabilityService
    views: CapabilityViewManager
    off: () => void
  } | null
  personalApp: PersonalAppRuntime | null
  personalizationService: PersonalizationService | null
  cclinkAgentHostService: CclinkAgentHostService | null
  projectFrontends?: import('../project-frontends/project-frontends-service').ProjectFrontendsService
  cloudCleanup?: () => void
  modalCompute?: import('../modal-compute/service').ModalComputeService
  kaggleCompute?: import('../kaggle-compute/service').KaggleComputeService
  cloudStorage?: import('../cloud-storage/service').CloudStorageService
  colab?: import('../colab-compute/service').ColabComputeService
  localBackends?: import('../local-backends/service').LocalBackendService
  cloudService?: CloudService
  credentialService: CredentialService | null
  workspaceStateService: WorkspaceStateService | null
  workbenchTabModel: WorkbenchTabModel | null
  workbenchWindowService: WorkbenchWindowService | null
  browserRecoveryHosts: BrowserRecoveryHostRegistry | null
  detachableBrowserWindows: DetachableBrowserWindowController | null
  browserBookmarkModel: BrowserBookmarkModel | null
  meshyService: MeshyService | null
  imageGenerationService: ImageGenerationService | null
  markdownIllustrationService: MarkdownIllustrationService | null
  localClaudeQuota: LocalClaudeQuotaStore | null
  usageLedgerService: UsageLedgerService | null
  projectOpsService: ProjectOpsService | null
  webResourceService: WebResourceService | null
  webServiceStartupFailures: Partial<Record<WebServiceName, WebServiceStartupFailure>>
  agentWebResourceLaunchCoordinator: AgentWebResourceLaunchCoordinator | null
  webAffairService: WebAffairService | null
  publishingAdapter: PublishingAdapter | null
  officialPublishingPackManager: OfficialPublishingPackManager | null
  officialPublishingPackIdleUnsubscribe: (() => void) | null
  articlePublishingService: ArticlePublishingService | null
  imageResearchService: ImageResearchService | null
  hardwareService: HardwareService | null
  /** Open KiCad schematics (ADR 0054); shared by the workbench view and Agent tools. */
  kicadDocuments: KicadDocumentService | null
  /** KiCad symbol libraries (project + bundled), read-only. */
  symbolLibraries: KicadSymbolLibraries | null
  cadConversionService: CadConversionService | null
  cadModificationService: CadModificationService | null
  dataSourceService: DataSourceService | null
  companyWorkspaceService: CompanyWorkspaceService | null
  companyAccountsService: CompanyAccountsService | null
  webSearchService: WebSearchService | null
  computeSlotService: ComputeSlotService | null
  dailyReportService: import('../daily-report/service').ProjectDailyReportService | null
  projectRollupService: ProjectRollupService | null
  techDailyService: TechDailyService | null
  dietService: DietService | null
  foodPurchaseService: FoodPurchaseService | null
  diaryDietExtractor: DiaryDietExtractor | null
  codexHostDelegation?: import('../codexhost/codexhost-delegation-service').CodexHostDelegationService
  hostService: import('../hosts/host-service').HostService | null
  terminalAuditStore: TerminalAuditStore | null
  terminalConfirmationService: TerminalConfirmationService | null
  terminalSessionRegistry: TerminalSessionRegistry | null
  terminalSessionStore: TerminalSessionStore | null
  terminalCommandOrchestrator: TerminalCommandOrchestrator | null
  terminalExecutionAdapter: CompositeTerminalExecutionAdapter | null
  terminalExecutionEventUnsubscribe: (() => void) | null
  officialIntegration: OfficialIntegration | null
  gitWorkspaceService: GitWorkspaceService | null
  /** Set when quitting to install an update: skip My Space's upload attempt. */
  skipPersonalSpaceExitSync?: boolean
  gitBackupService: GitBackupService | null
  updateService: UpdateService | null
  updateSnapshotUnsubscribe: (() => void) | null
  scheduledTaskService: ScheduledTaskService | null
  diaryChangeTracker: DiaryChangeTracker | null
  projectAffairBinding:
    | import('../project-affair/project-affair-binding').ProjectAffairBinding
    | null
  botSupervisor: import('../bot-supervisor/bot-supervisor-runtime').BotSupervisorRuntime | null
  taskIpcCleanup: (() => Promise<void>) | null
  videoVoiceFactory?: import('../media-production/video-voiceover').VideoVoiceFactory
  mediaProjectService: MediaProjectService | null
  mediaAssetService: MediaAssetService | null
  videoGenerationService: VideoGenerationService | null
  windowRecorder: WindowRecorder | null
  mediaRenderService: MediaRenderService | null
  mediaProjectIpcUnsubscribe: (() => void) | null
  diagnosticsIpcCleanup: (() => Promise<void>) | null
  trustedRendererGuard: TrustedRendererRegistry | null
  rendererWorkspaceStateFlush: RendererWorkspaceStateFlushCoordinator | null
  cclinkAuthService: CclinkAuthService | null
  cclinkRemoteService: CclinkRemoteService | null
  /** ADR 0045: read-only CodexHost remote workspaces. */
  codexHostConnections: CodexHostConnectionStore | null
  codexHostRemoteProvider: CodexHostRemoteProvider | null
  /** ADR 0045: conversations Studio created in CodexHost remote workspaces. */
  studioPairing: StudioPairing | null
  codexHostSessionService: CodexHostSessionService | null
  cclinkIpcUnsubscribe: (() => void) | null
}

export function createRuntimeState(isDev: boolean): CclinkStudioRuntimeState {
  return {
    isDev,
    capabilities: new RuntimeCapabilityRegistry(),
    serviceRegistry: null,
    captureTicket: new CaptureTicket(),
    mainWindow: null,
    enterFullscreenAfterUpdate: null,
    browserManager: null,
    browserTaskRuntime: null,
    browserDownloadStore: null,
    browserAuthProcessService: null,
    browserInstanceStore: null,
    playwrightBridge: null,
    agentBridge: null,
    agentRuntimeStateStore: null,
    agentSkillRegistry: null,
    claudeRuntimeManager: null,
    runtimeComponentManager: null,
    toolHost: null,
    permissionManager: null,
    mcpClientMgr: null,
    localIdentityService: null,
    fileService: null,
    editorModule: null,
    sessionOpenCoordinator: null,
    adbBridge: null,
    activeDeviceManager: null,
    physicalDeviceManager: null,
    knownAndroidStore: null,
    agentDeviceManager: null,
    scrcpyBridge: null,
    settingsService: null,
    settingsWorkspaceSync: null,
    settingsDomainSyncCleanup: null,
    settingsExternalApplier: null,
    customCapabilities: null,
    personalApp: null,
    personalizationService: null,
    cclinkAgentHostService: null,
    credentialService: null,
    workspaceStateService: null,
    workbenchTabModel: null,
    workbenchWindowService: null,
    browserRecoveryHosts: null,
    detachableBrowserWindows: null,
    browserBookmarkModel: null,
    meshyService: null,
    imageGenerationService: null,
    markdownIllustrationService: null,
    localClaudeQuota: null,
    usageLedgerService: null,
    projectOpsService: null,
    webResourceService: null,
    webServiceStartupFailures: {},
    agentWebResourceLaunchCoordinator: null,
    webAffairService: null,
    publishingAdapter: null,
    officialPublishingPackManager: null,
    officialPublishingPackIdleUnsubscribe: null,
    articlePublishingService: null,
    imageResearchService: null,
    hardwareService: null,
    kicadDocuments: null,
    symbolLibraries: null,
    cadConversionService: null,
    cadModificationService: null,
    dataSourceService: null,
    companyWorkspaceService: null,
    companyAccountsService: null,
    webSearchService: null,
    computeSlotService: null,
    dailyReportService: null,
    projectRollupService: null,
    techDailyService: null,
    dietService: null,
    foodPurchaseService: null,
    diaryDietExtractor: null,
    hostService: null,
    terminalAuditStore: null,
    terminalConfirmationService: null,
    terminalSessionRegistry: null,
    terminalSessionStore: null,
    terminalCommandOrchestrator: null,
    terminalExecutionAdapter: null,
    terminalExecutionEventUnsubscribe: null,
    officialIntegration: null,
    gitWorkspaceService: null,
    gitBackupService: null,
    updateService: null,
    updateSnapshotUnsubscribe: null,
    scheduledTaskService: null,
    diaryChangeTracker: null,
    projectAffairBinding: null,
    botSupervisor: null,
    taskIpcCleanup: null,
    mediaProjectService: null,
    mediaAssetService: null,
    videoGenerationService: null,
    windowRecorder: null,
    mediaRenderService: null,
    mediaProjectIpcUnsubscribe: null,
    diagnosticsIpcCleanup: null,
    trustedRendererGuard: null,
    rendererWorkspaceStateFlush: null,
    cclinkAuthService: null,
    cclinkRemoteService: null,
    codexHostConnections: null,
    codexHostRemoteProvider: null,
    studioPairing: null,
    codexHostSessionService: null,
    cclinkIpcUnsubscribe: null,
  }
}
