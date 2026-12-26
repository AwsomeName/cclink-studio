import { z } from 'zod'

const id = z.string().uuid()
const key = z.string().min(1).max(512)
const name = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
const version = z.number().int().positive()
export const memoryFolder = z.strictObject({
  id,
  name,
  search: z.boolean(),
  github: z.boolean(),
  cloudflare: z.boolean(),
})
export const memoryAgents = ['codex', 'claude-code', 'claude-local', 'opencode', 'agy'] as const
export const memoryDraft = z.strictObject({
  title: name,
  text: z.string().trim().min(1).max(32000),
  folder: id,
  enabled: z.boolean(),
  inject: z.boolean(),
  workspace: key.nullable(),
  agent: z.enum(memoryAgents).nullable(),
})
export const personalEntry = memoryDraft.extend({
  id,
  version,
  createdAt: version,
  updatedAt: version,
  source: key,
})
const target = z.enum(['github', 'cloudflare'])
const account = z.string().regex(/^[a-f0-9]{32}$/)
export const receipt = z.strictObject({ id, version, at: version })
export const deployment = z.strictObject({
  account,
  email: z.string().email().max(254),
  name: z.string().regex(/^studio-memory-[a-f0-9]{24}$/),
  domain: z
    .string()
    .regex(/^[a-z0-9-]{1,63}$/)
    .optional(),
  db: id.optional(),
  app: id.optional(),
  aud: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  team: z
    .string()
    .regex(/^[a-z0-9-]+\.cloudflareaccess\.com$/)
    .optional(),
  worker: key.optional(),
  step: z.number().int().min(0).max(5),
  error: key.optional(),
  challenge: id.optional(),
  existing: z.boolean(),
})
export const memoryTarget = z.strictObject({
  destination: key.optional(),
  copies: z.array(receipt),
  pending: z.array(id),
  error: key.optional(),
  head: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
  attempts: z.array(z.string().regex(/^[a-f0-9]{64}$/)).default([]),
})
const session = { conversation: key, run: key }
export const memoryUse = z.strictObject({
  ...session,
  id,
  version,
  workspace: key,
  agent: key,
  mode: z.enum(['注入', '搜索', '预算省略']),
  at: version,
})
export const library = z.strictObject({
  format: z.literal(1),
  installation: id,
  revision: version,
  folders: z.array(memoryFolder).min(1).max(200),
  entries: z.array(personalEntry).max(2000),
  githubRepository: z
    .string()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
    .optional(),
  github: memoryTarget,
  cloudflare: memoryTarget,
  deploy: deployment.optional(),
  uses: z.array(memoryUse).max(500),
  sessions: z.record(z.string(), z.array(z.object({ id, version }))).default({}),
})
const revision = { revision: version }
export const memoryRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list') }),
  z.strictObject({
    op: z.literal('githubRepo'),
    ...revision,
    repository: z.string().trim().max(200).nullable(),
  }),
  z.strictObject({
    op: z.literal('folder'),
    ...revision,
    folder: memoryFolder,
    github: key.optional(),
    cloudflare: key.optional(),
  }),
  z.strictObject({ op: z.literal('removeFolder'), ...revision, id }),
  z.strictObject({
    op: z.literal('save'),
    ...revision,
    draft: memoryDraft,
    id: id.optional(),
    file: name.optional(),
  }),
  z.strictObject({ op: z.literal('remove'), ...revision, id }),
  z.strictObject({ op: z.literal('sync'), target }),
  z.strictObject({
    op: z.literal('deploy'),
    account,
    email: deployment.shape.email,
    existing: deployment.shape.name.optional(),
  }),
  z.strictObject({ op: z.literal('retry') }),
  z.strictObject({ op: z.literal('open') }),
  z.strictObject({ op: z.literal('review'), ...session }),
  z.strictObject({
    op: z.literal('decide'),
    ...session,
    ticket: id,
    ...revision,
    draft: memoryDraft.nullable(),
  }),
])
export type MemoryRequest = z.infer<typeof memoryRequest>
export type Library = z.infer<typeof library>
export type Folder = z.infer<typeof memoryFolder>
export type Note = z.infer<typeof personalEntry>
export type Draft = z.infer<typeof memoryDraft>
export type Deployment = z.infer<typeof deployment>
export type Target = z.infer<typeof target>
export type Agent = (typeof memoryAgents)[number]
export type Projection = Pick<Note, 'id' | 'title' | 'text' | 'version' | 'folder'>
export type MemoryView = Omit<Library, 'sessions' | 'installation'> & {
  repository?: string
  personalRepository?: string
  branch: string
  running: string[]
  workspaces: { id: string; path: string }[]
}
export type MemoryReview = {
  revision: number
  folders: Folder[]
  workspace: string
  uses: (Library['uses'][number] & { title: string })[]
  proposal?: { ticket: string; text: string; source: string }
}
export type MemoryReply =
  | { review: MemoryReview }
  | { error: string }
  | { view: MemoryView }
  | { empty: true }
export function address(d?: Deployment) {
  return d?.domain ? 'https://' + d.name + '.' + d.domain + '.workers.dev' : ''
}
export function projectMemory(
  data: Pick<Library, 'folders' | 'entries'>,
  target: Target,
): Projection[] {
  const folders = new Map(data.folders.filter((f) => f[target]).map((f) => [f.id, f.name]))
  return data.entries
    .filter((e) => folders.has(e.folder))
    .map(({ id, title, text, version, folder }) => ({
      id,
      title,
      text,
      version,
      folder: folders.get(folder)!,
    }))
}
export function remaining(data: Pick<Library, 'folders' | 'entries' | Target>, target: Target) {
  const state = data[target],
    desired = projectMemory(data, target)
  const versions = new Map(desired.map((e) => [e.id, e.version]))
  const remove = [...new Set([...state.copies.map((e) => e.id), ...state.pending])].filter(
    (id) => !versions.has(id),
  )
  const previous = new Map(state.copies.map((e) => [e.id, e.version]))
  return {
    remove,
    send: desired.filter((e) => previous.get(e.id) !== e.version || state.pending.includes(e.id)),
  }
}
