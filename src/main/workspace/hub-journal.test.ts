import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HubJournal } from './hub-journal'
import { collectEvidence, hasActualDocumentSecret, lostUserContent } from './hub-journal-evidence'
import { HubReadError } from './project-hub-github'
import {
  journalCommand,
  type JournalCommand,
  type JournalNode,
  type JournalView,
} from '../../shared/hub-journal'

const section: JournalNode = {
  id: 'product',
  parent: null,
  links: [],
  title: '新品',
  progress: '只做试装，暂缓开模。',
  plan: '',
  rank: 1,
  status: '推进中',
  pinned: false,
}
const item: JournalNode = {
  ...section,
  parent: 'product',
  id: 'shell',
  links: ['a'],
  title: '外壳',
  progress: '未实测',
  plan: '周五复核',
}
const seed = { kind: 'open', seed: [section, item], reports: [] } as const
const clock = () => new Date(2026, 11, day, 7, 30)
const response = (...hashes: string[]) => ({
  data: {
    repository: {
      latestRelease: { tagName: 'v0.4.0', publishedAt: '2026-12-20T09:00:00Z' },
      defaultBranchRef: {
        name: 'main',
        target: {
          history: {
            nodes: hashes.map((h) => ({
              sha: h.repeat(40),
              date: '2026-12-20T08:00:00Z',
              title: '调整零件 ' + h,
              body: '更新公差记录 ' + h,
              changedFiles: 2,
              additions: 14,
              deletions: 3,
            })),
          },
        },
      },
      studioHome: {
        isBinary: false,
        isTruncated: false,
        text: '# Device\n\n当前仅完成首版样机焊接，尚未完成整机试装。',
      },
      readme: {
        isBinary: false,
        isTruncated: false,
        text: '# Device README\n\n外设驱动与固件仓库。',
      },
      docsReadme: null,
      changelog: null,
    },
  },
})
const compareResponse = {
  files: [
    { filename: 'firmware/sensor.c', status: 'modified', additions: 14, deletions: 3 },
    { filename: 'STUDIO_HOME.md', status: 'modified', additions: 4, deletions: 1 },
  ],
}
const synthesizedDoc = (note = '调整零件，仍需试装。') =>
  JSON.stringify({
    markdown:
      '# 项目进度与计划\n\n## 新品\n\n只做试装，暂缓开模。\n\n' +
      `| 事项 | 进展记录 | 计划 |\n| --- | --- | --- |\n| 外壳 | 2026-12-21：${note}<br>未实测 | 周五复核 |`,
    summaries: [{ repo: 'team/device', summary: note }],
  })
const api = vi.fn(async (path: string, query?: string) =>
  query
    ? response('a')
    : path.includes('/compare/') || path.includes('/commits/')
      ? compareResponse
      : {},
)
const generate = vi.fn(async (_prompt: string) => synthesizedDoc())
const confirm = vi.fn(async (_detail: string) => true)
const context = {
  workspace: '',
  signal: new AbortController().signal,
  check: () => {},
  board: {
    directory: '/registry',
    readAt: 5,
    projects: [
      { id: 'a', repo: 'team/device', scope: '结构', state: 'active' as const },
      { id: 'b', repo: 'Team/Device', scope: '共享', state: 'existing' as const },
      { id: 'c', repo: null, scope: '采购', state: 'unlinked' as const },
      { id: 'd', repo: 'team/old', scope: '归档', state: 'active' as const, archived: true },
    ],
  },
  confirm,
  connect: async () => api,
  generate,
}
let root: string, day: number, service: HubJournal
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'journal-test-')))
  context.workspace = join(root, 'workspace')
  await mkdir(context.workspace)
  day = 21
  service = new HubJournal(root, clock)
  vi.clearAllMocks()
})
afterEach(() => rm(root, { recursive: true, force: true }))
const run = (action: JournalCommand['action']) =>
  service.run(journalCommand.parse({ action, source: '/registry', readAt: 5 }), context)
const open = () => run({ ...seed, seed: [section, item], reports: [] })
const at = ({ day: d }: JournalView) => ({ date: d!.date, revision: d!.revision })
const edit = (v: JournalView, node: JournalNode) => run({ kind: 'edit', node, ...at(v) })
const allow = (v: JournalView, repo = 'team/device', ai = true) =>
  run({ kind: 'policy', policy: { repos: [repo], ai }, ...at(v) })
const collect = (v: JournalView, manual = false) => run({ kind: 'collect', manual, ...at(v) })
it('uses the diary timezone at the Seoul / Shanghai midnight boundary', async () => {
  const journal = new HubJournal(root, () => new Date('2026-12-22T15:15:00Z'))
  const cmd = journalCommand.parse({ action: seed, source: '/registry', readAt: 5 })
  const v = await journal.run(cmd, { ...context, timezone: 'Asia/Shanghai' })
  expect(v.markdownPath).toMatch(/2026-12-22\.md$/)
  expect((await journal.run(cmd, { ...context, timezone: 'Asia/Seoul' })).today).toBe('2026-12-23')
})
it('inherits the last saved text across a gap, keeps the previous date immutable and sources isolated', async () => {
  const a = await open()
  const b = await edit(a, { ...item, plan: '改在周六' })
  await expect(edit(a, item)).rejects.toThrow('内容已变化')
  day = 23
  service = new HubJournal(root, clock)
  const c = await open()
  expect(c.day?.nodes).toEqual(b.day?.nodes)
  expect(c.previous?.date).toBe('2026-12-21')
  expect(c.day?.history).toEqual([])
  await edit(c, item)
  expect((await run({ kind: 'open', date: '2026-12-21' })).day).toEqual(b.day)
  expect((await run({ kind: 'open', date: '2026-12-22' })).day).toBeUndefined()
  await expect(edit(b, item)).rejects.toThrow()
  const other = await service.run(
    { source: '/other', readAt: 5, action: { kind: 'open' } },
    { ...context, board: { ...context.board, directory: '/other' } },
  )
  expect(other.dates).toEqual([])
})
it('requires approval, enforces the registry, collects commits/files/docs once per shared repo and synthesizes on first read', async () => {
  const a = await open()
  expect((await collect(a)).day?.collected).toBeUndefined()
  await expect(allow(a, 'team/old')).rejects.toThrow('登记')
  await expect(allow(a, 'unknown/repo')).rejects.toThrow('登记')
  confirm.mockResolvedValueOnce(false)
  expect((await allow(a)).policy.repos).toEqual([])
  expect(api).not.toHaveBeenCalled()
  const b = await collect(await allow(a))
  expect(b.day?.sources).toMatchObject([
    {
      status: '首次读取',
      projects: ['a', 'b'],
      release: { tag: 'v0.4.0' },
      summary: '调整零件，仍需试装。',
    },
  ])
  expect(b.day?.sources[0].changedFiles?.map((f) => f.path)).toContain('firmware/sensor.c')
  expect(b.day?.sources[0].docs?.map((d) => d.path)).toEqual(['STUDIO_HOME.md', 'README.md'])
  expect(b.day?.synthesis?.status).toBe('pending')
  expect(b.synthesizedMarkdown).toContain('调整零件，仍需试装。')
  expect(b.synthesizedMarkdown).toContain('周五复核')
  const confirmed = await run({ kind: 'synthesis', status: 'applied', ...at(b) })
  expect(confirmed.day?.synthesis?.status).toBe('applied')
  await collect(confirmed)
  // One GraphQL query + one REST commit/compare query for the shared repository.
  expect(api.mock.calls.filter(([, q]) => Boolean(q))).toHaveLength(1)
  expect(api.mock.calls[0][1]).toContain('STUDIO_HOME.md')
  expect(generate).toHaveBeenCalledTimes(1)
  const prompt = generate.mock.calls[0][0]
  expect(prompt).toContain('baseDocument')
  expect(prompt).toContain('firmware/sensor.c')
  expect(prompt).toContain('STUDIO_HOME.md')
  expect(prompt).toContain('v0.4.0')
})
it('keeps the checkpoint on failure, merges AI evidence into the newest edit and preserves plans', async () => {
  const start = await collect(await allow(await open()))
  day++
  api.mockRejectedValueOnce(Error('fault'))
  const retry = await collect(await open())
  expect(retry.day?.sources[0].head).toEqual(start.day?.sources[0].head)
  expect(retry.day?.sources[0].status).toBe('读取失败')
  day++
  const next = await open()
  let release: () => void = () => {}
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  api.mockImplementationOnce(async () => {
    await wait
    return response('b', 'a')
  })
  api.mockResolvedValueOnce(compareResponse)
  const update = collect(next)
  await vi.waitFor(() => expect(api.mock.calls.filter(([, q]) => Boolean(q))).toHaveLength(3))
  await edit(next, { ...item, plan: '不允许覆盖' })
  release()
  const result = await update
  expect(result.day?.nodes[1].plan).toEqual('不允许覆盖')
  expect(result.day?.sources[0].summary).toContain('仍需试装')
  expect(result.synthesizedMarkdown).toContain('仍需试装')
  expect(generate.mock.calls.at(-1)?.[0]).toContain('调整零件 b')
  day++
  api.mockResolvedValueOnce(response('b', 'a'))
  const same = await collect(await open())
  expect(same.day?.sources[0].status).toBe('无新提交')
  expect(same.day?.sources[0].lastUpdate?.date).toBe('2026-12-23')
})
it('undoes only the affected fields, and suggestions have no write effect', async () => {
  const a = await edit(await open(), { ...item, plan: '周一' })
  const b = await edit(a, { ...a.day!.nodes[1], progress: '第二次试装' })
  const c = await run({ kind: 'undo', index: 0, ...at(b) })
  expect(c.day?.nodes[1]).toMatchObject({ plan: item.plan, progress: '第二次试装' })
  generate.mockResolvedValueOnce('周日再定')
  const next = await run({ kind: 'suggest', id: 'shell', instruction: '延后两天', ...at(c) })
  expect(next.suggestion).toBe('周日再定')
  expect((await open()).day).toEqual(c.day)
})
it('does not claim a truncated range is an incremental update or let invalid AI text overwrite plans', async () => {
  await collect(await allow(await open()))
  day++
  api.mockResolvedValueOnce(response('b'))
  api.mockResolvedValueOnce(compareResponse)
  const partial = await collect(await open())
  expect(partial.day?.sources[0].status).toBe('部分记录')
  day++
  api.mockResolvedValueOnce(response('c', 'b'))
  api.mockResolvedValueOnce(compareResponse)
  generate.mockResolvedValueOnce('写入计划')
  const result = await collect(await open())
  expect(result.day?.sources[0].detail).toContain('AI 未返回')
  expect(result.day?.synthesis?.status).toBe('failed')
  expect(result.synthesizedMarkdown).toBeUndefined()
  expect(result.day?.nodes[1].progress).toContain('调整零件 c')
  expect(result.day?.nodes[1].plan).toBe(item.plan)
})
it('rejects truncated AI documents and skips full-doc rewrite when the base document contains secrets', async () => {
  const opened = await open()
  const authorized = await allow(opened)
  generate.mockResolvedValueOnce(JSON.stringify({ markdown: '太短了', summaries: [] }))
  const bad = await collect(authorized)
  expect(bad.day?.synthesis?.status).toBe('failed')
  expect(bad.synthesizedMarkdown).toBeUndefined()

  day++
  const next = await open()
  const { writeFile } = await import('node:fs/promises')
  await writeFile(
    next.markdownPath!,
    '# 项目进度与计划\n\n## 新品\n\nAPI_KEY=sk-1234567890abcdef1234567890abcdef\n',
  )
  api.mockResolvedValueOnce(response('b', 'a'))
  api.mockResolvedValueOnce(compareResponse)
  generate.mockResolvedValueOnce('[{"index":0,"summary":"仅基于仓库证据概括"}]')
  const guarded = await collect(next)
  expect(guarded.day?.synthesis?.status).toBe('skipped')
  expect(guarded.synthesizedMarkdown).toBeUndefined()
  expect(guarded.day?.sources[0].summary).toBe('仅基于仓库证据概括')
  expect(generate.mock.calls.at(-1)?.[0]).not.toContain('sk-1234567890')
})
it('collects commits, changed files and docs without calling AI when ai is disabled', async () => {
  const opened = await open()
  const authorized = await allow(opened, 'team/device', false)
  const result = await collect(authorized)
  expect(generate).not.toHaveBeenCalled()
  expect(result.synthesizedMarkdown).toBeUndefined()
  expect(result.day?.sources[0].commits).toHaveLength(1)
  expect(result.day?.sources[0].changedFiles?.length).toBeGreaterThan(0)
  expect(result.day?.sources[0].docs?.length).toBe(2)
})
it('keeps corrected summary text across refresh and the next day, with the evidence intact', async () => {
  await collect(await allow(await open()))
  day++
  api.mockResolvedValueOnce(response('b', 'a'))
  api.mockResolvedValueOnce(compareResponse)
  const updated = await collect(await open())
  const applied = await run({ kind: 'synthesis', status: 'applied', ...at(updated) })
  expect(applied.day!.nodes[1].progress).toContain('调整零件，仍需试装。')
  const corrected = { ...applied.day!.nodes[1], progress: '已试装，仍待确认尺寸。' }
  const saved = await edit(applied, corrected)
  const callsBeforeRefresh = generate.mock.calls.length
  api.mockResolvedValueOnce(response('b', 'a'))
  api.mockResolvedValueOnce(compareResponse)
  const again = await collect(saved, true)
  expect(again.day!.nodes[1]).toEqual(corrected)
  expect(again.day!.sources[0].commits[0].title).toContain('调整零件 b')
  expect(again.day!.history[0].before?.progress).toContain('仍需试装')
  expect(generate).toHaveBeenCalledTimes(callsBeforeRefresh)
  api.mockResolvedValueOnce(response('c', 'b', 'a'))
  api.mockResolvedValueOnce(compareResponse)
  const more = await collect(again, true)
  expect(more.day!.sources[0].commits).toHaveLength(2)
  expect(generate.mock.calls.at(-1)?.[0]).not.toContain('调整零件 b')
  expect(generate.mock.calls.at(-1)?.[0]).toContain('调整零件 c')
  day++
  api.mockResolvedValueOnce(response('c', 'b', 'a'))
  const another = await collect(await open())
  expect(another.day!.nodes[1].progress).toContain('已试装，仍待确认尺寸。')
  expect(another.day!.nodes[0]).toEqual(section)
})
it('rejects invalid dates, filesystem traversal and attempts to supply arbitrary repositories', () => {
  for (const action of [
    { kind: 'open', date: '../../foo' },
    { kind: 'open', date: '2026-02-31' },
    { kind: 'collect', date: '2026-12-21', revision: 1, manual: true, repo: 'user/other' },
  ])
    expect(journalCommand.safeParse({ source: 's', readAt: 1, action }).success).toBe(false)
})

it('redacts secret commit titles, handles CRLF base docs, blocks URL credentials, and skips oversized docs', async () => {
  const { writeFile } = await import('node:fs/promises')
  const opened = await open()
  // CRLF line endings must NOT falsely trip secret detection.
  await writeFile(opened.markdownPath!, opened.markdown!.replace(/\n/g, '\r\n'))
  const authorized = await allow(opened)
  api.mockResolvedValueOnce({
    data: {
      repository: {
        latestRelease: { tagName: 'v1.0.0', publishedAt: null },
        defaultBranchRef: {
          name: 'main',
          target: {
            history: {
              nodes: [
                {
                  sha: 'a'.repeat(40),
                  date: '2026-12-20T08:00:00Z',
                  title: 'API_KEY=sk-secretvalue1234567890abcdef',
                  body: 'x'.repeat(6000),
                  changedFiles: 1,
                  additions: 2,
                  deletions: 1,
                },
              ],
            },
          },
        },
        studioHome: { isBinary: false, isTruncated: false, text: '# Home\n\nok' },
        readme: null,
        docsReadme: null,
        changelog: { isBinary: false, isTruncated: false, text: 'y'.repeat(250_000) },
      },
    },
  })
  api.mockResolvedValueOnce(compareResponse)
  const first = await collect(authorized)
  expect(first.day?.synthesis?.status).toBe('pending')
  expect(first.day?.sources[0].commits[0].title).toBe('[已过滤敏感提交标题]')
  expect(JSON.stringify(first.day)).not.toContain('sk-secretvalue')
  expect(generate.mock.calls.at(-1)?.[0]).not.toContain('sk-secretvalue')

  // URL credentials in base document must skip full-doc rewrite and never leak.
  day++
  const day2 = await open()
  await writeFile(
    day2.markdownPath!,
    '# 项目进度与计划\n\n## 新品\n\n连接 https://alice:hunter2@internal.example.com/db\n',
  )
  api.mockResolvedValueOnce(response('b', 'a'))
  api.mockResolvedValueOnce(compareResponse)
  generate.mockResolvedValueOnce('[{"index":0,"summary":"凭证保护摘要"}]')
  const credBlocked = await collect(day2)
  expect(credBlocked.day?.synthesis?.status).toBe('skipped')
  expect(credBlocked.synthesizedMarkdown).toBeUndefined()
  expect(generate.mock.calls.at(-1)?.[0]).not.toContain('hunter2')

  // Oversized base document (> 48k chars) must skip full-doc rewrite instead of truncating.
  day++
  const day3 = await open()
  await writeFile(
    day3.markdownPath!,
    '# 项目进度与计划\n\n## 新品\n\n' + '进度记录。'.repeat(12000),
  )
  api.mockResolvedValueOnce(response('c', 'b', 'a'))
  api.mockResolvedValueOnce(compareResponse)
  generate.mockResolvedValueOnce('[{"index":0,"summary":"超长正文保护摘要"}]')
  const oversized = await collect(day3)
  expect(oversized.day?.synthesis?.status).toBe('skipped')
  expect(oversized.day?.synthesis?.detail).toContain('上限')
  expect(oversized.synthesizedMarkdown).toBeUndefined()
})

it('does not carry stale changedFiles across days or on REST failure, and reports GraphQL rate limits', async () => {
  const first = await collect(await allow(await open()))
  expect(first.day?.sources[0].changedFiles?.length).toBeGreaterThan(0)

  // Next day with no new commits must not carry yesterday's changedFiles.
  day++
  api.mockResolvedValueOnce(response('a'))
  const unchanged = await collect(await open())
  expect(unchanged.day?.sources[0].status).toBe('无新提交')
  expect(unchanged.day?.sources[0].changedFiles).toBeUndefined()

  // Next day with new commit where REST compare fails must not show stale changedFiles.
  day++
  api.mockResolvedValueOnce(response('b', 'a'))
  api.mockRejectedValueOnce(new Error('404 compare'))
  const noFiles = await collect(await open())
  expect(noFiles.day?.sources[0].status).toBe('有更新')
  expect(noFiles.day?.sources[0].changedFiles).toBeUndefined()

  // GraphQL RATE_LIMITED surfaces clear rate-limit error.
  day++
  api.mockResolvedValueOnce({ errors: [{ type: 'RATE_LIMITED' }] })
  const limited = await collect(await open())
  expect(limited.day?.sources[0].status).toBe('读取失败')
  expect(limited.day?.sources[0].detail).toContain('限流')
})

it('does not falsely block Markdown tables mentioning API Key/Token/密码, handles AI preambles, and never falsifies dormant repos on manual refresh', async () => {
  const { writeFile } = await import('node:fs/promises')
  const opened = await open()
  const normalTable =
    '# 项目进度与计划\n\n## 新品\n\n参考 [官网](https://cclink.site)，使用@modelcontextprotocol/sdk。\n\n' +
    '| 事项 | 进展记录 | 计划 |\n| --- | --- | --- |\n' +
    '| SSH 主机 | 密码：已支持清空与留空；API Key：只用 Studio 内置配置；refresh token：可持久化 | 周五复核 |\n' +
    '| 发版 | 二次口令：不再要求人工批准 | — |\n'
  await writeFile(opened.markdownPath!, normalTable)
  const authorized = await allow(opened)
  generate.mockResolvedValueOnce(
    '已整理 [9 个仓库]（见注 [1]）：\n```json\n' +
      JSON.stringify({
        markdown: normalTable.replace(
          '密码：已支持清空与留空',
          '2026-12-21：密码：已支持清空与留空',
        ),
        summaries: [{ repo: 'team/device', summary: '完成零件调整与 API Key 校验说明' }],
      }) +
      '\n```\n以上为整理结果。',
  )
  const first = await collect(authorized)
  expect(first.day?.synthesis?.status).toBe('pending')
  expect(first.synthesizedMarkdown).toContain('密码：已支持清空与留空')
  expect(first.synthesizedMarkdown).toContain('refresh token')
  // Confirming synthesis succeeds even if day.revision bumped concurrently.
  await edit(first, { ...item, plan: '并发改计划' })
  const confirmed = await run({ kind: 'synthesis', status: 'applied', ...at(first) })
  expect(confirmed.day?.synthesis?.status).toBe('applied')

  // Protocol-relative URL credentials must still be caught and blocked.
  day++
  const day2 = await open()
  await writeFile(
    day2.markdownPath!,
    '# 项目进度与计划\n\n## 新品\n\n协议相对凭证：//admin:supersecret@internal.example.com/api\n',
  )
  api.mockResolvedValueOnce(response('b', 'a'))
  api.mockResolvedValueOnce(compareResponse)
  generate.mockResolvedValueOnce('[{"index":0,"summary":"阻断协议相对凭证"}]')
  const protoCred = await collect(day2)
  expect(protoCred.day?.synthesis?.status).toBe('skipped')
  expect(protoCred.synthesizedMarkdown).toBeUndefined()
  expect(generate.mock.calls.at(-1)?.[0]).not.toContain('supersecret')

  // Next day with no new commits: manual refresh must NOT send old commits to AI or rewrite lastUpdate.date.
  day++
  const day3 = await open()
  const callsBeforeDay3 = generate.mock.calls.length
  api.mockResolvedValueOnce(response('b', 'a'))
  const manualNoChange = await collect(day3, true)
  expect(manualNoChange.day?.sources[0].status).toBe('无新提交')
  expect(manualNoChange.day?.sources[0].lastUpdate?.date).toBe('2026-12-22')
  expect(generate).toHaveBeenCalledTimes(callsBeforeDay3)
})

it('preserves first-read status and changedFiles when enabling AI on the same first day', async () => {
  const opened = await open()
  const nonAi = await allow(opened, 'team/device', false)
  const first = await collect(nonAi)
  expect(first.day?.sources[0].status).toBe('首次读取')
  expect(first.day?.sources[0].before).toBeUndefined()
  expect(first.day?.sources[0].changedFiles?.length).toBeGreaterThan(0)

  const withAi = await allow(first, 'team/device', true)
  const second = await collect(withAi, true)
  expect(second.day?.sources[0].status).toBe('首次读取')
  expect(second.day?.sources[0].before).toBeUndefined()
  expect(second.day?.sources[0].changedFiles?.length).toBeGreaterThan(0)
  expect(second.day?.synthesis?.status).toBe('pending')
  expect(second.synthesizedMarkdown).toContain('调整零件，仍需试装。')
})

it('returns the exact text the AI started from when the document is saved again meanwhile', async () => {
  const { writeFile } = await import('node:fs/promises')
  const authorized = await allow(await open())
  const base = authorized.markdown!
  generate.mockImplementationOnce(async () => {
    await writeFile(authorized.markdownPath!, base + '\n整理期间手写的判断。\n')
    return synthesizedDoc()
  })
  const result = await collect(authorized)
  expect(result.synthesizedMarkdown).toContain('仍需试装')
  expect(result.synthesizedBase).toBe(base)
  expect(result.markdown).toContain('整理期间手写的判断。')
})

it('rejects a synthesized document that drops sections, judgements, lists or plans', () => {
  const base =
    '# 2026-12-20 进度\n\n## 新品\n\n只做试装，暂缓开模。\n\n' +
    '| 事项 | 进展记录 | 计划 |\n| --- | --- | --- |\n| **外壳** | 旧进展 | 周五复核 |\n| 电池 | 无 |  |\n\n' +
    '## 采购\n\n1. 联系供应商\n2. 比价\n\n| 物料 | 数量 |\n| --- | --- |\n| 螺丝 | 200 |\n'
  const same = base
    .replace('2026-12-20 进度', '2026-12-21 进度')
    .replace('**外壳** | 旧进展', '外壳 | 2026-12-21：调整零件<br>旧进展')
    .replace('只做试装，暂缓开模。', '**只做试装**, 暂缓开模')
    .replace('2. 比价', '- 比价')
  expect(lostUserContent(base, same)).toBeUndefined()
  for (const [from, to, lost] of [
    ['## 采购', '## 其他', '采购'],
    ['**只做试装**, 暂缓开模', '进展顺利。', '只做试装'],
    ['周五复核', '已完成', '周五复核'],
    ['| 电池 | 无 |  |\n', '', '电池'],
    ['- 比价\n', '', '比价'],
    ['| 螺丝 | 200 |', '| 螺丝 | 20 |', '螺丝'],
  ])
    expect(lostUserContent(base, same.replace(from, to))).toContain(lost)
})

it('keeps the document when AI drops a plan, and accepts a fenced one with unusable summaries', async () => {
  const authorized = await allow(await open())
  generate.mockResolvedValueOnce(synthesizedDoc().replace('周五复核', '已完成'))
  const dropped = await collect(authorized)
  expect(dropped.synthesizedMarkdown).toBeUndefined()
  expect(dropped.day?.synthesis).toMatchObject({ status: 'failed' })
  expect(dropped.day?.synthesis?.detail).toContain('周五复核')

  const { markdown } = JSON.parse(synthesizedDoc())
  generate.mockResolvedValueOnce(
    JSON.stringify({
      markdown: '```markdown\n' + markdown + '\n```',
      summaries: [
        { repo: 'team/device', summary: '' },
        null,
        { repo: 'team/device', summary: '长'.repeat(900) },
      ],
    }),
  )
  const result = await collect(dropped, true)
  expect(result.day?.synthesis?.status).toBe('pending')
  expect(result.synthesizedMarkdown).toBe(markdown + '\n')
  expect(result.day?.sources[0].summary).toHaveLength(600)
})

it('saves the evidence when the model does not answer in time', async () => {
  const authorized = await allow(await open())
  generate.mockImplementationOnce(() => new Promise<string>(() => {}))
  const result = await service.run(
    journalCommand.parse({
      action: { kind: 'collect', manual: false, ...at(authorized) },
      source: '/registry',
      readAt: 5,
    }),
    { ...context, budgetMs: 300 },
  )
  expect(result.day?.synthesis?.status).toBe('failed')
  expect(result.day?.sources[0].commits).toHaveLength(1)
  expect((await open()).day?.collected).toBeDefined()
})

it('does not send first-day evidence again once it was applied', async () => {
  const first = await collect(await allow(await open()))
  const applied = await run({ kind: 'synthesis', status: 'applied', ...at(first) })
  const again = await collect(applied, true)
  expect(generate).toHaveBeenCalledTimes(1)
  expect(again.day?.sources[0]).toMatchObject({
    status: '首次读取',
    summary: '调整零件，仍需试装。',
  })
})

it('keeps the summary of a partial range when it is read again', async () => {
  await collect(await allow(await open()))
  day++
  api.mockResolvedValueOnce(response('b'))
  const partial = await collect(await open())
  const applied = await run({ kind: 'synthesis', status: 'applied', ...at(partial) })
  api.mockResolvedValueOnce(response('b'))
  const again = await collect(applied, true)
  expect(again.day?.sources[0]).toMatchObject({
    status: '部分记录',
    summary: '调整零件，仍需试装。',
    lastUpdate: { ai: true },
  })
})

it('stops asking GitHub once the CLI or HTTP transport reports the rate limit', async () => {
  const rows = ['a/one', 'a/two', 'a/three', 'a/four', 'a/five'].map((repo) => ({
    repo,
    projects: ['a'],
    branch: '',
    checked: 0,
    status: '未授权' as const,
    detail: '',
    commits: [],
    summary: '',
  }))
  const limited = vi.fn(async () => {
    throw new HubReadError('GitHub 限流，请稍后同步。')
  })
  const { sources } = await collectEvidence(
    rows,
    { repos: rows.map((r) => r.repo), ai: true },
    async () => limited,
    generate,
    context.signal,
    '2026-12-21',
  )
  expect(limited).toHaveBeenCalledTimes(3)
  expect(sources.every((s) => s.status === '读取失败' && s.detail.includes('限流'))).toBe(true)
})

it('detects qualified, symbol-bearing and Chinese credentials without blocking ordinary prose', () => {
  for (const secret of [
    'DB_PASSWORD=hunter2222',
    'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG',
    'password=Abc!2345xyz',
    'API Key: abcdef123456',
    '**密码**：Xy7kd93k2，下一步轮换',
    '克隆 `https://alice:hunter2@h.com/a.git`',
  ])
    expect(hasActualDocumentSecret(secret), secret).toBe(true)
  for (const prose of [
    '密码：已支持清空与留空；API Key：只用 Studio 内置配置',
    'password=${DB_PASSWORD_2026}',
    'token：[轮换说明2](docs/token2.md)',
    '密钥：ed25519',
    '远端 ssh://git@github.com/team/device.git',
  ])
    expect(hasActualDocumentSecret(prose), prose).toBe(false)
})

it('keeps titles, paths and summaries that only end in a credential word', async () => {
  const reply = response('a')
  reply.data.repository.defaultBranchRef.target.history.nodes[0].title = '修复重置密码'
  api.mockResolvedValueOnce(reply)
  api.mockResolvedValueOnce({
    files: [{ filename: 'src/auth/password', status: 'modified', additions: 1, deletions: 0 }],
  })
  generate.mockResolvedValueOnce(synthesizedDoc('已支持轮换 refresh token'))
  const { day: saved } = await collect(await allow(await open()))
  expect(saved?.sources[0].commits[0].title).toBe('修复重置密码')
  expect(saved?.sources[0].changedFiles?.[0].path).toBe('src/auth/password')
  expect(saved?.sources[0].summary).toBe('已支持轮换 refresh token')
})
