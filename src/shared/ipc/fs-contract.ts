import { projectRefSchema } from './remote-workspace-ref-schema'
import type { IpcInvokeDefinition } from './contract'
import { bindIpcParser, bindNoArgsIpc, ipcArgs } from './contract'
import { writingInputSchema } from '../promotion-writing'
import { promotionAssetsInputSchema } from '../promotion-assets'
import { fsIpc } from './fs'
import {
  productScanSchema,
  productCasesActionSchema,
  productCasesReadInputSchema,
  productTreeActionSchema,
  productDefineActionSchema,
  productDevelopActionSchema,
  productIterateActionSchema,
  productIterateReadInputSchema,
  productRoundPreviewInputSchema,
} from '../app-development'
import {
  fsDocumentPathPairSchema,
  fsDocumentTargetPathSchema,
  fsBrowseDirectorySchema,
  fsCopyEntrySchema,
  clipboardTextSchema,
  clipboardTargetSchema,
  fsBeginFileRelocationSchema,
  fsCommitFileRelocationSchema,
  fsFileRelocationOperationIdSchema,
  fsMarkdownSaveAsSchema,
  fsMarkdownTrashSchema,
  fsPathPairSchema,
  fsPathSchema,
  fsRenderOptionsSchema,
  fsSaveDocumentAssetSchema,
  fsSaveTextDocumentSchema,
  fsSearchWorkspaceSchema,
  fsScopedPathSchema,
  fsTextContentSchema,
  fsTextByteLimitSchema,
  fsWatchIdSchema,
} from './fs-schema'

function requireArgs(args: unknown[], count: number, channel: string): void {
  if (args.length !== count) throw new Error(`IPC ${channel} 需要 ${count} 个参数`)
}

function bindPath<Result>(definition: IpcInvokeDefinition<[string], Result>) {
  return bindIpcParser(definition, (args) => {
    requireArgs(args, 1, definition.channel)
    return ipcArgs(fsPathSchema.parse(args[0]))
  })
}

function bindPathPair<Result>(definition: IpcInvokeDefinition<[string, string], Result>) {
  return bindIpcParser(definition, (args) => {
    requireArgs(args, 2, definition.channel)
    const parsed = fsPathPairSchema.parse({ sourcePath: args[0], targetPath: args[1] })
    return ipcArgs(parsed.sourcePath, parsed.targetPath)
  })
}

function localProductInput(value: unknown) {
  if (
    value &&
    typeof value === 'object' &&
    ('workspaceRef' in value || 'projectRef' in value || 'ref' in value)
  )
    throw Error('远程项目目前仅支持查看')
  return value
}

export const fsIpcContracts = {
  promotionWriting: bindIpcParser(fsIpc.promotionWriting, (args) => {
    requireArgs(args, 1, fsIpc.promotionWriting.channel)
    return ipcArgs(writingInputSchema.parse(args[0]))
  }),
  promotionAssets: bindIpcParser(fsIpc.promotionAssets, (args) => {
    requireArgs(args, 1, fsIpc.promotionAssets.channel)
    return ipcArgs(promotionAssetsInputSchema.parse(args[0]))
  }),
  getHomePath: bindNoArgsIpc(fsIpc.getHomePath),
  scanProduct: bindIpcParser(fsIpc.scanProduct, (args) => {
    if (args.length !== 3) requireArgs(args, 2, fsIpc.scanProduct.channel)
    return ipcArgs(
      projectRefSchema.parse(args[0]),
      fsWatchIdSchema.parse(args[1]),
      productScanSchema.shape.scanSequence.optional().parse(args[2]),
    )
  }),
  acceptProductScan: bindIpcParser(fsIpc.acceptProductScan, (args) => {
    requireArgs(args, 1, fsIpc.acceptProductScan.channel)
    return ipcArgs(productScanSchema.shape.scanSequence.parse(args[0]))
  }),
  cancelProductScan: bindIpcParser(fsIpc.cancelProductScan, (args) => {
    requireArgs(args, 1, fsIpc.cancelProductScan.channel)
    return ipcArgs(fsWatchIdSchema.parse(args[0]))
  }),
  productTreeAction: bindIpcParser(fsIpc.productTreeAction, (args) => {
    requireArgs(args, 1, fsIpc.productTreeAction.channel)
    return ipcArgs(productTreeActionSchema.parse(localProductInput(args[0])))
  }),
  productDefineAction: bindIpcParser(fsIpc.productDefineAction, (args) => {
    requireArgs(args, 1, fsIpc.productDefineAction.channel)
    return ipcArgs(productDefineActionSchema.parse(localProductInput(args[0])))
  }),
  productDevelopAction: bindIpcParser(fsIpc.productDevelopAction, (args) => {
    requireArgs(args, 1, fsIpc.productDevelopAction.channel)
    return ipcArgs(productDevelopActionSchema.parse(localProductInput(args[0])))
  }),
  readProductCases: bindIpcParser(fsIpc.readProductCases, (args) => {
    requireArgs(args, 1, fsIpc.readProductCases.channel)
    return ipcArgs(productCasesReadInputSchema.parse(args[0]))
  }),
  productCasesAction: bindIpcParser(fsIpc.productCasesAction, (args) => {
    requireArgs(args, 1, fsIpc.productCasesAction.channel)
    return ipcArgs(productCasesActionSchema.parse(localProductInput(args[0])))
  }),
  previewProductRound: bindIpcParser(fsIpc.previewProductRound, (args) => {
    requireArgs(args, 1, fsIpc.previewProductRound.channel)
    return ipcArgs(productRoundPreviewInputSchema.parse(args[0]))
  }),
  readProductIterate: bindIpcParser(fsIpc.readProductIterate, (args) => {
    requireArgs(args, 1, fsIpc.readProductIterate.channel)
    return ipcArgs(productIterateReadInputSchema.parse(args[0]))
  }),
  productIterateAction: bindIpcParser(fsIpc.productIterateAction, (args) => {
    requireArgs(args, 1, fsIpc.productIterateAction.channel)
    return ipcArgs(productIterateActionSchema.parse(localProductInput(args[0])))
  }),
  readDir: bindIpcParser(fsIpc.readDir, (args) => {
    if (args.length !== 1 && (args.length !== 2 || typeof args[1] !== 'boolean'))
      throw Error('目录读取参数错误')
    return ipcArgs(fsPathSchema.parse(args[0]), args[1] as boolean | undefined)
  }),
  browseDirectory: bindIpcParser(fsIpc.browseDirectory, (args) => {
    requireArgs(args, 1, fsIpc.browseDirectory.channel)
    return ipcArgs(fsBrowseDirectorySchema.parse(args[0]))
  }),
  externalOpenStartup: bindNoArgsIpc(fsIpc.externalOpenStartup),
  workbenchReadyForExternalOpen: bindNoArgsIpc(fsIpc.workbenchReadyForExternalOpen),
  resolveLocalFile: bindIpcParser(fsIpc.resolveLocalFile, (args) => {
    if (args.length === 1) return ipcArgs(fsPathSchema.parse(args[0]))
    requireArgs(args, 2, fsIpc.resolveLocalFile.channel)
    if (args[1] === 'attachment') return ipcArgs(fsPathSchema.parse(args[0]), 'attachment' as const)
    if (args[1] === 'availability')
      return ipcArgs(fsPathSchema.parse(args[0]), 'availability' as const)
    if (args[1] !== 'identity') throw Error('本机文件检查模式无效')
    return ipcArgs(fsPathSchema.parse(args[0]), 'identity' as const)
  }),
  releaseExternalWrite: bindPath(fsIpc.releaseExternalWrite),
  revealLocalPath: bindPath(fsIpc.revealLocalPath),
  openFilePrivacySettings: bindNoArgsIpc(fsIpc.openFilePrivacySettings),
  authorizeLinkedDirectory: bindPath(fsIpc.authorizeLinkedDirectory),
  searchWorkspace: bindIpcParser(fsIpc.searchWorkspace, (args) => {
    requireArgs(args, 1, fsIpc.searchWorkspace.channel)
    return ipcArgs(fsSearchWorkspaceSchema.parse(args[0]))
  }),
  beginFileRelocation: bindIpcParser(fsIpc.beginFileRelocation, (args) => {
    requireArgs(args, 1, fsIpc.beginFileRelocation.channel)
    return ipcArgs(fsBeginFileRelocationSchema.parse(args[0]))
  }),
  markFileRelocationCommitted: bindIpcParser(fsIpc.markFileRelocationCommitted, (args) => {
    requireArgs(args, 1, fsIpc.markFileRelocationCommitted.channel)
    return ipcArgs(fsCommitFileRelocationSchema.parse(args[0]))
  }),
  completeFileRelocation: bindIpcParser(fsIpc.completeFileRelocation, (args) => {
    requireArgs(args, 1, fsIpc.completeFileRelocation.channel)
    return ipcArgs(fsFileRelocationOperationIdSchema.parse(args[0]))
  }),
  listPendingFileRelocations: bindPath(fsIpc.listPendingFileRelocations),
  readFile: bindPath(fsIpc.readFile),
  readTextDocument: bindIpcParser(fsIpc.readTextDocument, (args) => {
    if (args.length !== 1 && args.length !== 2)
      throw new Error('IPC fs:readTextDocument 需要文件路径和可选读取上限')
    return ipcArgs(fsPathSchema.parse(args[0]), fsTextByteLimitSchema.optional().parse(args[1]))
  }),
  renderFile: bindIpcParser(fsIpc.renderFile, (args) => {
    if (args.length !== 1 && args.length !== 2) {
      throw new Error('IPC fs:renderFile 需要文件路径和可选预览参数')
    }
    return ipcArgs(fsPathSchema.parse(args[0]), fsRenderOptionsSchema.optional().parse(args[1]))
  }),
  inspectKicadAssembly: bindPath(fsIpc.inspectKicadAssembly),
  exportKicadManufacturing: bindIpcParser(fsIpc.exportKicadManufacturing, (args) => {
    if (
      args.length !== 1 &&
      (args.length !== 2 || typeof args[1] !== 'string' || !/^[0-9a-f]{64}$/.test(args[1]))
    )
      throw Error('生产文件检查版本无效')
    return ipcArgs(fsPathSchema.parse(args[0]), args[1] as string | undefined)
  }),
  writeFile: bindIpcParser(fsIpc.writeFile, (args) => {
    requireArgs(args, 2, fsIpc.writeFile.channel)
    return ipcArgs(fsPathSchema.parse(args[0]), fsTextContentSchema.parse(args[1]))
  }),
  createFile: bindPath(fsIpc.createFile),
  saveTextDocument: bindIpcParser(fsIpc.saveTextDocument, (args) => {
    requireArgs(args, 1, fsIpc.saveTextDocument.channel)
    return ipcArgs(fsSaveTextDocumentSchema.parse(args[0]))
  }),
  importDocumentAsset: bindIpcParser(fsIpc.importDocumentAsset, (args) => {
    requireArgs(args, 2, fsIpc.importDocumentAsset.channel)
    const parsed = fsDocumentPathPairSchema.parse({
      documentPath: args[0],
      sourcePath: args[1],
    })
    return ipcArgs(parsed.documentPath, parsed.sourcePath)
  }),
  saveDocumentAsset: bindIpcParser(fsIpc.saveDocumentAsset, (args) => {
    requireArgs(args, 1, fsIpc.saveDocumentAsset.channel)
    return ipcArgs(fsSaveDocumentAssetSchema.parse(args[0]))
  }),
  inspectMarkdownDocument: bindPath(fsIpc.inspectMarkdownDocument),
  saveMarkdownDocumentAs: bindIpcParser(fsIpc.saveMarkdownDocumentAs, (args) => {
    requireArgs(args, 1, fsIpc.saveMarkdownDocumentAs.channel)
    return ipcArgs(fsMarkdownSaveAsSchema.parse(args[0]))
  }),
  relocateMarkdownDocument: bindIpcParser(fsIpc.relocateMarkdownDocument, (args) => {
    requireArgs(args, 1, fsIpc.relocateMarkdownDocument.channel)
    return ipcArgs(fsPathPairSchema.parse(args[0]))
  }),
  exportMarkdownDocumentZip: bindIpcParser(fsIpc.exportMarkdownDocumentZip, (args) => {
    requireArgs(args, 1, fsIpc.exportMarkdownDocumentZip.channel)
    return ipcArgs(fsDocumentTargetPathSchema.parse(args[0]))
  }),
  trashMarkdownDocument: bindIpcParser(fsIpc.trashMarkdownDocument, (args) => {
    requireArgs(args, 1, fsIpc.trashMarkdownDocument.channel)
    return ipcArgs(fsMarkdownTrashSchema.parse(args[0]))
  }),
  trashPath: bindIpcParser(fsIpc.trashPath, (args) => {
    requireArgs(args, 1, fsIpc.trashPath.channel)
    return ipcArgs(fsScopedPathSchema.parse(args[0]))
  }),
  revealPath: bindIpcParser(fsIpc.revealPath, (args) => {
    requireArgs(args, 1, fsIpc.revealPath.channel)
    return ipcArgs(fsScopedPathSchema.parse(args[0]))
  }),
  stat: bindPath(fsIpc.stat),
  isDirectory: bindPath(fsIpc.isDirectory),
  mkdir: bindPath(fsIpc.mkdir),
  rename: bindPathPair(fsIpc.rename),
  move: bindPathPair(fsIpc.move),
  copyFileToClipboard: bindPathPair(fsIpc.copyFileToClipboard),
  writeClipboardText: bindIpcParser(fsIpc.writeClipboardText, (args) => {
    requireArgs(args, 1, fsIpc.writeClipboardText.channel)
    return ipcArgs(clipboardTextSchema.parse(args[0]))
  }),
  pasteFiles: bindIpcParser(fsIpc.pasteFiles, (args) => {
    requireArgs(args, 1, fsIpc.pasteFiles.channel)
    return ipcArgs(clipboardTargetSchema.parse(args[0]))
  }),
  copyEntry: bindIpcParser(fsIpc.copyEntry, (args) => {
    requireArgs(args, 1, fsIpc.copyEntry.channel)
    return ipcArgs(fsCopyEntrySchema.parse(args[0]))
  }),
  delete: bindPath(fsIpc.delete),
  extractZip: bindPath(fsIpc.extractZip),
  openPath: bindPath(fsIpc.openPath),
  watchDirStart: bindIpcParser(fsIpc.watchDirStart, (args) => {
    requireArgs(args, 1, fsIpc.watchDirStart.channel)
    return ipcArgs(fsPathSchema.or(projectRefSchema).parse(args[0]))
  }),
  watchDirStop: bindIpcParser(fsIpc.watchDirStop, (args) => {
    requireArgs(args, 1, fsIpc.watchDirStop.channel)
    return ipcArgs(fsWatchIdSchema.parse(args[0]))
  }),
} as const
