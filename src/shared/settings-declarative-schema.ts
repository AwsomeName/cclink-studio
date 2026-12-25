import { z } from 'zod'
import {
  APP_ZOOM_LEVEL_MAX,
  APP_ZOOM_LEVEL_MIN,
  AUTO_ACCESS_CHOICES,
  BROWSER_AUTOMATION_MODES,
  BROWSER_SEARCH_ENGINES,
  CLOCK_TIME_ZONES,
  DOWNLOAD_LOCATION_MODES,
  EDITOR_FONT_FAMILY_MAX_LENGTH,
  PERMISSION_MODES,
  THEME_SOURCES,
  type AppSettings,
} from './settings-constants'
import { MAX_BINDINGS_PER_COMMAND, MAX_KEYBINDING_OVERRIDES } from './keybindings'

export const SETTINGS_GENERAL_FILE = 'general.json'
export const SETTINGS_KEYBINDINGS_FILE = 'keybindings.json'
export const SETTINGS_AGENTS_MD_FILE = 'AGENTS.md'

const pathString = z.string().max(32_768)

export const keybindingOverridesDeclarativeSchema = z
  .array(
    z
      .object({
        commandId: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
        bindings: z
          .array(
            z
              .object({
                code: z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,31}$/),
                modifiers: z.array(z.enum(['primary', 'control', 'alt', 'shift'])).max(4),
              })
              .strict(),
          )
          .max(MAX_BINDINGS_PER_COMMAND),
      })
      .strict(),
  )
  .max(MAX_KEYBINDING_OVERRIDES)

export const generalDeclarativeSettingsSchema = z
  .object({
    schemaVersion: z.literal(1),
    appearance: z
      .object({
        themeSource: z.enum(THEME_SOURCES),
        appZoomLevel: z.number().finite().min(APP_ZOOM_LEVEL_MIN).max(APP_ZOOM_LEVEL_MAX),
        clockTimeZone: z.enum(CLOCK_TIME_ZONES),
        workbenchName: z.string().max(128),
        workbenchIconFile: z.string().max(256),
      })
      .strict(),
    editor: z
      .object({
        editorFontFamily: z.string().max(EDITOR_FONT_FAMILY_MAX_LENGTH),
        editorFontSize: z.number().finite().int().min(11).max(24),
        editorTabSize: z.number().finite().int().min(1).max(16),
        editorWordWrap: z.boolean(),
        markdownAutoSave: z.boolean(),
        editorLineNumbers: z.boolean(),
        showHiddenFiles: z.boolean(),
      })
      .strict(),
    notifications: z
      .object({
        notifySchedule: z.boolean(),
        notifyCondition: z.boolean(),
        notifyApproval: z.boolean(),
        notifySuccess: z.boolean(),
        notifyFailure: z.boolean(),
        notifyMessage: z.boolean(),
        notifyPreview: z.boolean(),
      })
      .strict(),
    voiceInput: z
      .object({
        voiceInputDeviceId: z.string().max(512),
        voiceInputSilenceTimeoutSec: z.number().finite().int().min(0).max(600),
      })
      .strict(),
    workspace: z
      .object({
        startupWorkspaceTarget: z.enum(['resume', 'default', 'unfiled']),
        updateTrack: z.enum(['stable', 'beta']),
      })
      .strict(),
    browser: z
      .object({
        browserAutomationMode: z.enum(BROWSER_AUTOMATION_MODES),
        defaultZoomMode: z.enum(['fit', 'manual']),
        browserAddressBarAutoHide: z.boolean(),
        browserSearchEngine: z.enum(BROWSER_SEARCH_ENGINES),
        defaultDeviceMode: z.enum(['desktop', 'mobile']),
        downloadLocationMode: z.enum(DOWNLOAD_LOCATION_MODES),
        customDownloadDirectory: pathString,
      })
      .strict(),
    network: z
      .object({
        networkProxyMode: z.enum(['off', 'manual', 'direct', 'core']),
        networkProxyUrl: z.string().trim().max(512),
        networkProxyBypass: z.string().max(4096),
      })
      .strict(),
    cad: z
      .object({
        cadBackend: z.enum(['none', 'local-freecad', 'managed-freecad', 'occt-experimental']),
        freecadPath: pathString,
        cadCacheEnabled: z.boolean(),
        cadCacheLimitMb: z.number().finite().int().min(128).max(1_048_576),
      })
      .strict(),
    gitBackup: z
      .object({
        gitBackupUsername: z.string().max(256),
      })
      .strict(),
    agent: z
      .object({
        permissionMode: z.enum(PERMISSION_MODES),
        autoProjectAccess: z.enum(AUTO_ACCESS_CHOICES),
        personalSpaceFullAccess: z.boolean(),
        promptSuggestions: z.boolean(),
        disabledAgentToolModules: z.array(z.string().min(1).max(256)).max(128),
        defaultAgentRoleRef: z
          .object({
            roleId: z
              .string()
              .trim()
              .min(1)
              .max(128)
              .regex(/^[A-Za-z0-9._-]+$/),
            version: z.number().int().positive().max(1_000_000),
          })
          .strict(),
        claudeRuntimeSource: z.enum(['bundled', 'managed', 'system', 'custom']),
        claudeCodePath: pathString,
        claudeManagedVersion: z
          .string()
          .max(64)
          .regex(/^$|^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/),
      })
      .strict(),
  })
  .strict()

export type GeneralDeclarativeSettings = z.infer<typeof generalDeclarativeSettingsSchema>

export const keybindingsDeclarativeSettingsSchema = z
  .object({
    schemaVersion: z.literal(1),
    macShortcutLayout: z.enum(['pending', 'classic', 'standard']),
    macNewTabTarget: z.enum(['terminal', 'markdown']),
    macShortcutBackup: z
      .object({
        layout: z.enum(['pending', 'classic', 'standard']),
        target: z.enum(['terminal', 'markdown']),
        overrides: keybindingOverridesDeclarativeSchema,
      })
      .strict()
      .nullable(),
    keybindingOverrides: keybindingOverridesDeclarativeSchema,
  })
  .strict()

export type KeybindingsDeclarativeSettings = z.infer<typeof keybindingsDeclarativeSettingsSchema>

export function toGeneralDeclarativeSettings(settings: AppSettings): GeneralDeclarativeSettings {
  return {
    schemaVersion: 1,
    appearance: {
      themeSource: settings.themeSource,
      appZoomLevel: settings.appZoomLevel,
      clockTimeZone: settings.clockTimeZone,
      workbenchName: settings.workbenchName,
      workbenchIconFile: settings.workbenchIconFile,
    },
    editor: {
      editorFontFamily: settings.editorFontFamily,
      editorFontSize: settings.editorFontSize,
      editorTabSize: settings.editorTabSize,
      editorWordWrap: settings.editorWordWrap,
      markdownAutoSave: settings.markdownAutoSave,
      editorLineNumbers: settings.editorLineNumbers,
      showHiddenFiles: settings.showHiddenFiles,
    },
    notifications: {
      notifySchedule: settings.notifySchedule,
      notifyCondition: settings.notifyCondition,
      notifyApproval: settings.notifyApproval,
      notifySuccess: settings.notifySuccess,
      notifyFailure: settings.notifyFailure,
      notifyMessage: settings.notifyMessage,
      notifyPreview: settings.notifyPreview,
    },
    voiceInput: {
      voiceInputDeviceId: settings.voiceInputDeviceId,
      voiceInputSilenceTimeoutSec: settings.voiceInputSilenceTimeoutSec,
    },
    workspace: {
      startupWorkspaceTarget: settings.startupWorkspaceTarget,
      updateTrack: settings.updateTrack,
    },
    browser: {
      browserAutomationMode: settings.browserAutomationMode,
      defaultZoomMode: settings.defaultZoomMode,
      browserAddressBarAutoHide: settings.browserAddressBarAutoHide,
      browserSearchEngine: settings.browserSearchEngine,
      defaultDeviceMode: settings.defaultDeviceMode,
      downloadLocationMode: settings.downloadLocationMode,
      customDownloadDirectory: settings.customDownloadDirectory,
    },
    network: {
      networkProxyMode: settings.networkProxyMode,
      networkProxyUrl: settings.networkProxyUrl,
      networkProxyBypass: settings.networkProxyBypass,
    },
    cad: {
      cadBackend: settings.cadBackend,
      freecadPath: settings.freecadPath,
      cadCacheEnabled: settings.cadCacheEnabled,
      cadCacheLimitMb: settings.cadCacheLimitMb,
    },
    gitBackup: {
      gitBackupUsername: settings.gitBackupUsername,
    },
    agent: {
      permissionMode: settings.permissionMode,
      autoProjectAccess: settings.autoProjectAccess,
      personalSpaceFullAccess: settings.personalSpaceFullAccess,
      promptSuggestions: settings.promptSuggestions,
      disabledAgentToolModules: [...settings.disabledAgentToolModules],
      defaultAgentRoleRef: { ...settings.defaultAgentRoleRef },
      claudeRuntimeSource: settings.claudeRuntimeSource,
      claudeCodePath: settings.claudeCodePath,
      claudeManagedVersion: settings.claudeManagedVersion,
    },
  }
}

export function flattenGeneralDeclarativeSettings(
  input: GeneralDeclarativeSettings,
): Partial<AppSettings> {
  return {
    ...input.appearance,
    ...input.editor,
    ...input.notifications,
    ...input.voiceInput,
    ...input.workspace,
    ...input.browser,
    ...input.network,
    ...input.cad,
    ...input.gitBackup,
    ...input.agent,
  }
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (typeof left !== typeof right || left === null || right === null) return false
  if (typeof left !== 'object') return false
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => deepEqual(item, right[index]))
  }
  if (Array.isArray(right)) return false
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord)
  const rightKeys = Object.keys(rightRecord)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every(
    (key) => Object.hasOwn(rightRecord, key) && deepEqual(leftRecord[key], rightRecord[key]),
  )
}

export function diffGeneralDeclarativeSettings(
  current: AppSettings,
  parsed: GeneralDeclarativeSettings,
): Partial<AppSettings> {
  const flat = flattenGeneralDeclarativeSettings(parsed)
  const diff: Partial<AppSettings> = {}
  for (const key of Object.keys(flat) as Array<keyof typeof flat>) {
    if (!deepEqual(current[key], flat[key])) {
      ;(diff as Record<string, unknown>)[key] = flat[key]
    }
  }
  return diff
}

export function toKeybindingsDeclarativeSettings(
  settings: AppSettings,
): KeybindingsDeclarativeSettings {
  return {
    schemaVersion: 1,
    macShortcutLayout: settings.macShortcutLayout,
    macNewTabTarget: settings.macNewTabTarget,
    macShortcutBackup: settings.macShortcutBackup
      ? {
          layout: settings.macShortcutBackup.layout,
          target: settings.macShortcutBackup.target,
          overrides: settings.macShortcutBackup.overrides.map((override) => ({
            commandId: override.commandId,
            bindings: override.bindings.map((binding) => ({
              code: binding.code,
              modifiers: [...binding.modifiers],
            })),
          })),
        }
      : null,
    keybindingOverrides: settings.keybindingOverrides.map((override) => ({
      commandId: override.commandId,
      bindings: override.bindings.map((binding) => ({
        code: binding.code,
        modifiers: [...binding.modifiers],
      })),
    })),
  }
}

export function diffKeybindingsDeclarativeSettings(
  current: AppSettings,
  parsed: KeybindingsDeclarativeSettings,
): Partial<AppSettings> {
  const flat: Pick<
    AppSettings,
    'macShortcutLayout' | 'macNewTabTarget' | 'macShortcutBackup' | 'keybindingOverrides'
  > = {
    macShortcutLayout: parsed.macShortcutLayout,
    macNewTabTarget: parsed.macNewTabTarget,
    macShortcutBackup: parsed.macShortcutBackup,
    keybindingOverrides: parsed.keybindingOverrides,
  }
  const diff: Partial<AppSettings> = {}
  for (const key of Object.keys(flat) as Array<keyof typeof flat>) {
    if (!deepEqual(current[key], flat[key])) {
      ;(diff as Record<string, unknown>)[key] = flat[key]
    }
  }
  return diff
}

export const GENERAL_FIELD_PATHS: Readonly<Record<string, string>> = {
  themeSource: 'appearance.themeSource',
  appZoomLevel: 'appearance.appZoomLevel',
  clockTimeZone: 'appearance.clockTimeZone',
  workbenchName: 'appearance.workbenchName',
  workbenchIconFile: 'appearance.workbenchIconFile',
  editorFontFamily: 'editor.editorFontFamily',
  editorFontSize: 'editor.editorFontSize',
  editorTabSize: 'editor.editorTabSize',
  editorWordWrap: 'editor.editorWordWrap',
  markdownAutoSave: 'editor.markdownAutoSave',
  editorLineNumbers: 'editor.editorLineNumbers',
  showHiddenFiles: 'editor.showHiddenFiles',
  notifySchedule: 'notifications.notifySchedule',
  notifyCondition: 'notifications.notifyCondition',
  notifyApproval: 'notifications.notifyApproval',
  notifySuccess: 'notifications.notifySuccess',
  notifyFailure: 'notifications.notifyFailure',
  notifyMessage: 'notifications.notifyMessage',
  notifyPreview: 'notifications.notifyPreview',
  voiceInputDeviceId: 'voiceInput.voiceInputDeviceId',
  voiceInputSilenceTimeoutSec: 'voiceInput.voiceInputSilenceTimeoutSec',
  startupWorkspaceTarget: 'workspace.startupWorkspaceTarget',
  updateTrack: 'workspace.updateTrack',
  browserAutomationMode: 'browser.browserAutomationMode',
  defaultZoomMode: 'browser.defaultZoomMode',
  browserAddressBarAutoHide: 'browser.browserAddressBarAutoHide',
  browserSearchEngine: 'browser.browserSearchEngine',
  defaultDeviceMode: 'browser.defaultDeviceMode',
  downloadLocationMode: 'browser.downloadLocationMode',
  customDownloadDirectory: 'browser.customDownloadDirectory',
  networkProxyMode: 'network.networkProxyMode',
  networkProxyUrl: 'network.networkProxyUrl',
  networkProxyBypass: 'network.networkProxyBypass',
  cadBackend: 'cad.cadBackend',
  freecadPath: 'cad.freecadPath',
  cadCacheEnabled: 'cad.cadCacheEnabled',
  cadCacheLimitMb: 'cad.cadCacheLimitMb',
  gitBackupUsername: 'gitBackup.gitBackupUsername',
  permissionMode: 'agent.permissionMode',
  autoProjectAccess: 'agent.autoProjectAccess',
  personalSpaceFullAccess: 'agent.personalSpaceFullAccess',
  promptSuggestions: 'agent.promptSuggestions',
  disabledAgentToolModules: 'agent.disabledAgentToolModules',
  defaultAgentRoleRef: 'agent.defaultAgentRoleRef',
  claudeRuntimeSource: 'agent.claudeRuntimeSource',
  claudeCodePath: 'agent.claudeCodePath',
  claudeManagedVersion: 'agent.claudeManagedVersion',
}

export const SETTINGS_USER_NOTES_START = '<!-- USER-NOTES-START -->'
export const SETTINGS_USER_NOTES_END = '<!-- USER-NOTES-END -->'

export function buildSettingsAgentsMarkdown(existingContent?: string): string {
  let userNotes = '在此记录你的个人配置偏好备注，Studio 更新说明模板时会保留本区块内容。'
  if (existingContent) {
    const startIdx = existingContent.indexOf(SETTINGS_USER_NOTES_START)
    const endIdx = existingContent.indexOf(SETTINGS_USER_NOTES_END)
    if (startIdx >= 0 && endIdx > startIdx) {
      const extracted = existingContent
        .slice(startIdx + SETTINGS_USER_NOTES_START.length, endIdx)
        .trim()
      if (extracted) userNotes = extracted
    }
  }

  return `# CCLink Studio 设置空间（声明式配置目录）

本目录（\`~/CCLink Studio/设置\`）是 CCLink Studio 的固定设置能力空间（ADR 0094）。
你（设置 Agent）可以直接读取并修改本目录下的声明式配置文件；主进程校验通过后会**实时热更新内存状态与左侧设置界面**，无需重启应用。

## 文件职责

- \`general.json\`：外观主题（\`appearance.themeSource\`: \`"dark" | "light" | "system"\`）、界面缩放（\`-5\` 至 \`5\`）、时区、编辑器（字号 \`11\`–\`24\`、字体、Tab 宽度、自动换行、自动保存、行号、隐藏文件）、通知偏好、语音输入、启动工作空间、浏览器、网络代理、CAD 后端、GitHub 备份用户名及 Agent 基础运行偏好。
- \`keybindings.json\`：macOS 快捷键布局（\`"standard" | "classic" | "pending"\`）、新标签目标（\`"terminal" | "markdown"\`）与自定义快捷键覆盖表 \`keybindingOverrides\`。

## 安全与权限红线（主进程强制拦截）

1. **严禁写入任何明文密钥或令牌**：
   - API Key、Access/Refresh Token、SSH 密码、代理订阅链接与 Cookie 全部保存在受保护的 \`userData\` 凭证库中，永不进入本目录。
   - 若文件内出现敏感字段（如 \`apiKey\`、\`token\`、\`password\`）或疑似密钥文本（如 \`sk-*\`、\`ghp_*\`），主进程将拒绝加载该文件并保持原运行态。遇到需要配置密钥的操作，请引导用户在左侧设置界面中填写。
2. **严禁通过改写文件静默扩权**：
   - \`browser.customDownloadDirectory\`、\`appearance.workbenchName\`、\`appearance.workbenchIconFile\` 必须通过左侧设置界面的系统选择器或外观面板修改。
   - 提高 \`agent.permissionMode\`（如 \`strict → auto/full\`）、将 \`agent.autoProjectAccess\` 设为 \`"machine"\`、开启 \`agent.personalSpaceFullAccess\` 或恢复已禁用的 \`agent.disabledAgentToolModules\`，必须由用户本人在 Studio 界面操作；向更严格方向收窄可直接修改文件生效。
3. **错误不覆盖保护**：
   - 当 JSON 语法或字段值不合法时，主进程不会覆盖你的修改，并会在设置页顶部与「运行状态与诊断」输出精确字段路径与原因，修正后保存即可恢复同步。

${SETTINGS_USER_NOTES_START}
${userNotes}
${SETTINGS_USER_NOTES_END}
`
}
