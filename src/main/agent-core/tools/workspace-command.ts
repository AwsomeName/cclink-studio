import { homedir } from 'node:os'
import { basename } from 'node:path'
import { z } from 'zod'
import { sanitizeDiagnosticText } from '../../../shared/diagnostics'
import { containsCredentials } from './ai-review'
import type { ToolModule } from './types'

const yieldMs = z.number().int().min(0).max(30000).default(30000)
const start = z
  .object({
    command: z
      .string()
      .min(1)
      .max(16384)
      .refine((s) => !!s.trim() && !s.includes('\0')),
    workdir: z.string().min(1).max(1024).optional(),
    interactive: z.boolean().default(false),
    tty: z.boolean().default(false),
    login: z.boolean().default(true),
    yieldMs,
  })
  .strict()
const control = z
  .object({
    processId: z.string().uuid(),
    stdin: z.string().max(8192).optional(),
    closeStdin: z.boolean().default(false),
    stop: z.boolean().default(false),
    yieldMs,
  })
  .strict()
export type WorkspaceCommand = z.infer<typeof start> | z.infer<typeof control>
export type WorkspaceCommandResult = {
  stdout: string
  stderr: string
  truncated: boolean
  exitCode?: number
  processId?: string
  error?: string
}
export const isWorkspaceCommand = (name: string) =>
  name === 'workspace_command' || name === 'workspace_process'

function parse(name: string, params: Record<string, unknown>) {
  const result = (name === 'workspace_command' ? start : control).safeParse(params)
  if (!result.success)
    throw Error('INVALID_REQUEST 命令参数无效，无法改变沙箱或附加权限，请用工作区内的命令重新申请')
  return result.data
}
const wait = {
  type: 'integer',
  minimum: 0,
  maximum: 30000,
  description: '最多等待毫秒数，未结束返回 processId',
}
export const workspaceCommandModule: ToolModule = {
  name: 'workspace_command',
  isVisible: (context) => !!context?.workspaceCommands,
  tools: [
    {
      name: 'workspace_command',
      description:
        '在当前工作空间运行 shell 命令，目录默认项目根。固定沙箱，禁止联网与写入保护目录。返回 processId 表示命令未完成，必须用 workspace_process 继续读取至退出，不能把部分输出当作完成。需要标准输入时设 interactive 或 tty。',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          workdir: { type: 'string' },
          interactive: { type: 'boolean' },
          tty: { type: 'boolean' },
          login: { type: 'boolean' },
          yieldMs: wait,
        },
        required: ['command'],
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    {
      name: 'workspace_process',
      description: '读取本轮 workspace_command 的后续输出，或写入标准输入、关闭输入、停止该进程。',
      inputSchema: {
        type: 'object',
        properties: {
          processId: { type: 'string' },
          stdin: { type: 'string' },
          closeStdin: { type: 'boolean' },
          stop: { type: 'boolean' },
          yieldMs: wait,
        },
        required: ['processId'],
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
  ],
  getExecutionPolicy(name, params) {
    const input = parse(name, params)
    const risk =
      'command' in input
        ? /(?:^|[\s;&|])--(?:out(?:put)?|report)(?:[=\s]|$)|(?:^|[^>])>(?![>&])/.test(input.command)
          ? '可能覆盖已有文件，请核对写入目标'
          : undefined
        : input.stop
          ? '终止当前工作空间进程'
          : input.stdin || input.closeStdin
            ? '向运行中的进程写入或关闭输入'
            : undefined
    return { requireConfirmation: !!risk, reason: risk, allowAlways: false }
  },
  async execute(name, params, context) {
    if (!context?.workspaceCommands) throw Error('RUN_EXPIRED 命令执行器已关闭')
    return context.workspaceCommands.run(parse(name, params))
  },
}

// Only the active user's card sees the operation. Never use this as the persisted AI review summary.
export function commandCard(
  params: Record<string, unknown>,
  root?: string,
  machine = false,
  structured = false,
) {
  const display = (s: string) => s.replaceAll(homedir() + '/', '~/')
  const command = display(
    !structured && typeof params.command === 'string' ? params.command : JSON.stringify(params),
  )
  const raw = display(String(params.workdir ?? params.cwd ?? (machine ? root : undefined) ?? '.'))
  const location =
    raw.startsWith('/') || raw.startsWith('~/') ? raw : basename(root ?? '') + ' / ' + raw
  const safe = sanitizeDiagnosticText(command, 16384)
  if (
    !command ||
    command.length > 12288 ||
    location.length > 1024 ||
    safe !== command ||
    sanitizeDiagnosticText(location, 1024) !== location ||
    containsCredentials(command) ||
    containsCredentials(location) ||
    /[\u202a-\u202e\u2066-\u2069]/u.test(command + location)
  )
    return
  const rows = [
    { label: '工作目录', value: location },
    {
      label: '限制',
      value: machine
        ? '仅本次，全机访问，可跨项目读写和联网'
        : '仅本次，禁止联网、越界写入和修改受保护目录',
    },
  ]
  return [
    ...rows,
    ...(command.match(/[\s\S]{1,1024}/g) ?? []).map((value, i) => ({
      label: i ? '续' : structured ? '操作参数' : '命令',
      value,
      monospace: true,
    })),
  ]
}
export function commandReport(result: WorkspaceCommandResult, approval: string) {
  const { exitCode, stdout, stderr, processId, truncated, error } = result
  const denied =
    exitCode !== 0 && /operation not permitted|permission denied|denied by sandbox/i.test(stderr)
  const missing = exitCode !== 0 && /no such file or directory/i.test(stderr)
  const network =
    exitCode !== 0 &&
    /could not resolve host|network is unreachable|failed to connect|could not resolve hostname/i.test(
      stderr,
    )
  const outcome = error
    ? 'EXEC_ERROR ' + error
    : processId
      ? 'EXEC_RUNNING 仍在运行'
      : exitCode === 0
        ? 'EXEC_COMPLETED 执行完成'
        : network
          ? 'NETWORK_RESTRICTED 当前命令沙箱禁止联网，远端操作未完成，可改查本地记录'
          : denied
            ? 'ACCESS_DENIED 系统或沙箱限制了访问，请改用工作区内的操作；空间源码请从个性化设置修改'
            : missing
              ? 'EXEC_FAILED 文件或目录不存在，请检查路径'
              : 'EXEC_FAILED 命令执行失败，请检查命令输出'
  return {
    approval: approval + ' · ' + outcome + (exitCode == null ? '' : ' · 退出码 ' + exitCode),
    processId,
    stdout,
    stderr,
    truncated,
  }
}
