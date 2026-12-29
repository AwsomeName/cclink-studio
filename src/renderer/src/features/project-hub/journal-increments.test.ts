import { describe, expect, it } from 'vitest'
import type { JournalDay, JournalNode, JournalSource } from '@shared/hub-journal'
import { journalPlans } from './journal-increments'

const today = '2026-12-24'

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
const after = day([source('b')])

const table = [
  '| 事项 | 进展记录 | 计划 |',
  '| --- | --- | --- |',
  '| **示例应用** | 已有  进展 | 计划 A |',
  '| 示例网站 |  | 计划 B |',
].join('\n')
const doc = `# 项目进度与计划\n\n## 研发\n\n我的判断\n\n${table}\n\n结尾 \n`

describe('journalPlans', () => {
  it('keeps the plan visible but does not bind it when a second row of the same name has no plan', () => {
    const repeated = doc.replace('示例网站', '示例应用').replace('计划 B', '')
    const plans = journalPlans(repeated, after)
    expect(plans.map((p) => p.plan)).toEqual(['计划 A'])
    expect(plans[0].node).toBeUndefined()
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
})
