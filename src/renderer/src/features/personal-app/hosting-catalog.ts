import { useRef, useCallback, useEffect, useState } from 'react'
import type { FrontendStatus } from '@shared/ipc/personal-app'
import { useWorkspaceStore, isWorkspaceTargetCurrent } from '../../stores/workspace-store'
import { useFsStore } from '../../stores/fs-store'
import { create } from 'zustand'
export const useCatalogProjection = create<{
  root?: string
  generation?: number
  state?: FrontendStatus
}>(() => ({}))
let listing: { root: string; generation: number; job: Promise<FrontendStatus> } | undefined
function readCatalog(root: string, generation: number) {
  if (listing?.root === root && listing.generation === generation) return listing.job
  const job = window.cclinkStudio.personalApp
    .frontend({ action: 'list', instance: crypto.randomUUID(), workspacePath: root })
    .finally(() => {
      if (listing?.job === job) listing = undefined
    })
  listing = { root, generation, job }
  return job
}
export function useCatalog(root: string) {
  const generation = useWorkspaceStore((s) => s.generation)
  const committing = useWorkspaceStore((s) => s.committing)
  const state = useCatalogProjection((s) =>
    s.root === root && s.generation === generation ? s.state : undefined,
  )
  const [busy, wait] = useState(false)
  const sequence = useRef(0)
  const send = useCallback(
    async (
      input:
        | { action: 'list' }
        | { action: 'setSiteKeepAlive'; revision: string; generation: number; keepAlive: boolean }
        | { action: 'pin'; target: string | null }
        | { action: 'add'; name: string; pin: boolean; dashboard?: boolean },
    ) => {
      const epoch = ++sequence.current
      const valid = () =>
        epoch === sequence.current &&
        isWorkspaceTargetCurrent({ ref: { kind: 'local', path: root }, generation })
      if (!valid()) return
      wait(true)
      try {
        const data =
          input.action === 'list'
            ? await readCatalog(root, generation)
            : await window.cclinkStudio.personalApp.frontend({
                ...input,
                instance: crypto.randomUUID(),
                workspacePath: root,
              })
        if (!valid()) return
        useCatalogProjection.setState((prev) => ({
          root,
          generation,
          state: data.error
            ? {
                ...(prev.root === root && prev.generation === generation ? prev.state : {}),
                error: data.error,
              }
            : data,
        }))
        if (data.created) void useFsStore.getState().refreshWorkspace()
        return data
      } catch {
        if (valid())
          useCatalogProjection.setState({
            root,
            generation,
            state: { error: '无法读取项目应用，请重试。' },
          })
      } finally {
        if (valid()) wait(false)
      }
    },
    [root, generation],
  )
  useEffect(() => {
    if (!committing) void send({ action: 'list' })
    return () => {
      sequence.current++
    }
  }, [send, committing])
  return { state, send, busy, generation }
}
