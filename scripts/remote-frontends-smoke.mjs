import { createServer } from 'node:http'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDevelopmentSmoke, waitForAsyncFunction } from './smoke-view-driver.mjs'
import { rememberOfflineProject } from './smoke-workspace-profile.mjs'
import { sidebarEntry } from './sidebar-entry-lib.mjs'

const directory = await mkdtemp(join(tmpdir(), 'studio-remote-frontends-'))
console.log('Isolated frontend smoke', directory)
const studio = createDevelopmentSmoke(import.meta.url, { directory, scenario: 'remote-frontends' })
const site = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' })
  res.end('<title>Local fixture</title><main>Local fixture page</main>')
})
let page
try {
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  const address = 'http://127.0.0.1:' + site.address().port + '/'
  const profile = join(directory, 'user-data')
  await mkdir(profile)
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({ componentSetupPageSeenVersion: 99, startupWorkspaceTarget: 'unfiled' }),
  )
  const session = await studio.launch()
  await session.fixture('scenario:site', address)
  page = session.page
  page.setDefaultTimeout(15000)
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  if (await button('关闭首次使用').isVisible()) await button('关闭首次使用').click()
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'simulated',
    workspaceId: '/demo',
    path: '/demo',
    endpointName: 'Smoke',
  }
  await rememberOfflineProject(page, ref)
  await page.evaluate(async (ref) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef(ref, { confirmedRemote: true })
  }, ref)
  const front = await sidebarEntry(page, '前端')
  assert(await front.isEnabled())
  assert(await (await sidebarEntry(page, '后端')).isDisabled())
  await front.click()
  await button('欢迎页').waitFor()
  assert.match(await button('本站').innerText(), /指向本机/)
  await button('欢迎页').click()
  await page.locator('.document-preview-slot').waitFor()
  const deadline = Date.now() + 15000
  while (!(await session.fixture('scenario:preview'))) {
    assert(Date.now() < deadline, 'remote assets')
    await page.waitForTimeout(150)
  }
  console.log('PASS remote HTML, script, stylesheet, image')
  await button('本站').click()
  await waitForAsyncFunction(
    page,
    async () =>
      (await import('/src/stores/tab-store.ts')).useTabStore.getState().getActiveTab()?.type ===
      'browser',
  )
  const active = await page.evaluate(async () =>
    (await import('/src/stores/tab-store.ts')).useTabStore.getState().getActiveTab(),
  )
  assert.equal(active.initialUrl, address)
  const browser = await session.view(active.id, address)
  await browser.getByText('Local fixture page').waitFor()
  assert.equal(active.workspaceRef.endpointId, ref.endpointId)
  console.log('PASS loopback label and browser tab ownership')
  await page.evaluate(async () => {
    const { ProjectSessionPort } =
      await import('/src/features/remote-session/project-session-port.ts')
    ProjectSessionPort.dispatch = async (_ref, _object, text, check, record, sent) => {
      check()
      if (!text.includes('frontends.json')) throw Error('wrong target')
      sent()
      record('fixture')
    }
    ProjectSessionPort.wait = async () =>
      new Promise((resolve) => {
        window.finishRename = resolve
      })
  })
  await button('更多操作 欢迎页').click()
  await page.getByText('重命名', { exact: true }).first().click()
  await page.getByLabel('页面名称', { exact: true }).fill('新首页')
  await button('保存登记').click()
  await page
    .locator('.frontend-sidebar')
    .getByText(/已发送/)
    .waitFor()
  await session.fixture('scenario:rename')
  await page.evaluate(() => window.finishRename())
  await page
    .locator('.frontend-sidebar')
    .getByText(/回读与预期不符/)
    .waitFor()
  assert(await button('欢迎页').isVisible())
  await session.fixture('scenario:reorder')
  await button('重新核对').click()
  await button('新首页').waitFor()
  await button('刷新列表').click()
  await page
    .locator('.frontend-sidebar')
    .getByText(/已回读远程文件并核验/)
    .waitFor()
  assert(await button('新首页').isVisible())
  console.log('PASS simulated session, verified rename and refresh')
} catch (error) {
  if (page)
    console.log(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 850),
    )
  throw error
} finally {
  try {
    await studio.stop()
  } finally {
    site.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}
