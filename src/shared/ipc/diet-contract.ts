import { z } from 'zod'
import { bindIpcParser, ipcArgs, type IpcInvokeDefinition } from './contract'
import { dietIpc } from './diet'
import { dietRecommendInputSchema, dietWorkspaceInputSchema } from '../diet/diet-types'

function bind<Args extends unknown[], Result>(
  definition: IpcInvokeDefinition<Args, Result>,
  parseArgs: (args: unknown[]) => Args,
) {
  return bindIpcParser(
    definition,
    parseArgs,
    async () => ({ success: false, error: '饮食参数无效' }) as Result,
  )
}

function one<T>(args: unknown[], schema: z.ZodType<T>): [T] {
  if (args.length !== 1) throw new Error('饮食 IPC 需要且仅需要一个参数')
  return ipcArgs(schema.parse(args[0]))
}

export const dietIpcContracts = {
  getToday: bind(dietIpc.getToday, (args) => one(args, dietWorkspaceInputSchema)),
  recommend: bind(dietIpc.recommend, (args) => one(args, dietRecommendInputSchema)),
} as const
