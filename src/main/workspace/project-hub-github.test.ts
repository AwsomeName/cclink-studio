import { afterEach, expect, it, vi } from 'vitest'
import { githubTransport, readGithubBoard, type HubTransport } from './project-hub-github'
import { hubAction } from '../../shared/project-hub'
import { readPosts } from './project-hub'

afterEach(() => vi.unstubAllGlobals())
const repo = 'demo/hub'
const head = '1'.repeat(40)
const fileId = '2'.repeat(40)
function ref(oid: string) {
  return {
    latestRelease: { tagName: 'v1.2.3', publishedAt: '2026-12-02T12:00:00Z' },
    defaultBranchRef: {
      name: 'main',
      target: {
        oid,
        history: {
          nodes: [{ oid, messageHeadline: '更新', committedDate: '2026-12-16T18:00:00Z' }],
        },
      },
    },
  }
}
const registry = {
  projects: [
    { id: 'hub', state: 'active', repo, scope: '管理' },
    { id: 'app', state: 'existing', repo: 'demo/mobile', scope: '外部' },
    { id: 'other', state: 'existing', repo: 'another/app', scope: '其他组织' },
    { id: 'notes', state: 'unlinked', repo: null, scope: '日记' },
  ],
}
it('only queries the pinned Hub even with registered, external and unlinked projects', async () => {
  const calls: string[] = []
  const api: HubTransport = async (path, query) => {
    calls.push(query ?? path)
    if (path !== 'graphql')
      return {
        truncated: false,
        tree: [
          { type: 'blob', mode: '100644', sha: fileId, path: 'projects/registry.json', size: 1000 },
          { type: 'blob', mode: '120000', sha: head, path: 'knowledge/link.md', size: 100 },
          { type: 'blob', mode: '100644', sha: head, path: 'src/secret.json', size: 10 },
        ],
      }
    if (query?.includes('object(oid'))
      return {
        data: {
          repository: { f0: { oid: fileId, isTruncated: false, text: JSON.stringify(registry) } },
        },
      }
    return { data: { repository: ref(head) } }
  }
  const a = await readGithubBoard(api, repo)
  expect(calls[1]).toBe('repos/demo/hub/git/trees/' + head + '?recursive=1')
  expect(calls[2]).toContain(fileId)
  expect(a.files).toEqual(['projects/registry.json'])
  expect(a.hubHistory?.repo).toBe(repo)
  expect(a.hubHistory?.release?.tag).toBe('v1.2.3')
  const b = await readGithubBoard(api, repo, a)
  expect(calls).toHaveLength(4)
  expect(b.projects).toEqual(registry.projects)
  const migrated = await readGithubBoard(api, repo, { ...a, readerVersion: 2 })
  expect(migrated.readerVersion).toBe(4)
  expect(calls.filter((path) => path.includes('/git/trees/'))).toHaveLength(2)
  for (const call of calls.filter((x) => x.startsWith('query'))) {
    expect(call.match(/repository\(owner:[^)]+\)/g)).toEqual([
      'repository(owner:"demo",name:"hub")',
    ])
  }
})
it('rejects truncated Hub snapshots and malformed IPC repository identifiers', async () => {
  await expect(
    readGithubBoard(
      async (path) =>
        path === 'graphql' ? { data: { repository: ref(head) } } : { truncated: true, tree: [] },
      repo,
    ),
  ).rejects.toThrow('目录')
  for (const connect of [
    '../token',
    'user/..',
    'user/repo?token',
    'https://github.com/user/app',
    'demo/"){}',
    'user/repo/sub',
  ]) {
    expect(hubAction.safeParse({ connect }).success).toBe(false)
  }
})
it('keeps the token in main, fails closed before authentication and rejects redirects', async () => {
  const fetcher = vi.fn(async () => new Response('private response', { status: 401 }))
  vi.stubGlobal('fetch', fetcher)
  const signal = new AbortController().signal
  await expect(githubTransport('', signal)('graphql', 'query {}')).rejects.toThrow('配置')
  expect(fetcher).not.toHaveBeenCalled()
  await expect(githubTransport('demo', signal)('graphql', 'query {}')).rejects.toThrow('认证')
  expect(fetcher).toHaveBeenCalledWith(
    'https://api.github.com/graphql',
    expect.objectContaining({
      redirect: 'error',
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer demo' }),
    }),
  )
})
it('reads BOM CSV, preserving quoted newlines and ignoring draft and unsafe links', () => {
  const records = readPosts(
    '\uFEFF文章,平台,结果,最后记录时间,原稿路径,结果链接,草稿链接\r\n"内容, ""测试""\n第二行",发布站,失败,12:00,app:readme.md,javascript:x,https://example.org/draft',
  )
  expect(records).toEqual([
    {
      article: '内容, "测试"\n第二行',
      platform: '发布站',
      result: '失败',
      time: '12:00',
      path: 'app:readme.md',
    },
  ])
})

it('pins the official snapshot to main even if a repository uses another default branch', async () => {
  const wrong = ref(head)
  wrong.defaultBranchRef.name = 'draft'
  const api: HubTransport = async (path, query) => {
    expect(path).toBe('graphql')
    expect(query).toContain('ref(qualifiedName:"refs/heads/main")')
    return { data: { repository: wrong } }
  }
  await expect(readGithubBoard(api, repo)).rejects.toThrow('main')
})

it('fetches images from the bound Hub at its pinned revision and rejects unrelated or offline responses', async () => {
  const { readHubImage } = await import('./project-hub-image')
  const signal = new AbortController().signal
  const path = 'journals/demo/图 1.png'
  const source = { readAt: 1, directory: '', repository: repo, revision: head }
  const content = 'iVBORw0KGgo='
  const fetcher = vi.fn(async () =>
    Response.json({ type: 'file', encoding: 'base64', path, content, size: 8 }),
  )
  vi.stubGlobal('fetch', fetcher)
  expect(await readHubImage(source, path, 'demo', signal)).toBe('data:image/png;base64,' + content)
  expect(fetcher).toHaveBeenCalledWith(
    'https://api.github.com/repos/demo/hub/contents/journals/demo/%E5%9B%BE%201.png?ref=' + head,
    expect.objectContaining({ method: 'GET', redirect: 'error' }),
  )
  expect(await readHubImage({ ...source, offline: true }, path, 'demo', signal)).toBeNull()
  expect(await readHubImage(source, 'journals/../outside.png', 'demo', signal)).toBeNull()
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(await readHubImage(source, 'knowledge/other.png', 'demo', signal)).toBeNull()
})
