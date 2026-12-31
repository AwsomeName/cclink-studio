import { z } from 'zod'
import { bindIpcParser, ipcArgs, type IpcInvokeDefinition } from './contract'
export function bind<Args extends unknown[], Result>(
  definition: IpcInvokeDefinition<Args, Result>,
  parseArgs: (args: unknown[]) => Args,
) {
  return bindIpcParser(
    definition,
    parseArgs,
    async () => ({ success: false, error: '能力任务参数无效' }) as Result,
  )
}

export function one<T>(args: unknown[], schema: z.ZodType<T>): [T] {
  if (args.length !== 1) throw new Error('能力任务 IPC 需要且仅需要一个参数')
  return ipcArgs(schema.parse(args[0]))
}
