import { ipcRenderer } from 'electron'
import {
  edaIpc,
  edaIpcEvents,
  parseOpenFileRequest,
  parseSchematicChangedEvent,
  type EdaApiContract,
} from '../shared/ipc/eda'
import { invokeIpcContract } from './ipc-contract-client'

export const edaApi: EdaApiContract = {
  openSchematic: (path) => invokeIpcContract(edaIpc.openSchematic, path),
  editSchematic: (request) => invokeIpcContract(edaIpc.editSchematic, request),
  undoSchematic: (path) => invokeIpcContract(edaIpc.undoSchematic, path),
  redoSchematic: (path) => invokeIpcContract(edaIpc.redoSchematic, path),
  saveSchematic: (path, force) => invokeIpcContract(edaIpc.saveSchematic, path, force),
  reloadSchematic: (path) => invokeIpcContract(edaIpc.reloadSchematic, path),
  reviewSchematic: (path, action) => invokeIpcContract(edaIpc.reviewSchematic, path, action),
  checkSchematicDisk: (path) => invokeIpcContract(edaIpc.checkSchematicDisk, path),
  ercSchematic: (path) => invokeIpcContract(edaIpc.ercSchematic, path),
  closeSchematic: (path, discard) => invokeIpcContract(edaIpc.closeSchematic, path, discard),
  searchSymbols: (path, query) => invokeIpcContract(edaIpc.searchSymbols, path, query),
  getLibrarySymbol: (path, libId) => invokeIpcContract(edaIpc.getLibrarySymbol, path, libId),
  createSchematic: (path) => invokeIpcContract(edaIpc.createSchematic, path),
  drcBoard: (path) => invokeIpcContract(edaIpc.drcBoard, path),
  fillBoardZones: (path) => invokeIpcContract(edaIpc.fillBoardZones, path),
  updateBoardFromSchematic: (path) => invokeIpcContract(edaIpc.updateBoardFromSchematic, path),
  onSchematicChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const parsed = parseSchematicChangedEvent(value)
      if (parsed) callback(parsed)
    }
    ipcRenderer.on(edaIpcEvents.schematicChanged, handler)
    return () => ipcRenderer.removeListener(edaIpcEvents.schematicChanged, handler)
  },
  onOpenFileRequest: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const path = parseOpenFileRequest(value)
      if (path) callback(path)
    }
    ipcRenderer.on(edaIpcEvents.openFileRequest, handler)
    return () => ipcRenderer.removeListener(edaIpcEvents.openFileRequest, handler)
  },
}
