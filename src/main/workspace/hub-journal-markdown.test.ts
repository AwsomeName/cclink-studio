import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { HubJournal, journalMessage } from './hub-journal'
import { JournalDocuments, journalFolder, renderJournalMarkdown } from './hub-journal-markdown'
import { journalCommand, type JournalCommand, type JournalNode } from '../../shared/hub-journal'

const section: JournalNode = {
  id: 'product',
  parent: null,
  links: [],
  title: '新品',
  progress: '只做试装。\n暂缓开模。',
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
  progress: '**未实测**',
  plan: '周五复核',
}
let root: string, workspace: string, day: number, service: HubJournal
const clock = () => new Date(2026, 11, day, 7, 30)
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'journal-md-test-')))
  workspace = join(root, 'workspace')
  await mkdir(workspace)
  day = 21
  service = new HubJournal(join(root, 'data'), clock)
})
afterEach(() => rm(root, { recursive: true, force: true }))

const run = (action: JournalCommand['action'], source = '/registry') =>
  service.run(journalCommand.parse({ action, source, readAt: 5 }), {
    workspace,
    signal: new AbortController().signal,
    check: () => {},
    board: {
      directory: source,
      readAt: 5,
      projects: [{ id: 'a', repo: null, scope: '结构', state: 'unlinked' }],
    },
    confirm: async () => true,
    connect: async () => {
      throw Error('unused')
    },
    generate: async () => '建议',
  })
const openDay = (source?: string, nodes = [section, item]) =>
  run({ kind: 'open', seed: nodes, reports: [] }, source)
const list = (path: string) => readdir(path, { recursive: true })

it('creates the first document from the seed at the dated path of its source', async () => {
  const view = await openDay()
  expect(view.markdownPath).toMatch(/\/[a-f0-9]{16}\/2026\/12\/2026-12-21\.md$/)
  expect(view.markdownPath!.startsWith(join(workspace, journalFolder) + '/')).toBe(true)
  expect(view.markdown).toBe(
    '# 项目进度与计划\n\n## 新品\n\n只做试装。\n\n暂缓开模。\n\n' +
      '| 事项 | 进展记录 | 计划 |\n| --- | --- | --- |\n| 外壳 | **未实测** | 周五复核 |\n',
  )
  expect(await readFile(view.markdownPath!, 'utf8')).toBe(view.markdown)
  expect(view.previousMarkdown).toBeUndefined()
  expect(await readdir(dirname(view.markdownPath!))).toEqual(['2026-12-21.md'])
  const other = await openDay('/other', [])
  expect(other.markdownPath).not.toBe(view.markdownPath)
  expect(other.markdown).toBe('# 项目进度与计划\n')
})

it('never overwrites edits on reopening, new reports or structured actions, and reads them back', async () => {
  const { markdownPath } = await openDay()
  await writeFile(markdownPath!, '手改\r\n')
  const again = await run({
    kind: 'open',
    seed: [section, item],
    reports: [{ id: 'a', name: 'a', repo: null, summary: '新报告', path: '' }],
  })
  expect(again.day!.nodes[1].progress).toContain('新报告')
  expect(again.markdown).toBe('手改\r\n')
  const edited = await run({
    kind: 'edit',
    node: { ...item, plan: '结构化' },
    date: again.day!.date,
    revision: again.day!.revision,
  })
  expect(edited.markdown).toBe('手改\r\n')
  await writeFile(markdownPath!, '外部改动')
  const at = { date: edited.day!.date, revision: edited.day!.revision }
  expect((await run({ kind: 'collect', manual: true, ...at })).markdown).toBe('外部改动')
  expect((await run({ kind: 'suggest', id: 'shell', instruction: '延后', ...at })).markdown).toBe(
    '外部改动',
  )
  expect(await readFile(markdownPath!, 'utf8')).toBe('外部改动')
})

it.each(['', '\uFEFF# 自由格式\r\n\r\n尾部空格  '])(
  'inherits the last saved text exactly across a gap: %j',
  async (text) => {
    const first = await openDay()
    await writeFile(first.markdownPath!, text)
    day = 24
    const next = await openDay()
    expect(next.markdown).toBe(text)
    expect(next.previousMarkdown).toBe(text)
    expect(await readFile(next.markdownPath!)).toEqual(Buffer.from(text))
    await writeFile(next.markdownPath!, '今天')
    const old = await run({ kind: 'open', date: '2026-12-21' })
    expect(old).toMatchObject({ markdown: text, markdownPath: first.markdownPath })
    const gap = await run({ kind: 'open', date: '2026-12-22' })
    expect(gap.markdown).toBeUndefined()
    expect(gap.markdownPath).toBeUndefined()
    expect(await readdir(dirname(next.markdownPath!))).toHaveLength(2)
  },
)

it('converts JSON-only history in memory and starts today from the saved JSON, not the seed', async () => {
  const first = await openDay()
  await run({
    kind: 'edit',
    node: { ...item, plan: '改在周六' },
    date: first.day!.date,
    revision: first.day!.revision,
  })
  await rm(join(workspace, journalFolder), { recursive: true })
  day = 22
  const old = await run({ kind: 'open', date: '2026-12-21' })
  expect(old.markdown).toContain('改在周六')
  expect(old.markdownPath).toBeUndefined()
  expect(await list(workspace)).toEqual([])
  const next = await openDay()
  expect(next).not.toHaveProperty('previewDate')
  expect(next.markdown).toContain('改在周六')
  expect(next.previousMarkdown).toContain('改在周六')
  expect(
    (await list(workspace)).filter((n) => n.endsWith('.md') && !n.endsWith('生成规则.md')),
  ).toEqual([expect.stringContaining('2026-12-22.md')])
  // Reopening keeps today's file and never imports again.
  await writeFile(next.markdownPath!, '今天手改')
  expect((await openDay()).markdown).toBe('今天手改')
})

it('keeps relative images and links working when a document continues in another month', async () => {
  const first = await openDay()
  const text = (image: string, link: string) =>
    `![图](${image}2026-12-21.assets/a%20b.png)\r\n<img src="${image}2026-12-21.assets/c.png" alt="c" width="160">\r\n` +
    `[说明](${link}#节) [网页](https://a.test/x) [锚点](#节) [绝对](/tmp/a.md) \`![码](x.png)\`\r\n`
  await writeFile(first.markdownPath!, text('', 'note.md'))
  day = 32 // 2027-01-01
  const january = await openDay()
  expect(january.markdownPath).toMatch(/\/2027\/01\/2027-01-01\.md$/)
  expect(january.markdown).toBe(text('../../2026/12/', '../../2026/12/note.md'))
  expect(await readFile(first.markdownPath!, 'utf8')).toBe(text('', 'note.md'))
  day = 63 // 2027-02-01: an already moved reference must not grow
  expect((await openDay()).markdown).toBe(text('../../2026/12/', '../../2026/12/note.md'))
})

it('does not present structured data as the record of a removed document', async () => {
  const first = await openDay()
  await writeFile(first.markdownPath!, '周一')
  day = 22
  const second = await openDay()
  await writeFile(second.markdownPath!, '周二')
  await rm(second.markdownPath!)
  day = 23
  const third = await openDay()
  expect(third.markdown).toBe('周一')
  expect(third.previousMarkdown).toBe('周一')
  expect(third.dates).toEqual(['2026-12-21', '2026-12-23'])
  expect((await run({ kind: 'open', date: '2026-12-22' })).markdown).toBeUndefined()
})

it('initializes today from the old record once, keeps the record, and keeps an empty today', async () => {
  const first = await openDay()
  const dataDay = join(root, 'data', 'project-panorama')
  await rm(join(workspace, journalFolder), { recursive: true })
  day = 22
  const [key] = await readdir(dataDay)
  const oldJson = await readFile(join(dataDay, key, '2026-12-21.json'), 'utf8')
  const [a, b] = await Promise.all([openDay(), openDay()])
  expect(a.markdown).toBe(first.markdown)
  expect(b.markdown).toBe(first.markdown)
  expect(await readFile(join(dataDay, key, '2026-12-21.json'), 'utf8')).toBe(oldJson)
  expect(a.dates).toEqual(['2026-12-21', '2026-12-22'])
  // The empty file is a saved document: reopening never refills it.
  await writeFile(a.markdownPath!, '')
  expect((await openDay()).markdown).toBe('')
})

it('retries a failed first document from the same records, saving today only afterwards', async () => {
  const first = await openDay()
  await rm(join(workspace, journalFolder), { recursive: true })
  day = 22
  const dataDir = join(root, 'data', 'project-panorama')
  const [key] = await readdir(dataDir)
  const report = { id: 'a', name: 'a', repo: null, summary: '今日报告', path: '' }
  const open = () => run({ kind: 'open', seed: [section, item], reports: [report] })
  const spy = vi
    .spyOn(JournalDocuments.prototype, 'create')
    .mockRejectedValueOnce(new Error('disk full'))
  try {
    await expect(open()).rejects.toThrow('disk full')
  } finally {
    spy.mockRestore()
  }
  expect(await readdir(join(dataDir, key))).not.toContain('2026-12-22.json')
  const retry = await open()
  expect(retry.markdown).toBe(first.markdown)
  expect(retry.day!.nodes[1].progress).toContain('今日报告')
  expect(await readdir(join(dataDir, key))).toContain('2026-12-22.json')
})

it('imports an existing today record with reports and no history, not yesterday', async () => {
  await openDay()
  await rm(join(workspace, journalFolder), { recursive: true })
  day = 22
  const report = { id: 'a', name: 'a', repo: null, summary: '今日报告', path: '' }
  const open = () => run({ kind: 'open', seed: [section, item], reports: [report] })
  const today = await open()
  expect(today.day!.history).toEqual([])
  await rm(join(workspace, journalFolder), { recursive: true })
  expect((await open()).markdown).toContain('今日报告')
})

it('never stores an invalid seed for a new day', async () => {
  await expect(openDay(undefined, [section, section, item])).rejects.toThrow()
  const dataDir = join(root, 'data', 'project-panorama')
  const [key] = await readdir(dataDir)
  expect((await readdir(join(dataDir, key))).filter((n) => n.endsWith('.json'))).toEqual([])
})

it('rejects the removed initialize option', () => {
  expect(() =>
    journalCommand.parse({
      source: '/r',
      readAt: 1,
      action: { kind: 'open', initialize: 'blank' },
    }),
  ).toThrow()
})

it('records a second product using the same project without choosing the first product for updates', async () => {
  const first = await openDay()
  const shared = { ...item, id: 'other:a', parent: 'other' }
  const next = await openDay(undefined, [
    section,
    item,
    { ...section, id: 'other', title: '第二产品' },
    shared,
  ])
  expect(next.day!.nodes.filter((n) => n.links.includes('a')).map((n) => n.parent)).toEqual([
    'product',
    'other',
  ])
  expect(next.markdown).toBe(first.markdown)
})

it('indexes projects registered later for matching, without touching the document or old items', async () => {
  const first = await openDay()
  await writeFile(first.markdownPath!, '手改')
  const fresh: JournalNode[] = [
    { ...section, title: '改名不覆盖' },
    { ...item, title: '改名不覆盖' },
    { ...section, id: 'other', title: '新产品' },
    { ...item, id: 'other:b', parent: 'other', links: ['b'], title: '电路' },
  ]
  const same = await openDay(undefined, fresh)
  expect(same.day!.nodes).toEqual([section, item, fresh[2], fresh[3]])
  expect(same.markdown).toBe('手改')
  expect((await openDay(undefined, fresh)).day!.revision).toBe(same.day!.revision)
  day = 22
  const more = { ...item, id: 'other:c', parent: 'other', links: ['c'], title: '天线' }
  const next = await openDay(undefined, [...fresh, more])
  expect(next.day!.nodes).toEqual([section, item, fresh[2], fresh[3], more])
  expect(next.markdown).toBe('手改')
})

it('refuses linked files, linked folders, linked workspaces and the hub directory', async () => {
  const { markdownPath } = await openDay()
  const outside = join(root, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, 'private.md'), '不可读取')
  await rm(markdownPath!)
  await symlink(join(outside, 'private.md'), markdownPath!)
  await expect(openDay()).rejects.toThrow('符号链接')
  await rm(join(workspace, journalFolder), { recursive: true })
  await symlink(outside, join(workspace, journalFolder))
  await expect(openDay()).rejects.toThrow('符号链接')
  expect(await readdir(outside)).toEqual(['private.md'])
  await rm(join(workspace, journalFolder))
  await expect(openDay(workspace)).rejects.toThrow('汇总目录')
  const real = workspace
  workspace = join(root, 'alias')
  await symlink(real, workspace)
  await expect(openDay()).rejects.toThrow('符号链接')
  expect(await list(real)).toEqual([])
})

it('refuses a nested repository', async () => {
  await mkdir(join(workspace, journalFolder, '.git'), { recursive: true })
  const error = await openDay().catch((e) => e)
  expect(journalMessage(error)).toContain('其他仓库')
})

it('keeps a file created concurrently and leaves no temporary file', async () => {
  const documents = await JournalDocuments.at(workspace, 'a'.repeat(64))
  await documents.create('2026-12-21', '先到', () => {})
  await documents.create('2026-12-21', '后到', () => {})
  expect(await documents.read('2026-12-21')).toBe('先到')
  await expect(
    documents.create('2026-12-22', '取消', () => {
      throw Error('来源已切换')
    }),
  ).rejects.toThrow('来源已切换')
  expect(await documents.dates()).toEqual(['2026-12-21'])
  expect(await readdir(dirname(documents.path('2026-12-21')))).toEqual(['2026-12-21.md'])
})

it('escapes table cells while keeping bold, links and existing escapes', () => {
  const text = renderJournalMarkdown([
    { ...section, progress: '结论\n- 甲\n- 乙\n# 不是标题', status: '暂缓' },
    {
      ...item,
      title: 'A|B',
      progress: '**重点** [链接](https://a.test/?q=1|2)\r\n已转义 \\| <script>',
      plan: '`a|b`\n\n下一步',
      status: '阻塞',
    },
    { ...item, id: 'top', title: '置顶项', progress: '', plan: '', pinned: true },
  ])
  expect(text).toContain('状态：暂缓\n\n结论\n\n- 甲\n- 乙\n\n\\# 不是标题\n\n| 事项')
  expect(text).toContain(
    '| A\\|B | 状态：阻塞<br>**重点** [链接](https://a.test/?q=1\\|2)<br>已转义 \\| \\<script> | `a\\|b`<br><br>下一步 |',
  )
  expect(text.indexOf('置顶项')).toBeLessThan(text.indexOf('A\\|B'))
})

it('creates 生成规则.md once, feeds custom rules to AI synthesis, allows custom templates, and resets cleanly', async () => {
  const repoSource = 'org/hub'
  const repoBoard = {
    repository: repoSource,
    directory: '',
    readAt: 5,
    projects: [{ id: 'a', repo: 'org/a', scope: '结构', state: 'active' as const }],
  }
  const openRepoDay = () =>
    service.run(
      journalCommand.parse({
        source: repoSource,
        readAt: 5,
        action: { kind: 'open', seed: [section, item], reports: [] },
      }),
      {
        board: repoBoard,
        workspace,
        check: () => {},
        connect: async () => async () => ({}),
        generate: async () => '',
        confirm: async () => true,
        signal: AbortSignal.timeout(5000),
      },
    )

  const first = await openRepoDay()
  expect(first.rulesPath).toBeTruthy()
  expect(first.rulesMarkdown).toContain('# 项目进度与计划 · 生成规则')
  expect(first.rulesCustomized).toBe(false)

  // User or Agent customizes 生成规则.md directly on disk.
  const customRules = [
    '# 项目进度与计划 · 生成规则',
    '## 1. 分组与项目顺序',
    '1. 供应链优先',
    '## 2. 文档结构与模板',
    '- 不用表格，改为按项目分小节的清单形式。',
  ].join('\n')
  await writeFile(first.rulesPath!, customRules)

  const reopened = await openRepoDay()
  expect(reopened.rulesMarkdown).toBe(customRules)
  expect(reopened.rulesCustomized).toBe(true)

  // Enable AI collection for the registered repo.
  const withPolicy = await service.run(
    {
      source: repoSource,
      readAt: 5,
      action: {
        kind: 'policy',
        date: '2026-12-21',
        revision: reopened.day!.revision,
        policy: { repos: ['org/a'], ai: true },
      },
    },
    {
      board: repoBoard,
      workspace,
      check: () => {},
      connect: async () => async () => ({}),
      generate: async () => '',
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )

  let capturedPrompt = ''
  const customListMarkdown = [
    '# 项目进度与计划',
    '',
    '## 供应链优先',
    '',
    '### 外壳',
    '- 进展：2026-12-21 完成首轮验证',
    '- 计划：周五复核',
  ].join('\n')

  const collected = await service.run(
    {
      source: repoSource,
      readAt: 5,
      action: {
        kind: 'collect',
        date: '2026-12-21',
        revision: withPolicy.day!.revision,
        manual: true,
      },
    },
    {
      board: repoBoard,
      workspace,
      check: () => {},
      connect: async () => async (path) => {
        if (path === 'graphql') {
          return {
            data: {
              repository: {
                defaultBranchRef: {
                  name: 'main',
                  target: {
                    history: {
                      nodes: [
                        {
                          sha: 'a'.repeat(40),
                          title: 'feat: 首轮验证完成',
                          date: '2026-12-21T01:00:00Z',
                        },
                      ],
                    },
                  },
                },
                latestRelease: null,
                studioHome: null,
                readme: null,
                docsReadme: null,
                changelog: null,
              },
            },
          }
        }
        return { files: [] }
      },
      generate: async (prompt) => {
        capturedPrompt = prompt
        return JSON.stringify({
          markdown: customListMarkdown,
          summaries: [{ repo: 'org/a', summary: '完成首轮验证' }],
        })
      },
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )

  expect(capturedPrompt).toContain('generationRules')
  expect(capturedPrompt).toContain('不用表格，改为按项目分小节的清单形式')
  // Custom-template output without Markdown tables is accepted when rules are customized.
  expect(collected.synthesizedMarkdown?.trim()).toBe(customListMarkdown)

  // Mark today's synthesis as applied, then edit 生成规则.md again without any new git commits.
  const applied = await service.run(
    {
      source: repoSource,
      readAt: 5,
      action: {
        kind: 'synthesis',
        date: '2026-12-21',
        revision: collected.day!.revision,
        status: 'applied',
      },
    },
    {
      board: repoBoard,
      workspace,
      check: () => {},
      connect: async () => async () => ({}),
      generate: async () => '',
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )
  await writeFile(first.rulesPath!, customRules + '\n- 每次整理在开头补充一句风险提醒。')
  let rerunPrompt = ''
  const rerun = await service.run(
    {
      source: repoSource,
      readAt: 5,
      action: {
        kind: 'collect',
        date: '2026-12-21',
        revision: applied.day!.revision,
        manual: true,
      },
    },
    {
      board: repoBoard,
      workspace,
      check: () => {},
      connect: async () => async (path) => {
        if (path === 'graphql') {
          return {
            data: {
              repository: {
                defaultBranchRef: {
                  name: 'main',
                  target: {
                    history: {
                      nodes: [
                        {
                          sha: 'a'.repeat(40),
                          title: 'feat: 首轮验证完成',
                          date: '2026-12-21T01:00:00Z',
                        },
                      ],
                    },
                  },
                },
                latestRelease: null,
                studioHome: null,
                readme: null,
                docsReadme: null,
                changelog: null,
              },
            },
          }
        }
        return { files: [] }
      },
      generate: async (prompt) => {
        rerunPrompt = prompt
        return JSON.stringify({
          markdown:
            '# 项目进度与计划\n\n> 风险提醒：核对交期\n\n## 供应链优先\n\n### 外壳\n- 进展：2026-12-21 完成首轮验证',
          summaries: [{ repo: 'org/a', summary: '无新提交，已按新规则重排' }],
        })
      },
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )
  expect(rerunPrompt).toContain('每次整理在开头补充一句风险提醒')
  expect(rerun.synthesizedMarkdown).toContain('风险提醒：核对交期')

  // Sensitive text in 生成规则.md must never be sent to AI synthesis and must report skipped cleanly.
  await writeFile(first.rulesPath!, '# 生成规则\napi_key=sk-1234567890abcdef123456')
  const blockedPrompts: string[] = []
  const blocked = await service.run(
    {
      source: repoSource,
      readAt: 5,
      action: {
        kind: 'collect',
        date: '2026-12-21',
        revision: rerun.day!.revision,
        manual: true,
      },
    },
    {
      board: repoBoard,
      workspace,
      check: () => {},
      connect: async () => async (path) => {
        if (path === 'graphql') {
          return {
            data: {
              repository: {
                defaultBranchRef: {
                  name: 'main',
                  target: {
                    history: {
                      nodes: [
                        {
                          sha: 'a'.repeat(40),
                          title: 'feat: 首轮验证完成',
                          date: '2026-12-21T01:00:00Z',
                        },
                      ],
                    },
                  },
                },
                latestRelease: null,
                studioHome: null,
                readme: null,
                docsReadme: null,
                changelog: null,
              },
            },
          }
        }
        return { files: [] }
      },
      generate: async (prompt) => {
        blockedPrompts.push(prompt)
        return JSON.stringify([{ index: 0, summary: '完成首轮验证' }])
      },
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )
  expect(blocked.synthesizedMarkdown).toBeUndefined()
  expect(blocked.day?.synthesis?.status).toBe('skipped')
  expect(blocked.day?.synthesis?.detail).toContain('生成规则包含疑似敏感信息')
  expect(blockedPrompts.join('\n')).not.toContain('sk-1234567890abcdef123456')

  // Resetting rules restores default content and clears customized flag.
  const reset = await service.run(
    {
      source: repoSource,
      readAt: 5,
      action: { kind: 'reset-rules', date: '2026-12-21' },
    },
    {
      board: repoBoard,
      workspace,
      check: () => {},
      connect: async () => async () => ({}),
      generate: async () => '',
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )
  expect(reset.rulesCustomized).toBe(false)
  expect(reset.rulesMarkdown).toContain('默认使用三列表格')
})

it('keeps rulesCustomized consistent on past days and triggers rerun for legacy synthesis without rulesHash', async () => {
  const repoSource = 'org/rules-past-hub'
  day = 20
  const day1Board = {
    directory: '',
    readAt: 1,
    revision: 'r1',
    repository: repoSource,
    projects: [{ id: 'a', repo: 'org/a', scope: '结构', state: 'active' as const }],
  }
  const day1Seed: JournalNode[] = [section, item]
  await service.run(
    { source: repoSource, readAt: 1, action: { kind: 'open', seed: day1Seed, reports: [] } },
    {
      board: day1Board,
      workspace,
      check: () => {},
      connect: async () => async () => ({}),
      generate: async () => '',
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )

  // Next day registers an additional project; reset rules to today's default and inspect yesterday.
  day = 21
  const day2Board = {
    directory: '',
    readAt: 2,
    revision: 'r2',
    repository: repoSource,
    projects: [
      { id: 'a', repo: 'org/a', scope: '结构', state: 'active' as const },
      { id: 'b', repo: 'org/b', scope: '电源', state: 'active' as const },
    ],
  }
  const day2Seed: JournalNode[] = [
    ...day1Seed,
    { ...item, id: 'battery', links: ['b'], title: '电池', rank: 2 },
  ]
  const day2 = await service.run(
    { source: repoSource, readAt: 2, action: { kind: 'open', seed: day2Seed, reports: [] } },
    {
      board: day2Board,
      workspace,
      check: () => {},
      connect: async () => async () => ({}),
      generate: async () => '',
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )
  const resetOnPast = await service.run(
    { source: repoSource, readAt: 2, action: { kind: 'reset-rules', date: '2026-12-20' } },
    {
      board: day2Board,
      workspace,
      check: () => {},
      connect: async () => async () => ({}),
      generate: async () => '',
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )
  expect(resetOnPast.rulesCustomized).toBe(false)

  const openPast = await service.run(
    { source: repoSource, readAt: 2, action: { kind: 'open', date: '2026-12-20' } },
    {
      board: day2Board,
      workspace,
      check: () => {},
      connect: async () => async () => ({}),
      generate: async () => '',
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )
  expect(openPast.rulesCustomized).toBe(false)

  // Simulate legacy applied synthesis record lacking rulesHash, then customize rules and collect.
  const policySaved = await service.run(
    {
      source: repoSource,
      readAt: 2,
      action: {
        kind: 'policy',
        date: '2026-12-21',
        revision: day2.day!.revision,
        policy: { repos: ['org/a'], ai: true },
      },
    },
    {
      board: day2Board,
      workspace,
      check: () => {},
      connect: async () => async () => ({}),
      generate: async () => '',
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )
  const gqlMock = async (path: string) =>
    path === 'graphql'
      ? {
          data: {
            repository: {
              defaultBranchRef: {
                name: 'main',
                target: {
                  history: {
                    nodes: [
                      {
                        sha: 'b'.repeat(40),
                        title: 'feat: 首版提交',
                        date: '2026-12-21T01:00:00Z',
                      },
                    ],
                  },
                },
              },
              latestRelease: null,
              studioHome: null,
              readme: null,
              docsReadme: null,
              changelog: null,
            },
          },
        }
      : { files: [] }
  const firstCollect = await service.run(
    {
      source: repoSource,
      readAt: 2,
      action: {
        kind: 'collect',
        date: '2026-12-21',
        revision: policySaved.day!.revision,
        manual: true,
      },
    },
    {
      board: day2Board,
      workspace,
      check: () => {},
      connect: async () => gqlMock,
      generate: async () =>
        JSON.stringify({
          markdown: day2.markdown!,
          summaries: [{ repo: 'org/a', summary: '首版提交' }],
        }),
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )
  const applied = await service.run(
    {
      source: repoSource,
      readAt: 2,
      action: {
        kind: 'synthesis',
        date: '2026-12-21',
        revision: firstCollect.day!.revision,
        status: 'applied',
      },
    },
    {
      board: day2Board,
      workspace,
      check: () => {},
      connect: async () => async () => ({}),
      generate: async () => '',
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )
  // Strip rulesHash from the persisted JSON to simulate pre-rules legacy data.
  const { createHash } = await import('node:crypto')
  const key = createHash('sha256')
    .update(JSON.stringify([workspace, repoSource]))
    .digest('hex')
  const dayJsonPath = join(root, 'data', 'project-panorama', key, '2026-12-21.json')
  const stored = JSON.parse(await readFile(dayJsonPath, 'utf8'))
  delete stored.synthesis.rulesHash
  await writeFile(dayJsonPath, JSON.stringify(stored))

  await writeFile(
    day2.rulesPath!,
    '# 项目进度与计划 · 生成规则\n\n## 1. 分组与项目顺序\n- 改为精简列表格式\n',
  )
  let rerunCalled = false
  const rerun = await service.run(
    {
      source: repoSource,
      readAt: 2,
      action: {
        kind: 'collect',
        date: '2026-12-21',
        revision: applied.day!.revision,
        manual: true,
      },
    },
    {
      board: day2Board,
      workspace,
      check: () => {},
      connect: async () => gqlMock,
      generate: async () => {
        rerunCalled = true
        return JSON.stringify({
          markdown: '# 项目进度与计划\n\n## 精简列表\n- 外壳：2026-12-21 首版提交',
          summaries: [{ repo: 'org/a', summary: '按自定义规则重新整理' }],
        })
      },
      confirm: async () => true,
      signal: AbortSignal.timeout(5000),
    },
  )
  expect(rerunCalled).toBe(true)
  expect(rerun.synthesizedMarkdown).toContain('精简列表')
})
