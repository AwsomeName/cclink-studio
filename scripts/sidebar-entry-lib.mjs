export async function sidebarGridRows(buttons) {
  return buttons.evaluateAll((nodes) => {
    const counts = new Map()
    for (const button of nodes) {
      if (button.scrollWidth > button.clientWidth) throw Error(button.innerText + ' 超出按钮')
      counts.set(button.offsetTop, (counts.get(button.offsetTop) ?? 0) + 1)
    }
    return [...counts.values()]
  })
}

// Legacy Owner scenarios use the compatibility panel from Studio settings.
export async function openBotList(page) {
  if (await page.locator('.own-bot-list').isVisible()) return
  const settings = page.getByRole('button', { name: 'Studio 设置', exact: true })
  if ((await settings.getAttribute('aria-expanded')) !== 'true') await settings.click()
  await page.locator('.settings-nav-item').filter({ hasText: 'Bot 全局默认' }).click()
  await page.getByRole('button', { name: '旧版 Bot 管理', exact: true }).click()
  await page.locator('.own-bot-list').waitFor()
}

// Popup contents are portalled outside the navigation grid.
export async function sidebarEntry(page, name) {
  const bar = page.locator('.activity-bar')
  if (!(await bar.isVisible())) await page.locator('[data-project-nav-button]').click()
  const direct = bar.getByRole('button', { name, exact: true })
  if (await direct.isVisible()) return direct
  const trigger = bar.locator('.activity-all')
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
  const popup = page.locator('.activity-popup')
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
    const tile = bar.getByRole('button', { name, exact: true })
    if (!(await tile.count())) {
      await directory.getByRole('button', { name: '固定到常用：' + name, exact: true }).click()
      await tile.waitFor()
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
