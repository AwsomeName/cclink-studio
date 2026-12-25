import { z } from 'zod'
import { bindIpcParser, ipcArgs } from './contract'
import { absolutePathSchema } from './input-schema'
import { publicationMetricsIpc, type ReadPublicationMetricsResult } from './publication-metrics'

export const readPublicationMetricsInputSchema = z
  .object({
    workspaceRef: z.object({ kind: z.literal('local'), path: absolutePathSchema }).strict(),
    affairId: z.uuid(),
  })
  .strict()

const invalidInput = async (): Promise<ReadPublicationMetricsResult> => ({
  success: false,
  error: { code: 'INVALID_INPUT', message: '读取参数无效' },
})

export const publicationMetricsIpcContracts = {
  readFromPage: bindIpcParser(
    publicationMetricsIpc.readFromPage,
    (args) => {
      if (args.length !== 1) throw new Error('读取作品数据需要 1 个参数')
      return ipcArgs(readPublicationMetricsInputSchema.parse(args[0]))
    },
    invalidInput,
  ),
} as const
