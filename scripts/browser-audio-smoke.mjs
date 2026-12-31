#!/usr/bin/env node
// 真实 Electron：后台项目网页发声时定位、静音、跳转、滚出兜底与停声。页面音量约 -50 dBFS。
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, writeFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

const runDir = await mkdtemp(join(tmpdir(), 'studio-browser-audio-'))
process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = runDir
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(47500 + Math.floor(Math.random() * 1000))
const studio = createDevelopmentSmoke(import.meta.url)
const root = await realpath(await mkdtemp(join(studio.home, '.cclink-studio-browser-audio-smoke-')))
const names = ['alpha', 'music', ...Array.from({ length: 12 }, (_, i) => `sample-project-${i}`)]
const paths = names.map((name) => join(root, name))
await Promise.all(paths.map((path) => mkdir(path)))
await mkdir(join(runDir, 'user-data'), { recursive: true })
await writeFile(
  join(runDir, 'user-data', 'settings.json'),
  JSON.stringify({
    lastWorkspacePath: paths[0],
    recentWorkspacePaths: paths,
    componentSetupPageSeenVersion: 99,
  }),
)
// 项目条与已登记项目来自同一份现场，和真实重启恢复一致。
await writeFile(
  join(runDir, 'user-data', 'workspace-state.json'),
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
          projectStrip: { version: 3, openProjectPaths: paths, openRemoteWorkspaceRefs: [] },
        },
      },
    },
    localWorkspaces: Object.fromEntries(
      paths.map((path) => [
        path,
        {
          workspaceKey: path,
          workspacePath: path,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      ]),
    ),
  }),
)
const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(`<!doctype html><meta charset="utf-8"><title>测试歌单</title><p>audio</p><script>
const c=new AudioContext(),o=c.createOscillator(),g=c.createGain();g.gain.value=0;
o.connect(g).connect(c.destination);o.start();window.play=(on)=>{g.gain.value=on?0.004:0;return c.resume()}</script>`)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}/`
const step = (text) => console.log('✓', text)
let page
try {
  const driver = await studio.launch()
  page = driver.page
  page.setDefaultTimeout(8_000)
  page.on('console', (message) => {
    if (message.type() === 'error') console.error('[renderer]', message.text().slice(0, 600))
  })
  await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {})
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  const open = (path) =>
    page.evaluate(async (path) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef({ kind: 'local', path })
    }, path)
  const activePath = () =>
    page.evaluate(async () => {
      const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
      return useWorkspaceStore.getState().activeWorkspaceRef.path
    })
  const speaker = page.getByRole('button', { name: /^music：/ })
  const summary = page.getByRole('button', { name: /^未显示的项目：/ })
  const tabId = await (async () => {
    await open(paths[1])
    return page.evaluate(
      async ({ url, path }) => {
        const { openDefaultBrowserTab } =
          await import('/src/features/web-resources/open-default-browser-tab.ts')
        return (await openDefaultBrowserTab({ kind: 'local', path }, { initialUrl: url })).tabId
      },
      { url, path: paths[1] },
    )
  })()
  const web = await driver.view(tabId, url)
  const tabSpeaker = page.locator(`[data-workbench-tab-id="${tabId}"] .page-audio-button`)
  await open(paths[0])
  assert.equal(await speaker.count(), 0)

  await web.evaluate(() => window.play(true))
  await speaker.waitFor()
  assert.match(await speaker.getAttribute('aria-label'), /1 个网页正在播放声音/)
  assert.equal(await summary.count(), 0)
  assert.equal(await activePath(), paths[0])
  await page.screenshot({ path: join(runDir, '1-background.png') })
  step('后台项目发声时，不切项目即可看到来源；没有多余的汇总喇叭')

  await speaker.click()
  const row = page.locator('.page-audio-row')
  await row.getByText('测试歌单').waitFor()
  await page.screenshot({ path: join(runDir, '2-popover.png') })
  await row.locator('.page-audio-button').click()
  await page.getByRole('button', { name: /^music：1 个网页已静音/ }).waitFor()
  await page.waitForTimeout(3_000)
  assert.equal(await speaker.count(), 1, '静音后网页仍在播放，应保留划掉的喇叭')
  assert.equal(await activePath(), paths[0])
  step('不切项目直接静音；播放未中断，保留划掉的喇叭')

  await page.keyboard.press('Escape')
  await row.waitFor({ state: 'detached' })
  await speaker.click()
  await row.locator('.page-audio-open').click()
  await tabSpeaker.waitFor()
  assert.equal(await activePath(), paths[1])
  assert.equal(
    await page.locator(`[data-workbench-tab-id="${tabId}"]`).getAttribute('aria-selected'),
    'true',
  )
  const speakerColor = () => tabSpeaker.locator('svg').evaluate((el) => getComputedStyle(el).color)
  const mutedColor = await speakerColor()
  await page.screenshot({ path: join(runDir, '3-tab.png') })
  step('两次点击到达发声标签')

  await tabSpeaker.click()
  await page
    .getByRole('button', { name: /^网页正在播放声音：点击静音/ })
    .first()
    .waitFor()
  await page.waitForTimeout(500) // 颜色过渡结束后再比较
  assert.notEqual(await speakerColor(), mutedColor, '发声与静音喇叭应有不同颜色')
  const tab = page.locator(`[data-workbench-tab-id="${tabId}"]`)
  await tab.click({ button: 'right', position: { x: 30, y: 12 } })
  await page.getByRole('menuitem', { name: /^.?\s*静音标签页/ }).click()
  await page.getByRole('button', { name: /^music：1 个网页已静音/ }).waitFor()
  await page.locator('.project-strip-item', { hasText: 'music' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: /取消静音此项目的网页/ }).click()
  await page.getByRole('button', { name: /^music：1 个网页正在播放/ }).waitFor()
  step('标签喇叭、标签右键与项目右键共用同一静音状态')

  for (const path of paths.slice(2)) await open(path)
  await page.locator('.project-strip-scroll').evaluate((el) => (el.scrollLeft = el.scrollWidth))
  await summary.waitFor()
  await page.screenshot({ path: join(runDir, '4-hidden.png') })
  await summary.click()
  await page.getByText('未显示在项目条中').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.project-strip-scroll').evaluate((el) => (el.scrollLeft = 0))
  await summary.waitFor({ state: 'detached' })
  step('来源滚出项目条时出现汇总喇叭，滚回后消失')

  await web.evaluate(() => window.play(false))
  await page.waitForTimeout(1_000)
  assert.equal(await speaker.count(), 1, '停声后应短暂保留，避免闪烁')
  await speaker.waitFor({ state: 'detached' })
  step('停声后延迟移除喇叭')

  await web.evaluate(() => window.play(true))
  await speaker.waitFor()
  await open(paths[1])
  await tab.hover()
  await tab.locator('.tab-close').click()
  await speaker.waitFor({ state: 'detached' })
  step('关闭标签后喇叭立即消失')
  console.log(JSON.stringify({ ok: true, runDir }))
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  console.error(error, runDir)
  process.exitCode = 1
} finally {
  server.close()
  await studio.stop()
  await rm(root, { recursive: true, force: true })
}
