import { z } from 'zod'
import { sanitizeDiagnosticText } from '../diagnostics'

/**
 * 同步排查记录（docs/features/git-sync-settings.md）。
 * 主进程 GitWorkspaceService 是唯一写入者：进程内保留最近 50 条，每个项目本机保留最近 10 条
 * 精简摘要（工作台状态 section，不进 Git、不跨电脑）。只记模式、动作、结果、原因码与计数，
 * 不记 Token、文件正文或完整路径。
 */
export const GIT_SYNC_HISTORY_SECTION = 'git-sync-history'
export const GIT_SYNC_HISTORY_LIMIT = 10
export const GIT_SYNC_EVENT_RING_LIMIT = 50

export const gitSyncTriggerSchema = z.enum([
  'manual',
  'workspace-enter',
  'foreground',
  'hourly',
  'scheduled',
  'account-resume',
  'setup',
  'exit',
])
export type GitSyncTrigger = z.infer<typeof gitSyncTriggerSchema>

export type GitSyncMode = 'git-managed' | 'project-sync' | 'diary-sync' | 'clone'
export type GitSyncOutcome = 'succeeded' | 'paused' | 'skipped' | 'failed' | 'stopped'

export interface GitSyncEvent {
  id: string
  at: string
  /** Folder name only. */
  workspace: string
  mode: GitSyncMode
  action: string
  trigger?: GitSyncTrigger
  outcome: GitSyncOutcome
  reasonCode?: string
  /** Sanitized, at most 300 characters. */
  message?: string
  durationMs: number
  branch?: string
  repository?: string
  received?: number
  sent?: number
  skipped?: number
  conflicts?: number
  pendingDeletions?: number
}

/** Renderer-side skips that never reach Git (for example unsaved tabs). */
export const gitSyncSkipInputSchema = z
  .object({
    workspacePath: z
      .string()
      .min(1)
      .max(4096)
      .refine((v) => !/[\0\r\n]/.test(v)),
    action: z.enum(['project-sync', 'diary-sync']),
    trigger: gitSyncTriggerSchema,
    reasonCode: z.enum(['DIRTY_TABS', 'PAUSED_WAITING_USER', 'ALREADY_RUNNING']),
  })
  .strict()
export type GitSyncSkipInput = z.infer<typeof gitSyncSkipInputSchema>

export const GIT_SYNC_REASON_LABELS: Record<string, string> = {
  DIRTY_TABS: '有未保存的编辑',
  PAUSED_WAITING_USER: '等你处理冲突或删除',
  ALREADY_RUNNING: '已有同步在进行',
  DELETION_LIMIT: '另一端删除了较多文件，已暂停',
  CONFLICT: '有冲突，已暂停',
  NOT_CONFIGURED: '还没有设置同步地址',
  GIT_MANAGED: '这个文件夹本身是 Git 仓库',
  AUTHENTICATION_FAILED: '认证失败',
  ACCOUNT_NOT_CONFIGURED: '未保存 GitHub 账号',
  INVALID_REPOSITORY: '仓库地址无效或无法访问',
  REPOSITORY_NOT_PRIVATE: '仓库不是私有仓库',
  GIT_NOT_FOUND: '未检测到 Git',
  GIT_OPERATION_REJECTED: '操作未执行',
  COMPANY_DATA_ERROR: '公司数据异常',
  NETWORK_ERROR: 'Git 同步异常：网络不可用',
  REMOTE_CONFLICT: 'Git 同步异常：与远程冲突',
  GIT_COMMAND_FAILED: 'Git 操作失败',
  GIT_TRANSFER_FAILED: 'Git 操作失败',
  EXIT_TIMEOUT: '退出前同步超时',
  INTERRUPTED_RECOVERED: '上次同步被中断，已清理并重新核对',
}

export const GIT_SYNC_OUTCOME_LABELS: Record<GitSyncOutcome, string> = {
  succeeded: '完成',
  paused: '暂停',
  skipped: '跳过',
  failed: '失败',
  stopped: '已停止',
}

export const GIT_SYNC_MODE_LABELS: Record<GitSyncMode, string> = {
  'git-managed': '手动 Git',
  'project-sync': '项目同步',
  'diary-sync': '我的空间同步',
  clone: '下载仓库',
}

export const GIT_SYNC_TRIGGER_LABELS: Record<GitSyncTrigger, string> = {
  manual: '手动',
  'workspace-enter': '进入项目',
  foreground: '回到前台',
  hourly: '整点',
  scheduled: '定时检查',
  'account-resume': '账号更新后',
  setup: '首次设置',
  exit: '退出 Studio',
}

const TOKEN_LIKE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi

export function sanitizeGitSyncMessage(value: string): string {
  return sanitizeDiagnosticText(
    value.replace(TOKEN_LIKE, '[REDACTED]').replace(URL_CREDENTIALS, '$1').replace(/\s+/g, ' '),
    300,
  ).trim()
}

/** One line per event for the diagnostic report and the copy button. */
export function formatGitSyncEventLine(event: GitSyncEvent): string {
  const counts = [
    event.received !== undefined ? `收到 ${event.received}` : '',
    event.sent !== undefined ? `上传 ${event.sent}` : '',
    event.skipped ? `跳过 ${event.skipped}` : '',
    event.conflicts ? `冲突 ${event.conflicts}` : '',
    event.pendingDeletions ? `待确认删除 ${event.pendingDeletions}` : '',
  ].filter(Boolean)
  return [
    `- ${event.at}`,
    event.workspace,
    GIT_SYNC_MODE_LABELS[event.mode],
    event.action,
    event.trigger ? `触发=${event.trigger}` : '',
    `结果=${event.outcome}`,
    event.reasonCode ? `原因=${event.reasonCode}` : '',
    event.reasonCode === 'COMPANY_DATA_ERROR' ? GIT_SYNC_REASON_LABELS[event.reasonCode] : '',
    `${event.durationMs}ms`,
    event.branch ? `分支=${event.branch}` : '',
    event.repository ? `仓库=${event.repository}` : '',
    counts.join(' '),
    event.message ? `· ${event.message}` : '',
  ]
    .filter(Boolean)
    .join(' | ')
}
