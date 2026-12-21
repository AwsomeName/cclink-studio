import { useEffect } from 'react'
import { create } from 'zustand'
import type { CclinkAgentHostStatus } from '@shared/ipc/cclink-agent-host'

const POLL_MS = 1_500

interface AgentHostStatusState {
  status: CclinkAgentHostStatus | null
  set(status: CclinkAgentHostStatus): void
  refresh(): Promise<void>
  /** Asks the Agent which host is this computer; once per app session unless forced. */
  identify(force?: boolean): Promise<void>
}

let identifyRequested = false

/**
 * Renderer view of the main-process hosting service (the only owner). Every panel on the page
 * reads this one copy, polled while any of them is mounted.
 */
export const useAgentHostStatusStore = create<AgentHostStatusState>((set, get) => ({
  status: null,
  set: (status) => set({ status }),
  refresh: async () => {
    try {
      set({ status: await window.cclinkStudio.cclinkAgentHost.getStatus() })
    } catch {
      // Keep the last known status; the next poll retries.
    }
  },
  identify: async (force = false) => {
    const status = get().status
    if (!status?.version || (identifyRequested && !force)) return
    identifyRequested = true
    try {
      set({ status: await window.cclinkStudio.cclinkAgentHost.identify() })
    } catch {
      // Without an id the list simply shows no “这台电脑” mark.
    }
  },
}))

let subscribers = 0
let timer: ReturnType<typeof setInterval> | null = null

export function useLocalAgentId(): string | null {
  const host = useAgentHostStatus()
  useEffect(() => {
    if (host?.version && !host.agentId) void useAgentHostStatusStore.getState().identify()
  }, [host?.version, host?.agentId])
  return host?.agentId ?? null
}

export function useAgentHostStatus(): CclinkAgentHostStatus | null {
  useEffect(() => {
    subscribers += 1
    if (subscribers === 1) {
      void useAgentHostStatusStore.getState().refresh()
      timer = setInterval(() => void useAgentHostStatusStore.getState().refresh(), POLL_MS)
    }
    return () => {
      subscribers -= 1
      if (subscribers === 0 && timer) {
        clearInterval(timer)
        timer = null
      }
    }
  }, [])
  return useAgentHostStatusStore((state) => state.status)
}
