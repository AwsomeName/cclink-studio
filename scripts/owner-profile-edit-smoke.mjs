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
  const settings = () => page.locator('[data-owner-settings="' + ownerId + '"]')
  const button = (name) => settings().getByRole('button', { name, exact: true })
  const editor = () => settings().getByRole('textbox', { name: '描述.md' })
  const openSettings = async () => {
    if (await settings().isVisible()) return
    await openBoard()
    await board().getByRole('button', { name: '资料测试 · 设置' }).click()
    await settings().waitFor()
  }
  assert.equal(await board().locator('.own-people-bottom, [role=separator]').count(), 0)
  await board()
    .getByLabel('Bot 设置摘要')
    .getByText(/记忆 1/)
    .waitFor()
  await board().getByLabel('看板更多操作').click()
  await board().getByRole('button', { name: '停用', exact: true }).waitFor()
  await board().getByLabel('看板更多操作').click()
  await openSettings()
  assert.equal(await settings().getByRole('navigation').getByRole('button').count(), 10)
  await settings()
    .locator('[data-owner-sandbox]')
    .filter({ hasText: /启动成功|未能启动|不适用/ })
    .waitFor()
  const contact = page.locator('[data-owner-contact="' + ownerId + '"]')
  await contact.click()
  const desk = page.locator('[data-owner-desk="' + ownerId + '"]')
  await desk.getByRole('button', { name: '资料测试 · 设置' }).click()
  assert.equal(await page.locator('[role=tab][aria-label="资料测试 · 设置"]').count(), 1)
  await desk.getByLabel('Bot 主聊天菜单').click()
  await desk.getByRole('button', { name: '压缩当前上下文' }).waitFor()
  assert.ok(await desk.getByRole('button', { name: /新开原生会话/ }).isDisabled())
  await desk.getByRole('button', { name: /Bot 全局默认/ }).click()
  await page
    .locator('.settings-content[data-section="owner-defaults"]')
    .getByRole('heading', { name: 'Bot 全局默认' })
    .waitFor()
  await page.getByRole('button', { name: '返回工作台' }).click()
  await button('描述文件').click()
  await editor().fill('应用内保存的描述')
  await button('保存描述').click()
  await settings().getByText('已保存', { exact: true }).waitFor()
  assert.equal(await readFile(file, 'utf8'), '应用内保存的描述')
  const switchWorkbenchTab = async () => {
    await page.locator('[data-home-tab]').first().click()
    await settings().waitFor({ state: 'hidden' })
    await openSettings()
    await button('描述文件').click()
  }
  await editor().fill('我的草稿')
  await switchWorkbenchTab()
  await button('记忆').click()
  await button('描述文件').click()
  assert.equal(await editor().inputValue(), '我的草稿')
  await writeFile(file, '外部版本一')
  await button('保存描述').click()
  await button('载入外部版本').waitFor()
  await switchWorkbenchTab()
  const external = settings().getByRole('textbox', { name: '外部版本（只读）' })
  assert.equal(await external.inputValue(), '外部版本一')
  assert.equal(await external.isEditable(), false)
  assert.match(
    await settings().locator('.own-description-editor [role=alert]').first().innerText(),
    /文件已被外部修改/,
  )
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
  await settings().getByText('外部版本再次变化，请重新选择。').waitFor()
  assert.equal(await external.inputValue(), '外部版本三')
  assert.equal(await readFile(file, 'utf8'), '外部版本三')
  await button('覆盖').click()
  await settings().getByText('已保存', { exact: true }).waitFor()
  assert.equal(await readFile(file, 'utf8'), '确认保留的本地版本')
  console.log('✓ 保存并核对磁盘，保留未保存草稿，载入外部版本，连续冲突后显式覆盖')

  await button('基本身份').click()
  await button('编辑资料').click()
  await settings()
    .getByRole('combobox', { name: '类型' })
    .selectOption(role.roleId + '@' + role.version)
  await button('保存').click()
  await button('保存').waitFor({ state: 'hidden' })
  await settings()
    .getByText('类型 ' + role.label + ' · v' + role.version, { exact: true })
    .waitFor()
  await button('记忆').click()
  await settings().getByText('原稿放在蓝色文件夹').waitFor()
  await openBoard()
  await board()
    .locator('[data-affair-card="' + affairId + '"]')
    .waitFor()
  console.log('✓ 两处齿轮复用实例 Tab、九个分组、沙箱探测、全局默认和无抽屉看板')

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
  await board()
    .locator('[data-affair-card="' + affairId + '"]')
    .waitFor()
  await openSettings()
  await button('记忆').click()
  await settings().getByText('原稿放在蓝色文件夹').waitFor()
  await button('描述文件').click()
  await page.waitForFunction(
    () => document.querySelector('.own-people-desc')?.value === '确认保留的本地版本',
  )
  await button('基本身份').click()
  await button('编辑资料').click()
  assert.equal(
    await settings().getByRole('combobox', { name: '类型' }).inputValue(),
    role.roleId + '@' + role.version,
  )
  console.log('✓ 重启后保留角色版本、原实例记忆、描述与交办')
  await settings()
    .getByRole('combobox', { name: '类型' })
    .selectOption(firstRole.roleId + '@' + firstRole.version)
  await button('保存').click()
  await settings()
    .getByText('类型 ' + firstRole.label + ' · v' + firstRole.version, { exact: true })
    .waitFor()
  const persisted = JSON.parse(await readFile(stateFile, 'utf8'))
  assert.deepEqual(
    persisted.sessions.map((record) => record.conversationId).sort(),
    unrelated.sort(),
  )
  console.log(
    '✓ 角色注册表不可用时仍能切换内置角色，冷启动的主聊天和协调会话已从磁盘清除，保留执行及其他会话',
  )
  await page.evaluate(async (path) => {
    const api = window.cclinkStudio
    const owner = 'local:' + (await api.identity.getLocalIdentity()).localId
    const request = { workspaceKey: path, ownerKey: owner }
    const state = await api.workbenchTabs.getProjection(request)
    const legacy = {
      id: 'legacy-defaults',
      type: 'owner',
      title: 'Bot 设置',
      icon: '⚙',
      workspaceRef: { kind: 'local', path },
      ownerAffair: { home: 'settings' },
    }
    const result = await api.workbenchTabs.applyDelta({
      ...request,
      expectedRevision: state.revision,
      upserts: [legacy],
      removedTabIds: state.tabs.map((tab) => tab.id),
      orderedTabIds: [legacy.id],
      activeTabId: legacy.id,
    })
    if (!result.success) throw Error(result.error.message)
  }, space)
  await page.reload()
  await page
    .locator('.settings-content[data-section="owner-defaults"] [data-owner-runtimes]')
    .waitFor()
  await page.getByRole('button', { name: '返回工作台' }).click()
  assert.equal(await page.getByRole('tab', { name: 'Bot 设置', exact: true }).count(), 0)
  await page.locator('[data-home-tab][aria-selected=true]').waitFor({ state: 'attached' })
  await page.locator('.tiptap:visible').first().waitFor()
  await page.waitForFunction(async (path) => {
    const api = window.cclinkStudio
    const owner = 'local:' + (await api.identity.getLocalIdentity()).localId
    const state = await api.workbenchTabs.getProjection({ workspaceKey: path, ownerKey: owner })
    return (
      state.tabs.some((tab) => tab.id === state.activeTabId) &&
      !state.tabs.some((tab) => tab.ownerAffair?.home === 'settings')
    )
  }, space)
  console.log('✓ 从旧全局设置 Tab 恢复到 Studio 设置，返回工作台仍有活动 Tab')
  passed = true
} catch (e) {
  await session.fail(e)
} finally {
  await session.close()
  if (passed) await rm(root, { recursive: true, force: true })
}
