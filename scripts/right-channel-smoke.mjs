#!/usr/bin/env node
// Project Bot navigation, single desk header and a pre-0048 title, in an isolated Electron profile.
import assert from 'node:assert/strict'
import { openBotList } from './sidebar-entry-lib.mjs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-right-channel-smoke-')
const s = await makeHome(root, 'channel', { browserAutomationMode: 'legacy-cdp' })
const observed = []
const step = (name, detail = {}) => {
  observed.push({ name, ...detail })
  console.log('✓ ' + name)
}

const shot = (name) => s.page.screenshot({ path: join(root, name + '.png') })

try {
  let page = await s.launch()
  await firstUse(s, { disableAutomation: true })
  const workspace = page.locator('.agent-workspace').first()
  const list = page.locator('.own-bot-list')
  const nav = page.locator('[data-project-nav-button]')
  assert(
    !(await page.locator('[data-agent-channel-button]').count()),
    '顶栏仍有会话 | Bot 频道切换',
  )
  const topList = page.getByRole('button', { name: '主机 Bot', exact: true })
  const toolbar = page.locator('.app-topbar-right')
  for (const selector of [
    '[aria-label="主机 Bot"] + #host-bot-preview + .app-topbar-agent-actions',
    '.app-topbar-conversation-list + .app-topbar-conversation-current + .app-topbar-new',
    '.app-topbar-settings ~ .cclink-account-trigger',
    '.wx-entry',
  ]) {
    assert(await toolbar.locator(selector).isVisible(), '顶栏分组或按钮顺序错误 ' + selector)
  }
  const originalSize = await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].getContentSize(),
  )
  for (const width of [740, 900, 1100, originalSize[0]]) {
    await s.app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
      [width, originalSize[1]],
    )
    await page.waitForFunction((w) => innerWidth === w, width)
    assert(
      await toolbar.evaluate((bar) => {
        const buttons = Array.from(bar.querySelectorAll('button')).filter(
          (b) => b.getClientRects().length,
        )
        let last = bar.getBoundingClientRect().left
        return buttons.every((button) => {
          const { left, right, width, height } = button.getBoundingClientRect()
          const fits = left >= last && right <= innerWidth && width >= 24 && height >= 24
          last = right
          return fits
        })
      }),
      '顶栏按钮遮挡或超出窗口 ' + width,
    )
  }
  await toolbar.locator('.cclink-account-trigger').focus()
  await page.keyboard.press('Tab')
  assert(await topList.evaluate((el) => el === document.activeElement), '账号后应聚焦主机 Bot')
  step('微信、设置、账号在 Bot 和对话之前，键盘顺序一致，紧凑窗口下保持独立点击区域')
  await topList.click()
  await page.locator('#host-bot-preview').waitFor()
  assert.equal(await list.count(), 0)
  await page.keyboard.press('Escape')
  step('主机 Bot 仅打开 V2 说明')
  await openBotList(page)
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
  await header
    .locator('[data-bot-state="idle"]')
    .filter({ hasText: /^空闲$/ })
    .waitFor()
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
  const sessions = workspace.getByRole('navigation', { name: '项目会话列表' })
  await sessions.getByText('项目会话列表', { exact: true }).waitFor()
  assert(
    !(await sessions.locator('[data-conversation-id^="owner-"]').count()),
    '项目会话列表含 Bot 主聊天',
  )
  assert(!(await workspace.locator('[data-owner-contact]').count()), '右栏仍有 Bot 列表')
  await page.locator('.app-topbar-new').click()
  await workspace.locator('.conversation-edit-title').waitFor()
  step('项目会话列表排除 Bot 主聊天，顶栏新建仍打开普通会话')

  const chatButton = toolbar.locator('.app-topbar-conversation-current')
  const listButton = toolbar.locator('.app-topbar-conversation-list')
  for (const entry of [toolbar.locator('.app-topbar-settings'), toolbar.locator('.wx-entry')]) {
    for (const target of [chatButton, listButton]) {
      if ((await target.getAttribute('aria-pressed')) !== 'true') await target.click()
      const content =
        target === chatButton ? workspace.locator('.conversation-edit-title') : sessions
      await content.waitFor()
      await entry.click()
      if (await entry.evaluate((el) => el.classList.contains('app-topbar-settings'))) {
        // ADR 0094 gives Settings its own Agent. Return to the project before
        // checking the original conversation/list selection.
        await page.locator('.settings-nav-item').first().waitFor()
        await page.getByRole('button', { name: '返回工作台', exact: true }).click()
        await page.locator('.settings-nav-item').first().waitFor({ state: 'hidden' })
        await page.locator('#workspace-sidebar').waitFor()
        assert.equal(await page.locator('.bot-list').count(), 0)
        // The project restores chat mode. Reopen its transient list on demand.
        if ((await target.getAttribute('aria-pressed')) !== 'true') await target.click()
      } else {
        await content.waitFor({ state: 'hidden' })
        assert((await target.getAttribute('aria-pressed')) === 'false', '后台面板仍显示选中')
        await target.click()
      }
      await content.waitFor()
      assert((await target.getAttribute('aria-pressed')) === 'true', '返回时误收起原面板')
    }
    await chatButton.click()
  }
  step('从设置和微信直接返回对话或列表，保持目标面板展开')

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
  await openBotList(page)
  await list.locator('[data-owner-contact="' + oldId + '"]').click()
  await header.getByText('历史 Bot', { exact: true }).waitFor()
  assert(!(await header.getByText('主管', { exact: true }).isVisible()), '历史标题出现在主聊天头部')
  await header.getByLabel('Bot 主聊天菜单').click()
  await header.getByText('历史备注').waitFor()
  await header.getByText('主管', { exact: true }).waitFor()
  await header.getByText('保留原备注').waitFor()
  await header.getByLabel('Bot 主聊天菜单').click()
  await header.getByRole('button', { name: '主页' }).click()
  const board = page.locator('[data-owner-board]')
  await board.getByRole('button', { name: '设置', exact: true }).click()
  const settings = page.locator('[data-owner-settings]')
  await settings.getByRole('button', { name: '编辑资料' }).click()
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
  await settings
    .getByRole('region', { name: '编辑资料' })
    .getByRole('button', { name: '保存', exact: true })
    .click()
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
  step('升级旧 global 主聊天后标题和备注在菜单中可读，实例设置改名只更新 Bot 名')

  const delivery = await page.evaluate(async (ownerId) => {
    const api = window.cclinkStudio.ownerDirectories
    const id = crypto.randomUUID()
    const repo = 'example/notes'
    const a = await api.save(
      {
        id,
        ownerId,
        title: '证据简报',
        goal: '核验交付',
        sources: [],
        confirmed: false,
        updated: 1,
        attempt: null,
        run: null,
        issue: '',
        result: null,
        method: null,
        research: {
          phase: 'ready',
          plan: { scope: '说明', output: '简报', repos: [repo] },
          docs: [],
          report: null,
          log: [],
          chat: [],
        },
      },
      0,
    )
    const confirmed = await api.confirm(id, a.directory.revision)
    const sha = 'a'.repeat(40)
    const url = 'https://github.com/example/notes/blob/' + sha + '/README.md'
    confirmed.research.docs = [
      { repo, path: 'README.md', sha, url, at: 1, text: '核对过的交付依据' },
    ]
    confirmed.research.phase = 'done'
    confirmed.research.report = {
      conclusion: '# 证据简报',
      items: [{ repo, url, finding: '已核验', quote: '核对过的交付依据' }],
      gaps: [{ text: '第二来源', why: '未收录', required: true }],
    }
    const done = await api.save(confirmed, confirmed.directory.revision)
    if (done.directory.error) throw Error(done.directory.error)
    return id
  }, oldId)
  // Fixture calls IPC directly, so hydrate its saved record just as on startup.
  await nav.click()
  await page.getByRole('button', { name: '交办', exact: true }).click()
  await page.getByRole('button', { name: '刷新交办' }).click()
  await nav.click()
  await openBotList(page)
  const notice = desk
    .locator('[data-agent-landmark="timeline"] .agent-timeline-status')
    .filter({ hasText: '已交付' })
  await notice.getByRole('button', { name: '打开报告' }).waitFor()
  assert((await notice.count()) === 1, '交付回执重复')
  const deliveryCard = desk.locator('[data-desk-ask="' + delivery + '"]')
  await deliveryCard.getByRole('button', { name: '接受缺口并结束' }).waitFor()
  assert(
    !(await page.locator('.status-bar-running-work .work-pending').count()),
    '本项目交付重复提醒',
  )
  await notice.getByRole('button', { name: '打开报告' }).click()
  await page.locator('[data-owner-doc]').getByText('已核验', { exact: false }).first().waitFor()
  await deliveryCard.getByRole('button', { name: '接受缺口并结束' }).click()
  await deliveryCard.waitFor({ state: 'detached' })
  await notice.getByRole('button', { name: '打开报告' }).waitFor()
  step('交付回执可打开报告，接受缺口后卡片消失，历史回执保留')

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
  assert(!(await topList.getByRole('status').count()), '导航重复提醒')
  await openBotList(page)
  const blockedBot = list.locator('[data-owner-contact="' + oldId + '"]')
  await blockedBot.click()
  await header
    .locator('[data-bot-state=idle]')
    .filter({ hasText: /^空闲$/ })
    .waitFor()
  // Opening a report keeps its affair selected. Expand pending decisions for the whole Bot.
  await desk.getByRole('button', { name: '全部待决 · 1' }).click()
  await desk.getByRole('region', { name: '待决', exact: true }).waitFor()
  await desk.locator('.own-desk-ask-title').filter({ hasText: '等待确认' }).click()
  await page.locator('.owner-host-tab .own-affair-page').waitFor()
  await header.getByText('改名后的 Bot', { exact: true }).waitFor()
  await header.getByRole('button', { name: '主页' }).click()
  await board
    .locator('[data-bot-state=waiting]')
    .filter({ hasText: /^待决$/ })
    .waitFor()
  await board.getByRole('button', { name: '管理' }).click()
  const botPage = page.locator('[data-bot-home]')
  await botPage.getByRole('button', { name: '停用', exact: true }).click()
  await botPage.locator('[data-bot-state=disabled]').waitFor()
  await header.locator('[data-bot-state=disabled]').waitFor()
  await openBotList(page)
  await blockedBot.getByText('已停用', { exact: true }).waitFor()
  assert(!(await blockedBot.getByRole('status').count()), 'Bot 列表重复提醒')
  await nav.click()
  assert(!(await topList.getByRole('status').count()), '导航重复提醒')
  const total = page.getByRole('button', { name: /^后台工作 · 1 待决/ })
  assert(!(await total.count()), '底栏重复本项目事务')
  step('待决卡打开交办页，停用 Bot 后导航和底栏保持安静')
  const path = join(s.home, '本地项目')
  await mkdir(path)
  await s.pickDirectory(path)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator(`.project-strip-item[data-project-path="${path}"][aria-current="page"]`)
    .waitFor()
  await openBotList(page)
  await list.getByText('本项目还没有 Bot。').waitFor()
  await list.getByRole('button', { name: '新建 Bot' }).click()
  await desk.waitFor()
  const botName = await desk.locator('.own-desk-who b').innerText()
  await page.locator('.app-topbar-new').click()
  await workspace.locator('.conversation-edit-title').waitFor()
  await page.locator('[data-home-tab]').first().click()
  await page.getByRole('navigation', { name: '快速开工' }).waitFor()
  assert(!(await page.getByRole('heading', { name: '最近会话' }).count()), '项目首页仍列出最近会话')
  step('普通项目首页不重复左栏会话')
  if ((await nav.getAttribute('aria-pressed')) !== 'true') await nav.click()
  await topList.waitFor()
  assert(!(await topList.getByRole('status').count()), '另一个项目的交办计入了 Bot 红点')
  await page.getByRole('button', { name: '交办', exact: true }).click()
  const scope = page.getByRole('group', { name: '交办范围' })
  await scope.getByText('本项目交办 (0)').waitFor()
  assert.equal(
    await scope.getByRole('combobox', { name: '按 Bot' }).count(),
    0,
    '空交办不应显示 Bot 筛选',
  )
  await total.waitFor()
  await total.click()
  await scope.getByText('本项目交办 (0)').waitFor()
  await page.locator('[data-attention-affair]').filter({ hasText: '等待确认' }).waitFor()
  await page.locator('[data-attention-affair]').filter({ hasText: '等待确认' }).click()
  await page.locator('.own-affair-page').getByText('等待确认', { exact: true }).first().waitFor()
  await page
    .getByRole('button', { name: '我的空间', exact: true })
    .and(page.locator('[aria-current="page"]'))
    .waitFor()
  await page.locator(`.project-strip-item[data-project-path="${path}"]`).click()
  await page
    .locator(`.project-strip-item[data-project-path="${path}"][aria-current="page"]`)
    .waitFor()
  step('底栏只列其他项目待决，切回项目可打开原事务')
  await openBotList(page)
  const offline = path + '-offline'
  await rename(path, offline)
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await list.getByText(/项目目录不可用/).waitFor()
    assert(
      await list.getByRole('button', { name: '新建 Bot' }).isDisabled(),
      '项目失效后仍可新建 Bot',
    )
    const before = await list.locator('[data-owner-contact]').count()
    assert.equal(await toolbar.getByRole('button', { name: '新建 Bot' }).count(), 0)
    await list.waitFor()
    assert(
      (await list.locator('[data-owner-contact]').count()) === before,
      '项目失效时顶栏建了 Bot',
    )
  } finally {
    await rename(offline, path)
  }
  step('项目目录失效后保留 Bot 面板，说明原因并禁用新建；顶栏无新建入口')

  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await list.locator('[data-owner-contact]').first().waitFor()
  const rowsBefore = await list.locator('[data-owner-contact]').count()
  await list.getByRole('button', { name: '新建 Bot', exact: true }).click()
  await list.locator('[data-owner-contact]').nth(rowsBefore).waitFor()
  await desk.waitFor()
  const topBotName = await desk.locator('.own-desk-who b').innerText()
  assert(topBotName && topBotName !== botName, '旧版管理新建没有打开新 Bot 主聊天')
  await desk
    .getByText(new RegExp('所在项目：' + path.split('/').pop()))
    .first()
    .waitFor()
  await list.locator('[data-owner-contact]').filter({ hasText: topBotName }).waitFor()
  await shot('3-topbar-new-bot')
  step('旧版管理新建 Bot 建在当前项目并打开它的主聊天')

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
  await openBotList(page)
  const remotePanel = page.locator('.own-bot-list')
  await remotePanel.getByText(/远程项目暂不支持运行本地 Bot/).waitFor()
  assert(
    await remotePanel.getByRole('button', { name: '新建 Bot' }).isDisabled(),
    '远程仍可新建本地 Bot',
  )
  assert(!(await remotePanel.locator('[data-owner-contact]').count()), '远程项目列出了本机 Bot')
  assert.equal(
    await page.locator('.app-topbar-right').getByRole('button', { name: '新建 Bot' }).count(),
    0,
  )
  assert(!(await remotePanel.locator('[data-owner-contact]').count()), '远程项目顶栏建了本机 Bot')
  step('打开离线 CodexHost 项目，仍可进入 Bot 面板查看原因，新建保持禁用，顶栏无新建入口')

  await page.locator('[data-project-nav-button]').click()
  const remoteHandoffs = page.getByRole('button', { name: '交办', exact: true })
  assert(await remoteHandoffs.isDisabled(), '远程项目允许打开本地交办')
  assert.equal(await remoteHandoffs.getAttribute('title'), '远程项目暂不支持运行本地交办')
  const handoffs = page.locator('.own-exec-tree')
  assert(!(await handoffs.locator('[data-select-affair]').count()), '远程项目列出了本机交办')
  await page.getByRole('button', { name: /^后台工作 · 1 待决/ }).click()
  const remoteChoice = page.locator('[data-attention-affair]').filter({ hasText: '等待确认' })
  await remoteChoice.click({ button: 'right' })
  const send = page.getByRole('menuitem', { name: '发送到当前会话（1 件交办）' })
  assert(await send.isDisabled(), '远程会话允许挂载本地交办')
  await page.keyboard.press('Escape')
  await page.locator('[data-attention-affair]').filter({ hasText: '等待确认' }).click()
  await page.locator('.own-affair-page').waitFor()
  step('远程项目只在状态栏汇总本机交办，选择后回到本机项目')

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
