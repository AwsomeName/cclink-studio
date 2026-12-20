#!/usr/bin/env node
// Run with pnpm smoke:owner-profile-edit-real. Uses an isolated My Space and two real file writers.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { firstUse, makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-profile-edit-')
const session = await makeHome(root, 'profile-edit', { browserAutomationMode: 'legacy-cdp' })
let passed = false
try {
  const bin = join(root, 'bin')
  await mkdir(bin)
  await writeFile(
    join(bin, 'codex'),
    '#!' +
      process.execPath +
      '\n' +
      (await readFile(new URL('./fixtures/owner-identity-codex.cjs', import.meta.url), 'utf8')),
    { mode: 0o700 },
  )
  await writeFile(join(root, 'scenario.json'), JSON.stringify({ tidySmoke: true }))
  const env = { CODEX_HOME: root, PATH: bin + delimiter + process.env.PATH }
  const settingsFile = join(session.profile, 'settings.json')
  const setTestPermission = async (permissionMode) => {
    const initial = JSON.parse(await readFile(settingsFile, 'utf8'))
    await writeFile(settingsFile, JSON.stringify({ ...initial, permissionMode }))
  }
  await setTestPermission('full')
  let page = await session.launch(env)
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
    await contact.getByRole('button', { name: '资料测试的主页' }).click()
    await board().waitFor()
  }
  await page.reload()
  await openBoard()
  const settings = () => page.locator('[data-owner-settings="' + ownerId + '"]')
  const button = (name) => settings().getByRole('button', { name, exact: true })
  const saveProfile = () =>
    settings()
      .getByRole('region', { name: '编辑资料' })
      .getByRole('button', { name: '保存', exact: true })
  const editor = () => settings().getByRole('textbox', { name: '描述.md' })
  const openSettings = async () => {
    if (await settings().isVisible()) return
    await openBoard()
    await board().getByRole('button', { name: '设置', exact: true }).click()
    await settings().waitFor()
  }
  assert.equal(await board().locator('.own-people-bottom, [role=separator]').count(), 0)
  await board()
    .getByLabel('Bot 设置摘要')
    .getByText(/记忆 1/)
    .waitFor()
  const home = () => page.locator('[data-bot-home="' + ownerId + '"]')
  const switchTo = (name) => home().getByRole('button', { name, exact: true }).click()
  await switchTo('全局完全访问')
  await settings().getByText('当前生效 · Studio 全局完全访问').waitFor()
  const ask = () => settings().getByRole('radio', { name: /逐项确认/ })
  assert.ok(await ask().isDisabled())
  assert.ok(await ask().isChecked())
  assert.ok(
    await settings()
      .locator('[data-setting="confirmAfterExternalRead"]')
      .getByRole('checkbox')
      .isDisabled(),
  )
  await session.close()
  await setTestPermission('auto')
  page = await session.launch(env)
  await openBoard()
  const capture = async (name) => {
    if (process.env.BOT_HOME_SCREENS)
      await home().screenshot({
        path: join(process.env.BOT_HOME_SCREENS, name + '.png'),
        scale: 'css',
      })
  }
  await board().locator('[data-board-section=wait] [data-affair-card]').waitFor()
  await capture('board')
  await switchTo('逐项确认')
  await ask().waitFor()
  assert.ok(await ask().isEnabled())
  await capture('permissions')
  assert.ok(await ask().isChecked())
  console.log('✓ 全局完全访问覆盖期间锁定权限、切回后保留 Bot 档位')
  const originalTab = await page
    .getByRole('tab', { name: '资料测试', exact: true })
    .getAttribute('data-workbench-tab-id')
  await switchTo('管理')
  await button('停用').waitFor()
  await settings()
    .locator('[data-owner-sandbox]')
    .filter({ hasText: /启动成功|未能启动|不适用/ })
    .waitFor()
  await switchTo('设置')
  assert.equal(await settings().getByRole('navigation').getByRole('button').count(), 6)
  const contact = page.locator('[data-owner-contact="' + ownerId + '"]')
  await contact.click()
  const desk = page.locator('[data-owner-desk="' + ownerId + '"]')
  await desk.getByLabel('Bot 主聊天菜单').click()
  await desk.getByRole('button', { name: '资料测试 · 设置' }).click()
  assert.ok(originalTab)
  assert.equal(
    await page
      .getByRole('tab', { name: '资料测试', exact: true })
      .getAttribute('data-workbench-tab-id'),
    originalTab,
  )
  assert.equal(await page.locator('[role=tab][aria-label="资料测试 · 设置"]').count(), 0)
  await desk.getByLabel('Bot 主聊天菜单').click()
  await desk.getByRole('button', { name: '压缩当前上下文' }).waitFor()
  assert.ok(await desk.getByRole('button', { name: /新开原生会话/ }).isDisabled())
  await desk.getByRole('button', { name: /Bot 全局默认/ }).click()
  await page
    .locator('.settings-content[data-section="owner-defaults"]')
    .getByRole('heading', { name: 'Bot 全局默认' })
    .waitFor()
  await page.getByRole('button', { name: '返回工作台' }).click()
  await button('身份与职责').click()
  await editor().fill('应用内保存的描述')
  await button('保存描述').click()
  await settings().getByText('已保存', { exact: true }).waitFor()
  assert.equal(await readFile(file, 'utf8'), '应用内保存的描述')
  const switchWorkbenchTab = async () => {
    await page.locator('[data-home-tab]').first().click()
    await settings().waitFor({ state: 'hidden' })
    await openSettings()
    await button('身份与职责').click()
  }
  await editor().fill('我的草稿')
  await switchWorkbenchTab()
  await button('记忆').click()
  await button('身份与职责').click()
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

  await button('身份与职责').click()
  await button('编辑资料').click()
  await settings()
    .getByRole('combobox', { name: '类型' })
    .selectOption(role.roleId + '@' + role.version)
  await saveProfile().click()
  await saveProfile().waitFor({ state: 'hidden' })
  await settings()
    .getByText('类型 ' + role.label + ' · v' + role.version, { exact: true })
    .waitFor()
  await button('记忆').click()
  await settings().getByText('原稿放在蓝色文件夹').waitFor()
  await openBoard()
  await board()
    .locator('[data-affair-card="' + affairId + '"]')
    .waitFor()
  console.log('✓ 主页与设置复用同一标签、六个设置分组、沙箱探测、全局默认和无抽屉看板')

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
  page = await session.launch(env)
  await openBoard()
  await board()
    .locator('[data-affair-card="' + affairId + '"]')
    .waitFor()
  await openSettings()
  await button('记忆').click()
  await settings().getByText('原稿放在蓝色文件夹').waitFor()
  await button('身份与职责').click()
  await page.waitForFunction(
    () => document.querySelector('.own-people-desc')?.value === '确认保留的本地版本',
  )
  await button('身份与职责').click()
  await button('编辑资料').click()
  assert.equal(
    await settings().getByRole('combobox', { name: '类型' }).inputValue(),
    role.roleId + '@' + role.version,
  )
  console.log('✓ 重启后保留角色版本、原实例记忆、描述与交办')
  await settings()
    .getByRole('combobox', { name: '类型' })
    .selectOption(firstRole.roleId + '@' + firstRole.version)
  await saveProfile().click()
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
  const foreignPath = join(session.home, '另一个项目')
  await mkdir(foreignPath)
  await session.pickDirectory(foreignPath)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator('.project-strip-item[data-project-path="' + foreignPath + '"][aria-current="page"]')
    .first()
    .waitFor()
  const foreign = await page.evaluate(
    async (path) =>
      (
        await window.cclinkStudio.ownerProfiles.create({
          name: '外项目员',
          duty: '',
          roleRef: null,
          avatar: { glyph: '外', color: 'blue' },
          level: 'ask',
          workspaceHome: { kind: 'local', path },
        })
      ).id,
    foreignPath,
  )
  await page
    .locator('.project-strip-item[data-project-path="' + space + '"]')
    .first()
    .click()
  await page
    .locator('.project-strip-item[data-project-path="' + space + '"][aria-current="page"]')
    .first()
    .waitFor()
  await openSettings()
  await button('记忆').click()
  const memory = () => page.evaluate((id) => window.cclinkStudio.ownerMemory.list(id), ownerId)
  for (const text of ['先写摘要', '先列摘要']) {
    await settings().getByLabel('新规则').fill(text)
    await button('确认新增并生效').click()
    await settings().getByText(text, { exact: true }).waitFor()
  }
  await button('整理').click()
  await button('全部拒绝').waitFor({ timeout: 60000 })
  assert.equal((await memory()).length, 3)
  await button('全部拒绝').click()
  assert.equal((await memory()).length, 3)
  await button('整理').click()
  await button('全部接受').click({ timeout: 60000 })
  await settings().getByText('交付时先列摘要', { exact: true }).waitFor()
  assert.deepEqual(
    (await memory()).map((e) => e.text),
    ['原稿放在蓝色文件夹', '交付时先列摘要'],
  )
  const savedSettings = {
    runtimeOverride: {
      desk: 'local/codex',
      researchFirst: 'local/claude-code',
      researchFixed: true,
    },
    affairOverride: { webLimit: 7, writableSubdirs: ['草稿'] },
    doNotDisturb: true,
    confirmAfterExternalRead: true,
  }
  await page.evaluate(
    async ({ ownerId, savedSettings }) => {
      const { runtimeOverride, affairOverride, ...switches } = savedSettings
      for (const [key, value] of Object.entries({
        ...runtimeOverride,
        ...affairOverride,
        ...switches,
      }))
        await window.cclinkStudio.ownerProfiles.setSetting(ownerId, { key, value })
    },
    { ownerId, savedSettings },
  )
  await switchTo('管理')
  await button('删除 Bot…').click()
  await settings().getByRole('heading', { name: '批量改派向导' }).waitFor()
  assert.equal(
    (await page.evaluate((id) => window.cclinkStudio.ownerProfiles.delete(id, true), ownerId))
      .status,
    'blocked',
  )
  await button('关闭这件交办').click()
  await button('确认删除 Bot').waitFor()
  // A new blocker between the two confirmations must win in main.
  const other = await page.evaluate(
    async ({ ownerId, affairId, foreign }) => {
      const { ownerDirectories: d, ownerProfiles: p } = window.cclinkStudio
      const original = (await p.list()).items.find((item) => item.id === ownerId)
      const target = await p.create({ ...original, name: '接手员' })
      const disabled = await p.create({ ...original, name: '停用员' })
      await p.setStatus(disabled.id, 'disabled')
      const draft = await d.get(affairId)
      for (const title of ['改派甲', '改派乙'])
        await d.save(
          { ...draft, id: crypto.randomUUID(), title, closedAt: undefined, paused: null },
          0,
        )
      const blocked = await p.delete(ownerId, true)
      for (const denied of [foreign, disabled.id]) {
        const a = blocked.affairs[0]
        const error = await p.resolveBlocker(ownerId, a.id, a.revision, denied).then(
          () => '',
          (e) => String(e),
        )
        if (!error.includes('同项目启用')) throw Error('未拦截无效改派：' + error)
      }
      return target.id
    },
    { ownerId, affairId, foreign },
  )
  await button('确认删除 Bot').click()
  await settings().getByRole('heading', { name: '批量改派向导' }).waitFor()
  assert.deepEqual(await settings().getByLabel('接手 Bot').locator('option').allTextContents(), [
    '接手员',
  ])
  await button('全部改派').click()
  await button('确认删除 Bot').click()
  await page.locator('.bot-recycle > button').click()
  const archive = page.getByRole('region', { name: '已删除 Bot' })
  await archive.getByRole('button', { name: '查看主聊天归档' }).click()
  await archive.getByRole('heading', { name: '主聊天 · 只读归档' }).waitFor()
  assert.equal(await page.locator('[data-owner-contact="' + ownerId + '"]').count(), 0)
  const summary = await page.evaluate(
    async ({ ownerId, other }) => {
      const api = window.cclinkStudio
      const items = (await api.ownerDirectories.list()).items
      return {
        signed: (await api.ownerProfiles.list()).deletedNames[ownerId],
        closed: items.filter((a) => a.closedAt && a.ownerId === ownerId).length,
        assigned: items.filter((a) => a.ownerId === other).length,
        slot: await api.ownerResearch.selectAgent('research', 'local/codex', ownerId),
        deskBlocked: await api.ownerProfiles.deskRuntime(ownerId).then(
          () => false,
          (e) => String(e).includes('Bot 不存在'),
        ),
        memoryBlocked: await api.ownerMemory.list(ownerId).then(
          () => false,
          () => true,
        ),
      }
    },
    { ownerId, other },
  )
  assert.deepEqual(summary, {
    signed: '资料测试',
    closed: 1,
    assigned: 2,
    slot: { ok: false, error: 'Bot 不存在' },
    deskBlocked: true,
    memoryBlocked: true,
  })
  const archiveSnapshot = await page.evaluate(
    async ({ space, ownerId }) => {
      const api = window.cclinkStudio
      const owner = 'local:' + (await api.identity.getLocalIdentity()).localId
      const snapshot = await api.workspaceState.get(space, owner)
      return snapshot.sections.agentConversations?.conversations['owner-desk-' + ownerId]
    },
    { space, ownerId },
  )
  assert.ok(archiveSnapshot.archivedAt && archiveSnapshot.messages.length)
  await page.locator('.status-bar-running-work .work-pending').waitFor({ state: 'detached' })
  assert.equal(await page.getByRole('tab', { name: '资料测试 · 设置', exact: true }).count(), 0)
  assert.equal(await page.getByRole('tab', { name: '资料测试', exact: true }).count(), 0)
  const nav = page.locator('[data-project-nav-button]:not([aria-pressed=true])')
  await page.locator('[data-owner-contact="' + other + '"]').waitFor()
  assert.equal(await page.locator('[data-owner-contact="' + ownerId + '"]').count(), 0)
  if (await nav.isVisible()) await nav.click()
  await page.getByRole('button', { name: '交办', exact: true }).click()
  const done = page.locator('[data-handoff-group=done]')
  await done.getByRole('button', { expanded: false }).click()
  const historyRow = done.locator('[data-owner-row="' + affairId + '"]')
  await historyRow.getByText(/已关闭/).waitFor()
  await historyRow.locator('.own-tree-name').click()
  await page
    .getByRole('article', { name: '历史交办' })
    .getByText('已关闭 · 已删除的 Bot：资料测试')
    .waitFor()
  assert.equal(
    await page
      .locator('#project-sessions .dock-session-title')
      .filter({ hasText: '资料测试' })
      .count(),
    0,
  )
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  await session.close()
  page = await session.launch(env)
  await page.evaluate(async (id) => {
    if (!(await window.cclinkStudio.ownerProfiles.deleted()).some((p) => p.id === id))
      throw Error('归档丢失')
  }, ownerId)
  // Enter the restore surface even after a cold start.
  const coldNav = page.locator('[data-project-nav-button]:not([aria-pressed=true])')
  if (await coldNav.isVisible()) await coldNav.click()
  await page.getByRole('button', { name: 'Bot', exact: true }).click()
  const peer = page.locator('[data-owner-contact="' + other + '"]')
  await peer.click()
  await page
    .locator('[data-owner-desk="' + other + '"]')
    .getByLabel('Bot 主聊天菜单')
    .click()
  await page
    .locator('[data-owner-desk="' + other + '"]')
    .getByRole('button', { name: /Bot 全局默认/ })
    .click()
  await page
    .getByRole('region', { name: '已删除 Bot' })
    .getByRole('button', { name: '恢复 Bot' })
    .click()
  await page.waitForFunction(
    async (id) => (await window.cclinkStudio.ownerProfiles.list()).items.some((p) => p.id === id),
    ownerId,
  )
  await settings().waitFor()
  await button('记忆').click()
  await settings().getByText('交付时先列摘要', { exact: true }).waitFor()
  assert.equal(await readFile(file, 'utf8'), '确认保留的本地版本')
  assert.equal((await memory())[1].text, '交付时先列摘要')
  const restored = await page.evaluate(async (id) => {
    const { runtimeOverride, affairOverride, doNotDisturb, confirmAfterExternalRead } = (
      await window.cclinkStudio.ownerProfiles.list()
    ).items.find((p) => p.id === id)
    return { runtimeOverride, affairOverride, doNotDisturb, confirmAfterExternalRead }
  }, ownerId)
  assert.deepEqual(restored, savedSettings)
  await button('提醒').click()
  const quiet = settings().locator('[data-setting="doNotDisturb"]')
  assert.equal(await quiet.getByRole('checkbox').isChecked(), true)
  await quiet.getByText('已覆写', { exact: true }).waitFor()
  await quiet.getByRole('button', { name: '恢复继承' }).click()
  await quiet.getByText(/继承全局/).waitFor()
  console.log('✓ 归档期间拒绝主聊天与交办算力选择，冷启动恢复后保留各类覆写与免打扰，可恢复继承')
  console.log(
    '✓ 手动规则与无工具整理、拒绝与接受、关闭和批量改派、二次确认重检、删除归档与冷启动恢复',
  )
  passed = true
} catch (e) {
  await session.fail(e)
} finally {
  await session.close()
  if (passed) await rm(root, { recursive: true, force: true })
}
