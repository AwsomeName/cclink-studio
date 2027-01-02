import { z } from 'zod'
import { bindIpcParser, ipcArgs } from './contract'
import { edaIpc } from './eda'
import {
  autorouteOptions,
  sheetContext,
  hierarchyEditSchema,
  libIdSchema,
  kicadEditRequestSchema,
  kicadReviewActionSchema,
} from './eda-schema'
import { fsPathSchema } from './fs-schema'

const pathOnly = <Result>(definition: { channel: string; args?: [string]; result?: Result }) =>
  bindIpcParser(definition, (args) => {
    if (args.length !== 1) throw new Error(`IPC ${definition.channel} 需要 1 个参数`)
    return ipcArgs(fsPathSchema.parse(args[0]))
  })

const pathAndFlag = <Result>(definition: {
  channel: string
  args?: [string, boolean]
  result?: Result
}) =>
  bindIpcParser(definition, (args) => {
    if (args.length !== 2) throw new Error(`IPC ${definition.channel} 需要 2 个参数`)
    return ipcArgs(fsPathSchema.parse(args[0]), z.boolean().parse(args[1]))
  })

const pathAndKnownRevision = <Result>(definition: {
  channel: string
  args?: [string, number?]
  result?: Result
}) =>
  bindIpcParser(definition, (args) => {
    if (args.length < 1 || args.length > 2)
      throw new Error(`IPC ${definition.channel} 需要 1 到 2 个参数`)
    return ipcArgs(fsPathSchema.parse(args[0]), z.number().int().min(0).optional().parse(args[1]))
  })

export const edaIpcContracts = {
  respondBoardView: bindIpcParser(edaIpc.respondBoardView, (args) => {
    const [ticket, reply] = z
      .tuple([z.string().uuid(), z.enum(['start', 'cancel', 'painted', 'background'])])
      .parse(args)
    return ipcArgs(ticket, reply)
  }),
  autorouteStart: bindIpcParser(edaIpc.autorouteStart, (args) => {
    const [path, rev, opts] = z
      .tuple([fsPathSchema, z.number().int().nonnegative(), autorouteOptions])
      .parse(args)
    return ipcArgs(path, rev, opts)
  }),
  autorouteStatus: pathOnly(edaIpc.autorouteStatus),
  autorouteCancel: pathOnly(edaIpc.autorouteCancel),
  schematicPages: bindIpcParser(edaIpc.schematicPages, (args) => {
    if (!args.length || args.length > 2) throw new Error('schematicPages 需要路径和可选根图')
    return ipcArgs(fsPathSchema.parse(args[0]), fsPathSchema.optional().parse(args[1]))
  }),
  editHierarchy: bindIpcParser(edaIpc.editHierarchy, (args) => {
    if (args.length !== 1) throw new Error('editHierarchy 需要 1 个参数')
    return ipcArgs(hierarchyEditSchema.parse(args[0]))
  }),
  openDocument: pathOnly(edaIpc.openDocument),
  editDocument: bindIpcParser(edaIpc.editDocument, (args) => {
    if (args.length !== 1) throw new Error('IPC eda:editDocument 需要 1 个参数')
    return ipcArgs(kicadEditRequestSchema.parse(args[0]))
  }),
  undoDocument: pathAndKnownRevision(edaIpc.undoDocument),
  redoDocument: pathAndKnownRevision(edaIpc.redoDocument),
  saveDocument: bindIpcParser(edaIpc.saveDocument, (args) => {
    if (args.length < 2 || args.length > 3) throw Error('保存需要路径、覆盖标记和可选版本')
    return ipcArgs(
      fsPathSchema.parse(args[0]),
      z.boolean().parse(args[1]),
      z.number().int().positive().optional().parse(args[2]),
    )
  }),
  reloadDocument: pathAndKnownRevision(edaIpc.reloadDocument),
  reviewDocument: bindIpcParser(edaIpc.reviewDocument, (args) => {
    if (args.length < 2 || args.length > 3) throw new Error('审阅需要路径、动作和可选版本')
    return ipcArgs(
      fsPathSchema.parse(args[0]),
      kicadReviewActionSchema.parse(args[1]),
      z.number().int().positive().optional().parse(args[2]),
    )
  }),
  checkDocumentDisk: pathOnly(edaIpc.checkDocumentDisk),
  pollDocument: bindIpcParser(edaIpc.pollDocument, (args) => {
    if (args.length !== 2) throw new Error('IPC eda:pollDocument 需要 2 个参数')
    return ipcArgs(fsPathSchema.parse(args[0]), z.number().int().min(0).parse(args[1]))
  }),
  ercSchematic: bindIpcParser(edaIpc.ercSchematic, (args) => {
    if (args.length < 1 || args.length > 2) throw new Error('ERC 需要原理图路径和可选实例')
    return ipcArgs(fsPathSchema.parse(args[0]), sheetContext.optional().parse(args[1]))
  }),
  closeDocument: pathAndFlag(edaIpc.closeDocument),
  searchSymbols: bindIpcParser(edaIpc.searchSymbols, (args) => {
    if (args.length !== 2) throw new Error('IPC eda:searchSymbols 需要 2 个参数')
    return ipcArgs(fsPathSchema.nullable().parse(args[0]), z.string().max(200).parse(args[1]))
  }),
  getLibrarySymbol: bindIpcParser(edaIpc.getLibrarySymbol, (args) => {
    if (args.length !== 2) throw new Error('IPC eda:getLibrarySymbol 需要 2 个参数')
    return ipcArgs(fsPathSchema.nullable().parse(args[0]), libIdSchema.parse(args[1]))
  }),
  createCircuitProject: pathOnly(edaIpc.createCircuitProject),
  createDocument: pathOnly(edaIpc.createDocument),
  drcBoard: pathOnly(edaIpc.drcBoard),
  fillBoardZones: pathOnly(edaIpc.fillBoardZones),
  upgradeBoardFormat: pathOnly(edaIpc.upgradeBoardFormat),
  boardRulesSource: pathOnly(edaIpc.boardRulesSource),
  updateBoardFromSchematic: pathOnly(edaIpc.updateBoardFromSchematic),
} as const
