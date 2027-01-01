// Real Electron, fresh bindings, no Hub source. Keep all projects and drafts in the disposable home.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'
import { seedWorkspaceProfile } from './smoke-workspace-profile.mjs'

const directory = await realpath(await mkdtemp(join(tmpdir(), 'studio-fixed-first-')))
console.log('ROOT', directory)
process.env.DIARY_BUILD = resolve('out')
let studio
try {
  studio = await makeHome(directory, 'home', { browserAutomationMode: 'legacy-cdp' })
  const local = join(studio.home, 'previous')
  const profile = studio.profile
  await mkdir(local)
  await seedWorkspaceProfile(profile, local, {
    version: 1,
    personal: null,
    company: null,
    legacyDefaultPath: '',
  })
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      browserAutomationMode: 'legacy-cdp',
      lastWorkspacePath: local,
      recentWorkspacePaths: [local],
    }),
  )
  const page = await studio.launch({ HOME: studio.home, CODEX_HOME: join(directory, 'codex') })
  page.setDefaultTimeout(10000)
  const fixed = (name) =>
    page.locator('.project-strip-spaces').getByRole('button', { name, exact: true })
  const original = page.locator(`.project-strip-item[data-project-path="${local}"]`)
  const composer = page.locator('[role="textbox"][aria-label="对话消息"]:visible')
  const workspace = () =>
    page.evaluate(async () => (await window.cclinkStudio.workspaceState.getActivation()).ref.path)
  const bindings = () => page.evaluate(() => window.cclinkStudio.workspaceState.getFixedSpaces())
  const checkDraft = async (path, draft) => {
    await page.locator(`.project-strip-item.active[data-project-path="${path}"]`).waitFor()
    assert.equal(await workspace(), path)
    await composer.waitFor()
    assert.equal(await composer.textContent(), draft)
    const target = page.locator('[data-agent-landmark="composer"]:visible')
    assert.equal(await target.getAttribute('data-agent-command-workspace'), path)
    const session = await target.getAttribute('data-agent-command-conversation')
    assert.ok(session)
    await page
      .locator(`.dock-session-open[aria-current="true"][data-conversation-id="${session}"]`)
      .waitFor()
  }
  await original.waitFor()
  await page.locator('.app-topbar-new').click()
  await composer.fill('PREVIOUS_DRAFT')
  await checkDraft(local, 'PREVIOUS_DRAFT')

  await fixed('项目管理').click()
  await page.locator('.project-hub .hub-sources').waitFor()
  const hub = (await bindings()).hub.workspacePath
  assert.notEqual(hub, local)
  assert.equal(await workspace(), hub)
  assert.equal(await fixed('项目管理').getAttribute('aria-current'), 'page')
  assert.equal(await page.locator('.hub-sidebar-content').isVisible(), true)
  await page.locator('.project-sessions-dock:visible').waitFor()
  await composer.fill('无汇总来源草稿')
  await checkDraft(hub, '无汇总来源草稿')
  await page.locator('.project-hub').getByRole('button', { name: '返回工作台' }).click()
  await checkDraft(local, 'PREVIOUS_DRAFT')
  console.log('PASS unconfigured Hub owns its workspace and returns to original draft')

  const dialog = page.locator('.company-folder-page')
  const setupCompany = async () => {
    await fixed('我的公司').click()
    await dialog.waitFor()
    assert.equal(await workspace(), local)
    assert.equal(await composer.count(), 0)
    assert.equal(
      await page
        .locator(
          '.workspace-sidebar-shell:visible, .status-bar-workspace:visible, .app-topbar-new:visible',
        )
        .count(),
      0,
    )
    assert.equal(
      await page
        .locator('.project-strip-space[aria-label="我的公司"]')
        .getAttribute('aria-current'),
      'page',
    )
    assert.equal(await page.locator('.main-window').evaluate((node) => node.inert), false)
    assert.equal(await page.locator('.project-strip-item.active').count(), 1)
  }
  await setupCompany()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal((await bindings()).company, null)
  await checkDraft(local, 'PREVIOUS_DRAFT')
  console.log('PASS cancel leaves company unbound and restores original draft')

  await setupCompany()
  await dialog.getByRole('button', { name: '新建公司', exact: true }).click()
  await page.getByRole('button', { name: '创建并打开', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  await page.locator('.company-heading:visible').waitFor()
  const company = (await bindings()).company.workspacePath
  assert.notEqual(company, local)
  assert.notEqual(company, hub)
  await checkDraft(company, '')
  await composer.fill('COMPANY_DRAFT')
  await original.click()
  await checkDraft(local, 'PREVIOUS_DRAFT')
  await fixed('我的公司').click()
  await page.locator('.company-heading:visible').waitFor()
  await checkDraft(company, 'COMPANY_DRAFT')
  console.log('PASS company and original project retain independent drafts on re-entry')

  await original.click()
  await checkDraft(local, 'PREVIOUS_DRAFT')
  await rename(company, company + '-moved')
  await fixed('我的公司').click()
  const recovery = page.locator('.company-folder-page')
  await recovery.waitFor()
  assert.equal(await composer.count(), 0)
  assert.equal(await page.locator('.workspace-sidebar-shell:visible').count(), 0)
  await recovery.getByRole('button', { name: '返回我的空间' }).click()
  await page.getByRole('dialog', { name: '设置我的空间' }).waitFor()
  assert.equal(await composer.count(), 0)
  await page.keyboard.press('Escape')
  await checkDraft(local, 'PREVIOUS_DRAFT')
  console.log(
    'PASS missing company and return to unbound personal space keep the previous draft isolated',
  )
} finally {
  try {
    await studio?.close()
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
    console.log('CLEAN', directory)
  }
}
