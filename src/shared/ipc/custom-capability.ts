import { z } from 'zod'
import { selectionSchema, type CapabilitySelection } from '../custom-capability/capability-bridge'
import { capabilityId } from '../custom-capability/capability-schema'
import type { CapabilityInputs } from './custom-capability-contract'
import { defineIpcCall } from './contract'

export type CapabilityMode = 'design' | 'work'

export interface CapabilitySummaryDto {
  id: string
  identity: `custom-html:${string}`
  name: string
  description: string
  status: 'ready' | 'untrusted' | 'changed' | 'invalid' | 'unsupported-version'
  reason?: string
}
export interface CapabilityListDto {
  items: CapabilitySummaryDto[]
  truncated: boolean
}

export interface CapabilityDetailDto extends CapabilitySummaryDto {
  files: string[]
  hash: string
  definitionPath: string // 项目相对路径
  hasSidebar: boolean
  sidebarFallback?: string
  data: { path: string; access: 'read' | 'readwrite'; label?: string; list: boolean }[]
  changes?: { path: string; kind: 'added' | 'changed' | 'removed' }[]
  version: number
  canRestore: boolean
  designRunning: boolean
}

export interface CapabilityViewDto {
  instance: string
  generation: number
  sidebar: 'default' | 'loading' | 'ready' | 'error'
  main: 'blocked' | 'loading' | 'ready' | 'error'
  error?: { slot: 'sidebar' | 'main'; message: string; stack?: string }
  revision: number
  selection?: CapabilitySelection
}

export interface CapabilitySnapshotDto {
  snapshotId: string
  version: number
  time: string
  reason: string
  hash: string
  health: 'unknown' | 'ready' | 'error'
}
export interface CapabilityDataFileDto {
  path: string
  size: number
  modifiedAt: string
}
export type AgentRequestStatus = 'drafted' | 'submitted' | 'draft-exists' | 'busy'
const target = { workspacePath: z.string().min(1).max(32768), id: capabilityId }
export const capabilityViewSchema = z.strictObject({
  instance: z.uuid(),
  generation: z.number().int(),
  sidebar: z.enum(['default', 'loading', 'ready', 'error']),
  main: z.enum(['blocked', 'loading', 'ready', 'error']),
  error: z
    .strictObject({
      slot: z.enum(['main', 'sidebar']),
      message: z.string().max(8192),
      stack: z.string().max(32768).optional(),
    })
    .optional(),
  revision: z.number().int(),
  selection: selectionSchema.optional(),
})
export const capabilityEvents = {
  changed: z.strictObject({ ...target, id: capabilityId.nullable(), reason: z.string().max(128) }),
  viewChanged: z.strictObject({ ...target, view: capabilityViewSchema }),
  agentRequest: z.strictObject({
    ...target,
    instance: z.uuid(),
    requestId: z.uuid(),
    message: z.string().min(1).max(8000),
    selection: selectionSchema.optional(),
    submit: z.boolean(),
  }),
  designFinished: z.strictObject({
    ...target,
    runId: z.string().max(512),
    trusted: z.boolean(),
    changedData: z.array(z.string().max(512)).max(1000),
    notice: z.string().max(2048).optional(),
  }),
}
export const customCapabilityIpcEvents = {
  changed: 'customCapability:changed',
  viewChanged: 'customCapability:viewChanged',
  agentRequest: 'customCapability:agentRequest',
  designFinished: 'customCapability:designFinished',
} as const
export const customCapabilityIpc = {
  list: defineIpcCall<[CapabilityInputs['list']], CapabilityListDto>(
    'customCapability:list',
    'local-root',
  ),
  open: defineIpcCall<[CapabilityInputs['open']], CapabilityDetailDto>(
    'customCapability:open',
    'local-root',
  ),
  create: defineIpcCall<[CapabilityInputs['create']], CapabilityDetailDto>(
    'customCapability:create',
    'local-root',
  ),
  rename: defineIpcCall<[CapabilityInputs['rename']], CapabilityDetailDto>(
    'customCapability:rename',
    'local-root',
  ),
  setSidebar: defineIpcCall<[CapabilityInputs['setSidebar']], CapabilityDetailDto>(
    'customCapability:setSidebar',
    'local-root',
  ),
  remove: defineIpcCall<[CapabilityInputs['remove']], void>(
    'customCapability:remove',
    'local-root',
  ),
  trust: defineIpcCall<[CapabilityInputs['trust']], CapabilityDetailDto>(
    'customCapability:trust',
    'local-root',
  ),
  snapshots: defineIpcCall<[CapabilityInputs['snapshots']], CapabilitySnapshotDto[]>(
    'customCapability:snapshots',
    'local-root',
  ),
  restore: defineIpcCall<[CapabilityInputs['restore']], CapabilityDetailDto>(
    'customCapability:restore',
    'local-root',
  ),
  mount: defineIpcCall<[CapabilityInputs['mount']], CapabilityViewDto>(
    'customCapability:mount',
    'local-root',
  ),
  bounds: defineIpcCall<[CapabilityInputs['bounds']], void>(
    'customCapability:bounds',
    'local-root',
  ),
  unmount: defineIpcCall<[CapabilityInputs['unmount']], void>(
    'customCapability:unmount',
    'local-root',
  ),
  setState: defineIpcCall<
    [CapabilityInputs['setState']],
    { revision: number; state: import('../custom-capability/capability-bridge').CapabilityState }
  >('customCapability:setState', 'local-root'),
  dataFiles: defineIpcCall<[CapabilityInputs['dataFiles']], CapabilityDataFileDto[]>(
    'customCapability:dataFiles',
    'local-root',
  ),
  session: defineIpcCall<[CapabilityInputs['session']], { conversationId: string | null }>(
    'customCapability:session',
    'local-root',
  ),
  bindSession: defineIpcCall<[CapabilityInputs['bindSession']], { conversationId: string }>(
    'customCapability:bindSession',
    'local-root',
  ),
  ackAgentRequest: defineIpcCall<[CapabilityInputs['ackAgentRequest']], void>(
    'customCapability:ackAgentRequest',
    'local-root',
  ),
}
export type CustomCapabilityApiContract = {
  [K in keyof CapabilityInputs]: (
    input: CapabilityInputs[K],
  ) => Promise<
    (typeof customCapabilityIpc)[K] extends import('./contract').IpcInvokeDefinition<
      infer _Args extends unknown[],
      infer Result
    >
      ? Result
      : never
  >
} & {
  [K in keyof typeof capabilityEvents as `on${Capitalize<K>}`]: (
    callback: (event: z.output<(typeof capabilityEvents)[K]>) => void,
  ) => () => void
}
