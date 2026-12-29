import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HubJournal } from './hub-journal'
import { hasActualDocumentSecret } from './hub-journal-evidence'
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
const generate = vi.fn(async (_prompt: string) => '建议')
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
it('rejects invalid dates, filesystem traversal and attempts to supply arbitrary repositories', () => {
  for (const action of [
    { kind: 'open', date: '../../foo' },
    { kind: 'open', date: '2026-02-31' },
    { kind: 'collect', date: '2026-12-21', revision: 1, manual: true, repo: 'user/other' },
  ])
    expect(journalCommand.safeParse({ source: 's', readAt: 1, action }).success).toBe(false)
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
