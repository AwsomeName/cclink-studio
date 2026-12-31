import { workspaceRefKey } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { registerEditorContextSurface } from './editor-context-surface'
import type { EditorSelectionTarget } from './editor-context-surface'

export function registerRemoteSelection(
  tabId: string,
  element: HTMLElement,
  read: () => EditorSelectionTarget['range'],
  markdown = false,
) {
  const selected = () => read()?.selectedText ?? ''
  const exec = (command: string) => () => {
    if (document.activeElement && element.contains(document.activeElement))
      document.execCommand(command)
  }
  return registerEditorContextSurface(
    tabId,
    {
      ownsSelection: (origin) => {
        const selection = document.getSelection()
        return (
          element.contains(origin) &&
          !!selection?.rangeCount &&
          !selection.isCollapsed &&
          selection.getRangeAt(0).intersectsNode(origin)
        )
      },
      isFocused: () =>
        element.contains(document.activeElement) ||
        (!element.isContentEditable &&
          element.contains(document.getSelection()?.anchorNode ?? null) &&
          !!selected()),
      getSelectionText: selected,
      getSelectionTarget() {
        const tab = useTabStore.getState().tabs.find((tab) => tab.id === tabId)
        if (tab?.type !== 'remote-file' || !tab.remoteFile || tab.workspaceRef?.kind !== 'remote')
          return null
        return {
          kind: 'editor',
          editorKind: markdown ? 'markdown' : 'source',
          workspaceKey: workspaceRefKey(tab.workspaceRef),
          tabId,
          filePath: tab.remoteFile.path,
          dirty: !!tab.dirty,
          range: read(),
        }
      },
      cut: exec('cut'),
      copy: exec('copy'),
      paste: exec('paste'),
      selectAll: exec('selectAll'),
      openFind: () => {},
      closeFind: () => {},
    },
    { element: () => element },
  )
}
