import { useMemo } from 'react'
import { hostIdFromScope, hostScope, LOCAL_HOST_ID } from '@shared/hosts'
import type { TerminalSessionSnapshot } from '@shared/ipc/terminal'
import { isTerminalFinalStatus } from '@shared/terminal'
import { sameWorkspaceIdentity, type WorkspaceRef } from '@shared/workspace-ref'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { isTerminalAccessEnded, useTerminalStore } from '../../stores/terminal-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { isHostsWorkspace } from '../workspace-open/fixed-spaces-store'
import { ensureTerminalAvailable } from '../workspace-open/project-tools'
import { buildTerminalTabDraft, buildTerminalTabDraftFromSession } from '../../utils/terminal-tab'
import { recordTerminalLifecycleEvent } from '../../utils/terminal-lifecycle'
import { currentHostId, selectHost } from './navigation'
import { useHostsStore } from './hosts-store'

function terminalTitle(name: string, tabs: Tab[], local: boolean): string {
  const base = `${name} · ${local ? '终端' : 'SSH'}`
  const used = new Set(tabs.map((tab) => tab.title))
  if (!used.has(base)) return base
  let index = 2
  while (used.has(`${base} #${index}`)) index++
  return `${base} #${index}`
}

function tabsOfHost(tabs: Tab[], id: string): Tab[] {
  return tabs.filter((tab) => tab.type === 'terminal' && tab.tabScope === hostScope(id))
}

/** Opens a Tab in the shared local terminal; main turns the host id into the ssh command. */
export async function openHostTerminal(id: string, name: string): Promise<void> {
  const local = id === LOCAL_HOST_ID
  if (!local && !useHostsStore.getState().snapshot?.hosts.some((host) => host.id === id))
    throw new Error('这台主机还没有 SSH 信息')
  const ref = await ensureTerminalAvailable()
  if (!isHostsWorkspace(ref)) throw new Error('已离开主机页，请重试')
  selectHost(id, name)
  const draft = buildTerminalTabDraft(ref)
  if (!local) draft.terminal.runtime = { ...draft.terminal.runtime, hostId: id }
  draft.title = terminalTitle(name, tabsOfHost(useTabStore.getState().tabs, id), local)
  useTabStore.getState().openTab(draft)
  if (useTabStore.getState().getActiveTab()?.terminal?.sessionId !== draft.terminal.sessionId)
    throw new Error('终端未打开，主机或标签已切换')
  void recordTerminalLifecycleEvent(draft.terminal, 'created', 'Terminal Tab 已创建')
}

export async function openCurrentHostTerminal(): Promise<void> {
  const id = currentHostId()
  if (id === undefined) throw new Error('请先选择主机')
  const host = useHostsStore.getState().snapshot?.hosts.find((item) => item.id === id)
  await openHostTerminal(id, id === LOCAL_HOST_ID ? '本机' : (host?.name ?? ''))
}

type Access = ReturnType<typeof useTerminalStore.getState>['accessBySessionId']

/** Terminals per host that still have a process. Ended ones keep their Tab but do not count. */
export function countHostTerminals(tabs: Tab[], access: Access): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const tab of tabs) {
    const id = hostIdFromScope(tab.tabScope)
    if (id === undefined || tab.type !== 'terminal' || !tab.terminal) continue
    if (
      isTerminalFinalStatus(tab.terminal.status) ||
      isTerminalAccessEnded(access[tab.terminal.sessionId ?? ''])
    )
      continue
    counts[id] = (counts[id] ?? 0) + 1
  }
  return counts
}

export function useHostTerminalCounts(): Record<string, number> {
  const tabs = useTabStore((s) => s.tabs)
  const access = useTerminalStore((s) => s.accessBySessionId)
  return useMemo(() => countHostTerminals(tabs, access), [tabs, access])
}

/** Ends the host's processes and closes its Tabs. Stops at the first one that cannot be ended. */
export async function closeHostTerminals(id: string): Promise<void> {
  for (const tab of tabsOfHost(useTabStore.getState().tabs, id)) {
    if (tab.terminal?.sessionId && !isTerminalFinalStatus(tab.terminal.status)) {
      const result = await window.cclinkStudio.terminal.terminatePty(tab.terminal.sessionId)
      const sessions = result.success ? [] : await window.cclinkStudio.terminal.listSessions()
      const live = sessions.find((item) => item.sessionId === tab.terminal!.sessionId)
      if (live && !isTerminalFinalStatus(live.status))
        throw new Error(result.error || '终端未能结束，请先手动关闭')
    }
    useTabStore.getState().closeTab(tab.id)
  }
}

/** After a window reload the processes are still running in main: show their Tabs again. */
export async function restoreHostTerminals(
  workspaceRef: WorkspaceRef,
  names: Record<string, string>,
): Promise<void> {
  const sessions = await window.cclinkStudio.terminal.listSessions()
  if (!sameWorkspaceIdentity(useWorkspaceStore.getState().activeWorkspaceRef, workspaceRef)) return
  const known = new Set(useTabStore.getState().tabs.map((tab) => tab.terminal?.sessionId))
  const lost = sessions.filter(
    (session: TerminalSessionSnapshot) =>
      sameWorkspaceIdentity(session.runtime.workspaceRef, workspaceRef) &&
      session.attachable &&
      !isTerminalFinalStatus(session.status) &&
      !session.codeBlockSource &&
      !known.has(session.sessionId) &&
      (session.runtime.hostId ?? LOCAL_HOST_ID) in names,
  )
  if (!lost.length) return
  const selected = useHostsStore.getState().selectedId
  for (const session of lost) {
    const id = session.runtime.hostId ?? LOCAL_HOST_ID
    selectHost(id, names[id]!)
    useTabStore.getState().openTab({
      ...buildTerminalTabDraftFromSession(session),
      title: terminalTitle(
        names[id]!,
        tabsOfHost(useTabStore.getState().tabs, id),
        id === LOCAL_HOST_ID,
      ),
    })
  }
  if (selected in names) selectHost(selected, names[selected]!)
}
