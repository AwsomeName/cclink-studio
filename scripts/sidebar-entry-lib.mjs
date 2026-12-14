// Popup contents are portalled outside the navigation grid.
export async function sidebarEntry(page, name) {
  const bar = page.locator('.activity-bar')
  if (!(await bar.isVisible())) await page.locator('[data-project-nav-button]').click()
  const direct = bar
    .getByRole('button', { name, exact: true })
    .and(page.locator(':not(.activity-mode)'))
  if (await direct.isVisible()) return direct
  if (name === '浏览器' || name === 'Terminal') {
    const create = page.getByRole('button', { name: '新建页面', exact: true })
    if ((await create.getAttribute('aria-expanded')) !== 'true') await create.click()
    return page
      .locator('.activity-popup')
      .getByRole('button', { name: name === '浏览器' ? '收藏与浏览记录' : '终端管理', exact: true })
  }
  const mode = ['写作', '文章发布', '视频创作', '产品造型', '硬件生产', '周期值守'].includes(name)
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
