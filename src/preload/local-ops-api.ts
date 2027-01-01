import { ipcRenderer } from 'electron'
import { cadIpc, type CadApiContract } from '../shared/ipc/cad'
import { gitBackupIpc, type GitBackupApiContract } from '../shared/ipc/git-backup'
import { hardwareIpc, type HardwareApiContract } from '../shared/ipc/hardware'
import { projectOpsIpc, type ProjectOpsApiContract } from '../shared/ipc/project-ops'
import {
  parseWorkspaceStateFlushRequest,
  workspaceStateIpc,
  workspaceStateIpcEvents,
  type WorkspaceStateApiContract,
} from '../shared/ipc/workspace-state'
import { acceptWorkspaceReceipt, invokeIpcContract } from './ipc-contract-client'

export const projectOpsApi: ProjectOpsApiContract = {
  getAccounts: (workspacePath) => invokeIpcContract(projectOpsIpc.getAccounts, workspacePath),
  createAccountsTemplate: (workspacePath) =>
    invokeIpcContract(projectOpsIpc.createAccountsTemplate, workspacePath),
  createCopyDraft: (workspacePath, input) =>
    invokeIpcContract(projectOpsIpc.createCopyDraft, workspacePath, input),
  appendPublicationRecord: (workspacePath, input) =>
    invokeIpcContract(projectOpsIpc.appendPublicationRecord, workspacePath, input),
}

export const gitBackupApi: GitBackupApiContract = {
  getAccountStatus: () => invokeIpcContract(gitBackupIpc.getAccountStatus),
  saveAccount: (input) => invokeIpcContract(gitBackupIpc.saveAccount, input),
  clearAccount: () => invokeIpcContract(gitBackupIpc.clearAccount),
  testAccount: (input) => invokeIpcContract(gitBackupIpc.testAccount, input),
  getProjectStatus: (workspacePath) =>
    invokeIpcContract(gitBackupIpc.getProjectStatus, workspacePath),
  backup: (input) => invokeIpcContract(gitBackupIpc.backup, input),
  checkPrivateRepository: (url) => invokeIpcContract(gitBackupIpc.checkPrivateRepository, url),
  createPrivateRepository: (name, exclusive, expectedAccount) =>
    invokeIpcContract(gitBackupIpc.createPrivateRepository, name, exclusive, expectedAccount),
  listPrivateRepositories: () => invokeIpcContract(gitBackupIpc.listPrivateRepositories),
}

export const hardwareApi: HardwareApiContract = {
  scanWorkspace: (workspacePath) => invokeIpcContract(hardwareIpc.scanWorkspace, workspacePath),
  inspectProductionPackage: (workspacePath) =>
    invokeIpcContract(hardwareIpc.inspectProductionPackage, workspacePath),
  prepareFpcShapeContext: (workspacePath) =>
    invokeIpcContract(hardwareIpc.prepareFpcShapeContext, workspacePath),
  readGerberLayerPreview: (workspacePath, packagePath, entry) =>
    invokeIpcContract(hardwareIpc.readGerberLayerPreview, workspacePath, packagePath, entry),
  readGerberLayerGeometry: (workspacePath, packagePath, entry) =>
    invokeIpcContract(hardwareIpc.readGerberLayerGeometry, workspacePath, packagePath, entry),
  writeProductionReportMarkdown: (workspacePath) =>
    invokeIpcContract(hardwareIpc.writeProductionReportMarkdown, workspacePath),
}

export const cadApi: CadApiContract = {
  designStep: (input) => invokeIpcContract(cadIpc.designStep, input),
  getBackendStatus: () => invokeIpcContract(cadIpc.getBackendStatus),
  getModelSupport: (inputPath) => invokeIpcContract(cadIpc.getModelSupport, inputPath),
  inspectModel: (inputPath) => invokeIpcContract(cadIpc.inspectModel, inputPath),
  getCacheStatus: () => invokeIpcContract(cadIpc.getCacheStatus),
  clearCache: () => invokeIpcContract(cadIpc.clearCache),
  convertModel: (request) => invokeIpcContract(cadIpc.convertModel, request),
  readPreview: (previewRef) => invokeIpcContract(cadIpc.readPreview, previewRef),
  listParts: () => invokeIpcContract(cadIpc.listParts),
  getPart: (partDir) => invokeIpcContract(cadIpc.getPart, partDir),
  setPartCurrentVersion: (partDir, versionId) =>
    invokeIpcContract(cadIpc.setPartCurrentVersion, partDir, versionId),
  createPart: (name) => invokeIpcContract(cadIpc.createPart, name),
  listLegacyPartGroups: () => invokeIpcContract(cadIpc.listLegacyPartGroups),
  adoptLegacyPartGroup: (rootId, name) =>
    invokeIpcContract(cadIpc.adoptLegacyPartGroup, rootId, name),
}

export const workspaceStateApi: WorkspaceStateApiContract = {
  inspectArchived: (generation, owner, ids) =>
    invokeIpcContract(workspaceStateIpc.inspectArchived, generation, owner, ids),
  draftRemoteHome: (ref, id) => invokeIpcContract(workspaceStateIpc.draftRemoteHome, ref, id),
  homeFile: (path, request) => invokeIpcContract(workspaceStateIpc.homeFile, path, request),
  memory: (path, request) => invokeIpcContract(workspaceStateIpc.memory, path, request),
  generateBrief: (path, id) => invokeIpcContract(workspaceStateIpc.generateBrief, path, id),
  cancelBrief: (id) => invokeIpcContract(workspaceStateIpc.cancelBrief, id),
  onBriefChanged: (callback) => {
    const listener = (_event: unknown, path: unknown) => {
      if (typeof path === 'string' && path.length <= 4096) callback(path)
    }
    ipcRenderer.on(workspaceStateIpcEvents.briefChanged, listener)
    return () => {
      ipcRenderer.removeListener(workspaceStateIpcEvents.briefChanged, listener)
    }
  },
  getBrief: (path) => invokeIpcContract(workspaceStateIpc.getBrief, path),
  saveBrief: (input) => invokeIpcContract(workspaceStateIpc.saveBrief, input),
  getSettings: (path) => invokeIpcContract(workspaceStateIpc.getSettings, path),
  saveSettings: (input) => invokeIpcContract(workspaceStateIpc.saveSettings, input),
  inspectWorkspaceEntry: (path) => invokeIpcContract(workspaceStateIpc.inspectWorkspaceEntry, path),
  previewWorkspaceDestination: (parent, name) =>
    invokeIpcContract(workspaceStateIpc.previewWorkspaceDestination, parent, name),
  createWorkspace: (input) => invokeIpcContract(workspaceStateIpc.createWorkspace, input),
  diaryDocument: (input) => invokeIpcContract(workspaceStateIpc.diaryDocument, input),
  verifyLocalIdentity: (path, id) =>
    invokeIpcContract(workspaceStateIpc.verifyLocalIdentity, path, id),
  hubJournal: (input) => invokeIpcContract(workspaceStateIpc.hubJournal, input),
  hubDocument: (input) => invokeIpcContract(workspaceStateIpc.hubDocument, input),
  hubImage: (input) => invokeIpcContract(workspaceStateIpc.hubImage, input),
  hubOverview: (action) => invokeIpcContract(workspaceStateIpc.hubOverview, action),
  getFixedSpaces: () => invokeIpcContract(workspaceStateIpc.getFixedSpaces),
  inspectDiaryImport: (path) => invokeIpcContract(workspaceStateIpc.inspectDiaryImport, path),
  importDiaryHistory: (preview) => invokeIpcContract(workspaceStateIpc.importDiaryHistory, preview),
  listDiaryChanges: (path) => invokeIpcContract(workspaceStateIpc.listDiaryChanges, path),
  undoDiaryChange: (id) => invokeIpcContract(workspaceStateIpc.undoDiaryChange, id),
  describeDefaultPersonalSpace: () =>
    invokeIpcContract(workspaceStateIpc.describeDefaultPersonalSpace),
  initializePersonalSpace: () => invokeIpcContract(workspaceStateIpc.initializePersonalSpace),
  ensurePersonalSpace: () => invokeIpcContract(workspaceStateIpc.ensurePersonalSpace),
  saveCompanyGit: (path, policy) =>
    invokeIpcContract(workspaceStateIpc.saveCompanyGit, path, policy),
  inspectCompanyGit: (path) => invokeIpcContract(workspaceStateIpc.inspectCompanyGit, path),
  inspectCompanySpace: (path) => invokeIpcContract(workspaceStateIpc.inspectCompanySpace, path),
  prepareCompanySpace: (input) => invokeIpcContract(workspaceStateIpc.prepareCompanySpace, input),
  resolveFixedSpace: (role) => invokeIpcContract(workspaceStateIpc.resolveFixedSpace, role),
  getDefaultWorkspace: () => invokeIpcContract(workspaceStateIpc.getDefaultWorkspace),
  ensureDefaultWorkspace: () => invokeIpcContract(workspaceStateIpc.ensureDefaultWorkspace),
  resolveLocalWorkspace: (workspacePath) =>
    invokeIpcContract(workspaceStateIpc.resolveLocalWorkspace, workspacePath),
  getActivation: async (id) => {
    const result = await invokeIpcContract(workspaceStateIpc.getActivation, id)
    if (id && result.requestId === id) acceptWorkspaceReceipt(result.generation)
    return result
  },
  setActiveLocalWorkspace: async (workspacePath, intent, request) => {
    // Startup and packaged self-checks have no renderer projection yet.
    if (!request) {
      const { ref, generation } = await invokeIpcContract(
        workspaceStateIpc.getActivation,
        undefined,
      )
      request = { requestId: crypto.randomUUID(), expected: { ref, generation } }
    }
    const result = await invokeIpcContract(
      workspaceStateIpc.setActiveLocalWorkspace,
      workspacePath,
      intent,
      request,
    )
    if (result.success && result.activeWorkspace)
      acceptWorkspaceReceipt(result.activeWorkspace.generation)
    return result
  },
  get: async (workspacePath, ownerKey, known, liveIds) => {
    const snapshot = await invokeIpcContract(
      workspaceStateIpc.get,
      workspacePath,
      ownerKey,
      known,
      liveIds,
    )
    const read = snapshot.conversationRead
    if (!read) return snapshot
    delete snapshot.conversationRead
    const slots = new Map<string, string>()
    for (let sequence = 0; ; sequence++) {
      const batch = await invokeIpcContract(
        workspaceStateIpc.readConversationChunk,
        read.token,
        sequence,
      )
      for (const { index, text } of batch.parts) {
        const key = read.token + ':' + index
        slots.set(key, (slots.get(key) ?? '') + text)
      }
      if (batch.last) break
    }
    if (slots.size !== read.count) throw Error('会话读取不完整')
    const stack: unknown[] = [snapshot.sections.agentConversations]
    while (stack.length) {
      const obj = stack.pop()
      if (!obj || typeof obj !== 'object') continue
      for (const [key, value] of Object.entries(obj)) {
        if (typeof value === 'string' && slots.has(value)) {
          ;(obj as Record<string, unknown>)[key] = slots.get(value)
          slots.delete(value)
        } else if (value && typeof value === 'object') stack.push(value)
      }
    }
    if (slots.size) throw Error('会话字段不匹配')
    return snapshot
  },
  setSection: (workspacePath, section, value, ownerKey, options) =>
    invokeIpcContract(
      workspaceStateIpc.setSection,
      workspacePath,
      section,
      value,
      ownerKey,
      options,
    ),
  saveConversationChunk: (workspacePath, ownerKey, chunk, options) =>
    invokeIpcContract(
      workspaceStateIpc.saveConversationChunk,
      workspacePath,
      ownerKey,
      chunk,
      options,
    ),
  clear: (workspacePath, ownerKey) =>
    invokeIpcContract(workspaceStateIpc.clear, workspacePath, ownerKey),
  backgroundWork: (input) => invokeIpcContract(workspaceStateIpc.backgroundWork, input),
  listLocalWorkspaces: (ownerKey) =>
    invokeIpcContract(workspaceStateIpc.listLocalWorkspaces, ownerKey),
  diagnostics: () => invokeIpcContract(workspaceStateIpc.diagnostics),
  onFlushRequest: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const requestId = parseWorkspaceStateFlushRequest(value)
      if (requestId) callback(requestId)
    }
    ipcRenderer.on(workspaceStateIpcEvents.flushRequest, listener)
    return () => ipcRenderer.removeListener(workspaceStateIpcEvents.flushRequest, listener)
  },
  acknowledgeFlush: (acknowledgement) =>
    ipcRenderer.send(workspaceStateIpcEvents.flushAcknowledged, acknowledgement),
}
