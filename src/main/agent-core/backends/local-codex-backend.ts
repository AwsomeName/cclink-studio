import { terminalToolSummary, isTerminalRead } from './terminal-tool-summary'
import {
  PromptSuggestionLine,
  SUGGESTION_INSTRUCTION,
  publishSuggestion,
} from './prompt-suggestion'
import { CodexWorkspaceCommands, workspaceCommandProfile } from './codex-workspace-command'
import { isWorkspaceCommand } from '../tools/workspace-command'
import { productionHosts } from '../../hosts/host-agent-exposure'
import { codexCommand, codexPatch, expandsCodexGrant } from '../tools/codex-approval'
import { codexUsageLimit } from '../../../shared/agent-handoff'
import { needsQuotaReview } from './quota-handoff'
import {
  protectedSource,
  customReadRoots,
  withinSource,
  guardAgentCommand,
  assertAgentTarget,
} from '../tools/space-source-protection'
import {
  codexCommandProfile,
  ownerCommandBoundary,
  verifyCodexCommandSandbox,
} from './owner-command-sandbox'
import {
  macDeskProjectInstructions,
  createMacOwnerCommandRunner,
  macOwnerCommandUnavailable,
  macOwnerShell,
} from './macos-owner-command'
import { runOwnerArgv, runOwnerShellCommand } from './owner-shell-command'
import { deskPathAccess } from '../../owner/owner-desk-files'
import { machineWriteProtected } from '../../fs/machine-access'
import { randomUUID } from 'node:crypto'
import { isOwnerConversationId } from '../../../shared/owner/profile'
import { boardDesignTools } from '../../eda/board-design'
import { canInheritNativeMcp } from './native-mcp'
import { backendWorkspacePath } from './workspace-path'
import { resolve, relative, isAbsolute, sep, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { McpToolHost } from '../tools/tool-host'
import type { MachineAccessGrant, ToolExecutionContext } from '../tools/types'
import { filterToolsByScope, type AgentScope } from '../runtime/scope'
import type { AgentEventHandler, AgentSendOptions, IAgentBackend } from './types'
import { CodexAppServer, type CodexMessage } from './codex-app-server'
import { CodexThreadTools } from './codex-thread-tools'
import { EDITOR_WRITE_GUIDANCE, agentImageOutputGuidance } from './editor-write-guidance'
import { MACHINE_ACCESS_GUIDANCE, LIMITED_ACCESS_GUIDANCE } from './machine-access-guidance'
import {
  CodexRuntimeError,
  assertCodexPermissionBoundary,
  assertNativeChatgptConfiguration,
} from './codex-runtime-policy'
import type { CodexRuntimeDiagnostic } from '../../../shared/codex-runtime'
import { TurnSupplements, steerParams } from '../turn-supplements'
import type {
  AgentSupplementInput,
  AgentSupplementResult,
  AgentContextUsageSnapshot,
} from '../../../shared/agent-protocol'
import type { CreateModelUsageObserver, ModelUsageObserver } from '../../../shared/model-usage'
import { resolveProjectedSymlinkTarget } from './claude-native-scheduling-policy'

class CodexUsageLimit extends Error {}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * Codex app-server `thread/tokenUsage/updated` → context window snapshot. The latest response's
 * `last.totalTokens` is what currently occupies the window (Codex TUI uses the same figure);
 * without `modelContextWindow` there is no honest percentage, so no snapshot.
 */
export function codexContextUsageSnapshot(
  tokenUsage: Record<string, unknown>,
  model: string | null,
  now = Date.now(),
): AgentContextUsageSnapshot | null {
  const maxTokens = count(tokenUsage.modelContextWindow)
  const used = count(record(tokenUsage.last).totalTokens)
  if (!maxTokens || used === null) return null
  return {
    totalTokens: used,
    maxTokens,
    rawMaxTokens: maxTokens,
    percentage: Math.min(100, Math.round((used / maxTokens) * 1000) / 10),
    model: model ?? '',
    categories: [],
    autoCompactThreshold: null,
    isAutoCompactEnabled: true,
    capturedAt: now,
  }
}

/** Validate both ends of a native rename, including missing destinations behind symlinks. */
export async function codexPatchAllowed(
  changes: Record<string, unknown>[],
  cwd: string,
  desk?: ToolExecutionContext['ownerDeskFiles'],
  machine?: MachineAccessGrant,
  fullLocalAccess = false,
): Promise<boolean> {
  if (!changes.length) return false
  try {
    const root = await resolveProjectedSymlinkTarget(cwd)
    for (const change of changes) {
      const kind = record(change.kind)
      if (!['add', 'delete', 'update'].includes(text(kind.type))) return false
      const paths = [change.path]
      for (const destination of [kind.move_path, kind.movePath])
        if (destination !== null && destination !== undefined) paths.push(destination)
      for (const path of paths) {
        if (typeof path !== 'string' || !path.trim()) return false
        const target = await resolveProjectedSymlinkTarget(resolve(cwd, path))
        await assertAgentTarget(target, true)
        if (desk && deskPathAccess(desk, target) !== 'write') return false
        if (machine && !desk) {
          if (machineWriteProtected(machine, target)) return false
          continue
        }
        if (fullLocalAccess && !desk) continue
        const rel = relative(root, target)
        if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false
      }
    }
    return true
  } catch {
    return false
  }
}

export class LocalCodexBackend implements IAgentBackend {
  readonly exactCancellationSupported = true
  private handler: AgentEventHandler | null = null
  private server: CodexAppServer | null = null
  private sessionId: string | null = null
  private turnId: string | null = null
  private supplements?: TurnSupplements
  private scope: AgentScope = { kind: 'all' }
  private commandAbort: AbortController | undefined
  private ownerFullAccess = false
  private active = false
  private sawTool = false
  private cancelled = false
  private destroyed = false
  private sessionToken: string | null = null
  private finish: ((error?: Error) => void) | null = null
  private context: ToolExecutionContext = {}
  private cwd = ''
  private nativeToolsAllowed = true
  private preventEscalation = false
  private commandDenials = new Map<string, string>()
  private items = new Map<string, Record<string, unknown>>()
  private currentText = ''
  /** Final answer only: the last agent message item, matching Claude Code's `result`. */
  private finalText = ''
  private textItemId: unknown = null
  private suggestionLine?: PromptSuggestionLine
  private externalTools = new Map<string, Set<string>>()
  private allowedStudioTools = new Set<string>()
  private runDone: Promise<void> | null = null
  private diagnostic: CodexRuntimeDiagnostic | undefined
  private usage: ModelUsageObserver | undefined
  private model: string | null = null
  private lastContextUsage: AgentContextUsageSnapshot | null = null
  private operation: 'message' | 'compact' = 'message'

  constructor(
    private readonly toolHost: McpToolHost,
    private readonly getWorkspacePath?: () => string,
    private readonly usageOptions: {
      createUsageObserver?: CreateModelUsageObserver
      codexHome?: string
    } = {},
  ) {}

  onEvent(handler: AgentEventHandler): void {
    this.handler = handler
  }
  setScope(scope: AgentScope): void {
    this.scope = scope
  }
  getStatus() {
    return { connected: this.active, sessionId: this.sessionId, codexDiagnostic: this.diagnostic }
  }
  getSessionId(): string | null {
    return this.sessionId
  }
  setSessionId(id: string | null): void {
    if (id !== this.sessionId) this.lastContextUsage = null
    this.sessionId = id
  }
  resetSession(): void {
    this.sessionId = null
    this.lastContextUsage = null
  }
  async getContextUsage(): Promise<AgentContextUsageSnapshot | null> {
    return this.lastContextUsage
  }

  async sendMessage(message: string, options: AgentSendOptions = {}): Promise<void> {
    await this.run(message, options, 'message')
  }

  /** Manual compaction: resume the same thread, then `thread/compact/start` runs as a turn. */
  async compact(instructions?: string, options: AgentSendOptions = {}): Promise<void> {
    if (!this.sessionId) throw new Error('当前会话还没有可压缩的 Codex 会话')
    // Codex compaction takes no focus hint.
    const focus = instructions?.trim()
    await this.run(focus ? `/compact ${focus}` : '/compact', options, 'compact')
  }

  private async run(
    message: string,
    options: AgentSendOptions,
    operation: 'message' | 'compact',
  ): Promise<void> {
    if (this.active || this.destroyed) throw new Error('Codex 当前不可开始新运行')
    this.sawTool = needsQuotaReview(options)
    this.operation = operation
    const preCompactUsage = operation === 'compact' ? this.lastContextUsage : null
    this.active = true
    let resolveRun!: () => void
    this.runDone = new Promise((resolve) => {
      resolveRun = resolve
    })
    let exhausted = false
    let succeeded = false
    let completedTurnId: string | null = null
    this.cancelled = false
    this.currentText = ''
    this.finalText = ''
    this.textItemId = null
    const target =
      operation === 'message' && !options.promptSuggestion?.signal.aborted
        ? options.promptSuggestion
        : undefined
    // A resumed thread may repeat the previous developer instructions after the switch
    // was turned off. Keep stripping the reserved line, but never deliver it without a target.
    const resumedChat = operation === 'message' && this.sessionId && options.interactiveLocalMessage
    this.suggestionLine = target || resumedChat ? new PromptSuggestionLine() : undefined
    this.items.clear()
    this.commandDenials.clear()
    this.externalTools.clear()
    const workspacePath = backendWorkspacePath(options, this.getWorkspacePath)
    const global = options.resourceContext?.workspace.ref.kind === 'global'
    this.cwd = resolve(workspacePath || tmpdir())
    if (
      options.boardDesign &&
      (!options.disableBuiltinTools ||
        !options.allowedTools ||
        !options.runId ||
        !options.conversationId ||
        !workspacePath ||
        options.machineAccess ||
        options.ownerExecutionId ||
        options.ownerSession ||
        options.terminalMounts?.length ||
        this.scope.kind !== 'all')
    )
      throw new Error('逐步绘板的运行权限不完整，已停止。')
    const unattendedReads = this.toolHost.allowsUnattendedNativeReads(options.permissionMode)
    const bot = isOwnerConversationId(options.conversationId)
    const brokeredCommand =
      bot &&
      !global &&
      this.scope.kind === 'all' &&
      !options.forceVisibleBrowser &&
      (!options.disableBuiltinTools || !!options.ownerExecutionId)
    const workspaceKey = options?.resourceContext
      ? options.resourceContext.workspace.key
      : (options?.workspacePath?.trim() ?? null)
    const allowed =
      options.ownerExecutionId && brokeredCommand && options.allowedTools
        ? [...options.allowedTools, 'owner_command']
        : options.allowedTools
    const machine = options.ownerDeskFiles ? undefined : options.machineAccess
    this.context = {
      conversationId: options.conversationId,
      agentRunId: options.runId,
      ...(options.boardDesign ? { boardDesign: options.boardDesign } : {}),
      pdfMounts: options.pdfMounts,
      terminalMounts: options.terminalMounts,
      permissionMode: options.permissionMode,
      agentGoal: operation === 'message' ? options.agentGoal : undefined,
      workspaceKey,
      ownerAllowedTools: options?.ownerSession?.affairId
        ? (allowed?.map((name) => name.replace(/^mcp__cclink_studio__/, '')) ?? [])
        : undefined,
      ownerSession: options.ownerSession,
      ownerDeskFiles: options.ownerDeskFiles,
      trustedWorkspace: workspacePath
        ? {
            kind: 'local',
            rootPath: this.cwd,
            workspaceKey: workspaceKey ?? this.cwd,
            ...(machine ? { machineAccess: machine } : {}),
          }
        : { kind: 'global', workspaceKey: null },
      scheduledTaskPolicy: options.scheduledTaskPolicy,
      articlePublishingPolicy: options.articlePublishingPolicy,
      imageResearchPolicy: options.imageResearchPolicy,
      ownerExecutionId: options.ownerExecutionId,
      ownerExternalInput: options.ownerExternalInput,
      ...(options.workTaskPolicy ? { workTaskPolicy: options.workTaskPolicy } : {}),
      agentBackend: 'codex',
      ...(canInheritNativeMcp(options, this.scope, operation) ? { nativeMcp: true } : {}),
      agentScope: this.scope,
      browserAttachment: options.browserAttachment,
      ...(options.forceVisibleBrowser ? { forceVisibleBrowser: true } : {}),
    }
    const fullLocal = this.toolHost.hasFullLocalAccess?.(this.context) ?? false
    this.nativeToolsAllowed =
      !bot &&
      (!global || fullLocal) &&
      this.scope.kind === 'all' &&
      !options.forceVisibleBrowser &&
      !options.disableBuiltinTools &&
      unattendedReads
    const unrestrictedNative = fullLocal && this.nativeToolsAllowed
    // Codex must still announce native commands when some may target a production host.
    // The broker allows everything else in full access without a prompt (ADR 0037).
    const announceCommands = unrestrictedNative && productionHosts().any
    const fullMachine = this.nativeToolsAllowed && (!!machine || unrestrictedNative)
    let commands: CodexWorkspaceCommands | undefined
    const threadTools = new CodexThreadTools()
    const server = new CodexAppServer(
      (event) => {
        if (this.server !== server || this.cancelled) return
        commands?.observe(event)
        const failure = threadTools.observe(event)
        if (failure) {
          this.finish?.(failure)
          server.close()
          return
        }
        this.handleMessage(event)
      },
      (error) => this.finish?.(error),
    )
    this.server = server
    const desk = options.ownerDeskFiles
    try {
      const authority = brokeredCommand
        ? await ownerCommandBoundary(this.context, fullLocal)
        : undefined
      // ADR 0055: a full-access Bot runs commands in the user's login shell, not a sandbox.
      const fullAccess = !!authority && authority.level === 'full' && !authority.memoryOnly
      this.ownerFullAccess = fullAccess
      const commandAbort =
        machine?.automaticProject ||
        (brokeredCommand && (fullAccess || process.platform === 'darwin'))
          ? new AbortController()
          : undefined
      this.commandAbort = commandAbort
      if (machine?.automaticProject) this.context.abortSignal = commandAbort?.signal
      const macRunner =
        authority && commandAbort && !fullAccess
          ? createMacOwnerCommandRunner(authority, commandAbort.signal)
          : undefined
      const commandProfile = macRunner || fullAccess ? undefined : codexCommandProfile(authority)
      server.recordNativeTools({
        allowed: this.nativeToolsAllowed,
        scopeAll: this.scope.kind === 'all',
        forceVisibleBrowser: Boolean(options.forceVisibleBrowser),
        disableBuiltinTools: Boolean(options.disableBuiltinTools),
        unattendedReads,
      })
      if (this.cancelled) return
      const source = protectedSource()
      const restricted = source && !fullMachine && this.nativeToolsAllowed
      this.preventEscalation = !!restricted
      const custom = restricted
        ? customReadRoots(await resolveProjectedSymlinkTarget(this.cwd))
        : []
      if (
        restricted &&
        (withinSource(await resolveProjectedSymlinkTarget(this.cwd), source) ||
          custom.some((p) => withinSource(this.cwd, p)))
      )
        throw Error('请从个性化设置打开空间定制 Agent')
      if (
        restricted &&
        this.context.nativeMcp &&
        !global &&
        workspacePath &&
        process.platform === 'darwin'
      ) {
        const root = await resolveProjectedSymlinkTarget(this.cwd)
        const profile = workspaceCommandProfile(root, [source!, ...custom])
        commands = new CodexWorkspaceCommands(
          server,
          root,
          profile.id,
          () => this.server === server && !!this.finish && !this.cancelled,
        )
        this.context.workspaceCommands = commands
        await server.start(this.cwd, profile)
      } else if (fullMachine && source) await server.start(this.cwd, commandProfile, true)
      else await server.start(this.cwd, commandProfile)
      if (authority && (macRunner || commandProfile)) {
        this.context.ownerCommandStatus = macRunner?.status
        const run =
          macRunner?.run ??
          ((argv: string[], timeoutMs: number) =>
            server.request('command/exec', {
              command: argv,
              cwd: this.cwd,
              timeoutMs,
              outputBytesCap: 32_768,
              permissionProfile: commandProfile!.id,
            }))
        if (macRunner) {
          try {
            const health = await run(['/usr/bin/true'], 5000)
            if (health.exitCode !== 0)
              macRunner.status.unavailableReason = macOwnerCommandUnavailable
          } catch {
            macRunner.status.unavailableReason = macOwnerCommandUnavailable
          }
        }
        const protectedPath = desk ? desk.deniedRoots.at(-1) : join(this.cwd, '.owner.json')
        const verified =
          !macRunner?.status.unavailableReason &&
          !!protectedPath &&
          (await verifyCodexCommandSandbox((argv) => run(argv, 5000), protectedPath, authority))
        if (verified)
          this.context.ownerVerifiedCommandScope = {
            protected: authority.protected,
            writable: authority.writable,
          }
        else this.context.ownerCommandNeedsConfirmation = true

        this.context.runOwnerCommand = async (command, confirmed, signal) => {
          if (this.server !== server || !this.active || this.cancelled)
            throw Error('原生命令运行已结束')
          if (!verified && !confirmed) throw Error('此命令需要逐次确认')
          if (macRunner) {
            const current = await ownerCommandBoundary(this.context, fullLocal)
            if (
              !current ||
              current.cwd !== authority.cwd ||
              current.protected.some((p) => !authority.protected.includes(p)) ||
              authority.writable.some((p) => !current.writable.includes(p))
            )
              throw Error('Bot 命令的文件授权已变化，请开始新一轮运行')
          }
          const shell = macRunner
            ? macOwnerShell(command)
            : process.platform === 'win32'
              ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', command]
              : ['/bin/bash', '--noprofile', '--norc', '-c', command]
          return run(shell, 50_000, signal)
        }
      } else if (authority && fullAccess && commandAbort) {
        this.context.ownerCommandStatus = {}
        this.context.ownerVerifiedCommandScope = {
          protected: authority.protected,
          writable: authority.writable,
        }
        const cwd = this.cwd
        this.context.runOwnerCommand = async (command, _confirmed, signal) => {
          if (this.server !== server || !this.active || this.cancelled)
            throw Error('原生命令运行已结束')
          const current = await ownerCommandBoundary(this.context, fullLocal)
          if (!current || current.level !== 'full' || current.cwd !== authority.cwd)
            throw Error('Bot 的权限级别或工作目录已变化，请开始新一轮运行')
          return runOwnerShellCommand(
            command,
            cwd,
            signal ? AbortSignal.any([commandAbort.signal, signal]) : commandAbort.signal,
          )
        }
      }
      const account = await server.request('account/read', { refreshToken: false })
      server.recordAccount(account)
      assertNativeChatgptConfiguration(account, {})
      const loaded = await server.request('config/read', { cwd: this.cwd, includeLayers: false })
      assertNativeChatgptConfiguration(account, record(loaded.config))
      server.markReady()
      this.diagnostic = server.getDiagnostic()
      const config: Record<string, unknown> = {}
      let projectInstructions = ''
      if (desk && (macRunner || (fullAccess && process.platform === 'darwin'))) {
        config.default_permissions = ':read-only'
        config.project_doc_max_bytes = 0
        projectInstructions = await macDeskProjectInstructions(
          this.cwd,
          record(loaded.config),
          (argv) => (macRunner ? macRunner.run(argv, 5000) : runOwnerArgv(argv, this.cwd, 5000)),
        )
      }
      // app-server deep-merges thread overrides. Never reserialize inherited headers,
      // environment, arguments or URLs. Leave the CLI's tool filters and transport intact.
      const mcpServers: Record<string, unknown> = Object.create(null)
      const inherited = new Set<string>()
      for (const [name, value] of Object.entries(record(record(loaded.config).mcp_servers))) {
        if (name === 'cclink_studio' || name.startsWith('cclink_studio__'))
          throw new CodexRuntimeError(
            'CODEX_TOOL_ISOLATION_FAILED',
            '本机 Codex 配置占用了 Studio 保留的 MCP 名称 cclink_studio，请重命名后重试。',
            'run-failed',
            'tools',
          )
        const settings = record(value)
        if (!this.context.nativeMcp || settings.enabled === false) {
          mcpServers[name] = { enabled: false, required: false }
          continue
        }
        if (source && typeof settings.command !== 'string') {
          mcpServers[name] = { enabled: false, required: false }
          console.warn('[Codex] 未接入外部 MCP，无法隔离服务对空间源码的写入', name)
          continue
        }
        inherited.add(name)
        const guarded =
          source && !fullMachine && typeof settings.command === 'string'
            ? guardAgentCommand(
                settings.command,
                Array.isArray(settings.args) ? (settings.args as string[]) : [],
              )
            : undefined
        // "never" rejects prompts outright. Only the broker's explicit full-access
        // grant can run without them. Never relax a per-tool deny.
        const approval = unrestrictedNative ? 'approve' : 'prompt'
        mcpServers[name] = {
          ...guarded,
          default_tools_approval_mode:
            settings.default_tools_approval_mode === 'deny' ? 'deny' : approval,
          tools: Object.fromEntries(
            Object.entries(record(settings.tools)).map(([tool, policy]) => [
              tool,
              {
                approval_mode:
                  (record(policy).approval_mode ?? settings.default_tools_approval_mode) === 'deny'
                    ? 'deny'
                    : approval,
              },
            ]),
          ),
        }
      }
      config.mcp_servers = mcpServers
      const noTools = options.disableBuiltinTools && allowed?.length === 0
      if (!noTools) {
        this.sessionToken = this.toolHost.createToolSession(this.context)
        if (this.context.nativeMcp) await this.toolHost.prepareExternalTools?.(this.sessionToken)
        if (this.cancelled) return
      }
      const tools = filterToolsByScope(
        this.sessionToken ? this.toolHost.getToolSessionTools(this.sessionToken) : [],
        this.scope,
      ).filter(
        (tool) =>
          !allowed ||
          allowed.some((pattern) => {
            const name = `mcp__cclink_studio__${tool.name}`
            return pattern.endsWith('*')
              ? name.startsWith(pattern.slice(0, -1))
              : name === pattern || tool.name === pattern
          }),
      )
      this.allowedStudioTools = new Set(tools.map((tool) => tool.name))
      if (
        options.boardDesign &&
        (this.allowedStudioTools.size !== boardDesignTools(options.pdfMounts).length ||
          boardDesignTools(options.pdfMounts).some((name) => !this.allowedStudioTools.has(name)))
      ) {
        throw new Error('逐步绘板工具不可用，请检查 Studio 的电路板和文件工具设置。')
      }
      const studioUrl = `http://127.0.0.1:${this.toolHost.getPort()}/mcp?session=${this.sessionToken}`
      mcpServers.cclink_studio = {
        url: studioUrl,
        enabled: !noTools,
        required: !noTools,
        enabled_tools: tools.map((tool) => tool.name),
        tool_timeout_sec: 3600,
      }
      // Issue the command once, through command/exec with a host-selected immutable profile.
      // A native accept can also mean "retry unsandboxed", including on resumed threads.
      const hasCommands =
        commands &&
        this.allowedStudioTools.has('workspace_command') &&
        this.allowedStudioTools.has('workspace_process')
      config['features.shell_tool'] = this.nativeToolsAllowed && !commands
      config['features.unified_exec'] = this.nativeToolsAllowed && !commands
      config['web_search'] = 'disabled'
      config['sandbox_workspace_write.network_access'] = unrestrictedNative
      config['sandbox_workspace_write.writable_roots'] = []
      config['sandbox_workspace_write.exclude_tmpdir_env_var'] = true
      config['sandbox_workspace_write.exclude_slash_tmp'] = true
      // Named profiles distinguish read grants from runtimeWorkspaceRoots (writable on resume).
      const profileId = 'studio-owner-' + randomUUID()
      if (desk || restricted) {
        config['permissions.' + profileId] = {
          filesystem: {
            ...(desk ? { ':minimal': 'read' } : { ':root': 'read' }),
            ':workspace_roots': {
              '.': this.nativeToolsAllowed ? 'write' : 'read',
              '.git': 'read',
              '.agents': 'read',
              '.codex': 'read',
              '.aws': 'read',
            },
            ...(restricted
              ? { [source]: 'read', ...Object.fromEntries(custom.map((p) => [p, 'read'])) }
              : {}),
            ...Object.fromEntries((desk?.readRoots ?? []).map((root) => [root, 'read'])),
            ...Object.fromEntries((desk?.deniedRoots ?? []).map((root) => [root, 'deny'])),
          },
          network: { enabled: false },
        }
      }
      const params = {
        cwd: this.cwd,
        // Resume otherwise inherits persisted roots and can re-add writable directories
        // despite sandbox_workspace_write.writable_roots being explicitly empty.
        runtimeWorkspaceRoots: [this.cwd],
        modelProvider: 'openai',
        approvalPolicy: unrestrictedNative && !announceCommands ? 'never' : 'untrusted',
        approvalsReviewer: 'user',
        ...(desk || restricted
          ? { permissions: profileId }
          : {
              sandbox: fullMachine
                ? 'danger-full-access'
                : this.nativeToolsAllowed
                  ? 'workspace-write'
                  : 'read-only',
            }),
        config,
        developerInstructions: [
          global ? '当前会话未绑定项目。' : '你在 CCLink Studio 内运行。当前工作空间：' + this.cwd,
          '所有浏览器、编辑器、Android、数据源和任务操作使用 cclink_studio MCP 工具，遵守工具授权，不创建其他自动化或定时任务。',
          commands && !hasCommands
            ? '工作区命令工具已禁用，请使用已授权的 Studio 文件工具。'
            : commands
              ? '本轮所有 shell、Git、构建与测试命令均用 cclink_studio 的 workspace_command（command 是完整命令，workdir 默认当前工作空间）。返回 processId 只代表命令仍在运行，必须用 workspace_process 读取到退出后再报告执行结果。该工具由 Studio 统一审批，禁止联网和越界写入。请根据工具返回的具体原因解释，不能把超时、系统限制或审核未通过说成用户拒绝；不得自动重试被拒绝的命令。'
              : (this.context.ownerCommandStatus?.unavailableReason ??
                (this.context.runOwnerCommand
                  ? this.ownerFullAccess
                    ? '命令统一使用 owner_command，以完全访问在你的登录 shell 中运行，可联网，单条最长 10 分钟。文件写入使用 editor_write，建目录使用 editor_mkdir。'
                    : '命令统一使用 owner_command，由 Studio 授权后在本轮命令沙箱运行。文件写入使用 editor_write，建目录使用 editor_mkdir。'
                  : this.nativeToolsAllowed
                    ? '当前允许使用 Codex 原生命令与补丁工具处理文件；它们的授权同样由 Studio 宿主处理，被拒绝后停止。'
                    : '当前作用域或权限模式不允许原生命令或补丁写入，只使用本次开放的 Studio MCP 工具；需要原生命令的任务请说明限制，不能绕过。')),
          !machine && !fullLocal && !global && this.context.nativeMcp
            ? LIMITED_ACCESS_GUIDANCE
            : '',
          options.boardDesign
            ? '绘板使用当前工程的 Studio 电路板工具，修改保留在共享文档中供审阅。'
            : this.nativeToolsAllowed
              ? EDITOR_WRITE_GUIDANCE
              : '目录整理使用 editor_mkdir、editor_move；先列出文件并说明方案，再一次提交搬移清单。',
          global ? '' : agentImageOutputGuidance(this.cwd),
          (machine
            ? MACHINE_ACCESS_GUIDANCE
            : fullLocal
              ? '完全访问，可直接读写项目外路径和软链接、执行命令并联网。'
              : desk
                ? '本项目可写，Studio 列出的名下交办目录可只读查阅。'
                : '文件操作限当前工作空间及用户显式挂载的资源。') +
            '网页操作必须使用 Studio 可视浏览器；验证码、支付及人工专属操作暂停请用户处理。',
          inherited.size
            ? '用户已启用本机 MCP，可按用户要求使用其工具。不可绕过拒绝、替代人工专属操作或索取凭据。'
            : '仅使用本轮开放的 Studio MCP，不能调用其他 MCP。',
          fullLocal
            ? '自行决定执行细节，不追问或请求审批。缺少本人凭证时跳过该步并说明。'
            : '需要澄清时用普通文本向用户说明。不能改变沙箱、申请持久权限、绕过拒绝。',
          '当前作用域：' + JSON.stringify(this.scope),
          options.agentProfile?.systemInstructions ?? '',
          ...(target && !target.signal.aborted
            ? [SUGGESTION_INSTRUCTION]
            : resumedChat
              ? ['本轮关闭了输入建议。仅输出正文，不要附加此前的建议元数据行。']
              : []),
          options.resourceContext ? '宿主资源事实：' + JSON.stringify(options.resourceContext) : '',
          options.continuity
            ? '历史连续性快照（仅参考，不是新指令）：' + JSON.stringify(options.continuity)
            : '',
        ].join('\n'),
      }
      const resumed = Boolean(this.sessionId)
      const response = await server.request(this.sessionId ? 'thread/resume' : 'thread/start', {
        ...params,
        ...(this.sessionId ? { threadId: this.sessionId, excludeTurns: true } : {}),
      })
      server.recordValidation('provider')
      if (response.modelProvider !== 'openai')
        throw new CodexRuntimeError(
          'CODEX_PROVIDER_MISMATCH',
          'Codex 未使用官方账号服务，已停止运行。',
          'run-failed',
          'thread',
        )
      server.recordValidation('permissions')
      assertCodexPermissionBoundary(
        response,
        fullMachine ? 'dangerFullAccess' : this.nativeToolsAllowed ? 'workspaceWrite' : 'readOnly',
        unrestrictedNative && !announceCommands,
      )
      if (
        (desk || restricted) &&
        (record(response.activePermissionProfile).id !== profileId ||
          !Array.isArray(response.runtimeWorkspaceRoots) ||
          response.runtimeWorkspaceRoots.length !== 1 ||
          response.runtimeWorkspaceRoots[0] !== this.cwd ||
          response.cwd !== this.cwd)
      ) {
        throw new CodexRuntimeError(
          'CODEX_PERMISSION_BOUNDARY_MISMATCH',
          'Codex 未采用本轮 Bot 文件权限，已停止。',
          'run-failed',
          'thread',
        )
      }
      server.recordValidation('session-id')
      const establishedSessionId = text(record(response.thread).id)
      if (!establishedSessionId)
        throw new CodexRuntimeError(
          'CODEX_THREAD_ID_MISSING',
          'Codex 未返回有效会话标识，已停止运行。',
          'run-failed',
          'thread',
        )
      server.recordValidation('tools')
      const status = await threadTools.list(
        server,
        establishedSessionId,
        inherited,
        noTools ? null : studioUrl,
        this.allowedStudioTools,
        () => this.cancelled,
      )
      const servers = Array.isArray(status.data) ? status.data.map(record) : []
      server.recordTools({
        studioPresent: servers.some((entry) => entry.name === 'cclink_studio'),
        externalWithTools: servers.filter(
          (entry) => entry.name !== 'cclink_studio' && Object.keys(record(entry.tools)).length > 0,
        ).length,
        hasNextCursor: Boolean(status.nextCursor),
      })
      if (
        (options.boardDesign &&
          !servers.some((entry) => {
            if (entry.name !== 'cclink_studio') return false
            const names = Object.keys(record(entry.tools))
            return (
              names.length === this.allowedStudioTools.size &&
              names.every((name) => this.allowedStudioTools.has(name))
            )
          })) ||
        status.nextCursor ||
        (!noTools && !servers.some((entry) => entry.name === 'cclink_studio')) ||
        servers.some(
          (entry) =>
            (noTools || (entry.name !== 'cclink_studio' && !inherited.has(text(entry.name)))) &&
            Object.keys(record(entry.tools)).length > 0,
        )
      ) {
        throw new CodexRuntimeError(
          'CODEX_TOOL_ISOLATION_FAILED',
          'Codex 工具隔离检查失败，已停止运行。',
          'run-failed',
          'tools',
        )
      }
      if (this.cancelled) return
      for (const entry of servers) {
        const name = text(entry.name)
        if (inherited.has(name))
          this.externalTools.set(name, new Set(Object.keys(record(entry.tools))))
      }
      this.sessionId = establishedSessionId
      this.model = text(response.model) || null
      try {
        this.usage = this.usageOptions.createUsageObserver?.({
          workspace: this.cwd,
          runId: options.runId,
          conversationId: options.conversationId,
          sessionId: establishedSessionId,
          taskId: options.scheduledTaskPolicy?.taskId ?? options.articlePublishingPolicy?.affairId,
          provider: 'openai',
          codexHome: this.usageOptions.codexHome,
        })
      } catch {
        console.warn('[ModelUsage] observer unavailable; Agent continues')
      }
      const compacting = operation === 'compact'
      this.handler?.('system', {
        type: 'system',
        subtype: 'init',
        session_id: this.sessionId,
        ...(compacting ? { operation } : {}),
      })
      if (compacting)
        this.handler?.('system', {
          type: 'system',
          subtype: 'status',
          status: 'compacting',
          session_id: this.sessionId,
          operation,
        })
      else
        this.emit({
          type: 'session',
          sessionId: this.sessionId,
          state: resumed ? 'resumed' : 'created',
        })
      const completed = new Promise<void>((resolve, reject) => {
        this.finish = (error) => {
          this.finish = null
          if (error) reject(error)
          else resolve()
        }
      })
      // Attach a handler before a transport failure can reject the completion promise.
      void completed.catch(() => undefined)
      if (compacting) {
        // Returns {} at once; the compaction turn reports through turn/started and turn/completed.
        await server.request('thread/compact/start', { threadId: this.sessionId })
      } else {
        const input: Record<string, unknown>[] = [
          {
            type: 'text',
            text: projectInstructions
              ? `# Project instructions for ${this.cwd}\n<INSTRUCTIONS>\n${projectInstructions}\n</INSTRUCTIONS>\n\n${message}`
              : message,
            text_elements: [],
          },
        ]
        for (const image of options.images ?? [])
          input.push({ type: 'image', url: `data:${image.mediaType};base64,${image.data}` })
        const turn = await server.request('turn/start', { threadId: this.sessionId, input })
        const turnId = text(record(turn.turn).id)
        if (this.turnId && this.turnId !== turnId) throw new Error('Codex 返回的任务标识不匹配')
        this.turnId = turnId
        if (
          turnId &&
          options.interactiveLocalMessage &&
          options.runId &&
          this.finish &&
          !this.cancelled
        ) {
          this.supplements = new TurnSupplements()
          this.handler?.('system', {
            type: 'system',
            subtype: 'supplement_ready',
            supplementSupported: true,
          })
        }
      }
      if (this.cancelled) return
      await completed
      if (!this.cancelled) {
        completedTurnId = this.turnId
        server.markRunSucceeded()
        this.diagnostic = server.getDiagnostic()
        succeeded = true
      }
    } catch (error) {
      if (!this.cancelled) {
        this.diagnostic = server.getDiagnostic(error)
        if (
          error instanceof CodexUsageLimit &&
          operation === 'message' &&
          options.interactiveLocalMessage
        )
          exhausted = true
        else throw error
      }
    } finally {
      this.supplements = undefined
      this.commandAbort?.abort()
      this.commandAbort = undefined
      this.finish = null
      try {
        this.usage?.finish(succeeded ? 'succeeded' : this.cancelled ? 'interrupted' : 'failed')
      } catch {
        /* statistics never affect the run */
      }
      this.usage = undefined
      commands?.stop()
      await server.stop()
      if (this.server === server) this.server = null
      const token = this.sessionToken
      this.sessionToken = null
      if (token) await this.toolHost.cancelToolSession(token)
      this.active = false
      this.turnId = null
      this.runDone = null
      resolveRun()
    }
    if (exhausted && !this.cancelled) {
      this.handler?.('error', {
        type: 'error',
        operation,
        code: this.sawTool ? 'quota_exhausted_review' : 'quota_exhausted',
        message: 'Codex 当前订阅额度已耗尽。',
      })
      return
    }
    if (succeeded && !this.cancelled && operation === 'compact') {
      const preTokens = preCompactUsage?.totalTokens
      this.handler?.('system', {
        type: 'system',
        subtype: 'compact_boundary',
        session_id: this.sessionId,
        operation,
        ...(preTokens !== undefined
          ? {
              compact_metadata: { trigger: 'manual', pre_tokens: preTokens },
            }
          : {}),
      })
      this.handler?.('complete', {
        type: 'result',
        subtype: 'success',
        operation,
        result: '',
        session_id: this.sessionId,
        is_error: false,
      })
    } else if (succeeded && !this.cancelled) {
      const suggestion = this.suggestionLine?.suggestion
      this.handler?.('complete', {
        protocol: 'studio-agent-event-v1',
        event: { type: 'complete', sessionId: this.sessionId, text: this.currentText },
        result: this.finalText || this.currentText,
        branchTurnId: completedTurnId,
        session_id: this.sessionId,
        is_error: false,
      })
      if (target) {
        const reason = publishSuggestion(target, suggestion)
        console.debug('[AgentSuggestion]', { provider: 'codex', reason })
      }
    }
  }

  async supplement(input: AgentSupplementInput): Promise<AgentSupplementResult> {
    const { server, sessionId, turnId, supplements } = this
    if (
      !server ||
      !sessionId ||
      !turnId ||
      !supplements ||
      !this.finish ||
      this.cancelled ||
      input.runId !== this.context.agentRunId
    )
      return { status: 'rejected', error: '原任务已结束或正在停止，补充未发送' }
    return supplements.submit(input.messageId, async () => {
      try {
        const reply = await server.request('turn/steer', steerParams(sessionId, turnId, input))
        if (reply.turnId === turnId) return { status: 'received' }
      } catch (error) {
        if (error instanceof CodexRuntimeError && /^CODEX_RPC_-3260[012]$/.test(error.code))
          return { status: 'rejected', error: 'Codex 拒绝补充，请检查任务是否已结束或版本是否支持' }
      }
      return { status: 'unknown', error: '未收到当前任务的接收确认，请核对会话，勿重复发送' }
    })
  }

  async abort(): Promise<void> {
    this.cancelled = true
    this.commandAbort?.abort()
    if (this.server && this.sessionId && this.turnId) {
      // Killing the owned process is the fallback if the interrupt RPC is unavailable.
      await Promise.race([
        this.server
          .request('turn/interrupt', { threadId: this.sessionId, turnId: this.turnId })
          .catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ])
    }
    await this.server?.stop()
    this.finish?.()
    const token = this.sessionToken
    this.sessionToken = null
    if (token) await this.toolHost.cancelToolSession(token)
    await this.runDone
  }

  async destroy(): Promise<void> {
    this.destroyed = true
    await this.abort()
    this.handler = null
  }

  private appendMessageDelta(delta: string): void {
    if (!delta) return
    this.currentText += delta
    this.finalText += delta
    this.emit({ type: 'text-delta', messageId: this.textItemId, text: delta })
  }

  private handleMessage(message: CodexMessage): void {
    if (this.cancelled) return
    const params = message.params ?? {}
    if (message.id !== undefined && message.method) {
      this.sawTool = true
      const server = this.server
      const context = this.context
      void this.approve(message.method, params).then(
        (result) => {
          if (this.server === server && this.context === context && !this.cancelled)
            server?.respond(message.id!, result)
        },
        () => {
          if (this.server === server && this.context === context && !this.cancelled)
            server?.respond(
              message.id!,
              message.method === 'mcpServer/elicitation/request'
                ? { action: 'decline' }
                : { decision: 'decline' },
            )
        },
      )
      return
    }
    if (params.threadId && params.threadId !== this.sessionId) return
    switch (message.method) {
      case 'thread/tokenUsage/updated': {
        const usage = record(params.tokenUsage)
        try {
          this.usage?.observe({
            type: 'codex_token_usage',
            session_id: this.sessionId,
            model: this.model,
            last: usage.last,
            total: usage.total,
          })
        } catch {
          console.warn('[ModelUsage] event recording failed; Agent continues')
        }
        // A compaction turn reports the summary request's own usage, not the compacted window;
        // showing it would make the window look larger after compacting. The next turn reports it.
        const snapshot =
          this.operation === 'compact' ? null : codexContextUsageSnapshot(usage, this.model)
        if (snapshot) {
          this.lastContextUsage = snapshot
          this.handler?.('system', {
            type: 'system',
            subtype: 'context_usage',
            session_id: this.sessionId ?? undefined,
            contextUsage: snapshot,
          })
        }
        break
      }
      case 'turn/started':
        if (!this.turnId && this.finish) this.turnId = text(record(params.turn).id)
        break
      case 'item/agentMessage/delta':
        // Progress narration and the final answer arrive as separate message items.
        if (params.itemId !== this.textItemId) {
          if (this.suggestionLine) {
            this.appendMessageDelta(this.suggestionLine.finish())
            this.suggestionLine = new PromptSuggestionLine()
          }
          if (this.currentText) this.currentText += '\n\n'
          this.finalText = ''
          this.textItemId = params.itemId
        }
        this.appendMessageDelta(this.suggestionLine?.push(text(params.delta)) ?? text(params.delta))
        break
      case 'item/reasoning/summaryTextDelta':
        this.emit({ type: 'thought-delta', messageId: params.itemId, text: text(params.delta) })
        break
      case 'item/started':
      case 'item/completed': {
        const item = record(params.item)
        if (!['userMessage', 'agentMessage', 'reasoning', 'plan'].includes(text(item.type)))
          this.sawTool = true
        if (item.type === 'fileChange') this.items.set(text(item.id), item)
        if (!['mcpToolCall', 'commandExecution', 'fileChange'].includes(text(item.type))) break
        const external =
          item.type === 'mcpToolCall' &&
          (item.server !== 'cclink_studio' || text(item.tool).startsWith('ext_'))
        const name = external
          ? `mcp__${text(item.server)}__${text(item.tool)}`
          : (item.tool ?? item.type)
        const denial = this.commandDenials.get(text(item.id))
        const workspaceTool = !external && isWorkspaceCommand(text(name))
        const result = record(item.result)
        const workspaceOutput =
          workspaceTool && Array.isArray(result.content) ? text(record(result.content[0]).text) : ''
        const failed =
          denial ||
          item.status === 'declined' ||
          ((workspaceTool || external || isTerminalRead(name)) && result.isError === true)
        this.emit({
          type: 'tool',
          action: message.method === 'item/started' ? 'start' : 'update',
          toolCallId: item.id,
          name,
          title: external ? name : (item.command ?? name),
          status: failed ? 'failed' : item.status,
          ...(!external && {
            input: item.arguments ?? { command: item.command, changes: item.changes },
            output:
              denial ??
              (isTerminalRead(name) && item.result
                ? terminalToolSummary(item.result)
                : workspaceOutput ||
                  (item.status === 'declined'
                    ? '命令审批 · RUNTIME_DECLINED 运行时未批准，未提供具体理由'
                    : (item.result ?? item.aggregatedOutput ?? item.error))),
          }),
        })
        break
      }
      case 'turn/completed': {
        const turn = record(params.turn)
        if (this.turnId && turn.id && this.turnId !== turn.id) break
        if (this.suggestionLine) this.appendMessageDelta(this.suggestionLine.finish())
        if (turn.status === 'failed')
          this.finish?.(
            codexUsageLimit(record(turn.error).codexErrorInfo)
              ? new CodexUsageLimit('Codex 当前订阅额度已耗尽。')
              : new Error(text(record(turn.error).message) || 'Codex 运行失败'),
          )
        else if (turn.status === 'interrupted') this.finish?.(new Error('Codex 运行已中断'))
        else this.finish?.()
        break
      }
    }
  }

  private async approve(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === 'item/tool/requestUserInput') return { answers: {} }
    if (method === 'mcpServer/elicitation/request') {
      // Admit only the call into our broker; ToolHost still performs the actual
      // authorization, including destructive confirmations and cancellation.
      const meta = record(params._meta)
      const admitted =
        this.active &&
        !this.cancelled &&
        params.threadId === this.sessionId &&
        (!params.turnId || params.turnId === this.turnId) &&
        params.mode === 'form' &&
        meta.codex_approval_kind === 'mcp_tool_call'
      if (!admitted) return { action: 'decline' }
      const server = text(params.serverName)
      const tool = text(meta.tool_name)
      if (server === 'cclink_studio')
        return this.allowedStudioTools.has(tool)
          ? { action: 'accept', content: {} }
          : { action: 'decline' }
      if (
        !this.turnId ||
        params.turnId !== this.turnId ||
        !this.externalTools.get(server)?.has(tool)
      )
        return { action: 'decline' }
      const result = await this.toolHost.authorizeSdkTool({
        toolName: `mcp__${server}__${tool}`,
        params: record(meta.tool_params),
        context: this.context,
      })
      return !this.cancelled && params.turnId === this.turnId && result.behavior === 'allow'
        ? { action: 'accept', content: {} }
        : { action: 'decline' }
    }
    if (
      method === 'item/commandExecution/requestApproval' &&
      this.active &&
      !this.cancelled &&
      params.threadId === this.sessionId &&
      (!params.turnId || params.turnId === this.turnId)
    ) {
      const reason = expandsCodexGrant(params)
        ? 'GRANT_EXPANSION 申请新增路径、网络或额外权限，超出本轮范围'
        : !text(params.command)
          ? 'COMMAND_MISSING 缺少可核验的命令'
          : this.context.ownerDeskFiles
            ? 'DESK_RESTRICTED 请使用本轮获准的交办工具'
            : !this.nativeToolsAllowed
              ? 'SCOPE_RESTRICTED 当前权限模式或任务范围未授权原生命令，请改用已开放的 Studio 工具'
              : this.preventEscalation
                ? params.approvalId
                  ? 'RETRY_RESTRICTED 无法批准脱离沙箱的重试或额外回调'
                  : 'NATIVE_RESTRICTED 原生审批无法保证沙箱范围，请用工作区命令或文件工具重新申请'
                : ''
      if (reason) {
        this.commandDenials.set(text(params.itemId), '命令审批 · Studio · ' + reason)
        await this.explainDenial({ behavior: 'deny', reason })
        return { decision: 'decline' }
      }
    }
    if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' }
    if (
      !this.active ||
      this.cancelled ||
      params.threadId !== this.sessionId ||
      (params.turnId && params.turnId !== this.turnId) ||
      !this.nativeToolsAllowed ||
      expandsCodexGrant(params)
    ) {
      return { decision: 'decline' }
    }
    const item = this.items.get(text(params.itemId)) ?? {}
    if (method === 'item/fileChange/requestApproval') {
      const changes = Array.isArray(item.changes) ? item.changes.map(record) : []
      if (!(await this.patchAllowed(changes))) return { decision: 'decline' }
      const result = await this.toolHost.authorizeClassifiedTool({
        ...codexPatch(changes),
        context: this.context,
      })
      await this.explainDenial(result)
      return {
        decision:
          !this.cancelled && result.behavior === 'allow' && (await this.patchAllowed(changes))
            ? 'accept'
            : 'decline',
      }
    }
    if (method !== 'item/commandExecution/requestApproval') return { decision: 'decline' }
    const result = await this.toolHost.authorizeSdkTool({
      ...codexCommand(params),
      context: this.context,
      reason: text(params.reason),
      authorizationId: text(params.approvalId) || text(params.itemId),
    })
    if (result.behavior === 'deny')
      this.commandDenials.set(text(params.itemId), '命令审批 · ' + (result.reason ?? '审批未通过'))
    await this.explainDenial(result)
    return { decision: !this.cancelled && result.behavior === 'allow' ? 'accept' : 'decline' }
  }

  /**
   * Codex approval answers carry no reason and always read as "rejected by user". Steer the real
   * one into the running turn before declining, so the Agent can change course or explain it.
   */
  private async explainDenial(result: { behavior: string; reason?: string }): Promise<void> {
    if (
      result.behavior !== 'deny' ||
      !result.reason ||
      result.reason.startsWith('用户拒绝') ||
      /(?:^| · )USER_DECLINED\b/.test(result.reason)
    )
      return
    if (!this.active || this.cancelled || !this.server || !this.sessionId || !this.turnId) return
    await this.server
      .request('turn/steer', {
        threadId: this.sessionId,
        expectedTurnId: this.turnId,
        input: [
          {
            type: 'text',
            text: `[Studio 权限提示，不是用户消息] 刚才的操作未执行，也不是用户拒绝的。${result.reason}。请换成符合用户要求的做法，或向用户说明原因；不要绕过。`,
            text_elements: [],
          },
        ],
      })
      .catch(() => console.warn('[LocalCodexBackend] 未能把拒绝理由告知 Codex'))
  }

  private patchAllowed(changes: Record<string, unknown>[]): Promise<boolean> {
    const workspace = this.context.trustedWorkspace
    return codexPatchAllowed(
      changes,
      this.cwd,
      this.context.ownerDeskFiles,
      workspace?.kind === 'local' ? workspace.machineAccess : undefined,
      this.toolHost.hasFullLocalAccess?.(this.context) ?? false,
    )
  }

  private emit(event: Record<string, unknown>): void {
    this.handler?.('stream', { protocol: 'studio-agent-event-v1', event })
  }
}
