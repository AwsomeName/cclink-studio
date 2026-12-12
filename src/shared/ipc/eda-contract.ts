import { z } from 'zod'
import { bindIpcParser, ipcArgs } from './contract'
import { edaIpc } from './eda'
import { libIdSchema, schematicEditRequestSchema, schematicReviewActionSchema } from './eda-schema'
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

export const edaIpcContracts = {
  openSchematic: pathOnly(edaIpc.openSchematic),
  editSchematic: bindIpcParser(edaIpc.editSchematic, (args) => {
    if (args.length !== 1) throw new Error('IPC eda:editSchematic 需要 1 个参数')
    return ipcArgs(schematicEditRequestSchema.parse(args[0]))
  }),
  undoSchematic: pathOnly(edaIpc.undoSchematic),
  redoSchematic: pathOnly(edaIpc.redoSchematic),
  saveSchematic: pathAndFlag(edaIpc.saveSchematic),
  reloadSchematic: pathOnly(edaIpc.reloadSchematic),
  reviewSchematic: bindIpcParser(edaIpc.reviewSchematic, (args) => {
    if (args.length !== 2) throw new Error('IPC eda:reviewSchematic 需要 2 个参数')
    return ipcArgs(fsPathSchema.parse(args[0]), schematicReviewActionSchema.parse(args[1]))
  }),
  checkSchematicDisk: pathOnly(edaIpc.checkSchematicDisk),
  ercSchematic: pathOnly(edaIpc.ercSchematic),
  closeSchematic: pathAndFlag(edaIpc.closeSchematic),
  searchSymbols: bindIpcParser(edaIpc.searchSymbols, (args) => {
    if (args.length !== 2) throw new Error('IPC eda:searchSymbols 需要 2 个参数')
    return ipcArgs(fsPathSchema.parse(args[0]), z.string().max(200).parse(args[1]))
  }),
  getLibrarySymbol: bindIpcParser(edaIpc.getLibrarySymbol, (args) => {
    if (args.length !== 2) throw new Error('IPC eda:getLibrarySymbol 需要 2 个参数')
    return ipcArgs(fsPathSchema.parse(args[0]), libIdSchema.parse(args[1]))
  }),
  createSchematic: pathOnly(edaIpc.createSchematic),
  drcBoard: pathOnly(edaIpc.drcBoard),
  fillBoardZones: pathOnly(edaIpc.fillBoardZones),
  updateBoardFromSchematic: pathOnly(edaIpc.updateBoardFromSchematic),
} as const
