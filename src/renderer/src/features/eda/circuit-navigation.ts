import { useLayoutEffect, useState, useRef } from 'react'
import { useTabStore } from '../../stores/tab-store'
import type { Tab } from '../../types'
import { openLocalFile } from '../local-browse/open-local-path'

import type { CircuitPanel } from './circuit-model'
export function patchCircuitTab(
  id: string,
  patch: Pick<Tab, 'circuit' | 'kicadView' | 'circuitRoot'>,
) {
  useTabStore.setState((s) => ({
    tabs: s.tabs.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)),
  }))
}
export async function openCircuitFile(path: string, panel?: CircuitPanel) {
  const id = await openLocalFile(path, { workspaceOnly: true })
  if (id && panel && useTabStore.getState().getActiveTab()?.id === id) {
    const current = useTabStore.getState().getActiveTab()?.circuit
    if (current?.kind === 'export' && current.busy) return
    patchCircuitTab(id, { circuit: panel })
  }
}
export function useCircuitPanel(tabId: string) {
  return useTabStore((s) => s.tabs.find((t) => t.id === tabId)?.circuit)
}
// Canvas motion stays local. Save its last position only when the tab loses its view.
export function useCircuitView(tabId: string) {
  const [view, setView] = useState<NonNullable<Tab['kicadView']> | null>(
    () => useTabStore.getState().tabs.find((t) => t.id === tabId)?.kicadView ?? null,
  )
  const last = useRef(view)
  useLayoutEffect(() => {
    last.current = view
  }, [view])
  useLayoutEffect(
    () => () => {
      if (last.current && useTabStore.getState().tabs.some((t) => t.id === tabId))
        patchCircuitTab(tabId, { kicadView: last.current })
    },
    [tabId],
  )
  return [view, setView] as const
}
