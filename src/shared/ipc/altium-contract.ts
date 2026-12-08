import { bindIpcParser, ipcArgs } from './contract'
import { altiumIpc } from './altium'
import { altiumIndexPartsRequestSchema } from './altium-schema'

export const altiumIpcContracts = {
  indexParts: bindIpcParser(altiumIpc.indexParts, (args) => {
    if (args.length !== 1) {
      throw new Error('IPC altium:indexParts 需要 1 个参数')
    }
    return ipcArgs(altiumIndexPartsRequestSchema.parse(args[0]))
  }),
} as const
