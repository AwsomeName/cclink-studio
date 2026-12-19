import type { GitRepositorySnapshot, GitTransferSnapshot } from '@shared/git'

export function homeGitStatus(git: GitRepositorySnapshot | null) {
  if (!git) return '正在读取 Git…'
  if (git.availability === 'not-repository') return '未启用 Git'
  if (git.availability !== 'available') return 'Git 不可用'
  if (git.conflictedCount) return `${git.conflictedCount} 个冲突`
  if (git.detached) return '分支已分离'
  const counts = [
    git.changeCount && `${git.changeCount} 个改动`,
    git.behind && `待拉取 ${git.behind}`,
    git.ahead && `待推送 ${git.ahead}`,
    !git.upstream && '未关联上游',
  ].filter(Boolean)
  if (counts.length) return counts.join(' · ')
  return git.unborn
    ? '尚无提交'
    : git.checkedAt && git.ahead === 0 && git.behind === 0
      ? '已同步'
      : '未检查远端'
}

export function canCheckUpstream(git: GitRepositorySnapshot | null) {
  return (
    git?.availability === 'available' &&
    !git.detached &&
    !git.conflictedCount &&
    !!git.headOid &&
    !!git.upstream &&
    git.upstreamProtocol === 'https'
  )
}

export function matchesReview(git: GitRepositorySnapshot, check?: GitTransferSnapshot) {
  return (
    !!check &&
    check.workspacePath === git.workspacePath &&
    check.branch === git.branch &&
    check.head === git.headOid &&
    !!check.checkedAt &&
    check.checkedAt === git.checkedAt
  )
}
