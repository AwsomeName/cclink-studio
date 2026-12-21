// Run against an isolated electron-vite build via DIARY_BUILD.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
import { sidebarEntry, sidebarGridRows } from './sidebar-entry-lib.mjs'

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
  await click('新建工作', main())
  await main().getByLabel('工作名称').fill(title)
  await click('填入示例', main())
  if (title === '第一轮') {
    const rows = main().getByLabel(/每行填写厂家/)
    const original = await rows.inputValue()
    await main().getByLabel('本次要求').fill('预算 10 天')
    await click('创建并开始工作')
    await has(main(), '单位不匹配')
    await click('定制模式', main())
    await click('新建工作', main())
    assert.equal(await rows.inputValue(), original)
    assert.equal(await main().getByLabel('工作名称').inputValue(), title)
    assert.equal(await main().getByLabel('本次要求').inputValue(), '预算 10 天')
    await main().getByLabel('本次要求').fill('交期最多 10 天')
  }
  await click('创建并开始工作')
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
  await (await sidebarEntry(page, '新建工作模式')).click()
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
  await click('定制模式', chat())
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
  const tile = (name) => button(name, page.locator('.project-grid'))
  const rows = () => sidebarGridRows(page.locator('.standard-project-grid button'))
  await page.getByRole('separator', { name: '侧栏宽度', exact: true }).dblclick()
  await page.waitForFunction(() => document.querySelector('#workspace-sidebar').clientWidth === 400)
  assert.deepEqual(await rows(), [7, 7, 1])
  await tile('供应商比选').click({ button: 'right' })
  await page.getByRole('menuitem', { name: /隐藏工作模式入口/ }).click()
  await tile('供应商比选').waitFor({ state: 'detached' })
  assert.deepEqual(await rows(), [7, 7])
  await tile('模式').click()
  await page.getByRole('checkbox', { name: '在顶部显示视频创作' }).uncheck()
  await page.keyboard.press('Escape')
  await s.close()
  await launch()
  await tile('模式').waitFor()
  await page.waitForFunction(() => document.querySelector('#workspace-sidebar').clientWidth === 400)
  assert.deepEqual(await rows(), [7, 6])
  assert.equal(await tile('供应商比选').count(), 0)
  assert.equal(await tile('视频创作').count(), 0)
  await page.locator('.activity-mode').click()
  await page.getByRole('checkbox', { name: '在顶部显示供应商比选' }).check()
  await tile('供应商比选').waitFor()
  await click('供应商比选', page.locator('.activity-popup'))
  await has(main(), '已确认成果')
  assert.equal(await main().locator('pre').innerText(), report)
  await left().getByText('第二轮', { exact: true }).click()
  await has(main(), '第二轮')
  await has(main().locator('.picked'), '北辰零件')
  await left().getByRole('button', { name: '＋ 新建工作模式' }).click()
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
    await left().getByRole('button', { name: '＋ 新建工作模式' }).click()
    await ask(
      '请创建名为「周报审核」的逐条评审模式，按类别分组，首个字段是「建议」，交付名称为「周报清单」。',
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
