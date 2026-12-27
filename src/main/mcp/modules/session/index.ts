import { z } from 'zod'
import { DelegationRefusal } from '../../../session-delegation/delegation'
import { delegate, delegateNames, delegateTools, localCaller, watchSchema } from './delegate'
import type { LocalDelegation } from '../../../session-delegation/local'
import { isInteractiveRun, isLocalProjectRun } from '../../../agent-core/tools/run-access'
import type { SessionOpenCoordinator } from '../../../agent/session-open-coordinator'
import {
  MAX_AGENT_OPEN_SESSION_PROMPT_CHARS,
  MAX_AGENT_OPEN_SESSION_TITLE_CHARS,
  normalizeAgentOpenSessionHarness,
  type AgentOpenSessionResult,
} from '../../../../shared/ipc/agent-session-open'
import { workspaceRefKey } from '../../../../shared/workspace-ref'
import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionPolicy,
  ToolModule,
} from '../../types'

export const STUDIO_SESSION_TOOL_NAMES = ['studio_new_session', ...delegateNames] as const

const STUDIO_NEW_SESSION_DESCRIPTION =
  '在 CCLink Studio 当前项目里新开一个独立的会话窗口，并可带入整理好的上下文草稿或直接发起首轮对话。' +
  '当用户说“新开一个会话 / 另起一个对话 / 新建窗口单独讨论 xxx”时调用本工具，不要说没有权限，也不要让用户手动点新建再复制粘贴。' +
  '只能作用于当前会话绑定的本地项目，不会跨越到其他项目。' +
  '若用户希望立刻在新会话里开始讨论/排查，把整理好的上下文放进 prompt 且 send=true；若只要空白会话或由用户先编辑再发，则 send=false。'

const newSessionSchema = z.strictObject({
  title: z.string().optional(),
  prompt: z.string().max(MAX_AGENT_OPEN_SESSION_PROMPT_CHARS).optional(),
  send: z.boolean().optional(),
  harness: z.string().optional(),
  focus: z.boolean().optional(),
})

const TOOLS: ToolDefinition[] = [
  {
    name: 'studio_new_session',
    description: STUDIO_NEW_SESSION_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: `可选会话简短标题（最多 ${MAX_AGENT_OPEN_SESSION_TITLE_CHARS} 字符）`,
        },
        prompt: {
          type: 'string',
          description: `可选带入新会话的整理后上下文或首条问题（最多 ${MAX_AGENT_OPEN_SESSION_PROMPT_CHARS} 字符）`,
        },
        send: {
          type: 'boolean',
          description:
            '是否在新建会话后立刻发送 prompt 开启首轮回复。默认当提供了非空 prompt 时为 true；若用户只想打开空白窗口或先审阅草稿，传 false',
        },
        harness: {
          type: 'string',
          enum: ['codex', 'claude-code', 'claude-local', 'antigravity', 'opencode'],
          description: '可选指定新会话使用的 AI 运行时；省略则沿用当前会话的 AI',
        },
        focus: {
          type: 'boolean',
          description: '是否自动切换到新开的会话窗口（默认 true；仅在用户未离开当前项目时切换）',
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
]

export class StudioSessionToolModule implements ToolModule {
  readonly name = 'studio-session'
  readonly tools: ToolDefinition[]
  constructor(
    private readonly coordinator: SessionOpenCoordinator,
    private readonly delegation?: LocalDelegation,
  ) {
    this.tools = delegation ? [...TOOLS, ...delegateTools] : TOOLS
  }

  onDisabled() {
    this.coordinator.disableLocal()
  }

  isVisible(context?: ToolExecutionContext): boolean {
    const caller = localCaller(context, this.coordinator.worktrees)
    return !!caller && (!this.delegation || this.delegation.matchesCaller(caller, 'inventory'))
  }

  unavailableReason(context?: ToolExecutionContext): string | undefined {
    if (!context?.agentBackend || !isInteractiveRun(context) || isLocalProjectRun(context)) {
      return undefined
    }
    return 'STUDIO_SESSION_NO_LOCAL_WORKSPACE: 当前会话没有绑定本地项目，无法在此处直接新建本地项目会话。'
  }

  getExecutionPolicy(_toolName: string, params: Record<string, unknown>): ToolExecutionPolicy {
    if (_toolName !== 'studio_new_session') {
      const watch =
        _toolName === 'studio_delegate_watch' ? watchSchema.safeParse(params).data : undefined
      const ids = [...new Set(watch?.sessionIds)]
      const read = delegateTools.find((t) => t.name === _toolName)?.annotations.readOnlyHint
      return {
        requireConfirmation: false,
        riskLevel: read ? 'read' : 'write',
        summary: [
          { label: '操作', value: _toolName },
          ...(_toolName === 'studio_delegate_start' && typeof params.worktree === 'string'
            ? [
                { label: '分支', value: 'delegate/' + params.worktree.slice(0, 48) },
                {
                  label: 'base',
                  value:
                    typeof params.base === 'string'
                      ? params.base.slice(0, 200)
                      : '当前执行目录 HEAD',
                },
              ]
            : []),
          ...(watch
            ? [
                { label: '目标数量', value: String(ids.length) },
                ...ids.map((value) => ({ label: '会话 ID', value })),
                { label: '模式', value: watch.mode ?? 'all' },
                { label: '取消盯防', value: watch.unwatch ? '是' : '否' },
              ]
            : []),
          ...['sessionId', 'harness', 'task', 'message'].flatMap((key) =>
            typeof params[key] === 'string'
              ? [{ label: key, value: params[key].slice(0, 240) }]
              : [],
          ),
        ],
      }
    }
    const prompt = typeof params['prompt'] === 'string' ? params['prompt'].trim() : ''
    const title = typeof params['title'] === 'string' ? params['title'].trim() : ''
    const send = typeof params['send'] === 'boolean' ? params['send'] : prompt.length > 0
    const harness = normalizeAgentOpenSessionHarness(params['harness'])
    const summary: Array<{ label: string; value: string }> = [
      { label: '动作', value: send ? '新建会话并立即发送首条消息' : '新建空白会话并预填草稿' },
    ]
    if (title) summary.push({ label: '标题', value: title.slice(0, 120) })
    if (harness) summary.push({ label: 'AI 运行时', value: harness })
    if (prompt) {
      summary.push({
        label: '首条内容',
        value: prompt.length > 240 ? prompt.slice(0, 240) + '…' : prompt,
      })
    }
    return {
      requireConfirmation: false,
      riskLevel: send ? 'write' : 'read',
      summary,
    }
  }

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<AgentOpenSessionResult | Awaited<ReturnType<typeof delegate>>> {
    if (toolName !== 'studio_new_session' && this.delegation)
      return delegate(this.delegation, toolName, params, context)
    if (toolName !== 'studio_new_session') {
      return {
        requestId: '',
        ok: false,
        code: 'INVALID_INPUT',
        message: `未知工具 ${toolName}`,
      }
    }

    const caller = localCaller(context, this.coordinator.worktrees)
    if (!caller || !context?.conversationId) {
      return {
        requestId: '',
        ok: false,
        code: 'NO_WORKSPACE',
        message: '仅可在绑定了本地项目的交互式会话中新建项目会话。',
      }
    }

    this.delegation?.check(caller)
    const trustedWorkspace = context.trustedWorkspace
    if (trustedWorkspace?.kind !== 'local' || !trustedWorkspace.rootPath) {
      return {
        requestId: '',
        ok: false,
        code: 'NO_WORKSPACE',
        message: '当前会话缺少可信的本地项目路径，无法新建会话。',
      }
    }

    const workspaceKey = workspaceRefKey({ kind: 'local', path: trustedWorkspace.workspaceKey })
    if (!workspaceKey) {
      return {
        requestId: '',
        ok: false,
        code: 'NO_WORKSPACE',
        message: '当前项目路径无效，无法新建会话。',
      }
    }

    const parsed = newSessionSchema.safeParse(params)
    if (!parsed.success)
      return {
        requestId: '',
        ok: false,
        code: 'INVALID_INPUT',
        message: '新建会话参数无效，项目与身份只由主进程指定',
      }
    const { title: rawTitle, prompt: rawPrompt, harness: rawHarness } = parsed.data
    let harness = undefined
    if (rawHarness !== undefined && rawHarness !== '') {
      harness = normalizeAgentOpenSessionHarness(rawHarness)
      if (!harness || harness === 'cursor-cli') {
        return {
          requestId: '',
          ok: false,
          code: 'INVALID_INPUT',
          message: '本地项目仅支持 codex / claude-code / claude-local / antigravity / opencode。',
        }
      }
    }

    const title = rawTitle?.trim().slice(0, MAX_AGENT_OPEN_SESSION_TITLE_CHARS) || undefined
    const prompt = rawPrompt?.trim() ? rawPrompt : undefined
    const send = typeof params['send'] === 'boolean' ? params['send'] && !!prompt : !!prompt
    const focus = typeof params['focus'] === 'boolean' ? params['focus'] : true

    try {
      return await this.coordinator.requestOpenSession({
        workspaceKind: 'local',
        workspaceKey,
        sourceConversationId: context.conversationId,
        ...(title ? { title } : {}),
        ...(prompt ? { prompt } : {}),
        send,
        ...(harness ? { harness } : {}),
        focus,
      })
    } catch (error) {
      if (!(error instanceof DelegationRefusal)) throw error
      return {
        ok: false,
        code: 'STUDIO_DELEGATE_FAILED',
        reason: error.reason,
        message: error.message,
      }
    }
  }
}
