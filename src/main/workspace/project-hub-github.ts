import { z } from 'zod'
import { hubRepo, type HubHistory, type HubOverview } from '../../shared/project-hub'
import { knownFile, parseHub, loadHubText, MAX_FILE, type HubFile } from './project-hub'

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
    .max(100000),
})
const response = z.object({
  data: z.record(z.string(), z.unknown()).nullish(),
  errors: z.array(z.object({ type: z.string().optional() })).optional(),
})
const blob = z.object({ oid: sha, isTruncated: z.literal(false), text: z.string().max(MAX_FILE) })
const historyFields =
  'latestRelease{tagName publishedAt} defaultBranchRef:ref(qualifiedName:"refs/heads/main"){name target{... on Commit{oid history(first:12){nodes{oid committedDate messageHeadline}}}}}'
const field = (repo: string) => {
  const [owner, name] = hubRepo.parse(repo).split('/')
  return 'repository(owner:"' + owner + '",name:"' + name + '")'
}
const needToken = '请在 Studio 设置 → API Key 与连接 → GitHub 配置可读取仓库的 Token。'
export class HubReadError extends Error {}
export type HubTransport = (path: string, query?: string) => Promise<unknown>

// Only fixed GraphQL queries and the pinned Git tree, never a URL from a document.
export function githubTransport(token: string, signal: AbortSignal): HubTransport {
  const request: HubTransport = async (path, query) => {
    if (!token) throw new HubReadError(needToken)
    const identity = !query && /^repos\/[\w.-]+\/[\w.-]+$/.test(path)
    const result = await fetch('https://api.github.com/' + path, {
      headers: {
        Authorization: 'Bearer ' + token,
        'User-Agent': 'CCLink-Studio',
        'Content-Type': 'application/json',
        Accept: 'application/vnd.github+json',
      },
      method: query ? 'POST' : 'GET',
      body: query ? JSON.stringify({ query }) : undefined,
      redirect: identity ? 'manual' : 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
    }).catch(() => {
      throw new HubReadError('GitHub 连接失败或超时，请检查网络。')
    })
    if (!result.ok || !result.body) {
      await result.body?.cancel()
      // Renames redirect to the immutable repository ID. Never forward a token to a supplied URL.
      if (identity && result.status === 301) {
        const target = result.headers
          .get('location')
          ?.match(/^https:\/\/api\.github\.com\/(repositories\/\d+)$/)?.[1]
        if (target) return request(target)
      }
      if (result.status === 401) throw new HubReadError('GitHub 认证已失效。' + needToken)
      if (result.status === 429 || result.headers.get('x-ratelimit-remaining') === '0')
        throw new HubReadError('GitHub 限流，请稍后同步。')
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
        if ((size += value.length) > 48 * 1024 * 1024)
          throw new HubReadError('GitHub 返回内容超出读取上限。')
        parts.push(value)
      }
      return JSON.parse(Buffer.concat(parts).toString('utf8'))
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
  return request
}
async function query(api: HubTransport, fields: string) {
  const result = response.parse(
    await api('graphql', 'query StudioBoard{viewer{login} ' + fields + '}'),
  )
  if (result.errors?.some((e) => e.type === 'RATE_LIMITED'))
    throw new HubReadError('GitHub 限流，请稍后同步。')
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
  if (ref && (ref.name !== 'main' || ref.target.history.nodes[0]?.oid !== ref.target.oid))
    throw new HubReadError('main 分支提交不完整')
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
async function getDocuments(
  api: HubTransport,
  repo: string,
  revision: string,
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
  await loadHubText(files, issues, texts, async (work) => {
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
        if (item.success && item.data.oid === f.sha && Buffer.byteLength(item.data.text) <= f.size)
          texts.set(f.path, item.data.text)
        else issues.push(f.path + ' 未返回完整文本')
      })
    }
  })
  try {
    return parseHub('', files, texts, issues, repo, revision)
  } catch {
    throw new HubReadError('未找到有效的 projects/registry.json，请检查汇总仓库。')
  }
}
export async function readGithubBoard(
  api: HubTransport,
  repo: string,
  previous?: HubOverview,
): Promise<HubOverview> {
  const head = history(repo, (await query(api, field(repo) + '{' + historyFields + '}')).repository)
  const revision = head.commits[0]?.sha
  if (!revision) throw new HubReadError('Hub 缺少 main 分支或提交。')
  const prior = previous?.repository === repo ? previous : undefined
  // Registry URLs are navigation targets only. Never query repositories listed in a Hub.
  const data =
    prior?.revision === revision && prior.readerVersion === 5 && !prior.issues.length
      ? { ...prior, offline: false, cliLogin: undefined }
      : await getDocuments(api, repo, revision)
  return { ...data, hubHistory: head, readAt: Date.now() }
}
