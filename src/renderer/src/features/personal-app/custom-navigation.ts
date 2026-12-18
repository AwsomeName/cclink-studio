import { create } from 'zustand'
import type { CustomStatus } from '@shared/ipc/personal-app'
export const useCustomNavigation = create<{
  first?: string
  current?: { root: string; instance: string; state: CustomStatus; go: (page: string) => void }
}>(() => ({}))
