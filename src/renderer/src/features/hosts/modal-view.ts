import { useMemo } from 'react'
import { create } from 'zustand'
import { type ModalJob, type ModalRequest, type ModalSnapshot } from '@shared/modal-compute'
import { createComputeView } from './compute-view'

const view = createComputeView<ModalRequest, ModalSnapshot>(
  'Modal',
  () => window.cclinkStudio.modalCompute,
  (snapshot) => snapshot.sequence,
)
export const useModalView = view.useView
// onChanged can arrive before the action reply. While changing targets,
// request notifications for the intended profile, never the previous one.
let switching: ModalRequest | undefined
export async function modal(input: ModalRequest) {
  const changesTarget =
    input.action === 'setDefault' || input.action === 'setCli' || input.action === 'refresh'
  if (changesTarget) switching = input
  try {
    return await view.run(input)
  } finally {
    if (switching === input) switching = undefined
  }
}
const selectionKey = 'cclink.hosts.modal.selection.v1'
export function restoreModalTarget(): { workspaceId?: string } {
  try {
    const saved = JSON.parse(localStorage.getItem(selectionKey) ?? 'null')
    if (typeof saved?.workspaceId === 'string') return { workspaceId: saved.workspaceId }
  } catch {
    /* Preferences never block the hosts page. */
  }
  return {}
}
// Viewing a profile does not change the billing default or the next launch.
export const useModalTarget = create<{ profile?: string }>(() => ({}))
export function rememberModalTarget(workspaceId: string) {
  try {
    localStorage.setItem(selectionKey, JSON.stringify({ workspaceId }))
  } catch {
    /* No persistent preference. */
  }
}
export function useModalSnapshot() {
  const { snapshot, unavailable } = useModalView()
  return useMemo(
    () => (unavailable && snapshot ? { ...snapshot, ready: false } : snapshot),
    [snapshot, unavailable],
  )
}

export function selectModalTarget(profile?: string) {
  switching = undefined
  view.clear()
  useModalTarget.setState({ profile }, true)
}
export const pendingResult = (job: ModalJob) => job.status === 'succeeded' && !job.fetched
export const needsCheck = (job: ModalJob) => !job.released && job.status !== 'running'
export function modalSummary(state?: ModalSnapshot) {
  if (state?.cliInstalled === false) return '未检测到 Modal CLI'
  if (!state?.ready) return state?.cliInstalled ? '待登录或选择默认工作区' : '工作区待核实'
  const active = state.jobs.filter((j) => !j.released).length
  return [
    state.profile,
    active + ' 活跃' + (state.jobs.some(needsCheck) ? '（待核实）' : ''),
    state.jobs.filter(pendingResult).length + ' 待取回',
  ].join(' · ')
}

export function watchModal() {
  const api = window.cclinkStudio?.modalCompute
  if (!api) return
  const load = () => {
    const profile = switching
      ? 'profile' in switching
        ? switching.profile
        : undefined
      : (useModalView.getState().snapshot?.profile ?? useModalTarget.getState().profile)
    void modal({ action: 'snapshot', profile }).catch(() => {})
  }
  const unsubscribe = api.onChanged(load)
  if (!useModalView.getState().snapshot) load()
  return unsubscribe
}
