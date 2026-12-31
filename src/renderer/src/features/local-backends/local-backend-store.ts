import { useEffect } from 'react'
import { create } from 'zustand'
import type { LocalRequest, LocalSnapshot } from '@shared/ipc/local-backends'
import type { BackendItem } from '@shared/local-backends'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'

type View = { items: BackendItem[]; products?: LocalSnapshot['products']; error?: string }
const empty: View = { items: [] }
const projection = create<{ root?: string; generation?: number; view: View }>(() => ({
  view: empty,
}))
function active(root: string, generation: number) {
  const { activeWorkspaceRef: ref, generation: g } = useWorkspaceStore.getState()
  return g === generation && ref.kind === 'local' && ref.path === root
}
export async function request(root: string, input: LocalRequest) {
  const generation = useWorkspaceStore.getState().generation
  const result = await window.cclinkStudio.localBackends.workspace(root, input)
  if (!active(root, generation)) throw Error('项目已切换')
  if (!result.ok) throw Object.assign(Error(result.error), result)
  return result.value
}
let epoch = 0
export async function refresh(root: string) {
  const generation = useWorkspaceStore.getState().generation
  if (!active(root, generation) || !window.cclinkStudio.localBackends) return
  const token = ++epoch
  const view = await request(root, { action: 'list' }).catch((e) => ({
    items: [],
    error: e.message,
  }))
  if (epoch === token && active(root, generation)) projection.setState({ root, generation, view })
}
export function readBackends(root: string) {
  const state = projection.getState()
  return state.root === root && state.generation === useWorkspaceStore.getState().generation
    ? state.view
    : empty
}
export function useBackendNotices() {
  useEffect(
    () =>
      window.cclinkStudio.localBackends?.onChanged(({ root, notice }) => {
        if (notice)
          useToastStore.getState().show(notice, notice.includes('失败') ? 'error' : 'info')
        const { view, root: viewer } = projection.getState()
        void refresh(viewer && view.products?.some((l) => l.path === root) ? viewer : root)
      }),
    [],
  )
}
export function useBackendList(root: string) {
  const generation = useWorkspaceStore((s) => s.generation)
  useEffect(() => {
    if (root) void refresh(root)
  }, [root, generation])
  return projection((s) => (s.root === root && s.generation === generation ? s.view : empty))
}
