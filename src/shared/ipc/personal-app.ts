import type { SpaceLayout } from '../personal-space'
import { defineIpcCall } from './contract'
import type { z } from 'zod'
import type { requestSchema, customRequestSchema } from './personal-app-contract'

export type PersonalAppRequest = z.infer<typeof requestSchema>
export type SpaceIntent =
  | { op: 'open'; path: string }
  | { op: 'calendar'; dates: string[]; today: string }
  | { op: 'task'; id: string }
  | { op: 'ask'; text: string }
  | { op: 'sync' | 'settings' }
  | { op: 'setupTasks'; kind: 'all' | 'weekly' | 'monthly' | 'yearly' | 'import' }
  | { op: 'navigate'; page: Exclude<SpaceLayout['pages'][number]['id'], '文件'>; date?: string }

export type ElementStyle = Record<string, string | number>
export type SpaceChild =
  | number // index into the reviewed element's original children
  | string
  | { slot: true }
  | { field: string }
  | { tag: string; style?: ElementStyle; children: SpaceChild[] }

export interface ElementEdit {
  component: string
  at: number
  tag: string
  style?: ElementStyle
  labels?: Partial<Record<'title' | 'aria-label' | 'placeholder', string>>
  count?: number
  children?: SpaceChild[]
}

export interface SpaceComponents {
  elements: Record<string, ElementEdit>
  part?: string
}

export interface PersonalAppStatus {
  git: boolean
  usingSource?: boolean
  comparing?: boolean
  edit?: { reply: string; paths: string[] }
  canInit: boolean
  exists: boolean
  enabled: boolean
  mode: 'default' | 'preview' | 'live'
  layout?: SpaceLayout
  digest?: string
  pages?: string[]
  folders?: string[]
  // Only main can select the precompiled, reviewed application. Preview always runs isolated.
  build?: 'bundled' | 'isolated' | 'mixed'
  isolatedPages?: string[]
  actionPages?: string[]
  componentPages?: Record<string, SpaceComponents>
  /** Only scoped layout rules reconstructed by main. */
  pageStyles?: Record<string, string>
  hasViews?: boolean
  needsViews?: boolean
  intent?: SpaceIntent
  changed?: boolean
  dirty?: boolean
  error?: string
}
export type CustomRequest = z.infer<typeof customRequestSchema>
export interface CustomStatus {
  application?: import('../registered-application').RegisteredApplication
  project?: boolean
  dismissed?: boolean
  canInit?: boolean
  service?: {
    hash: string
    publisher: string
    size: number
    received: number
    phase?: 'download' | 'verify' | 'start'
    cached: boolean
    running: boolean
    granted: boolean
    error?: string
  }
  serviceError?: string
  root?: string
  origin?: string
  branch?: string
  head?: string
  mode?: 'live' | 'preview' | 'default'
  layout?: SpaceLayout
  page?: string
  digest?: string
  requested?: { path: string; write: boolean }[]
  changed?: boolean
  exists?: boolean
  enabled?: boolean
  git?: boolean
  dirty?: boolean
  error?: string
  edit?: { reply: string; paths: string[] }
}
export const personalAppIpc = {
  workspace: defineIpcCall<[CustomRequest], CustomStatus>('personal-app:workspace'),
  control: defineIpcCall<[PersonalAppRequest], PersonalAppStatus>('personal-app:control'),
} as const
export interface PersonalAppApi {
  workspace(input: CustomRequest): Promise<CustomStatus>
  control(input: PersonalAppRequest): Promise<PersonalAppStatus>
}
