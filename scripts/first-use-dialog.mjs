/**
 * A clean profile with no project to restore shows the 我的空间 setup over the workbench. It also
 * hides web pages, so close it as a user would. Never submits: setup would write to the real home.
 */
export async function closeFirstUseDialog(page, timeout = 5_000) {
  const close = page.getByRole('button', { name: '关闭首次使用' })
  const shown = await close.waitFor({ state: 'visible', timeout }).then(
    () => true,
    () => false,
  )
  if (!shown) return
  await close.click()
  await close.waitFor({ state: 'hidden' })
}
