import { bindIpcParser, bindNoArgsIpc, ipcArgs } from './contract'
import {
  settingsIpc,
  type SettingsOperationResult,
  type SettingsSecretOperationResult,
  type SettingsSyncOperationResult,
  type ClaudeRuntimeProbeOperationResult,
  type ClaudeModelConnectionTestOperationResult,
  type ProxyCoreNodesResult,
  type ProxyCoreOperationResult,
} from './settings'
import {
  parseDeclarativeSettingsFileName,
  parseDownloadDirectoryArgs,
  parseSettingsKey,
  parseSettingsSecretKey,
  parseSettingsSecretValue,
  parseSettingsUpdate,
  parseClaudeRuntimeSelection,
  parseClaudeConnectionInput,
  parseProxyCoreNodeName,
  parseProxyCoreSubscriptionInput,
} from './settings-schema'

const invalidSettingsResult = async (): Promise<SettingsOperationResult> => ({
  success: false,
  error: '设置参数无效',
})
const invalidSyncOperationResult = async (): Promise<SettingsSyncOperationResult> => ({
  success: false,
  error: '不支持的声明式设置文件名',
  diagnostics: {
    workspacePath: null,
    bound: false,
    watching: false,
    files: [],
    issues: [],
  },
})
const invalidSecretResult = async (): Promise<SettingsSecretOperationResult> => ({
  success: false,
  error: '设置参数无效',
})
const invalidRuntimeProbeResult = async (): Promise<ClaudeRuntimeProbeOperationResult> => ({
  success: false,
  error: 'Claude Code 运行时参数无效',
})
const invalidConnectionTestResult =
  async (): Promise<ClaudeModelConnectionTestOperationResult> => ({
    success: false,
    error: 'Claude 模型连接测试参数无效',
  })

const UNKNOWN_PROXY_CORE_STATUS = {
  available: false,
  installedVersion: null,
  runningVersion: null,
  phase: 'stopped' as const,
  subscriptionHost: null,
  mixedPort: null,
  nodeCount: 0,
  selected: null,
  restarts: 0,
}
const invalidProxyCoreResult = async (): Promise<ProxyCoreOperationResult> => ({
  success: false,
  error: '订阅链接参数无效',
  status: UNKNOWN_PROXY_CORE_STATUS,
})
const invalidProxyCoreNodesResult = async (): Promise<ProxyCoreNodesResult> => ({
  success: false,
  error: '节点参数无效',
  selected: null,
  nodes: [],
})

function requireArgs(args: unknown[], count: number, channel: string): void {
  if (args.length !== count) throw new Error(`IPC ${channel} 需要 ${count} 个参数`)
}

export const settingsIpcContracts = {
  chooseDownloadDirectory: bindIpcParser(
    settingsIpc.chooseDownloadDirectory,
    parseDownloadDirectoryArgs,
  ),
  getDownloadLocationStatus: bindIpcParser(
    settingsIpc.getDownloadLocationStatus,
    parseDownloadDirectoryArgs,
  ),
  revealDownloadDirectory: bindIpcParser(
    settingsIpc.revealDownloadDirectory,
    parseDownloadDirectoryArgs,
  ),
  getActiveBrowserAutomationMode: bindNoArgsIpc(settingsIpc.getActiveBrowserAutomationMode),
  getAll: bindNoArgsIpc(settingsIpc.getAll),
  getSyncDiagnostics: bindNoArgsIpc(settingsIpc.getSyncDiagnostics),
  restoreDeclarativeFile: bindIpcParser(
    settingsIpc.restoreDeclarativeFile,
    (args) => {
      requireArgs(args, 1, settingsIpc.restoreDeclarativeFile.channel)
      return ipcArgs(parseDeclarativeSettingsFileName(args[0]))
    },
    invalidSyncOperationResult,
  ),
  reconcileDeclarativeFiles: bindNoArgsIpc(settingsIpc.reconcileDeclarativeFiles),
  getSecretStatus: bindNoArgsIpc(settingsIpc.getSecretStatus),
  set: bindIpcParser(
    settingsIpc.set,
    (args) => {
      requireArgs(args, 1, settingsIpc.set.channel)
      return ipcArgs(parseSettingsUpdate(args[0]))
    },
    invalidSettingsResult,
  ),
  setSecret: bindIpcParser(
    settingsIpc.setSecret,
    (args) => {
      requireArgs(args, 2, settingsIpc.setSecret.channel)
      return ipcArgs(parseSettingsSecretKey(args[0]), parseSettingsSecretValue(args[1]))
    },
    invalidSecretResult,
  ),
  saveClaudeConnection: bindIpcParser(
    settingsIpc.saveClaudeConnection,
    (args) => {
      requireArgs(args, 1, settingsIpc.saveClaudeConnection.channel)
      return ipcArgs(parseClaudeConnectionInput(args[0]))
    },
    invalidSettingsResult,
  ),
  clearSecret: bindIpcParser(
    settingsIpc.clearSecret,
    (args) => {
      requireArgs(args, 1, settingsIpc.clearSecret.channel)
      return ipcArgs(parseSettingsSecretKey(args[0]))
    },
    invalidSecretResult,
  ),
  reset: bindNoArgsIpc(settingsIpc.reset),
  resetKey: bindIpcParser(
    settingsIpc.resetKey,
    (args) => {
      requireArgs(args, 1, settingsIpc.resetKey.channel)
      return ipcArgs(parseSettingsKey(args[0]))
    },
    invalidSettingsResult,
  ),
  detectClaudeCode: bindNoArgsIpc(settingsIpc.detectClaudeCode),
  getClaudeRuntimeStatus: bindNoArgsIpc(settingsIpc.getClaudeRuntimeStatus),
  probeClaudeRuntime: bindIpcParser(
    settingsIpc.probeClaudeRuntime,
    (args) => {
      requireArgs(args, 1, settingsIpc.probeClaudeRuntime.channel)
      return ipcArgs(parseClaudeRuntimeSelection(args[0]))
    },
    invalidRuntimeProbeResult,
  ),
  testClaudeModelConnection: bindIpcParser(
    settingsIpc.testClaudeModelConnection,
    (args) => {
      requireArgs(args, 1, settingsIpc.testClaudeModelConnection.channel)
      return ipcArgs(parseClaudeRuntimeSelection(args[0]))
    },
    invalidConnectionTestResult,
  ),
  getNetworkProxyStatus: bindNoArgsIpc(settingsIpc.getNetworkProxyStatus),
  detectLocalProxy: bindNoArgsIpc(settingsIpc.detectLocalProxy),
  testNetworkProxy: bindNoArgsIpc(settingsIpc.testNetworkProxy),
  getProxyCoreStatus: bindNoArgsIpc(settingsIpc.getProxyCoreStatus),
  saveProxyCoreSubscription: bindIpcParser(
    settingsIpc.saveProxyCoreSubscription,
    (args) => {
      requireArgs(args, 1, settingsIpc.saveProxyCoreSubscription.channel)
      return ipcArgs(parseProxyCoreSubscriptionInput(args[0]))
    },
    invalidProxyCoreResult,
  ),
  clearProxyCoreSubscription: bindNoArgsIpc(settingsIpc.clearProxyCoreSubscription),
  restartProxyCore: bindNoArgsIpc(settingsIpc.restartProxyCore),
  listProxyCoreNodes: bindNoArgsIpc(settingsIpc.listProxyCoreNodes),
  selectProxyCoreNode: bindIpcParser(
    settingsIpc.selectProxyCoreNode,
    (args) => {
      requireArgs(args, 1, settingsIpc.selectProxyCoreNode.channel)
      return ipcArgs(parseProxyCoreNodeName(args[0]))
    },
    invalidProxyCoreNodesResult,
  ),
} as const
