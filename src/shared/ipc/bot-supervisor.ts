import { z } from 'zod'
import {
  botId,
  type BotSlots,
  type BotDiffSnapshot,
  type BotProjectSnapshot,
} from '../bot-supervisor/bot-supervisor-types'
import { boundedIdentifierSchema } from './bounded-text-schema'
import { defineIpcCall } from './contract'
export interface BotProjectRequest {
  projectId: string
  rootPath: string
}
export type BotResult<T> = { success: true; data: T } | { success: false; error: string }
export interface BotTaskRequest extends BotProjectRequest {
  taskId: string
  expectedHash: string
}
export interface BotCommand extends BotTaskRequest {
  action: 'start' | 'pause' | 'resume' | 'instruction' | 'drop' | 'rebuild' | 'reset_baseline'
  instruction?: string
}
export const botSupervisorIpc = {
  snapshot: defineIpcCall<
    [{ rootPath: string; projectId?: string }],
    BotResult<BotProjectSnapshot>
  >('bot-supervisor:snapshot', 'local-root'),
  setEnabled: defineIpcCall<[BotProjectRequest & { enabled: boolean }], BotResult<boolean>>(
    'bot-supervisor:setEnabled',
    'local-root',
  ),
  setSlots: defineIpcCall<[BotProjectRequest & { slots: BotSlots }], BotResult<void>>(
    'bot-supervisor:setSlots',
    'local-root',
  ),
  exclude: defineIpcCall<[BotProjectRequest], BotResult<boolean>>(
    'bot-supervisor:exclude',
    'local-root',
  ),
  create: defineIpcCall<
    [BotProjectRequest & { goal: string; verifyCommands: string[] }],
    BotResult<string>
  >('bot-supervisor:create', 'local-root'),
  confirmTask: defineIpcCall<[BotTaskRequest], BotResult<void>>(
    'bot-supervisor:confirmTask',
    'local-root',
  ),
  save: defineIpcCall<[BotTaskRequest & { source: string }], BotResult<void>>(
    'bot-supervisor:save',
    'local-root',
  ),
  command: defineIpcCall<[BotCommand], BotResult<void>>('bot-supervisor:command', 'local-root'),
  diff: defineIpcCall<[BotTaskRequest], BotResult<BotDiffSnapshot & { patch: string }>>(
    'bot-supervisor:diff',
    'local-root',
  ),
  merge: defineIpcCall<[BotTaskRequest & { revision: string }], BotResult<void>>(
    'bot-supervisor:merge',
    'local-root',
  ),
}
export const botSupervisorIpcEvents = { changed: 'bot-supervisor:changed' } as const
export const botSupervisorChangedSchema = z.strictObject({
  scope: z.literal('project'),
  projectId: boundedIdentifierSchema(),
  taskId: botId.optional(),
})
export type BotSupervisorChangedEvent = z.infer<typeof botSupervisorChangedSchema>
export type BotSupervisorApiContract = {
  [K in keyof typeof botSupervisorIpc]: (
    ...args: NonNullable<(typeof botSupervisorIpc)[K]['args']>
  ) => Promise<Required<(typeof botSupervisorIpc)[K]>['result']>
} & { onChanged: (callback: (event: BotSupervisorChangedEvent) => void) => () => void }
