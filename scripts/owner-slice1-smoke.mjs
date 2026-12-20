#!/usr/bin/env node
// Owner slice 1 in a real Electron window. Bot and 交办 open from the project's left navigation;
// the right conversation list shows project sessions. A new Bot renamed in instance settings, an affair
// handed to it, a legacy affair claimed from 待指派, pause/resume, memory confirmation and
// injection, reassigning, disabling, and a restart. Isolated home and profile. Owner replies themselves are not required:
// the Owner's memory proposal is sent through the same IPC the Owner flow uses.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/owner-slice1-smoke.mjs
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-owner-slice1-')
const s = await makeHome(root, 'slice1', { browserAutomationMode: 'legacy-cdp' })
const assert = (value, message) => {
  if (!value) throw new Error(message)
}
const step = (name) => console.log('✓ ' + name)
const shot = (name) => s.page.screenshot({ path: join(root, name + '.png') })
// Both panels open from the current project's navigation.
const openPanel = async (page, name) => {
  const panel = page.locator(name === 'Bot' ? '.own-bot-list' : '.own-exec-tree')
  if (await panel.isVisible()) return
  const toNav = page.locator('[data-project-nav-button]:not([aria-pressed="true"])')
  if (await toNav.isVisible().catch(() => false)) await toNav.click()
  await page.getByRole('button', { name, exact: true }).click()
  await panel.waitFor()
}

async function selectHelperAffairs(page) {
  const scope = page.getByRole('group', { name: '交办范围' })
  if (await scope.getByLabel('按 Bot').isVisible()) {
    await scope.getByLabel('按 Bot').selectOption({ label: '助理' })
    return
  }
  await scope.getByRole('button', { name: /负责/ }).waitFor()
  const mine = scope.getByRole('button', { name: /^助理负责/ })
  await ((await mine.count()) ? mine : scope.getByRole('button', { name: /本项目其他/ })).click()
}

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
  const scenario = join(root, 'scenario.json')
  await writeFile(scenario, JSON.stringify({ draftSmoke: 'reply' }))
  const env = { CODEX_HOME: root, PATH: bin + delimiter + process.env.PATH }
  const page = await s.launch(env)
  page.on('dialog', (d) => void d.accept())
  const space = await firstUse(s)
  step('我的空间首次设置完成')

  // The project navigation owns the only Bot list.
  assert(
    !(await page.getByRole('button', { name: 'Owner 事务', exact: true }).count()),
    '还有单独的 Owner 事务图标',
  )
  assert(!(await page.locator('.app-topbar-owner').count()), '右上角还有 Owner 按钮')
  assert(
    !(await page.getByRole('button', { name: '通讯录', exact: true }).count()),
    '左侧还有“通讯录”',
  )
  await openPanel(page, 'Bot')
  const contacts = page.locator('.own-bot-list')
  await contacts.getByText('本项目还没有 Bot。').waitFor()
  assert(!(await contacts.locator('[data-owner-row]').count()), 'Bot 列表里出现了事务')
  await shot('1-empty-bot-list')
  step(
    '1 项目「工作 → Bot」打开左栏的 Bot 列表：只有 Bot，还没有，也没有默认的；没有“通讯录”和 Owner 按钮',
  )

  // 2. 新建 is one click: a name and an avatar are generated and its main chat opens on the right.
  // Change the name and avatar on the board and verify that the Bot keeps its permission level.
  await contacts.getByText('新建选项').click()
  const newLevel = contacts.getByLabel('新建 Bot 权限级别')
  assert((await newLevel.inputValue()) === 'full', '默认级别应为完全访问')
  await contacts.getByText(/命令和项目内写入不再逐次确认/).waitFor()
  await newLevel.selectOption('edits')
  await contacts.getByRole('button', { name: '新建 Bot' }).click()
  const firstRow = contacts.locator('[data-owner-contact]').first()
  await firstRow.waitFor()
  const ownerId = await firstRow.getAttribute('data-owner-contact')
  assert(
    (await firstRow.innerText()).includes('小研'),
    '新建的 Bot 没有自动取名：' + (await firstRow.innerText()),
  )
  await page.locator('.own-desk-who b').getByText('小研', { exact: true }).waitFor()
  await page.locator(`[data-owner-desk="${ownerId}"]`).waitFor()
  await shot('2-new-bot-one-click')
  await page.locator(`[data-owner-desk="${ownerId}"]`).getByRole('button', { name: '主页' }).click()
  const board = page.locator('[data-owner-board]')
  await board.waitFor()
  await board.getByLabel('Bot 设置摘要').filter({ hasText: '写入时确认' }).waitFor()
  await board.getByRole('button', { name: '设置', exact: true }).click()
  const settings = page.locator('[data-owner-settings]')
  await settings.getByRole('button', { name: '编辑资料' }).click()
  await page.getByLabel('Bot 名字').fill('研究员')
  await page.getByLabel('头像文字').fill('研')
  const swatch = await page
    .getByRole('button', { name: '颜色 green' })
    .evaluate((el) => getComputedStyle(el).backgroundColor)
  assert(!/rgba\(0, 0, 0, 0\)|transparent/.test(swatch), '头像颜色色块没有颜色：' + swatch)
  await page.getByRole('button', { name: '颜色 green' }).click()
  await page.getByLabel('一句话职责').fill('调研开源芯片，交付带出处的简报')
  await settings
    .getByRole('region', { name: '编辑资料' })
    .getByRole('button', { name: '保存', exact: true })
    .click()
  const home = page.locator('[data-bot-home]')
  await home.getByRole('heading', { name: /研究员/ }).waitFor()
  await settings.getByRole('button', { name: '权限', exact: true }).click()
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).getByText('研究员').waitFor()
  assert(
    await settings.getByRole('radio', { name: '写入时确认' }).isChecked(),
    '编辑资料改变了权限级别',
  )
  await home.getByRole('button', { name: '工作看板' }).click()
  // The readable folder keeps the name it was created with; 描述.md belongs to the user.
  await readFile(join(space, 'Owner', '小研', '描述.md'), 'utf8')
  await shot('3-owner-board')
  step(
    '2 点“新建 Bot”直接建好「小研」并打开主聊天；在实例设置里改名为「研究员」、换头像、写职责，列表同步',
  )

  // 3. Clicking the employee opens its main chat on the right; the board in the middle stays.
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).click()
  await page.locator('.own-desk-who b').getByText('研究员', { exact: true }).waitFor()
  await board.waitFor()
  step('3 点 Bot 列表里的研究员：右侧打开和它的主聊天，中间仍是它的看板')
  // Something else in the middle (the project home): clicking the employee leaves it there.
  await page.locator('[data-home-tab]').first().click()
  await board.waitFor({ state: 'hidden' })
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).click()
  await page.waitForTimeout(500)
  assert(!(await board.isVisible()), '中间在看别的页面时，点员工把中间换成了看板')
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).hover()
  await contacts
    .locator(`[data-owner-contact="${ownerId}"]`)
    .getByRole('button', { name: '研究员的主页' })
    .click()
  await board.waitFor()
  step('3b 中间在看别的页面时点员工，只换右侧聊天，中间不动；“看板”按钮再打开看板')

  // 4. Hand it an affair from the board: the form preselects 研究员 and shows the home, which is
  // the project open in the top bar (here 我的空间).
  await board.getByRole('button', { name: /给研究员派活/ }).click()
  const select = page.getByLabel('主负责 Bot')
  await select.waitFor()
  assert((await select.inputValue()) === ownerId, '从看板发起时没有预选研究员')
  await page.getByText('保存到　我的空间 / 交办 / ‹事务名›（跟随 Bot 所在项目）').waitFor()
  await shot('4a-dispatch-home')
  await page.getByLabel('交办一件新事务').fill('调研 Ibex 的取指级')
  await page.getByRole('button', { name: '交给研究员' }).click()
  await openPanel(page, '交办')
  const tree = page.locator('.own-exec-tree')
  await tree
    .locator('[data-owner-row]')
    .locator('.own-tree-state')
    .first()
    .waitFor({ timeout: 20000 })
  await shot('4-affair-in-handoffs')
  step('4 从看板“给研究员派活”：表单预选研究员，新事务出现在“交办”里，可在负责人栏核对研究员')

  // 5. A legacy affair (no Owner) waits in 待指派 and is claimed.
  const seeded = await page.evaluate(async (ownerId) => {
    const id = crypto.randomUUID()
    return window.cclinkStudio.ownerDirectories.save(
      {
        id,
        ownerId,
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
  }, ownerId)
  const legacyId = seeded.id
  // Seed an actual pre-ownership journal in this isolated profile. New IPC requires a Bot.
  const journalPath = join(seeded.directory.path, '.owner.json')
  const journal = JSON.parse(await readFile(journalPath, 'utf8'))
  delete journal.record.ownerId
  delete journal.record.workspaceHome
  await writeFile(journalPath, JSON.stringify(journal))
  await tree.getByRole('button', { name: '刷新交办' }).click()
  const legacy = tree.locator(`[data-handoff-group="active"] [data-owner-row="${legacyId}"]`)
  if (await tree.getByRole('button', { name: /本项目其他/ }).isVisible())
    await tree.getByRole('button', { name: /本项目其他/ }).click()
  else await tree.getByLabel('按 Bot').selectOption('unassigned')
  await legacy.waitFor()
  await openPanel(page, 'Bot')
  assert(!(await contacts.getByText(/待指派/).count()), '待指派出现在 Bot 列表里')
  await openPanel(page, '交办')
  // The other project cannot list or claim this affair. Return to its home to claim it.
  const elsewhere = join(s.home, '别的项目')
  await mkdir(elsewhere, { recursive: true })
  await s.pickDirectory(elsewhere)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator(`.project-strip-item[data-project-path="${elsewhere}"][aria-current="page"]`)
    .first()
    .waitFor()
  if (!(await tree.isVisible())) await openPanel(page, '交办')
  assert(!(await tree.locator(`[data-owner-row="${legacyId}"]`).count()), '跨项目显示了待指派交办')
  const botCount = () =>
    page.evaluate(async () => (await window.cclinkStudio.ownerProfiles.list()).items.length)
  const beforeSwitch = await botCount()
  await page.locator(`.project-strip-item[data-project-path="${space}"]`).first().click()
  await page
    .locator(`.project-strip-item[data-project-path="${space}"][aria-current="page"]`)
    .first()
    .waitFor()
  // The previous project's tree can still be mounted for a moment after the switch.
  await page.waitForTimeout(800)
  if (!(await tree.isVisible())) await openPanel(page, '交办')
  if (await tree.getByRole('button', { name: /本项目其他/ }).isVisible())
    await tree.getByRole('button', { name: /本项目其他/ }).click()
  else await tree.getByLabel('按 Bot').selectOption('unassigned')
  await legacy.waitFor()
  assert((await botCount()) === beforeSwitch, '仅切换项目创建了额外 Bot')
  await shot('5-legacy-assign')
  await legacy.getByLabel('认领 芯片资料引用范围').selectOption(ownerId)
  if (await tree.getByRole('button', { name: /研究员负责/ }).isVisible())
    await tree.getByRole('button', { name: /研究员负责/ }).click()
  await page.waitForFunction(
    async ({ id, ownerId }) =>
      (await window.cclinkStudio.ownerDirectories.get(id)).ownerId === ownerId,
    { id: legacyId, ownerId },
  )
  assert(!(await tree.getByLabel('认领 芯片资料引用范围').count()), '认领后仍在待指派')
  await shot('6-legacy-claimed')
  step(
    '5 旧事务（没有归属，算我的空间）在“交办 → 待指派”（不在 Bot 列表），认领给研究员后可在负责人栏核对研究员',
  )

  // 5b. An affair whose home is another project is not in this project's 交办; its Bot's board
  // still shows it.
  // Homes are real project folders: the main process records their real path and project id.
  const doomed = join(s.home, '会被删的项目')
  await mkdir(doomed, { recursive: true })
  const make = async (title, path) => {
    await s.pickDirectory(path)
    await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
    await page.getByRole('button', { name: /打开已有项目/ }).click()
    await page
      .locator(`.project-strip-item[data-project-path="${path}"][aria-current="page"]`)
      .first()
      .waitFor()
    return page.evaluate(
      async ({ title, path }) => {
        const owner = await window.cclinkStudio.ownerProfiles.create({
          workspaceHome: { kind: 'local', path },
          name: title,
          avatar: { glyph: '研', color: 'blue' },
          roleRef: null,
          duty: '',
          level: 'ask',
        })
        const id = crypto.randomUUID()
        await window.cclinkStudio.ownerDirectories.save(
          {
            id,
            title,
            goal: title,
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
            workspaceHome: { kind: 'local', path },
          },
          0,
        )
        return id
      },
      { title, path },
    )
  }
  const elsewhereId = await make('别的项目的调研', elsewhere)
  const doomedId = await make('项目会被删的调研', doomed)
  const stored = await page.evaluate(
    async (id) => (await window.cclinkStudio.ownerDirectories.get(id)).workspaceHome,
    elsewhereId,
  )
  assert(stored.path === elsewhere, '归属没有按交办文件夹所在项目给出：' + JSON.stringify(stored))
  assert(
    (await readdir(join(elsewhere, '交办'))).includes('别的项目的调研'),
    '交办文件夹不在所属项目的 交办/ 下',
  )
  const rejected = await page.evaluate(
    async ({ id, bot }) => {
      const affair = await window.cclinkStudio.ownerDirectories.get(id)
      return window.cclinkStudio.ownerDirectories.assign(id, bot, affair.directory.revision)
    },
    { id: elsewhereId, bot: ownerId },
  )
  assert(
    rejected.code === 'CROSS_WORKSPACE_REASSIGN_FORBIDDEN',
    'renderer 没有收到跨项目改派错误码',
  )
  step('5c 跨项目不展示待指派交办，切回原项目认领，Bot 数量不变；renderer 收到跨项目改派错误码')
  // Only the current project's Bot is visible. Return to My Space to open its Bot.
  await openPanel(page, 'Bot')
  await contacts.getByText('项目会被删的调研', { exact: true }).waitFor()
  assert(
    !(await contacts.locator(`[data-owner-contact="${ownerId}"]`).count()),
    '出现了其他项目的 Bot',
  )
  await page.locator(`.project-strip-item[data-project-path="${space}"]`).first().click()
  await page
    .locator(`.project-strip-item[data-project-path="${space}"][aria-current="page"]`)
    .first()
    .waitFor()
  await page.getByRole('button', { name: 'Bot', exact: true }).waitFor()
  await openPanel(page, 'Bot')
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).click()
  await page.locator(`[data-owner-desk="${ownerId}"]`).waitFor()
  await page
    .locator(`.project-strip-item[data-project-path="${space}"][aria-current="page"]`)
    .first()
    .waitFor()
  await page.waitForFunction(
    async ({ path, id }) => {
      const section = (await window.cclinkStudio.workspaceState.get(path)).sections
        .agentConversations
      return section?.conversations?.['owner-desk-' + id]?.runtime?.workspaceRef?.path === path
    },
    { path: space, id: ownerId },
  )
  const offline = join(root, 'offline-project')
  await rename(doomed, offline)
  await openPanel(page, '交办')
  await tree.getByRole('button', { name: '刷新交办' }).click()
  await tree.locator(`[data-owner-row="${legacyId}"]`).waitFor()
  assert(
    !(await tree.locator(`[data-owner-row="${elsewhereId}"]`).count()),
    '归属别的项目的事出现在了我的空间的交办里',
  )
  assert(
    !(await tree.locator(`[data-owner-row="${doomedId}"]`).count()),
    '原项目找不到的事出现在了我的空间的交办里',
  )
  step('5b 归属别的项目的事不出现在当前项目的“交办”里；归属按真实路径和项目编号保存')

  // 6. The right panel has no affair-session strip any more.
  assert(!(await page.locator('.own-agent-sessions').count()), '右侧还有“这件事务的会话”切换条')
  step('6 右侧没有会话或执行者列表')

  // 7. Pause and resume from the affair's responsibility bar.
  await tree.locator(`[data-owner-row="${legacyId}"] .own-tree-row`).first().click()
  const bar = page.locator(`[data-affair-owner-bar="${legacyId}"]`)
  await bar.waitFor()
  const now = page.locator('.own-board-status')
  const row = tree.locator(`[data-owner-row="${legacyId}"]`)
  await now.getByText('卡在起草', { exact: true }).waitFor()
  await row.getByText(/卡在起草/).waitFor()
  assert(!(await bar.getByRole('button', { name: '暂停' }).count()), '空闲草稿显示了暂停')
  assert(
    !(await page.locator('[data-affair-settings]').evaluate((el) => el.parentElement.open)),
    '交办设置应折叠',
  )
  await writeFile(scenario, JSON.stringify({ draftSmoke: 'hold' }))
  const startDraft = async () => {
    await now.getByRole('link').click()
    await page
      .locator('[data-desk-ask="' + legacyId + '"]')
      .getByRole('button', { name: /让研究员.*起草/ })
      .click()
  }
  await startDraft()
  await now.getByText('正在起草方案', { exact: true }).waitFor()
  await row.getByText(/正在起草方案/).waitFor()
  await bar.getByRole('button', { name: '暂停' }).click()
  await now.getByText('已暂停', { exact: true }).first().waitFor()
  await tree
    .locator(`[data-owner-row="${legacyId}"]`)
    .getByText(/已暂停/)
    .waitFor()
  await shot('7-paused')
  await bar.getByRole('button', { name: '恢复 研究员' }).click()
  await page.waitForFunction(
    (id) =>
      !document.querySelector(`[data-affair-owner-bar="${id}"]`)?.classList.contains('paused'),
    legacyId,
  )
  step('7 负责人栏“暂停”：事务显示“你暂停了”，左侧同步；“恢复”后继续')

  await startDraft()
  await now.getByText('正在起草方案', { exact: true }).waitFor()

  // 7b. The board shows one card per affair; a card opens the affair and its own chat, which leads
  // back to the employee's main chat. "暂停他" pauses everything the employee holds.
  await openPanel(page, 'Bot')
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).hover()
  await contacts
    .locator(`[data-owner-contact="${ownerId}"]`)
    .getByRole('button', { name: '研究员的主页' })
    .click()
  const affairCard = board.locator(`[data-affair-card="${legacyId}"]`)
  await affairCard.waitFor()
  assert(!(await affairCard.getByText('涉及', { exact: true }).count()), '起草卡片出现了涉及行')
  assert(
    !(await board.locator(`[data-affair-card="${elsewhereId}"]`).count()),
    '其他项目 Bot 的交办出现在了此看板',
  )
  assert(!(await affairCard.locator('[data-affair-home]').count()), '正常卡片重复显示归属')
  await page.locator('.status-bar-running-work .work-pending').waitFor()
  await shot('7b-board-cards')
  await board.getByRole('button', { name: '管理', exact: true }).click()
  await home.getByRole('button', { name: '暂停名下全部交办' }).click()
  await home.getByRole('button', { name: '工作看板' }).click()
  await affairCard.locator('.own-badge').filter({ hasText: '已暂停' }).waitFor()
  await board.getByRole('button', { name: '管理', exact: true }).click()
  await home.getByRole('button', { name: '恢复名下已暂停交办' }).click()
  await home.getByRole('button', { name: '工作看板' }).click()
  await affairCard.locator('.own-badge').filter({ hasText: '已暂停' }).waitFor({ state: 'hidden' })
  await affairCard.locator('.own-card-affair-head').click()
  const back = page.getByRole('button', { name: '在主聊天中讨论' })
  await back.waitFor()
  await page.locator(`[data-owner-desk="${ownerId}"]`).waitFor()
  await shot('7c-affair-chat')
  await back.click()
  await page.locator(`[data-owner-desk="${ownerId}"]`).waitFor()
  await shot('7d-desk')
  step(
    '7b 看板是一件事一张卡（状态、涉及、产出）；从更多操作暂停或恢复名下交办；点卡片只开交办页，可带引用回主聊天；底栏显示其他项目待决',
  )

  // ADR 0053: an affair is a folder in its project. While that project is gone its affair is not
  // listed anywhere and needs no repair; it comes back with the project.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  // Only the Bot whose project is gone needs repair; affairs never do.
  await page.getByRole('button', { name: /^后台工作/ }).click()
  const repairs = page
    .getByRole('region', { name: '后台工作' })
    .getByRole('button', { name: /需修复归属/ })
  await repairs.waitFor()
  await repairs.click()
  await page.getByRole('alert').filter({ hasText: '请恢复项目目录' }).waitFor()
  await page.keyboard.press('Escape')
  assert(
    !(await page.evaluate(async (id) => {
      const { items } = await window.cclinkStudio.ownerDirectories.list()
      return items.some((a) => a.id === id)
    }, doomedId)),
    '项目不在时仍列出了它的交办',
  )
  step('7e 项目不在时，它的交办不再列出；需修复只列那个项目里的 Bot，不列交办')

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
  await openPanel(page, 'Bot')
  await contacts.locator(`[data-owner-contact="${ownerId}"]`).hover()
  await contacts
    .locator(`[data-owner-contact="${ownerId}"]`)
    .getByRole('button', { name: '研究员的主页' })
    .click()
  await board.getByRole('button', { name: /记忆 / }).click()
  await settings.getByRole('button', { name: /在主聊天查看/ }).click()
  const card = page.locator('[data-owner-desk] [data-memory-card]').first()
  await card.waitFor()
  await shot('8-memory-card')
  await card.getByRole('button', { name: /^记住/ }).click()
  await settings.locator('[data-memory]').getByText('简报首段先列三条结论').waitFor()
  const injected = await page.evaluate(
    (owner) => window.cclinkStudio.ownerMemory.inject(owner, '简报'),
    ownerId,
  )
  assert(injected.used.length === 1 && injected.text.includes('三条结论'), '确认后的规则没有注入')
  const memoryFile = await readFile(join(space, 'Owner', '小研', '记忆.md'), 'utf8')
  assert(memoryFile.includes('简报首段先列三条结论'), '记忆.md 没有更新')
  await shot('9-memory-tab')
  step('8 规则类记忆先出确认卡；点“记住”后进入记忆页、写入记忆.md，下一轮会注入')

  // 9. A second Owner; reassign the affair to it; then disable it: the affair waits for reassigning.
  const helperId = await page.evaluate(
    async () =>
      (
        await window.cclinkStudio.ownerProfiles.create({
          workspaceHome: { kind: 'personal' },
          name: '助理',
          avatar: { glyph: '助', color: 'green' },
          roleRef: null,
          duty: '打杂和查询',
          level: 'delegate',
        })
      ).id,
  )
  await openPanel(page, '交办')
  await tree.getByRole('button', { name: '刷新交办' }).click()
  await tree.locator(`[data-owner-row="${legacyId}"] .own-tree-row`).first().click()
  await bar.getByLabel('改派给').selectOption(helperId)
  await selectHelperAffairs(page)
  await tree
    .locator(`[data-owner-row="${legacyId}"]`)
    .locator('.own-tree-state')
    .waitFor({ timeout: 15000 })
  await bar.getByText('助理').first().waitFor()
  await shot('10-reassigned')
  await openPanel(page, 'Bot')
  await contacts.locator(`[data-owner-contact="${helperId}"]`).hover()
  await contacts
    .locator(`[data-owner-contact="${helperId}"]`)
    .getByRole('button', { name: '助理的主页' })
    .click()
  await board.getByRole('button', { name: '管理', exact: true }).click()
  await page.locator(`[data-bot-home="${helperId}"]`).getByRole('button', { name: '停用' }).click()
  await openPanel(page, '交办')
  await selectHelperAffairs(page)
  await tree
    .locator(`[data-owner-row="${legacyId}"]`)
    .getByText(/负责人已停用/)
    .waitFor({ timeout: 15000 })
  await shot('11-disabled')
  step('9 改派给助理后“交办”写明助理负责；停用助理后，这件事务暂停并显示“待改派”')

  // 9b. The conversation list is on the right again: in place of the chat, only this project's
  // temporary conversations, never a Bot's; pressing it again returns to the chat.
  await page.getByRole('button', { name: '项目会话列表', exact: true }).click()
  const list = page.locator('.agent-navigation-list')
  await list.waitFor()
  assert(
    !(await list.locator('[data-conversation-id^="owner-"]').count()),
    '项目会话列表里出现了 Bot 的对话',
  )
  await shot('11b-conversation-list')
  await page.getByRole('button', { name: '当前对话', exact: true }).click()
  await list.waitFor({ state: 'hidden' })
  step(
    '9b 顶栏右侧「项目会话列表」在右栏原位显示本项目的临时对话，不含 Bot 的对话；点「当前对话」回到原对话',
  )

  // Bring the simulated offline disk back so Studio can flush its open project before quitting.
  await rename(offline, doomed)

  // 10. Restart: Owners, ownership and the tree come back.
  await s.close()
  const again = await s.launch(env)
  // The sidebar comes back as it was; open 交办 only if it is not showing.
  if (
    !(await again
      .locator('.own-exec-tree')
      .isVisible()
      .catch(() => false))
  )
    await openPanel(again, '交办')
  await selectHelperAffairs(again)
  await again.locator(`[data-owner-row="${legacyId}"]`).locator('.own-tree-state').waitFor()
  await again
    .locator(`[data-owner-row="${legacyId}"]`)
    .getByText(/负责人已停用/)
    .waitFor()
  await again.screenshot({ path: join(root, '12-after-restart.png') })
  step('10 重启后员工、归属、暂停状态和交办列表都在')
  await openPanel(again, 'Bot')
  const helper = again.locator(`[data-owner-contact="${helperId}"]`)
  await helper.hover()
  await helper.getByRole('button', { name: '助理的主页' }).click()
  const helperBoard = again.locator(`[data-bot-home="${helperId}"]`)
  await helperBoard.getByRole('button', { name: '管理', exact: true }).click()
  await helperBoard.getByRole('button', { name: '恢复启用' }).click()
  await helperBoard.getByRole('button', { name: '停用', exact: true }).waitFor()
  await openPanel(again, '交办')
  await selectHelperAffairs(again)
  const resumed = again.locator(`[data-owner-row="${legacyId}"]`)
  await resumed.locator('.own-tree-state').waitFor()
  await resumed.getByText(/负责人已停用/).waitFor({ state: 'hidden' })
  assert(
    !(await again.evaluate((id) => window.cclinkStudio.ownerDirectories.get(id), legacyId)).paused,
    '启用后仍有停用暂停',
  )
  step('11 恢复启用后，交办列表即时解除因停用写入的暂停')
  await openPanel(again, 'Bot')
  await again.getByText('新建选项').click()
  const openForm = again.getByRole('button', { name: '填写资料后创建' })
  await openForm.click()
  const form = again.getByRole('region', { name: '新建 Bot' })
  await form.getByLabel('Bot 名字').fill('权限验收')
  assert(
    await form.getByRole('radio', { name: /完全访问/ }).isChecked(),
    '表单默认级别应为完全访问',
  )
  await again.getByLabel('新建 Bot 权限级别').selectOption('edits')
  await openForm.click()
  assert(await form.getByRole('radio', { name: /写入时确认/ }).isChecked(), '表单未继承新建权限')
  assert(
    (await form.getByLabel('Bot 名字').inputValue()) === '权限验收',
    '同步新建权限后表单丢失已填名字',
  )
  await form.getByRole('radio', { name: /逐项确认/ }).check()
  await form.getByRole('button', { name: '创建并打开主页' }).click()
  await again
    .locator('[data-owner-board]:visible')
    .getByLabel('Bot 设置摘要')
    .filter({ hasText: '逐项确认' })
    .waitFor()
  step('12 在新建表单选择逐项确认，创建后看板显示所选级别')
  await s.close()
} catch (e) {
  await s.fail(e)
}
