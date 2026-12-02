#!/usr/bin/env node
// Real Electron acceptance for Owner in the Studio workbench
// (docs/design/owner-in-workbench-2026-12-01): isolated home and profile, real main process.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/owner-workbench-smoke.mjs
// No Agent is configured in the isolated profile, so Owner cannot reply; the run checks where
// Owner shows (sidebar, Tab, Agent panel), switching, and the chat input path up to Owner.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-workbench-smoke-')
const s = await makeHome(root, 'owner')
const observed = []
const step = (name, detail = {}) => {
  observed.push({ name, ...detail })
  console.log('✓ ' + name)
}
const assert = (value, message) => {
  if (!value) throw new Error(message)
}
const shot = (name) => s.page.screenshot({ path: join(root, name + '.png') })

try {
  const page = await s.launch()
  await firstUse(s)
  step('我的空间首次设置完成')

  // 1. Owner opens in My Space: Studio's sidebar shows the tree; no full-page overlay.
  await page.getByRole('button', { name: 'Owner 事务', exact: true }).click()
  await page.locator('.owner-host-side').waitFor()
  assert(!(await page.locator('#owner-board').count()), '仍有整页 Owner 面板')
  assert(await page.locator('.main-area').isVisible(), '工作台被隐藏了')
  await page.getByLabel('交办一件新事务').waitFor()
  assert(
    !(await page.locator('.owner-host-tab .own-side').count()),
    'Owner Tab 里还有自己的左栏',
  )
  await shot('1-owner-sidebar-home')
  step('1 点 Owner 事务：侧栏出现事务树，中间是 Owner Tab，没有整页覆盖和第二个左栏')

  // 2. Hand over two affairs from the home Tab.
  for (const goal of ['帮我调研开源芯片项目，重点看流片记录', '梳理桌面机器人竞品的交互方式']) {
    await page.getByRole('button', { name: '交办新事务' }).first().click()
    await page.getByLabel('交办一件新事务').fill(goal)
    await page.getByRole('button', { name: '交给 Owner' }).click()
    await page.locator('.owner-host-tab [data-owner-id]').waitFor({ timeout: 20000 })
  }
  const rows = page.locator('[data-owner-row]')
  await page.waitForFunction(() => document.querySelectorAll('[data-owner-row]').length >= 2)
  step('2 交办两件事务，侧栏列出 ' + (await rows.count()) + ' 件')

  // 3. Switching in the sidebar moves the Tab and the Agent panel together.
  const ids = await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-owner-row')))
  for (const id of ids.slice(0, 2)) {
    await page.locator(`[data-owner-row="${id}"] .own-tree-row`).click()
    await page.locator(`.owner-host-tab [data-owner-id="${id}"]`).waitFor()
    await page.locator(`.owner-host-agent[data-owner-agent="${id}"]`).waitFor()
  }
  const ownerTabs = await page.locator('.tab-item, [role="tab"]').filter({ hasText: /芯片|机器人/ }).count()
  await shot('3-switch-affair')
  step('3 侧栏切换事务：中间 Tab 和右侧 Agent 面板一起换', { ownerTabs })

  // 4. Agent panel shows the affair chat by default; raw view behind the switch.
  const agent = page.locator('.owner-host-agent')
  assert(await agent.locator('aside[data-owner-officer]').isVisible(), '右侧没有显示整理后的对话')
  assert(await agent.getByLabel('和 Owner 沟通').isVisible(), '右侧没有 Owner 输入框')
  await agent.getByRole('button', { name: '原始会话' }).click()
  await page.waitForTimeout(300)
  const rawShown = await agent.locator('.own-agent-standard, .own-agent-empty').count()
  assert(rawShown, '原始会话没有显示')
  await shot('4-raw')
  await agent.getByRole('button', { name: '对话', exact: true }).click()
  await agent.locator('aside[data-owner-officer]').waitFor()
  step('4 右侧默认整理后的对话；原始会话在开关后面')

  // 5. "改" in the center fills the Agent panel input (shared draft).
  // Owner drafts the agreement first; its sections get a “改” button once the draft exists.
  const edit = page.locator('.owner-host-tab').getByRole('button', { name: '改', exact: true }).first()
  await edit.waitFor({ timeout: 180000 })
  await edit.click()
  await page.waitForTimeout(300)
  const draft = await agent.getByLabel('和 Owner 沟通').inputValue()
  assert(draft.startsWith('改约定'), '“改”没有填进右侧输入框：' + draft)
  assert(
    await agent.getByLabel('和 Owner 沟通').evaluate((el) => el === document.activeElement),
    '右侧输入框没有获得焦点',
  )
  await agent.getByLabel('和 Owner 沟通').fill('')
  step('5 中间“改”把开头填进右侧输入框', { draft })

  // 6. Files panel in the activity bar: center and right stay.
  const currentId = ids[1]
  await page.getByRole('button', { name: /项目导航/ }).first().click()
  await page.getByRole('button', { name: '文件', exact: true }).first().click()
  await page.waitForTimeout(400)
  assert(await page.locator(`.owner-host-tab [data-owner-id="${currentId}"]`).isVisible(), '切到文件后中间变了')
  assert(await page.locator(`.owner-host-agent[data-owner-agent="${currentId}"]`).isVisible(), '切到文件后右侧变了')
  await shot('6-files-panel')
  // Back through the top bar's Owner button (in My Space the nav sits behind 收起文件).
  await page.locator('.app-topbar').getByRole('button', { name: /^◈ Owner/ }).click()
  await page.locator('.owner-host-side').waitFor()
  step('6 图标条切到文件再回来：中间和右侧不变')

  // 7. Collapse the Agent panel: the Owner Tab still works.
  await page.getByRole('button', { name: '收起 Agent 面板' }).click()
  await page.waitForTimeout(400)
  assert(!(await page.locator('.owner-host-agent').count()), 'Agent 面板没有收起')
  assert(await page.locator('.owner-host-tab [data-owner-id]').isVisible(), '收起后 Owner Tab 不可用')
  await shot('7-agent-collapsed')
  await page.getByRole('button', { name: '展开 Agent 面板' }).click()
  step('7 收起 Agent 面板后 Owner Tab 照常可用')

  // 8. Restart: the affair Tab comes back.
  await s.close()
  const again = await s.launch()
  await again.locator('.owner-host-tab [data-owner-id]').waitFor({ timeout: 20000 })
  await shot('8-after-restart')
  step('8 重启后 Owner 事务 Tab 恢复')

  // 9. Talk to Owner from the Agent panel: the message goes through the affair flow.
  const officer = again.locator('.owner-host-agent aside[data-owner-officer]')
  await officer.waitFor({ timeout: 20000 })
  const before = await officer.locator('.own-thread > div:not(:empty)').count()
  await officer.getByLabel('和 Owner 沟通').fill('范围先只看 OpenTitan 一个项目')
  await officer.getByRole('button', { name: '发送给 Owner' }).click()
  await again.waitForFunction(
    (n) =>
      document.querySelectorAll('.owner-host-agent aside[data-owner-officer] .own-thread > div:not(:empty)')
        .length >= n + 2,
    before,
    { timeout: 180000 },
  )
  const last = await officer.locator('.own-thread > div:not(:empty)').last().innerText()
  assert(last.startsWith('Owner'), '最后一条不是 Owner 的回复：' + last.slice(0, 80))
  await again.screenshot({ path: join(root, '9-reply.png') })
  step('9 在右侧 Agent 面板里发消息，Owner 回复', { reply: last.slice(0, 120) })

  await writeFile(join(root, 'result.json'), JSON.stringify({ ok: true, observed }, null, 2))
  console.log(JSON.stringify({ ok: true, root }))
  await s.close()
} catch (error) {
  await writeFile(join(root, 'result.json'), JSON.stringify({ ok: false, error: String(error), observed }, null, 2))
  await s.fail(error).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: String(error), root }))
  process.exitCode = 1
}
