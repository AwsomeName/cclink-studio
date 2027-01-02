import { useState } from 'react'
import {
  address,
  folderImpact,
  type MemoryView,
  type MemoryRequest,
  type Folder,
} from '@shared/personal-memory'
export type EditorRun = (
  input: MemoryRequest,
  retry?: (latest: MemoryView, requireReview?: boolean) => boolean,
) => Promise<boolean>
// Reapply only the fields the user changed. Keep concurrent changes to scope
// and sync settings unless the user explicitly edited those fields too.
export function mergeDraft<T extends object>(before: T, local: T, latest: T): T {
  const merged = { ...local }
  for (const key of Object.keys(local) as (keyof T)[])
    if (before[key] === local[key]) merged[key] = latest[key]
  return merged
}
export function folderSnapshot(view: MemoryView, id: string) {
  return JSON.stringify([
    view.folders.find((f) => f.id === id),
    view.repository,
    view.github.identity,
    view.github.destination,
    view.branch,
    view.deploy?.account,
    view.deploy?.step,
    view.knowledge.ready,
    address(view.deploy),
    view.knowledge.account,
    view.knowledge.instance,
  ])
}

export function useFolderDraft(
  data: MemoryView,
  folder: Folder,
  run: EditorRun,
  close: () => void,
) {
  const [f, set] = useState(folder)
  const [saving, setSaving] = useState(false)
  const [remove, del] = useState(false)
  const [base, rebase] = useState(data)
  const [conflict, showConflict] = useState(false)
  const revision = base.revision
  const retry = (latest: MemoryView, requireReview = false) => {
    const before = base.folders.find((v) => v.id === f.id)
    const current = latest.folders.find((v) => v.id === f.id)
    if (
      !requireReview &&
      folderSnapshot(base, f.id) === folderSnapshot(latest, f.id) &&
      JSON.stringify(folderImpact(base, f.id)) === JSON.stringify(folderImpact(latest, f.id)) &&
      (!remove ||
        folderSnapshot(base, base.folders[0].id) === folderSnapshot(latest, latest.folders[0].id))
    )
      return true
    if (before && current) {
      const merged = mergeDraft(before, f, current)
      set({ ...merged, knowledge: merged.search && merged.knowledge })
    }
    showConflict(true)
    rebase(latest)
    return false
  }
  const original = base.folders.find((v) => v.id === f.id)
  const entries = base.entries.filter((e) => e.folder === f.id)
  const first = f.id === base.folders[0].id
  const dest = remove ? base.folders[0] : f
  const save = async (confirmImpact = false) => {
    if (saving || !retry(data)) return
    setSaving(true)
    const input: MemoryRequest = remove
      ? { op: 'removeFolder', id: f.id, revision }
      : {
          op: 'folder',
          folder: f,
          ...(confirmImpact ? { impact: folderImpact(base, f.id) } : {}),
          account: base.knowledge.account,
          instance: base.knowledge.instance,
          revision,
          github: base.repository,
          cloudflare: address(base.deploy) || undefined,
        }
    try {
      if (await run(input, retry)) close()
    } finally {
      setSaving(false)
    }
  }
  const begin = (next: Folder) => {
    rebase(data)
    showConflict(false)
    set(next)
  }
  return {
    base,
    f,
    begin,
    set,
    remove,
    del,
    conflict,
    original,
    entries,
    first,
    dest,
    save,
    saving,
  }
}
