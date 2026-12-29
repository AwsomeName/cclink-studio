import type { Command } from '../../../stores/command-store'
import { useUIStore } from '../../../stores/ui-store'
import { captureActiveWorkspaceTarget } from '../../../stores/workspace-store'
import {
  revealSession,
  useSessionGroupExpansion,
} from '../../agent-conversations/session-group-view'
import type { LogicalSession } from '../../agent-conversations/session-groups'
import { sessionPinKey } from '../../agent-conversations/session-pins'
import type { CommandContext } from '../context-target'
import { offerSessionUndo } from './session-archive'
import { inDock, sessionCommands } from './session-menu'
import { sessionMarkWorkspace } from './session-pin-command'

const changed = '会话层级已变化，未撤销'

export function sessionIndependenceCommands(
  kind: 'thread' | 'codexhost-thread',
  resolve: (
    context: CommandContext,
  ) => { session: LogicalSession; hubSource?: string | null } | null | undefined,
): Command[] {
  const commands = sessionCommands[kind]
  function current(context?: CommandContext) {
    if (!context) return
    const ref = sessionMarkWorkspace(kind, context)
    if (!ref) return
    const found = resolve(context)
    if (!found || found.session.archived) return
    const { session, hubSource } = found
    const keys = session.segments.map(({ id }) => sessionPinKey(ref, id, hubSource))
    return { session, keys, hubSource }
  }

  function move(context: CommandContext | undefined, promote: boolean) {
    const item = current(context)
    const parent = promote ? item?.session.parent : item?.session.independent?.parent
    if (!item || !parent || parent.archived) throw new Error('会话层级已变化，请重新操作')
    const workspace = captureActiveWorkspaceTarget()
    const { key, row } = item.session
    const at = Date.now()
    const apply = (keys: string[], independent: boolean) => {
      useUIStore.getState().setIndependentSessions(keys, independent ? at : null)
      if (!independent) {
        const returned = current(context)
        if (returned) revealSession(returned.session)
      }
      useSessionGroupExpansion.getState().markMoved(key)
    }
    apply(item.keys, promote)
    offerSessionUndo(
      workspace,
      promote ? `已将「${row.title}」提级为独立会话` : `已放回「${parent.row.title}」下`,
      () => {
        const latest = current(context)
        if (!latest || latest.session.key !== key || latest.hubSource !== item.hubSource)
          throw new Error(changed)
        const { independent } = latest.session
        if (
          promote
            ? independent?.at !== at ||
              independent.blocked ||
              independent.parent?.key !== parent.key
            : latest.session.parent?.key !== parent.key
        )
          throw new Error(changed)
        apply(latest.keys, !promote)
      },
      { durationMs: 5000, staleMessage: '项目已切换，请在原项目中操作' },
    )
  }

  const shared = { category: '会话', contextOnly: true, risk: 'local-write' } as const
  return [
    {
      ...shared,
      id: commands.promote,
      label: '提级为独立会话',
      visible: (ctx) => !!current(ctx)?.session.parent,
      action: (ctx) => move(ctx, true),
    },
    {
      ...shared,
      id: commands.putBack,
      label: '放回原父会话',
      visible: (ctx) => !!current(ctx)?.session.independent,
      contextLabel: (ctx) => {
        const independent = current(ctx)?.session.independent
        if (!independent?.parent || independent.blocked) return '放回原父会话'
        const title = Array.from(independent.parent.row.title)
        return '放回「' + title.slice(0, 10).join('') + (title.length > 10 ? '…' : '') + '」下'
      },
      enabled: (ctx) => {
        const independent = current(ctx)?.session.independent
        if (!independent) return false
        if (!independent.blocked) return true
        const archived = independent.blocked === 'archived'
        return {
          enabled: false,
          reason: inDock(ctx)
            ? archived
              ? '已归档'
              : '不在列表'
            : archived
              ? '原父会话已归档'
              : '原父会话不在当前列表',
        }
      },
      action: (ctx) => move(ctx, false),
    },
  ]
}
