import { terminalReason } from '../../features/workspace-open/project-tools'
import { isTerminalFinalStatus, type TerminalRuntimeRef } from '@shared/terminal'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCommandStore } from '../../stores/command-store'
import { resolveCurrentGroups } from '../../features/editor-groups/editor-groups-store'
import { getTerminalContextSurface } from '../../features/context-actions/terminal-context-surface'
import { getEditorContextSurface } from '../../features/context-actions/editor-context-surface'
import type { Tab } from '../../types'
import { buildTerminalTabDraft, isInteractiveTerminalRuntime } from '../../utils/terminal-tab'
import { recordTerminalLifecycleEvent } from '../../utils/terminal-lifecycle'

export function focusedTabs(): Tab[] {
  const groups = resolveCurrentGroups()
  return groups.split ? groups[groups.focused].tabs : groups.tabs
}

export function terminalAvailability() {
  const reason = terminalReason(useWorkspaceStore.getState())
  return reason ? { enabled: false, reason } : true
}

async function ensureTerminalAvailable() {
  const { activeWorkspaceRef: ref, generation, refreshRemoteStatus } = useWorkspaceStore.getState()
  if (ref.kind !== 'remote') return ref
  const id = useTabStore.getState().activeTabId
  if (ref.transport === 'cclink') await refreshRemoteStatus()
  const current = useWorkspaceStore.getState()
  if (
    current.generation !== generation ||
    ref !== current.activeWorkspaceRef ||
    useTabStore.getState().activeTabId !== id
  )
    throw new Error('已切换项目或标签，请重试')
  const reason = terminalReason(current)
  if (reason) throw new Error(reason)
  return ref
}

export async function newTerminal(from?: TerminalRuntimeRef) {
  const ref = await ensureTerminalAvailable()
  if (ref !== useWorkspaceStore.getState().activeWorkspaceRef) throw new Error('已切换项目，请重试')
  if (from && workspaceRefKey(from.workspaceRef) !== workspaceRefKey(ref))
    throw Error('终端记录不属于当前项目')
  const draft = buildTerminalTabDraft(ref)
  if (from?.cwd) draft.terminal.runtime.cwd = from.cwd
  useTabStore.getState().openTab(draft)
  const opened = useTabStore.getState().getActiveTab()
  if (opened?.terminal?.sessionId !== draft.terminal.sessionId)
    throw Error('终端未打开，项目或标签已切换')
  void recordTerminalLifecycleEvent(draft.terminal, 'created', 'Terminal Tab 已创建')
}

// Only MRU references. Session and tab lifetime remain with the terminal and tab stores.
let recent: string[] = []
export function trackRecentTabs(): () => void {
  const remember = () => {
    const { activeTabId, tabs } = useTabStore.getState()
    const ids = new Set(tabs.map((t) => t.id))
    recent = recent.filter((id) => id !== activeTabId && ids.has(id))
    if (activeTabId) recent.unshift(activeTabId)
  }
  remember()
  const off = useTabStore.subscribe((state, prev) => {
    if (state.activeTabId !== prev.activeTabId || state.tabs.length !== prev.tabs.length) remember()
  })
  const offWorkspace = useWorkspaceStore.subscribe((state, prev) => {
    if (state.generation !== prev.generation) recent = []
  })
  return () => {
    off()
    offWorkspace()
    recent = []
  }
}

export function cycleTab(delta: number) {
  const state = useTabStore.getState()
  const tabs = focusedTabs()
  const i = tabs.findIndex((t) => t.id === state.activeTabId)
  if (tabs.length > 1 && i >= 0) activate(tabs[(i + delta + tabs.length) % tabs.length])
}

function activate(tab: Tab) {
  useTabStore.getState().activateTab(tab.id)
  requestAnimationFrame(() => {
    if (useTabStore.getState().activeTabId !== tab.id) return
    if (tab.type === 'terminal' && tab.terminal?.sessionId)
      getTerminalContextSurface(tab.terminal.sessionId)?.focus?.()
    if (tab.type === 'editor') getEditorContextSurface(tab.id)?.focus?.()
  })
}

export async function focusRecentTerminal() {
  const current = useTabStore.getState().getActiveTab()
  const returning = current?.type === 'terminal'
  if (!returning) await ensureTerminalAvailable()
  const groups = resolveCurrentGroups()
  const here = groups.split ? groups[groups.focused].tabs : groups.tabs
  const other = groups.split ? groups[groups.focused === 'left' ? 'right' : 'left'].tabs : []
  const key = workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)
  const eligible = (t: Tab) =>
    returning
      ? t.type !== 'terminal' && t.type !== 'terminal-record'
      : t.type === 'terminal' &&
        !!t.terminal?.sessionId &&
        isInteractiveTerminalRuntime(t.terminal.runtime) &&
        !isTerminalFinalStatus(t.terminal.status) &&
        workspaceRefKey(t.terminal.runtime.workspaceRef) === key
  const latest = (tabs: Tab[]) =>
    recent.map((id) => tabs.find((t) => t.id === id)).find((t) => t && eligible(t))
  const target = returning
    ? latest([...here, ...other])
    : (latest(here) ?? here.find(eligible) ?? latest(other) ?? other.find(eligible))
  if (target) {
    activate(target)
    return
  }
  if (returning) throw new Error('没有可返回的内容标签')
  const result = await useCommandStore
    .getState()
    .executeCommand('terminal.newTab', { source: 'shortcut' })
  if (!result.ok) throw new Error(result.message)
}
