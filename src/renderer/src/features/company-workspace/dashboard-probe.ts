import { useEffect } from 'react'
import { create } from 'zustand'
import {
  isLoopback,
  type Dashboard,
  type DashboardStatus,
} from '@shared/company-workspace/company-dashboard'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { isWorkspaceTargetCurrent, useWorkspaceStore } from '../../stores/workspace-store'
export function dashboardScope(workspaceRef: LocalWorkspaceRef) {
  return { workspaceRef, month: new Date().toISOString().slice(0, 7) }
}

type Result = { status: DashboardStatus; error?: string }
const useResults = create<Record<string, Result>>(() => ({}))
const pending = new Map<string, Promise<Result>>()

function keyFor(ref: LocalWorkspaceRef, board: Dashboard, generation: number) {
  return JSON.stringify([generation, ref.path, board.id, board.primaryUrl])
}

// A projection only for the current workspace generation. Never reuse a late response.
useWorkspaceStore.subscribe((state, previous) => {
  if (state.generation !== previous.generation) {
    pending.clear()
    useResults.setState({}, true)
  }
})

export async function probeDashboard(ref: LocalWorkspaceRef, board: Dashboard): Promise<Result> {
  const generation = useWorkspaceStore.getState().generation
  if (!isLoopback(new URL(board.primaryUrl)) || !isWorkspaceTargetCurrent({ ref, generation }))
    return { status: 'unchecked' }
  const key = keyFor(ref, board, generation)
  const request = pending.get(key)
  if (request) return request
  const next = window.cclinkStudio.companyWorkspace
    .probeDashboard({ ...dashboardScope(ref), id: board.id })
    .then(
      (response): Result =>
        response.success
          ? { status: response.data }
          : { status: 'unchecked', error: response.error.message },
    )
    .catch((error): Result => ({ status: 'unchecked', error: String(error) }))
  pending.set(key, next)
  const result = await next
  if (pending.get(key) === next) {
    pending.delete(key)
    if (isWorkspaceTargetCurrent({ ref, generation })) useResults.setState({ [key]: result })
  }
  return result
}

export function useDashboardProbe(ref?: LocalWorkspaceRef, board?: Dashboard, auto = false) {
  const generation = useWorkspaceStore((s) => s.generation)
  const key = ref && board ? keyFor(ref, board, generation) : ''
  const result = useResults((s) => s[key])
  useEffect(() => {
    if (ref && board && board.pinned && auto && !useResults.getState()[key])
      void probeDashboard(ref, board)
  }, [ref, board, auto, key])
  return result
}
