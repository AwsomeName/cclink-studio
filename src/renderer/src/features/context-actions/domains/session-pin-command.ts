import { workspaceRefKey } from '@shared/workspace-ref'
import type { Command } from '../../../stores/command-store'
import { useUIStore } from '../../../stores/ui-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { isWorkspaceStateRestoring } from '../../../utils/workspace-state'
import { sessionPinKey, toggleSessionPin } from '../../agent-conversations/session-pins'
import type { CommandContext } from '../context-target'
import { sessionCommands, type SessionTarget } from './session-menu'

export function sessionPinCommand(
  kind: SessionTarget['kind'],
  resolve: (
    context: CommandContext,
  ) => { id: string; hubSource?: string | null } | null | undefined,
): Command {
  function key(context?: CommandContext) {
    const { activeWorkspaceRef: ref, committing } = useWorkspaceStore.getState()
    if (
      !context ||
      context.target?.kind !== kind ||
      context.target.workspaceKey !== workspaceRefKey(ref) ||
      committing ||
      isWorkspaceStateRestoring()
    )
      return null
    const session = resolve(context)
    return session && sessionPinKey(ref, session.id, session.hubSource)
  }
  return {
    id: sessionCommands[kind].pin,
    label: '置顶会话',
    contextOnly: true,
    category: '会话',
    risk: 'local-write',
    visible: (context) => !!key(context),
    contextLabel: (context) => {
      const id = key(context)
      return id && useUIStore.getState().sessionPins[id] ? '取消置顶' : '置顶会话'
    },
    action: (context) => {
      const id = key(context)
      if (!id) throw new Error('会话已归档、已移除或项目已切换')
      toggleSessionPin(id)
    },
  }
}
