import { OpenCodeComponentRow } from './opencode-settings'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ClaudeRuntimeStatus } from '@shared/claude-runtime'
import type { CadBackendStatus } from '@shared/ipc/cad'
import { MANAGED_CLAUDE_RUNTIME_VERSION } from '@shared/settings-constants'
import type {
  ManagedClaudeRuntimeStatus,
  ManagedClaudeSdkStatus,
  RuntimeResourceComponentId,
  RuntimeResourceStatus,
} from '@shared/ipc/runtime-components'
import { APP_VERSION } from '../../app-metadata'
import { useClaudeComponentStatusStore } from '../../stores/claude-component-status-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { ExternalToolsSection } from '../external-tools/ExternalToolsSection'
import { WECHAT_RISK_CONFIRM } from '../../features/wechat-inbox/wechat-connection'
import {
  CCLINK_TIM_INSTALL_CONFIRM,
  CCLINK_TIM_UNINSTALL_CONFIRM,
  isRuntimeDownloadCancelled,
} from '../../features/cclink-remote/use-cclink-tim-component'

type CapabilityKind = 'Runtime' | '能力插件' | '内容包'
type InstallationState = 'installed' | 'not-installed' | 'checking' | 'unavailable'

interface ManagedCapabilityRow {
  id: string
  name: string
  description: string
  kind: CapabilityKind
  installationState: InstallationState
  installationLabel: string
  installedVersion: string | null
  constrainedVersion: string
  availableVersion: string | null
  managerKind?: 'claude' | 'runtime-resource'
  managedInstalled?: boolean
  updateAvailable?: boolean
  busy?: boolean
  operationComponentId?: RuntimeResourceComponentId
}

type ComponentOperation = 'check' | 'install' | 'repair' | 'uninstall'

const BUILTIN_ROWS: ManagedCapabilityRow[] = [
  {
    id: 'mcp-tools',
    name: 'MCP 工具',
    description: '当前内置工具；后续支持独立插件包',
    kind: '能力插件',
    installationState: 'installed',
    installationLabel: '已安装 · 随应用',
    installedVersion: APP_VERSION,
    constrainedVersion: '随 Studio',
    availableVersion: null,
  },
  {
    id: 'providers',
    name: '模型 / 图片 Provider',
    description: '模型与图片服务接入能力',
    kind: '能力插件',
    installationState: 'installed',
    installationLabel: '已安装 · 随应用',
    installedVersion: APP_VERSION,
    constrainedVersion: '随 Studio',
    availableVersion: null,
  },
  {
    id: 'data-source-adapters',
    name: '数据源 Adapter',
    description: '数据库和检索服务适配能力',
    kind: '能力插件',
    installationState: 'installed',
    installationLabel: '已安装 · 随应用',
    installedVersion: APP_VERSION,
    constrainedVersion: '随 Studio',
    availableVersion: null,
  },
  {
    id: 'platform-adapters',
    name: '平台 Adapter',
    description: '受限平台能力适配器',
    kind: '能力插件',
    installationState: 'installed',
    installationLabel: '已安装 · 随应用',
    installedVersion: APP_VERSION,
    constrainedVersion: '随 Studio',
    availableVersion: null,
  },
  {
    id: 'command-contributions',
    name: '命令 contribution',
    description: '统一上下文操作中的声明式命令',
    kind: '能力插件',
    installationState: 'installed',
    installationLabel: '已安装 · 随应用',
    installedVersion: APP_VERSION,
    constrainedVersion: '随 Studio',
    availableVersion: null,
  },
  {
    id: 'templates-prompts-help',
    name: '模板、提示词、帮助文案',
    description: '不含可执行代码的内容资源',
    kind: '内容包',
    installationState: 'installed',
    installationLabel: '已安装 · 随应用',
    installedVersion: APP_VERSION,
    constrainedVersion: '随 Studio',
    availableVersion: null,
  },
  {
    id: 'catalog-compatibility',
    name: '模型目录、兼容规则',
    description: '模型元数据与兼容性声明',
    kind: '内容包',
    installationState: 'installed',
    installationLabel: '已安装 · 随应用',
    installedVersion: APP_VERSION,
    constrainedVersion: '随 Studio',
    availableVersion: null,
  },
  {
    id: 'static-assets',
    name: '静态资产',
    description: '图标、示例和非执行资源',
    kind: '内容包',
    installationState: 'installed',
    installationLabel: '已安装 · 随应用',
    installedVersion: APP_VERSION,
    constrainedVersion: '随 Studio',
    availableVersion: null,
  },
]

function isManagedClaudeEnabled(status: ClaudeRuntimeStatus | null): boolean {
  return (
    status?.selection.source === 'managed' &&
    status.active?.source === 'managed' &&
    (!status.failure || status.failure.code === 'AUTH_REQUIRED')
  )
}

function claudeRow(
  status: ClaudeRuntimeStatus | null,
  managed: ManagedClaudeRuntimeStatus | null,
  sdk: ManagedClaudeSdkStatus | null,
  failed: boolean,
): ManagedCapabilityRow {
  const active = status?.active
  const managedVersion = managed?.installedVersions[0] ?? null
  const sdkHealthy = sdk === null ? true : sdk.health === 'healthy'
  const sdkDamaged = sdk?.health === 'damaged'
  const sdkInstalling =
    sdk?.phase === 'checking' ||
    sdk?.phase === 'downloading' ||
    sdk?.phase === 'verifying' ||
    sdk?.phase === 'installing' ||
    sdk?.phase === 'uninstalling'
  const installing =
    sdkInstalling ||
    managed?.phase === 'checking' ||
    managed?.phase === 'downloading' ||
    managed?.phase === 'verifying' ||
    managed?.phase === 'installing' ||
    managed?.phase === 'uninstalling'
  const damaged = managed?.health === 'damaged' || sdkDamaged
  return {
    id: 'claude-code-runtime',
    name: 'Claude Code Runtime',
    description: '安装后自动启用；配置和聊天记录与 Claude 桌面端完全隔离',
    kind: 'Runtime',
    installationState: damaged
      ? 'unavailable'
      : managedVersion && !sdkHealthy
        ? 'not-installed'
        : managedVersion || active
          ? 'installed'
          : failed
            ? 'unavailable'
            : 'not-installed',
    installationLabel: damaged
      ? '已损坏 · 可修复'
      : managedVersion
        ? !sdkHealthy
          ? '需补充组件'
          : isManagedClaudeEnabled(status)
            ? '已启用 · Studio 管理'
            : '已安装 · 待启用'
        : active
          ? !sdkHealthy
            ? '需补充组件'
            : `已安装 · ${active.source}`
          : sdk?.health === 'healthy'
            ? '仅支持本机 Claude'
            : failed
              ? '不可用'
              : '未安装',
    installedVersion: managedVersion ?? active?.claudeCodeVersion ?? null,
    constrainedVersion: managed?.constrainedVersion
      ? `仅 ${managed.constrainedVersion}`
      : `仅 ${MANAGED_CLAUDE_RUNTIME_VERSION}`,
    availableVersion: managed?.availableVersion ?? null,
    managerKind: managed?.supported ? 'claude' : undefined,
    managedInstalled: Boolean(managedVersion || damaged),
    updateAvailable: managed?.updateAvailable ?? false,
    busy: installing,
  }
}

function runtimeResourceRow(
  componentId: RuntimeResourceComponentId,
  status: RuntimeResourceStatus | null,
  bundledVersion: string,
  description: string,
  fallbackAvailable = true,
): ManagedCapabilityRow {
  const installing =
    status?.phase === 'checking' ||
    status?.phase === 'downloading' ||
    status?.phase === 'verifying' ||
    status?.phase === 'installing' ||
    status?.phase === 'uninstalling'
  const installed = status?.installedVersion ?? null
  const damaged = status?.health === 'damaged'
  const awaitingHost = status?.activation === 'awaiting-host'
  const names: Record<RuntimeResourceComponentId, string> = {
    'kokoro-tts-model': 'Kokoro 本地中文/英文朗读',
    'xasr-zh-en-model': 'X-ASR 本地中英语音识别',
    'occt-runtime': 'OCCT Runtime',
    'scrcpy-server': 'Android scrcpy server',
    'agent-device-android-helpers': 'agent-device Android Helper',
    'proxy-core-mihomo': 'mihomo 代理内核',
    'wechat-readonly': '个人微信只读组件',
    'cclink-tim-sdk': 'CCLink 实时通信组件（腾讯 IM SDK）',
  }
  return {
    id: componentId,
    name: names[componentId],
    description,
    kind: 'Runtime',
    installationState: damaged
      ? 'unavailable'
      : installed || fallbackAvailable
        ? 'installed'
        : 'not-installed',
    installationLabel: damaged
      ? '管理版本损坏 · 可修复'
      : installed
        ? awaitingHost
          ? '已下载 · 待宿主支持'
          : '已安装 · Studio 管理'
        : fallbackAvailable
          ? '已安装 · 随应用'
          : '未安装',
    installedVersion: installed ?? (fallbackAvailable ? bundledVersion : null),
    constrainedVersion: `仅 ${status?.constrainedVersion ?? bundledVersion}`,
    availableVersion: status?.availableVersion ?? null,
    managerKind: status ? 'runtime-resource' : undefined,
    managedInstalled: Boolean(installed || damaged),
    updateAvailable: status?.updateAvailable ?? false,
    busy: installing,
    operationComponentId: componentId,
  }
}

export function ComponentManagementSettings({
  focusHost,
  onHost,
}: { focusHost?: boolean; onHost?: () => void } = {}): React.ReactElement {
  const loadSettings = useSettingsStore((state) => state.loadSettings)
  const generation = useWorkspaceStore((state) => state.generation)
  const claudeStatus = useClaudeComponentStatusStore((state) => state.claudeRuntime)
  const managedClaudeStatus = useClaudeComponentStatusStore((state) => state.managedClaude)
  const claudeSdkStatus = useClaudeComponentStatusStore((state) => state.claudeSdk)
  const claudeFailed = useClaudeComponentStatusStore((state) => state.runtimeFailed)
  const storeSdkBusy = useClaudeComponentStatusStore((state) => state.sdkBusy)
  const storeRuntimeBusy = useClaudeComponentStatusStore((state) => state.runtimeBusy)
  const refreshClaudeStore = useClaudeComponentStatusStore((state) => state.refresh)
  const installClaudeSdk = useClaudeComponentStatusStore((state) => state.installSdk)
  const installOrRepairManagedClaude = useClaudeComponentStatusStore(
    (state) => state.installOrRepairManagedClaude,
  )
  const [cadStatus, setCadStatus] = useState<CadBackendStatus | null>(null)
  const [runtimeResources, setRuntimeResources] = useState<RuntimeResourceStatus[]>([])
  const [busyOperation, setBusyOperation] = useState<{
    id: string
    operation: ComponentOperation
  } | null>(null)
  const [installMessage, setInstallMessage] = useState<string | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    const [, cadResult, resourcesResult] = await Promise.allSettled([
      refreshClaudeStore(),
      window.cclinkStudio.cad.getBackendStatus(),
      window.cclinkStudio.runtimeComponents.listRuntimeResources(),
    ])

    const latestManaged = useClaudeComponentStatusStore.getState().managedClaude
    const latestSdk = useClaudeComponentStatusStore.getState().claudeSdk
    if (latestSdk?.failure) {
      setInstallMessage(`${latestSdk.failure.code}: ${latestSdk.failure.message}`)
    } else if (latestManaged?.failure) {
      setInstallMessage(`${latestManaged.failure.code}: ${latestManaged.failure.message}`)
    }

    if (cadResult.status === 'fulfilled') {
      setCadStatus(cadResult.value)
    }
    if (resourcesResult.status === 'fulfilled') {
      setRuntimeResources(resourcesResult.value)
      const failure = resourcesResult.value.find((item) => item.failure)?.failure
      if (failure) setInstallMessage(`${failure.code}: ${failure.message}`)
    }
  }, [refreshClaudeStore])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const timer = window.setInterval(() => void refresh(), 2_000)
    return () => window.clearInterval(timer)
  }, [refresh])

  useEffect(() => {
    if (!busyOperation) return
    const timer = window.setInterval(() => void refresh(), 400)
    return () => window.clearInterval(timer)
  }, [busyOperation, refresh])

  const runClaudeOperation = useCallback(
    async (operation: ComponentOperation): Promise<void> => {
      if (
        operation === 'uninstall' &&
        !window.confirm('卸载 Studio 管理的 Claude Runtime？Agent 配置和 API Key 会保留。')
      ) {
        return
      }
      setBusyOperation({ id: 'claude-code-runtime', operation })
      setInstallMessage(null)
      try {
        const api = window.cclinkStudio.runtimeComponents
        const result =
          operation === 'check'
            ? await api.checkManagedClaude()
            : operation === 'install'
              ? await installOrRepairManagedClaude(false)
              : operation === 'repair'
                ? await installOrRepairManagedClaude(true)
                : await api.uninstallManagedClaude()
        if (!result) return
        if (operation === 'check' && api.checkManagedClaudeSdk) {
          await api.checkManagedClaudeSdk()
        }
        setInstallMessage(
          result.success
            ? operation === 'check'
              ? result.status.updateAvailable
                ? `发现可更新版本 ${result.status.availableVersion ?? ''}。`
                : `Claude Runtime 检查完成：当前可信目录没有更新。`
              : operation === 'uninstall'
                ? 'Claude Runtime 已卸载；Agent 配置和 API Key 已保留。'
                : operation === 'repair'
                  ? `Claude Code ${result.status.installedVersions[0] ?? ''} 已修复并启用，无需填写路径。请在“服务商与密钥”中配置密钥并关联内置 Claude Code。`
                  : `Claude Code ${result.status.installedVersions[0] ?? ''} 已启用，无需填写路径。请在“服务商与密钥”中配置密钥并关联内置 Claude Code。`
            : (result.error ?? `Claude Runtime ${operationLabel(operation)}失败`),
        )
      } catch (error) {
        setInstallMessage(error instanceof Error ? error.message : String(error))
      } finally {
        if (operation === 'install' || operation === 'repair') await loadSettings()
        await refresh()
        setBusyOperation(null)
      }
    },
    [installOrRepairManagedClaude, loadSettings, refresh],
  )

  const runRuntimeResourceOperation = useCallback(
    async (
      componentId: RuntimeResourceComponentId,
      operation: ComponentOperation,
    ): Promise<void> => {
      const current = runtimeResources.find((item) => item.componentId === componentId)
      if (
        operation === 'uninstall' &&
        !window.confirm(
          componentId === 'cclink-tim-sdk'
            ? CCLINK_TIM_UNINSTALL_CONFIRM
            : `卸载 Studio 管理的 ${current?.displayName ?? componentId}？随 App 提供的回退资源不会删除。`,
        )
      ) {
        return
      }
      // 个人微信只读工具会提取微信数据库密钥，下载前必须明示风险（个人微信设置是带富文本的主入口）。
      if (
        componentId === 'wechat-readonly' &&
        (operation === 'install' || operation === 'repair') &&
        !window.confirm(WECHAT_RISK_CONFIRM)
      ) {
        return
      }
      // CCLink 实时通信组件为第三方非 GPL 开源组件，下载前必须经用户明确确认。
      if (
        componentId === 'cclink-tim-sdk' &&
        (operation === 'install' || operation === 'repair') &&
        !window.confirm(CCLINK_TIM_INSTALL_CONFIRM)
      ) {
        return
      }
      setBusyOperation({ id: componentId, operation })
      setInstallMessage(null)
      try {
        const api = window.cclinkStudio.runtimeComponents
        const result =
          operation === 'check'
            ? await api.checkRuntimeResource(componentId)
            : operation === 'install'
              ? await api.installRuntimeResource(componentId)
              : operation === 'repair'
                ? await api.repairRuntimeResource(componentId)
                : await api.uninstallRuntimeResource(componentId)
        setInstallMessage(
          result.success
            ? operation === 'check'
              ? result.status.updateAvailable
                ? `${result.status.displayName} 可更新到 ${result.status.availableVersion}。`
                : `${result.status.displayName} 检查完成：当前可信目录没有更新。`
              : operation === 'uninstall'
                ? componentId === 'cclink-tim-sdk'
                  ? `${result.status.displayName} 已卸载，本地缓存已清理。`
                  : `${result.status.displayName} 的管理版本已卸载，随 App 回退资源不受影响。`
                : operation === 'repair'
                  ? `${result.status.displayName} ${result.status.installedVersion ?? ''} 已重新下载并校验。`
                  : result.status.activation === 'awaiting-host'
                    ? `${result.status.displayName} ${result.status.installedVersion ?? ''} 已下载并校验；当前宿主版本尚不能切换使用。`
                    : `${result.status.displayName} ${result.status.installedVersion ?? ''} 已安装并启用。`
            : isRuntimeDownloadCancelled(result)
              ? '已取消下载，未在本地写入任何第三方组件文件。'
              : (result.error ?? `${result.status.displayName} ${operationLabel(operation)}失败`),
        )
      } catch (error) {
        setInstallMessage(error instanceof Error ? error.message : String(error))
      } finally {
        setBusyOperation(null)
        await refresh()
      }
    },
    [refresh, runtimeResources],
  )

  const resourceStatus = useCallback(
    (componentId: RuntimeResourceComponentId) =>
      runtimeResources.find((item) => item.componentId === componentId) ?? null,
    [runtimeResources],
  )

  const runClaudeSdkInstall = useCallback(
    async (repair = false): Promise<void> => {
      setBusyOperation({ id: 'claude-code-runtime', operation: repair ? 'repair' : 'install' })
      setInstallMessage(null)
      try {
        const result = await installClaudeSdk(repair)
        if (result) {
          setInstallMessage(
            result.success
              ? 'Claude 连接组件已补充下载，现在可以直接使用 Claude。'
              : (result.error ?? 'Claude 连接组件下载失败'),
          )
        }
      } finally {
        await refresh()
        setBusyOperation(null)
      }
    },
    [installClaudeSdk, refresh],
  )

  const rows = useMemo(
    () => [
      claudeRow(claudeStatus, managedClaudeStatus, claudeSdkStatus, claudeFailed),
      runtimeResourceRow(
        'occt-runtime',
        resourceStatus('occt-runtime'),
        cadStatus?.version ?? '0.0.23',
        'STEP/STP 结构件转换 WASM',
        Boolean(cadStatus?.available),
      ),
      runtimeResourceRow(
        'scrcpy-server',
        resourceStatus('scrcpy-server'),
        '2.3.1',
        'Android 真机画面与控制服务',
      ),
      runtimeResourceRow(
        'agent-device-android-helpers',
        resourceStatus('agent-device-android-helpers'),
        '0.17.2',
        'Android 语义快照与多点触控辅助 APK',
      ),
      runtimeResourceRow(
        'cclink-tim-sdk',
        resourceStatus('cclink-tim-sdk'),
        '3.6.6',
        'CCLink 托管远程通道专用 · 第三方非 GPL 组件 · 独立子进程运行 · 约 1 MB',
        false,
      ),
      runtimeResourceRow(
        'kokoro-tts-model',
        resourceStatus('kokoro-tts-model'),
        '1.1-zh',
        '中文与英文离线朗读 · 首次下载约 348 MiB',
        false,
      ),
      runtimeResourceRow(
        'xasr-zh-en-model',
        resourceStatus('xasr-zh-en-model'),
        '2026-06-03-int8',
        '输入框语音输入 · 中英混说离线识别 · 首次下载约 130 MiB',
        false,
      ),
      ...runtimeResources
        .filter((resource) => resource.componentId === 'wechat-readonly')
        .map((resource) =>
          runtimeResourceRow(
            'wechat-readonly',
            resource,
            resource.constrainedVersion,
            '个人微信 · 本机只读',
            false,
          ),
        ),
      ...(resourceStatus('proxy-core-mihomo')
        ? [
            runtimeResourceRow(
              'proxy-core-mihomo',
              resourceStatus('proxy-core-mihomo'),
              '1.19.34',
              '网络与代理“内置内核”模式 · 只代理 Studio 自己 · 约 20 MiB',
              false,
            ),
          ]
        : []),
      ...BUILTIN_ROWS,
    ],
    [
      cadStatus,
      claudeFailed,
      claudeSdkStatus,
      claudeStatus,
      managedClaudeStatus,
      resourceStatus,
      runtimeResources,
    ],
  )

  return (
    <section className="settings-section component-management-settings">
      <h2>组件管理</h2>
      <div className="component-table-shell">
        <table className="component-table">
          <thead>
            <tr>
              <th>能力</th>
              <th>类型</th>
              <th>安装状态</th>
              <th>限定版本</th>
              <th>可用版本</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <OpenCodeComponentRow />
            {rows.map((row) => {
              const currentBusy =
                busyOperation?.id === row.id ||
                row.busy ||
                (row.managerKind === 'claude' && (storeSdkBusy || storeRuntimeBusy))
              const managedClaudeSelected =
                row.managerKind === 'claude' && claudeStatus?.selection.source === 'managed'
              const needsSdkOnly =
                row.managerKind === 'claude' &&
                managedClaudeStatus?.health === 'healthy' &&
                Boolean(managedClaudeStatus?.installedVersions?.length) &&
                claudeSdkStatus !== null &&
                claudeSdkStatus.health !== 'healthy'
              const progress =
                row.managerKind === 'claude'
                  ? (claudeSdkStatus?.progress?.percent ?? managedClaudeStatus?.progress?.percent)
                  : row.operationComponentId
                    ? resourceStatus(row.operationComponentId)?.progress?.percent
                    : null
              return (
                <tr key={row.id}>
                  <td>
                    <strong>{row.name}</strong>
                    <small>{row.description}</small>
                    {row.id === 'claude-code-runtime' && claudeSdkStatus && (
                      <>
                        {needsSdkOnly && (
                          <div className="component-sub-status-list">
                            <div className="component-sub-status-item warn">
                              <span className="component-sub-dot" />
                              <span>
                                {claudeSdkStatus.health === 'damaged'
                                  ? 'Claude 连接组件已损坏，需重新下载（约 1 MB），无需重下主程序'
                                  : '缺少 Claude 连接组件（约 1 MB），无需重新下载主程序'}
                              </span>
                            </div>
                          </div>
                        )}
                        {!managedClaudeStatus?.installedVersions?.length &&
                          claudeSdkStatus.health === 'healthy' && (
                            <div className="component-sub-status-list">
                              <div className="component-sub-status-item ok">
                                <span className="component-sub-dot" />
                                <span>
                                  本机 Claude 已就绪；如需使用内置 Claude，请点击「安装并启用」
                                </span>
                              </div>
                            </div>
                          )}
                      </>
                    )}
                  </td>
                  <td>
                    <span className={`component-kind component-kind-${row.kind}`}>{row.kind}</span>
                  </td>
                  <td>
                    <div className="component-install-summary">
                      <span className={`component-install-state ${row.installationState}`}>
                        <span />
                        {row.installationLabel}
                      </span>
                      {row.installedVersion && (
                        <small className="component-installed-version">
                          版本 {row.installedVersion}
                        </small>
                      )}
                    </div>
                  </td>
                  <td>{row.constrainedVersion}</td>
                  <td>
                    {row.availableVersion
                      ? `${row.availableVersion}${row.updateAvailable ? ' · 可更新' : ''}`
                      : '未接入更新源'}
                  </td>
                  <td>
                    {row.managerKind ? (
                      <div className="component-row-actions">
                        <button
                          type="button"
                          className="settings-secondary-btn component-row-action"
                          disabled={Boolean(currentBusy)}
                          onClick={() =>
                            void (row.managerKind === 'claude'
                              ? runClaudeOperation('check')
                              : runRuntimeResourceOperation(row.operationComponentId!, 'check'))
                          }
                        >
                          {busyOperation?.id === row.id && busyOperation.operation === 'check'
                            ? '检查中'
                            : '检查'}
                        </button>
                        {!row.managedInstalled ? (
                          <>
                            <button
                              type="button"
                              className="settings-secondary-btn component-row-action"
                              disabled={Boolean(currentBusy)}
                              onClick={() =>
                                void (row.managerKind === 'claude'
                                  ? runClaudeOperation('install')
                                  : runRuntimeResourceOperation(
                                      row.operationComponentId!,
                                      'install',
                                    ))
                              }
                            >
                              {busyOperation?.id === row.id &&
                              progress !== null &&
                              progress !== undefined
                                ? `${progress}%`
                                : row.managerKind === 'claude'
                                  ? '安装并启用'
                                  : '安装'}
                            </button>
                            {row.managerKind === 'runtime-resource' &&
                              row.operationComponentId &&
                              resourceStatus(row.operationComponentId)?.phase === 'downloading' && (
                                <button
                                  type="button"
                                  className="settings-secondary-btn component-row-action"
                                  onClick={() =>
                                    void window.cclinkStudio.runtimeComponents
                                      .cancelRuntimeResourceInstall(row.operationComponentId!)
                                      .then(() => refresh())
                                  }
                                >
                                  取消
                                </button>
                              )}
                          </>
                        ) : (
                          <>
                            {needsSdkOnly ? (
                              <button
                                type="button"
                                className="settings-secondary-btn component-row-action"
                                disabled={Boolean(currentBusy)}
                                onClick={() =>
                                  void runClaudeSdkInstall(claudeSdkStatus?.health === 'damaged')
                                }
                              >
                                {currentBusy
                                  ? progress !== null && progress !== undefined
                                    ? `${progress}%`
                                    : '下载中'
                                  : '补充下载 (1MB)'}
                              </button>
                            ) : (
                              <>
                                {row.managerKind === 'claude' &&
                                  !isManagedClaudeEnabled(claudeStatus) && (
                                    <button
                                      type="button"
                                      className="settings-secondary-btn component-row-action"
                                      disabled={Boolean(currentBusy)}
                                      onClick={() => void runClaudeOperation('install')}
                                    >
                                      {currentBusy ? '启用中' : '启用 Studio 版本'}
                                    </button>
                                  )}
                                <button
                                  type="button"
                                  className="settings-secondary-btn component-row-action"
                                  disabled={Boolean(currentBusy)}
                                  onClick={() =>
                                    void (row.managerKind === 'claude'
                                      ? runClaudeOperation('repair')
                                      : runRuntimeResourceOperation(
                                          row.operationComponentId!,
                                          'repair',
                                        ))
                                  }
                                >
                                  {busyOperation?.id === row.id &&
                                  progress !== null &&
                                  progress !== undefined
                                    ? `${progress}%`
                                    : row.updateAvailable
                                      ? '更新'
                                      : row.managerKind === 'claude'
                                        ? '修复并启用'
                                        : '修复'}
                                </button>
                                {row.managerKind === 'runtime-resource' &&
                                  row.operationComponentId &&
                                  resourceStatus(row.operationComponentId)?.phase ===
                                    'downloading' && (
                                    <button
                                      type="button"
                                      className="settings-secondary-btn component-row-action"
                                      onClick={() =>
                                        void window.cclinkStudio.runtimeComponents
                                          .cancelRuntimeResourceInstall(row.operationComponentId!)
                                          .then(() => refresh())
                                      }
                                    >
                                      取消
                                    </button>
                                  )}
                              </>
                            )}
                            <button
                              type="button"
                              className="settings-secondary-btn component-row-action component-row-action-danger"
                              disabled={Boolean(currentBusy || managedClaudeSelected)}
                              title={
                                managedClaudeSelected
                                  ? '请先在 Agent 设置中切换到系统或自定义 Runtime'
                                  : '卸载 Studio 管理的版本'
                              }
                              onClick={() =>
                                void (row.managerKind === 'claude'
                                  ? runClaudeOperation('uninstall')
                                  : runRuntimeResourceOperation(
                                      row.operationComponentId!,
                                      'uninstall',
                                    ))
                              }
                            >
                              卸载
                            </button>
                          </>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="settings-secondary-btn component-row-action"
                        disabled
                        title="该能力随完整 App 更新"
                      >
                        随 App 更新
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {installMessage && <p className="settings-description">{installMessage}</p>}
      <ExternalToolsSection key={generation} focusHost={focusHost} onHost={onHost} />
    </section>
  )
}

function operationLabel(operation: ComponentOperation): string {
  return operation === 'check'
    ? '检查'
    : operation === 'install'
      ? '安装'
      : operation === 'repair'
        ? '修复'
        : '卸载'
}
