#!/usr/bin/env node
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

const studio = createDevelopmentSmoke(import.meta.url)
const { logFile } = studio
const results = []

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function readLog() {
  return readFile(logFile, 'utf8').catch(() => '')
}

async function callMcpTool(endpoint, name, args = {}) {
  const response = await fetch(endpoint, {
    signal: AbortSignal.timeout(20000),
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `${name}-${Date.now()}`,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const payload = await response.json()
  if (!response.ok || payload.error) {
    throw new Error(payload.error?.message || `MCP ${name} failed with ${response.status}`)
  }
  if (payload.result?.isError) {
    throw new Error(payload.result.content?.[0]?.text || `MCP ${name} returned an error`)
  }
  return payload.result
}

async function switchWorkspaceInApp(page, ref) {
  return page.evaluate(async (targetRef) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    return openWorkspaceRef(targetRef)
  }, ref)
}

// The store also retains detached tabs owned by other workspaces.
async function assertHiddenInOtherWorkspace(page, tabId, home, other) {
  const state = await page.evaluate(
    async ({ id, home, other }) => {
      const { useTabStore, currentTabWorkspace } = await import('/src/stores/tab-store.ts')
      const { tabs, activeTabId } = useTabStore.getState()
      const tab = tabs.find((t) => t.id === id)
      const current = currentTabWorkspace()
      return {
        inOther: current.kind === 'local' && current.path === other,
        active: activeTabId === id,
        owned: !tab || (tab.workspaceRef?.kind === 'local' && tab.workspaceRef.path === home),
        visible: Array.from(document.querySelectorAll('[data-workbench-tab-id]')).some(
          (node) => node.dataset.workbenchTabId === id,
        ),
      }
    },
    { id: tabId, home, other },
  )
  assert(
    state.inOther && state.owned && !state.active && !state.visible,
    'Cross-workspace projection: ' + JSON.stringify(state),
  )
}

async function check(name, operation) {
  try {
    const detail = await operation()
    results.push({ name, ok: true })
    console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
  } catch (error) {
    results.push({ name, ok: false, error })
    console.error(`FAIL ${name} - ${error instanceof Error ? error.message : String(error)}`)
    throw error
  }
}

const server = createServer((request, response) => {
  if (request.url?.startsWith('/download')) {
    response.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': 'attachment; filename="detachable-smoke.txt"',
    })
    response.end('detachable Browser download')
    return
  }
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'set-cookie': 'detachableSmokeSession=authenticated; HttpOnly; SameSite=Lax',
  })
  response.end(`<!doctype html><html><body style="height:10000px">
    <h1>Detachable M1</h1><input id="draft"><a id="popup" target="_blank" href="/popup">popup</a>
    <a id="download" href="/download">download</a>
    <script>window.__volatileMarker='initial'</script>
  </body></html>`)
})

let browser
let mainPage
let alternateWorkspace
try {
  alternateWorkspace = await mkdtemp(join(studio.home, 'workspace-b-'))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Local smoke server did not bind')
  const testUrl = `http://127.0.0.1:${address.port}/form`
  const primaryWorkspace = await mkdtemp(join(studio.home, 'workspace-a-'))
  const profile = join(studio.runDir, 'user-data')
  await mkdir(profile, { recursive: true })
  const localWorkspaces = Object.fromEntries(
    [primaryWorkspace, alternateWorkspace].map((path, index) => [
      String(index),
      {
        workspaceKey: path,
        workspacePath: path,
        ownerKey: null,
        updatedAt: Date.now(),
        storage: 'fallback',
        projectId: null,
      },
    ]),
  )
  await writeFile(
    join(profile, 'workspace-state.json'),
    JSON.stringify({ version: 2, workspaces: {}, localWorkspaces }),
  )
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      lastWorkspacePath: primaryWorkspace,
      recentWorkspacePaths: [primaryWorkspace, alternateWorkspace],
      componentSetupPageSeenVersion: 99,
    }),
  )
  browser = await studio.launch()
  mainPage = browser.page
  let endpoint
  await mainPage.waitForSelector('.main-window', { timeout: 30_000 })

  await mainPage.locator('.status-bar').waitFor()
  const dismiss = mainPage.getByRole('button', { name: '关闭首次使用', exact: true })
  if (await dismiss.isVisible()) await dismiss.click()
  await mainPage.evaluate(async (path) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    if (!(await openWorkspaceRef({ kind: 'local', path }))) throw Error('Workspace A not opened')
  }, primaryWorkspace)
  let tabId
  let identityBefore
  let browserPage
  let zoomBefore
  let taskRunId
  await check(
    'create an authenticated Browser View and establish volatile page state',
    async () => {
      tabId = await mainPage.evaluate(
        async ({ url, path }) => {
          const { openDefaultBrowserTab } =
            await import('/src/features/web-resources/open-default-browser-tab.ts')
          const result = await openDefaultBrowserTab(
            { kind: 'local', path },
            { title: 'Detachable M1', initialUrl: url, reuseSiteLogin: false },
          )
          if (!result.saveable) throw Error(result.error || 'Draft not allocated')
          return result.tabId
        },
        { url: testUrl, path: primaryWorkspace },
      )
      assert(tabId, 'Browser tab was not created')
      await mainPage.waitForFunction(
        async (id) => Boolean(await window.cclinkStudio.browser.getRuntimeIdentity(id)),
        tabId,
        { timeout: 15_000 },
      )
      browserPage = await browser.view(tabId, testUrl)
      await browserPage.locator('#draft').fill('unsent draft')
      await browserPage.evaluate(() => {
        window.__volatileMarker = 'preserve-me'
        document.documentElement.scrollTop = 640
        history.pushState({ smokeStep: 2 }, '', '/form?step=2')
      })
      await browserPage.waitForURL(testUrl + '?step=2', { waitUntil: 'commit', timeout: 8000 })
      await browserPage.waitForFunction(() => window.scrollY > 500)
      await mainPage.waitForFunction(
        async ({ id, url }) => {
          const { useBrowserStore } = await import('/src/stores/browser-store.ts')
          return useBrowserStore.getState().tabs[id]?.url === url
        },
        { id: tabId, url: testUrl + '?step=2' },
        { timeout: 8000 },
      )
      assert(
        await browser.fixture('hasTestCookie', tabId),
        'Authenticated Session cookie was not set',
      )
      await mainPage.evaluate((id) => window.cclinkStudio.browser.setZoom(id, 1.2), tabId)
      zoomBefore = await browserPage.evaluate(() => window.devicePixelRatio)
      await mainPage.waitForFunction(
        async (id) =>
          Math.abs(
            (await window.cclinkStudio.browser.getRuntimeDiagnostics(id))?.fitWidth
              ?.actualVisualScale - 1,
          ) < 0.001,
        tabId,
        { timeout: 10000 },
      )
      await browser.fixture('visualZoom', tabId)
      const visualScaleBeforeMove = await browserPage.evaluate(
        () => window.visualViewport?.scale ?? 1,
      )
      assert(
        Math.abs(visualScaleBeforeMove - 0.3) < 0.001,
        `Visual zoom precondition failed: ${visualScaleBeforeMove}`,
      )
      const task = await browser.fixture('startDetachedTask', tabId)
      taskRunId = task.taskId
      endpoint = task.endpoint
      identityBefore = await mainPage.evaluate(
        (id) => window.cclinkStudio.browser.getRuntimeIdentity(id),
        tabId,
      )
      return `tab=${tabId} generation=${identityBefore.runtimeGeneration} task=${taskRunId}`
    },
  )

  let auxiliaryPage
  await check(
    'move the Browser Tab through the production context-menu command into a visible auxiliary surface',
    async () => {
      const browserTab = mainPage.getByRole('tab').filter({ hasText: 'Detachable M1' }).first()
      await browser.fixture('focusMain')
      await browserTab.click({ button: 'right' })
      await mainPage.getByRole('menu', { name: '上下文菜单' }).waitFor({ state: 'visible' })
      await mainPage.getByRole('menuitem', { name: '移至新窗口' }).click()
      auxiliaryPage = await browser.auxiliary()
      await auxiliaryPage.waitForSelector('.auxiliary-browser-window', { timeout: 10_000 })
      const surfaceBounds = await auxiliaryPage.locator('.auxiliary-browser-surface').boundingBox()
      assert(
        surfaceBounds && surfaceBounds.width > 0 && surfaceBounds.height > 0,
        `Auxiliary Browser surface is not visible: ${JSON.stringify(surfaceBounds)}`,
      )
      const preloadReady = await auxiliaryPage.evaluate(() => Boolean(window.cclinkAuxiliary))
      assert(preloadReady, 'Minimal auxiliary preload was not exposed')
      await auxiliaryPage.evaluate(() => {
        window.__detachableOwnerEvents = { tasks: [], downloads: [], nativeMenus: [] }
        window.cclinkAuxiliary.onTaskChanged(({ task }) => {
          window.__detachableOwnerEvents.tasks.push({ tabId: task.tabId, status: task.status })
        })
        window.cclinkAuxiliary.onDownloadChanged(({ download }) => {
          window.__detachableOwnerEvents.downloads.push({
            tabId: download.tabId,
            status: download.status,
            filename: download.suggestedFilename,
          })
        })
        window.cclinkAuxiliary.onNativeContextMenuOpened((payload) => {
          window.__detachableOwnerEvents.nativeMenus.push(payload)
        })
      })
      const mainProjection = await mainPage.evaluate(async (id) => {
        const { useWorkbenchWindowStore } = await import('/src/stores/workbench-window-store.ts')
        return useWorkbenchWindowStore.getState().placements[id]
      }, tabId)
      assert(mainProjection?.windowId.startsWith('aux-'), 'Main renderer did not hide detached tab')
      await mainPage.evaluate(async (id) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const { flushPendingWorkbenchTabWrites } = await import('/src/utils/workbench-tab-model.ts')
        const moved = useTabStore.getState().tabs.find((t) => t.id === id)
        if (!moved?.webResourceDraftRef || !moved.browserProfile) throw Error('Draft lost on move')
        await flushPendingWorkbenchTabWrites()
      }, tabId)
      return `${mainProjection.windowId} with ${surfaceBounds.width}x${surfaceBounds.height} surface; transient draft move succeeded before persistence`
    },
  )

  await check('reload the main renderer without duplicating the detached Tab', async () => {
    await mainPage.reload({ waitUntil: 'domcontentloaded' })
    await mainPage.waitForSelector('.main-window', { timeout: 30_000 })
    await mainPage.waitForFunction(
      async (id) => {
        const { useWorkbenchWindowStore } = await import('/src/stores/workbench-window-store.ts')
        return useWorkbenchWindowStore.getState().placements[id]?.windowId.startsWith('aux-')
      },
      tabId,
      { timeout: 10_000 },
    )
    assert(
      (await mainPage.getByRole('tab').filter({ hasText: 'Detachable M1' }).count()) === 0,
      'Detached Browser Tab was rendered again after main reload',
    )
    assert(!browserPage.isClosed(), 'Detached Browser Page closed during main reload')
    assert(
      (await browserPage.locator('#draft').inputValue()) === 'unsent draft',
      'Detached Browser state changed during main reload',
    )
    return 'placement hydrated before Browser reconciliation; no duplicate Tab appeared'
  })

  await check(
    'keep the main Workbench usable for real Editor input while Browser is detached',
    async () => {
      await mainPage.evaluate(async () => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        useTabStore.getState().openTab({
          type: 'editor',
          title: 'M1 主窗口草稿',
          icon: '📄',
          forceNew: true,
        })
      })
      const editor = mainPage.locator('.tiptap').first()
      await editor.waitFor({ state: 'visible', timeout: 5_000 })
      await editor.click()
      await mainPage.keyboard.type('main editor remains usable')
      assert(
        (await editor.textContent())?.includes('main editor remains usable'),
        'Main Editor did not accept input while Browser was detached',
      )
      assert(!browserPage.isClosed(), 'Detached Browser closed while editing in main')
      return 'main Editor accepted input without disturbing the Browser Page'
    },
  )

  await check(
    'preserve WebContents/Page identity, form, scroll and volatile JavaScript state',
    async () => {
      assert(!browserPage.isClosed(), 'Original Playwright Page was closed')
      const state = await browserPage.evaluate(() => ({
        draft: document.querySelector('#draft')?.value,
        marker: window.__volatileMarker,
        scrollY: window.scrollY,
        href: location.href,
        step: history.state?.smokeStep,
      }))
      const identityAfter = await mainPage.evaluate(
        (id) => window.cclinkStudio.browser.getRuntimeIdentity(id),
        tabId,
      )
      assert(
        JSON.stringify(identityAfter) === JSON.stringify(identityBefore),
        'Runtime identity changed',
      )
      assert(state.draft === 'unsent draft', 'Unsubmitted form state was lost')
      assert(state.marker === 'preserve-me', 'Volatile JavaScript state was lost')
      assert(state.scrollY > 500, 'Scroll position was lost')
      assert(
        browserPage.url() === testUrl + '?step=2' &&
          state.href === browserPage.url() &&
          state.step === 2,
        'In-page history position was lost: ' +
          JSON.stringify({ url: browserPage.url(), ...state }),
      )
      const authenticated = await browser.fixture('hasTestCookie', tabId)
      assert(authenticated, 'Authenticated Session was lost')
      const zoomAfter = await browserPage.evaluate(() => window.devicePixelRatio)
      assert(Math.abs(zoomAfter - zoomBefore) < 0.001, 'Browser zoom state changed')
      const visualScaleAfter = await browserPage.evaluate(() => window.visualViewport?.scale ?? 1)
      assert(
        Math.abs(visualScaleAfter - 1) < 0.001,
        `Detached Browser retained stale visual zoom: ${visualScaleAfter}`,
      )
      await browser.fixture('restoreZoomLimits', tabId)
      const runtimeDiagnostic = await mainPage.evaluate(
        (id) => window.cclinkStudio.browser.getRuntimeDiagnostics(id),
        tabId,
      )
      assert(
        Math.abs((runtimeDiagnostic.fitWidth?.actualVisualScale ?? 0) - 1) < 0.001,
        `Main diagnostics missed visual zoom reset: ${JSON.stringify(runtimeDiagnostic.fitWidth)}`,
      )
      return 'same Page/runtime generation; visual scale reset to 1'
    },
  )

  await check(
    'route BrowserTask, download, native menu, find and popup from the auxiliary owner',
    async () => {
      await mainPage.evaluate((id) => window.cclinkStudio.browser.pauseTask(id), taskRunId)
      await auxiliaryPage.waitForFunction(
        (id) =>
          window.__detachableOwnerEvents.tasks.some(
            (event) => event.tabId === id && event.status === 'paused',
          ),
        tabId,
      )
      await auxiliaryPage.waitForFunction(() =>
        /任务：paused/.test(
          document.querySelector('.auxiliary-browser-activity')?.textContent || '',
        ),
      )
      await mainPage.evaluate((id) => window.cclinkStudio.browser.resumeTask(id), taskRunId)
      // Electron has one native debugger per view. Give the authenticated
      // task exclusive ownership, then inspect the same native page again.
      await browser.fixture('releasePage', tabId)
      await callMcpTool(endpoint, 'browser_screenshot', {})

      await mainPage.evaluate(() => window.cclinkStudio.agent.setPermissionMode('auto'))
      try {
        const downloadPromise = callMcpTool(endpoint, 'browser_wait_for_download', {
          timeout: 10_000,
        }).catch((error) => error)
        await callMcpTool(endpoint, 'browser_click', { selector: '#download' })
        const downloadResult = await downloadPromise
        if (downloadResult instanceof Error) throw downloadResult
      } finally {
        await browser.fixture('releaseSession')
        await mainPage.evaluate(() => window.cclinkStudio.agent.setPermissionMode('strict'))
      }
      await auxiliaryPage.waitForFunction(
        (id) =>
          window.__detachableOwnerEvents.downloads.some(
            (event) => event.tabId === id && event.status === 'completed',
          ),
        tabId,
      )
      await auxiliaryPage.waitForFunction(() =>
        /下载：completed/.test(
          document.querySelector('.auxiliary-browser-activity')?.textContent || '',
        ),
      )
      const taskAfterDownload = await mainPage.evaluate(
        (id) => window.cclinkStudio.browser.getTask(id),
        taskRunId,
      )
      assert(taskAfterDownload?.downloadIds.length === 1, 'Download was not linked to BrowserTask')

      browserPage = await browser.view(tabId, testUrl + '?step=2')
      assert(
        await browserPage.evaluate(() => window.__volatileMarker === 'preserve-me'),
        'MCP reloaded the page',
      )
      await browserPage.locator('h1').click({ button: 'right' })
      await auxiliaryPage.waitForFunction(
        (id) => window.__detachableOwnerEvents.nativeMenus.some((event) => event.tabId === id),
        tabId,
      )
      await browserPage.keyboard.press('Escape').catch(() => undefined)
      await browser.fixture('focusAuxiliary')

      await mainPage.evaluate(
        (id) => window.cclinkStudio.browser.dispatchFindShortcutForSmoke(id),
        tabId,
      )
      const findInput = auxiliaryPage.getByRole('textbox', { name: '在页面中查找' })
      await findInput.waitFor({ state: 'visible', timeout: 5_000 })
      await findInput.fill('Detachable')
      await auxiliaryPage.waitForFunction(() =>
        /1\/1/.test(document.querySelector('.auxiliary-browser-find')?.textContent || ''),
      )
      await auxiliaryPage.getByTitle('关闭查找').click()

      await browserPage.locator('#popup').click()
      const popupTabId = await mainPage
        .waitForFunction(
          async () => {
            const { useTabStore } = await import('/src/stores/tab-store.ts')
            return useTabStore.getState().tabs.find((tab) => tab.id.startsWith('browser-popup-'))
              ?.id
          },
          undefined,
          { timeout: 10_000 },
        )
        .then((handle) => handle.jsonValue())
      assert(popupTabId, 'Auxiliary popup was not adopted into the main host')
      const popupIdentity = await mainPage.evaluate(
        (id) => window.cclinkStudio.browser.getRuntimeIdentity(id),
        popupTabId,
      )
      assert(popupIdentity?.tabId === popupTabId, 'Popup runtime was not registered')
      await mainPage.evaluate((id) => {
        void window.cclinkStudio.browser.destroyView(id)
        void import('/src/stores/tab-store.ts').then(({ useTabStore }) =>
          useTabStore.getState().closeTab(id),
        )
      }, popupTabId)
      await mainPage.evaluate((id) => window.cclinkStudio.browser.finishTask(id), taskRunId)
      return 'task/download/menu/find events stayed with owner and popup was adopted by main'
    },
  )

  await check(
    'keep the auxiliary Browser alive through the production workspace transition',
    async () => {
      const switched = await switchWorkspaceInApp(mainPage, {
        kind: 'local',
        path: alternateWorkspace,
      })
      assert(switched, 'Production workspace transition to B was rejected')
      assert(!browserPage.isClosed(), 'Browser Page closed after main workspace switch')
      assert(
        await auxiliaryPage.locator('.auxiliary-browser-window').isVisible(),
        'Auxiliary shell disappeared',
      )
      await assertHiddenInOtherWorkspace(mainPage, tabId, primaryWorkspace, alternateWorkspace)
      const marker = await browserPage.evaluate(() => window.__volatileMarker)
      assert(marker === 'preserve-me', 'Browser state changed after workspace switch')
      return 'auxiliary remains bound to original workspace'
    },
  )

  await check(
    'return while main is in workspace B, then restore the Tab only in workspace A',
    async () => {
      // Returning the tab closes the sender. It can disappear before Playwright
      // acknowledges the click. Still verify placement, runtime and both workspaces below.
      try {
        await auxiliaryPage.getByRole('button', { name: '送回主窗口' }).click()
      } catch (error) {
        if (
          !auxiliaryPage.isClosed() ||
          !String(error).includes('Target page, context or browser has been closed')
        )
          throw error
      }
      if (!auxiliaryPage.isClosed()) await auxiliaryPage.waitForEvent('close', { timeout: 10000 })
      await mainPage.waitForFunction(
        async (id) => {
          const { useWorkbenchWindowStore } = await import('/src/stores/workbench-window-store.ts')
          return useWorkbenchWindowStore.getState().placements[id]?.windowId === 'main'
        },
        tabId,
        { timeout: 10_000 },
      )
      const identityReturned = await mainPage.evaluate(
        (id) => window.cclinkStudio.browser.getRuntimeIdentity(id),
        tabId,
      )
      assert(
        JSON.stringify(identityReturned) === JSON.stringify(identityBefore),
        'Return rebuilt runtime',
      )
      assert(!browserPage.isClosed(), 'Browser Page closed during return')
      await assertHiddenInOtherWorkspace(mainPage, tabId, primaryWorkspace, alternateWorkspace)
      const switchedBack = await switchWorkspaceInApp(mainPage, {
        kind: 'local',
        path: primaryWorkspace,
      })
      assert(switchedBack, 'Production workspace transition back to A was rejected')
      await mainPage.waitForFunction(
        async (id) => {
          const { useTabStore } = await import('/src/stores/tab-store.ts')
          return useTabStore.getState().tabs.some((tab) => tab.id === id)
        },
        tabId,
        { timeout: 10_000 },
      )
      const restoredTab = mainPage.getByRole('tab').filter({ hasText: 'Detachable M1' }).first()
      await restoredTab.waitFor({ state: 'visible', timeout: 5_000 })
      await restoredTab.click()
      return 'auxiliary disposed in B; Tab became visible only after returning to A'
    },
  )

  await check('move through the real command palette and native-close back to main', async () => {
    await browser.fixture('focusMain')
    await mainPage.keyboard.press('Meta+Shift+P')
    const paletteInput = mainPage.getByPlaceholder('输入命令...')
    await paletteInput.waitFor({ state: 'visible', timeout: 5_000 })
    await paletteInput.fill('移至新窗口')
    await mainPage.locator('.command-palette-item').filter({ hasText: '移至新窗口' }).click()
    const nativeClosePage = await browser.auxiliary()
    await nativeClosePage.locator('.auxiliary-browser-window').waitFor()
    await browser.fixture('closeAuxiliary')
    await mainPage.waitForFunction(
      async (id) => {
        const { useWorkbenchWindowStore } = await import('/src/stores/workbench-window-store.ts')
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const placement = useWorkbenchWindowStore.getState().placements[id]
        return (
          placement?.windowId === 'main' &&
          placement.active &&
          useTabStore.getState().activeTabId === id
        )
      },
      tabId,
      { timeout: 10_000 },
    )
    const identityAfterNativeClose = await mainPage.evaluate(
      (id) => window.cclinkStudio.browser.getRuntimeIdentity(id),
      tabId,
    )
    assert(
      JSON.stringify(identityAfterNativeClose) === JSON.stringify(identityBefore),
      'Native auxiliary close destroyed or rebuilt the Browser runtime',
    )
    return 'native close returned the Page and synchronized the highlighted active Tab'
  })

  let restoredBrowserPage
  await check('normalize a detached Tab to main across a real App restart', async () => {
    const browserTab = mainPage.getByRole('tab').filter({ hasText: 'Detachable M1' }).first()
    await browserTab.click()
    await browser.fixture('focusMain')
    await browserTab.click({ button: 'right' })
    await mainPage.getByRole('menu', { name: '上下文菜单' }).waitFor({ state: 'visible' })
    await mainPage.getByRole('menuitem', { name: '移至新窗口' }).click()
    const detachedBeforeRestart = await browser.auxiliary()
    await detachedBeforeRestart.waitForSelector('.auxiliary-browser-window', { timeout: 10_000 })
    browser = await studio.launch()
    mainPage = browser.page
    await mainPage.waitForSelector('.main-window', { timeout: 30_000 })
    await mainPage.waitForFunction(
      async (id) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        return useTabStore.getState().tabs.some((tab) => tab.id === id)
      },
      tabId,
      { timeout: 15_000 },
    )
    assert(
      (await browser.fixture('auxiliaryCount')) === 0,
      'M1 unexpectedly restored an auxiliary placement',
    )

    const restoredTab = mainPage.getByRole('tab').filter({ hasText: 'Detachable M1' }).first()
    await restoredTab.waitFor({ state: 'visible', timeout: 10_000 })
    await restoredTab.click()
    await mainPage.waitForFunction(
      async (id) => Boolean(await window.cclinkStudio.browser.getRuntimeIdentity(id)),
      tabId,
      { timeout: 15_000 },
    )
    restoredBrowserPage = await browser.view(tabId, [testUrl, testUrl + '?step=2'])
    assert(!restoredBrowserPage.isClosed(), 'Restored Browser Page did not become usable in main')
    return 'logical tabId restored in main and no auxiliary placement was recreated'
  })

  await check('explicit Tab close releases View, Page and BrowserTask association', async () => {
    const closeTask = await mainPage.evaluate(
      (id) => window.cclinkStudio.browser.startTask(id, 'explicit close cleanup smoke'),
      tabId,
    )
    const browserTab = mainPage.getByRole('tab').filter({ hasText: 'Detachable M1' }).first()
    await browserTab.locator('.tab-close').click()
    await mainPage.waitForFunction(
      async (id) => !(await window.cclinkStudio.browser.getRuntimeIdentity(id)),
      tabId,
      { timeout: 10_000 },
    )
    await mainPage.waitForFunction(
      async (id) => {
        const task = await window.cclinkStudio.browser.getTask(id)
        return task?.status === 'cancelled' && task.failureReason === 'tab_closed'
      },
      closeTask.id,
      { timeout: 10_000 },
    )
    if (!restoredBrowserPage.isClosed()) {
      await restoredBrowserPage.waitForEvent('close', { timeout: 10_000 })
    }
    assert(restoredBrowserPage.isClosed(), 'Playwright Page survived explicit Tab close')
    const tabStillPresent = await mainPage.evaluate(async (id) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      return useTabStore.getState().tabs.some((tab) => tab.id === id)
    }, tabId)
    assert(!tabStillPresent, 'Logical Browser Tab survived explicit close')
    return 'runtime removed, Page closed and task cancelled with tab_closed'
  })

  await check('close the main window with an auxiliary open and exit the App cleanly', async () => {
    const shutdownTabId = await mainPage.evaluate(async (url) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
      useTabStore.getState().openTab({
        type: 'browser',
        title: 'Detachable Shutdown',
        icon: '🌐',
        initialUrl: url,
        workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
        forceNew: true,
      })
      return useTabStore.getState().activeTabId
    }, testUrl)
    assert(shutdownTabId, 'Shutdown Browser tab was not created')
    await mainPage.waitForFunction(
      async (id) => Boolean(await window.cclinkStudio.browser.getRuntimeIdentity(id)),
      shutdownTabId,
      { timeout: 15_000 },
    )
    const shutdownTab = mainPage.locator('[data-workbench-tab-id="' + shutdownTabId + '"]')
    await browser.fixture('focusMain')
    await shutdownTab.click({ button: 'right' })
    await mainPage.getByRole('menu', { name: '上下文菜单' }).waitFor({ state: 'visible' })
    await mainPage.getByRole('menuitem', { name: '移至新窗口' }).click()
    const shutdownAuxiliary = await browser.auxiliary()
    await shutdownAuxiliary.waitForSelector('.auxiliary-browser-window', { timeout: 10_000 })

    const beforeCloseLog = await readLog()
    const closeResult = await mainPage.evaluate(() => window.cclinkStudio.window.requestClose())
    assert(closeResult.success, 'Trusted main renderer close request was rejected')
    await browser.waitForExit()
    const shutdownLog = await readLog()
    assert(
      shutdownLog.slice(beforeCloseLog.length).includes('[CCLink Studio] 优雅退出完成'),
      'App did not complete graceful shutdown',
    )
    return 'main close requested App quit; auxiliary did not orphan the process'
  })
} finally {
  server.close()
  await studio.stop()
  if (alternateWorkspace) await rm(alternateWorkspace, { recursive: true, force: true })
}

const failed = results.filter((result) => !result.ok)
if (failed.length) {
  console.error(`\nDetachable tabs M1 smoke failed: ${failed.length}/${results.length}`)
  process.exit(1)
}
console.log(`\nDetachable tabs M1 smoke passed: ${results.length}/${results.length}`)
