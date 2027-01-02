import { projectChangeIpc } from '../shared/ipc/project-change'
import { botSupervisorApi } from './bot-supervisor-api'
import './native-edit'
import {
  promotionTopicsIpcEvents,
  promotionTopicsIpc,
  type PromotionTopicsApi,
} from '../shared/promotion-topics'
import { projectFrontendsIpc, type ProjectFrontendsApi } from '../shared/ipc/project-frontends'
import {
  cloudServicesIpcEvents,
  cloudServicesIpc,
  type CloudServicesApi,
} from '../shared/ipc/cloud-services'
import { contextBridge, ipcRenderer } from 'electron'
import { modalApi } from './modal-api'
import { kaggleApi } from './kaggle-api'
import { cloudStorageApi } from './cloud-storage-api'
import { colabApi } from './colab-api'
import { hostsApi } from './hosts-api'
import { localCaptureApi } from './local-capture-api'
import { desktopApi } from './remote-desktop-api'
import { voiceBarHostApi } from './voice-bar-api'
import { localTtsApi } from './local-tts-api'
import { voiceInputApi } from './voice-input-api'
import {
  authIpc,
  authIpcEvents,
  parseAuthSessionEvent,
  type AuthApiContract,
} from '../shared/ipc/auth'
import {
  cclinkIpc,
  cclinkIpcEvents,
  parseCclinkImageUploadProgressEvent,
  parseCclinkRealtimeEvent,
  parseCclinkRealtimeStatusEvent,
  type CclinkApiContract,
} from '../shared/ipc/cclink'
import { remoteIpc, type RemoteApiContract } from '../shared/ipc/remote'
import { officialIpc } from '../shared/ipc/official'
import { diagnosticsIpc } from '../shared/ipc/diagnostics'
import type { WorkspaceSwitchTraceInput } from '../shared/workspace-switch-trace'
import type { RendererLagWindowInput } from '../shared/runtime-lag'
import type { RendererErrorInput } from '../shared/renderer-errors'
import {
  parseSettingsChangedEvent,
  settingsIpc,
  settingsIpcEvents,
  type SettingsApiContract,
} from '../shared/ipc/settings'
import { credentialsIpc, type CredentialsApiContract } from '../shared/ipc/credentials'
import {
  parseTerminalConfirmationRequest,
  parseTerminalExecutionEvent,
  terminalIpc,
  terminalIpcEvents,
  type TerminalApiContract,
} from '../shared/ipc/terminal'
import {
  scheduledTasksIpc,
  scheduledTasksIpcEvents,
  parseScheduledTasksChangedEvent,
  parseReminderEvent,
  type ScheduledTasksApiContract,
} from '../shared/scheduled-task/scheduled-task-contract'
import { agentApi } from './agent-api'
import { androidApi } from './android-api'
import { browserApi, reportWorkbenchBounds } from './browser-api'
import { dataSourceApi } from './data-source-api'
import { companyAccountsApi } from './company-accounts-api'
import { webSearchApi } from './web-search-api'
import { computeSlotsApi } from './compute-slots-api'
import { publicationMetricsApi } from './publication-metrics-api'
import {
  codexHostWorkspaceIpc,
  codexHostWorkspaceIpcEvents,
  type CodexHostWorkspaceApiContract,
} from '../shared/ipc/codexhost-workspace'
import {
  studioPairingIpc,
  studioPairingIpcEvents,
  type PairAction,
} from '../shared/ipc/studio-pairing'
import { parseCodexHostSessionChangedEvent } from '../shared/codexhost-session'
import { dailyReportApi } from './daily-report-api'
import { projectRollupApi } from './project-rollup-api'
import { techDailyApi } from './techdaily-api'
import { dietApi } from './diet-api'
import { personalAppApi } from './personal-app-api'
import { personalizationApi } from './personalization-api'
import { cclinkAgentHostApi } from './cclink-agent-host-api'
import { customCapabilityApi } from './custom-capability-api'
import { projectAffairApi } from './project-affair-api'
import { historyFilesApi } from './history-api'
import { companyWorkspaceApi } from './company-workspace-api'
import { altiumApi } from './altium-api'
import { edaApi } from './eda-api'
import { fsApi } from './fs-api'
import { gitApi } from './git-api'
import {
  cadApi,
  gitBackupApi,
  hardwareApi,
  projectOpsApi,
  workspaceStateApi,
} from './local-ops-api'
import {
  dialogApi,
  editorApi,
  identityApi,
  updateApi,
  wechatApi,
  windowApi,
} from './renderer-support-api'
import { invokeIpcContract } from './ipc-contract-client'
import { webResourcesApi } from './web-resources-api'
import { webAffairsApi } from './web-affairs-api'
import { articlePublishingApi } from './article-publishing-api'
import {
  runtimeComponentsIpc,
  type RuntimeComponentsApiContract,
} from '../shared/ipc/runtime-components'
import {
  mediaProjectsIpc,
  mediaProjectsIpcEvents,
  parseMediaProjectsChangedEvent,
  type MediaProjectsApiContract,
} from '../shared/media-production/media-project-contract'
import {
  mediaVideoIpc,
  type MediaVideoApiContract,
} from '../shared/media-production/video-generation-contract'
import {
  mediaRenderIpc,
  type MediaRenderApiContract,
} from '../shared/media-production/media-render-contract'
import {
  workbenchBrowserStateIpc,
  workbenchTabModelIpc,
  type WorkbenchTabStateApiContract,
} from '../shared/ipc/workbench-tab-model'
import {
  workbenchPlacementChangedSchema,
  workbenchTabDetachReleasedSchema,
  workbenchWindowIpc,
  workbenchWindowIpcEvents,
  workbenchWindowProjectionSchema,
  type WorkbenchMainWindowApiContract,
} from '../shared/ipc/workbench-window'

const settingsApi: SettingsApiContract = {
  chooseDownloadDirectory: () => invokeIpcContract(settingsIpc.chooseDownloadDirectory),
  getDownloadLocationStatus: () => invokeIpcContract(settingsIpc.getDownloadLocationStatus),
  revealDownloadDirectory: () => invokeIpcContract(settingsIpc.revealDownloadDirectory),
  getActiveBrowserAutomationMode: () =>
    invokeIpcContract(settingsIpc.getActiveBrowserAutomationMode),
  getAll: () => invokeIpcContract(settingsIpc.getAll),
  getSyncDiagnostics: () => invokeIpcContract(settingsIpc.getSyncDiagnostics),
  restoreDeclarativeFile: (file) => invokeIpcContract(settingsIpc.restoreDeclarativeFile, file),
  reconcileDeclarativeFiles: () => invokeIpcContract(settingsIpc.reconcileDeclarativeFiles),
  onChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const parsed = parseSettingsChangedEvent(value)
      if (parsed) callback(parsed)
    }
    ipcRenderer.on(settingsIpcEvents.changed, listener)
    return () => ipcRenderer.removeListener(settingsIpcEvents.changed, listener)
  },
  getSecretStatus: () => invokeIpcContract(settingsIpc.getSecretStatus),
  set: (updates) => invokeIpcContract(settingsIpc.set, updates),
  setSecret: (key, value) => invokeIpcContract(settingsIpc.setSecret, key, value),
  saveClaudeConnection: (input) => invokeIpcContract(settingsIpc.saveClaudeConnection, input),
  clearSecret: (key) => invokeIpcContract(settingsIpc.clearSecret, key),
  reset: () => invokeIpcContract(settingsIpc.reset),
  resetKey: (key) => invokeIpcContract(settingsIpc.resetKey, key),
  detectClaudeCode: () => invokeIpcContract(settingsIpc.detectClaudeCode),
  getClaudeRuntimeStatus: () => invokeIpcContract(settingsIpc.getClaudeRuntimeStatus),
  probeClaudeRuntime: (selection) => invokeIpcContract(settingsIpc.probeClaudeRuntime, selection),
  testClaudeModelConnection: (selection) =>
    invokeIpcContract(settingsIpc.testClaudeModelConnection, selection),
  getNetworkProxyStatus: () => invokeIpcContract(settingsIpc.getNetworkProxyStatus),
  detectLocalProxy: () => invokeIpcContract(settingsIpc.detectLocalProxy),
  testNetworkProxy: () => invokeIpcContract(settingsIpc.testNetworkProxy),
  getProxyCoreStatus: () => invokeIpcContract(settingsIpc.getProxyCoreStatus),
  saveProxyCoreSubscription: (url) => invokeIpcContract(settingsIpc.saveProxyCoreSubscription, url),
  clearProxyCoreSubscription: () => invokeIpcContract(settingsIpc.clearProxyCoreSubscription),
  restartProxyCore: () => invokeIpcContract(settingsIpc.restartProxyCore),
  listProxyCoreNodes: () => invokeIpcContract(settingsIpc.listProxyCoreNodes),
  selectProxyCoreNode: (name) => invokeIpcContract(settingsIpc.selectProxyCoreNode, name),
}

const authApi: AuthApiContract = {
  getServiceStatus: () => invokeIpcContract(authIpc.getServiceStatus),
  phoneSendCode: (phone) => invokeIpcContract(authIpc.phoneSendCode, phone),
  phoneLogin: (...args) => invokeIpcContract(authIpc.phoneLogin, ...args),
  checkSession: () => invokeIpcContract(authIpc.checkSession),
  logout: () => invokeIpcContract(authIpc.logout),
  onSessionChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const session = parseAuthSessionEvent(value)
      if (session) callback(session)
    }
    ipcRenderer.on(authIpcEvents.sessionChanged, listener)
    return () => ipcRenderer.removeListener(authIpcEvents.sessionChanged, listener)
  },
}

const cclinkApi: CclinkApiContract = {
  generateSetupCode: () => invokeIpcContract(cclinkIpc.generateSetupCode),
  listServers: () => invokeIpcContract(cclinkIpc.listServers),
  unpairServer: (serverId) => invokeIpcContract(cclinkIpc.unpairServer, serverId),
  connectRealtime: (...args) => invokeIpcContract(cclinkIpc.connectRealtime, ...args),
  getRealtimeStatus: () => invokeIpcContract(cclinkIpc.getRealtimeStatus),
  browseDirectory: (input) => invokeIpcContract(cclinkIpc.browseDirectory, input),
  openWorkspace: (input) => invokeIpcContract(cclinkIpc.openWorkspace, input),
  cancelOpenWorkspace: (input) => invokeIpcContract(cclinkIpc.cancelOpenWorkspace, input),
  listSessions: (ref) => invokeIpcContract(cclinkIpc.listSessions, ref),
  createSession: (input) => invokeIpcContract(cclinkIpc.createSession, input),
  setSessionArchived: (input) => invokeIpcContract(cclinkIpc.setSessionArchived, input),
  listMessages: (sessionId, ref) => invokeIpcContract(cclinkIpc.listMessages, sessionId, ref),
  sendAgentMessage: (input) => invokeIpcContract(cclinkIpc.sendAgentMessage, input),
  cancelAgentImageUpload: (input) => invokeIpcContract(cclinkIpc.cancelAgentImageUpload, input),
  stopAgentRun: (input) => invokeIpcContract(cclinkIpc.stopAgentRun, input),
  deleteSession: (input) => invokeIpcContract(cclinkIpc.deleteSession, input),
  stopTrackingAgentRun: (input) => invokeIpcContract(cclinkIpc.stopTrackingAgentRun, input),
  resolveToolApproval: (input) => invokeIpcContract(cclinkIpc.resolveToolApproval, input),
  answerQuestion: (input) => invokeIpcContract(cclinkIpc.answerQuestion, input),
  respondPermission: (input) => invokeIpcContract(cclinkIpc.respondPermission, input),
  onRealtimeStatus: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const status = parseCclinkRealtimeStatusEvent(value)
      if (status) callback(status)
    }
    ipcRenderer.on(cclinkIpcEvents.realtimeStatus, listener)
    return () => ipcRenderer.removeListener(cclinkIpcEvents.realtimeStatus, listener)
  },
  onRealtimeEvent: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const realtimeEvent = parseCclinkRealtimeEvent(value)
      if (realtimeEvent) callback(realtimeEvent)
    }
    ipcRenderer.on(cclinkIpcEvents.realtimeEvent, listener)
    return () => ipcRenderer.removeListener(cclinkIpcEvents.realtimeEvent, listener)
  },
  onImageUploadProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const progress = parseCclinkImageUploadProgressEvent(value)
      if (progress) callback(progress)
    }
    ipcRenderer.on(cclinkIpcEvents.imageUploadProgress, listener)
    return () => ipcRenderer.removeListener(cclinkIpcEvents.imageUploadProgress, listener)
  },
}

const remoteApi: RemoteApiContract = {
  preview: (input) => invokeIpcContract(remoteIpc.preview, input),
  download: (input) => invokeIpcContract(remoteIpc.download, input),
  closeMedia: (input) => invokeIpcContract(remoteIpc.closeMedia, input),
  documentPreview: (request) => invokeIpcContract(remoteIpc.documentPreview, request),
  getStatus: (ref) => invokeIpcContract(remoteIpc.getStatus, ref),
  diagnose: (ref, sessionId) => invokeIpcContract(remoteIpc.diagnose, ref, sessionId),
  listFileTree: (request) => invokeIpcContract(remoteIpc.listFileTree, request),
  readFile: (request) => invokeIpcContract(remoteIpc.readFile, request),
  writeFile: (request) => invokeIpcContract(remoteIpc.writeFile, request),
  createFile: (request) => invokeIpcContract(remoteIpc.createFile, request),
  renameFile: (request) => invokeIpcContract(remoteIpc.renameFile, request),
  deleteFile: (request) => invokeIpcContract(remoteIpc.deleteFile, request),
  conversationDrafts: (input) => invokeIpcContract(remoteIpc.conversationDrafts, input),
  getDraft: (input) => invokeIpcContract(remoteIpc.getDraft, input),
  saveDraft: (draft) => invokeIpcContract(remoteIpc.saveDraft, draft),
  deleteDraft: (input) => invokeIpcContract(remoteIpc.deleteDraft, input),
  deleteDraftPrefix: (input) => invokeIpcContract(remoteIpc.deleteDraftPrefix, input),
  rebaseDraftPrefix: (input) => invokeIpcContract(remoteIpc.rebaseDraftPrefix, input),
}

const projectFrontendsApi: ProjectFrontendsApi = {
  request: (workspaceRef, input) =>
    invokeIpcContract(projectFrontendsIpc.request, { workspaceRef }, input),
}
import {
  localBackendsIpc,
  localBackendsIpcEvents,
  localChange,
  type LocalBackendsApi,
} from '../shared/ipc/local-backends'
const localBackendsApi: LocalBackendsApi = {
  workspace: (root, input) => invokeIpcContract(localBackendsIpc.workspace, root, input),
  onChanged(callback) {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const parsed = localChange.safeParse(value)
      if (parsed.success) callback(parsed.data)
    }
    ipcRenderer.on(localBackendsIpcEvents.changed, listener)
    return () => ipcRenderer.removeListener(localBackendsIpcEvents.changed, listener)
  },
}
const cloudServicesApi: CloudServicesApi = {
  onChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, root: unknown) => {
      if (typeof root === 'string' && root.length > 0 && root.length <= 4096) callback(root)
    }
    ipcRenderer.on(cloudServicesIpcEvents.changed, listener)
    return () => ipcRenderer.removeListener(cloudServicesIpcEvents.changed, listener)
  },
  settings: (input) => invokeIpcContract(cloudServicesIpc.settings, input),
  workspace: (root, input) => invokeIpcContract(cloudServicesIpc.workspace, root, input),
}
const credentialsApi: CredentialsApiContract = {
  connections: (input) => invokeIpcContract(credentialsIpc.connections, input),
  listMetadata: () => invokeIpcContract(credentialsIpc.listMetadata),
  getStatus: () => invokeIpcContract(credentialsIpc.getStatus),
  set: (input) => invokeIpcContract(credentialsIpc.set, input),
  revealField: (id, field) => invokeIpcContract(credentialsIpc.revealField, id, field),
  copyField: (id, field) => invokeIpcContract(credentialsIpc.copyField, id, field),
  remove: (id) => invokeIpcContract(credentialsIpc.remove, id),
  clearAll: () => invokeIpcContract(credentialsIpc.clearAll),
  removeLegacyFiles: () => invokeIpcContract(credentialsIpc.removeLegacyFiles),
  openDirectory: () => invokeIpcContract(credentialsIpc.openDirectory),
  reload: () => invokeIpcContract(credentialsIpc.reload),
}

const runtimeComponentsApi: RuntimeComponentsApiContract = {
  openCode: (input) => invokeIpcContract(runtimeComponentsIpc.openCode, input),
  getManagedClaudeStatus: () => invokeIpcContract(runtimeComponentsIpc.getManagedClaudeStatus),
  checkManagedClaude: () => invokeIpcContract(runtimeComponentsIpc.checkManagedClaude),
  installManagedClaude: () => invokeIpcContract(runtimeComponentsIpc.installManagedClaude),
  repairManagedClaude: () => invokeIpcContract(runtimeComponentsIpc.repairManagedClaude),
  uninstallManagedClaude: () => invokeIpcContract(runtimeComponentsIpc.uninstallManagedClaude),
  getManagedClaudeSdkStatus: () =>
    invokeIpcContract(runtimeComponentsIpc.getManagedClaudeSdkStatus),
  checkManagedClaudeSdk: () => invokeIpcContract(runtimeComponentsIpc.checkManagedClaudeSdk),
  installManagedClaudeSdk: () => invokeIpcContract(runtimeComponentsIpc.installManagedClaudeSdk),
  repairManagedClaudeSdk: () => invokeIpcContract(runtimeComponentsIpc.repairManagedClaudeSdk),
  uninstallManagedClaudeSdk: () =>
    invokeIpcContract(runtimeComponentsIpc.uninstallManagedClaudeSdk),
  listRuntimeResources: () => invokeIpcContract(runtimeComponentsIpc.listRuntimeResources),
  checkRuntimeResource: (componentId) =>
    invokeIpcContract(runtimeComponentsIpc.checkRuntimeResource, componentId),
  installRuntimeResource: (componentId) =>
    invokeIpcContract(runtimeComponentsIpc.installRuntimeResource, componentId),
  cancelRuntimeResourceInstall: (componentId) =>
    invokeIpcContract(runtimeComponentsIpc.cancelRuntimeResourceInstall, componentId),
  repairRuntimeResource: (componentId) =>
    invokeIpcContract(runtimeComponentsIpc.repairRuntimeResource, componentId),
  uninstallRuntimeResource: (componentId) =>
    invokeIpcContract(runtimeComponentsIpc.uninstallRuntimeResource, componentId),
  listExternalTools: () => invokeIpcContract(runtimeComponentsIpc.listExternalTools),
  checkExternalTool: (toolId) => invokeIpcContract(runtimeComponentsIpc.checkExternalTool, toolId),
  chooseExternalToolPath: (toolId) =>
    invokeIpcContract(runtimeComponentsIpc.chooseExternalToolPath, toolId),
  openExternalToolWebsite: (toolId) =>
    invokeIpcContract(runtimeComponentsIpc.openExternalToolWebsite, toolId),
  installExternalTool: (toolId) =>
    invokeIpcContract(runtimeComponentsIpc.installExternalTool, toolId),
  cancelExternalToolInstall: (toolId) =>
    invokeIpcContract(runtimeComponentsIpc.cancelExternalToolInstall, toolId),
  uninstallExternalTool: (toolId) =>
    invokeIpcContract(runtimeComponentsIpc.uninstallExternalTool, toolId),
}

const scheduledTasksApi: ScheduledTasksApiContract = {
  reminder: (input) => invokeIpcContract(scheduledTasksIpc.reminder, input),
  onReminder: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const event = parseReminderEvent(value)
      if (event) callback(event)
    }
    ipcRenderer.on(scheduledTasksIpcEvents.reminder, handler)
    return () => ipcRenderer.removeListener(scheduledTasksIpcEvents.reminder, handler)
  },
  inspect: (workspacePath) => invokeIpcContract(scheduledTasksIpc.inspect, workspacePath),
  list: (workspacePath) => invokeIpcContract(scheduledTasksIpc.list, workspacePath),
  get: (workspacePath, taskId) => invokeIpcContract(scheduledTasksIpc.get, workspacePath, taskId),
  exportBundle: (path, ids) => invokeIpcContract(scheduledTasksIpc.exportBundle, path, ids),
  importBundle: (path, bundle) => invokeIpcContract(scheduledTasksIpc.importBundle, path, bundle),
  save: (input) => invokeIpcContract(scheduledTasksIpc.save, input),
  delete: (input) => invokeIpcContract(scheduledTasksIpc.delete, input),
  setEnabled: (input) => invokeIpcContract(scheduledTasksIpc.setEnabled, input),
  runNow: (input) => invokeIpcContract(scheduledTasksIpc.runNow, input),
  cancelRun: (input) => invokeIpcContract(scheduledTasksIpc.cancelRun, input),
  listRuns: (workspacePath, taskId) =>
    invokeIpcContract(scheduledTasksIpc.listRuns, workspacePath, taskId),
  readDrafts: (workspacePath, paths) =>
    invokeIpcContract(scheduledTasksIpc.readDrafts, workspacePath, paths),
  getRuntimeStatus: () => invokeIpcContract(scheduledTasksIpc.getRuntimeStatus),
  onChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const workspacePath = parseScheduledTasksChangedEvent(value)
      if (workspacePath) callback(workspacePath)
    }
    ipcRenderer.on(scheduledTasksIpcEvents.changed, handler)
    return () => ipcRenderer.removeListener(scheduledTasksIpcEvents.changed, handler)
  },
}

const mediaProjectsApi: MediaProjectsApiContract = {
  list: (workspacePath) => invokeIpcContract(mediaProjectsIpc.list, workspacePath),
  get: (workspacePath, projectId) =>
    invokeIpcContract(mediaProjectsIpc.get, workspacePath, projectId),
  create: (input) => invokeIpcContract(mediaProjectsIpc.create, input),
  moveToWorkspace: (input) => invokeIpcContract(mediaProjectsIpc.moveToWorkspace, input),
  save: (input) => invokeIpcContract(mediaProjectsIpc.save, input),
  proposeStoryboard: (input) => invokeIpcContract(mediaProjectsIpc.proposeStoryboard, input),
  voiceover: (input) => invokeIpcContract(mediaProjectsIpc.voiceover, input),
  preview: (input) => invokeIpcContract(mediaProjectsIpc.preview, input),
  generateNarration: (input) => invokeIpcContract(mediaProjectsIpc.generateNarration, input),
  importAsset: (input) => invokeIpcContract(mediaProjectsIpc.importAsset, input),
  getImageProviders: () => invokeIpcContract(mediaProjectsIpc.getImageProviders),
  generateSceneImage: (input) => invokeIpcContract(mediaProjectsIpc.generateSceneImage, input),
  searchAssets: (input) => invokeIpcContract(mediaProjectsIpc.searchAssets, input),
  addSearchCandidate: (input) => invokeIpcContract(mediaProjectsIpc.addSearchCandidate, input),
  onChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const workspacePath = parseMediaProjectsChangedEvent(value)
      if (workspacePath) callback(workspacePath)
    }
    ipcRenderer.on(mediaProjectsIpcEvents.changed, handler)
    return () => ipcRenderer.removeListener(mediaProjectsIpcEvents.changed, handler)
  },
}

const mediaVideoApi: MediaVideoApiContract = {
  getProviders: () => invokeIpcContract(mediaVideoIpc.getProviders),
  createTask: (input) => invokeIpcContract(mediaVideoIpc.createTask, input),
  listTasks: (workspacePath, projectId) =>
    invokeIpcContract(mediaVideoIpc.listTasks, workspacePath, projectId),
  retryTask: (workspacePath, taskId) =>
    invokeIpcContract(mediaVideoIpc.retryTask, workspacePath, taskId),
}

const mediaRenderApi: MediaRenderApiContract = {
  getRuntimeStatus: () => invokeIpcContract(mediaRenderIpc.getRuntimeStatus),
  createTask: (input) => invokeIpcContract(mediaRenderIpc.createTask, input),
  listTasks: (workspacePath, projectId) =>
    invokeIpcContract(mediaRenderIpc.listTasks, workspacePath, projectId),
  retryTask: (workspacePath, taskId) =>
    invokeIpcContract(mediaRenderIpc.retryTask, workspacePath, taskId),
}

const workbenchTabsApi: WorkbenchTabStateApiContract = {
  getProjection: (input) => invokeIpcContract(workbenchTabModelIpc.getProjection, input),
  applyDelta: (input) => invokeIpcContract(workbenchTabModelIpc.applyDelta, input),
  getBrowserProjection: (input) =>
    invokeIpcContract(workbenchBrowserStateIpc.getBrowserProjection, input),
  applyBrowserDelta: (input) =>
    invokeIpcContract(workbenchBrowserStateIpc.applyBrowserDelta, input),
  getBookmarks: (input) => invokeIpcContract(workbenchBrowserStateIpc.getBookmarks, input),
  replaceBookmarks: (input) => invokeIpcContract(workbenchBrowserStateIpc.replaceBookmarks, input),
}

const workbenchWindowApi: WorkbenchMainWindowApiContract = {
  getBootstrap: () => invokeIpcContract(workbenchWindowIpc.getBootstrap),
  getProjection: () => invokeIpcContract(workbenchWindowIpc.getProjection),
  focusTabWindow: (input) => invokeIpcContract(workbenchWindowIpc.focusTabWindow, input),
  beginTabDetachDrag: (input) => invokeIpcContract(workbenchWindowIpc.beginTabDetachDrag, input),
  finishTabDetachDrag: (input) => invokeIpcContract(workbenchWindowIpc.finishTabDetachDrag, input),
  cancelTabDetachDrag: (input) => invokeIpcContract(workbenchWindowIpc.cancelTabDetachDrag, input),
  moveTabToNewWindow: (input) => invokeIpcContract(workbenchWindowIpc.moveTabToNewWindow, input),
  returnTabToMain: (input) => invokeIpcContract(workbenchWindowIpc.returnTabToMain, input),
  auxiliaryReady: (input) => invokeIpcContract(workbenchWindowIpc.auxiliaryReady, input),
  updateBounds: (input) => invokeIpcContract(workbenchWindowIpc.updateBounds, input),
  browserCommand: (input) => invokeIpcContract(workbenchWindowIpc.browserCommand, input),
  onProjectionChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const parsed = workbenchWindowProjectionSchema.safeParse(value)
      if (parsed.success) callback(parsed.data)
    }
    ipcRenderer.on(workbenchWindowIpcEvents.projectionChanged, handler)
    return () => ipcRenderer.removeListener(workbenchWindowIpcEvents.projectionChanged, handler)
  },
  onPlacementChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const parsed = workbenchPlacementChangedSchema.safeParse(value)
      if (parsed.success) callback(parsed.data)
    }
    ipcRenderer.on(workbenchWindowIpcEvents.placementChanged, handler)
    return () => ipcRenderer.removeListener(workbenchWindowIpcEvents.placementChanged, handler)
  },
  onTabDetachReleased: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const parsed = workbenchTabDetachReleasedSchema.safeParse(value)
      if (parsed.success) callback(parsed.data)
    }
    ipcRenderer.on(workbenchWindowIpcEvents.tabDetachReleased, handler)
    return () => ipcRenderer.removeListener(workbenchWindowIpcEvents.tabDetachReleased, handler)
  },
  onUrlChanged: browserApi.onUrlChanged,
  onPageMetaChanged: browserApi.onPageMetaChanged,
  onFindShortcutTriggered: browserApi.onFindShortcutTriggered,
  onFindResult: browserApi.onFindResult,
  onTaskChanged: browserApi.onTaskChanged,
  onDownloadChanged: browserApi.onDownloadChanged,
  onNativeContextMenuOpened: browserApi.onNativeContextMenuOpened,
}

const terminalApi: TerminalApiContract = {
  onRequestCommandConfirmation: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const request = parseTerminalConfirmationRequest(value)
      if (request) callback(request)
    }
    ipcRenderer.on(terminalIpcEvents.requestCommandConfirmation, handler)
    return () => ipcRenderer.removeListener(terminalIpcEvents.requestCommandConfirmation, handler)
  },
  onExecutionEvent: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const event = parseTerminalExecutionEvent(value)
      if (event) callback(event)
    }
    ipcRenderer.on(terminalIpcEvents.executionEvent, handler)
    return () => ipcRenderer.removeListener(terminalIpcEvents.executionEvent, handler)
  },
  resolveCommandConfirmation: (id, approved) =>
    invokeIpcContract(terminalIpc.resolveCommandConfirmation, id, approved),
  recordLifecycleEvent: (input) => invokeIpcContract(terminalIpc.recordLifecycleEvent, input),
  submitCommand: (input) => invokeIpcContract(terminalIpc.submitCommand, input),
  access: (input) => invokeIpcContract(terminalIpc.access, input),
  startPty: (input) => invokeIpcContract(terminalIpc.startPty, input),
  writePty: (input) => invokeIpcContract(terminalIpc.writePty, input),
  resizePty: (input) => invokeIpcContract(terminalIpc.resizePty, input),
  terminatePty: (terminalSessionId) =>
    invokeIpcContract(terminalIpc.terminatePty, terminalSessionId),
  inspectActivity: (terminalSessionId) =>
    invokeIpcContract(terminalIpc.inspectActivity, terminalSessionId),
  listSessionSummaries: () => invokeIpcContract(terminalIpc.listSessionSummaries),
  readSession: (input) => invokeIpcContract(terminalIpc.readSession, input),
  readHistory: (input) => invokeIpcContract(terminalIpc.readHistory, input),
  listSessions: () => invokeIpcContract(terminalIpc.listSessions),
  listAuditEvents: (filter) => invokeIpcContract(terminalIpc.listAuditEvents, filter),
  clearAuditSession: (terminalSessionId) =>
    invokeIpcContract(terminalIpc.clearAuditSession, terminalSessionId),
  clearAuditEvents: () => invokeIpcContract(terminalIpc.clearAuditEvents),
}

contextBridge.exposeInMainWorld('cclinkStudio', {
  reportWorkbenchBounds,

  window: windowApi,

  auth: authApi,

  cclink: cclinkApi,

  remote: remoteApi,

  browser: browserApi,

  identity: identityApi,

  official: {
    getStatus: () => invokeIpcContract(officialIpc.getStatus),
  },

  diagnostics: {
    getMainLogSnapshot: () => invokeIpcContract(diagnosticsIpc.getMainLogSnapshot),
    probeCodex: () => invokeIpcContract(diagnosticsIpc.probeCodex),
    recordSwitchTrace: (input: WorkspaceSwitchTraceInput) =>
      invokeIpcContract(diagnosticsIpc.recordSwitchTrace, input),
    getBrowserLoginTrace: () => invokeIpcContract(diagnosticsIpc.getBrowserLoginTrace),
    getSwitchTrace: () => invokeIpcContract(diagnosticsIpc.getSwitchTrace),
    reportRendererLag: (input: RendererLagWindowInput) =>
      invokeIpcContract(diagnosticsIpc.reportRendererLag, input),
    getRuntimeLag: () => invokeIpcContract(diagnosticsIpc.getRuntimeLag),
    recordRendererError: (input: RendererErrorInput) =>
      invokeIpcContract(diagnosticsIpc.recordRendererError, input),
    getRendererErrors: () => invokeIpcContract(diagnosticsIpc.getRendererErrors),
  },

  // Agent
  agent: agentApi,

  projectFrontends: projectFrontendsApi,
  localBackends: localBackendsApi,
  cloudServices: cloudServicesApi,
  cloudStorage: cloudStorageApi,
  credentials: credentialsApi,

  altium: altiumApi,
  eda: edaApi,

  fs: fsApi,

  git: gitApi,

  projectOps: projectOpsApi,

  webResources: webResourcesApi,

  webAffairs: webAffairsApi,

  articlePublishing: articlePublishingApi,

  gitBackup: gitBackupApi,
  localCapture: localCaptureApi,
  remoteDesktop: desktopApi,
  ...(process.platform === 'darwin'
    ? { colab: colabApi, modalCompute: modalApi, kaggleCompute: kaggleApi }
    : {}),
  hosts: hostsApi,
  voiceBar: voiceBarHostApi,
  localTts: localTtsApi,
  voiceInput: voiceInputApi,

  hardware: hardwareApi,

  cad: cadApi,

  dialog: dialogApi,

  wechat: wechatApi,

  editor: editorApi,

  android: androidApi,

  dataSource: dataSourceApi,

  companyAccounts: companyAccountsApi,
  webSearch: webSearchApi,
  computeSlots: computeSlotsApi,
  publicationMetrics: publicationMetricsApi,
  onStudioPairingDevicesChanged: (callback: () => void) => {
    const listener = () => callback()
    ipcRenderer.on(studioPairingIpcEvents.devicesChanged, listener)
    return () => ipcRenderer.removeListener(studioPairingIpcEvents.devicesChanged, listener)
  },
  studioPairing: (input: PairAction) => invokeIpcContract(studioPairingIpc.manage, input),
  codexHostWorkspace: {
    cloneOptions: (input) => invokeIpcContract(codexHostWorkspaceIpc.cloneOptions, input),
    cloneProject: (input) => invokeIpcContract(codexHostWorkspaceIpc.cloneProject, input),
    cancelClone: (input) => invokeIpcContract(codexHostWorkspaceIpc.cancelClone, input),
    closeDirectories: () => invokeIpcContract(codexHostWorkspaceIpc.closeDirectories),
    directories: (input) => invokeIpcContract(codexHostWorkspaceIpc.directories, input),
    search: (input) => invokeIpcContract(codexHostWorkspaceIpc.search, input),
    attachFile: (input) => invokeIpcContract(codexHostWorkspaceIpc.attachFile, input),

    listMachines: () => invokeIpcContract(codexHostWorkspaceIpc.listMachines),
    listProjects: (input: { machineId: string }) =>
      invokeIpcContract(codexHostWorkspaceIpc.listProjects, input),
    prepareOpen: (input) => invokeIpcContract(codexHostWorkspaceIpc.prepareOpen, input),
    listSessions: (input) => invokeIpcContract(codexHostWorkspaceIpc.listSessions, input),
    watch: (input) => invokeIpcContract(codexHostWorkspaceIpc.watch, input),
    setChatEnabled: (input) => invokeIpcContract(codexHostWorkspaceIpc.setChatEnabled, input),
    startReview: (input) => invokeIpcContract(codexHostWorkspaceIpc.startReview, input),
    branchSession: (input) => invokeIpcContract(codexHostWorkspaceIpc.branchSession, input),
    handoff: (input) => invokeIpcContract(codexHostWorkspaceIpc.handoff, input),
    handoffHistory: (input) => invokeIpcContract(codexHostWorkspaceIpc.handoffHistory, input),
    reconcileHandoff: (input) => invokeIpcContract(codexHostWorkspaceIpc.reconcileHandoff, input),
    createSession: (input) => invokeIpcContract(codexHostWorkspaceIpc.createSession, input),
    listModels: (input) => invokeIpcContract(codexHostWorkspaceIpc.listModels, input),
    selectModel: (input) => invokeIpcContract(codexHostWorkspaceIpc.selectModel, input),
    resolveDelivery: (input) => invokeIpcContract(codexHostWorkspaceIpc.resolveDelivery, input),
    sendMessage: (input) => invokeIpcContract(codexHostWorkspaceIpc.sendMessage, input),
    readSession: (input) => invokeIpcContract(codexHostWorkspaceIpc.readSession, input),
    updateSession: (input) => invokeIpcContract(codexHostWorkspaceIpc.updateSession, input),
    removeSession: (input) => invokeIpcContract(codexHostWorkspaceIpc.removeSession, input),
    forgetRemoved: (input) => invokeIpcContract(codexHostWorkspaceIpc.forgetRemoved, input),
    steer: (input) => invokeIpcContract(codexHostWorkspaceIpc.steer, input),
    interrupt: (input) => invokeIpcContract(codexHostWorkspaceIpc.interrupt, input),
    respond: (input) => invokeIpcContract(codexHostWorkspaceIpc.respond, input),
    onSessionChanged: (callback) => {
      const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
        const parsed = parseCodexHostSessionChangedEvent(value)
        if (parsed) callback(parsed)
      }
      ipcRenderer.on(codexHostWorkspaceIpcEvents.sessionChanged, handler)
      return () => ipcRenderer.removeListener(codexHostWorkspaceIpcEvents.sessionChanged, handler)
    },
  } satisfies CodexHostWorkspaceApiContract,
  dailyReport: dailyReportApi,
  projectRollup: projectRollupApi,
  techDaily: techDailyApi,
  diet: dietApi,
  botSupervisor: botSupervisorApi,
  projectAffair: projectAffairApi,
  historyFiles: historyFilesApi,
  projectChange: (input: import('../shared/ipc/project-change').ChangeInput) =>
    invokeIpcContract(projectChangeIpc.apply, input),
  customCapability: customCapabilityApi,
  companyWorkspace: companyWorkspaceApi,

  // Terminal 命令确认、执行事件与受限提交
  terminal: terminalApi,

  // 应用设置
  settings: settingsApi,
  personalApp: personalAppApi,
  personalization: personalizationApi,
  cclinkAgentHost: cclinkAgentHostApi,

  runtimeComponents: runtimeComponentsApi,

  workspaceState: workspaceStateApi,

  workbenchTabs: workbenchTabsApi,

  workbenchWindow: workbenchWindowApi,

  promotionTopics: {
    assetHash: (ref, path) => invokeIpcContract(promotionTopicsIpc.assetHash, ref, path),
    snapshot: (ref, selection) => invokeIpcContract(promotionTopicsIpc.snapshot, ref, selection),
    history: (ref) => invokeIpcContract(promotionTopicsIpc.history, ref),
    command: (root, cmd) => invokeIpcContract(promotionTopicsIpc.command, root, cmd),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
        if (typeof value === 'string' && value.length > 0 && value.length <= 32768) listener(value)
      }
      ipcRenderer.on(promotionTopicsIpcEvents.changed, handler)
      return () => ipcRenderer.removeListener(promotionTopicsIpcEvents.changed, handler)
    },
  } satisfies PromotionTopicsApi,
  scheduledTasks: scheduledTasksApi,
  codexRecovery: {
    scan: (path, ownerKey) => invokeIpcContract(codexRecoveryIpc.scan, path, ownerKey),
    apply: (path, ownerKey, threadIds) =>
      invokeIpcContract(codexRecoveryIpc.apply, path, ownerKey, threadIds),
  } satisfies CodexRecoveryApiContract,

  modelUsage: {
    snapshot: (query) => invokeIpcContract(modelUsageIpc.snapshot, query),
    calls: (query, offset, exclude) =>
      invokeIpcContract(modelUsageIpc.calls, query, offset, exclude),
    setEnabled: (enabled) => invokeIpcContract(modelUsageIpc.setEnabled, enabled),
    classify: (input) => invokeIpcContract(modelUsageIpc.classify, input),
    backfill: (select) => invokeIpcContract(modelUsageIpc.backfill, select),
    importFile: () => invokeIpcContract(modelUsageIpc.importFile),
    exportFile: (input) => invokeIpcContract(modelUsageIpc.exportFile, input),
  } satisfies ModelUsageApiContract,

  mediaProjects: mediaProjectsApi,
  mediaVideo: mediaVideoApi,
  mediaRender: mediaRenderApi,

  update: updateApi,
})
import { codexRecoveryIpc, type CodexRecoveryApiContract } from '../shared/ipc/codex-recovery'
import { modelUsageIpc, type ModelUsageApiContract } from '../shared/ipc/model-usage'
