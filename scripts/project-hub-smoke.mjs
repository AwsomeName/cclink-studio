// Run with node scripts/project-hub-smoke.mjs after building Studio.
// Optional: private snapshot directory, screenshot directory, local Hub directory.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome as isolatedHome } from './diary-acceptance-lib.mjs'
import { openCapabilityList, selectCapability } from './sidebar-entry-lib.mjs'
process.env.DIARY_BUILD ??= 'out'
const makeHome = (dir, name) => isolatedHome(dir, name, { browserAutomationMode: 'legacy-cdp' })
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-project-hub-')))
console.log('Profile and fixture:', root)
let session
try {
  session = await makeHome(root, 'test')
  const source = join(root, 'hub')
  await mkdir(join(source, 'projects'), { recursive: true })
  await mkdir(join(source, 'changes'))
  const projects = [
    { id: 'reports', repo: 'demo/reports', scope: '报表导出', state: 'active' },
    { id: 'mobile', repo: null, state: 'unlinked', scope: '移动端' },
  ]
  const registry = join(source, 'projects', 'registry.json')
  const change = {
    id: 'CHG-20261201-001',
    status: 'implementing',
    goal: '导出支持时区',
    projects: ['reports', 'mobile'],
    owner: 'reports',
    evidence: { reports: '合成样例' },
    contracts: ['contracts/reports/export/v1.md'],
    acceptance: '跨日导出',
    order: '先服务端',
    rollback: '保留旧版',
    result: '',
  }
  await writeFile(registry, JSON.stringify({ projects }))
  const filename = join(source, 'changes', change.id + '.json')
  await writeFile(filename, JSON.stringify(change))
  async function assertNoCompany() {
    const hasCompany = await session.page.evaluate(
      async () => (await window.cclinkStudio.workspaceState.getFixedSpaces()).company !== null,
    )
    assert.equal(hasCompany, false, '项目管理不应创建或绑定公司空间')
  }
  async function open(live = false) {
    const page = await session.launch({
      ...(live ? {} : { HOME: session.home, GH_CONFIG_DIR: join(session.home, 'empty-gh') }),
    })
    const fixed = page.locator('.project-strip-spaces button')
    await fixed.nth(2).waitFor()
    assert.equal(await fixed.nth(2).getAttribute('aria-label'), '项目管理')
    const dismiss = page.getByRole('button', { name: '关闭首次使用' })
    if (await dismiss.isVisible()) await dismiss.click()
    await assertNoCompany()
    await fixed.nth(2).click()
    const hub = page.locator('.project-hub')
    await hub.waitFor()
    assert.equal(await fixed.nth(2).getAttribute('aria-current'), 'page')
    await assertNoCompany()
    return hub
  }
  let hub = await open()
  await session.pickDirectory(source)
  await hub.getByText('选择汇总目录').click()
  const syncOption = async () =>
    (await openCapabilityList(session.page)).getByRole('option', { name: '同步', exact: true })
  const closeCapabilities = async () => {
    await session.page.keyboard.press('Escape')
    await session.page.getByRole('listbox', { name: '常驻能力列表' }).waitFor({ state: 'detached' })
  }
  await hub.locator('.hub-toolbar button[aria-label="刷新"]:enabled').waitFor()
  assert.ok(await (await syncOption()).isDisabled())
  await closeCapabilities()
  const click = async (name) => hub.getByRole('button', { name, exact: true }).click()
  const card = () => hub.locator('.hub-card')
  const select = async (text) =>
    card()
      .filter({ hasText: text })
      .first()
      .getByRole('button', { name: '查看详情', exact: true })
      .click()
  await hub.locator('.hub-more summary').click()
  await hub.getByText(/尚无产品档案/).waitFor()
  assert.equal(await hub.locator('.hub-categories button').filter({ hasText: '产品' }).count(), 0)
  for (const [key, expected] of [
    ['todo', '研发进度'],
    ['done', '研发进度'],
    ['risk', '质量与风险'],
  ]) {
    await card()
      .first()
      .locator('[data-count="' + key + '"]')
      .click()
    assert.equal(
      await hub.locator('.hub-detail-tabs button[aria-pressed=true]').innerText(),
      expected,
    )
    await click('项目看板')
  }
  await card().first().getByRole('button', { name: '研发日报' }).click()
  assert.equal(await hub.locator('.hub-filters button[aria-pressed=true]').innerText(), '日报')
  await click('项目看板')
  await click('刷新')
  await hub.locator('.hub-toolbar button[aria-label="刷新"]:enabled').waitFor()
  await hub.getByRole('searchbox').fill('移动')
  await select('mobile')
  await assertNoCompany()
  await click('研发进度')
  await hub.getByText('导出支持时区').click()
  await hub.getByText('未提供依据').waitFor()
  await hub.getByText('contracts/reports/export/v1.md').waitFor()
  await writeFile(
    filename,
    JSON.stringify({
      ...change,
      status: 'closed',
      result: '完成',
      evidence: { reports: '合成样例', mobile: '测试机核验' },
    }),
  )
  await click('刷新')
  await hub.getByText('测试机核验').waitFor()
  await click('本机隐藏')
  await click('确认隐藏')
  await hub.getByText('没有匹配的项目').waitFor()
  await click('数据来源')
  await session.pickDirectory(root)
  await click('选择汇总目录')
  await hub.getByRole('alert').click()
  await hub.locator('.hub-view:visible header button').first().click()
  await click('返回工作台')
  await hub.waitFor({ state: 'hidden' })
  await session.close()
  hub = await open()
  await hub.getByRole('button', { name: /本机隐藏\s*1/ }).click()
  await select('mobile')
  await click('恢复显示')
  await click('确认恢复')
  await hub.getByRole('button', { name: /全部\s*2/ }).click()
  assert.equal(await card().count(), 2)
  assert.deepEqual((await readdir(source)).sort(), ['changes', 'projects'])
  assert.equal(await readFile(registry, 'utf8'), JSON.stringify({ projects }))
  await session.page.evaluate(
    (source) =>
      localStorage.setItem(
        'studio.project-board.archive.' + source,
        JSON.stringify({ mobile: false, reports: true }),
      ),
    source,
  )
  const extra = { id: 'field-kit', repo: null, state: 'unlinked', scope: '新项目' }
  await writeFile(
    registry,
    JSON.stringify({ projects: [projects[0], { ...projects[1], archived: true }, extra] }),
  )
  await click('刷新')
  await card().filter({ hasText: '新项目' }).waitFor()
  assert.equal(await card().count(), 2)
  await hub.getByRole('button', { name: /已归档\s*1/ }).click()
  await select('mobile')
  await hub.getByText('Hub 已归档').waitFor()
  assert.equal(await hub.getByRole('button', { name: '恢复显示' }).count(), 0)
  await click('项目看板')
  await writeFile(registry, JSON.stringify({ projects }))
  await click('刷新')
  await hub.getByRole('button', { name: /已归档\s*0/ }).waitFor()
  await hub.getByRole('button', { name: /全部\s*2/ }).click()
  const profile = join(source, 'projects', 'mobile')
  await mkdir(profile)
  const release = {
    scope: '内部测试',
    version: '1.0',
    status: 'published',
    summary: '合成记录',
    date: '2026-12-16',
    evidence: ['changes/' + change.id + '.json'],
  }
  await writeFile(
    join(profile, 'status.json'),
    JSON.stringify({
      id: 'mobile',
      schema: 1,
      kind: 'app',
      name: '移动端',
      phase: 'testing',
      reviewed: release.date,
      updated: release.date,
      summary: '测试导出',
      commit: null,
      developmentVersion: '2.0',
      audience: '外勤人员',
      questions: [],
      decisions: [],
      links: [],
      dependencies: [],
      tests: [
        {
          id: 'initial',
          item: 'export',
          date: release.date,
          result: 'pass',
          scope: '模拟器',
          summary: '演示通过',
          evidence: release.evidence,
        },
        {
          id: 'repeat',
          item: 'export',
          date: release.date,
          result: 'fail',
          scope: '真机',
          summary: '演示复测',
          evidence: ['reports/mobile/retest.md'],
        },
      ],
      work: [
        {
          id: 'export',
          kind: 'task',
          feature: 'field/export',
          priority: 'P0',
          title: '移动端导出',
          status: 'done',
          next: '跨日验证',
          evidence: release.evidence,
        },
      ],
      releases: [release, { ...release, status: 'withdrawn' }, { ...release, scope: '桌面平台' }],
    }),
  )
  const product = join(source, 'products', 'field')
  await mkdir(product, { recursive: true })
  await writeFile(
    join(product, 'status.json'),
    JSON.stringify({
      schema: 1,
      id: 'field',
      name: '外勤报表',
      owner: 'reports',
      projects: ['reports', 'mobile'],
      updated: '2026-12-16',
      summary: '在现场导出报表',
      questions: [],
      tests: [],
      needs: [{ id: 'timezone', title: '跨区外勤', source: '合成资料', status: 'confirmed' }],
      features: [
        {
          id: 'export',
          need: 'timezone',
          title: '按当地时区导出',
          rollout: {
            status: 'unpublished',
            version: release.version,
            date: release.date,
            scope: '正式渠道',
            evidence: release.evidence,
          },
          projects: ['reports', 'mobile'],
          acceptance: '跨日导出',
          status: 'done',
          next: '真机跨日核验',
          evidence: ['changes/' + change.id + '.json'],
        },
      ],
    }),
  )
  await click('刷新')
  await hub.locator('.hub-toolbar button[aria-label="刷新"]:enabled').waitFor()
  await session.page.locator('.hub-sidebar').getByText('研发总览', { exact: true }).click()
  await hub.locator('.hub-more summary').click()
  await hub.locator('button.hub-columns').filter({ hasText: '按当地时区导出' }).click()
  await click('产品规划')
  await hub.getByText('按当地时区导出', { exact: true }).waitFor()
  await click('产品概览')
  assert.equal(await card().count(), 2)
  await select('移动端')
  await hub.getByText('内部测试 · 已撤回 · 1.0').waitFor()
  await hub.getByText('桌面平台 · 已上线 · 1.0').waitFor()
  assert.equal(await hub.getByText('内部测试 · 已上线 · 1.0').count(), 0)
  await click('发布历史 ›')
  assert.equal(await hub.locator('.hub-filters button[aria-pressed=true]').innerText(), '版本')
  const history = await hub.locator('.hub-source-row').allTextContents()
  assert.equal(history.length, 3)
  assert.match(history[1], /内部测试 · 已撤回/)
  assert.match(history[2], /内部测试 · 已上线/)
  await click('功能清单')
  const feature = hub.locator('button.hub-feature').first()
  assert.match(await feature.innerText(), /已实现待验收/)
  assert.match(await feature.innerText(), /未上线/)
  await hub
    .getByText(/上线依据|验收与依据/)
    .first()
    .click()
  await hub.locator('details[open] .hub-doc-link').first().click()
  await hub.getByText('跨日导出', { exact: true }).waitFor()
  await click('项目看板')
  for (const tab of [
    '项目概览',
    '研发进度',
    '功能清单',
    '研发动态',
    '技术架构',
    '质量与风险',
    '未来规划',
    '知识与决策',
  ]) {
    await click(tab)
    assert.equal(await hub.locator('.hub-detail-tabs button[aria-pressed=true]').innerText(), tab)
    assert.ok(await hub.locator('.hub-view').evaluate((el) => el.scrollWidth === el.clientWidth))
  }
  await click('研发动态')
  await click('测试')
  const historyRows = hub.locator('.hub-source-row')
  assert.equal(await historyRows.count(), 2)
  assert.match(await historyRows.first().innerText(), /待核实/)
  assert.match(await historyRows.last().innerText(), /演示通过/)
  await click('质量与风险')
  assert.deepEqual(await hub.locator('.hub-band b').allTextContents(), ['0', '1', '0'])
  await click('研发动态')
  await click('版本')
  assert.equal(await hub.locator('.hub-source-row').count(), 3)
  await click('项目看板')
  // Two machines share the same Hub. Legacy local grouping must not add products or members.
  const archive = join(product, 'status.json')
  const base = JSON.parse(await readFile(archive, 'utf8'))
  for (const id of ['office', 'notes', 'calendar', 'files']) {
    const dir = join(source, 'products', id)
    await mkdir(dir)
    await writeFile(
      join(dir, 'status.json'),
      JSON.stringify({
        ...base,
        id,
        name: id,
        projects: ['reports'],
        features: [],
        needs: [],
      }),
    )
  }
  const matrix = () => hub.locator('button.hub-columns strong')
  await click('刷新')
  await click('项目看板')
  await hub.locator('.hub-more summary').click()
  await matrix().nth(4).waitFor()
  const clean = await matrix().allTextContents()
  assert.equal(clean.length, 5)
  await session.close()
  session = await makeHome(root, 'second')
  await writeFile(
    join(session.profile, 'project-board.json'),
    JSON.stringify({
      repository: 'demo/reports',
      cards: [],
      groups: [{ id: 'legacy', name: '过时产品', projects: ['mobile'] }],
    }),
  )
  hub = await open()
  await session.pickDirectory(source)
  await hub.getByText('选择汇总目录').click()
  await hub.locator('.hub-more summary').click()
  await matrix().nth(4).waitFor()
  assert.deepEqual(await matrix().allTextContents(), clean)
  await hub.locator('.hub-categories button').filter({ hasText: '产品' }).click()
  const options = hub.getByRole('group', { name: '选择产品' })
  assert.equal(await options.getByRole('button').count(), 6)
  assert.equal(await card().count(), 2)
  await options.getByText('外勤报表', { exact: true }).click()
  await click('有待办 1')
  assert.equal(await card().count(), 1)
  await select('移动端')
  await click('项目看板')
  assert.equal(await options.locator('[aria-pressed=true]').innerText(), '外勤报表')
  assert.equal(await card().count(), 1)
  await click('全部 2')
  await hub.locator('.hub-more:not([open]) summary').click()
  await matrix().filter({ hasText: '外勤报表' }).click()
  assert.equal(await card().count(), 2)
  await session.page.getByRole('button', { name: '引用预览' }).click()
  const scopeMembers = async () =>
    JSON.parse(await session.page.locator('.hub-context pre').innerText()).记录.find((x) => x.产品)
      ?.成员
  assert.deepEqual(await scopeMembers(), ['reports', 'mobile'])
  await rm(join(profile, 'status.json'))
  await writeFile(
    archive,
    JSON.stringify({ ...base, projects: ['reports'], features: [], needs: [] }),
  )
  await click('刷新')
  await hub.getByText(/关联研发项目 · 1/).waitFor()
  assert.equal(await card().count(), 1)
  assert.deepEqual(await scopeMembers(), ['reports'])
  await card().first().locator('.hub-card-body').click()
  await click('所属产品 · 外勤报表')
  await rm(archive)
  await click('刷新')
  await hub.locator('.hub-more:not([open]) summary').click()
  assert.equal(await matrix().count(), 4)
  await hub.locator('.hub-grid').waitFor()
  assert.equal(await options.locator('[aria-pressed=true]').innerText(), '全部产品')
  assert.equal(await card().count(), 1)
  await click('全部类别')
  assert.equal(await card().count(), 2)
  const more = Array.from({ length: 5 }, (_, i) => ({ ...extra, id: 'item-' + i }))
  await writeFile(registry, JSON.stringify({ projects: [...projects, ...more] }))
  await click('刷新')
  const pages = hub.locator('.hub-pages')
  await pages.getByText('共 7 项').waitFor()
  assert.equal(await pages.locator('button').count(), 0)
  assert.equal(await card().count(), 7)
  assert.ok(
    await hub
      .locator('.hub-view')
      .evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollWidth === el.clientWidth),
  )
  await card().last().scrollIntoViewIfNeeded()
  const overviewScroll = await hub.locator('.hub-view').evaluate((el) => el.scrollTop)
  assert.ok(overviewScroll > 0)
  await card().last().getByRole('button', { name: '查看详情', exact: true }).click()
  await click('项目看板')
  assert.ok(
    await hub
      .locator('.hub-view')
      .evaluate(
        (el, prev) =>
          el.scrollTop > 0 &&
          Math.abs(el.scrollTop - Math.min(prev, el.scrollHeight - el.clientHeight)) <= 1,
        overviewScroll,
      ),
  )
  await session.page.locator('.hub-sidebar button', { hasText: '研发项目' }).click()
  await session.page.locator('.hub-sidebar button[data-route="projects"]').click()
  await pages.getByText('共 7 项').waitFor()
  assert.equal(await pages.locator('button').count(), 0)
  assert.equal(await card().count(), 7)
  await card().last().scrollIntoViewIfNeeded()
  const projectsScroll = await hub.locator('.hub-view').evaluate((el) => el.scrollTop)
  assert.ok(projectsScroll > 0)
  await card().last().getByRole('button', { name: '查看详情', exact: true }).click()
  await click('项目看板')
  assert.ok(
    await hub
      .locator('.hub-view')
      .evaluate(
        (el, prev) => el.scrollTop > 0 && Math.abs(el.scrollTop - prev) <= 1,
        projectsScroll,
      ),
  )
  await session.page.locator('.hub-sidebar').getByText('研发总览', { exact: true }).click()
  await click('其他项目')
  assert.equal(await pages.locator('button').count(), 0)
  assert.equal(await card().count(), 6)
  await hub.getByRole('searchbox').fill('item-3')
  assert.equal(await card().count(), 1)
  await click('数据来源')
  const otherSource = join(root, 'other-hub')
  await mkdir(join(otherSource, 'projects'), { recursive: true })
  await writeFile(join(otherSource, 'projects', 'registry.json'), JSON.stringify({ projects }))
  await session.pickDirectory(otherSource)
  await click('选择汇总目录')
  await pages.getByText('共 2 项').waitFor()
  assert.equal(await hub.locator('.hub-categories [aria-pressed=true]').innerText(), '全部类别')
  assert.equal(await hub.getByRole('searchbox').inputValue(), '')
  console.log('Overview categories, vertical scroll and source reset PASS')
  console.log('Hub-only product membership, refresh and AI scope PASS')
  await session.close()
  session = await makeHome(root, 'remote')
  await mkdir(join(session.profile, 'credentials'))
  await writeFile(
    join(session.profile, 'credentials', 'credentials.json'),
    JSON.stringify({
      schemaVersion: 1,
      records: {
        'git:github': {
          kind: 'token',
          fields: { token: 'fixture-only' },
          updatedAt: new Date().toISOString(),
        },
      },
    }),
    { mode: 0o600 },
  )
  hub = await open()
  // Exercise the real renderer, IPC, credential service and HTTP adapter with a controlled GitHub response.
  await session.app.evaluate((_, projects) => {
    const original = globalThis.fetch
    globalThis.boardCalls = []
    globalThis.fetch = async (input, init) => {
      if (!String(input).startsWith('https://api.github.com/')) return original(input, init)
      if (init.headers.Authorization !== 'Bearer fixture-only' || init.redirect !== 'error')
        return new Response('', { status: 401 })
      const query = JSON.parse(init.body ?? '{}').query
      globalThis.boardCalls.push(query || String(input))
      if (globalThis.syncGate) await globalThis.syncGate
      if (globalThis.hubOffline) return new Response('', { status: 503 })
      const sha = 'd'.repeat(40)
      const ref = (title, oid) => ({
        defaultBranchRef: {
          name: 'main',
          target: {
            oid,
            history: {
              nodes: [{ oid, committedDate: '2026-12-15T01:02:03Z', messageHeadline: title }],
            },
          },
        },
      })
      if (!query)
        return Response.json({
          truncated: false,
          tree: [{ type: 'blob', path: 'projects/registry.json', mode: '100644', sha, size: 256 }],
        })
      if (query.includes('object(oid'))
        return Response.json({
          data: {
            repository: {
              f0: { oid: sha, text: JSON.stringify({ projects }), isTruncated: false },
            },
          },
        })
      return Response.json({ data: { repository: ref('登记仓库', 'a'.repeat(40)) } })
    }
  }, projects)
  await hub.getByLabel('GitHub 汇总仓库').fill('https://github.com/demo/hub')
  await click('连接 GitHub')
  await card().first().waitFor()
  const snapshotFile = join(session.profile, 'project-board-cache.json')
  await rm(snapshotFile)
  await click('刷新')
  await hub.getByRole('alert').filter({ hasText: '请点击「同步」' }).waitFor()
  assert.doesNotMatch(await hub.getByRole('alert').innerText(), /invoking remote method/)
  assert.equal(await card().count(), 2)
  assert.equal(await session.app.evaluate(() => globalThis.boardCalls.length), 3)
  // Losing the cache and the network together must not leave the previous board marked online.
  const lastSync = await hub.locator('footer time').innerText()
  await session.app.evaluate(() => {
    globalThis.hubOffline = true
    globalThis.syncGate = new Promise((resolve) => {
      globalThis.resumeSync = resolve
    })
  })
  await (await syncOption()).press('Enter')
  try {
    const syncing = await syncOption()
    await syncing.filter({ hasText: '正在同步' }).waitFor()
    assert.ok(await syncing.isDisabled())
    assert.ok(await hub.getByRole('button', { name: '刷新', exact: true }).isDisabled())
    await syncing.evaluate((button) => button.click())
    await closeCapabilities()
  } finally {
    await session.app.evaluate(() => {
      globalThis.resumeSync()
      globalThis.syncGate = null
    })
  }
  await hub.getByRole('alert').filter({ hasText: '503' }).waitFor()
  assert.doesNotMatch(await hub.getByRole('alert').innerText(), /invoking remote method/)
  assert.equal(await hub.locator('footer time').innerText(), lastSync)
  assert.match(await hub.locator('footer').innerText(), /查看离线原因/)
  await click('刷新')
  await hub.getByRole('alert').filter({ hasText: '请点击「同步」' }).waitFor()
  assert.match(await hub.locator('footer').innerText(), /查看离线原因/)
  assert.equal(await session.app.evaluate(() => globalThis.boardCalls.length), 4)
  await session.app.evaluate(() => {
    globalThis.hubOffline = false
  })
  await selectCapability(session.page, '同步')
  await hub.locator('.hub-toolbar button[aria-label="刷新"]:enabled').waitFor()
  assert.doesNotMatch(await hub.locator('footer').innerText(), /查看离线原因/)
  assert.equal(await hub.getByRole('alert').count(), 0)
  const calls = await session.app.evaluate(() => globalThis.boardCalls)
  assert.equal(calls.length, 7)
  assert.ok(
    calls.every(
      (c) =>
        c.includes('repository(owner:"demo",name:"hub")') ||
        c.includes('repos/demo/hub/git/trees/'),
    ),
  )
  assert.ok(!calls.join('').includes('reports'))
  assert.ok(!(await hub.innerText()).includes('登记仓库'))
  assert.equal(
    await session.page.evaluate(
      async () => (await window.cclinkStudio.workspaceState.getFixedSpaces()).hubRepository,
    ),
    'demo/hub',
  )
  assert.equal(
    (await readFile(join(session.profile, 'project-board-cache.json'), 'utf8')).includes(
      'fixture-only',
    ),
    false,
  )
  console.log('Single-repository sync and missing cache recovery PASS')
  const dir = process.argv[3] && resolve(process.argv[3])
  const capture = async (name) => {
    if (dir) await session.page.screenshot({ scale: 'css', path: join(dir, name + '.png') })
  }
  const size = async (w, h) => {
    await session.app.evaluate(
      ({ BrowserWindow }, [w, h]) =>
        BrowserWindow.getAllWindows()
          .find((w) => w.isVisible())
          .setContentSize(w, h),
      [w, h],
    )
    await session.page.waitForTimeout(280)
    assert.ok(await hub.locator('.hub-view').evaluate((el) => el.scrollWidth === el.clientWidth))
  }
  {
    const src = process.argv[2] && resolve(process.argv[2])
    const old = JSON.parse(
      await readFile(
        src
          ? join(src, 'verified-snapshot.json')
          : join(session.profile, 'project-board-cache.json'),
        'utf8',
      ),
    )
    const repository = old.repository
    await session.close()
    session = await makeHome(root, 'offline')
    await writeFile(
      join(session.profile, 'project-board.json'),
      JSON.stringify({ repository, cards: [{ id: old.projects[0].id, name: 'stale override' }] }),
    )
    await writeFile(
      join(session.profile, 'project-board-cache.json'),
      JSON.stringify({ ...old, readerVersion: 2 }),
    )
    hub = await open()
    await hub.getByText(/查看离线原因/).waitFor()
    assert.ok(!(await hub.innerText()).includes('stale override'))
    await card().first().waitFor()
    if (process.env.HUB_SMOKE_LIVE_GH === '1') {
      await session.close()
      session = await makeHome(root, 'live')
      hub = await open(true)
      const target = process.env.HUB_SMOKE_REPO || repository
      await hub.getByLabel('GitHub 汇总仓库').fill(target)
      await click('连接 GitHub')
      await card().first().waitFor({ timeout: 70000 })
      const snapshot = async () =>
        JSON.parse(await readFile(join(session.profile, 'project-board-cache.json'), 'utf8'))
      const a = await snapshot()
      await selectCapability(session.page, '同步')
      await hub
        .locator('.hub-toolbar button[aria-label="刷新"]:enabled')
        .waitFor({ timeout: 70000 })
      const b = await snapshot()
      assert.ok(b.cliLogin && b.readAt > a.readAt)
      assert.ok(b.hubHistory.repo === target, 'Unexpected Hub binding')
      await assertNoCompany()
      assert.equal(b.histories, undefined)
      assert.equal(b.readerVersion, 4)
      assert.equal(b.issues.length, 0)
      console.log('Live Hub PASS', b.projects.length, Object.keys(b.documents).length)
      await size(1440, 900)
      if (process.env.HUB_EXPECT_REVISION)
        assert.ok(b.revision === process.env.HUB_EXPECT_REVISION, 'main moved')
      const byFolder = (name) =>
        Object.entries(b.documents)
          .filter(([path]) => path.startsWith(name + '/') && path.endsWith('/status.json'))
          .map(([, doc]) => JSON.parse(doc))
      const products = byFolder('products'),
        profiles = byFolder('projects')
      const services = profiles.filter((p) => p.kind === 'service')
      const active = b.projects.filter((p) => !p.archived)
      const trees = session.page.locator('.hub-sidebar .hub-tree')
      assert.equal(
        await trees.filter({ hasText: '产品矩阵' }).locator('div button').count(),
        products.length,
      )
      const serviceTree = trees.filter({ hasText: '公共服务' })
      if (services.length) {
        await serviceTree.locator('button').first().click()
        assert.equal(
          await serviceTree.locator('div button').count(),
          services.filter((s) => active.some((a) => a.id === s.id)).length,
        )
      }
      await trees.filter({ hasText: '研发项目' }).locator('button').first().click()
      assert.equal(
        await trees.filter({ hasText: '全部项目' }).locator('div button').count(),
        active.length + 1,
      )
      assert.equal(
        await hub.locator('.hub-board-filter button').nth(3).innerText(),
        '已归档 ' + (b.projects.length - active.length),
      )
      assert.equal(await hub.locator('footer .hub-warning').count(), 0)
      console.log(
        'Profiles / products / services / active / archived',
        profiles.length,
        products.length,
        services.length,
        active.length,
        b.projects.length - active.length,
      )
      await capture('board')
      // 项目管理 → 同步 → 项目详情. Verify the visible revision before any other navigation.
      await hub.locator('footer [title="' + b.revision + '"]').waitFor()
      const selectedId =
        process.env.HUB_SMOKE_PROJECT ||
        profiles.find((p) => p.releases?.length)?.id ||
        active[0].id
      const openDetails = async () => {
        await hub.getByRole('searchbox').fill(selectedId)
        await card().first().getByRole('button', { name: '查看详情', exact: true }).click()
        await hub.locator('.hub-detail-tabs').waitFor()
        await assertNoCompany()
      }
      await openDetails()
      await capture('project')
      await click('浏览文件')
      const sidebar = session.page.locator('.hub-sidebar')
      const path = 'projects/' + selectedId + '/README.md'
      await sidebar.getByRole('tree').getByTitle(path).click()
      await hub.locator('.hub-preview').waitFor()
      await capture('files')
      await click('引用到 AI')
      const context = session.page.locator('.hub-context')
      await context.getByRole('button', { name: '移除引用 ' + path }).waitFor()
      await capture('citation')
      await context.getByRole('button', { name: '移除引用 ' + path }).click()
      await context.getByRole('button', { name: '收起', exact: true }).click()
      await click('在仓库中定位')
      await sidebar.getByRole('tree').locator('[aria-selected=true]').waitFor()
      await capture('tree')
      await selectCapability(session.page, '搜索')
      await sidebar.getByPlaceholder('搜索文件名和正文').fill('项目管理')
      await sidebar.locator('.search-panel-results button').first().waitFor()
      await capture('search')
      await click('项目看板')
      await click('项目看板')
      await selectCapability(session.page, '默认能力')
      await hub.getByRole('searchbox').fill('')

      await click('统计口径')
      const totals = await hub.locator('.hub-company-counts span').allTextContents()
      await click('统计口径')
      assert.deepEqual(
        totals.map((v) => parseInt(v, 10)),
        [
          products.length,
          b.projects.length,
          profiles.filter((p) => active.some((a) => a.id === p.id)).length,
          b.projects.length - active.length,
          services.filter((p) => active.some((a) => a.id === p.id)).length,
        ],
      )
      const openRoute = async (route) =>
        session.page
          .locator('.hub-sidebar [data-route="' + route + '"]')
          .first()
          .click()
      for (const product of products) {
        await openRoute('product:' + product.id)
        const expected = product.projects.filter((id) => active.some((p) => p.id === id))
        assert.equal(await card().count(), expected.length)
        assert.ok(
          await hub
            .locator('h1')
            .innerText()
            .then((title) => title === product.name),
        )
        if (!product.reviewed)
          assert.equal(
            await hub.locator('.hub-view > .hub-flex .hub-stage').first().innerText(),
            '待核实',
          )
        await session.page.getByRole('button', { name: '引用预览' }).click()
        const productReading = JSON.parse(
          await session.page.locator('.hub-context pre').innerText(),
        ).记录
        assert.ok(
          JSON.stringify(productReading.find((x) => x.产品)?.成员) ===
            JSON.stringify(product.projects),
        )
        await session.page
          .locator('.hub-context')
          .getByRole('button', { name: '收起', exact: true })
          .click()
      }
      for (const project of active) {
        await openRoute('project:' + project.id)
        const profile = profiles.find((p) => p.id === project.id)
        if (!profile) continue
        const verified = profile.work.filter((w) => w.status === 'verified').length
        const risk = profile.work.filter((w) => {
          const last = profile.tests
            .filter((t) => t.item === w.id)
            .sort((a, b) => a.date.localeCompare(b.date))
            .at(-1)
          return (
            w.status === 'blocked' ||
            (w.status !== 'verified' && ['issue', 'debt'].includes(w.kind)) ||
            last?.result === 'fail'
          )
        }).length
        const totals = await hub.locator('.hub-band b').allTextContents()
        assert.deepEqual(
          totals,
          [verified, profile.work.length - verified, risk].map((n) =>
            profile.work.length ? String(n) : '未登记',
          ),
        )
        assert.equal(
          await hub.locator('button[aria-label^="所属产品"]').count(),
          products.filter((p) => p.projects.includes(profile.id)).length,
        )
        if (!profile.reviewed)
          assert.equal(await hub.locator('.hub-hero .hub-stage').innerText(), '待核实')
        const overview = await hub.locator('.hub-profile').innerText()
        for (const field of [profile.audience, profile.developmentVersion]) {
          if (field) assert.ok(overview.includes(field), 'profile metadata differs')
        }
        const releases = new Map((profile.releases ?? []).map((r) => [r.scope, r]))
        const detail = await hub.locator('.hub-view').innerText()
        for (const r of releases.values())
          assert.ok(
            detail.includes(
              [r.scope, r.status === 'withdrawn' ? '已撤回' : '已上线', r.version].join(' · '),
            ),
            'delivery mismatch',
          )
        const awaiting = profile.work.filter((w) => w.status === 'done').length
        if (awaiting) {
          await click('研发进度')
          await hub.getByText('含 ' + awaiting + ' 项已实现待验收', { exact: true }).waitFor()
          assert.equal(await hub.locator('.hub-source-row').count(), profile.work.length)
        }
        await click('功能清单')
        assert.equal(
          await hub.locator('button.hub-feature').count(),
          products.flatMap((p) => p.features).filter((f) => f.projects.includes(profile.id)).length,
        )
        await click('研发动态')
        await click('提交')
        if (project.repo !== b.repository) {
          const expected = [profile.commit, ...(profile.previousCommits ?? [])].filter(Boolean)
          const actual = await hub.locator('.hub-source-row').allInnerTexts()
          assert.equal(actual.length, expected.length)
          assert.ok(
            expected.every((item, i) => actual[i].includes(item.sha.slice(0, 8))),
            'commit order differs',
          )
        }
        await click('项目概览')
      }
      console.log('Live membership, verification, to-dos, risks and feature counts PASS')
      await session.page.locator('.hub-sidebar').getByText('研发总览', { exact: true }).click()
      assert.equal(await hub.locator('.hub-pages button').count(), 0)
      await openDetails()
      await hub.locator('.hub-band [data-count="risk"]').click()
      await capture('risk')
      for (const t of [
        '项目概览',
        '研发进度',
        '功能清单',
        '研发动态',
        '技术架构',
        '质量与风险',
        '未来规划',
        '知识与决策',
      ]) {
        await click(t)
        assert.equal(await hub.locator('.hub-detail-tabs button[aria-pressed=true]').innerText(), t)
      }
      await click('研发动态')
      await click('提交')
      await capture('activity')
      await click('项目概览')
      await hub.locator('.hub-source-row button').first().click()
      await hub.locator('.hub-preview pre').waitFor()
      await click('项目看板')
      await session.page.getByRole('button', { name: '引用预览' }).click()
      const preview = JSON.parse(await session.page.locator('.hub-context pre').innerText())
      assert.equal(preview.记录.filter((x) => x.项目).length, 1)
      await session.page.locator('.hub-sidebar').getByText('研发总览', { exact: true }).click()
      await hub.getByRole('searchbox').fill('')
      await size(990, 690)
      await capture('narrow')
      assert.ok(
        await hub.locator('.hub-revision').evaluate((el) => el.scrollWidth === el.clientWidth),
      )
      await session.page.locator('.hub-sidebar').getByText('市场宣发入口', { exact: true }).click()
      await hub.getByRole('button', { name: /打开宣发仓/ }).waitFor()
      await click('查看 Hub 宣发说明 ›')
      await hub.locator('.hub-preview').waitFor()
      await assertNoCompany()
      console.log('Live tabs, sources, marketing entry and window sizes PASS')
      if (process.argv[4]) {
        await click('数据来源')
        await session.pickDirectory(resolve(process.argv[4]))
        await click('选择汇总目录')
        await hub.getByText('本地只读').first().waitFor()
        await card().first().waitFor()
      }
    }
  }
  console.log('PASS')
} catch (error) {
  if (session?.page && !session.page.isClosed())
    console.log(
      'Hub error',
      await session.page.locator('.project-hub [role=alert]').allTextContents(),
      process.env.HUB_SMOKE_LIVE_GH === '1'
        ? ''
        : (await session.page.locator('.project-hub').innerText()).slice(0, 420),
    )
  throw error
} finally {
  try {
    await session?.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
