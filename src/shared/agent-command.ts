/**
 * Agent 输入框 “/” 命令（ADR 0032）。
 *
 * - Studio 命令由 Studio 执行，与后端无关；
 * - 后端原生命令只透传经过审阅的允许清单；会改变会话、模型、权限、配置或账号的命令一律不透传；
 * - 未知内置命令默认不透传，新版本 SDK 出现的命令需审阅后再加入允许清单。
 */

export type AgentCommandSource = 'studio' | 'claude-code'

export type StudioAgentCommandId =
  | 'new'
  | 'compact'
  | 'model'
  | 'runtime'
  | 'permission'
  | 'diagnostics'

export interface AgentCommandSummary {
  /** 不含前导 “/” 的命令名。 */
  name: string
  description: string
  argumentHint: string
  source: AgentCommandSource
}

export interface StudioAgentCommand extends AgentCommandSummary {
  source: 'studio'
  id: StudioAgentCommandId
}

export const STUDIO_AGENT_COMMANDS: readonly StudioAgentCommand[] = Object.freeze([
  {
    id: 'new',
    name: 'new',
    description: '新建对话',
    argumentHint: '',
    source: 'studio',
  },
  {
    id: 'compact',
    name: 'compact',
    description: '压缩当前对话上下文',
    argumentHint: '[保留重点]',
    source: 'studio',
  },
  {
    id: 'model',
    name: 'model',
    description: '选择模型',
    argumentHint: '',
    source: 'studio',
  },
  {
    id: 'runtime',
    name: 'runtime',
    description: '切换运行环境（Claude Code / Codex）',
    argumentHint: '',
    source: 'studio',
  },
  {
    id: 'permission',
    name: 'permission',
    description: '切换权限模式',
    argumentHint: '',
    source: 'studio',
  },
  {
    id: 'diagnostics',
    name: 'diagnostics',
    description: '复制完整诊断日志',
    argumentHint: '',
    source: 'studio',
  },
])

/** 经审阅可原样透传给 Claude Code 的原生命令。只读或只走现有工具确认链路。 */
const CLAUDE_CODE_PASSTHROUGH_ALLOWLIST = new Set([
  'review',
  'security-review',
  'code-review',
  'simplify',
  'init',
  'debug',
  'context',
  'deep-research',
  'dataviz',
  'claude-api',
  'recap',
])

/** 有 Studio 等价实现的原生命令：改走 Studio，保证 Studio 仍是会话与模型的唯一状态所有者。 */
const NATIVE_REDIRECTS: Readonly<Record<string, StudioAgentCommandId>> = Object.freeze({
  clear: 'new',
  reset: 'new',
  new: 'new',
  compact: 'compact',
  model: 'model',
})

/**
 * 已知不透传的 Claude Code 原生命令：ADR 0032 拦截名单，加上 SDK 0.3.211 命令目录里未经审阅的内置命令。
 * 名单外、也不在当前命令目录里的 “/xxx” 视为普通文字。
 */
const CLAUDE_CODE_BLOCKED_COMMANDS = new Set([
  // 会话与上下文
  'resume',
  'rewind',
  'exit',
  'quit',
  'rename',
  'goal',
  // 模型、运行环境与配置
  'fast',
  'effort',
  'output-style',
  'config',
  'update-config',
  'status-line',
  'statusline',
  'terminal-setup',
  'vim',
  'color',
  'reload-skills',
  // 权限与扩展面
  'permissions',
  'approvals',
  'mcp',
  'hooks',
  'agents',
  'add-dir',
  'sandbox',
  'ide',
  'install-github-app',
  'plugin',
  'plugins',
  'auto-mode-setup',
  'fewer-permission-prompts',
  // 账号
  'login',
  'logout',
  'upgrade',
  'privacy-settings',
  // 其余未审阅的内置命令（SDK 0.3.211）
  'loop',
  'batch',
  'run',
  'verify',
  'doctor',
  'heapdump',
  'usage',
  'insights',
  'skill-doctor',
  'run-skill-generator',
  'design',
  'design-sync',
  'design-consent',
  'design-revoke',
  'team-onboarding',
  '__remote-workflow',
])

export type NativeCommandDecision =
  | { kind: 'passthrough' }
  | { kind: 'redirect'; studioCommand: StudioAgentCommandId }
  | { kind: 'blocked'; reason: string }
  | { kind: 'text' }

export function normalizeCommandName(name: string): string {
  return name.trim().replace(/^\//, '').toLowerCase()
}

/**
 * @param knownCatalog 当前 SDK 命令目录中的命令名；目录里出现但未审阅的内置命令同样不透传。
 */
export function classifyClaudeNativeCommand(
  name: string,
  knownCatalog?: ReadonlySet<string>,
): NativeCommandDecision {
  const normalized = normalizeCommandName(name)
  const redirect = NATIVE_REDIRECTS[normalized]
  if (redirect) return { kind: 'redirect', studioCommand: redirect }
  if (CLAUDE_CODE_PASSTHROUGH_ALLOWLIST.has(normalized)) return { kind: 'passthrough' }
  if (CLAUDE_CODE_BLOCKED_COMMANDS.has(normalized) || knownCatalog?.has(normalized)) {
    return {
      kind: 'blocked',
      reason: `/${normalized} 可能改变 Claude Code 的会话、模型、权限或配置，Studio 不透传这个命令`,
    }
  }
  return { kind: 'text' }
}

export function findStudioCommand(name: string): StudioAgentCommand | null {
  const normalized = normalizeCommandName(name)
  return STUDIO_AGENT_COMMANDS.find((command) => command.name === normalized) ?? null
}

/**
 * 输入框里的 “/命令” 由 Studio 执行时对应的命令：Studio 命令本身，或有 Studio 等价实现的
 * 原生别名（/clear、/reset → /new）。所有运行环境一致，别名不再透传给后端或被当作正文。
 */
export function resolveStudioCommand(name: string): StudioAgentCommand | null {
  const direct = findStudioCommand(name)
  if (direct) return direct
  const redirect = NATIVE_REDIRECTS[normalizeCommandName(name)]
  return redirect
    ? (STUDIO_AGENT_COMMANDS.find((command) => command.id === redirect) ?? null)
    : null
}

export interface ParsedSlashCommand {
  name: string
  args: string
}

/** 只识别整条消息以 “/命令名” 开头的情况；路径（/Users/...）与正文中的斜杠不算命令。 */
export function parseLeadingSlashCommand(text: string): ParsedSlashCommand | null {
  const match = /^\/([A-Za-z][\w:-]{0,63})(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return null
  const raw = match[1].toLowerCase()
  const name = raw.startsWith('claude:') ? raw.slice('claude:'.length) : raw
  if (!name) return null
  return { name, args: (match[2] ?? '').trim() }
}

export interface NativeCommandDescriptor {
  name: string
  description: string
  argumentHint: string
}

/** 把 SDK 返回的命令目录收敛为可透传的条目。 */
export function toPassthroughClaudeCommands(
  commands: readonly NativeCommandDescriptor[],
): AgentCommandSummary[] {
  const seen = new Set<string>()
  const result: AgentCommandSummary[] = []
  for (const command of commands) {
    const name = normalizeCommandName(command.name)
    if (!name || seen.has(name)) continue
    if (classifyClaudeNativeCommand(name).kind !== 'passthrough') continue
    seen.add(name)
    result.push({
      name,
      description: String(command.description ?? '').slice(0, 300),
      argumentHint: String(command.argumentHint ?? '').slice(0, 80),
      source: 'claude-code',
    })
  }
  return result
}
