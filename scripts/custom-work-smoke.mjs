// Run against an isolated electron-vite build via DIARY_BUILD.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
import { sidebarEntry, openCapabilityList, pinnedNames } from './sidebar-entry-lib.mjs'

const root = await mkdtemp(join(tmpdir(), 'studio-review-'))
console.log('Review smoke:', root)
let s, page
const problems = []
async function launch() {
  page = await s.launch()
  page.on('pageerror', (e) => problems.push(e.message))
  await page.locator('.main-window').waitFor()
}
const button = (name, parent = page) => parent.getByRole('button', { name, exact: true })
const main = () => page.locator('.rv-main')
const chat = () => page.locator('.rv-chat')
const left = () => page.locator('.rv-left').first()
const click = (name, parent) => button(name, parent).click()
const has = (parent, text) => parent.getByText(text, { exact: false }).first().waitFor()
const start = async (title) => {
  await click('新建任务', main())
  await main().getByLabel('任务名称').fill(title)
  await click('填入示例', main())
  if (title === '第一轮') {
    const rows = main().getByLabel(/每行填写厂家/)
    const original = await rows.inputValue()
    await main().getByLabel('本次要求').fill('预算 10 天')
    await click('创建并开始任务')
    await has(main(), '单位不匹配')
    await click('定制能力', main())
    await click('新建任务', main())
    assert.equal(await rows.inputValue(), original)
    assert.equal(await main().getByLabel('任务名称').inputValue(), title)
    assert.equal(await main().getByLabel('本次要求').inputValue(), '预算 10 天')
    await main().getByLabel('本次要求').fill('交期最多 10 天')
  }
  await click('创建并开始任务')
  await has(main(), title)
  await has(left(), title)
}
try {
  s = await makeHome(root, 'local', { browserAutomationMode: 'legacy-cdp' })
  const project = join(s.home, 'sample')
  await mkdir(join(project, '.cclink-studio'), { recursive: true })
  await writeFile(
    join(project, '.cclink-studio', 'workspace-settings.json'),
    JSON.stringify({ version: 1, name: 'sample', type: 'electronics' }),
  )
  const settings = join(s.profile, 'settings.json')
  await writeFile(
    settings,
    JSON.stringify({
      ...JSON.parse(await readFile(settings, 'utf8')),
      lastWorkspacePath: project,
      recentWorkspacePaths: [project],
    }),
  )
  await writeFile(
    join(s.profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        smoke: {
          workspaceKey: project,
          workspacePath: project,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
  await launch()
  await (await sidebarEntry(page, '新建能力')).click()
  await click('高级定制')
  await has(main(), '通用基础版')
  await click('创建供应商比选', chat())
  await has(main(), '报价与交期')
  await has(chat(), '已启用「供应商比选」')
  await click('交期优先，最多 10 天', chat())
  await click('交付前入围理由必填', chat())
  await click('撤销', main())
  await click('低价优先，预算 90 元', chat())
  await has(main(), 'V4')
  await click('撤销', main())
  await has(main(), 'V2')
  await click('版本记录', main())
  await click('恢复 V3 · 供应商比选', main())
  await start('第一轮')
  await click('列出所有符合条件的厂家', chat())
  await has(left(), '入围 0')
  await click('推荐一家', chat())
  await has(chat(), '川屿精工')
  await click('加入入围名单', chat())
  await has(left(), '入围 1')
  await has(main(), '进度已保存')
  assert.equal(await main().locator('.picked').count(), 1)
  await click('取消选择', main())
  await has(left(), '入围 0')
  await click('加入入围名单', chat())
  await click('确认成果', main())
  const report = await main().locator('pre').innerText()
  assert.match(report, /入围.*川屿精工/)
  await click('确认保存', main())
  await has(main(), '已确认成果')
  await click('定制能力', chat())
  await click('低价优先，预算 90 元', chat())
  await start('第二轮')
  await click('推荐一家', chat())
  await has(chat(), '北辰零件')
  await click('加入入围名单', chat())
  await has(main(), '进度已保存')
  await left().getByText('第一轮', { exact: true }).click()
  await has(main(), '已确认成果')
  assert.equal(await main().locator('pre').innerText(), report)
  console.log('PASS: creation, undo/restore, choice, report, second version')
  const tile = (name) =>
    name === '全部'
      ? page.locator('.activity-all')
      : page.getByRole('option', { name, exact: true })
  const sequence = () => pinnedNames(page)
  await page.getByRole('separator', { name: '侧栏宽度', exact: true }).dblclick()
  await page.waitForFunction(() => document.querySelector('#workspace-sidebar').clientWidth === 400)
  const initial = await sequence()
  assert(initial.includes('供应商比选'))
  await tile('全部').click()
  const handle = (name) => page.getByRole('button', { name: '调整' + name + '顺序', exact: true })
  await handle('写作').dragTo(handle('文件'))
  await page.keyboard.press('Escape')
  assert.deepEqual((await sequence()).slice(0, 3), ['默认能力', 'App 开发', '写作'])
  await openCapabilityList(page)
  await tile('供应商比选').click({ button: 'right' })
  await page.getByRole('menuitem', { name: /移出常用/ }).click()
  assert.equal((await sequence()).length, initial.length - 1)
  await tile('全部').click()
  await click('移出常用：浏览器')
  await page.keyboard.press('Escape')
  await s.close()
  await launch()
  await tile('全部').waitFor()
  await page.waitForFunction(() => document.querySelector('#workspace-sidebar').clientWidth === 400)
  const restored = await sequence()
  assert.equal(restored.length, initial.length - 2)
  assert(!restored.includes('供应商比选'))
  assert(!restored.includes('浏览器'))
  assert.deepEqual((await sequence()).slice(1, 3), ['App 开发', '写作'])
  await page.locator('.activity-all').click()
  await click('固定到常用：供应商比选')
  await button('移出常用：供应商比选').waitFor()
  await click('供应商比选', page.locator('.activity-popup'))
  await has(main(), '已确认成果')
  assert.equal(await main().locator('pre').innerText(), report)
  await left().getByText('第二轮', { exact: true }).click()
  await has(main(), '第二轮')
  await has(main().locator('.picked'), '北辰零件')
  await left().getByRole('button', { name: '＋ 新建能力' }).click()
  const ask = async (request, live = false) => {
    const scope = chat()
    const box = scope.locator('textarea')
    await box.fill(request)
    if (live) {
      await click('发送给 AI', scope)
      await page
        .locator('.rv-chat [role=alert],.rv-chat [role=log] .rv-question')
        .filter({ hasText: /./ })
        .last()
        .waitFor({ timeout: 110000 })
      const failure = scope.locator('[role=alert]')
      if (await failure.count()) throw Error(await failure.innerText())
    } else await box.press('Enter')
  }
  await ask('创建「周会复盘」，按类别分组，导出行动清单')
  await has(main(), '行动清单')
  await ask('新增字段「负责人」，必填')
  await has(main(), '负责人（必填）')
  await start('周会一')
  await click('选中全部记录', chat())
  assert.ok(await button('确认成果', main()).isDisabled())
  for (const field of await main().getByLabel('负责人 · 必填').all()) await field.fill('负责人 A')
  await click('确认成果', main())
  assert.match(await main().locator('pre').innerText(), /负责人 A/)
  await click('返回修改', main())
  console.log('PASS: generic review, required fields and preview')
  if (process.env.CCLINK_REVIEW_LIVE === '1') {
    await left().getByRole('button', { name: '＋ 新建能力' }).click()
    await ask(
      '请创建名为「周报审核」的逐条评审能力，按类别分组，首个字段是「建议」，交付名称为「周报清单」。',
      true,
    )
    await has(main(), '周报清单')
    await start('周报一')
    await ask('请给第 1 条提供一条可采纳的处理建议。', true)
    await click('采纳建议', chat())
    await has(main(), '进度已保存')
    assert.equal(await main().locator('.picked').count(), 1)
    console.log('PASS: actual AI customization and scoped work suggestion')
  }
  await (await sidebarEntry(page, '新建能力')).click()
  const dialog = page.getByRole('dialog', { name: '新建能力' })
  await dialog.getByLabel('能力名称').fill('写作')
  assert(await button('保存能力', dialog).isDisabled())
  await dialog.getByLabel('能力名称').fill('镜架选厂')
  await dialog.getByLabel(/交期上限/).fill('10')
  await click('交期优先', dialog)
  if (process.env.CAP_SMOKE_DIR)
    await dialog.screenshot({ path: join(process.env.CAP_SMOKE_DIR, 'new-capability.png') })
  await click('保存能力', dialog)
  assert((await sequence()).includes('镜架选厂'))
  await main().getByLabel('工作名称').waitFor()
  await tile('全部').click()
  await click('上移镜架选厂')
  await click('移出常用：镜架选厂')
  await page.getByLabel('查找能力').fill('镜架')
  await page.keyboard.press('Enter')
  await page.locator('.cap-popup').waitFor({ state: 'hidden' })
  assert(!(await sequence()).includes('镜架选厂'))
  await (await sidebarEntry(page, '新建能力')).click()
  await dialog.getByRole('button', { name: /逐条评审/ }).click()
  await dialog.getByLabel('能力名称').fill('样机复盘')
  await dialog.getByLabel(/创建后加入/).uncheck()
  await click('保存能力', dialog)
  await main().getByLabel('工作名称').waitFor()
  assert(!(await sequence()).includes('样机复盘'))
  await tile('全部').click()
  await page.getByRole('button', { name: '固定到常用：样机复盘' }).waitFor()
  await page.keyboard.press('Escape')
  console.log('PASS: drag order, create from both templates, pin preferences, temporary open')

  // Replace only this disposable project's layout with an actual pre-directory snapshot.
  const result = await page.evaluate(async (path) => {
    const api = window.cclinkStudio.workspaceState
    const owner = 'local:' + (await window.cclinkStudio.identity.getLocalIdentity()).localId
    const prior = (await api.get(path, owner)).sections.layout
    const old = {
      ...prior,
      activePanel: 'article-publishing',
      hiddenWorkModes: ['video-creation', 'writing'],
    }
    delete old.capabilities
    return api.setSection(path, 'layout', old, owner)
  }, project)
  assert(result.success)
  await s.close()
  await launch()
  await tile('结构设计').waitFor()
  await page.locator('.promotion-sidebar .submission-sidebar').waitFor()
  for (const name of ['宣发', '文章发布', '投稿管理']) assert.equal(await tile(name).count(), 0)
  assert.equal(await tile('视频创作').count(), 0)
  assert.equal(await tile('写作').count(), 0)
  await tile('应用').waitFor()
  await tile('镜架选厂').waitFor()
  await tile('全部').click()
  await click('恢复默认')
  await page.keyboard.press('Escape')
  await openCapabilityList(page)
  await tile('写作').waitFor()
  await tile('硬件生产').waitFor()
  assert.equal(await tile('应用').count(), 0)
  const defaults = await sequence()
  for (const name of ['供应商比选', '镜架选厂', '样机复盘']) assert(!defaults.includes(name))
  await s.close()
  await launch()
  await openCapabilityList(page)
  await tile('硬件生产').waitFor()
  assert(!(await sequence()).includes('样机复盘'))
  await tile('全部').click()
  for (const name of ['供应商比选', '镜架选厂', '样机复盘']) {
    await button('固定到常用：' + name, page.locator('.activity-popup')).waitFor()
  }
  await click('供应商比选', page.locator('.activity-popup'))
  await left().getByText('第一轮', { exact: true }).click()
  await has(main(), '已确认成果')
  assert.equal(await main().locator('pre').innerText(), report)
  console.log('PASS: legacy layout migration and reset preserve reports')
  assert.deepEqual(problems, [])
  console.log('PASS: relaunch, old version and selection')
} catch (error) {
  if (page && !page.isClosed())
    console.log((await page.locator('body').innerText()).slice(0, 1900), problems)
  throw error
} finally {
  await s?.close()
  await rm(root, { force: true, recursive: true })
}
