#!/usr/bin/env node
// Run with pnpm smoke:owner-profile-edit-real. Uses an isolated My Space and two real file writers.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { firstUse, makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-profile-edit-')
const session = await makeHome(root, 'profile-edit')
let passed = false
try {
  let page = await session.launch()
  const space = await firstUse(session)
  const { ownerId, affairId, role, firstRole } = await page.evaluate(async () => {
    const { ownerProfiles, ownerMemory, ownerDirectories, agent } = window.cclinkStudio
    const roles = (await agent.listRoles()).filter((r) => !r.archived)
    const ref = (r) => ({ roleId: r.roleId, version: r.version })
    const p = await ownerProfiles.create({
      name: '资料测试',
      duty: '整理原稿',
      avatar: { glyph: '稿', color: 'blue' },
      workspaceHome: { kind: 'personal' },
      level: 'ask',
      roleRef: ref(roles[0]),
    })
    const affair = await ownerDirectories.save(
      {
        id: crypto.randomUUID(),
        ownerId: p.id,
        title: '保留原稿交办',
        goal: '整理原稿',
        sources: [],
        confirmed: false,
        updated: Date.now(),
        attempt: null,
        run: null,
        issue: '',
        method: null,
        result: null,
        research: { phase: 'draft', plan: null, docs: [], report: null, chat: [], log: [] },
      },
      0,
    )
    await ownerMemory.propose(p.id, {
      kind: 'fact',
      text: '原稿放在蓝色文件夹',
      trust: 'user',
      source: { affairId: affair.id, note: '原稿交接' },
    })
    return { ownerId: p.id, affairId: affair.id, role: roles[1], firstRole: roles[0] }
  })
  const file = join(space, 'Owner', '资料测试', '描述.md')
  const board = () => page.locator('[data-owner-board="' + ownerId + '"]')
  const openBoard = async () => {
    if (await board().isVisible()) return
    const contact = page.locator('[data-owner-contact="' + ownerId + '"]')
    if (!(await contact.isVisible())) {
      const nav = page.locator('[data-project-nav-button]:not([aria-pressed=true])')
      if (await nav.isVisible()) await nav.click()
      await page.getByRole('button', { name: 'Bot', exact: true }).click()
    }
    await contact.hover()
    await contact.getByRole('button', { name: '看资料测试的看板' }).click()
    await board().waitFor()
  }
  await page.reload()
  await openBoard()
  const button = (name) => board().getByRole('button', { name, exact: true })
  const tab = (name) => board().getByRole('tab', { name, exact: true })
  const editor = () => board().getByRole('textbox', { name: '描述.md' })
  await tab('描述').click()
  await editor().fill('应用内保存的描述')
  await button('保存描述').click()
  await board().getByText('已保存', { exact: true }).waitFor()
  assert.equal(await readFile(file, 'utf8'), '应用内保存的描述')
  const switchWorkbenchTab = async () => {
    await page.locator('[data-home-tab]').first().click()
    await board().waitFor({ state: 'hidden' })
    await openBoard()
    await tab('描述').click()
  }
  await editor().fill('我的草稿')
  await switchWorkbenchTab()
  await tab('记忆').click()
  await tab('描述').click()
  assert.equal(await editor().inputValue(), '我的草稿')
  await writeFile(file, '外部版本一')
  await button('保存描述').click()
  await button('载入外部版本').waitFor()
  await switchWorkbenchTab()
  const external = board().getByRole('textbox', { name: '外部版本（只读）' })
  assert.equal(await external.inputValue(), '外部版本一')
  assert.equal(await external.isEditable(), false)
  assert.match(await board().getByRole('alert').innerText(), /文件已被外部修改/)
  assert.equal(await readFile(file, 'utf8'), '外部版本一')
  assert.equal(await editor().inputValue(), '我的草稿')
  await button('载入外部版本').click()
  await page.waitForFunction(
    () => document.querySelector('.own-people-desc')?.value === '外部版本一',
  )
  await editor().fill('确认保留的本地版本')
  await writeFile(file, '外部版本二')
  await button('保存描述').click()
  await button('覆盖').waitFor()
  await writeFile(file, '外部版本三')
  await button('覆盖').click()
  await board().getByText('外部版本再次变化，请重新选择。').waitFor()
  assert.equal(await external.inputValue(), '外部版本三')
  assert.equal(await readFile(file, 'utf8'), '外部版本三')
  await button('覆盖').click()
  await board().getByText('已保存', { exact: true }).waitFor()
  assert.equal(await readFile(file, 'utf8'), '确认保留的本地版本')
  console.log('✓ 保存并核对磁盘，保留未保存草稿，载入外部版本，连续冲突后显式覆盖')

  await button('编辑资料').click()
  await board()
    .getByRole('combobox', { name: '类型' })
    .selectOption(role.roleId + '@' + role.version)
  await button('保存').click()
  await button('保存').waitFor({ state: 'hidden' })
  await board()
    .getByRole('heading', { level: 1 })
    .getByText(role.label + ' · v' + role.version, { exact: true })
    .waitFor()
  await tab('记忆').click()
  await board().getByText('原稿放在蓝色文件夹').waitFor()
  await board()
    .locator('[data-affair-card="' + affairId + '"]')
    .waitFor()
  const sash = () => board().getByRole('separator', { name: '调整记忆与描述面板高度' })
  const pixels = () =>
    board()
      .locator('.own-people-bottom')
      .evaluate((el) => el.offsetHeight)
  assert.equal(await pixels(), 220)
  const move = async (dy) => {
    const b = await sash().boundingBox()
    const x = b.x + b.width / 2,
      y = b.y + b.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + dy, { steps: 8 })
    await page.mouse.up()
  }
  const grip = await sash().boundingBox()
  const x = grip.x + grip.width / 2,
    y = grip.y + grip.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y - 24, { steps: 4 })
  assert.equal(await pixels(), 244)
  // Cancel the real captured gesture before pointer-up delivers its last position.
  await sash().dispatchEvent('pointercancel', {
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
  })
  await page.mouse.up()
  assert.equal(await pixels(), 220)
  await move(2000)
  assert.equal(await pixels(), 120)
  await move(-2000)
  assert.equal(await pixels(), Number(await sash().getAttribute('aria-valuemax')))
  assert.ok(
    await board()
      .locator('.own-people-top')
      .evaluate((el) => el.offsetHeight >= 120),
  )
  await sash().dblclick()
  assert.equal(await pixels(), 220)
  await move(-48)
  assert.equal(await pixels(), 268)
  await sash().press('ArrowDown')
  assert.equal(await pixels(), 256)
  await sash().press('ArrowUp')
  assert.equal(await pixels(), 268)
  console.log('✓ 鼠标拖动及上下限、双击复原、键盘微调')

  // Start cold with trusted native sessions on disk and a broken optional local role registry.
  await session.close()
  const registry = join(session.profile, 'agent-roles')
  await mkdir(registry, { recursive: true })
  await writeFile(join(registry, 'roles.json'), 'invalid JSON')
  const runtime = join(session.profile, 'agent-runtime')
  await mkdir(runtime, { recursive: true })
  const stateFile = join(runtime, 'state.json')
  const deskId = 'owner-desk-' + ownerId
  const prefix = 'owner-' + affairId + '-'
  const unrelated = ['unrelated-chat', prefix + 'a']
  const sessions = [deskId, prefix + 'main', prefix + 'chat', ...unrelated].map(
    (conversationId) => ({
      conversationId,
      sessionId: 'native-' + conversationId,
      compatibilityFingerprint: 'a'.repeat(64),
      workspaceKey: space,
      runtimeBindingKey: 'local:codex',
      updatedAt: Date.now(),
    }),
  )
  await writeFile(stateFile, JSON.stringify({ schemaVersion: 1, runs: [], sessions }))
  page = await session.launch()
  await openBoard()
  assert.equal(await pixels(), 268)
  await tab('记忆').click()
  await board().getByText('原稿放在蓝色文件夹').waitFor()
  await board()
    .locator('[data-affair-card="' + affairId + '"]')
    .waitFor()
  await tab('描述').click()
  await page.waitForFunction(
    () => document.querySelector('.own-people-desc')?.value === '确认保留的本地版本',
  )
  await button('编辑资料').click()
  assert.equal(
    await board().getByRole('combobox', { name: '类型' }).inputValue(),
    role.roleId + '@' + role.version,
  )
  console.log('✓ 重启后保留角色版本、原实例记忆、描述、交办与项目面板高度')
  await board()
    .getByRole('combobox', { name: '类型' })
    .selectOption(firstRole.roleId + '@' + firstRole.version)
  await button('保存').click()
  await board()
    .getByRole('heading', { level: 1 })
    .getByText(firstRole.label + ' · v' + firstRole.version, { exact: true })
    .waitFor()
  const persisted = JSON.parse(await readFile(stateFile, 'utf8'))
  assert.deepEqual(
    persisted.sessions.map((record) => record.conversationId).sort(),
    unrelated.sort(),
  )
  console.log(
    '✓ 角色注册表不可用时仍能切换内置角色，冷启动的主聊天和协调会话已从磁盘清除，保留执行及其他会话',
  )
  passed = true
} catch (e) {
  await session.fail(e)
} finally {
  await session.close()
  if (passed) await rm(root, { recursive: true, force: true })
}
