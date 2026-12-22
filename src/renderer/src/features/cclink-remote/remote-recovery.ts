import { hasCodexHostStream } from '@shared/codexhost-session'
import { useEffect, useRef } from 'react'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import {
  useCodexHostSessionStore,
  startCodexHostSessionSync,
} from '../codexhost-workspace/codexhost-session-store'

// The settings list and open projects share one poll, only for an existing remote session.
let observers = 0
let timer: ReturnType<typeof setInterval> | undefined
let refreshing = false
async function refresh() {
  const state = useCclinkStore.getState()
  if (
    refreshing ||
    state.realtime.state !== 'online' ||
    !state.session.loggedIn ||
    state.session.accountOnly
  )
    return
  refreshing = true
  try {
    await state.refreshServers(true)
  } finally {
    refreshing = false
  }
}

export function watchCclinkHosts() {
  if (++observers === 1) timer = setInterval(() => void refresh(), 15000)
  return () => {
    if (--observers === 0) clearInterval(timer)
  }
}

export function watchOpenRemoteProjects() {
  let release: (() => void) | undefined
  const sync = () => {
    const refs = useOpenProjectsStore.getState().openRemoteWorkspaceRefs
    if (refs.some((r) => r.transport === 'codexhost')) startCodexHostSessionSync()
    if (refs.some((r) => r.transport === 'cclink')) {
      release ??= watchCclinkHosts()
    } else {
      release?.()
      release = undefined
    }
  }
  sync()
  const unsubscribe = useOpenProjectsStore.subscribe((s, p) => {
    if (s.openRemoteWorkspaceRefs !== p.openRemoteWorkspaceRefs) sync()
  })
  return () => {
    release?.()
    unsubscribe()
  }
}

/** Reuse the same edge for directory and document refresh. Never replace an edited document. */
export function useRemoteRecovery(ref: RemoteWorkspaceRef | null, refresh: () => void) {
  const host = useCodexHostSessionStore((s) =>
    ref?.transport === 'codexhost' ? s.links[ref.endpointId] : undefined,
  )
  const deferred = useCodexHostSessionStore(
    (s) => ref?.transport === 'codexhost' && s.deferBackground[ref.endpointId],
  )
  const revision = useCodexHostSessionStore((s) =>
    ref?.transport === 'codexhost' ? s.fileRevisions[ref.endpointId] : undefined,
  )
  const agent = useCclinkStore((s) =>
    ref?.transport === 'cclink' && s.realtime.state === 'online'
      ? s.servers.find((x) => x.id === ref.endpointId)?.status
      : undefined,
  )
  const key = ref && workspaceRefKey(ref),
    online = (!deferred && hasCodexHostStream(host)) || agent === 'online'
  const last = useRef({ key, online, revision })
  useEffect(() => {
    const before = last.current
    last.current = { key, online, revision }
    if (before.key === key && online && (!before.online || before.revision !== revision)) refresh()
  }, [key, online, revision, refresh])
}
