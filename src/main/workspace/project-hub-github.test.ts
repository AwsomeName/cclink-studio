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
it('pins the tree, omits links, refreshes unchanged Hub histories independently and keeps stale timestamps', async () => {
  const calls: string[] = []
  let deny = false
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
    if (query?.includes('r0:'))
      return {
        data: { r0: deny ? null : ref('a'.repeat(40)), r1: ref((deny ? 'b' : 'c').repeat(40)) },
      }
    return { data: { repository: ref(head) } }
  }
  const catalog = { repository: repo, cards: [{ id: 'notes', reference: 'demo/diary' }] }
  const a = await readGithubBoard(api, repo, catalog)
  expect(calls[1]).toBe('repos/demo/hub/git/trees/' + head + '?recursive=1')
  expect(calls[2]).toContain(fileId)
  expect(calls[3]).not.toContain('another')
  expect(a.files).toEqual(['projects/registry.json'])
  expect(a.histories['another/app'].error).toContain('跨组织')
  expect(a.histories['demo/mobile'].commits[0].sha).toBe('a'.repeat(40))
  expect(a.histories['demo/mobile'].release?.tag).toBe('v1.2.3')
  deny = true
  const b = await readGithubBoard(api, repo, catalog, a)
  expect(calls.length).toBe(6)
  expect(b.histories['demo/mobile']).toMatchObject({
    ...a.histories['demo/mobile'],
    error: expect.any(String),
  })
  expect(b.histories['demo/diary'].commits[0].sha).toBe('b'.repeat(40))
  const migrated = await readGithubBoard(api, repo, catalog, { ...a, readerVersion: undefined })
  expect(calls.filter((path) => path.includes('/git/trees/'))).toHaveLength(2)
  expect(migrated.readerVersion).toBe(2)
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
