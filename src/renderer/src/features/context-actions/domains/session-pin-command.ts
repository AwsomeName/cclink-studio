import { workspaceRefKey } from '@shared/workspace-ref'
import type { Command } from '../../../stores/command-store'
import { useUIStore } from '../../../stores/ui-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { isWorkspaceStateRestoring } from '../../../utils/workspace-state'
import { sessionPinKey, toggleSessionPin } from '../../agent-conversations/session-pins'
import type { CommandContext } from '../context-target'
import { sessionCommands, type SessionTarget } from './session-menu'

export function sessionMarkWorkspace(kind: SessionTarget['kind'], context: CommandContext) {
  const { activeWorkspaceRef: ref, committing } = useWorkspaceStore.getState()
  if (
    context.target?.kind !== kind ||
    context.target.workspaceKey !== workspaceRefKey(ref) ||
    committing ||
    isWorkspaceStateRestoring()
  )
    return null
  return ref
}

export function sessionPinCommand(
  kind: SessionTarget['kind'],
  resolve: (
    context: CommandContext,
  ) => { id: string; hubSource?: string | null; earlier?: string[] } | null | undefined,
): Command {
  /** The session's own key first, then those of the segments it went on from. */
  function keys(context?: CommandContext) {
    if (!context) return null
    const ref = sessionMarkWorkspace(kind, context)
    if (!ref) return null
    const session = resolve(context)
    return (
      session &&
      [session.id, ...(session.earlier ?? [])].map((id) =>
        sessionPinKey(ref, id, session.hubSource),
      )
    )
  }
  return {
    id: sessionCommands[kind].pin,
    label: '置顶会话',
    contextOnly: true,
    category: '会话',
    risk: 'local-write',
    visible: (context) => !!keys(context),
    contextLabel: (context) => {
      const { sessionPins } = useUIStore.getState()
      return keys(context)?.some((id) => sessionPins[id]) ? '取消置顶' : '置顶会话'
    },
    action: (context) => {
      const ids = keys(context)
      if (!ids?.[0]) throw new Error('会话已归档、已移除或项目已切换')
      const { sessionPins } = useUIStore.getState()
      const pinned = ids.filter((id) => sessionPins[id])
      for (const id of pinned.length ? pinned : [ids[0]]) toggleSessionPin(id)
    },
  }
}
