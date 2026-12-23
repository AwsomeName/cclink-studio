import { gitIpc, type GitApiContract } from '../shared/git'
import { invokeIpcContract } from './ipc-contract-client'

export const gitApi: GitApiContract = {
  readRemote: (input) => invokeIpcContract(gitIpc.readRemote, input),
  shareWorkspaceSettings: (path) => invokeIpcContract(gitIpc.shareWorkspaceSettings, path),
  transfer: (input) => invokeIpcContract(gitIpc.transfer, input),
  getSnapshot: (workspacePath) => invokeIpcContract(gitIpc.getSnapshot, workspacePath),
  getDiff: (input) => invokeIpcContract(gitIpc.getDiff, input),
  commit: (input) => invokeIpcContract(gitIpc.commit, input),
  sync: (input) => invokeIpcContract(gitIpc.sync, input),
  push: (input) => invokeIpcContract(gitIpc.push, input),
  previewProjectSync: (path) => invokeIpcContract(gitIpc.previewProjectSync, path),
  listSyncEvents: (path) => invokeIpcContract(gitIpc.listSyncEvents, path),
  recordSyncSkip: (input) => invokeIpcContract(gitIpc.recordSyncSkip, input),
  getSyncPrefs: (path) => invokeIpcContract(gitIpc.getSyncPrefs, path),
  previewDiaryRepository: (input) => invokeIpcContract(gitIpc.previewDiaryRepository, input),
  getPersonalSpaceSyncStatus: (path) => invokeIpcContract(gitIpc.getPersonalSpaceSyncStatus, path),
  setSyncPrefs: (path, prefs) => invokeIpcContract(gitIpc.setSyncPrefs, path, prefs),
}
