import { acceptDirectory, loadDirectories, useOwners } from './owner-store'
import { research } from './research-work'
import { useOwnerProfiles } from './owner-profiles-store'
import type { Affair } from './affair'

// Commands on an affair's responsibility (ADR 0038, 0039). The main process applies them to the
// affair record; these helpers only order the steps and mirror the saved result.

export const PAUSED_BY_USER = '你暂停了'
export const PAUSED_OWNER_DISABLED = '负责人已停用，待改派'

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
  if (owner?.status === 'disabled') throw Error('负责人已停用，请先改派给另一个 Owner')
  const saved = acceptDirectory(await window.cclinkStudio.ownerDirectories.setPaused(a.id, null))
  if (saved.confirmed) void research(saved.id).catch(() => {})
  return saved
}

/**
 * Hands the affair to another Owner: stop the current one (runs in flight end, so their late
 * receipts change nothing), record the new primary Owner, then continue unless you had paused it.
 */
export async function reassignAffair(a: Affair, ownerId: string): Promise<Affair> {
  if (!a.directory) throw Error('这件事务没有事务目录，不能改派')
  const userPaused = a.paused?.reason === PAUSED_BY_USER
  const paused = a.paused ? a : await pauseAffair(a, '正在改派')
  const assigned = acceptDirectory(
    await window.cclinkStudio.ownerDirectories.assign(a.id, ownerId, paused.directory!.revision),
  )
  return userPaused ? assigned : resumeAffair(assigned)
}

/** Disabling an Owner stops its affairs until they are reassigned (ADR 0038 §4). */
export async function disableOwner(ownerId: string): Promise<void> {
  await useOwnerProfiles.getState().setStatus(ownerId, 'disabled')
  for (const a of useOwners.getState().items)
    if (a.ownerId === ownerId && a.directory && !a.paused && a.research?.phase !== 'done')
      await pauseAffair(a, PAUSED_OWNER_DISABLED).catch(() => {})
}
