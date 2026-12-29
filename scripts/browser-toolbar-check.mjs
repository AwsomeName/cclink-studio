import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createFromTabMenu, openTabCreateMenu } from './tab-create-menu.mjs'

const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}

// 两行时这一行叫「本页栏」；并入切页栏后按钮在标签行里，没有单独的工具栏。
export async function showBrowserToolbar(page) {
  await page
    .locator('.browser-page-bar, .browser-strip-controls')
    .first()
    .waitFor({ state: 'visible', timeout: 10_000 })
}

// The address input appears in place of the site name, as when the user clicks it.
export async function openBrowserAddressInput(page) {
  await showBrowserToolbar(page)
  const input = page.locator('.url-input')
  if (await input.isVisible()) return input
  await page.locator('.browser-site-chip').click()
  await input.waitFor({ state: 'visible', timeout: 10_000 })
  return input
}

// Runs only against the smoke runtime's isolated profile and local HTTP fixture.
export async function checkBrowserToolbar({
  page,
  rootDir,
  runDir,
  webFixtureOrigin,
  waitForAsyncFunction,
}) {
  const evidenceDir = join(runDir, 'browser-toolbar-evidence')
  await mkdir(evidenceDir, { recursive: true })
  await page.setViewportSize({ width: 1440, height: 920 })
  const browserTabId = await page.evaluate(
    async ({ rootDir, webFixtureOrigin }) => {
      const [{ useFsStore }, { useUIStore }, { openWebAccountDraftTab }, { useWorkspaceStore }] =
        await Promise.all([
          import('/src/stores/fs-store.ts'),
          import('/src/stores/ui-store.ts'),
          import('/src/features/web-resources/open-default-browser-tab.ts'),
          import('/src/stores/workspace-store.ts'),
        ])
      await useFsStore.getState().openRecentWorkspace(rootDir)
      useUIStore.getState().showPanel('files')
      useUIStore.getState().setSidebarWidth(240)
      useUIStore.getState().setAgentPanelMode('hidden', 'user')
      // The same site already has a saved login. Exercise the save form on a new account.
      const draft = await openWebAccountDraftTab(useWorkspaceStore.getState().activeWorkspaceRef, {
        title: '工具栏验收',
        initialUrl: `${webFixtureOrigin}/toolbar-responsive`,
      })
      if (!draft.success) throw new Error(draft.error || '工具栏验收未能创建新账号草稿')
      return draft.tabId
    },
    { rootDir, webFixtureOrigin },
  )
  await waitForAsyncFunction(
    page,
    async (tabId) =>
      (await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)).visibleUrl?.endsWith(
        '/toolbar-responsive',
      ),
    browserTabId,
  )
  const setCompact = (value) =>
    page.evaluate(async (autoHide) => {
      const { useSettingsStore } = await import('/src/stores/settings-store.ts')
      await useSettingsStore.getState().updateSettings({ browserAddressBarAutoHide: autoHide })
    }, value)
  // 先验收“并入切页栏”的单行布局；两行是默认值，结束时恢复。
  await setCompact(true)
  const actions = page.locator('.tab-create-plus-button').first()
  const createMenu = await openTabCreateMenu(page)
  const creationLabels = await createMenu
    .getByRole('menuitem')
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
  assert(
    JSON.stringify(creationLabels) ===
      JSON.stringify([
        '网页',
        'Markdown',
        '终端',
        '桌面 / 屏幕预览',
        '打开文件…',
        '打开文件夹…',
        '重新打开关闭的标签',
        '最近关闭…',
      ]),
    `creation strip has unexpected actions: ${JSON.stringify(creationLabels)}`,
  )

  await page.keyboard.press('Escape')
  await createMenu.waitFor({ state: 'hidden' })

  async function checkBounds() {
    const handle = await waitForAsyncFunction(
      page,
      async (tabId) => {
        // Compact: no row below the tabs unless a panel is open; the page starts under the chrome.
        const chromeBottom = Math.max(
          document.querySelector('.tab-bar').getBoundingClientRect().bottom,
          document.querySelector('.browser-toolbar-shell').getBoundingClientRect().bottom,
        )
        const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
        const layout = runtime.layout
        return (
          layout &&
          !layout.overlapsProtectedTop &&
          layout.rendererBounds.y >= chromeBottom - 1 &&
          layout.nativeBounds.y >= layout.nativeProtectedTop &&
          (await window.cclinkStudio.browser.getActiveViewId()) === tabId &&
          layout
        )
      },
      browserTabId,
      { timeout: 10_000 },
    )
    const layout = await handle.jsonValue()
    await handle.dispose()
    return layout
  }
  await page.getByRole('tab', { selected: true }).waitFor()
  await showBrowserToolbar(page)
  const bookmark = page.locator('.browser-bookmark-button:visible')
  await bookmark.waitFor()
  const wasBookmarked = await bookmark.getAttribute('aria-pressed')
  await bookmark.click()
  assert(
    (await bookmark.getAttribute('aria-pressed')) !== wasBookmarked,
    '顶部收藏按钮未切换收藏状态',
  )
  await bookmark.click()
  assert(
    (await bookmark.getAttribute('aria-pressed')) === wasBookmarked,
    '顶部收藏按钮未恢复原状态',
  )
  // Merely inspecting the current percentage must not turn off automatic fit.
  await page.evaluate((id) => window.cclinkStudio.browser.fitWidth(id), browserTabId)
  const more = page.getByRole('button', { name: '更多浏览器操作', exact: true })
  const zoomInput = page.getByLabel('浏览器缩放百分比')
  await more.click()
  await zoomInput.waitFor({ state: 'visible' })
  await page.getByRole('button', { name: '关闭浏览器选项', exact: true }).click()
  const unchangedZoomModes = []
  for (let sample = 0; sample < 5; sample++) {
    unchangedZoomModes.push(
      await page.evaluate(
        async (id) =>
          (await window.cclinkStudio.browser.getRuntimeDiagnostics(id)).viewState.zoomMode,
        browserTabId,
      ),
    )
    await page.waitForTimeout(50)
  }
  await more.click()
  await zoomInput.waitFor({ state: 'visible' })
  await page.setViewportSize({ width: 760, height: 920 })
  // Wait for the responsive controls to fold before dismissing the floating menu.
  await page.locator('.browser-page-bar').waitFor({ state: 'visible', timeout: 10_000 })
  await zoomInput.waitFor({ state: 'visible' })
  await page.keyboard.press('Escape')
  await page.locator('.browser-options-panel').waitFor({ state: 'hidden' })
  const restoredVisibleFocus = await page
    .getByRole('button', { name: '更多浏览器操作', exact: true })
    .evaluate((el) => el === document.activeElement)
  const expansionReview = { unchangedZoomModes, restoredVisibleFocus }
  await writeFile(
    join(evidenceDir, 'expansion-review.json'),
    JSON.stringify(expansionReview, null, 2),
  )
  assert(
    unchangedZoomModes.every((mode) => mode === 'fit') && restoredVisibleFocus,
    `opening/closing or resizing an expansion changed user state: ${JSON.stringify(expansionReview)}`,
  )
  const evidence = []
  for (const viewportWidth of [1440, 1000, 760]) {
    await page.setViewportSize({ width: viewportWidth, height: 920 })
    // Compact mode falls back to a separate page bar below 700px of workspace.
    const compact = await page.locator('.editor-groups').evaluate((el) => el.clientWidth >= 700)
    await page.locator(compact ? '.browser-site-chip' : '.browser-page-bar').waitFor()
    const geometry = await page.locator('.workbench').evaluate((workbench) => {
      const box = (selector) => {
        const r = workbench.querySelector(selector).getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, right: r.right }
      }
      return {
        width: workbench.clientWidth,
        actions: box('.tab-create-plus-button'),
        bar: box('.tab-bar'),
        site: box('.browser-site-chip, .browser-page-bar .url-input'),
        toolbar: box('.browser-strip-controls, .browser-page-bar'),
        more: box('.browser-more-button'),
      }
    })
    assert(geometry.site.width >= 60, `site name squeezed: ${JSON.stringify(geometry)}`)
    assert(geometry.more.right <= geometry.toolbar.right + 1, 'toolbar controls overflow')
    if (compact)
      assert(geometry.actions.right <= geometry.toolbar.x + 1, 'toolbar overlaps new actions')
    assert(geometry.actions.right <= geometry.bar.right + 1, 'new actions overflow tab bar')
    assert(await actions.isVisible(), 'creation entry hidden')
    const collapsedLayout = await checkBounds()
    const barBottom = await page
      .locator('.tab-bar')
      .evaluate((bar) => bar.getBoundingClientRect().bottom)
    assert(
      Math.abs(collapsedLayout.rendererBounds.y - barBottom - (compact ? 0 : 36)) < 4,
      `incorrect page offset: ${JSON.stringify({ compact, barBottom, collapsedLayout })}`,
    )
    await page
      .locator('.tab-bar')
      .screenshot({ path: join(evidenceDir, `tabs-${viewportWidth}.png`) })
    // Clicking the site name edits the address in place without moving the page.
    const address = await openBrowserAddressInput(page)
    if (!compact) await address.click()
    const addressWidth = await address.evaluate((el) => el.getBoundingClientRect().width)
    assert(addressWidth >= 200, `address input squeezed while editing: ${addressWidth}`)
    const editingLayout = await checkBounds()
    assert(
      Math.abs(editingLayout.nativeBounds.y - collapsedLayout.nativeBounds.y) < 1,
      'editing the address moved the native page',
    )
    await page
      .locator('.tab-bar')
      .screenshot({ path: join(evidenceDir, `editing-${viewportWidth}.png`) })
    await address.press('Escape')
    await page.locator(compact ? '.browser-site-chip' : '.browser-page-bar .url-input').waitFor()
    await page.getByRole('button', { name: '保存账号和登录状态', exact: true }).click()
    await page.getByLabel('账号手机号或平台用户名').waitFor({ state: 'visible' })
    const expandedLayout = await checkBounds()
    assert(
      expandedLayout.nativeBounds.y > collapsedLayout.nativeBounds.y + 40,
      'save form did not push native page down',
    )
    await page
      .locator('.browser-toolbar-shell')
      .screenshot({ path: join(evidenceDir, `save-${viewportWidth}.png`) })
    await page.keyboard.press('Escape')
    await page.locator('.browser-resource-save').waitFor({ state: 'hidden' })
    // Focus is restored on the next animation frame after the form is unmounted.
    const trigger = page.getByRole('button', { name: '保存账号和登录状态', exact: true })
    await page.waitForFunction(
      (el) => el === document.activeElement,
      await trigger.elementHandle(),
      { timeout: 3000 },
    )
    await page.getByRole('button', { name: '更多浏览器操作', exact: true }).click()
    await page.getByLabel('浏览器缩放百分比').waitFor({ state: 'visible' })
    // The floating menu replaces the live View with its snapshot until dismissed.
    await waitForAsyncFunction(
      page,
      async () => (await window.cclinkStudio.browser.getActiveViewId()) === null,
    )
    await page
      .locator('.browser-options-panel')
      .screenshot({ path: join(evidenceDir, `options-${viewportWidth}.png`) })
    const beforeZoom = await page.evaluate(
      (id) => window.cclinkStudio.browser.getRuntimeDiagnostics(id),
      browserTabId,
    )
    await page.getByLabel('浏览器缩放百分比').fill('177')
    await page.keyboard.press('Escape')
    await page.locator('.browser-options-panel').waitFor({ state: 'hidden' })
    await checkBounds()
    const afterZoom = await page.evaluate(
      (id) => window.cclinkStudio.browser.getRuntimeDiagnostics(id),
      browserTabId,
    )
    assert(
      beforeZoom.viewState.zoomFactor === afterZoom.viewState.zoomFactor,
      'Escape committed an unsubmitted zoom percentage',
    )
    await page.getByRole('button', { name: '更多浏览器操作', exact: true }).click()
    await page.getByRole('button', { name: '浏览历史', exact: true }).click()
    await page.locator('.browser-history-popover').waitFor({ state: 'visible' })
    await waitForAsyncFunction(
      page,
      async () => (await window.cclinkStudio.browser.getActiveViewId()) === null,
    )
    await page.keyboard.press('Escape')
    await page.locator('.browser-history-popover').waitFor({ state: 'hidden' })
    // Esc remounts the parent surface. It becomes visible after its anchor is measured.
    await page.locator('.browser-options-panel').waitFor({ state: 'visible', timeout: 10_000 })
    await page.keyboard.press('Escape')
    await page.locator('.browser-options-panel').waitFor({ state: 'hidden' })
    await checkBounds()
    evidence.push({ viewportWidth, ...geometry, collapsedLayout, expandedLayout })
  }

  // Real creation actions populate the strip; no synthetic DOM tabs.
  for (let index = 0; index < 10; index++) {
    await createFromTabMenu(page, 'Markdown')
  }
  const tabCount = await page.locator('.tab-strip [role="tab"]').count()
  assert(tabCount >= 11, 'multiple tabs were not created')
  for (const viewportWidth of [1440, 760]) {
    await page.setViewportSize({ width: viewportWidth, height: 920 })
    await page.waitForFunction(() => {
      const strip = document.querySelector('.tab-strip').getBoundingClientRect()
      const active = document
        .querySelector('.tab-strip [aria-selected="true"]')
        .getBoundingClientRect()
      return active.left >= strip.left - 1 && active.right <= strip.right + 1
    })
    const strip = page.locator('.tab-strip')
    assert(
      await strip.evaluate((el) => el.scrollWidth > el.clientWidth),
      'multitab strip did not overflow',
    )
    const fixed = await actions.boundingBox()
    const beforeScroll = await strip.evaluate((el) => el.scrollLeft)
    await strip.hover()
    await page.mouse.wheel(0, -240)
    await page.waitForFunction(
      (before) => document.querySelector('.tab-strip').scrollLeft < before - 10,
      beforeScroll,
    )
    assert(
      Math.abs((await actions.boundingBox()).x - fixed.x) < 1,
      'creation buttons moved with tabs',
    )
    const active = page.locator('.tab-strip [aria-selected="true"]')
    await active.focus()
    await active.press('Home')
    await page.waitForFunction(() => {
      const first = document.querySelector('.tab-strip-shell [role="tab"]')
      return first.getAttribute('aria-selected') === 'true'
    })
    await page.locator('.tab-strip-shell [aria-selected="true"]').press('End')
    await page.waitForFunction(() => {
      const tabs = document.querySelectorAll('.tab-strip [role="tab"]')
      const strip = document.querySelector('.tab-strip').getBoundingClientRect()
      const last = tabs[tabs.length - 1]
      return (
        last.getAttribute('aria-selected') === 'true' &&
        last.getBoundingClientRect().right <= strip.right + 1
      )
    })
    await page
      .locator('.tab-bar')
      .screenshot({ path: join(evidenceDir, `many-tabs-${viewportWidth}.png`) })
  }
  await page.evaluate(async (id) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    useTabStore.getState().activateTab(id)
  }, browserTabId)
  await checkBounds()
  const overflowButton = page.getByRole('button', { name: /^全部标签（/ })
  const menu = page.getByRole('menu', { name: '全部标签' })
  const pinned = page.locator('.tab-strip-shell .tab.pinned').first()
  const pinnedLeft = (await pinned.boundingBox())?.x
  const themeBefore = await page.evaluate(
    async () => (await import('/src/stores/theme-store.ts')).useThemeStore.getState().theme,
  )
  for (const theme of ['light', 'dark']) {
    await page.evaluate(
      async (value) =>
        (await import('/src/stores/theme-store.ts')).useThemeStore.getState().setTheme(value),
      theme,
    )
    await overflowButton.focus()
    await overflowButton.press('ArrowDown')
    await menu.waitFor()
    // 标签超过 8 个时先聚焦搜索框，方向键移动高亮行。
    await page.waitForFunction(() => document.activeElement?.matches('.tab-overflow-search'))
    await menu.getByRole('menuitemradio').first().focus()
    await page.keyboard.press('ArrowDown')
    const ring = await menu
      .locator(':focus-visible')
      .evaluate((el) => getComputedStyle(el).outlineWidth)
    assert(parseFloat(ring) >= 2, `missing ${theme} menu focus ring`)
    const hiddenView = await waitForAsyncFunction(
      page,
      async () => (await window.cclinkStudio.browser.getActiveViewId()) === null,
    )
    await hiddenView.dispose()
    await menu.screenshot({ path: join(evidenceDir, `menu-${theme}.png`) })
    await page.keyboard.press('Escape')
  }
  await page.evaluate(
    async (value) =>
      (await import('/src/stores/theme-store.ts')).useThemeStore.getState().setTheme(value),
    themeBefore,
  )
  await overflowButton.click()
  await menu.waitFor()
  const selectedItem = menu.getByRole('menuitemradio', { checked: true })
  await page.waitForFunction(() =>
    document.querySelector('.tab-overflow-row.highlighted [aria-checked="true"]'),
  )
  assert((await selectedItem.count()) === 1, 'menu lost the current tab')
  assert(
    (await menu.getByRole('menuitemradio').count()) ===
      (await page.locator('.tab-strip-shell [data-workbench-tab-id]').count()) +
        (await page.locator('.tab-pin-overflow option:not(:disabled)').count()),
    'menu omits tabs',
  )
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert(
    await overflowButton.evaluate((el) => el === document.activeElement),
    'menu did not return focus',
  )
  await checkBounds()
  await overflowButton.click()
  await selectedItem.waitFor()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await menu.waitFor({ state: 'hidden' })
  assert(
    (await page.locator('.browser-toolbar-shell').count()) === 0,
    'browser controls stayed on a document',
  )
  if (pinnedLeft !== undefined) {
    assert(
      (await pinned.boundingBox()).x === pinnedLeft,
      'switching to a document moved the pinned tabs',
    )
  }
  await overflowButton.click()
  const browserTitle = await page
    .locator(`[data-workbench-tab-id="${browserTabId}"] .tab-title`)
    .innerText()
  await menu.getByRole('menuitemradio', { name: browserTitle, exact: true }).click()
  await checkBounds()

  const checkRow = async () => {
    // 拆分后两侧的网页都有本页栏，只检查当前聚焦的一侧。
    const row = page.locator('.editor-group.focused .browser-page-bar')
    await row.waitFor()
    const bounds = await row.boundingBox()
    assert(bounds.height === 36, 'independent row is not 36px')
    const more = await row.locator('.browser-more-button').boundingBox()
    assert(more.x + more.width <= bounds.x + bounds.width + 1, 'independent toolbar overflowed')
    assert(
      (await page.locator('.tab-browser-controls-slot').count()) === 0,
      'compact mount in two-row layout',
    )
    await checkBounds()
  }
  await page.setViewportSize({ width: 1440, height: 920 })
  await page.locator('.browser-strip-controls').waitFor()
  await page.evaluate(
    async (id) =>
      (await import('/src/features/browser/browser-find-store.ts')).useBrowserFindStore
        .getState()
        .open(id),
    browserTabId,
  )
  const find = page.getByRole('textbox', { name: '在网页中查找' })
  await find.fill('toolbar')
  await find.press('Escape')
  await page.locator('.browser-unified-capsule .browser-site-chip').waitFor()
  await setCompact(false)
  await checkRow()
  await setCompact(true)
  await page.locator('.browser-unified-capsule .browser-site-chip').waitFor()
  await page.getByRole('button', { name: '向右拆分', exact: true }).click()
  await checkRow()
  await setCompact(false)
  await checkRow()
  await setCompact(true)
  await page.evaluate(async () =>
    (await import('/src/features/editor-groups/editor-groups-store.ts')).joinGroups(),
  )
  await page.locator('.browser-unified-capsule .browser-site-chip').waitFor()
  await checkBounds()
  // Browser status updates must not pull a manually scrolled tab strip back.
  await page.locator('.tab-strip').evaluate(async (strip) => {
    if (strip.scrollLeft === 0) return
    // Let the tab bar record the manual scroll before the zoom badge resizes it.
    const scrolled = new Promise((resolve) =>
      strip.addEventListener('scroll', resolve, { once: true }),
    )
    strip.scrollLeft = 0
    await scrolled
  })
  await page.evaluate((id) => window.cclinkStudio.browser.setZoom(id, 1.25), browserTabId)
  await waitForAsyncFunction(
    page,
    async (id) => {
      const { useBrowserStore } = await import('/src/stores/browser-store.ts')
      return useBrowserStore.getState().tabs[id]?.zoomFactor === 1.25
    },
    browserTabId,
  )
  assert(
    (await page.locator('.tab-strip').evaluate((el) => el.scrollLeft)) < 2,
    'browser status update reset the user tab scroll position',
  )
  await page.evaluate((id) => window.cclinkStudio.browser.fitWidth(id), browserTabId)
  await setCompact(false)
  await checkRow()
  await writeFile(
    join(evidenceDir, 'verification.json'),
    JSON.stringify({ tabCount, evidence }, null, 2),
  )
  await page.setViewportSize({ width: 1440, height: 920 })
  return `${tabCount} real tabs; viewport 1440/1000/760; fixed creation actions, address space, keyboard navigation, Escape, nested history, native page bounds verified; ${evidenceDir}`
}
