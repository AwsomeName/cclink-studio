import type { GitRepositorySnapshot } from '@shared/git'

// An empty remote has no @{u} to fetch or merge. Use the existing manual
// commit/push dialog until Git reports a comparison with the tracking branch.
export function needsInitialSpacePush(snapshot: GitRepositorySnapshot, customRoot?: string) {
  return (
    customRoot === snapshot.workspacePath &&
    !!customRoot &&
    snapshot.upstream === 'origin/' + snapshot.branch &&
    snapshot.upstreamProtocol === 'https' &&
    snapshot.ahead === null &&
    snapshot.behind === null
  )
}

export function getGitBranchLabel(snapshot: GitRepositorySnapshot): string {
  return snapshot.detached
    ? `detached@${snapshot.headOid?.slice(0, 7) ?? 'HEAD'}`
    : (snapshot.branch ?? '未命名分支')
}

export function formatGitChangeSummary(snapshot: GitRepositorySnapshot): string {
  const lineSummary = `+${snapshot.additions} -${snapshot.deletions}${snapshot.lineStatsIncomplete ? '*' : ''}`
  return `${snapshot.changeCount} · ${lineSummary}`
}

export function formatGitUpstream(snapshot: GitRepositorySnapshot): string {
  if (!snapshot.upstream) return '未设置上游'
  const ahead = snapshot.ahead ?? 0
  const behind = snapshot.behind ?? 0
  if (ahead === 0 && behind === 0) return snapshot.upstream
  const relation = [ahead > 0 ? `↑${ahead}` : '', behind > 0 ? `↓${behind}` : '']
    .filter(Boolean)
    .join(' ')
  return `${snapshot.upstream} · ${relation}`
}
