#!/usr/bin/env node
// Real Electron UI and IPC. Every profile, workspace and write stays in an isolated test home.
// Build first; CCLINK_COMPANY_ENTRY_BUILD_ROOT can select an isolated electron-vite outDir.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const repository = resolve(import.meta.dirname, '..')
const build = resolve(repository, process.env.CCLINK_COMPANY_ENTRY_BUILD_ROOT || 'out')
const root = await realpath(await mkdtemp(join(homedir(), '.cclink-company-entry-smoke-')))
const evidence = join(repository, '.cache/agent-artifacts/my-company-folder')
const pageErrors = []
let app
let page
const pass = (name) => {
  console.log(`PASS ${name}`)
}

async function prepare(name, settings = {}) {
  const home = join(root, name, 'home')
  const userData = join(root, name, 'profile')
  const documents = join(root, name, 'documents')
  await Promise.all([home, userData, documents].map((path) => mkdir(path, { recursive: true })))
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      browserAutomationMode: 'legacy-cdp',
      claudeRuntimeSource: 'system',
      ...settings,
    }),
  )
  const launcher = join(root, name, 'launch.cjs')
  await writeFile(
    launcher,
    `const {app}=require('electron');
app.setPath('home',${JSON.stringify(home)});
app.setPath('documents',${JSON.stringify(documents)});
app.setAppPath(${JSON.stringify(repository)});
require(${JSON.stringify(join(build, 'main/index.js'))});`,
  )
  return { home, userData, launcher, defaultPath: join(home, 'CCLink Studio', '我的公司') }
}

async function launch(profile) {
  app = await _electron.launch({
    executablePath: electronPath,
    args: [profile.launcher],
    cwd: repository,
    env: {
      ...process.env,
      HOME: profile.home,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile.userData,
      CLAUDE_CONFIG_DIR: join(root, 'claude-config'),
    },
    timeout: 30000,
  })
  page = await app.firstWindow()
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.setDefaultTimeout(15000)
  await page.waitForSelector('.main-window')
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 960),
  )
}
async function close() {
  await app.close()
  app = null
}
async function company() {
  await page
    .locator('.project-strip-spaces')
    .getByRole('button', { name: '我的公司', exact: true })
    .click()
}
async function companySnapshot(path) {
  return page.evaluate(
    (path) =>
      window.cclinkStudio.companyWorkspace.getSnapshot({
        workspaceRef: { kind: 'local', path },
        month: '2026-11',
      }),
    path,
  )
}

try {
  await mkdir(evidence, { recursive: true })
  const profile = await prepare('unfiled', { startupWorkspaceTarget: 'unfiled' })
  await launch(profile)
  await company()
  await page.locator('.company-folder-page').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.company-folder-page').waitFor({ state: 'detached' })
  await assert.rejects(readFile(join(profile.defaultPath, '.cclink-studio/project.json')), {
    code: 'ENOENT',
  })
  pass('首次点击和退出引导不创建公司目录')
  await company()
  await page.getByRole('button', { name: '新建公司', exact: true }).click()
  await page.getByLabel('新公司名称').fill('默认入口验收公司')
  await page.getByRole('button', { name: '创建并打开', exact: true }).click()
  await page.locator('.company-overview-heading:visible').waitFor()
  const manifest = await readFile(join(profile.defaultPath, '.cclink-studio/project.json'), 'utf8')
  await page.getByRole('button', { name: '创建业务项目', exact: true }).click()
  await page.getByLabel('业务项目名称').fill('重启保留的经营业务')
  await page.getByLabel('目标', { exact: true }).fill('不选项目也能进入公司')
  await page.getByLabel('交付条件').fill('默认公司与业务在重启后仍可见')
  await page.getByRole('button', { name: '创建并打开业务', exact: true }).click()
  await page.getByRole('heading', { name: '重启保留的经营业务', exact: true }).waitFor()
  const original = await companySnapshot(profile.defaultPath)
  assert(original.success && original.data.projects.length === 1)
  pass('在引导页确认新建后，可创建业务')
  await close()
  await launch(profile)
  await company()
  await page.locator('.company-overview-heading:visible').waitFor()
  assert.equal(
    await readFile(join(profile.defaultPath, '.cclink-studio/project.json'), 'utf8'),
    manifest,
  )
  const restarted = await companySnapshot(profile.defaultPath)
  assert(restarted.success)
  assert.deepEqual(restarted.data.projects, original.data.projects)
  assert.equal(restarted.data.name, '默认入口验收公司')
  await page.screenshot({ path: join(evidence, '04-restarted.png') })
  pass('完整退出重启自动恢复默认空间，原公司和业务继续可见')

  await close()
  const moved = join(profile.home, '保留原公司目录')
  await rename(profile.defaultPath, moved)
  await launch(profile)
  await company()
  await page.getByRole('heading', { name: '找不到原来的公司文件夹' }).waitFor()
  assert.equal(
    await page.locator('.company-folder-page .fixed-space-path').innerText(),
    profile.defaultPath,
  )
  await assert.rejects(readFile(join(profile.defaultPath, '.cclink-studio/project.json')))
  assert.equal(await readFile(join(moved, '.cclink-studio/project.json'), 'utf8'), manifest)
  assert.equal(await page.locator('.company-workbench').count(), 0)
  await page.screenshot({ path: join(evidence, '05-restarted-missing.png') })
  pass('登记默认目录丢失时显示恢复原因，点击公司不会新建空目录冒充原公司')
  assert.deepEqual(pageErrors, [])
} catch (error) {
  if (page && !page.isClosed())
    await page.screenshot({ path: join(evidence, 'entry-failure.png') }).catch(() => {})
  throw error
} finally {
  try {
    if (app) await close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
    console.log('cleaned', root)
  }
}
