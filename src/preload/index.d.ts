import type { CloudServicesApi } from '../shared/ipc/cloud-services'
import type { PlanVersion } from '../shared/owner/affair'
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
import type { TechDailyApiContract } from '../shared/ipc/techdaily'
import type { DietApiContract } from '../shared/ipc/diet'
import type { WorkTaskApiContract } from '../shared/ipc/work-task'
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
  remoteDesktop: import('../shared/ipc/remote-desktop').DesktopApi
  hosts: import('../shared/ipc/hosts').HostsApi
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
  techDaily: TechDailyApiContract
  diet: DietApiContract
  botSupervisor: import('../shared/ipc/bot-supervisor').BotSupervisorApiContract
  workTask: WorkTaskApiContract
  companyWorkspace: CompanyWorkspaceApiContract

  diagnostics: DiagnosticsApiContract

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
  ownerDirectories: {
    list: () => Promise<{ items: import('../shared/owner/affair').Affair[]; errors: string[] }>
    get: (id: string) => Promise<import('../shared/owner/affair').Affair>
    save: (
      a: import('../shared/owner/affair').Affair,
      revision: number,
    ) => Promise<import('../shared/owner/affair').Affair>
    pickWriteDirectory: (id: string) => Promise<string | null>
    confirm: (id: string, revision: PlanVersion) => Promise<import('../shared/owner/affair').Affair>
    editPlan: (
      id: string,
      revision: number,
      planEditStamp: string,
      edit: import('../shared/owner/desk-revision').BoardEdit,
    ) => Promise<import('../shared/owner/affair').Affair>
    decideDeskRevision: (
      id: string,
      proposal: string,
      revision: PlanVersion,
      accept: boolean,
    ) => Promise<import('../shared/owner/affair').Affair>
    amend: (
      id: string,
      revision: PlanVersion,
      accept?: boolean,
    ) => Promise<import('../shared/owner/affair').Affair>
    upgrade: (id: string, revision: number) => Promise<import('../shared/owner/affair').Affair>
    retry: (id: string) => Promise<import('../shared/owner/affair').Affair>
    onChanged: (callback: (affairId: string) => void) => () => void
    setPaused: (
      id: string,
      reason: string | null,
    ) => Promise<import('../shared/owner/affair').Affair>
    assign: (
      id: string,
      ownerId: string,
      revision: number,
    ) => Promise<import('../shared/ipc/owner-directory').OwnerAssignResult>
    /** Pins (slot) or clears (null) the slot one work type of the affair uses (ADR 0043). */
    setAgentPin: (
      id: string,
      type: import('../shared/ipc/owner-preferences').OwnerWorkType,
      slot: string | null,
    ) => Promise<import('../shared/owner/affair').Affair>
    reveal: (id: string) => Promise<void>
    preview: (id: string, name: string) => Promise<string>
  }
  ownerProfiles: {
    onChanged(callback: (id: string) => void): () => void
    delete: (
      id: string,
      confirmed: boolean,
    ) => Promise<import('../shared/owner/profile').OwnerDeletion>
    deleted: () => Promise<import('../shared/owner/profile').DeletedOwner[]>
    restore: (id: string) => Promise<void>
    resolveBlocker: (
      id: string,
      affair: string,
      revision: number,
      target: string | null,
    ) => Promise<void>
    deskRuntime: (id: string) => Promise<import('../shared/ipc/owner-preferences').DeskSlot>
    sandboxStatus: () => Promise<import('../shared/ipc/owner-profile').OwnerSandboxStatus>
    list: () => Promise<import('../shared/owner/profile').OwnerProfileList>
    locateHomes: () => Promise<Record<string, import('../shared/owner/affair').HomeLocation>>
    deskPath: (id: string) => Promise<string>
    create: (
      input: import('../shared/owner/profile').OwnerCreateInput,
    ) => Promise<
      | import('../shared/owner/profile').OwnerProfile
      | { code: 'REMOTE_BOT_NOT_YET_SUPPORTED'; error: string }
    >
    update: (
      id: string,
      input: import('../shared/owner/profile').OwnerProfileInput,
    ) => Promise<import('../shared/owner/profile').OwnerProfile>
    setSetting: (
      id: string,
      change: import('../shared/owner/overrides').BotSettingChange,
    ) => Promise<import('../shared/owner/profile').OwnerProfile>
    setStatus: (
      id: string,
      status: 'active' | 'disabled',
    ) => Promise<import('../shared/owner/profile').OwnerProfile>
    reveal: (id: string) => Promise<void>
    description: (id: string) => Promise<string>
    descriptionSnapshot: (
      id: string,
    ) => Promise<import('../shared/owner/profile').OwnerDescriptionSnapshot>
    saveDescription: (
      id: string,
      content: string,
      expectedHash: string,
    ) => Promise<import('../shared/owner/profile').OwnerDescriptionSaveResult>
  }
  ownerRuntime: {
    snapshot: () => Promise<import('../shared/owner/research-work-core').OwnerWorkSnapshot>
    converse: (id: string, text: string, retryId: string | null) => Promise<void>
    research: (id: string, reassign: boolean, partial: boolean) => Promise<void>
    confirmResearch: (id: string, revision?: PlanVersion) => Promise<void>
    grantSkip: (id: string, skipId: string) => Promise<void>
    declineSkip: (id: string, skipId: string) => Promise<void>
    proposeSources: (id: string) => Promise<void>
    withdrawProposal: (id: string, revision?: PlanVersion) => Promise<void>
    confirmAmendment: (id: string, revision?: PlanVersion) => Promise<void>
    deliverPartial: (id: string) => Promise<void>
    continueSameSources: (id: string) => Promise<void>
    withdrawStep: (decisionId: string) => Promise<void>
    dispatchNow: (decisionId: string) => Promise<void>
    onState: (
      callback: (state: import('../shared/owner/research-work-core').OwnerWorkSnapshot) => void,
    ) => () => void
  }
  ownerMemory: {
    addRule: (id: string, text: string) => Promise<import('../shared/owner/memory').MemoryEntry>
    tidy: (id: string) => Promise<import('../shared/owner/memory').MemoryTidyPlan>
    decideTidy: (id: string, token: string, entries: string[], accept: boolean) => Promise<void>
    onChanged(callback: (ownerId: string) => void): () => void
    list: (ownerId: string) => Promise<import('../shared/owner/memory').MemoryEntry[]>
    propose: (
      ownerId: string,
      proposal: import('../shared/owner/memory').MemoryProposal,
    ) => Promise<import('../shared/owner/memory').MemoryEntry>
    confirm: (
      ownerId: string,
      id: string,
      text: string | null,
    ) => Promise<import('../shared/owner/memory').MemoryEntry>
    remove: (ownerId: string, id: string) => Promise<void>
    inject: (
      ownerId: string,
      query: string,
    ) => Promise<import('../shared/owner/memory').MemoryInjection>
  }
  ownerPreferences: {
    get: () => Promise<import('../shared/ipc/owner-preferences').OwnerPreferencesView>
    register: (
      purpose: 'reference',
    ) => Promise<import('../shared/ipc/owner-preferences').OwnerPreferencesView | null>
    remove: (id: string) => Promise<import('../shared/ipc/owner-preferences').OwnerPreferencesView>
    update: (
      change: import('../shared/ipc/owner-preferences').OwnerPreferenceUpdate,
    ) => Promise<import('../shared/ipc/owner-preferences').OwnerPreferencesView>
  }
  ownerWeb: {
    status: () => Promise<import('../shared/ipc/owner-web').OwnerWebStatus>
    search: (
      id: string,
      query: string,
    ) => Promise<import('../shared/ipc/owner-web').OwnerWebSearchResult>
    fetch: (
      id: string,
      url: string,
      anchor: string,
    ) => Promise<import('../shared/ipc/owner-web').OwnerWebPage>
    more: (
      id: string,
      conversationId: string,
      used: number,
      limit: number,
    ) => Promise<import('../shared/ipc/owner-web').OwnerWebMoreOutcome>
  }
  ownerSources: {
    list: (id: string) => Promise<import('../shared/ipc/owner-source').OwnerSourceGrant[]>
    prepare: (
      id: string,
      rootId: string | null,
    ) => Promise<import('../shared/ipc/owner-source').OwnerSourceCandidate | null>
    confirm: (
      id: string,
      token: string,
      planOnly?: boolean,
    ) => Promise<import('../shared/ipc/owner-source').OwnerSourceGrant[]>
    revoke: (
      id: string,
      grantId: string,
    ) => Promise<import('../shared/ipc/owner-source').OwnerSourceGrant[]>
    entries: (
      id: string,
      grantId: string,
      rel: string,
    ) => Promise<import('../shared/ipc/owner-source').OwnerSourceEntry[]>
    read: (
      id: string,
      grantId: string,
      rel: string,
    ) => Promise<import('../shared/ipc/owner-source').OwnerSourceFile>
    find: (
      id: string,
      grantId: string,
      terms: string[],
    ) => Promise<import('../shared/ipc/owner-source').OwnerSourcePaths>
    excerpt: (
      id: string,
      grantId: string,
      rel: string,
      anchor: string,
    ) => Promise<import('../shared/ipc/owner-research').ReadmeResult>
    requestFile: (
      id: string,
      conversationId: string,
      path: string,
    ) => Promise<import('../shared/ipc/owner-source').OwnerFileRequestResult>
    grantFile: (
      id: string,
      path: string,
    ) => Promise<import('../shared/ipc/owner-source').OwnerFileGrantResult>
    fileExcerpt: (
      id: string,
      grantId: string,
      anchor: string,
    ) => Promise<import('../shared/ipc/owner-research').ReadmeResult>
  }
  ownerResearch: {
    selectAgent: (
      type?: import('../shared/ipc/owner-preferences').OwnerWorkType,
      /** The slot this affair pinned for the work type (ADR 0043). */
      pinned?: string | null,
      ownerId?: string,
    ) => Promise<import('../shared/ipc/owner-research').OwnerAgentChoice>
    findPaths: (
      repo: string,
      terms: string[],
      ref: string,
    ) => Promise<{ ok: true; paths: string[]; truncated: boolean } | { ok: false; error: string }>
    readFile: (
      repo: string,
      path: string,
      anchor: string,
      ref: string,
    ) => Promise<import('../shared/ipc/owner-research').ReadmeResult>
    readReadme: (repo: string) => Promise<import('../shared/ipc/owner-research').ReadmeResult>
  }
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
