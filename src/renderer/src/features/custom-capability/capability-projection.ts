import { create } from 'zustand'
import { workspaceRefKey, type ProjectRef } from '@shared/workspace-ref'
import type {
  CapabilityDetailDto,
  CapabilitySummaryDto,
  CapabilityMode,
  CapabilityViewDto,
  CapabilityDataFileDto,
} from '@shared/ipc/custom-capability'

export type Page = {
  id: string
  instance: string
  detail?: CapabilityDetailDto
  view?: CapabilityViewDto
  files: CapabilityDataFileDto[]
  mode: CapabilityMode
  conversationId?: string
  notice?: string
  pending?: boolean
  loading?: boolean
  dataError?: string
  request?: number
}
export type DialogAction = 'rename' | 'remove' | 'snapshots' | 'data' | 'source'
interface Projection {
  root?: ProjectRef
  homeId?: string | null
  offline?: boolean
  homeError?: string
  temporaryDefault?: boolean
  focusHome?: boolean
  choosing?: { detail: CapabilityDetailDto; stay: boolean }
  savingHome?: boolean
  items: CapabilitySummaryDto[]
  canUseAgent?: boolean
  warning?: string
  selected?: string
  pages: Record<string, Page>
  sessionRead?: Promise<void>
  sessions: Record<string, Partial<Record<CapabilityMode, string>>>
  dialog?: { id: string; action: DialogAction }
}
export const useCapabilities = create<Projection>(() => ({ items: [], pages: {}, sessions: {} }))

export function isCapabilitySession(workspaceKey: string | null, id: string) {
  const { root, sessions } = useCapabilities.getState()
  return (
    !!root &&
    workspaceRefKey(root) === workspaceKey &&
    Object.values(sessions).some((binding) => binding.design === id || binding.work === id)
  )
}
