import { useEffect } from 'react'
import { create } from 'zustand'
import type { FrontendInput, FrontendList } from '@shared/ipc/project-frontends'
import { localWorkspaceRef, workspaceRefKey, type ProjectRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { projectCurrent, storageKey } from '../remote-session/project-session-port'
import { captureRemoteIntent } from '../remote-session/remote-session-command'
import { runChange, UnverifiedChange } from '../remote-session/project-change'

interface Projection {
  key: string
  data?: FrontendList
  error?: string
  busy?: boolean
  token?: symbol
}
const empty: Projection = { key: '' }
const projection = create<Projection>(() => empty)
const keyFor = (ref: ProjectRef, generation: number) =>
  JSON.stringify([
    ref.kind === 'remote' ? storageKey(ref, 'frontend') : workspaceRefKey(ref),
    ref.path,
    generation,
  ])
export function readPages(root: string) {
  const state = projection.getState()
  return state.key === keyFor(localWorkspaceRef(root), useWorkspaceStore.getState().generation)
    ? state.data
    : undefined
}
export function usePageList(root: string) {
  const generation = useWorkspaceStore((s) => s.generation)
  return projection((s) => (s.key === keyFor(localWorkspaceRef(root), generation) ? s : empty))
}

export function usePages(ref: ProjectRef) {
  const generation = useWorkspaceStore((s) => s.generation)
  const committing = useWorkspaceStore((s) => s.committing)
  const offline = useWorkspaceStore(
    (s) =>
      ref.kind === 'remote' &&
      (s.remoteStatus === null || (!!s.remoteStatus && s.remoteStatus.state !== 'online')),
  )
  useCclinkStore((s) => ref.kind === 'remote' && s.session.user?.id)
  const key = keyFor(ref, generation)
  const snapshot = projection((s) => (s.key === key ? s : empty))
  const current = projectCurrent(ref)
  async function request(
    input: Exclude<FrontendInput, { action: 'scan' }>,
    onDispatch?: () => void,
  ) {
    if (!current() || projection.getState().key !== key || projection.getState().busy) return
    const token = Symbol()
    const valid = () => current() && projection.getState().token === token
    projection.setState({ busy: true, error: undefined, token })
    let listing = input.action === 'list'
    try {
      const api = window.cclinkStudio.projectFrontends
      const canReveal = ref.kind === 'remote' ? captureRemoteIntent(ref) : undefined
      let result = await api.request(ref, input)
      if (!valid()) return
      if ('plan' in result && ref.kind === 'remote') {
        onDispatch?.()
        await runChange(ref, { ...result, canReveal })
        if (!valid()) return
        listing = true
        result = await api.request(ref, { action: 'list' })
        if (!valid()) return
      }
      if ('entries' in result) {
        projection.setState({ data: result })
        return result
      }
      projection.setState({
        ...(listing ? { data: undefined } : {}),
        error: 'error' in result ? result.error : '清单读取失败',
      })
    } catch (e) {
      if (valid())
        projection.setState({
          ...(listing ? { data: undefined } : {}),
          error: e instanceof UnverifiedChange ? undefined : '清单读写失败，请刷新重试',
        })
    } finally {
      if (projection.getState().token === token) projection.setState({ busy: false })
    }
  }
  function refresh(verified = false) {
    if (!current()) return
    if (verified || projection.getState().key !== key) projection.setState({ key }, true)
    return request({ action: 'list' })
  }
  useEffect(() => {
    if (committing || !current()) return
    if (offline) projection.setState({ key, error: '远程项目已断开，请重连后刷新' }, true)
    else void refresh()
  }, [key, committing, offline])
  return { ...snapshot, current, request, refresh, generation }
}
