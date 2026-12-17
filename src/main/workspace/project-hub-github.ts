import { z } from 'zod'
import {
  hubRepo,
  type HubHistory,
  type HubOverview,
  type HubCatalog,
} from '../../shared/project-hub'
import { knownFile, parseHub, selectText, MAX_FILE, type HubFile } from './project-hub'

const sha = z.string().regex(/^[a-f0-9]{40}$/)
const commit = z.object({
  oid: sha,
  committedDate: z.iso.datetime({ offset: true }),
  messageHeadline: z.string().max(16384),
})
const branch = z.object({
  name: z.string().max(255),
  target: z.object({ oid: sha, history: z.object({ nodes: z.array(commit).max(12) }) }),
})
const tree = z.object({
  truncated: z.literal(false),
  tree: z
    .array(
      z.object({
        type: z.string(),
        mode: z.string(),
        sha,
        path: z.string(),
        size: z.number().int().nonnegative().optional(),
      }),
    )
    .max(30000),
})
const response = z.object({
  data: z.record(z.string(), z.unknown()).nullish(),
  errors: z.array(z.object({ type: z.string().optional() })).optional(),
})
const blob = z.object({ oid: sha, isTruncated: z.literal(false), text: z.string().max(MAX_FILE) })
const historyFields =
  'latestRelease{tagName publishedAt} defaultBranchRef{name target{... on Commit{oid history(first:12){nodes{oid committedDate messageHeadline}}}}}'
const field = (repo: string) => {
  const [owner, name] = hubRepo.parse(repo).split('/')
  return 'repository(owner:"' + owner + '",name:"' + name + '")'
}
const needToken = '请在 Studio 设置 → API Key 与连接 → GitHub 配置可读取仓库的 Token。'
export class HubReadError extends Error {}
export type HubTransport = (path: string, query?: string) => Promise<unknown>

// Only fixed GraphQL queries and the pinned Git tree, never a URL from a document.
export function githubTransport(token: string, signal: AbortSignal): HubTransport {
  return async (path, query) => {
    if (!token) throw new HubReadError(needToken)
    const result = await fetch('https://api.github.com/' + path, {
      headers: {
        Authorization: 'Bearer ' + token,
        'User-Agent': 'CCLink-Studio',
        'Content-Type': 'application/json',
        Accept: 'application/vnd.github+json',
      },
      method: query ? 'POST' : 'GET',
      body: query ? JSON.stringify({ query }) : undefined,
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
    }).catch(() => {
      throw new HubReadError('GitHub 连接失败或超时，请检查网络。')
    })
    if (!result.ok || !result.body) {
      await result.body?.cancel()
      if (result.status === 401) throw new HubReadError('GitHub 认证已失效。' + needToken)
      if (result.status === 429 || result.headers.get('x-ratelimit-remaining') === '0')
        throw new HubReadError('GitHub 限流，请稍后刷新。')
      throw new HubReadError(
        'GitHub 读取失败（HTTP ' + result.status + '），请核对仓库地址与读取权限。',
      )
    }
    const reader = result.body.getReader(),
      parts: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        if ((size += value.length) > 10 * 1024 * 1024)
          throw new HubReadError('GitHub 返回内容超出读取上限。')
        parts.push(value)
      }
      return JSON.parse(Buffer.concat(parts).toString('utf8'))
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
}
async function query(api: HubTransport, fields: string) {
  const result = response.parse(
    await api('graphql', 'query StudioBoard{viewer{login} ' + fields + '}'),
  )
  if (result.errors?.some((e) => e.type === 'RATE_LIMITED'))
    throw new HubReadError('GitHub 限流，请稍后刷新。')
  return result.data ?? {}
}
function history(repo: string, input: unknown): HubHistory {
  const parsed = z
    .object({
      defaultBranchRef: branch.nullable(),
      latestRelease: z
        .object({
          tagName: z.string().min(1).max(255),
          publishedAt: z.iso.datetime({ offset: true }),
        })
        .nullish()
        .catch(null),
    })
    .safeParse(input)
  if (!parsed.success) throw new HubReadError('仓库不存在或没有读取权限')
  const ref = parsed.data.defaultBranchRef
  if (ref && ref.target.history.nodes[0]?.oid !== ref.target.oid)
    throw new HubReadError('默认分支提交不完整')
  return {
    repo,
    ...(parsed.data.latestRelease
      ? {
          release: {
            tag: parsed.data.latestRelease.tagName,
            date: parsed.data.latestRelease.publishedAt,
          },
        }
      : {}),
    branch: ref?.name ?? '',
    checkedAt: Date.now(),
    commits:
      ref?.target.history.nodes.map((c) => ({
        sha: c.oid,
        date: c.committedDate,
        title: c.messageHeadline.slice(0, 600),
      })) ?? [],
  }
}
function stale(repo: string, prior: HubHistory | undefined, error: unknown): HubHistory {
  return {
    ...(prior?.repo === repo ? prior : { repo, commits: [], branch: '', checkedAt: 0 }),
    error: error instanceof HubReadError ? error.message : '读取失败，请稍后刷新',
  }
}

async function getDocuments(
  api: HubTransport,
  repo: string,
  revision: string,
  preset: HubCatalog | undefined,
): Promise<HubOverview> {
  const listing = tree.safeParse(
    await api('repos/' + repo + '/git/trees/' + revision + '?recursive=1'),
  )
  if (!listing.success) throw new HubReadError('Hub 目录过大或不完整，保留上次结果。')
  const files: HubFile[] = listing.data.tree
    .filter((f) => f.type === 'blob' && /^100(644|755)$/.test(f.mode) && knownFile(f.path))
    .map((f) => ({ ...f, size: f.size ?? MAX_FILE + 1 }))
  const issues: string[] = [],
    texts = new Map<string, string>()
  const work = selectText(files, issues)
  while (work.length) {
    const group: HubFile[] = []
    let size = 0
    do {
      const next = work.shift()!
      group.push(next)
      size += next.size
    } while (work.length && group.length < 45 && size + work[0].size <= 1024 * 1024)
    const fields = group
      .map((f, i) => 'f' + i + ':object(oid:"' + f.sha + '"){... on Blob{oid isTruncated text}}')
      .join(' ')
    const data = await query(api, field(repo) + '{' + fields + '}')
    const entries = z
      .object({ repository: z.record(z.string(), z.unknown()) })
      .parse(data).repository
    group.forEach((f, i) => {
      const item = blob.safeParse(entries['f' + i])
      if (item.success && item.data.oid === f.sha && Buffer.byteLength(item.data.text) <= MAX_FILE)
        texts.set(f.path, item.data.text)
      else issues.push(f.path + ' 未返回完整文本')
    })
  }
  try {
    return parseHub('', files, texts, issues, preset, repo, revision)
  } catch {
    throw new HubReadError('未找到有效的 projects/registry.json，请检查汇总仓库。')
  }
}
export async function readGithubBoard(
  api: HubTransport,
  repo: string,
  preset?: HubCatalog,
  previous?: HubOverview,
): Promise<HubOverview> {
  const head = history(repo, (await query(api, field(repo) + '{' + historyFields + '}')).repository)
  const revision = head.commits[0]?.sha
  if (!revision) throw new HubReadError('Hub 默认分支没有提交。')
  const prior = previous?.repository === repo ? previous : undefined
  // Re-check business repositories even when the Hub itself hasn't changed.
  const data =
    prior?.revision === revision &&
    prior.readerVersion === 2 &&
    !prior.issues.length &&
    (prior.files.includes('projects/board.json') ||
      JSON.stringify(prior.catalog) === JSON.stringify(preset))
      ? { ...prior, readAt: Date.now(), histories: {}, offline: false }
      : await getDocuments(api, repo, revision, preset)
  const histories: HubOverview['histories'] = {}
  const repos = new Set<string>()
  for (const p of data.projects) {
    // An unlinked repo may only be added explicitly by the machine's owner, not by a Markdown link.
    const reference =
      preset?.repository === repo ? preset.cards.find((c) => c.id === p.id)?.reference : undefined
    const target = p.repo ?? reference
    if (!target) continue
    if (target.toLowerCase() === repo.toLowerCase()) histories[target] = head
    else if (target.split('/')[0].toLowerCase() !== repo.split('/')[0].toLowerCase())
      histories[target] = stale(target, undefined, new HubReadError('跨组织仓库未授权'))
    else if (repos.size < 100) repos.add(target)
    else
      histories[target] = stale(
        target,
        prior?.histories[target],
        new HubReadError('超过 100 个仓库读取上限'),
      )
  }
  const todo = Array.from(repos)
  while (todo.length) {
    const batch = todo.splice(0, 20)
    try {
      const values = await query(
        api,
        batch.map((r, i) => 'r' + i + ':' + field(r) + '{' + historyFields + '}').join(' '),
      )
      batch.forEach((r, i) => {
        try {
          histories[r] = history(r, values['r' + i])
        } catch (e) {
          histories[r] = stale(r, prior?.histories[r], e)
        }
      })
    } catch (e) {
      for (const r of batch) histories[r] = stale(r, prior?.histories[r], e)
    }
  }
  return { ...data, histories, readAt: Date.now() }
}
