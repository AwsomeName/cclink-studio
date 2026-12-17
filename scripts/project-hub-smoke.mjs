// Run with node scripts/project-hub-smoke.mjs after building Studio.
// Optional: private snapshot directory, screenshot directory, local Hub directory.
import assert from 'node:assert/strict'
import {
  copyFile,
  mkdir,
  mkdtemp,
  realpath,
  readFile,
  writeFile,
  readdir,
  rm,
} from 'node:fs/promises'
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
  const select = async (text) => card().filter({ hasText: text }).first().click()
  await hub.getByRole('searchbox').fill('移动')
  await select('mobile')
  await click('项目资料')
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
  await hub.locator('button.hub-columns').filter({ hasText: '待验收' }).click()
  await click('产品规划')
  await hub.getByText('按当地时区导出', { exact: true }).waitFor()
  await click('产品概览')
  assert.equal(await card().count(), 2)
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
    let n = 0
    globalThis.fetch = async (input, init) => {
      if (!String(input).startsWith('https://api.github.com/')) return original(input, init)
      if (init.headers.Authorization !== 'Bearer fixture-only' || init.redirect !== 'error')
        return new Response('', { status: 401 })
      const query = JSON.parse(init.body ?? '{}').query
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
      if (query.includes('r0:')) {
        n++
        return Response.json({
          data: { r0: n === 3 ? null : ref('仓库提交 ' + n, String(n).repeat(40)) },
        })
      }
      return Response.json({ data: { repository: ref('登记仓库', 'a'.repeat(40)) } })
    }
  }, projects)
  await hub.getByLabel('GitHub 汇总仓库').fill('https://github.com/demo/hub')
  await click('连接 GitHub')
  await card().getByText('仓库提交 1').waitFor()
  await click('刷新')
  await card().getByText('仓库提交 2').waitFor()
  await click('刷新')
  await hub.getByText('缓存', { exact: true }).waitFor()
  assert.equal(await card().getByText('仓库提交 2').count(), 1)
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
  console.log('Remote refresh and partial outage PASS')
  if (process.argv[2]) {
    await session.close()
    session = await makeHome(root, 'offline')
    const src = resolve(process.argv[2])
    const profile = JSON.parse(await readFile(join(src, 'project-board.json'), 'utf8'))
    const snapshot = JSON.parse(await readFile(join(src, 'verified-snapshot.json'), 'utf8'))
    await copyFile(join(src, 'project-board.json'), join(session.profile, 'project-board.json'))
    await copyFile(
      join(src, 'verified-snapshot.json'),
      join(session.profile, 'project-board-cache.json'),
    )
    hub = await open()
    await hub.getByText(/查看离线原因/).waitFor()
    const count = profile.cards.filter((p) => !p.archived).length
    assert.equal(await hub.getByText('宣发中心').count(), 0)
    const size = async (w, h) => {
      await session.app.evaluate(
        ({ BrowserWindow }, [w, h]) =>
          BrowserWindow.getAllWindows()
            .find((w) => w.isVisible())
            .setContentSize(w, h),
        [w, h],
      )
      await session.page.waitForTimeout(300)
    }
    const capture = async (label) => {
      console.log(
        label,
        await hub
          .locator('.hub-view')
          .evaluate((el) => [el.clientWidth, el.scrollWidth, el.clientHeight, el.scrollHeight]),
      )
      if (process.argv[3])
        await session.page.screenshot({ scale: 'css', path: join(process.argv[3], label + '.png') })
    }
    await size(1440, 900)
    await capture('studio-board-live')
    assert.ok(await hub.locator('.hub-view').evaluate((el) => el.scrollWidth === el.clientWidth))
    const projects = async () => {
      const list = hub.getByRole('button', { name: /研发项目 \d+/ })
      if (await list.count()) await list.click()
      await card().first().waitFor()
      assert.equal(await card().count(), count)
    }
    const checkResearch = async () => {
      const page = session.page
      const row = hub.locator('button.hub-columns').first()
      await row.waitFor()
      await page.locator('.hub-sidebar').waitFor()
      const scope = page.getByLabel('AI 资料范围')
      await scope.waitFor()
      await row.click()
      const name = await hub.locator('h1').first().innerText()
      assert.ok((await scope.locator('option:checked').innerText()).includes(name))
      await click('研发日记')
      await click('产品概览')
      await capture('studio-product')
      await card().first().click()
      await capture('studio-project')
      await click('测试与变更')
      await click('项目概览')
      await page.getByRole('button', { name: '引用预览' }).click()
      const preview = page.locator('.hub-context pre')
      const current = JSON.parse(await preview.innerText())
      assert.equal(current.记录.filter((x) => x.项目).length, 1)
      await scope.selectOption('all')
      assert.ok(JSON.parse(await preview.innerText()).记录.filter((x) => x.项目).length > 1)
      await scope.selectOption('auto')
      await page.getByRole('button', { name: '收起', exact: true }).click()
      await page.locator('.hub-prompt').click()
      await page.locator('.hub-agent textarea').first().waitFor()
      assert.match(await page.locator('.hub-agent textarea').first().inputValue(), /标明依据/)
      await page.locator('.hub-agent textarea').first().fill('')
      await page.locator('.hub-sidebar').getByText('研发总览', { exact: true }).click()
      await page.getByRole('button', { name: '收起项目导览', exact: true }).click()
      await page.getByRole('button', { name: '展开项目导览', exact: true }).click()
      await page.getByRole('button', { name: '收起对话面板', exact: true }).click()
      await page.getByRole('button', { name: '当前对话', exact: true }).click()
      await scope.waitFor()
      await row.waitFor()
    }
    if (await hub.locator('button.hub-columns').count()) await checkResearch()
    await projects()
    assert.equal(
      await card()
        .locator('img')
        .evaluateAll((imgs) => imgs.every((i) => i.naturalWidth > 0)),
      true,
    )
    for (const profileCard of profile.cards.filter((p) => !p.archived)) {
      await select(profileCard.name)
      await hub.getByText('最近提交', { exact: false }).first().waitFor()
      if (profileCard === profile.cards[0]) {
        await click('生成稿件')
        await click('发稿')
      }
      const repo =
        snapshot.projects.find((p) => p.id === profileCard.id).repo ?? profileCard.reference
      const commits = snapshot.histories[repo]?.commits ?? []
      if (profileCard === profile.cards[0]) {
        await session.page.waitForTimeout(3100)
        await capture('studio-detail-live')
        await click('查看依据')
        await click('收起')
      }
      await click('提交记录')
      assert.equal(await hub.locator('.hub-commit').count(), commits.length)
      if (profileCard.journal) {
        await click('研发日记')
        await hub.locator('.hub-preview h1').first().waitFor()
        await click('原文')
        await hub.locator('pre').waitFor()
        await click('宣发记录')
        const posts = snapshot.posts.filter((post) =>
          post.path.startsWith('journals/' + profileCard.journal + '/'),
        )
        assert.equal(await hub.locator('.hub-post').count(), posts.length)
        console.log(profileCard.id, posts.length, 'posts')
      }
      await click('项目资料')
      assert.equal(
        await hub.locator('.hub-change').count(),
        snapshot.changes.filter((c) => c.projects.includes(profileCard.id)).length,
      )
      await click('项目看板')
    }
    await size(960, 650)
    await capture('studio-board-small')
    if (process.env.HUB_SMOKE_LIVE_GH === '1') {
      // Opt-in live run, with a fresh Studio profile and no cached documents or Studio credentials.
      await session.close()
      session = await makeHome(root, 'live-gh')
      await copyFile(join(src, 'project-board.json'), join(session.profile, 'project-board.json'))
      hub = await open(true)
      const footer = hub.locator('footer')
      await footer
        .getByText(/GitHub CLI · /)
        .or(hub.getByRole('alert'))
        .first()
        .waitFor({ timeout: 70000 })
      assert.match(await footer.innerText({ timeout: 1500 }), /GitHub CLI · /)
      const readSnapshot = async () =>
        JSON.parse(await readFile(join(session.profile, 'project-board-cache.json'), 'utf8'))
      const first = await readSnapshot()
      assert.equal(first.repository, profile.repository)
      assert.ok(first.cliLogin)
      assert.ok(Object.keys(first.documents).length)
      assert.equal(first.issues.length, 0)
      await click('刷新')
      await hub
        .locator('.hub-toolbar button[aria-label="刷新"]:enabled')
        .waitFor({ timeout: 70000 })
      console.log('After manual refresh', await footer.innerText())
      if (await footer.getByText(/离线|失败/).count()) {
        await click('数据来源')
        console.log(
          'Source issues',
          await hub.locator('.hub-sources .hub-warning').allTextContents(),
        )
      }
      assert.doesNotMatch(await footer.innerText(), /离线|失败/)
      const refreshed = await readSnapshot()
      assert.ok(refreshed.readAt > first.readAt)
      assert.equal(refreshed.cliLogin, first.cliLogin)
      const expected = new Set(
        refreshed.projects
          .map((p) => p.repo ?? profile.cards.find((c) => p.id === c.id)?.reference)
          .filter(Boolean),
      )
      for (const repo of expected) {
        const history = refreshed.histories[repo]
        assert.ok(
          history && !history.error && history.checkedAt > first.histories[repo].checkedAt,
          repo,
        )
      }
      assert.ok(
        !(await readdir(session.profile)).includes('credentials') ||
          !(await readdir(join(session.profile, 'credentials'))).includes('credentials.json'),
      )
      await size(1440, 900)
      await capture('studio-gh-online')
      await checkResearch()
      console.log(
        'Live GitHub CLI PASS',
        refreshed.cliLogin,
        refreshed.revision.slice(0, 7),
        expected.size,
        'repositories',
        Object.keys(refreshed.documents).length,
        'documents',
        new Date(first.readAt),
        new Date(refreshed.readAt),
      )
      await click('数据来源')
      await hub.locator('.hub-sources').waitFor()
      assert.equal(await hub.locator('.hub-source-row').count(), expected.size)
      if (process.argv[3])
        await session.page.screenshot({ path: join(process.argv[3], 'studio-gh-sources.png') })
      await hub.locator('.hub-view:visible header button').first().click()
    }
    if (process.argv[4]) {
      await click('数据来源')
      await session.pickDirectory(resolve(process.argv[4]))
      await click('选择汇总目录')
      await hub
        .getByText(/本地只读/)
        .first()
        .waitFor()
      await projects()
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
