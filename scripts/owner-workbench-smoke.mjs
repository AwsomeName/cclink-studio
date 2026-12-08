#!/usr/bin/env node
// Real Electron acceptance for Owner in the Studio workbench
// (docs/design/owner-in-workbench-2026-12-01, updated for the left 交办 list of
// Owner slice 1): isolated home and profile, real main process.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/owner-workbench-smoke.mjs
// Drafting and replying require an available Owner runtime.
import { readFile, writeFile } from 'node:fs/promises'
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

  // 1. Owner affairs live in the left 交办 list (docs/design/owner-im-2026-12-04); no overlay.
  await page.getByRole('button', { name: '交办', exact: true }).click()
  const tree = page.locator('.own-exec-tree')
  await tree.waitFor()
  assert(!(await page.locator('#owner-board').count()), '仍有整页 Bot 面板')
  assert(await page.locator('.main-area').isVisible(), '工作台被隐藏了')
  // Every affair needs a primary Owner (ADR 0038); there is no default one, so make one.
  const ownerId = await page.evaluate(
    async () =>
      (
        await window.cclinkStudio.ownerProfiles.create({
          workspaceHome: { kind: 'personal' },
          name: '研究员',
          avatar: { glyph: '研', color: 'blue' },
          roleRef: null,
          duty: '调研开源芯片',
          level: 'full',
        })
      ).id,
  )
  await tree.getByRole('button', { name: '刷新交办' }).click()
  await shot('1-owner-sidebar-home')
  step('1 左侧“交办”出现，中间是工作台，没有整页覆盖')

  // 2. Hand over two affairs to that Owner.
  for (const goal of ['帮我调研开源芯片项目，重点看流片记录', '梳理桌面机器人竞品的交互方式']) {
    await tree.getByRole('button', { name: '交办一件新事' }).click()
    await page.getByLabel('交办一件新事务').fill(goal)
    await page.getByLabel('主负责 Bot').selectOption(ownerId)
    await page.getByRole('button', { name: /^交给/ }).click()
    await page.locator('.owner-host-tab [data-owner-id]').waitFor({ timeout: 20000 })
  }
  const rows = tree.locator('[data-owner-row]')
  await page.waitForFunction(() => document.querySelectorAll('[data-owner-row]').length >= 2)
  step('2 交给研究员两件事务，树里列出 ' + (await rows.count()) + ' 件')

  await page.getByRole('button', { name: '在主聊天中讨论' }).click()
  const desk = page.locator('[data-owner-desk="' + ownerId + '"]')
  await desk.waitFor()
  await desk.locator('.agent-resource-chip').filter({ hasText: '交办：' }).first().waitFor()
  assert(!(await desk.locator('.agent-message.user').count()), '挂载引用自动发送了消息')
  const deskInput = desk.locator('textarea.agent-input')
  await deskInput.fill('留在主聊天的草稿')
  // Selecting an affair keeps the same desk and its draft.

  const ids = await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-owner-row')))
  for (const id of ids.slice(0, 2)) {
    await page.locator(`[data-owner-row="${id}"] .own-tree-row`).click()
    await page.locator(`.owner-host-tab [data-owner-id="${id}"]`).waitFor()
    await desk.waitFor()
    assert((await deskInput.inputValue()) === '留在主聊天的草稿', '打开交办改变了主聊天草稿')
  }
  const ownerTabs = await page
    .locator('.tab-item, [role="tab"]')
    .filter({ hasText: /芯片|机器人/ })
    .count()
  await shot('3-switch-affair')
  step('3 侧栏切换交办只换中间 Tab，右侧保留负责 Bot 主聊天', { ownerTabs })

  const agent = page.locator('.owner-host-tab')
  assert(await agent.getByLabel('和 Bot 沟通').isVisible(), '中间缺少文字补充框')
  assert(
    (await agent.getByLabel('和 Bot 沟通').getAttribute('maxlength')) === '1500',
    '文字补充缺少上限',
  )
  assert(
    !(await agent.locator('[data-agent-action="voice-input"], input[type=file]').count()),
    '交办页出现多模态输入',
  )
  await desk.getByRole('button', { name: '语音输入', exact: true }).waitFor()

  const record = agent.locator('.own-affair-process')
  await record.locator('summary').click()
  await record.getByLabel('选择记录').waitFor()
  assert(!(await record.locator('textarea, [contenteditable=true]').count()), '过程记录允许输入')
  assert(!(await tree.locator('[data-owner-session]').count()), '会话仍在左栏树中')
  await shot('4-read-only-record')
  step('4 整理视图与只读过程记录都在交办页')
  // Editing an agreement focuses its bounded text composer in the same Tab.
  // Owner drafts the agreement first; its sections get a “改” button once the draft exists.
  const edit = page
    .locator('.owner-host-tab')
    .getByRole('button', { name: '改', exact: true })
    .first()
  await edit.waitFor({ timeout: 180000 })
  await edit.click()
  await page.waitForTimeout(300)
  const draft = await agent.getByLabel('和 Bot 沟通').inputValue()
  assert(draft.startsWith('改约定'), '“改”没有填进交办页输入框：' + draft)
  assert(
    await agent.getByLabel('和 Bot 沟通').evaluate((el) => el === document.activeElement),
    '交办页输入框没有获得焦点',
  )
  await agent.getByLabel('和 Bot 沟通').fill('')
  step('5 中间“改”聚焦交办页的文字补充框', { draft })

  // 6. Files panel in the activity bar: center and right stay.
  const currentId = ids[1]
  const toNav = page.locator('[data-project-nav-button]:not([aria-pressed="true"])')
  if (await toNav.isVisible().catch(() => false)) await toNav.click()
  await page.getByRole('button', { name: '文件', exact: true }).first().click()
  await page.waitForTimeout(400)
  assert(
    await page.locator(`.owner-host-tab [data-owner-id="${currentId}"]`).isVisible(),
    '切到文件后中间变了',
  )
  assert(await desk.isVisible(), '切到文件后右侧变了')
  await shot('6-files-panel')
  // Back to 交办 through the project navigation.
  if (await toNav.isVisible().catch(() => false)) await toNav.click()
  await page.getByRole('button', { name: '交办', exact: true }).click()
  await page.locator('.own-exec-tree').waitFor()
  step('6 图标条切到文件再回来：中间和右侧不变')

  // 7. Collapse the Agent panel: the Owner Tab still works.
  await page.getByRole('button', { name: '收起会话', exact: true }).click()
  await page.waitForTimeout(400)
  assert(!(await page.locator('.owner-host-agent').count()), 'Agent 面板没有收起')
  assert(await page.locator('.owner-host-tab [data-owner-id]').isVisible(), '收起后 Bot Tab 不可用')
  await shot('7-agent-collapsed')
  await page.getByRole('button', { name: '当前会话', exact: true }).click()
  step('7 收起 Agent 面板后 Bot Tab 照常可用')

  // 7b. 「专注 Agent 对话」把 Agent 放到中间、背后仍有 Tab：「当前会话」照样能收起，回到工作台。
  await page.keyboard.press('Meta+Shift+J')
  await page.locator('.agent-panel-center-shell').waitFor()
  await shot('7b-focus-agent')
  await page.getByRole('button', { name: '收起会话', exact: true }).click()
  await page.locator('.agent-panel-center-shell').waitFor({ state: 'detached' })
  assert(await page.locator('.owner-host-tab [data-owner-id]').isVisible(), '收起后没回到工作台')
  await page.getByRole('button', { name: '当前会话', exact: true }).click()
  await page.locator('.owner-host-agent').waitFor()
  step('7b Agent 在中间且有打开的 Tab 时，「当前会话」能收起回到工作台')

  // Reproduce a pre-C1 selection after the isolated window has flushed on exit.
  const expectedTitle = await tree
    .locator(`[data-owner-row="${ids[0]}"] .own-tree-name`)
    .innerText()
  const previousTab = page
    .getByRole('tablist', { name: '工作台标签' })
    .getByRole('tab')
    .filter({ hasText: expectedTitle })
  await previousTab.hover()
  await previousTab.locator('.tab-close').click()
  await previousTab.waitFor({ state: 'detached' })
  await s.close()
  const legacy = 'owner-' + ids[0] + '-chat'
  const stateFile = join(s.profile, 'workspace-state.json')
  const state = JSON.parse(await readFile(stateFile, 'utf8'))
  const globalChat = (file) =>
    Object.values(file.workspaces).find(
      (snap) => !snap.workspacePath && snap.sections.agentConversations?.conversations?.[legacy],
    )?.sections.agentConversations
  const global = globalChat(state)
  assert(global, '缺少落在 global 快照的交办过程记录')
  global.activeConversationId = legacy
  await writeFile(stateFile, JSON.stringify(state))

  const again = await s.launch()
  await again.locator(`.owner-host-tab [data-owner-id="${ids[0]}"]`).waitFor({ timeout: 20000 })
  await again.getByText('交办对话已移到中间的交办页', { exact: true }).first().waitFor()
  await again
    .getByRole('tablist', { name: '工作台标签' })
    .getByRole('tab', { selected: true })
    .getByText(expectedTitle, { exact: true })
    .waitFor()
  const restoredRecord = again.locator('.owner-host-tab .own-affair-process')
  await restoredRecord.locator('summary').click()
  await restoredRecord.getByLabel('选择记录').selectOption('chat')
  await restoredRecord.locator('pre').first().waitFor()
  assert(
    !(await again.locator('.own-agent-standard [data-owner-officer]').count()),
    '旧交办会话占用了右栏',
  )

  await shot('8-after-restart')
  step('8 从 global 恢复交办到新 Tab，显示交办标题、迁移提示和落盘的过程记录')

  // Text supplements from the Tab still go through the affair coordination flow.
  const officer = again.locator('.owner-host-tab aside[data-owner-officer]')
  await officer.waitFor({ timeout: 20000 })
  const question = '范围先只看 OpenTitan 一个项目'
  await officer.getByLabel('和 Bot 沟通').fill(question)
  await officer.getByRole('button', { name: '发送给 Bot' }).click()
  // The answer follows its question as the next row of the conversation.
  const answer = officer
    .locator('[data-owner-thread] > .own-chat-row')
    .filter({ hasText: question })
    .locator('xpath=following-sibling::*[1][contains(@class, "own-answer")]')
    .last()
  await answer.waitFor({ timeout: 180000 })
  const last = await answer.locator('.agent-message-body').innerText()
  // The answer is signed with the responsible Bot's name.
  assert(
    (await answer.locator('.agent-chat-author').innerText()).includes('研究员') && last.trim(),
    '缺少研究员对这条消息的答复',
  )
  await again.screenshot({ path: join(root, '9-reply.png') })
  step('9 交办页提交纯文字补充，收到负责 Bot 答复', { reply: last.slice(0, 120) })

  await s.close()
  const saved = globalChat(JSON.parse(await readFile(stateFile, 'utf8')))
  assert(saved && saved.activeConversationId !== legacy, 'global 迁移标记未清除或历史已丢失')
  const secondRestart = await s.launch()
  await secondRestart.locator(`.owner-host-tab [data-owner-id="${ids[0]}"]`).waitFor()
  assert(
    !(await secondRestart.getByText('交办对话已移到中间的交办页', { exact: true }).count()),
    '重复提示迁移',
  )
  step('10 二次重启保留交办页与 global 记录，不重复迁移')
  await writeFile(join(root, 'result.json'), JSON.stringify({ ok: true, observed }, null, 2))
  console.log(JSON.stringify({ ok: true, root }))
  await s.close()
} catch (error) {
  await writeFile(
    join(root, 'result.json'),
    JSON.stringify({ ok: false, error: String(error), observed }, null, 2),
  )
  await s.fail(error).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: String(error), root }))
  process.exitCode = 1
}
