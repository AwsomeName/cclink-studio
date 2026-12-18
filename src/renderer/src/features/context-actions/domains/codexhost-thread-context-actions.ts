import type { Command } from '../../../stores/command-store'
import { useUIStore } from '../../../stores/ui-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import {
  codexHostActivityBadge,
  stopCodexHost,
  useCodexHostSessionStore,
} from '../../codexhost-workspace/codexhost-session-store'
import type { CommandContext } from '../context-target'
import type { MenuContribution } from '../menu-contribution-registry'

/** Menu of a CodexHost session row. Everything except「停止」only changes Studio's own index. */
function current(context?: CommandContext) {
  const target = context?.target?.kind === 'codexhost-thread' ? context.target : null
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (!target || ref.kind !== 'remote' || workspaceRefKey(ref) !== target.workspaceKey) return null
  const store = useCodexHostSessionStore.getState()
  const session = store.workspaces[target.workspaceKey]?.data?.sessions.find(
    (item) => item.id === target.sessionId,
  )
  if (!session) return null
  const badge = codexHostActivityBadge(
    store.activities[session.id],
    store.seenTurns[session.id],
    store.links[session.machineId] ?? 'idle',
  )
  return { ref, session, busy: badge === '待确认' || badge === '运行中' ? badge : null }
}

function required(context?: CommandContext) {
  const found = current(context)
  if (!found) throw new Error('会话已不存在或工作空间已切换')
  return found
}

export function createCodexHostThreadContextCommands(): Command[] {
  const category = '远程会话'
  return [
    {
      id: 'codexHost.openConversation',
      label: '打开会话',
      contextOnly: true,
      category,
      visible: (context) => Boolean(current(context)),
      contextLabel: (context) =>
        current(context)?.session.archivedAt ? '恢复并打开会话' : '打开会话',
      action: async (context) => {
        const { ref, session } = required(context)
        const store = useCodexHostSessionStore.getState()
        if (session.archivedAt)
          await store.updateSession({ sessionId: session.id, archived: false })
        if (!current(context)) return
        store.select(ref, session.id)
        useUIStore.getState().showAgentChat()
      },
    },
    {
      id: 'codexHost.renameConversation',
      label: '重命名',
      contextOnly: true,
      category,
      risk: 'local-write',
      enabled: (context) => Boolean(current(context)),
      action: async (context) => {
        const { session } = required(context)
        const title = context?.inputValue?.trim()
        if (!title) throw new Error('会话名称不能为空')
        await useCodexHostSessionStore.getState().updateSession({ sessionId: session.id, title })
      },
    },
    {
      id: 'codexHost.stopConversation',
      label: '停止当前任务',
      contextOnly: true,
      category,
      risk: 'destructive',
      visible: (context) => Boolean(current(context)?.busy),
      action: async (context) => {
        const { session, ref } = required(context)
        const target = context?.target
        if (target?.kind !== 'codexhost-thread' || !target.turnId || !target.epoch)
          throw new Error('请先刷新会话状态')
        await stopCodexHost({
          sessionId: session.id,
          ref,
          turnId: target.turnId,
          epoch: target.epoch,
        })
      },
    },
    {
      id: 'codexHost.archiveConversation',
      label: '关闭会话',
      contextOnly: true,
      category,
      visible: (context) => {
        const found = current(context)
        return Boolean(found && !found.session.archivedAt)
      },
      enabled: (context) => {
        const busy = current(context)?.busy
        return {
          enabled: !busy,
          reason: busy ? '会话' + busy + '，请先结束本轮任务' : undefined,
        }
      },
      action: async (context) => {
        const { session } = required(context)
        await useCodexHostSessionStore
          .getState()
          .updateSession({ sessionId: session.id, archived: true })
      },
    },
    {
      id: 'codexHost.restoreConversation',
      label: '恢复到项目会话',
      contextOnly: true,
      category,
      visible: (context) => Boolean(current(context)?.session.archivedAt),
      action: async (context) => {
        const { session } = required(context)
        await useCodexHostSessionStore
          .getState()
          .updateSession({ sessionId: session.id, archived: false })
      },
    },
  ]
}

export const codexHostThreadMenuContributions: MenuContribution[] = [
  {
    id: 'codexhost-thread.open',
    targetKinds: ['codexhost-thread'],
    group: '10-open',
    order: 10,
    commandId: 'codexHost.openConversation',
  },
  {
    id: 'codexhost-thread.rename',
    targetKinds: ['codexhost-thread'],
    group: '20-edit',
    order: 10,
    commandId: 'codexHost.renameConversation',
    icon: '✎',
    inlineInput: {
      ariaLabel: '重命名会话',
      initialValue: (context) => current(context)?.session.title ?? '',
    },
  },
  {
    id: 'codexhost-thread.stop',
    targetKinds: ['codexhost-thread'],
    group: '80-run',
    order: 10,
    commandId: 'codexHost.stopConversation',
  },
  {
    id: 'codexhost-thread.archive',
    targetKinds: ['codexhost-thread'],
    group: '90-manage',
    order: 10,
    commandId: 'codexHost.archiveConversation',
    icon: '⌄',
  },
  {
    id: 'codexhost-thread.restore',
    targetKinds: ['codexhost-thread'],
    group: '90-manage',
    order: 20,
    commandId: 'codexHost.restoreConversation',
    icon: '↶',
  },
]
