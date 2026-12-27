import type {
  BotTaskSnapshot,
  BotSupervisorDiagnosticsSnapshot,
} from '../bot-supervisor/bot-supervisor-types'
import { defineIpcCall } from './contract'

export interface BotProjectRequest {
  projectId: string
  rootPath: string
}
export type BotResult<T> = { success: true; data: T } | { success: false; error: string }

/** Phase 1 has no live transport. The main/preload composition supplies the channel names when
 * registering the handlers and their inventory together. */
export interface BotSupervisorChannels {
  snapshot: 'bot-supervisor:snapshot'
  setEnabled: 'bot-supervisor:setEnabled'
  exclude: 'bot-supervisor:exclude'
  confirmTask: 'bot-supervisor:confirmTask'
  changed: 'bot-supervisor:changed'
}
export function defineBotSupervisorIpc(channels: BotSupervisorChannels) {
  const botSupervisorIpc = {
    snapshot: defineIpcCall<
      [BotProjectRequest],
      BotResult<{
        enabled: boolean
        tasks: BotTaskSnapshot[]
        diagnostics: BotSupervisorDiagnosticsSnapshot
      }>
    >(channels.snapshot, 'local-root'),
    setEnabled: defineIpcCall<[BotProjectRequest & { enabled: boolean }], BotResult<boolean>>(
      channels.setEnabled,
      'local-root',
    ),
    exclude: defineIpcCall<[BotProjectRequest], BotResult<boolean>>(channels.exclude, 'local-root'),
    confirmTask: defineIpcCall<
      [BotProjectRequest & { taskId: string; expectedHash: string }],
      BotResult<void>
    >(channels.confirmTask, 'local-root'),
  }
  const botSupervisorIpcEvents = { changed: channels.changed } as const
  return { botSupervisorIpc, botSupervisorIpcEvents }
}
