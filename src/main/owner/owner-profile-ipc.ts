import { shell } from 'electron'
import { ownerProfileIpc } from '../../shared/ipc/owner-profile'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { OwnerProfileService } from './owner-profiles'

export function registerOwnerProfiles(guard: TrustedRendererGuard, service: OwnerProfileService) {
  registerTrustedIpcContract(ownerProfileIpc.list, guard, () => service.list())
  registerTrustedIpcContract(ownerProfileIpc.create, guard, (_e, input) => service.create(input))
  registerTrustedIpcContract(ownerProfileIpc.update, guard, (_e, id, input) =>
    service.update(id, input),
  )
  registerTrustedIpcContract(ownerProfileIpc.setStatus, guard, (_e, id, status) =>
    service.setStatus(id, status),
  )
  registerTrustedIpcContract(ownerProfileIpc.description, guard, (_e, id) =>
    service.description(id),
  )
  registerTrustedIpcContract(ownerProfileIpc.reveal, guard, async (_e, id) => {
    const error = await shell.openPath(await service.location(id))
    if (error) throw Error(error)
  })
}
