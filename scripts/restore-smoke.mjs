#!/usr/bin/env node
import { rmSync } from 'node:fs'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { sidebarEntry } from './sidebar-entry-lib.mjs'
import { createViewSmokeRuntime, waitForAsyncFunction } from './smoke-view-driver.mjs'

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
  const browser = await launch(undefined, { shell: '/bin/bash' })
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
  await mkdir(home, { recursive: true })
  workspaceDir = join(await realpath(home), `cclink-studio-restore-smoke-${Date.now()}`)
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
    const files = await sidebarEntry(pageRef, '文件')
    await files.click()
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

  await runCheck(
    'terminal history resumes only after activation with an isolated new PTY',
    async () => {
      const page = pageRef
      await (await sidebarEntry(page, '终端')).click()
      await page
        .locator('.terminal-list')
        .getByRole('button', { name: '新建终端', exact: true })
        .click()
      const running = async (p, previous) => {
        const handle = await waitForAsyncFunction(
          p,
          async (id) => {
            const { useTabStore } = await import('/src/stores/tab-store.ts')
            const terminal = useTabStore.getState().getActiveTab()?.terminal
            return terminal?.status === 'running' && terminal.sessionId !== id && terminal.sessionId
          },
          previous,
          { timeout: 12000 },
        )
        return handle.jsonValue()
      }
      const old = await running(page, null)
      const subdir = 'studio 中文 ; L2'
      await mkdir(join(workspaceDir, subdir))
      await page.evaluate(
        (sessionId) =>
          window.cclinkStudio.terminal.writePty({
            terminalSessionId: sessionId,
            data: "cd 'studio 中文 ; L2'\recho studio_history_fixture\r",
          }),
        old,
      )
      await waitForAsyncFunction(
        page,
        async (sessionId) => {
          const record = await window.cclinkStudio.terminal.readSession({ sessionId })
          return (
            record?.hasInput &&
            record.lastCwd?.endsWith('/studio 中文 ; L2') &&
            record.lastCommand === 'echo studio_history_fixture' &&
            record.commandHistory.some((item) => item.command === "cd 'studio 中文 ; L2'") &&
            record.outputBuffer.some((line) => line.text.includes('studio_history_fixture'))
          )
        },
        old,
      )
      await page.locator('.tab-title', { hasText: 'restored.md' }).first().click()
      await page.locator('.markdown-editor-wrapper').waitFor()
      await page.waitForTimeout(750)
      const { page: restored } = await restartAndReconnect()
      await restored.locator('.markdown-editor-wrapper').waitFor({ timeout: 15000 })
      const before = await restored.evaluate(() =>
        window.cclinkStudio.terminal.listSessionSummaries(),
      )
      assert(
        before.some((row) => row.sessionId === old && row.endedByApp && row.status === 'exited'),
        'missing app exit marker',
      )
      assert(
        !before.some((row) => row.resumedFromSessionId === old),
        'background PTY restarted before activation',
      )
      // Reproduce mounting before optional session reconciliation has returned.
      await restored.evaluate(async (id) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        useTabStore.setState(({ tabs }) => ({
          tabs: tabs.map((tab) =>
            tab.terminal?.sessionId === id
              ? {
                  ...tab,
                  terminalRecord: undefined,
                  terminal: { ...tab.terminal, status: 'running' },
                }
              : tab,
          ),
        }))
      }, old)
      await restored.locator('.tab-title', { hasText: 'Terminal' }).first().click()
      const next = await running(restored, old)
      const shell = restored.locator('.terminal-pty-shell')
      const find = async (text, expected) => {
        await shell.getByRole('button', { name: '查找', exact: true }).click()
        const input = shell.getByLabel('查找终端输出', { exact: true })
        await input.fill(text)
        await shell
          .locator('.page-bar-find-count')
          .filter({ hasText: expected })
          .waitFor({ timeout: 5000 })
        await input.press('Escape')
      }
      await find('studio_history_fixture', /^1\/[1-9]/)
      await waitForAsyncFunction(
        restored,
        async (sessionId) => {
          const record = await window.cclinkStudio.terminal.readSession({ sessionId })
          return (
            record?.lastCwd?.endsWith('/studio 中文 ; L2') && record.runtime.cwd !== record.lastCwd
          )
        },
        next,
      )
      await find('以上为历史', /^1\/1$/)
      await restored.evaluate(
        (terminalSessionId) =>
          window.cclinkStudio.terminal.writePty({
            terminalSessionId,
            data: 'echo REMOUNT_$((6*7))\r',
          }),
        next,
      )
      await find('REMOUNT_42', /^1\/1$/)
      await restored.locator('.tab-title', { hasText: 'restored.md' }).first().click()
      await restored.locator('.markdown-editor-wrapper').waitFor()
      await restored.locator('.tab-title', { hasText: 'Terminal' }).first().click()
      assert((await running(restored, old)) === next, 'remount started another PTY')
      await find('以上为历史', /^1\/1$/)
      await find('REMOUNT_42', /^1\/1$/)
      const facts = await restored.evaluate(
        async ({ old, next }) => {
          const { useTerminalStore } = await import('/src/stores/terminal-store.ts')
          const api = window.cclinkStudio.terminal
          const record = await api.readSession({ sessionId: next })
          const history = await api.readHistory({ sessionId: old })
          return {
            linked: record?.resumedFromSessionId === old,
            replay: history.segments.some((s) => s.output.includes('studio_history_fixture')),
            leaked: [
              ...record.outputBuffer,
              ...(useTerminalStore.getState().outputBySessionId[next] ?? []),
            ].some((line) => line.text.includes('studio_history_fixture')),
          }
        },
        { old, next },
      )
      assert(facts.linked && facts.replay && !facts.leaked, JSON.stringify(facts))
      await restored.evaluate(
        (terminalSessionId) =>
          window.cclinkStudio.terminal.writePty({ terminalSessionId, data: 'exit\r' }),
        next,
      )
      await restored.locator('.terminal-restart-button[title="继续"]').waitFor()
      await restored.locator('.tab.active .tab-close').first().click()
      if (!(await restored.locator('.terminal-list').isVisible()))
        await (await sidebarEntry(restored, '终端')).click()
      const historyRow = restored.locator('.terminal-sidebar-history')
      await historyRow.waitFor({ timeout: 5000 })
      assert((await historyRow.count()) === 1, 'resumed predecessor was not folded')
      await historyRow.click()
      await restored.locator('.terminal-record-output .xterm').waitFor({ timeout: 5000 })
      await restored
        .locator('.terminal-record-command-list code')
        .filter({ hasText: 'echo studio_history_fixture' })
        .waitFor({ timeout: 5000 })
      const readOnly = await restored.evaluate(() =>
        window.cclinkStudio.terminal.listSessionSummaries(),
      )
      assert(
        readOnly.length === 2 && readOnly.every((row) => row.status === 'exited'),
        'viewing a record started a PTY',
      )
      assert(
        !readOnly.find((row) => row.sessionId === next)?.endedByApp,
        'manual exit marked as app-ended',
      )
      rmSync(join(workspaceDir, subdir), { recursive: true })
      await restored.getByRole('button', { name: '继续此终端', exact: true }).click()
      const third = await running(restored, next)
      assert(third !== old, 'reused first session')
      await find('原目录已不存在，已回到', /^1\/1$/)
      await waitForAsyncFunction(
        restored,
        async (sessionId) => {
          const record = await window.cclinkStudio.terminal.readSession({ sessionId })
          return record?.lastCwd === record?.runtime.cwd && !!record?.lastCwd
        },
        third,
      )
      assert(
        await restored.evaluate(async () => {
          const { useTabStore } = await import('/src/stores/tab-store.ts')
          return !useTabStore.getState().tabs.some((tab) => tab.type === 'terminal-record')
        }),
        'record tab remained open',
      )
      await restored.evaluate(async (sessionId) => {
        const { getTerminalContextSurface } =
          await import('/src/features/context-actions/terminal-context-surface.ts')
        getTerminalContextSurface(sessionId).clear()
      }, third)
      const clear = await restored.evaluate(async (sessionId) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        return {
          tab: useTabStore.getState().getActiveTab().terminal.resumedFromSessionId,
          stored: (await window.cclinkStudio.terminal.readSession({ sessionId }))
            .resumedFromSessionId,
        }
      }, third)
      assert(
        !clear.tab && clear.stored === next,
        'clear did not isolate the tab from persistent history',
      )
      return 'verified xterm replay, remount, isolated output, folded history, command records, cwd recovery, deleted-directory fallback and clear'
    },
  )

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
