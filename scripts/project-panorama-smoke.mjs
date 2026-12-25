import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
process.env.DIARY_BUILD ??= 'out'
const root = await mkdtemp(join(tmpdir(), 'studio-panorama-'))
console.log('Isolated sample', root)
let session
const shared = process.env.JOURNAL_SINGLE !== '1'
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
      {
        id: 'cloud',
        repo: shared ? 'demo/device' : null,
        scope: '统一登录与联调',
        state: shared ? 'active' : 'unlinked',
      },
    ],
  })
  await writeFile(registry, fixture)
  async function launch({
    first = false,
    later = false,
    unavailable = false,
    aiSummary = false,
  } = {}) {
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
        if (!options?.body) {
          return Response.json({
            files: [
              { filename: 'firmware/standby.c', status: 'modified', additions: 12, deletions: 2 },
            ],
          })
        }
        const { query } = JSON.parse(options.body)
        globalThis.panoramaCalls.push(query)
        const commit = (h) => ({
          sha: h.repeat(40),
          title: '实测记录 ' + h,
          body: '记录待机功耗 ' + h,
          date: '2026-12-21T07:00:00Z',
          changedFiles: 1,
          additions: 12,
          deletions: 2,
        })
        const nodes = later
          ? [commit('c'), commit('b'), commit('a')]
          : globalThis.panoramaCalls.length === 1
            ? [commit('a')]
            : [commit('b'), commit('a')]
        if (globalThis.holdJournalRead) {
          await new Promise((resolve) => {
            globalThis.releaseJournalRead = resolve
          })
          nodes.unshift(commit('d'))
        }
        return Response.json({
          data: {
            repository: {
              latestRelease: { tagName: 'v0.2.0', publishedAt: '2026-12-20T09:00:00Z' },
              defaultBranchRef: { name: 'main', target: { history: { nodes } } },
              studioHome: { isBinary: false, isTruncated: false, text: '# Device\n\n样机待机测量。' },
              readme: { isBinary: false, isTruncated: false, text: '# Demo Device' },
              docsReadme: null,
              changelog: null,
            },
          },
        })
      }
    }, later)
    const dismiss = page.getByRole('button', { name: '关闭首次使用' })
    if (await dismiss.isVisible()) await dismiss.click()
    await page.locator('.project-strip-spaces button').nth(2).click()
    if (first && !shared) {
      await page.locator('.project-hub').getByText('选择汇总目录').waitFor()
      await page.locator('[data-capability="hub:projects"]').click()
      await page.locator('.pj-doc .tiptap[contenteditable=true]').first().waitFor()
      await page.locator('[data-capability="hub:home"]').click()
    }
    if (first) {
      await session.pickDirectory(source)
      await page.locator('.project-hub').getByText('选择汇总目录').click()
    }
    const tile = (id) => page.locator('[data-capability="hub:' + id + '"]')
    if (first) {
      await page.locator('.hub-card').first().waitFor()
      assert.equal(await tile('home').getAttribute('aria-pressed'), 'true')
      assert.equal(await page.locator('.hub-nav .diary-calendar:visible').count(), 0)
    }
    await tile('projects').click()
    if (unavailable) {
      await page.locator('.pj-message').filter({ hasText: '已绑定的汇总来源' }).waitFor()
      assert.equal(await page.locator('.pj-doc .tiptap').count(), 0)
      await writeFile(registry, fixture)
      await page.locator('.pj-message').getByText('重新读取').click()
    }
    // Opening even a legacy-only day must reach the editable file without a migration step.
    await page.locator('.pj-doc .tiptap[contenteditable=true] table').first().waitFor()
    assert.doesNotMatch(
      await page.locator('.pj-page').innerText(),
      /转换预览|沿用这份内容|从空白开始/,
    )
    assert.equal(await tile('projects').getAttribute('aria-pressed'), 'true')
    assert.equal(await tile('home').getAttribute('aria-pressed'), 'false')
    // Verify the actual center tabs, not just the active icon in the sidebar.
    const strip = page.locator('[data-workbench-tab-id]:visible')
    const homeTab = strip.filter({ hasText: /^首页$/ })
    const journalTab = strip.filter({ hasText: /^项目$/ })
    await journalTab.waitFor()
    await homeTab.waitFor()
    assert.equal(await journalTab.getAttribute('aria-selected'), 'true')
    assert.equal(await homeTab.getAttribute('data-home-tab'), 'true')
    const toolbar = page.locator('.pj-doc .editor-toolbar.compact:visible')
    assert.equal(await toolbar.count(), 1)
    const path = await page.locator('.pj-doc').getAttribute('data-document')
    assert.ok(path)
    assert.ok((await toolbar.innerText()).startsWith(basename(path)))
    for (const name of ['大纲', '更多']) {
      assert.equal(await toolbar.locator('[aria-label="' + name + '"]').count(), 1, name)
    }
    // Raw commit titles must not be labelled as AI edits.
    assert.equal((await toolbar.innerText()).includes('AI 更新'), aiSummary)
    assert.equal(
      await page.locator('.pj-doc [aria-label="切换日期"], .hub-nav [data-route=panorama]').count(),
      0,
    )
    if (first) {
      await tile('projects').click()
      assert.equal(await journalTab.count(), 1)
      await homeTab.click()
      await page.locator('.hub-card').first().waitFor()
      assert.equal(await page.locator('.hub-board-head h1').innerText(), '研发总览')
      assert.equal(await tile('home').getAttribute('aria-pressed'), 'true')
      assert.equal(await tile('projects').getAttribute('aria-pressed'), 'false')
      assert.equal(
        await page.locator('.pj-page:visible,.hub-nav .diary-calendar:visible').count(),
        0,
      )
      if (process.env.HUB_HOME_SHOT)
        await page.screenshot({ path: process.env.HUB_HOME_SHOT, scale: 'css' })
      await journalTab.click()
      await page.locator('.pj-doc .tiptap[contenteditable=true] table').first().waitFor()
      assert.equal(await tile('projects').getAttribute('aria-pressed'), 'true')
      await tile('home').click()
      await page.locator('.hub-card').first().waitFor()
      assert.equal(await homeTab.getAttribute('aria-selected'), 'true')
      await tile('projects').click()
      await page.locator('.pj-doc .tiptap[contenteditable=true] table').first().waitFor()
      assert.equal(await homeTab.count(), 1)
      assert.equal(await journalTab.count(), 1)
      await journalTab.locator('.tab-close').click()
      await page.locator('.hub-card').first().waitFor()
      assert.equal(await homeTab.getAttribute('aria-selected'), 'true')
      assert.equal(await journalTab.count(), 0)
      await tile('projects').click()
      await page.locator('.pj-doc .tiptap[contenteditable=true] table').first().waitFor()
      assert.equal(await journalTab.getAttribute('aria-selected'), 'true')
    }
    return page
  }
  let page = await launch({ first: true })
  const editor = () =>
    page
      .locator('.tiptap[contenteditable=true]')
      .filter({ has: page.locator('table') })
      .first()

  const projects = () => page.locator('[data-capability="hub:projects"]')
  const home = () => page.locator('[data-capability="hub:home"]')
  const calls = () => session.app.evaluate(() => globalThis.panoramaCalls)
  const workspace = await page.evaluate(
    async () => (await window.cclinkStudio.workspaceState.getFixedSpaces()).hub.workspacePath,
  )
  const files = async () =>
    (await readdir(workspace, { recursive: true })).filter((f) => /\d{4}-\d\d-\d\d\.md$/.test(f))
  const names = await files()
  assert.equal(names.length, shared ? 1 : 2)
  const md = await page.locator('.pj-doc').getAttribute('data-document')
  assert.ok(names.some((n) => join(workspace, n) === md))
  const initial = await readFile(md, 'utf8')
  assert.match(initial, /项目进度与计划/)
  assert.match(initial, /事项.*进展记录.*计划/)
  assert.ok(initial.includes('样机试装与待机测量'))
  assert.deepEqual(await calls(), [])
  if (shared) {
    const toolbar = page.locator('.pj-doc .editor-toolbar.compact:visible')
    for (const name of ['正文与标题', '粗体', '插入图片', '插入表格']) {
      await toolbar.locator('[aria-label="' + name + '"]').waitFor()
    }
    // Simulate narrowing the editor pane while the cursor is inside a table.
    await editor().locator('td').first().click()
    const doc = page.locator('.pj-doc')
    await doc.evaluate((el) => (el.style.width = '550px'))
    await toolbar.getByRole('button', { name: '工具', exact: true }).click()
    const tools = page.getByRole('menu')
    await tools.locator('[aria-label="插入图片"]').waitFor()
    await tools.locator('[aria-label="后面插入行"]').waitFor()
    assert.ok(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await page.keyboard.press('Escape')
    // At split-pane widths, even a one-row toolbar can clip the rightmost action.
    await doc.evaluate((el) => (el.style.width = '320px'))
    await toolbar.locator('[aria-label="粗体"]').waitFor({ state: 'detached' })
    const more = toolbar.getByRole('button', { name: '更多', exact: true })
    assert.ok(
      await more.evaluate((button) => {
        const bar = button.closest('.editor-toolbar')
        return button.getBoundingClientRect().right <= bar.getBoundingClientRect().right
      }),
    )
    await more.click()
    await page.getByRole('menuitem', { name: '查看变化' }).waitFor()
    await page.keyboard.press('Escape')
    await doc.evaluate((el) => el.style.removeProperty('width'))
    await toolbar.locator('[aria-label="插入表格"]').waitFor()
    await session.close()
    await rm(md)
    page = await launch()
    assert.equal(await readFile(md, 'utf8'), initial)
  }
  const plan = '周五试戴，再核对实测记录。'
  const enterCell = async (text) => {
    const cell = editor().locator('tbody tr').filter({ hasText: 'device' }).locator('td').last()
    await cell.click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(text)
  }
  await enterCell(plan)
  await home().click()
  await page.locator('.hub-card').first().waitFor()
  await page.locator('.hub-board-head h1').waitFor()
  await projects().click()
  await editor().getByText(plan, { exact: false }).first().waitFor()
  assert.equal(await page.locator('.hub-tree:visible').count(), 0)
  await editor()
    .locator('h1')
    .first()
    .evaluate((el) => {
      const sel = window.getSelection()
      const r = document.createRange()
      r.selectNodeContents(el)
      r.collapse(false)
      sel.removeAllRanges()
      sel.addRange(r)
      el.closest('[contenteditable]').focus()
    })
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('先做实物试装，再决定是否开模。')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  const saved = async (file, text) => {
    for (let i = 0; i < 80; i++) {
      if ((await readFile(file, 'utf8')).includes(text)) return
      await page.waitForTimeout(100)
    }
    assert.fail('Markdown not saved: ' + text)
  }
  await saved(md, plan)
  await saved(md, '先做实物试装')
  if (process.env.PANORAMA_SHOT)
    await page.screenshot({ path: process.env.PANORAMA_SHOT, scale: 'css' })
  await session.close()
  if (shared) await writeFile(registry, 'invalid')
  page = await launch({ unavailable: shared })
  assert.equal((await files()).length, names.length)
  assert.ok((await editor().innerText()).includes(plan))
  assert.ok((await editor().innerText()).includes('先做实物试装'))
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  await page.locator('.pj-doc button[aria-label="更多"]').click()
  await page.getByRole('menuitem', { name: '今日工作' }).click()
  await page.locator('.pj-queue').filter({ hasText: plan }).first().waitFor()
  if (shared) {
    await home().click()
    await page.locator('.hub-card').first().waitFor()
    await projects().click()
    await editor().waitFor({ state: 'visible', timeout: 3000 })
  } else await click('‹ 返回正文')
  await page.locator('.pj-doc button[aria-label="更多"]').click()
  await page.getByRole('menuitem', { name: '更新依据' }).click()
  if (!(await page.locator('.pj-access').evaluate((el) => el.open))) {
    await page.locator('.pj-access summary').click()
  }
  await page.locator('.pj-access input').first().check()
  await click('保存读取范围')
  await page.locator('.pj-commit').filter({ hasText: '实测记录 a' }).waitFor()
  await page.getByText('已读取仓库文档：STUDIO_HOME.md、README.md').waitFor()
  assert.equal((await calls()).length, 1)
  const amendment = '手动补充验证范围。'
  if (!shared) {
    await click('‹ 返回正文')
    await enterCell(amendment)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
    await saved(md, amendment)
    await page.locator('.pj-doc button[aria-label="更多"]').click()
    await page.getByRole('menuitem', { name: '更新依据' }).click()
  }
  await click('重新读取提交')
  await page.locator('.pj-commit').filter({ hasText: '实测记录 b' }).waitFor()
  assert.equal((await calls()).length, 2)
  if (shared) assert.ok(!(await readFile(md, 'utf8')).includes('实测记录 b'))
  else {
    await saved(md, '实测记录 b')
    assert.ok((await readFile(md, 'utf8')).includes(amendment))
  }
  assert.ok((await readFile(md, 'utf8')).includes(plan))
  await session.close()
  const store = join(session.profile, 'project-panorama')
  const folder = join(
    store,
    (await readdir(store)).find((dir) => md.includes(dir.slice(0, 16))),
  )
  const filename = (await readdir(folder)).find((n) => /^\d{4}-\d\d-\d\d\.json$/.test(n))
  const record = JSON.parse(await readFile(join(folder, filename), 'utf8'))
  if (!shared) {
    // Replay a saved AI summary and its matching source. No model or real repository is called.
    const original = await readFile(md, 'utf8')
    const summary = '补充待机测量结果'
    const source = record.sources.find((s) => s.repo === 'demo/device')
    const ai = { ...source, summary, lastUpdate: { date: record.date, text: summary, ai: true } }
    await writeFile(join(folder, filename), JSON.stringify({ ...record, sources: [ai] }))
    await writeFile(
      md,
      original.replace('样机试装与待机测量', record.date + ' · AI 摘要 · ' + summary),
    )
    page = await launch({ aiSummary: true })
    await page.locator('.pj-doc').evaluate((el) => (el.style.width = '320px'))
    await page.locator('.pj-doc [aria-label="粗体"]').waitFor({ state: 'detached' })
    assert.ok(
      await page
        .locator('.pj-doc .editor-toolbar')
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    )
    await click('AI 更新')
    await page.getByText('AI 摘要 · ' + summary, { exact: true }).waitFor()
    await session.close()
    await writeFile(md, original)
  }
  const previous = new Date(record.date + 'T12:00:00Z')
  previous.setUTCDate(previous.getUTCDate() - 1)
  const day = previous.toISOString().slice(0, 10)
  const oldMd = md
    .replace(record.date, day)
    .replace(
      '/' + record.date.slice(0, 4) + '/' + record.date.slice(5, 7) + '/',
      '/' + day.slice(0, 4) + '/' + day.slice(5, 7) + '/',
    )
  assert.notEqual(oldMd, md)
  await mkdir(join(oldMd, '..'), { recursive: true })
  const priorText =
    (await readFile(md, 'utf8')) +
    '\n\n## 基础研究\n\n暂缓，保留设备。\n\n1. 待样机试戴后再评估。\n'
  await writeFile(oldMd, priorText, { flag: 'wx' })
  await rm(md)
  record.date = day
  await writeFile(join(folder, day + '.json'), JSON.stringify(record), { flag: 'wx' })
  await rm(join(folder, filename))
  page = await launch({ later: true })
  await editor().getByText('暂缓，保留设备。').first().waitFor()
  assert.ok((await editor().innerText()).includes(plan))
  await page.waitForFunction(() => document.body.innerText.includes('待样机试戴后再评估'))
  assert.equal((await calls()).length, 1)
  if (!shared) {
    await saved(md, '实测记录 c')
    assert.equal((await readFile(md, 'utf8')).split('实测记录 b').length, 2)
    await editor().getByText('实测记录 c', { exact: false }).first().waitFor()
    await session.app.evaluate(() => {
      globalThis.holdJournalRead = true
    })
    await page.locator('.pj-doc button[aria-label="更多"]').click()
    await page.getByRole('menuitem', { name: '重新读取提交' }).click()
    for (let i = 0; i < 40 && (await calls()).length < 2; i++) await page.waitForTimeout(50)
    await home().click()
    await page.locator('.hub-card').first().waitFor()
    await session.app.evaluate(() => globalThis.releaseJournalRead())
    await projects().click()
    await click('查看更新依据')
    await page.locator('.pj-commit').filter({ hasText: '实测记录 d' }).waitFor()
    assert.ok(!(await readFile(md, 'utf8')).includes('实测记录 d'))
    await click('‹ 返回正文')
  }
  await enterCell('仅今天可见。')
  if (day.slice(0, 7) !== filename.slice(0, 7)) await click('上个月')
  await page.evaluate((day) => {
    document.querySelector('.hub-nav .diary-calendar-day[aria-label^="' + day + '"]').click()
    document.querySelector('.diary-calendar-title').click()
  }, day)
  await saved(md, '仅今天可见。')
  await editor().getByText('仅今天可见。', { exact: false }).first().waitFor()
  if (day.slice(0, 7) !== filename.slice(0, 7)) await click('上个月')
  await page.locator('.diary-calendar-day[aria-label^="' + day + '"]:visible').click()
  await editor().waitFor({ state: 'hidden' })
  const historyToolbar = page.locator('.pj-doc .editor-toolbar.compact:visible')
  await historyToolbar.getByText('历史只读', { exact: false }).waitFor()
  assert.ok((await historyToolbar.innerText()).includes(basename(oldMd)))
  assert.equal(await historyToolbar.locator('[aria-label="粗体"]').count(), 0)
  await saved(md, '仅今天可见。')
  assert.equal(await readFile(oldMd, 'utf8'), priorText)
  await page.locator('.diary-calendar-title:visible').click()
  await editor().getByText('仅今天可见。', { exact: false }).first().waitFor()
  assert.equal(await readFile(registry, 'utf8'), fixture)
  assert.equal((await files()).length, shared ? 2 : 3)
  let conflictFile = md
  if (shared) {
    // Only advance clocks in this disposable Electron instance. Make tomorrow's file
    // unreadable on the first attempt, then verify the next tick recovers automatically.
    const today = filename.slice(0, 10)
    const midnight = Date.parse(today + 'T16:00:00Z')
    const tomorrow = new Date(midnight + 86400000).toISOString().slice(0, 10)
    const nextFile = join(
      md,
      '../../..',
      tomorrow.slice(0, 4),
      tomorrow.slice(5, 7),
      tomorrow + '.md',
    )
    const lastSaved = await readFile(md, 'utf8')
    await home().click()
    await page.locator('.hub-card').first().waitFor()
    await page.clock.install({ time: new Date(midnight - 10000) })
    await projects().click()
    await editor().getByText('仅今天可见。', { exact: false }).first().waitFor()
    await mkdir(join(nextFile, '..'), { recursive: true })
    await writeFile(nextFile, Buffer.from([255]), { flag: 'wx' })
    await session.app.evaluate((_, time) => {
      const Clock = Date
      globalThis.Date = class extends Clock {
        constructor(...args) {
          super(...(args.length ? args : [time]))
        }
        static now() {
          return time
        }
      }
    }, midnight + 60000)
    await page.clock.fastForward(16000)
    await page.locator('.pj-message[role="alert"]').waitFor({ timeout: 5000 })
    await editor().waitFor({ state: 'hidden', timeout: 5000 })
    assert.equal(await readFile(md, 'utf8'), lastSaved)
    await rm(nextFile)
    await page.clock.fastForward(16000)
    await page
      .locator('.hub-nav .diary-calendar-day[aria-selected="true"][aria-label^="' + tomorrow + '"]')
      .waitFor({ timeout: 5000 })
    await editor().getByText('仅今天可见。', { exact: false }).first().waitFor()
    assert.equal(await readFile(nextFile, 'utf8'), lastSaved)
    conflictFile = nextFile
  }
  await enterCell('保留编辑中的修改')
  const external = priorText + '\n\n外部修改\n'
  await writeFile(conflictFile, external)
  const priorDate = shared ? filename.slice(0, 10) : day
  if (conflictFile.split('/').at(-1).slice(0, 7) !== priorDate.slice(0, 7)) await click('上个月')
  await page
    .locator('.hub-nav .diary-calendar-day[aria-label^="' + priorDate + '"]:visible')
    .click()
  await page.locator('.pj-doc').getByText('磁盘文件已在外部修改').first().waitFor()
  assert.match(await editor().innerText(), /保留编辑中的修改/)
  assert.equal(await readFile(conflictFile, 'utf8'), external)
  assert.equal(await readFile(oldMd, 'utf8'), priorText)
  console.log(
    'PASS: original home, separate project, Markdown file save and restart, read-only evidence, single shared read, cross-day carry and immediate date switch',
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
