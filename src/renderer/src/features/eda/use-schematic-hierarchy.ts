import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type {
  HierarchyAction,
  KicadDocumentSnapshot,
  SchematicPageContext,
  SchematicPageInfo,
} from '@shared/ipc/eda'
import { useTabStore } from '../../stores/tab-store'

// A tab shows one sheet instance. Two instances can lead to the same file and undo history.
const instances = new Map<string, SchematicPageContext>()
const listeners = new Set<() => void>()
function subscribe(cb: () => void) {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
export function useSheetContext(tabId: string) {
  return useSyncExternalStore(subscribe, () => instances.get(tabId))
}
function showPage(page: SchematicPageInfo) {
  const tabs = useTabStore.getState()
  tabs.openTab({
    type: 'file-preview',
    icon: '⌁',
    title: page.file.split('/').pop()!,
    filePath: page.file,
  })
  const id = useTabStore.getState().activeTabId
  if (id) instances.set(id, { root: page.root, instance: page.instance })
  for (const key of instances.keys())
    if (!useTabStore.getState().tabs.some((t) => t.id === key)) instances.delete(key)
  for (const cb of listeners) cb()
}

export function useSchematicHierarchy(
  snapshot: KicadDocumentSnapshot | null,
  context: SchematicPageContext | undefined,
  accept: (s: KicadDocumentSnapshot) => void,
  fail: (e: unknown) => void,
) {
  const [pages, setPages] = useState<SchematicPageInfo[]>([])
  const [error, setError] = useState('')
  const [generation, setGeneration] = useState(0)
  const path = snapshot?.path
  const revision = snapshot?.revision
  const eda = window.cclinkStudio.eda
  useEffect(() => {
    if (!path) return
    return eda.onDocumentChanged((event) => {
      if (event.path !== path && pages.some((p) => p.file === event.path))
        setGeneration((g) => g + 1)
    })
  }, [eda, path, pages])
  useEffect(() => {
    if (!path) return
    let current = true
    eda
      .schematicPages(path, context?.root)
      .then((result) => {
        if (current) {
          setPages(result)
          setError('')
        }
      })
      .catch((e: unknown) => {
        if (current) {
          setPages([])
          setError(String(e))
        }
      })
    return () => {
      current = false
    }
  }, [eda, path, revision, context?.root, generation])
  const active =
    pages.find((p) => p.file === path && p.instance === context?.instance) ??
    pages.find((p) => p.file === path)
  const ancestors: SchematicPageInfo[] = []
  for (let p = active; p; p = pages.find((other) => other.instance === p?.parent))
    ancestors.unshift(p)
  const act = useCallback(
    async (action: HierarchyAction) => {
      if (!snapshot || !active) return false
      try {
        const result = await eda.editHierarchy({
          path: snapshot.path,
          root: active.root,
          instance: active.instance,
          revision: snapshot.revision,
          action,
        })
        accept(result.snapshot)
        // Every changed sheet is reachable to review, save and undo, including inactive instances.
        if (action.kind === 'annotate' || action.kind === 'reference') {
          for (const file of result.changedFiles) {
            const page = pages.find((p) => p.file === file)
            if (page && page.file !== path) showPage(page)
          }
          showPage(active)
        }
        setGeneration((g) => g + 1)
        return true
      } catch (e) {
        fail(e)
        return false
      }
    },
    [snapshot, active, eda, accept, fail, pages, path],
  )
  return { active, pages, ancestors, error, act, showPage }
}
