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

// Popup contents are portalled outside the navigation grid.
export async function sidebarEntry(page, name) {
  const bar = page.locator('.activity-bar')
  if (!(await bar.isVisible())) await page.locator('[data-project-nav-button]').click()
  const direct = bar
    .getByRole('button', { name, exact: true })
    .and(page.locator(':not(.activity-mode)'))
  if (await direct.isVisible()) return direct
  const mode = ['写作', '文章发布', '视频创作', '结构设计', '新建工作模式'].includes(name)
  const trigger = bar.locator(mode ? '.activity-mode' : '.activity-more')
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click()
  const popup = page.locator('.activity-popup')
  // The popup is hidden until it is positioned; checking earlier would toggle 更多工作模式 by mistake.
  await popup.getByRole('button').first().waitFor()
  const entry = popup.getByRole('button', { name, exact: true })
  if (mode && !(await entry.isVisible()) && (await popup.locator('summary').count()))
    await popup.locator('summary').click()
  return entry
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
