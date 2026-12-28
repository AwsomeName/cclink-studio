/**
 * SettingsService — 应用设置持久化服务
 *
 * 将 AppSettings 保存到 {userData}/settings.json。
 * 参照 SyncService 的 JSON 文件读写模式。
 */

import { app } from 'electron'
import { isAbsolute, join } from 'path'
import { readFile, rename, unlink, writeFile } from 'fs/promises'
import {
  DEFAULT_SETTINGS,
  MANAGED_CLAUDE_RUNTIME_VERSION,
  isSupportedAgentApiConfiguration,
  normalizeClaudeRuntimeSettingsUpdate,
  type AppSettings,
} from './types'
import {
  BROWSER_AUTOMATION_MODES,
  BROWSER_SEARCH_ENGINES,
  DOWNLOAD_LOCATION_MODES,
  CLOCK_TIME_ZONES,
  PERMISSION_MODES,
  AUTO_ACCESS_CHOICES,
  THEME_SOURCES,
} from '../../shared/settings-constants'
import type { SettingsSecretKey } from '../../shared/ipc/settings'
import type { SettingsSecretStatus } from '../../shared/ipc/settings'
import type { ClaudeConnectionInput } from '../../shared/ipc/settings'
import { parseClaudeConnectionInput } from '../../shared/ipc/settings-schema'
import { runtimeOrdersSchema } from '../../shared/runtime-order'
import { normalizeDefaultRuntimeModels } from '../../shared/agent-model'
import { normalizeWorkbenchName, WORKBENCH_ICON_FILE_PATTERN } from '../../shared/workbench-name'
import { CredentialService } from '../credentials/credential-service'
import type { AgentRoleRef } from '../../shared/agent-role'
import { normalizeKeybindingOverrides } from '../../shared/keybindings'
import { NETWORK_PROXY_MODES, parseNetworkProxyUrl } from '../../shared/network-proxy'

/** AppSettings 的合法 key 集合，用于过滤 IPC 传入的未知字段 */
const SETTINGS_KEYS = new Set<string>(Object.keys(DEFAULT_SETTINGS))
const SECRET_KEYS = new Set<string>(['apiKey', 'codexApiKey', 'meshyApiKey'])
const EMPTY_SECRETS = { apiKey: '', codexApiKey: '', meshyApiKey: '' }
const AGENT_CREDENTIAL_ID = 'agent:default'
const CODEX_ACP_CREDENTIAL_ID = 'agent:acp:codex'
const MESHY_CREDENTIAL_ID = 'extension:meshy:default'

/** 每个 key 的合法值集合（用于校验 IPC 传入的数据；数值/字符串字段不在此列） */
const VALID_VALUES: Record<string, Set<string>> = {
  macShortcutLayout: new Set(['pending', 'classic', 'standard']),
  macNewTabTarget: new Set(['terminal', 'markdown']),
  downloadLocationMode: new Set(DOWNLOAD_LOCATION_MODES),
  clockTimeZone: new Set(CLOCK_TIME_ZONES),
  themeSource: new Set<string>(THEME_SOURCES),
  startupWorkspaceTarget: new Set(['resume', 'default', 'unfiled']),
  updateTrack: new Set<string>(['stable', 'beta']),
  backendType: new Set<string>(['claude-code']),
  permissionMode: new Set<string>(PERMISSION_MODES),
  autoProjectAccess: new Set<string>(AUTO_ACCESS_CHOICES),
  browserAutomationMode: new Set(BROWSER_AUTOMATION_MODES),
  defaultZoomMode: new Set<string>(['fit', 'manual']),
  defaultDeviceMode: new Set<string>(['desktop', 'mobile']),
  browserSearchEngine: new Set<string>(BROWSER_SEARCH_ENGINES),
  agentEngine: new Set<string>(['local-claude-code']),
  claudeRuntimeSource: new Set<string>(['bundled', 'managed', 'system', 'custom']),
  provider: new Set<string>([
    'anthropic',
    'deepseek',
    'glm',
    'qwen',
    'moonshot',
    'siliconflow',
    'custom',
  ]),
  apiFormat: new Set<string>(['anthropic']),
  cadBackend: new Set<string>(['none', 'local-freecad', 'managed-freecad', 'occt-experimental']),
  networkProxyMode: new Set<string>(NETWORK_PROXY_MODES),
}

export class SettingsService {
  private storeFilePath: string
  private store: AppSettings
  private migrationBlocked = false
  private writeQueue: Promise<void> = Promise.resolve()
  private mutationQueue: Promise<void> = Promise.resolve()
  private readonly changeListeners = new Set<
    (settings: AppSettings, source: 'ipc' | 'file-sync') => void
  >()

  constructor(private readonly credentialService: CredentialService) {
    this.storeFilePath = join(app.getPath('userData'), 'settings.json')
    this.store = { ...DEFAULT_SETTINGS }
  }

  onDidChange(listener: (settings: AppSettings, source: 'ipc' | 'file-sync') => void): () => void {
    this.changeListeners.add(listener)
    return () => {
      this.changeListeners.delete(listener)
    }
  }

  private notifyChanged(source: 'ipc' | 'file-sync'): AppSettings {
    const snapshot = this.getAll()
    for (const listener of this.changeListeners) {
      try {
        listener(snapshot, source)
      } catch (error) {
        console.warn('[SettingsService] 变更监听器回调异常:', error)
      }
    }
    return snapshot
  }

  /**
   * 从磁盘加载设置
   *
   * 合并策略：以 DEFAULT_SETTINGS 为基底，用文件中读到的值覆盖。
   * 这样未来新增字段时，旧文件不会缺少新字段的值。
   */
  async loadState(): Promise<void> {
    let parsed: Record<string, unknown> = {}
    let settingsFileExists = false
    let settingsReadFailed = false
    try {
      const raw = await readFile(this.storeFilePath, 'utf-8')
      const value: unknown = JSON.parse(raw)
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>
        settingsFileExists = true
      } else settingsReadFailed = true
    } catch (err: unknown) {
      const isEnoent =
        err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT'
      if (!isEnoent) {
        settingsReadFailed = true
        console.warn('[SettingsService] 设置文件读取失败，使用默认值:', err)
      }
    }

    const needsClaudeRuntimeMigration =
      settingsFileExists &&
      (typeof parsed.claudeRuntimeSource !== 'string' || parsed.claudeRuntimeSource === 'bundled')
    const needsAgentApiMigration = !isSupportedPersistedAgentApiConfiguration(parsed)

    this.store = { ...DEFAULT_SETTINGS }
    // 旧版默认的“跟随系统”与现在的“不接管”行为相同；统一迁移为默认关闭。
    if (parsed.networkProxyMode === 'system') parsed.networkProxyMode = 'off'
    const retiredMode =
      parsed.permissionMode === 'categorized' || parsed.permissionMode === 'auto-except-destructive'
    if (retiredMode) {
      parsed.permissionMode = 'strict'
      parsed.autoProjectAccess = 'migrated'
    } else if (
      'permissionMode' in parsed &&
      !VALID_VALUES.permissionMode.has(String(parsed.permissionMode))
    ) {
      parsed.permissionMode = 'strict'
      parsed.autoProjectAccess = 'workspace'
    }
    this.applyPersistedSettings(parsed)
    // Missing/invalid version on an existing installation is an upgrade, even without custom keys.
    if (
      (settingsFileExists || settingsReadFailed) &&
      !VALID_VALUES.macShortcutLayout.has(String(parsed.macShortcutLayout))
    ) {
      this.store.macShortcutLayout = 'pending'
      this.store.macNewTabTarget = 'markdown'
    }
    if (this.store.downloadLocationMode === 'custom' && !this.store.customDownloadDirectory)
      this.store.downloadLocationMode = 'system'
    if (parsed.startupWorkspaceTarget === undefined && this.store.lastWorkspacePath) {
      this.store.startupWorkspaceTarget = 'resume'
    }
    if (settingsReadFailed) this.store.startupWorkspaceTarget = 'unfiled'
    const needsWorkspaceStartupMigration =
      settingsFileExists && parsed.startupWorkspaceTarget === undefined
    if (needsAgentApiMigration) this.migrateUnsupportedAgentApiConfiguration()
    if (settingsFileExists) this.migrateClaudeRuntimeSelection(parsed)
    const needsComponentSetupMigration =
      settingsFileExists && typeof parsed.componentSetupPageSeenVersion !== 'number'
    if (needsComponentSetupMigration) {
      // 已有安装升级时不冒充“首次安装”；只有真正没有 settings.json 的新安装显示引导页。
      this.store.componentSetupPageSeenVersion = 1
    }
    const needsTabTwoRowsMigration =
      settingsFileExists && typeof parsed.tabTwoRowsMigrated !== 'boolean'
    if (needsTabTwoRowsMigration) {
      // 老版本默认单行并已写入配置文件；升级后统一迁移到两行一次，仅当确实从 true 改为 false 时提示。
      const wasSingleRow = this.store.browserAddressBarAutoHide === true
      this.store.browserAddressBarAutoHide = false
      this.store.tabTwoRowsMigrated = true
      this.store.tabTwoRowsNoticePending = wasSingleRow
    }

    const legacySecrets = extractLegacySecrets(parsed)
    const hasLegacySecretFields = Object.keys(parsed).some((key) => SECRET_KEYS.has(key))
    try {
      await this.credentialService.ensureLoaded()
      if (legacySecrets.apiKey) {
        await this.credentialService.setCredential({
          id: AGENT_CREDENTIAL_ID,
          kind: 'api-key',
          fields: { apiKey: legacySecrets.apiKey },
        })
      }
      if (legacySecrets.meshyApiKey) {
        await this.credentialService.setCredential({
          id: MESHY_CREDENTIAL_ID,
          kind: 'api-key',
          fields: { apiKey: legacySecrets.meshyApiKey },
        })
      }
      this.migrationBlocked = false
      if (
        settingsFileExists &&
        (retiredMode ||
          hasLegacySecretFields ||
          needsClaudeRuntimeMigration ||
          needsComponentSetupMigration ||
          needsTabTwoRowsMigration ||
          needsWorkspaceStartupMigration ||
          needsAgentApiMigration)
      ) {
        await this.saveState()
        if (hasLegacySecretFields) {
          console.log('[SettingsService] 旧版明文凭证已迁移到统一本地凭证文件')
        }
        if (needsClaudeRuntimeMigration) {
          console.log('[SettingsService] Claude Code 运行时来源设置已迁移')
        }
        if (needsComponentSetupMigration) {
          console.log('[SettingsService] 已有安装的组件配置页状态已迁移')
        }
        if (needsTabTwoRowsMigration) {
          console.log('[SettingsService] 浏览器顶栏两行默认设置已迁移')
        }
        if (needsAgentApiMigration) {
          console.log('[SettingsService] 已移除未实现的 OpenAI Compatible 配置')
        }
      }
    } catch (error) {
      this.migrationBlocked = hasAnySecret(legacySecrets)
      console.warn(
        '[SettingsService] 本地凭证加载或迁移失败，已保留旧配置且不会覆盖:',
        error instanceof Error ? error.message : String(error),
      )
    }

    console.log('[SettingsService] 设置已加载')
  }

  /** 保存当前设置到磁盘 */
  private async saveState(settings: AppSettings = this.store): Promise<void> {
    if (this.migrationBlocked) {
      throw new Error('本地凭证文件不可用，旧版明文凭证尚未迁移，拒绝覆盖设置文件')
    }
    const json = JSON.stringify(withoutSecrets(settings), null, 2)
    const write = this.writeQueue.then(async () => {
      const temporaryPath = `${this.storeFilePath}.tmp-${process.pid}-${Date.now()}`
      try {
        await writeFile(temporaryPath, json, { encoding: 'utf-8', mode: 0o600 })
        await rename(temporaryPath, this.storeFilePath)
      } catch (error) {
        await unlink(temporaryPath).catch(() => undefined)
        throw error
      }
    })
    this.writeQueue = write.catch(() => undefined)
    await write
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation, operation)
    this.mutationQueue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  saveChosenDownloadDirectory(directory: string, kind: 'custom' | 'last'): Promise<AppSettings> {
    return this.enqueueMutation(async () => {
      const next = { ...this.store }
      if (kind === 'custom') {
        next.customDownloadDirectory = directory
        next.downloadLocationMode = 'custom'
      } else {
        next.lastDownloadDirectory = directory
      }
      await this.saveState(next)
      this.store = next
      return this.notifyChanged('ipc')
    })
  }

  saveWorkbenchAppearance(name: string, iconFile: string): Promise<AppSettings> {
    return this.enqueueMutation(async () => {
      const next = { ...this.store, workbenchName: name, workbenchIconFile: iconFile }
      await this.saveState(next)
      this.store = next
      return this.notifyChanged('ipc')
    })
  }

  legacyConnection() {
    return {
      provider: this.store.provider,
      modelName: this.store.modelName,
      apiBaseUrl: this.store.apiBaseUrl,
      apiFormat: this.store.apiFormat,
    }
  }
  /** Main-process snapshot for a user-initiated Claude connection test. */
  managedClaudeConnection() {
    const registry = this.credentialService.connections
    const selection = registry?.preferred('claude')
    if (!registry || !selection) return undefined
    return { registry, selection, label: registry.resolve('claude', selection).item.label }
  }
  private selectedClaude() {
    try {
      return this.credentialService.connections?.preferred('claude')
    } catch {
      return undefined
    }
  }
  /** 获取所有设置（浅拷贝） */
  getAll(): AppSettings {
    const selected = this.selectedClaude()
    return {
      ...this.store,
      ...(selected && (selected.provider === 'deepseek' || selected.provider === 'anthropic')
        ? {
            provider: selected.provider,
            modelName: selected.model,
            apiBaseUrl:
              selected.provider === 'deepseek'
                ? 'https://api.deepseek.com/anthropic'
                : 'https://api.anthropic.com',
            apiFormat: 'anthropic' as const,
          }
        : {}),
      defaultRuntimeModels: { ...this.store.defaultRuntimeModels },
      runtimeOrders: structuredClone(this.store.runtimeOrders),
      macShortcutBackup:
        this.store.macShortcutBackup && structuredClone(this.store.macShortcutBackup),
      keybindingOverrides: this.store.keybindingOverrides.map((override) => ({
        commandId: override.commandId,
        bindings: override.bindings.map((binding) => ({
          code: binding.code,
          modifiers: [...binding.modifiers],
        })),
      })),
      ...EMPTY_SECRETS,
    }
  }

  /** 仅供主进程服务使用，禁止通过 IPC 暴露。 */
  getRuntimeSettings(): AppSettings {
    return { ...this.getAll(), ...this.getResolvedSecrets() }
  }

  getSecretStatus(): SettingsSecretStatus {
    const status = this.credentialService.getStatus()
    const secrets = this.getResolvedSecrets()
    return {
      apiKeyConfigured: secrets.apiKey.length > 0,
      codexApiKeyConfigured: secrets.codexApiKey.length > 0,
      meshyApiKeyConfigured: secrets.meshyApiKey.length > 0,
      storageAvailable: status.status === 'ready' || status.status === 'conflict',
      migrationBlocked: this.migrationBlocked,
      legacyCredentialsDetected: status.legacyEncryptedFiles.length > 0,
    }
  }

  async setSecret(key: SettingsSecretKey, value: string): Promise<SettingsSecretStatus> {
    const normalized = normalizeLegacySecret(value)
    if (!normalized) throw new Error('凭证不能为空')
    return this.enqueueMutation(async () => {
      if (key === 'apiKey' && this.selectedClaude()) throw Error('请在服务商与密钥中替换已关联密钥')
      await this.credentialService.setCredential({
        id: credentialIdFor(key),
        kind: 'api-key',
        fields:
          key === 'apiKey' ? { apiKey: normalized, claudeOnly: 'true' } : { apiKey: normalized },
      })
      this.migrationBlocked = false
      await this.saveState()
      return this.getSecretStatus()
    })
  }

  async clearSecret(key: SettingsSecretKey): Promise<SettingsSecretStatus> {
    return this.enqueueMutation(async () => {
      if (key === 'apiKey' && this.selectedClaude()) throw Error('请在服务商与密钥中管理已关联密钥')
      this.migrationBlocked = false
      await this.saveState()
      // A settings write failure must not leave a removed key cached by the
      // live Agent: callers only reconfigure after this operation succeeds.
      await this.credentialService.removeCredential(credentialIdFor(key))
      return this.getSecretStatus()
    })
  }

  private assertKeyDestination(next: Pick<AppSettings, 'provider' | 'apiBaseUrl'>) {
    if (
      (next.provider !== this.store.provider || next.apiBaseUrl !== this.store.apiBaseUrl) &&
      this.credentialService.resolveCredential(AGENT_CREDENTIAL_ID)?.apiKey
    )
      throw new Error('服务商或 API 地址已变更，请重新填写对应的 API Key')
  }

  async saveClaudeConnection(input: ClaudeConnectionInput): Promise<AppSettings> {
    const { apiKey, ...connection } = parseClaudeConnectionInput(input)
    return this.enqueueMutation(async () => {
      const previous = this.credentialService.resolveCredential(AGENT_CREDENTIAL_ID)
      const previousKey = previous?.apiKey
      if (this.selectedClaude())
        throw Error('请在 Agent 与模型管理已关联的账户，先解除默认关联再切换专用配置')
      if (!apiKey && !previousKey) throw new Error('请填写 API Key')
      if (!apiKey) this.assertKeyDestination(connection)
      const nextStore = { ...this.store, ...connection, apiFormat: 'anthropic' as const }
      if (apiKey) {
        await this.credentialService.setCredential({
          id: AGENT_CREDENTIAL_ID,
          kind: 'api-key',
          fields: { apiKey, claudeOnly: 'true' },
        })
      }
      try {
        await this.saveState(nextStore)
      } catch {
        if (apiKey) {
          try {
            if (previousKey) {
              await this.credentialService.setCredential({
                id: AGENT_CREDENTIAL_ID,
                kind: 'api-key',
                fields: { ...previous },
              })
            } else {
              await this.credentialService.removeCredential(AGENT_CREDENTIAL_ID)
            }
          } catch {
            throw new Error(
              '连接设置保存失败，密钥恢复也失败。请重新加载本地凭证并核对配置；尚未验证连接。',
            )
          }
        }
        throw new Error('连接设置保存失败，原配置已保留。请检查设置文件的写入权限。')
      }
      this.store = nextStore
      return this.notifyChanged('ipc')
    })
  }

  /**
   * 更新部分设置并持久化
   *
   * @param partial - 要更新的字段
   * @returns 更新后的完整设置
   */
  async set(partial: Partial<AppSettings>): Promise<AppSettings> {
    if ('customDownloadDirectory' in partial || 'lastDownloadDirectory' in partial)
      throw new Error('下载目录只能通过系统选择器设置')
    if ('workbenchName' in partial || 'workbenchIconFile' in partial)
      throw new Error('工作台名称和图标只能通过个性化设置修改')
    assertSupportedAgentApiUpdate(partial)
    if (Object.keys(partial).some((key) => SECRET_KEYS.has(key))) {
      throw new Error('敏感设置必须通过专用凭证接口更新')
    }
    // 只保留合法 key + 合法值，过滤掉 IPC 传入的无关字段和无效值
    const filtered: Partial<AppSettings> = {}
    for (const key of Object.keys(partial)) {
      if (!SETTINGS_KEYS.has(key)) continue
      const val = (partial as Record<string, unknown>)[key]
      if (key === 'disabledAgentToolModules') {
        ;(filtered as unknown as Record<string, unknown>)[key] = normalizeModuleIds(val)
        continue
      }
      if (key === 'defaultAgentRoleRef') {
        const roleRef = normalizeAgentRoleRef(val)
        if (roleRef) {
          ;(filtered as unknown as Record<string, unknown>)[key] = roleRef
        }
        continue
      }
      if (key === 'runtimeOrders') {
        filtered.runtimeOrders = runtimeOrdersSchema.parse(val)
        continue
      }
      if (key === 'defaultRuntimeModels') {
        ;(filtered as unknown as Record<string, unknown>)[key] = normalizeDefaultRuntimeModels(val)
        continue
      }
      if (key === 'keybindingOverrides') {
        ;(filtered as unknown as Record<string, unknown>)[key] = normalizeKeybindingOverrides(val)
        continue
      }
      // 对有枚举约束的字段做值校验；其他数值/字符串字段跳过枚举检查。
      const validSet = VALID_VALUES[key]
      if (validSet && !validSet.has(val as string)) {
        console.warn(`[SettingsService] 忽略无效值: ${key}=${val}`)
        continue
      }
      ;(filtered as Record<string, unknown>)[key] = val
    }
    return this.enqueueMutation(async () => {
      if (filtered.downloadLocationMode === 'custom' && !this.store.customDownloadDirectory)
        throw new Error('请先通过文件夹选择器指定自定义保存目录')
      const normalized = normalizeClaudeRuntimeSettingsUpdate(this.store, filtered)
      const nextStore = { ...this.store, ...normalized }
      this.assertKeyDestination(nextStore)
      assertValidNetworkProxy(nextStore)
      await this.saveState(nextStore)
      this.store = nextStore
      return this.notifyChanged('ipc')
    })
  }

  /**
   * 应用来自 `~/CCLink Studio/设置` 声明式文件且已通过安全与 Schema 校验的外部变更。
   * 同步写回 `userData/settings.json` 以保证 `browserAutomationMode` 极早期启动快照与备份一致。
   */
  async applyValidatedFileSync(partial: Partial<AppSettings>): Promise<AppSettings> {
    assertSupportedAgentApiUpdate(partial)
    if (Object.keys(partial).some((key) => SECRET_KEYS.has(key))) {
      throw new Error('敏感设置必须通过专用凭证接口更新')
    }
    const filtered: Partial<AppSettings> = {}
    for (const key of Object.keys(partial)) {
      if (!SETTINGS_KEYS.has(key)) continue
      const val = (partial as Record<string, unknown>)[key]
      if (key === 'disabledAgentToolModules') {
        ;(filtered as unknown as Record<string, unknown>)[key] = normalizeModuleIds(val)
        continue
      }
      if (key === 'defaultAgentRoleRef') {
        const roleRef = normalizeAgentRoleRef(val)
        if (roleRef) {
          ;(filtered as unknown as Record<string, unknown>)[key] = roleRef
        }
        continue
      }
      if (key === 'runtimeOrders') {
        filtered.runtimeOrders = runtimeOrdersSchema.parse(val)
        continue
      }
      if (key === 'defaultRuntimeModels') {
        ;(filtered as unknown as Record<string, unknown>)[key] = normalizeDefaultRuntimeModels(val)
        continue
      }
      if (key === 'keybindingOverrides') {
        ;(filtered as unknown as Record<string, unknown>)[key] = normalizeKeybindingOverrides(val)
        continue
      }
      const validSet = VALID_VALUES[key]
      if (validSet && !validSet.has(val as string)) {
        throw new Error(`无效的设置枚举值: ${key}=${String(val)}`)
      }
      ;(filtered as Record<string, unknown>)[key] = val
    }
    return this.enqueueMutation(async () => {
      if (filtered.downloadLocationMode === 'custom' && !this.store.customDownloadDirectory)
        throw new Error('请先通过文件夹选择器指定自定义保存目录')
      const normalized = normalizeClaudeRuntimeSettingsUpdate(this.store, filtered)
      const nextStore = { ...this.store, ...normalized }
      this.assertKeyDestination(nextStore)
      assertValidNetworkProxy(nextStore)
      await this.saveState(nextStore)
      this.store = nextStore
      return this.notifyChanged('file-sync')
    })
  }

  /**
   * 恢复所有设置到默认值
   *
   * @returns 默认设置
   */
  async reset(): Promise<AppSettings> {
    return this.enqueueMutation(async () => {
      const registry = this.credentialService.connections
      if (registry) await registry.resetLegacyClaude()
      else await this.credentialService.removeCredential(AGENT_CREDENTIAL_ID)
      await this.credentialService.removeCredential(CODEX_ACP_CREDENTIAL_ID)
      await this.credentialService.removeCredential(MESHY_CREDENTIAL_ID)
      this.migrationBlocked = false
      const nextStore = {
        ...DEFAULT_SETTINGS,
        componentSetupPageSeenVersion: this.store.componentSetupPageSeenVersion,
      }
      await this.saveState(nextStore)
      this.store = nextStore
      return this.notifyChanged('ipc')
    })
  }

  /**
   * 重置单个设置到默认值
   *
   * @param key - 要重置的设置 key
   * @returns 更新后的完整设置
   */
  async resetKey(key: keyof AppSettings): Promise<AppSettings> {
    if (!SETTINGS_KEYS.has(key)) {
      throw new Error(`Unknown setting key: ${key}`)
    }
    if (SECRET_KEYS.has(key)) {
      await this.clearSecret(key as SettingsSecretKey)
      return this.getAll()
    }
    return this.enqueueMutation(async () => {
      const nextStore = {
        ...this.store,
        [key]:
          key === 'defaultRuntimeModels'
            ? { ...DEFAULT_SETTINGS.defaultRuntimeModels }
            : DEFAULT_SETTINGS[key],
      }
      this.assertKeyDestination(nextStore)
      await this.saveState(nextStore)
      this.store = nextStore
      return this.notifyChanged('ipc')
    })
  }

  private applyPersistedSettings(parsed: Record<string, unknown>): void {
    for (const key of Object.keys(parsed)) {
      if (!SETTINGS_KEYS.has(key) || SECRET_KEYS.has(key)) continue
      const val = parsed[key]
      if (key === 'customDownloadDirectory' || key === 'lastDownloadDirectory') {
        if (
          typeof val === 'string' &&
          isAbsolute(val) &&
          val.length <= 32768 &&
          !val.includes('\0')
        )
          this.store[key] = val
        continue
      }
      if (key === 'workbenchName') {
        this.store.workbenchName = normalizeWorkbenchName(val)
        continue
      }
      if (key === 'workbenchIconFile') {
        if (typeof val === 'string' && WORKBENCH_ICON_FILE_PATTERN.test(val))
          this.store.workbenchIconFile = val
        continue
      }
      if (key === 'defaultWorkspacePath') {
        if (typeof val === 'string' && val.length <= 4096 && !val.includes('\0')) {
          this.store.defaultWorkspacePath = val
        }
        continue
      }
      if (key === 'startupWorkspaceTarget' && typeof val !== 'string') continue
      if (key === 'disabledAgentToolModules') {
        this.store.disabledAgentToolModules = normalizeModuleIds(val)
        continue
      }
      if (key === 'defaultAgentRoleRef') {
        const roleRef = normalizeAgentRoleRef(val)
        if (roleRef) this.store.defaultAgentRoleRef = roleRef
        continue
      }
      if (key === 'runtimeOrders') {
        this.store.runtimeOrders = runtimeOrdersSchema.safeParse(val).data ?? {}
        continue
      }
      if (key === 'defaultRuntimeModels') {
        this.store.defaultRuntimeModels = normalizeDefaultRuntimeModels(val)
        continue
      }
      if (key === 'macShortcutBackup') {
        if (val && typeof val === 'object') {
          const backup = val as NonNullable<AppSettings['macShortcutBackup']>
          if (
            VALID_VALUES.macShortcutLayout.has(backup.layout) &&
            VALID_VALUES.macNewTabTarget.has(backup.target) &&
            Array.isArray(backup.overrides)
          )
            this.store.macShortcutBackup = {
              layout: backup.layout,
              target: backup.target,
              overrides: normalizeKeybindingOverrides(backup.overrides),
            }
        }
        continue
      }
      if (key === 'keybindingOverrides') {
        this.store.keybindingOverrides = normalizeKeybindingOverrides(val)
        continue
      }
      if (
        key === 'browserAddressBarAutoHide' ||
        key === 'browserNightMode' ||
        key === 'tabTwoRowsMigrated' ||
        key === 'tabTwoRowsNoticePending'
      ) {
        if (typeof val === 'boolean') this.store[key] = val
        continue
      }
      if (key === 'componentSetupPageSeenVersion') {
        if (typeof val === 'number' && Number.isInteger(val) && val >= 0 && val <= 1_000) {
          this.store.componentSetupPageSeenVersion = val
        }
        continue
      }
      if (key === 'claudeManagedVersion') {
        if (typeof val === 'string' && isManagedRuntimeVersion(val)) {
          this.store.claudeManagedVersion = val
        }
        continue
      }
      const validSet = VALID_VALUES[key]
      if (validSet && !validSet.has(val as string)) {
        console.warn(`[SettingsService] 加载配置时忽略无效值: ${key}=${val}`)
        continue
      }
      ;(this.store as unknown as Record<string, unknown>)[key] = val
    }
  }

  private migrateClaudeRuntimeSelection(parsed: Record<string, unknown>): void {
    if (parsed.claudeRuntimeSource === 'bundled') {
      this.store.claudeRuntimeSource = 'managed'
      this.store.claudeManagedVersion = MANAGED_CLAUDE_RUNTIME_VERSION
      this.store.claudeCodePath = ''
      return
    }
    if (typeof parsed.claudeRuntimeSource === 'string') return
    // 旧安装没有来源字段时保留当时的含义（ADR 0007/0051），不套用新安装的 managed 默认。
    this.store.claudeRuntimeSource = this.store.claudeCodePath.trim() ? 'custom' : 'system'
    this.store.claudeManagedVersion = ''
  }

  private migrateUnsupportedAgentApiConfiguration(): void {
    this.store.provider = DEFAULT_SETTINGS.provider
    this.store.apiFormat = DEFAULT_SETTINGS.apiFormat
    this.store.backendType = DEFAULT_SETTINGS.backendType
    this.store.apiBaseUrl = DEFAULT_SETTINGS.apiBaseUrl
    this.store.modelName = DEFAULT_SETTINGS.modelName
  }

  private getResolvedSecrets(): typeof EMPTY_SECRETS {
    try {
      return {
        apiKey: this.selectedClaude()
          ? 'studio-managed-connection'
          : (this.credentialService.resolveCredential(AGENT_CREDENTIAL_ID)?.apiKey ?? ''),
        codexApiKey:
          this.credentialService.resolveCredential(CODEX_ACP_CREDENTIAL_ID)?.apiKey ?? '',
        meshyApiKey: this.credentialService.resolveCredential(MESHY_CREDENTIAL_ID)?.apiKey ?? '',
      }
    } catch {
      return { ...EMPTY_SECRETS }
    }
  }
}

function isSupportedPersistedAgentApiConfiguration(parsed: Record<string, unknown>): boolean {
  const provider = parsed.provider ?? DEFAULT_SETTINGS.provider
  const apiFormat = parsed.apiFormat ?? DEFAULT_SETTINGS.apiFormat
  const backendType = parsed.backendType ?? DEFAULT_SETTINGS.backendType
  if (
    typeof provider !== 'string' ||
    typeof apiFormat !== 'string' ||
    typeof backendType !== 'string'
  ) {
    return false
  }
  return isSupportedAgentApiConfiguration({
    provider: provider as AppSettings['provider'],
    apiFormat: apiFormat as AppSettings['apiFormat'],
    backendType: backendType as AppSettings['backendType'],
  })
}

function assertSupportedAgentApiUpdate(partial: Partial<AppSettings>): void {
  if (partial.apiFormat !== undefined && partial.apiFormat !== 'anthropic') {
    throw new Error('OpenAI Compatible 后端尚未实现，不能保存该 API 格式')
  }
  if (partial.backendType !== undefined && partial.backendType !== 'claude-code') {
    throw new Error('HTTP API Agent 后端尚未实现，不能保存该后端类型')
  }
  if (partial.provider === 'openai') {
    throw new Error('OpenAI provider 依赖尚未实现的兼容后端，不能保存')
  }
}

function isManagedRuntimeVersion(value: string): boolean {
  return /^$|^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(value) && value.length <= 64
}

function normalizeAgentRoleRef(value: unknown): AgentRoleRef | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const candidate = value as { roleId?: unknown; version?: unknown }
  if (
    typeof candidate.roleId !== 'string' ||
    !/^[A-Za-z0-9._-]{1,128}$/.test(candidate.roleId) ||
    typeof candidate.version !== 'number' ||
    !Number.isInteger(candidate.version) ||
    candidate.version < 1 ||
    candidate.version > 1_000_000
  ) {
    return null
  }
  return { roleId: candidate.roleId, version: candidate.version }
}

function extractLegacySecrets(parsed: Record<string, unknown>): typeof EMPTY_SECRETS {
  return {
    apiKey: normalizeLegacySecret(parsed.apiKey),
    codexApiKey: '',
    meshyApiKey: normalizeLegacySecret(parsed.meshyApiKey),
  }
}

function normalizeLegacySecret(value: unknown): string {
  return typeof value === 'string' && value.length <= 8192 ? value.trim() : ''
}

function hasAnySecret(secrets: typeof EMPTY_SECRETS): boolean {
  return (
    secrets.apiKey.length > 0 || secrets.codexApiKey.length > 0 || secrets.meshyApiKey.length > 0
  )
}

function withoutSecrets(settings: AppSettings): Omit<AppSettings, SettingsSecretKey> {
  const {
    apiKey: _apiKey,
    codexApiKey: _codexApiKey,
    meshyApiKey: _meshyApiKey,
    ...persisted
  } = settings
  return persisted
}

function credentialIdFor(key: SettingsSecretKey): string {
  if (key === 'codexApiKey') return CODEX_ACP_CREDENTIAL_ID
  if (key === 'meshyApiKey') return MESHY_CREDENTIAL_ID
  return AGENT_CREDENTIAL_ID
}

function normalizeModuleIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return Array.from(
    new Set(
      value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0),
    ),
  )
}

/** 手动代理模式下必须有可用地址，避免保存后静默失效。 */
function assertValidNetworkProxy(settings: AppSettings): void {
  if (settings.networkProxyMode !== 'manual') return
  const parsed = parseNetworkProxyUrl(settings.networkProxyUrl)
  if (!parsed.ok) throw new Error(parsed.error)
}
