import { useLayoutEffect, useRef, useState } from 'react'
import type { DesignAction, DesignResult } from '@shared/cad/speaker-fit'
import type { ProjectRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { useCclinkStore } from '../../../stores/cclink-store'
import { projectCurrent } from '../../remote-session/project-session-port'
import { remoteStorageKey } from '../../remote-session/project-session-bindings'
import { observeProject } from '../../workspace-open/project-observer'

export function useDesignKey(ref: ProjectRef) {
  const generation = useWorkspaceStore((s) => s.generation)
  const project = useCclinkStore((s) =>
    ref.kind === 'local' ? ref.path : remoteStorageKey(ref, 'product-design', s.session.user?.id),
  )
  return JSON.stringify([generation, project])
}
export function absoluteDesignPath(ref: ProjectRef, path: string) {
  return ref.path.replaceAll('\\', '/').replace(/\/+$/, '') + '/' + path
}

type Read = Extract<DesignAction, { kind: 'listDesigns' | 'readDesign' | 'inspectAssembly' }>
type State = {
  key: string
  value?: DesignResult
  notice?: string
  pending?: boolean
  stale?: boolean
}

export function useDesignRead<T extends Read>(ref: ProjectRef, action: T) {
  const generation = useWorkspaceStore((s) => s.generation)
  const key = JSON.stringify([useDesignKey(ref), action])
  const [state, set] = useState<State>()
  const refresh = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    const current = projectCurrent(ref)
    const call = (id: string, request: DesignAction | { kind: 'cancel' }) =>
      window.cclinkStudio.cad.designStep({ ref, generation, id, action: request })
    const observer = observeProject(
      window.cclinkStudio.fs,
      ref,
      '产品设计',
      async (id) => {
        const result = await call(id, action)
        if (!current()) throw Error('项目或账号已切换')
        if (!result.success) throw Error(result.error)
        if (result.data.kind !== action.kind) throw Error('设计返回结果无效')
        return result.data
      },
      (id) => call(id, { kind: 'cancel' }),
      (value, notice) => {
        if (!current()) return
        set((prior) => {
          const last = prior?.key === key ? prior.value : undefined
          if (!value) return { key, value: last, notice, stale: !!last }
          if (
            value.kind === 'readDesign' &&
            value.canReadBinary &&
            value.modelError &&
            last?.kind === 'readDesign' &&
            last.geometry
          )
            return { key, value: last, notice: value.modelError, stale: true }
          return { key, value, notice }
        })
      },
      () =>
        set((prior) => (prior?.key === key ? { ...prior, pending: true } : { key, pending: true })),
    )
    refresh.current = observer.refresh
    window.addEventListener('focus', observer.refresh)
    const off =
      ref.kind === 'local'
        ? window.cclinkStudio.historyFiles.onChanged((root) => {
            if (root === ref.path) observer.refresh()
          })
        : undefined
    return () => {
      observer.stop()
      off?.()
      window.removeEventListener('focus', observer.refresh)
    }
  }, [key])
  const live = state?.key === key ? state : undefined
  return {
    value: live?.value as Extract<DesignResult, { kind: T['kind'] }> | undefined,
    pending: !live || live.pending,
    notice: live?.notice,
    stale: live?.stale,
    refresh: () => refresh.current(),
  }
}
