import { webUtils, ipcRenderer, type IpcRendererEvent } from 'electron'
import { fsIpc, fsIpcEvents, parseFsWatchDirEvent, type FsApiContract } from '../shared/ipc/fs'
import { invokeIpcContract } from './ipc-contract-client'

export const fsApi: FsApiContract = {
  promotionWriting: (input) => invokeIpcContract(fsIpc.promotionWriting, input),
  promotionAssets: (input) => invokeIpcContract(fsIpc.promotionAssets, input),
  pathForFile: (file) => webUtils.getPathForFile(file),
  copyFileToClipboard: (workspacePath, path) =>
    invokeIpcContract(fsIpc.copyFileToClipboard, workspacePath, path),
  writeClipboardText: (text) => invokeIpcContract(fsIpc.writeClipboardText, text),
  pasteFiles: (input) => invokeIpcContract(fsIpc.pasteFiles, input),
  getHomePath: () => invokeIpcContract(fsIpc.getHomePath),
  scanProduct: (root, scanId, displayedSequence) =>
    invokeIpcContract(fsIpc.scanProduct, root, scanId, displayedSequence),
  acceptProductScan: (sequence) => invokeIpcContract(fsIpc.acceptProductScan, sequence),
  cancelProductScan: (scanId) => invokeIpcContract(fsIpc.cancelProductScan, scanId),
  productTreeAction: (input) => invokeIpcContract(fsIpc.productTreeAction, input),
  productDefineAction: (input) => invokeIpcContract(fsIpc.productDefineAction, input),
  productDevelopAction: (input) => invokeIpcContract(fsIpc.productDevelopAction, input),
  readProductCases: (input) => invokeIpcContract(fsIpc.readProductCases, input),
  productCasesAction: (input) => invokeIpcContract(fsIpc.productCasesAction, input),
  previewProductRound: (input) => invokeIpcContract(fsIpc.previewProductRound, input),
  readProductIterate: (input) => invokeIpcContract(fsIpc.readProductIterate, input),
  productIterateAction: (input) => invokeIpcContract(fsIpc.productIterateAction, input),
  readDir: (...args) => invokeIpcContract(fsIpc.readDir, ...args),
  browseDirectory: (input) => invokeIpcContract(fsIpc.browseDirectory, input),
  externalOpenStartup: () => invokeIpcContract(fsIpc.externalOpenStartup),
  workbenchReadyForExternalOpen: () => invokeIpcContract(fsIpc.workbenchReadyForExternalOpen),
  onExternalOpenPending: (callback) => {
    const listener = () => callback()
    ipcRenderer.on(fsIpcEvents.externalOpenPending, listener)
    return () => {
      ipcRenderer.removeListener(fsIpcEvents.externalOpenPending, listener)
    }
  },
  resolveLocalFile: (path, mode) =>
    mode
      ? invokeIpcContract(fsIpc.resolveLocalFile, path, mode)
      : invokeIpcContract(fsIpc.resolveLocalFile, path),
  releaseExternalWrite: (path) => invokeIpcContract(fsIpc.releaseExternalWrite, path),
  revealLocalPath: (path) => invokeIpcContract(fsIpc.revealLocalPath, path),
  openFilePrivacySettings: () => invokeIpcContract(fsIpc.openFilePrivacySettings),
  authorizeLinkedDirectory: (dirPath) => invokeIpcContract(fsIpc.authorizeLinkedDirectory, dirPath),
  searchWorkspace: (input) => invokeIpcContract(fsIpc.searchWorkspace, input),
  beginFileRelocation: (input) => invokeIpcContract(fsIpc.beginFileRelocation, input),
  markFileRelocationCommitted: (input) =>
    invokeIpcContract(fsIpc.markFileRelocationCommitted, input),
  completeFileRelocation: (operationId) =>
    invokeIpcContract(fsIpc.completeFileRelocation, operationId),
  listPendingFileRelocations: (workspacePath) =>
    invokeIpcContract(fsIpc.listPendingFileRelocations, workspacePath),
  readFile: (filePath) => invokeIpcContract(fsIpc.readFile, filePath),
  readTextDocument: (...args) => invokeIpcContract(fsIpc.readTextDocument, ...args),
  renderFile: (filePath, options) => invokeIpcContract(fsIpc.renderFile, filePath, options),
  inspectKicadAssembly: (path) => invokeIpcContract(fsIpc.inspectKicadAssembly, path),
  exportKicadManufacturing: (...args) => invokeIpcContract(fsIpc.exportKicadManufacturing, ...args),
  writeFile: (filePath, content) => invokeIpcContract(fsIpc.writeFile, filePath, content),
  createFile: (filePath) => invokeIpcContract(fsIpc.createFile, filePath),
  saveTextDocument: (input) => invokeIpcContract(fsIpc.saveTextDocument, input),
  importDocumentAsset: (documentPath, sourcePath) =>
    invokeIpcContract(fsIpc.importDocumentAsset, documentPath, sourcePath),
  saveDocumentAsset: (input) => invokeIpcContract(fsIpc.saveDocumentAsset, input),
  inspectMarkdownDocument: (documentPath) =>
    invokeIpcContract(fsIpc.inspectMarkdownDocument, documentPath),
  saveMarkdownDocumentAs: (input) => invokeIpcContract(fsIpc.saveMarkdownDocumentAs, input),
  relocateMarkdownDocument: (input) => invokeIpcContract(fsIpc.relocateMarkdownDocument, input),
  exportMarkdownDocumentZip: (input) => invokeIpcContract(fsIpc.exportMarkdownDocumentZip, input),
  trashMarkdownDocument: (input) => invokeIpcContract(fsIpc.trashMarkdownDocument, input),
  trashPath: (input) => invokeIpcContract(fsIpc.trashPath, input),
  revealPath: (input) => invokeIpcContract(fsIpc.revealPath, input),
  stat: (filePath) => invokeIpcContract(fsIpc.stat, filePath),
  isDirectory: (filePath) => invokeIpcContract(fsIpc.isDirectory, filePath),
  mkdir: (dirPath) => invokeIpcContract(fsIpc.mkdir, dirPath),
  rename: (oldPath, newPath) => invokeIpcContract(fsIpc.rename, oldPath, newPath),
  move: (oldPath, newPath) => invokeIpcContract(fsIpc.move, oldPath, newPath),
  copyEntry: (input) => invokeIpcContract(fsIpc.copyEntry, input),
  delete: (filePath) => invokeIpcContract(fsIpc.delete, filePath),
  extractZip: (filePath) => invokeIpcContract(fsIpc.extractZip, filePath),
  openPath: (path) => invokeIpcContract(fsIpc.openPath, path),
  watchDir: async (dirPath, onChange) => {
    const watchId = await invokeIpcContract(fsIpc.watchDirStart, dirPath)
    const listener = (_event: IpcRendererEvent, value: unknown): void => {
      const payload = parseFsWatchDirEvent(value)
      if (payload?.watchId === watchId) onChange(payload)
    }
    ipcRenderer.on(fsIpcEvents.watchDirChanged, listener)
    return () => {
      ipcRenderer.removeListener(fsIpcEvents.watchDirChanged, listener)
      void invokeIpcContract(fsIpc.watchDirStop, watchId)
    }
  },
}
