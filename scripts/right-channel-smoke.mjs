#!/usr/bin/env node
// Project Bot navigation, single desk header and a pre-0048 title, in an isolated Electron profile.
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-right-channel-smoke-')
const s = await makeHome(root, 'channel')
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
  let page = await s.launch()
  await firstUse(s)
  const workspace = page.locator('.agent-workspace').first()
  const list = page.locator('.own-bot-list')
  const nav = page.locator('[data-project-nav-button]')
  async function openBots() {
    const list = page.locator('.own-bot-list')
    const nav = page.locator('[data-project-nav-button]')
    if (await list.isVisible()) return
    if ((await nav.getAttribute('aria-pressed')) !== 'true') await nav.click()
    await page.getByRole('button', { name: 'Bot', exact: true }).click()
    await list.waitFor()
  }
  assert(
    !(await page.locator('.app-topbar-bot, [data-agent-channel-button]').count()),
    '顶栏仍有 Bot 或频道切换',
  )
  await openBots()
  await list.getByText('本项目还没有 Bot。').waitFor()
  await list.getByRole('button', { name: '新建 Bot' }).click()
  const desk = workspace.locator('[data-owner-desk]')
  await desk.waitFor()
  const header = desk.locator('[data-agent-landmark="header"]')
  await header.getByText('小研', { exact: true }).waitFor()
  assert(
    (await header.count()) === 1 && !(await desk.locator('.conversation-edit-title').count()),
    '主聊天仍有标准标题栏或编辑入口',
  )
  await header.getByText('空闲', { exact: true }).waitFor()
  await header.getByText(/所在项目：我的空间/).waitFor()
  await header.getByLabel('Bot 主聊天菜单').click()
  await header.locator('.own-desk-menu span[title]').waitFor()
  assert(
    (await header.locator('.own-desk-menu span[title]').innerText()).trim(),
    '运行状态没有标签',
  )
  await header.getByRole('button', { name: '复制完整诊断日志' }).click({ trial: true })
  assert(!(await header.getByText('历史备注').count()), '默认标题被当成历史备注')
  await shot('1-bot-header')
  step('项目左栏新建 Bot，主聊天显示单层只读头部，菜单保留诊断')

  await page.locator('.app-topbar-conversation-list').click()
  const sessions = workspace.getByRole('navigation', { name: '会话列表' })
  await sessions.waitFor()
  assert(
    !(await sessions.locator('[data-conversation-id^="owner-"]').count()),
    '会话列表含 Bot 主聊天',
  )
  assert(!(await workspace.locator('[data-owner-contact]').count()), '右栏仍有 Bot 列表')
  await page.locator('.app-topbar-new').click()
  await workspace.locator('.conversation-edit-title').waitFor()
  step('会话列表排除 Bot 主聊天，顶栏新建仍打开普通会话')

  const oldId = await page.evaluate(async () => {
    const api = window.cclinkStudio
    const profile = await api.ownerProfiles.create({
      workspaceHome: { kind: 'personal' },
      name: '历史 Bot',
      avatar: { glyph: '研', color: 'blue' },
      roleRef: null,
      duty: '',
      level: 'ask',
    })
    if ('error' in profile) throw Error(profile.error)
    const owner = 'local:' + (await api.identity.getLocalIdentity()).localId
    const key = 'owner-desk-' + profile.id
    const global = (await api.workspaceState.get(null, owner)).sections.agentConversations
    const seeded = {
      id: key,
      title: '主管',
      annotation: '保留原备注',
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      scope: { kind: 'all' },
      mountedResources: [],
      runtime: { workspaceRef: { kind: 'global' } },
    }
    const result = await api.workspaceState.setSection(
      null,
      'agentConversations',
      {
        schemaVersion: 2,
        ...global,
        conversations: { ...global?.conversations, [key]: seeded },
        activeConversationId: key,
        conversationOrder: [...(global?.conversationOrder ?? []), key],
      },
      owner,
    )
    if (!result.success) throw Error(result.error)
    return profile.id
  })
  await nav.click()
  await openBots()
  await list.locator('[data-owner-contact="' + oldId + '"]').click()
  await header.getByText('历史 Bot', { exact: true }).waitFor()
  assert(!(await header.getByText('主管', { exact: true }).isVisible()), '历史标题出现在主聊天头部')
  await header.getByLabel('Bot 主聊天菜单').click()
  await header.getByText('历史备注').waitFor()
  await header.getByText('主管', { exact: true }).waitFor()
  await header.getByText('保留原备注').waitFor()
  await header.getByLabel('Bot 主聊天菜单').click()
  await header.getByRole('button', { name: '看板' }).click()
  const board = page.locator('[data-owner-board]')
  await board.getByRole('button', { name: '编辑资料' }).click()
  await page.getByLabel('Bot 名字').fill('改名后的 Bot')
  // Record even a brief removal of the already verified Bot row during the profile refresh.
  await list.evaluate((el, id) => {
    const selector = '[data-owner-contact="' + id + '"]'
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.removedNodes) {
          if (node instanceof Element && (node.matches(selector) || node.querySelector(selector)))
            el.dataset.lostVerifiedBot = 'true'
        }
    })
    observer.observe(el, { subtree: true, childList: true })
  }, oldId)
  await board.getByRole('button', { name: '保存' }).click()
  await header.getByText('改名后的 Bot', { exact: true }).waitFor()
  await header.getByLabel('Bot 主聊天菜单').click()
  await header.getByText('主管', { exact: true }).waitFor()
  await header.getByLabel('Bot 主聊天菜单').click()
  await list
    .locator('[data-owner-contact="' + oldId + '"]')
    .getByText('改名后的 Bot', { exact: true })
    .waitFor()
  assert(!(await list.getAttribute('data-lost-verified-bot')), '同一项目更新档案时 Bot 行闪烁')
  await shot('2-historical-note')
  step('升级旧 global 主聊天后标题和备注在菜单中可读，看板改名只更新 Bot 名')

  await page.evaluate(async (ownerId) => {
    await window.cclinkStudio.ownerDirectories.save(
      {
        id: crypto.randomUUID(),
        ownerId,
        title: '等待确认',
        goal: '确认资料',
        updated: Date.now(),
        sources: [],
        confirmed: false,
        attempt: null,
        run: null,
        issue: '待用户处理',
        research: { phase: 'error', plan: null, report: null, chat: [], docs: [], log: [] },
        result: null,
        method: null,
      },
      0,
    )
  }, oldId)
  await nav.click()
  await page.getByRole('button', { name: '交办', exact: true }).click()
  await page.getByRole('button', { name: '刷新交办' }).click()
  await nav.click()
  const botEntry = page.getByRole('button', { name: 'Bot', exact: true })
  await botEntry.getByRole('status', { name: '本项目 1 件交办卡住，等你处理' }).waitFor()
  await botEntry.click()
  const blockedBot = list.locator('[data-owner-contact="' + oldId + '"]')
  await blockedBot.click()
  await header.getByText('等你处理', { exact: true }).waitFor()
  const asks = desk.locator('.own-desk-asks-head')
  if ((await asks.getAttribute('aria-expanded')) !== 'true') await asks.click()
  await desk.locator('.own-desk-ask-title').filter({ hasText: '等待确认' }).click()
  await page.locator('.owner-host-tab .own-affair-page').waitFor()
  await header.getByText('改名后的 Bot', { exact: true }).waitFor()
  await header.getByRole('button', { name: '看板' }).click()
  await board.getByText('等你处理', { exact: true }).waitFor()
  await board.getByRole('button', { name: '停用', exact: true }).click()
  await board.locator('[data-bot-state=disabled]').waitFor()
  await header.locator('[data-bot-state=disabled]').waitFor()
  await blockedBot.getByText('已停用', { exact: true }).waitFor()
  await blockedBot.getByLabel('1 件卡住，等你处理').waitFor()
  await nav.click()
  await botEntry.getByRole('status', { name: '本项目 1 件交办卡住，等你处理' }).waitFor()
  await page.getByRole('button', { name: '交办', exact: true }).getByRole('status').waitFor()
  step('找你的事只打开交办页，停用 Bot 后三处状态一致，卡住红点保留')
  const total = page.locator('[data-employee-status]').getByText('卡住等处理：1')
  await total.click()
  await page
    .getByRole('group', { name: '交办范围' })
    .getByRole('button', { name: '全部', exact: true, pressed: true })
    .waitFor()
  await page.locator('[data-all-affair]').getByText('等待确认').waitFor()
  const path = join(s.home, '本地项目')
  await mkdir(path)
  await s.pickDirectory(path)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator(`.project-strip-item[data-project-path="${path}"][aria-current="page"]`)
    .waitFor()
  await openBots()
  await list.getByText('本项目还没有 Bot。').waitFor()
  await list.getByRole('button', { name: '新建 Bot' }).click()
  await desk.waitFor()
  const botName = await desk.locator('.own-desk-who b').innerText()
  await page.locator('.app-topbar-new').click()
  await workspace.locator('.conversation-edit-title').waitFor()
  await page.locator('[data-home-tab]').first().click()
  const recent = page
    .locator('.workspace-home section')
    .filter({ has: page.getByRole('heading', { name: '最近会话' }) })
  await recent.getByRole('button').first().waitFor()
  assert(!(await recent.innerText()).includes(botName + ' · 主聊天'), '项目首页列出了 Bot 主聊天')
  step('项目首页最近会话保留普通对话，排除本项目 Bot 主聊天')
  if ((await nav.getAttribute('aria-pressed')) !== 'true') await nav.click()
  await botEntry.waitFor()
  assert(!(await botEntry.getByRole('status').count()), '另一个项目的交办计入了 Bot 红点')
  await total.waitFor()
  await total.click()
  await page
    .getByRole('group', { name: '交办范围' })
    .getByRole('button', { name: '全部', exact: true, pressed: true })
    .waitFor()
  await page.locator('[data-all-affair]').getByText('等待确认').waitFor()
  await page.getByRole('button', { name: '切到「我的空间」', exact: true }).click()
  await page
    .getByRole('button', { name: '我的空间', exact: true })
    .and(page.locator('[aria-current="page"]'))
    .waitFor()
  await page.locator(`.project-strip-item[data-project-path="${path}"]`).click()
  await page
    .locator(`.project-strip-item[data-project-path="${path}"][aria-current="page"]`)
    .waitFor()
  step('当前项目有或没有卡住交办，状态栏均打开全部交办，可切到归属项目')
  await openBots()
  const offline = path + '-offline'
  await rename(path, offline)
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await list.getByText(/项目目录不可用/).waitFor()
    assert(
      await list.getByRole('button', { name: '新建 Bot' }).isDisabled(),
      '项目失效后仍可新建 Bot',
    )
  } finally {
    await rename(offline, path)
  }
  step('项目目录失效后保留 Bot 面板，说明原因并禁用新建')

  await page.evaluate(async () => {
    const api = window.cclinkStudio.workspaceState
    const global = (await api.get(null, null)).sections.projectStrip
    const ref = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'offline-smoke',
      workspaceId: 'smoke',
      path: '/smoke',
      label: '远程测试项目',
    }
    const result = await api.setSection(
      null,
      'projectStrip',
      { ...global, version: 3, openRemoteWorkspaceRefs: [ref] },
      null,
    )
    if (!result.success) throw Error(result.error)
  })
  await s.close()
  page = await s.launch()
  const remote = page.getByRole('button', { name: '远程测试项目', exact: true })
  await remote.click()
  await page
    .locator('[data-workspace-key="codexhost://offline-smoke/smoke"][aria-current="page"]')
    .waitFor()
  await openBots()
  const remotePanel = page.locator('.own-bot-list')
  await remotePanel.getByText(/远程项目暂不支持运行本地 Bot/).waitFor()
  assert(
    await remotePanel.getByRole('button', { name: '新建 Bot' }).isDisabled(),
    '远程仍可新建本地 Bot',
  )
  assert(!(await remotePanel.locator('[data-owner-contact]').count()), '远程项目列出了本机 Bot')
  step('打开离线 CodexHost 项目，仍可进入 Bot 面板查看原因，新建保持禁用')

  await page.locator('[data-project-nav-button]').click()
  await page.getByRole('button', { name: '交办', exact: true }).click()
  const handoffs = page.locator('.own-exec-tree')
  await handoffs.getByRole('button', { name: '全部', exact: true }).click()
  await handoffs.locator('[data-select-affair]').first().click({ button: 'right' })
  const send = page.getByRole('menuitem', { name: '发送到当前会话（1 件交办）' })
  await send.waitFor()
  assert(await send.isDisabled(), '远程项目仍能挂载本地交办')
  assert((await send.getAttribute('title')) === '远程会话暂不支持挂载本地交办引用', '禁用原因不符')
  step('远程项目在交办「全部」右键可见禁用原因')

  await writeFile(join(root, 'result.json'), JSON.stringify({ ok: true, observed }, null, 2))
  console.log(JSON.stringify({ ok: true, root }))
  await s.close()
  if (!process.env.KEEP_SMOKE) await rm(root, { recursive: true, force: true })
} catch (error) {
  await writeFile(
    join(root, 'result.json'),
    JSON.stringify({ ok: false, error: String(error), observed }, null, 2),
  )
  await s.fail(error).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: String(error), root }))
  process.exitCode = 1
}
