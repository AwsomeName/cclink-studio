// Real Electron: a connected remote desktop survives switching to another project and back,
// on the same VNC socket; closing the Tab still disconnects at once. Uses a local fake RFB
// server (security type None) and an isolated home/profile. Build first:
//   pnpm exec electron-vite build --outDir .cache/diary-build
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { withDesktopSmoke } from './remote-desktop-smoke-fixture.mjs'
import { join } from 'node:path'
import { firstUse } from './diary-acceptance-lib.mjs'
import { createFromTabMenu } from './tab-create-menu.mjs'

await withDesktopSmoke(async ({ s, launch, port, stats }) => {
  const projectA = join(s.home, 'project-a')
  const projectB = join(s.home, 'project-b')
  await mkdir(projectA, { recursive: true })
  await mkdir(projectB, { recursive: true })
  try {
    const page = await launch()
    await firstUse(s, {})
    const open = async (path) => {
      await s.pickDirectory(path)
      await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
      await page.getByRole('button', { name: /打开已有项目/ }).click()
      const item = page.locator(`.project-strip-item[data-project-path="${path}"]`).first()
      await item.waitFor()
      return item
    }
    const itemA = await open(projectA)
    const itemB = await open(projectB)
    await itemA.click()
    await page.locator(`.project-strip-item.active[data-project-path="${projectA}"]`).waitFor()

    await createFromTabMenu(page, '桌面 / 屏幕预览')
    await page.getByRole('button', { name: '远程 VNC', exact: true }).click()
    const desk = page.locator('section.remote-desktop:not([hidden])')
    await desk.getByLabel('主机名或 IP').fill('127.0.0.1')
    await desk.locator('summary').click()
    await desk.getByLabel('屏幕共享端口').fill(String(port))
    await desk.getByRole('button', { name: '连接', exact: true }).click()
    await desk.locator('.remote-desktop-screen canvas').waitFor()
    assert.equal(stats.opened, 1)
    await page.screenshot({ path: join(s.home, '1-connected-in-a.png') })

    // Switch to B: the desktop leaves the tab bar but the socket stays open.
    await itemB.click()
    await page.locator(`.project-strip-item.active[data-project-path="${projectB}"]`).waitFor()
    assert.equal(await page.locator('.tab.remote-desktop-live').count(), 0, 'not shown in B')
    await page.waitForTimeout(3000)
    assert.equal(stats.closed, 0, 'socket survives the switch')
    await page.screenshot({ path: join(s.home, '2-in-b.png') })

    // Back to A: the same Tab returns still connected, without a new connection.
    await itemA.click()
    await page.locator(`.project-strip-item.active[data-project-path="${projectA}"]`).waitFor()
    const tab = page.locator('.tab.remote-desktop-live')
    await tab.waitFor()
    await tab.click()
    await desk.locator('.remote-desktop-screen canvas').waitFor()
    assert.equal(await desk.locator('form.remote-desktop-form').count(), 0, 'no reconnect form')
    assert.equal(stats.opened, 1, 'no second connection')
    assert.equal(stats.closed, 0, 'still the original socket')
    await page.screenshot({ path: join(s.home, '3-back-in-a.png') })

    // Closing the Tab is not parking: it disconnects immediately.
    await tab.hover()
    await tab.locator('.tab-close').click()
    const deadline = Date.now() + 5000
    while (stats.closed === 0 && Date.now() < deadline) await page.waitForTimeout(100)
    assert.equal(stats.closed, 1, 'closing the Tab disconnects')

    // Closing a project disconnects its parked desktop at once instead of after ten minutes.
    await createFromTabMenu(page, '桌面 / 屏幕预览')
    await page.getByRole('button', { name: '远程 VNC', exact: true }).click()
    await desk.getByRole('combobox').selectOption({ label: `127.0.0.1 · 127.0.0.1` })
    await desk.getByRole('button', { name: '连接', exact: true }).click()
    await desk.locator('.remote-desktop-screen canvas').waitFor()
    assert.equal(stats.opened, 2)
    await itemB.click()
    await page.locator(`.project-strip-item.active[data-project-path="${projectB}"]`).waitFor()
    await page.waitForTimeout(1000)
    assert.equal(stats.closed, 1, 'parked while A is still open')
    await itemA.click({ button: 'right' })
    await page.locator('[data-context-action="project.close"]', { hasText: '关闭项目' }).click()
    await itemA.waitFor({ state: 'detached' })
    const closeDeadline = Date.now() + 5000
    while (stats.closed < 2 && Date.now() < closeDeadline) await page.waitForTimeout(100)
    assert.equal(stats.closed, 2, 'closing the project disconnects its parked desktop')
    console.log(
      'PASS remote desktop survives project switch; closing the Tab or the project disconnects',
    )
  } catch (e) {
    await s.fail(e)
  }
})
