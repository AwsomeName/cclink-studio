import type { RemoteWorkspaceRef } from '../workspace-ref'
import type { CapabilityAction } from './custom-capability-contract'
import type { CapabilityDetailDto } from './custom-capability'
import { defineIpcCall } from './contract'

export type ChangeScope = 'promotion' | 'home' | 'frontend' | 'capability'
export type ChangeFile = {
  path: string
  original: string | null
  hash: string | null
  binary?: boolean
  generation?: { feature?: string }
}
export type ChangePlan =
  | { scope: 'capability'; action: CapabilityAction }
  | { scope: 'home' | 'frontend' | 'promotion'; marker: string; files: ChangeFile[] }
export type ChangeRequest =
  | { op: 'prepare'; plan: ChangePlan }
  | { op: 'migrate'; key: string; raw: string }
  | { op: 'pending'; scope: ChangeScope }
  | { op: 'verify' | 'end'; scope: ChangeScope; marker: string }
  | {
      op: 'report'
      scope: ChangeScope
      marker: string
      state: 'sent' | 'completed' | 'unknown' | 'failed'
      session?: string
      turn?: string
      failure?: string
    }
export type ChangeInput = { workspaceRef: RemoteWorkspaceRef; request: ChangeRequest }
export type FileCheck = {
  path: string
  result: 'verified' | 'unchanged' | 'mismatch' | 'unknown'
  reason?: string
}
export interface ChangeStatus {
  marker: string
  state: 'prepared' | 'sent' | 'completed' | 'verified' | 'unknown' | 'failed'
  session?: string
  turn?: string
  failure?: string
  checks: FileCheck[]
}
export interface ChangeResponse {
  status?: ChangeStatus
  command?: { id: string; name: string; text: string }
  detail?: CapabilityDetailDto | null
}
export type ProjectChangeApi = (input: ChangeInput) => Promise<ChangeResponse>
export const projectChangeIpc = {
  apply: defineIpcCall<[ChangeInput], ChangeResponse>('projectChange:apply', 'workspace-ref'),
}
