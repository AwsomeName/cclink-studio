import {
  IconArchive,
  IconArrowRight,
  IconClipboard,
  IconHistory,
  IconLevelUp,
  IconLevelDown,
  IconPanelRight,
  IconPin,
  IconPencil,
  IconClose,
  IconTrash,
} from '../../../components/common/Icons'
import type { CommandContext, ContextTarget } from '../context-target'
import type { MenuContribution } from '../menu-contribution-registry'

export type SessionTarget = Extract<
  ContextTarget,
  { kind: 'thread' | 'remote-thread' | 'codexhost-thread' }
>

// Only list supported commands. Buttons, keyboard actions and the menu use the same IDs.
export const sessionCommands = {
  thread: {
    open: 'agent.openConversation',
    pin: 'agent.toggleSessionPin',
    promote: 'agent.promoteSession',
    putBack: 'agent.returnSessionToParent',
    tab: 'agent.openConversationInWorkbench',
    stop: 'agent.stopConversationRun',
    rename: 'agent.renameConversation',
    copy: 'agent.copyConversationDiagnostics',
    archive: 'agent.archiveConversation',
    restore: 'agent.restoreConversation',
  },
  'remote-thread': {
    open: 'remoteAgent.openConversation',
    pin: 'remoteAgent.toggleSessionPin',
    tab: 'remoteAgent.openConversationInWorkbench',
    stop: 'remoteAgent.stopConversation',
    archive: 'remoteAgent.archiveConversation',
    remove: 'remoteAgent.deleteConversation',
  },
  'codexhost-thread': {
    open: 'codexHost.openConversation',
    pin: 'codexHost.toggleSessionPin',
    promote: 'codexHost.promoteSession',
    putBack: 'codexHost.returnSessionToParent',
    stop: 'codexHost.stopConversation',
    rename: 'codexHost.renameConversation',
    archive: 'codexHost.archiveConversation',
    restore: 'codexHost.restoreConversation',
  },
} as const

export function inDock(context?: CommandContext) {
  const target = context?.target
  return Boolean(target && 'surface' in target && target.surface === 'project-dock')
}

export function sessionMenu(
  kind: SessionTarget['kind'],
  title?: (context: CommandContext) => string,
): MenuContribution[] {
  const commands = sessionCommands[kind]
  const items: MenuContribution[] = []
  const add = (
    id: string,
    commandId: string,
    group: string,
    order: number,
    rowIcon: MenuContribution['rowIcon'],
    options: Partial<MenuContribution> = {},
  ) => {
    items.push({
      id: kind + '.' + id,
      targetKinds: [kind],
      group,
      order,
      commandId,
      rowIcon,
      ...options,
    })
  }
  add(
    kind === 'thread' ? 'stop-run' : 'stop',
    commands.stop,
    '95-run',
    10,
    IconClose,
    kind === 'remote-thread' ? { when: inDock } : {},
  )
  add('open', commands.open, '10-open', 10, IconArrowRight)
  add('pin', commands.pin, '10-open', 15, IconPin)
  if ('promote' in commands) {
    add('promote', commands.promote, '10-open', 16, IconLevelUp)
    add('put-back', commands.putBack, '10-open', 16, IconLevelDown)
  }
  if ('tab' in commands)
    add('open-in-workbench', commands.tab, '10-open', 20, IconPanelRight, { icon: '▣' })
  if ('restore' in commands)
    add('restore', commands.restore, '10-open', 20, IconHistory, { icon: '↶' })
  if ('rename' in commands && title)
    add('rename', commands.rename, '20-edit', 10, IconPencil, {
      icon: '✎',
      inlineInput: { ariaLabel: '重命名会话', initialValue: title },
    })
  if ('copy' in commands) add('copy-diagnostics', commands.copy, '20-edit', 20, IconClipboard)
  add('archive', commands.archive, '90-manage', 10, IconArchive, { icon: '⌄' })
  if ('remove' in commands)
    add('delete', commands.remove, '90-manage', 20, IconTrash, { when: inDock })
  return items
}
