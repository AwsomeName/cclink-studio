import { useMemo } from 'react'
import { create } from 'zustand'
import {
  modalRequest,
  type ModalJob,
  type ModalRequest,
  type ModalSnapshot,
} from '@shared/modal-compute'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { createComputeView } from './compute-view'

const view = createComputeView<ModalRequest, ModalSnapshot>(
  'Modal',
  () => window.cclinkStudio.modalCompute,
)
export const useModalView = view.useView
export const modal = view.run
type Target = { workspaceId?: string; profile?: string }
const selectionKey = 'cclink.hosts.modal.selection.v1'
export function restoreModalTarget(): Target {
  try {
    const saved = JSON.parse(localStorage.getItem(selectionKey) ?? 'null')
    const parsed = modalRequest.safeParse({
      action: 'snapshot',
      workspaceId: saved?.workspaceId,
      profile: saved?.profile,
    })
    if (parsed.success && parsed.data.action === 'snapshot') {
      const { workspaceId, profile } = parsed.data
      return { workspaceId, profile }
    }
  } catch {
    /* A missing preference never blocks the hosts page. */
  }
  return {}
}
export const useModalTarget = create<Target>(restoreModalTarget)
export function rememberModalTarget(workspaceId: string, profile: string) {
  try {
    // Like the selected host, remember only the UI selection, never jobs or credentials.
    localStorage.setItem(selectionKey, JSON.stringify({ workspaceId, profile }))
  } catch {
    /* Continue with the in-memory selection. */
  }
}
export function useModalSnapshot() {
  const { snapshot, unavailable } = useModalView()
  const { workspaceId, profile } = useModalTarget()
  const open = useOpenProjectsStore((s) =>
    s.openWorkspaceRefs.some((ref) => ref.kind === 'local' && ref.path === workspaceId),
  )
  return useMemo(() => {
    if (!snapshot || !workspaceId || !open) return
    const matches = !profile || profile === snapshot.profile
    return {
      ...snapshot,
      ready: matches && snapshot.ready && !unavailable,
      jobs: matches
        ? snapshot.jobs.filter(
            (job) =>
              job.profile === snapshot.profile &&
              (!job.workspaceId || job.workspaceId === workspaceId),
          )
        : [],
    }
  }, [snapshot, unavailable, workspaceId, profile, open])
}

// Selection belongs to the UI. A late reply must never replace a different project's view.
export function selectModalTarget(workspaceId?: string, profile?: string) {
  view.clear()
  useModalTarget.setState({ workspaceId, profile }, true)
}
export const pendingResult = (job: ModalJob) => job.status === 'succeeded' && !job.fetched
export const needsCheck = (job: ModalJob) => !job.released && job.status !== 'running'
export function modalSummary(state?: ModalSnapshot) {
  if (!state?.profile) return '按需运行 Python 短任务'
  const active =
    state.ready && !state.jobs.some(needsCheck)
      ? state.jobs.filter((j) => !j.released).length + ' 活跃'
      : '待核实'
  return [state.profile, active, state.jobs.filter(pendingResult).length + ' 待取回'].join(' · ')
}

export function watchModal() {
  const api = window.cclinkStudio?.modalCompute
  if (!api) return
  const load = () => {
    const target = useModalTarget.getState()
    if (!target.workspaceId || !useModalView.getState().snapshot) return
    if (
      !useOpenProjectsStore
        .getState()
        .openWorkspaceRefs.some((ref) => ref.kind === 'local' && ref.path === target.workspaceId)
    )
      return
    const profile = target.profile ?? useModalView.getState().snapshot?.profile
    void modal({ action: 'snapshot', workspaceId: target.workspaceId, profile }).catch(() => {})
  }
  const dispose = api.onChanged(load)
  load()
  return dispose
}
