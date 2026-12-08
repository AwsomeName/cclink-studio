import { sanitizeDiagnosticText } from '@shared/diagnostics'
import { useToastStore } from '../../components/common/Toast'
import { copyTextToClipboard } from '../../utils/clipboard'
import {
  PROJECT_SYNC_SECTION,
  formatGitSyncEventLine,
  type GitRepositorySnapshot,
  type GitSyncEvent,
  type GitTransferSnapshot,
} from '@shared/git'
import { useWorkspaceStore } from '../../stores/workspace-store'

export const GIT_SYNC_DIAGNOSTIC_TITLE = 'Git 与项目同步'

/** Current project's Git mode and the recent sync records; never file contents or tokens. */
export async function collectGitSyncDiagnostic(path?: string | null): Promise<string> {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  const workspacePath = path ?? (ref.kind === 'local' ? ref.path : null)
  const lines: string[] = []
  if (workspacePath) {
    const [git, state] = await Promise.all([
      window.cclinkStudio.git.getSnapshot(workspacePath).catch(() => null),
      window.cclinkStudio.workspaceState.get(workspacePath).catch(() => null),
    ])
    const sync = state?.sections[PROJECT_SYNC_SECTION] as GitTransferSnapshot | undefined
    lines.push(`- 当前项目：${workspacePath}`, ...formatGitSummary(git, sync))
  } else {
    lines.push('- 当前不是本机项目')
  }
  const events = await window.cclinkStudio.git.listSyncEvents(null).catch(() => null)
  lines.push('', '### 最近同步与 Git 操作（本次运行，最多 50 条）')
  lines.push(...formatEvents(events))
  if (workspacePath) {
    const saved = await window.cclinkStudio.git.listSyncEvents(workspacePath).catch(() => null)
    lines.push('', '### 这个项目在本机的最近记录（最多 10 条，重启保留）')
    lines.push(...formatEvents(saved))
  }
  return lines.join('\n')
}

export async function copyGitSyncDiagnostic(path: string): Promise<void> {
  const toast = useToastStore.getState().show
  try {
    const body = await collectGitSyncDiagnostic(path)
    await copyTextToClipboard(sanitizeDiagnosticText(`# Git 与项目同步诊断\n\n${body}`, 40_000))
    toast('同步诊断已复制', 'success')
  } catch (error) {
    toast(`复制失败：${error instanceof Error ? error.message : error}`, 'error')
  }
}

export function gitSyncModeOf(
  git: GitRepositorySnapshot | null,
  sync: GitTransferSnapshot | null | undefined,
): string {
  if (sync?.remoteUrl) return '项目同步（自动双向）'
  if (!git) return '未知（Git 状态读取失败）'
  if (git.availability === 'available') return '手动 Git（Studio 不自动提交或推送）'
  if (git.availability === 'not-repository') return '未建 Git 库（未设置同步）'
  return `Git 不可用：${git.availability}`
}

function formatGitSummary(
  git: GitRepositorySnapshot | null,
  sync: GitTransferSnapshot | undefined,
): string[] {
  const lines = [`- 模式：${gitSyncModeOf(git, sync)}`]
  if (git?.availability === 'available')
    lines.push(
      `- 分支：${git.branch ?? (git.detached ? 'detached' : '无')} · 上游：${git.upstream ?? '无'} · ↑${git.ahead ?? '-'} ↓${git.behind ?? '-'}`,
      `- 变更：${git.changeCount}（已暂存 ${git.stagedCount} · 未暂存 ${git.unstagedCount} · 未跟踪 ${git.untrackedCount} · 冲突 ${git.conflictedCount}）· +${git.additions} -${git.deletions}${git.lineStatsIncomplete ? '（未含未跟踪文件行数）' : ''}`,
      `- 项目配置：${git.workspaceSettingsTracked ? '已纳入 Git' : '未纳入 Git'}`,
    )
  else if (git?.error) lines.push(`- Git 状态：${git.errorCode ?? ''} ${git.error}`)
  if (sync?.remoteUrl)
    lines.push(
      `- 同步仓库：${sync.repository ?? '-'} · 分支 ${sync.branch || '-'} · 上次 ${sync.checkedAt || '-'}`,
      ...(sync.pendingDeletions?.length
        ? [`- 暂停：等待确认 ${sync.pendingDeletions.length} 个删除`]
        : []),
      ...(sync.conflict || sync.conflictFiles?.length
        ? [`- 暂停：${sync.conflictFiles?.length || 1} 个冲突待处理`]
        : []),
    )
  return lines
}

function formatEvents(events: GitSyncEvent[] | null): string[] {
  if (!events) return ['- 读取失败']
  if (!events.length) return ['- 暂无记录']
  return [...events].reverse().map(formatGitSyncEventLine)
}
