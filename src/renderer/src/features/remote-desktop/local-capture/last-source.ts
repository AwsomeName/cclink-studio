import type { CaptureSource } from '@shared/ipc/local-capture'
import type { Tab } from '../../../types'
const last = new Map<string, string>()
export function forgetSource(tabId: string) {
  last.delete(tabId)
}
export function rememberSource(tabId: string, id: string) {
  last.set(tabId, id)
}
export function previousSource(tab: Tab, sources: CaptureSource[]) {
  const hint = tab.desktopCapture
  if (!hint) return
  const matches = sources.filter((s) => s.kind === hint.kind && s.appName === hint.appName)
  const same = matches.find((s) => s.id === last.get(tab.id))
  if (same) return same
  const exact = matches.filter((s) => s.title === hint.title)
  return exact.length === 1 ? exact[0] : undefined
}
