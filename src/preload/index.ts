import { botSupervisorApi } from './bot-supervisor-api'
import './native-edit'
import {
  promotionTopicsIpcEvents,
  promotionTopicsIpc,
  type PromotionTopicsApi,
} from '../shared/promotion-topics'
import { cloudServicesIpc, type CloudServicesApi } from '../shared/ipc/cloud-services'
import type { PlanVersion } from '../shared/owner/affair'
import {
  ownerDirectoryIpc,
  ownerDirectoryIpcEvents,
  parseOwnerDirectoryChangedEvent,
} from '../shared/ipc/owner-directory'
import { ownerResearchIpc } from '../shared/ipc/owner-research'
import { ownerSourceIpc } from '../shared/ipc/owner-source'
import { ownerWebIpc } from '../shared/ipc/owner-web'
import { ownerPreferencesIpc } from '../shared/ipc/owner-preferences'
import {
  ownerProfileIpc,
  ownerProfileIpcEvents,
  parseOwnerProfileChanged,
} from '../shared/ipc/owner-profile'
import {
  ownerMemoryIpc,
  ownerMemoryIpcEvents,
  parseMemoryOwnerId,
} from '../shared/ipc/owner-memory'
import {
  ownerRuntimeIpc,
  ownerRuntimeIpcEvents,
  parseOwnerRuntimeState,
} from '../shared/ipc/owner-runtime'
import { contextBridge, ipcRenderer } from 'electron'
import { hostsApi } from './hosts-api'
import { desktopApi } from './remote-desktop-api'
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
import { techDailyApi } from './techdaily-api'
import { dietApi } from './diet-api'
import { personalAppApi } from './personal-app-api'
import { personalizationApi } from './personalization-api'
import { cclinkAgentHostApi } from './cclink-agent-host-api'
import { workTaskApi } from './work-task-api'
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
  getDraft: (input) => invokeIpcContract(remoteIpc.getDraft, input),
  saveDraft: (draft) => invokeIpcContract(remoteIpc.saveDraft, draft),
  deleteDraft: (input) => invokeIpcContract(remoteIpc.deleteDraft, input),
  deleteDraftPrefix: (input) => invokeIpcContract(remoteIpc.deleteDraftPrefix, input),
  rebaseDraftPrefix: (input) => invokeIpcContract(remoteIpc.rebaseDraftPrefix, input),
}

const cloudServicesApi: CloudServicesApi = {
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
  },

  // Agent
  agent: agentApi,

  cloudServices: cloudServicesApi,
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
  remoteDesktop: desktopApi,
  hosts: hostsApi,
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
  techDaily: techDailyApi,
  diet: dietApi,
  botSupervisor: botSupervisorApi,
  workTask: workTaskApi,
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
  ownerDirectories: {
    list: () => invokeIpcContract(ownerDirectoryIpc.list),
    get: (id: string) => invokeIpcContract(ownerDirectoryIpc.get, id),
    save: (a: import('../shared/owner/affair').Affair, revision: number) =>
      invokeIpcContract(ownerDirectoryIpc.save, a, revision),
    pickWriteDirectory: (id: string) => invokeIpcContract(ownerDirectoryIpc.pickWriteDirectory, id),
    confirm: (id: string, revision: PlanVersion) =>
      invokeIpcContract(ownerDirectoryIpc.confirm, id, revision),
    editPlan: (
      id: string,
      revision: number,
      planEditStamp: string,
      edit: import('../shared/owner/desk-revision').BoardEdit,
    ) => invokeIpcContract(ownerDirectoryIpc.editPlan, id, revision, planEditStamp, edit),
    decideDeskRevision: (id: string, proposal: string, revision: PlanVersion, accept: boolean) =>
      invokeIpcContract(ownerDirectoryIpc.decideDeskRevision, id, proposal, revision, accept),
    amend: (id: string, revision: PlanVersion, accept?: boolean) =>
      invokeIpcContract(ownerDirectoryIpc.amend, id, revision, accept),
    upgrade: (id: string, revision: number) =>
      invokeIpcContract(ownerDirectoryIpc.upgrade, id, revision),
    retry: (id: string) => invokeIpcContract(ownerDirectoryIpc.retry, id),
    onChanged: (callback: (affairId: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
        const id = parseOwnerDirectoryChangedEvent(value)
        if (id) callback(id)
      }
      ipcRenderer.on(ownerDirectoryIpcEvents.changed, handler)
      return () => ipcRenderer.removeListener(ownerDirectoryIpcEvents.changed, handler)
    },
    setPaused: (id: string, reason: string | null) =>
      invokeIpcContract(ownerDirectoryIpc.setPaused, id, reason),
    assign: (id: string, ownerId: string, revision: number) =>
      invokeIpcContract(ownerDirectoryIpc.assign, id, ownerId, revision),
    setAgentPin: (
      id: string,
      type: import('../shared/ipc/owner-preferences').OwnerWorkType,
      slot: string | null,
    ) => invokeIpcContract(ownerDirectoryIpc.setAgentPin, id, type, slot),
    reveal: (id: string) => invokeIpcContract(ownerDirectoryIpc.reveal, id),
    preview: (id: string, name: string) => invokeIpcContract(ownerDirectoryIpc.preview, id, name),
  },
  ownerProfiles: {
    onChanged: (callback: (id: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, raw: unknown) => {
        const id = parseOwnerProfileChanged(raw)
        if (id) callback(id)
      }
      ipcRenderer.on(ownerProfileIpcEvents.changed, handler)
      return () => ipcRenderer.removeListener(ownerProfileIpcEvents.changed, handler)
    },
    delete: (id: string, confirmed: boolean) =>
      invokeIpcContract(ownerProfileIpc.delete, id, confirmed),
    deleted: () => invokeIpcContract(ownerProfileIpc.deleted),
    restore: (id: string) => invokeIpcContract(ownerProfileIpc.restore, id),
    resolveBlocker: (id: string, affair: string, revision: number, target: string | null) =>
      invokeIpcContract(ownerProfileIpc.resolveBlocker, id, affair, revision, target),
    deskRuntime: (id: string) => invokeIpcContract(ownerProfileIpc.deskRuntime, id),
    sandboxStatus: () => invokeIpcContract(ownerProfileIpc.sandboxStatus),
    list: () => invokeIpcContract(ownerProfileIpc.list),
    locateHomes: () => invokeIpcContract(ownerProfileIpc.locateHomes),
    deskPath: (id: string) => invokeIpcContract(ownerProfileIpc.deskPath, id),
    create: (input: import('../shared/owner/profile').OwnerCreateInput) =>
      invokeIpcContract(ownerProfileIpc.create, input),
    update: (id: string, input: import('../shared/owner/profile').OwnerProfileInput) =>
      invokeIpcContract(ownerProfileIpc.update, id, input),
    setSetting: (id: string, change: import('../shared/owner/overrides').BotSettingChange) =>
      invokeIpcContract(ownerProfileIpc.setSetting, id, change),
    setStatus: (id: string, status: 'active' | 'disabled') =>
      invokeIpcContract(ownerProfileIpc.setStatus, id, status),
    reveal: (id: string) => invokeIpcContract(ownerProfileIpc.reveal, id),
    description: (id: string) => invokeIpcContract(ownerProfileIpc.description, id),
    descriptionSnapshot: (id: string) => invokeIpcContract(ownerProfileIpc.descriptionSnapshot, id),
    saveDescription: (id: string, content: string, expectedHash: string) =>
      invokeIpcContract(ownerProfileIpc.saveDescription, id, content, expectedHash),
  },
  ownerRuntime: {
    snapshot: () => invokeIpcContract(ownerRuntimeIpc.snapshot),
    converse: (id: string, text: string, retryId: string | null) =>
      invokeIpcContract(ownerRuntimeIpc.converse, id, text, retryId),
    research: (id: string, reassign: boolean, partial: boolean) =>
      invokeIpcContract(ownerRuntimeIpc.research, id, reassign, partial),
    confirmResearch: (id: string, revision?: PlanVersion) =>
      invokeIpcContract(ownerRuntimeIpc.confirmResearch, id, revision),
    grantSkip: (id: string, skipId: string) =>
      invokeIpcContract(ownerRuntimeIpc.grantSkip, id, skipId),
    declineSkip: (id: string, skipId: string) =>
      invokeIpcContract(ownerRuntimeIpc.declineSkip, id, skipId),
    proposeSources: (id: string) => invokeIpcContract(ownerRuntimeIpc.proposeSources, id),
    withdrawProposal: (id: string, revision?: PlanVersion) =>
      invokeIpcContract(ownerRuntimeIpc.withdrawProposal, id, revision),
    confirmAmendment: (id: string, revision?: PlanVersion) =>
      invokeIpcContract(ownerRuntimeIpc.confirmAmendment, id, revision),
    deliverPartial: (id: string) => invokeIpcContract(ownerRuntimeIpc.deliverPartial, id),
    continueSameSources: (id: string) => invokeIpcContract(ownerRuntimeIpc.continueSameSources, id),
    withdrawStep: (decisionId: string) =>
      invokeIpcContract(ownerRuntimeIpc.withdrawStep, decisionId),
    dispatchNow: (decisionId: string) => invokeIpcContract(ownerRuntimeIpc.dispatchNow, decisionId),
    onState: (
      callback: (state: import('../shared/owner/research-work-core').OwnerWorkSnapshot) => void,
    ) => {
      const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
        const state = parseOwnerRuntimeState(value)
        if (state) callback(state)
      }
      ipcRenderer.on(ownerRuntimeIpcEvents.state, handler)
      return () => ipcRenderer.removeListener(ownerRuntimeIpcEvents.state, handler)
    },
  },
  ownerMemory: {
    addRule: (id: string, text: string) => invokeIpcContract(ownerMemoryIpc.addRule, id, text),
    tidy: (id: string) => invokeIpcContract(ownerMemoryIpc.tidy, id),
    decideTidy: (id: string, token: string, entries: string[], accept: boolean) =>
      invokeIpcContract(ownerMemoryIpc.decideTidy, id, token, entries, accept),
    onChanged: (callback: (id: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
        const id = parseMemoryOwnerId(value)
        if (id) callback(id)
      }
      ipcRenderer.on(ownerMemoryIpcEvents.changed, handler)
      return () => ipcRenderer.removeListener(ownerMemoryIpcEvents.changed, handler)
    },
    list: (ownerId: string) => invokeIpcContract(ownerMemoryIpc.list, ownerId),
    propose: (ownerId: string, proposal: import('../shared/owner/memory').MemoryProposal) =>
      invokeIpcContract(ownerMemoryIpc.propose, ownerId, proposal),
    confirm: (ownerId: string, id: string, text: string | null) =>
      invokeIpcContract(ownerMemoryIpc.confirm, ownerId, id, text),
    remove: (ownerId: string, id: string) => invokeIpcContract(ownerMemoryIpc.remove, ownerId, id),
    inject: (ownerId: string, query: string) =>
      invokeIpcContract(ownerMemoryIpc.inject, ownerId, query),
  },
  ownerPreferences: {
    get: () => invokeIpcContract(ownerPreferencesIpc.get),
    register: (purpose: 'reference') => invokeIpcContract(ownerPreferencesIpc.register, purpose),
    remove: (id: string) => invokeIpcContract(ownerPreferencesIpc.remove, id),
    update: (change: import('../shared/ipc/owner-preferences').OwnerPreferenceUpdate) =>
      invokeIpcContract(ownerPreferencesIpc.update, change),
  },
  ownerWeb: {
    status: () => invokeIpcContract(ownerWebIpc.status),
    search: (id: string, query: string) => invokeIpcContract(ownerWebIpc.search, id, query),
    fetch: (id: string, url: string, anchor: string) =>
      invokeIpcContract(ownerWebIpc.fetch, id, url, anchor),
    more: (id: string, conversationId: string, used: number, limit: number) =>
      invokeIpcContract(ownerWebIpc.more, id, conversationId, used, limit),
  },
  ownerSources: {
    list: (id: string) => invokeIpcContract(ownerSourceIpc.list, id),
    prepare: (id: string, rootId: string | null) =>
      invokeIpcContract(ownerSourceIpc.prepare, id, rootId),
    confirm: (id: string, token: string, planOnly?: boolean) =>
      invokeIpcContract(ownerSourceIpc.confirm, id, token, planOnly),
    revoke: (id: string, grantId: string) => invokeIpcContract(ownerSourceIpc.revoke, id, grantId),
    entries: (id: string, grantId: string, rel: string) =>
      invokeIpcContract(ownerSourceIpc.entries, id, grantId, rel),
    read: (id: string, grantId: string, rel: string) =>
      invokeIpcContract(ownerSourceIpc.read, id, grantId, rel),
    find: (id: string, grantId: string, terms: string[]) =>
      invokeIpcContract(ownerSourceIpc.find, id, grantId, terms),
    excerpt: (id: string, grantId: string, rel: string, anchor: string) =>
      invokeIpcContract(ownerSourceIpc.excerpt, id, grantId, rel, anchor),
    requestFile: (id: string, conversationId: string, path: string) =>
      invokeIpcContract(ownerSourceIpc.requestFile, id, conversationId, path),
    grantFile: (id: string, path: string) => invokeIpcContract(ownerSourceIpc.grantFile, id, path),
    fileExcerpt: (id: string, grantId: string, anchor: string) =>
      invokeIpcContract(ownerSourceIpc.fileExcerpt, id, grantId, anchor),
  },
  ownerResearch: {
    selectAgent: (
      type?: import('../shared/ipc/owner-preferences').OwnerWorkType,
      pinned?: string | null,
      ownerId?: string,
    ) => invokeIpcContract(ownerResearchIpc.selectAgent, type ?? null, pinned ?? null, ownerId),
    findPaths: (repo: string, terms: string[], ref: string) =>
      invokeIpcContract(ownerResearchIpc.findPaths, repo, terms, ref),
    readFile: (repo: string, path: string, anchor: string, ref: string) =>
      invokeIpcContract(ownerResearchIpc.readFile, repo, path, anchor, ref),
    readReadme: (repo: string) => invokeIpcContract(ownerResearchIpc.readReadme, repo),
  },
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
