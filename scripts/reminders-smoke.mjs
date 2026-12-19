// Run with node scripts/reminders-smoke.mjs. Use a disposable Studio profile and project.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile, access } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'

await mkdir('.cache', { recursive: true })
const root = await realpath(await mkdtemp(resolve('.cache/reminders-')))
console.log('Isolated test directory', root)
let s
try {
  process.env.DIARY_BUILD = join(root, 'out')
  execFileSync(
    resolve('node_modules/.bin/electron-vite'),
    ['build', '--outDir', process.env.DIARY_BUILD, '--logLevel', 'error'],
    { stdio: 'inherit', timeout: 720000 },
  )
  s = await makeHome(root, 'Mac')
  const bin = join(root, 'bin')
  await mkdir(bin)
  for (const name of ['codex', 'claude', 'agy', 'opencode'])
    await writeFile(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  const env = { PATH: bin + ':' + process.env.PATH, HOME: s.home, CODEX_HOME: join(root, 'codex') }
  const page = await s.launch(env)
  page.setDefaultTimeout(45000)
  const project = await firstUse(s, { disableAutomation: true })
  const click = (loc, name) => loc.getByRole('button', { name, exact: true }).last().click()
  await click(page, '项目设置')
  const panel = page.locator('.project-settings-page .reminders')
  await click(panel, '新建提醒')
  await panel.getByLabel('规则').selectOption('每天')
  await panel.getByLabel('时间', { exact: true }).fill('10:30')
  await panel.getByPlaceholder('通知内容').fill('起身喝水')
  await click(panel, '确认创建 1 项')
  await panel.getByText('打开文档', { exact: true }).waitFor()
  const studio = page.locator('.settings-content .reminders')
  await click(page, 'Studio 设置')
  await page.locator('.settings-nav-item').filter({ hasText: '通知与提醒' }).click()
  await click(studio, '打开文档')
  const editor = studio.getByLabel('提醒 Markdown 原文')
  const raw = await editor.inputValue()
  assert(raw.includes('每天 10:30'))
  await editor.fill(raw.replace('10:30', '10:25') + '\n备注保留\n')
  await click(studio, '保存文档')
  await studio
    .getByText(/每天 10:25/)
    .first()
    .waitFor()
  await click(studio, '跳过下次')
  await studio.getByText(/已跳过/).waitFor()
  await click(studio, '暂停')
  await studio.getByText('启用', { exact: true }).waitFor()
  await click(studio, '新建提醒')
  await studio.getByLabel('规则').selectOption('每天')
  await studio.getByPlaceholder('通知内容').fill('个人计划')
  await click(studio, '确认创建 1 项')
  await studio.getByText('个人计划', { exact: true }).first().waitFor()
  await s.close()
  const next = await s.launch(env)
  next.setDefaultTimeout(45000)
  await click(next, 'Studio 设置')
  await next.locator('.settings-nav-item').filter({ hasText: '通知与提醒' }).click()
  const data = await next.evaluate(() =>
    window.cclinkStudio.scheduledTasks.reminder({ action: 'list' }),
  )
  assert(data.ok)
  assert.equal(data.items.length, 2)
  const local = data.items.find((i) => i.scope === project)
  assert(local && !local.enabled)
  assert(
    local.raw.includes('每天 10:25') &&
      local.raw.includes('备注保留') &&
      !local.raw.includes('10:30'),
  )
  assert.equal(await readFile(join(project, '提醒', '本机', local.file), 'utf8'), local.raw)
  const personal = data.items.find((i) => i.scope === null)
  assert(personal.enabled && personal.upcoming.length === 1)
  assert.equal(await readFile(join(s.profile, 'reminders', personal.file), 'utf8'), personal.raw)
  await click(next.locator('.settings-content .reminders'), '启用')
  await next
    .locator('.settings-content .reminders')
    .getByText('跳过下次', { exact: true })
    .nth(1)
    .waitFor()
  console.log('PASS project → Studio → Markdown → skip → pause → personal → restart → enable')
} catch (e) {
  if (s?.page)
    console.error(
      (
        await s.page
          .locator('body')
          .innerText({ timeout: 2000 })
          .catch(() => '')
      ).slice(-1450),
    )
  throw e
} finally {
  await s?.close().catch(() => s.app?.process().kill())
  await rm(root, { recursive: true, force: true })
  await assert.rejects(access(root), { code: 'ENOENT' })
  console.log('Cleaned', root)
}
