#!/usr/bin/env node
// ADR 0043 in a real Electron window: Bot 设置 orders compute slots per work type with a
// “固定，不回落” switch, and an affair's detail pins a slot for that affair only. Isolated home
// and profile: Studio Claude has no API Key there, while Codex uses this computer's own login. A
// fixed or pinned slot that is not ready must stop with its own reason instead of falling back.
// Runtime replies are not required.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/bot-slot-order-smoke.mjs
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-bot-slot-order-')
const s = await makeHome(root, 'slots')
const observed = []
const step = (name, detail = {}) => {
  observed.push({ name, ...detail })
  console.log('✓ ' + name)
}
const assert = (value, message) => {
  if (!value) throw new Error(message)
}
const shot = (name) => s.page.screenshot({ path: join(root, name + '.png') })
const openTree = async (page) => {
  const toNav = page.locator('[data-project-nav-button]:not([aria-pressed="true"])')
  if (await toNav.isVisible().catch(() => false)) await toNav.click()
  await page.getByRole('button', { name: '交办', exact: true }).click()
  const tree = page.locator('.own-exec-tree')
  await tree.waitFor()
  return tree
}
const openSettings = async (page) => {
  await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
  await page.getByRole('button', { name: 'Bot 全局默认', exact: true }).click()
  await page.getByRole('heading', { name: 'Bot 全局默认' }).waitFor()
  return page.locator('[data-owner-runtimes]')
}
const openAffair = async (page, id) => {
  await page.getByRole('button', { name: '返回工作台' }).click()
  const tree = await openTree(page)
  // The affair was saved through IPC, not the compose box: re-read the list first.
  await tree.getByRole('button', { name: '刷新交办' }).click()
  await tree.locator(`[data-owner-row="${id}"] .own-tree-row`).click()
  const bar = page.locator(`[data-affair-slot-bar="${id}"]`)
  await bar.waitFor()
  return bar
}

try {
  const page = await s.launch()
  page.on('dialog', (d) => void d.accept())
  await firstUse(s)
  step('我的空间首次设置完成')
  const { ownerId, affairId } = await page.evaluate(async () => {
    const owner = await window.cclinkStudio.ownerProfiles.create({
      workspaceHome: { kind: 'personal' },
      name: '研究员',
      avatar: { glyph: '研', color: 'blue' },
      roleRef: null,
      duty: '调研开源芯片',
      level: 'full',
    })
    const id = crypto.randomUUID()
    await window.cclinkStudio.ownerDirectories.save(
      {
        id,
        title: '算力位验收交办',
        goal: '算力位验收交办',
        sources: [],
        confirmed: false,
        updated: Date.now(),
        attempt: null,
        run: null,
        issue: '',
        result: null,
        method: null,
        research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
        ownerId: owner.id,
        workspaceHome: { kind: 'personal' },
      },
      0,
    )
    return { ownerId: owner.id, affairId: id }
  })
  step('建好 Bot「研究员」和一件交办', { ownerId, affairId })

  // 1. Bot 设置 lists slots, not engines, with a fixed switch per work type.
  let section = await openSettings(page)
  const research = section.locator('[data-owner-work-type="research"]')
  const first = research.getByLabel('检索取证首选算力位')
  assert((await first.inputValue()) === 'local/codex', '检索取证默认首选不是 Codex · 本机')
  const labels = await first.locator('option').allInnerTexts()
  assert(
    labels.includes('Codex · 本机') && labels.includes('Claude Code · Studio 内置'),
    '首选下拉里没有算力位名称：' + labels.join('、'),
  )
  const fixedBox = research.getByLabel('检索取证固定使用首选')
  assert(!(await fixedBox.isChecked()), '固定默认就是勾选的')
  await shot('1-settings-default')
  step('1 Bot 设置按算力位显示首选/备选，并有“固定，不回落”开关', { labels })

  // 2. Auto mode falls back in order. Studio Claude has no API Key in this profile, Codex uses
  // this computer's own login: put Claude first and Codex picks the work up, with the reason.
  await first.selectOption('local/claude-code')
  await page.waitForFunction(
    async () =>
      (await window.cclinkStudio.ownerPreferences.get()).runtimes.research.join() ===
      'local/claude-code,local/codex',
  )
  const auto = await page.evaluate(() => window.cclinkStudio.ownerResearch.selectAgent('research'))
  assert(
    auto.ok &&
      auto.kind === 'codex' &&
      auto.reason === '检索取证首选 Claude Code · Studio 内置 未就绪，按顺序改用 Codex · 本机',
    '自动模式没有按顺序回落：' + JSON.stringify(auto),
  )
  step('2 自动模式：首选 Studio Claude 未就绪，按顺序改用 Codex · 本机，并写明原因', {
    reason: auto.reason,
  })

  // 3. Fixed: only the first slot, and the step stops with that slot's reason.
  // A controlled box: it shows checked once the main process has saved the switch.
  await fixedBox.click()
  await page.waitForFunction(
    async () => (await window.cclinkStudio.ownerPreferences.get()).runtimeFixed?.research === true,
  )
  const fixed = await page.evaluate(() => window.cclinkStudio.ownerResearch.selectAgent('research'))
  assert(
    !fixed.ok &&
      /检索取证已固定使用 Claude Code · Studio 内置，不回落到其他算力位/.test(fixed.error),
    '固定模式没有停在首选：' + JSON.stringify(fixed),
  )
  await shot('3-settings-fixed')
  step('3 勾选固定后只用首选，它不可用时报错，不回落到 Codex', { error: fixed.error })

  // 4. The affair's detail pins a slot for this affair only.
  let bar = await openAffair(page, affairId)
  await bar.getByLabel('统筹指定算力位').selectOption('local/claude-code')
  await page.waitForFunction(
    async (id) =>
      (await window.cclinkStudio.ownerDirectories.get(id)).agentPins?.coordinate ===
      'local/claude-code',
    affairId,
  )
  await bar.getByText('不回落').waitFor()
  const affair = await page.evaluate((id) => window.cclinkStudio.ownerDirectories.get(id), affairId)
  const pinned = await page.evaluate(
    (slot) => window.cclinkStudio.ownerResearch.selectAgent('coordinate', slot),
    affair.agentPins.coordinate,
  )
  assert(
    !pinned.ok && /这件交办指定使用 Claude Code · Studio 内置，不回落/.test(pinned.error),
    '指定的算力位没有单独生效：' + JSON.stringify(pinned),
  )
  const codexPin = await page.evaluate(() =>
    window.cclinkStudio.ownerResearch.selectAgent('coordinate', 'local/codex'),
  )
  assert(
    codexPin.ok && codexPin.reason === '这件交办指定统筹使用 Codex · 本机',
    '指定 Codex 没有生效：' + JSON.stringify(codexPin),
  )
  const prefs = await page.evaluate(() => window.cclinkStudio.ownerPreferences.get())
  assert(
    prefs.runtimes.coordinate[0] === 'local/claude-code' && !prefs.runtimeFixed.coordinate,
    '指定交办改动了全局设置',
  )
  // Slots without Studio tools are refused by the main process (ADR 0043 §4).
  const refused = await page.evaluate(
    (id) =>
      window.cclinkStudio.ownerDirectories
        .setAgentPin(id, 'research', 'codexhost:mac-a/claude-code')
        .then(
          () => 'saved',
          (e) => String(e),
        ),
    affairId,
  )
  assert(/需要 Studio 工具/.test(refused), '外部宿主算力位被接受了：' + refused)
  await shot('4-affair-pinned')
  step('4 交办详情指定统筹算力位：只对这件交办生效、不回落；外部宿主算力位被拒绝', {
    error: pinned.error,
  })

  // 5. Restart: the fixed switch and the pin are both still there.
  await s.close()
  const again = await s.launch()
  again.on('dialog', (d) => void d.accept())
  section = await openSettings(again)
  assert(await section.getByLabel('检索取证固定使用首选').isChecked(), '重启后“固定”丢了')
  bar = await openAffair(again, affairId)
  assert(
    (await bar.getByLabel('统筹指定算力位').inputValue()) === 'local/claude-code',
    '重启后交办的指定丢了',
  )
  await bar.getByLabel('统筹指定算力位').selectOption('')
  await again.waitForFunction(
    async (id) => !(await window.cclinkStudio.ownerDirectories.get(id)).agentPins,
    affairId,
  )
  await again.screenshot({ path: join(root, '5-after-restart-cleared.png') })
  step('5 重启后固定开关和交办指定都保留；改回“跟随 Bot 全局默认”后指定被清除')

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
