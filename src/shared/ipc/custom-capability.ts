import { z } from 'zod'
import { anyRemoteWorkspaceRefSchema } from './remote-workspace-ref-schema'
import {
  capabilityFilePath,
  selectionSchema,
  type CapabilitySelection,
} from '../custom-capability/capability-bridge'
import { capabilityId } from '../custom-capability/capability-schema'
import type { CapabilityInputs } from './custom-capability-contract'
import { defineIpcCall } from './contract'

export const capabilityWorkspaceSchema = z.union([
  z.strictObject({ kind: z.literal('local'), path: z.string().min(1).max(32768) }),
  anyRemoteWorkspaceRefSchema,
])
export type CapabilityMode = 'design' | 'work'

export interface CapabilitySummaryDto {
  id: string
  identity: `custom-html:${string}`
  name: string
  description: string
  status: 'unchecked' | 'ready' | 'untrusted' | 'changed' | 'invalid' | 'unsupported-version'
  reason?: string
}
export interface CapabilityListDto {
  items: CapabilitySummaryDto[]
  canUseAgent?: boolean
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
  preview?: string
  offlineAsOf?: string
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
const target = { workspaceRef: capabilityWorkspaceSchema, id: capabilityId }
export const capabilityViewSchema = z.strictObject({
  instance: z.uuid(),
  preview: z.uuid().optional(),
  offlineAsOf: z.string().optional(),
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
  openFile: z.strictObject({
    ...target,
    instance: z.uuid(),
    generation: z.number().int(),
    path: capabilityFilePath,
  }),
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
  openFile: 'customCapability:openFile',
  agentRequest: 'customCapability:agentRequest',
  designFinished: 'customCapability:designFinished',
} as const
export const customCapabilityIpc = {
  preview: defineIpcCall<[CapabilityInputs['preview']], void>(
    'customCapability:preview',
    'workspace-ref',
  ),
  home: defineIpcCall<[CapabilityInputs['home']], string | null>(
    'customCapability:home',
    'workspace-ref',
  ),
  list: defineIpcCall<[CapabilityInputs['list']], CapabilityListDto>(
    'customCapability:list',
    'workspace-ref',
  ),
  open: defineIpcCall<[CapabilityInputs['open']], CapabilityDetailDto>(
    'customCapability:open',
    'workspace-ref',
  ),
  create: defineIpcCall<[CapabilityInputs['create']], CapabilityDetailDto>(
    'customCapability:create',
    'workspace-ref',
  ),
  rename: defineIpcCall<[CapabilityInputs['rename']], CapabilityDetailDto>(
    'customCapability:rename',
    'workspace-ref',
  ),
  setSidebar: defineIpcCall<[CapabilityInputs['setSidebar']], CapabilityDetailDto>(
    'customCapability:setSidebar',
    'workspace-ref',
  ),
  remove: defineIpcCall<[CapabilityInputs['remove']], void>(
    'customCapability:remove',
    'workspace-ref',
  ),
  trust: defineIpcCall<[CapabilityInputs['trust']], CapabilityDetailDto>(
    'customCapability:trust',
    'workspace-ref',
  ),
  snapshots: defineIpcCall<[CapabilityInputs['snapshots']], CapabilitySnapshotDto[]>(
    'customCapability:snapshots',
    'workspace-ref',
  ),
  restore: defineIpcCall<[CapabilityInputs['restore']], CapabilityDetailDto>(
    'customCapability:restore',
    'workspace-ref',
  ),
  mount: defineIpcCall<[CapabilityInputs['mount']], CapabilityViewDto>(
    'customCapability:mount',
    'workspace-ref',
  ),
  bounds: defineIpcCall<[CapabilityInputs['bounds']], void>(
    'customCapability:bounds',
    'workspace-ref',
  ),
  unmount: defineIpcCall<[CapabilityInputs['unmount']], void>(
    'customCapability:unmount',
    'workspace-ref',
  ),
  setState: defineIpcCall<
    [CapabilityInputs['setState']],
    { revision: number; state: import('../custom-capability/capability-bridge').CapabilityState }
  >('customCapability:setState', 'workspace-ref'),
  dataFiles: defineIpcCall<[CapabilityInputs['dataFiles']], CapabilityDataFileDto[]>(
    'customCapability:dataFiles',
    'workspace-ref',
  ),
  session: defineIpcCall<[CapabilityInputs['session']], { conversationId: string | null }>(
    'customCapability:session',
    'workspace-ref',
  ),
  bindSession: defineIpcCall<[CapabilityInputs['bindSession']], { conversationId: string }>(
    'customCapability:bindSession',
    'workspace-ref',
  ),
  ackAgentRequest: defineIpcCall<[CapabilityInputs['ackAgentRequest']], void>(
    'customCapability:ackAgentRequest',
    'workspace-ref',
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
