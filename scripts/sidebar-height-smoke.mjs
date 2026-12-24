// Run against a built Studio. Check both sidebar separators in disposable local and offline remote workspaces.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { firstUse, makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-shortcut-height-')))
let session
try {
  console.log('Disposable sidebar profile', root)
  session = await makeHome(root, 'studio', { launchTimeout: 90000 })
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
      workspaces: {
        global: {
          version: 1,
          workspaceId: 'global',
          workspaceKey: null,
          workspacePath: null,
          ownerKey: null,
          updatedAt: Date.now(),
          sections: {
            projectStrip: {
              version: 3,
              openProjectPaths: [project],
              openRemoteWorkspaceRefs: [
                {
                  kind: 'remote',
                  transport: 'codexhost',
                  endpointId: 'sidebar-offline',
                  workspaceId: 'fixture',
                  path: '/fixture',
                  label: '离线远程示例',
                },
              ],
            },
          },
        },
      },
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
  const open = async () => {
    const page = await session.launch({
      HOME: session.home,
      CODEX_HOME: join(root, 'codex'),
      TMPDIR: root,
    })
    page.setDefaultTimeout(20000)
    const grid = page.locator('.standard-project-grid')
    await grid.waitFor()
    const wizard = page.getByRole('button', { name: '关闭首次使用' })
    if (await wizard.isVisible()) await wizard.click()
    const button = grid.locator('button').filter({ hasText: '结构设计' }).first()
    await grid.getByRole('button', { name: '写作', exact: true }).waitFor()
    if (!(await button.count())) {
      await grid.locator('.activity-all').click()
      await page.getByRole('button', { name: '固定到常用：结构设计' }).click()
      await page.keyboard.press('Escape')
    }
    await button.waitFor({ state: 'attached' })
    if (!(await button.evaluate((el) => el.classList.contains('active')))) await button.click()
    await page.locator('.shortcut-sash').waitFor()
    return page
  }
  let page = await open()
  const height = async (selector) => page.locator(selector).evaluate((el) => el.offsetHeight)
  const grid = '.standard-project-grid'
  const sash = '.shortcut-sash'
  const drag = async (selector, dy, { cancel = false, edge } = {}) => {
    const handle = page.locator(selector)
    await handle.hover()
    const { x, y, width, height } = await handle.boundingBox()
    // Start on the visible pane boundary even if the transparent handle is offset.
    const startY = edge ? (await page.locator(edge).boundingBox()).y : y + height / 2
    await page.mouse.move(x + width / 2, startY)
    await page.mouse.down()
    assert.ok(
      await handle.evaluate((el) => el === document.activeElement),
      'Pointer missed ' + selector,
    )
    await page.mouse.move(x + width / 2, startY + dy, { steps: 6 })
    if (cancel) await page.keyboard.press('Escape')
    if (!cancel) {
      const preview = await handle.evaluate((el) => {
        const pane = el.classList.contains('shortcut-sash')
          ? el.previousElementSibling.querySelector('.standard-project-grid')
          : el.nextElementSibling
        return pane.offsetHeight
      })
      console.log(selector, 'drag', dy, 'preview', preview)
    }
    await page.mouse.up()
    if (edge) {
      const after = await page.locator(edge).boundingBox()
      assert.equal(after.y, startY + (cancel ? 0 : dy), edge + ' follows pointer')
    }
  }
  const initial = await height(grid)
  console.log('Initial height', initial)
  assert.ok(initial > 96)
  await drag(sash, 96 - initial)
  assert.equal(await height(grid), 96)
  await drag(sash, 25, { cancel: true })
  assert.equal(await height(grid), 96)
  await drag(sash, 32)
  assert.equal(await height(grid), 128)
  const selected = page.locator(grid + ' .active').first()
  await page.waitForFunction(() => {
    const area = document.querySelector('.standard-project-grid')
    const button = area.querySelector('.active')
    if (!button) return false
    const rect = area.getBoundingClientRect()
    const item = button.getBoundingClientRect()
    return item.top >= rect.top && item.bottom <= rect.bottom
  })
  assert.match(await selected.innerText(), /结构设计/)
  if (process.env.SIDEBAR_EVIDENCE) {
    await page.locator(sash).hover()
    await page.locator('#workspace-sidebar').screenshot({ path: process.env.SIDEBAR_EVIDENCE })
  }
  const dock = page.locator('.dock-heading')
  if ((await dock.getAttribute('aria-expanded')) === 'false') await dock.click()
  const before = await height('#project-sessions')
  await drag('.dock-sash', 24)
  assert.equal(await height('#project-sessions'), before - 24)
  assert.equal(await height(grid), 128)
  await page.locator(grid).locator('button').filter({ hasText: '文件' }).first().click()
  await page.locator('.activity-panel[data-panel="files"]').waitFor()
  assert.equal(await height(grid), 128)
  console.log('Both drags, cancellation and panel switch passed')
  await session.close()
  page = await open()
  assert.equal(await height(grid), 128)
  console.log('Restart restored 128px')
  await page.locator(sash).press('ArrowUp')
  assert.equal(await height(grid), 112)
  await drag(sash, -86)
  assert.equal(await height(grid), 46)
  await page.locator(grid + ' .activity-all').click()
  await page.getByLabel('查找能力').waitFor()
  await page.keyboard.press('Escape')
  assert.ok(await page.locator(grid).evaluate((el) => el.scrollHeight > el.clientHeight))
  await page.locator(sash).dblclick()
  assert.equal(await height(grid), initial)
  console.log('Minimum, overflow, keyboard and reset passed')

  const sidebar = page.locator('#workspace-sidebar')
  const resizeWidth = async (width) => {
    const handle = page.getByRole('separator', { name: '侧栏宽度', exact: true })
    await handle.hover()
    const box = await handle.boundingBox()
    const delta = width - (await sidebar.boundingBox()).width
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2, { steps: 6 })
    await page.mouse.up()
    await page.waitForFunction(
      (target) => document.querySelector('#workspace-sidebar').offsetWidth === target,
      width,
    )
  }
  const originalWidth = (await sidebar.boundingBox()).width
  await page.locator(sash).press('ArrowUp')
  assert.equal(await height(grid), initial - 16)
  await resizeWidth(400)
  assert.ok((await height(grid)) < initial - 16)
  await page.locator(sash).press('ArrowDown')
  await resizeWidth(originalWidth)
  assert.equal(await height(grid), initial - 16)
  await page.locator(sash).press('Home')
  assert.equal(await height(grid), initial)
  await drag(sash, -16)
  assert.equal(await height(grid), initial - 16)
  await page.locator(sash).dblclick()
  assert.equal(await height(grid), initial)
  console.log('Width reflow preserved the preferred height at the keyboard limit')

  const data = page.locator(grid).getByRole('button', { name: '数据源', exact: true })
  await page.locator(grid + ' .activity-all').click()
  await page.getByLabel('查找能力').fill('数据源')
  await page.keyboard.press('Enter')
  await page.locator('.activity-panel[data-panel="data-sources"]').waitFor()
  assert.equal(await data.count(), 0)
  await page.locator(grid + ' .activity-all').click()
  await page.getByRole('button', { name: '固定到常用：数据源' }).click()
  await page.getByRole('button', { name: '调整数据源顺序' }).press('ArrowUp')
  await page.keyboard.press('Escape')
  await data.waitFor()
  const order = () =>
    page
      .locator(grid + ' button')
      .evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute('aria-label')))
  const savedOrder = await order()
  assert.equal(savedOrder.at(-3), '数据源')
  const other = join(session.home, 'second-project')
  await mkdir(other)
  await drag(sash, 96 - initial)
  assert.equal(await height(grid), 96)
  const selectProject = async (dir) => {
    await session.pickDirectory(dir)
    await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
    await page.getByRole('button', { name: /打开已有项目/ }).click()
    await page.locator(`.project-strip-item.active[data-project-path="${dir}"]:enabled`).waitFor()
    if (!(await page.locator('.activity-panel').isVisible())) {
      await page.locator(grid).getByRole('button', { name: '文件', exact: true }).click()
    }
    await page.locator(sash).waitFor()
  }
  await selectProject(other)
  assert.equal(await data.count(), 0)
  assert.equal(await height(grid), initial)
  await drag(sash, 146 - initial)
  assert.equal(await height(grid), 146)
  await selectProject(project)
  await data.waitFor()
  assert.deepEqual(await order(), savedOrder)
  assert.equal(await height(grid), 96)
  await selectProject(other)
  assert.equal(await height(grid), 146)
  console.log('Workspace heights restored independently')

  const checkDirectResize = async () => {
    const close = page.locator('.activity-panel-close')
    if (await close.isVisible()) await close.click()
    const heading = page.locator('.dock-heading')
    if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click()
    await page.locator('.shortcut-sash + #project-sessions.fill').waitFor()
    assert.equal(await page.locator('.sidebar-height-sash').count(), 1)
    const start = await height(grid)
    const sessions = await height('#project-sessions')
    await drag(sash, -48)
    assert.equal(await height(grid), start - 48)
    assert.equal(await height('#project-sessions'), sessions + 48)
    await drag(sash, 16)
    assert.equal(await height(grid), start - 32)
    assert.equal(await height('#project-sessions'), sessions + 32)
    await page.locator(grid).getByRole('button', { name: '文件', exact: true }).click()
    await page.locator('.activity-panel').waitFor()
    assert.equal(await height(grid), start - 32)
    await close.click()
    assert.equal(await height(grid), start - 32)
    return start - 32
  }
  const localHeight = await checkDirectResize()
  const remote = page.locator('.project-strip-remote-item .project-strip-item')
  const openRemote = async () => {
    await remote.click()
    await page.locator('.project-strip-remote-item .active:enabled').waitFor()
  }
  await openRemote()
  const remoteHeight = await checkDirectResize()
  await page.locator(sash).press('ArrowUp')
  assert.equal(await height(grid), remoteHeight - 16)
  await selectProject(other)
  assert.equal(await height(grid), localHeight)
  await openRemote()
  assert.equal(await height(grid), remoteHeight - 16)
  console.log('Direct resize, panel switch and local/remote height restoration passed')

  // 我的空间：快捷入口/日历、日历/项目会话两条边界。
  await session.close()
  session = await makeHome(root, 'diary', { browserAutomationMode: 'legacy-cdp', background: true })
  page = await session.launch({ HOME: session.home, CODEX_HOME: join(root, 'codex'), TMPDIR: root })
  await firstUse(session)
  await page.locator('.activity-calendar[open] .diary-calendar').waitFor()
  const heading = page.locator('.dock-heading')
  if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click()
  await page.locator('.dock-sash').waitFor()
  assert.equal(await page.locator('.shortcut-sash').count(), 1)
  const shortcuts = await height(grid)
  const sessions = await height('#project-sessions')
  const calendarEdge = { edge: '.activity-calendar' }
  const sessionsEdge = { edge: '#project-sessions' }
  await drag(sash, -48, calendarEdge)
  assert.equal(await height(grid), shortcuts - 48)
  assert.equal(await height('#project-sessions'), sessions)
  await drag(sash, 16, calendarEdge)
  assert.equal(await height(grid), shortcuts - 32)
  await drag('.dock-sash', -32, sessionsEdge)
  assert.equal(await height('#project-sessions'), sessions + 32)
  await drag('.dock-sash', 16, sessionsEdge)
  assert.equal(await height('#project-sessions'), sessions + 16)
  assert.equal(await height(grid), shortcuts - 32)
  console.log('Diary home: both boundaries drag independently')

  const settle = () =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
  const resizeWindow = async (h) => {
    await session.app.evaluate(
      ({ BrowserWindow }, h) => BrowserWindow.getAllWindows()[0].setContentSize(1280, h),
      h,
    )
    await page.waitForFunction((h) => window.innerHeight === h, h)
    await settle()
  }
  const setZoom = (level) =>
    session.app.evaluate(({ BrowserWindow }, level) => {
      const { webContents } = BrowserWindow.getAllWindows()[0]
      const previous = webContents.getZoomLevel()
      webContents.setZoomLevel(level)
      return previous
    }, level)
  const dockExpanded = async (value) =>
    assert.equal(await heading.getAttribute('aria-expanded'), String(value))
  const below = '.activity-below'
  const dockPane = '#project-sessions'

  // 1. 日历首页在短窗沿用持久化开合；其他面板仍自动收起。
  await resizeWindow(759)
  await dockExpanded(true)
  await heading.click()
  await dockExpanded(false)
  await resizeWindow(820)
  await dockExpanded(false)
  await resizeWindow(759)
  await dockExpanded(false)
  await heading.click()
  await resizeWindow(820)
  await dockExpanded(true)
  await resizeWindow(759)
  await page.locator(grid).getByRole('button', { name: '文件', exact: true }).click()
  await page.locator('.activity-panel').waitFor()
  await dockExpanded(false)
  await page.locator('.activity-panel-close').click()
  await page.locator('.activity-calendar[open]').waitFor()
  await dockExpanded(true)
  console.log('Short diary home keeps the persisted sessions state')

  // 2. 下边线拖到最上时只压缩日历；键盘和双击同样互不影响。
  await page.locator('.dock-sash').dblclick()
  await page.locator(sash).dblclick()
  // The responsive grid removes its sticky directory row on the next resize notification.
  await settle()
  const shortcutsHeight = await height(grid)
  assert.equal(shortcutsHeight, shortcuts)
  const dragDockToTop = async () => {
    const top = (await page.locator(grid).boundingBox()).y
    await drag('.dock-sash', top - (await page.locator(dockPane).boundingBox()).y)
    assert.equal(await height(grid), shortcutsHeight)
    assert.ok((await height(below)) >= 30)
  }
  const defaultDock = await height(dockPane)
  await dragDockToTop()
  const tallDock = await height(dockPane)
  assert.ok(tallDock > defaultDock)
  await page.locator('.dock-sash').press('ArrowUp')
  assert.equal(await height(dockPane), tallDock)
  assert.equal(await height(grid), shortcutsHeight)
  await page.locator('.dock-sash').press('ArrowDown')
  assert.equal(await height(dockPane), tallDock - 16)
  assert.equal(await height(grid), shortcutsHeight)
  await page.locator('.dock-sash').press('ArrowUp')
  await page.locator(sash).press('ArrowUp')
  assert.equal(await height(grid), shortcutsHeight - 16)
  assert.equal(await height(dockPane), tallDock)
  // 会话区占掉让出的空间后，恢复快捷入口默认高度也不能推动下边线。
  await page.locator('.dock-sash').press('ArrowUp')
  const fullDock = await height(dockPane)
  await page.locator(sash).dblclick()
  assert.equal(await height(dockPane), fullDock)
  assert.ok((await height(below)) >= 30)
  await page.locator('.dock-sash').dblclick()
  assert.equal(await height(dockPane), defaultDock)
  await page.locator(sash).press('Home')
  await settle()
  assert.equal(await height(grid), shortcutsHeight)
  await dragDockToTop()
  assert.equal(await height(dockPane), tallDock)
  console.log('Sessions boundary stops at the calendar minimum')

  // 3. 大高度偏好遇到矮窗或高缩放时，各区仍在侧栏内且可命中，恢复后偏好不变。
  const assertReachable = async (label) => {
    const areas = await page.evaluate(() => {
      const shell = document.querySelector('#workspace-sidebar').getBoundingClientRect()
      const check = (name, el, bounds = shell) => {
        const { top, bottom, left, width, height } = el.getBoundingClientRect()
        const hit = document.elementFromPoint(left + width / 2, top + height / 2)
        // Allow for fractional layout at high zoom.
        const inside = top >= bounds.top - 1 && bottom <= bounds.bottom + 1
        return { name, top, bottom, ok: height > 0 && inside && el.contains(hit) }
      }
      const area = document.querySelector('.standard-project-grid')
      const tiles = [...area.querySelectorAll('.activity-bar-icon')].map((el) =>
        check('shortcut row', el, area.getBoundingClientRect()),
      )
      return [
        tiles.find((tile) => tile.ok) ?? tiles[0],
        ...['.shortcut-sash', '.activity-calendar summary', '.dock-sash', '.dock-heading'].map(
          (selector) => check(selector, document.querySelector(selector)),
        ),
      ]
    })
    for (const area of areas) assert.ok(area.ok, label + ' ' + JSON.stringify(area))
    assert.ok((await height(grid)) >= 46, label + ' keeps one shortcut row')
    assert.ok((await height(below)) >= 30, label + ' keeps the calendar viewport')
  }
  const assertRestored = async () => {
    await resizeWindow(759)
    assert.equal(await height(grid), shortcutsHeight)
    assert.equal(await height(dockPane), tallDock)
  }
  for (const h of [650, 400, 300]) {
    await resizeWindow(h)
    await assertReachable(h + 'px')
    const summary = page.locator('.activity-calendar summary')
    await summary.click()
    await page.locator('.activity-calendar:not([open])').waitFor()
    await summary.click()
    await page.locator('.activity-calendar[open]').waitFor()
    // A plain click on a squeezed boundary must not overwrite the preference.
    await page.locator('.dock-sash').click()
    await assertRestored()
  }
  await resizeWindow(820)
  const originalZoom = await setZoom(5)
  try {
    await page.waitForFunction(() => window.innerHeight < 400)
    await settle()
    await assertReachable('Zoom level 5')
  } finally {
    await setZoom(originalZoom)
  }
  await page.waitForFunction(() => window.innerHeight === 820)
  await assertRestored()
  console.log('Short and zoomed windows keep every area reachable and restore preferences')
} catch (error) {
  if (session?.page && !session.page.isClosed())
    console.log((await session.page.locator('body').innerText()).slice(0, 800))
  throw error
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true })
}
