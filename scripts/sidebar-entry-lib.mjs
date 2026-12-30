// Both menus are portalled outside the sidebar. Open them through the real controls.
export async function openCapabilityList(page) {
  const trigger = page.locator('.activity-nav .cap-select-btn')
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
  const list = page.getByRole('listbox', { name: '常驻能力列表' })
  await list.waitFor()
  return list
}

export async function selectCapability(page, name) {
  const list = await openCapabilityList(page)
  const option = list.getByRole('option', { name, exact: true })
  if (await option.count()) await option.click()
  else await (await sidebarEntry(page, name)).click()
  await list.waitFor({ state: 'detached' })
}

export async function pinnedNames(page) {
  const list = await openCapabilityList(page)
  const names = await list
    .locator('[data-pinned="true"]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')))
  await page.keyboard.press('Escape')
  await list.waitFor({ state: 'detached' })
  return names
}

// Popup contents are portalled outside the navigation grid.
export async function sidebarEntry(page, name) {
  const bar = page.locator('.activity-bar')
  if (!(await bar.isVisible())) await page.locator('[data-project-nav-button]').click()
  const trigger = bar.locator('.activity-all')
  if (name === '全部') return trigger
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
  const popup = page.locator('.cap-directory')
  await popup.getByRole('button').first().waitFor()
  return popup.getByRole('button', { name, exact: true })
}

// Scenarios that revisit a particular diary page exercise the persistent shortcut.
export async function pinSidebarEntries(page, ...names) {
  const bar = page.locator('.activity-bar')
  await bar.locator('.activity-all').click()
  const directory = page.locator('.cap-directory')
  await directory.waitFor()
  for (const name of names) {
    const pin = directory
      .locator('.cap-pin')
      .and(directory.getByRole('button', { name: '固定到常用：' + name, exact: true }))
    if (await pin.count()) {
      await pin.click()
      await directory.getByRole('button', { name: '移出常用：' + name, exact: true }).waitFor()
    }
  }
  await page.keyboard.press('Escape')
  await directory.waitFor({ state: 'hidden' })
}

export async function openPanelCommand(page, label) {
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+P' : 'Control+Shift+P')
  await page.getByPlaceholder('输入命令...').fill(label)
  await page.locator('.command-palette-item').filter({ hasText: label }).click()
}

export async function openAffairHistory(page) {
  await openPanelCommand(page, '查看历史网页事务')
  await page.locator('.activity-panel[data-panel="affairs"]').waitFor()
}

export async function selectHosting(page, target, service = '后台任务') {
  await selectCapability(page, target === 'frontend' ? '前端' : '后端')
  if (target === 'local')
    await page
      .locator('.hosting-sidebar')
      .getByRole('button', { name: service, exact: true })
      .click()
}

export async function openProjectApps(page) {
  const manager = page.locator('.project-apps')
  if (await manager.isVisible()) return
  await page
    .locator('.project-strip-item.active[data-project-path]')
    .first()
    .click({ button: 'right' })
  await page.getByText('项目设置', { exact: true }).last().click()
  const settings = page.locator('.workspace-settings-form')
  const manage = settings.getByText('管理应用', { exact: true })
  await manage.waitFor({ state: 'attached' })
  const collapsed = settings.locator('details.project-app-choice:not([open]) summary')
  if (await collapsed.count()) await collapsed.click()
  await manage.click()
  await manager.waitFor()
}
