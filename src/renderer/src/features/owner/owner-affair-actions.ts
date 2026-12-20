import { PAUSED_OWNER_DISABLED } from '@shared/owner/affair'
import { acceptDirectory, loadDirectories, useOwners } from './owner-store'
import { research } from './research-work'
import { useOwnerProfiles } from './owner-profiles-store'
import type { Affair } from './affair'

// Commands on an affair's responsibility (ADR 0038, 0039). The main process applies them to the
// affair record; these helpers only order the steps and mirror the saved result.

export const PAUSED_BY_USER = '你暂停了'

/** Stops new work on the affair and the runs in flight. */
export async function pauseAffair(a: Affair, reason = PAUSED_BY_USER): Promise<Affair> {
  try {
    return acceptDirectory(await window.cclinkStudio.ownerDirectories.setPaused(a.id, reason))
  } catch (e) {
    await loadDirectories()
    throw e
  }
}

/** Lets the Owner continue; it reconciles first, so nothing done meanwhile is redone. */
export async function resumeAffair(a: Affair): Promise<Affair> {
  const owner = useOwnerProfiles.getState().items.find((p) => p.id === a.ownerId)
  if (owner?.status === 'disabled') throw Error('负责人已停用，请先改派给另一个 Bot')
  const saved = acceptDirectory(await window.cclinkStudio.ownerDirectories.setPaused(a.id, null))
  if (saved.confirmed) void research(saved.id).catch(() => {})
  return saved
}

export async function assignAffair(id: string, ownerId: string, revision: number): Promise<Affair> {
  const result = await window.cclinkStudio.ownerDirectories.assign(id, ownerId, revision)
  if (!('code' in result)) return acceptDirectory(result)
  switch (result.code) {
    case 'CROSS_WORKSPACE_REASSIGN_FORBIDDEN':
      throw Object.assign(Error('请选择交办所在项目的 Bot'), { code: result.code })
  }
}

/**
 * Hands the affair to another Owner: stop the current one (runs in flight end, so their late
 * receipts change nothing), record the new primary Owner, then continue unless you had paused it.
 */
export async function reassignAffair(a: Affair, ownerId: string): Promise<Affair> {
  if (!a.directory) throw Error('这件事务没有事务目录，不能改派')
  const userPaused = !!a.paused?.reason.startsWith(PAUSED_BY_USER)
  const paused = a.paused ? a : await pauseAffair(a, '正在改派')
  const assigned = await assignAffair(a.id, ownerId, paused.directory!.revision)
  return userPaused ? assigned : resumeAffair(assigned)
}

export type BatchAction = 'pause' | 'resume' | 'disable'
export type AffairFailure = { id: string; title: string; message: string }

/** Only retry failed items that still belong to this Bot and still need this action. */
export async function applyAffairAction(
  ownerId: string,
  action: BatchAction,
  retryIds?: Set<string>,
): Promise<AffairFailure[]> {
  if (action === 'disable' && !retryIds)
    await useOwnerProfiles.getState().setStatus(ownerId, 'disabled')
  const failures: AffairFailure[] = []
  for (const { id } of useOwners.getState().items) {
    if (retryIds && !retryIds.has(id)) continue
    const a = useOwners.getState().items.find((item) => item.id === id)
    if (!a || a.ownerId !== ownerId || !a.directory || a.closedAt || a.research?.phase === 'done')
      continue
    try {
      if (action === 'resume') {
        if (a.paused?.reason.startsWith(PAUSED_BY_USER)) await resumeAffair(a)
      } else if (!a.paused)
        await pauseAffair(a, action === 'disable' ? PAUSED_OWNER_DISABLED : PAUSED_BY_USER)
    } catch (error) {
      failures.push({
        id,
        title: a.title,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return failures
}
