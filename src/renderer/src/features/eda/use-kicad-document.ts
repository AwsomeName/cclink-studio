/**
 * A view's connection to one open KiCad document owned by the main-process document service
 * (ADR 0054): open/close, follow changes (Agent edits, other programs writing the file), the
 * tab's unsaved marker, and the edit / undo / save / review calls. The view keeps no writable
 * copy; it renders the latest snapshot.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { KicadDocumentSnapshot, KicadRequestOp, SchematicPageContext } from '@shared/ipc/eda'
import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../../components/common/Toast'
import { expandSnapshot } from '@shared/eda/kicad-snapshot-patch'

const DISK_POLL_MS = 4000

export type SaveBanner = { kind: 'invalid' | 'conflict'; message: string } | null

export function useKicadDocument(filePath: string, tabId: string, sheet?: SchematicPageContext) {
  const eda = window.cclinkStudio.eda
  const showToast = useToastStore((store) => store.show)
  const updateTabDirty = useTabStore((store) => store.updateTabDirty)
  const [snapshot, setSnapshot] = useState<KicadDocumentSnapshot | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [banner, setBanner] = useState<SaveBanner>(null)
  const revisionRef = useRef(0)
  const pathRef = useRef(filePath)

  const latestRef = useRef<KicadDocumentSnapshot | null>(null)

  const accept = useCallback(
    (next: KicadDocumentSnapshot) => {
      // Every change bumps the revision; the same revision again changes nothing on screen.
      if (next.revision <= revisionRef.current) return
      // Answers to calls that name the revision held here may be patches against it.
      const full = expandSnapshot(latestRef.current, next)
      if (!full) {
        // A patch against a revision this view no longer holds: fetch the whole text.
        void eda
          .pollDocument(next.path, 0)
          .then((whole) => {
            if (whole && !whole.textPatch) accept(whole)
          })
          .catch(() => undefined)
        return
      }
      revisionRef.current = full.revision
      pathRef.current = full.path
      latestRef.current = full
      setSnapshot(full)
    },
    [eda],
  )

  useEffect(() => {
    let cancelled = false
    eda
      .openDocument(filePath)
      .then((opened) => {
        if (!cancelled) accept(opened)
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      cancelled = true
      void eda.closeDocument(pathRef.current, false).catch(() => undefined)
    }
  }, [accept, eda, filePath])

  useEffect(() => {
    const refresh = (): void => {
      eda
        .pollDocument(pathRef.current, revisionRef.current)
        .then((next) => {
          if (next) accept(next)
        })
        .catch(() => undefined)
    }
    const offChanged = eda.onDocumentChanged((event) => {
      if (event.path === pathRef.current && event.revision > revisionRef.current) refresh()
    })
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && revisionRef.current > 0) refresh()
    }, DISK_POLL_MS)
    window.addEventListener('focus', refresh)
    return () => {
      offChanged()
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [accept, eda])

  useEffect(() => {
    if (snapshot) updateTabDirty(tabId, snapshot.dirty)
  }, [snapshot, tabId, updateTabDirty])

  const fail = useCallback(
    (error: unknown) =>
      showToast(
        error instanceof Error ? error.message.replace(/^.*?: /, '') : String(error),
        'error',
      ),
    [showToast],
  )

  const edit = useCallback(
    async (ops: KicadRequestOp[], onApplied?: (revision: number) => void) => {
      if (!snapshot || ops.length === 0) return
      try {
        const result = await eda.editDocument({
          path: snapshot.path,
          revision: snapshot.revision,
          ops,
          sheet,
          patch: true,
        })
        accept(result)
        if (result.revision > snapshot.revision) onApplied?.(result.revision)
      } catch (error) {
        fail(error)
      }
    },
    [accept, eda, fail, snapshot, sheet],
  )

  const undo = useCallback(async () => {
    if (snapshot) accept(await eda.undoDocument(snapshot.path, revisionRef.current))
  }, [accept, eda, snapshot])
  const redo = useCallback(async () => {
    if (snapshot) accept(await eda.redoDocument(snapshot.path, revisionRef.current))
  }, [accept, eda, snapshot])

  /** Saves after KiCad reads the text; returns true when the file was written. */
  const save = useCallback(
    async (force = false): Promise<boolean> => {
      if (!snapshot || saving) return false
      setSaving(true)
      try {
        const result = await eda.saveDocument(snapshot.path, force, snapshot.revision)
        accept(result.snapshot)
        if (result.status === 'saved') {
          setBanner(null)
          showToast(
            result.snapshot.lastSave?.validation === 'kicad'
              ? `已保存 · KiCad ${result.snapshot.lastSave.kicadVersion ?? ''} 校验通过`
              : '已保存（未经 KiCad 校验）',
            'success',
          )
          return true
        }
        setBanner(
          result.status === 'conflict'
            ? { kind: 'conflict', message: '文件在 Studio 之外被修改过，未保存。' }
            : { kind: 'invalid', message: result.message },
        )
        return false
      } catch (error) {
        fail(error)
        return false
      } finally {
        setSaving(false)
      }
    },
    [accept, eda, fail, saving, showToast, snapshot],
  )

  const reload = useCallback(async () => {
    if (!snapshot) return
    try {
      accept(await eda.reloadDocument(snapshot.path, snapshot.revision))
      setBanner(null)
    } catch (error) {
      fail(error)
    }
  }, [accept, eda, snapshot, fail])

  const review = useCallback(
    async (action: 'accept' | 'revert') => {
      if (!snapshot) return
      try {
        accept(await eda.reviewDocument(snapshot.path, action, snapshot.revision))
      } catch (error) {
        fail(error)
      }
    },
    [accept, eda, fail, snapshot, sheet],
  )

  return {
    snapshot,
    loadError,
    saving,
    banner,
    setBanner,
    accept,
    edit,
    undo,
    redo,
    save,
    reload,
    review,
    fail,
  }
}
