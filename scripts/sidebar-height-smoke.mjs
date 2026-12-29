// Run against a built Studio. Check the fixed navigation and resizable sessions in disposable local and offline remote workspaces.
import { openCapabilityList, selectCapability, pinnedNames } from './sidebar-entry-lib.mjs'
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
    await page.locator('.cap-select-btn').waitFor()
    const wizard = page.getByRole('button', { name: '关闭首次使用' })
    if (await wizard.isVisible()) await wizard.click()
    await selectCapability(page, '结构设计')
    await page.locator('.activity-panel[data-panel="product-shape"]').waitFor()
    return page
  }
  let page = await open()
  const height = async (selector) => page.locator(selector).evaluate((el) => el.offsetHeight)
  const nav = '.activity-nav'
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
      const preview = await handle.evaluate((el) => el.nextElementSibling.offsetHeight)
      console.log(selector, 'drag', dy, 'preview', preview)
    }
    await page.mouse.up()
    if (edge) {
      const after = await page.locator(edge).boundingBox()
      assert.equal(after.y, startY + (cancel ? 0 : dy), edge + ' follows pointer')
    }
  }
  const checkFixed = async () => {
    assert.equal(await height(nav), 36)
    assert.equal(await page.locator('.shortcut-sash').count(), 0)
    const before = await page.locator('#project-sessions').boundingBox()
    await openCapabilityList(page)
    assert.deepEqual(await page.locator('#project-sessions').boundingBox(), before)
    await page.keyboard.press('Escape')
  }
  await checkFixed()
  const dock = page.locator('.dock-heading')
  if ((await dock.getAttribute('aria-expanded')) === 'false') await dock.click()
  const before = await height('#project-sessions')
  await drag('.dock-sash', 24, { cancel: true })
  assert.equal(await height('#project-sessions'), before)
  await drag('.dock-sash', 24)
  assert.equal(await height('#project-sessions'), before - 24)
  await selectCapability(page, '文件')
  await page.locator('.activity-panel[data-panel="files"]').waitFor()
  await checkFixed()
  await session.close()
  page = await open()
  await checkFixed()
  assert.equal(await height('#project-sessions'), before - 24)
  console.log('Session drag, cancellation and restart passed')
  await page.locator('.activity-bar .activity-all').click()
  await page.getByLabel('查找能力').fill('数据源')
  await page.keyboard.press('Enter')
  await page.locator('.activity-panel[data-panel="data-sources"]').waitFor()
  assert(!(await pinnedNames(page)).includes('数据源'))
  await page.locator('.activity-bar .activity-all').click()
  await page.getByRole('button', { name: '固定到常用：数据源' }).click()
  await page.getByRole('button', { name: '调整数据源顺序' }).press('ArrowUp')
  await page.keyboard.press('Escape')
  const savedOrder = await pinnedNames(page)
  assert.equal(savedOrder[0], '默认能力')
  assert.equal(savedOrder.at(-2), '数据源')
  const other = join(session.home, 'second-project')
  await mkdir(other)
  const selectProject = async (dir) => {
    await session.pickDirectory(dir)
    await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
    await page.getByRole('button', { name: /打开已有项目/ }).click()
    await page.locator(`.project-strip-item.active[data-project-path="${dir}"]:enabled`).waitFor()
    await checkFixed()
  }
  await selectProject(other)
  assert(!(await pinnedNames(page)).includes('数据源'))
  await selectProject(project)
  assert.deepEqual(await pinnedNames(page), savedOrder)
  const checkDefault = async () => {
    await selectCapability(page, '文件')
    await page.locator('.activity-panel[data-panel="files"]').waitFor()
    await checkFixed()
    await selectCapability(page, '默认能力')
    await page.locator('.activity-bar + #project-sessions.fill').waitFor()
    assert.equal(await page.locator('.sidebar-height-sash').count(), 0)
    await checkFixed()
  }
  await checkDefault()
  await page.locator('.project-strip-remote-item .project-strip-item').click()
  await page.locator('.project-strip-remote-item .active:enabled').waitFor()
  await checkDefault()
  await selectProject(project)
  assert.deepEqual(await pinnedNames(page), savedOrder)
  console.log('Local and remote default navigation and workspace preferences passed')

  await session.close()
  session = await makeHome(root, 'diary', { browserAutomationMode: 'legacy-cdp', background: true })
  page = await session.launch({ HOME: session.home, CODEX_HOME: join(root, 'codex'), TMPDIR: root })
  await firstUse(session)
  await page.locator('.activity-calendar[open] .diary-calendar').waitFor()
  const heading = page.locator('.dock-heading')
  if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click()
  await page.locator('.dock-sash').waitFor()
  await checkFixed()
  const sessions = await height('#project-sessions')
  const sessionsEdge = { edge: '#project-sessions' }
  await drag('.dock-sash', -32, sessionsEdge)
  assert.equal(await height('#project-sessions'), sessions + 32)
  await drag('.dock-sash', 16, sessionsEdge)
  assert.equal(await height('#project-sessions'), sessions + 16)
  await checkFixed()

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
  await selectCapability(page, '文件')
  await page.locator('.activity-panel').waitFor()
  await dockExpanded(false)
  await page.locator('.activity-panel-close').click()
  await page.locator('.activity-calendar[open]').waitFor()
  await dockExpanded(true)
  console.log('Short diary home keeps the persisted sessions state')

  // 2. 下边线拖到最上时只压缩日历；键盘和双击同样互不影响。
  await page.locator('.dock-sash').dblclick()
  await settle()
  const dragDockToTop = async () => {
    const top = (await page.locator(nav).boundingBox()).y
    await drag('.dock-sash', top - (await page.locator(dockPane).boundingBox()).y)
    assert.equal(await height(nav), 36)
    assert.ok((await height(below)) >= 30)
  }
  const defaultDock = await height(dockPane)
  await dragDockToTop()
  const tallDock = await height(dockPane)
  assert.ok(tallDock > defaultDock)
  await page.locator('.dock-sash').press('ArrowUp')
  assert.equal(await height(dockPane), tallDock)
  assert.equal(await height(nav), 36)
  await page.locator('.dock-sash').press('ArrowDown')
  assert.equal(await height(dockPane), tallDock - 16)
  assert.equal(await height(nav), 36)
  await page.locator('.dock-sash').press('ArrowUp')
  assert.equal(await height(dockPane), tallDock)
  await page.locator('.dock-sash').dblclick()
  assert.equal(await height(dockPane), defaultDock)
  await settle()
  assert.equal(await height(nav), 36)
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
      return [
        ...[
          '.cap-select-btn',
          '.activity-all',
          '.activity-calendar summary',
          '.dock-sash',
          '.dock-heading',
        ].map((selector) => check(selector, document.querySelector(selector))),
      ]
    })
    for (const area of areas) assert.ok(area.ok, label + ' ' + JSON.stringify(area))
    assert.equal(await height(nav), 36, label)
    assert.ok((await height(below)) >= 30, label + ' keeps the calendar viewport')
  }
  const assertRestored = async () => {
    await resizeWindow(759)
    assert.equal(await height(nav), 36)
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
