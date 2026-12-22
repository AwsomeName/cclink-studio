// An isolated profile has no remembered file access. Use the same picker as a new user.
export async function openHomeProject(session, project) {
  const page = session.page
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('新建或打开项目').waitFor()
  const close = button('关闭首次使用')
  if (await close.isVisible()) await close.click()
  await session.pickDirectory(project)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator('[data-project-path="' + project + '"][aria-current="page"]')
    .first()
    .waitFor()
}
