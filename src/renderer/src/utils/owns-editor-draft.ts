import type { Tab } from '../types'

export function ownsEditorDraft(tab: Tab): boolean {
  // A missing HTML preview shares a path with its source, never its close decision.
  return tab.type === 'editor' || (!!tab.localOpenError && tab.localOriginalType !== 'browser')
}
