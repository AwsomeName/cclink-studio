// Run after electron-vite build. Two isolated Studio profiles read the same simulated Hub.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ??= 'out'
const repo = 'demo/portfolio'
const sha = (text) => createHash('sha1').update(text).digest('hex')
const change = 'CHG-20260105-101'
const report = 'reports/sync/2026-01-05-check.md'
const common = { schema: 1, updated: '2026-01-05', questions: [], tests: [], summary: '合成样例' }

function snapshot(updated) {
  const projects = [
    { id: 'desk', state: 'active', repo: 'demo/desk', scope: '桌面端' },
    { id: 'sync', state: 'active', repo: 'demo/sync', scope: '同步服务' },
    { id: 'old', state: 'existing', repo: 'demo/old', scope: '旧版', archived: updated },
  ]
  if (updated) projects.push({ id: 'new', state: 'unlinked', repo: null, scope: '便携端' })
  const product = (id, name, members) => ({
    ...common,
    id,
    name,
    owner: members[0],
    projects: members,
    needs: [],
    features: [],
  })
  const documents = {
    'projects/registry.json': { projects },
    ['changes/' + change + '.json']: {
      id: change,
      owner: 'sync',
      projects: ['sync', 'desk'],
      status: 'verifying',
      goal: '离线同步',
      acceptance: '检查离线写入',
      evidence: { sync: report },
      contracts: [],
      order: '启动同步服务',
      rollback: '关闭入口',
      result: '',
    },
    'products/desk/status.json': product('desk', '笔记', updated ? ['desk'] : ['desk', 'sync']),
    'products/field/status.json': product('field', '外勤', updated ? ['new', 'sync'] : ['desk']),
    'projects/sync/status.json': {
      ...common,
      id: 'sync',
      name: '同步服务',
      kind: 'service',
      commit: null,
      dependencies: [],
      decisions: [],
      links: [report],
      questions: ['需要补交的材料'],
      tests: [
        {
          id: 'check',
          item: 'save',
          date: common.updated,
          scope: '模拟环境',
          result: 'pass',
          summary: '已保存',
          evidence: [report],
        },
      ],
      work: [
        {
          id: 'save',
          kind: 'task',
          title: '本地保存',
          status: 'verified',
          priority: 'P1',
          next: null,
          evidence: [report],
        },
        {
          id: 'sync',
          kind: 'task',
          title: '跨端同步',
          status: 'done',
          priority: 'P0',
          next: '两端复核',
          change,
          evidence: [report],
        },
      ],
      releases: [
        {
          version: '1.0',
          date: common.updated,
          scope: '测试组',
          summary: '合成记录',
          status: updated ? 'withdrawn' : 'published',
          evidence: [report],
        },
      ],
    },
    [report]: updated ? '测试组已撤回' : '测试组已发布',
  }
  const blobs = {}
  const tree = Object.entries(documents).map(([path, doc]) => {
    const text = typeof doc === 'string' ? doc : JSON.stringify(doc)
    const oid = sha(text)
    blobs[oid] = { oid, text, isTruncated: false }
    return { type: 'blob', mode: '100644', path, sha: oid, size: Buffer.byteLength(text) }
  })
  return { tree, blobs, revision: sha(JSON.stringify(tree)) }
}

async function connect(session, first, index) {
  const directory = join(session.profile, 'credentials')
  await mkdir(directory)
  await writeFile(
    join(directory, 'credentials.json'),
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
  const page = await session.launch({
    HOME: session.home,
    GH_CONFIG_DIR: join(session.home, 'empty-gh'),
  })
  await session.app.evaluate(
    (_, { first, repo }) => {
      globalThis.fixture = first
      globalThis.requests = []
      const original = globalThis.fetch
      globalThis.fetch = async (input, init) => {
        const url = String(input)
        if (!url.startsWith('https://api.github.com/')) return original(input, init)
        const query = JSON.parse(init.body ?? '{}').query
        globalThis.requests.push(query || url)
        if (!globalThis.fixture) return new Response('', { status: 503 })
        const { tree, blobs, revision } = globalThis.fixture
        if (!query)
          return url ===
            'https://api.github.com/repos/' + repo + '/git/trees/' + revision + '?recursive=1'
            ? Response.json({ tree, truncated: false })
            : new Response('', { status: 404 })
        const fields = [...query.matchAll(/(f\d+):object\(oid:"([a-f0-9]+)"\)/g)]
        if (fields.length)
          return Response.json({
            data: {
              repository: Object.fromEntries(fields.map(([, key, oid]) => [key, blobs[oid]])),
            },
          })
        const node = {
          oid: revision,
          committedDate: '2026-01-05T00:00:00Z',
          messageHeadline: '合成快照',
        }
        return Response.json({
          data: {
            repository: {
              defaultBranchRef: {
                name: 'main',
                target: { oid: revision, history: { nodes: [node] } },
              },
            },
          },
        })
      }
    },
    { first, repo },
  )
  await page.evaluate(
    ({ repo, index }) => {
      localStorage.setItem(
        'studio.project-board.archive.' + repo,
        JSON.stringify({ old: !index, sync: !!index }),
      )
    },
    { repo, index },
  )
  const dismiss = page.getByRole('button', { name: '关闭首次使用' })
  if (await dismiss.isVisible()) await dismiss.click()
  await page
    .locator('.project-strip-spaces')
    .getByRole('button', { name: '项目管理', exact: true })
    .click()
  const hub = page.locator('.project-hub')
  await hub.getByLabel('GitHub 汇总仓库').fill(repo)
  await hub.getByRole('button', { name: '连接 GitHub' }).click()
  await page.locator('.hub-nav [data-route=engineering]').click()
}

async function inspect(session, revision, updated) {
  const hub = session.page.locator('.project-hub')
  const click = (name) => hub.getByRole('button', { name, exact: true }).click()
  await hub.locator('footer [title="' + revision + '"]').waitFor()
  const cards = hub.locator('.hub-card-title strong')
  await cards.first().waitFor()
  const active = await cards.allTextContents()
  await click('统计口径')
  const counts = await hub.locator('.hub-company-counts span').allTextContents()
  await click('统计口径')
  assert.deepEqual(
    counts.map((v) => parseInt(v, 10)),
    [2, updated ? 4 : 3, 1, Number(updated), 1],
  )
  assert.deepEqual(active, ['desk', '同步服务', updated ? 'new' : 'old'])
  const categories = hub.getByRole('group', { name: '项目类别' })
  await categories.getByRole('button', { name: /产品\s*2/ }).click()
  assert.deepEqual(await cards.allTextContents(), updated ? active : ['desk', '同步服务'])
  await hub.getByRole('group', { name: '选择产品' }).getByText('外勤', { exact: true }).click()
  assert.deepEqual(await cards.allTextContents(), updated ? ['同步服务', 'new'] : ['desk'])
  await click('有待办 ' + Number(updated))
  await categories.getByRole('button', { name: /云服务\s*1/ }).click()
  assert.deepEqual(await cards.allTextContents(), ['同步服务'])
  await hub.getByRole('searchbox').fill(updated ? '外勤' : '笔记')
  assert.deepEqual(await cards.allTextContents(), ['同步服务'])
  await hub.getByRole('searchbox').fill('不匹配的项目')
  await hub.locator('.hub-board-empty .hub-clear').click()
  assert.deepEqual(await cards.allTextContents(), active)
  await click('其他项目')
  assert.deepEqual(await cards.allTextContents(), updated ? [] : ['old'])
  await click('全部类别')
  const archived = hub.getByRole('button', { name: /已归档/ })
  assert.equal(await archived.innerText(), '已归档 ' + Number(updated))
  if (updated) {
    await archived.click()
    assert.deepEqual(await cards.allTextContents(), ['old'])
    await click('全部 3')
  }
  await hub
    .locator('.hub-card')
    .filter({ hasText: '同步服务' })
    .getByRole('button', { name: '查看详情', exact: true })
    .click()
  assert.ok(
    await session.page.evaluate(
      async () => (await window.cclinkStudio.workspaceState.getFixedSpaces()).company === null,
    ),
  )
  const sidebar = session.page.locator('.hub-sidebar')
  const sideClick = (name) => sidebar.getByRole('button', { name, exact: true }).click()
  await sideClick('全部折叠')
  assert.equal(await sidebar.locator('.hub-tree button[aria-expanded=true]').count(), 0)
  await sideClick('研发管理')
  await click('浏览文件')
  const tree = sidebar.getByRole('tree')
  assert.equal(await sidebar.getByLabel('当前研发项目').inputValue(), 'sync')
  await tree.getByTitle(report).click()
  await hub
    .locator('.hub-preview')
    .getByText(updated ? '测试组已撤回' : '测试组已发布')
    .waitFor()
  await click('引用到 AI')
  const context = session.page.locator('.hub-context')
  const citation = context.getByRole('button', { name: '移除引用 ' + report })
  await citation.waitFor()
  await click('在仓库中定位')
  await tree.locator('[aria-selected=true]').getByText(report.split('/').at(-1)).waitFor()
  const requestsBeforeRefresh = await session.app.evaluate(() => globalThis.requests.length)
  await sideClick('刷新文件树')
  await hub.locator('button[aria-label="刷新"]:enabled').waitFor()
  assert.equal(await session.app.evaluate(() => globalThis.requests.length), requestsBeforeRefresh)
  await tree.locator('[aria-selected=true]').getByText(report.split('/').at(-1)).waitFor()
  await citation.waitFor()
  await sideClick('搜索')
  if (!updated) {
    await sideClick('status.json')
    await sideClick('当前项目')
    await sidebar
      .locator('.search-panel-results button')
      .filter({ hasText: 'projects/sync/status.json' })
      .first()
      .waitFor()
    await sideClick('全部仓库')
  }
  await sidebar.getByPlaceholder('搜索文件名和正文').fill(updated ? '测试组已撤回' : '测试组已发布')
  await sidebar.locator('.search-panel-results button').filter({ hasText: report }).click()
  await hub.locator('.hub-preview mark').waitFor()
  await sideClick('项目')
  await click('项目看板')
  assert.ok(
    JSON.parse(await context.locator('pre').innerText()).记录.some((x) => x.文件 === report),
  )
  await citation.click()
  await context.getByRole('button', { name: '收起', exact: true }).click()
  const product = updated ? '外勤' : '笔记'
  const owners = await hub.locator('button[aria-label^="所属产品"]').allTextContents()
  assert.equal(owners.length, 1)
  assert.ok(owners[0].includes(product))
  const sections = hub.locator('.hub-detail-tabs button')
  assert.equal(await sections.count(), 8)
  const view = hub.locator('.hub-view')
  const details = []
  for (const tab of await sections.all()) {
    await tab.click()
    assert.equal(await tab.getAttribute('aria-pressed'), 'true')
    assert.ok(await view.evaluate((node) => node.scrollWidth === node.clientWidth))
    details.push(await view.innerText())
  }
  await click('项目概览')
  await hub.getByText('测试组 · ' + (updated ? '已撤回' : '已上线') + ' · 1.0').waitFor()
  await hub.locator('.hub-record .hub-doc-link').filter({ hasText: report }).first().click()
  await hub
    .locator('.hub-preview')
    .getByText(updated ? '测试组已撤回' : '测试组已发布')
    .waitFor()
  await click('项目看板')
  await hub.locator('.hub-doc-link').filter({ hasText: change }).click()
  await hub.locator('.hub-change[open] .hub-doc-link').filter({ hasText: report }).click()
  await hub
    .locator('.hub-preview')
    .getByText(updated ? '测试组已撤回' : '测试组已发布')
    .waitFor()
  const scope = session.page.getByLabel('AI 资料范围').locator('option:checked')
  assert.ok((await scope.innerText()).includes('同步服务'))
  await click('项目看板')
  await click('项目看板')
  await click('所属产品 · ' + product)
  assert.deepEqual(await cards.allTextContents(), [updated ? 'new' : 'desk', '同步服务'])
  await session.page.locator('.hub-sidebar').getByText('工程总览', { exact: true }).click()
  await sidebar.getByText('研发计划', { exact: true }).click()
  assert.deepEqual(await hub.locator('.hub-record b').allTextContents(), ['P0 · 跨端同步'])
  assert.equal(await hub.locator('.hub-change').count(), 0)
  assert.doesNotMatch(await view.innerText(), /本地保存|需要补交的材料/)
  await sidebar.getByText('工程总览', { exact: true }).click()
  const cache = JSON.parse(
    await readFile(join(session.profile, 'project-board-cache.json'), 'utf8'),
  )
  assert.equal(cache.revision, revision)
  assert.deepEqual(cache.issues, [])
  const requests = await session.app.evaluate(() => globalThis.requests)
  for (const request of requests) {
    if (request.startsWith('https:'))
      assert.ok(request.startsWith('https://api.github.com/repos/' + repo + '/git/trees/'))
    else
      assert.deepEqual(request.match(/repository\(owner:[^)]+\)/g), [
        'repository(owner:"demo",name:"portfolio")',
      ])
  }
  return { active, owners, details }
}

const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-hub-refresh-')))
console.log('Isolated profiles:', root)
const clients = []
try {
  const first = snapshot(false),
    second = snapshot(true)
  for (const name of ['a', 'b']) {
    const client = await makeHome(root, name, { browserAutomationMode: 'legacy-cdp' })
    clients.push(client)
    await connect(client, first, clients.length - 1)
  }
  for (const current of [first, second]) {
    const results = []
    for (const client of clients) {
      if (current === second) {
        await client.app.evaluate((_, next) => {
          globalThis.fixture = next
        }, second)
      }
      const hub = client.page.locator('.project-hub')
      const sidebar = client.page.locator('.hub-sidebar')
      const button = (name) => sidebar.getByRole('button', { name, exact: true })
      const ready = hub.locator('button[aria-label="刷新"]:enabled')
      await ready.waitFor()
      if (current === first && client === clients[0]) {
        const narrow = await client.page.addStyleTag({
          content:
            '#workspace-sidebar { width:160px!important; min-width:160px!important; transition:none!important }',
        })
        const labels = await sidebar
          .locator('.activity-grid button')
          .evaluateAll((buttons) =>
            buttons
              .filter((b) => b.scrollWidth <= b.clientWidth && b.offsetHeight > 0)
              .map((b) => b.querySelector('.activity-bar-label').innerText),
          )
        assert.deepEqual(labels, ['首页', '项目', '文件', '搜索', '同步', '数据来源', '全部'])
        await narrow.evaluate((style) => style.remove())
      }
      const before = await client.app.evaluate(() => globalThis.requests.length)
      const time = await hub.locator('footer time').innerText()
      await button('刷新项目').click()
      await ready.waitFor()
      await button('文件').click()
      await button('刷新文件树').click()
      await ready.waitFor()
      await ready.click()
      await ready.waitFor()
      assert.equal(await client.app.evaluate(() => globalThis.requests.length), before)
      assert.equal(await hub.locator('footer time').innerText(), time)
      assert.equal(await hub.locator('.hub-revision').getAttribute('title'), first.revision)
      await button('同步').click()
      await ready.waitFor()
      assert.ok((await client.app.evaluate(() => globalThis.requests.length)) > before)
      assert.equal(await button('文件').getAttribute('aria-pressed'), 'true')
      await button('项目').click()
      results.push(await inspect(client, current.revision, current === second))
    }
    assert.deepEqual(results[0], results[1])
  }
  for (const client of clients) {
    await client.app.evaluate(() => {
      globalThis.fixture = null
    })
    const hub = client.page.locator('.project-hub')
    await client.page.locator('.hub-tools button[aria-label="同步"]').click()
    await hub.getByText(/查看离线原因/).waitFor()
    const calls = await client.app.evaluate(() => globalThis.requests.length)
    await hub.getByRole('button', { name: '刷新', exact: true }).click()
    await hub.locator('button[aria-label="刷新"]:enabled').waitFor()
    assert.equal(await client.app.evaluate(() => globalThis.requests.length), calls)
    await hub.getByText(/查看离线原因/).waitFor()
    await hub.locator('footer [title="' + second.revision + '"]').waitFor()
    assert.deepEqual(await hub.locator('.hub-card-title strong').allTextContents(), [
      'desk',
      '同步服务',
      'new',
    ])
  }
  console.log('PASS Two Studio profiles, two Hub revisions, all detail tabs and evidence')
} finally {
  await Promise.allSettled(clients.map((client) => client.close()))
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
