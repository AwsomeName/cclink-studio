import { z } from 'zod'
import { bind, one } from './task-parsers'
import { historyIpc } from './history'
import { absolutePathSchema } from './input-schema'

const taskPath = absolutePathSchema.refine((path) => /\.work\.md$/i.test(path), {
  message: '不是能力任务文件',
})
export const historyIpcContracts = {
  list: bind(historyIpc.list, (args) => {
    if (args.length !== 0) throw new Error('不接受参数')
    return [] as []
  }),
  read: bind(historyIpc.read, (args) => one(args, z.strictObject({ path: taskPath }))),
  getSession: bind(historyIpc.getSession, (args) => one(args, z.strictObject({ path: taskPath }))),
  getAffair: bind(historyIpc.getAffair, (args) => one(args, z.strictObject({ path: taskPath }))),
} as const
