import { sep } from 'path'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function rebaseLocalPath(value: string, fromRoot: string, toRoot: string): string {
  if (!fromRoot || fromRoot === toRoot) return value
  if (value === fromRoot) return toRoot
  if (value.startsWith(fromRoot + sep)) return toRoot + value.slice(fromRoot.length)
  if (sep !== '/' && value.startsWith(fromRoot + '/')) return toRoot + value.slice(fromRoot.length)
  return value
}

function rebaseLocalWorkspaceRef(
  value: unknown,
  fromRoot: string,
  toRoot: string,
): Record<string, unknown> | null {
  if (!isPlainObject(value)) return null
  if (value.kind !== 'local' || value.path !== fromRoot) return null
  return { ...value, path: toRoot }
}

function rebaseTabsSection(value: unknown, fromRoot: string, toRoot: string): unknown {
  if (!isPlainObject(value) || !Array.isArray(value.tabs)) return value
  let changed = false
  const tabs = value.tabs.map((rawTab) => {
    if (!isPlainObject(rawTab)) return rawTab
    const nextRef = rebaseLocalWorkspaceRef(rawTab.workspaceRef, fromRoot, toRoot)
    const nextFilePath =
      typeof rawTab.filePath === 'string'
        ? rebaseLocalPath(rawTab.filePath, fromRoot, toRoot)
        : rawTab.filePath
    let nextConversation = rawTab.conversation
    if (isPlainObject(rawTab.conversation) && isPlainObject(rawTab.conversation.runtime)) {
      const convRef = rebaseLocalWorkspaceRef(
        rawTab.conversation.runtime.workspaceRef,
        fromRoot,
        toRoot,
      )
      if (convRef) {
        nextConversation = {
          ...rawTab.conversation,
          runtime: { ...rawTab.conversation.runtime, workspaceRef: convRef },
        }
      }
    }
    let nextTerminal = rawTab.terminal
    if (isPlainObject(rawTab.terminal) && typeof rawTab.terminal.cwd === 'string') {
      const nextCwd = rebaseLocalPath(rawTab.terminal.cwd, fromRoot, toRoot)
      if (nextCwd !== rawTab.terminal.cwd) {
        nextTerminal = { ...rawTab.terminal, cwd: nextCwd }
      }
    }
    if (
      !nextRef &&
      nextFilePath === rawTab.filePath &&
      nextConversation === rawTab.conversation &&
      nextTerminal === rawTab.terminal
    ) {
      return rawTab
    }
    changed = true
    return {
      ...rawTab,
      ...(nextRef ? { workspaceRef: nextRef } : {}),
      ...(nextFilePath !== rawTab.filePath ? { filePath: nextFilePath } : {}),
      ...(nextConversation !== rawTab.conversation ? { conversation: nextConversation } : {}),
      ...(nextTerminal !== rawTab.terminal ? { terminal: nextTerminal } : {}),
    }
  })
  return changed ? { ...value, tabs } : value
}

function rebaseFileTreeSection(value: unknown, fromRoot: string, toRoot: string): unknown {
  if (!isPlainObject(value)) return value
  let changed = false
  let expandedPaths = value.expandedPaths
  if (Array.isArray(value.expandedPaths)) {
    const currentExpanded = value.expandedPaths
    const next = currentExpanded.map((entry) =>
      typeof entry === 'string' ? rebaseLocalPath(entry, fromRoot, toRoot) : entry,
    )
    if (next.some((entry, index) => entry !== currentExpanded[index])) {
      expandedPaths = next
      changed = true
    }
  }
  let selectedPath = value.selectedPath
  if (typeof value.selectedPath === 'string') {
    const next = rebaseLocalPath(value.selectedPath, fromRoot, toRoot)
    if (next !== value.selectedPath) {
      selectedPath = next
      changed = true
    }
  }
  return changed ? { ...value, expandedPaths, selectedPath } : value
}

function rebaseEditorDraftsSection(value: unknown, fromRoot: string, toRoot: string): unknown {
  if (!isPlainObject(value)) return value
  let changed = false
  let files = value.files
  if (isPlainObject(value.files)) {
    const nextFiles: Record<string, unknown> = {}
    let filesChanged = false
    for (const [key, entry] of Object.entries(value.files)) {
      const nextKey = key.startsWith('virtual:') ? key : rebaseLocalPath(key, fromRoot, toRoot)
      let nextEntry = entry
      if (isPlainObject(entry) && typeof entry.path === 'string') {
        const nextPath = rebaseLocalPath(entry.path, fromRoot, toRoot)
        if (nextPath !== entry.path) nextEntry = { ...entry, path: nextPath }
      }
      if (nextKey !== key || nextEntry !== entry) filesChanged = true
      nextFiles[nextKey] = nextEntry
    }
    if (filesChanged) {
      files = nextFiles
      changed = true
    }
  }
  let markdownViewStates = value.markdownViewStates
  if (isPlainObject(value.markdownViewStates)) {
    const nextViews: Record<string, unknown> = {}
    let viewsChanged = false
    for (const [key, entry] of Object.entries(value.markdownViewStates)) {
      const nextKey = key.startsWith('virtual:') ? key : rebaseLocalPath(key, fromRoot, toRoot)
      if (nextKey !== key) viewsChanged = true
      nextViews[nextKey] = entry
    }
    if (viewsChanged) {
      markdownViewStates = nextViews
      changed = true
    }
  }
  return changed ? { ...value, files, markdownViewStates } : value
}

/**
 * Rebase project-scoped sections (tabs, fileTree, editorDrafts) when a verified
 * local project directory has been moved or renamed on disk.
 */
export function rebaseMovedProjectSections(
  sections: Record<string, unknown>,
  fromRoot: string,
  toRoot: string,
): Record<string, unknown> {
  if (!fromRoot || fromRoot === toRoot) return sections
  const nextTabs =
    sections.tabs !== undefined ? rebaseTabsSection(sections.tabs, fromRoot, toRoot) : undefined
  const nextFileTree =
    sections.fileTree !== undefined
      ? rebaseFileTreeSection(sections.fileTree, fromRoot, toRoot)
      : undefined
  const nextEditorDrafts =
    sections.editorDrafts !== undefined
      ? rebaseEditorDraftsSection(sections.editorDrafts, fromRoot, toRoot)
      : undefined
  if (
    nextTabs === sections.tabs &&
    nextFileTree === sections.fileTree &&
    nextEditorDrafts === sections.editorDrafts
  ) {
    return sections
  }
  return {
    ...sections,
    ...(nextTabs !== undefined ? { tabs: nextTabs } : {}),
    ...(nextFileTree !== undefined ? { fileTree: nextFileTree } : {}),
    ...(nextEditorDrafts !== undefined ? { editorDrafts: nextEditorDrafts } : {}),
  }
}

export interface AssembledConversationsLike {
  schemaVersion?: number
  conversations: Record<string, Record<string, unknown>>
  conversationOrder: string[]
  activeConversationId: string | null
}

/**
 * Rebase verified project-side conversations (already matched to this directory's
 * projectId) whose local workspaceRef still points at the project's previous path.
 */
export function rebaseProjectConversations<T extends AssembledConversationsLike>(
  assembled: T,
  workspacePath: string,
): { assembled: T; relocatedFromPaths: string[]; rebasedIds: string[] } {
  const relocatedFromPaths = new Set<string>()
  const rebasedIds: string[] = []
  const conversations: Record<string, Record<string, unknown>> = {}
  for (const [id, conv] of Object.entries(assembled.conversations)) {
    const runtime = isPlainObject(conv.runtime) ? conv.runtime : null
    const ref = runtime && isPlainObject(runtime.workspaceRef) ? runtime.workspaceRef : null
    if (
      runtime &&
      ref &&
      ref.kind === 'local' &&
      typeof ref.path === 'string' &&
      ref.path &&
      ref.path !== workspacePath
    ) {
      relocatedFromPaths.add(ref.path)
      rebasedIds.push(id)
      conversations[id] = {
        ...conv,
        runtime: {
          ...runtime,
          workspaceRef: { ...ref, path: workspacePath },
        },
      }
    } else {
      conversations[id] = conv
    }
  }
  return {
    assembled: rebasedIds.length > 0 ? { ...assembled, conversations } : assembled,
    relocatedFromPaths: Array.from(relocatedFromPaths),
    rebasedIds,
  }
}
