import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
process.env.DIARY_BUILD ??= 'out'
const root = await mkdtemp(join(tmpdir(), 'studio-panorama-'))
console.log('Isolated sample', root)
let session
try {
  session = await makeHome(root, 'sample', {
    browserAutomationMode: 'legacy-cdp',
    background: true,
  })
  const source = join(root, 'hub')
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
  const registry = join(source, 'projects', 'registry.json')
  await mkdir(join(source, 'projects'), { recursive: true })
  const fixture = JSON.stringify({
    projects: [
      { id: 'device', repo: 'demo/device', scope: '样机试装与待机测量', state: 'active' },
      { id: 'store', repo: null, scope: '商店资料与渠道', state: 'unlinked' },
      { id: 'cloud', repo: 'demo/device', scope: '统一登录与联调', state: 'active' },
    ],
  })
  await writeFile(registry, fixture)
  async function launch(first, later = false) {
    const page = await session.launch({
      HOME: session.home,
      GH_CONFIG_DIR: join(session.home, 'empty-gh'),
    })
    await session.app.evaluate(({ dialog }, later) => {
      globalThis.panoramaCalls = []
      dialog.showMessageBox = async (_parent, options) => ({
        response: options.detail?.includes('demo/device') ? 1 : 0,
      })
      const original = globalThis.fetch
      globalThis.fetch = async (url, options) => {
        if (!String(url).startsWith('https://api.github.com/')) return original(url, options)
        const { query } = JSON.parse(options.body)
        globalThis.panoramaCalls.push(query)
        const commit = (h) => ({
          sha: h.repeat(40),
          title: '实测记录 ' + h,
          date: '2026-12-21T07:00:00Z',
        })
        const nodes = later
          ? [commit('c'), commit('b'), commit('a')]
          : globalThis.panoramaCalls.length === 1
            ? [commit('a')]
            : [commit('b'), commit('a')]
        return Response.json({
          data: {
            repository: { defaultBranchRef: { name: 'main', target: { history: { nodes } } } },
          },
        })
      }
    }, later)
    const dismiss = page.getByRole('button', { name: '关闭首次使用' })
    if (await dismiss.isVisible()) await dismiss.click()
    await page.locator('.project-strip-spaces button').nth(2).click()
    if (first) {
      await session.pickDirectory(source)
      await page.locator('.project-hub').getByText('选择汇总目录').click()
    }
    await page.locator('.pj-table').waitFor()
    return page
  }
  let page = await launch(true)
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const plan = '周五先试戴，再核对实测记录。'
  async function edit(loc, text) {
    await loc.click()
    await page.locator('.pj textarea').first().fill(text)
    await page.keyboard.press('Enter')
    await page.locator('.pj textarea').first().waitFor({ state: 'hidden' })
  }
  await edit(page.locator('.pj section>.pj-cell').first(), '先验证第一批样机。')
  await edit(page.locator('.pj-row:not(.pj-heading) > div:last-child .pj-cell').first(), plan)
  await click('＋ 新增事项')
  await page.locator('.pj-sheet input').first().fill('采购包装')
  await page.locator('.pj-sheet select').last().selectOption('等我')
  await page.getByLabel('下一步计划').fill('核对纸样')
  await click('保存')
  await page.locator('.pj-sheet').waitFor({ state: 'hidden' })
  await click('今日工作')
  await page.getByText('核对纸样').first().waitFor()
  await page.getByText(plan).first().click()
  await page.locator('.pj-table').waitFor()
  await page.locator('.pj-bar button').filter({ hasText: '查看变化' }).click()
  assert.equal(await page.locator('.pj-log article').count(), 3)
  await click('更新依据')
  assert.equal(await page.locator('.pj-evidence aside button').count(), 2)
  const calls = () => session.app.evaluate(() => globalThis.panoramaCalls)
  assert.deepEqual(await calls(), [])
  await page.locator('.pj-access summary').click()
  await page.locator('.pj-access input').first().check()
  await click('保存读取范围')
  await page.locator('.pj-commit').filter({ hasText: '实测记录 a' }).waitFor()
  assert.equal((await calls()).length, 1)
  assert.match((await calls())[0], /owner:"demo",name:"device"/)
  await click('重新读取提交')
  await page.locator('.pj-commit').filter({ hasText: '实测记录 b' }).waitFor()
  assert.equal(await page.locator('.pj-commit').count(), 1)
  await click('刷新')
  await page.locator('.hub-toolbar button[aria-label=刷新]:enabled').waitFor()
  assert.equal((await calls()).length, 2)
  await page.locator('.pj-evidence aside button').last().click()
  await page.locator('.pj-evidence article button').last().click()
  await page.locator('.pj-table').waitFor()
  await page.locator('.hub-nav .diary-calendar-day:not(.has)').first().click()
  await page.getByText(/这一天没有记录/).waitFor()
  await click('回到今天')
  await page.getByText(plan).first().waitFor()
  await click('工程总览')
  await page.locator('.hub-card').first().waitFor()
  await click('研发全景')
  await page.getByText(plan).first().waitFor()
  const progress = () => page.locator('.pj-row:not(.pj-heading) > div:nth-child(2) .pj-cell')
  await progress().filter({ hasText: '实测记录 b' }).nth(1).waitFor()
  if (process.env.PANORAMA_SHOT)
    await page.screenshot({ path: process.env.PANORAMA_SHOT, scale: 'css' })
  await session.close()
  page = await launch(false)
  await page.getByText(plan).first().waitFor()
  await page.getByText('采购包装').first().waitFor()
  await progress().filter({ hasText: '实测记录 b' }).nth(1).waitFor()
  assert.deepEqual(await calls(), [])
  await page.locator('.pj-bar button').filter({ hasText: '查看变化' }).click()
  await click('撤销此项修改')
  await click('确认撤销')
  await page.locator('.pj-log article').nth(3).waitFor()
  await click('返回正文')
  assert.equal(await page.getByText('采购包装').count(), 0)
  const correction = '我已试装，明天核对重量。'
  await edit(progress().first(), correction)
  assert.equal(await progress().first().innerText(), correction)
  await click('更新依据')
  await page.locator('.pj-commit').filter({ hasText: '实测记录 b' }).waitFor()
  await click('返回正文')
  // Backdate only this disposable profile's saved day. The next launch must
  // perform the normal daily collection without a click or a second report.
  await session.close()
  const store = join(session.profile, 'project-panorama')
  const folder = join(store, (await readdir(store))[0])
  const filename = (await readdir(folder)).find((name) => /^\d{4}-\d\d-\d\d\.json$/.test(name))
  const record = JSON.parse(await readFile(join(folder, filename), 'utf8'))
  const previous = new Date(record.date + 'T12:00:00Z')
  previous.setUTCDate(previous.getUTCDate() - 1)
  record.date = previous.toISOString().slice(0, 10)
  const oldFile = join(folder, record.date + '.json')
  const oldText = JSON.stringify(record)
  await writeFile(oldFile, oldText, { flag: 'wx' })
  await rm(join(folder, filename))
  page = await launch(false, true)
  await progress().filter({ hasText: '实测记录 c' }).nth(1).waitFor()
  assert.ok((await progress().first().innerText()).includes(correction))
  assert.equal((await calls()).length, 1)
  await page.getByText(plan).first().waitFor()
  await page.getByText('先验证第一批样机。').first().waitFor()
  await edit(page.locator('.pj-row:not(.pj-heading) > div:last-child .pj-cell').first(), '新计划')
  await page.locator('.pj-bar button').first().click()
  await page.getByText('历史只读').waitFor()
  assert.equal(await progress().first().innerText(), correction)
  await page.getByText(plan).first().waitFor()
  assert.equal(await page.getByText(/实测记录 c/).count(), 0)
  assert.equal(await page.locator('.pj-cell[role=button]').count(), 0)
  await click('回到今天')
  await page.getByText('新计划').waitFor()
  assert.equal(await readFile(oldFile, 'utf8'), oldText)
  console.log('PASS: automatic next day, one shared read, previous day immutable')
  assert.equal(await readFile(registry, 'utf8'), fixture)
  console.log(
    'PASS: edit, add, today, evidence, calendar, engineering, restart, undo, read-only registry',
  )
} catch (e) {
  if (session?.page && !session.page.isClosed()) {
    console.log((await session.page.locator('body').innerText()).slice(0, 1350))
    if (process.env.PANORAMA_SHOT)
      await session.page.screenshot({ path: process.env.PANORAMA_SHOT })
  }
  throw e
} finally {
  try {
    await session?.close()
  } finally {
    await rm(root, { force: true, recursive: true })
  }
}
