import { history, undoDepth, redoDepth } from '@tiptap/pm/history'
import type { Editor } from '@tiptap/core'

// The history factory shares the plugin key used by the StarterKit instance.
const historyKey = history().spec.key

export function resetMarkdownUndoHistory(editor: Editor): void {
  const state = editor.state
  const undoPlugin = historyKey?.get(state)
  if (!undoPlugin || (!undoDepth(state) && !redoDepth(state))) return
  // Reconfigure off-view once without history, then reinstall the configured
  // instance. Other plugin state (including active search decorations) survives.
  const withoutHistory = state.reconfigure({
    plugins: state.plugins.filter((plugin) => plugin !== undoPlugin),
  })
  editor.view.updateState(withoutHistory.reconfigure({ plugins: state.plugins }))
}

interface MarkdownHydrationState {
  hasEditor: boolean
  hydratedVersion: string | null
  expectedVersion: string
  loadedFileKey?: string
  fileKey: string
}

export function setMarkdownEditorEditable(
  editor: Pick<Editor, 'setEditable'>,
  editable: boolean,
): void {
  // Tiptap emits an update by default even though editable is view state, not document content.
  // Suppress it so hydration/protection transitions cannot dirty or reserialize the Markdown buffer.
  editor.setEditable(editable, false)
}

export function shouldApplyMarkdownDocumentUpdate(
  hydrating: boolean,
  docChanged: boolean,
): boolean {
  return !hydrating && docChanged
}

export function isMarkdownHydrationPending({
  hasEditor,
  hydratedVersion,
  expectedVersion,
  loadedFileKey,
  fileKey,
}: MarkdownHydrationState): boolean {
  if (!hasEditor) return true
  if (hydratedVersion === expectedVersion) return false

  // A version/hash change for the document already mounted in this editor is
  // reconciled by the hydration effect. Keep the DOM mounted so a successful
  // save cannot reset the editor's scroll position.
  return loadedFileKey !== fileKey
}
