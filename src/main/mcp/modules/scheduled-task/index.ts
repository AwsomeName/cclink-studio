import { projectIdentity } from '../../../agent-core/tools/workspace-identity'
import { realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { requireToolGrant } from '../../../agent-core/tools/run-access'
import {
  parseScheduledTaskId,
  parseSaveScheduledTaskInput,
  parseSetScheduledTaskEnabledInput,
  parseRunScheduledTaskInput,
  parseCancelScheduledTaskRunInput,
  parseDeleteScheduledTaskInput,
} from '../../../../shared/scheduled-task/scheduled-task-schema'
import type {
  ScheduledTaskFailure,
  ScheduledTaskRun,
  ScheduledTaskSnapshot,
} from '../../../../shared/scheduled-task/scheduled-task-types'
import type { ScheduledTaskService } from '../../../scheduled-task/scheduled-task-service'
import type { ToolDefinition, ToolExecutionContext, ToolModule } from '../../types'

const DEFAULT_RUN_LIMIT = 20
const MAX_RUN_LIMIT = 50

const TOOLS: ToolDefinition[] = [
  {
    name: 'scheduled_task_list',
    description:
      '列出当前 Agent 会话所绑定本地工作空间中的 Studio 定时任务。返回名称、instructionFile、revision、本机启用状态、下次运行和最近运行摘要；不返回任务指令正文、资源正文或其他工作空间路径。instructionFile 是保存该任务要求的 Markdown 文件（相对工作空间）：用户要改定时任务做什么、每日起草的要求、日记模板或日记里的固定提醒时，先用本工具找到它，再用 editor_read / editor_write 直接改这个文件，下次运行生效。「每日起草」的文件里，第一条分隔线以上是起草要求，以下是每天日记的模板，固定提醒写在模板里；还没有分隔线时，在文末空一行加 --- 再写完整模板。如需更改时间、资源和输出位置，用 scheduled_task_manage 或打开定时任务页。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'scheduled_task_get_runtime_status',
    description:
      '读取当前 Agent 会话所绑定工作空间的 CCLink Studio 定时任务 Runtime 投影，包括 ready/degraded、下个 timer、队列、当前 run、本机启用数量和结构化错误。不会返回其他工作空间计数，也不会注册或查询系统计划任务。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'scheduled_task_list_runs',
    description:
      '列出当前工作空间中一个 Studio 定时任务的有界运行历史。只返回运行状态和时间摘要；当前切片不提供产物来源归因。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'scheduled_task_list 返回的任务 UUID' },
        limit: { type: 'number', description: '返回条数，默认 20，最小 1，最大 50' },
      },
      required: ['taskId'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'scheduled_task_manage',
    description:
      '管理当前项目的 Studio 定时任务。get 用 taskId 读定义，save 新建或按当前版本更新，setEnabled 启停，runNow 立即运行，cancelRun 取消指定运行，delete 删除指定版本。编辑前读取并核对 revision 和执行摘要。工作空间由宿主指定。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['get', 'save', 'setEnabled', 'runNow', 'cancelRun', 'delete'],
        },
        taskId: { type: 'string' },
        runId: { type: 'string' },
        expectedRevision: { type: 'integer' },
        expectedExecutionDigest: { type: 'string' },
        expectedSource: { type: 'string', enum: ['local', 'shared'] },
        definitionSource: { type: 'string', enum: ['local', 'shared'] },
        enabled: { type: 'boolean', description: 'setEnabled 使用' },
        enable: { type: 'boolean', description: 'save 必填，是否立即启用' },
        title: { type: 'string' },
        instruction: { type: 'string' },
        expectedInstruction: { type: 'string' },
        allowWebSearch: { type: 'boolean' },
        schedule: {
          type: 'object',
          description:
            '必填。kind 为 once 时提供 runAt 毫秒时间戳，daily 等提供 time HH:mm，均需 timezone。',
        },
        resources: {
          type: 'array',
          items: { type: 'object' },
          description: '必须包括 kind 为 workspace 的资源，可另加 file 或 directory 及相对 path。',
        },
        outputPolicy: {
          type: 'object',
          description: '提供相对 directory、以 .md 结尾的 fileNameTemplate 和 mode=create-only。',
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
]

export class ScheduledTaskToolModule implements ToolModule {
  readonly name = 'scheduled-task'
  readonly tools = TOOLS

  constructor(private readonly service: ScheduledTaskService) {}

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    const workspace = await resolveTrustedLocalWorkspace(context)
    if (!workspace.success) return workspace

    switch (toolName) {
      case 'scheduled_task_manage': {
        requireToolGrant(context, toolName)
        const { action, ...values } = params
        if ('workspacePath' in values) throw Error('工作空间由本轮指定')
        const input = { ...values, workspacePath: workspace.workspacePath }
        switch (action) {
          case 'get':
            return this.service.get(workspace.workspacePath, parseScheduledTaskId(params.taskId))
          case 'save':
            return this.service.save(parseSaveScheduledTaskInput(input))
          case 'setEnabled':
            return this.service.setEnabled(parseSetScheduledTaskEnabledInput(input))
          case 'delete':
            return this.service.delete(parseDeleteScheduledTaskInput(input))
          case 'runNow':
            return this.service.runNow(parseRunScheduledTaskInput(input))
          case 'cancelRun':
            return this.service.cancelRun(parseCancelScheduledTaskRunInput(input))
          default:
            throw Error('未知定时任务操作')
        }
      }
      case 'scheduled_task_list':
        return this.list(workspace.workspacePath)
      case 'scheduled_task_get_runtime_status':
        return this.runtimeStatus(workspace.workspacePath)
      case 'scheduled_task_list_runs':
        return this.listRuns(
          workspace.workspacePath,
          parseScheduledTaskId(params.taskId),
          parseRunLimit(params.limit),
        )
      default:
        throw new Error(`未知定时任务工具: ${toolName}`)
    }
  }

  private async list(workspacePath: string): Promise<unknown> {
    const result = await this.service.list(workspacePath)
    if (!result.success) return serviceFailure(result.error)
    return {
      success: true,
      tasks: result.tasks.map(summarizeTask),
    }
  }

  private async runtimeStatus(workspacePath: string): Promise<unknown> {
    const result = await this.service.getWorkspaceRuntimeStatus(workspacePath)
    if (!result.success || !result.runtime) return serviceFailure(result.error)
    return { success: true, runtime: result.runtime }
  }

  private async listRuns(workspacePath: string, taskId: string, limit: number): Promise<unknown> {
    const result = await this.service.listRuns(workspacePath, taskId)
    if (!result.success) return serviceFailure(result.error)
    return {
      success: true,
      taskId,
      runs: result.runs.slice(0, limit).map(summarizeRun),
      limit,
      hasMore: result.runs.length > limit,
    }
  }
}

function summarizeTask(task: ScheduledTaskSnapshot) {
  return {
    taskId: task.definition.id,
    title: task.definition.title,
    instructionFile: task.definition.instructionFile ?? null,
    ...(task.definition.instructionProblem
      ? { instructionProblem: task.definition.instructionProblem }
      : {}),
    revision: task.definition.revision,
    enabled: task.activation.enabled,
    nextRunAt: task.activation.nextRunAt,
    latestRun: task.latestRun ? summarizeRun(task.latestRun) : null,
  }
}

function summarizeRun(run: ScheduledTaskRun) {
  return {
    runId: run.id,
    taskId: run.taskId,
    taskRevision: run.taskRevision,
    trigger: run.trigger,
    scheduledFor: run.scheduledFor,
    status: run.status,
    currentStep: run.currentStep.slice(0, 500),
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    hasArtifact: Boolean(run.artifact),
    ...(run.error
      ? {
          error: {
            code: run.error.code,
            message: run.error.message.slice(0, 500),
            ...(run.error.recovery ? { recovery: run.error.recovery.slice(0, 500) } : {}),
          },
        }
      : {}),
  }
}

async function resolveTrustedLocalWorkspace(
  context?: ToolExecutionContext,
): Promise<
  | { success: true; workspacePath: string }
  | { success: false; error: { code: string; message: string } }
> {
  const workspace = context?.trustedWorkspace
  if (!workspace) return workspaceFailure('WORKSPACE_CONTEXT_MISSING', '缺少受信工作空间上下文')
  if (workspace.kind !== 'local') {
    return workspaceFailure(
      'LOCAL_WORKSPACE_REQUIRED',
      '当前 Agent 会话未绑定本地工作空间，Studio 定时任务查询不可用',
    )
  }
  if (!isAbsolute(workspace.rootPath) || !isAbsolute(workspace.workspaceKey)) {
    return workspaceFailure('WORKSPACE_CONTEXT_MISMATCH', '受信工作空间上下文不一致')
  }
  try {
    const normalizedRoot = resolve(projectIdentity(workspace))
    const [canonicalRoot, canonicalKey] = await Promise.all([
      realpath(normalizedRoot),
      realpath(resolve(workspace.workspaceKey)),
    ])
    if (canonicalRoot !== canonicalKey) {
      return workspaceFailure('WORKSPACE_CONTEXT_MISMATCH', '受信工作空间上下文不一致')
    }
    // ScheduledTaskService remains responsible for resolving and validating the workspace.
    // Keep the trusted path spelling here because macOS can canonicalize /var to /private/var.
    return { success: true, workspacePath: normalizedRoot }
  } catch {
    return workspaceFailure('WORKSPACE_UNAVAILABLE', '当前本地工作空间不可用')
  }
}

function workspaceFailure(code: string, message: string) {
  return { success: false as const, error: { code, message } }
}

function serviceFailure(error?: ScheduledTaskFailure) {
  return {
    success: false as const,
    error: error ?? {
      code: 'SCHEDULED_TASK_INVALID',
      message: '定时任务服务未返回可用结果',
    },
  }
}

function parseRunLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_RUN_LIMIT
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error('limit 必须是整数')
  }
  if (value < 1 || value > MAX_RUN_LIMIT) {
    throw new Error(`limit 必须在 1 到 ${MAX_RUN_LIMIT} 之间`)
  }
  return value
}
