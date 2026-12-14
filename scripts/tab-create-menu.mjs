/** 切页栏「＋」菜单。label：网页 / Markdown / 终端 / 远程桌面 / 重新打开关闭的标签 / 最近关闭… */
export async function openTabCreateMenu(page, scope = page) {
  await scope.locator('.tab-create-plus-button:visible').first().click()
  const menu = page.getByRole('menu', { name: '新建', exact: true })
  await menu.waitFor({ state: 'visible', timeout: 10_000 })
  return menu
}

export async function createFromTabMenu(page, label, scope = page) {
  const menu = await openTabCreateMenu(page, scope)
  await menu.getByRole('menuitem', { name: label, exact: true }).click()
}
