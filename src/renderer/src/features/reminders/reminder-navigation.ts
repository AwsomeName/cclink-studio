import { workspaceRefKey } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { useWorkspaceStore, captureActiveWorkspaceTarget } from '../../stores/workspace-store'
import { useFsStore } from '../../stores/fs-store'
import {
  isHubWorkspace,
  isSettingsWorkspace,
  useFixedSpacesStore,
  openPersonalSpace,
} from '../workspace-open/fixed-spaces-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { selectedProjectConversation } from '../agent-conversations/project-conversations'
import { visitConversation as visit } from '../agent-conversations/visit-conversation'
import { useEffect } from 'react'
import { create } from 'zustand'
import type { ReminderCommand, ReminderEvent } from '@shared/scheduled-task/reminder'
import { useAppPageStore } from '../../stores/app-page-store'
import { useAgentStore } from '../../stores/agent-store'
import { useCclinkStore, selectRemoteComposerSession } from '../../stores/cclink-store'
import {
  useCodexHostSessionStore,
  codexHostWorkspaceEntry,
} from '../codexhost-workspace/codexhost-session-store'
import { activeTabSessionId, useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'

export { visit }

type Target = Extract<ReminderEvent, { kind: 'plan' }>
export const useReminderFocus = create<{ target?: Target; version: number }>(() => ({ version: 0 }))
export async function request(cmd: ReminderCommand) {
  const result = await window.cclinkStudio.scheduledTasks.reminder(cmd)
  if (!result.ok) throw Error(result.error)
  return result
}
export async function openReminderWorkspace(scope: string | null) {
  const active = () => useWorkspaceStore.getState().activeWorkspaceRef
  const ref = active()
  if (scope) {
    if (ref.kind !== 'local' || ref.path !== scope)
      await openWorkspaceRef({ kind: 'local', path: scope })
    const opened = active()
    if (opened.kind !== 'local' || opened.path !== scope) throw Error('项目已切换，未填写提醒')
  } else if (ref.kind === 'remote' || isHubWorkspace(ref) || isSettingsWorkspace(ref)) {
    // Personal reminders belong to Studio. They must never target a remote, research, or settings chat.
    if (useFixedSpacesStore.getState().spaces?.personal) {
      if (!(await openPersonalSpace())) throw Error('个人空间未打开，未填写提醒')
    } else {
      await useFsStore.getState().closeWorkspace()
      if (active().kind !== 'global') throw Error('未归档工作区未打开，未填写提醒')
    }
  }
  return captureActiveWorkspaceTarget()
}

export function manage(target?: Target) {
  useReminderFocus.setState({ target })
  useAppPageStore.getState().openSettings('reminders')
}
export function useReminderNavigation() {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const page = useAppPageStore((s) => s.page)
  const source = useAppPageStore((s) => s.hubSource)
  const local = useAgentStore((s) => {
    if (ref.kind === 'remote') return undefined
    if (page === 'wechat') return undefined
    return selectedProjectConversation(s, ref, source)?.id
  })
  const host = useCodexHostSessionStore((s) =>
    ref.kind === 'remote' && ref.transport === 'codexhost'
      ? codexHostWorkspaceEntry(s, ref)?.selectedSessionId
      : undefined,
  )
  const cloud = useCclinkStore((s) =>
    ref.kind === 'remote' && ref.transport === 'cclink'
      ? selectRemoteComposerSession(s, ref)?.id
      : undefined,
  )
  const panelId = local ?? host ?? cloud
  const tabId = useTabStore((s) => activeTabSessionId(s, ref))
  const center = useUIStore((s) => s.agentPanelMode === 'center')
  const visible = useUIStore((s) => s.agentPanelMode !== 'hidden' && s.agentContentMode === 'chat')
  useEffect(() => {
    const ids =
      page === 'wechat'
        ? []
        : [
            ...(visible && panelId ? [panelId] : []),
            ...(!center && tabId && (page === 'workbench' || page === 'project-hub')
              ? [tabId]
              : []),
          ]
    void request({ action: 'viewing', ids, workspaceKey: workspaceRefKey(ref) }).catch(() => {})
  }, [panelId, tabId, center, visible, page, ref])
  useEffect(
    () =>
      window.cclinkStudio?.scheduledTasks?.onReminder?.((event) => {
        if (event.kind === 'changed') useReminderFocus.setState((s) => ({ version: s.version + 1 }))
        else if (event.kind === 'codexhost')
          void import('../agent-conversations/delegation-link')
            .then(({ visitDelegation }) => visitDelegation(event.id, event.workspaceKey ?? null))
            .catch((error) => useToastStore.getState().show(String(error), 'error'))
        else if (event.kind === 'conversation')
          void visit(event.id, event).catch((error) =>
            useToastStore.getState().show(String(error), 'error'),
          )
        else if (event.kind === 'unavailable')
          useToastStore.getState().show('原项目已移动或被替换，请重新核对来源', 'error')
        else if (event.kind === 'plan') manage(event)
        else manage()
      }),
    [],
  )
}
