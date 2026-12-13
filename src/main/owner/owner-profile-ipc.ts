import { ownerSandboxStatus } from '../agent-core/backends/macos-owner-command'
import { shell } from 'electron'
import type { OwnerProfile } from '../../shared/owner/profile'
import { ownerProfileIpc } from '../../shared/ipc/owner-profile'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { OwnerProfileService } from './owner-profiles'
import { ownerMemoryIpc } from '../../shared/ipc/owner-memory'
import { sameHome, PAUSED_OWNER_DISABLED } from '../../shared/owner/affair'
import type { OwnerRuntime } from './owner-runtime'
import { blocksOwnerDeletion, type AffairDirectoryService } from './affair-directory'
import type { OwnerMemoryService } from './owner-memory'

export function registerOwnerProfiles(
  guard: TrustedRendererGuard,
  service: OwnerProfileService,
  /** Release pauses owned by the old disabled state before publishing the active profile. */
  beforeEnable: (profile: OwnerProfile) => Promise<void>,
  runtime: OwnerRuntime,
  affairs: AffairDirectoryService,
  memory: OwnerMemoryService,
  changed: (id: string) => void,
  globalDesk: () => Promise<import('../../shared/ipc/owner-preferences').DeskSlot>,
) {
  registerTrustedIpcContract(ownerProfileIpc.deleted, guard, () => service.deleted())
  registerTrustedIpcContract(ownerProfileIpc.restore, guard, async (_e, id) => {
    await service.restore(id)
    await runtime.refreshOwners()
    changed(id)
  })
  registerTrustedIpcContract(ownerProfileIpc.delete, guard, async (_e, id, confirmed) => {
    const check = await service.delete(id, false)
    if (!confirmed || check.status !== 'ready') return check
    // Drain native sessions outside the storage queues, then recheck under the directory lock.
    const result = await runtime.forgetOwnerSessions(id, () =>
      memory.archive(id, () => service.delete(id, true)),
    )
    await runtime.refreshOwners()
    if (result.status === 'deleted') changed(id)
    return result
  })
  registerTrustedIpcContract(
    ownerProfileIpc.resolveBlocker,
    guard,
    async (_e, id, affairId, revision, target) => {
      const p = await service.get(id)
      const a = await affairs.read(affairId)
      if (
        !p ||
        a.ownerId !== id ||
        a.directory?.revision !== revision ||
        (!blocksOwnerDeletion(a) && (target || a.closedAt || a.research?.phase !== 'done'))
      )
        throw Error('交办已变化，请重新查看')
      const keep = (saved: typeof a) => {
        runtime.saved(saved, true)
        if (saved.directory?.error) throw Error(saved.directory.error)
        return saved
      }
      if (!target) {
        keep(await affairs.closeOwned(affairId, id, revision))
        await runtime.stopAffairRuns(affairId)
        await runtime.waitForPausedWork(affairId)
        return
      }
      const next = await service.get(target)
      if (
        !next ||
        target === id ||
        next.status !== 'active' ||
        !sameHome(p.workspaceHome, next.workspaceHome) ||
        !sameHome(a.workspaceHome, next.workspaceHome)
      )
        throw Error('请选择同项目启用的其他 Bot')
      const paused = a.paused
        ? a
        : keep(await affairs.setPaused(affairId, '正在改派', undefined, revision))
      await runtime.stopAffairRuns(affairId)
      await runtime.waitForPausedWork(affairId)
      const assigned = keep(await affairs.assign(affairId, target, paused.directory!.revision, p))
      if (!a.paused || ['正在改派', PAUSED_OWNER_DISABLED].includes(a.paused.reason))
        keep(await affairs.setPaused(affairId, null, undefined, assigned.directory!.revision))
    },
  )
  registerTrustedIpcContract(ownerProfileIpc.deskRuntime, guard, async (_e, id) => {
    const p = await service.get(id)
    if (!p) throw Error('Bot 不存在')
    return p.runtimeOverride?.desk ?? (await globalDesk())
  })
  registerTrustedIpcContract(ownerProfileIpc.sandboxStatus, guard, ownerSandboxStatus)
  registerTrustedIpcContract(ownerProfileIpc.list, guard, () => service.list())
  registerTrustedIpcContract(ownerProfileIpc.locateHomes, guard, () => service.locateHomes())
  registerTrustedIpcContract(ownerProfileIpc.deskPath, guard, (_e, id) => service.deskPath(id))
  registerTrustedIpcContract(ownerProfileIpc.create, guard, async (_e, input) =>
    input.workspaceHome.kind === 'remote'
      ? { code: 'REMOTE_BOT_NOT_YET_SUPPORTED' as const, error: '远程项目暂不支持运行本地 Bot' }
      : service.create(input),
  )
  registerTrustedIpcContract(ownerProfileIpc.update, guard, (_e, id, input) =>
    service.update(id, input),
  )
  registerTrustedIpcContract(ownerProfileIpc.setSetting, guard, (_e, id, change) =>
    service.setSetting(id, change),
  )
  registerTrustedIpcContract(ownerProfileIpc.setStatus, guard, async (_e, id, status) => {
    const p = await service.setStatus(id, status, beforeEnable)
    await runtime.refreshOwners()
    return p
  })
  registerTrustedIpcContract(ownerProfileIpc.description, guard, (_e, id) =>
    service.description(id),
  )
  registerTrustedIpcContract(ownerProfileIpc.descriptionSnapshot, guard, (_e, id) =>
    service.descriptionSnapshot(id),
  )
  registerTrustedIpcContract(
    ownerProfileIpc.saveDescription,
    guard,
    (_e, id, content, expectedHash) => service.saveDescription(id, content, expectedHash),
  )
  registerTrustedIpcContract(ownerProfileIpc.reveal, guard, async (_e, id) => {
    const error = await shell.openPath(await service.location(id))
    if (error) throw Error(error)
  })
}

export function registerOwnerMemory(guard: TrustedRendererGuard, memory: OwnerMemoryService) {
  registerTrustedIpcContract(ownerMemoryIpc.addRule, guard, (_e, id, text) =>
    memory.addRule(id, text),
  )
  registerTrustedIpcContract(ownerMemoryIpc.tidy, guard, (_e, id) => memory.tidy(id))
  registerTrustedIpcContract(ownerMemoryIpc.decideTidy, guard, (_e, id, token, entries, accept) =>
    memory.decideTidy(id, token, entries, accept),
  )
  registerTrustedIpcContract(ownerMemoryIpc.list, guard, (_e, ownerId) => memory.list(ownerId))
  registerTrustedIpcContract(ownerMemoryIpc.propose, guard, (_e, ownerId, proposal) =>
    memory.propose(ownerId, proposal),
  )
  registerTrustedIpcContract(ownerMemoryIpc.confirm, guard, (_e, ownerId, id, text) =>
    memory.confirm(ownerId, id, text ?? undefined),
  )
  registerTrustedIpcContract(ownerMemoryIpc.remove, guard, (_e, ownerId, id) =>
    memory.remove(ownerId, id),
  )
  registerTrustedIpcContract(ownerMemoryIpc.inject, guard, (_e, ownerId, query) =>
    memory.inject(ownerId, query),
  )
}
