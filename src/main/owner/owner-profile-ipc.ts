import { shell } from 'electron'
import { ownerProfileIpc } from '../../shared/ipc/owner-profile'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { OwnerProfileService } from './owner-profiles'
import { ownerMemoryIpc } from '../../shared/ipc/owner-memory'
import type { OwnerMemoryService } from './owner-memory'

export function registerOwnerProfiles(
  guard: TrustedRendererGuard,
  service: OwnerProfileService,
  /** An Owner was enabled or disabled; the Owner runtime re-reads which ones are active. */
  statusChanged: () => void = () => {},
) {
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
  registerTrustedIpcContract(ownerProfileIpc.setStatus, guard, async (_e, id, status) => {
    const p = await service.setStatus(id, status)
    statusChanged()
    return p
  })
  registerTrustedIpcContract(ownerProfileIpc.description, guard, (_e, id) =>
    service.description(id),
  )
  registerTrustedIpcContract(ownerProfileIpc.reveal, guard, async (_e, id) => {
    const error = await shell.openPath(await service.location(id))
    if (error) throw Error(error)
  })
}

export function registerOwnerMemory(guard: TrustedRendererGuard, memory: OwnerMemoryService) {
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
