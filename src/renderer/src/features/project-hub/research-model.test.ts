import { it, expect } from 'vitest'
import { hubCatalog, type HubOverview } from '@shared/project-hub'
import { buildResearch, safeEvidence, reviewLabel } from './research-model'
import { researchReading } from './research-reading'
import { projectGroups, type ProjectCategory } from './project-filters'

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
  expect(r.groups[0].stage).toBe('待确认')
  expect(r.groups[0].progress).toContain('已实现待验收')
  expect(r.groups[0].members.map((p) => p.id)).toEqual(['mobile'])
  expect(r.projects[0].stage).toBe('待确认')
  expect(r.projects[0].done).toHaveLength(1)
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
  const group = buildResearch(d).groups[0]
  expect(group.members[0].commits[0].summary).toBe('更新登录页')
  expect(group).toMatchObject({
    stage: '待确认',
    progress: common.summary,
    updated: common.updated,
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
  expect(mobile.stage).toBe('待确认')
  expect(mobile.next).toBe('等待验收')
  expect(library.recent).toEqual([])
  expect(library.content.changes[0].id).toBe(change)
  expect(library.done).toEqual([])
  expect(library.todo).toEqual([])
})
it('keeps reports as historical sources and supports legacy README fields', () => {
  const d = fixture()
  const path = 'reports/library/2026-12-08-sync.md'
  const old = 'reports/library/2026-11-28-sync.md'
  const readme = 'projects/library/README.md'
  d.files.push(path, old, readme)
  d.documents[path] = '## 用户可见进展\n- [x] 新增导入\n## 问题与下一步\n- [ ] 阻塞事项待复测'
  d.documents[old] = '- [ ] 旧事项'
  d.documents[readme] = '## 项目介绍\n当前版本：2.0\n目标用户：研究员'
  const p = buildResearch(d).projects[1]
  expect(p.updated).toBeUndefined()
  expect(p.version).toBe('2.0')
  expect(p.audience).toBe('研究员')
  expect(p.todo).toEqual([])
  expect(p.done).toEqual([])
  expect(p.risk).toEqual([])
  expect(p.reports[0].path).toBe(path)
  expect(p.reports).toHaveLength(2)
})

it('uses reviewed phases, JSON nulls, Git order, channel withdrawals and separate feature rollout', () => {
  const d = fixture()
  const release = {
    date: test.date,
    version: '1.0',
    scope: '内测',
    summary: '构建',
    status: 'published',
    evidence,
  }
  const commit = { date: test.date, sha: 'b'.repeat(40), subject: '提交' }
  d.documents['projects/mobile/README.md'] = '## 项目介绍\n当前版本：旧值\n目标用户：旧值'
  d.documents['projects/mobile/status.json'] = JSON.stringify({
    ...app,
    reviewed: test.date,
    phase: 'testing',
    developmentVersion: null,
    audience: '访客',
    commit,
    previousCommits: [commit, { ...commit, date: '2026-12-02', sha: 'a'.repeat(40) }],
    releases: [
      release,
      { ...release, scope: '用户' },
      { ...release, version: '2.0' },
      { ...release, status: 'withdrawn', version: '2.0' },
    ],
  })
  d.documents['products/notes/status.json'] = JSON.stringify({
    ...product,
    phase: 'maintenance',
    reviewed: test.date,
    features: [{ ...product.features[0], status: 'blocked', next: '回归复验', rollout: release }],
    tests: [{ ...test, result: 'fail' }],
  })
  const r = buildResearch(d)
  expect(r.issues).toEqual([])
  const p = r.projects[0]
  expect(p).toMatchObject({ stage: '测试', version: null, audience: '访客' })
  expect(p.channels.map((x) => [x.scope, x.status])).toEqual([
    ['内测', 'withdrawn'],
    ['用户', 'published'],
  ])
  expect(p.releases.length).toBe(4)
  expect(p.commits.map((x) => x.sha[0])).toEqual(['b', 'a'])
  expect(r.groups[0].stage).toBe('维护')
  expect(r.groups[0].status.features[0]).toMatchObject({
    status: 'blocked',
    rollout: { status: 'published' },
  })
  expect(reviewLabel(test.date, Date.parse('2027-01-01'))).toContain('建议复核')
  expect(reviewLabel(null)).toBe('待项目核实')
})
it('does not use old failed diaries, archival overrides, empty work, or questions as current facts', () => {
  const d = fixture()
  d.catalog!.cards[0].archived = true
  d.catalog!.services = ['mobile']
  d.projects[1].archived = true
  d.catalog!.cards.push({ id: 'library', archived: false })
  const base = { questions: ['核实历史'], tests: [], phase: 'development', reviewed: null }
  d.documents['products/notes/status.json'] = JSON.stringify({ ...product, ...base, features: [] })
  d.documents['projects/mobile/status.json'] = JSON.stringify({ ...app, ...base, work: [] })
  d.documents['journals/Notes/2026-12-01/研发记录.md'] =
    '|登录|测试|未达标|\n- [x] 完成\n- [ ] 复验'
  const r = buildResearch(d)
  expect(r.projects.map((p) => p.archived)).toEqual([false, true])
  expect(r.services).toHaveLength(0)
  expect(r.groups[0]).toMatchObject({ stage: '待确认', progress: common.summary, next: undefined })
  expect(r.groups[0].featureProgress).toBe('功能进度待核实')
  expect(r.projects[0]).toMatchObject({
    stage: '待确认',
    done: [],
    todo: [],
    risk: [],
    next: undefined,
  })
})
it('does not suppress membership or accept a verification when its evidence was not loaded', () => {
  const d = fixture()
  delete d.documents[evidence[0]]
  const r = buildResearch(d)
  expect(r.issues.join(' ')).toContain('未加载')
  expect(r.groups[0].members[0].status?.name).toBe(app.name)
  expect(r.projects[0].done).toHaveLength(0)
  expect(r.groups[0].status.features[0].status).toBe('unknown')
})
it('counts one risk per work ID and uses priority and latest same-day tests', () => {
  const d = fixture()
  const problem = {
    ...app.work[0],
    id: 'bug',
    kind: 'debt',
    status: 'blocked',
    priority: 'P1',
    next: '修补',
  }
  d.documents['projects/mobile/status.json'] = JSON.stringify({
    ...app,
    work: [
      problem,
      { ...problem, id: 'other', kind: 'task', status: 'done', priority: 'P0', next: '复验' },
    ],
    tests: [
      { ...test, item: 'bug', result: 'fail' },
      { ...test, id: 'last', item: 'other', result: 'fail' },
      { ...test, id: 'again', item: 'other' },
    ],
  })
  const p = buildResearch(d).projects[0]
  expect(p.next).toBe('复验')
  expect(p.risk.map((w) => w.id)).toEqual(['bug'])
  expect(p.todo).toHaveLength(2)
  expect(p.done).toHaveLength(0)
})

it('retains the test scope, recovery step and both sources for one blocked implementation', () => {
  const data = fixture()
  const path = 'reports/mobile/regression.md'
  data.files.push(path)
  data.documents[path] = '合成复测'
  data.documents['projects/mobile/status.json'] = JSON.stringify({
    ...app,
    work: [
      { ...app.work[0], kind: 'issue', status: 'blocked', next: '修复索引' },
      { ...app.work[0], id: 'index', status: 'done', next: '真机复验' },
    ],
    tests: [test, { ...test, id: 'later', result: 'fail', evidence: [path], summary: '索引失效' }],
  })
  const p = buildResearch(data).projects[0]
  expect(p.awaitingAcceptance).toBe(1)
  expect(p.todo).toHaveLength(2)
  expect(p.risk).toHaveLength(1)
  expect(p.risk[0].note).toContain('模拟器 · 未通过 · 索引失效 · 修复索引')
  expect(p.risk[0].evidence).toEqual([path, ...evidence])
})

it('does not revive a prior release when the withdrawal evidence is missing from the snapshot', () => {
  const data = fixture()
  const base = { scope: '桌面', date: test.date, summary: '试用', version: '1.0', evidence }
  data.documents['projects/mobile/status.json'] = JSON.stringify({
    ...app,
    releases: [
      { ...base, status: 'published' },
      { ...base, status: 'withdrawn', evidence: ['reports/mobile/unavailable.md'] },
      { ...base, status: 'published', scope: '移动' },
    ],
  })
  const r = buildResearch(data)
  expect(r.issues.join(' ')).toContain('依据缺失')
  const p = r.groups[0].members[0]
  expect(p.channels.map((x) => x.scope)).toEqual(['移动'])
  expect(p.pendingChannels).toEqual(['桌面'])
  expect(p.releases).toHaveLength(2)
  expect(p.done).toHaveLength(1)
})

it('scopes project references to participating features and labels historical sources separately', () => {
  const d = fixture()
  d.documents['projects/mobile/status.json'] = JSON.stringify({ ...app, questions: ['确认窗口'] })
  d.documents['products/notes/status.json'] = JSON.stringify({
    ...product,
    projects: ['mobile', 'library'],
    features: [
      {
        ...product.features[0],
        rollout: { version: '1.1', scope: '试点', date: test.date, status: 'withdrawn', evidence },
      },
      {
        ...product.features[0],
        id: 'independent',
        projects: ['library'],
        title: '独立组件专属',
        status: 'planned',
        next: '试用',
      },
    ],
  })
  const r = buildResearch(d)
  expect(r.issues).toEqual([])
  const preview = researchReading(r, ['project:mobile'], 'auto', evidence[0])
  const { 记录 } = JSON.parse(preview.materials)
  expect(记录).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ 项目: 'mobile', 阶段: '待核实' }),
      expect.objectContaining({
        产品功能: 'notes/search',
        功能状态: 'verified',
        上线: expect.objectContaining({ status: 'withdrawn' }),
      }),
      expect.objectContaining({ 历史摘录: d.documents[evidence[0]] }),
      expect.objectContaining({ 资料待确认: '确认窗口' }),
    ]),
  )
  expect(preview.materials).not.toContain('独立组件专属')
})
it('keeps older tests as history and preserves independent blockers when a retest is unavailable', () => {
  const data = fixture()
  const missing = 'reports/mobile/retest.md'
  data.files.push(missing)
  const retest = {
    ...test,
    id: 'again',
    evidence: [missing],
    result: 'fail',
    summary: '未核实的失败结论',
  }
  data.documents['projects/mobile/status.json'] = JSON.stringify({
    ...app,
    tests: [test, retest, { ...retest, id: 'sync-test', item: 'sync' }],
    work: [...app.work, { ...app.work[0], id: 'sync', status: 'blocked', next: '等待接口' }],
  })
  data.documents['products/notes/status.json'] = JSON.stringify({
    ...product,
    tests: [test, retest],
  })
  const r = buildResearch(data)
  const p = r.projects[0]
  expect(p.status?.tests.map((t) => t.result)).toEqual(['pass', null, null])
  expect(p.tests.get('search')?.result).toBeNull()
  expect(r.groups[0].tests.get('search')?.result).toBeNull()
  expect(researchReading(r, ['home'], 'all', '').materials).not.toContain(retest.summary)
  expect(p.done).toEqual([])
  expect(p.todo.map((w) => w.status)).toEqual(['unknown', 'blocked'])
  expect(p.risk.map((w) => w.id)).toEqual(['sync'])
  expect(r.groups[0].status.features[0].status).toBe('unknown')
  expect(r.groups[0].status.tests.map((t) => t.result)).toEqual(['pass', null])
})

it('does not use stale README metadata after a failed profile read', () => {
  const d = fixture()
  d.documents['projects/mobile/README.md'] = '## 项目介绍\n当前版本：1.5\n目标用户：旧用户'
  delete d.documents['projects/mobile/status.json']
  const p = buildResearch(d).projects[0]
  expect(p.profileError).toBe(true)
  expect(p.version).toBeUndefined()
  expect(p.audience).toBeUndefined()
})

it('keeps a shared project unique and derives services only from evidenced directed dependencies', () => {
  const d = fixture()
  addProduct(d, 'office', ['mobile'])
  const path = 'projects/library/status.json'
  d.files.push(path)
  d.documents[path] = JSON.stringify({
    ...app,
    id: 'library',
    name: '同步',
    kind: 'service',
    work: [],
    tests: [],
  })
  const dep = { type: 'runtime', project: 'library', reason: '同步', evidence }
  for (const status of ['planned', 'confirmed']) {
    d.documents['projects/mobile/status.json'] = JSON.stringify({
      ...app,
      dependencies: [{ ...dep, status }],
    })
    const r = buildResearch(d)
    expect(r.groups[0].members[0]).toBe(r.groups[1].members[0])
    expect(r.projects).toHaveLength(2)
    expect(r.services.map((p) => p.id)).toEqual(['library'])
    expect(r.groups[0].related.map((p) => p.id)).toEqual(status === 'confirmed' ? ['library'] : [])
  }
  d.documents['projects/mobile/status.json'] = JSON.stringify({
    ...app,
    dependencies: [{ ...dep, status: 'confirmed', contract: 'contracts/library/sync/v1.md' }],
  })
  const r = buildResearch(d)
  expect(r.issues.join(' ')).toContain('依据缺失')
  expect(r.groups[0].related).toEqual([])
  expect(r.projects[0].done).toHaveLength(1)
})

it('keeps service identity separate from membership and follows only consumer-confirmed dependencies', () => {
  const d = fixture()
  const service = 'projects/library/status.json'
  d.files.push(service)
  d.documents[service] = JSON.stringify({
    ...app,
    kind: 'service',
    id: 'library',
    name: '存储',
    tests: [],
    work: [],
  })
  addProduct(d, 'desk', ['library', 'mobile'])
  const dependency = {
    project: 'library',
    type: 'data',
    reason: '同步',
    status: 'confirmed',
    evidence,
  }
  d.documents['projects/mobile/status.json'] = JSON.stringify({
    ...app,
    dependencies: [dependency],
  })
  const r = buildResearch(d)
  expect(r.services).toHaveLength(1)
  expect(r.groups[0].members[1]).toBe(r.groups[1].members[0])
  expect(r.groups[0].related).toEqual([])
  expect(r.groups[1].related[0]).toBe(r.services[0])
  d.documents['projects/mobile/status.json'] = JSON.stringify({
    ...app,
    dependencies: [{ ...dependency, status: 'planned' }],
  })
  expect(buildResearch(d).groups[1].related).toEqual([])
  d.projects[1].archived = true
  d.documents['projects/mobile/status.json'] = JSON.stringify({
    ...app,
    dependencies: [dependency],
  })
  const archived = buildResearch(d)
  expect(archived.groups[0].members[0].archived).toBe(true)
  expect(archived.groups[1].related).toEqual([])
})

it('uses only an explicit registered marketing link and never guesses the destination', () => {
  const d = fixture()
  const path = 'publishing/README.md'
  d.files.push(path)
  d.projects.push({ id: 'press', state: 'active', repo: 'demo/press', scope: '稿件' })
  for (const url of [
    'https://github.com/other/press',
    'https://example.org/demo/press',
    'https://github.com/demo/press/../other',
    'https://github.com/demo/press?token',
  ]) {
    d.documents[path] = '[进入宣发仓](' + url + ')'
    expect(buildResearch(d).marketing).toBeUndefined()
  }
  d.documents[path] = '[进入宣发仓](https://github.com/demo/press)'
  expect(buildResearch(d).marketing).toBe('demo/press')
})

it('retains a project when its previous feature link no longer matches the product members', () => {
  const d = fixture()
  addProduct(d, 'notes', ['library'])
  const r = buildResearch(d)
  expect(r.issues.join(' ')).toContain('功能引用无效')
  expect(r.groups[0].members.map((p) => p.id)).toEqual(['library'])
  expect(r.projects[0].tasks[0].feature).toBeUndefined()
  expect(r.projects[0].done).toHaveLength(1)
})

it('uses the pinned Hub head only for its own project and deduplicates overlapping profile history', () => {
  const d = fixture()
  const repository = 'demo/hub'
  const revision = 'a'.repeat(40)
  const prior = { sha: 'b'.repeat(40), date: test.date, subject: '档案核对' }
  d.repository = repository
  d.revision = revision
  d.hubHistory = {
    repo: repository,
    checkedAt: 1,
    branch: 'main',
    commits: [
      { sha: revision, date: '2026-12-02T09:00:00Z', title: '更新成员' },
      { sha: prior.sha, date: '2026-12-01T09:00:00Z', title: prior.subject },
    ],
  }
  d.projects.push({ id: 'hub', repo: repository, scope: '登记', state: 'active' })
  const path = 'projects/hub/status.json'
  d.files.push(path)
  d.documents[path] = JSON.stringify({
    ...app,
    id: 'hub',
    name: '登记',
    kind: 'tool',
    work: [],
    tests: [],
    commit: prior,
    previousCommits: [{ ...prior, sha: 'c'.repeat(40) }],
  })
  const r = buildResearch(d)
  expect(r.projects.find((p) => p.id === 'hub')?.commits.map((c) => c.sha)).toEqual([
    revision,
    prior.sha,
    'c'.repeat(40),
  ])
  expect(r.projects.find((p) => p.id === 'mobile')?.commits).toEqual([])
})

it('keeps drill-down evidence scoped to the project until returning to a company page', () => {
  const r = buildResearch(fixture())
  const path = ['home', 'project:mobile', 'change:CHG-20260105-101', 'file:' + evidence[0]]
  const reading = researchReading(r, path, 'auto', '')
  expect(reading.label).toBe(app.name)
  expect(reading.materials).toContain('搜索验收记录')
  expect(reading.materials).not.toContain('独立组件')
  expect(researchReading(r, [...path, 'changes'], 'auto', '').label).toBe('全公司研发')
})

it('starts review reminders on the thirty-first Shanghai calendar day', () => {
  const boundary = Date.parse('2026-12-31T16:00:00Z')
  expect(reviewLabel('2026-12-01', boundary - 1)).not.toContain('建议复核')
  expect(reviewLabel('2026-12-01', boundary)).toContain('建议复核')
})

it('keeps membership when evidence is empty or outside preview roots', () => {
  const d = fixture()
  d.documents[evidence[0]] = '  '
  d.documents['products/notes/status.json'] = JSON.stringify({
    ...product,
    features: [{ ...product.features[0], evidence: ['attachments/proof.pdf'] }],
  })
  const r = buildResearch(d)
  expect(r.counts).toEqual({ products: 1, registered: 2, profiles: 1, archived: 0, services: 0 })
  expect(r.groups[0].members[0]).toBe(r.projects[0])
  expect(r.groups[0].status.features[0].status).toBe('unknown')
  expect(r.projects[0].done).toEqual([])
  expect(r.issues.join(' ')).toContain('依据为空')
  expect(r.issues.join(' ')).toContain('预览范围')
})

it('filters shared services by membership, status and search without exposing hidden projects', () => {
  const d = fixture()
  d.documents['projects/mobile/status.json'] = JSON.stringify({
    ...app,
    kind: 'service',
    work: [{ ...app.work[0], status: 'blocked', next: '浏览器适配' }],
    tests: [],
  })
  addProduct(d, 'other', ['mobile'])
  d.projects.push({ id: 'old', scope: '旧版', state: 'unlinked', repo: null, archived: true })
  d.files.push('projects/old/status.json')
  d.documents['projects/old/status.json'] = JSON.stringify({
    ...app,
    id: 'old',
    kind: 'service',
    work: [],
    tests: [],
  })
  const r = buildResearch(d)
  const [mobile, library, old] = r.projects
  const select = (category: ProjectCategory, query = '', hideMobile = false) =>
    projectGroups(r, category, query, (p) => p.archived || (hideMobile && p === mobile))
  expect(select({ kind: 'product' }).all).toEqual([mobile])
  expect(select({ kind: 'product', id: 'notes' }, '适配').risk).toEqual([mobile])
  expect(select({ kind: 'service' }, '笔记').todo).toEqual([mobile])
  expect(select({ kind: 'other' }).all).toEqual([library])
  expect(select({ kind: 'service' }, '', true)).toEqual({
    all: [],
    todo: [],
    risk: [],
    hidden: [mobile],
    archived: [old],
  })
})

it('counts shared services once, preserving membership across archive and restore', () => {
  const d = fixture()
  d.documents['projects/mobile/status.json'] = JSON.stringify({ ...app, kind: 'service' })
  addProduct(d, 'other', ['mobile', 'library'])
  for (const archived of [false, true, false]) {
    d.projects[0].archived = archived
    const r = buildResearch(d)
    expect(r.counts).toEqual({
      products: 2,
      registered: 2,
      profiles: archived ? 0 : 1,
      archived: Number(archived),
      services: archived ? 0 : 1,
    })
    expect(r.groups.every((g) => g.members[0] === r.projects[0])).toBe(true)
  }
})

it('projects Hub paths into the file tree and virtual sections without inventing files', async () => {
  const { fileOwner, projectFiles, repositoryTree, searchSnapshot } = await import('./hub-files')
  const d = fixture()
  const readme = 'projects/mobile/README.md'
  d.documents[readme] = '# 笔记\n## 技术架构\n仅限移动端'
  d.documents['projects/library/README.md'] = '仅限组件'
  d.files = Object.keys(d.documents)
  const r = buildResearch(d)
  expect(fileOwner(r, readme)).toBe('project:mobile')
  expect(fileOwner(r, evidence[0])).toBe('project:mobile')
  expect(fileOwner(r, 'products/notes/status.json')).toBe('product:notes')
  expect(fileOwner(r, 'projects/registry.json')).toBeUndefined()
  expect(fileOwner(r, 'projects/unknown/status.json')).toBeUndefined()
  const groups = projectFiles(r, r.projects.find((p) => p.id === 'mobile')!)
  const paths = [...new Set(groups.flatMap((g) => g.children!.map((x) => x.path)))]
  expect(groups.find((g) => g.name === '技术架构')?.children?.[0]).toMatchObject({
    path: readme,
    section: '技术架构',
  })
  expect(paths).toContain('products/notes/status.json')
  expect(paths).toContain(evidence[0])
  expect(paths).not.toContain('projects/library/README.md')
  expect(searchSnapshot(paths, d.documents, '仅限组件', 'both')).toHaveLength(0)
  expect(searchSnapshot(d.files, d.documents, '仅限组件', 'text')).toHaveLength(1)
  expect(searchSnapshot(paths, d.documents, '仅限移动端', 'text')[0]).toMatchObject({
    path: readme,
    line: 3,
  })
  expect(searchSnapshot(paths, d.documents, 'readme', 'file')).toHaveLength(1)
  expect(searchSnapshot(paths, d.documents, '仅限移动端', 'file')).toHaveLength(0)
  const projects = repositoryTree(d.files).find((x) => x.name === 'projects')
  expect(projects?.children?.map((n) => n.name)).toEqual(['library', 'mobile'])
})
it('limits manual references to the current snapshot, preserves history labels and deduplicates automatic excerpts', () => {
  const d = fixture()
  d.documents['outside'] = 'not in inventory'
  const r = buildResearch(d)
  const reading = researchReading(r, ['home', 'file:' + evidence[0]], 'auto', '', [
    ...evidence,
    'outside',
    ...evidence,
  ])
  const rows = JSON.parse(reading.materials).记录.filter(
    (x: { 文件?: string }) => x.文件 === evidence[0],
  )
  expect(rows).toEqual([{ 文件: evidence[0], 历史摘录: '搜索验收记录' }])
  expect(reading.materials).not.toContain('not in inventory')
  expect(researchReading(r, ['home'], 'all', '', evidence).materials).toContain('搜索验收记录')
})

it('resolves only registered relative Markdown links inside this snapshot', async () => {
  const { linkedDocument } = await import('./hub-files')
  const from = 'projects/mobile/README.md'
  const listed = ['projects/registry.json', 'projects/mobile/测试.md']
  expect(linkedDocument(from, '../registry.json#section', listed)).toBe(listed[0])
  expect(linkedDocument(from, encodeURIComponent('测试.md'), listed)).toBe(listed[1])
  for (const href of [
    '../../../projects/registry.json',
    'https://example.org/a',
    'file:///tmp/test',
    '/projects/registry.json',
    '%2Fprojects/registry.json',
    'missing.md',
    '%',
  ]) {
    expect(linkedDocument(from, href, listed)).toBeUndefined()
  }
})

it('uses a reported home for the entire project, retaining legacy neighbors and product ownership', () => {
  const d = fixture()
  const path = 'projects/mobile/STUDIO_HOME.md'
  d.files.push(path)
  d.documents[path] = [
    '---',
    'schema: studio-home/v2',
    'project: mobile',
    'updated: 2026-12-21',
    'dev: 4.0.0',
    '---',
    '# Mobile',
    '离线笔记',
    '## 研发进度',
    '| ID | 工作项 | 类别 | 优先级 | 状态 | 下一步 | 依据 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| W1 | 试用新版 | 问题 | P1 | 待验收 | 复验 | — |',
  ].join('\n')
  const r = buildResearch(d),
    m = r.projects.find((p) => p.id === 'mobile')!
  expect(m.version).toBe('4.0.0')
  expect(m.home?.title).toBe('Mobile')
  expect(m.done).toHaveLength(0)
  expect(m.risk[0].source).toBe(path)
  expect(m.todo[0].id).toBe('W1')
  expect(m.awaitingAcceptance).toBe(1)
  expect(r.groups[0].members).toContain(m)
  expect(r.projects.find((p) => p.id === 'library')?.source).toBeUndefined()
  d.documents[path] = d.documents[path].replace('project: mobile', 'project: library')
  const invalid = buildResearch(d).projects.find((p) => p.id === 'mobile')!
  expect(invalid.homeError).toBeTruthy()
  expect(invalid.status).toBeUndefined()
  expect(invalid.done).toEqual([])
})
