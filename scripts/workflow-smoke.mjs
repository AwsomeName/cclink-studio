#!/usr/bin/env node
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { chromium } from 'playwright-core'
import { openPanelCommand } from './sidebar-entry-lib.mjs'
import { createSmokeRuntime } from './smoke-runtime.mjs'
import { createFromTabMenu } from './tab-create-menu.mjs'

const { logFile, rendererOrigin, runDir, runRestart } = createSmokeRuntime(import.meta.url)
const keepRunning = process.argv.includes('--keep-running')
const results = []
let startedBySmoke = false
let workspaceDir = null
let personalSpaceDir = null
let originalWorkspaceSettings = null
let pageRef = null
const workspaceDirsToCleanup = new Set()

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

async function readLog() {
  return readFile(logFile, 'utf8').catch(() => '')
}

async function waitForCdpPort(timeoutMs = 30_000, previousLog = '') {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    const completeLog = await readLog()
    const log =
      previousLog && completeLog.startsWith(previousLog)
        ? completeLog.slice(previousLog.length)
        : completeLog
    const portMatch =
      log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//) ||
      log.match(/\[CCLink Studio\] CDP .*?:\s*(\d+)/)
    if (portMatch) return portMatch[1]
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`CDP port not found in ${logFile}`)
}

async function findRendererPage(browser) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < 20_000) {
    const pages = browser.contexts().flatMap((context) => context.pages())
    const page = pages.find((candidate) => candidate.url().startsWith(`${rendererOrigin}/`))
    if (page) return page
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`Renderer page ${rendererOrigin}/ not found`)
}

async function runCheck(name, fn) {
  try {
    const detail = await fn()
    pass(name, detail)
  } catch (error) {
    fail(name, error)
  }
}

async function showProjectNavigation(page) {
  await ensureSidebarVisible(page)
  const toNav = page.locator('[data-project-nav-button]:not([aria-pressed="true"])')
  if (await toNav.count()) await toNav.click()
  await page.locator('.activity-bar').waitFor({ state: 'visible' })
}

async function clickByTitle(page, title) {
  if (title === '文件') await showProjectNavigation(page)
  await page.locator(`[title="${title}"]`).first().click()
}

async function ensureSidebarVisible(page) {
  const closeFirstUse = page.getByRole('button', { name: '关闭首次使用' })
  if (await closeFirstUse.isVisible().catch(() => false)) await closeFirstUse.click()
  const expandButton = page.locator('[title="展开项目导览"]').first()
  if ((await expandButton.count()) > 0) {
    await expandButton.click()
    await page.waitForTimeout(350)
  }
}

async function waitForContextActionFocus(page, timeout = 2_000) {
  await page.waitForFunction(
    () => Boolean(document.activeElement?.getAttribute('data-context-action')),
    undefined,
    { timeout },
  )
  return page.evaluate(() => document.activeElement?.getAttribute('data-context-action'))
}

async function assertMarkdownEditorFocus(page, message) {
  const activeElement = await page.evaluate(() => ({
    className: String(document.activeElement?.className ?? ''),
    insideEditor: Boolean(document.activeElement?.closest('.markdown-editor-wrapper .tiptap')),
    tagName: document.activeElement?.tagName ?? '',
  }))
  assert(activeElement.insideEditor, `${message}: ${JSON.stringify(activeElement)}`)
}

async function createTabFromToolbar(page, label) {
  const names = { 'Markdown 草稿': 'Markdown', 浏览器页: '网页', Terminal: '终端' }
  await createFromTabMenu(page, names[label] ?? label)
}

async function restoreWorkspaceSettings() {
  if (!pageRef || !originalWorkspaceSettings) return
  await pageRef.evaluate(async (settings) => {
    const settingsResult = await window.cclinkStudio.settings.set({
      recentWorkspacePaths: settings.recentWorkspacePaths,
      macShortcutBackup: settings.macShortcutBackup,
      macShortcutLayout: settings.macShortcutLayout,
      keybindingOverrides: settings.keybindingOverrides,
    })
    if (!settingsResult.success) throw new Error(settingsResult.error || '恢复设置失败')
    const workspaceResult = await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(
      settings.lastWorkspacePath || null,
    )
    if (!workspaceResult.success) throw new Error(workspaceResult.error || '恢复工作空间失败')
  }, originalWorkspaceSettings)
}

async function closeTemporaryWorkspaces() {
  if (!pageRef) return
  const smokeProjectPaths = await pageRef
    .locator('.project-strip-item')
    .evaluateAll((elements) =>
      elements
        .map((element) => element.getAttribute('data-project-path'))
        .filter((path) => path?.includes('/.cclink-studio-workflow-smoke-')),
    )

  for (const path of smokeProjectPaths) {
    workspaceDirsToCleanup.add(path)
    const projectItem = pageRef.locator(`.project-strip-item[data-project-path="${path}"]`).first()
    if ((await projectItem.count()) === 0) continue
    await projectItem.click({ button: 'right' })
    const closeAction = pageRef.locator('[data-context-action="project.close"]', {
      hasText: '关闭项目',
    })
    await closeAction.waitFor({ timeout: 10_000 })
    const confirmClose = async (dialog) => {
      if (dialog.type() === 'confirm' && dialog.message().includes('是否仅关闭视图？')) {
        await dialog.accept()
      } else {
        await dialog.dismiss()
      }
    }
    pageRef.on('dialog', confirmClose)
    try {
      await closeAction.click()
      const closeDialog = pageRef.getByRole('dialog', { name: '关闭项目' })
      await closeDialog
        .getByRole('button', { name: '仅关闭视图' })
        .click({ timeout: 5_000 })
        .catch(() => {})
      await pageRef.waitForFunction(
        (projectPath) =>
          !Array.from(document.querySelectorAll('.project-strip-item')).some(
            (element) => element.getAttribute('data-project-path') === projectPath,
          ),
        path,
        { timeout: 15_000 },
      )
    } finally {
      pageRef.off('dialog', confirmClose)
    }
  }
}

async function cleanupWorkspaceDir() {
  for (const path of workspaceDirsToCleanup) {
    let lastError = null
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      try {
        await rm(path, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
        await new Promise((resolve) => setTimeout(resolve, 100 * attempt))
        const remaining = await stat(path).catch(() => null)
        if (!remaining) break
        lastError = new Error(`temporary workspace was recreated after cleanup attempt ${attempt}`)
      } catch (error) {
        lastError = error
      }
    }
    const remaining = await stat(path).catch(() => null)
    if (remaining) throw lastError ?? new Error(`failed to remove temporary workspace: ${path}`)
  }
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
  // My Space only ever uses its fixed folder in the real home; leave it unset so this run
  // never creates or binds it. The first-use dialog is dismissed by ensureSidebarVisible.
  state.fixedSpaces = { version: 1, personal: null, company: null, legacyDefaultPath: '' }
  state.localWorkspaces['workflow-smoke-capability'] = {
    workspaceKey: path,
    workspacePath: path,
    ownerKey: null,
    updatedAt: Date.now(),
    storage: 'fallback',
    projectId: null,
  }
  await writeFile(statePath, JSON.stringify(state), 'utf8')
}

async function main() {
  workspaceDir = join(homedir(), `.cclink-studio-workflow-smoke-${Date.now()}`)
  workspaceDirsToCleanup.add(workspaceDir)
  await prepareWorkspaceCapability(workspaceDir)
  const initialLog = await readLog()
  runRestart('restart')
  startedBySmoke = true

  const cdpPort = await waitForCdpPort(30_000, initialLog)
  let browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`)
  let page = await findRendererPage(browser)
  pageRef = page
  await page.setViewportSize({ width: 1440, height: 920 })
  await page.waitForLoadState('domcontentloaded')
  await page.waitForSelector('.main-window', { timeout: 15_000 })

  let markdownPath = null
  let workspaceName = null

  await runCheck('prepare temporary local workspace', async () => {
    const setup = await page.evaluate(async (workspacePath) => {
      const settings = await window.cclinkStudio.settings.getAll()
      const markdownPath = `${workspacePath}/notes.md`
      const activation =
        await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(workspacePath)
      if (!activation.success) throw new Error(activation.error || 'failed to activate fixture')
      await window.cclinkStudio.fs.mkdir(`${workspacePath}/archive`)
      await window.cclinkStudio.fs.writeFile(markdownPath, '# Workflow Smoke\n\ninitial')
      await window.cclinkStudio.fs.writeFile(
        `${workspacePath}/roundtrip.md`,
        [
          '计划',
          '====',
          '',
          '访问 <https://example.com>。',
          '',
          '查看 [内部文档][guide]。',
          '',
          '[guide]: ./资料/说明.md "说明标题"',
          '',
          '- [ ] 待办',
          '',
          '- 普通列表项',
          '   - [ ] 嵌套待办',
          '    - [x] 嵌套完成',
          '',
          '- [ ] 单空格父任务',
          ' - [ ] 单空格子任务',
          ' - [x] 单空格已完成子任务',
          '',
          '7. 第七项',
          '8. 第八项',
          '',
          '| 左对齐 | 居中 | 右对齐 |',
          '| :--- | :---: | ---: |',
          '| a | b | c |',
          '',
          '第一行保留硬换行。  ',
          '第二行不能丢。',
          '',
          '缩进代码：',
          '',
          '    const indented = true',
          '',
          '    const indentedAgain = true',
          '',
          '```',
          'plain text',
          '```',
          '',
          '第二段缩进代码：',
          '',
          '    return 42',
        ].join('\n'),
      )
      await window.cclinkStudio.fs.writeFile(
        `${workspacePath}/empty-lists.md`,
        [
          '## 感恩记录',
          '',
          '1.',
          '2.',
          '3.',
          '',
          '## 明日规划',
          '',
          '- [ ]',
          '- [ ]',
          '- [ ]',
        ].join('\n'),
      )
      const reportLines = [
        '# Hebbian 学习',
        '',
        '权重更新为 $\\Delta w = \\eta xy$。',
        '',
        '$$',
        'w_{t+1} = w_t + \\eta x_t y_t',
        '$$',
        '',
        '$$',
        '\\Delta w = \\eta \\cdot \\underbrace{x}_{\\text{输入}} \\cdot \\underbrace{y}_{\\text{输出}}',
        '$$',
        '',
        '$$',
        '\\Delta w = \\begin{cases} A^+ e^{-\\Delta t/\\tau} & \\Delta t > 0 \\\\ -A^- e^{\\Delta t/\\tau} & \\Delta t < 0 \\end{cases}',
        '$$',
        '',
        '价格从 $5 增长到 $10，转义金额为 \\$20。',
      ]
      for (let section = 1; section <= 30; section += 1) {
        reportLines.push(
          '',
          '---',
          '',
          `## 路线 ${section}`,
          '',
          `第 ${section} 节讨论 Hebbian 学习、局部可塑性和深层网络训练之间的关系。`.repeat(4),
          '',
          '> 这一节保留论文证据、限制条件和工程实现差异。',
          '',
          '| 方法 | 更新规则 | 特点 |',
          '| --- | --- | --- |',
          `| Oja-${section} | $\\Delta w = \\eta y(x-yw)$ | 稳定局部学习 |`,
          '',
          `1. 核对第 ${section} 节的论文来源`,
          `2. 复现实验并记录第 ${section} 组结果`,
          '',
          `- [ ] 完成第 ${section} 节代码验证`,
        )
      }
      reportLines.push('', '## 报告结尾', '', '大型报告渲染完成。')
      await window.cclinkStudio.fs.writeFile(`${workspacePath}/math.md`, reportLines.join('\n'))
      await window.cclinkStudio.fs.writeFile(
        `${workspacePath}/blocked.md`,
        ['---', 'title: Diagnostic fixture', '---', '', '# Blocked'].join('\n'),
      )
      await window.cclinkStudio.fs.writeFile(`${workspacePath}/todo.txt`, 'todo')
      await window.cclinkStudio.fs.writeFile(
        `${workspacePath}/browser-find.html`,
        '<!doctype html><html><body><h1>Browser Find Smoke</h1><p>browser needle</p><p>browser needle</p><p>browser needle</p></body></html>',
      )
      await window.cclinkStudio.fs.writeFile(
        `${workspacePath}/cclink-accounts.json`,
        JSON.stringify(
          {
            version: 1,
            platforms: [
              {
                id: 'smoke-platform',
                name: 'Smoke Platform',
                url: 'https://example.com',
                account: 'smoke',
                notes: 'Workflow smoke only',
                browserProfile: 'smoke-profile',
              },
            ],
          },
          null,
          2,
        ),
      )
      const recentWorkspacePaths = [
        workspacePath,
        ...settings.recentWorkspacePaths.filter((path) => path !== workspacePath),
      ].slice(0, 8)
      const settingsResult = await window.cclinkStudio.settings.set({
        recentWorkspacePaths,
        keybindingOverrides: [],
      })
      const workspaceResult = settingsResult.success
        ? await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(null)
        : { success: false, error: settingsResult.error }
      return {
        result: workspaceResult,
        workspacePath,
        markdownPath,
        original: {
          lastWorkspacePath: /cclink-studio-(workflow-)?smoke/.test(settings.lastWorkspacePath)
            ? ''
            : settings.lastWorkspacePath,
          recentWorkspacePaths: settings.recentWorkspacePaths.filter(
            (path) => !/cclink-studio-(workflow-)?smoke/.test(path),
          ),
          macShortcutBackup: settings.macShortcutBackup,
          macShortcutLayout: settings.macShortcutLayout,
          keybindingOverrides: settings.keybindingOverrides,
        },
      }
    }, workspaceDir)
    assert(setup.result.success, setup.result.error || 'failed to persist smoke workspace setting')
    markdownPath = setup.markdownPath
    workspaceName = basename(workspaceDir)
    originalWorkspaceSettings = setup.original
    return workspaceName
  })

  await runCheck('recent project opens the local workspace', async () => {
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.main-window', { timeout: 15_000 })
    await ensureSidebarVisible(page)
    await clickByTitle(page, '历史项目')
    const projectItem = page.locator(`.project-history-item[title="${workspaceDir}"]`).first()
    await projectItem.waitFor({ timeout: 10_000 })
    await projectItem.click()
    await page
      .locator(`.project-strip-item.active[data-project-path="${workspaceDir}"]`)
      .waitFor({ timeout: 20_000 })
    return workspaceName
  })

  await runCheck('file tree opens markdown and editor saves changes', async () => {
    await ensureSidebarVisible(page)
    await clickByTitle(page, '文件')
    const fileItem = page.locator('.file-tree-item.file', { hasText: 'notes.md' }).first()
    await fileItem.waitFor({ timeout: 10_000 })
    await fileItem.evaluate((element) => element.click())
    await page.waitForSelector('.markdown-editor-wrapper', { timeout: 15_000 })
    assert(
      (await page.locator('.toolbar-filepath').count()) === 0,
      'markdown toolbar still exposes the redundant file path',
    )
    const savedState = page.locator('.page-bar-save-status')
    await savedState.waitFor({ state: 'visible', timeout: 10_000 })
    const savedLayout = await savedState.evaluate((element) => ({
      whiteSpace: getComputedStyle(element).whiteSpace,
      height: element.getBoundingClientRect().height,
    }))
    assert(savedLayout.whiteSpace === 'nowrap', 'saved state can wrap vertically')
    assert(savedLayout.height <= 28, 'saved state is taller than the toolbar control')
    const editor = page.locator('.tiptap').first()
    await editor.click()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
    await page.keyboard.type(
      '# Workflow Smoke\n\nsaved through editor\n\nsaved through editor again',
    )
    const saveAction = page.locator('.page-bar-save-action')
    await saveAction.waitFor({ state: 'visible', timeout: 10_000 })
    const saveLayout = await saveAction.evaluate((element) => ({
      whiteSpace: getComputedStyle(element).whiteSpace,
      height: element.getBoundingClientRect().height,
    }))
    assert(saveLayout.whiteSpace === 'nowrap', 'save action can wrap vertically')
    assert(saveLayout.height <= 28, 'save action is taller than the toolbar control')
    await saveAction.click()
    await page.waitForFunction(
      () => document.querySelector('.page-bar-save-status')?.textContent?.includes('已保存'),
      null,
      { timeout: 10_000 },
    )
    const file = await page.evaluate(async (path) => {
      const startedAt = Date.now()
      let result = await window.cclinkStudio.fs.readFile(path)
      while (Date.now() - startedAt < 5000 && !result.content.includes('saved through editor')) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        result = await window.cclinkStudio.fs.readFile(path)
      }
      return result
    }, markdownPath)
    assert(
      file.content.includes('saved through editor'),
      'saved markdown content not found on disk',
    )
    return 'notes.md saved'
  })

  await runCheck('markdown find locates text without dirtying the document', async () => {
    const editor = page.locator('.tiptap').first()
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
    await editor.click()
    await page.keyboard.press(`${modifier}+F`)

    const findInput = page.getByRole('textbox', { name: '查找 Markdown 文本' })
    await findInput.waitFor({ state: 'visible', timeout: 5_000 })
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === '查找 Markdown 文本',
      null,
      { timeout: 5_000 },
    )
    assert(
      await findInput.evaluate((element) => element === document.activeElement),
      'find input is not focused',
    )
    await findInput.fill('saved through editor')
    await page.waitForFunction(
      () => document.querySelector('.page-bar-find-count')?.textContent === '1/2',
      null,
      { timeout: 5_000 },
    )
    assert(
      (await editor.locator('.markdown-search-match').count()) === 2,
      'find results are not visibly highlighted',
    )
    assert(
      (await editor.locator('.markdown-search-match-active').count()) === 1,
      'find result has no active highlight',
    )

    await page.keyboard.press('Enter')
    await page.waitForFunction(
      () => document.querySelector('.page-bar-find-count')?.textContent === '2/2',
    )
    await page.keyboard.press('Shift+Enter')
    await page.waitForFunction(
      () => document.querySelector('.page-bar-find-count')?.textContent === '1/2',
    )
    assert(
      (await page.locator('.page-bar-save-status').innerText()).includes('已保存'),
      'find navigation dirtied the Markdown document',
    )

    await page.keyboard.press('Escape')
    await page.locator('.page-bar-find').waitFor({ state: 'detached', timeout: 5_000 })
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('.tiptap')))
    return 'Cmd/Ctrl+F found 2 matches and preserved the saved state'
  })

  await runCheck(
    'find shortcut can be rebound in settings and survives an app restart',
    async () => {
      const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
      await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
      await page.locator('.settings-nav-item', { hasText: '快捷键' }).click()
      const findRow = page.locator('.keybindings-row', { hasText: '查找当前内容' }).first()
      await findRow.waitFor({ state: 'visible', timeout: 5_000 })
      await findRow.getByRole('button', { name: '修改' }).click()
      await findRow.getByText('录制中').waitFor()
      await page.keyboard.press(`${modifier}+G`)
      if (process.platform === 'darwin') {
        await page
          .locator('.keybindings-conflict', { hasText: '下一处匹配' })
          .getByText('确认改绑')
          .click()
      }
      await page.waitForFunction(
        () =>
          /已保存|已改绑/.test(
            document.querySelector('.keybindings-message[role="status"]')?.textContent ?? '',
          ),
        null,
        { timeout: 5_000 },
      )
      const persisted = await page.evaluate(
        async () => (await window.cclinkStudio.settings.getAll()).keybindingOverrides,
      )
      assert(
        persisted.some(
          (override) =>
            override.commandId === 'workbench.find' &&
            override.bindings.some(
              (binding) =>
                binding.code === 'KeyG' &&
                binding.modifiers.length === 1 &&
                binding.modifiers[0] === 'primary',
            ),
        ),
        'new find binding was not persisted',
      )

      await page
        .locator('#studio-settings-page')
        .getByRole('button', { name: '返回工作台' })
        .click()
      await page.getByRole('tab', { name: /notes\.md/ }).click()
      const editor = page.locator('.tiptap').first()
      await editor.click()
      await page.keyboard.press(`${modifier}+F`)
      await page.waitForTimeout(150)
      assert((await page.locator('.page-bar-find').count()) === 0, 'old find shortcut still works')
      await page.keyboard.press(`${modifier}+G`)
      await page.locator('.page-bar-find').waitFor({ state: 'visible', timeout: 5_000 })
      await page.keyboard.press('Escape')

      const logBeforeRestart = await readLog()
      await browser.close()
      runRestart('restart')
      const restartedCdpPort = await waitForCdpPort(30_000, logBeforeRestart)
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${restartedCdpPort}`)
      page = await findRendererPage(browser)
      pageRef = page
      await page.setViewportSize({ width: 1440, height: 920 })
      await page.waitForSelector('.main-window', { timeout: 30_000 })
      await page.getByRole('tab', { name: /notes\.md/ }).click()
      await page.locator('.tiptap').first().click()
      await page.keyboard.press(`${modifier}+G`)
      await page.locator('.page-bar-find').waitFor({ state: 'visible', timeout: 5_000 })
      await page.keyboard.press('Escape')
      return 'settings rebind took effect, old key stopped, and app restart preserved the new key'
    },
  )

  await runCheck('rebound workbench find reaches source editor and Terminal', async () => {
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
    await ensureSidebarVisible(page)
    await clickByTitle(page, '文件')
    const htmlFile = page.locator('.file-tree-item.file', { hasText: 'browser-find.html' }).first()
    await htmlFile.waitFor({ timeout: 10_000 })
    await htmlFile.dispatchEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
      buttons: 2,
      clientX: 24,
      clientY: 24,
    })
    const openAsText = page.locator('[data-context-action="file.open-html-text"]').first()
    await openAsText.waitFor({ timeout: 10_000 })
    await openAsText.click()
    const source = page.getByRole('textbox', { name: 'HTML 源码' })
    await source.waitFor({ timeout: 10_000 })
    await source.click()
    await page.keyboard.press(`${modifier}+G`)
    const sourceFind = page.getByRole('textbox', { name: '查找源码文本' })
    await sourceFind.waitFor({ state: 'visible', timeout: 5_000 })
    await sourceFind.fill('browser needle')
    await page.waitForFunction(
      () => document.querySelector('.page-bar-find-count')?.textContent === '1/3',
      null,
      { timeout: 5_000 },
    )
    await page.keyboard.press('Escape')

    await createTabFromToolbar(page, 'Terminal')
    const terminalTextarea = page.locator('.terminal-pty-surface .xterm-helper-textarea').first()
    await terminalTextarea.waitFor({ state: 'attached', timeout: 15_000 })
    await terminalTextarea.focus()
    await page.keyboard.type("printf 'terminal-needle terminal-needle\\n'")
    await page.keyboard.press('Enter')
    await page.waitForTimeout(400)
    await page.keyboard.press(`${modifier}+G`)
    const terminalFind = page.getByRole('textbox', { name: '查找终端输出' })
    await terminalFind.waitFor({ state: 'visible', timeout: 5_000 })
    await terminalFind.fill('terminal-needle')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')

    await page.getByRole('tab', { name: /notes\.md/ }).click()
    return 'custom binding opened source and Terminal find without a second shortcut route'
  })

  // These fixtures intentionally replace or format the entire document.
  // A single ⌘A now selects the paragraph or item under the caret.
  const selectMarkdownDocument = async () => {
    if (process.platform !== 'darwin') return page.keyboard.press('Control+KeyA')
    for (let i = 0; i < 3; i++) await page.keyboard.press('Meta+KeyA')
  }

  await runCheck('markdown editor shortcuts preserve structure and app layout', async () => {
    await ensureSidebarVisible(page)
    const editor = page.locator('.tiptap').first()
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'

    await editor.click()
    await selectMarkdownDocument()
    await page.keyboard.type('shortcut bold')
    await selectMarkdownDocument()
    await page.keyboard.press(`${modifier}+B`)
    assert(
      (await editor.locator('strong').innerText()) === 'shortcut bold',
      'formatting shortcut did not apply bold',
    )
    assert((await page.locator('.sidebar').count()) === 1, 'Cmd/Ctrl+B hid the app sidebar')

    await page.keyboard.press(`${modifier}+B`)
    await page.keyboard.press(`${modifier}+I`)
    assert(
      (await editor.locator('em').innerText()) === 'shortcut bold',
      'formatting shortcut did not apply italic',
    )
    await page.keyboard.press(`${modifier}+I`)

    const standard =
      process.platform === 'darwin' &&
      (await page.evaluate(
        async () => (await window.cclinkStudio.settings.getAll()).macShortcutLayout === 'standard',
      ))
    await page.keyboard.press(`${modifier}+Shift+${standard ? 'X' : 'S'}`)
    assert(
      (await editor.locator('s').innerText()) === 'shortcut bold',
      'strike shortcut did not apply',
    )
    await page.waitForTimeout(150)
    const diskAfterStrike = await page.evaluate(
      async (path) => (await window.cclinkStudio.fs.readFile(path)).content,
      markdownPath,
    )
    assert(
      diskAfterStrike.includes('saved through editor'),
      'Cmd/Ctrl+Shift+S accidentally saved the document',
    )
    await page.keyboard.press(`${modifier}+Shift+X`)
    assert((await editor.locator('s').count()) === 0, 'strike alias did not remove formatting')

    await page.keyboard.press(`${modifier}+E`)
    assert(
      (await editor.locator('code').innerText()) === 'shortcut bold',
      'inline code shortcut did not apply',
    )
    await page.keyboard.press(`${modifier}+E`)

    await page.keyboard.press(`${modifier}+K`)
    const linkEditor = page.getByRole('dialog', { name: '编辑链接' })
    await linkEditor.waitFor({ timeout: 5_000 })
    await linkEditor.getByRole('textbox', { name: '链接地址' }).fill('https://example.com')
    await linkEditor.getByRole('button', { name: '应用' }).click()
    assert(
      (await editor.locator('a').getAttribute('href')) === 'https://example.com',
      'Cmd/Ctrl+K did not apply the link',
    )

    await editor.locator('p, h1, h2, h3').first().click()
    await page.keyboard.press('End')
    await page.keyboard.press(`${modifier}+Alt+Digit3`)
    assert((await editor.locator('h3').count()) === 1, 'heading shortcut did not create H3')
    await page.keyboard.press(`${modifier}+Alt+Digit0`)
    assert((await editor.locator('h3').count()) === 0, 'paragraph shortcut did not clear H3')

    await selectMarkdownDocument()
    await page.keyboard.type('quote shortcut')
    await page.keyboard.press(`${modifier}+Alt+Digit0`)
    await editor.locator('p').first().click()
    await page.keyboard.press(`${modifier}+Shift+B`)
    assert((await editor.locator('blockquote').count()) === 1, 'blockquote shortcut did not apply')
    await editor.locator('blockquote p').first().click()
    const selectionInsideBlockquote = await page.evaluate(() => {
      const anchor = window.getSelection()?.anchorNode
      const element = anchor instanceof Element ? anchor : anchor?.parentElement
      return Boolean(element?.closest('blockquote'))
    })
    assert(
      selectionInsideBlockquote,
      `test cursor did not enter blockquote: ${await editor.innerHTML()}`,
    )
    await page.keyboard.press(`${modifier}+Shift+B`)
    assert(
      (await editor.locator('blockquote').count()) === 0,
      `blockquote shortcut did not toggle off: ${await editor.innerHTML()}`,
    )

    await editor.locator('p').first().click()
    const paragraphBeforeTab = (await editor.locator('p').first().textContent()) ?? ''
    const configuredTabSize = await page.evaluate(
      async () => (await window.cclinkStudio.settings.getAll()).editorTabSize,
    )
    await page.keyboard.press('Tab')
    await assertMarkdownEditorFocus(page, 'ordinary paragraph Tab moved focus out of the editor')
    const indentedParagraph = (await editor.locator('p').first().textContent()) ?? ''
    assert(
      indentedParagraph === `${' '.repeat(configuredTabSize)}${paragraphBeforeTab}`,
      `ordinary paragraph Tab did not indent content (expected=${configuredTabSize}, actual=${JSON.stringify(indentedParagraph)})`,
    )
    await page.keyboard.press(`${modifier}+Z`)
    assert(
      (await editor.locator('p').first().textContent()) === paragraphBeforeTab,
      'undo did not revert ordinary paragraph Tab indentation',
    )
    await page.keyboard.press(`${modifier}+Shift+Z`)
    assert(
      (await editor.locator('p').first().textContent()) === indentedParagraph,
      'redo did not restore ordinary paragraph Tab indentation',
    )
    await page.keyboard.press(`${modifier}+S`)
    await page.waitForFunction(
      () => document.querySelector('.page-bar-save-status')?.textContent?.includes('已保存'),
      null,
      { timeout: 10_000 },
    )
    const indentedFile = await page.evaluate(
      async (path) => window.cclinkStudio.fs.readFile(path),
      markdownPath,
    )
    assert(
      indentedFile.content.startsWith(' '.repeat(configuredTabSize)),
      `ordinary paragraph Tab indentation was not saved: ${JSON.stringify(indentedFile.content)}`,
    )
    await editor.locator('p').first().click()
    await page.keyboard.press('Shift+Tab')
    await assertMarkdownEditorFocus(page, 'ordinary paragraph Shift+Tab moved focus out')
    assert(
      (await editor.locator('p').first().textContent()) === paragraphBeforeTab,
      'ordinary paragraph Shift+Tab did not remove indentation',
    )
    await page.keyboard.press('End')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('hard break')
    assert(
      (await editor.locator('br:not(.ProseMirror-trailingBreak)').count()) === 1,
      `hard break shortcut did not apply: ${await editor.innerHTML()}`,
    )
    await page.keyboard.type(' undo')
    await page.keyboard.press(`${modifier}+Z`)
    assert(!(await editor.innerText()).includes(' undo'), 'undo shortcut did not revert input')
    await page.keyboard.press(`${modifier}+Shift+Z`)
    assert((await editor.innerText()).includes(' undo'), 'redo shortcut did not restore input')

    await selectMarkdownDocument()
    await page.keyboard.type('first')
    await page.keyboard.press('Enter')
    await page.keyboard.type('second')
    await selectMarkdownDocument()
    await page.keyboard.press(`${modifier}+Shift+8`)
    const listItems = editor.locator('ul > li')
    assert(
      (await listItems.count()) === 2,
      `list shortcut did not create two items: ${await editor.innerHTML()}`,
    )
    await listItems.nth(0).locator('p').click()
    await page.keyboard.press('Tab')
    await assertMarkdownEditorFocus(page, 'non-indentable list Tab moved focus out of the editor')
    assert(
      (await editor.locator('ul ul li').count()) === 0,
      'first list item was unexpectedly nested',
    )
    await listItems.nth(1).locator('p').click()
    await page.waitForTimeout(100)
    const selectionBeforeTab = await page.evaluate(() => ({
      activeClass: document.activeElement?.className,
      anchorText: window.getSelection()?.anchorNode?.textContent,
      anchorOffset: window.getSelection()?.anchorOffset,
    }))
    await page.keyboard.press('Tab')
    assert(
      (await editor.locator('ul ul li').count()) === 1,
      `Tab did not indent the list item: ${JSON.stringify(selectionBeforeTab)} ${await editor.innerHTML()}`,
    )
    await page.keyboard.press('Shift+Tab')
    assert(
      (await editor.locator('ul ul li').count()) === 0,
      'Shift+Tab did not outdent the list item',
    )
    await page.keyboard.press(`${modifier}+BracketRight`)
    assert(
      (await editor.locator('ul ul li').count()) === 1,
      'Cmd/Ctrl+] did not indent the list item',
    )
    await page.keyboard.press(`${modifier}+BracketLeft`)
    assert(
      (await editor.locator('ul ul li').count()) === 0,
      'Cmd/Ctrl+[ did not outdent the list item',
    )

    await page.keyboard.press(`${modifier}+Shift+7`)
    assert(
      (await editor.locator('ol > li').count()) === 2,
      'ordered-list shortcut did not convert the list',
    )

    await selectMarkdownDocument()
    await page.keyboard.type('task first')
    await page.keyboard.press('Enter')
    await page.keyboard.type('task second')
    await selectMarkdownDocument()
    await page.keyboard.press(`${modifier}+Shift+9`)
    const taskItems = editor.locator('ul[data-type="taskList"] > li')
    assert((await taskItems.count()) === 2, 'task-list shortcut did not convert the list')

    await selectMarkdownDocument()
    await page.keyboard.type('const value = 1')
    await selectMarkdownDocument()
    await page.keyboard.press(`${modifier}+Alt+C`)
    const code = editor.locator('pre code')
    await code.click()
    await page.keyboard.press('Home')
    await page.waitForTimeout(100)
    await page.keyboard.press('Tab')
    const indentedCode = (await code.textContent()) ?? ''
    assert(
      indentedCode.startsWith(' '.repeat(configuredTabSize)),
      `code block Tab used the wrong width (expected=${configuredTabSize}, actual=${JSON.stringify(indentedCode)})`,
    )
    await page.keyboard.press('Shift+Tab')
    const outdentedCode = (await code.textContent()) ?? ''
    assert(!outdentedCode.startsWith(' '), 'code block Shift+Tab did not remove indentation')
    await page.keyboard.press('Shift+Tab')
    await assertMarkdownEditorFocus(page, 'code block boundary Shift+Tab moved focus out')

    await page.keyboard.press(`${modifier}+Alt+C`)
    // 宽度不够时，表格按钮收在本页栏的 ••• 里。
    const insertTable = page.getByTitle('插入表格')
    if (!(await insertTable.isVisible()))
      await page
        .locator('.editor-page-bar')
        .getByRole('button', { name: '更多格式与操作', exact: true })
        .click()
    await insertTable.click()
    const table = editor.locator('table').last()
    assert((await table.locator('tr').count()) === 3, 'table command did not insert three rows')
    await table.locator('th, td').first().locator('p').click()
    await page.keyboard.press('Shift+Tab')
    await assertMarkdownEditorFocus(page, 'first table cell Shift+Tab moved focus out')
    await table.locator('th, td').last().locator('p').click()
    await page.keyboard.type('last cell')
    await page.keyboard.press('Tab')
    assert((await table.locator('tr').count()) === 4, 'table Tab did not append a row')

    await page.keyboard.press(`${modifier}+S`)
    await page.waitForFunction(
      () => document.querySelector('.page-bar-save-status')?.textContent?.includes('已保存'),
      null,
      { timeout: 10_000 },
    )
    return 'format/link/heading/quote/list/code/table/save shortcuts'
  })

  await runCheck('markdown task input and nested numbered headings stay semantic', async () => {
    const editor = page.locator('.tiptap').first()
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'

    await editor.click()
    await selectMarkdownDocument()
    await page.keyboard.type('[]')
    await page.keyboard.press('Space')
    await page.keyboard.type('todo')
    const taskItem = editor.locator('ul[data-type="taskList"] > li').first()
    assert(
      (await taskItem.count()) === 1,
      `[] Space did not create a task: ${await editor.innerHTML()}`,
    )
    assert(
      (await taskItem.getAttribute('data-checked')) === 'false',
      'new task was unexpectedly checked',
    )

    await selectMarkdownDocument()
    await page.keyboard.type('first')
    await page.keyboard.press('Enter')
    await page.keyboard.type('second')
    await selectMarkdownDocument()
    await page.keyboard.press(`${modifier}+Shift+7`)
    const secondOrderedItem = editor.locator('ol > li').nth(1).locator('p')
    await page.waitForFunction(
      () => document.querySelectorAll('.tiptap > ol > li').length === 2,
      null,
      { timeout: 5_000 },
    )
    await secondOrderedItem.click()
    await page.waitForFunction(
      (element) => {
        const selection = window.getSelection()
        return Boolean(
          selection?.isCollapsed && selection.anchorNode && element.contains(selection.anchorNode),
        )
      },
      await secondOrderedItem.elementHandle(),
    )
    // ProseMirror observes the browser selectionchange asynchronously. Keep
    // this in sync with the list shortcut smoke above so Tab cannot race the
    // editor's internal selection state on slower CI runners.
    await page.waitForTimeout(100)
    await page.keyboard.press('End')
    await page.keyboard.press('Tab')
    const nestedOrderedList = editor.locator('ol ol').first()
    await nestedOrderedList.waitFor({ state: 'attached', timeout: 5_000 })
    assert(
      (await nestedOrderedList.count()) === 1,
      `Tab did not create a nested ordered list: ${await editor.innerHTML()}`,
    )
    assert(
      (await nestedOrderedList.evaluate((element) => getComputedStyle(element).listStyleType)) ===
        'lower-alpha',
      'second ordered-list level did not use lower-alpha markers',
    )
    await page.keyboard.press('Enter')
    await page.keyboard.type('third')
    await page.keyboard.press('Tab')
    const thirdLevelOrderedList = editor.locator('ol ol ol').first()
    await thirdLevelOrderedList.waitFor({ state: 'attached', timeout: 5_000 })
    assert(
      (await thirdLevelOrderedList.count()) === 1 &&
        (await thirdLevelOrderedList.evaluate(
          (element) => getComputedStyle(element).listStyleType,
        )) === 'lower-roman',
      `third ordered-list level did not use lower-roman markers: ${await editor.innerHTML()}`,
    )

    await selectMarkdownDocument()
    await page.keyboard.type('###')
    await page.keyboard.press('Space')
    await page.keyboard.type('1.')
    await page.keyboard.press('Space')
    await page.keyboard.type('编号标题')
    const numberedHeading = editor.locator('ol > li > h3').first()
    assert(
      (await numberedHeading.innerText()) === '编号标题',
      `heading and ordered-list input rules did not compose: ${await editor.innerHTML()}`,
    )

    await page.keyboard.press(`${modifier}+S`)
    await page.waitForFunction(
      () => document.querySelector('.page-bar-save-status')?.textContent?.includes('已保存'),
      null,
      { timeout: 10_000 },
    )
    const saved = await page.evaluate(
      async (path) => (await window.cclinkStudio.fs.readFile(path)).content,
      markdownPath,
    )
    assert(saved.includes('1. ### 编号标题'), `saved Markdown lost the list heading: ${saved}`)
    const notesTab = page.locator('.tab', { hasText: 'notes.md' }).first()
    await notesTab.locator('.tab-close').click()
    await ensureSidebarVisible(page)
    await clickByTitle(page, '文件')
    const notesFile = page.locator('.file-tree-item.file', { hasText: 'notes.md' }).first()
    await notesFile.evaluate((element) => element.click())
    await page.waitForSelector('.markdown-editor-wrapper', { timeout: 15_000 })
    assert(
      (await page.locator('.tiptap ol > li > h3').first().innerText()) === '编号标题',
      'reopened Markdown lost the numbered heading structure',
    )
    return 'task shortcut, three numbered levels, and 1. ### heading save/reopen'
  })

  await runCheck('empty Markdown list placeholders stay editable and survive reopen', async () => {
    await ensureSidebarVisible(page)
    await clickByTitle(page, '文件')
    const fileItem = page.locator('.file-tree-item.file', { hasText: 'empty-lists.md' }).first()
    await fileItem.waitFor({ timeout: 10_000 })
    await fileItem.evaluate((element) => element.click())
    const editor = page.locator('.tiptap').filter({
      has: page.getByRole('heading', { name: '感恩记录', exact: true }),
    })
    await editor.waitFor({ state: 'visible', timeout: 15_000 })
    assert(
      (await page.locator('.markdown-parse-blocked').count()) === 0 &&
        (await page.locator('.markdown-protected-preview').count()) === 0,
      'empty list placeholders incorrectly opened in protected preview',
    )

    assert(
      (await editor.locator(':scope > ol > li').count()) === 3,
      'empty ordered items were lost',
    )
    assert(
      (await editor.locator(':scope > ul[data-type="taskList"] > li').count()) === 3,
      'empty task items were lost',
    )
    const firstOrderedParagraph = editor.locator(':scope > ol > li > p').first()
    await firstOrderedParagraph.click()
    await page.keyboard.type('第一件事')
    await page.locator('.page-bar-save-action').click()
    await page.waitForFunction(
      () => document.querySelector('.page-bar-save-status')?.textContent?.includes('已保存'),
      null,
      { timeout: 10_000 },
    )

    const path = `${workspaceDir}/empty-lists.md`
    const saved = await page.evaluate(
      async (filePath) => (await window.cclinkStudio.fs.readFile(filePath)).content,
      path,
    )
    assert(/^1\. 第一件事$/m.test(saved), `empty ordered item was not editable: ${saved}`)
    assert(
      /^2\. $/m.test(saved) && /^3\. $/m.test(saved),
      'remaining empty ordered items were lost',
    )
    assert(
      saved.split('\n').filter((line) => line === '- [ ]').length === 3,
      'untouched empty task items did not retain their original spelling on disk',
    )

    const tab = page.locator('.tab', { hasText: 'empty-lists.md' }).first()
    await tab.locator('.tab-close').click()
    await editor.waitFor({ state: 'detached', timeout: 15_000 })
    await fileItem.evaluate((element) => element.click())
    await editor.waitFor({ state: 'visible', timeout: 15_000 })
    assert(
      (await page.locator('.markdown-parse-blocked').count()) === 0 &&
        (await editor.locator(':scope > ol > li').count()) === 3 &&
        (await editor.locator(':scope > ul[data-type="taskList"] > li').count()) === 3,
      'saved empty list placeholders did not survive reopen',
    )
    return 'open, type, save, close, and reopen preserved empty ordered/task items'
  })

  await runCheck('markdown normalization stays editable after save', async () => {
    await ensureSidebarVisible(page)
    await clickByTitle(page, '文件')
    const fileItem = page.locator('.file-tree-item.file', { hasText: 'roundtrip.md' }).first()
    await fileItem.waitFor({ timeout: 10_000 })
    await fileItem.evaluate((element) => element.click())
    await page.waitForSelector('.markdown-editor-wrapper', { timeout: 15_000 })
    assert(
      (await page.locator('.markdown-parse-blocked').count()) === 0,
      'equivalent Markdown normalization was blocked on open',
    )

    const editor = page.locator('.tiptap').first()
    assert(
      (await editor.locator('pre code').count()) === 3,
      'multiple indented and fenced code blocks were not all rendered',
    )
    assert((await editor.locator('ol').first().getAttribute('start')) === '7', 'ordered start lost')
    assert(
      (await editor.locator('ul[data-type="taskList"] > li').count()) === 6,
      'variable-indented task items did not render as checkboxes',
    )
    assert((await editor.locator('table').count()) === 1, 'aligned table did not render')
    assert((await editor.locator('a[title="说明标题"]').count()) === 1, 'link title did not render')
    assert(
      (await editor.locator('br:not(.ProseMirror-trailingBreak)').count()) >= 1,
      'hard break did not render',
    )
    const heading = editor.locator('h1').first()
    await heading.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' updated')
    await page.locator('.page-bar-save-action').click()
    await page.waitForFunction(
      () => document.querySelector('.page-bar-save-status')?.textContent?.includes('已保存'),
      null,
      { timeout: 10_000 },
    )
    assert(await editor.isVisible(), 'editor was hidden after its own successful save')
    assert(
      (await page.locator('.markdown-parse-blocked').count()) === 0,
      'editor was blocked after its own version hash changed',
    )
    const savedRoundtrip = await page.evaluate(
      async (path) => (await window.cclinkStudio.fs.readFile(path)).content,
      `${workspaceDir}/roundtrip.md`,
    )
    assert(/^7\. 第七项/m.test(savedRoundtrip), 'save changed the ordered-list start')
    assert(
      savedRoundtrip.includes('- 普通列表项\n  - [ ] 嵌套待办\n  - [x] 嵌套完成'),
      'save lost or misnested variable-indented task items',
    )
    assert(
      savedRoundtrip.includes(
        '- [ ] 单空格父任务\n  - [ ] 单空格子任务\n  - [x] 单空格已完成子任务',
      ),
      'save did not canonicalize one-space task children',
    )
    assert(
      savedRoundtrip.includes('| :---') &&
        savedRoundtrip.includes(':---:') &&
        savedRoundtrip.includes('---:'),
      'save changed table alignment',
    )
    assert(savedRoundtrip.includes('"说明标题"'), 'save removed the link title')
    assert(
      savedRoundtrip.includes('第一行保留硬换行。  \n第二行不能丢。'),
      'save changed the hard break or nearby text',
    )

    const roundtripTab = page.locator('.tab', { hasText: 'roundtrip.md' }).first()
    await roundtripTab.locator('.tab-close').click()
    await fileItem.evaluate((element) => element.click())
    await page.waitForSelector('.markdown-editor-wrapper', { timeout: 15_000 })
    assert(
      (await page.locator('.markdown-parse-blocked').count()) === 0,
      'saved Markdown was blocked when reopened',
    )
    assert(
      (await page.locator('.tiptap h1').first().textContent())?.includes('updated'),
      'reopened Markdown did not contain the saved change',
    )
    assert(
      (await page.locator('.tiptap pre code').count()) === 3,
      'reopened Markdown lost a normalized code block',
    )
    assert(
      (await page.locator('.tiptap ol').first().getAttribute('start')) === '7' &&
        (await page.locator('.tiptap table').count()) === 1 &&
        (await page.locator('.tiptap a[title="说明标题"]').count()) === 1 &&
        (await page.locator('.tiptap ul[data-type="taskList"] > li').count()) === 6,
      'reopened Markdown lost an untouched structure',
    )
    return 'single edit preserved task nesting, list start, table alignment, link title, hard break, and code blocks'
  })

  await runCheck('markdown math degrades to editable text without source loss', async () => {
    await ensureSidebarVisible(page)
    await clickByTitle(page, '文件')
    const fileItem = page.locator('.file-tree-item.file', { hasText: 'math.md' }).first()
    await fileItem.waitFor({ timeout: 10_000 })
    await fileItem.evaluate((element) => element.click())
    await page.waitForSelector('.markdown-editor-wrapper', { timeout: 15_000 })
    assert(
      (await page.locator('.markdown-parse-blocked').count()) === 0,
      'math Markdown was blocked during preflight',
    )
    const protectedPreview = page.locator('.markdown-protected-preview')
    if ((await protectedPreview.count()) > 0) {
      await protectedPreview.getByRole('button', { name: '复制诊断日志' }).click()
      const diagnostic = await page.evaluate(() => navigator.clipboard.readText())
      throw new Error(`math Markdown fell back to a protected preview:\n${diagnostic}`)
    }

    const editor = page.locator('.tiptap').first()
    const editorText = (await editor.textContent()) ?? ''
    assert(
      editorText.includes('\\Delta w = \\eta xy') &&
        editorText.includes('w_{t+1} = w_t + \\eta x_t y_t'),
      'math source was not visible as plain text',
    )
    assert(
      editorText.length > 7_500 && editorText.includes('大型报告渲染完成。'),
      `large Markdown report rendered incompletely (characters=${editorText.length})`,
    )
    const heading = editor.locator('h2').nth(20)
    await heading.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' updated')
    const scrollContainer = page.locator('.tiptap-editor').first()
    await page.waitForTimeout(150)
    const scrollTopBeforeSave = await scrollContainer.evaluate((element) => element.scrollTop)
    assert(scrollTopBeforeSave > 100, 'large Markdown fixture was not scrollable before save')
    await page.locator('.page-bar-save-action').click()
    await page.waitForFunction(
      () => document.querySelector('.page-bar-save-status')?.textContent?.includes('已保存'),
      null,
      { timeout: 10_000 },
    )
    await page.waitForTimeout(100)
    const scrollTopAfterSave = await page
      .locator('.tiptap-editor')
      .first()
      .evaluate((element) => element.scrollTop)
    assert(
      Math.abs(scrollTopAfterSave - scrollTopBeforeSave) <= 2,
      `saving Markdown reset scroll position (before=${scrollTopBeforeSave}, after=${scrollTopAfterSave})`,
    )

    const mathPath = `${workspaceDir}/math.md`
    const diskContent = await page.evaluate(
      async (path) => (await window.cclinkStudio.fs.readFile(path)).content,
      mathPath,
    )
    assert(diskContent.includes('$\\Delta w = \\eta xy$'), 'saved Markdown lost inline math')
    assert(
      diskContent.includes('w_{t+1} = w_t + \\eta x_t y_t'),
      'saved Markdown lost display math',
    )
    assert(
      diskContent.includes('\\underbrace{x}_{\\text{输入}}') &&
        diskContent.includes('A^+ e^{-\\Delta t/\\tau} & \\Delta t > 0'),
      'saved Markdown changed LaTeX punctuation',
    )
    assert(
      diskContent.includes('$5') && diskContent.includes('$10') && diskContent.includes('\\$20'),
      'saved Markdown changed currency or escaped dollar text',
    )

    const mathTab = page.locator('.tab', { hasText: 'math.md' }).first()
    await mathTab.locator('.tab-close').click()
    await fileItem.evaluate((element) => element.click())
    await page.waitForSelector('.markdown-editor-wrapper', { timeout: 15_000 })
    assert(
      (await page.locator('.markdown-parse-blocked').count()) === 0 &&
        (await page.locator('.markdown-protected-preview').count()) === 0,
      'saved math Markdown was blocked when reopened',
    )
    assert(
      ((await page.locator('.tiptap').first().textContent()) ?? '').includes(
        'w_{t+1} = w_t + \\eta x_t y_t',
      ),
      'reopened Markdown did not retain display math',
    )
    return 'inline/display math stayed editable and survived save/reopen as plain text'
  })

  await runCheck(
    'Markdown renders metadata and reports a failed save without switching modes',
    async () => {
      await ensureSidebarVisible(page)
      await clickByTitle(page, '文件')
      const fileItem = page.locator('.file-tree-item.file', { hasText: 'blocked.md' }).first()
      await fileItem.waitFor({ timeout: 10_000 })
      await fileItem.evaluate((element) => element.click())

      const editor = page
        .locator('.tiptap[contenteditable=true]')
        .filter({ hasText: 'Diagnostic fixture' })
      await editor.locator('h1').waitFor()
      assert(
        (await editor.locator('.markdown-literal-block').textContent()).includes(
          'title: Diagnostic fixture',
        ),
        'missing editable metadata',
      )
      // Simulate the strict reparse losing the heading. No test hooks in shipped code.
      await editor.evaluate((element) => {
        const parser = element.editor.markdown
        const parse = parser.parse.bind(parser)
        parser.parse = (text) => {
          parser.parse = parse
          return parse(text.replace('# Blocked', ''))
        }
      })
      await editor.locator('h1').click()
      await page.keyboard.press('End')
      await page.keyboard.insertText(' edit')
      await page.keyboard.press('ControlOrMeta+s')
      const alert = page
        .locator('.markdown-editor-wrapper [role=alert]')
        .filter({ hasText: '草稿仍可编辑' })
      await alert.getByRole('button', { name: '复制诊断日志' }).click()
      const diagnostic = await page.evaluate(() => navigator.clipboard.readText())
      assert(
        diagnostic.includes('"reportType": "cclink-markdown-render-diagnostic"') &&
          diagnostic.includes('"stage": "roundtrip"') &&
          diagnostic.includes('"code": "structural-roundtrip-mismatch"'),
        'missing current save diagnostic',
      )
      assert(await editor.isVisible(), 'failed save must leave the body editable')

      await page.locator('[data-agent-action="diagnostics"]:visible').click()
      let agentDiagnostic = ''
      const copyDeadline = Date.now() + 10_000
      while (Date.now() < copyDeadline) {
        agentDiagnostic = await page.evaluate(() => navigator.clipboard.readText())
        if (
          agentDiagnostic.startsWith('# CCLink Studio 完整诊断日志') &&
          agentDiagnostic.includes('## Agent 与当前会话') &&
          agentDiagnostic.includes('# CCLink Studio 诊断日志')
        ) {
          break
        }
        await page.waitForTimeout(50)
      }
      assert(
        agentDiagnostic.startsWith('# CCLink Studio 完整诊断日志') &&
          agentDiagnostic.includes('## Agent 与当前会话') &&
          agentDiagnostic.includes('# CCLink Studio 诊断日志'),
        'Agent diagnostic button did not copy the unified report with the Agent section',
      )
      assert(
        agentDiagnostic.includes('## Markdown') &&
          agentDiagnostic.includes('"reportType": "cclink-markdown-render-diagnostic"') &&
          agentDiagnostic.includes('## 界面近期框架日志') &&
          agentDiagnostic.includes('## 主进程近期框架日志'),
        'Agent diagnostic button omitted Markdown or framework logs',
      )

      const copyFramework = page.locator('.framework-diagnostics-status')
      await copyFramework.waitFor({ timeout: 10_000 })
      await copyFramework.click()
      let frameworkDiagnostic = ''
      const frameworkCopyDeadline = Date.now() + 10_000
      while (Date.now() < frameworkCopyDeadline) {
        frameworkDiagnostic = await page.evaluate(() => navigator.clipboard.readText())
        if (frameworkDiagnostic.includes('# CCLink Studio 框架诊断日志')) break
        await page.waitForTimeout(50)
      }
      assert(
        frameworkDiagnostic.includes('# CCLink Studio 框架诊断日志'),
        'status bar diagnostic button did not copy the framework report',
      )
      assert(
        frameworkDiagnostic.includes('## Markdown 编辑器') &&
          frameworkDiagnostic.includes('"reportType": "cclink-markdown-render-diagnostic"'),
        'framework report omitted the active Markdown diagnostic',
      )
      assert(
        frameworkDiagnostic.includes('## 界面近期框架日志') &&
          frameworkDiagnostic.includes('## 主进程近期框架日志'),
        'framework report omitted process logs',
      )
      await alert.getByRole('button', { name: '重试保存' }).click()
      await alert.waitFor({ state: 'detached' })
      return 'editable metadata and guarded save with Markdown, Agent and framework diagnostics'
    },
  )

  await runCheck('browser tab is available from the workbench', async () => {
    await createFromTabMenu(page, '网页')
    await page.waitForSelector('.url-input', { timeout: 15_000 })
    const url = await page.evaluate(() => window.cclinkStudio.browser.getCurrentURL('browser'))
    assert(typeof url === 'string', 'browser current URL should be readable')
    return url || 'blank'
  })

  await runCheck('rebound find works while the Browser webpage owns focus', async () => {
    const browserTabId = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const state = useTabStore.getState()
      const tab = state.tabs.find((item) => item.id === state.activeTabId)
      return tab?.type === 'browser' ? tab.id : null
    })
    assert(browserTabId, 'active Browser tab is missing')
    const targetUrl = `file://${workspaceDir}/browser-find.html?active=${encodeURIComponent(browserTabId)}`
    await page.evaluate(
      async ({ tabId, url }) => window.cclinkStudio.browser.navigate(tabId, url),
      { tabId: browserTabId, url: targetUrl },
    )
    const startedAt = Date.now()
    let browserPage = null
    while (Date.now() - startedAt < 10_000) {
      browserPage = browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((candidate) => candidate.url() === targetUrl)
      if (browserPage) break
      await page.waitForTimeout(100)
    }
    assert(browserPage, 'Browser WebContents page was not visible over CDP')
    await page.evaluate(async (tabId) => window.cclinkStudio.browser.setActive(tabId), browserTabId)
    await browserPage.bringToFront()
    await browserPage.locator('body').click()
    await page.evaluate(
      async (tabId) => window.cclinkStudio.browser.dispatchFindShortcutForSmoke(tabId),
      browserTabId,
    )

    const browserFind = page.getByRole('textbox', { name: '在网页中查找' })
    await browserFind.waitFor({ state: 'visible', timeout: 5_000 })
    await page.evaluate(async () => window.cclinkStudio.window.focusRenderer())
    await browserFind.click()
    await page.waitForTimeout(120)
    await browserFind.fill('browser needle')
    try {
      await page.waitForFunction(
        () => document.querySelector('.browser-find-count')?.textContent === '1/3',
        null,
        { timeout: 5_000 },
      )
    } catch {
      const findState = await page
        .locator('.browser-find-bar')
        .innerText()
        .catch(() => 'missing')
      const findValue = await browserFind.inputValue().catch(() => 'missing')
      throw new Error(`Browser find did not report 1/3: value=${findValue} state=${findState}`)
    }
    await page.getByRole('button', { name: '下一个匹配项' }).click()
    await page.waitForFunction(
      () => document.querySelector('.browser-find-count')?.textContent === '2/3',
      null,
      { timeout: 5_000 },
    )
    await page.getByRole('button', { name: '关闭查找' }).click()
    return 'webpage-focused custom chord found 3 matches and moved to the second match'
  })

  await runCheck('shortcut conflict, recording guards, and defaults are recoverable', async () => {
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
    await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
    await page.locator('.settings-nav-item', { hasText: '快捷键' }).click()
    await page.waitForFunction(
      () => document.querySelector('.keybindings-sync-status')?.textContent?.includes('已同步'),
      null,
      { timeout: 5_000 },
    )
    const findRow = page.locator('.keybindings-row', { hasText: /workbench\.find ·/ }).first()
    const saveRow = page.locator('.keybindings-row', { hasText: /workbench\.save ·/ }).first()

    await saveRow.getByRole('button', { name: '修改' }).click()
    await page.keyboard.press(`${modifier}+G`)
    const conflict = page.locator('.keybindings-conflict', { hasText: '查找当前内容' }).first()
    await conflict.waitFor({ state: 'visible', timeout: 5_000 })
    await conflict.getByRole('button', { name: '取消' }).click()

    await saveRow.getByRole('button', { name: '修改' }).click()
    await saveRow.getByText('录制中').waitFor()
    await page.keyboard.press(`${modifier}+W`)
    await page
      .locator('.keybindings-conflict', { hasText: '关闭当前 Tab' })
      .getByText('确认改绑')
      .click()
    await page.waitForFunction(
      () =>
        document
          .querySelector('.keybindings-message[role="status"]')
          ?.textContent?.includes('已改绑'),
      null,
      { timeout: 5_000 },
    )
    assert(
      (await page.locator('.settings-page').count()) === 1,
      'recording Cmd/Ctrl+W closed Settings',
    )
    await saveRow.getByRole('button', { name: '恢复默认' }).click()

    await saveRow.getByRole('button', { name: '修改' }).click()
    await saveRow.getByText('录制中').waitFor()
    await page.keyboard.press(`${modifier}+Q`)
    await page.waitForFunction(
      () =>
        document
          .querySelector('.keybindings-message[role="status"]')
          ?.textContent?.includes('系统保留'),
      null,
      { timeout: 5_000 },
    )
    await page.keyboard.press('Escape')
    assert((await page.locator('.main-window').count()) === 1, 'recording Cmd/Ctrl+Q quit Studio')

    const beforeReset = await page.evaluate(async () => window.cclinkStudio.settings.getAll())
    await page.getByRole('button', { name: '全部恢复默认' }).click()
    if (process.platform === 'darwin')
      await page.getByRole('button', { name: '确认恢复', exact: true }).click()
    await page.waitForFunction(
      async () => (await window.cclinkStudio.settings.getAll()).keybindingOverrides.length === 0,
      null,
      { timeout: 5_000 },
    )
    const afterReset = await page.evaluate(async () => window.cclinkStudio.settings.getAll())
    const otherSettings = (settings) => {
      const copy = { ...settings }
      delete copy.keybindingOverrides
      delete copy.macShortcutLayout
      delete copy.macShortcutBackup
      return copy
    }
    const beforeOtherSettings = otherSettings(beforeReset)
    const afterOtherSettings = otherSettings(afterReset)
    assert(
      JSON.stringify(beforeOtherSettings) === JSON.stringify(afterOtherSettings),
      'restoring shortcut defaults changed unrelated settings',
    )
    // The settings IPC can reflect the reset before React renders the restored binding.
    await findRow.locator('kbd', { hasText: /F/ }).waitFor({ state: 'visible', timeout: 5_000 })

    await page.locator('#studio-settings-page').getByRole('button', { name: '返回工作台' }).click()
    await page.getByRole('tab', { name: /notes\.md/ }).click()
    await page.locator('.tiptap').first().click()
    await page.keyboard.press(`${modifier}+F`)
    await page.locator('.page-bar-find').waitFor({ state: 'visible', timeout: 5_000 })
    await page.keyboard.press('Escape')
    return 'conflict was explicit; W/Q recording was safe; all-reset preserved other settings'
  })

  await runCheck('workbench frame context actions bind the intended target', async () => {
    await page.locator('.tab', { hasText: 'notes.md' }).first().click()
    await clickByTitle(page, '文件')
    const activeFileTree = page.locator('.sidebar .file-tree').first()
    await activeFileTree.waitFor({ timeout: 10_000 })

    const openRendererContextMenu = async (target, position) => {
      const point = await target.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return { clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 }
      })
      await target.dispatchEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2,
        buttons: 2,
        ...(position ?? point),
      })
    }

    const verifyMouseAndKeyboardMenu = async (target, actionId) => {
      await openRendererContextMenu(target)
      await page.locator(`[data-context-action="${actionId}"]`).waitFor({ timeout: 10_000 })
      await page.keyboard.press('Escape')
      await target.focus()
      await page.keyboard.press('Shift+F10')
      await page.locator(`[data-context-action="${actionId}"]`).waitFor({ timeout: 10_000 })
      await page.keyboard.press('Escape')
    }

    const fileItem = activeFileTree.locator('.file-tree-item.file', { hasText: 'todo.txt' }).first()
    await fileItem.waitFor({ timeout: 10_000 })
    await verifyMouseAndKeyboardMenu(fileItem, 'file.reveal')
    await openRendererContextMenu(fileItem)
    assert(
      (await page.locator('[data-context-action="file.trash"]').count()) === 1,
      'generic file trash action is missing',
    )
    await page.keyboard.press('Escape')
    await openRendererContextMenu(fileItem)
    await page.locator('[data-context-action="file.rename"]').evaluate((element) => element.click())
    const fileRenameInput = page
      .locator('.unified-context-menu input[aria-label="重命名文件或文件夹"]')
      .first()
    await fileRenameInput.waitFor({ timeout: 10_000 })
    assert(
      await fileRenameInput.evaluate((element) => element === document.activeElement),
      'file rename input did not retain focus',
    )
    await fileRenameInput.fill('todo-renamed.txt')
    await fileRenameInput.press('Enter')
    await activeFileTree
      .locator('.file-tree-item.file', { hasText: 'todo-renamed.txt' })
      .first()
      .waitFor({ timeout: 10_000 })
    const fileRenameDiskState = await page.evaluate(async (workspacePath) => {
      let oldExists = true
      try {
        await window.cclinkStudio.fs.stat(`${workspacePath}/todo.txt`)
      } catch {
        oldExists = false
      }
      const renamed = await window.cclinkStudio.fs.stat(`${workspacePath}/todo-renamed.txt`)
      return { oldExists, renamed }
    }, workspaceDir)
    assert(!fileRenameDiskState.oldExists, 'file tree rename left the old path on disk')
    assert(
      fileRenameDiskState.renamed.name === 'todo-renamed.txt',
      'file tree rename did not create the expected disk path',
    )

    const renamedFileItem = activeFileTree
      .locator('.file-tree-item.file', { hasText: 'todo-renamed.txt' })
      .first()
    const archiveItem = activeFileTree
      .locator('.file-tree-item.directory', { hasText: 'archive' })
      .first()
    await openRendererContextMenu(renamedFileItem)
    await page
      .locator('[data-context-action="file.copy-entry"]')
      .evaluate((element) => element.click())
    await archiveItem.focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V')
    await activeFileTree
      .locator('.file-tree-children .file-tree-item.file', { hasText: 'todo-renamed.txt' })
      .first()
      .waitFor({ timeout: 10_000 })
    await page.evaluate(
      async (path) => window.cclinkStudio.fs.stat(path),
      `${workspaceDir}/archive/todo-renamed.txt`,
    )

    await renamedFileItem.focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+C' : 'Control+C')
    await openRendererContextMenu(archiveItem)
    await page
      .locator('[data-context-action="file.paste-entry"]')
      .evaluate((element) => element.click())
    const duplicateCopy = await page.evaluate(
      async (path) => window.cclinkStudio.fs.stat(path),
      `${workspaceDir}/archive/todo-renamed 副本.txt`,
    )
    assert(
      duplicateCopy.name === 'todo-renamed 副本.txt',
      'file copy did not generate a non-overwriting duplicate name',
    )

    await showProjectNavigation(page)
    const activity = page.locator('.activity-bar-icon[title="文件"]').first()
    await verifyMouseAndKeyboardMenu(activity, 'activity.open')
    await openRendererContextMenu(activity)
    assert(
      (await page.locator('[data-context-action="activity.sidebar"]').count()) === 1,
      'activity layout action is missing',
    )
    await page.keyboard.press('Escape')

    await clickByTitle(page, '文件')
    const sidebar = page.locator('.sidebar').first()
    const sidebarBox = await sidebar.boundingBox()
    assert(sidebarBox, 'sidebar bounds are unavailable')
    await openRendererContextMenu(sidebar, {
      clientX: sidebarBox.x + 4,
      clientY: sidebarBox.y + Math.max(4, sidebarBox.height - 4),
    })
    await page.locator('[data-context-action="sidebar.hide"]').waitFor({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    await sidebar.focus()
    await page.keyboard.press('Shift+F10')
    await page.locator('[data-context-action="sidebar.hide"]').waitFor({ timeout: 10_000 })
    await page.keyboard.press('Escape')

    await ensureSidebarVisible(page)
    const layoutHandle = page.locator('[data-layout-area="sidebar"]').first()
    await verifyMouseAndKeyboardMenu(layoutHandle, 'layout.reset-size')

    const workspaceStatus = page.locator('[data-status-item="workspace"]')
    await verifyMouseAndKeyboardMenu(workspaceStatus, 'status.copy')
    await openRendererContextMenu(workspaceStatus)
    assert(
      (await page.locator('[data-context-action="status.diagnostics"]').count()) === 1,
      'workspace diagnostics action is missing',
    )
    await page.keyboard.press('Escape')

    const project = page.locator(`.project-strip-item[data-project-path="${workspaceDir}"]`).first()
    await verifyMouseAndKeyboardMenu(project, 'project.copy-path')
    await openRendererContextMenu(project)
    assert(
      (await page.locator('[data-context-action="project.diagnostics"]').count()) === 1,
      'project diagnostics action is missing',
    )
    await page.keyboard.press('Escape')

    const tab = page.locator('.tab').first()
    await verifyMouseAndKeyboardMenu(tab, 'tab.close-others')
    await openRendererContextMenu(tab)
    await page.locator('[data-context-action="tab.close-right"]').waitFor({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    return 'file/activity/status/project/tab'
  })

  await runCheck(
    'core content context actions bind editor, Terminal, and Agent targets',
    async () => {
      const editorTab = page.locator('.tab', { hasText: 'notes.md' }).first()
      await editorTab.click()
      const editor = page.locator('.tiptap').first()
      await editor.waitFor({ timeout: 10_000 })
      await editor.click({ button: 'right' })
      await page.locator('[data-context-action="editor.paste"]').waitFor({ timeout: 10_000 })
      await page.keyboard.press('Escape')

      const message = page.locator('.agent-message').first()
      if ((await message.count()) === 0) {
        // This checks context-menu targets, not model authentication or message delivery.
        await page.evaluate(async () => {
          const { useAgentStore } = await import('/src/stores/agent-store.ts')
          useAgentStore.getState().addUserMessage('Workflow smoke message context target')
        })
      }
      await message.waitFor({ timeout: 10_000 })
      await message.click({ button: 'right' })
      await page.locator('[data-context-action="message.quote"]').waitFor({ timeout: 10_000 })
      await page.keyboard.press('Escape')
      await message.focus()
      await page.keyboard.press('Shift+F10')
      await page.locator('[data-context-action="message.copy"]').waitFor({ timeout: 10_000 })
      await page.keyboard.press('Escape')

      await createTabFromToolbar(page, 'Terminal')
      const terminal = page.locator('.terminal-pty-shell').first()
      await terminal.waitFor({ timeout: 15_000 })
      await terminal.click({ button: 'right' })
      await page.locator('[data-context-action="terminal.paste"]').waitFor({ timeout: 10_000 })
      await page.keyboard.press('Escape')
      await terminal.focus()
      await page.keyboard.press('Shift+F10')
      await page.locator('[data-context-action="terminal.clear"]').waitFor({ timeout: 10_000 })
      await page.keyboard.press('Escape')
      return 'editor/message/terminal mouse+keyboard'
    },
  )

  await runCheck('domain context actions bind Production and Settings targets', async () => {
    const verifyMouseAndKeyboardMenu = async (target, mouseActionId, keyboardActionId) => {
      await target.click({ button: 'right' })
      await page.locator(`[data-context-action="${mouseActionId}"]`).waitFor({ timeout: 10_000 })
      await page.keyboard.press('Escape')
      await target.focus()
      await page.keyboard.press('Shift+F10')
      await page.locator(`[data-context-action="${keyboardActionId}"]`).waitFor({ timeout: 10_000 })
      await page.keyboard.press('Escape')
    }

    await showProjectNavigation(page)
    await openPanelCommand(page, '打开硬件生产')
    const production = page.locator('[data-context-target="production"]').first()
    await production.waitFor({ timeout: 15_000 })
    await verifyMouseAndKeyboardMenu(production, 'production.scan', 'production.copy-status')
    await production.click({ button: 'right' })
    const disabledProductionAction = page.locator('[data-context-action="production.inspect"]')
    await disabledProductionAction.waitFor()
    assert(await disabledProductionAction.isDisabled(), 'production inspect should be disabled')
    assert(
      Boolean(
        (
          await disabledProductionAction.locator('.context-menu-disabled-reason').textContent()
        )?.trim(),
      ),
      'disabled context action should expose its reason',
    )
    await page.keyboard.press('Escape')

    await clickByTitle(page, 'Studio 设置')
    await page.locator('.settings-nav').getByRole('button', { name: '外观', exact: true }).click()
    const setting = page.locator('[data-context-target="setting"]', { hasText: '应用缩放' })
    await setting.waitFor({ timeout: 15_000 })
    await verifyMouseAndKeyboardMenu(setting, 'settings.copy-key', 'settings.reset-current')
    await setting.focus()
    await page.keyboard.press('Shift+F10')
    const settingsCopyKeyAction = page.locator('[data-context-action="settings.copy-key"]')
    await settingsCopyKeyAction.waitFor()
    const initialSettingsAction = await waitForContextActionFocus(page)
    assert(
      initialSettingsAction === 'settings.reset-current' ||
        initialSettingsAction === 'settings.copy-key',
      `settings context menu should focus an enabled action (actual=${initialSettingsAction ?? 'none'})`,
    )
    await page.keyboard.press('End')
    assert(
      (await page.evaluate(() => document.activeElement?.getAttribute('data-context-action'))) ===
        'settings.copy-key',
      'End should focus the final enabled settings action',
    )
    await settingsCopyKeyAction.press('Space')
    await page.locator('.unified-context-menu').waitFor({ state: 'hidden' })
    await page.locator('#studio-settings-page').getByRole('button', { name: '返回工作台' }).click()
    return 'mouse/Shift+F10/Space/disabled reason'
  })

  await runCheck('context menu stays inside a compact viewport', async () => {
    await page.setViewportSize({ width: 900, height: 620 })
    const settingsButton = page.getByRole('button', { name: 'Studio 设置', exact: true })
    await settingsButton.click({ button: 'right' })
    const menu = page.locator('.unified-context-menu')
    await menu.waitFor({ timeout: 10_000 })
    const bounds = await menu.boundingBox()
    assert(bounds, 'context menu bounds are unavailable')
    assert(bounds.x >= 0 && bounds.y >= 0, 'context menu escaped the top or left viewport edge')
    assert(bounds.x + bounds.width <= 900, 'context menu escaped the right viewport edge')
    assert(bounds.y + bounds.height <= 620, 'context menu escaped the bottom viewport edge')
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1440, height: 920 })
    return `${Math.round(bounds.width)}x${Math.round(bounds.height)}`
  })

  await runCheck('file tab rename updates the disk path, tab, and file tree', async () => {
    const oldPath = markdownPath
    const newName = 'notes-renamed.md'
    const newPath = `${workspaceDir}/${newName}`
    const contentBeforeRename = await page.evaluate(
      async (path) => (await window.cclinkStudio.fs.readFile(path)).content,
      oldPath,
    )
    const editorTab = page.locator('.tab', { hasText: 'notes.md' }).first()
    await editorTab.waitFor({ timeout: 10_000 })
    await editorTab.click({ button: 'right' })
    const renameAction = page.locator('[data-context-action="tab.rename"]')
    await renameAction.waitFor({ timeout: 10_000 })
    assert(
      (await renameAction.textContent())?.includes('重命名文件'),
      'file-backed tab should expose a file rename action',
    )
    await renameAction.click()
    const renameInput = page.locator('.unified-context-menu input').first()
    await renameInput.waitFor({ timeout: 10_000 })
    await renameInput.fill(newName)
    await renameInput.press('Enter')

    const renamedTab = page.locator('.tab', { hasText: newName }).first()
    await renamedTab.waitFor({ timeout: 10_000 })
    await ensureSidebarVisible(page)
    await clickByTitle(page, '文件')
    await page
      .locator('.file-tree-item.file', { hasText: newName })
      .first()
      .waitFor({ timeout: 10_000 })

    const diskState = await page.evaluate(
      async ({ oldFilePath, newFilePath }) => {
        let oldExists = true
        try {
          await window.cclinkStudio.fs.stat(oldFilePath)
        } catch {
          oldExists = false
        }
        const renamed = await window.cclinkStudio.fs.readFile(newFilePath)
        return { oldExists, renamed }
      },
      { oldFilePath: oldPath, newFilePath: newPath },
    )
    assert(!diskState.oldExists, 'old markdown path still exists after tab rename')
    assert(
      diskState.renamed.content === contentBeforeRename,
      'renamed markdown content differs from the pre-rename disk content',
    )
    markdownPath = newPath
    return newName
  })

  await runCheck('terminal can execute a command in the local workspace', async () => {
    const result = await page.evaluate(async (workspacePath) => {
      const sessionId = `workflow-terminal-${Date.now()}`
      const runtime = {
        location: 'local',
        transport: 'local',
        backend: 'local-shell',
        workspaceRef: { kind: 'local', path: workspacePath },
        cwd: workspacePath,
      }
      const events = []
      const off = window.cclinkStudio.terminal.onExecutionEvent((event) => {
        if (event.sessionId === sessionId) events.push(event)
      })
      const started = await window.cclinkStudio.terminal.startPty({
        terminalSessionId: sessionId,
        runtime,
        size: { columns: 80, rows: 24 },
      })
      if (started.success) {
        const startedAt = Date.now()
        while (Date.now() - startedAt < 5000 && !events.some((event) => event.kind === 'started')) {
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        const promptStartedAt = Date.now()
        while (
          Date.now() - promptStartedAt < 5000 &&
          !events.some((event) => event.kind === 'output')
        ) {
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        await window.cclinkStudio.terminal.writePty({
          terminalSessionId: sessionId,
          data: 'pwd\rprintf "workflow-smoke-terminal\\n"\rexit\r',
        })
      }
      const startedAt = Date.now()
      while (Date.now() - startedAt < 5000) {
        const output = events
          .filter((event) => event.kind === 'output')
          .map((event) => event.data)
          .join('')
        if (output.includes('workflow-smoke-terminal')) break
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      await window.cclinkStudio.terminal.terminatePty(sessionId)
      off()
      return { started, events }
    }, workspaceDir)
    assert(result.started.success, result.started.error || 'terminal failed to start')
    const output = result.events
      .filter((event) => event.kind === 'output')
      .map((event) => event.data)
      .join('')
    assert(output.includes('workflow-smoke-terminal'), 'terminal output missing marker')
    assert(output.includes(workspaceDir), `terminal did not run in smoke workspace: ${output}`)
    return `pid=${result.started.processId ?? 'unknown'}`
  })

  await closeTemporaryWorkspaces()
  await restoreWorkspaceSettings()
  await cleanupWorkspaceDir()
  await browser.close()

  const failed = results.filter((result) => result.status === 'fail')
  if (startedBySmoke && !keepRunning) runRestart('stop')
  if (personalSpaceDir && !keepRunning) await rm(personalSpaceDir, { recursive: true, force: true })
  if (failed.length > 0) {
    console.error(`\nWorkflow smoke failed: ${failed.length}/${results.length}`)
    process.exit(1)
  }
  console.log(`\nWorkflow smoke passed: ${results.length}/${results.length}`)
}

main().catch(async (error) => {
  try {
    await closeTemporaryWorkspaces()
  } catch {
    // best effort project close
  }
  try {
    await restoreWorkspaceSettings()
  } catch {
    // best effort restore
  }
  try {
    await cleanupWorkspaceDir()
  } catch (cleanupError) {
    console.error(`Workflow smoke cleanup failed: ${cleanupError.message || String(cleanupError)}`)
  }
  if (startedBySmoke && !keepRunning) {
    try {
      runRestart('stop')
    } catch {
      // best effort cleanup
    }
  }
  if (personalSpaceDir && !keepRunning) {
    await rm(personalSpaceDir, { recursive: true, force: true }).catch(() => {})
  }
  console.error(error)
  process.exit(1)
})
