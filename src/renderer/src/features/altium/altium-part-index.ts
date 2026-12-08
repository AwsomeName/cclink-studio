import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { isAltiumFileExtension } from '@shared/file-types'
import { ALTIUM_INDEX_CACHE_LIMIT, type AltiumIndexedDocument } from '@shared/ipc/altium'
import { workspaceRefKey } from '@shared/workspace-ref'
import {
  readOpenAltiumTabDrawing,
  subscribeAltiumViewMemory,
} from '../../components/workbench/altium-view-memory'
import { useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { AgentMessage, AgentMountedResource, Tab } from '../../types'
import {
  EMPTY_DRAWING_PART_CATALOG,
  buildDrawingPartCatalog,
  type DrawingPartCatalog,
  type PartRankingContext,
} from './altium-part-matcher'

function extensionOf(filePath: string | undefined): string {
  if (!filePath) return ''
  const name = filePath.split('/').pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot).toLowerCase() : ''
}

export function isAltiumDrawingPath(filePath: string | undefined): boolean {
  const ext = extensionOf(filePath)
  return ext === '.schdoc' || ext === '.pcbdoc'
}

export function isAltiumIndexableFilePath(filePath: string | undefined): boolean {
  return isAltiumFileExtension(extensionOf(filePath))
}

function isLocalAbsolutePath(candidate: string | undefined | null): candidate is string {
  return Boolean(
    candidate &&
    !candidate.startsWith('virtual:') &&
    !candidate.startsWith('remote:') &&
    (candidate.startsWith('/') || /^[a-z]:[\\/]/iu.test(candidate)),
  )
}

const KNOWN_EXTENSIONLESS_NON_DIRS = new Set([
  'dockerfile',
  'gemfile',
  'license',
  'makefile',
  'notice',
  'procfile',
  'rakefile',
  'readme',
])

export function extractIndexableRootsFromResources(resources: readonly AgentMountedResource[]): {
  roots: string[]
  directFiles: Set<string>
} {
  const roots = new Set<string>()
  const directFiles = new Set<string>()

  for (const resource of resources) {
    if (resource.kind === 'file') {
      const path = resource.ref?.path
      if (!isLocalAbsolutePath(path)) continue
      if (isAltiumIndexableFilePath(path)) {
        roots.add(path)
        if (isAltiumDrawingPath(path)) directFiles.add(path)
      } else if (extensionOf(path) === '') {
        // Selecting a folder in the file tree and mounting via `@` produces `kind: 'file'`
        // with an extensionless directory path; main-process AltiumPartIndexer safely verifies stat.isDirectory().
        const base = (path.split('/').pop() ?? '').toLowerCase()
        if (base && !base.startsWith('.') && !KNOWN_EXTENSIONLESS_NON_DIRS.has(base)) {
          roots.add(path)
        }
      }
      continue
    }
    if (resource.kind === 'folder') {
      const path = resource.ref?.path
      if (isLocalAbsolutePath(path)) roots.add(path)
      continue
    }
    if (resource.kind === 'project') {
      const path = resource.ref?.path ?? resource.ref?.workspaceKey
      if (isLocalAbsolutePath(path)) roots.add(path)
      continue
    }
  }

  return { roots: [...roots], directFiles }
}

export function collectMessageAffinityPaths(
  messages: readonly AgentMessage[],
  messageId: string,
): string[] {
  const index = messages.findIndex((item) => item.id === messageId)
  if (index < 0) return []
  const target = messages[index]
  const extract = (resources: readonly AgentMountedResource[] | undefined): string[] => {
    if (!resources || resources.length === 0) return []
    const paths: string[] = []
    for (const res of resources) {
      const p = res.kind === 'project' ? (res.ref?.path ?? res.ref?.workspaceKey) : res.ref?.path
      if (isLocalAbsolutePath(p)) paths.push(p)
    }
    return paths
  }
  const own = extract(target.resources)
  if (own.length > 0) return own
  // Assistant replies belong to the immediately preceding user message's mounted resources snapshot.
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const prev = messages[cursor]
    if (prev.role === 'user') {
      return extract(prev.resources)
    }
  }
  return []
}

// ─── Disposable Renderer Background Index Store (Workspace-Scoped) ───

interface RendererIndexState {
  workspaceKey: string | null
  documentsByPath: Map<string, AltiumIndexedDocument>
  invalidatedPaths: Set<string>
  pathsByRootSet: Map<string, string[]>
  pendingByRootSet: Map<string, symbol>
  revision: number
}

const state: RendererIndexState = {
  workspaceKey: null,
  documentsByPath: new Map(),
  invalidatedPaths: new Set(),
  pathsByRootSet: new Map(),
  pendingByRootSet: new Map(),
  revision: 0,
}

const listeners = new Set<() => void>()

function emit(): void {
  state.revision++
  for (const listener of listeners) listener()
}

function subscribeIndexStore(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getIndexRevision(): number {
  return state.revision
}

function ensureWorkspaceScope(workspaceKey: string | null): void {
  if (state.workspaceKey === workspaceKey) return
  state.workspaceKey = workspaceKey
  state.documentsByPath.clear()
  state.invalidatedPaths.clear()
  state.pathsByRootSet.clear()
  state.pendingByRootSet.clear()
}

// Automatically clear cached projections when active workspace switches.
useWorkspaceStore.subscribe((next, prev) => {
  const nextKey = workspaceRefKey(next.activeWorkspaceRef)
  const prevKey = workspaceRefKey(prev.activeWorkspaceRef)
  if (nextKey !== prevKey) {
    ensureWorkspaceScope(nextKey)
    emit()
  }
})

export function invalidateAltiumIndexedFile(filePath: string): void {
  const removed = state.documentsByPath.delete(filePath)
  state.invalidatedPaths.add(filePath)
  if (removed) emit()
}

export async function requestAltiumRootsIndex(
  workspaceKey: string | null,
  roots: readonly string[],
  forceRefresh = false,
): Promise<void> {
  if (!workspaceKey || !isLocalAbsolutePath(workspaceKey) || roots.length === 0) return
  const altiumApi = (
    window as unknown as {
      cclinkStudio?: { altium?: { indexParts?: typeof window.cclinkStudio.altium.indexParts } }
    }
  ).cclinkStudio?.altium
  if (typeof altiumApi?.indexParts !== 'function') return

  ensureWorkspaceScope(workspaceKey)
  const sortedRoots = [...new Set(roots)].sort()
  const requestKey = JSON.stringify(sortedRoots)
  if (!forceRefresh) {
    const paths = state.pathsByRootSet.get(requestKey)
    if (
      state.pendingByRootSet.has(requestKey) ||
      paths?.every((path) => state.documentsByPath.has(path))
    ) {
      return
    }
  }

  const request = Symbol()
  state.pendingByRootSet.set(requestKey, request)
  try {
    const response = await altiumApi.indexParts({
      roots: sortedRoots,
      ...(forceRefresh ? { forceRefresh: true } : {}),
    })
    if (state.pendingByRootSet.get(requestKey) !== request) return
    for (const skipped of response.skipped) {
      if (skipped.reason === 'missing' || skipped.reason === 'outside-workspace') {
        state.documentsByPath.delete(skipped.path)
      }
    }
    for (const doc of response.documents) {
      state.invalidatedPaths.delete(doc.path)
      state.documentsByPath.delete(doc.path)
      state.documentsByPath.set(doc.path, doc)
      while (state.documentsByPath.size > ALTIUM_INDEX_CACHE_LIMIT) {
        const oldest = state.documentsByPath.keys().next().value
        if (oldest === undefined) break
        state.documentsByPath.delete(oldest)
      }
    }
    state.pathsByRootSet.delete(requestKey)
    state.pathsByRootSet.set(
      requestKey,
      response.documents.map((doc) => doc.path),
    )
    if (state.pathsByRootSet.size > ALTIUM_INDEX_CACHE_LIMIT) {
      const oldest = state.pathsByRootSet.keys().next().value
      if (oldest !== undefined) state.pathsByRootSet.delete(oldest)
    }
    emit()
  } catch {
    // Degrade silently in background indexing; explicit clicks still report clear errors.
  } finally {
    if (state.pendingByRootSet.get(requestKey) === request) {
      state.pendingByRootSet.delete(requestKey)
    }
  }
}

export function resetAltiumPartIndexForTests(): void {
  state.workspaceKey = null
  state.documentsByPath.clear()
  state.invalidatedPaths.clear()
  state.pathsByRootSet.clear()
  state.pendingByRootSet.clear()
  emit()
}

function workspaceOpenAltiumTabs(tabs: readonly Tab[], workspaceKey: string | null): Tab[] {
  if (!workspaceKey) return []
  return tabs.filter(
    (tab) =>
      tab.type === 'file-preview' &&
      Boolean(tab.filePath) &&
      isAltiumDrawingPath(tab.filePath) &&
      (!tab.workspaceRef || workspaceRefKey(tab.workspaceRef) === workspaceKey),
  )
}

export interface ConversationAltiumPartEnv {
  catalog: DrawingPartCatalog
  rankingContext: PartRankingContext
}

const EMPTY_ENV: ConversationAltiumPartEnv = {
  catalog: EMPTY_DRAWING_PART_CATALOG,
  rankingContext: {},
}

/**
 * Aggregates the grounded Altium component catalog for an assistant message.
 * When no Altium tabs are open and no local resources are mounted, performs zero IPC and returns an empty catalog.
 */
export function useConversationAltiumPartEnv(input: {
  conversationId: string
  workspaceKey: string | null
  messageId: string
  enabled: boolean
}): ConversationAltiumPartEnv {
  const { conversationId, workspaceKey, messageId, enabled } = input
  const activeWorkspaceKey = useWorkspaceStore((s) => workspaceRefKey(s.activeWorkspaceRef))
  const effectiveWorkspaceKey = workspaceKey ?? activeWorkspaceKey
  const isActiveLocalWorkspace =
    enabled &&
    Boolean(effectiveWorkspaceKey) &&
    effectiveWorkspaceKey === activeWorkspaceKey &&
    isLocalAbsolutePath(effectiveWorkspaceKey)

  const tabs = useTabStore((s) => (isActiveLocalWorkspace ? s.tabs : undefined))
  const activeTabId = useTabStore((s) => (isActiveLocalWorkspace ? s.activeTabId : null))
  const conversation = useAgentStore((s) =>
    isActiveLocalWorkspace ? s.conversations[conversationId] : undefined,
  )

  // Subscribe to actual view memory updates via counter snapshot.
  const liveViewTick = useSyncExternalStore(
    subscribeAltiumViewMemory,
    getViewMemorySnapshotTick,
    () => 0,
  )
  const indexRevision = useSyncExternalStore(subscribeIndexStore, getIndexRevision, () => 0)

  const openAltiumTabs = useMemo(
    () =>
      isActiveLocalWorkspace && tabs ? workspaceOpenAltiumTabs(tabs, effectiveWorkspaceKey) : [],
    [isActiveLocalWorkspace, tabs, effectiveWorkspaceKey],
  )

  const mountedExtract = useMemo(() => {
    if (!isActiveLocalWorkspace || !conversation) {
      return { roots: [] as string[], directFiles: new Set<string>() }
    }
    return extractIndexableRootsFromResources(conversation.mountedResources)
  }, [isActiveLocalWorkspace, conversation?.mountedResources])

  const rootsToIndex = useMemo(() => {
    if (!isActiveLocalWorkspace) return []
    const needed = new Set<string>(mountedExtract.roots)
    for (const tab of openAltiumTabs) {
      if (!tab.filePath) continue
      const inMemory = readOpenAltiumTabDrawing(tab.id, tab.filePath)
      if (!inMemory?.board) {
        needed.add(tab.filePath)
      } else if (needed.has(tab.filePath)) {
        // Already loaded in view memory; skip redundant IPC for this single file!
        needed.delete(tab.filePath)
      }
    }
    return [...needed].sort()
  }, [isActiveLocalWorkspace, mountedExtract.roots, openAltiumTabs, liveViewTick])

  useEffect(() => {
    if (!isActiveLocalWorkspace || rootsToIndex.length === 0) return
    const timer = setTimeout(() => {
      void requestAltiumRootsIndex(effectiveWorkspaceKey, rootsToIndex)
    }, 60)
    return () => clearTimeout(timer)
  }, [isActiveLocalWorkspace, effectiveWorkspaceKey, rootsToIndex])

  const catalog = useMemo(() => {
    if (!isActiveLocalWorkspace) return EMPTY_DRAWING_PART_CATALOG
    if (openAltiumTabs.length === 0 && state.documentsByPath.size === 0) {
      return EMPTY_DRAWING_PART_CATALOG
    }

    const mergedByPath = new Map<
      string,
      {
        source: {
          path: string
          fileName: string
          documentKind: 'schematic' | 'pcb'
          isOpenTab: boolean
          openTabRank?: number
          isDirectlyMountedFile: boolean
          projectPath?: string
          projectOrder?: number
        }
        parts: ReadonlyArray<{
          designator: string
          comment?: string
          footprint?: string
          side: 'top' | 'bottom' | 'unknown'
          partId?: number
          partCount?: number
        }>
        pinNames?: readonly string[]
      }
    >()

    // 1. Background lightweight indexed documents
    for (const docPath of state.pathsByRootSet.get(JSON.stringify(rootsToIndex)) ?? []) {
      const doc = state.documentsByPath.get(docPath)
      if (!doc || state.invalidatedPaths.has(docPath)) continue
      mergedByPath.set(docPath, {
        source: {
          path: doc.path,
          fileName: doc.fileName,
          documentKind: doc.documentKind,
          isOpenTab: false,
          isDirectlyMountedFile: mountedExtract.directFiles.has(doc.path),
          projectPath: doc.projectPath,
          projectOrder: doc.projectOrder,
        },
        parts: doc.parts,
        pinNames: doc.pinNames,
      })
    }

    // 2. Open tabs override with live `altium-view-memory` projection (zero-IPC authoritative source)
    openAltiumTabs.forEach((tab, tabIndex) => {
      const filePath = tab.filePath!
      if (state.invalidatedPaths.has(filePath)) return
      const openRank = tab.id === activeTabId ? 0 : tabIndex + 1
      const memoryDrawing = readOpenAltiumTabDrawing(tab.id, filePath)
      const existing = mergedByPath.get(filePath)
      if (memoryDrawing?.board) {
        const indexed = state.documentsByPath.get(filePath)
        const livePins = new Set<string>(indexed?.pinNames ?? [])
        for (const textEntry of memoryDrawing.texts ?? []) {
          if (
            textEntry.owner?.kind === 'component' &&
            textEntry.owner.role === 'pin' &&
            textEntry.text
          ) {
            livePins.add(textEntry.text.replace(/\\/g, '').trim())
          }
        }
        for (const net of memoryDrawing.nets ?? []) {
          for (const pin of net.pins) {
            if (pin.name) livePins.add(pin.name.replace(/\\/g, '').trim())
          }
        }
        // Keep proven cross-sheet suffixes when the live preview takes over from the index.
        const units = new Map(
          indexed?.parts.filter((part) => part.partId).map((part) => [part.designator, part]),
        )
        const parts = units.size
          ? memoryDrawing.board.components.map((part) => {
              const unit = units.get(part.designator)
              return unit ? { ...part, partId: unit.partId, partCount: unit.partCount } : part
            })
          : memoryDrawing.board.components
        mergedByPath.set(filePath, {
          source: {
            path: filePath,
            fileName: memoryDrawing.fileName,
            documentKind: memoryDrawing.documentKind,
            isOpenTab: true,
            openTabRank: openRank,
            isDirectlyMountedFile: mountedExtract.directFiles.has(filePath),
            projectPath: existing?.source.projectPath,
            projectOrder: existing?.source.projectOrder,
          },
          parts,
          pinNames: [...livePins],
        })
      } else if (existing) {
        mergedByPath.set(filePath, {
          ...existing,
          source: {
            ...existing.source,
            isOpenTab: true,
            openTabRank: openRank,
          },
        })
      }
    })

    return buildDrawingPartCatalog([...mergedByPath.values()])
  }, [
    isActiveLocalWorkspace,
    effectiveWorkspaceKey,
    openAltiumTabs,
    activeTabId,
    mountedExtract.directFiles,
    rootsToIndex,
    liveViewTick,
    indexRevision,
  ])

  const rankingContext = useMemo<PartRankingContext>(() => {
    if (!isActiveLocalWorkspace || catalog.totalParts === 0) return {}
    const activeTab = openAltiumTabs.find((tab) => tab.id === activeTabId)
    const openDrawingPaths = openAltiumTabs
      .map((tab) => tab.filePath)
      .filter((p): p is string => Boolean(p))
    const messageResourcePaths = conversation
      ? collectMessageAffinityPaths(conversation.messages, messageId)
      : []
    return {
      activeDrawingPath: activeTab?.filePath ?? null,
      openDrawingPaths,
      messageResourcePaths,
    }
  }, [
    isActiveLocalWorkspace,
    catalog.totalParts,
    openAltiumTabs,
    activeTabId,
    conversation,
    messageId,
  ])

  if (!isActiveLocalWorkspace || catalog.totalParts === 0) return EMPTY_ENV
  return { catalog, rankingContext }
}

let viewMemoryTick = 0
subscribeAltiumViewMemory(() => {
  viewMemoryTick++
})
function getViewMemorySnapshotTick(): number {
  return viewMemoryTick
}
