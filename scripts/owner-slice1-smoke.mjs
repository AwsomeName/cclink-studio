#!/usr/bin/env node
// Owner slice 1 (docs/features/owner-slice-1-development-plan.md) in a real Electron window, in
// the instant-messaging layout (docs/design/owner-im-2026-12-04): the left 通讯录 (people only) and
// 交办 list (things handed to employees), a new Owner with its board and 描述.md, an affair handed to it, a
// legacy affair claimed from 待指派, pause/resume, memory confirmation and injection, reassigning,
// disabling, and a restart. Isolated home and profile. Owner replies themselves are not required:
// the Owner's memory proposal is sent through the same IPC the Owner flow uses.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/owner-slice1-smoke.mjs
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-slice1-')
const s = await makeHome(root, 'slice1')
const assert = (value, message) => {
  if (!value) throw new Error(message)
}
const step = (name) => console.log('✓ ' + name)
const shot = (name) => s.page.screenshot({ path: join(root, name + '.png') })
// An open panel replaces the navigation column; go back to it first.
const openPanel = async (page, name) => {
  const back = page.locator('button.sidebar-back', { hasText: '项目导航' })
  if (await back.isVisible().catch(() => false)) await back.click()
  await page.getByRole('button', { name, exact: true }).click()
  await page.locator(name === '通讯录' ? '.own-contacts' : '.own-exec-tree').waitFor()
}

try {
  const page = await s.launch()
  page.on('dialog', (d) => void d.accept())
  const space = await firstUse(s)
  step('我的空间首次设置完成')

  // 1. 通讯录 lists people only; 交办 is its own entry; no separate Owner icon, no right-side list.
  assert(
    !(await page.getByRole('button', { name: 'Owner 事务', exact: true }).count()),
    '还有单独的 Owner 事务图标',
  )
  await openPanel(page, '通讯录')
  const contacts = page.locator('.own-contacts')
  await contacts.getByText('还没有员工').waitFor()
  assert(!(await contacts.locator('[data-owner-row]').count()), '通讯录里出现了事务')
  await shot('1-empty-contacts')
  step('1 左侧“通讯录”：只有人，还没有员工，也没有默认员工；“交办”是单独的入口')

  // 2. New Owner in a center Tab; its board opens after creation. Permission levels are hidden
  // until slice 2 makes them act.
  await contacts.getByRole('button', { name: '新建员工' }).click()
  await page.getByLabel('Owner 名字').fill('研究员')
  await page.getByLabel('一句话职责').fill('调研开源芯片，交付带出处的简报')
  assert(!(await page.getByText('第二刀启用').count()), '还没生效的权限级别仍然显示')
  const swatch = await page
    .getByRole('button', { name: '颜色 green' })
    .evaluate((el) => getComputedStyle(el).backgroundColor)
  assert(!/rgba\(0, 0, 0, 0\)|transparent/.test(swatch), '头像颜色色块没有颜色：' + swatch)
  await shot('2-new-owner-form')
  await page.getByRole('button', { name: '创建并打开看板' }).click()
  const board = page.locator('[data-owner-board]')
  await board.waitFor()
  const ownerId = await board.getAttribute('data-owner-board')
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).waitFor()
  assert(
    !(await board.getByRole('tab', { name: '代批与放行' }).count()),
    '看板还有“代批与放行”页签',
  )
  const description = await readFile(join(space, 'Owner', '研究员', '描述.md'), 'utf8')
  assert(description.includes('调研开源芯片'), '描述.md 没有写入职责')
  await board.getByRole('tab', { name: '描述' }).click()
  await board.getByText('调研开源芯片').first().waitFor()
  await shot('3-owner-board')
  step('2 新建员工「研究员」：看板打开，通讯录出现它，我的空间/Owner/研究员/描述.md 已写入')

  // 3. Clicking the employee opens its main chat on the right; the board in the middle stays.
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).click()
  await page.waitForFunction(() => document.body.innerText.includes('研究员 · 主聊天'))
  await board.waitFor()
  step('3 点通讯录里的研究员：右侧打开和它的主聊天，中间仍是它的看板')
  // Something else in the middle (the project home): clicking the employee leaves it there.
  await page.locator('[data-home-tab]').first().click()
  await board.waitFor({ state: 'hidden' })
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).click()
  await page.waitForTimeout(500)
  assert(!(await board.isVisible()), '中间在看别的页面时，点员工把中间换成了看板')
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).hover()
  await contacts
    .locator(`[data-owner-contact="${ownerId}"]`)
    .getByRole('button', { name: '看研究员的看板' })
    .click()
  await board.waitFor()
  step('3b 中间在看别的页面时点员工，只换右侧聊天，中间不动；“看板”按钮再打开看板')

  // 4. Hand it an affair from the board: the form preselects 研究员.
  await board.getByRole('button', { name: /给研究员派活/ }).click()
  const select = page.getByLabel('主负责 Owner')
  await select.waitFor()
  assert((await select.inputValue()) === ownerId, '从看板发起时没有预选研究员')
  await page.getByLabel('交办一件新事务').fill('调研 Ibex 的取指级')
  await page.getByRole('button', { name: '交给研究员' }).click()
  await openPanel(page, '交办')
  const tree = page.locator('.own-exec-tree')
  await tree
    .locator('[data-owner-row]')
    .getByText(/研究员 ·/)
    .first()
    .waitFor({ timeout: 20000 })
  await shot('4-affair-in-handoffs')
  step('4 从看板“给研究员派活”：表单预选研究员，新事务出现在“交办”里，写明研究员负责')

  // 5. A legacy affair (no Owner) waits in 待指派 and is claimed.
  const legacyId = await page.evaluate(async () => {
    const id = crypto.randomUUID()
    await window.cclinkStudio.ownerDirectories.save(
      {
        id,
        title: '芯片资料引用范围',
        goal: '芯片资料引用范围',
        sources: [],
        confirmed: false,
        updated: Date.now(),
        attempt: null,
        run: null,
        issue: '',
        result: null,
        method: null,
        research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
      },
      0,
    )
    return id
  })
  await tree.getByRole('button', { name: '刷新交办' }).click()
  const legacy = tree.locator(`[data-handoff-group="assign"] [data-owner-row="${legacyId}"]`)
  await legacy.waitFor()
  await openPanel(page, '通讯录')
  assert(!(await page.getByText(/待指派/).count()), '待指派出现在通讯录里')
  await openPanel(page, '交办')
  await shot('5-legacy-assign')
  await legacy.getByLabel('认领 芯片资料引用范围').selectOption(ownerId)
  await tree
    .locator(`[data-owner-row="${legacyId}"]`)
    .getByText(/研究员 ·/)
    .waitFor({ timeout: 15000 })
  assert(
    !(await tree.locator(`[data-handoff-group="assign"] [data-owner-row="${legacyId}"]`).count()),
    '认领后仍在待指派',
  )
  await shot('6-legacy-claimed')
  step('5 旧事务在“交办 → 待指派”（不在通讯录），认领给研究员后写明研究员负责')

  // 6. The right panel has no affair-session strip any more.
  assert(!(await page.locator('.own-agent-sessions').count()), '右侧还有“这件事务的会话”切换条')
  step('6 右侧没有会话或执行者列表')

  // 7. Pause and resume from the affair's responsibility bar.
  await tree.locator(`[data-owner-row="${legacyId}"] .own-tree-row`).first().click()
  const bar = page.locator(`[data-affair-owner-bar="${legacyId}"]`)
  await bar.waitFor()
  await bar.getByRole('button', { name: '暂停' }).click()
  await bar.getByText('你暂停了').waitFor()
  await tree.locator(`[data-owner-row="${legacyId}"]`).getByText('你暂停了').waitFor()
  await shot('7-paused')
  await bar.getByRole('button', { name: '恢复 研究员' }).click()
  await page.waitForFunction(
    (id) =>
      !document.querySelector(`[data-affair-owner-bar="${id}"]`)?.classList.contains('paused'),
    legacyId,
  )
  step('7 负责人栏“暂停”：事务显示“你暂停了”，左侧同步；“恢复”后继续')

  // 7b. The board shows one card per affair; a card opens the affair and its own chat, which leads
  // back to the employee's main chat. "暂停他" pauses everything the employee holds.
  await openPanel(page, '通讯录')
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).hover()
  await contacts
    .locator(`[data-owner-contact="${ownerId}"]`)
    .getByRole('button', { name: '看研究员的看板' })
    .click()
  const affairCard = board.locator(`[data-affair-card="${legacyId}"]`)
  await affairCard.waitFor()
  await affairCard.getByText('涉及').waitFor()
  await page.locator('[data-employee-status]').waitFor()
  await shot('7b-board-cards')
  await board.getByRole('button', { name: '❚❚ 暂停他' }).click()
  await affairCard.getByText('你暂停了').waitFor()
  await board.getByRole('button', { name: '▶ 恢复他' }).click()
  await affairCard.getByText('你暂停了').waitFor({ state: 'hidden' })
  await affairCard.click()
  const back = page.locator(`[data-back-to-desk="${ownerId}"]`)
  await back.waitFor()
  await shot('7c-affair-chat')
  await back.click()
  await page.locator(`[data-owner-desk="${ownerId}"]`).waitFor()
  await shot('7d-desk')
  step(
    '7b 看板是一件事一张卡（状态、涉及、产出）；“暂停他/恢复他”管住他手上的事；点卡片进专属对话，“← 回主聊天”回到员工主聊天；状态栏有红点/灰点计数',
  )

  // 8. Memory: a rule the Owner proposes waits for you; confirmed, it is injected and in 记忆.md.
  await page.evaluate(
    ({ owner, affair }) =>
      window.cclinkStudio.ownerMemory.propose(owner, {
        kind: 'rule',
        text: '简报首段先列三条结论',
        trust: 'user',
        source: { affairId: affair, note: '你在对话里的话' },
      }),
    { owner: ownerId, affair: legacyId },
  )
  await openPanel(page, '通讯录')
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).hover()
  await contacts
    .locator(`[data-owner-contact="${ownerId}"]`)
    .getByRole('button', { name: '看研究员的看板' })
    .click()
  const card = board.locator('[data-memory-card]').first()
  await card.waitFor()
  await shot('8-memory-card')
  await card.getByRole('button', { name: '记住' }).click()
  await board.getByRole('tab', { name: '记忆' }).click()
  await board.locator('[data-memory]').getByText('简报首段先列三条结论').waitFor()
  const injected = await page.evaluate(
    (owner) => window.cclinkStudio.ownerMemory.inject(owner, '简报'),
    ownerId,
  )
  assert(injected.used.length === 1 && injected.text.includes('三条结论'), '确认后的规则没有注入')
  const memoryFile = await readFile(join(space, 'Owner', '研究员', '记忆.md'), 'utf8')
  assert(memoryFile.includes('简报首段先列三条结论'), '记忆.md 没有更新')
  await shot('9-memory-tab')
  step('8 规则类记忆先出确认卡；点“记住”后进入记忆页、写入记忆.md，下一轮会注入')

  // 9. A second Owner; reassign the affair to it; then disable it: the affair waits for reassigning.
  const helperId = await page.evaluate(
    async () =>
      (
        await window.cclinkStudio.ownerProfiles.create({
          name: '助理',
          avatar: { glyph: '助', color: 'green' },
          roleRef: null,
          duty: '打杂和查询',
          level: 'delegate',
        })
      ).id,
  )
  await openPanel(page, '交办')
  await tree.getByRole('button', { name: '刷新交办' }).click()
  await tree.locator(`[data-owner-row="${legacyId}"] .own-tree-row`).first().click()
  await bar.getByLabel('改派给').selectOption(helperId)
  await tree
    .locator(`[data-owner-row="${legacyId}"]`)
    .getByText(/助理 ·/)
    .waitFor({ timeout: 15000 })
  await bar.getByText('助理').first().waitFor()
  await shot('10-reassigned')
  await openPanel(page, '通讯录')
  await contacts.locator(`[data-owner-contact="${helperId}"]`).hover()
  await contacts
    .locator(`[data-owner-contact="${helperId}"]`)
    .getByRole('button', { name: '看助理的看板' })
    .click()
  await page
    .locator(`[data-owner-board="${helperId}"]`)
    .getByRole('button', { name: '停用' })
    .click()
  await openPanel(page, '交办')
  await tree
    .locator(`[data-owner-row="${legacyId}"]`)
    .getByText('负责人已停用，待改派')
    .waitFor({ timeout: 15000 })
  await shot('11-disabled')
  step('9 改派给助理后“交办”写明助理负责；停用助理后，这件事务暂停并显示“待改派”')

  // 10. Restart: Owners, ownership and the tree come back.
  await s.close()
  const again = await s.launch()
  // The sidebar comes back as it was; open 交办 only if it is not showing.
  if (
    !(await again
      .locator('.own-exec-tree')
      .isVisible()
      .catch(() => false))
  )
    await openPanel(again, '交办')
  await again
    .locator(`[data-owner-row="${legacyId}"]`)
    .getByText(/助理 ·/)
    .waitFor()
  await again.locator(`[data-owner-row="${legacyId}"]`).getByText('负责人已停用，待改派').waitFor()
  await again.screenshot({ path: join(root, '12-after-restart.png') })
  step('10 重启后员工、归属、暂停状态和交办列表都在')
  await s.close()
} catch (e) {
  await s.fail(e)
}
