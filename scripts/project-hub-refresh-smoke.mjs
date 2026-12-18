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
      work: [],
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
        const { tree, blobs, revision } = globalThis.fixture
        const query = JSON.parse(init.body ?? '{}').query
        globalThis.requests.push(query || url)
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
  await page.locator('.project-strip-spaces button').nth(2).click()
  const hub = page.locator('.project-hub')
  await hub.getByLabel('GitHub 汇总仓库').fill(repo)
  await hub.getByRole('button', { name: '连接 GitHub' }).click()
}

async function inspect(session, revision, updated) {
  const hub = session.page.locator('.project-hub')
  const click = (name) => hub.getByRole('button', { name, exact: true }).click()
  await hub.locator('footer [title="' + revision + '"]').waitFor()
  const cards = hub.locator('.hub-card-title strong')
  await cards.first().waitFor()
  const active = await cards.allTextContents()
  const counts = await hub.locator('.hub-company-counts span').allTextContents()
  assert.deepEqual(
    counts.map((v) => parseInt(v, 10)),
    [2, updated ? 4 : 3, 1, Number(updated), 1],
  )
  assert.deepEqual(active, ['desk', '同步服务', updated ? 'new' : 'old'])
  const archived = hub.getByRole('button', { name: /已归档/ })
  assert.equal(await archived.innerText(), '已归档 ' + Number(updated))
  if (updated) {
    await archived.click()
    assert.deepEqual(await cards.allTextContents(), ['old'])
    await click('全部 3')
  }
  await hub.locator('.hub-card-body').filter({ hasText: '同步服务' }).click()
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
  await click('所属产品 · ' + product)
  assert.deepEqual(await cards.allTextContents(), [updated ? 'new' : 'desk', '同步服务'])
  await session.page.locator('.hub-sidebar').getByText('研发总览', { exact: true }).click()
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
const clients = []
try {
  const first = snapshot(false),
    second = snapshot(true)
  for (const name of ['a', 'b']) {
    const client = await makeHome(root, name)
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
        await client.page.locator('.project-hub button[aria-label="刷新"]').click()
      }
      results.push(await inspect(client, current.revision, current === second))
    }
    assert.deepEqual(results[0], results[1])
  }
  console.log('PASS Two Studio profiles, two Hub revisions, all detail tabs and evidence')
} finally {
  await Promise.allSettled(clients.map((client) => client.close()))
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
