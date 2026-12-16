import type { WorkTaskGitResult } from '@shared/ipc/work-task'
import type { WorkTaskStatus } from '@shared/work-task/work-task-file'

export function gitStep(status: WorkTaskStatus | null, result?: WorkTaskGitResult) {
  const step = { key: 'commit', label: '提交到 Git' } as const
  if (status !== 'done') return { ...step, state: 'pending' as const, evidence: undefined }
  if (result?.state === 'committed')
    return { ...step, state: 'done' as const, evidence: result.commit.slice(0, 8) }
  if (result?.state === 'not-repository')
    return { ...step, label: '无须提交', state: 'pending' as const, evidence: result.message }
  if (result?.state === 'failed')
    return { ...step, label: 'Git 提交失败', state: 'failed' as const, evidence: result.message }
  return { ...step, label: 'Git 提交待核对', state: 'pending' as const, evidence: result?.message }
}
