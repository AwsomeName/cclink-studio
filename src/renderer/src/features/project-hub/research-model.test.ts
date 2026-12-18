import { it, expect } from 'vitest'
import { hubCatalog, type HubOverview } from '@shared/project-hub'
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
    catalog: {
      repository: 'demo/hub',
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

function legacyCatalog() {
  return hubCatalog.parse({
    repository: 'demo/hub',
    groups: [{ id: 'old', name: '旧产品', projects: ['mobile', 'library'] }],
    cards: [{ id: 'mobile', journal: 'Notes' }],
  })
}

it('does not turn old settings, cached groups, journals or research directories into products', () => {
  const d = fixture()
  d.catalog = legacyCatalog()
  expect(d.catalog).not.toHaveProperty('groups')
  expect(d.catalog.cards[0].journal).toBe('Notes')
  d.files = ['journals/Notes/2026-12-01/研发记录.md', 'knowledge/Other/发布说明.md']
  d.offline = true
  const r = buildResearch(d)
  expect(r.groups).toEqual([])
  expect(r.projects).toHaveLength(2)
  expect(researchReading(r, ['product:old'], 'auto', '').materials).toBe('')
})

function addProduct(d: HubOverview, key: string, projects: string[]) {
  const path = 'products/' + key + '/status.json'
  if (!d.files.includes(path)) d.files.push(path)
  d.documents[path] = JSON.stringify({
    ...common,
    tests: [],
    id: key,
    name: key,
    owner: projects[0],
    projects,
    needs: [],
    features: [],
  })
}

it('uses only Hub membership for a fresh machine, old preset, and offline snapshot', () => {
  const d = fixture()
  d.projects.push({ id: 'mobile-agent', repo: null, state: 'unlinked', scope: '运行时' })
  addProduct(d, 'library', ['library'])
  const membership = (data: HubOverview) =>
    buildResearch(data).groups.map((g) => [g.id, g.members.map((p) => p.id)])
  const expected = [
    ['library', ['library']],
    ['notes', ['mobile']],
  ]
  expect(membership({ ...d, catalog: undefined })).toEqual(expected)
  expect(membership({ ...d, catalog: legacyCatalog(), offline: true })).toEqual(expected)
  expect(buildResearch(d).groups[0].members[0].name).toBe('library 项目')
  addProduct(d, 'library', ['library', 'mobile'])
  const r = buildResearch(d)
  expect(r.groups[0].members.map((p) => p.id)).toEqual(['library', 'mobile'])
  expect(r.groups[1].members.map((p) => p.id)).toEqual(['mobile'])
  const reading = researchReading(r, ['product:library'], 'auto', '')
  expect(reading.materials).toContain('products/library/status.json')
  expect(reading.materials).toContain('移动应用')
  expect(reading.materials).not.toContain('mobile-agent')
  addProduct(d, 'library', ['library'])
  expect(
    researchReading(buildResearch(d), ['product:library'], 'auto', '').materials,
  ).not.toContain('移动应用')
})

it('excludes an invalid product without reconstructing it from a local preset or losing other products', () => {
  const d = fixture()
  d.catalog = legacyCatalog()
  addProduct(d, 'old', ['library', 'missing'])
  const r = buildResearch(d)
  expect(r.issues[0]).toContain('products/old/status.json')
  expect(r.groups.map((g) => g.id)).toEqual(['notes'])
  expect(r.projects).toHaveLength(2)
})

it('keeps commit activity visible before a product has feature records', () => {
  const d = fixture()
  d.projects.push({ id: 'desktop', scope: '桌面客户端', repo: 'demo/desktop', state: 'active' })
  const path = 'projects/desktop/status.json'
  d.files.push(path)
  d.documents[path] = JSON.stringify({
    ...app,
    id: 'desktop',
    name: '工作台',
    work: [],
    tests: [],
    commit: { subject: '更新登录页', sha: 'a'.repeat(40), date: '2026-12-17' },
  })
  addProduct(d, 'client', ['desktop'])
  expect(buildResearch(d).groups[0]).toMatchObject({
    stage: '代码提交',
    progress: '更新登录页',
    updated: '2026-12-17',
  })
})

it('keeps implementation, verification, failed tests and linked cross-project work separate', () => {
  const d = fixture()
  const change = 'CHG-20261210-001'
  d.changes.push({
    id: change,
    owner: 'mobile',
    projects: ['mobile', 'library'],
    goal: '联调',
    order: '先开发',
    rollback: '回退',
    status: 'verifying',
    evidence: {},
    result: '联调中',
    acceptance: '真机复验',
    contracts: [],
  })
  d.documents['projects/mobile/status.json'] = JSON.stringify({
    ...app,
    work: [
      ...app.work,
      { ...app.work[0], id: 'publish', status: 'done', next: '等待验收', change },
      { ...app.work[0], id: 'issue', kind: 'issue', status: 'blocked', next: '修复' },
      { ...app.work[0], id: 'other', status: 'doing', next: '重试' },
    ],
    tests: [test, { ...test, item: 'other', id: 'failure', result: 'fail', summary: '失败' }],
  })
  const r = buildResearch(d)
  expect(r.issues).toEqual([])
  const [mobile, library] = r.projects
  expect(mobile.done).toHaveLength(1)
  expect(mobile.todo).toHaveLength(3)
  expect(mobile.risk).toHaveLength(2)
  expect(mobile.stage).toBe('阻塞')
  expect(library.recent[0].title).toContain('参与变更')
  expect(library.done).toEqual([])
  expect(library.todo).toEqual([])
})
it('uses only the latest dated Hub reports for checklist counts and retains source paths', () => {
  const d = fixture()
  const path = 'reports/library/2026-12-08-sync.md'
  const old = 'reports/library/2026-11-28-sync.md'
  const readme = 'projects/library/README.md'
  d.files.push(path, old, readme)
  d.documents[path] = '## 用户可见进展\n- [x] 新增导入\n## 问题与下一步\n- [ ] 阻塞事项待复测'
  d.documents[old] = '- [ ] 旧事项'
  d.documents[readme] = '## 项目介绍\n当前版本：2.0\n目标用户：研究员'
  const p = buildResearch(d).projects[1]
  expect(p.updated).toBe('2026-12-08')
  expect(p.version).toBe('2.0')
  expect(p.audience).toBe('研究员')
  expect(p.todo).toEqual([{ title: '阻塞事项待复测', source: path }])
  expect(p.done[0].source).toBe(path)
  expect(p.reports).toHaveLength(2)
})
