import { COLAB_HOST, COLAB_TITLE, colabEndpoint } from '@shared/colab-compute'
import { useMemo } from 'react'
import { hostIdFromScope, hostScope, LOCAL_HOST_ID } from '@shared/hosts'
import type { TerminalSessionSnapshot } from '@shared/ipc/terminal'
import { isTerminalFinalStatus } from '@shared/terminal'
import { remoteHostFromKey, sameWorkspaceIdentity, type WorkspaceRef } from '@shared/workspace-ref'
import type { Tab } from '../../types'
import { useAndroidStore } from '../../stores/android-store'
import { useTabStore } from '../../stores/tab-store'
import { isTerminalAccessEnded, useTerminalStore } from '../../stores/terminal-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import { isHostsWorkspace } from '../workspace-open/fixed-spaces-store'
import { ensureTerminalAvailable } from '../workspace-open/project-tools'
import { buildTerminalTabDraft, buildTerminalTabDraftFromSession } from '../../utils/terminal-tab'
import { recordTerminalLifecycleEvent } from '../../utils/terminal-lifecycle'
import { androidSerialFromHostId, currentRemoteHost } from './host-entries'
import { currentHostId, selectHost } from './navigation'
import { openHostDialog, useHostsStore } from './hosts-store'

function terminalTitle(name: string, tabs: Tab[], mode: 'local' | 'ssh' | 'android'): string {
  const suffix = mode === 'local' ? '终端' : mode === 'android' ? 'ADB Shell' : 'SSH'
  const base = `${name} · ${suffix}`
  const used = new Set(tabs.map((tab) => tab.title))
  if (!used.has(base)) return base
  let index = 2
  while (used.has(`${base} #${index}`)) index++
  return `${base} #${index}`
}

function tabsOfHost(tabs: Tab[], id: string): Tab[] {
  return tabs.filter((tab) => tab.type === 'terminal' && tab.tabScope === hostScope(id))
}

/** Opens a Tab in the shared local terminal; main turns the host id into the ssh or adb shell command. */
export async function openHostTerminal(
  id: string,
  name: string,
  colab?: { endpoint: string; name: string },
): Promise<void> {
  const local = id === LOCAL_HOST_ID
  const androidSerial = androidSerialFromHostId(id)
  if (androidSerial) {
    const android = useAndroidStore.getState()
    if (android.adbAvailable === false) throw new Error('未检测到本机 adb，无法打开 ADB Shell')
    const online = android.physicalDevices.some(
      (device) => device.serial === androidSerial && device.state === 'device',
    )
    if (!online) throw new Error('该 Android 设备未在线或未授权，无法打开 ADB Shell')
  } else if (
    !(id === COLAB_HOST && colab) &&
    !local &&
    !useHostsStore.getState().snapshot?.hosts.some((host) => host.id === id)
  ) {
    throw new Error('这台主机还没有 SSH 信息')
  }
  const ref = await ensureTerminalAvailable()
  if (!isHostsWorkspace(ref)) throw new Error('已离开主机页，请重试')
  if (colab && (currentHostId() !== COLAB_HOST || id !== COLAB_HOST))
    throw Error('已离开 Colab 主机')
  selectHost(id, name)
  const draft = buildTerminalTabDraft(ref)
  if (!local)
    draft.terminal.runtime = {
      ...draft.terminal.runtime,
      hostId: colab ? 'colab:' + colab.endpoint : id,
    }
  draft.title = terminalTitle(
    colab?.name ?? name,
    tabsOfHost(useTabStore.getState().tabs, id),
    local ? 'local' : androidSerial ? 'android' : 'ssh',
  )
  useTabStore.getState().openTab(draft)
  if (useTabStore.getState().getActiveTab()?.terminal?.sessionId !== draft.terminal.sessionId)
    throw new Error('终端未打开，主机或标签已切换')
  void recordTerminalLifecycleEvent(draft.terminal, 'created', 'Terminal Tab 已创建')
}

export async function openCurrentHostTerminal(connect = true): Promise<void> {
  const id = currentHostId()
  if (id === undefined) throw new Error('请先选择主机')
  const remote = currentRemoteHost(id)
  const link = remoteHostFromKey(id)
  if (remote && link) {
    const workspace = captureActiveWorkspaceTarget()
    let address: string | undefined
    try {
      address = (await window.cclinkStudio.remoteDesktop.hostTarget(id)).candidates[0]
    } catch {
      // Address lookup is optional. The user can enter it in the SSH dialog.
    }
    if (!isWorkspaceTargetCurrent(workspace) || currentHostId() !== id) return
    openHostDialog({
      kind: 'add',
      name: remote.hostName,
      address,
      connect,
      links: { [link.transport]: link.endpointId },
    })
    return
  }
  const androidSerial = androidSerialFromHostId(id)
  if (androidSerial) {
    const android = useAndroidStore.getState()
    const known = android.knownDevices.find((item) => item.address === androidSerial)
    const live = android.physicalDevices.find((item) => item.serial === androidSerial)
    await openHostTerminal(id, known?.name || live?.model || androidSerial)
    return
  }
  await openHostTerminal(id, id === LOCAL_HOST_ID ? '本机' : (remote?.hostName ?? ''))
}

type Access = ReturnType<typeof useTerminalStore.getState>['accessBySessionId']

export function runningTerminalHost(tab: Tab, access: Access) {
  if (
    tab.type !== 'terminal' ||
    !tab.terminal ||
    isTerminalFinalStatus(tab.terminal.status) ||
    isTerminalAccessEnded(access[tab.terminal.sessionId ?? ''])
  )
    return
  return hostIdFromScope(tab.tabScope)
}

/** Terminals per host that still have a process. Ended ones keep their Tab but do not count. */
export function countHostTerminals(tabs: Tab[], access: Access): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const tab of tabs) {
    const id = runningTerminalHost(tab, access)
    if (id === undefined) continue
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
  const tabs = tabsOfHost(useTabStore.getState().tabs, id)
  if (id === COLAB_HOST) {
    const { closeTabsWithDraftPolicy } = await import('../../utils/close-tab')
    if (!(await closeTabsWithDraftPolicy(tabs.map((tab) => tab.id))))
      throw Error('Colab 终端未全部关闭')
    return
  }
  for (const tab of tabs) {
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
  const scopeId = (session: TerminalSessionSnapshot) =>
    colabEndpoint(session.runtime.hostId) ? COLAB_HOST : (session.runtime.hostId ?? LOCAL_HOST_ID)
  if (window.cclinkStudio.colab) names = { ...names, [COLAB_HOST]: COLAB_TITLE }
  const lost = sessions.filter(
    (session: TerminalSessionSnapshot) =>
      sameWorkspaceIdentity(session.runtime.workspaceRef, workspaceRef) &&
      session.attachable &&
      !isTerminalFinalStatus(session.status) &&
      !session.codeBlockSource &&
      !known.has(session.sessionId) &&
      scopeId(session) in names,
  )
  if (!lost.length) return
  const selected = useHostsStore.getState().selectedId
  for (const session of lost) {
    const id = scopeId(session)
    selectHost(id, names[id]!)
    useTabStore.getState().openTab({
      ...buildTerminalTabDraftFromSession(session),
      title: terminalTitle(
        colabEndpoint(session.runtime.hostId) ?? names[id]!,
        tabsOfHost(useTabStore.getState().tabs, id),
        id === LOCAL_HOST_ID ? 'local' : id.startsWith('android:') ? 'android' : 'ssh',
      ),
    })
  }
  if (selected in names) selectHost(selected, names[selected]!)
}
