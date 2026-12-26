import { makeHome } from './diary-acceptance-lib.mjs'
import { mkdtemp, rm, realpath, stat, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-memory-check-')))
console.log('隔离目录', root)
let session
try {
  session = await makeHome(root, 'home', {
    browserAutomationMode: 'legacy-cdp',
    background: true,
    launchTimeout: 60000,
  })
  const start = () =>
    session.launch({
      HOME: session.home,
      CFFIXED_USER_HOME: session.home,
      CODEX_HOME: join(root, 'codex'),
      CCLINK_STUDIO_PACKAGED_SMOKE: '1',
    })
  let page = await start()
  const click = async (name) => page.getByRole('button', { name, exact: true }).first().click()
  const enter = async () => {
    await page.locator('.app-topbar-global-group .app-topbar-memory').waitFor()
    await page.locator('.app-topbar-global-group .app-topbar-memory').click()
    await page.locator('#studio-memory-page .pm-page').waitFor()
  }
  await page.locator('.main-window').waitFor()
  await enter()
  // Symmetric toggle back to workbench and re-enter without initializing 我的空间
  await page.locator('.app-topbar-global-group .app-topbar-memory').click()
  await page.locator('#studio-memory-page').waitFor({ state: 'detached' })
  await enter()
  await page.locator('.pm-folders .pm-row button').click()
  await page.getByLabel('文件夹名称').fill('写作')
  await click('确认保存范围')
  await page.locator('.pm-folders>button').filter({ hasText: '写作' }).click()
  await click('＋ 新建记忆')
  await page.locator('dialog.pm input[aria-label="标题"]').fill('周报')
  await page.locator('dialog.pm textarea').fill('先写结论')
  await click('确认保存')
  await page
    .locator('.pm-grid pre')
    .getByText('先写结论')
    .or(page.locator('.pm-grid pre').filter({ hasText: '先写结论' }))
    .first()
    .waitFor()
  await page
    .locator('.pm-page input[type=file]')
    .setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('第二条') })
  await click('确认保存')
  await page.locator('.pm-grid pre').filter({ hasText: '第二条' }).waitFor()
  await page.locator('.pm-page input[type=search]').fill('结论')
  await page.locator('.pm-grid pre').filter({ hasText: '先写结论' }).waitFor()
  await page.locator('.pm-grid article').getByText('文件夹设置').click()
  await page.locator('dialog.pm input[type=checkbox]').first().check()
  await click('确认保存范围')
  await click('调整范围与注入')
  await page.locator('dialog.pm input[type=checkbox]').last().check()
  await click('确认保存')
  await page
    .locator('.pm-page')
    .getByText(/已开启全局注入/)
    .waitFor()
  await page
    .locator('.pm-page')
    .getByRole('button', { name: /同步管理/ })
    .click()
  await page.locator('dialog.pm input[aria-label="GitHub 私有仓库"]').waitFor()
  await page.locator('dialog.pm').getByRole('button', { name: 'Cloudflare', exact: true }).click()
  assert.ok(await page.locator('dialog.pm').getByText('一键部署私人阅读服务').isDisabled())
  await click('关闭')
  await session.close()
  const file = join(session.profile, 'personal-memory.json')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).entries.length, 2)
  page = await start()
  await page.locator('.main-window').waitFor()
  await enter()
  await page.locator('.pm-item').filter({ hasText: '周报' }).click()
  await page
    .locator('.pm-page')
    .getByText(/已开启全局注入/)
    .waitFor()
  await click('编辑、移动或删除')
  await page.locator('dialog.pm select').first().selectOption({ label: '未分类' })
  await click('确认保存')
  await page
    .locator('.pm-page')
    .getByText(/文件夹未授权/)
    .waitFor()
  await click('编辑、移动或删除')
  await click('删除')
  await click('确认删除')
  await page.locator('.pm-grid pre').filter({ hasText: '第二条' }).waitFor()
  assert.ok(!(await readFile(file, 'utf8')).includes('先写结论'))
  console.log('PASS 个人记忆 · 新建、导入、搜索、授权、重启、移动、删除、未授权部署拦截')
} catch (e) {
  if (session?.page && !session.page.isClosed())
    console.error(
      (
        await session.page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(0, 1200),
    )
  throw e
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true })
  assert.equal(await stat(root).catch(() => null), null)
}
