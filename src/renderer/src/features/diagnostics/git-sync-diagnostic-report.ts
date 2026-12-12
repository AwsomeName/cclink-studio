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

/**
 * 单步采集上限。整节受框架报告 8 秒上限约束；各步并行且各自限时，
 * 某一步（常见是大仓库的 git status）卡住时，其余结果和"卡在哪一步"仍能输出。
 */
export const GIT_SYNC_DIAGNOSTIC_STEP_TIMEOUT_MS = 5_000

interface StepTiming {
  label: string
  elapsedMs: number
  failure: string | null
}

interface TimedStep<T> extends StepTiming {
  value: T | null
}

async function timedStep<T>(
  label: string,
  run: () => Promise<T>,
  timeoutMs: number,
): Promise<TimedStep<T>> {
  const startedAt = performance.now()
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const value = await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`超过 ${Math.round(timeoutMs / 1000)} 秒未返回`)),
          timeoutMs,
        )
      }),
    ])
    return { label, value, elapsedMs: performance.now() - startedAt, failure: null }
  } catch (error) {
    return {
      label,
      value: null,
      elapsedMs: performance.now() - startedAt,
      failure: error instanceof Error ? error.message : String(error),
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function formatStepTimings(steps: StepTiming[]): string {
  return `- 采集耗时：${steps
    .map(
      (step) =>
        `${step.label} ${Math.round(step.elapsedMs)}ms${step.failure ? `（失败：${step.failure}）` : ''}`,
    )
    .join(' · ')}`
}

/** Current project's Git mode and the recent sync records; never file contents or tokens. */
export async function collectGitSyncDiagnostic(
  path?: string | null,
  stepTimeoutMs = GIT_SYNC_DIAGNOSTIC_STEP_TIMEOUT_MS,
): Promise<string> {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  const workspacePath = path ?? (ref.kind === 'local' ? ref.path : null)
  const [git, state, events, saved] = await Promise.all([
    workspacePath
      ? timedStep(
          'Git 状态',
          () => window.cclinkStudio.git.getSnapshot(workspacePath),
          stepTimeoutMs,
        )
      : null,
    workspacePath
      ? timedStep(
          '项目状态文件',
          () => window.cclinkStudio.workspaceState.get(workspacePath),
          stepTimeoutMs,
        )
      : null,
    timedStep('本次运行记录', () => window.cclinkStudio.git.listSyncEvents(null), stepTimeoutMs),
    workspacePath
      ? timedStep(
          '项目本机记录',
          () => window.cclinkStudio.git.listSyncEvents(workspacePath),
          stepTimeoutMs,
        )
      : null,
  ])
  const lines: string[] = []
  if (workspacePath) {
    const sync = state?.value?.sections[PROJECT_SYNC_SECTION] as GitTransferSnapshot | undefined
    lines.push(`- 当前项目：${workspacePath}`, ...formatGitSummary(git?.value ?? null, sync))
    if (git?.failure) lines.push(`- Git 状态读取失败：${git.failure}`)
  } else {
    lines.push('- 当前不是本机项目')
  }
  lines.push(
    formatStepTimings(
      ([git, state, events, saved] as Array<StepTiming | null>).filter(
        (step): step is StepTiming => step !== null,
      ),
    ),
  )
  lines.push('', '### 最近同步与 Git 操作（本次运行，最多 50 条）')
  lines.push(...formatEvents(events.value))
  if (workspacePath) {
    lines.push('', '### 这个项目在本机的最近记录（最多 10 条，重启保留）')
    lines.push(...formatEvents(saved?.value ?? null))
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
