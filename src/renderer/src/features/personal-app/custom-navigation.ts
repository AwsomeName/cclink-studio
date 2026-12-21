import { create } from 'zustand'
import type { CustomStatus } from '@shared/ipc/personal-app'
export const useCustomNavigation = create<{
  first?: string
  current?: {
    root: string
    instance: string
    busy: boolean
    generation: number
    serviceAction: (
      action: 'refresh' | 'startService' | 'stopService' | 'denyService' | 'grantService',
    ) => Promise<void>
    state: CustomStatus
    go: (page: string) => void
  }
}>(() => ({}))
