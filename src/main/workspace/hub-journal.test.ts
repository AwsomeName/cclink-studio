import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HubJournal } from './hub-journal'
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
      defaultBranchRef: {
        name: 'main',
        target: {
          history: {
            nodes: hashes.map((h) => ({
              sha: h.repeat(40),
              date: '2026-12-20T08:00:00Z',
              title: '调整零件 ' + h,
            })),
          },
        },
      },
    },
  },
})
const api = vi.fn(async (_path: string, _query?: string) => response('a'))
const generate = vi.fn(async (_prompt: string) => '[{"index":0,"summary":"调整零件，仍需试装。"}]')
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
const allow = (v: JournalView, repo = 'team/device') =>
  run({ kind: 'policy', policy: { repos: [repo], ai: true }, ...at(v) })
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
it('requires approval, enforces the registry and reads a shared repository only once', async () => {
  const a = await open()
  expect((await collect(a)).day?.collected).toBeUndefined()
  await expect(allow(a, 'team/old')).rejects.toThrow('登记')
  await expect(allow(a, 'unknown/repo')).rejects.toThrow('登记')
  confirm.mockResolvedValueOnce(false)
  expect((await allow(a)).policy.repos).toEqual([])
  expect(api).not.toHaveBeenCalled()
  const b = await collect(await allow(a))
  expect(b.day?.sources).toMatchObject([{ status: '首次读取', projects: ['a', 'b'] }])
  await collect(b)
  expect(api).toHaveBeenCalledTimes(1)
  expect(api.mock.calls[0][1]).toContain('defaultBranchRef')
  expect(generate).not.toHaveBeenCalled()
})
it('keeps the checkpoint on failure, merges AI evidence into the newest edit without sending personal text', async () => {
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
  const update = collect(next)
  await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(3))
  await edit(next, { ...item, plan: '不允许覆盖' })
  release()
  const result = await update
  expect(result.day?.nodes[1].plan).toEqual('不允许覆盖')
  expect(result.day?.sources[0].summary).toContain('仍需试装')
  expect(generate.mock.calls[0][0]).not.toContain('周五')
  expect(generate.mock.calls[0][0]).not.toContain('开模')
  expect(generate.mock.calls[0][0]).toContain('调整零件 b')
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
  const partial = await collect(await open())
  expect(partial.day?.sources[0].status).toBe('部分记录')
  day++
  api.mockResolvedValueOnce(response('c', 'b'))
  generate.mockResolvedValueOnce('写入计划')
  const result = await collect(await open())
  expect(result.day?.sources[0].detail).toContain('AI 未返回')
  expect(result.day?.nodes[1].progress).toContain('调整零件 c\n未实测')
  expect(result.day?.nodes[1].plan).toBe(item.plan)
})
it('keeps corrected summary text across refresh and the next day, with the evidence intact', async () => {
  await collect(await allow(await open()))
  day++
  api.mockResolvedValueOnce(response('b', 'a'))
  const updated = await collect(await open())
  expect(updated.day!.nodes[1].progress).toContain('调整零件，仍需试装。\n未实测')
  const corrected = { ...updated.day!.nodes[1], progress: '已试装，仍待确认尺寸。' }
  const saved = await edit(updated, corrected)
  api.mockResolvedValueOnce(response('b', 'a'))
  const again = await collect(saved, true)
  expect(again.day!.nodes[1]).toEqual(corrected)
  expect(again.day!.sources[0].commits[0].title).toContain('调整零件 b')
  expect(again.day!.history[0].before?.progress).toContain('仍需试装')
  expect(generate).toHaveBeenCalledTimes(1)
  api.mockResolvedValueOnce(response('c', 'b', 'a'))
  const more = await collect(again, true)
  expect(more.day!.sources[0].commits).toHaveLength(2)
  expect(generate.mock.calls[1][0]).not.toContain('调整零件 b')
  expect(generate.mock.calls[1][0]).toContain('调整零件 c')
  day++
  api.mockResolvedValueOnce(response('c', 'b', 'a'))
  const another = await collect(await open())
  expect(another.day!.nodes[1].progress).toContain('仍需试装。\n已试装，仍待确认尺寸。')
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
