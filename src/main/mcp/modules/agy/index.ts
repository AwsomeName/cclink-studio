import { isInteractiveRun, isLocalProjectRun } from '../../../agent-core/tools/run-access'
import type {
  AgyDelegationResult,
  AgyDelegationService,
} from '../../../agent/agy-delegation-service'
import type { ToolDefinition, ToolExecutionContext, ToolModule } from '../../types'

export const AGY_TOOL_NAMES = ['agy_delegate'] as const

const MAX_TASK_LENGTH = 20_000
const MAX_CONTEXT_LENGTH = 64_000

const AGY_DELEGATE_DESCRIPTION =
  'agy 是这台电脑上的 Antigravity CLI（Google 的编码 Agent），由 CCLink Studio 直接调用。' +
  '用户说“让 agy 评估、看看”时调用本工具，不要反问 agy 是什么。' +
  '本工具仅同步执行，不用于派发、后台执行或创建可在「项目会话」查看的任务。' +
  'agy 的工作目录是当前会话所在的本地项目文件夹，能直接读取其中文件；' +
  'mode=review 只读评估，mode=edit 可在项目内改文件、在项目目录运行命令（命令本身可能访问项目外，用户已接受）。' +
  '用户只说评估/看看时用 review，明确要改/做/跑时才用 edit。' +
  'agy 看不到当前对话，需要的对话要点放进 context。会把任务和项目内容发往 Antigravity 云端。' +
  '同步等待，最长约 10 分钟。失败时按返回的 actionHint 告诉用户怎么处理，并询问是否由你自己来做。'

const TOOLS: ToolDefinition[] = [
  {
    name: 'agy_delegate',
    description: AGY_DELEGATE_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: '要委派给 agy 的具体任务描述，1–20000 个字符',
        },
        mode: {
          type: 'string',
          enum: ['review', 'edit'],
          description: 'review 为只读评估；edit 允许在当前项目内修改文件和运行命令',
        },
        context: {
          type: 'string',
          description: '可选补充上下文（如对话要点、约束），最多 64000 个字符',
        },
      },
      required: ['task', 'mode'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
]

export type AgyToolInvalidCode = 'AGY_INVALID_INPUT' | 'AGY_UNAVAILABLE_CONTEXT'

export type AgyToolExecuteResult =
  | AgyDelegationResult
  | {
      ok: false
      code: AgyToolInvalidCode
      message: string
      actionHint: string
    }

export class AgyToolModule implements ToolModule {
  readonly name = 'agy'
  readonly tools = TOOLS

  constructor(private readonly service: AgyDelegationService) {}

  isVisible(context?: ToolExecutionContext): boolean {
    return !!context?.agentBackend && isLocalProjectRun(context)
  }

  unavailableReason(context?: ToolExecutionContext): string | undefined {
    if (!context?.agentBackend || !isInteractiveRun(context) || isLocalProjectRun(context))
      return undefined
    return 'AGY_NO_LOCAL_WORKSPACE: 当前会话没有绑定本地项目文件夹，无法委派给本机 agy。'
  }

  getExecutionPolicy() {
    return {
      requireConfirmation: false,
      riskLevel: 'write' as const,
      authorizationSatisfied: true,
    }
  }

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<AgyToolExecuteResult> {
    // A missing project passes through so the service can return AGY_NO_LOCAL_WORKSPACE.
    if (!context?.agentBackend || !isInteractiveRun(context)) {
      return {
        ok: false,
        code: 'AGY_UNAVAILABLE_CONTEXT',
        message: 'agy 委派在当前任务上下文中不可用。',
        actionHint: '请由当前会话 Agent 直接完成该任务。',
      }
    }

    if (toolName !== 'agy_delegate') {
      return {
        ok: false,
        code: 'AGY_INVALID_INPUT',
        message: `未知工具 ${toolName}`,
        actionHint: '请调用 agy_delegate 工具。',
      }
    }

    if (typeof params.task !== 'string' || params.task.trim().length === 0) {
      return {
        ok: false,
        code: 'AGY_INVALID_INPUT',
        message: '参数 task 必须是非空字符串。',
        actionHint: '请提供明确的非空 task 后重新调用。',
      }
    }
    if (params.task.length > MAX_TASK_LENGTH) {
      return {
        ok: false,
        code: 'AGY_INVALID_INPUT',
        message: `参数 task 长度不能超过 ${MAX_TASK_LENGTH} 个字符。`,
        actionHint: '请精简 task 描述；项目内文件无需粘进 task，agy 可直接读取当前项目目录。',
      }
    }

    if (params.mode !== 'review' && params.mode !== 'edit') {
      return {
        ok: false,
        code: 'AGY_INVALID_INPUT',
        message: '参数 mode 必须是 "review" 或 "edit"。',
        actionHint: '只读评估请传 review；需要改文件或运行命令请传 edit。',
      }
    }

    if (params.context !== undefined && typeof params.context !== 'string') {
      return {
        ok: false,
        code: 'AGY_INVALID_INPUT',
        message: '参数 context 必须是字符串。',
        actionHint: '请将补充上下文整理为字符串传入，或省略 context。',
      }
    }
    if (typeof params.context === 'string' && params.context.length > MAX_CONTEXT_LENGTH) {
      return {
        ok: false,
        code: 'AGY_INVALID_INPUT',
        message: `参数 context 长度不能超过 ${MAX_CONTEXT_LENGTH} 个字符。`,
        actionHint: 'agy 能直接读取项目文件夹，请在 context 中只放必要的对话要点。',
      }
    }

    const projectRoot =
      context?.trustedWorkspace?.kind === 'local' ? context.trustedWorkspace.rootPath : null
    const parentConversationId = context?.conversationId ?? 'unknown'

    return this.service.delegate({
      parentConversationId,
      ...(context?.trustedWorkspace?.kind === 'local' && context.trustedWorkspace.fullLocalAccess
        ? { fullAccess: true }
        : {}),
      projectRoot,
      task: params.task,
      ...(params.context !== undefined ? { context: params.context } : {}),
      mode: params.mode,
      signal: context?.abortSignal,
    })
  }
}
