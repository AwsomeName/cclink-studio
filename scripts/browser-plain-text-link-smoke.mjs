#!/usr/bin/env node
import { createServer } from 'node:http'
import { mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

const studio = createDevelopmentSmoke(import.meta.url)
let browser = null
let page = null
let workspacePath = null
const site = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end(
    '<!doctype html><html><body style="margin: 0; overflow-x: hidden"><main style="width: 1800px; padding: 24px"><p>系统访问地址：<u><span id="plain-url" style="color: blue">https://example.com/plain-text-target</span></u>。</p><a id="real-link" href="#native-link">真实链接</a></main></body></html>',
  )
})

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function browserTabCount() {
  return page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    return useTabStore.getState().tabs.filter((tab) => tab.type === 'browser').length
  })
}

async function waitForNewBrowserTab(previousCount, timeoutMs = 10_000) {
  await page.waitForFunction(
    async (count) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      return useTabStore.getState().tabs.filter((tab) => tab.type === 'browser').length > count
    },
    previousCount,
    { timeout: timeoutMs },
  )
}

async function restoreSourceTab(sourceTabId) {
  await page.evaluate(async (tabId) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const store = useTabStore.getState()
    for (const tab of [...store.tabs]) {
      if (tab.type === 'browser' && tab.id !== tabId) store.closeTab(tab.id)
    }
    useTabStore.getState().activateTab(tabId)
  }, sourceTabId)
  await page.waitForFunction(async (tabId) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    return useTabStore.getState().activeTabId === tabId
  }, sourceTabId)
}

async function main() {
  workspacePath = await mkdtemp(join(studio.home, 'plain-link-'))
  await new Promise((ok) => site.listen(0, '127.0.0.1', ok))
  const sourceUrl = 'http://127.0.0.1:' + site.address().port + '/plain-link.html'
  const profile = join(studio.runDir, 'user-data')
  await mkdir(profile, { recursive: true })
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspacePath,
      recentWorkspacePaths: [workspacePath],
      componentSetupPageSeenVersion: 99,
    }),
  )
  browser = await studio.launch()
  page = browser.page
  const dismiss = page.getByRole('button', { name: '关闭首次使用' })
  if (await dismiss.isVisible()) await dismiss.click()
  const sourceTabId = await page.evaluate(
    async ({ path, url }) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      const workspaceRef = { kind: 'local', path }
      await openWorkspaceRef(workspaceRef)
      const { openDefaultBrowserTab } =
        await import('/src/features/web-resources/open-default-browser-tab.ts')
      const result = await openDefaultBrowserTab(workspaceRef, {
        title: '纯文本 URL smoke',
        initialUrl: url,
      })
      return result.tabId
    },
    { path: workspacePath, url: sourceUrl },
  )
  const browserPage = await browser.view(sourceTabId, sourceUrl)
  assert(sourceTabId, 'source Browser tab is not active')

  await page.evaluate((tabId) => window.cclinkStudio.browser.setZoom(tabId, 1), sourceTabId)
  await browserPage.mouse.move(300, 150)
  await browserPage.mouse.wheel(240, 0)
  await browserPage.waitForFunction(() => (document.scrollingElement?.scrollLeft ?? 0) > 0)
  await browserPage.evaluate(() => {
    if (document.scrollingElement) document.scrollingElement.scrollLeft = 0
  })
  console.log('PASS hidden horizontal overflow responds to trackpad-style wheel input')

  const nativeCount = await browserTabCount()
  await browserPage.locator('#real-link').click()
  await browserPage.waitForURL(`${sourceUrl}#native-link`)
  assert((await browserTabCount()) === nativeCount, 'real anchor was incorrectly forced into a tab')
  await browserPage.evaluate(() => history.replaceState(null, '', location.pathname))
  console.log('PASS real anchors keep native page behavior')

  let before = await browserTabCount()
  await browserPage.locator('#plain-url').click({ position: { x: 40, y: 8 } })
  await waitForNewBrowserTab(before)
  console.log('PASS direct click opens a new Browser tab')

  await restoreSourceTab(sourceTabId)
  before = await browserTabCount()
  await browserPage.locator('#plain-url').click({
    modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'],
    position: { x: 60, y: 8 },
  })
  await waitForNewBrowserTab(before)
  console.log('PASS Cmd/Ctrl + click opens a new Browser tab')

  await restoreSourceTab(sourceTabId)
  await browserPage.locator('#plain-url').click({ button: 'right', position: { x: 80, y: 8 } })
  const selected = await browserPage.evaluate(() => globalThis.getSelection()?.toString() ?? '')
  assert(selected === 'https://example.com/plain-text-target', `unexpected selection: ${selected}`)
  console.log('PASS right click exposes the exact URL to the native context menu')

  await browserPage.keyboard.press('Escape')
  await browserPage.mouse.click(8, 120, { button: 'right' })
  const staleSelection = await browserPage.evaluate(
    () => globalThis.getSelection()?.toString() ?? '',
  )
  assert(
    staleSelection === '',
    `plain-text URL selection leaked to another target: ${staleSelection}`,
  )
  console.log('PASS a later context menu cannot reuse a stale auto-selected URL')
}

try {
  await main()
} finally {
  site.close()
  site.closeAllConnections()
  await studio.stop()
  if (workspacePath) await rm(workspacePath, { recursive: true, force: true })
}
