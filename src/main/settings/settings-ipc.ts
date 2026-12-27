/**
 * SettingsIPC — 设置 IPC 处理器
 *
 * 提供 3 个 IPC channel：
 * - settings:getAll  — 获取所有设置
 * - settings:set     — 更新部分设置（立即持久化 + 实时生效）
 * - settings:reset   — 恢复默认设置
 */

import { agentRuntimeBindingsEqual } from '../../shared/agent-runtime'
import { onDemandAutomation } from '../playwright/browser-automation-mode'
import type { SettingsService } from './settings-service'
import type { AppSettings } from './types'
import type { AgentCredentialMutation } from '../credentials/credentials-ipc'
import { app, BrowserWindow, dialog } from 'electron'
import type { BrowserDownloadStore } from '../browser/browser-download-store'
import { checkDownloadDirectory, directoryIssue } from '../browser/download-location'
import { join } from 'node:path'
import type { PermissionManager } from '../mcp/permission'
import type { AgentBridge } from '../agent/agent-bridge'
import {
  buildClaudeSessionCompatibilityFingerprint,
  type ClaudeRuntimeManager,
} from '../agent/claude-runtime-manager'
import type { ClaudeRuntimeProbeResult, ClaudeRuntimeSelection } from '../../shared/claude-runtime'
import {
  DEFAULT_SETTINGS,
  isSupportedAgentApiConfiguration,
  normalizeClaudeRuntimeSettingsUpdate,
  PERMISSION_MODES,
  type PermissionMode,
} from './types'
import { detectClaudeCode } from '../agent/claude-code-detector'
import { NETWORK_PROXY_SETTING_KEYS } from '../network/network-proxy-keys'
import type { McpToolHost } from '../mcp/tool-host'
import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { registerTrustedIpcContract } from '../ipc/trusted-renderer-guard'
import { settingsIpcContracts as settingsIpc } from '../../shared/ipc/settings-contract'
import {
  settingsIpcEvents,
  type ClaudeModelConnectionTestOperationResult,
  type SettingsChangedEvent,
  type SettingsSyncDiagnosticsSnapshot,
} from '../../shared/ipc/settings'
import {
  EMPTY_SETTINGS_SYNC_DIAGNOSTICS,
  type ExternalSettingsApplyOutcome,
  type SettingsWorkspaceSyncService,
} from './settings-workspace-sync'
import {
  testClaudeModelConnection,
  type ClaudeModelConnectionTestInput,
} from '../agent/claude-model-connection-test'

/** 合法的 permissionMode 值（唯一声明源：shared/settings-constants） */
const VALID_PERMISSION_MODES = new Set<string>(PERMISSION_MODES)

/** 影响 Agent 后端的设置字段 */
const AGENT_SETTING_KEYS = new Set([
  'agentEngine',
  'claudeRuntimeSource',
  'claudeCodePath',
  'claudeManagedVersion',
  'provider',
  'apiFormat',
  'apiBaseUrl',
  'modelName',
])
export function registerSettingsIpc(
  settingsService: SettingsService,
  trustedRendererGuard: TrustedRendererGuard,
  permissionManager: PermissionManager,
  getAgentBridge: () => AgentBridge | null,
  getToolHost: () => McpToolHost | null = () => null,
  getClaudeRuntimeManager: () => ClaudeRuntimeManager | null = () => null,
  recoverAgentRuntime: () => Promise<void> = async () => undefined,
  applyAppZoomLevel: (level: number) => void = () => undefined,
  runClaudeModelConnectionTest: (
    input: ClaudeModelConnectionTestInput,
  ) => ReturnType<typeof testClaudeModelConnection> = testClaudeModelConnection,
  applyUpdateTrack: (track: 'stable' | 'beta') => Promise<void> = async () => undefined,
  applyNetworkProxy: (settings: AppSettings) => Promise<unknown> = async () => undefined,
  getDownloadStore: () => BrowserDownloadStore | null = () => null,
  withPersonalizationReset: (
    reset: () => Promise<AppSettings>,
  ) => Promise<{ settings: AppSettings; warning?: string }> = async (reset) => ({
    settings: await reset(),
  }),
  options: {
    getMainWindow?: () => BrowserWindow | null
    applyThemeSource?: (theme: AppSettings['themeSource']) => void
    getWorkspaceSync?: () => SettingsWorkspaceSyncService | null
    registerExternalApplier?: (
      applier: ((partial: Partial<AppSettings>) => Promise<ExternalSettingsApplyOutcome>) | null,
    ) => void
  } = {},
): AgentCredentialMutation {
  let modelConnectionTestPending = false
  const currentDiagnostics = (): SettingsSyncDiagnosticsSnapshot =>
    options.getWorkspaceSync?.()?.getDiagnostics() ?? EMPTY_SETTINGS_SYNC_DIAGNOSTICS

  const broadcastSettingsChanged = (
    settings: AppSettings,
    source: 'ipc' | 'file-sync',
    diagnostics: SettingsSyncDiagnosticsSnapshot = currentDiagnostics(),
  ): void => {
    const win = options.getMainWindow?.()
    if (!win || win.isDestroyed()) return
    const payload: SettingsChangedEvent = {
      settings,
      diagnostics,
      source,
    }
    win.webContents.send(settingsIpcEvents.changed, payload)
  }

  const applyChangedSettingsSideEffects = async (
    changed: Partial<AppSettings>,
    updated: AppSettings,
    runtimeCommit?: {
      selection: ClaudeRuntimeSelection
      probe: Extract<ClaudeRuntimeProbeResult, { success: true }>
      runtimeManager: ClaudeRuntimeManager
    } | null,
  ): Promise<void> => {
    if ('themeSource' in changed) {
      options.applyThemeSource?.(updated.themeSource)
    }
    if ('updateTrack' in changed) {
      await applyUpdateTrack(updated.updateTrack)
    }
    if ('appZoomLevel' in changed) {
      applyAppZoomLevel(updated.appZoomLevel)
    }
    if (NETWORK_PROXY_SETTING_KEYS.some((key) => key in changed)) {
      await applyNetworkProxy(updated)
    }
    if (changed.permissionMode) {
      const mode = changed.permissionMode as string
      if (VALID_PERMISSION_MODES.has(mode)) {
        permissionManager.setMode(mode as PermissionMode)
      } else {
        console.warn('[SettingsIPC] 无效的权限模式:', mode)
      }
    }
    if (changed.disabledAgentToolModules) {
      applyToolModuleSettings(getToolHost(), updated.disabledAgentToolModules)
    }
    const agentBridge = getAgentBridge()
    if (changed.promptSuggestions === false) agentBridge?.invalidatePromptSuggestions()
    if (runtimeCommit) {
      runtimeCommit.runtimeManager.commit(runtimeCommit.selection, runtimeCommit.probe.runtime)
    }
    const changesAgent = Object.keys(changed).some((key) => AGENT_SETTING_KEYS.has(key))
    if (agentBridge && changesAgent) {
      reconfigureAgent(agentBridge, settingsService, getClaudeRuntimeManager())
    } else if (changesAgent) {
      await recoverAgentRuntime()
    }
  }

  const applyExternalSettingsUpdate = async (
    partial: Partial<AppSettings>,
  ): Promise<ExternalSettingsApplyOutcome> => {
    let releaseAgentLock: (() => void) | null = null
    try {
      if (partial.downloadLocationMode === 'custom') {
        const path = settingsService.getAll().customDownloadDirectory
        try {
          checkDownloadDirectory(path, true)
        } catch (error) {
          return { ok: false, code: 'APPLY_FAILED', message: directoryIssue(error, path).message }
        }
      }
      const normalizedPartial = normalizeClaudeRuntimeSettingsUpdate(
        settingsService.getAll(),
        partial,
      )
      const changesAgentSettings = Object.keys(normalizedPartial).some((key) =>
        AGENT_SETTING_KEYS.has(key),
      )
      if (changesAgentSettings || 'autoProjectAccess' in normalizedPartial) {
        releaseAgentLock = await acquireAgentConfigurationLock(getAgentBridge())
        if (!releaseAgentLock) {
          return {
            ok: false,
            code: 'RUNTIME_SWITCH_PENDING',
            message: 'Agent 正在响应，运行时和模型配置将在任务结束后才能切换',
          }
        }
      }
      const runtimeManager = getClaudeRuntimeManager()
      const changesRuntime =
        'claudeRuntimeSource' in normalizedPartial ||
        'claudeCodePath' in normalizedPartial ||
        'claudeManagedVersion' in normalizedPartial
      const runtimeSelection = changesRuntime
        ? selectionFromSettings({ ...settingsService.getAll(), ...normalizedPartial })
        : null
      if (
        runtimeSelection?.source === 'bundled' &&
        !settingsService.getRuntimeSettings().apiKey.trim()
      ) {
        return {
          ok: false,
          code: 'APPLY_FAILED',
          message:
            'AUTH_REQUIRED: Studio 管理的 Claude Code 仅支持显式 API 凭证，不能使用 Claude 订阅登录',
        }
      }
      const runtimeProbe =
        runtimeSelection && runtimeManager ? await runtimeManager.probe(runtimeSelection) : null
      if (runtimeProbe && !runtimeProbe.success) {
        return {
          ok: false,
          code: 'APPLY_FAILED',
          message: `${runtimeProbe.failure.code}: ${runtimeProbe.failure.message}`,
        }
      }

      const updated = await settingsService.applyValidatedFileSync(normalizedPartial)
      await applyChangedSettingsSideEffects(
        normalizedPartial,
        updated,
        runtimeSelection && runtimeProbe?.success && runtimeManager
          ? { selection: runtimeSelection, probe: runtimeProbe, runtimeManager }
          : null,
      )
      return { ok: true }
    } catch (error) {
      return { ok: false, code: 'APPLY_FAILED', message: settingsIpcError(error) }
    } finally {
      releaseAgentLock?.()
    }
  }

  options.registerExternalApplier?.(applyExternalSettingsUpdate)
  const unsubscribeSettingsChange = settingsService.onDidChange?.((settings, source) => {
    const sync = options.getWorkspaceSync?.()
    if (source === 'ipc') {
      if (sync) {
        void sync.syncFromMemory(settings).finally(() => broadcastSettingsChanged(settings, source))
      } else {
        broadcastSettingsChanged(settings, source)
      }
    } else if (!sync) {
      // file-sync 已挂载 SettingsWorkspaceSyncService 时，由其在 setFileState 更新诊断后统一 emitDiagnostics 推送，避免先发旧诊断再重复广播。
      broadcastSettingsChanged(settings, source)
    }
  })
  trustedRendererGuard.ipcRegistrations?.onDispose(() => {
    unsubscribeSettingsChange?.()
    options.registerExternalApplier?.(null)
  })

  const downloads = (): BrowserDownloadStore => {
    const store = getDownloadStore()
    if (!store) throw new Error('浏览器下载服务尚未就绪')
    return store
  }
  registerTrustedIpcContract(settingsIpc.getDownloadLocationStatus, trustedRendererGuard, () =>
    downloads().getDownloadLocationStatus(),
  )
  registerTrustedIpcContract(settingsIpc.revealDownloadDirectory, trustedRendererGuard, () =>
    downloads().revealDownloadDirectory(),
  )
  registerTrustedIpcContract(
    settingsIpc.chooseDownloadDirectory,
    trustedRendererGuard,
    async (event) => {
      const parent = BrowserWindow.fromWebContents(event.sender)
      if (!parent) return { success: false, error: '设置窗口已关闭' }
      const result = await dialog.showOpenDialog(parent, {
        title: '选择下载保存文件夹',
        defaultPath: settingsService.getAll().customDownloadDirectory || undefined,
        properties: ['openDirectory', 'createDirectory'],
      })
      if (result.canceled || !result.filePaths.length) return { success: true, canceled: true }
      const selected = result.filePaths[0]
      let directory: string
      try {
        directory = checkDownloadDirectory(selected, true)
      } catch (error) {
        const issue = directoryIssue(error, selected)
        return { success: false, errorCode: issue.code, error: issue.message }
      }
      try {
        const settings = await settingsService.saveChosenDownloadDirectory(directory, 'custom')
        return { success: true, canceled: false, settings }
      } catch (error) {
        return {
          success: false,
          errorCode: 'settings_write_failed' as const,
          error: '目录可写，但设置保存失败：' + settingsIpcError(error),
        }
      }
    },
  )

  // 当前进程实际使用的模式与下次启动的偏好可以不同。
  registerTrustedIpcContract(
    settingsIpc.getActiveBrowserAutomationMode,
    trustedRendererGuard,
    () => (onDemandAutomation ? 'on-demand' : 'legacy-cdp'),
  )
  registerTrustedIpcContract(settingsIpc.getAll, trustedRendererGuard, () => {
    return settingsService.getAll()
  })

  registerTrustedIpcContract(settingsIpc.getSyncDiagnostics, trustedRendererGuard, () => {
    return currentDiagnostics()
  })

  registerTrustedIpcContract(
    settingsIpc.restoreDeclarativeFile,
    trustedRendererGuard,
    async (_event, file) => {
      const sync = options.getWorkspaceSync?.()
      if (!sync) {
        return {
          success: false,
          error: '设置同步服务尚未初始化',
          diagnostics: currentDiagnostics(),
        }
      }
      return sync.restoreFileFromMemory(file)
    },
  )

  registerTrustedIpcContract(
    settingsIpc.reconcileDeclarativeFiles,
    trustedRendererGuard,
    async () => {
      const sync = options.getWorkspaceSync?.()
      if (!sync) {
        return {
          success: false,
          error: '设置同步服务尚未初始化',
          diagnostics: currentDiagnostics(),
        }
      }
      const diagnostics = await sync.reconcileNow()
      return { success: true, diagnostics }
    },
  )

  registerTrustedIpcContract(settingsIpc.getSecretStatus, trustedRendererGuard, () => {
    return settingsService.getSecretStatus()
  })

  registerTrustedIpcContract(
    settingsIpc.saveClaudeConnection,
    trustedRendererGuard,
    async (_event, input) => {
      const release = await acquireAgentConfigurationLock(getAgentBridge())
      if (!release) return runtimeSwitchPendingSettingsResult()
      try {
        const settings = await settingsService.saveClaudeConnection(input)
        let runtimeWarning: string | undefined
        try {
          await applyAgentConfiguration(
            getAgentBridge(),
            settingsService,
            getClaudeRuntimeManager(),
            recoverAgentRuntime,
            true,
          )
        } catch {
          runtimeWarning = '配置已保存，但运行环境尚未就绪。请检查运行环境后验证连接。'
        }
        return {
          success: true,
          settings,
          status: settingsService.getSecretStatus(),
          runtimeWarning,
        }
      } catch (error) {
        return { success: false, error: settingsIpcError(error) }
      } finally {
        release()
      }
    },
  )

  registerTrustedIpcContract(
    settingsIpc.setSecret,
    trustedRendererGuard,
    async (_event, key, value) => {
      let releaseAgentLock: (() => void) | null = null
      try {
        // ADR 0028: the retired Codex ACP key can only be cleared, never saved again.
        if (key === 'codexApiKey')
          return { success: false, error: 'Codex ACP 已停用，不再保存新的 API Key' }
        if (key === 'meshyApiKey') {
          const status = await settingsService.setSecret(key, value)
          return { success: true, status }
        }
        releaseAgentLock = await acquireAgentConfigurationLock(getAgentBridge())
        if (!releaseAgentLock) return runtimeSwitchPendingSecretResult()
        const status = await settingsService.setSecret(key, value)
        await applyAgentConfiguration(
          getAgentBridge(),
          settingsService,
          getClaudeRuntimeManager(),
          recoverAgentRuntime,
          true,
        )
        return { success: true, status }
      } catch (err) {
        console.error('[SettingsIPC] 设置凭证更新失败:', err)
        return { success: false, error: settingsIpcError(err) }
      } finally {
        releaseAgentLock?.()
      }
    },
  )

  registerTrustedIpcContract(settingsIpc.clearSecret, trustedRendererGuard, async (_event, key) => {
    let releaseAgentLock: (() => void) | null = null
    try {
      if (key === 'meshyApiKey') {
        const status = await settingsService.clearSecret(key)
        return { success: true, status }
      }
      releaseAgentLock = await acquireAgentConfigurationLock(getAgentBridge())
      if (!releaseAgentLock) return runtimeSwitchPendingSecretResult()
      const status = await settingsService.clearSecret(key)
      await applyAgentConfiguration(
        getAgentBridge(),
        settingsService,
        getClaudeRuntimeManager(),
        recoverAgentRuntime,
        true,
      )
      return { success: true, status }
    } catch (err) {
      console.error('[SettingsIPC] 设置凭证清除失败:', err)
      return { success: false, error: settingsIpcError(err) }
    } finally {
      releaseAgentLock?.()
    }
  })

  /**
   * 更新部分设置
   *
   * 持久化到磁盘，并对需要实时生效的字段立即应用：
   * - permissionMode → PermissionManager.setMode()
   * - API 配置变更 → AgentBridge.reconfigure()
   */
  registerTrustedIpcContract(settingsIpc.set, trustedRendererGuard, async (_event, partial) => {
    let releaseAgentLock: (() => void) | null = null
    try {
      if (partial.downloadLocationMode === 'custom') {
        const path = settingsService.getAll().customDownloadDirectory
        try {
          checkDownloadDirectory(path, true)
        } catch (error) {
          return { success: false, error: directoryIssue(error, path).message }
        }
      }
      const normalizedPartial = normalizeClaudeRuntimeSettingsUpdate(
        settingsService.getAll(),
        partial,
      )
      const changesAgentSettings = Object.keys(normalizedPartial).some((key) =>
        AGENT_SETTING_KEYS.has(key),
      )
      // The selected mode only applies to new turns. Runtime and file scope still require idle.
      if (changesAgentSettings || 'autoProjectAccess' in normalizedPartial) {
        releaseAgentLock = await acquireAgentConfigurationLock(getAgentBridge())
        if (!releaseAgentLock) return runtimeSwitchPendingSettingsResult()
      }

      const runtimeManager = getClaudeRuntimeManager()
      const changesRuntime =
        'claudeRuntimeSource' in normalizedPartial ||
        'claudeCodePath' in normalizedPartial ||
        'claudeManagedVersion' in normalizedPartial
      const runtimeSelection = changesRuntime
        ? selectionFromSettings({ ...settingsService.getAll(), ...normalizedPartial })
        : null
      if (
        runtimeSelection?.source === 'bundled' &&
        !settingsService.getRuntimeSettings().apiKey.trim()
      ) {
        return {
          success: false,
          error:
            'AUTH_REQUIRED: Studio 管理的 Claude Code 仅支持显式 API 凭证，不能使用 Claude 订阅登录',
        }
      }
      const runtimeProbe =
        runtimeSelection && runtimeManager ? await runtimeManager.probe(runtimeSelection) : null
      if (runtimeProbe && !runtimeProbe.success) {
        return {
          success: false,
          error: `${runtimeProbe.failure.code}: ${runtimeProbe.failure.message}`,
        }
      }

      const updated = await settingsService.set(normalizedPartial)
      await applyChangedSettingsSideEffects(
        normalizedPartial,
        updated,
        runtimeSelection && runtimeProbe?.success && runtimeManager
          ? { selection: runtimeSelection, probe: runtimeProbe, runtimeManager }
          : null,
      )

      return { success: true, settings: updated }
    } catch (err) {
      console.error('[SettingsIPC] 设置更新失败:', err)
      return { success: false, error: settingsIpcError(err) }
    } finally {
      releaseAgentLock?.()
    }
  })

  /** 恢复默认设置 */
  registerTrustedIpcContract(settingsIpc.reset, trustedRendererGuard, async () => {
    let releaseAgentLock: (() => void) | null = null
    try {
      releaseAgentLock = await acquireAgentConfigurationLock(getAgentBridge())
      if (!releaseAgentLock) return runtimeSwitchPendingSettingsResult()
      const runtimeManager = getClaudeRuntimeManager()
      const selection = selectionFromSettings(settingsService.getAll(), true)
      // 默认运行时（Studio 管理版本）可能尚未安装；恢复默认照常完成，运行时以失败状态呈现。
      const probe = runtimeManager ? await runtimeManager.probe(selection) : null
      const { settings, warning } = await withPersonalizationReset(() => settingsService.reset())
      options.applyThemeSource?.(settings.themeSource)
      await applyUpdateTrack(settings.updateTrack)
      applyAppZoomLevel(settings.appZoomLevel)
      await applyNetworkProxy(settings)
      // 重置权限模式为默认值
      permissionManager.setMode(settings.permissionMode)
      applyToolModuleSettings(getToolHost(), settings.disabledAgentToolModules)

      // 热重载后端为默认配置
      const agentBridge = getAgentBridge()
      if (probe && runtimeManager) applyDefaultRuntimeProbe(runtimeManager, selection, probe)
      if (agentBridge) {
        reconfigureAgent(agentBridge, settingsService, runtimeManager)
      } else {
        await recoverAgentRuntime()
      }

      return { success: true, settings, warning }
    } catch (err) {
      console.error('[SettingsIPC] 设置重置失败:', err)
      return { success: false, error: settingsIpcError(err) }
    } finally {
      releaseAgentLock?.()
    }
  })

  /** 重置单个设置到默认值 */
  registerTrustedIpcContract(settingsIpc.resetKey, trustedRendererGuard, async (_event, key) => {
    let releaseAgentLock: (() => void) | null = null
    try {
      if (AGENT_SETTING_KEYS.has(key) || key === 'autoProjectAccess') {
        releaseAgentLock = await acquireAgentConfigurationLock(getAgentBridge())
        if (!releaseAgentLock) return runtimeSwitchPendingSettingsResult()
      }
      const runtimeManager = getClaudeRuntimeManager()
      const changesRuntime =
        key === 'claudeRuntimeSource' || key === 'claudeCodePath' || key === 'claudeManagedVersion'
      // 运行时三个字段互斥，任一项“恢复默认”都整体回到默认运行时，避免只重置来源却留下旧路径。
      const selection = changesRuntime ? selectionFromSettings({}, true) : null
      const probe = selection && runtimeManager ? await runtimeManager.probe(selection) : null
      const updated = changesRuntime
        ? await settingsService.set({
            claudeRuntimeSource: DEFAULT_SETTINGS.claudeRuntimeSource,
            claudeCodePath: DEFAULT_SETTINGS.claudeCodePath,
            claudeManagedVersion: DEFAULT_SETTINGS.claudeManagedVersion,
          })
        : await settingsService.resetKey(key)

      if (key === 'themeSource') {
        options.applyThemeSource?.(updated.themeSource)
      }

      if (key === 'updateTrack') {
        await applyUpdateTrack(updated.updateTrack)
      }

      if (key === 'appZoomLevel') {
        applyAppZoomLevel(updated.appZoomLevel)
      }

      if ((NETWORK_PROXY_SETTING_KEYS as readonly string[]).includes(key)) {
        await applyNetworkProxy(updated)
      }

      // 权限模式重置 → 即时生效
      if (key === 'permissionMode') {
        permissionManager.setMode(updated.permissionMode)
      }
      if (key === 'disabledAgentToolModules') {
        applyToolModuleSettings(getToolHost(), updated.disabledAgentToolModules)
      }

      // API 配置重置 → 热重载后端
      const agentBridge = getAgentBridge()
      if (selection && probe && runtimeManager) {
        applyDefaultRuntimeProbe(runtimeManager, selection, probe)
      }
      if (AGENT_SETTING_KEYS.has(key) && agentBridge) {
        reconfigureAgent(agentBridge, settingsService, runtimeManager)
      } else if (AGENT_SETTING_KEYS.has(key)) {
        await recoverAgentRuntime()
      }

      return { success: true, settings: updated }
    } catch (err) {
      console.error('[SettingsIPC] 单项重置失败:', err)
      return { success: false, error: settingsIpcError(err) }
    } finally {
      releaseAgentLock?.()
    }
  })

  /** 检测本机 Claude Code CLI 路径 */
  registerTrustedIpcContract(settingsIpc.detectClaudeCode, trustedRendererGuard, async () => {
    try {
      const runtimeManager = getClaudeRuntimeManager()
      if (runtimeManager) {
        const status = runtimeManager.getStatus()
        const runtime = status.active
        if (runtime) {
          return {
            success: true,
            status: {
              installed: true,
              path: runtime.executablePath,
              source:
                runtime.source === 'custom'
                  ? ('configured' as const)
                  : runtime.source === 'system'
                    ? ('known-path' as const)
                    : ('bundled' as const),
            },
          }
        }
      }
      const settings = settingsService.getAll()
      return { success: true, status: await detectClaudeCode(settings.claudeCodePath) }
    } catch (err) {
      return { success: false, error: settingsIpcError(err) }
    }
  })

  registerTrustedIpcContract(settingsIpc.getClaudeRuntimeStatus, trustedRendererGuard, () => {
    const runtimeManager = getClaudeRuntimeManager()
    if (!runtimeManager) return { success: false, error: 'Claude Code 运行时管理器未初始化' }
    return { success: true, status: runtimeManager.getStatus() }
  })

  registerTrustedIpcContract(
    settingsIpc.probeClaudeRuntime,
    trustedRendererGuard,
    async (_event, selection) => {
      try {
        const runtimeManager = getClaudeRuntimeManager()
        if (!runtimeManager) {
          return { success: false, error: 'Claude Code 运行时管理器未初始化' }
        }
        return { success: true, result: await runtimeManager.probe(selection) }
      } catch (err) {
        return { success: false, error: settingsIpcError(err) }
      }
    },
  )

  registerTrustedIpcContract(
    settingsIpc.testClaudeModelConnection,
    trustedRendererGuard,
    async (_event, selection): Promise<ClaudeModelConnectionTestOperationResult> => {
      if (modelConnectionTestPending) {
        return { success: false, error: '模型连接测试正在进行，请等待当前测试完成' }
      }
      const release = await acquireAgentConfigurationLock(getAgentBridge())
      if (!release) return runtimeSwitchPendingSettingsResult()
      modelConnectionTestPending = true
      try {
        const runtimeManager = getClaudeRuntimeManager()
        if (!runtimeManager) {
          return { success: false, error: 'Claude Code 运行时管理器未初始化' }
        }

        const settings = settingsService.getRuntimeSettings()
        if (!settings.apiKey.trim()) {
          return {
            success: true,
            result: {
              success: false,
              code: 'AUTH_REQUIRED' as const,
              message: '请先保存 API Key，再测试连接。',
              durationMs: 0,
            },
          }
        }
        if (!isSupportedAgentApiConfiguration(settings)) {
          return {
            success: true,
            result: {
              success: false,
              code: 'API_FORMAT_UNSUPPORTED' as const,
              message:
                '内置 Claude Code 当前只支持 Anthropic 兼容 API，不能直接测试 OpenAI Compatible 接口。',
              durationMs: 0,
            },
          }
        }
        if (!settings.modelName.trim()) {
          return {
            success: true,
            result: {
              success: false,
              code: 'MODEL_REQUIRED' as const,
              message: '请先填写要测试的模型名称。',
              durationMs: 0,
            },
          }
        }

        const managed =
          settings.apiKey === 'studio-managed-connection'
            ? settingsService.managedClaudeConnection()
            : undefined
        if (settings.apiKey === 'studio-managed-connection' && !managed)
          throw Error('连接已变更，请重新选择后测试')
        const runtimeProbe = await runtimeManager.probe(selection)
        if (!runtimeProbe.success) {
          return {
            success: true,
            result: {
              success: false,
              code: 'RUNTIME_UNAVAILABLE' as const,
              message: `${runtimeProbe.failure.code}: ${runtimeProbe.failure.message}`,
              durationMs: 0,
            },
          }
        }

        if (
          managed &&
          !agentRuntimeBindingsEqual(
            { kind: 'claude-code', selection: managed.selection },
            {
              kind: 'claude-code',
              selection: settingsService.managedClaudeConnection()?.selection,
            },
          )
        )
          throw Error('连接已变更，请重新选择后测试')
        return {
          success: true,
          result: await runClaudeModelConnectionTest({
            ...(managed ? { managed } : {}),
            runtime: runtimeProbe.runtime,
            claudeConfigDir: join(app.getPath('userData'), 'agent-runtime', 'claude-api'),
            apiFormat: settings.apiFormat,
            apiBaseUrl: settings.apiBaseUrl,
            apiKey: settings.apiKey,
            modelName: settings.modelName,
          }),
        }
      } catch (err) {
        return { success: false, error: settingsIpcError(err) }
      } finally {
        modelConnectionTestPending = false
        release()
      }
    },
  )

  console.log('[SettingsIPC] 设置 IPC 已注册')
  // Advanced credential management must use the same lock and runtime update as
  // the service form. Reload also applies an empty configuration on damaged files.
  return async (run) => {
    const bridge = getAgentBridge()
    const release = await acquireAgentConfigurationLock(bridge)
    if (!release) return runtimeSwitchPendingSettingsResult()
    let status: Awaited<ReturnType<typeof run>> | undefined
    try {
      status = await run()
      // With no live backend there is no cached key to invalidate. The next
      // startup reads CredentialService; deleting a key must not start a runtime.
      if (bridge) {
        await applyAgentConfiguration(
          bridge,
          settingsService,
          getClaudeRuntimeManager(),
          recoverAgentRuntime,
          true,
        )
      }
      return { success: true, status }
    } catch (error) {
      return { success: false, status, error: settingsIpcError(error) }
    } finally {
      release()
    }
  }
}

function applyToolModuleSettings(toolHost: McpToolHost | null, disabledModules: string[]): void {
  if (!toolHost) return
  const disabled = new Set(disabledModules)
  for (const module of toolHost.getRegisteredModules()) {
    toolHost.setModuleEnabled(module.name, !disabled.has(module.name))
  }
}

/** The component command holds the Agent configuration lock across install and activation. */
export async function activateInstalledManagedClaude(
  version: string,
  settingsService: SettingsService,
  runtimeManager: ClaudeRuntimeManager | null,
  agentBridge: AgentBridge | null,
  recoverAgentRuntime: () => Promise<void>,
): Promise<void> {
  if (!runtimeManager) throw new Error('Claude Code 运行时管理器未初始化')
  const selection: ClaudeRuntimeSelection = { source: 'managed', version }
  const probe = await runtimeManager.probe(selection)
  if (!probe.success) throw new Error(`${probe.failure.code}: ${probe.failure.message}`)

  // Runtime installation never needs a Key. Authentication remains enforced by
  // the isolated backend at send time; only these three non-secret fields change.
  await settingsService.set({
    claudeRuntimeSource: 'managed',
    claudeManagedVersion: version,
    claudeCodePath: '',
  })
  runtimeManager.commit(selection, probe.runtime)
  try {
    await applyAgentConfiguration(agentBridge, settingsService, runtimeManager, recoverAgentRuntime)
  } catch (error) {
    runtimeManager.reportFailure({
      code: 'RUNTIME_SWITCH_PENDING',
      message: 'Studio 版本已保存，但当前 Agent 未能启用。请重试启用。',
    })
    throw error
  }
}

function reconfigureAgent(
  agentBridge: AgentBridge | null,
  settingsService: SettingsService,
  runtimeManager: ClaudeRuntimeManager | null,
  forceResetSessions = false,
): boolean {
  if (!agentBridge) return false
  try {
    const runtimeSettings = settingsService.getRuntimeSettings()
    const activeRuntime = runtimeManager?.getStatus().active ?? null
    agentBridge.reconfigure(
      {
        ...runtimeSettings,
        claudeCodePath: activeRuntime?.executablePath ?? runtimeSettings.claudeCodePath,
        claudeRuntimeError: activeRuntime
          ? undefined
          : runtimeManager?.getStatus().failure?.message,
        claudeRuntimeErrorCode: activeRuntime
          ? undefined
          : runtimeManager?.getStatus().failure?.code,
        sessionCompatibilityFingerprint: activeRuntime
          ? buildClaudeSessionCompatibilityFingerprint(activeRuntime.fingerprint, runtimeSettings)
          : undefined,
        runtimeProvenance: activeRuntime
          ? {
              source: activeRuntime.source,
              sdkVersion: activeRuntime.sdkVersion ?? null,
              claudeCodeVersion: activeRuntime.claudeCodeVersion,
            }
          : undefined,
      },
      { forceResetSessions },
    )
    return true
  } catch (err) {
    console.warn('[SettingsIPC] 后端热重载失败（下次启动生效）:', err)
    return false
  }
}

async function applyAgentConfiguration(
  agentBridge: AgentBridge | null,
  settingsService: SettingsService,
  runtimeManager: ClaudeRuntimeManager | null,
  recoverAgentRuntime: () => Promise<void>,
  forceResetSessions = false,
): Promise<void> {
  if (agentBridge) {
    if (!reconfigureAgent(agentBridge, settingsService, runtimeManager, forceResetSessions)) {
      throw new Error('配置已保存，但 Agent 未能应用新配置。请重新检查运行环境。')
    }
    return
  }
  await recoverAgentRuntime()
}

/** 恢复默认后的运行时：探测通过才提交；失败时不提交，并撤下与设置不再一致的旧运行时。 */
function applyDefaultRuntimeProbe(
  runtimeManager: ClaudeRuntimeManager,
  selection: ClaudeRuntimeSelection,
  probe: ClaudeRuntimeProbeResult,
): void {
  if (probe.success) runtimeManager.commit(selection, probe.runtime)
  else runtimeManager.markUnavailable(selection, probe.failure)
}

function selectionFromSettings(
  settings: {
    claudeRuntimeSource?: string
    claudeCodePath?: string
    claudeManagedVersion?: string
  },
  useDefaults = false,
): ClaudeRuntimeSelection {
  const source = useDefaults ? DEFAULT_SETTINGS.claudeRuntimeSource : settings.claudeRuntimeSource
  if (source === 'bundled') return { source: 'bundled' }
  if (source === 'managed') {
    const version = useDefaults
      ? DEFAULT_SETTINGS.claudeManagedVersion
      : (settings.claudeManagedVersion?.trim() ?? '')
    return { source: 'managed', version }
  }
  if (source === 'custom') return { source: 'custom', customPath: settings.claudeCodePath ?? '' }
  return { source: 'system' }
}

async function acquireAgentConfigurationLock(
  agentBridge: AgentBridge | null,
): Promise<(() => void) | null> {
  if (!agentBridge) return () => undefined
  if (!(await agentBridge.beginConfigurationChange())) return null
  return () => agentBridge.endConfigurationChange()
}

function runtimeSwitchPendingSettingsResult() {
  return {
    success: false,
    error: 'RUNTIME_SWITCH_PENDING: Agent 正在响应，运行时和模型配置将在任务结束后才能切换',
  }
}

function runtimeSwitchPendingSecretResult() {
  return {
    success: false,
    error: 'RUNTIME_SWITCH_PENDING: Agent 正在响应，凭证将在任务结束后才能切换',
  }
}

function settingsIpcError(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error && error.name === 'ZodError') {
    return '设置参数无效'
  }
  return error instanceof Error ? error.message : String(error)
}
