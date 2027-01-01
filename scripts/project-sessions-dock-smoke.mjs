// Run against a built Studio. Only synthetic sessions in a disposable local workspace.
import { selectCapability } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-session-dock-')))
let session
try {
  session = await makeHome(root, 'studio', { background: true })
  const project = join(session.home, 'project')
  await mkdir(project)
  await writeFile(
    join(session.profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 2,
      browserAutomationMode: 'legacy-cdp',
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: project,
      claudeRuntimeSource: 'system',
    }),
  )
  await writeFile(
    join(session.profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        [project]: {
          workspaceKey: project,
          workspacePath: project,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
  const page = await session.launch({
    HOME: session.home,
    CODEX_HOME: join(root, 'codex'),
    TMPDIR: root,
  })
  page.setDefaultTimeout(6000)
  const dock = page.locator('#project-sessions')
  const heading = dock.locator('.dock-heading')
  const wizard = page.getByRole('button', { name: '关闭首次使用' })
  if (await wizard.isVisible()) await wizard.click()
  await heading.waitFor()
  if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click()
  await dock.getByRole('button', { name: '导入会话' }).click()
  await page.getByRole('dialog', { name: '导入会话' }).getByRole('button', { name: '关闭' }).click()
  const rows = dock.locator('.dock-session-open')
  const menu = page.locator('.row-context-menu')
  const opt = (name) => menu.getByRole('menuitem', { name, exact: true })
  const filter = (name) => dock.locator('.dock-filters button').filter({ hasText: name })
  const named = (title) => rows.filter({ hasText: title })
  const edit = dock.getByRole('textbox', { name: '重命名会话' })
  const create = async (title) => {
    await dock.getByRole('button', { name: '新建项目会话', exact: true }).click()
    await page.waitForFunction(() =>
      document.activeElement?.matches('.agent-workspace .agent-input'),
    )
    await dock.locator('.dock-session-open[aria-current=true]').press('F2')
    await edit.fill(title)
    await edit.press('Enter')
    await named(title).waitFor()
  }
  const shot = async (name) => {
    if (!process.env.SESSION_EVIDENCE) return
    const rect = await dock.boundingBox()
    await page.screenshot({
      path: join(process.env.SESSION_EVIDENCE, name + '.png'),
      clip: {
        x: rect.x,
        y: rect.y,
        width: rect.width + 20,
        height: Math.min(rect.height, 314),
      },
    })
  }
  await create('项目结构与依赖')
  await create('续航与电源管理')
  await create('检查侧栏在小窗口下的布局')
  await create('综合讨论')
  const target = named('检查侧栏')
  const active = named('综合讨论')
  const more = target.locator('..').locator('.dock-more')
  await active.click()
  await page.mouse.move(450, 180)
  await shot('list')
  await target.hover()
  await more.click()
  await opt('归档会话').waitFor()
  assert.equal(await active.getAttribute('aria-current'), 'true')
  await shot('menu')
  await opt('置顶会话').click()
  await target.locator('.dock-pin').waitFor()
  assert.equal(await active.getAttribute('aria-current'), 'true')
  assert.equal(await rows.first().textContent(), await target.textContent())
  await more.click()
  await opt('取消置顶').waitFor()
  await opt('重命名').click()
  await edit.fill('临时改名')
  await edit.press('Escape')
  await target.waitFor()
  await target.click({ button: 'right' })
  await opt('在中间标签页打开').click()
  const tab = page.locator('.tab[data-workbench-tab-id]').filter({ hasText: '检查侧栏' })
  await tab.waitFor()
  const archive = async () => {
    await target.click({ button: 'right' })
    await opt('归档会话').click()
    await target.waitFor({ state: 'detached' })
    await tab.waitFor({ state: 'detached' })
  }
  await archive()
  await named('项目结构').click()
  await page.locator('.toast-action').filter({ hasText: '撤销' }).click()
  await tab.waitFor()
  await target.waitFor()
  assert.equal(await named('项目结构').getAttribute('aria-current'), 'true')
  await target.locator('.dock-pin').waitFor()
  await archive()
  await dock.getByRole('button', { name: '搜索项目会话' }).click()
  const input = dock.locator('.dock-search input')
  await input.fill('检查侧栏')
  await dock.getByText(/查看已归档中的/).click()
  await target.hover()
  await target.click()
  await input.waitFor({ state: 'detached' })
  assert.equal(await target.locator('.dock-pin').count(), 0)
  assert.equal(await target.getAttribute('aria-current'), 'true')
  assert.equal(await filter('全部').getAttribute('aria-pressed'), 'true')
  await dock.getByRole('button', { name: '搜索项目会话' }).click()
  await input.fill('续航')
  assert.equal(await rows.count(), 1)
  await input.press('Escape')
  await target.waitFor()
  const shell = page.locator('#workspace-sidebar')
  await rows.first().press('ArrowDown')
  assert(await rows.nth(1).evaluate((el) => document.activeElement === el))
  await rows.first().press('Enter')
  await dock
    .locator('.dock-session-row .dock-more .dock-time')
    .first()
    .waitFor({ state: 'attached' })
  const resizeSidebar = async (width) => {
    const sash = await page.getByRole('separator', { name: '侧栏宽度', exact: true }).boundingBox()
    const x = sash.x + sash.width / 2,
      y = sash.y + sash.height / 2
    const delta = width - (await shell.boundingBox()).width
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + delta, y, { steps: 6 })
    await page.mouse.up()
    await page.waitForFunction(
      (w) =>
        Math.abs(document.querySelector('#workspace-sidebar').getBoundingClientRect().width - w) <
        1,
      width,
    )
  }
  for (const width of [320, 307, 290, 289, 270, 240, 239, 205, 160]) {
    await resizeSidebar(width)
    const filters = dock.locator('header > .dock-filters')
    assert.equal(await filters.locator('button').count(), 2)
    assert.equal(await filters.locator('.dock-count:visible').count(), width >= 290 ? 2 : 0)
    assert.equal(await heading.locator('.dock-heading-label').isVisible(), width >= 240)
    assert(
      await dock.locator('header').evaluate((header) => {
        const bounds = header.getBoundingClientRect()
        let end = bounds.left
        return Array.from(header.querySelectorAll('button')).every((button) => {
          const box = button.getBoundingClientRect()
          const fits =
            box.left >= end &&
            box.right <= bounds.right &&
            box.top >= bounds.top &&
            box.bottom <= bounds.bottom &&
            button.scrollWidth <= button.clientWidth &&
            box.width > 0
          end = box.right
          return fits
        })
      }),
      'single-row header at ' + width,
    )
    await active.hover()
    const title = target.locator('.dock-session-title')
    const before = (await title.boundingBox()).width
    await more.hover()
    assert.equal((await title.boundingBox()).width, before)
    await more.click()
    await menu.waitFor()
    const box = await menu.boundingBox(),
      bounds = await dock.boundingBox()
    assert(
      box.x >= bounds.x && box.x + box.width <= bounds.x + bounds.width,
      'menu bounds ' + width,
    )
    assert(
      await dock
        .locator('header,.dock-filters,.dock-session-row')
        .evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth + 1)),
      'overflow ' + width,
    )
    await shot('menu-' + width)
    await page.keyboard.press('Escape')
  }
  const run = named('项目结构')
  const wait = named('续航')
  const order = () => rows.evaluateAll((els) => els.map((el) => el.dataset.conversationId))
  const groups = () => dock.locator('.dock-group').allTextContents()
  const idOf = (row) => row.getAttribute('data-conversation-id')
  // Only manual pins outrank the last user send (or creation) time; nothing here sends a message.
  const baseline = await order()
  assert.deepEqual(
    baseline.slice(0, 4),
    await Promise.all([active, target, wait, run].map(idOf)),
    'newest created first',
  )
  const assertOrder = async (stage, pinnedIds = []) =>
    assert.deepEqual(
      await order(),
      [...pinnedIds, ...baseline.filter((id) => !pinnedIds.includes(id))],
      'order: ' + stage,
    )
  // Keep every session that receives simulated events in the background.
  await target.click()
  await dock
    .locator('.dock-session-open[aria-current=true]')
    .filter({ hasText: '检查侧栏' })
    .waitFor()
  await assertOrder('selecting a session')
  await wait.click({ button: 'right' })
  await opt('归档会话').waitFor()
  const now = Date.now()
  const record = (conversationId, startedAt) => ({
    conversationId,
    workspaceKey: project,
    runId: 'run-' + conversationId,
    startedAt,
    updatedAt: startedAt,
    completedAt: null,
    status: 'running',
  })
  const first = record(await idOf(active), now - 1000)
  const second = record(await idOf(run), now)
  const waiting = await idOf(wait)
  const sendStatus = (event) =>
    session.app.evaluate(({ BrowserWindow }, data) => {
      BrowserWindow.getAllWindows()[0].webContents.send('agent:runStatus', data)
    }, event)
  const stream = ({ conversationId, runId }, text) =>
    session.app.evaluate(
      ({ BrowserWindow }, data) => {
        const contents = BrowserWindow.getAllWindows()[0].webContents
        const { conversationId, runId, text } = data
        for (const event of [
          { type: 'message_start', message: { id: 'reply-' + runId } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text } },
        ])
          contents.send('agent:stream', { type: 'stream_event', conversationId, runId, event })
      },
      { conversationId, runId, text },
    )
  const finish = (running) => {
    const completedAt = Date.now()
    return sendStatus({ ...running, status: 'succeeded', updatedAt: completedAt, completedAt })
  }
  const complete = async (running, text) => {
    await stream(running, text)
    await finish(running)
  }
  await sendStatus(first)
  await sendStatus(second)
  await run.locator('..').locator('.dock-more .dock-track.running').waitFor({ state: 'attached' })
  assert.equal(
    await dock.locator('.dock-stop,.dock-restore,.dock-session-open .dock-track').count(),
    0,
  )
  await active.locator('..').locator('.dock-track.running').waitFor({ state: 'attached' })
  await assertOrder('two sessions running')
  assert.deepEqual(await groups(), ['今天'])
  await sendStatus({ ...first, updatedAt: Date.now() })
  await session.app.evaluate(({ BrowserWindow }, conversationId) => {
    BrowserWindow.getAllWindows()[0].webContents.send('agent:requestConfirmation', {
      id: 'test-request',
      conversationId,
      toolName: 'edit',
      riskLevel: 'write',
      summary: [{ label: '操作', value: '验收用确认' }],
    })
  }, waiting)
  await menu.waitFor({ state: 'detached' })
  await wait.locator('..').locator('.dock-track.waiting').waitFor({ state: 'attached' })
  assert.equal(await dock.locator('.dock-track').count(), 3)
  await assertOrder('run updated and confirmation requested')
  assert.deepEqual(await groups(), ['今天'])
  const pin = async (button, label) => {
    await button.press('Shift+F10')
    await opt(label).click()
    await button
      .locator('.dock-pin')
      .waitFor({ state: label === '置顶会话' ? 'visible' : 'detached' })
  }
  await pin(active, '置顶会话')
  await assertOrder('one pinned', [first.conversationId])
  await pin(wait, '置顶会话')
  await assertOrder('two pinned', [waiting, first.conversationId])
  await pin(run, '置顶会话')
  const pinned = [second.conversationId, waiting, first.conversationId]
  await assertOrder('three pinned', pinned)
  assert.deepEqual(await groups(), ['置顶3', '今天'])
  await shot('pinned')
  await complete(first, '后台完成的测试结果')
  const unread = active.locator('..').locator('.dock-more .dock-track.completed')
  await active.hover()
  await unread.waitFor()
  assert.equal(await unread.textContent(), '未读')
  assert.match(await active.getAttribute('aria-label'), /运行已完成，结果未查看/)
  assert(await unread.evaluate((el) => el.scrollWidth <= el.parentElement.clientWidth))
  await shot('unread-160')
  await active.locator('..').locator('.dock-more').click()
  await menu.waitFor()
  await page.keyboard.press('Escape')
  // Escape returns keyboard focus to the menu button, which still shows the ellipsis.
  await active.focus()
  await active.hover()
  await unread.waitFor()
  await wait.locator('..').locator('.dock-more .dock-track.waiting').waitFor({ state: 'attached' })
  await assertOrder('pinned session completed', pinned)
  await pin(run, '取消置顶')
  await assertOrder('first unpin', [waiting, first.conversationId])
  await pin(wait, '取消置顶')
  await assertOrder('second unpin', [first.conversationId])
  await pin(active, '取消置顶')
  await assertOrder('all unpinned')
  console.log('PASS session pins: menu, selection, archive, undo, running, waiting and completion')
  assert.deepEqual(await groups(), ['今天'])
  await run.locator('..').locator('.dock-track.running').waitFor({ state: 'attached' })
  assert(
    await dock.evaluate((el, id) => {
      const today = [...el.querySelectorAll('.dock-group')].find((g) => g.textContent === '今天')
      const row = [...el.querySelectorAll('.dock-session-open')].find(
        (r) => r.dataset.conversationId === id,
      )
      return Boolean(today.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)
    }, second.conversationId),
    'today heading precedes the running row',
  )
  await run.locator('..').locator('.dock-more').click()
  assert(await opt('停止运行').isEnabled())
  await page.keyboard.press('Escape')
  console.log('PASS session dock: run, confirmation and completion never reorder rows')
  await page.mouse.move(450, 180)
  await run.focus()
  const spinner = run.locator('..').locator('.dock-track.running i')
  await spinner.waitFor()
  assert.equal(await dock.locator('.dock-track:visible').count(), 3)
  await shot('busy-160')
  await selectCapability(page, '文件')
  if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click()
  await spinner.waitFor()
  await pin(run, '置顶会话')
  assert((await dock.boundingBox()).height <= 260)
  assert.equal(await dock.locator('.dock-group:visible').count(), 0)
  assert.equal(await dock.locator('.dock-track:visible').count(), 3)
  await assertOrder('compact pinned', [second.conversationId])
  await shot('compact-160')
  await pin(run, '取消置顶')
  await assertOrder('compact unpinned')
  await page.locator('.activity-panel-close').click()
  await spinner.waitFor()
  console.log('PASS session dock: focus return, indicators and compact layout')
  for (const busy of [run, wait]) {
    await busy.click({ button: 'right' })
    assert(await menu.locator('[data-context-action="thread.archive"]').isDisabled())
    await page.keyboard.press('Escape')
  }
  await heading.click()
  await dock.locator('.dock-counts .dock-badge.waiting').filter({ hasText: '3' }).waitFor()
  await dock.getByRole('button', { name: '搜索项目会话' }).click()
  await input.waitFor()
  await input.press('Escape')
  assert.equal(await filter('全部').getAttribute('aria-pressed'), 'true')
  const beforeRead = await rows.count()
  // The isolated macOS app runs without activation. Give only its test page focus.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await resizeSidebar(350)
  await complete(second, '中间标签页的测试结果')
  const secondUnread = run.locator('..').locator('.dock-track.completed')
  await secondUnread.waitFor()
  await unread.waitFor()
  await assertOrder('two unread results')
  await shot('unread-350')
  await active.press('Enter')
  await page.locator('.agent-workspace .agent-messages').getByText('后台完成的测试结果').waitFor()
  await active.locator('..').locator('.dock-more .dock-time').waitFor({ state: 'attached' })
  assert.equal(await dock.locator('.dock-track').count(), 2)
  await secondUnread.waitFor()
  assert.equal(await rows.count(), beforeRead)
  await assertOrder('result read')
  const foreground = { ...record(first.conversationId, Date.now()), runId: 'foreground' }
  await sendStatus(foreground)
  await active.locator('..').locator('.dock-track.running').waitFor({ state: 'attached' })
  await assertOrder('foreground running')
  await stream(foreground, '前台完成的测试结果')
  await page.locator('.agent-workspace .agent-messages').getByText('前台完成的测试结果').waitFor()
  await assertOrder('foreground streaming')
  await finish(foreground)
  await active.locator('..').locator('.dock-time').waitFor({ state: 'attached' })
  await assertOrder('foreground completed')
  await run.click({ button: 'right' })
  await opt('在中间标签页打开').click()
  await page
    .locator('.agent-panel-center .agent-messages')
    .getByText('中间标签页的测试结果')
    .waitFor()
  await run.locator('..').locator('.dock-time').waitFor({ state: 'attached' })
  assert.equal(await active.getAttribute('aria-current'), 'true')
  await assertOrder('result viewed in center tab')
  assert.deepEqual(await groups(), ['今天'])
  await shot('viewed-350')
  await cdp.detach()
  console.log('PASS unread results: pinned, menu, compact, keyboard and foreground completion')
  await target.press('Shift+F10')
  await opt('归档会话').click()
  await filter('归档').click()
  await target.click({ button: 'right' })
  await opt('恢复会话').click()
  await dock
    .locator('.dock-session-open[aria-current=true]')
    .filter({ hasText: '检查侧栏' })
    .waitFor()
  assert.equal(await filter('全部').getAttribute('aria-pressed'), 'true')
  await pin(target, '置顶会话')
  // Project a real delegation event through preload, without starting an AI or creating a worktree.
  await resizeSidebar(160)
  const childId = await idOf(target)
  const parentId = await idOf(active)
  const rootCount = Number(await heading.locator('span').textContent())
  await session.app.evaluate(
    ({ BrowserWindow }, event) => {
      BrowserWindow.getAllWindows()[0].webContents.send('agent:externalRun', event)
    },
    {
      origin: 'session-delegation',
      managedBy: 'user',
      workspacePath: project,
      parentId,
      conversationId: childId,
      runId: 'smoke-delegation',
      worktree: 'delegate/smoke',
      title: '检查侧栏',
      text: '检查窄侧栏布局',
    },
  )
  const nested = dock.locator('.depth-1 [data-conversation-id="' + childId + '"]')
  const expandFoldedParent = async (list) => {
    const parent = list.locator('[data-conversation-id="' + parentId + '"]').locator('..')
    const summary = parent.locator('.session-group-summary')
    await summary.waitFor()
    assert.equal(
      await parent.locator('.session-group-caret').getAttribute('aria-expanded'),
      'false',
    )
    assert.equal(await list.locator('[data-conversation-id="' + childId + '"]').count(), 0)
    await summary.click()
  }
  await expandFoldedParent(dock)
  await nested.waitFor()
  assert.equal(Number(await heading.locator('span').textContent()), rootCount - 1)
  const promote = async () => {
    await nested.click({ button: 'right' })
    const item = opt('提级为独立会话')
    await item.waitFor()
    const bounds = await dock.boundingBox()
    const box = await menu.boundingBox()
    assert(
      box.x >= bounds.x && box.x + box.width <= bounds.x + bounds.width,
      'promotion menu at 160px',
    )
    await item.click()
    await nested.waitFor({ state: 'detached' })
    await target.locator('.session-worktree-tag').waitFor()
    assert.equal(Number(await heading.locator('span').textContent()), rootCount)
    await page.waitForFunction(
      (id) => document.activeElement?.dataset.conversationId === id,
      childId,
    )
  }
  await promote()
  await page.locator('.toast-action').filter({ hasText: '撤销' }).click()
  await nested.waitFor()
  await promote()
  await session.close()
  const restarted = await session.launch({
    HOME: session.home,
    CODEX_HOME: join(root, 'codex'),
    TMPDIR: root,
  })
  const top = restarted.locator('#project-sessions .dock-session-open').first()
  await top.locator('.dock-pin').waitFor()
  assert.match(await top.textContent(), /检查侧栏/)
  console.log('PASS session pins: restored after Electron restart')
  assert.equal(await top.getAttribute('data-conversation-id'), childId)
  assert.match(await top.getAttribute('title'), /已提级为独立会话/)
  await top.click({ button: 'right' })
  await restarted.locator('[data-context-action="thread.put-back"]').click()
  await restarted.waitForFunction(
    (id) => document.activeElement?.dataset.conversationId === id,
    parentId,
  )
  await expandFoldedParent(restarted.locator('#project-sessions'))
  await restarted
    .locator('#project-sessions .depth-1 [data-conversation-id="' + childId + '"]')
    .waitFor()
  console.log('PASS session independence: promote at 160px, focus, undo, restart and return')
  console.log('PASS session dock: stale menu, busy guard, collapse and completion')
  console.log(
    'PASS session dock: rename, selection, tabs, archive/undo, restore, search and equal filters at five widths',
  )
} catch (error) {
  if (session?.page && process.env.SESSION_EVIDENCE)
    await session.page
      .screenshot({ path: join(process.env.SESSION_EVIDENCE, 'failure.png') })
      .catch(() => {})
  throw error
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true })
}
