import { edaIpcContracts } from '../../shared/ipc/eda-contract'
import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { registerTrustedIpcContract } from '../ipc/trusted-renderer-guard'
import type { SchematicDocumentService } from './schematic-document-service'

/** Workbench schematic views talk to the document service under the renderer's file access. */
export function registerEdaIpc(
  documents: SchematicDocumentService,
  guard: TrustedRendererGuard,
): void {
  const access = (event: Electron.IpcMainInvokeEvent) => ({ rendererId: event.sender.id })
  registerTrustedIpcContract(edaIpcContracts.openSchematic, guard, (event, path) =>
    documents.open(path, access(event)),
  )
  registerTrustedIpcContract(
    edaIpcContracts.editSchematic,
    guard,
    (_event, request) =>
      documents.edit(request.path, request.ops, 'user', request.revision).snapshot,
  )
  registerTrustedIpcContract(edaIpcContracts.undoSchematic, guard, (_event, path) =>
    documents.undo(path),
  )
  registerTrustedIpcContract(edaIpcContracts.redoSchematic, guard, (_event, path) =>
    documents.redo(path),
  )
  registerTrustedIpcContract(edaIpcContracts.saveSchematic, guard, (event, path, force) =>
    documents.save(path, force, access(event)),
  )
  registerTrustedIpcContract(edaIpcContracts.reloadSchematic, guard, (event, path) =>
    documents.reload(path, access(event)),
  )
  registerTrustedIpcContract(edaIpcContracts.reviewSchematic, guard, (_event, path, action) =>
    documents.review(path, action),
  )
  registerTrustedIpcContract(edaIpcContracts.checkSchematicDisk, guard, (event, path) =>
    documents.checkDisk(path, access(event)),
  )
  registerTrustedIpcContract(edaIpcContracts.ercSchematic, guard, (_event, path) =>
    documents.erc(path),
  )
  registerTrustedIpcContract(edaIpcContracts.closeSchematic, guard, (_event, path, discard) =>
    documents.close(path, discard),
  )
}
