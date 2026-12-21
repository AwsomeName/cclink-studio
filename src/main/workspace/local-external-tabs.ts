import { inspectLocalContent, checkLocalAvailability } from '../fs/inspect-local-file'
import { fileFormat } from '../../shared/file-types'
import {
  getTabTypeForFile,
  isCurrentProjectFile,
  localFallback,
  registeredFileRoot,
} from '../../shared/local-open'
import { isAbsolute } from 'node:path'
import { stat } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { WorkspaceStateSnapshot } from '../../shared/ipc/workspace-state'
import { tabMatchesWorkspace } from '../../shared/tab-workspace'

type Fields = Record<string, unknown>
export interface LocalExternalTabs {
  tabs?: { items: { index: number; tab: Fields }[]; activeTabId?: string }
  browserTabs?: Fields
  editorDrafts?: Record<string, Fields>
  recentlyClosedTabs?: Fields[]
}

const object = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v)
const external = (tab: unknown) =>
  object(tab) &&
  (tab.localExternal === true || tab.type === 'folder-browser' || tab.tabType === 'folder-browser')

/** Split before project persistence, even when tab, browser and draft deltas arrive out of order. */
export function splitLocalSection(
  section: string,
  value: unknown,
  key: string | null,
  previous: LocalExternalTabs,
  roots: string[],
): { value: unknown; local: LocalExternalTabs } | undefined {
  if (!object(value)) return
  const local = { ...previous }
  const externalFiles = new Set(previous.tabs?.items.map(({ tab }) => tab.filePath))
  const outside = (path: string) => {
    if (!isAbsolute(path)) return false
    return (
      externalFiles.has(path) || !isCurrentProjectFile(path, key, registeredFileRoot(path, roots))
    )
  }
  if (section === 'tabs' && Array.isArray(value.tabs)) {
    const items = value.tabs.flatMap((tab, index) => (external(tab) ? [{ index, tab }] : []))
    delete local.tabs
    if (items.length) {
      const tabs = value.tabs.filter((tab) => !external(tab))
      const active = value.activeTabId
      const selected = items.some(({ tab }) => tab.id === active)
      local.tabs = { items, ...(selected ? { activeTabId: value.activeTabId as string } : {}) }
      value = { ...value, tabs, activeTabId: selected ? (tabs[0]?.id ?? null) : value.activeTabId }
    }
  } else if (section === 'browserTabs' && object(value.tabs)) {
    const tabs = { ...value.tabs }
    delete local.browserTabs
    for (const [id, projection] of Object.entries(tabs)) {
      if (!object(projection)) continue
      const urls = [
        projection.url,
        ...(Array.isArray(projection.history) ? projection.history : []),
      ]
      if (
        !local.tabs?.items.some(({ tab }) => tab.id === id) &&
        !urls.some((url) => {
          if (typeof url !== 'string' || !url.startsWith('file:')) return false
          try {
            return outside(fileURLToPath(url))
          } catch {
            return true
          }
        })
      )
        continue
      ;(local.browserTabs ??= {})[id] = projection
      delete tabs[id]
    }
    value = { ...value, tabs }
  } else if (section === 'editorDrafts') {
    const drafts = { ...value }
    delete local.editorDrafts
    for (const field of ['files', 'markdownViewStates']) {
      const entries = drafts[field]
      if (!object(entries)) continue
      const paths = Object.keys(entries).filter(outside)
      if (!paths.length) continue
      const kept = { ...entries }
      const privateEntries: Fields = {}
      for (const path of paths) {
        privateEntries[path] = entries[path]
        delete kept[path]
      }
      ;(local.editorDrafts ??= {})[field] = privateEntries
      drafts[field] = kept
    }
    value = drafts
  } else if (section === 'recentlyClosedTabs' && Array.isArray(value.batches)) {
    // Preserve mixed close-others batches as a unit for undo.
    const privateBatch = (batch: unknown) =>
      object(batch) && Array.isArray(batch.entries) && batch.entries.some(external)
    delete local.recentlyClosedTabs
    const batches = value.batches.filter(privateBatch)
    if (batches.length) {
      local.recentlyClosedTabs = batches
      value = { ...value, batches: value.batches.filter((batch) => !privateBatch(batch)) }
    }
  } else return
  return { value, local }
}

/** Projection only. Never mutate the snapshot used by subsequent project writes. */
export async function mergeLocalSections(
  snapshot: WorkspaceStateSnapshot,
  local: LocalExternalTabs | undefined,
  check: (path: string) => Promise<string>,
  roots: string[],
): Promise<WorkspaceStateSnapshot> {
  const sections = { ...snapshot.sections }
  const base = object(sections.tabs) ? sections.tabs : {}
  const tabs: unknown[] = Array.isArray(base.tabs) ? base.tabs.filter((tab) => !external(tab)) : []
  const files = new Set<string>()
  const browsers = new Set<string>()
  const items = local?.tabs?.items
  if (Array.isArray(items)) {
    for (const item of items) {
      if (!object(item) || !object(item.tab)) continue
      const { tab, index } = item
      if (
        !external(tab) ||
        !tabMatchesWorkspace(tab, snapshot.workspaceKey) ||
        tabs.some((t) => object(t) && t.id === tab.id)
      )
        continue
      const folder = tab.type === 'folder-browser'
      const path = folder && object(tab.folderBrowser) ? tab.folderBrowser.path : tab.filePath
      if (typeof path !== 'string' || !isAbsolute(path)) continue
      let restored = tab
      try {
        const resolved = await check(path)
        if (!folder) {
          if (!(await stat(resolved)).isFile()) throw Error('文件已移动或删除')
          if (resolved !== path) throw Error('文件的真实路径已变化，请重新打开')
          const dirty = local?.editorDrafts?.files?.[path]
          const workspacePath = registeredFileRoot(path, roots)
          const format = fileFormat(path)
          const original = tab.localOriginalType ?? tab.type
          const type =
            (tab.localOpenError || tab.localPreviewReason) && original === 'file-preview'
              ? format === 'html'
                ? 'browser'
                : getTabTypeForFile(path)
              : original
          let reason: string | undefined
          if (object(dirty) && dirty.dirty) await checkLocalAvailability(path)
          else {
            const info = await inspectLocalContent(path, async (candidate) => {
              if ((await check(candidate)) !== path) throw Error('文件的真实路径已变化，请重新打开')
              return candidate
            })
            reason = localFallback({ path, workspacePath, ...info }, true)
          }
          restored = {
            ...tab,
            type: reason ? 'file-preview' : type,
            localPreviewReason: reason,
            matchedLocalRoot: workspacePath ?? undefined,
            localOpenError: undefined,
            localOriginalType: reason ? type : undefined,
          }
          if (type === 'browser' && !reason) {
            restored.initialUrl = pathToFileURL(path).href
            browsers.add(String(tab.id))
          } else delete restored.initialUrl
          files.add(path)
        }
      } catch (error) {
        // FolderBrowserTab rechecks on entry and provides parent navigation and retry.
        if (!folder)
          restored = {
            ...tab,
            type: 'file-preview',
            initialUrl: undefined,
            localOriginalType: tab.localOriginalType ?? (tab.localOpenError ? undefined : tab.type),
            localOpenError: error instanceof Error ? error.message : '文件已不可用',
          }
      }
      tabs.splice(index, 0, restored)
    }
  }
  if (Array.isArray(items) || (Array.isArray(base.tabs) && tabs.length !== base.tabs.length)) {
    const active = local?.tabs?.activeTabId ?? base.activeTabId
    sections.tabs = {
      ...base,
      tabs,
      activeTabId: tabs.some((t) => object(t) && t.id === active) ? active : null,
    }
  }
  if (local?.browserTabs) {
    const browser = object(sections.browserTabs) ? sections.browserTabs : {}
    const state = object(browser.tabs) ? { ...browser.tabs } : {}
    for (const [id, entry] of Object.entries(local.browserTabs))
      if (browsers.has(id)) state[id] = entry
    sections.browserTabs = { ...browser, tabs: state }
  }
  if (local?.editorDrafts) {
    const drafts = object(sections.editorDrafts) ? { ...sections.editorDrafts } : {}
    for (const field of ['files', 'markdownViewStates']) {
      const entries = local.editorDrafts[field]
      if (!object(entries)) continue
      drafts[field] = {
        ...(object(drafts[field]) ? drafts[field] : {}),
        ...Object.fromEntries(
          Object.entries(entries).filter(
            ([path, draft]) =>
              files.has(path) ||
              (field === 'files' &&
                object(draft) &&
                draft.dirty === true &&
                tabs.some(
                  (tab) =>
                    object(tab) && tab.localExternal && tab.filePath === path && tab.localOpenError,
                )),
          ),
        ),
      }
    }
    sections.editorDrafts = drafts
  }
  if (Array.isArray(local?.recentlyClosedTabs)) {
    const recent = object(sections.recentlyClosedTabs) ? sections.recentlyClosedTabs : {}
    const batches = Array.isArray(recent.batches) ? recent.batches : []
    sections.recentlyClosedTabs = {
      ...recent,
      batches: [...batches, ...local.recentlyClosedTabs].sort((a, b) => b.closedAt - a.closedAt),
    }
  }
  return { ...snapshot, sections }
}
