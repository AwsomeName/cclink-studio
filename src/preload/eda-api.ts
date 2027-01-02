import { ipcRenderer } from 'electron'
import {
  edaIpc,
  edaIpcEvents,
  parseOpenFileRequest,
  parseDocumentChangedEvent,
  type EdaApiContract,
} from '../shared/ipc/eda'
import { invokeIpcContract } from './ipc-contract-client'

export const edaApi: EdaApiContract = {
  autorouteStart: (path, revision, opts) =>
    invokeIpcContract(edaIpc.autorouteStart, path, revision, opts),
  autorouteStatus: (path) => invokeIpcContract(edaIpc.autorouteStatus, path),
  autorouteCancel: (path) => invokeIpcContract(edaIpc.autorouteCancel, path),
  schematicPages: (path, root) =>
    invokeIpcContract(edaIpc.schematicPages, path, ...(root ? [root] : [])),
  editHierarchy: (request) => invokeIpcContract(edaIpc.editHierarchy, request),
  openDocument: (path) => invokeIpcContract(edaIpc.openDocument, path),
  editDocument: (request) => invokeIpcContract(edaIpc.editDocument, request),
  undoDocument: (path, revision) =>
    invokeIpcContract(edaIpc.undoDocument, path, ...(revision === undefined ? [] : [revision])),
  redoDocument: (path, revision) =>
    invokeIpcContract(edaIpc.redoDocument, path, ...(revision === undefined ? [] : [revision])),
  saveDocument: (path, force, revision) =>
    invokeIpcContract(edaIpc.saveDocument, path, force, revision),
  reloadDocument: (path, revision) => invokeIpcContract(edaIpc.reloadDocument, path, revision),
  reviewDocument: (path, action, revision) =>
    invokeIpcContract(edaIpc.reviewDocument, path, action, revision),
  checkDocumentDisk: (path) => invokeIpcContract(edaIpc.checkDocumentDisk, path),
  pollDocument: (path, revision) => invokeIpcContract(edaIpc.pollDocument, path, revision),
  ercSchematic: (path, sheet) =>
    invokeIpcContract(edaIpc.ercSchematic, path, ...(sheet ? [sheet] : [])),
  closeDocument: (path, discard) => invokeIpcContract(edaIpc.closeDocument, path, discard),
  searchSymbols: (path, query) => invokeIpcContract(edaIpc.searchSymbols, path, query),
  getLibrarySymbol: (path, libId) => invokeIpcContract(edaIpc.getLibrarySymbol, path, libId),
  createCircuitProject: (path) => invokeIpcContract(edaIpc.createCircuitProject, path),
  createDocument: (path) => invokeIpcContract(edaIpc.createDocument, path),
  drcBoard: (path) => invokeIpcContract(edaIpc.drcBoard, path),
  fillBoardZones: (path) => invokeIpcContract(edaIpc.fillBoardZones, path),
  upgradeBoardFormat: (path) => invokeIpcContract(edaIpc.upgradeBoardFormat, path),
  boardRulesSource: (path) => invokeIpcContract(edaIpc.boardRulesSource, path),
  updateBoardFromSchematic: (path) => invokeIpcContract(edaIpc.updateBoardFromSchematic, path),
  respondBoardView: (ticket, reply) => invokeIpcContract(edaIpc.respondBoardView, ticket, reply),
  onDocumentChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const parsed = parseDocumentChangedEvent(value)
      if (parsed) callback(parsed)
    }
    ipcRenderer.on(edaIpcEvents.documentChanged, handler)
    return () => ipcRenderer.removeListener(edaIpcEvents.documentChanged, handler)
  },
  onOpenFileRequest: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const request = parseOpenFileRequest(value)
      if (request) callback(request)
    }
    ipcRenderer.on(edaIpcEvents.openFileRequest, handler)
    return () => ipcRenderer.removeListener(edaIpcEvents.openFileRequest, handler)
  },
}
