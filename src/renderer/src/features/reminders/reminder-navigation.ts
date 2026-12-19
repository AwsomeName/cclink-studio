import { useEffect } from 'react'
import { create } from 'zustand'
import type { ReminderCommand, ReminderEvent } from '@shared/scheduled-task/reminder'
import { useAppPageStore } from '../../stores/app-page-store'
import { useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'

type Target = Extract<ReminderEvent, { kind: 'plan' }>
export const useReminderFocus = create<{ target?: Target; version: number }>(() => ({ version: 0 }))
export async function request(cmd: ReminderCommand) {
  const result = await window.cclinkStudio.scheduledTasks.reminder(cmd)
  if (!result.ok) throw Error(result.error)
  return result
}
export function manage(target?: Target) {
  useReminderFocus.setState({ target })
  useAppPageStore.getState().openSettings('reminders')
}
export async function visit(id: string) {
  if (id.startsWith('owner-desk-')) {
    useAppPageStore.getState().showWorkbench()
    await (await import('../owner/owner-workbench')).openOwnerDesk(id.slice('owner-desk-'.length))
    return
  }
  const c = useAgentStore.getState().conversations[id]
  if (!c) throw Error('来源会话已不可用')
  const ref = c.runtime.workspaceRef
  if (ref && ref.kind !== 'global')
    await (await import('../workspace-open/workspace-open-controller')).openWorkspaceRef(ref)
  useAppPageStore.getState().showWorkbench()
  if (
    !(await import('../agent-conversations/conversation-workbench')).openConversationInWorkbench(id)
  )
    throw Error('无法打开会话')
}
export function useReminderNavigation() {
  const panelId = useAgentStore((s) => s.activeConversationId)
  const tabId = useTabStore(
    (s) => s.tabs.find((t) => t.id === s.activeTabId)?.conversation?.sessionId,
  )
  const center = useUIStore((s) => s.agentPanelMode === 'center')
  const visible = useUIStore((s) => s.agentPanelMode !== 'hidden' && s.agentContentMode === 'chat')
  const page = useAppPageStore((s) => s.page)
  useEffect(() => {
    const ids =
      page === 'settings'
        ? []
        : [
            ...(visible ? [panelId] : []),
            ...(!center && tabId && page === 'workbench' ? [tabId] : []),
          ]
    void request({ action: 'viewing', ids }).catch(() => {})
  }, [panelId, tabId, center, visible, page])
  useEffect(
    () =>
      window.cclinkStudio?.scheduledTasks?.onReminder?.((event) => {
        if (event.kind === 'changed') useReminderFocus.setState((s) => ({ version: s.version + 1 }))
        else if (event.kind === 'conversation') void visit(event.id).catch(() => manage())
        else if (event.kind === 'plan') manage(event)
        else manage()
      }),
    [],
  )
}
