import { projectChangeIpc } from '../../shared/ipc/project-change'
import { cloudStorageIpc } from '../../shared/ipc/cloud-storage'
import { modalIpc } from '../../shared/ipc/modal-compute'
import { kaggleIpc } from '../../shared/ipc/kaggle-compute'
import { colabIpc } from '../../shared/ipc/colab-compute'
import { localBackendsIpc } from '../../shared/ipc/local-backends'
import { voiceBarIpc } from '../../shared/voice-bar'
import { botSupervisorIpc } from '../../shared/ipc/bot-supervisor'
import { projectFrontendsIpc } from '../../shared/ipc/project-frontends'
import { cloudServicesIpc } from '../../shared/ipc/cloud-services'
import { hostsIpc } from '../../shared/ipc/hosts'
import { localCaptureIpc } from '../../shared/ipc/local-capture'
import { desktopIpc } from '../../shared/ipc/remote-desktop'
import { companyWorkspaceIpc } from '../../shared/company-workspace/company-workspace'
import { webSearchIpc } from '../../shared/ipc/web-search'
import { computeSlotsIpc } from '../../shared/ipc/compute-slots'
import { studioPairingIpc } from '../../shared/ipc/studio-pairing'
import { codexHostWorkspaceIpc } from '../../shared/ipc/codexhost-workspace'
import { dailyReportIpc } from '../../shared/ipc/daily-report'
import { projectRollupIpc } from '../../shared/ipc/project-rollup'
import { techDailyIpc } from '../../shared/ipc/techdaily'
import { dietIpc } from '../../shared/ipc/diet'
import { personalAppIpc } from '../../shared/ipc/personal-app'
import { personalizationIpc } from '../../shared/ipc/personalization'
import { customCapabilityIpc } from '../../shared/ipc/custom-capability'
import { projectAffairIpc } from '../../shared/ipc/project-affair'
import { historyIpc } from '../../shared/ipc/history'
import { localTtsIpc } from '../../shared/local-tts'
import { voiceInputIpc } from '../../shared/voice-input'
import { articlePublishingIpc } from '../../shared/article-publishing/article-publishing'
import { gitIpc } from '../../shared/git/git-contract'
import { mediaProjectsIpc } from '../../shared/media-production/media-project-contract'
import { mediaRenderIpc } from '../../shared/media-production/media-render-contract'
import { mediaVideoIpc } from '../../shared/media-production/video-generation-contract'
import { scheduledTasksIpc } from '../../shared/scheduled-task/scheduled-task-contract'
import { updateIpc } from '../../shared/update/update-contract'
import { webAffairsIpc } from '../../shared/web-affairs/web-affair'
import { webResourcesIpc } from '../../shared/web-resources/web-resource'
import { agentIpc, agentMcpIpc } from '../../shared/ipc/agent'
import { androidIpc } from '../../shared/ipc/android'
import { authIpc } from '../../shared/ipc/auth'
import { browserDownloadIpc, browserIpc, browserTaskIpc } from '../../shared/ipc/browser'
import { cadIpc } from '../../shared/ipc/cad'
import { cclinkIpc } from '../../shared/ipc/cclink'
import { cclinkAgentHostIpc } from '../../shared/ipc/cclink-agent-host'
import { companyAccountsIpc } from '../../shared/ipc/company-accounts'
import { publicationMetricsIpc } from '../../shared/ipc/publication-metrics'
import { credentialsIpc } from '../../shared/ipc/credentials'
import { dataSourceIpc } from '../../shared/ipc/data-source'
import { diagnosticsIpc } from '../../shared/ipc/diagnostics'
import { dialogIpc } from '../../shared/ipc/dialog'
import { editorIpc } from '../../shared/ipc/editor'
import { altiumIpc } from '../../shared/ipc/altium'
import { edaIpc } from '../../shared/ipc/eda'
import { fsIpc } from '../../shared/ipc/fs'
import { gitBackupIpc } from '../../shared/ipc/git-backup'
import { hardwareIpc } from '../../shared/ipc/hardware'
import { identityIpc } from '../../shared/ipc/identity'
import { officialIpc } from '../../shared/ipc/official'
import { projectOpsIpc } from '../../shared/ipc/project-ops'
import { promotionTopicsIpc } from '../../shared/promotion-topics'
import { remoteIpc } from '../../shared/ipc/remote'
import { runtimeComponentsIpc } from '../../shared/ipc/runtime-components'
import { settingsIpc } from '../../shared/ipc/settings'
import { terminalIpc } from '../../shared/ipc/terminal'
import { wechatIpc } from '../../shared/ipc/wechat'
import {
  workbenchBrowserStateIpc,
  workbenchTabModelIpc,
} from '../../shared/ipc/workbench-tab-model'
import { workbenchWindowIpc } from '../../shared/ipc/workbench-window'
import { windowIpc } from '../../shared/ipc/window'
import { workspaceStateIpc } from '../../shared/ipc/workspace-state'

export type IpcMigrationPhase = 'P0' | 'P1' | 'P2' | 'P3' | 'P4'

export interface LegacyIpcNamespaceInventory {
  namespace: string
  owner: string
  targetPhase: IpcMigrationPhase
  producerRoots: readonly string[]
  consumerRoots: readonly string[]
  channels: readonly string[]
}

export interface LegacyIpcEventFlowInventory {
  channel: string
  owner: string
  producerFiles: readonly string[]
  consumerFiles: readonly string[]
  disposition: 'migrate' | 'decide-remove-or-complete'
  targetPhase: IpcMigrationPhase
}

export interface IpcInvokeContractInventory {
  channel: string
  key: string
  owner: string
  definitionFile: string
  definitionName: string
  handlerFiles: readonly string[]
  preloadFiles: readonly string[]
  parser: 'main-runtime-contract'
  lifecycle: 'trusted-registration-scope'
}

interface InvokeInventoryGroup {
  owner: string
  definitionFile: string
  definitionName: string
  definitions: Record<string, { channel: string }>
  handlerFiles: readonly string[]
  preloadFiles: readonly string[]
  preloadByKey?: Record<string, readonly string[]>
}

function expandInvokeGroup(group: InvokeInventoryGroup): IpcInvokeContractInventory[] {
  return Object.entries(group.definitions).map(([key, definition]) => ({
    channel: definition.channel,
    key,
    owner: group.owner,
    definitionFile: group.definitionFile,
    definitionName: group.definitionName,
    handlerFiles: group.handlerFiles,
    preloadFiles: group.preloadByKey?.[key] ?? group.preloadFiles,
    parser: 'main-runtime-contract',
    lifecycle: 'trusted-registration-scope',
  }))
}

/** P0-P4 收敛范围的现行 invoke 库存；不能用下面的 legacy allowlist 替代。 */
export const ipcInvokeContractInventory: readonly IpcInvokeContractInventory[] = [
  ...expandInvokeGroup({
    owner: 'PromotionTopics',
    definitionFile: 'src/shared/promotion-topics.ts',
    definitionName: 'promotionTopicsIpc',
    definitions: promotionTopicsIpc,
    handlerFiles: ['src/main/promotion/topic-ipc.ts', 'src/main/promotion/remote-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'ModalCompute',
    definitionFile: 'src/shared/ipc/modal-compute.ts',
    definitionName: 'modalIpc',
    definitions: modalIpc,
    handlerFiles: ['src/main/modal-compute/runtime.ts'],
    preloadFiles: ['src/preload/modal-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'KaggleCompute',
    definitionFile: 'src/shared/ipc/kaggle-compute.ts',
    definitionName: 'kaggleIpc',
    definitions: kaggleIpc,
    handlerFiles: ['src/main/kaggle-compute/runtime.ts'],
    preloadFiles: ['src/preload/kaggle-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'CloudStorage',
    definitionFile: 'src/shared/ipc/cloud-storage.ts',
    definitionName: 'cloudStorageIpc',
    definitions: cloudStorageIpc,
    handlerFiles: ['src/main/cloud-storage/cloud-storage-ipc.ts'],
    preloadFiles: ['src/preload/cloud-storage-api.ts'],
  }),

  ...expandInvokeGroup({
    owner: 'ColabCompute',
    definitionFile: 'src/shared/ipc/colab-compute.ts',
    definitionName: 'colabIpc',
    definitions: colabIpc,
    handlerFiles: ['src/main/colab-compute/runtime.ts'],
    preloadFiles: ['src/preload/colab-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Hosts',
    definitionFile: 'src/shared/ipc/hosts.ts',
    definitionName: 'hostsIpc',
    definitions: hostsIpc,
    handlerFiles: ['src/main/hosts/hosts-runtime.ts'],
    preloadFiles: ['src/preload/hosts-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'LocalCapture',
    definitionFile: 'src/shared/ipc/local-capture.ts',
    definitionName: 'localCaptureIpc',
    definitions: localCaptureIpc,
    handlerFiles: ['src/main/local-capture/local-capture-runtime.ts'],
    preloadFiles: ['src/preload/local-capture-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'RemoteDesktop',
    definitionFile: 'src/shared/ipc/remote-desktop.ts',
    definitionName: 'desktopIpc',
    definitions: desktopIpc,
    handlerFiles: ['src/main/remote-desktop/desktop-runtime.ts'],
    preloadFiles: ['src/preload/remote-desktop-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'VoiceBar',
    definitionFile: 'src/shared/voice-bar.ts',
    definitionName: 'voiceBarIpc',
    definitions: voiceBarIpc,
    handlerFiles: ['src/main/voice-bar/voice-bar-runtime.ts'],
    preloadFiles: ['src/preload/voice-bar-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'LocalTts',
    definitionFile: 'src/shared/local-tts.ts',
    definitionName: 'localTtsIpc',
    definitions: localTtsIpc,
    handlerFiles: ['src/main/local-tts/local-tts-runtime.ts'],
    preloadFiles: ['src/preload/local-tts-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'VoiceInput',
    definitionFile: 'src/shared/voice-input.ts',
    definitionName: 'voiceInputIpc',
    definitions: voiceInputIpc,
    handlerFiles: ['src/main/voice-input/voice-input-runtime.ts'],
    preloadFiles: ['src/preload/voice-input-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'CodexRecovery',
    definitionFile: 'src/shared/ipc/codex-recovery.ts',
    definitionName: 'codexRecoveryIpc',
    definitions: codexRecoveryIpc,
    handlerFiles: ['src/main/codex-recovery/codex-recovery-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'ModelUsage',
    definitionFile: 'src/shared/ipc/model-usage.ts',
    definitionName: 'modelUsageIpc',
    definitions: modelUsageIpc,
    handlerFiles: ['src/main/usage/model-usage-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Settings',
    definitionFile: 'src/shared/ipc/settings.ts',
    definitionName: 'settingsIpc',
    definitions: settingsIpc,
    handlerFiles: ['src/main/settings/settings-ipc.ts', 'src/main/network/network-proxy-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Dialog',
    definitionFile: 'src/shared/ipc/dialog.ts',
    definitionName: 'dialogIpc',
    definitions: dialogIpc,
    handlerFiles: ['src/main/ipc/dialog-ipc.ts'],
    preloadFiles: ['src/preload/renderer-support-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Altium',
    definitionFile: 'src/shared/ipc/altium.ts',
    definitionName: 'altiumIpc',
    definitions: altiumIpc,
    handlerFiles: ['src/main/altium/altium-ipc.ts'],
    preloadFiles: ['src/preload/altium-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'EDA',
    definitionFile: 'src/shared/ipc/eda.ts',
    definitionName: 'edaIpc',
    definitions: edaIpc,
    handlerFiles: ['src/main/eda/eda-ipc.ts'],
    preloadFiles: ['src/preload/eda-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Filesystem',
    definitionFile: 'src/shared/ipc/fs.ts',
    definitionName: 'fsIpc',
    definitions: fsIpc,
    handlerFiles: ['src/main/fs/fs-ipc.ts'],
    preloadFiles: ['src/preload/fs-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Agent',
    definitionFile: 'src/shared/ipc/agent.ts',
    definitionName: 'agentIpc',
    definitions: agentIpc,
    handlerFiles: ['src/main/ipc/agent-ipc.ts'],
    preloadFiles: ['src/preload/agent-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Agent MCP',
    definitionFile: 'src/shared/ipc/agent.ts',
    definitionName: 'agentMcpIpc',
    definitions: agentMcpIpc,
    handlerFiles: ['src/main/ipc/agent-ipc.ts'],
    preloadFiles: ['src/preload/agent-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Browser',
    definitionFile: 'src/shared/ipc/browser.ts',
    definitionName: 'browserIpc',
    definitions: browserIpc,
    handlerFiles: ['src/main/ipc/browser-ipc.ts'],
    preloadFiles: ['src/preload/browser-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'BrowserTask',
    definitionFile: 'src/shared/ipc/browser.ts',
    definitionName: 'browserTaskIpc',
    definitions: browserTaskIpc,
    handlerFiles: ['src/main/ipc/browser-ipc.ts'],
    preloadFiles: ['src/preload/browser-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'BrowserDownload',
    definitionFile: 'src/shared/ipc/browser.ts',
    definitionName: 'browserDownloadIpc',
    definitions: browserDownloadIpc,
    handlerFiles: ['src/main/ipc/browser-ipc.ts'],
    preloadFiles: ['src/preload/browser-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'WebResources',
    definitionFile: 'src/shared/web-resources/web-resource.ts',
    definitionName: 'webResourcesIpc',
    definitions: webResourcesIpc,
    handlerFiles: ['src/main/web-resources/web-resource-ipc.ts'],
    preloadFiles: ['src/preload/web-resources-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'WebAffairs',
    definitionFile: 'src/shared/web-affairs/web-affair.ts',
    definitionName: 'webAffairsIpc',
    definitions: webAffairsIpc,
    handlerFiles: ['src/main/web-affairs/web-affair-ipc.ts'],
    preloadFiles: ['src/preload/web-affairs-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Auth',
    definitionFile: 'src/shared/ipc/auth.ts',
    definitionName: 'authIpc',
    definitions: authIpc,
    handlerFiles: ['src/main/cclink-remote/cclink-remote-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'CCLink Remote',
    definitionFile: 'src/shared/ipc/cclink.ts',
    definitionName: 'cclinkIpc',
    definitions: cclinkIpc,
    handlerFiles: ['src/main/cclink-remote/cclink-remote-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Remote Workspace',
    definitionFile: 'src/shared/ipc/remote.ts',
    definitionName: 'remoteIpc',
    definitions: remoteIpc,
    handlerFiles: [
      'src/main/cclink-remote/cclink-remote-ipc.ts',
      'src/main/remote/remote-provider-ipc.ts',
    ],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Official Integration',
    definitionFile: 'src/shared/ipc/official.ts',
    definitionName: 'officialIpc',
    definitions: officialIpc,
    handlerFiles: ['src/main/ipc/official-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Diagnostics',
    definitionFile: 'src/shared/ipc/diagnostics.ts',
    definitionName: 'diagnosticsIpc',
    definitions: diagnosticsIpc,
    handlerFiles: ['src/main/ipc/diagnostics-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Credentials',
    definitionFile: 'src/shared/ipc/credentials.ts',
    definitionName: 'credentialsIpc',
    definitions: credentialsIpc,
    handlerFiles: ['src/main/credentials/credentials-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Identity',
    definitionFile: 'src/shared/ipc/identity.ts',
    definitionName: 'identityIpc',
    definitions: identityIpc,
    handlerFiles: ['src/main/identity/identity-ipc.ts'],
    preloadFiles: ['src/preload/renderer-support-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Window',
    definitionFile: 'src/shared/ipc/window.ts',
    definitionName: 'windowIpc',
    definitions: windowIpc,
    handlerFiles: ['src/main/ipc/window-ipc.ts'],
    preloadFiles: ['src/preload/renderer-support-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'ScheduledTasks',
    definitionFile: 'src/shared/scheduled-task/scheduled-task-contract.ts',
    definitionName: 'scheduledTasksIpc',
    definitions: scheduledTasksIpc,
    handlerFiles: ['src/main/scheduled-task/scheduled-task-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'CompanyAccounts',
    definitionFile: 'src/shared/ipc/company-accounts.ts',
    definitionName: 'companyAccountsIpc',
    definitions: companyAccountsIpc,
    handlerFiles: ['src/main/company-accounts/company-accounts-ipc.ts'],
    preloadFiles: ['src/preload/company-accounts-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'PublicationMetrics',
    definitionFile: 'src/shared/ipc/publication-metrics.ts',
    definitionName: 'publicationMetricsIpc',
    definitions: publicationMetricsIpc,
    handlerFiles: ['src/main/publication-metrics/publication-metrics-ipc.ts'],
    preloadFiles: ['src/preload/publication-metrics-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'WebSearch',
    definitionFile: 'src/shared/ipc/web-search.ts',
    definitionName: 'webSearchIpc',
    definitions: webSearchIpc,
    handlerFiles: ['src/main/web-search/web-search-ipc.ts'],
    preloadFiles: ['src/preload/web-search-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'ComputeSlots',
    definitionFile: 'src/shared/ipc/compute-slots.ts',
    definitionName: 'computeSlotsIpc',
    definitions: computeSlotsIpc,
    handlerFiles: ['src/main/compute-slots/compute-slots-ipc.ts'],
    preloadFiles: ['src/preload/compute-slots-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Studio Pairing',
    definitionFile: 'src/shared/ipc/studio-pairing.ts',
    definitionName: 'studioPairingIpc',
    definitions: studioPairingIpc,
    handlerFiles: ['src/main/studio-pairing/ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'CodexHost Workspace',
    definitionFile: 'src/shared/ipc/codexhost-workspace.ts',
    definitionName: 'codexHostWorkspaceIpc',
    definitions: codexHostWorkspaceIpc,
    handlerFiles: [
      'src/main/codexhost/codexhost-workspace-ipc.ts',
      'src/main/codexhost/codexhost-session-ipc.ts',
    ],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'ProjectFrontends',
    definitionFile: 'src/shared/ipc/project-frontends.ts',
    definitionName: 'projectFrontendsIpc',
    definitions: projectFrontendsIpc,
    handlerFiles: ['src/main/project-frontends/project-frontends-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'LocalBackends',
    definitionFile: 'src/shared/ipc/local-backends.ts',
    definitionName: 'localBackendsIpc',
    definitions: localBackendsIpc,
    handlerFiles: ['src/main/local-backends/local-backends-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'CloudServices',
    definitionFile: 'src/shared/ipc/cloud-services.ts',
    definitionName: 'cloudServicesIpc',
    definitions: cloudServicesIpc,
    handlerFiles: ['src/main/cloud-services/cloud-services-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'DailyReport',
    definitionFile: 'src/shared/ipc/daily-report.ts',
    definitionName: 'dailyReportIpc',
    definitions: dailyReportIpc,
    handlerFiles: ['src/main/daily-report/ipc.ts'],
    preloadFiles: ['src/preload/daily-report-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'ProjectRollup',
    definitionFile: 'src/shared/ipc/project-rollup.ts',
    definitionName: 'projectRollupIpc',
    definitions: projectRollupIpc,
    handlerFiles: ['src/main/project-rollup/project-rollup-ipc.ts'],
    preloadFiles: ['src/preload/project-rollup-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'TechDaily',
    definitionFile: 'src/shared/ipc/techdaily.ts',
    definitionName: 'techDailyIpc',
    definitions: techDailyIpc,
    handlerFiles: ['src/main/techdaily/techdaily-ipc.ts'],
    preloadFiles: ['src/preload/techdaily-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Diet',
    definitionFile: 'src/shared/ipc/diet.ts',
    definitionName: 'dietIpc',
    definitions: dietIpc,
    handlerFiles: ['src/main/diet/diet-ipc.ts'],
    preloadFiles: ['src/preload/diet-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'CclinkAgentHost',
    definitionFile: 'src/shared/ipc/cclink-agent-host.ts',
    definitionName: 'cclinkAgentHostIpc',
    definitions: cclinkAgentHostIpc,
    handlerFiles: ['src/main/agent-host/cclink-agent-host-runtime.ts'],
    preloadFiles: ['src/preload/cclink-agent-host-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'PersonalApp',
    definitionFile: 'src/shared/ipc/personal-app.ts',
    definitionName: 'personalAppIpc',
    definitions: personalAppIpc,
    handlerFiles: ['src/main/personal-app/personal-app-runtime.ts'],
    preloadFiles: ['src/preload/personal-app-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Personalization',
    definitionFile: 'src/shared/ipc/personalization.ts',
    definitionName: 'personalizationIpc',
    definitions: personalizationIpc,
    handlerFiles: ['src/main/personalization/personalization-runtime.ts'],
    preloadFiles: ['src/preload/personalization-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'BotSupervisor',
    definitionFile: 'src/shared/ipc/bot-supervisor.ts',
    definitionName: 'botSupervisorIpc',
    definitions: botSupervisorIpc,
    handlerFiles: ['src/main/bot-supervisor/bot-supervisor-ipc.ts'],
    preloadFiles: ['src/preload/bot-supervisor-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'ProjectChangeSet',
    definitionFile: 'src/shared/ipc/project-change.ts',
    definitionName: 'projectChangeIpc',
    definitions: projectChangeIpc,
    handlerFiles: ['src/main/fs/project-change-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    // ADR 0105 — local and remote ProjectRef, including the active workspace receipt for calls.
    owner: 'CustomCapability',
    definitionFile: 'src/shared/ipc/custom-capability.ts',
    definitionName: 'customCapabilityIpc',
    definitions: customCapabilityIpc,
    handlerFiles: ['src/main/custom-capability/custom-capability-ipc.ts'],
    preloadFiles: ['src/preload/custom-capability-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'History',
    definitionFile: 'src/shared/ipc/history.ts',
    definitionName: 'historyIpc',
    definitions: historyIpc,
    handlerFiles: ['src/main/history/history-ipc.ts'],
    preloadFiles: ['src/preload/history-api.ts'],
  }),

  ...expandInvokeGroup({
    owner: 'ProjectAffair',
    definitionFile: 'src/shared/ipc/project-affair.ts',
    definitionName: 'projectAffairIpc',
    definitions: projectAffairIpc,
    handlerFiles: ['src/main/project-affair/project-affair-ipc.ts'],
    preloadFiles: ['src/preload/project-affair-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'CompanyWorkspace',
    definitionFile: 'src/shared/company-workspace/company-workspace.ts',
    definitionName: 'companyWorkspaceIpc',
    definitions: companyWorkspaceIpc,
    handlerFiles: ['src/main/company-workspace/company-workspace-ipc.ts'],
    preloadFiles: ['src/preload/company-workspace-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'MediaProjects',
    definitionFile: 'src/shared/media-production/media-project-contract.ts',
    definitionName: 'mediaProjectsIpc',
    definitions: mediaProjectsIpc,
    handlerFiles: ['src/main/media-production/media-project-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'MediaVideo',
    definitionFile: 'src/shared/media-production/video-generation-contract.ts',
    definitionName: 'mediaVideoIpc',
    definitions: mediaVideoIpc,
    handlerFiles: ['src/main/media-production/video-generation-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'MediaRender',
    definitionFile: 'src/shared/media-production/media-render-contract.ts',
    definitionName: 'mediaRenderIpc',
    definitions: mediaRenderIpc,
    handlerFiles: ['src/main/media-production/media-render-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'WorkbenchTabModel',
    definitionFile: 'src/shared/ipc/workbench-tab-model.ts',
    definitionName: 'workbenchTabModelIpc',
    definitions: workbenchTabModelIpc,
    handlerFiles: ['src/main/workbench/workbench-tab-model-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'WorkbenchBrowserState',
    definitionFile: 'src/shared/ipc/workbench-tab-model.ts',
    definitionName: 'workbenchBrowserStateIpc',
    definitions: workbenchBrowserStateIpc,
    handlerFiles: ['src/main/workbench/workbench-tab-model-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'WorkbenchWindow',
    definitionFile: 'src/shared/ipc/workbench-window.ts',
    definitionName: 'workbenchWindowIpc',
    definitions: workbenchWindowIpc,
    preloadByKey: { focusTabWindow: ['src/preload/index.ts'] },
    handlerFiles: ['src/main/workbench/detachable-browser-window-controller.ts'],
    preloadFiles: ['src/preload/index.ts', 'src/preload/auxiliary.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Git',
    definitionFile: 'src/shared/git/git-contract.ts',
    definitionName: 'gitIpc',
    definitions: gitIpc,
    handlerFiles: ['src/main/git/git-ipc.ts', 'src/main/remote/remote-provider-ipc.ts'],
    preloadFiles: ['src/preload/git-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'ArticlePublishing',
    definitionFile: 'src/shared/article-publishing/article-publishing.ts',
    definitionName: 'articlePublishingIpc',
    definitions: articlePublishingIpc,
    handlerFiles: ['src/main/article-publishing/article-publishing-ipc.ts'],
    preloadFiles: ['src/preload/article-publishing-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'RuntimeComponents',
    definitionFile: 'src/shared/ipc/runtime-components.ts',
    definitionName: 'runtimeComponentsIpc',
    definitions: runtimeComponentsIpc,
    handlerFiles: ['src/main/runtime-components/runtime-components-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Updater',
    definitionFile: 'src/shared/update/update-contract.ts',
    definitionName: 'updateIpc',
    definitions: updateIpc,
    handlerFiles: ['src/main/ipc/updater-ipc.ts'],
    preloadFiles: ['src/preload/renderer-support-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Terminal',
    definitionFile: 'src/shared/ipc/terminal.ts',
    definitionName: 'terminalIpc',
    definitions: terminalIpc,
    handlerFiles: ['src/main/ipc/terminal-ipc.ts'],
    preloadFiles: ['src/preload/index.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Android/Scrcpy',
    definitionFile: 'src/shared/ipc/android.ts',
    definitionName: 'androidIpc',
    definitions: androidIpc,
    handlerFiles: ['src/main/ipc/android-ipc.ts'],
    preloadFiles: ['src/preload/android-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'DataSource',
    definitionFile: 'src/shared/ipc/data-source.ts',
    definitionName: 'dataSourceIpc',
    definitions: dataSourceIpc,
    handlerFiles: ['src/main/data-source/data-source-ipc.ts'],
    preloadFiles: ['src/preload/data-source-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'WorkspaceState',
    definitionFile: 'src/shared/ipc/workspace-state.ts',
    definitionName: 'workspaceStateIpc',
    definitions: workspaceStateIpc,
    handlerFiles: ['src/main/workspace/workspace-state-ipc.ts'],
    preloadFiles: ['src/preload/local-ops-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'GitBackup',
    definitionFile: 'src/shared/ipc/git-backup.ts',
    definitionName: 'gitBackupIpc',
    definitions: gitBackupIpc,
    handlerFiles: ['src/main/git-backup/git-backup-ipc.ts'],
    preloadFiles: ['src/preload/local-ops-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Hardware',
    definitionFile: 'src/shared/ipc/hardware.ts',
    definitionName: 'hardwareIpc',
    definitions: hardwareIpc,
    handlerFiles: ['src/main/hardware/hardware-ipc.ts'],
    preloadFiles: ['src/preload/local-ops-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'CAD',
    definitionFile: 'src/shared/ipc/cad.ts',
    definitionName: 'cadIpc',
    definitions: cadIpc,
    handlerFiles: ['src/main/cad/cad-ipc.ts', 'src/main/cad/product-design/product-design-ipc.ts'],
    preloadFiles: ['src/preload/local-ops-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'ProjectOps',
    definitionFile: 'src/shared/ipc/project-ops.ts',
    definitionName: 'projectOpsIpc',
    definitions: projectOpsIpc,
    handlerFiles: ['src/main/project-ops/project-ops-ipc.ts'],
    preloadFiles: ['src/preload/local-ops-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'Editor',
    definitionFile: 'src/shared/ipc/editor.ts',
    definitionName: 'editorIpc',
    definitions: editorIpc,
    handlerFiles: ['src/main/ipc/editor-ipc.ts'],
    preloadFiles: ['src/preload/renderer-support-api.ts'],
  }),
  ...expandInvokeGroup({
    owner: 'WeChat',
    definitionFile: 'src/shared/ipc/wechat.ts',
    definitionName: 'wechatIpc',
    definitions: wechatIpc,
    handlerFiles: ['src/main/ipc/wechat-ipc.ts'],
    preloadFiles: ['src/preload/renderer-support-api.ts'],
  }),
]

/** P5 closed state: production preload has no approved raw IPC channel literals. */
export const legacyIpcNamespaceInventory: readonly LegacyIpcNamespaceInventory[] = []

/** All retained pushed events now use shared declarations; no legacy event remains. */
export const legacyIpcEventFlowInventory: readonly LegacyIpcEventFlowInventory[] = []

export const legacyIpcChannels: readonly string[] = []
import { codexRecoveryIpc } from '../../shared/ipc/codex-recovery'
import { modelUsageIpc } from '../../shared/ipc/model-usage'
