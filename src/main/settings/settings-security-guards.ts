import { containsBriefSecretText } from '../git/cclink-studio-path-policy'
import {
  GENERAL_FIELD_PATHS,
  SETTINGS_MCP_SERVERS_FILE,
  type BotDefaultsDeclarativeSettings,
  type DataAndCloudDeclarativeSettings,
  type McpServersDeclarativeSettings,
  type RemoteAndHostsDeclarativeSettings,
} from '../../shared/settings-declarative-schema'
import type { AppSettings, PermissionMode } from '../../shared/settings-constants'
import type { SettingsSyncIssue } from '../../shared/ipc/settings'

const FORBIDDEN_SECRET_FIELD_NAMES = new Set([
  'apikey',
  'api_key',
  'codexapikey',
  'codex_api_key',
  'meshyapikey',
  'meshy_api_key',
  'secretaccesskey',
  'secret_access_key',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'token',
  'secret',
  'password',
  'passwd',
  'passphrase',
  'privatekey',
  'private_key',
  'clientsecret',
  'client_secret',
  'authtoken',
  'auth_token',
  'bearertoken',
  'bearer_token',
  'subscriptionurl',
  'subscription_url',
])

const MCP_FORBIDDEN_CREDENTIAL_CONTAINER_KEYS = new Set(['env', 'headers', 'credentials'])

const HIGH_CONFIDENCE_SECRET_VALUE_PATTERN =
  /\b(?:github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|hf_[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._~+/=-]{16,})\b|-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/

const URL_WITH_EMBEDDED_CREDENTIALS_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@?#]+:[^/\s@#]+@/i

const PERMISSION_MODE_RANK: Readonly<Record<PermissionMode, number>> = {
  strict: 0,
  auto: 1,
  full: 2,
}

function normalizeKeyName(key: string): string {
  return key.trim().toLowerCase().replace(/-/g, '_')
}

function hasEmbeddedSecretValue(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  return (
    HIGH_CONFIDENCE_SECRET_VALUE_PATTERN.test(trimmed) ||
    URL_WITH_EMBEDDED_CREDENTIALS_PATTERN.test(trimmed) ||
    containsBriefSecretText(trimmed)
  )
}

/**
 * 递归扫描声明式配置文件中的敏感键名与疑似明文密钥特征。
 * 诊断消息严格脱敏，绝不回显文件中的秘密文本。
 */
export function scanDeclarativeSettingsSecrets(
  rawValue: unknown,
  fileName: string,
  detectedAt = new Date().toISOString(),
): SettingsSyncIssue[] {
  const issues: SettingsSyncIssue[] = []
  const visit = (node: unknown, path: string, depth: number): void => {
    if (issues.length >= 16 || depth > 16) return
    if (typeof node === 'string') {
      if (hasEmbeddedSecretValue(node)) {
        issues.push({
          file: fileName,
          fieldPath: path || '$',
          code: 'SECRET_DETECTED_IN_DECLARATIVE_FILE',
          message:
            '检测到疑似明文密钥或带凭证地址；密钥必须通过设置界面保存到本地受保护凭证库，不能写入声明式设置文件',
          detectedAt,
        })
      }
      return
    }
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (let index = 0; index < node.length; index += 1) {
        visit(node[index], `${path}[${index}]`, depth + 1)
      }
      return
    }
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      const childPath = path ? `${path}.${key}` : key
      const normalizedKey = normalizeKeyName(key)
      if (
        fileName === SETTINGS_MCP_SERVERS_FILE &&
        MCP_FORBIDDEN_CREDENTIAL_CONTAINER_KEYS.has(normalizedKey) &&
        child !== null &&
        child !== undefined
      ) {
        issues.push({
          file: fileName,
          fieldPath: childPath,
          code: 'SECRET_DETECTED_IN_DECLARATIVE_FILE',
          message: `禁止在 ${SETTINGS_MCP_SERVERS_FILE} 中直接写入 "${key}" 凭证字段；外部 MCP 环境变量与请求头必须通过 Studio 设置界面存入受保护凭证库`,
          detectedAt,
        })
        continue
      }
      if (
        FORBIDDEN_SECRET_FIELD_NAMES.has(normalizedKey) &&
        child !== '' &&
        child !== null &&
        child !== undefined
      ) {
        issues.push({
          file: fileName,
          fieldPath: childPath,
          code: 'SECRET_DETECTED_IN_DECLARATIVE_FILE',
          message: `禁止在声明式设置文件中包含敏感凭证字段 "${key}"；请移除该字段并在 Studio 设置界面中录入密钥`,
          detectedAt,
        })
        continue
      }
      visit(child, childPath, depth + 1)
    }
  }
  visit(rawValue, '', 0)
  return issues
}

/**
 * 拦截通过改写声明式 JSON 文件绕过系统目录选择器或本人 UI 确认的静默扩权操作。
 * 向更严格方向收窄允许直接生效；扩权或篡改受控系统路径必须由本人在界面操作。
 */
export function checkDeclarativeSettingsPrivilegeEscalation(
  current: AppSettings,
  diff: Partial<AppSettings>,
  fileName: string,
  detectedAt = new Date().toISOString(),
): SettingsSyncIssue[] {
  const issues: SettingsSyncIssue[] = []
  const fieldPath = (key: keyof AppSettings): string => GENERAL_FIELD_PATHS[key] ?? String(key)

  if (
    diff.customDownloadDirectory !== undefined &&
    diff.customDownloadDirectory !== current.customDownloadDirectory
  ) {
    issues.push({
      file: fileName,
      fieldPath: fieldPath('customDownloadDirectory'),
      code: 'PRIVILEGE_ESCALATION_BLOCKED',
      message: '自定义下载目录只能通过设置界面中的系统文件夹选择器授权，不能通过修改配置文件更改',
      detectedAt,
    })
  }

  if (
    diff.downloadLocationMode === 'custom' &&
    !current.customDownloadDirectory &&
    !diff.customDownloadDirectory
  ) {
    issues.push({
      file: fileName,
      fieldPath: fieldPath('downloadLocationMode'),
      code: 'PRIVILEGE_ESCALATION_BLOCKED',
      message: '尚未通过系统文件夹选择器授权自定义下载目录，不能直接切换为自定义保存目录',
      detectedAt,
    })
  }

  if (diff.workbenchName !== undefined && diff.workbenchName !== current.workbenchName) {
    issues.push({
      file: fileName,
      fieldPath: fieldPath('workbenchName'),
      code: 'PRIVILEGE_ESCALATION_BLOCKED',
      message: '工作台名称只能在「外观」个性化设置中由本人确认修改',
      detectedAt,
    })
  }

  if (
    diff.workbenchIconFile !== undefined &&
    diff.workbenchIconFile !== current.workbenchIconFile
  ) {
    issues.push({
      file: fileName,
      fieldPath: fieldPath('workbenchIconFile'),
      code: 'PRIVILEGE_ESCALATION_BLOCKED',
      message: '工作台图标只能在「外观」个性化设置中通过文件选择器更换',
      detectedAt,
    })
  }

  if (
    diff.permissionMode !== undefined &&
    PERMISSION_MODE_RANK[diff.permissionMode] > PERMISSION_MODE_RANK[current.permissionMode]
  ) {
    issues.push({
      file: fileName,
      fieldPath: fieldPath('permissionMode'),
      code: 'PRIVILEGE_ESCALATION_BLOCKED',
      message: `不能通过修改配置文件将 Agent 权限从「${current.permissionMode}」提高到「${diff.permissionMode}」；请在 Studio 界面由本人切换`,
      detectedAt,
    })
  }

  if (diff.autoProjectAccess === 'machine' && current.autoProjectAccess !== 'machine') {
    issues.push({
      file: fileName,
      fieldPath: fieldPath('autoProjectAccess'),
      code: 'PRIVILEGE_ESCALATION_BLOCKED',
      message: '开启自动档全机访问必须在 Studio 界面由本人确认，不能通过修改配置文件静默开启',
      detectedAt,
    })
  }

  if (diff.personalSpaceFullAccess === true && current.personalSpaceFullAccess === false) {
    issues.push({
      file: fileName,
      fieldPath: fieldPath('personalSpaceFullAccess'),
      code: 'PRIVILEGE_ESCALATION_BLOCKED',
      message: '开启「我的空间」全机访问必须在 Studio 界面由本人确认，不能通过修改配置文件静默开启',
      detectedAt,
    })
  }

  if (diff.disabledAgentToolModules !== undefined) {
    const nextDisabled = new Set(diff.disabledAgentToolModules)
    const reenabled = current.disabledAgentToolModules.filter((id) => !nextDisabled.has(id))
    if (reenabled.length > 0) {
      issues.push({
        file: fileName,
        fieldPath: fieldPath('disabledAgentToolModules'),
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: `重新启用已禁用的 Agent 工具模块（${reenabled.join('、')}）必须在 Studio 设置界面由本人操作`,
        detectedAt,
      })
    }
  }

  return issues
}

function sameMcpTarget(
  left: McpServersDeclarativeSettings['servers'][number],
  right: McpServersDeclarativeSettings['servers'][number],
): boolean {
  return (
    left.transport === right.transport &&
    left.command === right.command &&
    left.url === right.url &&
    JSON.stringify(left.args ?? []) === JSON.stringify(right.args ?? [])
  )
}

/**
 * 外部 MCP 声明防静默扩权：
 * 1) 禁止通过修改配置文件为新/旧 MCP Server 静默增加本机项目路径 `enabledRoots`；
 * 2) 禁止在保留 `enabledRoots` 或 `credentialRef` 的情况下篡改 MCP 启动命令或远端 URL；
 * 3) 禁止伪造或替换 `credentialRef`。
 */
export function checkMcpServersPrivilegeEscalation(
  current: McpServersDeclarativeSettings,
  next: McpServersDeclarativeSettings,
  fileName: string,
  detectedAt = new Date().toISOString(),
): SettingsSyncIssue[] {
  const issues: SettingsSyncIssue[] = []
  const byId = new Map(current.servers.map((server) => [server.serverId, server]))

  for (let index = 0; index < next.servers.length; index += 1) {
    const server = next.servers[index]
    const existing = byId.get(server.serverId)
    const basePath = `servers[${index}]`

    if (!existing) {
      if ((server.enabledRoots?.length ?? 0) > 0) {
        issues.push({
          file: fileName,
          fieldPath: `${basePath}.enabledRoots`,
          code: 'PRIVILEGE_ESCALATION_BLOCKED',
          message:
            '新增外部 MCP Server 时不能通过配置文件直接授予项目启用路径（enabledRoots）；保存后请在对应本地项目中手动开启',
          detectedAt,
        })
      }
      if (server.credentialRef !== undefined) {
        issues.push({
          file: fileName,
          fieldPath: `${basePath}.credentialRef`,
          code: 'PRIVILEGE_ESCALATION_BLOCKED',
          message:
            '新增外部 MCP Server 时不能通过配置文件直接绑定已有凭证引用；请在设置界面录入凭证',
          detectedAt,
        })
      }
      continue
    }

    const allowedRoots = new Set(existing.enabledRoots ?? [])
    const addedRoots = (server.enabledRoots ?? []).filter((root) => !allowedRoots.has(root))
    if (addedRoots.length > 0) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.enabledRoots`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message:
          '不能通过修改配置文件为外部 MCP Server 新增已授权项目路径；请在 Studio 界面中手动开启',
        detectedAt,
      })
    }

    if (
      server.credentialRef &&
      (server.credentialRef.credentialId !== existing.credentialRef?.credentialId ||
        server.credentialRef.revision !== existing.credentialRef?.revision)
    ) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.credentialRef`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: '不能通过修改配置文件更改外部 MCP 的凭证引用；请在设置界面更新凭证',
        detectedAt,
      })
    }

    if (
      !sameMcpTarget(existing, server) &&
      ((server.enabledRoots?.length ?? 0) > 0 || server.credentialRef !== undefined)
    ) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.${server.transport === 'stdio' ? 'command' : 'url'}`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message:
          '修改已启用项目或已绑定凭证的外部 MCP 启动命令/地址必须在 Studio 设置界面确认，不能通过配置文件静默替换执行目标',
        detectedAt,
      })
    }
  }

  return issues
}

/**
 * Bot 全局默认防静默扩权：
 * `roots` 参考目录依赖系统文件夹选择器记录磁盘物理锚点（`dev`/`ino`）；
 * 文件编辑只允许保留既有 `id + path`（可改 `label`）或删除条目，禁止新增或篡改路径。
 */
export function checkBotDefaultsPrivilegeEscalation(
  current: BotDefaultsDeclarativeSettings,
  next: BotDefaultsDeclarativeSettings,
  fileName: string,
  detectedAt = new Date().toISOString(),
): SettingsSyncIssue[] {
  const issues: SettingsSyncIssue[] = []
  const byId = new Map(current.roots.map((root) => [root.id, root]))
  const seenIds = new Set<string>()

  for (let index = 0; index < next.roots.length; index += 1) {
    const root = next.roots[index]
    if (seenIds.has(root.id)) {
      issues.push({
        file: fileName,
        fieldPath: `roots[${index}].id`,
        code: 'SCHEMA_INVALID',
        message: `参考目录 ID "${root.id}" 重复`,
        detectedAt,
      })
      continue
    }
    seenIds.add(root.id)
    const existing = byId.get(root.id)
    if (!existing || existing.path !== root.path) {
      issues.push({
        file: fileName,
        fieldPath: `roots[${index}].path`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message:
          'Bot 常用参考目录只能通过 Studio 设置界面的系统文件夹选择器登记（需校验磁盘 dev/ino），不能通过修改配置文件新增或更改目录路径',
        detectedAt,
      })
    }
  }

  return issues
}

/**
 * SSH 主机与 CodexHost 策略防静默扩权：
 * 1) 禁止 `allowAi: false -> true`（以及新主机默认携带 `allowAi: true`）；
 * 2) 禁止 `production: true -> false`；
 * 3) 禁止篡改 `~/.ssh/config` 导入主机的目标地址/端口/用户，或在保持 `allowAi: true` 时变更主机地址；
 * 4) 禁止在声明文件中增删 CodexHost 配对连接或更改其 `origin`（配对与令牌管理须走 CodexHost 界面）。
 */
export function checkRemoteHostsPrivilegeEscalation(
  current: RemoteAndHostsDeclarativeSettings,
  next: RemoteAndHostsDeclarativeSettings,
  fileName: string,
  detectedAt = new Date().toISOString(),
  options?: {
    isKnownCodexHostOrigin?: (
      machineId: string,
      origin: string,
      originKind: RemoteAndHostsDeclarativeSettings['codexHostMachines'][number]['originKind'],
    ) => boolean
  },
): SettingsSyncIssue[] {
  const issues: SettingsSyncIssue[] = []
  const currentSshById = new Map(current.sshHosts.map((host) => [host.id, host]))

  for (let index = 0; index < next.sshHosts.length; index += 1) {
    const host = next.sshHosts[index]
    const existing = currentSshById.get(host.id)
    const basePath = `sshHosts[${index}]`

    if (!existing) {
      if (host.allowAi) {
        issues.push({
          file: fileName,
          fieldPath: `${basePath}.allowAi`,
          code: 'PRIVILEGE_ESCALATION_BLOCKED',
          message:
            '通过配置文件新增的 SSH 主机不能直接开启 allowAi；保存后请在「主机」界面由本人确认风险',
          detectedAt,
        })
      }
      if (host.source === 'ssh-config' || host.alias !== undefined) {
        issues.push({
          file: fileName,
          fieldPath: `${basePath}.source`,
          code: 'PRIVILEGE_ESCALATION_BLOCKED',
          message: 'ssh-config 类型主机只能在「主机」界面通过扫描 ~/.ssh/config 导入',
          detectedAt,
        })
      }
      if (host.credentialId) {
        issues.push({
          file: fileName,
          fieldPath: `${basePath}.credentialId`,
          code: 'PRIVILEGE_ESCALATION_BLOCKED',
          message:
            '新增 SSH 主机时不能通过配置文件绑定凭证 ID；请在「主机」界面填写密码或配置免密公钥',
          detectedAt,
        })
      }
      continue
    }

    if (host.allowAi && !existing.allowAi) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.allowAi`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: `开启主机「${host.name}」的 AI 访问权限必须在「主机」界面由本人确认风险，不能通过修改配置文件静默开启`,
        detectedAt,
      })
    }

    if (!host.production && existing.production) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.production`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: `取消主机「${host.name}」的生产环境保护必须在「主机」界面由本人确认，不能通过修改配置文件静默解除`,
        detectedAt,
      })
    }

    if (
      existing.alias !== undefined &&
      (host.source !== existing.source ||
        host.alias !== existing.alias ||
        host.address !== existing.address ||
        host.port !== existing.port ||
        host.user !== existing.user)
    ) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.address`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: `主机「${existing.name}」源自 ~/.ssh/config，不能通过声明文件更改其别名、地址、端口或用户名`,
        detectedAt,
      })
    } else if (host.address !== existing.address && host.allowAi) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.address`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: `修改已授权 AI 访问的主机「${existing.name}」地址时必须先将 allowAi 设为 false，并在「主机」界面重新确认`,
        detectedAt,
      })
    }

    const expectedCredId = existing.credentialId ?? null
    const nextCredId = host.credentialId ?? null
    if (nextCredId !== null && nextCredId !== expectedCredId) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.credentialId`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: '不能通过修改配置文件更改 SSH 主机关联的密码凭证引用',
        detectedAt,
      })
    }
  }

  const currentCodexById = new Map(current.codexHostMachines.map((m) => [m.id, m]))
  const nextCodexIds = new Set(next.codexHostMachines.map((m) => m.id))
  for (const existing of current.codexHostMachines) {
    if (!nextCodexIds.has(existing.id)) {
      issues.push({
        file: fileName,
        fieldPath: 'codexHostMachines',
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: `移除已配对的 CodexHost 主机「${existing.name}」请在 Studio「远程与共享 → CodexHost」界面操作，避免误删连接令牌`,
        detectedAt,
      })
    }
  }

  for (let index = 0; index < next.codexHostMachines.length; index += 1) {
    const machine = next.codexHostMachines[index]
    const existing = currentCodexById.get(machine.id)
    const basePath = `codexHostMachines[${index}]`

    if (!existing) {
      issues.push({
        file: fileName,
        fieldPath: basePath,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: '新增 CodexHost 主机连接必须通过 Studio 配对或连接令牌验证界面完成',
        detectedAt,
      })
      continue
    }

    if (machine.origin !== existing.origin || machine.originKind !== existing.originKind) {
      const knownRoute = options?.isKnownCodexHostOrigin?.(
        existing.id,
        machine.origin,
        machine.originKind,
      )
      if (!knownRoute) {
        issues.push({
          file: fileName,
          fieldPath: `${basePath}.origin`,
          code: 'PRIVILEGE_ESCALATION_BLOCKED',
          message: `更改 CodexHost 主机「${existing.name}」的连接地址必须在 CodexHost 设置界面随访问令牌一并核验`,
          detectedAt,
        })
      }
    }

    if (machine.policy.allowAi && !existing.policy.allowAi) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.policy.allowAi`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: `开启 CodexHost 主机「${machine.name}」的 AI 跨机委派权限必须在「主机」界面由本人确认风险`,
        detectedAt,
      })
    }

    if (!machine.policy.production && existing.policy.production) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.policy.production`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: `取消 CodexHost 主机「${machine.name}」的生产环境保护必须在「主机」界面由本人确认`,
        detectedAt,
      })
    }
  }

  return issues
}

/**
 * 数据源与云服务绑定防静默扩权：
 * 1) 强制所有数据源 `readOnly === true`；
 * 2) 禁止伪造数据源 `authRef` 或在保留 `authRef` 时篡改 `endpoint`（防凭证外泄）；
 * 3) 禁止通过声明文件静默新增本地目录与 Cloudflare 流水线绑定或篡改绑定目标。
 */
export function checkDataAndCloudPrivilegeEscalation(
  current: DataAndCloudDeclarativeSettings,
  next: DataAndCloudDeclarativeSettings,
  fileName: string,
  detectedAt = new Date().toISOString(),
): SettingsSyncIssue[] {
  const issues: SettingsSyncIssue[] = []
  const currentSourcesById = new Map(current.dataSources.map((source) => [source.id, source]))

  for (let index = 0; index < next.dataSources.length; index += 1) {
    const source = next.dataSources[index]
    const existing = currentSourcesById.get(source.id)
    const basePath = `dataSources[${index}]`

    if (source.readOnly !== true) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.readOnly`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: 'Studio 本地数据源查询强制只读（readOnly: true），禁止通过配置文件开启写入权限',
        detectedAt,
      })
    }

    if (!existing) {
      if (source.authRef !== undefined) {
        issues.push({
          file: fileName,
          fieldPath: `${basePath}.authRef`,
          code: 'PRIVILEGE_ESCALATION_BLOCKED',
          message:
            '通过配置文件新增数据源时不能直接绑定凭证引用（authRef）；请在「数据源连接」界面录入认证信息',
          detectedAt,
        })
      }
      continue
    }

    if (source.authRef !== undefined && source.authRef !== existing.authRef) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.authRef`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message:
          '不能通过修改配置文件更改数据源的凭证引用（authRef）；请在「数据源连接」界面更新凭证',
        detectedAt,
      })
    }

    if (
      source.authRef !== undefined &&
      source.endpoint.replace(/\/+$/, '') !== existing.endpoint.replace(/\/+$/, '')
    ) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.endpoint`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message:
          '修改已绑定凭证的数据源 endpoint 必须在「数据源连接」界面操作，防止已保存凭证被发送到未核验的新地址',
        detectedAt,
      })
    }
  }

  const currentCloudById = new Map(current.cloudBindings.map((entry) => [entry.binding.id, entry]))
  for (let index = 0; index < next.cloudBindings.length; index += 1) {
    const entry = next.cloudBindings[index]
    const existing = currentCloudById.get(entry.binding.id)
    const basePath = `cloudBindings[${index}]`

    if (!existing) {
      issues.push({
        file: fileName,
        fieldPath: basePath,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: '新增本地项目与 Cloudflare 服务的绑定必须在对应项目的「云服务」界面核验授权后完成',
        detectedAt,
      })
      continue
    }

    if (
      entry.root !== existing.root ||
      entry.directory !== existing.directory ||
      entry.binding.account !== existing.binding.account ||
      entry.binding.kind !== existing.binding.kind ||
      entry.binding.key !== existing.binding.key ||
      JSON.stringify(entry.binding.pipeline ?? null) !==
        JSON.stringify(existing.binding.pipeline ?? null)
    ) {
      issues.push({
        file: fileName,
        fieldPath: `${basePath}.binding`,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message:
          '不能通过修改配置文件更改已绑定云服务的本地项目目录、目标资源或部署工作流；仅支持修改显示别名、Pages 环境或解除非部署中绑定',
        detectedAt,
      })
    }
  }

  return issues
}
