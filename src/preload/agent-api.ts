import { reviewSchema } from '../shared/ai-review'
import { ipcRenderer } from 'electron'
import {
  sessionViewRequestSchema,
  sessionListRequestSchema,
} from '../shared/ipc/agent-session-view'
import { parseAgentOpenSessionRequest } from '../shared/ipc/agent-session-open'
import {
  agentIpc,
  agentIpcEvents,
  agentMcpIpc,
  parseAgentCompleteEvent,
  parseAgentConfirmationRequest,
  parseAgentConfirmationsInvalidated,
  parseAgentErrorEvent,
  parseAgentRunStatusEvent,
  parseAgentExternalRunEvent,
  parseAgentStreamEvent,
  type AgentApiContract,
  type AgentCommandResult,
  type AgentScope,
  type AgentSendMessageInput,
} from '../shared/ipc/agent'
import { invokeIpcContract } from './ipc-contract-client'

function sendMessage(message: AgentSendMessageInput): Promise<AgentCommandResult>
function sendMessage(
  conversationId: string,
  message: AgentSendMessageInput,
): Promise<AgentCommandResult>
function sendMessage(
  conversationIdOrMessage: string | AgentSendMessageInput,
  maybeMessage?: AgentSendMessageInput,
): Promise<AgentCommandResult> {
  return maybeMessage === undefined
    ? invokeIpcContract(agentIpc.sendMessage, conversationIdOrMessage)
    : invokeIpcContract(agentIpc.sendMessage, conversationIdOrMessage as string, maybeMessage)
}

function setScope(scope: AgentScope): Promise<boolean>
function setScope(conversationId: string, scope: AgentScope): Promise<boolean>
function setScope(
  conversationIdOrScope: string | AgentScope,
  maybeScope?: AgentScope,
): Promise<boolean> {
  return maybeScope === undefined
    ? invokeIpcContract(agentIpc.setScope, conversationIdOrScope as AgentScope)
    : invokeIpcContract(agentIpc.setScope, conversationIdOrScope as string, maybeScope)
}

export const agentApi: AgentApiContract = {
  saveMessageImages: (conversationId, images) =>
    invokeIpcContract(agentIpc.saveMessageImages, conversationId, images),
  readMessageImage: (conversationId, assetId) =>
    invokeIpcContract(agentIpc.readMessageImage, conversationId, assetId),
  getInterruptedDelegations: (id) => invokeIpcContract(agentIpc.getInterruptedDelegations, id),
  dismissInterruptedDelegations: (id, ids) =>
    invokeIpcContract(agentIpc.dismissInterruptedDelegations, id, ids),
  sendMessage,
  branchConversation: (id, input) => invokeIpcContract(agentIpc.branchConversation, id, input),
  handoff: (id, input) => invokeIpcContract(agentIpc.handoff, id, input),
  supplement: (conversationId, input) =>
    invokeIpcContract(agentIpc.supplement, conversationId, input),
  abort: (conversationId, runId) => invokeIpcContract(agentIpc.abort, conversationId, runId),
  getStatus: (conversationId) => invokeIpcContract(agentIpc.getStatus, conversationId),
  getRunStatus: (conversationId, runId) =>
    invokeIpcContract(agentIpc.getRunStatus, conversationId, runId),
  getContextUsage: (conversationId?: string) =>
    invokeIpcContract(agentIpc.getContextUsage, conversationId),
  compactConversation: (conversationId, payload) =>
    invokeIpcContract(agentIpc.compactConversation, conversationId, payload),
  setScope,
  getScope: (conversationId) => invokeIpcContract(agentIpc.getScope, conversationId),
  resetSession: (conversationId) => invokeIpcContract(agentIpc.resetSession, conversationId),
  restoreConversation: (
    conversationId,
    sessionId,
    configuration,
    sessionCompatibilityFingerprint,
    skills,
    runtimeBinding,
    workspaceRef,
  ) =>
    invokeIpcContract(
      agentIpc.restoreConversation,
      conversationId,
      sessionId,
      configuration,
      sessionCompatibilityFingerprint,
      skills,
      runtimeBinding,
      workspaceRef,
    ),
  listRoles: () => invokeIpcContract(agentIpc.listRoles),
  createRole: (draft) => invokeIpcContract(agentIpc.createRole, draft),
  updateRole: (roleId, baseVersion, draft) =>
    invokeIpcContract(agentIpc.updateRole, roleId, baseVersion, draft),
  copyRole: (ref) => invokeIpcContract(agentIpc.copyRole, ref),
  setRoleArchived: (roleId, archived) =>
    invokeIpcContract(agentIpc.setRoleArchived, roleId, archived),
  exportRole: (ref, parentDirectory) =>
    invokeIpcContract(agentIpc.exportRole, ref, parentDirectory),
  previewImportRole: (roleJsonPath) => invokeIpcContract(agentIpc.previewImportRole, roleJsonPath),
  commitImportRole: (token, decision) =>
    invokeIpcContract(agentIpc.commitImportRole, token, decision),
  installSkill: (skillId: string) => invokeIpcContract(agentIpc.installSkill, skillId),
  listSkills: () => invokeIpcContract(agentIpc.listSkills),
  listCommands: (conversationId?: string) =>
    invokeIpcContract(agentIpc.listCommands, conversationId),
  listModels: (runtimeKey, options) => invokeIpcContract(agentIpc.listModels, runtimeKey, options),
  closeConversation: (conversationId) =>
    invokeIpcContract(agentIpc.closeConversation, conversationId),
  onStreamEvent: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const data = parseAgentStreamEvent(value)
      if (data) callback(data)
    }
    ipcRenderer.on(agentIpcEvents.stream, listener)
    return () => ipcRenderer.removeListener(agentIpcEvents.stream, listener)
  },
  onComplete: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const data = parseAgentCompleteEvent(value)
      if (data) callback(data)
    }
    ipcRenderer.on(agentIpcEvents.complete, listener)
    return () => ipcRenderer.removeListener(agentIpcEvents.complete, listener)
  },
  onError: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const data = parseAgentErrorEvent(value)
      if (data) callback(data)
    }
    ipcRenderer.on(agentIpcEvents.error, listener)
    return () => ipcRenderer.removeListener(agentIpcEvents.error, listener)
  },
  onRunStatus: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const data = parseAgentRunStatusEvent(value)
      if (data) callback(data)
    }
    ipcRenderer.on(agentIpcEvents.runStatus, listener)
    return () => ipcRenderer.removeListener(agentIpcEvents.runStatus, listener)
  },
  onExternalRun: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const data = parseAgentExternalRunEvent(value)
      if (data) callback(data)
    }
    ipcRenderer.on(agentIpcEvents.externalRun, listener)
    return () => ipcRenderer.removeListener(agentIpcEvents.externalRun, listener)
  },
  getCapabilities: () => invokeIpcContract(agentIpc.getCapabilities),
  requestPromptSuggestion: (input) => invokeIpcContract(agentIpc.requestPromptSuggestion, input),
  cancelPromptSuggestion: (requestId) =>
    invokeIpcContract(agentIpc.cancelPromptSuggestion, requestId),
  probeRuntime: () => invokeIpcContract(agentIpc.probeRuntime),
  listToolModules: () => invokeIpcContract(agentIpc.listToolModules),
  setToolModuleEnabled: (moduleId, enabled) =>
    invokeIpcContract(agentIpc.setToolModuleEnabled, moduleId, enabled),
  onRequestConfirmation: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const data = parseAgentConfirmationRequest(value)
      if (data) callback(data)
    }
    ipcRenderer.on(agentIpcEvents.requestConfirmation, listener)
    return () => ipcRenderer.removeListener(agentIpcEvents.requestConfirmation, listener)
  },
  onConfirmationsInvalidated: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const data = parseAgentConfirmationsInvalidated(value)
      if (data) callback(data)
    }
    ipcRenderer.on(agentIpcEvents.confirmationsInvalidated, listener)
    return () => ipcRenderer.removeListener(agentIpcEvents.confirmationsInvalidated, listener)
  },
  resolveToolConfirmation: (id, approved, alwaysAllow) =>
    invokeIpcContract(agentIpc.resolveToolConfirmation, id, approved, alwaysAllow),
  onSessionViewRequest: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const request = sessionViewRequestSchema.safeParse(value)
      if (request.success) callback(request.data)
    }
    ipcRenderer.on(agentIpcEvents.sessionViewRequest, listener)
    return () => ipcRenderer.removeListener(agentIpcEvents.sessionViewRequest, listener)
  },
  resolveSessionView: (response) => invokeIpcContract(agentIpc.resolveSessionView, response),
  onSessionListRequest: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const request = sessionListRequestSchema.safeParse(value)
      if (request.success) callback(request.data)
    }
    ipcRenderer.on(agentIpcEvents.sessionListRequest, listener)
    return () => ipcRenderer.removeListener(agentIpcEvents.sessionListRequest, listener)
  },
  resolveSessionList: (response) => invokeIpcContract(agentIpc.resolveSessionList, response),
  onOpenSessionRequest: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const data = parseAgentOpenSessionRequest(value)
      if (data) callback(data)
    }
    ipcRenderer.on(agentIpcEvents.openSessionRequest, listener)
    return () => ipcRenderer.removeListener(agentIpcEvents.openSessionRequest, listener)
  },
  resolveOpenSession: (response) => invokeIpcContract(agentIpc.resolveOpenSession, response),
  listReviews: async () =>
    reviewSchema
      .array()
      .max(500)
      .parse(await invokeIpcContract(agentIpc.listReviews)),
  onReviewsChanged: (callback) => {
    const listener = (_: unknown, value: unknown) => {
      if (value === true) callback()
    }
    ipcRenderer.on(agentIpcEvents.reviewsChanged, listener)
    return () => ipcRenderer.removeListener(agentIpcEvents.reviewsChanged, listener)
  },
  getPermissionMode: () => invokeIpcContract(agentIpc.getPermissionMode),
  setPermissionMode: (mode) => invokeIpcContract(agentIpc.setPermissionMode, mode),
  mcpDirectory: (input) => invokeIpcContract(agentMcpIpc.directory, input),
  listMcpServers: () => invokeIpcContract(agentMcpIpc.listServers),
  addMcpServer: (server) => invokeIpcContract(agentMcpIpc.addServer, server),
  removeMcpServer: (name) => invokeIpcContract(agentMcpIpc.removeServer, name),
  updateMcpServer: (name, updates) => invokeIpcContract(agentMcpIpc.updateServer, name, updates),
  copyMcpServer: (name, newName) => invokeIpcContract(agentMcpIpc.copyServer, name, newName),
  reloadMcpConfig: () => invokeIpcContract(agentMcpIpc.reloadConfig),
}
