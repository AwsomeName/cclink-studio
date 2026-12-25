import { containsBriefSecretText } from '../git/cclink-studio-path-policy'
import { GENERAL_FIELD_PATHS } from '../../shared/settings-declarative-schema'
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

const HIGH_CONFIDENCE_SECRET_VALUE_PATTERN =
  /\b(?:github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|hf_[A-Za-z0-9]{16,})\b|-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/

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
