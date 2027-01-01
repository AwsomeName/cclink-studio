import { z } from 'zod'
import { bindIpcParser, ipcArgs, type IpcInvokeDefinition } from './contract'
import { webSearchIpc } from './web-search'
import { SEARCH_IDS, WEB_SEARCH_RESULT_COUNTS } from '../web-search/web-search-types'

const id = z.enum(SEARCH_IDS)
const extra = z.enum(['you', 'exa', 'tavily', 'doubao'])
export const providerActionSchema = z
  .discriminatedUnion('action', [
    z.object({ action: z.literal('toggle'), id, enabled: z.boolean() }).strict(),
    z.object({ action: z.literal('clear'), id: extra }).strict(),
    z
      .object({
        action: z.literal('verify'),
        id: extra,
        key: z
          .string()
          .trim()
          .min(1)
          .max(8192)
          .regex(/^[!-~]+$/)
          .optional(),
        keyless: z.boolean().optional(),
      })
      .strict(),
  ])
  .refine((a) => a.action !== 'verify' || !a.keyless || (a.id === 'you' && !a.key))
export const searchPolicySchema = z
  .object({
    strategy: z.enum(['single', 'priority', 'parallel', 'agent']),
    single: id,
    order: z
      .array(id)
      .length(SEARCH_IDS.length)
      .refine((ids) => new Set(ids).size === ids.length),
    concurrency: z.number().int().min(1).max(SEARCH_IDS.length),
  })
  .strict()
export const webSearchSettingsInputSchema = z
  .object({
    policy: searchPolicySchema.optional(),
    enabled: z.boolean(),
    keySource: z.enum(['agent', 'own']),
    monthlyLimit: z.number().int().min(0).max(1_000_000),
    resultCount: z
      .number()
      .int()
      .refine((value) => (WEB_SEARCH_RESULT_COUNTS as readonly number[]).includes(value)),
    backends: z
      .object({
        codex: z.boolean(),
        claudeCode: z.boolean(),
        opencode: z.boolean().optional(),
        agy: z.boolean().optional(),
        owner: z.boolean(),
      })
      .strict(),
  })
  .strict()

const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)

function bind<Args extends unknown[], Result>(
  definition: IpcInvokeDefinition<Args, Result>,
  parseArgs: (args: unknown[]) => Args,
) {
  return bindIpcParser(
    definition,
    parseArgs,
    async () => ({ success: false, error: '联网搜索参数无效' }) as Result,
  )
}

function one<T>(args: unknown[], schema: z.ZodType<T>): [T] {
  if (args.length !== 1) throw new Error('联网搜索 IPC 需要且仅需要一个参数')
  return ipcArgs(schema.parse(args[0]))
}

const query = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((text) => [...text].length <= 128)
const requestId = z.number().int().positive().safe()
const globalSearchQuery = z.discriminatedUnion('source', [
  z
    .object({
      source: z.literal('web'),
      query,
      provider: id.optional(),
      requestId: requestId.optional(),
    })
    .strict(),
  z.object({ source: z.literal('github'), query }).strict(),
  z.object({ source: z.literal('arxiv'), query }).strict(),
])

export const webSearchIpcContracts = {
  query: bind(webSearchIpc.query, (args) => one(args, globalSearchQuery)),
  cancelQuery: bind(webSearchIpc.cancelQuery, (args) => one(args, requestId)),
  provider: bind(webSearchIpc.provider, (args) => one(args, providerActionSchema)),
  getStatus: bind(webSearchIpc.getStatus, (args) => {
    if (args.length !== 0) throw new Error('不接受参数')
    return [] as []
  }),
  saveSettings: bind(webSearchIpc.saveSettings, (args) => one(args, webSearchSettingsInputSchema)),
  verify: bind(webSearchIpc.verify, (args) => one(args, webSearchSettingsInputSchema)),
  getUsage: bind(webSearchIpc.getUsage, (args) => one(args, monthSchema)),
} as const
