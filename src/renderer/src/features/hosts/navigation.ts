import { hostIdFromScope, hostScope } from '@shared/hosts'
import { useAppPageStore } from '../../stores/app-page-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { openFixedSpace } from '../workspace-open/fixed-spaces-store'
import { setSelectedHost } from './hosts-store'

/** Same activation path as the other fixed spaces; HostsRuntime then restores the host's Tabs. */
export async function openHostsWorkbench(): Promise<boolean> {
  if (!(await openFixedSpace('hosts'))) return false
  useAppPageStore.getState().showWorkbench({ restoreWorkspace: false })
  const ui = useUIStore.getState()
  ui.showPanel('workspace-home')
  ui.showAgentChat()
  return true
}

export const TRANSFER_SCOPE_ID = 'tool:file-transfer'
export const TRANSFER_TITLE = '⇄ 文件互传'
export function selectTransfer() {
  setSelectedHost(TRANSFER_SCOPE_ID)
  useTabStore.getState().selectScope(hostScope(TRANSFER_SCOPE_ID), TRANSFER_TITLE)
}

export function hostTabTitle(name: string): string {
  return name + ' · 概览'
}

/** Shows one host's Tabs. Terminals of other hosts stay in the store and keep running. */
export function selectHost(id: string, name: string): void {
  setSelectedHost(id)
  useTabStore.getState().selectScope(hostScope(id), hostTabTitle(name))
}

/** Host whose Tabs are on screen; undefined outside the hosts page. */
export function currentHostId(): string | undefined {
  return hostIdFromScope(useTabStore.getState().tabScope)
}

/** A status badge always leads to the overview, even if a terminal was last active. */
export async function openHostOverview(id: string, name: string) {
  if (!(await openHostsWorkbench())) return
  selectHost(id, name)
  const tabs = useTabStore.getState()
  const home = tabs.tabs.find((t) => t.tabScope === hostScope(id) && t.type === 'workspace-home')
  if (home) tabs.activateTab(home.id)
}
