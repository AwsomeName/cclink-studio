import type { CloudServicesApi } from '../shared/ipc/cloud-services'
import type { CompanyWorkspaceApiContract } from '../shared/company-workspace/company-workspace-contract'
import type { AgentApiContract } from '../shared/ipc/agent'
import type { AndroidApiContract } from '../shared/ipc/android'
import type { BrowserApiContract, BrowserWorkbenchBounds } from '../shared/ipc/browser'
import type { CadApiContract } from '../shared/ipc/cad'
import type { DataSourceApiContract } from '../shared/ipc/data-source'
import type { CompanyAccountsApiContract } from '../shared/ipc/company-accounts'
import type { WebSearchApiContract } from '../shared/ipc/web-search'
import type { ComputeSlotsApiContract } from '../shared/ipc/compute-slots'
import type { PublicationMetricsApiContract } from '../shared/ipc/publication-metrics'
import type { CodexHostWorkspaceApiContract } from '../shared/ipc/codexhost-workspace'
import type { ProjectRollupApiContract } from '../shared/ipc/project-rollup'
import type { TechDailyApiContract } from '../shared/ipc/techdaily'
import type { DietApiContract } from '../shared/ipc/diet'
import type { ProjectAffairApiContract } from '../shared/ipc/project-affair'
import type { HistoryApiContract } from '../shared/ipc/history'
import type { DiagnosticsApiContract } from '../shared/ipc/diagnostics'
import type { CredentialsApiContract } from '../shared/ipc/credentials'
import type { DialogApiContract } from '../shared/ipc/dialog'
import type { EditorApiContract } from '../shared/ipc/editor'
import type { AltiumApiContract } from '../shared/ipc/altium'
import type { EdaApiContract } from '../shared/ipc/eda'
import type { FsApiContract } from '../shared/ipc/fs'
import type { GitBackupApiContract } from '../shared/ipc/git-backup'
import type { GitApiContract } from '../shared/git'
import type { HardwareApiContract } from '../shared/ipc/hardware'
import type { IdentityApiContract } from '../shared/ipc/identity'
import type { OfficialApiContract } from '../shared/ipc/official'
import type { ProjectOpsApiContract } from '../shared/ipc/project-ops'
import type { SettingsApiContract } from '../shared/ipc/settings'
import type { PersonalAppApi } from '../shared/ipc/personal-app'
import type { PersonalizationApiContract } from '../shared/ipc/personalization'
import type { CclinkAgentHostApiContract } from '../shared/ipc/cclink-agent-host'
import type { TerminalApiContract } from '../shared/ipc/terminal'
import type { UpdateApiContract } from '../shared/ipc/update'
import type { WechatApiContract } from '../shared/ipc/wechat'
import type { WindowApiContract } from '../shared/ipc/window'
import type { WorkspaceStateApiContract } from '../shared/ipc/workspace-state'
import type { ScheduledTasksApiContract } from '../shared/scheduled-task/scheduled-task-types'
import type { WebResourcesApiContract } from '../shared/web-resources/web-resource'
import type { WebAffairsApiContract } from '../shared/web-affairs/web-affair'
import type { ArticlePublishingApiContract } from '../shared/article-publishing/article-publishing-types'
import type { RuntimeComponentsApiContract } from '../shared/ipc/runtime-components'
import type { AuthApiContract } from '../shared/ipc/auth'
import type { CclinkApiContract } from '../shared/ipc/cclink'
import type { RemoteApiContract } from '../shared/ipc/remote'
import type { MediaProjectsApiContract } from '../shared/media-production/media-project-types'
import type { MediaVideoApiContract } from '../shared/media-production/video-generation-types'
import type { MediaRenderApiContract } from '../shared/media-production/media-render-types'
import type { WorkbenchTabStateApiContract } from '../shared/ipc/workbench-tab-model'
import type {
  WorkbenchMainWindowApiContract,
  WorkbenchWindowApiContract,
} from '../shared/ipc/workbench-window'

export interface CCLinkStudioAPI {
  localCapture: import('../shared/ipc/local-capture').LocalCaptureApi
  remoteDesktop: import('../shared/ipc/remote-desktop').DesktopApi
  modalCompute?: import('../shared/ipc/modal-compute').ModalApi
  kaggleCompute?: import('../shared/ipc/kaggle-compute').KaggleApi
  cloudStorage: import('../shared/ipc/cloud-storage').CloudStorageApi
  colab?: import('../shared/ipc/colab-compute').ColabApi
  hosts: import('../shared/ipc/hosts').HostsApi
  voiceBar: import('../shared/voice-bar').VoiceBarHostApi
  localTts: import('../shared/local-tts').LocalTtsApi
  voiceInput: import('../shared/voice-input').VoiceInputApi
  reportWorkbenchBounds: (bounds: BrowserWorkbenchBounds) => void

  window: WindowApiContract

  auth: AuthApiContract

  cclink: CclinkApiContract

  remote: RemoteApiContract

  browser: BrowserApiContract

  cad: CadApiContract

  dataSource: DataSourceApiContract

  companyAccounts: CompanyAccountsApiContract
  webSearch: WebSearchApiContract
  computeSlots: ComputeSlotsApiContract
  publicationMetrics: PublicationMetricsApiContract
  onStudioPairingDevicesChanged: (callback: () => void) => () => void
  studioPairing: (
    input: import('../shared/ipc/studio-pairing').PairAction,
  ) => Promise<import('../shared/ipc/studio-pairing').PairResult>
  codexHostWorkspace: CodexHostWorkspaceApiContract
  dailyReport: import('../shared/ipc/daily-report').DailyReportApi
  projectRollup: ProjectRollupApiContract
  techDaily: TechDailyApiContract
  diet: DietApiContract
  botSupervisor: import('../shared/ipc/bot-supervisor').BotSupervisorApiContract
  projectAffair: ProjectAffairApiContract
  historyFiles: HistoryApiContract
  projectChange: import('../shared/ipc/project-change').ProjectChangeApi
  customCapability: import('../shared/ipc/custom-capability').CustomCapabilityApiContract
  companyWorkspace: CompanyWorkspaceApiContract

  diagnostics: DiagnosticsApiContract

  projectFrontends: import('../shared/ipc/project-frontends').ProjectFrontendsApi
  localBackends: import('../shared/ipc/local-backends').LocalBackendsApi
  cloudServices: CloudServicesApi
  credentials: CredentialsApiContract

  identity: IdentityApiContract

  official: OfficialApiContract

  agent: AgentApiContract

  android: AndroidApiContract

  altium: AltiumApiContract
  eda: EdaApiContract

  fs: FsApiContract

  git: GitApiContract

  gitBackup: GitBackupApiContract

  projectOps: ProjectOpsApiContract

  webResources: WebResourcesApiContract

  webAffairs: WebAffairsApiContract

  articlePublishing: ArticlePublishingApiContract

  hardware: HardwareApiContract

  dialog: DialogApiContract

  editor: EditorApiContract

  terminal: TerminalApiContract

  settings: SettingsApiContract
  personalApp: PersonalAppApi
  personalization: PersonalizationApiContract

  cclinkAgentHost: CclinkAgentHostApiContract

  runtimeComponents: RuntimeComponentsApiContract

  workspaceState: WorkspaceStateApiContract

  workbenchTabs: WorkbenchTabStateApiContract

  workbenchWindow: WorkbenchMainWindowApiContract

  promotionTopics: import('../shared/promotion-topics').PromotionTopicsApi
  scheduledTasks: ScheduledTasksApiContract
  codexRecovery: CodexRecoveryApiContract
  modelUsage: ModelUsageApiContract

  mediaProjects: MediaProjectsApiContract

  mediaVideo: MediaVideoApiContract

  mediaRender: MediaRenderApiContract

  wechat: WechatApiContract

  update: UpdateApiContract
}

declare global {
  interface Window {
    cclinkStudio: CCLinkStudioAPI
    cclinkAuxiliary?: WorkbenchWindowApiContract
  }
}
import type { CodexRecoveryApiContract } from '../shared/ipc/codex-recovery'
import type { ModelUsageApiContract } from '../shared/ipc/model-usage'
