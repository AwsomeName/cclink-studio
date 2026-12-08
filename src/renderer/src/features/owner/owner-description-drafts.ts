import { create } from 'zustand'
import type { OwnerDescriptionSnapshot } from '@shared/owner/profile'

interface Editor {
  base: OwnerDescriptionSnapshot | null
  draft: string
  conflict: OwnerDescriptionSnapshot | null
  busy: boolean
  saved: boolean
  error: string
}

export const emptyDescriptionEditor: Readonly<Editor> = {
  base: null,
  draft: '',
  conflict: null,
  busy: false,
  saved: false,
  error: '',
}

interface Drafts {
  byOwner: Record<string, Editor>
  load: (id: string, discardDraft?: boolean) => Promise<void>
  edit: (id: string, text: string) => void
  save: (id: string, expectedHash: string) => Promise<void>
}

// Only the editing session lives here. A clean editor reads the file again when reopened.
export const useDescriptionDrafts = create<Drafts>((set, get) => {
  const editor = (id: string) => get().byOwner[id] ?? emptyDescriptionEditor
  const patch = (id: string, fields: Partial<Editor>) =>
    set((s) => ({ byOwner: { ...s.byOwner, [id]: { ...editor(id), ...fields } } }))
  return {
    byOwner: {},
    async load(id, discardDraft = false) {
      const { busy, base, draft, conflict } = editor(id)
      if (busy || (!discardDraft && (conflict || (base && base.content !== draft)))) return
      patch(id, { busy: true, error: '' })
      try {
        const snapshot = await window.cclinkStudio.ownerProfiles.descriptionSnapshot(id)
        patch(id, { base: snapshot, draft: snapshot.content, conflict: null, saved: false })
      } catch (e) {
        patch(id, { error: String(e) })
      } finally {
        patch(id, { busy: false })
      }
    },
    edit(id, draft) {
      if (!editor(id).busy) patch(id, { draft, saved: false })
    },
    async save(id, expectedHash) {
      const { busy, draft, conflict } = editor(id)
      if (busy) return
      patch(id, { busy: true, error: '' })
      try {
        const result = await window.cclinkStudio.ownerProfiles.saveDescription(
          id,
          draft,
          expectedHash,
        )
        if (result.status === 'conflict') {
          patch(id, {
            conflict: result.current,
            error: conflict ? '外部版本再次变化，请重新选择。' : '',
          })
        } else {
          patch(id, { base: { content: draft, hash: result.hash }, conflict: null, saved: true })
        }
      } catch (e) {
        patch(id, { error: String(e) })
      } finally {
        patch(id, { busy: false })
      }
    },
  }
})
