import { canUseTool, isScopedRun, hasFullLocalAccess } from '../../../agent-core/tools/run-access'
import type { AgentRuntimeRunRecord } from '../../../../shared/agent-protocol'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { projectIdentity } from '../../../agent-core/tools/workspace-identity'
import { z } from 'zod'
import { reminderCommand, renderReminder } from '../../../../shared/scheduled-task/reminder'
import {
  reminderContentLabel,
  reminderLimit,
} from '../../../../shared/scheduled-task/reminder-limits'
import type { ReminderStore } from '../../../scheduled-task/reminder-store'
import type { OwnerProfile } from '../../../../shared/owner/profile'
import type {
  ToolModule,
  ToolExecutionContext,
  ToolExecutionPolicy,
  ToolDefinition,
} from '../../types'

const string = { type: 'string' }
const scope = {
  ...string,
  enum: ['project', 'personal'],
  description: '项目会话默认 project，未归档默认 personal',
}
const tools: ToolDefinition[] = [
  {
    name: 'reminder_list',
    description:
      '查看本机提醒。当前项目可列清单；加 file 返回该文件的 Markdown 和 revision。完全访问可列个人提醒，其他档查看个人提醒需指定准确文件名。修改前先读取，重名或时段不明确先询问。',
    inputSchema: { type: 'object', properties: { scope, file: string } },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'reminder_save',
    description:
      '用户明确要求到点提醒、按时间表提醒或指定定时任务结果提醒时使用。相对时间只填 title（通知内容）和 minutesFromNow（从本轮开始计时）。其他新建提供 title、rows（id、rule、text），rule 用 YYYY-MM-DD HH:mm、每天 HH:mm、工作日 HH:mm、YYYY-MM-DD 至 YYYY-MM-DD HH:mm，或 任务名 · 运行成功/运行失败（另填 scheduled_task_list 的 taskId）。修改提供 file、revision 和完整 raw，只改用户指定的行，保留编号和备注。返回后核对 enabled、problem 和 upcoming。',
    inputSchema: {
      type: 'object',
      properties: {
        scope,
        title: string,
        minutesFromNow: { type: 'integer', minimum: 1, maximum: 525600 },
        rows: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: string, rule: string, text: string },
            required: ['id', 'rule', 'text'],
          },
        },
        taskId: string,
        file: string,
        revision: string,
        raw: string,
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'notify_user',
    description:
      '用户要求本轮中途发消息时，在约定进展已发生后申请一次 Mac 本地通知。仅纯文字，不能替代运行结果。每轮最多一次。',
    inputSchema: { type: 'object', properties: { body: string }, required: ['body'] },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
]
const location = z.enum(['project', 'personal']).optional()
const input = z.union([
  z
    .object({
      scope: location,
      title: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .regex(/^[^\r\n]+$/),
      minutesFromNow: z.number().int().positive().max(525600),
    })
    .strict(),
  z
    .object({ scope: location, file: z.string().min(1), raw: z.string(), revision: z.string() })
    .strict(),
  z
    .object({
      scope: location,
      title: z.string(),
      taskId: z.string().optional(),
      rows: z
        .array(
          z
            .object({
              id: z.string().regex(/^[\w-]+$/),
              rule: z.string().regex(/^[^\r\n]+$/),
              text: z.string().regex(/^[^\r\n]+$/),
            })
            .strict(),
        )
        .min(1)
        .max(100),
    })
    .strict(),
])
function personal(params: Record<string, unknown>, context?: ToolExecutionContext) {
  return (
    params.scope === 'personal' ||
    (params.scope === undefined && context?.trustedWorkspace?.kind === 'global')
  )
}
function relativeTime(run: AgentRuntimeRunRecord | null | undefined, minutes: number) {
  if (!run || run.status !== 'running') throw Error('本轮已结束或无法读取起始时间')
  const d = new Date((Math.ceil(run.startedAt / 60000) + minutes) * 60000)
  const two = (n: number) => String(n).padStart(2, '0')
  return (
    d.getFullYear() +
    '-' +
    two(d.getMonth() + 1) +
    '-' +
    two(d.getDate()) +
    ' ' +
    two(d.getHours()) +
    ':' +
    two(d.getMinutes())
  )
}
function approvalPreview(text: string) {
  if (text.length > reminderLimit || text.includes('\0'))
    throw Error('无法完整显示提醒内容，请检查长度和无效字符')
  return [{ label: reminderContentLabel, value: text, monospace: true }]
}

export class ReminderToolModule implements ToolModule {
  readonly name = 'reminders'
  readonly tools = tools
  constructor(
    private store: ReminderStore,
    private profile: (id: string) => Promise<OwnerProfile | undefined>,
    private getRun: (conversation: string, id: string) => AgentRuntimeRunRecord | null | undefined,
  ) {}
  isVisible(c?: ToolExecutionContext) {
    return !!(
      c?.conversationId &&
      c.agentRunId &&
      c.trustedWorkspace &&
      c.trustedWorkspace.kind !== 'remote' &&
      !c.ownerExecutionId &&
      !c.ownerSession?.affairId &&
      !isScopedRun(c)
    )
  }
  getExecutionPolicy(
    name: string,
    p: Record<string, unknown>,
    c?: ToolExecutionContext,
  ): ToolExecutionPolicy | null {
    const read = name === 'reminder_list'
    if (read && !personal(p, c)) return null
    const notify = name === 'notify_user'
    if (p.taskId !== undefined)
      z.string()
        .min(1)
        .max(128)
        .regex(/^[\w-]+$/)
        .parse(p.taskId)
    return {
      userConfirmation: true,
      requireConfirmation: true,
      allowAlways: false,
      riskLevel: read ? 'read' : 'write',
      reason: notify
        ? '仅发送这一次 Mac 通知'
        : read
          ? '仅查看指定的个人提醒文档'
          : '保存本机提醒文档，新建计划会启用',
      summary: notify
        ? [{ label: '通知内容', value: String(p.body).slice(0, 240) }]
        : [
            { label: '归属', value: personal(p, c) ? 'Studio 个人' : '当前项目' },
            { label: '文档', value: String(p.file ?? p.title ?? '').slice(0, 1024) },
            ...(typeof p.taskId === 'string' ? [{ label: '关联任务 ID', value: p.taskId }] : []),
            ...(read
              ? []
              : approvalPreview(
                  typeof p.minutesFromNow === 'number' && c?.conversationId && c.agentRunId
                    ? relativeTime(this.getRun(c.conversationId, c.agentRunId), p.minutesFromNow) +
                        ' · ' +
                        String(p.title)
                    : String(p.raw ?? JSON.stringify(p.rows)),
                )),
          ],
    }
  }
  async execute(name: string, p: Record<string, unknown>, c?: ToolExecutionContext) {
    if (!this.isVisible(c) || !c?.agentRunId || !c.conversationId || c.abortSignal?.aborted)
      throw Error('当前运行不可操作本机提醒')
    if (this.getExecutionPolicy(name, p, c) && !c.confirmationGranted)
      throw Error('缺少本次工具授权')
    const owner = c.ownerSession?.ownerId
    if (name === 'notify_user') {
      const { body } = z
        .object({
          body: z
            .string()
            .trim()
            .min(1)
            .max(240)
            .regex(/^[^\r\n\u0000-\u001f]+$/),
        })
        .strict()
        .parse(p)
      const profile = owner ? await this.profile(owner) : undefined
      if (
        owner &&
        (!profile ||
          profile.status !== 'active' ||
          profile.doNotDisturb ||
          c.conversationId !== 'owner-desk-' + owner)
      )
        throw Error('Bot 不可用或已免打扰')
      if (
        c.abortSignal?.aborted ||
        this.getRun(c.conversationId, c.agentRunId)?.status !== 'running'
      )
        throw Error('本轮已结束')
      return {
        status: this.store.notifications.message(
          c.conversationId,
          c.agentRunId,
          body,
          profile?.name,
        ),
      }
    }
    if (!canUseTool(c, name)) throw Error('本轮未授权提醒计划操作')
    const path = personal(p, c)
      ? null
      : c.trustedWorkspace?.kind === 'local'
        ? await realpath(projectIdentity(c.trustedWorkspace))
        : undefined
    if (path === undefined) throw Error('未绑定本地项目')
    if (name === 'reminder_list') {
      const { file } = z
        .object({ scope: location, file: z.string().min(1).max(200).optional() })
        .strict()
        .parse(p)
      if (!path && !file && !hasFullLocalAccess(c))
        throw Error('请在 Studio 个人提醒中选择一份文档')
      const data = await this.store.command({ action: 'list', scope: path }, true)
      if (!data.ok) throw Error('无法读取提醒文档')
      return {
        now: new Date().toString(),
        items: data.items
          .filter((i) => !file || i.file === file)
          .map((i) => ({
            file: i.file,
            revision: i.revision,
            title: i.doc?.title,
            enabled: i.enabled,
            problem: i.problem,
            upcoming: i.upcoming,
            ...(file ? { raw: i.raw } : { rows: i.doc?.rows }),
          })),
      }
    }
    if (name !== 'reminder_save') throw Error('未知提醒工具')
    const parsed = input.parse(p)
    const args =
      'minutesFromNow' in parsed
        ? {
            title: parsed.title,
            taskId: undefined,
            rows: [
              {
                id: '1',
                text: parsed.title,
                rule: relativeTime(
                  this.getRun(c.conversationId, c.agentRunId),
                  parsed.minutesFromNow,
                ),
              },
            ],
          }
        : parsed
    const cmd = reminderCommand.parse(
      'raw' in args
        ? { ...args, scope: path, action: 'save' }
        : {
            action: 'create',
            scope: path,
            conversation: c.conversationId,
            raw: renderReminder({
              cclink: 'reminder/1',
              id: randomUUID(),
              title: args.title,
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              taskId: args.taskId,
              rows: args.rows,
            }),
          },
    )
    const data = await this.store.command(cmd, true)
    if (!data.ok) throw Error(data.error)
    const item = data.items.find((i) => i.file === data.saved)
    if (!item) throw Error('保存结果待核对')
    return {
      file: item.file,
      enabled: item.enabled,
      problem: item.problem,
      upcoming: item.upcoming.map((n) => ({ row: n.row, at: new Date(n.at).toString() })),
      rows: item.doc?.rows,
    }
  }
}
