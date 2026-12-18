// Run with node scripts/project-hub-smoke.mjs after building Studio.
// Optional: private snapshot directory, screenshot directory, local Hub directory.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
process.env.DIARY_BUILD ??= 'out'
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
  async function open(live = false) {
    const page = await session.launch({
      ...(live ? {} : { HOME: session.home, GH_CONFIG_DIR: join(session.home, 'empty-gh') }),
    })
    const fixed = page.locator('.project-strip-spaces button')
    await fixed.nth(2).waitFor()
    assert.equal(await fixed.nth(2).getAttribute('aria-label'), '项目管理')
    const dismiss = page.getByRole('button', { name: '关闭首次使用' })
    if (await dismiss.isVisible()) await dismiss.click()
    await fixed.nth(2).click()
    const hub = page.locator('.project-hub')
    await hub.waitFor()
    return hub
  }
  let hub = await open()
  await session.pickDirectory(source)
  await hub.getByText('选择汇总目录').click()
  const click = async (name) => hub.getByRole('button', { name, exact: true }).click()
  const card = () => hub.locator('.hub-card')
  const select = async (text) =>
    card().filter({ hasText: text }).first().locator('.hub-card-body').click()
  await hub.locator('.hub-more summary').click()
  await hub.getByText(/尚无产品档案/).waitFor()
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
  await hub.getByRole('searchbox').fill('移动')
  await select('mobile')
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
  await click('归档项目')
  await click('确认归档')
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
  await hub.getByRole('button', { name: /已归档\s*1/ }).click()
  await select('mobile')
  await click('恢复项目')
  await click('确认恢复')
  await hub.getByRole('button', { name: /全部\s*2/ }).click()
  assert.equal(await card().count(), 2)
  assert.deepEqual((await readdir(source)).sort(), ['changes', 'projects'])
  assert.equal(await readFile(registry, 'utf8'), JSON.stringify({ projects }))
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
  await session.page.locator('.hub-sidebar').getByText('研发总览', { exact: true }).click()
  await hub.locator('.hub-more summary').click()
  await hub.locator('button.hub-columns').filter({ hasText: '待验收' }).click()
  await click('产品规划')
  await hub.getByText('按当地时区导出', { exact: true }).waitFor()
  await click('产品概览')
  assert.equal(await card().count(), 2)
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
  await matrix().filter({ hasText: '外勤报表' }).click()
  assert.equal(await card().count(), 2)
  await session.page.getByRole('button', { name: '引用预览' }).click()
  const scopeMembers = async () =>
    JSON.parse(await session.page.locator('.hub-context pre').innerText()).记录.find((x) => x.产品)
      ?.成员
  assert.deepEqual(await scopeMembers(), ['reports', 'mobile'])
  await writeFile(
    archive,
    JSON.stringify({ ...base, projects: ['reports'], features: [], needs: [] }),
  )
  await click('刷新')
  await hub.getByText(/关联研发项目 · 1/).waitFor()
  assert.equal(await card().count(), 1)
  assert.deepEqual(await scopeMembers(), ['reports'])
  await card().first().locator('.hub-card-body').click()
  await hub.getByText(/所属产品 · 外勤报表/).click()
  await rm(archive)
  await click('刷新')
  await click('返回研发总览')
  assert.equal(await matrix().count(), 4)
  await hub.locator('.hub-grid').waitFor()
  assert.equal(await card().count(), 2)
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
  await click('刷新')
  await hub.locator('.hub-toolbar button[aria-label="刷新"]:enabled').waitFor()
  const calls = await session.app.evaluate(() => globalThis.boardCalls)
  assert.equal(calls.length, 4)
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
  console.log('Single-repository refresh PASS')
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
  if (process.argv[2]) {
    const src = resolve(process.argv[2])
    const { repository } = JSON.parse(await readFile(join(src, 'project-board.json'), 'utf8'))
    await session.close()
    session = await makeHome(root, 'offline')
    const old = JSON.parse(await readFile(join(src, 'verified-snapshot.json'), 'utf8'))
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
      await hub.getByLabel('GitHub 汇总仓库').fill(repository)
      await click('连接 GitHub')
      await card().first().waitFor({ timeout: 70000 })
      const snapshot = async () =>
        JSON.parse(await readFile(join(session.profile, 'project-board-cache.json'), 'utf8'))
      const a = await snapshot()
      await click('刷新')
      await hub
        .locator('.hub-toolbar button[aria-label="刷新"]:enabled')
        .waitFor({ timeout: 70000 })
      const b = await snapshot()
      assert.ok(b.cliLogin && b.readAt > a.readAt)
      assert.equal(b.hubHistory.repo, repository)
      assert.equal(b.histories, undefined)
      assert.equal(b.readerVersion, 3)
      assert.deepEqual(b.issues, [])
      console.log('Live Hub PASS', b.revision, b.projects.length, Object.keys(b.documents).length)
      await size(1440, 900)
      await capture('board')
      if (await hub.locator('.hub-pages button').count()) {
        await click('下一页')
        assert.equal(await hub.locator('.hub-pages button[aria-pressed=true]').innerText(), '2')
        await hub.locator('.hub-pages button').first().click()
      }
      await hub
        .getByRole('searchbox')
        .fill(process.env.HUB_SMOKE_PROJECT || b.projects.find((p) => !p.archived).id)
      await card().first().locator('.hub-card-body').click()
      await capture('project')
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
      await session.page.getByRole('button', { name: '引用预览' }).click()
      const preview = JSON.parse(await session.page.locator('.hub-context pre').innerText())
      assert.equal(preview.记录.filter((x) => x.项目).length, 1)
      await session.page.locator('.hub-sidebar').getByText('研发总览', { exact: true }).click()
      await hub.getByRole('searchbox').fill('')
      await size(990, 690)
      await capture('narrow')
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
      (await session.page.locator('.project-hub').innerText()).slice(0, 420),
    )
  throw error
} finally {
  try {
    await session?.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
