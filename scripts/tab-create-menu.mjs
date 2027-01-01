export async function openTabCreateMenu(page, scope = page) {
  await scope.locator('.tab-more-button:visible').first().click()
  const menu = page.getByRole('menu', { name: '更多', exact: true })
  await menu.waitFor({ state: 'visible', timeout: 10_000 })
  return menu
}

export async function createFromTabMenu(page, label, scope = page) {
  const selector = {
    网页: '.tab-new-browser',
    终端: '.tab-new-terminal',
    远程桌面: '.remote-desktop-launch',
    桌面: '.remote-desktop-launch',
    '桌面 / 屏幕预览': '.remote-desktop-launch',
  }[label]
  const previous =
    label === '网页'
      ? await page
          .locator('[data-workbench-tab-id]')
          .evaluateAll((tabs) => tabs.map((tab) => tab.dataset.workbenchTabId))
      : null
  const direct = scope.locator('.tab-quick-tools ' + selector + ':visible').first()
  if (selector && (await direct.isVisible())) await direct.click()
  else {
    const menu = await openTabCreateMenu(page, scope)
    label =
      {
        网页: '新建网页',
        终端: '新建终端',
        Markdown: '新建 Markdown',
        '最近关闭…': '全部关闭记录与浏览历史…',
      }[label] ?? label
    await menu.getByRole('menuitem', { name: label, exact: true }).click()
  }
  if (previous)
    await page.waitForFunction(
      (ids) => {
        const group = document.querySelector('.editor-group.focused') ?? document
        const active = group.querySelector('.tab.active[data-workbench-tab-id]')
        return (
          active &&
          !ids.includes(active.dataset.workbenchTabId) &&
          group.querySelector('.url-input:focus')
        )
      },
      previous,
      { timeout: 15000 },
    )
}

export async function assertProjectMenu(menu) {
  const rows = await menu.getByRole('menuitem').evaluateAll((items) =>
    items.map((item) => ({
      label: item.getAttribute('aria-label'),
      batch: item.closest('[role="group"][aria-label="最近关闭"]')
        ? item.dataset.closedBatchId
        : undefined,
    })),
  )
  const labels = rows.map((row) => row.label)
  const middle = rows.slice(4, -1)
  if (
    labels.slice(0, 4).join() !== '新建 Markdown,连接其他 VNC…,打开文件…,打开文件夹…' ||
    labels.at(-1) !== '全部关闭记录与浏览历史…' ||
    middle.length > 5 ||
    middle.some((row) => !row.batch) ||
    new Set(middle.map((row) => row.batch)).size !== middle.length
  )
    throw Error('更多菜单条目或最近关闭区块异常 ' + JSON.stringify(rows))
}
