import { it, expect } from 'vitest'
import type { HubOverview } from '@shared/project-hub'
import { buildResearch, safeEvidence } from './research-model'
import { researchReading } from './research-reading'

const evidence = ['reports/mobile/check.md']
const row = { id: 'search', title: '搜索', status: 'verified', next: null, evidence }
const test = {
  id: 'trial',
  date: '2026-12-01',
  item: row.id,
  scope: '模拟器',
  result: 'pass',
  summary: '查找成功',
  evidence,
}
const common = {
  schema: 1,
  updated: test.date,
  summary: '查找已保存的笔记',
  questions: [],
  tests: [test],
}
const app = {
  ...common,
  id: 'mobile',
  name: '移动端',
  kind: 'app',
  commit: null,
  dependencies: [],
  decisions: [],
  links: [],
  work: [{ ...row, priority: 'P0', kind: 'task', feature: 'notes/search' }],
}
const product = {
  ...common,
  id: 'notes',
  name: '笔记',
  owner: 'mobile',
  projects: ['mobile'],
  needs: [{ id: 'find', title: '找笔记', status: 'confirmed', source: '访谈' }],
  features: [{ ...row, need: 'find', projects: ['mobile'], acceptance: '搜到目标笔记' }],
}
function fixture(): HubOverview {
  const documents = {
    'products/notes/status.json': JSON.stringify(product),
    'projects/mobile/status.json': JSON.stringify(app),
    [evidence[0]]: '搜索验收记录',
    'journals/Notes/2026-12-01/研发记录.md': '# 移动端工作\n## 下一步\n1. 复测',
  }
  return {
    files: Object.keys(documents),
    documents,
    projects: [
      { id: 'mobile', scope: '移动应用', repo: 'demo/mobile', state: 'existing' },
      { id: 'library', scope: '独立组件', repo: null, state: 'unlinked' },
    ],
    directory: '/private/test',
    cliLogin: 'test-login',
    readAt: 1,
    changes: [],
    posts: [],
    issues: [],
    histories: {},
    catalog: {
      repository: 'demo/hub',
      groups: [{ id: 'old', name: '历史目录', projects: ['mobile', 'library'] }],
      cards: [{ id: 'mobile', journal: 'Notes' }],
    },
  }
}
it('uses product membership over directory grouping and keeps product acceptance distinct from project acceptance', () => {
  const data = fixture()
  data.documents['products/notes/status.json'] = JSON.stringify({
    ...product,
    features: [{ ...product.features[0], status: 'done', next: '真机复验' }],
  })
  const r = buildResearch(data)
  expect(r.issues).toEqual([])
  expect(r.groups).toHaveLength(1)
  expect(r.groups[0].stage).toBe('待验收')
  expect(r.groups[0].members.map((p) => p.id)).toEqual(['mobile'])
  expect(r.projects[0].stage).toBe('已验证')
  expect(r.groups[0].logs).toHaveLength(1)
})
it('excludes inconsistent evidence and later same-day failures without removing the registered project', () => {
  const d = fixture()
  d.documents['projects/mobile/status.json'] = JSON.stringify({
    ...app,
    tests: [test, { ...test, id: 'again', result: 'fail' }],
  })
  const r = buildResearch(d)
  expect(r.issues).toHaveLength(1)
  expect(r.projects[0].status).toBeUndefined()
  expect(r.groups[0].status?.name).toBe('笔记')
  expect(safeEvidence(d, 'projects/mobile/status.json')).toBe(false)
  expect(safeEvidence(d, 'https://github.com/demo/mobile/commit/' + 'a'.repeat(40))).toBe(true)
  expect(safeEvidence(d, 'https://github.com/demo/other/commit/' + 'a'.repeat(40))).toBe(false)
  d.documents[evidence[0]] = ' '
  expect(buildResearch(d).issues).toHaveLength(2)
})
it('limits references to the selected project, preserves source paths and excludes unrelated local state', () => {
  const d = fixture()
  d.documents[evidence[0]] = '验收成功' + 'z'.repeat(100000)
  const r = buildResearch(d)
  const scoped = researchReading(
    r,
    ['home', 'product:notes', 'project:mobile'],
    'auto',
    evidence[0],
  )
  expect(scoped.label).toBe('移动端')
  expect(scoped.materials).toContain('验收成功')
  expect(scoped.materials).toContain(evidence[0])
  expect(scoped.materials).not.toMatch(/独立组件|private\/test|test-login/)
  expect(scoped.materials.length).toBeLessThan(19000)
  expect(researchReading(r, ['project:mobile'], 'all', '').materials).toContain('独立组件')
  expect(researchReading(r, ['home'], 'project:missing', '').materials).toBe('')
})
