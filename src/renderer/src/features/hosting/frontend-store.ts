import { useEffect } from 'react'
import { create } from 'zustand'
import type { FrontendInput, FrontendList } from '@shared/ipc/project-frontends'
import { isWorkspaceTargetCurrent, useWorkspaceStore } from '../../stores/workspace-store'

interface Projection {
  key: string
  data?: FrontendList
  error?: string
  busy?: boolean
}
const empty: Projection = { key: '' }
const projection = create<Projection>(() => empty)
const keyFor = (root: string, generation: number) => JSON.stringify([root, generation])
export function readPages(root: string) {
  const state = projection.getState()
  return state.key === keyFor(root, useWorkspaceStore.getState().generation)
    ? state.data
    : undefined
}
export function usePageList(root: string) {
  const generation = useWorkspaceStore((s) => s.generation)
  return projection((s) => (s.key === keyFor(root, generation) ? s : empty))
}

export function usePages(root: string) {
  const generation = useWorkspaceStore((s) => s.generation)
  const snapshot = usePageList(root)
  const committing = useWorkspaceStore((s) => s.committing)
  const key = keyFor(root, generation)
  const current = () => isWorkspaceTargetCurrent({ ref: { kind: 'local', path: root }, generation })
  async function request(input: Exclude<FrontendInput, { action: 'scan' }>) {
    if (!current() || projection.getState().key !== key || projection.getState().busy) return
    projection.setState({ busy: true, error: undefined })
    try {
      const result = await window.cclinkStudio.projectFrontends.request(root, input)
      if (!current()) return
      if ('entries' in result) {
        projection.setState({ data: result })
        return result
      }
      if (input.action === 'list') projection.setState({ data: undefined })
      projection.setState({ error: 'error' in result ? result.error : '清单读取失败' })
    } catch {
      if (current())
        projection.setState({
          ...(input.action === 'list' ? { data: undefined } : {}),
          error: '清单读写失败，请刷新重试',
        })
    } finally {
      if (projection.getState().key === key) projection.setState({ busy: false })
    }
  }
  function refresh() {
    if (!current()) return
    if (projection.getState().key !== key) projection.setState({ key }, true)
    return request({ action: 'list' })
  }
  useEffect(() => {
    if (!committing) void refresh()
  }, [key, committing])
  return { ...snapshot, current, request, refresh, generation }
}
