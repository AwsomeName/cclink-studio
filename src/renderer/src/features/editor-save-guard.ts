export type EditorSaveGuard = () => void | Promise<void>

interface EditorGuard {
  inspect: EditorSaveGuard
  pending?: () => Promise<void> | undefined
}

const editorSaveGuards = new Map<string, EditorGuard>()

export function registerEditorSaveGuard(
  fileKey: string,
  inspect: EditorSaveGuard,
  pending?: EditorGuard['pending'],
): () => void {
  const guard = { inspect, pending }
  editorSaveGuards.set(fileKey, guard)
  return () => {
    if (editorSaveGuards.get(fileKey) === guard) editorSaveGuards.delete(fileKey)
  }
}

export function hasPendingEditorChanges(fileKey: string): boolean {
  return !!editorSaveGuards.get(fileKey)?.pending?.()
}

/** Even a clean file can have an image paste in flight. Do not inspect a replacement editor. */
export function pendingEditorChanges(fileKey: string): Promise<void> | undefined {
  const guard = editorSaveGuards.get(fileKey)
  const pending = guard?.pending?.()
  if (!pending) return
  return pending.then(() => {
    if (editorSaveGuards.get(fileKey) !== guard) throw new Error('编辑器已切换，请重新操作')
    return pendingEditorChanges(fileKey)
  })
}

export function runEditorSaveGuard(fileKey: string): void | Promise<void> {
  const guard = editorSaveGuards.get(fileKey)
  const pending = pendingEditorChanges(fileKey)
  return pending ? pending.then(() => guard?.inspect()) : guard?.inspect()
}
