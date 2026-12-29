import { z } from 'zod'

const id = z.string().regex(/^[a-z][a-z0-9-]{0,99}$/)
const label = z.string().trim().min(1).max(16000)
export const hubRepo = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/(?!\.{1,2}$)[\w.-]{1,100}$/)
export const hubAction = z.union([
  // Opening may sync automatically. A manual refresh must never contact GitHub.
  z.enum(['read', 'choose', 'refresh', 'sync']),
  z.object({ connect: hubRepo }).strict(),
])
export const hubImageInput = z
  .object({
    path: z
      .string()
      .min(1)
      .max(512)
      .regex(/\.(png|jpe?g|webp)$/i),
    readAt: z.number().int().positive(),
  })
  .strict()
export const hubDocumentInput = hubImageInput.extend({
  path: z
    .string()
    .max(512)
    .regex(/^reports\/[a-z][a-z0-9-]*\/\d{4}-\d{2}-\d{2}\.md$/),
})
export type HubImageInput = z.infer<typeof hubImageInput>
export type HubAction = z.infer<typeof hubAction>

const project = z.object({
  id,
  repo: hubRepo.nullable(),
  archived: z.boolean().optional(),
  state: z.enum(['active', 'existing', 'reserved', 'unlinked']),
  scope: label,
})
export const hubRegistry = z.object({ projects: z.array(project).max(1000) })
export const hubChange = z.object({
  id: z.string().regex(/^CHG-\d{8}-\d{3}$/),
  goal: label,
  status: z.enum(['proposed', 'agreed', 'implementing', 'verifying', 'closed', 'cancelled']),
  owner: id,
  projects: z.array(id).min(1).max(1000),
  contracts: z
    .array(
      z
        .string()
        .max(256)
        .regex(/^contracts\/[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*\/v\d+\.md$/),
    )
    .max(100),
  order: label,
  rollback: label,
  acceptance: label,
  evidence: z.record(id, label),
  result: z.string().max(32000),
})
export const hubCard = z.object({
  id,
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(160).optional(),
  cover: z
    .enum([
      'workstation',
      'glasses',
      'message',
      'terminal',
      'layers',
      'key',
      'cloud',
      'inbox',
      'model',
      'chip',
      'journal',
    ])
    .optional(),
  journal: z
    .string()
    .regex(/^[^/\\.\x00-\x1f]{1,120}$/)
    .optional(),
  archived: z.boolean().optional(),
  captions: z.record(z.string().regex(/^[a-f0-9]{40}$/), z.string().max(120)).optional(),
})
export const hubCatalog = z.object({
  title: z.string().max(128).optional(),
  repository: hubRepo,
  services: z.array(id).max(100).optional(),
  cards: z.array(hubCard).max(1000).default([]),
})
export type HubCatalog = z.infer<typeof hubCatalog>
export type HubChange = z.infer<typeof hubChange>
export type HubProject = z.infer<typeof project>
export interface HubCommit {
  sha: string
  date: string
  title: string
}
export interface HubHistory {
  repo: string
  release?: { tag: string; date: string }
  branch: string
  commits: HubCommit[]
  checkedAt: number
}
export interface HubPost {
  article: string
  platform: string
  result: string
  time: string
  path: string
  link?: string
}
export interface HubOverview {
  directory: string
  repository?: string
  revision?: string
  catalog?: HubCatalog
  readAt: number
  projects: HubProject[]
  changes: HubChange[]
  issues: string[]
  files: string[]
  documents: Record<string, string>
  posts: HubPost[]
  hubHistory?: HubHistory
  homeReceipts?: Record<string, import('./project-home-v2').HomeReceipt>
  readerVersion?: number
  offline?: boolean
  cliLogin?: string
}

/** Keep the last successful version and timestamp when the bound source goes offline. */
export function offlineHubSnapshot<T extends Pick<HubOverview, 'issues'>>(
  current: T,
  message: string,
) {
  return {
    ...current,
    offline: true,
    issues: [message, ...current.issues.filter((issue) => issue !== message)],
  }
}
