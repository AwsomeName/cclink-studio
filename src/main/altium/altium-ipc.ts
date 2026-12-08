import type { FileService } from '../fs/file-service'
import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { registerTrustedIpcContract } from '../ipc/trusted-renderer-guard'
import { altiumIpcContracts } from '../../shared/ipc/altium-contract'
import { AltiumPartIndexer } from './altium-part-indexer'

export function registerAltiumIpc(
  fileService: FileService,
  trustedRendererGuard: TrustedRendererGuard,
  indexer = new AltiumPartIndexer(),
): void {
  registerTrustedIpcContract(altiumIpcContracts.indexParts, trustedRendererGuard, (event, input) =>
    fileService.withAccess({ rendererId: event.sender.id }, () =>
      indexer.indexParts(fileService, input),
    ),
  )
}
