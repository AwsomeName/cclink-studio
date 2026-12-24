import { describe, expect, it } from 'vitest'
import type { JournalDay, JournalNode, JournalSource } from '@shared/hub-journal'
import { appendJournalEvidence, journalAiWrites, journalPlans } from './journal-increments'

const today = '2026-12-24'
const brief = `${today} · 提交记录 · 修复登录`

const node = (id: string, title: string, parent: string | null, links: string[] = []) =>
  ({
    id,
    title,
    parent,
    links,
    progress: '',
    plan: '',
    status: '推进中',
    pinned: false,
    rank: 0,
  }) satisfies JournalNode

const source = (head: string, extra: Partial<JournalSource> = {}): JournalSource => ({
  repo: 'acme/app',
  branch: 'main',
  head: head.repeat(40),
  checked: 1,
  status: '有更新',
  detail: '',
  commits: [],
  summary: '',
  projects: ['app'],
  lastUpdate: { date: today, text: '修复登录' },
  ...extra,
})

const nodes = [
  node('dev', '研发', null),
  node('app-row', '示例应用', 'dev', ['app']),
  node('site-row', '示例网站', 'dev', ['site']),
]
const day = (sources: JournalSource[], list: JournalNode[] = nodes): JournalDay => ({
  version: 1,
  date: today,
  revision: 0,
  saved: 1,
  nodes: list,
  history: [],
  sources,
  reports: [],
})
const before = day([source('a')])
const after = day([source('b')])

const table = [
  '| 事项 | 进展记录 | 计划 |',
  '| --- | --- | --- |',
  '| **示例应用** | 已有  进展 | 计划 A |',
  '| 示例网站 |  | 计划 B |',
].join('\n')
const doc = `# 项目进度与计划\n\n## 研发\n\n我的判断\n\n${table}\n\n结尾 \n`
const updated = doc.replace('已有  进展', `${brief}<br>已有  进展`)

describe('appendJournalEvidence', () => {
  it('keeps the plan visible but does not bind it when a second row of the same name has no plan', () => {
    const repeated = doc.replace('示例网站', '示例应用').replace('计划 B', '')
    const plans = journalPlans(repeated, after)
    expect(plans.map((p) => p.plan)).toEqual(['计划 A'])
    expect(plans[0].node).toBeUndefined()
    expect(appendJournalEvidence(repeated, before, after)).toBe(repeated)
  })
  it('does not associate advice with a duplicated section', () => {
    const repeated = doc + '\n## 研发\n'
    expect(journalPlans(repeated, after).every((p) => !p.node)).toBe(true)
  })
  it('reads hand-edited plans and new non-engineering items from the document', () => {
    const plans = journalPlans(doc.replace('计划 A', '试装').replace('示例网站', '采购'), after)
    expect(plans.map((p) => [p.name, p.plan, p.node?.plan])).toEqual([
      ['示例应用', '试装', '试装'],
      ['采购', '计划 B', undefined],
    ])
  })
  it('adds the brief before the existing progress and keeps everything else', () => {
    expect(appendJournalEvidence(doc, before, after)).toBe(updated)
  })

  it('keeps the original line endings', () => {
    const crlf = (text: string) => text.replace(/\n/g, '\r\n')
    expect(appendJournalEvidence(crlf(doc), before, after)).toBe(crlf(updated))
  })

  it('does not write the same brief twice', () => {
    expect(appendJournalEvidence(updated, before, after)).toBe(updated)
    const spaced = doc.replace('已有  进展', `${brief.replace(/ /g, '  ')} <br />已有  进展`)
    expect(appendJournalEvidence(spaced, before, after)).toBe(spaced)
  })

  it('still writes a new brief that only prefixes an entry, or appears in the plan column', () => {
    const longer = doc.replace('已有  进展', `${brief}页<br>已有  进展`)
    expect(appendJournalEvidence(longer, before, after)).toBe(
      longer.replace(`${brief}页`, `${brief}<br>${brief}页`),
    )
    const inPlan = doc.replace('计划 A', brief)
    expect(appendJournalEvidence(inPlan, before, after)).toBe(
      inPlan.replace('已有  进展', `${brief}<br>已有  进展`),
    )
  })

  it('fills an empty cell and updates several rows', () => {
    const site = { repo: 'acme/site', projects: ['site'] }
    expect(
      appendJournalEvidence(
        doc,
        day([source('a'), source('a', site)]),
        day([source('b'), source('b', site)]),
      ),
    ).toBe(updated.replace('| 示例网站 |  |', `| 示例网站 | ${brief} |`))
  })

  it('matches titles whose pipes and tags are escaped in the document', () => {
    const list = [node('dev', 'A <b>', null), node('row', 'x|y', 'dev', ['app'])]
    const text = doc.replace('## 研发', '## A \\<b>').replace('**示例应用**', 'x\\|y')
    expect(appendJournalEvidence(text, before, day([source('b')], list))).toContain(
      `| x\\|y | ${brief}<br>已有  进展 |`,
    )
  })

  it('writes commit text literally inside one cell', () => {
    const text = 'a|b <img src=x> [c](https://x.test) **d** `e` $& \\\n下一行'
    const update = { date: today, text }
    const result = appendJournalEvidence(doc, before, day([source('b', { lastUpdate: update })]))
    expect(result).toContain(
      'a\\|b \\<img src=x> [c\\](https\\://x.test) \\*\\*d\\*\\* \\`e\\` \\$\\& \\\\<br>下一行<br>已有  进展 | 计划 A |',
    )
    expect(result.split('\n')).toHaveLength(doc.split('\n').length)
    expect(appendJournalEvidence(result, before, day([source('b', { lastUpdate: update })]))).toBe(
      result,
    )
  })

  it.each<[string, JournalDay, JournalDay]>([
    ['the head was already read', before, day([source('a')])],
    ['the source has no earlier head', day([]), after],
    ['the earlier read had no head', day([source('a', { head: undefined })]), after],
    ['the read failed', before, day([source('b', { status: '读取失败' })])],
    [
      'the update is from another day',
      before,
      day([source('b', { lastUpdate: { date: '2026-12-23', text: '修复登录' } })]),
    ],
    ['there is no update text', before, day([source('b', { lastUpdate: undefined })])],
    ['the repository has several projects', before, day([source('b', { projects: ['app', 'x'] })])],
    [
      'several items use the project',
      before,
      day([source('b')], [...nodes, node('other', '其他', 'dev', ['app'])]),
    ],
    [
      'two items have the same title',
      before,
      day([source('b')], [...nodes, node('other', '示例应用', 'dev')]),
    ],
    ['no item uses the project', before, day([source('b', { projects: ['none'] })])],
  ])('changes nothing when %s', (_, from, to) => {
    expect(appendJournalEvidence(doc, from, to)).toBe(doc)
  })

  it.each([
    ['empty', ''],
    ['free text', '## 研发\n\n示例应用：已有进展\n'],
    ['fenced code', `## 研发\n\n\`\`\`\n${table}\n\`\`\`\n`],
    ['indented code', `## 研发\n\n${table.replace(/^/gm, '    ')}\n`],
    ['an HTML comment', `## 研发\n\n<!--\n\n${table}\n\n-->\n`],
    ['a table without a group', table],
    ['another group', doc.replace('## 研发', '## 产品')],
    ['a deeper title', doc.replace('我的判断', '### 细分')],
    ['a repeated group', `${doc}\n## 研发\n`],
    ['a repeated row', doc.replace('| 示例网站 |', '| 示例应用 |')],
    ['a renamed row', doc.replace('示例应用', '示例应用二期')],
    ['a renamed column', doc.replace('进展记录', '备注')],
    ['a row with a missing cell', doc.replace(' 计划 A |', '')],
  ])('changes nothing in %s', (_, text) => {
    expect(appendJournalEvidence(text, before, after)).toBe(text)
  })
})

describe('journalAiWrites', () => {
  const ai = (text = '修复 `login` | 登录', extra: Partial<JournalSource> = {}) =>
    source('b', { lastUpdate: { date: today, text, ai: true }, ...extra })
  const prior = day([source('a')])
  const written = (s: JournalSource) => appendJournalEvidence(doc, prior, day([s]))
  it('finds an AI summary written into the one matching progress cell, despite escapes', () => {
    const s = ai()
    const text = written(s)
    expect(text).not.toBe(doc)
    expect(journalAiWrites(text, day([s]))).toEqual([s])
    // Reading the same day again later, without a new head, still recognises it.
    expect(journalAiWrites(text, day([{ ...s, status: '无新提交' }]))).toHaveLength(1)
  })
  it('ignores plain commit records, other days, titles, plans and hand-written text', () => {
    const s = ai('修复登录')
    const plain = source('b')
    expect(journalAiWrites(written(plain), day([plain]))).toEqual([])
    const old = ai('修复登录', { lastUpdate: { date: '2026-12-23', text: '修复登录', ai: true } })
    expect(journalAiWrites(written(s), day([old]))).toEqual([])
    expect(journalAiWrites(doc.replace('计划 A', '修复登录'), day([s]))).toEqual([])
    expect(journalAiWrites(doc.replace('已有  进展', '修复登录'), day([s]))).toEqual([])
    const brief = `${today} · AI 摘要 · 修复登录`
    expect(journalAiWrites(doc.replace('计划 A', brief), day([s]))).toEqual([])
    expect(journalAiWrites(doc.replace('## 研发', '## ' + brief), day([s]))).toEqual([])
  })
  it('does not count an earlier summary that only starts with the current one', () => {
    const earlier = ai('修复登录页')
    const text = written(earlier)
    expect(journalAiWrites(text, day([earlier]))).toHaveLength(1)
    expect(journalAiWrites(text, day([ai('修复登录')]))).toEqual([])
    const multi = ai('第一行\n第二行')
    expect(journalAiWrites(written(multi), day([multi]))).toHaveLength(1)
  })
  it('ignores a shared repository', () => {
    const s = ai('修复登录')
    const text = written(s)
    expect(journalAiWrites(text, day([{ ...s, projects: ['app', 'site'] }]))).toEqual([])
    expect(journalAiWrites(text, day([s, { ...s, projects: ['site'] }]))).toEqual([])
  })
})
