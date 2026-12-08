import {
  affairDelivered,
  homeKey,
  homeOrPersonal,
  type Affair,
  type WorkspaceHome,
} from '../../shared/owner/affair'

export const MIGRATION_PAUSE = '待指派（迁移）：归属项目与负责 Bot 不一致'

export function electedHome(
  affairs: Pick<Affair, 'workspaceHome' | 'id' | 'paused' | 'research' | 'result' | 'updated'>[],
): WorkspaceHome {
  const votes = new Map<
    string,
    { home: WorkspaceHome; active: number; total: number; updated: number }
  >()
  // Equal identities may carry different cached labels. Choose the newest representative, then id.
  for (const a of [...affairs].sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id))) {
    const home = homeOrPersonal(a.workspaceHome)
    const key = homeKey(home)
    const vote = votes.get(key) ?? { home, active: 0, total: 0, updated: a.updated }
    if (!a.paused && !affairDelivered(a)) vote.active++
    vote.total++
    votes.set(key, vote)
  }
  const ranked = [...votes.entries()].sort(
    ([keyA, a], [keyB, b]) =>
      b.active - a.active ||
      b.total - a.total ||
      b.updated - a.updated ||
      Number(b.home.kind === 'personal') - Number(a.home.kind === 'personal') ||
      (keyA < keyB ? -1 : 1),
  )
  return ranked[0]?.[1].home ?? { kind: 'personal' }
}
