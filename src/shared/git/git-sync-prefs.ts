import { z } from 'zod'

/**
 * 项目设置 › Git 同步 的本机偏好（docs/features/git-sync-settings.md）。只存在这台电脑的工作台
 * 状态里，不进 Git、不跨电脑；主进程 GitWorkspaceService 校验后写入，损坏时回到默认值。
 */
export const GIT_SYNC_PREFS_SECTION = 'git-sync-prefs'

export const gitSyncPrefsSchema = z
  .object({
    /** 已有 Git 仓库：自动只读检查远端更新（git fetch），从不改动工作区。 */
    fetchInterval: z.enum(['off', 'workspace-enter', '15m', 'hourly']),
    /** 已有 Git 仓库：提交前的大改动提醒。 */
    commitWarning: z.enum(['off', '500-20', '1000-50']),
    /** 项目同步：何时自动同步；manual = 只在点「立即同步」时。 */
    syncSchedule: z.enum(['enter-hourly', 'enter-15m', 'enter-only', 'manual']),
    /** 项目同步：额外不上传的路径或模式（只做减法，只在本机生效）。 */
    extraExcludes: z.array(z.string()).max(100),
    /** 项目同步：单文件上限，最高 50 MB。 */
    maxFileMB: z.union([z.literal(10), z.literal(25), z.literal(50)]),
    /** 项目同步：另一端删除超过这么多文件时暂停，不能关闭。 */
    deletionLimit: z.union([z.literal(5), z.literal(10), z.literal(20), z.literal(50)]),
    /** 项目同步：文本冲突交给 AI（按你的话合并），或只保留两份由你选。 */
    textConflict: z.enum(['ai', 'keep-both']),
  })
  .strict()
  .superRefine((value, ctx) => {
    value.extraExcludes.forEach((rule, index) => {
      const problem = extraExcludeProblem(rule)
      if (problem)
        ctx.addIssue({ code: 'custom', path: ['extraExcludes', index], message: problem })
    })
  })
export type GitSyncPrefs = z.infer<typeof gitSyncPrefsSchema>
export type GitFetchInterval = GitSyncPrefs['fetchInterval']

export type ProjectSyncSchedule = GitSyncPrefs['syncSchedule']

export const DEFAULT_GIT_SYNC_PREFS: GitSyncPrefs = {
  fetchInterval: 'off',
  commitWarning: '500-20',
  syncSchedule: 'enter-hourly',
  extraExcludes: [],
  maxFileMB: 50,
  deletionLimit: 20,
  textConflict: 'ai',
}

/** Field by field: a damaged field falls back to its default, never to something looser. */
export function parseGitSyncPrefs(value: unknown): GitSyncPrefs {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const result = { ...DEFAULT_GIT_SYNC_PREFS } as Record<string, unknown>
  const shape = gitSyncPrefsSchema.shape
  for (const key of Object.keys(DEFAULT_GIT_SYNC_PREFS) as Array<keyof GitSyncPrefs>) {
    const parsed = shape[key].safeParse(source[key])
    if (parsed.success) result[key] = parsed.data
  }
  result.extraExcludes = (result.extraExcludes as string[]).filter((r) => !extraExcludeProblem(r))
  return result as GitSyncPrefs
}

/**
 * An extra rule may only leave more out: no `!` (would bring back ignored or private files),
 * no `..`, no comments or control characters.
 */
export function extraExcludeProblem(rule: string): string | null {
  const value = rule.trim()
  if (!value) return '不能为空'
  if (value.length > 260) return '太长（最多 260 个字符）'
  if (value.startsWith('!')) return '不能用 ! 把已排除的内容加回来'
  if (value.startsWith('#')) return '不能以 # 开头'
  if (/[\u0000-\u001f\u007f]/.test(value)) return '含有控制字符'
  if (value.split('/').includes('..')) return '不能包含 ..'
  if (value.startsWith('/.git') || value === '.git' || value.startsWith('.git/'))
    return '不能指向 .git'
  return null
}

export function parseExtraExcludes(text: string): { rules: string[]; problems: string[] } {
  const rules: string[] = []
  const problems: string[] = []
  for (const line of text.split('\n')) {
    const rule = line.trim()
    if (!rule) continue
    const problem = extraExcludeProblem(rule)
    if (problem) problems.push(`${rule}：${problem}`)
    else if (!rules.includes(rule)) rules.push(rule)
  }
  if (rules.length > 100) problems.push('最多 100 条')
  return { rules: rules.slice(0, 100), problems }
}

export const PROJECT_SYNC_SCHEDULE_LABELS: Record<ProjectSyncSchedule, string> = {
  'enter-hourly': '进入项目时 + 留在前台每个整点',
  'enter-15m': '进入项目时 + 每 15 分钟',
  'enter-only': '只在进入项目时',
  manual: '仅手动（只在我点「立即同步」时）',
}

export const TEXT_CONFLICT_LABELS: Record<GitSyncPrefs['textConflict'], string> = {
  ai: '暂停，由我写一句话交给 AI 合并',
  'keep-both': '暂停，由我选本机 / 远端 / 两份都留（不调用 AI）',
}

export const GIT_FETCH_INTERVAL_LABELS: Record<GitFetchInterval, string> = {
  off: '关闭（只在我点「检查远端更新」时）',
  'workspace-enter': '进入项目时',
  '15m': '每 15 分钟',
  hourly: '每小时',
}

export const GIT_COMMIT_WARNING_LABELS: Record<GitSyncPrefs['commitWarning'], string> = {
  off: '关闭',
  '500-20': '删除超过 500 行或 20 个文件时',
  '1000-50': '删除超过 1000 行或 50 个文件时',
}

export function commitWarningLimits(
  value: GitSyncPrefs['commitWarning'],
): { lines: number; files: number } | null {
  if (value === 'off') return null
  const [lines, files] = value.split('-').map(Number)
  return { lines, files }
}

export const GIT_FETCH_INTERVAL_MS: Partial<Record<GitFetchInterval, number>> = {
  '15m': 15 * 60_000,
  hourly: 60 * 60_000,
}
