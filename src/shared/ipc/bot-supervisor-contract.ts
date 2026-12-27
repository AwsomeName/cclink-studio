import { z } from 'zod'
import { botId } from '../bot-supervisor/bot-supervisor-types'
import type { defineBotSupervisorIpc, BotResult } from './bot-supervisor'
import { bindIpcParser, ipcArgs, type IpcInvokeDefinition } from './contract'
import { absolutePathSchema, boundedIdentifierSchema } from './input-schema'
const project = z.strictObject({
  projectId: boundedIdentifierSchema(),
  rootPath: absolutePathSchema,
})
function bind<T, R>(definition: IpcInvokeDefinition<[T], BotResult<R>>, schema: z.ZodType<T>) {
  return bindIpcParser(
    definition,
    (args) => {
      if (args.length !== 1) throw Error('项目 Bot 只接受一个参数')
      return ipcArgs(schema.parse(args[0]))
    },
    (): BotResult<R> => ({ success: false, error: '项目 Bot 参数无效' }),
  )
}
export function bindBotSupervisorIpc({
  botSupervisorIpc,
}: ReturnType<typeof defineBotSupervisorIpc>) {
  return {
    snapshot: bind(botSupervisorIpc.snapshot, project),
    setEnabled: bind(botSupervisorIpc.setEnabled, project.extend({ enabled: z.boolean() })),
    exclude: bind(botSupervisorIpc.exclude, project),
    confirmTask: bind(
      botSupervisorIpc.confirmTask,
      project.extend({ taskId: botId, expectedHash: z.string().regex(/^[a-f0-9]{64}$/) }),
    ),
  }
}
export const botSupervisorChangedSchema = z.strictObject({
  scope: z.literal('project'),
  projectId: boundedIdentifierSchema(),
  taskId: botId.optional(),
})
export type BotSupervisorChangedEvent = z.infer<typeof botSupervisorChangedSchema>
