#!/usr/bin/env node
// Real pointer/keyboard input, the production context menu and two independent composers.
import { openBotList } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { makeHome, makeRoot, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-selection-')
const s = await makeHome(root, 'selection', { browserAutomationMode: 'legacy-cdp' })
let passed = false
try {
  const page = await s.launch()
  await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1520, 940),
  )
  await firstUse(s)
  const ownerId = await page.evaluate(async () => {
    const { ownerProfiles, ownerDirectories } = window.cclinkStudio
    const { id } = await ownerProfiles.create({
      name: '选择测试',
      workspaceHome: { kind: 'personal' },
      duty: '',
      level: 'ask',
      roleRef: null,
      avatar: { color: 'blue', glyph: '选' },
    })
    for (const name of ['甲', '乙', '丙', '丁']) {
      const title = name + '组待确认的交办'
      await ownerDirectories.save(
        {
          id: crypto.randomUUID(),
          ownerId: id,
          title,
          goal: title,
          sources: [],
          confirmed: false,
          updated: Date.now(),
          attempt: null,
          run: null,
          issue: '',
          method: null,
          result: null,
          research: {
            phase: 'ready',
            plan: { scope: '组内资料', output: '简报', repos: ['test/test'] },
            docs: [],
            report: null,
            chat: [],
            log: [],
          },
        },
        0,
      )
    }
    return id
  })
  await page.reload()
  await openBotList(page)
  const contact = page.locator(`[data-owner-contact="${ownerId}"]`)
  await contact.hover()
  await contact.getByRole('button', { name: '选择测试的主页' }).click()
  const board = page.locator('[data-owner-board]')
  const cards = board.locator('[data-affair-card]')
  await cards.nth(3).waitFor()
  assert.equal(await page.locator('[data-owner-desk]').count(), 0)
  const send = (n) =>
    page.getByRole('menuitem', { name: `发送到当前会话（${n} 件交办）`, exact: true })
  const selected = (scope) => scope.locator('[data-affair-selected=true]')
  const input = page.locator('[data-agent-panel-runtime="local"] textarea:visible').last()
  if (!(await input.isVisible()))
    await page.getByRole('button', { name: '当前对话', exact: true }).click()
  await input.fill('普通会话草稿')

  // Select text inside one card, leaving the workbench and selection unchanged.
  const title = cards.first().locator('.own-card-affair-head b')
  const text = await title.boundingBox()
  await page.mouse.move(text.x + 2, text.y + text.height / 2)
  await page.mouse.down()
  await page.mouse.move(text.x + 45, text.y + text.height / 2, { steps: 8 })
  await page.mouse.up()
  assert.ok(await page.evaluate(() => window.getSelection()?.toString().length))
  assert.equal(await selected(board).count(), 0)
  assert.ok(await board.isVisible())
  console.log('✓ 卡片内拖动保留原生文字选区')

  // Find a gap between real adjacent cards. Drag from it across two cards on one side.
  const [a, b, c] = await cards.evaluateAll((els) =>
    els.slice(0, 3).map((el) => el.getBoundingClientRect().toJSON()),
  )
  let start, end
  if (a.top === c.top) {
    start = { x: (b.right + c.left) / 2, y: b.top + 16 }
    end = { x: a.left + 20, y: a.top + 40 }
  } else if (a.top === b.top) {
    start = { x: a.left + 8, y: (a.bottom + c.top) / 2 }
    end = { x: b.left + 20, y: a.top + 20 }
  } else {
    start = { x: b.left + 8, y: (b.bottom + c.top) / 2 }
    end = { x: a.left + 20, y: a.top + 20 }
  }
  assert.ok(
    await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.matches('.own-card-grid'),
      start,
    ),
    '起点应在卡片间隙',
  )
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 12 })
  await board.locator('.own-board-marquee').waitFor()
  await page.mouse.up()
  assert.equal(await selected(board).count(), 2)
  const titles = await selected(board).locator('.own-card-affair-head b').allTextContents()
  const chips = page.locator('.agent-resource-chip:visible').filter({ hasText: '交办：' })
  const expandChips = async () => {
    const more = page.getByTitle(/^展开其余 .* 个已挂载资源或技能$/)
    if (await more.isVisible()) await more.click()
  }
  for (let repeat = 0; repeat < 2; repeat++) {
    await selected(board).first().click({ button: 'right' })
    assert.equal(await page.getByRole('menu', { name: '上下文菜单' }).count(), 1)
    await send(2).click()
    await page.waitForFunction(
      () =>
        document.activeElement?.matches('textarea') &&
        document.activeElement.value === '普通会话草稿',
    )
    await expandChips()
    for (const label of titles) await chips.filter({ hasText: label }).waitFor()
    assert.equal(await chips.count(), 2)
    assert.equal(await page.locator('.agent-message.user').count(), 0)
  }
  console.log('✓ 间隙框选两件 → 统一菜单 → 普通会话两枚芯片，草稿获焦，重复挂载无重复、无消息')
  await page.keyboard.press('Escape')
  assert.equal(await selected(board).count(), 0)

  await contact.click()
  const desk = page.locator(`[data-owner-desk="${ownerId}"]`)
  const asks = desk.locator('[data-desk-ask]')
  await input.fill('Bot 主聊天草稿')
  await asks.nth(3).waitFor()
  assert.equal(await chips.count(), 0)
  assert.equal(await asks.getByRole('checkbox').count(), 0)
  await asks.first().focus()
  await page.keyboard.press('Space')
  await asks
    .nth(2)
    .locator('.own-desk-ask-title')
    .click({ modifiers: ['Shift'] })
  await asks.nth(1).click({ modifiers: ['ControlOrMeta'] })
  const unmountedId = await asks.nth(1).getAttribute('data-desk-ask')
  assert.equal(await selected(desk).count(), 2)
  await selected(desk).first().focus()
  await page.keyboard.press('Shift+F10')
  await send(2).press('Enter')
  await page.waitForFunction(() => document.activeElement?.value === 'Bot 主聊天草稿')
  await expandChips()
  assert.equal(await chips.count(), 2)
  assert.equal(await desk.locator('.agent-message.user').count(), 0)
  console.log('✓ 找你的事复选、连选、修饰键取消单项、键盘菜单，引用进入当前 Bot 主聊天')

  await page.locator('[data-project-nav-button]').click()
  await page.getByRole('button', { name: '交办', exact: true }).click()
  const tree = page.locator('.own-exec-tree')
  {
    await tree.getByRole('button', { name: /负责 .*4/ }).waitFor()
    const rows = tree.locator('[data-select-affair]')
    await rows.first().hover()
    await rows.first().getByRole('checkbox').check()
    await rows.nth(2).click({ modifiers: ['Shift'] })
    assert.equal(await selected(tree).count(), 3)
    await rows.first().focus()
    await page.keyboard.press('ContextMenu')
    await send(3).waitFor()
    await page.keyboard.press('Escape')
    await send(3).waitFor({ state: 'hidden' })
    assert.equal(await selected(tree).count(), 3)
    await page.keyboard.press('Escape')
    assert.equal(await selected(tree).count(), 0)
  }
  await tree
    .locator('[data-select-affair]')
    .first()
    .click({ modifiers: ['ControlOrMeta'] })
  await page.locator('[data-home-tab]').first().click()
  assert.equal(await selected(tree).count(), 0)
  console.log(
    '✓ 本 Bot 负责支持多选和菜单键，首次 Esc 关菜单、再次 Esc 清选区，切换工作台 Tab 清空选择',
  )
  // Simulate a reassignment in another window after this menu captured four ids.
  const rows = tree.locator('[data-select-affair]')
  await rows.first().click({ button: 'right' })
  await send(1).waitFor()
  await page.keyboard.press('Escape')
  await rows.last().click({ modifiers: ['Shift'] })
  await rows.first().click({ button: 'right' })
  await send(4).waitFor()
  const movedTitle = await page.evaluate(async (id) => {
    const { ownerProfiles, ownerDirectories } = window.cclinkStudio
    const replacement = await ownerProfiles.create({
      name: '接手方',
      workspaceHome: { kind: 'personal' },
      duty: '',
      level: 'ask',
      roleRef: null,
      avatar: { color: 'blue', glyph: '接' },
    })
    const before = await ownerDirectories.get(id)
    const result = await ownerDirectories.assign(id, replacement.id, before.directory.revision)
    if ('code' in result) throw Error(result.error)
    return before.title
  }, unmountedId)
  await send(4).click()
  await page
    .getByText(/当前会话已挂载 3 件交办.*1 件交办已删除、改派/)
    .first()
    .waitFor()
  await expandChips()
  assert.equal(await chips.count(), 3)
  assert.equal(await chips.filter({ hasText: movedTitle }).count(), 0)
  assert.equal(await desk.locator('.agent-message.user').count(), 0)
  console.log('✓ 菜单打开后主进程改派一件，仍有效的三件挂入草稿，并提示跳过一件')
  passed = true
} catch (error) {
  await s.page?.screenshot({ path: join(root, 'failure.png') }).catch(() => {})
  throw error
} finally {
  await s.close()
  if (passed) await rm(root, { recursive: true, force: true })
}
