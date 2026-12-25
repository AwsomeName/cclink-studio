#!/usr/bin/env node
import { rmSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { createViewSmokeRuntime } from './smoke-view-driver.mjs'

const { runDir, home, launch, stop } = createViewSmokeRuntime(import.meta.url)
const keepRunning = process.argv.includes('--keep-running')
const results = []
let startedBySmoke = false
let browserRef = null
let pageRef = null
let workspaceDir = null
let originalWorkspaceSettings = null

function pass(name, detail = '') {
  results.push({ name, status: 'pass', detail })
  console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
}

function fail(name, error) {
  results.push({ name, status: 'fail', detail: error.message || String(error) })
  console.error(`FAIL ${name} - ${error.message || String(error)}`)
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function connectRenderer() {
  const browser = await launch()
  const page = browser.page
  await page.setViewportSize({ width: 1440, height: 920 })
  await page.waitForLoadState('domcontentloaded')
  await page.waitForSelector('.main-window', { timeout: 15_000 })
  browserRef = browser
  pageRef = page
  return { browser, page }
}

async function closeRenderer() {
  if (!browserRef) return
  await browserRef.close()
  browserRef = null
  pageRef = null
}

async function runCheck(name, fn) {
  try {
    const detail = await fn()
    pass(name, detail)
  } catch (error) {
    fail(name, error)
  }
}

async function clickByTitle(page, title) {
  await page.locator(`[title="${title}"]`).first().click()
}

async function ensureSidebarVisible(page) {
  const expandButton = page.locator('[title="展开项目导览"]').first()
  if ((await expandButton.count()) > 0) {
    await expandButton.click()
    await page.waitForTimeout(350)
  }
}

async function restoreWorkspaceSettings() {
  if (!pageRef || !originalWorkspaceSettings) return
  await pageRef.evaluate(async (settings) => {
    const settingsResult = await window.cclinkStudio.settings.set({
      recentWorkspacePaths: settings.recentWorkspacePaths,
    })
    if (!settingsResult.success) throw new Error(settingsResult.error || '恢复设置失败')
    const workspaceResult = await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(
      settings.lastWorkspacePath || null,
    )
    if (!workspaceResult.success) throw new Error(workspaceResult.error || '恢复工作空间失败')
  }, originalWorkspaceSettings)
}

function cleanupWorkspaceDir() {
  if (workspaceDir) rmSync(workspaceDir, { recursive: true, force: true })
}

async function restartAndReconnect() {
  await closeRenderer()
  return connectRenderer()
}

async function prepareWorkspaceCapability(path) {
  await mkdir(path, { recursive: true })
  const userDataPath = join(runDir, 'user-data')
  await mkdir(userDataPath, { recursive: true })
  const statePath = join(userDataPath, 'workspace-state.json')
  const state = await readFile(statePath, 'utf8')
    .then((value) => JSON.parse(value))
    .catch(() => ({ version: 2, workspaces: {}, localWorkspaces: {} }))
  state.version = 2
  state.workspaces ??= {}
  state.localWorkspaces ??= {}
  state.localWorkspaces['restore-smoke-capability'] = {
    workspaceKey: path,
    workspacePath: path,
    ownerKey: null,
    updatedAt: Date.now(),
    storage: 'fallback',
    projectId: null,
  }
  await writeFile(statePath, JSON.stringify(state), 'utf8')
  const settingsPath = join(userDataPath, 'settings.json')
  const settings = await readFile(settingsPath, 'utf8')
    .then((value) => JSON.parse(value))
    .catch(() => ({}))
  settings.componentSetupPageSeenVersion = 99
  await writeFile(settingsPath, JSON.stringify(settings), 'utf8')
}

async function main() {
  workspaceDir = join(home, `cclink-studio-restore-smoke-${Date.now()}`)
  await prepareWorkspaceCapability(workspaceDir)
  startedBySmoke = true

  const { page } = await connectRenderer()
  let workspaceName = null

  await runCheck('prepare persisted startup workspace', async () => {
    const setup = await page.evaluate(async (workspacePath) => {
      const settings = await window.cclinkStudio.settings.getAll()
      const activation =
        await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(workspacePath)
      if (!activation.success) throw new Error(activation.error || 'failed to activate fixture')
      await window.cclinkStudio.fs.writeFile(
        `${workspacePath}/restored.md`,
        '# Restore Smoke\n\nstartup restore target',
      )
      const recentWorkspacePaths = [
        workspacePath,
        ...settings.recentWorkspacePaths.filter((path) => path !== workspacePath),
      ].slice(0, 8)
      const settingsResult = await window.cclinkStudio.settings.set({
        recentWorkspacePaths,
      })
      const workspaceResult = settingsResult.success
        ? await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(workspacePath)
        : { success: false, error: settingsResult.error }
      return {
        result: workspaceResult,
        workspacePath,
        original: {
          lastWorkspacePath: /\/\.?cclink-studio-(workflow-|restore-)?smoke/.test(
            settings.lastWorkspacePath,
          )
            ? ''
            : settings.lastWorkspacePath,
          recentWorkspacePaths: settings.recentWorkspacePaths.filter(
            (path) => !/\/\.?cclink-studio-(workflow-|restore-)?smoke/.test(path),
          ),
        },
      }
    }, workspaceDir)
    assert(setup.result.success, setup.result.error || 'failed to persist last workspace')
    workspaceName = basename(workspaceDir)
    originalWorkspaceSettings = setup.original
    return workspaceName
  })

  await runCheck('restart restores last workspace automatically', async () => {
    const { page: restoredPage } = await restartAndReconnect()
    try {
      await restoredPage.waitForFunction(
        async ({ name, path }) => {
          const titleRestored = document
            .querySelector('.app-topbar-title')
            ?.textContent?.includes(name)
          if (!titleRestored) return false
          const entries = await window.cclinkStudio.fs.readDir(path)
          return entries.some((entry) => entry.name === 'restored.md')
        },
        { name: workspaceName, path: workspaceDir },
        { timeout: 20_000 },
      )
    } catch (error) {
      const diagnostics = await restoredPage.evaluate(async (path) => {
        let entries = null
        let readDirError = null
        try {
          entries = await window.cclinkStudio.fs.readDir(path)
        } catch (err) {
          readDirError = err instanceof Error ? err.message : String(err)
        }
        const settings = await window.cclinkStudio.settings.getAll()
        return {
          title: document.querySelector('.app-topbar-title')?.textContent ?? '',
          bodyText: document.body.innerText.slice(0, 500),
          settingsLastWorkspacePath: settings.lastWorkspacePath,
          entries,
          readDirError,
        }
      }, workspaceDir)
      throw new Error(
        `${error instanceof Error ? error.message : String(error)} ${JSON.stringify(diagnostics)}`,
      )
    }
    return workspaceName
  })

  await runCheck('restored file tree is usable without manual project open', async () => {
    await ensureSidebarVisible(pageRef)
    await clickByTitle(pageRef, '文件')
    const fileItem = pageRef.locator('.file-tree-item.file', { hasText: 'restored.md' }).first()
    await fileItem.waitFor({ timeout: 10_000 })
    await fileItem.evaluate((element) => element.click())
    await pageRef.waitForSelector('.markdown-editor-wrapper', { timeout: 15_000 })
    const title = await pageRef
      .locator('.tab-title', { hasText: 'restored.md' })
      .first()
      .innerText()
    assert(title.includes('restored.md'), 'restored markdown tab did not open')
    return 'restored.md opened'
  })

  await runCheck('startup restore keeps last workspace setting', async () => {
    const settings = await pageRef.evaluate(() => window.cclinkStudio.settings.getAll())
    assert(settings.lastWorkspacePath === workspaceDir, 'lastWorkspacePath was cleared on startup')
    assert(
      settings.recentWorkspacePaths.includes(workspaceDir),
      'restored workspace missing from recent projects',
    )
    return 'settings retained'
  })

  await restoreWorkspaceSettings()
  if (keepRunning || !startedBySmoke) {
    await restartAndReconnect()
    await closeRenderer()
  } else {
    await closeRenderer()
    await stop()
  }
  cleanupWorkspaceDir()

  const failed = results.filter((result) => result.status === 'fail')
  if (failed.length > 0) {
    console.error(`\nRestore smoke failed: ${failed.length}/${results.length}`)
    process.exit(1)
  }
  console.log(`\nRestore smoke passed: ${results.length}/${results.length}`)
}

main().catch(async (error) => {
  try {
    await restoreWorkspaceSettings()
  } catch {
    // best effort restore
  }
  await closeRenderer().catch(() => {})
  cleanupWorkspaceDir()
  if (startedBySmoke && !keepRunning) {
    try {
      await stop()
    } catch {
      // best effort cleanup
    }
  }
  console.error(error)
  process.exit(1)
})
