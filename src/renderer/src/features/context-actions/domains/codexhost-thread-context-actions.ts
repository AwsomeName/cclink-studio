import { sessionIndependenceCommands } from './session-independence-command'
import { sessionPinCommand } from './session-pin-command'
import { revealSession } from '../../agent-conversations/session-group-view'
import { prepareMarkArchive } from '../../agent-conversations/session-pins'
import { offerArchiveUndo } from './session-archive'
import type { Command } from '../../../stores/command-store'
import { revealAgentChatAndFocus } from '../../agent-conversations/project-conversations'
import { workspaceRefKey } from '@shared/workspace-ref'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../../stores/workspace-store'
import {
  codexHostWorkspaceEntry,
  codexHostActivityBadge,
  stopCodexHost,
  useCodexHostSessionStore,
} from '../../codexhost-workspace/codexhost-session-store'
import {
  currentCodexHostSessions,
  setCodexHostSessionArchived,
} from '../../codexhost-workspace/codexhost-session-nodes'
import type { CommandContext } from '../context-target'
import { inDock, sessionMenu } from './session-menu'

/** Menu of a CodexHost session row. Everything except「停止」only changes Studio's own index. */
function current(context?: CommandContext) {
  const target = context?.target?.kind === 'codexhost-thread' ? context.target : null
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (
    !target ||
    ref.kind !== 'remote' ||
    ref.transport !== 'codexhost' ||
    workspaceRefKey(ref) !== target.workspaceKey
  )
    return null
  const store = useCodexHostSessionStore.getState()
  const session = codexHostWorkspaceEntry(store, ref)?.data?.sessions.find(
    (item) => item.id === target.sessionId,
  )
  if (!session) return null
  const badge = codexHostActivityBadge(
    store.activities[session.id],
    store.seenTurns[session.id],
    store.links[session.machineId] ?? store.workspaces[target.workspaceKey]?.data?.link ?? 'idle',
  )
  const running = (value: typeof badge) => (value === '待确认' || value === '运行中' ? value : null)
  // A list row stands for the whole conversation, including the segments it went on from.
  const logical = currentCodexHostSessions(ref).ownerOf(session.id)
  const whole = logical?.row.id === session.id ? logical : undefined
  return {
    ref,
    session,
    logical,
    busy: running(badge),
    /** Also set while an earlier segment still runs or waits. */
    unfinished: running(badge) ?? running(whole?.badge ?? null),
    earlier: whole?.segments.slice(0, -1).map((node) => node.id) ?? [],
  }
}

function required(context?: CommandContext) {
  const found = current(context)
  if (!found) throw new Error('会话已不存在或工作空间已切换')
  return found
}

export async function openCodexHostSession(context?: CommandContext) {
  const { ref, session } = required(context)
  const workspace = captureActiveWorkspaceTarget()
  const key = workspaceRefKey(ref)!
  const selected = () => useCodexHostSessionStore.getState().workspaces[key]?.selectedSessionId
  const previous = selected()
  const store = useCodexHostSessionStore.getState()
  if (session.archivedAt) await setCodexHostSessionArchived(ref, session.id, false)
  if (!isWorkspaceTargetCurrent(workspace) || selected() !== previous) return
  const latest = current(context)
  if (!latest) return
  store.select(ref, session.id)
  // Reopening an already selected search hit produces no selection transition.
  if (latest.logical && selected() === session.id) revealSession(latest.logical)
  revealAgentChatAndFocus({
    shouldFocus: () => isWorkspaceTargetCurrent(workspace) && selected() === session.id,
  })
}

export function createCodexHostThreadContextCommands(): Command[] {
  const category = '远程会话'
  return [
    ...sessionIndependenceCommands('codexhost-thread', (ctx) => {
      const session = current(ctx)?.logical
      return session ? { session } : null
    }),
    sessionPinCommand('codexhost-thread', (ctx) => {
      const found = current(ctx)
      return found && !found.session.archivedAt
        ? { id: found.session.id, earlier: found.earlier }
        : null
    }),
    {
      id: 'codexHost.openConversation',
      label: '打开会话',
      contextOnly: true,
      category,
      visible: (context) =>
        Boolean(current(context) && !(inDock(context) && current(context)?.session.archivedAt)),
      contextLabel: (context) =>
        current(context)?.session.archivedAt ? '恢复并打开会话' : '打开会话',
      action: openCodexHostSession,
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
      contextLabel: (ctx) => (inDock(ctx) ? '停止运行' : '停止当前任务'),
      contextOnly: true,
      category,
      risk: 'destructive',
      visible: (context) => Boolean(current(context)?.busy),
      enabled: (context) => {
        const target = context.target
        if (target?.kind !== 'codexhost-thread') return false
        const store = useCodexHostSessionStore.getState()
        const activity = store.activities[target.sessionId]
        return {
          enabled: Boolean(
            target.turnId &&
            target.epoch &&
            activity?.epoch === target.epoch &&
            activity.turnId === target.turnId &&
            activity.state !== 'stopping' &&
            !store.pendingActions[target.sessionId],
          ),
          reason: '状态已变化或操作处理中',
        }
      },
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
      contextLabel: (ctx) => (inDock(ctx) ? '归档会话' : '关闭会话'),
      contextOnly: true,
      category,
      visible: (context) => {
        const found = current(context)
        return Boolean(found && !found.session.archivedAt)
      },
      enabled: (context) => {
        const busy = current(context)?.unfinished
        return {
          enabled: !busy,
          reason: busy ? '会话' + busy + '，请先结束本轮任务' : undefined,
        }
      },
      action: async (context) => {
        const { session, unfinished, ref, earlier } = required(context)
        if (unfinished || session.archivedAt) throw new Error('会话状态已变化')
        const workspace = captureActiveWorkspaceTarget()
        const entry = () => useCodexHostSessionStore.getState().workspaces[workspaceRefKey(ref)!]
        const selected = [session.id, ...earlier].find((id) => id === entry()?.selectedSessionId)
        const finishMarks = [session.id, ...earlier].map((id) =>
          prepareMarkArchive(workspace, { id }),
        )
        const archived = await setCodexHostSessionArchived(ref, session.id, true)
        const restoreMarks = finishMarks.map((finish) => finish())
        const stamp = current(context)?.session.archivedAt
        if (!inDock(context) || !stamp) return
        const fallback = entry()?.selectedSessionId
        offerArchiveUndo(
          workspace,
          async () => {
            if (current(context)?.session.archivedAt !== stamp) throw new Error('归档记录已变化')
            const store = useCodexHostSessionStore.getState()
            await setCodexHostSessionArchived(ref, session.id, false, archived)
            if (
              selected &&
              isWorkspaceTargetCurrent(workspace) &&
              entry()?.selectedSessionId === fallback
            )
              store.select(ref, selected)
          },
          undefined,
          () => restoreMarks.forEach((restore) => restore?.()),
        )
      },
    },
    {
      id: 'codexHost.restoreConversation',
      label: '恢复到项目会话',
      contextLabel: (ctx) => (inDock(ctx) ? '恢复会话' : '恢复到项目会话'),
      contextOnly: true,
      category,
      visible: (context) => Boolean(current(context)?.session.archivedAt),
      action: async (context) => {
        if (inDock(context)) return openCodexHostSession(context)
        const { session, ref } = required(context)
        await setCodexHostSessionArchived(ref, session.id, false)
      },
    },
  ]
}

export const codexHostThreadMenuContributions = sessionMenu(
  'codexhost-thread',
  (context) => current(context)?.session.title ?? '',
)
