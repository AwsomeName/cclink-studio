import { dirname } from 'node:path'
import { edaIpcContracts } from '../../shared/ipc/eda-contract'
import type { FileAccessContext } from '../fs/file-service'
import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { registerTrustedIpcContract } from '../ipc/trusted-renderer-guard'
import type { KicadSymbolLibraries } from './kicad-symbol-library'
import type { KicadEditOp, KicadDocumentService } from './kicad-document-service'
import type { KicadDocumentSnapshot } from '../../shared/ipc/eda'
import { compactSnapshot, type SentDocumentState } from '../../shared/eda/kicad-snapshot-patch'

/**
 * States kept per document: the one a view holds and the newest. Each is a whole text, so
 * more would keep several copies of a large board alive.
 */
const SENT_STATES = 2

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
  // The last few states sent for each document, so an answer to a view that names the revision
  // it holds can be a patch (a large board is tens of megabytes; an edit changes a few bytes).
  const sent = new Map<string, SentDocumentState[]>()
  const record = <T extends KicadDocumentSnapshot>(snapshot: T): T => {
    const states = sent.get(snapshot.path) ?? []
    if (states.at(-1)?.revision !== snapshot.revision) {
      states.push({ revision: snapshot.revision, text: snapshot.text, review: snapshot.review })
      if (states.length > SENT_STATES) states.shift()
    }
    sent.set(snapshot.path, states)
    return snapshot
  }
  const send = (snapshot: KicadDocumentSnapshot, known?: number): KicadDocumentSnapshot => {
    record(snapshot)
    if (known === undefined) return snapshot
    return compactSnapshot(
      snapshot,
      sent.get(snapshot.path)?.find((state) => state.revision === known),
      documents.changeSince(snapshot.path, known),
    )
  }
  const withSnapshot = <T extends { snapshot: KicadDocumentSnapshot }>(result: T): T => {
    record(result.snapshot)
    return result
  }
  /** Library lookups are scoped to the folder of a schematic this window may read. */
  const projectDir = async (event: Electron.IpcMainInvokeEvent, path: string): Promise<string> =>
    dirname(await files.withAccess(access(event), () => files.assertReadableFile(path)))

  registerTrustedIpcContract(edaIpcContracts.openDocument, guard, (event, path) =>
    documents.open(path, access(event)).then(record),
  )
  registerTrustedIpcContract(edaIpcContracts.editDocument, guard, async (_event, request) => {
    // Library definitions for placed parts are read here, never taken from the view.
    const ops = await documents.resolveOps(request.path, request.ops as KicadEditOp[])
    const outcome = documents.edit(request.path, ops, 'user', request.revision)
    return send(outcome.snapshot, request.patch ? request.revision : undefined)
  })
  registerTrustedIpcContract(
    edaIpcContracts.undoDocument,
    guard,
    (_event, path, revision?: number) => send(documents.undo(path), revision),
  )
  registerTrustedIpcContract(
    edaIpcContracts.redoDocument,
    guard,
    (_event, path, revision?: number) => send(documents.redo(path), revision),
  )
  registerTrustedIpcContract(edaIpcContracts.saveDocument, guard, (event, path, force) =>
    documents.save(path, force, access(event)).then(withSnapshot),
  )
  registerTrustedIpcContract(edaIpcContracts.reloadDocument, guard, (event, path) =>
    documents.reload(path, access(event)).then(record),
  )
  registerTrustedIpcContract(edaIpcContracts.reviewDocument, guard, (_event, path, action) =>
    record(documents.review(path, action)),
  )
  registerTrustedIpcContract(edaIpcContracts.pollDocument, guard, async (event, path, revision) => {
    const next = await documents.poll(path, revision, access(event))
    return next && send(next, revision)
  })
  registerTrustedIpcContract(edaIpcContracts.checkDocumentDisk, guard, (event, path) =>
    documents.checkDisk(path, access(event)).then(record),
  )
  registerTrustedIpcContract(edaIpcContracts.ercSchematic, guard, (_event, path) =>
    documents.erc(path),
  )
  registerTrustedIpcContract(edaIpcContracts.closeDocument, guard, (_event, path, discard) => {
    documents.close(path, discard)
    // Forget the sent states once no view or Agent keeps the document open.
    for (const key of sent.keys()) if (!documents.isOpen(key)) sent.delete(key)
  })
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
    documents.create(path, access(event)).then(record),
  )
  registerTrustedIpcContract(edaIpcContracts.fillBoardZones, guard, (_event, path) =>
    documents.fillZones(path, 'user').then(withSnapshot),
  )
  registerTrustedIpcContract(edaIpcContracts.upgradeBoardFormat, guard, (_event, path) =>
    documents.upgradeFormat(path).then(record),
  )
  registerTrustedIpcContract(edaIpcContracts.boardRulesSource, guard, (event, path) =>
    documents.rulesSource(path, access(event)),
  )
  registerTrustedIpcContract(edaIpcContracts.drcBoard, guard, (_event, path) => documents.drc(path))
  registerTrustedIpcContract(edaIpcContracts.updateBoardFromSchematic, guard, (_event, path) =>
    documents.updateBoardFromSchematic(path, 'user').then(withSnapshot),
  )
}
