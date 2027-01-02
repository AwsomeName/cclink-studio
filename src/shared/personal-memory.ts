import { gitHubRepositoryNameSchema } from './ipc/git-backup-schema'
import { z } from 'zod'
import { parseGitHubHttpsRepository } from './git/project-sync'

const id = z.string().uuid()
const key = z.string().min(1).max(512)
const name = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
const version = z.number().int().positive()
const repository = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
const githubTarget = z.strictObject({
  kind: z.enum(['create', 'existing']),
  account: z.string().min(1).max(39),
  repository: z.string().trim().min(1).max(200),
})
function parseMemoryRepository(value: string) {
  const match = /^(?:https:\/\/github\.com\/)?([a-z0-9-]+\/[a-z0-9_.-]+)\/?$/i.exec(value.trim())
  if (!match) return
  const fullName = match[1].replace(/\.git$/i, '')
  if (/\.git$/i.test(fullName)) return
  const parsed = parseGitHubHttpsRepository('https://github.com/' + fullName)
  if (parsed) return parsed.owner + '/' + parsed.name
}
export function memoryRepositoryName(target: z.infer<typeof githubTarget>) {
  if (target.kind === 'existing') return parseMemoryRepository(target.repository)
  const name = target.repository.trim()
  if (!gitHubRepositoryNameSchema.safeParse(name).success || /\.git$/i.test(name)) return
  return parseMemoryRepository(target.account + '/' + name)
}
export function sameRepository(a?: string, b?: string) {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase()
}
export const memoryFolder = z.strictObject({
  id,
  name,
  search: z.boolean(),
  knowledge: z.boolean().default(false),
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
  contentVersion: version.optional(),
  accessVersion: version.optional(),
  createdAt: version,
  updatedAt: version,
  source: key,
})
const target = z.enum(['github', 'cloudflare'])
const account = z.string().regex(/^[a-f0-9]{32}$/)
export const receipt = z.strictObject({ id, version, at: version, folder: name.optional() })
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
export const gitObjectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
const githubIdentity = z.strictObject({
  account: z.string().min(1).max(39),
  accountId: version,
  repositoryId: version,
})
export type GithubIdentity = z.infer<typeof githubIdentity>
const pushIntent = z.strictObject({
  repositoryId: version,
  ref: z.string().regex(/^refs\/heads\/studio-memory-[a-f0-9]{16}$/),
  previous: gitObjectId.nullable(),
  commit: gitObjectId,
})
export type PushIntent = z.infer<typeof pushIntent>
const ownership = {
  identity: githubIdentity.optional(),
  head: gitObjectId.optional(),
  intent: pushIntent.optional(),
}
const migration = z.strictObject({
  repository,
  identity: githubIdentity,
  folders: z.array(id),
  entries: z.array(z.strictObject({ id, version })),
  head: gitObjectId.optional(),
  absentAt: version.optional(),
})
export const memoryTarget = z.strictObject({
  destination: key.optional(),
  copies: z.array(receipt),
  pending: z.array(id),
  error: key.optional(),
  head: gitObjectId.optional(),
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
const month = z.string().regex(/^\d{4}-\d{2}$/)
const knowledgeCopy = z
  .strictObject({
    id,
    version,
    key: z.string().max(128),
    itemId: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,128}$/)
      .optional(),
    warning: z.boolean().optional(),
    status: z.enum(['intent', 'queued', 'running', 'completed', 'error', 'removing']),
    at: version,
  })
  .refine((c) => c.key === c.id + '.v' + c.version + '.md')
export type KnowledgeCopy = z.infer<typeof knowledgeCopy>
const knowledge = z
  .strictObject({
    account: account.optional(),
    instance: deployment.shape.name.optional(),
    ready: z.boolean(),
    copies: z.array(knowledgeCopy),
    usage: z.strictObject({ month, queries: z.number().int().nonnegative() }).optional(),
    blockedMonth: month.optional(),
    writeBlockedMonth: month.optional(),
    retryAt: version.optional(),
    searchRetryAt: version.optional(),
    permissionDenied: z.boolean().optional(),
    error: key.optional(),
  })
  .refine((k) => (!k.ready && !k.copies.length) || !!(k.instance && k.account))
export const utcMonth = () => new Date().toISOString().slice(0, 7)
export function knowledgeProjection(data: Pick<Library, 'entries' | 'folders'>) {
  const ids = new Set(data.folders.filter((f) => f.knowledge && f.search).map((f) => f.id))
  return data.entries.filter((e) => e.enabled && ids.has(e.folder))
}
export function knowledgePlan(data: Library) {
  const desired = knowledgeProjection(data)
  const versions = new Map(desired.map((e) => [e.id, e.version]))
  const copies = data.knowledge.copies
  const indexed = new Set(
    copies
      .filter((c) => c.status === 'completed' && versions.get(c.id) === c.version)
      .map((c) => c.id),
  )
  const remove = copies.filter(
    (c) =>
      c.status === 'removing' ||
      !versions.has(c.id) ||
      (versions.get(c.id) !== c.version && indexed.has(c.id)),
  )
  const pending = desired.filter((e) => !indexed.has(e.id))
  return { indexed, pending, remove, versions }
}
const knowledgeReceipt = z.strictObject({ id, version, confirmed: z.boolean() })
const knowledgeItem = z.strictObject({
  id,
  version,
  state: z.enum(['indexed', 'processing', 'failed', 'removing']),
})
export function knowledgeSummary(data: Library) {
  const {
    ready,
    account,
    instance,
    usage,
    error,
    blockedMonth,
    permissionDenied,
    writeBlockedMonth,
    copies,
  } = data.knowledge
  const { indexed, pending, remove, versions } = knowledgePlan(data)
  const errors = new Set(
    copies
      .filter((c) => c.status === 'error' && versions.get(c.id) === c.version && !indexed.has(c.id))
      .map((c) => c.id),
  )
  const knowledgeItems = z.array(knowledgeItem).parse([
    ...Array.from(versions, ([id, version]) => ({
      id,
      version,
      state: indexed.has(id) ? 'indexed' : errors.has(id) ? 'failed' : 'processing',
    })),
    ...remove.map(({ id, version }) => ({ id, version, state: 'removing' })),
  ])
  const failed = errors.size
  return {
    knowledgeItems,
    knowledgeReceipts: z.array(knowledgeReceipt).parse(
      copies.map(({ id, version, itemId, status }) => ({
        id,
        version,
        confirmed: !!itemId || status === 'completed',
      })),
    ),
    knowledge: {
      ready,
      account,
      instance,
      usage,
      error,
      blockedMonth,
      permissionDenied,
      writeBlockedMonth,
      ...(copies.some((c) => c.warning && versions.get(c.id) === c.version)
        ? { warning: 'Cloudflare 返回上传警告，元数据可能未被索引，请核对实例字段和过滤设置。' }
        : {}),
      pendingIds: [...new Set([...pending, ...remove].map((e) => e.id))],
      indexed: indexed.size,
      processing: pending.length - failed,
      failed,
      removing: remove.length,
    },
  }
}
export function knowledgeView(data: Library) {
  return knowledgeSummary(data).knowledge
}
export const library = z.strictObject({
  format: z.literal(1),
  knowledge: knowledge.default({ ready: false, copies: [] }),
  installation: id,
  revision: version,
  folders: z.array(memoryFolder).min(1).max(200),
  entries: z.array(personalEntry).max(2000),
  githubRepository: repository.optional(),
  pendingCleanup: z
    .array(
      z.strictObject({
        repository,
        ...ownership,
        migration: migration.optional(),
        manual: z.boolean().optional(),
        waitingFor: repository.optional(),
        error: key.optional(),
      }),
    )
    .optional(),
  retained: z.array(z.strictObject({ repository, ...ownership, ref: key })).optional(),
  github: memoryTarget.extend({
    ...ownership,
    origin: z.enum(['diary', 'independent']).optional(),
    retainedHead: gitObjectId.optional(),
    absentAt: version.optional(),
  }),
  cloudflare: memoryTarget,
  deploy: deployment.optional(),
  uses: z.array(memoryUse).max(500),
  exposures: z.record(z.string(), z.array(z.object({ id, version }))).optional(),
  pendingResets: z.record(z.string(), z.literal(true)).optional(),
  managementSessions: z.record(z.string(), z.literal(true)).optional(),
  sessions: z.record(z.string(), z.array(z.object({ id, version }))).default({}),
})
export const folderImpactConflict = '记忆已变化，请重新核对文件夹影响范围'
const impactTarget = z.strictObject({
  copies: z.array(z.strictObject({ id, version })),
  pending: z.array(id),
})
const folderImpactSchema = z.strictObject({
  entries: z.array(z.strictObject({ id, version, enabled: z.boolean() })).max(2000),
  knowledgeReceipts: z.array(knowledgeReceipt),
  knowledgeItems: z.array(knowledgeItem),
  github: impactTarget,
  cloudflare: impactTarget,
})

// The revision covers edits, but background receipts can change between polls.
export function folderImpact(
  view: Pick<
    MemoryView,
    'entries' | 'knowledgeItems' | 'knowledgeReceipts' | 'github' | 'cloudflare'
  >,
  folder: string,
): z.infer<typeof folderImpactSchema> {
  const entries = view.entries
    .filter((e) => e.folder === folder)
    .map(({ id, version, enabled }) => ({ id, version, enabled }))
  const ids = new Set(entries.map((e) => e.id))
  const included = (item: { id: string }) => ids.has(item.id)
  const target = (state: Library[Target]) => ({
    copies: state.copies.filter(included).map(({ id, version }) => ({ id, version })),
    pending: state.pending.filter((id) => ids.has(id)),
  })
  return {
    entries,
    knowledgeReceipts: view.knowledgeReceipts?.filter(included) ?? [],
    knowledgeItems: view.knowledgeItems?.filter(included) ?? [],
    github: target(view.github),
    cloudflare: target(view.cloudflare),
  }
}
const revision = { revision: version }
export function isMemorySearchProject(
  snapshot: Pick<
    import('./workspace-settings').WorkspaceSettingsSnapshot,
    'status' | 'settings' | 'customSpace'
  >,
) {
  return (
    !snapshot.customSpace &&
    (snapshot.status === 'saved' || snapshot.status === 'missing') &&
    (snapshot.settings.type === 'general' || snapshot.settings.type === 'electronics')
  )
}
export const memoryQuery = z.string().trim().min(1).max(300)
export const searchTestResult = z.strictObject({
  results: z
    .array(
      z.strictObject({
        id,
        version,
        title: name,
        folder: name,
        excerpt: z.string().max(240),
        via: z.enum(['local', 'cloud', 'both']),
      }),
    )
    .max(20),
  cloud: z.enum([
    'disabled',
    'ok',
    'monthly_limit',
    'rate_limited',
    'permission',
    'timeout',
    'offline',
  ]),
  note: z
    .enum([
      '搜索词可能包含敏感信息，仅在本机搜索，未发送至 Cloudflare。',
      '请检查 Cloudflare 连接和 AI Search:Run 权限，再在知识库面板重试。',
    ])
    .optional(),
  elapsedMs: z.number().int().nonnegative(),
  revision: version,
})
export type SearchTestResult = z.infer<typeof searchTestResult>
export const memoryRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list') }),
  z.strictObject({
    op: z.literal('searchTest'),
    query: memoryQuery,
    workspace: key,
    agent: z.enum(memoryAgents),
    ...revision,
  }),
  z.strictObject({ op: z.literal('githubInspect'), ...revision }),
  z.strictObject({
    op: z.literal('githubPreview'),
    ...revision,
    account: githubTarget.shape.account,
    parentId: id.optional(),
    repository: githubTarget.shape.repository.optional(),
    repositoryId: version.optional(),
  }),
  z.strictObject({
    op: z.literal('githubRepo'),
    previewId: id.optional(),
    ...revision,
    previous: repository.nullable(),
    target: githubTarget.nullable(),
    folders: z.array(id).max(200),
    deleteBranch: z.boolean(),
  }),
  z.strictObject({
    op: z.literal('githubCleanup'),
    ...revision,
    repository,
    action: z.enum(['retry', 'ignore']),
  }),
  z.strictObject({
    op: z.literal('folder'),
    ...revision,
    folder: memoryFolder,
    impact: folderImpactSchema.optional(),
    account: account.optional(),
    instance: deployment.shape.name.optional(),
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
  z.strictObject({ op: z.literal('knowledge'), account, ...revision }),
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
export type RepositoryChange = Extract<MemoryRequest, { op: 'githubRepo' }>
export type RepositoryProgress = {
  stage: 1 | 2 | 3
  previous: string | null
  target?: string
  create: boolean
  deleteBranch: boolean
  folders: number
  entries: number
}
export type Library = z.infer<typeof library>
export type Folder = z.infer<typeof memoryFolder>
export type Note = z.infer<typeof personalEntry>
export type Draft = z.infer<typeof memoryDraft>
export type Deployment = z.infer<typeof deployment>
export type Target = z.infer<typeof target>
export type Agent = (typeof memoryAgents)[number]
export type Projection = Pick<Note, 'id' | 'title' | 'text' | 'version' | 'folder'>
export type PersonalRepositories = {
  personalRepository?: string
  pendingPersonalRepository?: string
  canonicalPersonalRepository?: string
  changingPersonalRepository?: string
  personalUnavailable?: boolean
}
export type MemoryView = Omit<
  Library,
  | 'exposures'
  | 'pendingResets'
  | 'managementSessions'
  | 'sessions'
  | 'installation'
  | 'retained'
  | 'knowledge'
> &
  PersonalRepositories & {
    knowledge: ReturnType<typeof knowledgeView>
    knowledgeItems?: z.infer<typeof knowledgeItem>[]
    knowledgeReceipts?: z.infer<typeof knowledgeReceipt>[]
    repository?: string
    sequence?: number
    githubProgress?: RepositoryProgress
    branch: string
    running: string[]
    workspaces: { id: string; path: string }[]
  }
export function diaryRepositories(diary?: {
  repository?: string
  pendingRepository?: string
  canonicalRepository?: string
  changingRepository?: string
}): PersonalRepositories {
  return {
    personalRepository: diary?.repository,
    pendingPersonalRepository: diary?.pendingRepository,
    canonicalPersonalRepository: diary?.canonicalRepository,
    changingPersonalRepository: diary?.changingRepository,
  }
}
export function isPersonalRepository(name: string | undefined, spaces: PersonalRepositories) {
  return (
    sameRepository(name, spaces.personalRepository) ||
    sameRepository(name, spaces.pendingPersonalRepository) ||
    sameRepository(name, spaces.changingPersonalRepository) ||
    sameRepository(name, spaces.canonicalPersonalRepository)
  )
}
type GithubSelection = Pick<Library, 'githubRepository' | 'github' | 'folders'>
export function hasLegacySelection(data: GithubSelection) {
  return !data.githubRepository && !data.github.destination && data.folders.some((f) => f.github)
}
export function isLegacyRepository(data: MemoryView) {
  return (
    hasLegacySelection(data) ||
    (!!data.repository &&
      (data.github.origin === 'diary' ||
        ((!data.github.origin || !data.github.identity) &&
          (!data.githubRepository || isPersonalRepository(data.repository, data)))))
  )
}
export function needsGithubVerification(data: Pick<Library, 'github'>) {
  const { destination, head, absentAt, copies, identity, intent, retainedHead, error } = data.github
  // An unacknowledged withdrawal can leave the old manifest looking up to date
  // after a folder is reselected. Always resolve its exact commit first.
  return (
    !!destination &&
    (!identity ||
      !!intent ||
      !!retainedHead ||
      !!error ||
      (head ? !!absentAt : !absentAt || !!copies.length))
  )
}
export function repositoryProgress(
  data: Pick<Library, 'entries'>,
  input: RepositoryChange,
): RepositoryProgress {
  const selected = new Set(input.folders)
  return {
    stage: input.target ? 1 : 2,
    previous: input.previous,
    target: input.target ? memoryRepositoryName(input.target) : undefined,
    create: input.target?.kind === 'create',
    deleteBranch: input.deleteBranch,
    folders: selected.size,
    entries: data.entries.filter((e) => selected.has(e.folder)).length,
  }
}
export type MemoryReview = {
  revision: number
  folders: Folder[]
  workspace: string
  uses: (Library['uses'][number] & { title: string })[]
  proposal?: { ticket: string; text: string; source: string }
}
export type GithubPreview = {
  id: string
  generation: string
  accountId: number
  repositoryId?: number
}
export type MemoryReply =
  | { searchTest: SearchTestResult }
  | { githubPreview: GithubPreview }
  | { defaultBranch: boolean }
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
  const previous = new Map(state.copies.map((e) => [e.id, e]))
  return {
    remove,
    send: desired.filter(
      (e) =>
        previous.get(e.id)?.version !== e.version ||
        (previous.get(e.id)?.folder ?? e.folder) !== e.folder ||
        state.pending.includes(e.id),
    ),
  }
}

export function pendingMemory(data: MemoryView) {
  const entries = new Set(
    (['github', 'cloudflare'] as const).flatMap((t) => {
      const diff = remaining(data, t)
      return [...diff.remove, ...diff.send.map((e) => e.id)]
    }),
  )
  const cleanup = data.pendingCleanup?.length ?? 0
  for (const id of data.knowledge.pendingIds) entries.add(id)
  return { entries, cleanup, count: entries.size + cleanup }
}
export function githubVerified(
  data: Pick<Library, 'github' | 'cloudflare' | 'entries' | 'folders'> & PersonalRepositories,
) {
  if (
    !data.github.destination ||
    data.github.origin === 'diary' ||
    data.personalUnavailable ||
    isPersonalRepository(data.github.destination, data) ||
    needsGithubVerification(data)
  )
    return false
  const { send, remove } = remaining(data, 'github')
  return !send.length && !remove.length
}
export const projectionLimit = 1500000
export function migrationProjection(
  data: Pick<Library, 'folders' | 'entries'>,
  selected: string[],
) {
  const ids = new Set(selected)
  return projectMemory(
    { ...data, folders: data.folders.map((f) => ({ ...f, github: ids.has(f.id) })) },
    'github',
  )
}
