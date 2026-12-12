import { dirname } from 'node:path'
import { edaIpcContracts } from '../../shared/ipc/eda-contract'
import type { FileAccessContext } from '../fs/file-service'
import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { registerTrustedIpcContract } from '../ipc/trusted-renderer-guard'
import type { KicadSymbolLibraries } from './kicad-symbol-library'
import type { KicadEditOp, KicadDocumentService } from './kicad-document-service'

export interface EdaIpcFiles {
  withAccess<T>(context: FileAccessContext, operation: () => T): T
  assertReadableFile(path: string): Promise<string>
}

/** Workbench schematic views talk to the document service under the renderer's file access. */
export function registerEdaIpc(
  documents: KicadDocumentService,
  guard: TrustedRendererGuard,
  libraries: KicadSymbolLibraries,
  files: EdaIpcFiles,
): void {
  const access = (event: Electron.IpcMainInvokeEvent) => ({ rendererId: event.sender.id })
  /** Library lookups are scoped to the folder of a schematic this window may read. */
  const projectDir = async (event: Electron.IpcMainInvokeEvent, path: string): Promise<string> =>
    dirname(await files.withAccess(access(event), () => files.assertReadableFile(path)))

  registerTrustedIpcContract(edaIpcContracts.openDocument, guard, (event, path) =>
    documents.open(path, access(event)),
  )
  registerTrustedIpcContract(edaIpcContracts.editDocument, guard, async (_event, request) => {
    // Library definitions for placed parts are read here, never taken from the view.
    const ops = await documents.resolveOps(request.path, request.ops as KicadEditOp[])
    return documents.edit(request.path, ops, 'user', request.revision).snapshot
  })
  registerTrustedIpcContract(edaIpcContracts.undoDocument, guard, (_event, path) =>
    documents.undo(path),
  )
  registerTrustedIpcContract(edaIpcContracts.redoDocument, guard, (_event, path) =>
    documents.redo(path),
  )
  registerTrustedIpcContract(edaIpcContracts.saveDocument, guard, (event, path, force) =>
    documents.save(path, force, access(event)),
  )
  registerTrustedIpcContract(edaIpcContracts.reloadDocument, guard, (event, path) =>
    documents.reload(path, access(event)),
  )
  registerTrustedIpcContract(edaIpcContracts.reviewDocument, guard, (_event, path, action) =>
    documents.review(path, action),
  )
  registerTrustedIpcContract(edaIpcContracts.pollDocument, guard, (event, path, revision) =>
    documents.poll(path, revision, access(event)),
  )
  registerTrustedIpcContract(edaIpcContracts.checkDocumentDisk, guard, (event, path) =>
    documents.checkDisk(path, access(event)),
  )
  registerTrustedIpcContract(edaIpcContracts.ercSchematic, guard, (_event, path) =>
    documents.erc(path),
  )
  registerTrustedIpcContract(edaIpcContracts.closeDocument, guard, (_event, path, discard) =>
    documents.close(path, discard),
  )
  registerTrustedIpcContract(edaIpcContracts.searchSymbols, guard, async (event, path, query) =>
    libraries.search(await projectDir(event, path), query),
  )
  registerTrustedIpcContract(
    edaIpcContracts.getLibrarySymbol,
    guard,
    async (event, path, libId) => {
      const { entry, text } = await libraries.getSymbol(await projectDir(event, path), libId)
      return { entry, text }
    },
  )
  registerTrustedIpcContract(edaIpcContracts.createDocument, guard, (event, path) =>
    documents.create(path, access(event)),
  )
  registerTrustedIpcContract(edaIpcContracts.fillBoardZones, guard, (_event, path) =>
    documents.fillZones(path, 'user'),
  )
  registerTrustedIpcContract(edaIpcContracts.drcBoard, guard, (_event, path) => documents.drc(path))
  registerTrustedIpcContract(edaIpcContracts.updateBoardFromSchematic, guard, (_event, path) =>
    documents.updateBoardFromSchematic(path, 'user'),
  )
}
