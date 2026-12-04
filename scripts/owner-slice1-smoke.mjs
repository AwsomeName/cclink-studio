#!/usr/bin/env node
// Owner slice 1 (docs/features/owner-slice-1-development-plan.md) in a real Electron window:
// the left "会话与 Owner" tree, a new Owner with its board and 描述.md, an affair handed to it, a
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

try {
  const page = await s.launch()
  page.on('dialog', (d) => void d.accept())
  const space = await firstUse(s)
  step('我的空间首次设置完成')

  // 1. One entry for conversations and Owners; no separate Owner icon, no right-side list.
  assert(
    !(await page.getByRole('button', { name: 'Owner 事务', exact: true }).count()),
    '还有单独的 Owner 事务图标',
  )
  await page.getByRole('button', { name: '会话与 Owner', exact: true }).click()
  const tree = page.locator('.own-exec-tree')
  await tree.waitFor()
  await tree.getByText('还没有 Owner').waitFor()
  await shot('1-empty-tree')
  step('1 左侧“会话与 Owner”：上面是会话，下面是 Owner，还没有 Owner，也没有默认 Owner')

  // 2. New Owner in a center Tab; its board opens after creation.
  await tree.getByRole('button', { name: '新建 Owner' }).click()
  await page.getByLabel('Owner 名字').fill('研究员')
  await page.getByLabel('一句话职责').fill('调研开源芯片，交付带出处的简报')
  assert(await page.getByText('第二刀启用').first().isVisible(), '权限级别没有写明第二刀启用')
  await shot('2-new-owner-form')
  await page.getByRole('button', { name: '创建并打开看板' }).click()
  const board = page.locator('[data-owner-board]')
  await board.waitFor()
  const ownerId = await board.getAttribute('data-owner-board')
  await tree.locator(`[data-owner-profile="${ownerId}"]`).waitFor()
  const description = await readFile(join(space, 'Owner', '研究员', '描述.md'), 'utf8')
  assert(description.includes('调研开源芯片'), '描述.md 没有写入职责')
  await board.getByRole('tab', { name: '描述' }).click()
  await board.getByText('调研开源芯片').first().waitFor()
  await shot('3-owner-board')
  step('2 新建 Owner「研究员」：看板打开，左侧出现它，我的空间/Owner/研究员/描述.md 已写入')

  // 3. 总台 under the Owner opens a conversation on the right.
  await tree.locator(`[data-owner-desk="${ownerId}"]`).click()
  await page.waitForFunction(() => document.body.innerText.includes('研究员 · 总台'))
  step('3 点“总台”：右侧打开和研究员的总台对话')

  // 4. Hand it an affair from the board: the form preselects 研究员.
  await board.getByRole('button', { name: '交给它一件新事' }).click()
  const select = page.getByLabel('主负责 Owner')
  await select.waitFor()
  assert((await select.inputValue()) === ownerId, '从看板发起时没有预选研究员')
  await page.getByLabel('交办一件新事务').fill('调研 Ibex 的取指级')
  await page.getByRole('button', { name: '交给研究员' }).click()
  await page.waitForFunction(
    (id) => !!document.querySelector(`[data-owner-profile="${id}"] [data-owner-row]`),
    ownerId,
    { timeout: 20000 },
  )
  await shot('4-affair-under-owner')
  step('4 从看板“交给它一件新事”：表单预选研究员，新事务挂在研究员下面')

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
  await tree.getByRole('button', { name: '刷新 Owner' }).click()
  const legacy = tree.locator(`[data-owner-row="${legacyId}"]`)
  await legacy.waitFor()
  assert(await tree.getByText(/待指派/).isVisible(), '没有“待指派”组')
  await shot('5-legacy-assign')
  await legacy.getByLabel('认领 芯片资料引用范围').selectOption(ownerId)
  await page.waitForFunction(
    ({ owner, id }) =>
      !!document.querySelector(`[data-owner-profile="${owner}"] [data-owner-row="${id}"]`),
    { owner: ownerId, id: legacyId },
    { timeout: 15000 },
  )
  await shot('6-legacy-claimed')
  step('5 旧事务出现在“待指派”，认领给研究员后挂到研究员下面')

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
  await tree.locator(`[data-owner-profile="${ownerId}"] .own-tree-owner`).click()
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
  await tree.getByRole('button', { name: '刷新 Owner' }).click()
  await tree.locator(`[data-owner-profile="${helperId}"]`).waitFor()
  await tree.locator(`[data-owner-row="${legacyId}"] .own-tree-row`).first().click()
  await bar.getByLabel('改派给').selectOption(helperId)
  await page.waitForFunction(
    ({ owner, id }) =>
      !!document.querySelector(`[data-owner-profile="${owner}"] [data-owner-row="${id}"]`),
    { owner: helperId, id: legacyId },
    { timeout: 15000 },
  )
  await bar.getByText('助理').first().waitFor()
  await shot('10-reassigned')
  await tree.locator(`[data-owner-profile="${helperId}"] .own-tree-owner`).click()
  await page
    .locator(`[data-owner-board="${helperId}"]`)
    .getByRole('button', { name: '停用' })
    .click()
  await tree
    .locator(`[data-owner-row="${legacyId}"]`)
    .getByText('负责人已停用，待改派')
    .waitFor({ timeout: 15000 })
  await shot('11-disabled')
  step('9 改派给助理后事务挂到助理下；停用助理后，这件事务暂停并显示“待改派”')

  // 10. Restart: Owners, ownership and the tree come back.
  await s.close()
  const again = await s.launch()
  // The sidebar comes back as it was; open the tree only if it is not showing.
  if (
    !(await again
      .locator('.own-exec-tree')
      .isVisible()
      .catch(() => false))
  )
    await again.getByRole('button', { name: '会话与 Owner', exact: true }).click()
  await again.locator(`[data-owner-profile="${helperId}"] [data-owner-row="${legacyId}"]`).waitFor()
  await again.locator(`[data-owner-row="${legacyId}"]`).getByText('负责人已停用，待改派').waitFor()
  await again.screenshot({ path: join(root, '12-after-restart.png') })
  step('10 重启后 Owner、归属、暂停状态和树都在')
  await s.close()
} catch (e) {
  await s.fail(e)
}
