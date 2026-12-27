import { z } from 'zod'
import { botId, botSlotsSchema } from '../bot-supervisor/bot-supervisor-types'
import { botSupervisorIpc, type BotResult } from './bot-supervisor'
import { bindIpcParser, ipcArgs, type IpcInvokeDefinition } from './contract'
import { absolutePathSchema, boundedIdentifierSchema, boundedTextSchema } from './input-schema'
const project = z.strictObject({
  projectId: boundedIdentifierSchema(),
  rootPath: absolutePathSchema,
})
function bind<T extends { rootPath: string }, R>(
  definition: IpcInvokeDefinition<[T], BotResult<R>>,
  schema: z.ZodType<T>,
) {
  return bindIpcParser(
    definition,
    (args) => {
      if (args.length !== 1) throw Error('项目 Bot 只接受一个参数')
      const request = schema.parse(args[0])
      // local-root compares workspacePath after parsing. Derive it, never accept a second path.
      return ipcArgs({ ...request, workspacePath: request.rootPath })
    },
    (): BotResult<R> => ({ success: false, error: '项目 Bot 参数无效' }),
  )
}
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const task = project.extend({ taskId: botId, expectedHash: hash })
export const botSupervisorIpcContracts = {
  snapshot: bind(botSupervisorIpc.snapshot, project.partial({ projectId: true })),
  setEnabled: bind(botSupervisorIpc.setEnabled, project.extend({ enabled: z.boolean() })),
  setSlots: bind(botSupervisorIpc.setSlots, project.extend({ slots: botSlotsSchema })),
  exclude: bind(botSupervisorIpc.exclude, project),
  create: bind(
    botSupervisorIpc.create,
    project.extend({
      goal: boundedTextSchema(32000).trim().min(1),
      verifyCommands: z.array(boundedIdentifierSchema(4096)).max(64),
    }),
  ),
  confirmTask: bind(botSupervisorIpc.confirmTask, task),
  save: bind(
    botSupervisorIpc.save,
    task.extend({ source: boundedTextSchema(2 * 1024 * 1024).min(1) }),
  ),
  command: bind(
    botSupervisorIpc.command,
    task
      .extend({
        action: z.enum([
          'start',
          'pause',
          'resume',
          'instruction',
          'drop',
          'rebuild',
          'reset_baseline',
        ]),
        instruction: boundedTextSchema(12000).trim().min(1).optional(),
      })
      .refine((v) => (v.action === 'instruction') === (v.instruction !== undefined)),
  ),
  diff: bind(botSupervisorIpc.diff, task),
  merge: bind(botSupervisorIpc.merge, task.extend({ revision: hash })),
}
