#!/usr/bin/env node
// Real Electron acceptance for 新建事务 becoming the affair's Tab in place: isolated home and
// profile, real main process. The draft survives Tab switches and a restart; submitting turns the
// same Tab (same id and place) into the affair's Tab, and a restart restores it. A hidden chat
// stays hidden until the user explicitly attaches the new affair to its composer.
//   pnpm smoke:owner-new-affair-tab-real
// Set DIARY_BUILD to use a build elsewhere. Pass --keep to keep the artifacts folder.
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'

const keep = process.argv.includes('--keep')
const root = await makeRoot('.cclink-owner-new-affair-tab-smoke-')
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
const tabs = () => s.page.locator('[role="tab"][data-workbench-tab-id]')
const tabList = () =>
  tabs().evaluateAll((els) =>
    els.map((el) => ({
      id: el.getAttribute('data-workbench-tab-id'),
      label: el.getAttribute('aria-label'),
      active: el.getAttribute('aria-selected') === 'true',
    })),
  )
const active = async () => (await tabList()).find((tab) => tab.active)
const formTab = () => s.page.locator('[role="tab"][aria-label="新建事务"]')
const chatButton = () =>
  s.page.locator('button[aria-label="收起对话面板"], button[aria-label="当前对话"]')
const chatShown = async () => (await chatButton().first().getAttribute('aria-pressed')) === 'true'
const openHandover = async () => {
  if (await s.page.locator('.own-exec-tree').isVisible()) return
  await s.page.getByRole('button', { name: '交办', exact: true }).click()
  await s.page.locator('.own-exec-tree').waitFor()
}

const goal = '帮我调研开源芯片项目，重点看流片记录'
let passed = false
try {
  const page = await s.launch()
  await firstUse(s)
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
  await openHandover()
  await page.locator('.own-exec-tree').getByRole('button', { name: '刷新交办' }).click()
  step('准备：我的空间与一个 Bot')

  // 1. 新建事务 opens its form Tab; write a draft.
  await page.getByRole('button', { name: '交办一件新事' }).click()
  await page.getByLabel('交办一件新事务').fill(goal)
  await page.getByLabel('主负责 Bot').selectOption(ownerId)
  const form = await active()
  assert(form?.label === '新建事务', '新建事务没有成为当前 Tab：' + JSON.stringify(form))
  step('1 打开“新建事务”Tab，写了一半草稿', { tabId: form.id })

  // Global defaults open in Studio settings. Returning keeps the draft.
  await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
  await page.getByRole('button', { name: 'Bot 全局默认', exact: true }).click()
  await page.getByRole('heading', { name: 'Bot 全局默认' }).waitFor()
  await shot('2-settings-page')
  await page.getByRole('button', { name: '返回工作台' }).click()
  await formTab().click()
  assert((await page.getByLabel('交办一件新事务').inputValue()) === goal, '切回后草稿丢了')
  assert((await page.getByLabel('主负责 Bot').inputValue()) === ownerId, '切回后负责 Bot 丢了')
  step('2 从 Studio 全局默认返回“新建事务”，草稿和负责 Bot 都在')

  // 3. The draft survives a restart.
  await s.close()
  await s.launch()
  await formTab().waitFor()
  await formTab().click()
  await s.page.getByLabel('交办一件新事务').waitFor()
  assert((await s.page.getByLabel('交办一件新事务').inputValue()) === goal, '重启后草稿丢了')
  const restored = await active()
  assert(restored?.id === form.id, '重启后“新建事务”Tab 换了 id')
  step('3 重启后“新建事务”Tab 和草稿都恢复')

  // 4. Hide the Agent panel, then submit.
  if (await chatShown()) await s.page.locator('button[aria-label="收起对话面板"]').click()
  assert(!(await chatShown()), 'Agent 面板没有收起')
  const before = await tabList()
  const index = before.findIndex((tab) => tab.id === form.id)
  await shot('4-before-submit')
  await s.page.getByRole('button', { name: /^交给/ }).click()
  await s.page.locator('.owner-host-tab [data-owner-id]').waitFor({ timeout: 20000 })
  const after = await tabList()
  const promoted = after[index]
  assert(promoted?.id === form.id, '转正后的 Tab 不在原位置或换了 id：' + JSON.stringify(after))
  assert(promoted.active, '转正后的 Tab 不是当前 Tab')
  assert(promoted.label?.startsWith('帮我调研开源芯片项目'), '转正后标题不对：' + promoted.label)
  assert(!after.some((tab) => tab.label === '新建事务'), '提交后还留着“新建事务”Tab')
  assert(after.length === before.length, `Tab 数从 ${before.length} 变成 ${after.length}`)
  assert(!(await chatShown()), '仅提交交办就展开了右侧会话')
  await openHandover()
  const affairId = await s.page
    .locator('.owner-host-tab [data-owner-id]')
    .getAttribute('data-owner-id')
  const row = s.page.locator(`[data-owner-row="${affairId}"]`)
  await row.locator('.own-tree-row').click({ button: 'right' })
  await s.page.getByRole('menuitem', { name: '发送到当前会话（1 件交办）', exact: true }).click()
  await s.page.locator('.agent-resource-chip').filter({ hasText: promoted.label }).waitFor()
  await s.page.waitForFunction(() =>
    document.activeElement?.matches('[data-agent-panel-runtime="local"] textarea'),
  )
  assert(await chatShown(), '引用已挂载但会话面板仍收起')
  await shot('5-promoted')
  step('4 提交后原 Tab 原位转正，右键挂载引用后展开会话并聚焦输入框', {
    index,
    title: promoted.label,
  })

  // 5. A restart brings back the affair's Tab, not the form.
  await s.close()
  await s.launch()
  await tabs().first().waitFor()
  const reopened = await tabList()
  assert(
    reopened.some((tab) => tab.id === form.id && tab.label?.startsWith('帮我调研开源芯片项目')),
    '重启后没有恢复转正后的交办 Tab：' + JSON.stringify(reopened),
  )
  assert(!reopened.some((tab) => tab.label === '新建事务'), '重启后又出现“新建事务”Tab')
  step('5 重启后恢复的是交办 Tab')

  // 6. The next 新建事务 starts empty.
  await openHandover()
  await s.page.getByRole('button', { name: '交办一件新事' }).click()
  await s.page.getByLabel('交办一件新事务').waitFor()
  assert((await s.page.getByLabel('交办一件新事务').inputValue()) === '', '新的表单带着旧草稿')
  await shot('6-next-new')
  step('6 再点“交办一件新事”是空白表单')

  passed = true
  await writeFile(join(root, 'result.json'), JSON.stringify({ ok: true, observed }, null, 2))
  console.log(JSON.stringify({ ok: true, observed: observed.length }))
  await s.close()
} catch (error) {
  await writeFile(
    join(root, 'result.json'),
    JSON.stringify({ ok: false, error: String(error), observed }, null, 2),
  )
  await s.fail(error).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: String(error), root }))
  process.exitCode = 1
} finally {
  await s.close().catch(() => {})
  // A failed run keeps its screenshots and logs for diagnosis.
  if (passed && !keep) await rm(root, { recursive: true, force: true })
  else console.log('Artifacts kept at', root)
}
