import { isWorkspaceFile } from '@shared/tab-workspace'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import type { WorkspaceStateSnapshot } from '@shared/ipc/workspace-state'
import { RECENTLY_CLOSED_SECTION } from '../features/tab-recovery/recently-closed-model'
import {
  scopeWorkspaceAgentSnapshot,
  scopeWorkspaceBrowserSnapshot,
  scopeWorkspaceEditorDraftSnapshot,
  scopeWorkspaceTabSnapshot,
} from './conversation-workspace'

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// Validate before activating, before any native view binding, and again when
// applying a projection refreshed by a late background Tab operation.
export function validateRestoreSource(
  snapshot: WorkspaceStateSnapshot | null,
  ref: WorkspaceRef,
  ownerKey?: string | null,
) {
  if (!snapshot) return
  const key = workspaceRefKey(ref)
  if (
    snapshot.version !== 1 ||
    snapshot.workspaceKey !== key ||
    (snapshot.workspacePath != null && snapshot.workspacePath !== key) ||
    (ownerKey !== undefined && snapshot.ownerKey !== ownerKey) ||
    !object(snapshot.sections)
  )
    throw Error('工作空间快照与目标项目或所有者不符，已暂停恢复')
  const { tabs, editorDrafts, agentConversations, browserTabs } = snapshot.sections
  if (
    (tabs != null && (!object(tabs) || !Array.isArray(tabs.tabs))) ||
    (editorDrafts != null &&
      (!object(editorDrafts) || (editorDrafts.files != null && !object(editorDrafts.files)))) ||
    (browserTabs != null &&
      (!object(browserTabs) || (browserTabs.tabs != null && !object(browserTabs.tabs)))) ||
    (agentConversations != null &&
      (!object(agentConversations) ||
        !object(agentConversations.conversations) ||
        !Array.isArray(agentConversations.conversationOrder)))
  )
    throw Error('工作空间快照损坏，已保留原件')
}

export function scopeFileTree(value: unknown, ref: WorkspaceRef) {
  const tree = object(value) ? value : {}
  const inside = (path: unknown) =>
    typeof path === 'string' &&
    ref.kind === 'local' &&
    (path === ref.path || isWorkspaceFile(path, ref.path))
  return {
    ...tree,
    expandedPaths: Array.isArray(tree.expandedPaths) ? tree.expandedPaths.filter(inside) : [],
    selectedPath: inside(tree.selectedPath) ? tree.selectedPath : null,
  }
}

export function prepareWorkspaceRestore(
  snapshot: WorkspaceStateSnapshot | null,
  ref: WorkspaceRef,
  ownerKey?: string | null,
) {
  validateRestoreSource(snapshot, ref, ownerKey)
  const sections = snapshot?.sections ?? {}
  const agent = scopeWorkspaceAgentSnapshot(
    sections.agentConversations ?? {
      conversations: {},
      conversationOrder: [],
      activeConversationId: null,
    },
    ref,
  )
  const tabs = scopeWorkspaceTabSnapshot(
    sections.tabs ?? { tabs: [], activeTabId: null },
    agent.conversationIdMap,
    ref,
  )
  const browser = scopeWorkspaceBrowserSnapshot(
    {
      ...(object(sections.browserTabs) ? sections.browserTabs : {}),
      ...(object(sections.browserBookmarks) ? sections.browserBookmarks : {}),
    },
    tabs,
  )
  const externalPaths = new Set<string>()
  if (object(tabs) && Array.isArray(tabs.tabs)) {
    for (const tab of tabs.tabs)
      if (object(tab) && tab.localExternal === true && typeof tab.filePath === 'string')
        externalPaths.add(tab.filePath)
  }
  const drafts = scopeWorkspaceEditorDraftSnapshot(
    sections.editorDrafts ?? { files: {} },
    ref,
    externalPaths,
  )
  const tree = scopeFileTree(sections.fileTree, ref)
  const selection = object(sections.agentConversations)
    ? sections.agentConversations.activeConversationId
    : undefined
  return {
    ref,
    sections,
    agent,
    tabs,
    browser,
    drafts,
    tree,
    selection,
    versions: snapshot?.conversationFiles?.versions,
    live: snapshot?.conversationFiles?.live,
    relocatedFromPaths: snapshot?.relocatedFromPaths,
  }
}

export interface WorkspaceRestoreSink {
  beginRestore: () => void
  endRestore: () => void
  hydrateLayout: (value: unknown) => void
  hydrateBrowserTabs: (value: ReturnType<typeof scopeWorkspaceBrowserSnapshot>) => void
  hydrateTabs: (value: unknown, ref: WorkspaceRef) => void
  hydrateRecentlyClosedTabs?: (value: unknown, ref: WorkspaceRef) => void
  hydrateEditorDrafts: (value: unknown) => void
  hydrateFileTree?: (value: unknown) => void
  hydrateAgentConversations: (
    value: unknown,
    options?: {
      workspaceRef?: WorkspaceRef
      merge?: boolean
      live?: boolean
      versions?: [string, string][]
      relocatedFromPaths?: string[]
    },
  ) => void
}

// Both boot and switch project an already scoped snapshot in this order.
// Never hold the persistence suppression flag over an asynchronous call.
export function applyWorkspaceRestore(
  plan: ReturnType<typeof prepareWorkspaceRestore>,
  sink: WorkspaceRestoreSink,
) {
  const { ref, sections, agent, tabs, browser, drafts, tree, versions, relocatedFromPaths } = plan
  sink.beginRestore()
  try {
    sink.hydrateLayout(sections.layout)
    sink.hydrateBrowserTabs(browser)
    sink.hydrateTabs(tabs, ref)
    sink.hydrateRecentlyClosedTabs?.(sections[RECENTLY_CLOSED_SECTION], ref)
    sink.hydrateEditorDrafts(drafts)
    sink.hydrateFileTree?.(tree)
    if (ref.kind !== 'remote')
      sink.hydrateAgentConversations(agent.value, {
        workspaceRef: ref,
        merge: true,
        ...(plan.live ? { live: true } : {}),
        ...(versions ? { versions } : {}),
        ...(relocatedFromPaths?.length ? { relocatedFromPaths } : {}),
      })
  } finally {
    sink.endRestore()
  }
}
