// Real workbench, isolated HOME. Mock only the native folder picker and Git transport.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, realpath, rm, writeFile, readFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selectHosting, selectCapability } from './sidebar-entry-lib.mjs'
import { makeHome } from './diary-acceptance-lib.mjs'
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'project-app-')))
console.log('Project app smoke:', root)
let s, page
const git = (cwd, ...args) =>
  execFileSync(
    '/usr/bin/git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      ...args,
    ],
    { cwd, encoding: 'utf8', env: { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: '1' } },
  ).trim()
try {
  s = await makeHome(root, 'home', { browserAutomationMode: 'legacy-cdp' })
  const parent = join(s.home, 'projects')
  const folder = join(parent, 'ordinary')
  const bin = join(root, 'bin')
  await mkdir(bin)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'notes.md'), 'unchanged')
  await writeFile(
    join(bin, 'git'),
    '#!/bin/sh\nexec /usr/bin/git -c "url.' +
      root +
      '/fixtures/.insteadOf=https://fixture.invalid/" "$@"\n',
    { mode: 0o755 },
  )
  const launch = async () => {
    page = await s.launch({
      HOME: s.home,
      CFFIXED_USER_HOME: s.home,
      CODEX_HOME: join(root, 'codex'),
      PATH: bin + ':' + process.env.PATH,
      CCLINK_STUDIO_PACKAGED_SMOKE: '1',
    })
    await s.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(1620, 1020),
    )
    page.setDefaultTimeout(30000)
    page.on('pageerror', (e) => console.log('renderer', e.message.slice(0, 120)))
    const close = page.getByRole('button', { name: '关闭首次使用' }).first()
    if (await close.isVisible()) await close.click()
  }
  await launch()
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const panel = page.locator('.wo-panel')
  const pick = (name) => panel.getByRole('button', { name }).first().click()
  const open = () => click('新建或打开项目')
  const settings = async (path) => {
    await page
      .locator('[data-project-path="' + path + '"]')
      .first()
      .click({ button: 'right' })
    await page.getByText('项目设置', { exact: true }).last().click()
    await page.locator('.workspace-settings-form .project-app-choice').waitFor()
  }
  const resumeApp = async () => {
    await selectCapability(page, '默认能力')
    await page.getByRole('group', { name: '项目首页工具栏' }).waitFor()
    await selectHosting(page, 'frontend')
    await page
      .locator('.hosting-sidebar')
      .getByRole('button', { name: '项目自定义应用', exact: true })
      .click()
  }
  const stop = async () => {
    page.once('dialog', (d) => d.accept())
    await click('更多项目操作')
    await click('停用项目应用')
    await page.locator('.custom-home').waitFor({ state: 'detached' })
  }
  await open()
  await s.pickDirectory(folder)
  await pick('打开文件夹')
  await panel.waitFor({ state: 'hidden' })
  const toolbar = page.getByRole('group', { name: '项目首页工具栏' })
  const tools = async () => {
    await toolbar.getByRole('button', { name: '刷新项目' }).click()
    await toolbar.getByRole('button', { name: 'Git 同步' }).click()
    await page.getByRole('dialog', { name: 'Git 同步' }).waitFor()
  }
  await tools()
  await page
    .getByRole('dialog', { name: 'Git 同步' })
    .getByRole('button', { name: '初始化本地 Git' })
    .click()
  await page.getByText('关联已有的 GitHub 空私有仓库').waitFor()
  assert.equal(git(folder, 'remote'), '')
  assert.equal(git(folder, 'for-each-ref', 'refs/heads'), '')
  await page.keyboard.press('Escape')
  await settings(folder)
  assert.equal(await toolbar.count(), 0)
  await page.locator('details.project-app-choice:not([open]) summary').click()
  await click('添加空白模板并预览')
  await click('确认启用此版本')
  await page.locator('.custom-status').waitFor()
  await tools()
  await page.getByText('关联已有的 GitHub 空私有仓库').waitFor()
  await page.keyboard.press('Escape')
  await stop()
  assert.equal(await readFile(join(folder, 'notes.md'), 'utf8'), 'unchanged')
  const code = await readFile(join(folder, '应用/App.tsx'), 'utf8')
  assert((await lstat(join(folder, '.git'))).isDirectory())
  console.log('PASS ordinary open, explicit Git init, template review, activate and disable')
  await open()
  await pick('新建项目')
  await panel.getByLabel('新项目名称').fill('design')
  await s.pickDirectory(parent)
  await pick('选择父目录')
  await panel.getByRole('checkbox', { name: /添加项目应用/ }).check()
  await pick('仅在本机创建')
  await click('仅打开项目')
  await page.locator('.custom-home').waitFor({ state: 'detached' })
  const design = join(parent, 'design')
  assert.match(await readFile(join(design, '应用/App.tsx'), 'utf8'), /design/)
  console.log('PASS local creation with app, preview opt-out')
  const fixture = join(root, 'fixtures', 'sszz-admin.git')
  await mkdir(join(fixture, '应用'), { recursive: true })
  git(fixture, 'init', '--initial-branch=main')
  await writeFile(join(fixture, '应用/App.tsx'), code)
  await writeFile(
    join(fixture, 'STUDIO_HOME.md'),
    '---\nschema: studio-home/v2\nproject: demo-app\nupdated: 2026-12-21\n---\n# 示例项目主页\n\n用于验证普通项目首页和应用标签。\n',
  )
  git(fixture, 'add', '应用', 'STUDIO_HOME.md')
  git(fixture, 'commit', '-m', 'demo')
  await open()
  await pick('从 Git 下载')
  await pick('其他 Git 地址')
  await panel.getByLabel('获取项目仓库地址').fill('https://fixture.invalid/sszz-admin.git')
  await s.pickDirectory(parent)
  await pick('选择 Git 保存位置')
  await pick('下载并打开')
  await panel.waitFor({ state: 'hidden' })
  await toolbar.waitFor()
  assert.equal(await page.locator('.custom-home').count(), 0)
  await page.locator('.ph-host').getByText('示例项目主页', { exact: true }).first().waitFor()
  const imported = join(parent, 'sszz-admin')
  await settings(imported)
  await click('预览应用')
  await page.locator('.custom-app-review').waitFor()
  git(imported, 'switch', '-c', 'next')
  await click('确认启用此版本')
  await click('重新预览')
  await click('确认启用此版本')
  await page.locator('.custom-status').waitFor()
  assert.equal(git(imported, 'rev-parse', 'HEAD'), git(fixture, 'rev-parse', 'HEAD'))
  console.log('PASS named Git clone, opt-out, preview, stale approval rejected, re-review')
  await s.close()
  await launch()
  await resumeApp()
  await page.locator('.custom-status').waitFor()
  await stop()
  await settings(imported)
  await click('预览应用')
  await click('确认启用此版本')
  await page.locator('.custom-status').waitFor()
  console.log('PASS restart restores approved page, disable and re-enable')
  await s.close()
  git(imported, 'remote', 'set-url', 'origin', 'https://fixture.invalid/other.git')
  await launch()
  await page.locator('.project-strip-item.active[data-project-path="' + imported + '"]').waitFor()
  // The new origin invalidates approval. The sidebar still opens the existing review surface.
  await selectHosting(page, 'frontend')
  await page
    .locator('.hosting-sidebar')
    .getByRole('button', { name: '项目自定义应用', exact: true })
    .click()
  await page
    .locator('.custom-empty')
    .getByText(/other\.git/)
    .waitFor()
  assert.equal(await page.locator('.custom-status').count(), 0)
  await click('预览修改')
  await page
    .locator('.custom-app-review')
    .getByText(/other\.git/)
    .waitFor()
  await click('确认启用此版本')
  await page.locator('.custom-status').waitFor()
  await s.close()
  await launch()
  await resumeApp()
  await page.locator('.custom-status').waitFor()
  await click('更多项目操作')
  await page.locator('.home-tools-menu button[title="https://fixture.invalid/other.git"]').waitFor()
  console.log('PASS changed origin requires fresh approval, new approval survives restart')
  await page.keyboard.press('Escape')
  const doc = join(imported, 'STUDIO_HOME.md')
  const original = await readFile(doc, 'utf8')
  await writeFile(doc, original.replace('2026-12-21', 'invalid-date'))
  await selectCapability(page, '默认能力')
  await page.locator('.ph-host [role=alert]').filter({ hasText: '首页读取失败' }).waitFor()
  await selectHosting(page, 'frontend')
  await page
    .locator('.hosting-sidebar')
    .getByRole('button', { name: '项目自定义应用', exact: true })
    .waitFor()
  await writeFile(doc, original)
  await writeFile(join(imported, 'studio.apps.json'), '{}')
  await selectHosting(page, 'local')
  await page.locator('.hosting-page [role=alert]').first().waitFor()
  await selectCapability(page, '默认能力')
  await page.locator('.ph-host').getByText('示例项目主页', { exact: true }).first().waitFor()
  console.log(
    'PASS broken home leaves apps available and invalid service declaration leaves home available',
  )
} catch (e) {
  console.error(
    (
      await page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(-1200),
  )
  throw e
} finally {
  try {
    await s?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
    console.log('removed', root)
  }
}
