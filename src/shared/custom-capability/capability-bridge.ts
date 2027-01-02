import type { ProjectFileCode as BridgeCode } from '../project-file-error'
import { validHomePath } from '../studio-home'
import { z } from 'zod'
import { isCapabilityDataPath, isCapabilityDataPattern } from './capability-schema'

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type CapabilityState = { [key: string]: Json }

export interface CapabilitySelection {
  id: string // ≤ 200
  title: string // ≤ 200
  path?: string // 必须命中声明数据
  summary?: string // ≤ 4000
}

export interface StudioCapability {
  readonly version: 1
  readonly slot: 'sidebar' | 'main'
  getInfo(): Promise<{
    workspaceKind: 'local' | 'remote'
    online: boolean
    canWriteFiles: boolean
    readOnlyReason?: string
  }>
  getState(): Promise<{ revision: number; state: CapabilityState }>
  setState(patch: CapabilityState): Promise<{ revision: number; state: CapabilityState }>
  onStateChange(
    cb: (e: {
      revision: number
      state: CapabilityState
      source: 'sidebar' | 'main' | 'host'
    }) => void,
  ): () => void
  openFile(path: string): Promise<void>
  readFile(path: string): Promise<{ path: string; content: string; hash: string }>
  writeFile(
    path: string,
    content: string,
    options: { expectedHash: string | null },
  ): Promise<{ path: string; hash: string }>
  listFiles(
    pattern?: string,
  ): Promise<{ files: { path: string; size: number; modifiedAt: string }[]; truncated: boolean }>
  onFilesChange(cb: (e: { paths: string[] }) => void): () => void
  sendToWorkAgent(input: {
    message: string // 1–8000
    selection?: CapabilitySelection
    submit?: boolean // 默认 false
  }): Promise<{ status: 'drafted' | 'submitted' | 'draft-exists' | 'busy' }>
  reportError(error: { message: string; stack?: string }): void
}

export const capabilityInvoke = 'capabilityView:invoke'
export const capabilityViewIpcEvents = { event: 'capabilityView:event' } as const
export type Slot = StudioCapability['slot']
export type BridgeEvent =
  | {
      type: 'state-changed'
      payload: Parameters<Parameters<StudioCapability['onStateChange']>[0]>[0]
    }
  | { type: 'files-changed'; payload: { paths: string[] } }

export const selectionSchema = z.strictObject({
  id: z.string().max(200),
  title: z.string().max(200),
  path: z.string().refine(isCapabilityDataPath).optional(),
  summary: z.string().max(4000).optional(),
})

export { ProjectFileError as CapabilityError, errorMessages } from '../project-file-error'
export type { BridgeCode }
export type BridgeResponse<T = unknown> =
  | { ok: true; value: T }
  | { ok: false; code: BridgeCode; message: string }

export const capabilityFilePath = z.string().max(1024).refine(validHomePath)
const path = z.string().refine(isCapabilityDataPath)
export const statePatch = z.custom<CapabilityState>(
  (value) => !!value && typeof value === 'object' && !Array.isArray(value),
)
export const bridgeRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready') }),
  z.strictObject({ type: z.literal('getInfo') }),
  z.strictObject({ type: z.literal('getState') }),
  z.strictObject({
    type: z.literal('setState'),
    patch: statePatch,
  }),
  z.strictObject({ type: z.literal('openFile'), path: capabilityFilePath }),
  z.strictObject({ type: z.literal('readFile'), path }),
  z.strictObject({
    type: z.literal('writeFile'),
    path,
    content: z.string(),
    expectedHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
  }),
  z.strictObject({
    type: z.literal('listFiles'),
    pattern: z.string().refine(isCapabilityDataPattern).optional(),
  }),
  z.strictObject({
    type: z.literal('sendToWorkAgent'),
    message: z.string().min(1).max(8000),
    selection: selectionSchema.optional(),
    submit: z.boolean().default(false),
  }),
  z.strictObject({
    type: z.literal('reportError'),
    message: z.string().max(2048),
    stack: z.string().max(8192).optional(),
  }),
])
export type BridgeRequest = z.infer<typeof bridgeRequest>
