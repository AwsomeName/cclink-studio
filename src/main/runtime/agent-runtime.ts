import { fileCapabilityBinding } from '../agent/file-capability-binding'
import { join } from 'node:path'
import { STUDIO_CLAUDE_AUTH_REQUIRED } from '../agent-core/runtime/claude-process-environment'
import { createHash } from 'node:crypto'
import { app } from 'electron'
import { AgentBridge, type AgentBridgeOptions } from '../agent/agent-bridge'
import { CclinkAgentService } from '../agent/cclink-agent-service'
import {
  buildClaudeSessionCompatibilityFingerprint,
  ClaudeRuntimeManager,
  ClaudeRuntimeResolutionError,
} from '../agent/claude-runtime-manager'
import { runShutdownStep } from './shutdown'
import type { CclinkStudioRuntimeState } from './app-runtime'
import { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'

export async function bootstrapAgentRuntime(runtime: CclinkStudioRuntimeState): Promise<void> {
  runtime.agentRuntimeStateStore ??= new AgentRuntimeStateStore(
    join(app.getPath('userData'), 'agent-runtime', 'state.json'),
  )
  await runtime.agentRuntimeStateStore.load()
  const { recoveryError } = runtime.agentRuntimeStateStore
  if (recoveryError) {
    runtime.capabilities.unavailable('agent-backend', recoveryError)
    await runtime.scheduledTaskService?.markRuntimeUnavailable(recoveryError)
    return
  }
  await runtime.sessionOpenCoordinator?.worktrees?.load()

  if (
    runtime.mainWindow &&
    runtime.toolHost &&
    runtime.capabilities.get('mcp').state === 'ready' &&
    runtime.permissionManager &&
    runtime.mcpClientMgr &&
    runtime.settingsService
  ) {
    let startingCclinkAgentService: CclinkAgentService | null = null
    try {
      const settings = runtime.settingsService.getRuntimeSettings()
      const experimentalCclinkAgent = isExperimentalCclinkAgentEnabled()
      let runtimeLabel = ''
      let backendOptions: AgentBridgeOptions = {
        agentEngine: settings.agentEngine,
        backendType: settings.backendType,
      }
      if (experimentalCclinkAgent) {
        const workspaceRoot =
          runtime.workspaceStateService?.getActiveLocalWorkspace().workspacePath || process.cwd()
        const service = new CclinkAgentService({
          executablePath: process.env.CCLINK_AGENT_CLI_PATH,
          workspaceRoot,
          port: parseExperimentalPort(process.env.CCLINK_AGENT_PORT),
          runtimeId: process.env.CCLINK_AGENT_RUNTIME_ID,
        })
        startingCclinkAgentService = service
        const endpoint = await service.start()
        backendOptions = {
          ...backendOptions,
          experimentalCclinkAgent: { ...endpoint, service },
          sessionCompatibilityFingerprint: createHash('sha256')
            .update(`cclink-agent|http-sse|protocol-1|${endpoint.runtimeId}`)
            .digest('hex'),
        }
        runtimeLabel = `cclink-agent ${endpoint.runtimeId} @ ${endpoint.baseUrl}`
      } else {
        runtime.claudeRuntimeManager ??= new ClaudeRuntimeManager({
          bundledRoot: runtime.isDev
            ? join(process.cwd(), '.agent-runtime-staging')
            : join(process.resourcesPath, 'agent-runtime'),
          ...(runtime.isDev
            ? {}
            : { materializedRoot: join(app.getPath('userData'), 'agent-runtime-cache') }),
          resolveManaged: (version) => {
            if (!runtime.runtimeComponentManager) {
              throw new Error('Runtime 组件管理器未初始化')
            }
            return runtime.runtimeComponentManager.resolveManagedClaude(version)
          },
        })
        try {
          const claudeCodePath = settings.claudeCodePath?.trim() ?? ''
          const claudeRuntime = await runtime.claudeRuntimeManager.initialize(
            settings.claudeRuntimeSource === 'bundled'
              ? { source: 'bundled' }
              : settings.claudeRuntimeSource === 'managed'
                ? { source: 'managed', version: settings.claudeManagedVersion }
                : settings.claudeRuntimeSource === 'custom' || claudeCodePath
                  ? { source: 'custom', customPath: claudeCodePath }
                  : { source: 'system' },
          )
          // Resolve the executable independently. Each turn checks the selected credential.
          backendOptions = {
            ...backendOptions,
            claudeCodePath: claudeRuntime.executablePath,
            sessionCompatibilityFingerprint: buildClaudeSessionCompatibilityFingerprint(
              claudeRuntime.fingerprint,
              settings,
            ),
            runtimeProvenance: {
              source: claudeRuntime.source,
              sdkVersion: claudeRuntime.sdkVersion ?? null,
              claudeCodeVersion: claudeRuntime.claudeCodeVersion,
            },
          }
          if (!settings.apiKey?.trim()) {
            const failure = { code: 'AUTH_REQUIRED' as const, message: STUDIO_CLAUDE_AUTH_REQUIRED }
            runtime.claudeRuntimeManager.reportFailure(failure)
            throw new ClaudeRuntimeResolutionError(failure)
          }
          runtimeLabel = `${claudeRuntime.source}, Claude Code ${claudeRuntime.claudeCodeVersion}`
        } catch (error) {
          // A missing optional Claude runtime must never block local Codex conversations.
          backendOptions.claudeRuntimeError = error instanceof Error ? error.message : String(error)
          if (error instanceof ClaudeRuntimeResolutionError) {
            backendOptions.claudeRuntimeErrorCode = error.code
          }
          runtimeLabel = 'Codex 按需启动；Claude Code 未就绪'
        }
      }
      runtime.agentBridge = new AgentBridge(
        runtime.mainWindow,
        runtime.playwrightBridge,
        runtime.toolHost,
        runtime.permissionManager,
        runtime.mcpClientMgr,
        runtime.adbBridge,
        {
          ...backendOptions,
          sessionWorktrees: runtime.sessionOpenCoordinator?.worktrees,
          botDataRoot: join(app.getPath('userData'), 'bot'),
          claudeConfigDir: join(app.getPath('userData'), 'agent-runtime', 'claude-api'),
          openCode: runtime.runtimeComponentManager?.openCode,
          acpWorkspaceRoot: join(app.getPath('userData'), 'acp-workspaces'),
          apiFormat: settings.apiFormat,
          apiBaseUrl: settings.apiBaseUrl,
          apiKey: settings.apiKey,
          modelName: settings.modelName,
          personalMemory: runtime.personalApp?.memory?.agent,
          syncAddressContext: async (path) => runtime.gitWorkspaceService?.syncAddressContext(path),
          getWorkspacePath: () =>
            runtime.workspaceStateService?.getActiveLocalWorkspace().workspacePath ?? '',
          reserveReplay: (id, turn, path, source) => {
            if (!runtime.sessionOpenCoordinator) throw Error('会话委派尚未就绪')
            return runtime.sessionOpenCoordinator.reserveReplay(id, turn, path, source)
          },
          onUserMessage: (id) => runtime.sessionOpenCoordinator?.wake.takeover(id),
          onRunStatus: (run) => {
            runtime.botSupervisor?.onRunStatus(run)
            runtime.sessionOpenCoordinator?.wake.run(run)
            runtime.sessionOpenCoordinator?.runChanged()
            runtime.scheduledTaskService?.reminders?.notifications.run(run)
            if (run.status !== 'running' && run.status !== 'cancelling') {
              runtime.productRuns?.releaseMirror(run.runId)
              runtime.toolHost?.finishRun(run.conversationId, run.runId)
              runtime.personalApp?.memory?.agent.end(run.conversationId, run.runId)
              runtime.computeSlotService?.noteAgentRunSettled()
            }
          },
          getSettingsSnapshot: () => runtime.settingsService!.getAll(),
          agentDeviceAvailable: () => runtime.agentDeviceManager?.isAvailable() ?? false,
          browserManager: runtime.browserManager ?? undefined,
          browserTaskRuntime: runtime.browserTaskRuntime ?? undefined,
          onCorrelatedBrowserTaskEnded: async (input) => {
            const service = runtime.webAffairService
            const workspaceState = runtime.workspaceStateService
            if (!service || !workspaceState) {
              console.warn('[ArticlePublishing] 运行终态无法收敛：事务或工作空间服务不可用', {
                affairId: input.affairId,
                attemptId: input.attemptId,
                browserTaskRunId: input.browserTaskRunId,
              })
              return
            }
            const workspaceId = await workspaceState.getLocalProjectId(input.workspacePath)
            if (!workspaceId) {
              console.warn('[ArticlePublishing] 运行终态无法收敛：工作空间身份不可用', {
                affairId: input.affairId,
                attemptId: input.attemptId,
                browserTaskRunId: input.browserTaskRunId,
              })
              return
            }
            const eventId = createHash('sha256')
              .update(
                [
                  input.attemptId,
                  input.executionGeneration,
                  input.launchOperationId,
                  input.browserTaskRunId,
                  input.browserViewRuntimeGeneration,
                  input.webContentsId,
                  input.playwrightConnectionGeneration,
                  input.playwrightPageBindingGeneration,
                  'browser-terminal',
                ].join('\0'),
              )
              .digest('hex')
            let result
            for (let attemptNumber = 1; attemptNumber <= 3; attemptNumber += 1) {
              result = await service.reconcileArticlePublishingRuntime({
                eventId,
                workspaceId,
                affairId: input.affairId,
                attemptId: input.attemptId,
                executionGeneration: input.executionGeneration,
                launchOperationId: input.launchOperationId,
                source: 'browser-terminal',
                observedAt: new Date().toISOString(),
                runtimeIdentity: {
                  kind: 'browser-task',
                  browserTaskRunId: input.browserTaskRunId,
                  tabId: input.tabId,
                  browserViewRuntimeGeneration: input.browserViewRuntimeGeneration,
                  webContentsId: input.webContentsId,
                  playwrightConnectionGeneration: input.playwrightConnectionGeneration,
                  playwrightPageBindingGeneration: input.playwrightPageBindingGeneration,
                },
                observedStatus: 'terminal',
                reasonCode: 'BROWSER_TASK_ENDED',
                reason: input.reason,
              })
              if (result.success || result.error.code !== 'STORAGE_UNAVAILABLE') break
              await new Promise((resolve) => setTimeout(resolve, attemptNumber * 250))
            }
            if (!result) return
            if (!result.success && result.error.code !== 'NOT_FOUND') {
              console.warn('[ArticlePublishing] 运行终态未能收敛发布 Attempt', {
                affairId: input.affairId,
                attemptId: input.attemptId,
                browserTaskRunId: input.browserTaskRunId,
                code: result.error.code,
                message: result.error.message,
              })
            } else if (result.success) {
              console.info('[ArticlePublishing] 运行终态已收敛发布 Attempt', {
                affairId: input.affairId,
                attemptId: input.attemptId,
                browserTaskRunId: input.browserTaskRunId,
                status: result.data.articlePublishing?.execution.status,
              })
            }
          },
          onLocalClaudeRateLimit: (info) => runtime.localClaudeQuota?.record(info),
          usageLedgerService: runtime.usageLedgerService ?? undefined,
          runtimeStateStore: runtime.agentRuntimeStateStore,
        },
      )
      if (runtime.diaryChangeTracker) runtime.agentBridge.setRunObserver(runtime.diaryChangeTracker)
      // Development smoke tests only: lets a real Electron run drive Studio-initiated runs.
      if (process.env.CCLINK_STUDIO_SMOKE_HOOKS === '1' && !app.isPackaged)
        (globalThis as { __cclinkSmoke?: unknown }).__cclinkSmoke = {
          agentBridge: runtime.agentBridge,
          get cclinkRemote() {
            return runtime.cclinkRemoteService
          },
          capabilityViews: runtime.customCapabilities?.views,
          workspaceState: runtime.workspaceStateService,
          capabilityService: runtime.customCapabilities?.service,
        }
      runtime.botSupervisor?.attach(runtime.agentBridge)
      runtime.agentBridge.setRunBindings([
        fileCapabilityBinding(runtime.mediaRenderService?.storyTurns),
        ...(runtime.workTaskAgentBinding ? [runtime.workTaskAgentBinding] : []),
        ...(runtime.customCapabilities?.binding ? [runtime.customCapabilities.binding] : []),
      ])
      if (runtime.workTaskAgentBinding) {
        runtime.workTaskAgentBinding.setRunCanceller(
          async (conversationId, runId) =>
            runtime.agentBridge?.abort(conversationId, runId) ?? null,
        )
      }
      startingCclinkAgentService = null

      if (runtime.browserManager) {
        runtime.browserManager.onViewDestroyed((tabId) => {
          runtime.agentBridge?.invalidateBrowserScope(tabId)
          void runtime.webAffairService?.reconcileArticlePublishingTabLost(tabId)
        })
      }
      runtime.capabilities.ready('agent-backend')
      await runtime.scheduledTaskService?.startRuntime(runtime.agentBridge, () =>
        runtime.toolHost?.isModuleEnabled('web-search')
          ? runtime.webSearchService?.getStatus()
          : undefined,
      )
      console.log(`[CCLink Studio] Agent 后端就绪 (${settings.agentEngine}, ${runtimeLabel})`)
    } catch (error) {
      await runtime.agentBridge?.destroy({ waitForActiveRuns: false }).catch(() => undefined)
      await startingCclinkAgentService?.stop().catch(() => undefined)
      await runtime.scheduledTaskService?.markRuntimeUnavailable(
        error instanceof Error ? error.message : String(error),
      )
      runtime.botSupervisor?.attach()
      runtime.agentBridge = null
      const runtimeState = runtime.claudeRuntimeManager?.getStatus().state
      const reason =
        error instanceof ClaudeRuntimeResolutionError
          ? `${error.code}: ${error.message}`
          : error instanceof Error
            ? error.message
            : String(error)
      if (
        runtimeState === 'unavailable' ||
        (error instanceof ClaudeRuntimeResolutionError && error.code === 'AUTH_REQUIRED')
      ) {
        runtime.capabilities.unavailable('agent-backend', reason)
      } else if (runtimeState === 'degraded') {
        runtime.capabilities.degraded('agent-backend', reason)
      } else {
        runtime.capabilities.failed('agent-backend', error)
      }
      console.error('[CCLink Studio] Agent 后端初始化失败:', error)
    }
    return
  }

  runtime.capabilities.unavailable('agent-backend', 'Agent 核心依赖未就绪')
  await runtime.scheduledTaskService?.markRuntimeUnavailable('Agent 核心依赖未就绪')
  console.warn(
    '[CCLink Studio] Agent 后端未就绪：MCP、权限或设置 runtime 初始化失败，Agent IPC 将保持降级状态',
  )
}

export function isExperimentalCclinkAgentEnabled(
  value = process.env.CCLINK_STUDIO_EXPERIMENTAL_AGENT_BACKEND,
): boolean {
  return value?.trim().toLowerCase() === 'cclink-agent'
}

function parseExperimentalPort(value: string | undefined): number | undefined {
  if (!value?.trim()) return undefined
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1024 || port > 65_535) {
    throw new Error(`CCLINK_AGENT_PORT 无效: ${value}`)
  }
  return port
}

export async function shutdownAgentRuntime(
  runtime: CclinkStudioRuntimeState,
  waitForActiveRuns = false,
  stopStep = runShutdownStep,
): Promise<void> {
  const failures: Error[] = []
  await stopStep('SessionWake', () => runtime.sessionOpenCoordinator?.wake.suspend(), failures)
  await stopStep('BotSupervisor', () => runtime.botSupervisor?.stop(), failures)
  runtime.botSupervisor = null
  await stopStep(
    'ScheduledTaskService',
    () => runtime.scheduledTaskService?.stopRuntime(waitForActiveRuns),
    failures,
  )
  await stopStep('AgentBridge', () => runtime.agentBridge?.destroy({ waitForActiveRuns }), failures)
  runtime.agentBridge = null
  await stopStep('ClaudeRuntimeManager', () => runtime.claudeRuntimeManager?.dispose(), failures)
  runtime.claudeRuntimeManager = null
  if (failures.length)
    throw new AggregateError(
      failures,
      'Agent 清理失败：' + failures.map((error) => error.message).join('、'),
    )
}
