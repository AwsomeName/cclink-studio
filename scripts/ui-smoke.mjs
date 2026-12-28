#!/usr/bin/env node
import { openAffairHistory, openPanelCommand, sidebarEntry } from './sidebar-entry-lib.mjs'
import { execFile } from 'node:child_process'
import { copyFile, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { createViewSmokeRuntime } from './smoke-view-driver.mjs'
import {
  checkBrowserToolbar,
  openBrowserAddressInput,
  showBrowserToolbar,
} from './browser-toolbar-check.mjs'
import { createFromTabMenu } from './tab-create-menu.mjs'

const {
  rootDir: sourceRoot,
  rendererOrigin,
  runDir,
  home,
  launch,
  stop,
} = createViewSmokeRuntime(import.meta.url)
const smokeFixtureRoot = join(home, `.cclink-studio-ui-smoke-${new URL(rendererOrigin).port}`)
const rootDir = join(smokeFixtureRoot, 'repository')
const workspaceFixtureRoot = join(smokeFixtureRoot, 'projects')
const keepRunning = process.argv.includes('--keep-running')
const agentPanelOnly = process.argv.includes('--agent-panel-only')
const webAffairsOnly = process.argv.includes('--web-affairs-only')
const globalWebResourcesOnly = process.argv.includes('--global-web-resources-only')
const gitOnly = process.argv.includes('--git-only')
const dismissableOnly = process.argv.includes('--dismissable-only')
const browserToolbarOnly = process.argv.includes('--browser-toolbar-only')
const browserToolbarCheck =
  'browser toolbar and creation actions remain usable with narrow panes and many tabs'
const tabCreateOnly = process.argv.includes('--tab-create-only')
const pdfOnly = process.argv.includes('--pdf-only')
const pptxOnly = process.argv.includes('--pptx-only')
const settingsOnly = process.argv.includes('--settings-only')
const securityWorkspaceOnly = process.argv.includes('--security-workspace-only')
const relocationRecoveryOnly = process.argv.includes('--relocation-recovery-only')
const activityBarOnly = process.argv.includes('--activity-bar-only')
const activityBarCheck =
  'activity bar labels remain usable in short windows and preserve browser bounds'
const activityBarChecks = new Set([
  'main renderer enforces its CSP source boundary',
  'first screen has no login wall',
  activityBarCheck,
])
const uiReadyTimeoutMs = 30_000
const globalWebResourcesCheck = 'global web resources reuse one account and matrix across projects'
const webAffairPersistenceCheck = 'web affair persists a five-node workflow and node progress'
const webAffairsChecks = new Set([
  'main renderer enforces its CSP source boundary',
  'first screen has no login wall',
  globalWebResourcesCheck,
  webAffairPersistenceCheck,
  'web affair exposes A2-A4 handoff, wait, template, and flow-diff controls',
])
const globalWebResourcesChecks = new Set([
  'main renderer enforces its CSP source boundary',
  'first screen has no login wall',
  globalWebResourcesCheck,
])
const gitChecks = new Set([
  'status bar shows the current Git repository fact',
  'Git compact commit menu executes commit and push actions',
])
const dismissableChecks = new Set(['Escape closes only the topmost Studio popup'])
const tabCreateChecks = new Set(['direct create actions open editor, browser, and terminal tabs'])
const browserToolbarChecks = new Set([
  ...globalWebResourcesChecks,
  ...tabCreateChecks,
  browserToolbarCheck,
])
const pdfChecks = new Set([
  'main renderer enforces its CSP source boundary',
  'first screen has no login wall',
  'PDF pages render visibly with paging controls and explicit failure fallback',
])
const pptxCheck = 'PPTX slides render with layout inside the isolated frame'
const pptxChecks = new Set([
  'main renderer enforces its CSP source boundary',
  'first screen has no login wall',
  pptxCheck,
])
const settingsChecks = new Set([
  'main renderer enforces its CSP source boundary',
  'first screen has no login wall',
  'settings page opens and searches locally',
])
const securityWorkspaceChecks = new Set([
  'main renderer enforces its CSP source boundary',
  'first screen has no login wall',
  'workspace file and search boundaries survive a real project switch',
  'workspace upload reaches a real Browser View without widening file access',
])
const relocationRecoveryChecks = new Set([
  'main renderer enforces its CSP source boundary',
  'first screen has no login wall',
  'file relocation journal recovers a stale tab after an app process restart',
])
const agentPanelChecks = new Set([
  'main renderer enforces its CSP source boundary',
  'first screen has no login wall',
  'Escape closes only the topmost Studio popup',
  'local and remote use one Agent Panel and IME-safe Composer',
])
const PDF_PREVIEW_FIXTURE_BASE64 =
  'JVBERi0xLjMKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSIC9GMiAzIDAgUgo+PgplbmRvYmoKMiAwIG9iago8PAovQmFzZUZvbnQgL0hlbHZldGljYSAvRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZyAvTmFtZSAvRjEgL1N1YnR5cGUgL1R5cGUxIC9UeXBlIC9Gb250Cj4+CmVuZG9iagozIDAgb2JqCjw8Ci9CYXNlRm9udCAvSGVsdmV0aWNhLUJvbGQgL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcgL05hbWUgL0YyIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udAo+PgplbmRvYmoKNCAwIG9iago8PAovQ29udGVudHMgOCAwIFIgL01lZGlhQm94IFsgMCAwIDU5NS4yNzU2IDg0MS44ODk4IF0gL1BhcmVudCA3IDAgUiAvUmVzb3VyY2VzIDw8Ci9Gb250IDEgMCBSIC9Qcm9jU2V0IFsgL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSSBdCj4+IC9Sb3RhdGUgMCAvVHJhbnMgPDwKCj4+IAogIC9UeXBlIC9QYWdlCj4+CmVuZG9iago1IDAgb2JqCjw8Ci9QYWdlTW9kZSAvVXNlTm9uZSAvUGFnZXMgNyAwIFIgL1R5cGUgL0NhdGFsb2cKPj4KZW5kb2JqCjYgMCBvYmoKPDwKL0F1dGhvciAoYW5vbnltb3VzKSAvQ3JlYXRpb25EYXRlIChEOjIwMjYwODMwMjAyODE2KzA4JzAwJykgL0NyZWF0b3IgKGFub255bW91cykgL0tleXdvcmRzICgpIC9Nb2REYXRlIChEOjIwMjYwODMwMjAyODE2KzA4JzAwJykgL1Byb2R1Y2VyIChSZXBvcnRMYWIgUERGIExpYnJhcnkgLSBcKG9wZW5zb3VyY2VcKSkgCiAgL1N1YmplY3QgKHVuc3BlY2lmaWVkKSAvVGl0bGUgKHVudGl0bGVkKSAvVHJhcHBlZCAvRmFsc2UKPj4KZW5kb2JqCjcgMCBvYmoKPDwKL0NvdW50IDEgL0tpZHMgWyA0IDAgUiBdIC9UeXBlIC9QYWdlcwo+PgplbmRvYmoKOCAwIG9iago8PAovRmlsdGVyIFsgL0FTQ0lJODVEZWNvZGUgL0ZsYXRlRGVjb2RlIF0gL0xlbmd0aCAxNjcKPj4Kc3RyZWFtCkdhcnAkM3Q/aj0mNFlXTTxMY3I9T0xfbjZDL0hHZiZnbzpzXEwrKSdNPjVgO0xkbDcqLF8nZmtEaE9vTikwWGNNPmFaQFozLTlyTmZWOWBjTko/az9ybjFRbUJBWT1bLCdCXEY1b1c6PT88Vl1LPXFqcyFFM2pMKlVPLitSVSYjUS0tKnIpI250T15kZyNhLVVbXi8kIVxtMCM0ckZlUzBQRHEwc34+ZW5kc3RyZWFtCmVuZG9iagp4cmVmCjAgOQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwNjEgMDAwMDAgbiAKMDAwMDAwMDEwMiAwMDAwMCBuIAowMDAwMDAwMjA5IDAwMDAwIG4gCjAwMDAwMDAzMjEgMDAwMDAgbiAKMDAwMDAwMDUyNCAwMDAwMCBuIAowMDAwMDAwNTkyIDAwMDAwIG4gCjAwMDAwMDA4NTMgMDAwMDAgbiAKMDAwMDAwMDkxMiAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9JRCAKWzxkMmM1NzE2MDk2YWE5NDJiMDllNDI4YjQ3YTA2NWE2Nj48ZDJjNTcxNjA5NmFhOTQyYjA5ZTQyOGI0N2EwNjVhNjY+XQolIFJlcG9ydExhYiBnZW5lcmF0ZWQgUERGIGRvY3VtZW50IC0tIGRpZ2VzdCAob3BlbnNvdXJjZSkKCi9JbmZvIDYgMCBSCi9Sb290IDUgMCBSCi9TaXplIDkKPj4Kc3RhcnR4cmVmCjExNjkKJSVFT0YK'
// Non-embedded STSong-Light with UniGB-UCS2-H: renders only when pdf.js can load its CMaps.
const PDF_CJK_CMAP_FIXTURE_BASE64 =
  'JVBERi0xLjcKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA0IDAgUiA+PiA+PiAvQ29udGVudHMgNiAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUwIC9CYXNlRm9udCAvU1RTb25nLUxpZ2h0LVVuaUdCLVVDUzItSCAvRW5jb2RpbmcgL1VuaUdCLVVDUzItSCAvRGVzY2VuZGFudEZvbnRzIFs1IDAgUl0gPj4KZW5kb2JqCjUgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL0NJREZvbnRUeXBlMCAvQmFzZUZvbnQgL1NUU29uZy1MaWdodCAvQ0lEU3lzdGVtSW5mbyA8PCAvUmVnaXN0cnkgKEFkb2JlKSAvT3JkZXJpbmcgKEdCMSkgL1N1cHBsZW1lbnQgNCA+PiAvRFcgMTAwMCAvRm9udERlc2NyaXB0b3IgNyAwIFIgPj4KZW5kb2JqCjYgMCBvYmoKPDwgL0xlbmd0aCA3NSA+PgpzdHJlYW0KQlQgL0YxIDQ4IFRmIDYwIDcwMCBUZCA8NEUyRDY1ODc5ODg0ODlDODZENEI4QkQ1MDAyMDAwNDMwMDREMDA2MTAwNzA+IFRqIEVUCmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PCAvVHlwZSAvRm9udERlc2NyaXB0b3IgL0ZvbnROYW1lIC9TVFNvbmctTGlnaHQgL0ZsYWdzIDYgL0ZvbnRCQm94IFstMjUgLTI1NCAxMDAwIDg4MF0gL0l0YWxpY0FuZ2xlIDAgL0FzY2VudCA4ODAgL0Rlc2NlbnQgLTEyMCAvQ2FwSGVpZ2h0IDg4MCAvU3RlbVYgOTMgPj4KZW5kb2JqCnhyZWYKMCA4CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAwMDAwMDU4IDAwMDAwIG4gCjAwMDAwMDAxMTUgMDAwMDAgbiAKMDAwMDAwMDI0MSAwMDAwMCBuIAowMDAwMDAwMzc2IDAwMDAwIG4gCjAwMDAwMDA1NTYgMDAwMDAgbiAKMDAwMDAwMDY4MSAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDggL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjg1MwolJUVPRgo='
const results = []
let startedBySmoke = false
let webFixtureServer
const execFileAsync = promisify(execFile)

function pass(name, detail = '') {
  results.push({ name, status: 'pass', detail })
  console.log(`PASS ${name}${detail ? ` - ${detail}` : ''}`)
}

function fail(name, error) {
  results.push({ name, status: 'fail', detail: error.message || String(error) })
  console.error(`FAIL ${name} - ${error.message || String(error)}`)
  if (error instanceof Error && error.stack) console.error(error.stack)
}

function skip(name, dependency) {
  results.push({ name, status: 'skip', detail: `blocked by ${dependency}` })
  console.warn(`SKIP ${name} - blocked by ${dependency}`)
}

// Playwright 1.60 waitForFunction tests the Promise itself for truthiness.
// Await the renderer/IPC result before polling again; keep JSHandle semantics
// for callers that consume the successful state snapshot.
async function waitForAsyncFunction(page, predicate, arg, options = {}) {
  const timeout = options.timeout ?? 30_000
  const deadline = Date.now() + timeout
  while (true) {
    const handle = await page.evaluateHandle(predicate, arg)
    if (await handle.evaluate((value) => Boolean(value))) return handle
    await handle.dispose()
    if (Date.now() >= deadline) {
      throw new Error(`Async UI condition did not become true within ${timeout}ms`)
    }
    await page.waitForTimeout(50)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function selectSmokeBusinessSubject(form) {
  const select = form.getByLabel('代表的业务主体')
  const option = select.locator('option').filter({ hasText: 'UI Smoke Account' }).first()
  const value = await option.getAttribute('value')
  assert(value, 'UI Smoke account is missing from the business subject selector')
  await select.selectOption(value)
}

function readPngDimensions(dataUrl) {
  assert(dataUrl?.startsWith('data:image/png;base64,'), 'browser capture is not a PNG data URL')
  const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')
  assert(bytes.length >= 24, 'browser capture PNG is truncated')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

async function runCheck(name, fn, options = {}) {
  if (activityBarOnly && !activityBarChecks.has(name)) return
  if (agentPanelOnly && !agentPanelChecks.has(name)) return
  if (webAffairsOnly && !webAffairsChecks.has(name)) return
  if (globalWebResourcesOnly && !globalWebResourcesChecks.has(name)) return
  if (gitOnly && !gitChecks.has(name)) return
  if (dismissableOnly && !dismissableChecks.has(name)) return
  if (browserToolbarOnly && !browserToolbarChecks.has(name)) return
  if (tabCreateOnly && !tabCreateChecks.has(name)) return
  if (pdfOnly && !pdfChecks.has(name)) return
  if (pptxOnly && !pptxChecks.has(name)) return
  if (settingsOnly && !settingsChecks.has(name)) return
  if (securityWorkspaceOnly && !securityWorkspaceChecks.has(name)) return
  if (relocationRecoveryOnly && !relocationRecoveryChecks.has(name)) return
  const blockedBy = (options.dependsOn ?? []).find(
    (dependency) => results.find((result) => result.name === dependency)?.status !== 'pass',
  )
  if (blockedBy) {
    skip(name, blockedBy)
    return
  }
  try {
    const detail = await fn()
    pass(name, detail)
  } catch (error) {
    fail(name, error)
  }
}

async function startWebFixture() {
  webFixtureServer = createServer((request, response) => {
    response.writeHead(200, {
      'cache-control': 'no-store',
      'content-type': 'text/html; charset=utf-8',
      ...(request.url === '/login-popup-source'
        ? {
            'set-cookie':
              'cclink_auth_marker=logged-in; Max-Age=3600; Path=/; HttpOnly; SameSite=Lax',
          }
        : {}),
    })
    response.end(`<!doctype html>
<html lang="zh-CN">
  <head><meta charset="utf-8"><title>CCLink UI Smoke Fixture</title></head>
  <body>
    <main>CCLink UI Smoke Fixture</main>
    ${
      request.url === '/login-popup-source'
        ? '<button id="open-login" onclick="window.open(\'/login-popup-target\', \'_blank\')">打开登录页</button>'
        : ''
    }
    ${
      request.url === '/file-upload'
        ? '<input id="file-upload" type="file"><output id="uploaded-name"></output><script>document.querySelector("#file-upload").addEventListener("change", event => { document.querySelector("#uploaded-name").textContent = event.target.files?.[0]?.name || "" })</script>'
        : ''
    }
  </body>
</html>`)
  })
  await new Promise((resolve, reject) => {
    webFixtureServer.once('error', reject)
    webFixtureServer.listen(0, '127.0.0.1', resolve)
  })
  const address = webFixtureServer.address()
  if (!address || typeof address === 'string') throw new Error('local web fixture has no TCP port')
  return `http://127.0.0.1:${address.port}`
}

async function stopWebFixture() {
  const server = webFixtureServer
  webFixtureServer = undefined
  if (!server) return
  server.closeAllConnections?.()
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
}

async function openStudioSettings(page) {
  const settingsPage = page.locator('#studio-settings-page')
  if (!(await settingsPage.isVisible())) {
    await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
    await settingsPage.waitFor({ state: 'visible', timeout: 10_000 })
  }
}

async function returnToWorkbench(page) {
  const settingsPage = page.locator('#studio-settings-page')
  const back = settingsPage.getByRole('button', { name: '返回工作台' })
  if (await back.isVisible().catch(() => false)) {
    await back.click()
    await settingsPage.waitFor({ state: 'hidden', timeout: 10_000 })
  }
}

async function openResourceSettings(page, title) {
  await openStudioSettings(page)
  await page.locator('.settings-nav').getByRole('button', { name: title, exact: true }).click()
  if (title === '网站与账号') {
    await page.locator('.web-resources-sidebar').waitFor({ state: 'visible' })
    await page
      .locator('.web-resources-empty', { hasText: '正在读取网站与账号' })
      .waitFor({ state: 'hidden' })
  }
}

async function showProjectNavigation(page) {
  await returnToWorkbench(page)
  const toNav = page.locator('[data-project-nav-button]:not([aria-pressed="true"])')
  if (await toNav.count()) await toNav.click()
  await page.locator('.activity-bar').waitFor({ state: 'visible' })
}

async function restoreLegacyDraft(page) {
  assert(
    (await page.getByRole('button', { name: '新建事务', exact: true }).count()) === 0,
    'web affairs can no longer be created from the list',
  )
  await page.evaluate(async () => {
    const { useTabStore, useWorkspaceStore } = await import('/src/stores/index.ts')
    const { createEmptyWebAffairDraft } =
      await import('/src/features/web-affairs/web-affair-draft.ts')
    const workspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
    const store = useTabStore.getState()
    const id = crypto.randomUUID()
    const draft = { ...createEmptyWebAffairDraft(), objective: '旧草稿保留的文字' }
    store.hydrateFromWorkspaceState(
      {
        tabs: [
          ...store.tabs,
          {
            id,
            type: 'web-affair',
            title: '未提交事务',
            icon: '📋',
            workspaceRef,
            webAffair: { affairId: null, draftKey: id, draft },
          },
        ],
        activeTabId: id,
      },
      { workspaceRef },
    )
  })
  assert(
    (await page.getByLabel('最终目标').inputValue()) === '旧草稿保留的文字',
    'restored draft lost its text',
  )
}
async function clickByTitle(page, title) {
  if (title === '角色' || title === '网站与账号') {
    await openResourceSettings(page, title)
    return
  }
  if (title === '网页事务') return openAffairHistory(page)
  const panels = { 文件: 'files', Terminal: 'terminal' }
  if (panels[title]) {
    await ensureActivityPanel(page, panels[title], title)
    return
  }
  await page.locator(`[title="${title}"]`).first().click()
}

async function ensureActivityPanel(page, panelId, title) {
  if (panelId === 'cclink') {
    await openResourceSettings(page, 'CCLink')
    return
  }
  if (panelId === 'operations' || panelId === 'agent-roles') {
    await openResourceSettings(page, title)
    return
  }
  await returnToWorkbench(page)
  if (panelId === 'production') {
    await openPanelCommand(page, '打开硬件生产')
    await page.locator('.activity-panel[data-panel="production"]').waitFor()
    return
  }
  const state = await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    const { activePanel, sidebarVisible } = useUIStore.getState()
    return { activePanel, sidebarVisible }
  })
  if (state.activePanel !== panelId || !state.sidebarVisible) {
    await showProjectNavigation(page)
    const button = await sidebarEntry(page, title === 'Terminal' ? '终端记录' : title)
    await button.click()
  }
}

async function createTabFromToolbar(page, label) {
  const names = { 'Markdown 草稿': 'Markdown', 浏览器页: '网页', Terminal: '终端' }
  await createFromTabMenu(page, names[label] ?? label)
}

async function runGit(cwd, args) {
  return execFileAsync('git', args, { cwd, encoding: 'utf8' })
}

// Keep Git, upload and relocation operations away from the checkout.
async function clearPreviousRun() {
  await stop()
  await rm(join(runDir, 'user-data'), { recursive: true, force: true })
  await rm(smokeFixtureRoot, { recursive: true, force: true })
  const fixtures = 'scripts/fixtures/pptx-preview'
  await mkdir(join(rootDir, fixtures), { recursive: true })
  await copyFile(
    join(sourceRoot, fixtures, 'three-slides.pptx'),
    join(rootDir, fixtures, 'three-slides.pptx'),
  )
  await runGit(rootDir, ['init', '-b', 'main'])
  await writeFile(join(rootDir, 'README.md'), '# Test project\n')
  await runGit(rootDir, ['add', 'README.md'])
  await runGit(rootDir, [
    '-c',
    'user.name=UI Smoke',
    '-c',
    'user.email=ui@example.test',
    'commit',
    '-m',
    'initial',
  ])
  await writeFile(join(rootDir, 'README.md'), '# Edited test project\n')
}

async function prepareSmokeWorkspaceCapabilities() {
  const userDataPath = join(runDir, 'user-data')
  await mkdir(userDataPath, { recursive: true })
  await mkdir(workspaceFixtureRoot, { recursive: true })
  const statePath = join(userDataPath, 'workspace-state.json')
  const existingState = await readFile(statePath, 'utf8')
    .then((value) => JSON.parse(value))
    .catch(() => ({ version: 2, workspaces: {}, localWorkspaces: {} }))
  existingState.version = 2
  existingState.workspaces ??= {}
  existingState.localWorkspaces ??= {}
  const timestamp = Date.now()
  existingState.localWorkspaces['ui-smoke-repository'] = {
    workspaceKey: rootDir,
    workspacePath: rootDir,
    ownerKey: null,
    updatedAt: timestamp,
    storage: 'fallback',
    projectId: null,
  }
  existingState.localWorkspaces['ui-smoke-fixtures'] = {
    workspaceKey: workspaceFixtureRoot,
    workspacePath: workspaceFixtureRoot,
    ownerKey: null,
    updatedAt: timestamp,
    storage: 'fallback',
    projectId: null,
  }
  await writeFile(statePath, JSON.stringify(existingState), 'utf8')

  const settingsPath = join(userDataPath, 'settings.json')
  const settings = await readFile(settingsPath, 'utf8')
    .then((value) => JSON.parse(value))
    .catch(() => ({}))
  settings.lastWorkspacePath = rootDir
  // Otherwise a clean profile opens on the component setup page instead of the workbench.
  settings.componentSetupPageSeenVersion = 99
  settings.recentWorkspacePaths = Array.from(
    new Set([rootDir, workspaceFixtureRoot, ...(settings.recentWorkspacePaths ?? [])]),
  )
  await writeFile(settingsPath, JSON.stringify(settings), 'utf8')
}

async function main() {
  await clearPreviousRun()
  await prepareSmokeWorkspaceCapabilities()
  startedBySmoke = true

  let browser = await launch()
  let page = browser.page
  await page.setViewportSize({ width: 1440, height: 920 })
  await page.waitForLoadState('domcontentloaded')
  await page.waitForSelector('.main-window', { timeout: uiReadyTimeoutMs })
  const webFixtureOrigin = await startWebFixture()

  await runCheck('main renderer enforces its CSP source boundary', async () => {
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().resourceType() === 'document' &&
        response.url().startsWith(`${rendererOrigin}/`),
      { timeout: uiReadyTimeoutMs },
    )
    await page.reload({ waitUntil: 'domcontentloaded' })
    await responsePromise
    await page.waitForSelector('.main-window', { timeout: uiReadyTimeoutMs })
    const probe = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const script = document.createElement('script')
          script.src = 'data:text/javascript,window.__cclinkCspProbeLoaded=true'
          script.onload = () => resolve({ loaded: true })
          script.onerror = () => resolve({ loaded: false })
          document.head.append(script)
          setTimeout(() => resolve({ loaded: Boolean(window.__cclinkCspProbeLoaded) }), 1_000)
        }),
    )
    assert(!probe.loaded, 'CSP allowed a data: script outside script-src')
    return 'blocked disallowed data script'
  })

  await runCheck('first screen has no login wall', async () => {
    await page.locator('.app-topbar').waitFor({ state: 'visible', timeout: uiReadyTimeoutMs })
    const primarySurface = page.locator('.workbench, .agent-panel-center-shell')
    await primarySurface.waitFor({ state: 'visible', timeout: uiReadyTimeoutMs })
    const text = await page.locator('body').innerText()
    assert(await page.locator('.main-window').isVisible(), 'main window is not visible')
    assert(
      !(await page.locator('.runtime-unavailable').count()),
      'runtime unavailable screen visible',
    )
    assert(await page.locator('.app-topbar').isVisible(), 'topbar is not visible')
    assert((await primarySurface.count()) === 1, 'expected exactly one primary work surface')
    assert(
      await primarySurface.isVisible(),
      'workbench or empty-session agent surface is not visible',
    )
    assert(!text.includes('登录 CCLink'), 'login copy should not block the shell')
    return 'main window ready'
  })

  await runCheck(activityBarCheck, async () => {
    const evidenceDir = join(runDir, 'activity-bar-evidence')
    const separationWorkspace = join(workspaceFixtureRoot, 'navigation-separation')
    const sourcePath = join(separationWorkspace, 'existing-video-script.md')
    const legacyVideoProject = {
      // Historical schema from 490501cf, before assets, renderSettings and narration existed.
      schemaVersion: 1,
      id: '11111111-1111-4111-8111-111111111111',
      workspaceRef: { kind: 'local', path: separationWorkspace },
      revision: 1,
      title: '初版格式宣发视频工程',
      source: {
        path: sourcePath,
        snapshot: '# 既有宣发稿\n\n这是初版格式保存的视频工程。\n',
      },
      brief: {
        platform: 'douyin',
        aspectRatio: '9:16',
        targetDurationSeconds: 30,
        brand: { primaryColor: '#5B8CFF', callToAction: '' },
      },
      scenes: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          order: 0,
          durationSeconds: 30,
          narration: '这是初版格式保存的视频工程。',
          subtitle: '这是初版格式保存的视频工程',
          visualDescription: 'CCLink Studio 视频工作台界面',
          searchTerms: ['CCLink Studio', '视频工作台'],
          generationPrompt: 'A clean desktop video creation workspace',
          materialKind: 'unassigned',
        },
      ],
      createdAt: 1_786_500_000_000,
      updatedAt: 1_786_500_000_000,
    }
    await mkdir(evidenceDir, { recursive: true })
    await mkdir(join(separationWorkspace, '.cclink-studio/media-projects', legacyVideoProject.id), {
      recursive: true,
    })
    await writeFile(sourcePath, legacyVideoProject.source.snapshot, 'utf8')
    await writeFile(
      join(
        separationWorkspace,
        '.cclink-studio/media-projects',
        legacyVideoProject.id,
        'project.json',
      ),
      JSON.stringify(legacyVideoProject, null, 2),
      'utf8',
    )
    assert(
      !('assets' in legacyVideoProject) &&
        !('renderSettings' in legacyVideoProject) &&
        !('narration' in legacyVideoProject),
      'historical video fixture accidentally uses the current project shape',
    )
    await writeFile(join(separationWorkspace, 'gerber-navigation.zip'), 'fixture', 'utf8')
    await writeFile(
      join(separationWorkspace, 'bom-navigation.csv'),
      'Designator,Value\nR1,10k\n',
      'utf8',
    )
    const workspaceOpened = await page.evaluate(async (path) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      return openWorkspaceRef({ kind: 'local', path })
    }, separationWorkspace)
    assert(workspaceOpened, 'navigation separation fixture workspace did not open')
    const firstUse = page.getByRole('dialog', { name: '设置我的空间' })
    if (await firstUse.isVisible())
      await firstUse.getByRole('button', { name: '关闭首次使用' }).click()
    await showProjectNavigation(page)
    const bar = page.locator('.activity-bar')
    assert(
      await bar.getByRole('button', { name: '项目首页', exact: true }).isVisible(),
      'project home missing',
    )
    assert(
      await bar.getByRole('button', { name: '进度', exact: true }).isVisible(),
      'project progress missing',
    )
    const labels = await bar
      .locator('.activity-grid button')
      .evaluateAll((buttons) => buttons.map((el) => el.getAttribute('aria-label')))
    assert(
      JSON.stringify(labels) ===
        JSON.stringify([
          '项目首页',
          'App 开发',
          '文件',
          '进度',
          '交办',
          '项目 Bot',
          '终端',
          '浏览器',
          '宣发',
          '写作',
          '视频创作',
        ]),
      'navigation grid order: ' + labels,
    )
    await bar.locator('.activity-all').click()
    const directory = page.locator('.cap-directory')
    for (const name of [
      '应用',
      '后台',
      '写作',
      '文章发布',
      '视频创作',
      '结构设计',
      '硬件生产',
      '新建能力',
      '终端记录',
      '网站与账号',
      '定时调度',
      '数据源',
    ])
      await directory.getByRole('button', { name, exact: true }).waitFor()
    await page.keyboard.press('Escape')
    const width = await page.evaluate(() => {
      return {
        actual: document.querySelector('.activity-bar').getBoundingClientRect().width,
        reserved: document.querySelector('#workspace-sidebar').getBoundingClientRect().width,
      }
    })
    assert(width.actual === width.reserved, `panel width mismatch: ${JSON.stringify(width)}`)
    assert(
      await bar.locator('.activity-grid button .activity-bar-label').evaluateAll(
        (labels) =>
          labels.length > 0 &&
          labels.every((label) => {
            const text = label.getBoundingClientRect()
            const button = label.parentElement.getBoundingClientRect()
            const icon = label.previousElementSibling.getBoundingClientRect()
            return (
              text.width <= button.width &&
              text.bottom <= button.bottom &&
              text.top >= icon.bottom &&
              text.right <= button.right &&
              label.scrollWidth <= label.clientWidth &&
              Number.parseFloat(getComputedStyle(label).fontSize) === 11
            )
          }),
      ),
      'labels overlap icons or are clipped',
    )
    await bar.screenshot({ path: join(evidenceDir, 'navigation-dark.png') })
    await page.evaluate(async () => {
      const { useThemeStore } = await import('/src/stores/theme-store.ts')
      useThemeStore.getState().setTheme('light')
    })
    await bar.screenshot({ path: join(evidenceDir, 'navigation-light.png') })
    await page.evaluate(async () => {
      const { useThemeStore } = await import('/src/stores/theme-store.ts')
      useThemeStore.getState().setTheme('dark')
    })
    await ensureActivityPanel(page, 'video-creation', '视频创作')
    await page.locator('.promotional-video-sidebar').waitFor({ state: 'visible', timeout: 10_000 })
    assert(
      (await page.locator('.promotional-video-sidebar').count()) === 1 &&
        (await page.locator('.hardware-production-section').count()) === 0,
      'video activity still mixes hardware content',
    )
    const videoSwitcher = page.getByRole('combobox', { name: '切换视频工程' })
    await videoSwitcher
      .getByRole('option', { name: legacyVideoProject.title })
      .waitFor({ state: 'attached', timeout: 10_000 })
    await videoSwitcher.selectOption(legacyVideoProject.id)
    await page.locator('.video-studio').waitFor({ state: 'visible', timeout: 10_000 })
    const activeVideoTab = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      return useTabStore.getState().getActiveTab()
    })
    assert(
      activeVideoTab?.type === 'media-production' &&
        activeVideoTab.mediaProject?.projectId === legacyVideoProject.id,
      'historical video project did not open from the separated activity',
    )
    await ensureActivityPanel(page, 'production', '硬件生产')
    assert(
      (await page.locator('.hardware-production-section').count()) === 1 &&
        (await page.locator('.promotional-video-sidebar').count()) === 0,
      'hardware activity still mixes video content',
    )
    await page.waitForFunction(
      async (workspacePath) => {
        const { useHardwareStore } = await import('/src/stores/hardware-store.ts')
        const state = useHardwareStore.getState()
        return (
          !state.loading &&
          state.summary?.workspacePath === workspacePath &&
          state.summary.counts['gerber-package'] === 1 &&
          state.summary.counts.bom === 1
        )
      },
      separationWorkspace,
      { timeout: 10_000 },
    )
    const hardwareSection = page.locator('.hardware-production-section')
    await hardwareSection.getByRole('button', { name: '检查', exact: true }).click()
    await page.waitForFunction(
      async () => {
        const { useHardwareStore } = await import('/src/stores/hardware-store.ts')
        const state = useHardwareStore.getState()
        return !state.inspecting && Boolean(state.report) && !state.error
      },
      undefined,
      { timeout: 10_000 },
    )
    await hardwareSection.getByRole('button', { name: '报告', exact: true }).click()
    const reportPath = await waitForAsyncFunction(
      page,
      async () => {
        const { useHardwareStore } = await import('/src/stores/hardware-store.ts')
        const state = useHardwareStore.getState()
        return !state.savingReport && state.lastReportFilePath
      },
      undefined,
      { timeout: 10_000 },
    ).then((handle) => handle.jsonValue())
    assert(reportPath, 'hardware report path missing after write')
    const reportText = await readFile(reportPath, 'utf8')
    assert(reportText.includes('硬件生产包检查报告'), 'hardware report content missing')
    await page.setViewportSize({ width: 900, height: 420 })
    await showProjectNavigation(page)
    try {
      const last = await sidebarEntry(page, '数据源')
      await last.scrollIntoViewIfNeeded()
      const rect = await last.boundingBox()
      assert(
        rect && rect.y >= 0 && rect.y + rect.height <= 420,
        'last tool unreachable at short height',
      )
      await page.keyboard.press('Escape')
      await ensureActivityPanel(page, 'production', '硬件生产')
      await waitForAsyncFunction(page, async () => {
        const { useUIStore } = await import('/src/stores/ui-store.ts')
        return (
          useUIStore.getState().activePanel === 'production' && useUIStore.getState().sidebarVisible
        )
      })
      await showProjectNavigation(page)
      assert(
        await (await sidebarEntry(page, '结构设计')).isVisible(),
        'structure design is unreachable after returning to project navigation',
      )
      await page.screenshot({ path: join(evidenceDir, 'short-window.png') })
      await page.keyboard.press('Escape')
      const video = await sidebarEntry(page, '视频创作')
      await video.focus()
      await video.press('Shift+F10')
      await page.locator('.unified-context-menu').waitFor({ state: 'visible' })
      assert(
        (await page.locator('.unified-context-menu').innerText()).includes('打开视频创作'),
        'video keyboard context menu has the wrong activity label',
      )
      await page.keyboard.press('Escape')
      const structure = await sidebarEntry(page, '结构设计')
      await structure.click({ button: 'right' })
      await page.locator('.unified-context-menu').waitFor({ state: 'visible' })
      assert(
        (await page.locator('.unified-context-menu').innerText()).includes('打开结构设计'),
        'structure design pointer context menu has the wrong activity label',
      )
      await page.keyboard.press('Escape')
      const settings = page.getByRole('button', { name: 'Studio 设置', exact: true })
      const settingsBox = await settings.boundingBox()
      assert(
        settingsBox && settingsBox.y + settingsBox.height <= 420,
        'settings clipped below short viewport',
      )
      await settings.click()
      await page.locator('.settings-page').waitFor({ state: 'visible' })
      await settings.click({ button: 'right' })
      await page.locator('.unified-context-menu').waitFor({ state: 'visible' })
      await page.keyboard.press('Escape')
      await page.waitForFunction(
        () => document.activeElement?.getAttribute('aria-label') === 'Studio 设置',
      )
      for (const trigger of ['pointer', 'keyboard']) {
        if (trigger === 'pointer') await settings.click({ button: 'right' })
        else await settings.press('Shift+F10')
        const menu = page.locator('.unified-context-menu')
        await menu.waitFor({ state: 'visible' })
        await menu.getByText('打开设置', { exact: true }).click()
        await menu.waitFor({ state: 'hidden' })
        await page.locator('.settings-page').waitFor({ state: 'visible' })
      }
      await ensureActivityPanel(page, 'browser', '浏览器')
      const tabId = await page.evaluate(async (fixtureOrigin) => {
        const [{ openDefaultBrowserTab }, { useWorkspaceStore }] = await Promise.all([
          import('/src/features/web-resources/open-default-browser-tab.ts'),
          import('/src/stores/workspace-store.ts'),
        ])
        return (
          await openDefaultBrowserTab(useWorkspaceStore.getState().activeWorkspaceRef, {
            title: 'Navigation layout fixture',
            initialUrl: `${fixtureOrigin}/navigation-layout`,
          })
        ).tabId
      }, webFixtureOrigin)
      await waitForAsyncFunction(
        page,
        async (tabId) => {
          const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
          const content = document.querySelector('.workbench-content').getBoundingClientRect()
          const tabBar = document.querySelector('.tab-bar').getBoundingClientRect()
          const expectedY = Math.max(Math.round(content.top), Math.ceil(tabBar.bottom))
          const expected = {
            x: Math.round(content.left),
            y: expectedY,
            width: Math.round(content.width),
            height: Math.max(0, Math.round(content.bottom) - expectedY),
          }
          const sameBounds = (left, right) =>
            ['x', 'y', 'width', 'height'].every((key) => Math.abs(left[key] - right[key]) <= 1)
          return (
            runtime.visibleUrl?.endsWith('/navigation-layout') &&
            runtime.layout &&
            sameBounds(runtime.layout.rendererBounds, expected) &&
            sameBounds(runtime.layout.nativeBounds, expected) &&
            Math.abs(runtime.layout.protectedTop - expectedY) <= 1 &&
            Math.abs(runtime.layout.nativeProtectedTop - expectedY) <= 1 &&
            !runtime.layout.overlapsProtectedTop &&
            (await window.cclinkStudio.browser.getActiveViewId()) === tabId
          )
        },
        tabId,
        { timeout: 10_000 },
      )
      await page.evaluate(async (tabId) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        useTabStore.getState().closeTab(tabId)
      }, tabId)
    } finally {
      await page.setViewportSize({ width: 1440, height: 920 })
    }
    return `typed project navigation and tools; historical video fixture open, hardware scan/check/report, scrolling, keyboard/right-click menus, light/dark, exact real native browser bounds; evidence: ${evidenceDir}`
  })

  await runCheck('workspace file and search boundaries survive a real project switch', async () => {
    const workspaceA = join(workspaceFixtureRoot, 'security-workspace-a')
    const workspaceB = join(workspaceFixtureRoot, 'security-workspace-b')
    const outsideFile = join(smokeFixtureRoot, 'outside-secret.txt')
    const deepDirectory = join(workspaceA, 'one', 'two', 'three', 'four', 'five')
    await mkdir(deepDirectory, { recursive: true })
    await mkdir(workspaceB, { recursive: true })
    await writeFile(join(deepDirectory, 'a-only-canary.txt'), 'workspace-a', 'utf8')
    await writeFile(join(workspaceA, 'a-second-canary.txt'), 'workspace-a-2', 'utf8')
    await writeFile(join(workspaceB, 'b-only-canary.txt'), 'workspace-b', 'utf8')
    await writeFile(outsideFile, 'outside', 'utf8')
    await symlink(outsideFile, join(workspaceA, 'outside-link.txt'))
    try {
      const result = await page.evaluate(
        async ({ workspaceA, workspaceB, outsideFile }) => {
          const [{ useFsStore }, { useWorkspaceStore }] = await Promise.all([
            import('/src/stores/fs-store.ts'),
            import('/src/stores/workspace-store.ts'),
          ])
          const openedA = await useFsStore.getState().openRecentWorkspace(workspaceA)
          if (!openedA) return { openedA, error: useFsStore.getState().error }
          const generationA = useWorkspaceStore.getState().generation
          const deep = await window.cclinkStudio.fs.searchWorkspace({
            workspaceKey: workspaceA,
            generation: generationA,
            requestId: crypto.randomUUID(),
            query: 'a-only-canary',
          })
          const limited = await window.cclinkStudio.fs.searchWorkspace({
            workspaceKey: workspaceA,
            generation: generationA,
            requestId: crypto.randomUUID(),
            query: 'canary',
            maxResults: 1,
          })
          const deny = async (operation) => {
            try {
              await operation()
              return false
            } catch {
              return true
            }
          }
          const sibling = await window.cclinkStudio.fs.readFile(`${workspaceB}/b-only-canary.txt`)
          // ADR 0082 permits machine browsing in the trusted workbench, not arbitrary writes.
          const outside = await window.cclinkStudio.fs.readFile(outsideFile)
          const siblingWriteDenied = await deny(() =>
            window.cclinkStudio.fs.writeFile(`${workspaceB}/b-only-canary.txt`, 'wrong workspace'),
          )
          const symlinkDenied = await deny(() =>
            window.cclinkStudio.fs.readFile(`${workspaceA}/outside-link.txt`),
          )
          const newOutsideDenied = await deny(() =>
            window.cclinkStudio.fs.writeFile(`${outsideFile}.new`, 'escape'),
          )
          const staleRequest = window.cclinkStudio.fs
            .searchWorkspace({
              workspaceKey: workspaceA,
              generation: generationA,
              requestId: crypto.randomUUID(),
              query: 'canary',
            })
            .then((value) => ({ ok: true, value }))
            .catch((error) => ({ ok: false, error: String(error) }))
          const openedB = await useFsStore.getState().openRecentWorkspace(workspaceB)
          const stale = await staleRequest
          const generationB = useWorkspaceStore.getState().generation
          const current = await window.cclinkStudio.fs.searchWorkspace({
            workspaceKey: workspaceB,
            generation: generationB,
            requestId: crypto.randomUUID(),
            query: 'canary',
          })
          const previous = await window.cclinkStudio.fs.readFile(
            `${workspaceA}/a-second-canary.txt`,
          )
          const previousWriteDenied = await deny(() =>
            window.cclinkStudio.fs.writeFile(
              `${workspaceA}/a-second-canary.txt`,
              'wrong workspace',
            ),
          )
          return {
            openedA,
            openedB,
            deepNames: deep.results.map((entry) => entry.name),
            limitedCount: limited.results.length,
            truncated: limited.truncated,
            siblingContent: sibling.content,
            siblingWriteDenied,
            outsideContent: outside.content,
            symlinkDenied,
            newOutsideDenied,
            previousContent: previous.content,
            previousWriteDenied,
            staleWorkspaceKey: stale.ok ? stale.value.workspaceKey : null,
            currentWorkspaceKey: current.workspaceKey,
            currentNames: current.results.map((entry) => entry.name),
          }
        },
        { workspaceA, workspaceB, outsideFile },
      )
      assert(result.openedA && result.openedB, `workspace switch failed: ${JSON.stringify(result)}`)
      assert(result.deepNames.includes('a-only-canary.txt'), 'deep workspace file was not found')
      assert(result.limitedCount === 1 && result.truncated, 'search truncation was not explicit')
      assert(
        result.siblingContent === 'workspace-b' &&
          result.siblingWriteDenied &&
          result.outsideContent === 'outside' &&
          result.symlinkDenied &&
          result.newOutsideDenied &&
          result.previousContent === 'workspace-a-2' &&
          result.previousWriteDenied,
        `workspace boundary escaped: ${JSON.stringify(result)}`,
      )
      assert(
        result.staleWorkspaceKey === null || result.staleWorkspaceKey === workspaceA,
        'late search response was rebound to another workspace',
      )
      assert(
        result.currentWorkspaceKey === workspaceB &&
          result.currentNames.includes('b-only-canary.txt') &&
          !result.currentNames.includes('a-only-canary.txt'),
        'workspace B search mixed workspace A results',
      )
      return 'deep search, machine reads, active-only writes, link denial and generation-bound switch verified'
    } finally {
      const restored = await page.evaluate(async (path) => {
        const { useFsStore } = await import('/src/stores/fs-store.ts')
        return useFsStore.getState().openRecentWorkspace(path)
      }, rootDir)
      await Promise.all([
        rm(workspaceA, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
        rm(workspaceB, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
        rm(outsideFile, { force: true }),
      ])
      assert(restored, 'workspace boundary fixture could not restore the repository workspace')
    }
  })

  await runCheck(
    'workspace upload reaches a real Browser View without widening file access',
    async () => {
      const uploadFixture = join(rootDir, '.cclink-studio-browser-upload-canary.txt')
      const protectedFixture = join(runDir, 'user-data', 'browser-upload-protected-canary.txt')
      const uploadUrl = `${webFixtureOrigin}/file-upload`
      await writeFile(uploadFixture, 'workspace upload canary', 'utf8')
      await writeFile(protectedFixture, 'protected upload canary', 'utf8')
      let tabId = null
      try {
        tabId = await page.evaluate(async (initialUrl) => {
          const [{ openDefaultBrowserTab }, { useWorkspaceStore }] = await Promise.all([
            import('/src/features/web-resources/open-default-browser-tab.ts'),
            import('/src/stores/workspace-store.ts'),
          ])
          return (
            await openDefaultBrowserTab(useWorkspaceStore.getState().activeWorkspaceRef, {
              title: 'Browser 上传边界验收',
              initialUrl,
            })
          ).tabId
        }, uploadUrl)
        await waitForAsyncFunction(
          page,
          async ({ tabId: id, expectedUrl }) =>
            (await window.cclinkStudio.browser.getRuntimeDiagnostics(id)).visibleUrl ===
            expectedUrl,
          { tabId, expectedUrl: uploadUrl },
          { timeout: uiReadyTimeoutMs },
        )
        const browserViewPage = await browser.view(tabId, uploadUrl)
        await browserViewPage.locator('#file-upload').setInputFiles(uploadFixture)
        await browserViewPage.waitForFunction(
          (expected) => document.querySelector('#uploaded-name')?.textContent === expected,
          basename(uploadFixture),
        )
        assert(
          await browserViewPage.evaluate(() => typeof window.cclinkStudio?.fs === 'undefined'),
          'upload page gained access to the workbench file API',
        )
        const protectedDenied = await page.evaluate(async (path) => {
          try {
            await window.cclinkStudio.fs.readFile(path)
            return false
          } catch (error) {
            return String(error).includes('PROTECTED_PATH')
          }
        }, protectedFixture)
        assert(protectedDenied, 'workbench must reject reads of Studio data after upload')
        return 'workspace upload verified in a real WebContentsView without file API or Studio data access'
      } finally {
        if (tabId) {
          await page.evaluate(async (id) => {
            const { useTabStore } = await import('/src/stores/tab-store.ts')
            useTabStore.getState().closeTab(id)
          }, tabId)
        }
        await Promise.all([
          rm(uploadFixture, { force: true }),
          rm(protectedFixture, { force: true }),
        ])
      }
    },
  )

  await runCheck(
    'file relocation journal recovers a stale tab after an app process restart',
    async () => {
      const fixtureDir = await mkdtemp(join(rootDir, '.cclink-studio-relocation-recovery-'))
      const sourcePath = join(fixtureDir, 'before-restart.md')
      const targetPath = join(fixtureDir, 'after-restart.md')
      const operationId = `file-relocation-${Date.now()}-9001`
      await writeFile(sourcePath, '# relocation restart canary\n', 'utf8')
      try {
        const prepared = await page.evaluate(
          async ({ operationId, sourcePath, targetPath, workspacePath }) => {
            const [{ useTabStore }, { useWorkspaceStore }, { persistRuntimeSections }] =
              await Promise.all([
                import('/src/stores/tab-store.ts'),
                import('/src/stores/workspace-store.ts'),
                import('/src/utils/workspace-runtime.ts'),
              ])
            useTabStore.getState().openTab({
              type: 'editor',
              title: 'before-restart.md',
              icon: '📄',
              filePath: sourcePath,
              initialContent: '# relocation restart canary\n',
              workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
              forceNew: true,
            })
            const persistence = await persistRuntimeSections(workspacePath)
            if (!persistence.success) return { persistence, tabId: null }
            const tabId = useTabStore.getState().activeTabId
            await window.cclinkStudio.fs.beginFileRelocation({
              operationId,
              workspacePath,
              moves: [{ sourcePath, targetPath }],
            })
            await window.cclinkStudio.fs.rename(sourcePath, targetPath)
            // Deliberately stop here: the app process exits before markFileRelocationCommitted.
            return { persistence, tabId }
          },
          { operationId, sourcePath, targetPath, workspacePath: rootDir },
        )
        assert(prepared.persistence.success && prepared.tabId, 'stale source tab was not persisted')

        await browser.interrupt()
        browser = await launch()
        page = browser.page
        await page.setViewportSize({ width: 1440, height: 920 })
        await page.waitForLoadState('domcontentloaded')
        await page.waitForSelector('.main-window', { timeout: uiReadyTimeoutMs })

        await waitForAsyncFunction(
          page,
          async ({ operationId, sourcePath, targetPath, tabId, workspacePath }) => {
            const { useTabStore } = await import('/src/stores/tab-store.ts')
            const tab = useTabStore.getState().tabs.find((candidate) => candidate.id === tabId)
            const pending = await window.cclinkStudio.fs.listPendingFileRelocations(workspacePath)
            let targetReadable = false
            let sourceMissing = false
            try {
              targetReadable = (await window.cclinkStudio.fs.readFile(targetPath)).content.includes(
                'relocation restart canary',
              )
            } catch {
              targetReadable = false
            }
            try {
              await window.cclinkStudio.fs.readFile(sourcePath)
            } catch {
              sourceMissing = true
            }
            return (
              tab?.filePath === targetPath &&
              tab.title === 'after-restart.md' &&
              targetReadable &&
              sourceMissing &&
              !pending.some((entry) => entry.operationId === operationId)
            )
          },
          { operationId, sourcePath, targetPath, tabId: prepared.tabId, workspacePath: rootDir },
          { timeout: uiReadyTimeoutMs },
        )
        return 'prepared journal + disk move recovered and acknowledged after real app restart'
      } finally {
        await rm(fixtureDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      }
    },
  )

  await runCheck(pptxCheck, async () => {
    const pptxPath = join(rootDir, 'scripts/fixtures/pptx-preview/three-slides.pptx')
    await page.evaluate(async (filePath) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      useTabStore.getState().openTab({
        type: 'file-preview',
        title: 'three-slides.pptx',
        icon: '📊',
        filePath,
      })
    }, pptxPath)
    const iframe = page.locator('iframe[title="PowerPoint 幻灯片"]')
    await iframe.waitFor({ state: 'visible', timeout: 20_000 })
    assert(
      (await iframe.getAttribute('sandbox')) === 'allow-scripts',
      'PPTX frame is not sandboxed to scripts only',
    )
    const frame = await (await iframe.elementHandle())?.contentFrame()
    assert(frame, 'PPTX frame has no content frame')
    await frame.waitForFunction(
      () => document.body.innerText.includes('下半页留作演讲补充'),
      undefined,
      { timeout: 20_000 },
    )
    const facts = await frame.evaluate(() => {
      const text = document.body.innerText
      const image = [...document.images].find((img) => img.naturalWidth > 0)
      const imageBox = image?.getBoundingClientRect()
      const caption = [...document.querySelectorAll('span,p,div')].find(
        (el) => el.childElementCount === 0 && el.textContent?.trim() === '下半页留作演讲补充',
      )
      return {
        hasSecondTitle: text.includes('第二页标题'),
        imageTop: imageBox?.top ?? null,
        imageWidth: imageBox?.width ?? 0,
        captionTop: caption?.getBoundingClientRect().top ?? null,
        scrollHeight: document.documentElement.scrollHeight,
        viewport: innerHeight,
      }
    })
    assert(facts.imageWidth > 200, 'PPTX picture is not rendered at slide scale')
    assert(
      facts.captionTop !== null && facts.imageTop !== null && facts.captionTop > facts.imageTop,
      'PPTX caption is not laid out below the picture',
    )
    assert(facts.hasSecondTitle, 'PPTX second slide is missing')
    assert(facts.scrollHeight > facts.viewport, 'Expected slides to extend below the viewport')
    await iframe.hover()
    await page.mouse.wheel(0, facts.scrollHeight)
    await frame.waitForFunction(
      () => scrollY > 0 && document.body.innerText.includes('表格与图表'),
      undefined,
      { timeout: 10_000 },
    )
    await page.screenshot({ path: join(runDir, 'pptx-preview.png') })
    assert(
      !(await page.getByText('版式预览失败').count()),
      'PPTX preview reported a failure fallback',
    )
    return `3 slides rendered; picture ${Math.round(facts.imageWidth)}px wide above caption; screenshot ${join(runDir, 'pptx-preview.png')}`
  })

  await runCheck(
    'PDF pages render visibly with paging controls and explicit failure fallback',
    async () => {
      const fixtureDir = await mkdtemp(join(rootDir, '.cclink-studio-ui-pdf-'))
      const pdfPath = join(fixtureDir, 'visible-preview.pdf')
      const invalidPdfPath = join(fixtureDir, 'invalid-preview.pdf')
      const cjkPdfPath = join(fixtureDir, 'cjk-cmap.pdf')
      try {
        await writeFile(pdfPath, Buffer.from(PDF_PREVIEW_FIXTURE_BASE64, 'base64'))
        await writeFile(invalidPdfPath, '%PDF-invalid', 'utf8')
        await writeFile(cjkPdfPath, Buffer.from(PDF_CJK_CMAP_FIXTURE_BASE64, 'base64'))
        await page.evaluate(async (filePath) => {
          const { useTabStore } = await import('/src/stores/tab-store.ts')
          useTabStore.getState().openTab({
            type: 'file-preview',
            title: 'visible-preview.pdf',
            icon: '📕',
            filePath,
          })
        }, pdfPath)

        const preview = page.locator('[data-pdf-preview-status="ready"]')
        await preview.waitFor({ state: 'visible', timeout: 20_000 })
        const canvas = preview.locator('canvas')
        const pixels = await canvas.evaluate((element) => {
          const context = element.getContext('2d')
          if (!context) return null
          const { width, height } = element
          const data = context.getImageData(0, 0, width, height).data
          let light = 0
          let dark = 0
          for (let offset = 0; offset < data.length; offset += 16) {
            const red = data[offset]
            const green = data[offset + 1]
            const blue = data[offset + 2]
            if (red > 240 && green > 240 && blue > 240) light += 1
            if (red < 150 && green < 150 && blue < 150) dark += 1
          }
          return { width, height, light, dark }
        })
        assert(pixels?.width > 500 && pixels?.height > 700, 'PDF canvas has no page-sized output')
        assert(pixels.light > 10_000, 'PDF canvas is missing the light page background')
        assert(pixels.dark > 100, 'PDF canvas is missing rendered document content')
        assert(
          (await preview.locator('.file-preview-pdf-controls').innerText()).includes('1 / 1'),
          'PDF page controls do not report the current page',
        )

        const initialWidth = await canvas.evaluate((element) => element.style.width)
        await preview.getByRole('button', { name: '放大 PDF' }).click()
        await page.waitForFunction(
          (width) =>
            document.querySelector('.file-preview-pdf-stage canvas')?.style.width !== width,
          initialWidth,
          { timeout: 10_000 },
        )

        await page.evaluate(async (filePath) => {
          const { useTabStore } = await import('/src/stores/tab-store.ts')
          useTabStore.getState().openTab({
            type: 'file-preview',
            title: 'invalid-preview.pdf',
            icon: '📕',
            filePath,
          })
        }, invalidPdfPath)
        const failedPreview = page.locator('[data-pdf-preview-status="error"]')
        await failedPreview.waitFor({ state: 'visible', timeout: 10_000 })
        assert(
          (await failedPreview.innerText()).includes('用系统应用打开'),
          'invalid PDF has no explicit system-open fallback',
        )

        const pdfWarnings = []
        const collectPdfWarning = (message) => {
          if (/cMapUrl|standardFontDataUrl|wasmUrl|font loading/i.test(message.text()))
            pdfWarnings.push(message.text())
        }
        page.on('console', collectPdfWarning)
        try {
          await page.evaluate(async (filePath) => {
            const { useTabStore } = await import('/src/stores/tab-store.ts')
            useTabStore.getState().openTab({
              type: 'file-preview',
              title: 'cjk-cmap.pdf',
              icon: '📕',
              filePath,
            })
          }, cjkPdfPath)
          const cjkPreview = page.locator(
            '[aria-label="PDF 预览：cjk-cmap.pdf"][data-pdf-preview-status="ready"]',
          )
          await cjkPreview.waitFor({ state: 'visible', timeout: 20_000 })
          const cjkDark = await cjkPreview.locator('canvas').evaluate((element) => {
            const data = element
              .getContext('2d')
              ?.getImageData(0, 0, element.width, element.height).data
            let dark = 0
            for (let offset = 0; data && offset < data.length; offset += 16) {
              if (data[offset] < 150 && data[offset + 1] < 150 && data[offset + 2] < 150) dark += 1
            }
            return dark
          })
          assert(cjkDark > 100, `CJK PDF text did not render (dark samples: ${cjkDark})`)
          assert(
            pdfWarnings.length === 0,
            `pdf.js reported missing runtime data: ${pdfWarnings.join(' | ')}`,
          )
        } finally {
          page.off('console', collectPdfWarning)
        }
        return 'real canvas pixels, page controls, zoom, invalid-file fallback, and CJK CMap text'
      } finally {
        await rm(fixtureDir, { recursive: true, force: true })
      }
    },
  )

  await runCheck('Escape closes only the topmost Studio popup', async () => {
    await page.evaluate(async () => {
      const { useWorkspaceOpenStore } =
        await import('/src/features/workspace-open/workspace-open-store.ts')
      useWorkspaceOpenStore.getState().show()
    })
    const workspaceOpener = page.locator('.workspace-open-surface')
    await workspaceOpener.waitFor({ state: 'visible', timeout: 10_000 })

    await page.evaluate(async () => {
      const { useCommandStore } = await import('/src/stores/command-store.ts')
      useCommandStore.getState().togglePalette()
    })
    const commandPalette = page.locator('.command-palette')
    await commandPalette.waitFor({ state: 'visible', timeout: 10_000 })

    await page.keyboard.press('Escape')
    await commandPalette.waitFor({ state: 'hidden', timeout: 10_000 })
    assert(await workspaceOpener.isVisible(), 'Escape also closed the lower workspace popup')

    await page.keyboard.press('Escape')
    await workspaceOpener.waitFor({ state: 'hidden', timeout: 10_000 })

    await page.evaluate(async () => {
      const { useUpdateStore } = await import('/src/stores/update-store.ts')
      useUpdateStore.getState().openPanel()
    })
    const updatePanel = page.locator('.update-panel')
    await updatePanel.waitFor({ state: 'visible', timeout: 10_000 })
    await page.keyboard.press('Escape')
    await updatePanel.waitFor({ state: 'hidden', timeout: 10_000 })

    return 'nested workspace/command layers and the update dialog close one layer per Escape'
  })

  await runCheck('local and remote use one Agent Panel and IME-safe Composer', async () => {
    // 顶栏「当前对话」：未显示对话时展开当前会话。
    const chatToggle = page.locator('.app-topbar-conversation-current')
    if ((await chatToggle.getAttribute('aria-pressed')) !== 'true') await chatToggle.click()

    const originalWorkspace = await page.evaluate(async () => {
      const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
      const state = useWorkspaceStore.getState()
      useWorkspaceStore.setState({
        activeWorkspaceRef: { kind: 'global' },
        generation: state.generation + 1,
      })
      return { ref: state.activeWorkspaceRef, generation: state.generation }
    })

    try {
      const panelProjection = async (runtime) =>
        page.locator(`[data-agent-panel-runtime="${runtime}"]`).evaluate((panel) => {
          const box = (selector) => {
            const rect = panel.querySelector(selector)?.getBoundingClientRect()
            const root = panel.getBoundingClientRect()
            return rect
              ? {
                  x: Math.round(rect.x - root.x),
                  y: Math.round(rect.y - root.y),
                  width: Math.round(rect.width),
                  height: Math.round(rect.height),
                }
              : null
          }
          return {
            rootWidth: Math.round(panel.getBoundingClientRect().width),
            landmarks: [...panel.querySelectorAll('[data-agent-landmark]')].map((element) =>
              element.getAttribute('data-agent-landmark'),
            ),
            actions: [...panel.querySelectorAll('[data-agent-action]')].map((element) =>
              element.getAttribute('data-agent-action'),
            ),
            boxes: {
              header: box('[data-agent-landmark="header"]'),
              context: box('[data-agent-landmark="context"]'),
              timeline: box('[data-agent-landmark="timeline"]'),
              composer: box('.agent-input-card'),
              actionBar: box('[data-agent-landmark="action-bar"]'),
              primaryAction: box('[data-agent-action="send"], [data-agent-action="stop"]'),
              addContextAction: box('[data-agent-action="addContext"]'),
              roleAction: box('[data-agent-action="role"]'),
              permissionAction: box('[data-agent-action="permissionMode"]'),
              contextUsageAction: box('[data-agent-action="contextUsage"]'),
              modelPickerAction: box('[data-agent-action="modelPicker"]'),
              runtimeAction: box('[data-agent-action="runtime"]'),
            },
          }
        })
      const assertEquivalentPanel = (local, remote, variant) => {
        assert(
          JSON.stringify(local.landmarks) === JSON.stringify(remote.landmarks),
          `${variant} local/remote landmark order differs`,
        )
        const localOnlyActions = new Set(['modelPicker', 'contextUsage'])
        assert(
          local.actions.includes('modelPicker'),
          `${variant} local panel is missing modelPicker action`,
        )
        assert(
          local.actions.includes('contextUsage'),
          `${variant} local panel is missing contextUsage action`,
        )
        assert(
          !remote.actions.includes('modelPicker'),
          `${variant} remote panel should not expose local modelPicker action`,
        )
        assert(
          !remote.actions.includes('contextUsage'),
          `${variant} remote panel should hide unreported contextUsage placeholder`,
        )
        const sharedLocalActions = local.actions.filter((action) => !localOnlyActions.has(action))
        assert(
          JSON.stringify(sharedLocalActions) === JSON.stringify(remote.actions),
          `${variant} local/remote capabilities differ: local=${JSON.stringify(sharedLocalActions)} remote=${JSON.stringify(remote.actions)}`,
        )
        const sharedBoxKeys = [
          'header',
          'composer',
          'actionBar',
          'primaryAction',
          'addContextAction',
          'roleAction',
          'permissionAction',
          'runtimeAction',
        ]
        for (const [runtime, panel] of Object.entries({ local, remote })) {
          const keys =
            runtime === 'local'
              ? [...sharedBoxKeys, 'contextUsageAction', 'modelPickerAction']
              : sharedBoxKeys
          for (const key of keys) {
            const box = panel.boxes[key]
            assert(box && box.width > 0 && box.height > 0, `${variant} ${runtime} ${key} is hidden`)
            assert(
              box.x >= -1 && box.x + box.width <= panel.rootWidth + 1,
              `${variant} ${runtime} ${key} overflows the panel`,
            )
          }
          const composer = panel.boxes.composer
          const action = panel.boxes.primaryAction
          assert(
            action.y >= composer.y && action.y + action.height <= composer.y + composer.height + 1,
            `${variant} ${runtime} send control escapes the composer`,
          )
        }
        assert(
          remote.boxes.addContextAction.width === local.boxes.addContextAction.width &&
            remote.boxes.addContextAction.height === local.boxes.addContextAction.height,
          `${variant} add-context action dimensions differ`,
        )
      }

      const showSideChat = () =>
        page.evaluate(async () => {
          const { useUIStore } = await import('/src/stores/ui-store.ts')
          const ui = useUIStore.getState()
          ui.showAgentChat()
          ui.setAgentPanelWidth(350)
        })
      await showSideChat()
      const localPanel = page.locator('[data-agent-panel-runtime="local"]')
      await localPanel.waitFor({ state: 'visible', timeout: 10_000 })
      assert((await page.locator('.agent-panel').count()) === 1, 'expected one Agent Panel root')
      const localComposer = localPanel.locator('textarea.agent-input')
      await localComposer.waitFor({ state: 'visible', timeout: 10_000 })
      assert((await localComposer.count()) === 1, 'local runtime rendered more than one Composer')
      await localComposer.fill('输入法候选')
      await localComposer.dispatchEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 229,
        isComposing: true,
        bubbles: true,
      })
      await page.waitForTimeout(100)
      assert(
        (await localComposer.inputValue()) === '输入法候选',
        'IME candidate confirmation submitted or cleared the local draft',
      )
      await localComposer.fill('/')
      const skillCandidates = page.locator('.agent-skill-menu [role="option"]')
      await skillCandidates.first().waitFor({ state: 'visible', timeout: 10_000 })
      await localComposer.press('Shift+Enter')
      assert(
        (await localComposer.inputValue()) === '/\n',
        'Shift+Enter selected a candidate instead of inserting a newline',
      )
      await localComposer.fill('')
      const localSideProjection = await panelProjection('local')

      const publishingBindingSnapshot = await page.evaluate(async () => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        const { useBrowserTaskStore } = await import('/src/stores/browser-task-store.ts')
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const agent = useAgentStore.getState()
        const tabs = useTabStore.getState()
        const browserTasks = useBrowserTaskStore.getState()
        const conversationId = 'article-publishing-ui-smoke'
        const tabId = 'article-publishing-browser-ui-smoke'
        agent.createConversation({
          id: conversationId,
          runtime: {
            location: 'local',
            transport: 'local',
            backend: 'cclink-studio-agent',
            workspaceRef: { kind: 'global' },
          },
        })
        agent.renameConversation(conversationId, '发布文章 · UI Smoke · CSDN')
        agent.addSystemMessage('发布执行正在上传正文图片', conversationId)
        useBrowserTaskStore.setState({
          tasks: {
            ...browserTasks.tasks,
            'article-publishing-task-ui-smoke': {
              id: 'article-publishing-task-ui-smoke',
              tabId,
              goal: '发布图文 UI Smoke',
              correlation: {
                workspaceKey: null,
                conversationId,
                agentRunId: 'article-publishing-run-ui-smoke',
                agentSessionRef: null,
                profileId: null,
                affairId: 'article-publishing-affair-ui-smoke',
                affairAttemptId: 'article-publishing-attempt-ui-smoke',
              },
              status: 'running',
              startedAt: Date.now(),
              downloadIds: [],
            },
          },
        })
        useTabStore.setState({
          tabs: [
            ...tabs.tabs,
            {
              id: tabId,
              type: 'browser',
              title: 'CSDN 发布页',
              icon: '🌐',
              initialUrl: 'about:blank',
              workspaceRef: { kind: 'global' },
            },
          ],
          activeTabId: tabId,
        })
        return {
          activeConversationId: agent.activeConversationId,
          tabs: tabs.tabs,
          activeTabId: tabs.activeTabId,
          tasks: browserTasks.tasks,
          actionLogs: browserTasks.actionLogs,
        }
      })
      try {
        await localPanel.getByText('发布执行正在上传正文图片').waitFor({
          state: 'visible',
          timeout: 10_000,
        })
        await localPanel.getByText('发布图文 UI Smoke').waitFor({
          state: 'visible',
          timeout: 10_000,
        })
      } finally {
        await page.evaluate(async (snapshot) => {
          const { useAgentStore } = await import('/src/stores/agent-store.ts')
          const { useBrowserTaskStore } = await import('/src/stores/browser-task-store.ts')
          const { useTabStore } = await import('/src/stores/tab-store.ts')
          useBrowserTaskStore.setState({ tasks: snapshot.tasks, actionLogs: snapshot.actionLogs })
          useTabStore.setState({ tabs: snapshot.tabs, activeTabId: snapshot.activeTabId })
          useAgentStore.getState().switchConversation(snapshot.activeConversationId)
        }, publishingBindingSnapshot)
      }

      await page.evaluate(async () => {
        const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
        const state = useWorkspaceStore.getState()
        useWorkspaceStore.setState({
          activeWorkspaceRef: {
            kind: 'remote',
            transport: 'cclink',
            endpointId: 'ui-smoke-endpoint',
            endpointName: 'UI Smoke',
            workspaceId: 'ui-smoke-workspace',
            path: '/ui-smoke-workspace',
          },
          generation: state.generation + 1,
        })
      })
      const remotePanel = page.locator('[data-agent-panel-runtime="remote"]')
      await showSideChat()
      await remotePanel.waitFor({ state: 'visible', timeout: 10_000 })
      assert(
        (await page.locator('.agent-panel').count()) === 1,
        'remote runtime duplicated Panel roots',
      )
      assert(
        (await remotePanel.locator('textarea.agent-input').count()) === 1,
        'remote runtime did not reuse AgentComposer',
      )
      assert(
        (await page.locator('.remote-agent-panel, .remote-agent-composer').count()) === 0,
        'legacy remote Panel or Composer is still rendered',
      )
      await page.waitForFunction(
        (expectedWidth) =>
          Math.abs(
            document.querySelector('[data-agent-panel-runtime="remote"]')?.getBoundingClientRect()
              .width - expectedWidth,
          ) < 1,
        localSideProjection.rootWidth,
        { timeout: 10_000 },
      )
      const remoteSideProjection = await panelProjection('remote')
      await writeFile(
        join(runDir, 'agent-panel-side-projections.json'),
        JSON.stringify({ local: localSideProjection, remote: remoteSideProjection }, null, 2),
      )
      assertEquivalentPanel(localSideProjection, remoteSideProjection, 'side')
      assert(
        Math.abs(
          localSideProjection.boxes.roleAction.width - remoteSideProjection.boxes.roleAction.width,
        ) <= 1,
        'side local/remote role buttons must use the same compact width',
      )

      await page.evaluate(async () => {
        const { useCclinkStore } = await import('/src/stores/cclink-store.ts')
        const { remoteAgentComposerKey } =
          await import('/src/features/cclink-remote/remote-message-queue-state.ts')
        const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
        const sessionId = 'ui-smoke-approval-session'
        const now = Date.now() / 1000
        useCclinkStore.setState({
          sessions: [
            {
              id: sessionId,
              name: '审批滚动验收',
              workspaceId: 'ui-smoke-workspace',
              workspacePath: '/ui-smoke-workspace',
              serverId: 'ui-smoke-endpoint',
              status: 'active',
              createdAt: now,
              updatedAt: now,
              messageCount: 10,
              contextUsage: 0,
            },
          ],
          messages: {
            [remoteAgentComposerKey(useWorkspaceStore.getState().activeWorkspaceRef, sessionId)]: [
              { type: 'user', id: 'ui-smoke-user', content: '执行批量搜索', timestamp: now },
              ...Array.from({ length: 9 }, (_, index) => ({
                type: 'agentTool',
                id: `ui-smoke-tool-message-${index}`,
                timestamp: now + index + 1,
                tool: {
                  id: `ui-smoke-tool-${index}`,
                  name: 'WebSearch',
                  state: 'pending',
                  input: { query: `scroll regression ${index}` },
                  requiresApproval: true,
                  requestId: 'ui-smoke-shared-run',
                },
              })),
            ],
          },
          selectedSessionId: sessionId,
          loading: false,
          error: null,
        })
      })
      const remoteTimeline = remotePanel.locator('.agent-messages')
      const approvalCards = remoteTimeline.locator('.tool-confirmation-card')
      await approvalCards.first().waitFor({ state: 'visible', timeout: 10_000 })
      assert((await approvalCards.count()) === 9, 'remote approval cards were not all rendered')
      const approvalLayout = await remoteTimeline.evaluate((timeline) => {
        const cards = [...timeline.querySelectorAll('.tool-confirmation-card')]
        return {
          clientHeight: timeline.clientHeight,
          scrollHeight: timeline.scrollHeight,
          nested: cards.every((card) => card.closest('.agent-messages') === timeline),
        }
      })
      assert(approvalLayout.nested, 'remote approval cards escaped the conversation scroll owner')
      assert(
        approvalLayout.scrollHeight > approvalLayout.clientHeight,
        'remote approval cards did not create a scrollable conversation',
      )
      await remoteTimeline.evaluate((timeline) => {
        timeline.scrollTop = 0
        timeline.dataset.uiSmokeWheelEvents = '0'
        timeline.dataset.uiSmokeWheelDefaultPrevented = 'false'
        timeline.dataset.uiSmokeWheelDeltaY = '0'
        timeline.addEventListener(
          'wheel',
          (event) => {
            timeline.dataset.uiSmokeWheelEvents = String(
              Number(timeline.dataset.uiSmokeWheelEvents ?? '0') + 1,
            )
            timeline.dataset.uiSmokeWheelDeltaY = String(event.deltaY)
            queueMicrotask(() => {
              timeline.dataset.uiSmokeWheelDefaultPrevented = String(event.defaultPrevented)
            })
          },
          { once: true },
        )
      })
      // The relocation check restarts Electron. On CI the reconnected renderer target can be
      // visible without owning native input focus, so activate it before exercising real wheel input.
      await page.bringToFront()
      const hasNativeInputFocus = await page.evaluate(() => document.hasFocus())
      await remoteTimeline.hover({ position: { x: 4, y: 4 } })
      await page.mouse.wheel(0, 640)
      await page.waitForTimeout(500)
      const wheelResult = await remoteTimeline.evaluate((timeline) => ({
        deliveredEvents: Number(timeline.dataset.uiSmokeWheelEvents ?? '0'),
        defaultPrevented: timeline.dataset.uiSmokeWheelDefaultPrevented === 'true',
        deltaY: Number(timeline.dataset.uiSmokeWheelDeltaY ?? '0'),
        scrollTop: timeline.scrollTop,
      }))
      assert(
        wheelResult.deliveredEvents === 0 ||
          (wheelResult.deltaY > 0 && !wheelResult.defaultPrevented),
        `remote approval conversation rejected wheel input: ${JSON.stringify({
          hasNativeInputFocus,
          ...wheelResult,
        })}`,
      )
      // CDP on GitHub's macOS runner can deliver a non-cancelled wheel event without asking
      // Chromium to perform its default scroll. The application owns the event boundary and
      // scrollability, so verify those separately instead of treating driver default-action
      // delivery as product behavior.
      if (wheelResult.scrollTop === 0) {
        await remoteTimeline.evaluate((timeline) => timeline.scrollBy({ top: 640 }))
      }
      assert(
        (await remoteTimeline.evaluate((timeline) => timeline.scrollTop)) > 0,
        'remote approval conversation is not scrollable after wheel-boundary verification',
      )
      assert(
        await remotePanel.locator('textarea.agent-input').isVisible(),
        'remote approval overflow pushed the Composer out of view',
      )

      await page.evaluate(async () => {
        const { useCclinkStore } = await import('/src/stores/cclink-store.ts')
        useCclinkStore.setState({ sessions: [], messages: {}, selectedSessionId: null })
      })

      if (!agentPanelOnly) {
        return 'single fixed side view, matching capabilities, bounded controls, scrollable approval cards, IME-safe Enter, and Shift+Enter'
      }

      // center 是无 Workbench Tab 的首次会话 surface；先回到本地并清空 smoke Tab 投影。
      await page.evaluate(async () => {
        const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
        const state = useWorkspaceStore.getState()
        useWorkspaceStore.setState({
          activeWorkspaceRef: { kind: 'global' },
          generation: state.generation + 1,
        })
      })
      await page.locator('[data-agent-panel-runtime="local"]').waitFor({
        state: 'visible',
        timeout: 10_000,
      })
      await page.waitForTimeout(1_000)
      await page.evaluate(async () => {
        const { useUIStore } = await import('/src/stores/ui-store.ts')
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        useTabStore.setState({ tabs: [], activeTabId: null })
        useUIStore.setState({
          agentPanelMode: 'center',
          agentPanelLastVisibleMode: 'center',
          agentPanelVisible: true,
          agentPanelModeSource: 'user',
          sidebarVisible: false,
          sidebarWidth: 250,
        })
      })
      await page.waitForTimeout(200)
      const localCenterPanel = page.locator(
        '[data-agent-panel-runtime="local"][data-agent-panel-variant="center"]',
      )
      assert(
        (await localCenterPanel.count()) === 1 && (await localCenterPanel.isVisible()),
        'local center Agent Panel is missing',
      )
      const localCenterProjection = await panelProjection('local')

      await page.evaluate(async () => {
        const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
        const state = useWorkspaceStore.getState()
        useWorkspaceStore.setState({
          activeWorkspaceRef: {
            kind: 'remote',
            transport: 'cclink',
            endpointId: 'ui-smoke-endpoint',
            endpointName: 'UI Smoke',
            workspaceId: 'ui-smoke-workspace',
            path: '/ui-smoke-workspace',
          },
          generation: state.generation + 1,
        })
      })
      const remoteCenterPanel = page.locator(
        '[data-agent-panel-runtime="remote"][data-agent-panel-variant="center"]',
      )
      await remoteCenterPanel.waitFor({ state: 'visible', timeout: 10_000 })
      const remoteCenterProjection = await panelProjection('remote')
      assertEquivalentPanel(localCenterProjection, remoteCenterProjection, 'center')

      return 'single fixed side/center view, equivalent landmarks and boxes, scrollable approval cards, IME-safe Enter, and Shift+Enter'
    } finally {
      await page.evaluate(async (snapshot) => {
        const { useCclinkStore } = await import('/src/stores/cclink-store.ts')
        const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
        useCclinkStore.setState({ sessions: [], messages: {}, selectedSessionId: null })
        // This panel fixture only changed the renderer. Restore the real activation receipt.
        const { ref, generation } = await window.cclinkStudio.workspaceState.getActivation()
        if (generation !== snapshot.generation)
          throw new Error('Agent panel fixture changed the main workspace activation')
        useWorkspaceStore.setState({ activeWorkspaceRef: ref, generation })
      }, originalWorkspace)
    }
  })

  if (agentPanelOnly) {
    await browser.close()
    await stopWebFixture()
    const failed = results.filter((result) => result.status === 'fail')
    if (startedBySmoke && !keepRunning) await stop()
    if (failed.length > 0) {
      console.error(`\nAgent Panel UI smoke failed: ${failed.length}/${results.length}`)
      process.exit(1)
    }
    console.log(`\nAgent Panel UI smoke passed: ${results.length}/${results.length}`)
    return
  }

  await runCheck('workspace opener unifies local and CCLink remote entry', async () => {
    await clickByTitle(page, '新建或打开项目')
    const opener = page.locator('.workspace-open-surface')
    await opener.waitFor({ state: 'visible', timeout: 10_000 })
    assert(
      await opener.getByRole('button', { name: /打开已有项目/ }).isVisible(),
      'local workspace source is missing',
    )
    await opener.getByRole('button', { name: '远程项目' }).click()
    assert(
      await opener.getByRole('button', { name: /CCLink 远程/ }).isVisible(),
      'CCLink remote source is missing',
    )

    await opener.getByRole('button', { name: /CCLink 远程/ }).click()
    await opener
      .locator('.cclink-login-card, .cclink-server-panel, .cclink-panel-state')
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 })
    assert(await page.locator('.main-window').isVisible(), 'remote source replaced the local shell')

    await opener.getByRole('button', { name: '返回上一步' }).click()
    await opener.getByRole('button', { name: '返回上一步' }).click()
    await opener.getByRole('button', { name: /打开已有项目/ }).waitFor({ state: 'visible' })
    await opener.getByRole('button', { name: '关闭打开工作空间' }).click()
    await opener.waitFor({ state: 'hidden' })
    return 'shared source chooser and scoped remote step'
  })

  await runCheck('CCLink login is scoped to the remote entry and fails soft', async () => {
    await ensureActivityPanel(page, 'cclink', 'CCLink 远程')
    const service = await page.evaluate(() => window.cclinkStudio.auth.getServiceStatus())
    if (service.configured) {
      const remote = page.locator('.rd-section')
      await remote
        .locator('.rd-account, .cclink-server-panel')
        .first()
        .waitFor({ state: 'visible', timeout: 10_000 })
      const login = remote.getByRole('button', { name: '登录并连接…', exact: true })
      if (await login.isVisible()) {
        await login.click()
        await remote.locator('.cclink-login-card').waitFor({ state: 'visible' })
      }
    } else {
      await page
        .locator('.cclink-panel-state', { hasText: '远程服务未配置' })
        .waitFor({ state: 'visible', timeout: 10_000 })
    }
    assert(await page.locator('.main-window').isVisible(), 'remote entry replaced the local shell')
    assert(await page.locator('.app-topbar').isVisible(), 'remote entry hid the local topbar')
    await clickByTitle(page, '文件')
    return service.configured ? 'remote-only login surface' : 'unconfigured degradation surface'
  })

  await runCheck('left sidebar switches conversations and reopens Agent', async () => {
    await showProjectNavigation(page)
    const previousLeftLayout = await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      const { activePanel, sidebarVisible, sidebarWidth } = useUIStore.getState()
      return { activePanel, sidebarVisible, sidebarWidth }
    })
    assert(
      (await page.locator('.conversation-quick-switcher').count()) === 0,
      'retired topbar conversation switcher is still rendered',
    )
    assert(
      (await page.locator('.status-bar-conversation-switcher').count()) === 0,
      'legacy conversation switcher is still rendered in the status bar',
    )
    assert(
      (await page.locator('.app-topbar-agent-actions .app-topbar-conversation-current').count()) ===
        1,
      'current conversation toggle is missing',
    )
    const chatToggle = page.locator('.app-topbar-conversation-current')
    if ((await chatToggle.getAttribute('title')) === '收起对话面板') await chatToggle.click()
    // 项目会话列表回到右栏（ADR 0042）：顶栏「项目会话列表」在右栏原位显示列表。
    await clickByTitle(page, '项目会话列表')
    const threadRow = page
      .locator('.agent-navigation-list .session-sidebar-row[data-conversation-id]')
      .first()
    await threadRow.waitFor({ state: 'visible', timeout: 10_000 })
    const conversationId = await threadRow.getAttribute('data-conversation-id')
    assert(conversationId, 'conversation row drag identity is missing')
    await threadRow.click()
    await waitForAsyncFunction(
      page,
      async (id) => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        return useAgentStore.getState().activeConversationId === id
      },
      conversationId,
      { timeout: 10_000 },
    )
    await page.waitForFunction(() => !document.querySelector('.agent-workspace-chat')?.inert)
    const currentLeftLayout = await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      const { activePanel, sidebarVisible, sidebarWidth } = useUIStore.getState()
      return { activePanel, sidebarVisible, sidebarWidth }
    })
    assert(
      JSON.stringify(currentLeftLayout) === JSON.stringify(previousLeftLayout),
      'right navigation changed the left sidebar layout',
    )
    assert(await page.locator('.agent-workspace-chat').isVisible(), 'conversation chat is hidden')
    assert(
      (await page
        .locator('.app-topbar-agent-actions')
        .evaluate((element) => getComputedStyle(element).webkitAppRegion)) !== 'drag',
      'conversation controls are part of the window drag region',
    )
    const expandList = page.getByRole('button', { name: '项目会话列表', exact: true })
    if (await expandList.count()) await expandList.click()
    await threadRow.click({ button: 'right' })
    const contextMenu = page.locator('.unified-context-menu')
    await contextMenu.waitFor({ state: 'visible', timeout: 10_000 })
    assert(
      await contextMenu.getByRole('menuitem', { name: '重命名' }).isVisible(),
      'quick conversation menu is missing rename',
    )
    assert(
      await contextMenu.getByRole('menuitem', { name: '关闭会话' }).isVisible(),
      'quick conversation menu is missing close',
    )
    assert(
      await contextMenu.getByRole('menuitem', { name: '在中间 Tab 打开' }).isVisible(),
      'quick conversation menu is missing Workbench open',
    )
    await page.keyboard.press('Escape')
    await contextMenu.waitFor({ state: 'hidden', timeout: 10_000 })

    const beforeDrop = await page.evaluate(async (id) => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const agentState = useAgentStore.getState()
      const tabState = useTabStore.getState()
      return {
        activeConversationId: agentState.activeConversationId,
        conversationSurface: agentState.conversations[id]?.surface ?? null,
        existingTabId:
          tabState.tabs.find(
            (tab) => tab.type === 'conversation' && tab.conversation?.sessionId === id,
          )?.id ?? null,
        previousActiveTabId: tabState.activeTabId,
      }
    }, conversationId)

    await threadRow.dragTo(page.locator('.tab-bar'))
    await waitForAsyncFunction(
      page,
      async (id) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const state = useTabStore.getState()
        const active = state.tabs.find((tab) => tab.id === state.activeTabId)
        return active?.type === 'conversation' && active.conversation?.sessionId === id
      },
      conversationId,
      { timeout: 10_000 },
    )
    const afterFirstDrop = await page.evaluate(async (id) => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const agentState = useAgentStore.getState()
      const tabState = useTabStore.getState()
      return {
        activeConversationId: agentState.activeConversationId,
        conversationSurface: agentState.conversations[id]?.surface ?? null,
        conversationTabCount: tabState.tabs.filter(
          (tab) => tab.type === 'conversation' && tab.conversation?.sessionId === id,
        ).length,
        activeTabId: tabState.activeTabId,
      }
    }, conversationId)

    await threadRow.dragTo(page.locator('.tab-bar'))
    const afterSecondDropCount = await page.evaluate(async (id) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      return useTabStore
        .getState()
        .tabs.filter((tab) => tab.type === 'conversation' && tab.conversation?.sessionId === id)
        .length
    }, conversationId)
    assert(
      afterSecondDropCount === afterFirstDrop.conversationTabCount,
      'dropping the same conversation created a duplicate Tab',
    )
    assert(
      afterFirstDrop.activeConversationId === beforeDrop.activeConversationId &&
        afterFirstDrop.conversationSurface === beforeDrop.conversationSurface,
      'dropping the conversation moved or replaced the right-side Thread state',
    )

    await page.evaluate(
      async ({ openedTabId, existingTabId, previousActiveTabId }) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const tabStore = useTabStore.getState()
        if (!existingTabId && openedTabId) tabStore.closeTab(openedTabId)
        if (
          previousActiveTabId &&
          useTabStore.getState().tabs.some((tab) => tab.id === previousActiveTabId)
        ) {
          useTabStore.getState().activateTab(previousActiveTabId)
        }
      },
      {
        openedTabId: afterFirstDrop.activeTabId,
        existingTabId: beforeDrop.existingTabId,
        previousActiveTabId: beforeDrop.previousActiveTabId,
      },
    )
    if (
      (await page.locator('.app-topbar-conversation-list').getAttribute('aria-pressed')) === 'true'
    )
      await page.locator('.app-topbar-conversation-current').click()
    return 'left conversation list, preserved sidebar width, thread menu, drag-open, and Tab deduplication verified'
  })

  await runCheck('activity bar switches local panels', async () => {
    await ensureActivityPanel(page, 'browser', '浏览器')
    await page.waitForTimeout(200)
    assert(
      (await page.locator('.sidebar-header-title').innerText()) === '浏览器',
      'browser panel missing',
    )
    await clickByTitle(page, 'Terminal')
    await page.waitForTimeout(200)
    assert(
      (await page.locator('.sidebar-header-title').innerText()) === '终端记录',
      'terminal panel missing',
    )
    await clickByTitle(page, '文件')
    await page.waitForTimeout(200)
    const filesState = page
      .locator(
        '.project-files-empty, .project-files-section .file-tree-shell, .project-files-section .file-tree-loading, .project-files-section .file-tree-empty, .project-files-section > .project-panel-empty',
      )
      .first()
    await filesState.waitFor({ state: 'visible', timeout: 10_000 })
    return 'browser/terminal/files'
  })

  await runCheck('role center separates viewing a role from applying it', async () => {
    await clickByTitle(page, '角色')
    await page.locator('.agent-role-sidebar').waitFor({ state: 'visible', timeout: 10_000 })
    assert(
      await page
        .locator('.settings-section')
        .getByRole('heading', { name: '角色', exact: true })
        .isVisible(),
      'role sidebar title missing',
    )
    const roleRows = page.locator('.agent-role-row[data-role-source="builtin"]')
    await roleRows.first().waitFor({ state: 'visible', timeout: 10_000 })
    assert((await roleRows.count()) === 7, 'expected seven built-in roles')
    await page.evaluate(async () => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const state = useAgentStore.getState()
      await state.applyRoleToConversation(
        { roleId: 'default-assistant', version: 1 },
        state.activeConversationId,
      )
    })
    await page
      .locator('.agent-role-row[data-role-source="builtin"].applied')
      .waitFor({ state: 'visible', timeout: 10_000 })

    const appliedRow = page.locator('.agent-role-row.applied')
    assert((await appliedRow.count()) === 1, 'expected exactly one applied role')
    const appliedLabel = await appliedRow.locator('strong').innerText()
    const appliedRoleLabel = () =>
      page.evaluate(async () => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        const state = useAgentStore.getState()
        const ref = state.conversations[state.activeConversationId]?.configuration.roleRef
        const roles = await window.cclinkStudio.agent.listRoles()
        return roles.find((role) => role.roleId === ref?.roleId && role.version === ref?.version)
          ?.label
      })
    const candidateRow = page.locator('.agent-role-row:not(.applied)').first()
    await candidateRow.click()
    await page.locator('.agent-role-detail').waitFor({ state: 'visible', timeout: 10_000 })
    const roleConfigTabs = page.locator('.tab').filter({ hasText: '角色配置' })
    assert((await roleConfigTabs.count()) === 1, 'expected one global role configuration tab')
    assert(
      await page.getByRole('button', { name: '应用到当前会话' }).isEnabled(),
      'role apply action is not available',
    )
    assert(
      (await appliedRoleLabel()) === appliedLabel,
      'opening a role detail changed the conversation configuration',
    )
    assert(
      await page.getByRole('button', { name: '设为新会话默认' }).isVisible(),
      'new-conversation default action missing',
    )
    for (let index = 0; index < 7; index += 1) {
      await clickByTitle(page, '角色')
      const roleRow = roleRows.nth(index)
      const roleLabel = await roleRow.locator('strong').innerText()
      await roleRow.click()
      await page
        .getByRole('heading', { name: roleLabel, exact: true })
        .waitFor({ state: 'visible', timeout: 10_000 })
      await page.locator('[data-role-soul]').waitFor({ state: 'visible', timeout: 10_000 })
      assert(
        await page.getByRole('heading', { name: '人格与原则 · SOUL.md' }).isVisible(),
        `role SOUL preview missing: ${roleLabel}`,
      )
      assert(
        (await page.locator('.agent-role-overview-section li').count()) > 0,
        `role overview content missing: ${roleLabel}`,
      )
      assert(
        (await page.locator('.agent-role-examples-section article').count()) > 0,
        `role examples missing: ${roleLabel}`,
      )
    }

    await clickByTitle(page, '角色')
    const challengerRow = roleRows.filter({ hasText: '反方挑战者' })
    await challengerRow.click()
    await page
      .getByRole('heading', { name: '反方挑战者', exact: true })
      .waitFor({ state: 'visible', timeout: 10_000 })
    await page.locator('[data-role-soul]').waitFor({ state: 'visible', timeout: 10_000 })
    assert(
      await page.getByRole('heading', { name: '建议 Skills' }).isVisible(),
      'recommended Skills section missing',
    )
    const mountSkillButton = page.getByRole('button', { name: '挂载到当前会话' })
    if ((await mountSkillButton.count()) > 0) {
      await mountSkillButton.click()
    }
    const chatToggle = page.locator('.app-topbar-conversation-current')
    if ((await chatToggle.getAttribute('aria-pressed')) !== 'true') await chatToggle.click()
    await page.locator('.agent-skill-chip', { hasText: '方案拷问' }).waitFor({
      state: 'visible',
      timeout: 10_000,
    })
    assert(
      await page.getByRole('button', { name: '已挂载' }).isDisabled(),
      'recommended Skill did not become an explicit mounted Skill',
    )
    const mountedSkillRefs = await page.evaluate(async () => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const state = useAgentStore.getState()
      return state.conversations[state.activeConversationId]?.mountedSkills ?? []
    })
    assert(
      JSON.stringify(mountedSkillRefs) === JSON.stringify([{ skillId: 'grill-me', version: 1 }]),
      'mounted Skill was not stored as a versioned reference',
    )
    await clickByTitle(page, '角色')
    const nextViewedRow = roleRows.last()
    const nextViewedLabel = await nextViewedRow.locator('strong').innerText()
    await nextViewedRow.click()
    await page
      .getByRole('heading', { name: nextViewedLabel, exact: true })
      .waitFor({ state: 'visible', timeout: 10_000 })
    assert(
      (await roleConfigTabs.count()) === 1,
      'switching roles created another configuration tab',
    )
    assert(
      (await appliedRoleLabel()) === appliedLabel,
      'switching the viewed role changed the conversation configuration',
    )
    assert(
      await page.locator('.agent-skill-chip', { hasText: '方案拷问' }).isVisible(),
      'viewing another role silently removed the mounted Skill',
    )

    const editBuiltinCopyButton = page.getByRole('button', { name: '编辑副本', exact: true })
    assert(await editBuiltinCopyButton.isVisible(), 'built-in role did not expose an edit entry')
    await editBuiltinCopyButton.click()
    await page.locator('[data-role-editor]').waitFor({ state: 'visible', timeout: 10_000 })
    assert(
      await page.getByRole('button', { name: '保存为新版本' }).isVisible(),
      'editing a built-in copy did not enter the role editor',
    )

    const customRoleName = `UI Smoke 审稿人 ${Date.now()}`
    const customRoleV2Name = `${customRoleName} v2`
    await clickByTitle(page, '角色')
    await page.getByRole('button', { name: '＋ 新建角色' }).click()
    const roleEditor = page.locator('[data-role-editor]')
    await roleEditor.waitFor({ state: 'visible', timeout: 10_000 })
    await roleEditor.getByLabel('名称', { exact: true }).fill(customRoleName)
    await roleEditor.getByLabel('简介').fill('验证本地角色不可变版本与持久化')
    await roleEditor.getByLabel('目标（每行一项）').fill('给出可执行的审阅意见')
    await roleEditor.getByLabel('行为规则（每行一项）').fill('先区分事实、推断和观点')
    await page.getByRole('button', { name: '创建角色' }).click()
    // The draft heading is already visible before persistence completes.
    await page.locator('[data-role-editor]').waitFor({ state: 'hidden', timeout: 10_000 })
    await page.getByRole('heading', { name: customRoleName, exact: true }).waitFor({
      state: 'visible',
      timeout: 10_000,
    })
    assert(
      (await page.evaluate(() => window.cclinkStudio.agent.listRoles())).some(
        (role) => role.label === customRoleName,
      ),
      'created role is missing from the role library',
    )
    await page.getByRole('button', { name: '编辑角色', exact: true }).click()
    await roleEditor.getByLabel('名称', { exact: true }).fill(customRoleV2Name)
    await page.getByRole('button', { name: '保存为新版本' }).click()
    // The editor heading follows the draft, so it does not prove the save has completed.
    await page.locator('[data-role-editor]').waitFor({ state: 'hidden', timeout: 10_000 })
    await page.getByRole('heading', { name: customRoleV2Name, exact: true }).waitFor({
      state: 'visible',
      timeout: 10_000,
    })
    const localVersions = await page.evaluate(async (name) => {
      const roles = await window.cclinkStudio.agent.listRoles()
      const latest = roles.find((role) => role.label === name)
      return latest ? roles.filter((role) => role.roleId === latest.roleId) : []
    }, customRoleV2Name)
    assert(localVersions.length === 2, 'editing a local role overwrote its previous version')
    assert(
      localVersions.some((role) => role.version === 1 && !role.isLatest) &&
        localVersions.some((role) => role.version === 2 && role.isLatest),
      'local role versions do not expose immutable latest/history state',
    )
    await page.getByRole('button', { name: '在新会话试用' }).click()
    const trialRoleRef = await page.evaluate(async () => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const state = useAgentStore.getState()
      return state.conversations[state.activeConversationId]?.configuration.roleRef
    })
    assert(
      trialRoleRef?.roleId === localVersions[1].roleId && trialRoleRef?.version === 2,
      'trial conversation did not pin the selected custom role version',
    )
    await page.getByRole('button', { name: '归档', exact: true }).click()
    await page.waitForFunction(
      () => document.querySelector('.agent-role-detail-eyebrow')?.textContent?.includes('已归档'),
      undefined,
      { timeout: 10_000 },
    )
    assert(
      (await page.locator('.agent-role-detail-eyebrow').innerText()).includes('已归档'),
      'archiving a role did not update the visible role state',
    )
    assert(
      (
        await page.evaluate(async () => {
          const { useAgentStore } = await import('/src/stores/agent-store.ts')
          const state = useAgentStore.getState()
          return state.conversations[state.activeConversationId]?.configuration.roleRef
        })
      )?.roleId === localVersions[1].roleId,
      'archiving a role invalidated an existing pinned conversation',
    )
    await page.getByRole('button', { name: '恢复', exact: true }).click()
    return 'singleton role tab, seven SOUL previews, versioned Skill, and immutable local role versions'
  })

  await runCheck('status bar shows the current Git repository fact', async () => {
    const projectOpened = await page.evaluate(async (workspacePath) => {
      const { useFsStore } = await import('/src/stores/fs-store.ts')
      return useFsStore.getState().openRecentWorkspace(workspacePath)
    }, rootDir)
    assert(projectOpened, 'Git smoke workspace could not be opened')

    const snapshot = await page.evaluate(async (workspacePath) => {
      const { useGitStore } = await import('/src/stores/git-store.ts')
      await useGitStore.getState().loadWorkspace(workspacePath)
      return useGitStore.getState().snapshot
    }, rootDir)
    assert(snapshot, 'renderer Git store did not load a snapshot')
    assert(snapshot.availability === 'available', `Git snapshot unavailable: ${snapshot.error}`)

    const trigger = page.locator('.git-status-trigger')
    await trigger.waitFor({ state: 'visible', timeout: 10_000 })
    await page.waitForFunction(
      ({ branch, changeCount }) => {
        const text = document.querySelector('.git-status-trigger')?.textContent ?? ''
        return text.includes(branch) && text.includes(String(changeCount))
      },
      { branch: snapshot.branch ?? '', changeCount: snapshot.changeCount },
      { timeout: 10_000 },
    )
    const triggerText = await trigger.innerText()
    assert(triggerText.includes(snapshot.branch ?? ''), 'status bar branch does not match Git')
    assert(
      triggerText.includes(String(snapshot.changeCount)),
      'status bar change count does not match Git',
    )
    const statusBarText = await page.locator('.status-bar').innerText()
    assert(!statusBarText.includes('Agent 就绪'), 'redundant Agent ready status is still visible')
    assert(!statusBarText.includes('编辑器'), 'redundant active Tab type is still visible')
    assert(
      !statusBarText.includes('备份到 Git'),
      'legacy Git backup status action is still visible',
    )

    await trigger.click()
    const popover = page.locator('.git-status-popover')
    await popover.waitFor({ state: 'visible', timeout: 10_000 })
    const popoverText = await popover.innerText()
    assert(popoverText.includes(snapshot.repositoryName ?? ''), 'Git repository name is missing')
    assert(popoverText.includes(snapshot.upstream ?? '未设置上游'), 'Git upstream is missing')
    await popover.locator('.git-status-row-button').click()
    await popover.waitFor({ state: 'hidden', timeout: 10_000 })
    const dialog = page.locator('.git-operation-dialog')
    await dialog.waitFor({ state: 'visible', timeout: 10_000 })
    const changesView = dialog.locator('.git-changes-view')
    await changesView.waitFor({ state: 'visible', timeout: 10_000 })
    assert(
      (await changesView.locator('.git-change-item').count()) >= snapshot.changeCount,
      'Git grouped changes are incomplete',
    )
    const readableChange = changesView.locator('.git-change-item:not(:has(.status-u))').first()
    if ((await readableChange.count()) > 0) {
      await readableChange.click()
      await page.waitForFunction(
        () =>
          Boolean(
            document.querySelector(
              '.git-operation-dialog .git-diff-content, .git-operation-dialog .git-diff-error',
            ),
          ),
        undefined,
        { timeout: 10_000 },
      )
    }
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
    return `${snapshot.branch} · ${snapshot.changeCount} changes · +${snapshot.additions} -${snapshot.deletions}`
  })

  await runCheck('Git compact commit menu executes commit and push actions', async () => {
    const fixtureRoot = await mkdtemp(join(workspaceFixtureRoot, 'git-'))
    const workspacePath = join(fixtureRoot, 'workspace')
    const remotePath = join(fixtureRoot, 'remote.git')
    try {
      await mkdir(workspacePath)
      await runGit(fixtureRoot, ['init', '--bare', remotePath])
      await runGit(workspacePath, ['init', '-b', 'main'])
      await runGit(workspacePath, ['config', 'user.name', 'UI Smoke'])
      await runGit(workspacePath, ['config', 'user.email', 'ui-smoke@example.com'])
      await writeFile(join(workspacePath, 'tracked.txt'), 'initial\n', 'utf8')
      await runGit(workspacePath, ['add', 'tracked.txt'])
      await runGit(workspacePath, ['commit', '-m', 'initial'])
      await runGit(workspacePath, ['remote', 'add', 'origin', remotePath])
      await runGit(workspacePath, ['push', '-u', 'origin', 'main'])
      await writeFile(join(workspacePath, 'tracked.txt'), 'changed\n', 'utf8')
      await runGit(workspacePath, ['add', 'tracked.txt'])
      await writeFile(join(workspacePath, 'leave-untracked.txt'), 'keep local\n', 'utf8')

      const openResult = await page.evaluate(async (path) => {
        const { useFsStore } = await import('/src/stores/fs-store.ts')
        const opened = await useFsStore.getState().openRecentWorkspace(path)
        const state = useFsStore.getState()
        return { opened, error: state.error, workspacePath: state.workspacePath }
      }, workspacePath)
      assert(
        openResult.opened,
        `temporary Git workspace could not be opened: ${JSON.stringify(openResult)}`,
      )

      const browserTabId = await page.evaluate(async (initialUrl) => {
        const [{ openDefaultBrowserTab }, { useWorkspaceStore }] = await Promise.all([
          import('/src/features/web-resources/open-default-browser-tab.ts'),
          import('/src/stores/workspace-store.ts'),
        ])
        const result = await openDefaultBrowserTab(
          useWorkspaceStore.getState().activeWorkspaceRef,
          {
            title: 'Git native view occlusion fixture',
            initialUrl,
          },
        )
        return result.tabId
      }, `${webFixtureOrigin}/git-native-view-occlusion`)
      assert(browserTabId, 'browser tab did not become active for Git occlusion coverage')
      await waitForAsyncFunction(
        page,
        async (tabId) => (await window.cclinkStudio.browser.getActiveViewId()) === tabId,
        browserTabId,
        { timeout: 10_000 },
      )

      const scopeProjectionResult = await page.evaluate(async (tabId) => {
        const [{ useTabStore }, { useAgentStore }] = await Promise.all([
          import('/src/stores/tab-store.ts'),
          import('/src/stores/agent-store.ts'),
        ])
        useTabStore
          .getState()
          .openTab({ type: 'settings', title: 'Native View isolation', icon: '⚙️' })
        const conversationId = useAgentStore.getState().activeConversationId
        const status = await window.cclinkStudio.agent.getStatus(conversationId)
        return {
          agentReady: status.ready,
          scopeSwitched: status.ready
            ? await window.cclinkStudio.agent.setScope(conversationId, {
                kind: 'browser',
                instanceId: tabId,
              })
            : false,
        }
      }, browserTabId)
      assert(
        !scopeProjectionResult.agentReady || scopeProjectionResult.scopeSwitched,
        'Agent browser scope could not bind to the test page',
      )
      await waitForAsyncFunction(
        page,
        async () => (await window.cclinkStudio.browser.getActiveViewId()) === null,
        undefined,
        { timeout: 10_000 },
      )
      await page
        .locator('#studio-settings-page')
        .getByRole('button', { name: '返回工作台' })
        .click()
      await waitForAsyncFunction(
        page,
        async (tabId) => (await window.cclinkStudio.browser.getActiveViewId()) === tabId,
        browserTabId,
        { timeout: 10_000 },
      )

      const trigger = page.locator('.git-status-trigger')
      await trigger.waitFor({ state: 'visible', timeout: 10_000 })
      await trigger.click()
      const popover = page.locator('.git-status-popover')
      const commitOnly = popover.getByRole('button', { name: '仅提交…', exact: true })
      await commitOnly.click()
      const dialog = page.locator('.git-operation-dialog')
      await dialog.waitFor({ state: 'visible', timeout: 10_000 })
      await waitForAsyncFunction(
        page,
        async () => (await window.cclinkStudio.browser.getActiveViewId()) === null,
        undefined,
        { timeout: 10_000 },
      )
      const commitView = dialog.locator('.git-commit-view')
      await commitView.waitFor({ state: 'visible', timeout: 10_000 })
      assert(
        await dialog.evaluate((element) => element.classList.contains('compact')),
        'Git commit dialog is not compact',
      )
      const compactBox = await dialog.boundingBox()
      assert(
        compactBox && compactBox.width <= 620 && compactBox.height < 500,
        'Git commit dialog is still oversized',
      )
      const includeUnstaged = commitView.getByRole('checkbox', {
        name: '包含未暂存的更改',
        exact: true,
      })
      assert(
        await includeUnstaged.isChecked(),
        'Git compact menu did not include unstaged changes by default',
      )
      await commitView.getByPlaceholder('提交信息（留空将自动生成）').fill('discarded draft')
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
      await trigger.click()
      await commitOnly.click()
      await dialog.waitFor({ state: 'visible', timeout: 10_000 })
      assert(
        (await commitView.getByPlaceholder('提交信息（留空将自动生成）').inputValue()) === '',
        'closing the Git dialog kept an obsolete commit message draft',
      )
      assert(
        await includeUnstaged.isChecked(),
        'reopening the Git dialog did not restore the default include behavior',
      )
      await includeUnstaged.uncheck()
      await commitView.getByRole('button', { name: '提交', exact: true }).click()
      await dialog
        .locator('.git-operation-notice.success', { hasText: '提交成功' })
        .waitFor({ state: 'visible', timeout: 10_000 })

      const afterCommit = await page.evaluate(
        (path) => window.cclinkStudio.git.getSnapshot(path),
        workspacePath,
      )
      assert(afterCommit.ahead === 1, 'local commit did not become one commit ahead')
      assert(
        afterCommit.changes.some((change) => change.path === 'leave-untracked.txt'),
        'unselected untracked file was unexpectedly committed',
      )
      const generatedMessage = (
        await runGit(workspacePath, ['log', '-1', '--pretty=%s'])
      ).stdout.trim()
      assert(generatedMessage === '更新 tracked.txt', 'empty commit message was not generated')

      await dialog.getByRole('button', { name: '推送', exact: true }).click()
      await dialog
        .locator('.git-operation-notice.success', { hasText: 'Push 成功' })
        .waitFor({ state: 'visible', timeout: 10_000 })
      await waitForAsyncFunction(
        page,
        async (path) => (await window.cclinkStudio.git.getSnapshot(path)).ahead === 0,
        workspacePath,
        { timeout: 10_000 },
      )

      await writeFile(join(workspacePath, 'tracked.txt'), 'changed again\n', 'utf8')
      await dialog.getByRole('button', { name: '关闭 Git 窗口', exact: true }).click()
      await page.evaluate(async () => {
        const { useGitStore } = await import('/src/stores/git-store.ts')
        await useGitStore.getState().refresh()
      })
      await trigger.click()
      await commitOnly.click()
      await dialog.waitFor({ state: 'visible', timeout: 10_000 })
      await commitView.getByRole('button', { name: '提交并推送', exact: true }).click()
      await dialog
        .locator('.git-operation-notice.success', { hasText: '提交并 Push 成功' })
        .waitFor({ state: 'visible', timeout: 10_000 })
      await waitForAsyncFunction(
        page,
        async (path) => (await window.cclinkStudio.git.getSnapshot(path)).ahead === 0,
        workspacePath,
        { timeout: 10_000 },
      )
      const localHead = (await runGit(workspacePath, ['rev-parse', 'HEAD'])).stdout.trim()
      const remoteHead = (
        await runGit(fixtureRoot, ['--git-dir', remotePath, 'rev-parse', 'refs/heads/main'])
      ).stdout.trim()
      assert(localHead === remoteHead, 'remote HEAD does not match the confirmed local commit')
      await dialog.getByRole('button', { name: '关闭 Git 窗口', exact: true }).click()
      return 'compact layout, default include toggle, generated message, commit, push, and combined action verified'
    } finally {
      await page.evaluate(async (path) => {
        const { useFsStore } = await import('/src/stores/fs-store.ts')
        return useFsStore.getState().openRecentWorkspace(path)
      }, rootDir)
      await rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  await runCheck(globalWebResourcesCheck, async () => {
    const projectOpened = await page.evaluate(async (workspacePath) => {
      const { useFsStore } = await import('/src/stores/fs-store.ts')
      return useFsStore.getState().openRecentWorkspace(workspacePath)
    }, rootDir)
    assert(projectOpened, 'smoke project could not be opened')

    await ensureActivityPanel(page, 'browser', '浏览器')
    await page.waitForTimeout(200)
    assert(
      (await page.locator('.sidebar-header-title').innerText()) === '浏览器',
      'unified browser panel missing',
    )

    const ordinarySourceTabId = await page.evaluate(async (fixtureOrigin) => {
      const [{ openDefaultBrowserTab }, { useWorkspaceStore }] = await Promise.all([
        import('/src/features/web-resources/open-default-browser-tab.ts'),
        import('/src/stores/workspace-store.ts'),
      ])
      return (
        await openDefaultBrowserTab(useWorkspaceStore.getState().activeWorkspaceRef, {
          title: '普通登录页面',
          initialUrl: `${fixtureOrigin}/login-popup-source`,
        })
      ).tabId
    }, webFixtureOrigin)
    assert(ordinarySourceTabId, 'ordinary source tab was not created')
    await showBrowserToolbar(page)
    await waitForAsyncFunction(
      page,
      async ({ tabId, expectedUrl }) =>
        (await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)).visibleUrl === expectedUrl,
      {
        tabId: ordinarySourceTabId,
        expectedUrl: `${webFixtureOrigin}/login-popup-source`,
      },
      { timeout: 10_000 },
    )
    await waitForAsyncFunction(
      page,
      async (tabId) =>
        (
          await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
        ).session?.likelyAuthCookies.some((cookie) => cookie.name === 'cclink_auth_marker'),
      ordinarySourceTabId,
      { timeout: 10_000 },
    )
    const ordinarySourceRuntime = await page.evaluate(
      (tabId) => window.cclinkStudio.browser.getRuntimeDiagnostics(tabId),
      ordinarySourceTabId,
    )
    assert(ordinarySourceRuntime.profileId, 'ordinary browser did not receive a saveable Profile')
    const ordinarySiblingTabId = await page.evaluate(async (fixtureOrigin) => {
      const [{ openDefaultBrowserTab }, { useWorkspaceStore }] = await Promise.all([
        import('/src/features/web-resources/open-default-browser-tab.ts'),
        import('/src/stores/workspace-store.ts'),
      ])
      return (
        await openDefaultBrowserTab(useWorkspaceStore.getState().activeWorkspaceRef, {
          title: '普通登录环境页面',
          initialUrl: `${fixtureOrigin}/login-popup-target`,
        })
      ).tabId
    }, webFixtureOrigin)
    assert(ordinarySiblingTabId, 'ordinary sibling tab was not created')
    await waitForAsyncFunction(
      page,
      async ({ tabId, expectedUrl }) =>
        (await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)).visibleUrl === expectedUrl,
      {
        tabId: ordinarySiblingTabId,
        expectedUrl: `${webFixtureOrigin}/login-popup-target`,
      },
      { timeout: 10_000 },
    )
    await showBrowserToolbar(page)
    const ordinarySiblingRuntime = await page.evaluate(
      (tabId) => window.cclinkStudio.browser.getRuntimeDiagnostics(tabId),
      ordinarySiblingTabId,
    )
    assert(
      ordinarySiblingTabId !== ordinarySourceTabId &&
        ordinarySiblingRuntime.profileId === ordinarySourceRuntime.profileId &&
        ordinarySiblingRuntime.session?.likelyAuthCookies.some(
          (cookie) => cookie.name === 'cclink_auth_marker',
        ),
      'same-site ordinary tabs did not share the source login',
    )
    assert(
      (await page.locator('.browser-account-button').getAttribute('data-mode')) === 'account-draft',
      'saveable ordinary browser mode was not visible in the toolbar',
    )
    assert(
      (await page.getByRole('button', { name: '保存账号和登录状态' }).count()) === 1,
      'ordinary browser did not expose the account save action',
    )
    // Explicitly adding an account must still isolate the same site, even with a live login.
    const isolatedTabId = await page.evaluate(async (initialUrl) => {
      const [{ openWebAccountDraftTab }, { useWorkspaceStore }] = await Promise.all([
        import('/src/features/web-resources/open-default-browser-tab.ts'),
        import('/src/stores/workspace-store.ts'),
      ])
      const result = await openWebAccountDraftTab(useWorkspaceStore.getState().activeWorkspaceRef, {
        initialUrl,
      })
      return result.success && result.tabId
    }, `${webFixtureOrigin}/login-popup-target`)
    assert(isolatedTabId, 'explicit account draft did not open')
    await waitForAsyncFunction(
      page,
      async ({ tabId, url, sharedProfile }) => {
        const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
        return (
          runtime.visibleUrl === url &&
          runtime.profileId &&
          runtime.profileId !== sharedProfile &&
          runtime.session?.likelyAuthCookies.every((cookie) => cookie.name !== 'cclink_auth_marker')
        )
      },
      {
        tabId: isolatedTabId,
        url: `${webFixtureOrigin}/login-popup-target`,
        sharedProfile: ordinarySourceRuntime.profileId,
      },
      { timeout: 10_000 },
    )
    await page.evaluate(
      ({ sourceTabId, siblingTabId, isolatedTabId }) => {
        return import('/src/utils/close-tab.ts').then(async ({ closeTabWithDraftPolicy }) => {
          await closeTabWithDraftPolicy(isolatedTabId)
          if (sourceTabId) await closeTabWithDraftPolicy(sourceTabId)
          if (siblingTabId) await closeTabWithDraftPolicy(siblingTabId)
        })
      },
      { sourceTabId: ordinarySourceTabId, siblingTabId: ordinarySiblingTabId, isolatedTabId },
    )

    const accountLabel = `UI Smoke Account ${Date.now()}`
    await page.evaluate(async (fixtureOrigin) => {
      const [{ useAgentStore }, { useWorkspaceStore }, { useUIStore }] = await Promise.all([
        import('/src/stores/agent-store.ts'),
        import('/src/stores/workspace-store.ts'),
        import('/src/stores/ui-store.ts'),
      ])
      const agentStore = useAgentStore.getState()
      const conversationId = agentStore.createConversation({
        surface: 'assistant-panel',
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
        },
        activate: true,
      })
      const runId = useAgentStore.getState().beginRun(conversationId)
      useAgentStore
        .getState()
        .startStreamingMessage(`smoke-agent-link-${Date.now()}`, conversationId, runId)
      useAgentStore
        .getState()
        .appendStreamDelta(`[打开登录测试页](${fixtureOrigin}/login-popup-source)`, conversationId)
      useAgentStore.getState().finishStreamingMessage(conversationId, runId)
      useUIStore.getState().setAgentPanelMode('right', 'user')
    }, webFixtureOrigin)
    const agentLink = page.locator(
      '[data-agent-panel-runtime="local"] .agent-message.assistant .conversation-markdown a',
      { hasText: '打开登录测试页' },
    )
    await agentLink.waitFor({ state: 'visible', timeout: 10_000 })
    await agentLink.click()

    await waitForAsyncFunction(
      page,
      async (expectedUrl) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const tabId = useTabStore.getState().activeTabId
        const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
        return Boolean(
          tab &&
          tab.browserProfile &&
          !tab.webResourceRef &&
          tab.webResourceDraftRef &&
          tab.initialUrl === expectedUrl,
        )
      },
      `${webFixtureOrigin}/login-popup-source`,
      { timeout: 10_000 },
    )
    const ordinaryAgentTabId = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const state = useTabStore.getState()
      const tab = state.tabs.find((item) => item.id === state.activeTabId)
      return tab?.type === 'browser' ? tab.id : null
    })
    assert(ordinaryAgentTabId, 'Agent link did not open an ordinary browser tab')
    await showBrowserToolbar(page)
    await waitForAsyncFunction(
      page,
      async (tabId) =>
        (await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)).visibleUrl?.endsWith(
          '/login-popup-source',
        ),
      ordinaryAgentTabId,
      { timeout: 10_000 },
    )
    assert(
      (await page.locator('.browser-account-button').getAttribute('data-mode')) === 'account-draft',
      'Agent link without an account did not use the saveable ordinary browser',
    )
    assert(
      await page.evaluate(async (tabId) => {
        const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
        return (
          Boolean(runtime.profileId) &&
          runtime.session?.likelyAuthCookies.some((cookie) => cookie.name === 'cclink_auth_marker')
        )
      }, ordinaryAgentTabId),
      'Agent ordinary browser did not keep its login in the saveable Profile',
    )
    await page.evaluate(async (tabId) => {
      const [{ closeTabWithDraftPolicy }, { useUIStore }] = await Promise.all([
        import('/src/utils/close-tab.ts'),
        import('/src/stores/ui-store.ts'),
      ])
      await closeTabWithDraftPolicy(tabId)
      const uiStore = useUIStore.getState()
      uiStore.setAgentPanelMode('hidden', 'user')
      uiStore.setActivePanel('operations')
      // setActivePanel can also expand/collapse the sidebar. Re-read Zustand after that
      // transition instead of deciding from the stale snapshot captured above.
      if (!useUIStore.getState().sidebarVisible) useUIStore.getState().toggleSidebar()
    }, ordinaryAgentTabId)
    await waitForAsyncFunction(page, async () => {
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      const state = useUIStore.getState()
      return (
        state.agentPanelMode === 'hidden' &&
        state.sidebarVisible &&
        state.activePanel === 'operations'
      )
    })
    await page
      .locator('.sidebar-header-title', { hasText: '网站与账号' })
      .waitFor({ state: 'visible', timeout: 10_000 })

    await createFromTabMenu(page, '网页')
    await waitForAsyncFunction(page, async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const state = useTabStore.getState()
      const tab = state.tabs.find((item) => item.id === state.activeTabId)
      return Boolean(tab?.webResourceDraftRef && tab.browserProfile)
    })
    const blankDraft = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const state = useTabStore.getState()
      const tab = state.tabs.find((item) => item.id === state.activeTabId)
      return tab?.webResourceDraftRef && tab.browserProfile
        ? {
            tabId: tab.id,
            profileId: tab.browserProfile,
            draftId: tab.webResourceDraftRef.draftId,
          }
        : null
    })
    assert(blankDraft, 'ordinary browser did not create a saveable login session')
    await showBrowserToolbar(page)
    assert(
      (await page.locator('.browser-account-button').getAttribute('data-mode')) === 'account-draft',
      'ordinary saveable browser mode was not visible in the toolbar',
    )
    assert(
      await page.evaluate(async (tabId) => {
        const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
        return (
          Boolean(runtime.profileId) &&
          !runtime.session?.likelyAuthCookies.some((cookie) => cookie.name === 'cclink_auth_marker')
        )
      }, blankDraft.tabId),
      'new account draft copied the ordinary browser login cookie',
    )
    await page.locator('.url-input').fill(`${webFixtureOrigin}/login-popup-source`)
    await page.locator('.url-input').press('Enter')
    // First navigation replaces the empty tab with a tab bound to the retained site draft.
    const openedDraft = await waitForAsyncFunction(
      page,
      async ({ blankId, expectedUrl, profileId }) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const { tabs, activeTabId } = useTabStore.getState()
        const tab = tabs.find((item) => item.id === activeTabId)
        const draftId = tab?.webResourceDraftRef?.draftId
        if (
          !draftId ||
          tab.browserProfile !== profileId ||
          tabs.some((item) => item.id === blankId)
        )
          return null
        const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tab.id)
        return runtime.visibleUrl === expectedUrl && runtime.profileId === profileId
          ? { tabId: tab.id, profileId, draftId }
          : null
      },
      {
        blankId: blankDraft.tabId,
        expectedUrl: `${webFixtureOrigin}/login-popup-source`,
        profileId: ordinarySourceRuntime.profileId,
      },
      { timeout: 10_000 },
    )
    const draftBrowser = await openedDraft.jsonValue()
    await openedDraft.dispose()

    const sourcePage = await browser.view(
      draftBrowser.tabId,
      webFixtureOrigin + '/login-popup-source',
    )
    await sourcePage.locator('#open-login').click()
    const popupTab = await waitForAsyncFunction(
      page,
      async ({ sourceTabId, draftId }) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const popup = useTabStore
          .getState()
          .tabs.find(
            (item) => item.id !== sourceTabId && item.webResourceDraftRef?.draftId === draftId,
          )
        return popup
          ? {
              tabId: popup.id,
              profileId: popup.browserProfile ?? null,
              draftId: popup.webResourceDraftRef?.draftId ?? null,
            }
          : null
      },
      { sourceTabId: draftBrowser.tabId, draftId: draftBrowser.draftId },
      { timeout: 10_000 },
    )
    const popup = await popupTab.jsonValue()
    assert(popup?.profileId === draftBrowser.profileId, 'login popup replaced the source Profile')
    assert(popup?.draftId === draftBrowser.draftId, 'login popup lost the source account draft')

    const popupPage = await browser.view(popup.tabId, webFixtureOrigin + '/login-popup-target')
    const pageInstanceMarker = `account-save-instance-${Date.now()}`
    await popupPage.evaluate((marker) => {
      window.__cclinkAccountSaveInstance = marker
    }, pageInstanceMarker)

    const runtimeBeforeSave = await page.evaluate(
      (tabId) => window.cclinkStudio.browser.getRuntimeDiagnostics(tabId),
      popup.tabId,
    )
    assert(
      runtimeBeforeSave.session?.likelyAuthCookies.some(
        (cookie) => cookie.name === 'cclink_auth_marker',
      ),
      'login marker cookie was not present before saving',
    )
    await showBrowserToolbar(page)
    const saveLoginButton = page.getByRole('button', {
      name: '保存账号和登录状态',
    })
    await saveLoginButton.waitFor({ state: 'visible', timeout: 10_000 })
    await saveLoginButton.click()
    await page.locator('.browser-resource-save').waitFor({ state: 'visible', timeout: 10_000 })
    const runtimeAfterSaveClick = await page.evaluate(
      (tabId) => window.cclinkStudio.browser.getRuntimeDiagnostics(tabId),
      popup.tabId,
    )
    assert(
      runtimeAfterSaveClick.profileId === runtimeBeforeSave.profileId,
      'save click changed Profile',
    )
    assert(
      runtimeAfterSaveClick.visibleUrl === runtimeBeforeSave.visibleUrl,
      'save click replaced the logged-in page',
    )
    assert(
      runtimeAfterSaveClick.session?.likelyAuthCookies.some(
        (cookie) => cookie.name === 'cclink_auth_marker',
      ),
      'save click removed the login cookie',
    )
    const accountNameInput = page.getByLabel('账号手机号或平台用户名')
    await accountNameInput.fill('')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await page
      .getByText('请输入账号显示名称', { exact: true })
      .waitFor({ state: 'visible', timeout: 5_000 })
    await accountNameInput.fill(accountLabel)
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await waitForAsyncFunction(
      page,
      async (label) => {
        const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
        const result = await window.cclinkStudio.webResources.getSnapshot({
          workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
        })
        return (
          result.success &&
          result.data.accounts.some((account) => account.label === label && !account.archivedAt)
        )
      },
      accountLabel,
      { timeout: 30_000 },
    )
    await page
      .getByRole('button', { name: `当前登录环境：账号 · ${accountLabel}`, exact: true })
      .waitFor({ state: 'visible', timeout: 10_000 })
    const runtimeAfterCommit = await page.evaluate(
      (tabId) => window.cclinkStudio.browser.getRuntimeDiagnostics(tabId),
      popup.tabId,
    )
    assert(runtimeAfterCommit.profileId === runtimeBeforeSave.profileId, 'commit changed Profile')
    assert(
      runtimeAfterCommit.visibleUrl === runtimeBeforeSave.visibleUrl,
      'commit replaced the logged-in page',
    )
    assert(
      runtimeAfterCommit.session?.likelyAuthCookies.some(
        (cookie) => cookie.name === 'cclink_auth_marker',
      ),
      'commit removed the login cookie',
    )
    assert(
      (await popupPage.evaluate(() => window.__cclinkAccountSaveInstance)) === pageInstanceMarker,
      'commit replaced the embedded page instance',
    )
    const savedProjection = await page.evaluate(async (tabId) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
      return tab
        ? {
            profileId: tab.browserProfile ?? null,
            accountId: tab.webResourceRef?.accountId ?? null,
            draftId: tab.webResourceDraftRef?.draftId ?? null,
          }
        : null
    }, popup.tabId)
    assert(savedProjection?.profileId === draftBrowser.profileId, 'saved Tab changed Profile')
    assert(savedProjection?.accountId, 'saved Tab has no account binding')
    assert(!savedProjection?.draftId, 'saved Tab still has a draft binding')
    await waitForAsyncFunction(
      page,
      async (tabId) => {
        const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
        return runtime.viewState?.zoomMode === 'fit' && runtime.viewState.zoomFactor >= 0.99
      },
      popup.tabId,
      { timeout: 10_000 },
    )
    // Wait for the actual opener to be destroyed before checking the adopted page.
    const sourceTab = page.locator(`[data-workbench-tab-id="${draftBrowser.tabId}"]`)
    await sourceTab.hover()
    await Promise.all([
      sourcePage.waitForEvent('close', { timeout: 10_000 }),
      sourceTab.locator('.tab-close').click(),
    ])
    assert(
      (await popupPage.evaluate(() => window.__cclinkAccountSaveInstance)) === pageInstanceMarker,
      'closing the source tab closed or reloaded its adopted popup',
    )
    assert(
      await page.evaluate(async (tabId) => {
        const { closeTabWithDraftPolicy } = await import('/src/utils/close-tab.ts')
        return closeTabWithDraftPolicy(tabId)
      }, popup.tabId),
      'shared login popup did not close cleanly',
    )

    const primaryRow = () => page.locator('.web-resource-row', { hasText: accountLabel })
    const accountAlreadyExists = await page.evaluate(async (label) => {
      const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
      const result = await window.cclinkStudio.webResources.getSnapshot({
        workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
      })
      return (
        result.success &&
        result.data.accounts.some((account) => account.label === label && !account.archivedAt)
      )
    }, accountLabel)
    if (!accountAlreadyExists) {
      await page.getByRole('button', { name: '添加网站与账号' }).click()
      await showBrowserToolbar(page)
      assert(
        (await page.locator('.web-resources-form:not(.web-resources-import-form)').count()) === 0,
        'adding a website account opened a sidebar form',
      )
      const accountFixtureUrl = `${webFixtureOrigin}/cclink-web-affairs-smoke`
      await page.locator('.url-input').fill(accountFixtureUrl)
      await page.locator('.url-input').press('Enter')
      await waitForAsyncFunction(
        page,
        async (expectedUrl) => {
          const { useTabStore } = await import('/src/stores/tab-store.ts')
          const tabId = useTabStore.getState().activeTabId
          if (!tabId) return false
          const diagnostic = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
          return diagnostic.visibleUrl === expectedUrl
        },
        accountFixtureUrl,
        { timeout: 10_000 },
      )
      await waitForAsyncFunction(
        page,
        async (expectedUrl) => {
          const [{ useTabStore }, { useBrowserStore }] = await Promise.all([
            import('/src/stores/tab-store.ts'),
            import('/src/stores/browser-store.ts'),
          ])
          const tabId = useTabStore.getState().activeTabId
          if (!tabId) return false
          const state = useBrowserStore.getState().tabs[tabId]
          return [state?.url, state?.urlInput].some((value) => value === expectedUrl)
        },
        accountFixtureUrl,
        { timeout: 10_000 },
      )
      await page.waitForFunction(
        (expectedUrl) => document.querySelector('.url-input')?.value === expectedUrl,
        accountFixtureUrl,
        { timeout: 10_000 },
      )
      await showBrowserToolbar(page)
      await page.getByRole('button', { name: '保存账号和登录状态' }).click()
      const accountNameInput = page.getByLabel('账号手机号或平台用户名')
      await accountNameInput.fill('')
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await page
        .getByText('请输入账号显示名称', { exact: true })
        .waitFor({ state: 'visible', timeout: 5_000 })
      assert(
        (await primaryRow().count()) === 0,
        'empty account name unexpectedly created a project resource',
      )
      await accountNameInput.fill(accountLabel)
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await waitForAsyncFunction(
        page,
        async (label) => {
          const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
          const result = await window.cclinkStudio.webResources.getSnapshot({
            workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
          })
          return (
            result.success &&
            result.data.accounts.some((account) => account.label === label && !account.archivedAt)
          )
        },
        accountLabel,
        { timeout: 30_000 },
      )
      await waitForAsyncFunction(
        page,
        async () => {
          const { useTabStore } = await import('/src/stores/tab-store.ts')
          const tabId = useTabStore.getState().activeTabId
          if (!tabId) return false
          const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
          return runtime.viewState?.zoomMode === 'fit' && runtime.viewState.zoomFactor >= 0.99
        },
        undefined,
        { timeout: 10_000 },
      )
    }

    await clickByTitle(page, '文件')
    await ensureActivityPanel(page, 'operations', '网站与账号')
    await primaryRow().waitFor({ state: 'visible', timeout: 10_000 })
    const rowText = await primaryRow().innerText()
    assert(rowText.includes(accountLabel), 'saved account label is not visible')
    await primaryRow()
      .locator('.web-resource-row-open')
      .evaluate((element) => element.click())
    await showBrowserToolbar(page)
    const activeBrowserTabId = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      return useTabStore.getState().activeTabId
    })
    assert(activeBrowserTabId, 'saved account Browser Tab is not active')
    // The floating options menu detaches the native View. Measure the live page first.
    const waitForAttached = async () => {
      await waitForAsyncFunction(
        page,
        async (id) => (await window.cclinkStudio.browser.getActiveViewId()) === id,
        activeBrowserTabId,
      )
    }
    await waitForAttached()
    // The renderer toolbar can appear before the native View paints its first frame.
    const baselineCaptureHandle = await waitForAsyncFunction(
      page,
      async (tabId) => window.cclinkStudio.browser.capturePage(tabId),
      activeBrowserTabId,
      { timeout: 10_000 },
    )
    const baselineCapture = readPngDimensions(await baselineCaptureHandle.jsonValue())
    await baselineCaptureHandle.dispose()
    const baselineWorkbenchWidth = await page
      .locator('.workbench-content')
      .evaluate((element) => element.getBoundingClientRect().width)
    await page.evaluate(async () => {
      const { useSettingsStore } = await import('/src/stores/settings-store.ts')
      await useSettingsStore.getState().updateSettings({ appZoomLevel: -5 })
    })
    await page.waitForFunction(
      (previousWidth) =>
        document.querySelector('.workbench-content')?.getBoundingClientRect().width >
        previousWidth * 2,
      baselineWorkbenchWidth,
      { timeout: 10_000 },
    )
    const waitForPageWidth = async (restoring) => {
      const result = await waitForAsyncFunction(
        page,
        async ({ id, baseline, restoring }) => {
          const data = await window.cclinkStudio.browser.capturePage(id)
          if (!data?.startsWith('data:image/png;base64,')) return false
          const header = atob(data.split(',')[1].slice(0, 32))
          if (header.length < 24) return false
          const width = new DataView(
            Uint8Array.from(header, (c) => c.charCodeAt(0)).buffer,
          ).getUint32(16)
          return restoring ? Math.abs(width - baseline) <= 4 : width > baseline
        },
        { id: activeBrowserTabId, baseline: baselineCapture.width, restoring },
        { timeout: 10_000 },
      )
      await result.dispose()
    }
    await waitForPageWidth(false)
    await page.evaluate(async () => {
      const { useSettingsStore } = await import('/src/stores/settings-store.ts')
      await useSettingsStore.getState().updateSettings({ appZoomLevel: 0 })
    })
    await page.waitForFunction(
      (previousWidth) =>
        Math.abs(
          (document.querySelector('.workbench-content')?.getBoundingClientRect().width ?? 0) -
            previousWidth,
        ) <= 2,
      baselineWorkbenchWidth,
      { timeout: 10_000 },
    )
    await waitForPageWidth(true)
    const more = page.getByRole('button', { name: '更多浏览器操作', exact: true })
    const zoomInput = page.getByLabel('浏览器缩放百分比')
    const fitButton = page
      .locator('.browser-options-panel')
      .getByRole('button', { name: '适应宽度' })
    const closeOptions = async () => {
      await page.getByRole('button', { name: '关闭浏览器选项', exact: true }).click()
      await waitForAttached()
    }
    await more.click()
    await zoomInput.waitFor({ state: 'visible', timeout: 10_000 })
    const zoomGroup = page.getByRole('group', { name: '网页缩放', exact: true })
    const fitZoomGroupBounds = await zoomGroup.boundingBox()
    assert(fitZoomGroupBounds, 'fit zoom controls have no visible bounds')
    await zoomInput.fill('125')
    await zoomInput.press('Enter')
    await waitForAsyncFunction(
      page,
      async (id) => {
        const { viewState } = await window.cclinkStudio.browser.getRuntimeDiagnostics(id)
        return viewState?.zoomMode === 'manual' && Math.abs(viewState.zoomFactor - 1.25) < 0.001
      },
      activeBrowserTabId,
      { timeout: 10_000 },
    )
    const manualZoomGroupBounds = await zoomGroup.boundingBox()
    assert(manualZoomGroupBounds, 'manual zoom controls have no visible bounds')
    assert(
      Math.abs(manualZoomGroupBounds.x - fitZoomGroupBounds.x) <= 1 &&
        Math.abs(manualZoomGroupBounds.width - fitZoomGroupBounds.width) <= 1,
      'zoom controls shifted horizontally when fit mode changed to manual mode',
    )
    const applyFit = async () => {
      await fitButton.click()
      await closeOptions()
      await waitForAsyncFunction(
        page,
        async () => {
          const state = await window.cclinkStudio.browser.getViewState()
          return state?.zoomMode === 'fit' && state.zoomFactor >= 0.99
        },
        undefined,
        { timeout: 10_000 },
      )
      await more.click()
      await page
        .getByRole('button', { name: '适应宽度', exact: true, pressed: true })
        .waitFor({ state: 'visible', timeout: 10_000 })
    }
    await applyFit()
    await waitForAsyncFunction(
      page,
      async (id) => {
        const { viewState: state } = await window.cclinkStudio.browser.getRuntimeDiagnostics(id)
        const input = document.querySelector('.zoom-percent-input')
        // Main can acknowledge fit mode before React applies its new input value.
        // Filling during that render resets selection and appends "30" to "100".
        return (
          state?.zoomMode === 'fit' &&
          input?.value === String(Math.round(state.zoomFactor * 100)) &&
          document
            .querySelector('.browser-options-panel button[aria-label="适应宽度"]')
            ?.getAttribute('aria-pressed') === 'true'
        )
      },
      activeBrowserTabId,
      { timeout: 10_000 },
    )
    await zoomInput.fill('30')
    await zoomInput.press('Enter')
    await closeOptions()
    await waitForAsyncFunction(
      page,
      async () => {
        const viewState = await window.cclinkStudio.browser.getViewState()
        return viewState?.zoomMode === 'manual' && Math.abs(viewState.zoomFactor - 0.3) < 0.001
      },
      undefined,
      { timeout: 10_000 },
    )
    const reloadTarget = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const tabId = useTabStore.getState().activeTabId
      if (!tabId) throw new Error('no active Browser Tab for fit-width reload regression')
      const before = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
      await window.cclinkStudio.browser.reload(tabId)
      return {
        tabId,
        id: before.webContentsId,
        url: before.visibleUrl,
        generation: before.fitWidth?.documentGeneration ?? 0,
      }
    })
    await waitForAsyncFunction(
      page,
      async ({ tabId, id, url, generation }) => {
        const diagnostic = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
        // Reload is a document change. In passive browsing there is no Playwright claim.
        return (
          diagnostic.webContentsId === id &&
          diagnostic.visibleUrl === url &&
          diagnostic.fitWidth?.documentGeneration > generation &&
          diagnostic.automationConnection?.mode === 'on-demand' &&
          diagnostic.playwrightTabId === null
        )
      },
      reloadTarget,
      { timeout: 10_000 },
    )
    await more.click()
    await applyFit()
    await closeOptions()
    const accountBeforeHistory = await page.evaluate(async (tabId) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
      const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
      return {
        profileId: tab?.browserProfile ?? null,
        accountId: tab?.webResourceRef?.accountId ?? null,
        url: runtime.visibleUrl,
      }
    }, activeBrowserTabId)
    await ensureActivityPanel(page, 'browser', '浏览器')
    const historySourceByTitle = page.locator(
      `.browser-sidebar-history-list .browser-sidebar-row-main[title="${webFixtureOrigin}/login-popup-source"]`,
    )
    await historySourceByTitle.first().waitFor({ state: 'visible', timeout: 10_000 })
    await historySourceByTitle.first().click()
    // Saving the ordinary draft makes this account the project's default for the site.
    const waitForSavedSiteTab = async (expectedUrl, sourceTabId) => {
      const opened = await waitForAsyncFunction(
        page,
        async ({ expectedUrl, sourceTabId, accountTabId, accountId, profileId }) => {
          const { useTabStore } = await import('/src/stores/tab-store.ts')
          const { tabs, activeTabId } = useTabStore.getState()
          const tab = tabs.find((item) => item.id === activeTabId)
          if (
            tab?.type !== 'browser' ||
            tab.id === sourceTabId ||
            tab.id === accountTabId ||
            tab.initialUrl !== expectedUrl ||
            tab.browserProfile !== profileId ||
            tab.webResourceRef?.accountId !== accountId ||
            tab.webResourceDraftRef
          )
            return null
          const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tab.id)
          return runtime.visibleUrl === expectedUrl &&
            runtime.profileId === profileId &&
            runtime.session?.likelyAuthCookies.some(
              (cookie) => cookie.name === 'cclink_auth_marker',
            )
            ? tab.id
            : null
        },
        {
          expectedUrl,
          sourceTabId,
          accountTabId: activeBrowserTabId,
          accountId: savedProjection.accountId,
          profileId: savedProjection.profileId,
        },
        { timeout: 10_000 },
      )
      const id = await opened.jsonValue()
      await opened.dispose()
      return id
    }
    const historyTabId = await waitForSavedSiteTab(
      webFixtureOrigin + '/login-popup-source',
      activeBrowserTabId,
    )
    const accountAfterHistory = await page.evaluate(async (tabId) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
      const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)
      return {
        profileId: tab?.browserProfile ?? null,
        accountId: tab?.webResourceRef?.accountId ?? null,
        url: runtime.visibleUrl,
      }
    }, activeBrowserTabId)
    assert(
      accountAfterHistory.profileId === accountBeforeHistory.profileId &&
        accountAfterHistory.accountId === accountBeforeHistory.accountId &&
        accountAfterHistory.url === accountBeforeHistory.url,
      'history entry mutated the existing saved account Tab',
    )
    await page.evaluate(async (tabId) => {
      const { closeTabWithDraftPolicy } = await import('/src/utils/close-tab.ts')
      await closeTabWithDraftPolicy(tabId)
    }, historyTabId)
    await ensureActivityPanel(page, 'browser', '浏览器')

    const markdownLinkEditorTabId = await page.evaluate(async (fixtureOrigin) => {
      const [{ useTabStore }, { useWorkspaceStore }] = await Promise.all([
        import('/src/stores/tab-store.ts'),
        import('/src/stores/workspace-store.ts'),
      ])
      useTabStore.getState().openTab({
        type: 'editor',
        title: 'Markdown 链接验收.md',
        icon: '📄',
        initialContent: `[打开 Markdown 测试页](${fixtureOrigin}/markdown-link-target)`,
        workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
        forceNew: true,
      })
      return useTabStore.getState().activeTabId
    }, webFixtureOrigin)
    assert(markdownLinkEditorTabId, 'Markdown link fixture editor did not open')
    const markdownLink = page.locator('.markdown-editor-wrapper .tiptap a', {
      hasText: '打开 Markdown 测试页',
    })
    await markdownLink.waitFor({ state: 'visible', timeout: 10_000 })
    await markdownLink.click()
    const markdownBrowserTabId = await waitForSavedSiteTab(
      webFixtureOrigin + '/markdown-link-target',
      markdownLinkEditorTabId,
    )
    await page.evaluate(
      async ({ browserTabId, editorTabId }) => {
        const [{ closeTabWithDraftPolicy }, { useTabStore }] = await Promise.all([
          import('/src/utils/close-tab.ts'),
          import('/src/stores/tab-store.ts'),
        ])
        await closeTabWithDraftPolicy(browserTabId)
        useTabStore.getState().closeTab(editorTabId)
      },
      { browserTabId: markdownBrowserTabId, editorTabId: markdownLinkEditorTabId },
    )

    const tabCountBeforeDraft = await page.locator('.tab').count()
    await createTabFromToolbar(page, 'Markdown 草稿')
    await page.locator('.markdown-editor-wrapper').waitFor({ state: 'visible', timeout: 10_000 })
    const tabCountWithDraft = await page.locator('.tab').count()
    assert(tabCountWithDraft === tabCountBeforeDraft + 1, 'draft tab did not open')
    await ensureActivityPanel(page, 'operations', '网站与账号')
    await primaryRow()
      .locator('.web-resource-row-open')
      .evaluate((element) => element.click())
    await showBrowserToolbar(page)
    assert(
      (await page.locator('.tab').count()) === tabCountWithDraft,
      'reopening one website account created a duplicate Browser Tab',
    )

    await ensureActivityPanel(page, 'operations', '网站与账号')
    const matrixName = 'UI Smoke Matrix'
    const matrixRow = () => page.locator('.web-resource-group-row', { hasText: matrixName })
    if ((await matrixRow().count()) === 0) {
      await page.getByRole('button', { name: '新建矩阵' }).click()
      const matrixForm = page.locator('.web-resources-form', { hasText: '新建运营矩阵' })
      await matrixForm.getByLabel('矩阵名称').fill(matrixName)
      await matrixForm
        .locator('label', { hasText: accountLabel })
        .locator('input[type="checkbox"]')
        .check()
      await matrixForm.getByRole('button', { name: '保存', exact: true }).click()
    }
    await matrixRow().waitFor({ state: 'visible', timeout: 10_000 })

    const globalIdentity = await page.evaluate(async (label) => {
      const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
      const snapshot = await window.cclinkStudio.webResources.getSnapshot({
        workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
      })
      if (!snapshot.success) throw new Error(snapshot.error.message)
      const account = snapshot.data.accounts.find(
        (item) => item.label === label && !item.archivedAt,
      )
      if (!account) throw new Error('global smoke account missing')
      return { accountId: account.id, browserProfileId: account.browserProfileId }
    }, accountLabel)
    const secondProjectPath = join(workspaceFixtureRoot, 'project-b')
    await mkdir(secondProjectPath, { recursive: true })
    await writeFile(join(secondProjectPath, 'README.md'), '# UI Smoke Project B\n', 'utf8')
    try {
      const openedSecond = await page.evaluate(async (workspacePath) => {
        const { useFsStore } = await import('/src/stores/fs-store.ts')
        const opened = await useFsStore.getState().openRecentWorkspace(workspacePath)
        const state = useFsStore.getState()
        return { opened, error: state.error, workspacePath: state.workspacePath }
      }, secondProjectPath)
      assert(
        openedSecond.opened,
        `second smoke project could not be opened: ${JSON.stringify(openedSecond)}`,
      )
      await ensureActivityPanel(page, 'operations', '网站与账号')
      await primaryRow().waitFor({ state: 'visible', timeout: 10_000 })
      await matrixRow().waitFor({ state: 'visible', timeout: 10_000 })
      await primaryRow()
        .locator('.web-resource-row-open')
        .evaluate((element) => element.click())
      await showBrowserToolbar(page)
      const secondProjection = await page.evaluate(async () => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const state = useTabStore.getState()
        const tab = state.tabs.find((item) => item.id === state.activeTabId)
        return {
          accountId: tab?.webResourceRef?.accountId,
          browserProfileId: tab?.browserProfile,
          workspacePath: tab?.workspaceRef?.kind === 'local' ? tab.workspaceRef.path : null,
        }
      })
      assert(
        secondProjection.accountId === globalIdentity.accountId &&
          secondProjection.browserProfileId === globalIdentity.browserProfileId &&
          secondProjection.workspacePath === secondProjectPath,
        'second project did not create its own Tab projection over the same global profile',
      )
    } finally {
      await page.evaluate(async (workspacePath) => {
        const { useFsStore } = await import('/src/stores/fs-store.ts')
        return useFsStore.getState().openRecentWorkspace(workspacePath)
      }, rootDir)
      await ensureActivityPanel(page, 'operations', '网站与账号')
    }

    // The old workspace can still flush project metadata during shutdown.
    await browser.close()
    await rm(secondProjectPath, { recursive: true, force: true, maxRetries: 4 })
    browser = await launch()
    page = browser.page
    await page.setViewportSize({ width: 1440, height: 920 })
    await page.waitForLoadState('domcontentloaded')
    await page.waitForSelector('.main-window', { timeout: uiReadyTimeoutMs })
    await ensureActivityPanel(page, 'operations', '网站与账号')
    await primaryRow().waitFor({ state: 'visible', timeout: 10_000 })
    await primaryRow()
      .locator('.web-resource-row-open')
      .evaluate((element) => element.click())
    await waitForAsyncFunction(
      page,
      async ({ accountId, profileId }) => {
        // The click starts an async account open; do not capture the previously
        // active Tab and then poll that stale identity for the entire timeout.
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const state = useTabStore.getState()
        const tab = state.tabs.find((item) => item.id === state.activeTabId)
        if (tab?.webResourceRef?.accountId !== accountId) return false
        const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(tab.id)
        return (
          runtime.profileId === profileId &&
          runtime.session?.likelyAuthCookies.some((cookie) => cookie.name === 'cclink_auth_marker')
        )
      },
      {
        accountId: globalIdentity.accountId,
        profileId: globalIdentity.browserProfileId,
      },
      { timeout: 10_000 },
    )
    return 'ordinary Browser login is saved in place without a Profile switch; the website-account icon, cross-project reuse, restart login persistence, and the open account Tab required by affair reuse are verified'
  })

  await runCheck(
    webAffairPersistenceCheck,
    async () => {
      await clickByTitle(page, '网页事务')
      await page.waitForTimeout(200)
      assert(
        (await page.locator('.sidebar-header-title').innerText()) === '历史网页事务',
        'web affairs panel missing',
      )

      const affairTitle = `UI Smoke Web Affair Global v3 ${Date.now()}`
      const affairRow = () => page.locator('.web-affair-row', { hasText: affairTitle })
      if ((await affairRow().count()) === 0) {
        await restoreLegacyDraft(page)
        assert(
          (await page.locator('.web-affairs-form').count()) === 0,
          'transaction creation form leaked into the sidebar',
        )
        await page.locator('.web-affair-draft-tab').waitFor({ state: 'visible', timeout: 10_000 })
        const form = page.locator('.web-affair-draft-form')
        await form.waitFor({ state: 'visible', timeout: 10_000 })
        await form.getByLabel('事务名称').fill(affairTitle)
        await form.getByLabel('最终目标').fill('验证事务列表、流程、节点详情和重启恢复')
        await selectSmokeBusinessSubject(form)
        const account = form.locator('.web-affairs-account-choice', { hasText: 'UI Smoke Account' })
        await account.first().waitFor({ state: 'visible', timeout: 10_000 })
        await account.first().locator('input').check()
        const matrix = form.locator('label', { hasText: 'UI Smoke Matrix' })
        await matrix.waitFor({ state: 'visible', timeout: 10_000 })
        await matrix.locator('input[type="checkbox"]').check()
        await form.getByRole('button', { name: '创建事务' }).click()
      } else {
        await affairRow().click()
      }

      await page.locator('.web-affair-tab').waitFor({ state: 'visible', timeout: uiReadyTimeoutMs })
      const tabText = await page.locator('.web-affair-tab').innerText()
      assert(tabText.includes('相关资源'), 'affair resources section missing')
      assert(tabText.includes('整体流程'), 'affair flow section missing')
      assert(tabText.includes('节点办理情况'), 'affair node detail section missing')
      assert(
        tabText.includes('运营矩阵快照') && tabText.includes('UI Smoke Matrix'),
        'affair did not preserve the selected global matrix binding snapshot',
      )
      assert(
        (await page.locator('.web-affair-flow-step').count()) === 5,
        'expected five flow nodes',
      )

      const firstNode = page.locator('.web-affair-flow-step button').first()
      const secondNode = page.locator('.web-affair-flow-step button').nth(1)
      if (!(await firstNode.evaluate((element) => element.classList.contains('completed')))) {
        await firstNode.click()
        await page.getByLabel('更新办理状态').selectOption('completed')
        await page.getByLabel(/结果或卡点说明/).fill('UI smoke 已核对第一节点')
        await page.getByRole('button', { name: '保存节点进度' }).click()
        await page.waitForFunction(() =>
          document.querySelector('.web-affair-flow-step button')?.classList.contains('completed'),
        )
      }
      assert(
        await secondNode.evaluate((element) => element.classList.contains('ready')),
        'completing the first node did not unlock the second node',
      )

      await browser.close()
      browser = await launch()
      page = browser.page
      await page.setViewportSize({ width: 1440, height: 920 })
      await page.waitForLoadState('domcontentloaded')
      await page.waitForSelector('.main-window', { timeout: uiReadyTimeoutMs })
      await page.locator('.web-affair-tab', { hasText: affairTitle }).waitFor({
        state: 'visible',
        timeout: 10_000,
      })
      if ((await page.locator('.sidebar-header-title', { hasText: '网页事务' }).count()) === 0) {
        await clickByTitle(page, '网页事务')
      }
      await affairRow().waitFor({ state: 'visible', timeout: 10_000 })
      return 'five-node affair, progress transition, and app restart persistence verified'
    },
    { dependsOn: [globalWebResourcesCheck] },
  )

  await runCheck(
    'web affair exposes A2-A4 handoff, wait, template, and flow-diff controls',
    async () => {
      const affairSidebarTitle = page.locator('.sidebar-header-title', { hasText: '网页事务' })
      if (
        (await affairSidebarTitle.count()) === 0 ||
        !(await affairSidebarTitle.first().isVisible())
      ) {
        await clickByTitle(page, '网页事务')
      }
      const affairTitle = 'UI Smoke Agent Affair Project v2'
      const affairRow = () => page.locator('.web-affair-row', { hasText: affairTitle })
      if ((await affairRow().count()) === 0) {
        await restoreLegacyDraft(page)
        assert(
          (await page.locator('.web-affairs-form').count()) === 0,
          'transaction creation form leaked into the sidebar',
        )
        await page.locator('.web-affair-draft-tab').waitFor({ state: 'visible', timeout: 10_000 })
        const form = page.locator('.web-affair-draft-form')
        await form.getByLabel('事务名称').fill(affairTitle)
        await form.getByLabel('最终目标').fill('验证 AI 交接、外部等待、模板和动态流程入口')
        await selectSmokeBusinessSubject(form)
        const account = form.locator('.web-affairs-account-choice', { hasText: 'UI Smoke Account' })
        await account.first().locator('input').check()
        await form.getByLabel('业务模板（可选）').selectOption('generic-web-affair@1')
        await form.getByRole('button', { name: '创建事务' }).click()
      } else {
        await affairRow().click()
      }

      await page.locator('.web-affair-tab', { hasText: affairTitle }).waitFor({ timeout: 10_000 })
      assert(
        (await page.locator('.web-affair-flow-step').count()) === 6,
        'template did not create six nodes',
      )

      await page.evaluate(async (title) => {
        const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
        const snapshot = await window.cclinkStudio.webAffairs.getSnapshot({
          workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
        })
        if (!snapshot.success) throw new Error(snapshot.error.message)
        let affair = snapshot.data.affairs.find((item) => item.title === title)
        if (!affair) throw new Error('smoke affair missing')
        for (const node of affair.flow.nodes.slice(0, 2)) {
          if (node.status === 'completed') continue
          const updated = await window.cclinkStudio.webAffairs.updateNode({
            workspaceRef: affair.workspaceRef,
            affairId: affair.id,
            nodeId: node.id,
            status: 'completed',
            resultNote: `Smoke 已完成 ${node.title}`,
          })
          if (!updated.success) throw new Error(updated.error.message)
          affair = updated.data
        }
      }, affairTitle)

      const webFormNode = page.locator('.web-affair-flow-step button.ready', {
        has: page.locator('strong', { hasText: '填写网页表单' }),
      })
      await webFormNode.waitFor({ timeout: 10_000 })
      await webFormNode.click()
      const startAiButton = page.getByRole('button', { name: '交给 AI', exact: true })
      await startAiButton.waitFor({ timeout: 10_000 })
      await startAiButton.click()
      const preflight = page.locator('.web-affair-confirm-card', { hasText: '执行前账号核验' })
      await preflight.waitFor({ timeout: 10_000 })
      const confirmAiButton = preflight.getByRole('button', {
        name: '确认并交给 AI',
        exact: true,
      })
      assert(
        await confirmAiButton.isDisabled(),
        'AI account invocation skipped the explicit login and principal confirmation',
      )
      await preflight.getByRole('checkbox').check()
      assert(
        await confirmAiButton.isEnabled(),
        'confirmed account preflight did not enable the Agent handoff',
      )
      await preflight.getByRole('button', { name: '取消', exact: true }).click()

      const tabCountBeforeResourceLaunch = await page.locator('.tab').count()
      await page
        .locator('.web-affair-resource-card', { hasText: '账号与登录环境' })
        .getByRole('button', { name: /UI Smoke Account/ })
        .click()
      await showBrowserToolbar(page)
      assert(
        (await page.locator('.web-resource-detail').count()) === 0,
        'affair resource opened a detail tab instead of the Browser Tab',
      )
      assert(
        (await page.locator('.tab').count()) === tabCountBeforeResourceLaunch,
        'affair resource did not reuse the existing website account Browser Tab',
      )
      await page.locator('.tab', { hasText: affairTitle }).last().click()
      await page.locator('.web-affair-tab', { hasText: affairTitle }).waitFor({ timeout: 10_000 })

      await page
        .locator('.web-affair-flow-step button', {
          has: page.locator('strong', { hasText: '等待外部审核' }),
        })
        .click()
      await page.getByText('外部等待与重新检查', { exact: true }).waitFor({ timeout: 10_000 })
      assert(
        await page.getByText('最终确认卡固定展示', { exact: true }).isVisible(),
        'final confirmation card missing',
      )

      await page.getByRole('button', { name: '编辑未执行流程' }).click()
      assert(
        (await page.locator('.web-affair-flow-editor-row').count()) === 6,
        'flow editor missing nodes',
      )
      await page
        .locator('.web-affair-flow-editor-actions')
        .getByRole('button', { name: '取消' })
        .click()

      await page.evaluate(async (title) => {
        const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
        const snapshot = await window.cclinkStudio.webAffairs.getSnapshot({
          workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef,
        })
        if (!snapshot.success) throw new Error(snapshot.error.message)
        const affair = snapshot.data.affairs.find((item) => item.title === title)
        if (!affair) throw new Error('smoke affair missing')
        const result = await window.cclinkStudio.webAffairs.proposeFlowDiff({
          workspaceRef: affair.workspaceRef,
          affairId: affair.id,
          baseVersion: affair.flow.version,
          reason: 'Smoke 页面要求补充一次身份核验',
          operations: [
            {
              kind: 'add-node',
              tempId: 'smoke-extra-check',
              title: '补充身份核验',
              nodeType: 'human-task',
              executor: 'user',
            },
            {
              kind: 'add-edge',
              fromNodeId: affair.flow.nodes[0].id,
              toNodeId: 'smoke-extra-check',
            },
          ],
          impacts: ['新增人工核验步骤'],
          proposedBy: 'ai',
        })
        if (!result.success) throw new Error(result.error.message)
      }, affairTitle)
      const proposal = page.locator('.web-affair-proposals', {
        hasText: 'Smoke 页面要求补充一次身份核验',
      })
      await proposal.waitFor({ timeout: 10_000 })
      await proposal.getByRole('button', { name: '拒绝' }).click()
      await proposal.waitFor({ state: 'detached', timeout: 10_000 })
      return 'AI account preflight, manual account handoff, A3 wait, and A4 flow controls verified'
    },
    { dependsOn: [globalWebResourcesCheck, webAffairPersistenceCheck] },
  )

  await runCheck('settings page opens and searches locally', async () => {
    await openStudioSettings(page)
    await page.waitForSelector('.settings-page', { timeout: 10_000 })
    await page.locator('.settings-search input').waitFor({ state: 'visible' })
    await page.locator('.settings-search input').fill('agent')
    const agentSearchResult = page.locator('.settings-search-result', { hasText: 'Agent 与模型' })
    await agentSearchResult.waitFor({ state: 'visible', timeout: 10_000 })
    await agentSearchResult.click()
    await page.getByRole('heading', { name: 'Agent 与模型', exact: true }).waitFor()
    await page.getByRole('heading', { name: '内置 Claude Code', exact: true }).waitFor()
    await page.locator('details.mc-adv-box summary', { hasText: '其他预设与自定义接口' }).click()
    assert(
      await page
        .getByText('当前 Claude Code 仅支持 Anthropic 兼容接口。', { exact: true })
        .isVisible(),
      'Claude API compatibility explanation is missing',
    )
    assert(
      (await page.getByRole('option', { name: /OpenAI Compatible/ }).count()) === 0,
      'unsupported API format option is still rendered',
    )
    const providerOptions = await page.getByLabel('模型服务商').locator('option').allTextContents()
    assert(!providerOptions.includes('OpenAI'), 'unsupported OpenAI provider is still rendered')

    await page.getByRole('button', { name: '更新', exact: true }).click()
    await page.getByRole('heading', { name: '更新', exact: true }).waitFor({ timeout: 10_000 })
    const updateTrack = page.locator('.settings-section select')
    assert((await updateTrack.count()) === 1, 'update track selector missing')
    await updateTrack.selectOption('beta')
    await page.getByText('测试风险', { exact: true }).waitFor({ timeout: 10_000 })

    await page.locator('[title="检查和下载 CCLink Studio 更新"]').click()
    const updatePanel = page.locator('.update-panel')
    await updatePanel.waitFor({ state: 'visible', timeout: 10_000 })
    assert(
      (await updatePanel.innerText()).includes('测试通道'),
      'update panel track did not refresh',
    )
    await updatePanel.locator('.update-panel-header button[title="关闭"]').click()
    await updateTrack.selectOption('stable')
    await returnToWorkbench(page)
    return 'settings search, truthful Agent API options, and stable/beta update track projection'
  })

  await runCheck('direct create actions open editor, browser, and terminal tabs', async () => {
    const initialEditorCount = await page.locator('.tab-title', { hasText: '未命名.md' }).count()
    await createTabFromToolbar(page, 'Markdown 草稿')
    await page.waitForFunction(
      (count) =>
        Array.from(document.querySelectorAll('.tab-title')).filter((node) =>
          node.textContent?.includes('未命名.md'),
        ).length > count,
      initialEditorCount,
      { timeout: 10_000 },
    )
    assert(await page.locator('.markdown-editor-wrapper').count(), 'markdown editor did not open')

    // Use a distinct loopback hostname so only the seeded draft can supply this site's login.
    const recentUrl = `${webFixtureOrigin.replace('127.0.0.1', 'localhost')}/new-tab-recent`
    const seededBrowserTabId = await page.evaluate(async (initialUrl) => {
      const [{ openDefaultBrowserTab }, { useWorkspaceStore }] = await Promise.all([
        import('/src/features/web-resources/open-default-browser-tab.ts'),
        import('/src/stores/workspace-store.ts'),
      ])
      const result = await openDefaultBrowserTab(useWorkspaceStore.getState().activeWorkspaceRef, {
        title: '最近访问测试页',
        initialUrl,
      })
      return result.tabId
    }, recentUrl)
    assert(seededBrowserTabId, 'recent browser fixture did not become active')
    await waitForAsyncFunction(
      page,
      async (tabId) => (await window.cclinkStudio.browser.getActiveViewId()) === tabId,
      seededBrowserTabId,
      { timeout: 10_000 },
    )
    await waitForAsyncFunction(
      page,
      async (tabId) =>
        (await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)).visibleUrl?.endsWith(
          '/new-tab-recent',
        ),
      seededBrowserTabId,
      { timeout: 10_000 },
    )
    await waitForAsyncFunction(
      page,
      async (url) =>
        (await window.cclinkStudio.browser.listHistory(20)).some((entry) => entry.url === url),
      recentUrl,
      { timeout: 10_000 },
    )

    const initialBrowserCount = await page.locator('.tab-title', { hasText: '浏览器' }).count()
    await createFromTabMenu(page, '网页')
    await page.waitForFunction(
      (count) =>
        Array.from(document.querySelectorAll('.tab-title')).filter((node) =>
          node.textContent?.includes('浏览器'),
        ).length > count,
      initialBrowserCount,
      { timeout: 10_000 },
    )

    const blankBrowserTabId = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const state = useTabStore.getState()
      const active = state.tabs.find((tab) => tab.id === state.activeTabId)
      return active?.type === 'browser' ? active.id : null
    })
    assert(blankBrowserTabId, 'new browser tab did not become active')
    await waitForAsyncFunction(
      page,
      async () => (await window.cclinkStudio.browser.getActiveViewId()) === null,
      undefined,
      { timeout: 10_000 },
    )
    const recentPage = page.locator('.browser-new-tab')
    await recentPage.waitFor({ state: 'visible', timeout: 10_000 })
    assert(
      (await recentPage.innerText()).includes('已保存账号') &&
        (await recentPage.innerText()).includes('添加账号'),
      'new browser tab did not include the saved-account surface',
    )
    assert(
      (await page.getByRole('button', { name: 'Studio 设置', exact: true }).count()) === 1,
      'settings entry for website accounts is missing',
    )
    await page.waitForFunction(
      () => !document.querySelector('.browser-new-tab-empty')?.textContent?.includes('正在加载'),
      undefined,
      { timeout: 10_000 },
    )
    const recentCards = recentPage.getByLabel('最近访问的网址').locator('.browser-new-tab-card')
    assert((await recentCards.count()) <= 8, 'new tab rendered more than eight recent addresses')
    const renderedRecentUrls = await recentCards.evaluateAll((cards) =>
      cards.map((card) => card.getAttribute('title')),
    )
    const storedRecentUrls = await page.evaluate(async () =>
      (await window.cclinkStudio.browser.listHistory(8)).map((entry) => entry.url),
    )
    assert(
      renderedRecentUrls.includes(recentUrl),
      `new tab omitted the seeded recent address: ${JSON.stringify({ renderedRecentUrls, storedRecentUrls })}`,
    )
    // A bare local address must reach the HTTP fixture through the real address bar.
    await page.locator('.url-input').fill(recentUrl.replace(/^http:\/\//, ''))
    await page.locator('.url-input').press('Enter')
    const openedTab = await waitForAsyncFunction(
      page,
      async ({ blankId, seedId }) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const { tabs, activeTabId } = useTabStore.getState()
        const active = tabs.find((tab) => tab.id === activeTabId)
        const seed = tabs.find((tab) => tab.id === seedId)
        if (tabs.some((tab) => tab.id === blankId) || activeTabId === seedId) return null
        if (!seed?.webResourceDraftRef?.draftId || active?.type !== 'browser') return null
        return active.webResourceDraftRef?.draftId === seed.webResourceDraftRef.draftId &&
          active.browserProfile === seed.browserProfile
          ? activeTabId
          : null
      },
      { blankId: blankBrowserTabId, seedId: seededBrowserTabId },
      { timeout: 10_000 },
    )
    const activeBrowserTabId = await openedTab.jsonValue()
    await openedTab.dispose()
    await waitForAsyncFunction(
      page,
      async ({ tabId, url }) => {
        const [{ useBrowserStore }, runtime] = await Promise.all([
          import('/src/stores/browser-store.ts'),
          window.cclinkStudio.browser.getRuntimeDiagnostics(tabId),
        ])
        return (
          runtime.visibleUrl === url &&
          useBrowserStore.getState().tabs[tabId]?.url === url &&
          !useBrowserStore.getState().tabs[tabId]?.navigation &&
          (await window.cclinkStudio.browser.getActiveViewId()) === tabId
        )
      },
      { tabId: activeBrowserTabId, url: recentUrl },
      { timeout: 10_000 },
    ).catch(async (error) => {
      const state = await page.evaluate(async (id) => {
        const { useBrowserStore } = await import('/src/stores/browser-store.ts')
        const runtime = await window.cclinkStudio.browser.getRuntimeDiagnostics(id)
        const tab = useBrowserStore.getState().tabs[id]
        return {
          url: tab?.url,
          visible: runtime.visibleUrl,
          navigation: tab?.navigation,
          active: (await window.cclinkStudio.browser.getActiveViewId()) === id,
        }
      }, activeBrowserTabId)
      throw new Error(error.message + ' ' + JSON.stringify(state))
    })
    await waitForAsyncFunction(
      page,
      async (tabId) => {
        const layout = (await window.cclinkStudio.browser.getRuntimeDiagnostics(tabId)).layout
        return (
          layout !== null &&
          !layout.overlapsProtectedTop &&
          layout.rendererBounds.y >= layout.protectedTop &&
          layout.nativeBounds.y >= layout.nativeProtectedTop
        )
      },
      activeBrowserTabId,
      { timeout: 10_000 },
    )

    await page.getByRole('tab', { selected: true }).waitFor()
    await openBrowserAddressInput(page)
    const navigationFailureUrl = 'http://[::1/navigation-failure'
    await page.locator('.url-input').fill(navigationFailureUrl)
    await page.locator('.url-input').press('Enter')
    await waitForAsyncFunction(
      page,
      async ({ tabId, url }) => {
        const [{ useBrowserStore }, { useTabStore }] = await Promise.all([
          import('/src/stores/browser-store.ts'),
          import('/src/stores/tab-store.ts'),
        ])
        const navigation = useBrowserStore.getState().tabs[tabId]?.navigation
        return (
          useTabStore.getState().activeTabId === tabId &&
          navigation?.targetUrl === url &&
          navigation.status === 'failed'
        )
      },
      { tabId: activeBrowserTabId, url: navigationFailureUrl },
      { timeout: 10_000 },
    )
    await page.getByRole('toolbar', { name: '本页栏' }).waitFor({ state: 'visible' })
    const navigationFailure = page.locator('.browser-navigation-status')
    await navigationFailure.waitFor({ state: 'visible', timeout: 10_000 })
    await navigationFailure
      .getByRole('heading', { name: '无法打开网页' })
      .waitFor({ state: 'visible', timeout: 10_000 })
    assert(
      (await navigationFailure.getByRole('button', { name: '重试' }).count()) === 1 &&
        (await navigationFailure.getByRole('button', { name: '返回' }).count()) === 1,
      'failed address did not expose retry and return actions',
    )
    await navigationFailure.getByRole('button', { name: '返回' }).click()
    await waitForAsyncFunction(
      page,
      async ({ tabId, previousUrl }) => {
        const [{ useBrowserStore }, runtime] = await Promise.all([
          import('/src/stores/browser-store.ts'),
          window.cclinkStudio.browser.getRuntimeDiagnostics(tabId),
        ])
        return (
          runtime.visibleUrl === previousUrl &&
          useBrowserStore.getState().tabs[tabId]?.url === previousUrl &&
          !useBrowserStore.getState().tabs[tabId]?.navigation &&
          (await window.cclinkStudio.browser.getActiveViewId()) === tabId
        )
      },
      { tabId: activeBrowserTabId, previousUrl: recentUrl },
      { timeout: 10_000 },
    )
    await showBrowserToolbar(page)

    await page.locator('[title="检查和下载 CCLink Studio 更新"]').click()
    const browserUpdatePanel = page.locator('.update-panel')
    await browserUpdatePanel.waitFor({ state: 'visible', timeout: 10_000 })
    await waitForAsyncFunction(
      page,
      async () => (await window.cclinkStudio.browser.getActiveViewId()) === null,
      undefined,
      { timeout: 10_000 },
    )
    await browserUpdatePanel.locator('.update-panel-header button[title="关闭"]').click()
    await waitForAsyncFunction(
      page,
      async (tabId) => (await window.cclinkStudio.browser.getActiveViewId()) === tabId,
      activeBrowserTabId,
      { timeout: 10_000 },
    )

    const initialTerminalCount = await page.locator('.tab-title', { hasText: 'Terminal' }).count()
    await createTabFromToolbar(page, 'Terminal')
    await page.waitForFunction(
      (count) =>
        Array.from(document.querySelectorAll('.tab-title')).filter((node) =>
          node.textContent?.includes('Terminal'),
        ).length > count,
      initialTerminalCount,
      { timeout: 10_000 },
    )
    await page.locator('.terminal-pty-surface .xterm').waitFor({ timeout: 10_000 })
    const initialTerminal = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const state = useTabStore.getState()
      const active = state.tabs.find((tab) => tab.id === state.activeTabId)
      return active?.type === 'terminal'
        ? {
            tabId: active.id,
            sessionId: active.terminal?.sessionId,
            auditLogId: active.terminal?.auditLogId,
          }
        : null
    })
    assert(initialTerminal?.sessionId, 'new terminal session identity is missing')
    await page.evaluate(
      (sessionId) =>
        window.cclinkStudio.terminal.writePty({ terminalSessionId: sessionId, data: 'exit\r' }),
      initialTerminal.sessionId,
    )
    const restartButton = page.locator('button[title="重新启动终端"]')
    await restartButton.waitFor({ state: 'visible', timeout: 10_000 })
    await restartButton.click()
    await waitForAsyncFunction(
      page,
      async ({ tabId, sessionId }) => {
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        const active = useTabStore.getState().tabs.find((tab) => tab.id === tabId)
        return active?.terminal?.sessionId !== sessionId && active?.terminal?.status === 'running'
      },
      initialTerminal,
      { timeout: 10_000 },
    )
    const restartedTerminal = await page.evaluate(async (tabId) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const state = useTabStore.getState()
      const active = state.tabs.find((tab) => tab.id === tabId)
      return {
        sessionId: active?.terminal?.sessionId,
        auditLogId: active?.terminal?.auditLogId,
        status: active?.terminal?.status,
        hasTerminalRecord: Boolean(active?.terminalRecord),
      }
    }, initialTerminal.tabId)
    assert(
      restartedTerminal.sessionId !== initialTerminal.sessionId,
      'terminal restart reused the final session identity',
    )
    assert(
      restartedTerminal.auditLogId !== initialTerminal.auditLogId,
      'terminal restart reused the final audit identity',
    )
    assert(
      !restartedTerminal.hasTerminalRecord,
      'terminal restart retained a stale history snapshot',
    )
    return 'editor/browser/terminal, recent-address new tab, one-click terminal restart, and update modal native-view occlusion'
  })

  await runCheck(browserToolbarCheck, () =>
    checkBrowserToolbar({ page, rootDir, runDir, webFixtureOrigin, waitForAsyncFunction }),
  )

  await runCheck('no paid UI appears during smoke', async () => {
    const text = await page.locator('body').innerText()
    const blockedCopy = ['订阅', '配额', `Remote ${'Workspace'}`]
    assert(
      blockedCopy.every((item) => !text.includes(item)),
      'paid/account copy leaked into UI',
    )
    return 'clean UI boundary'
  })

  await browser.close()
  await stopWebFixture()

  const failed = results.filter((result) => result.status === 'fail')
  const skipped = results.filter((result) => result.status === 'skip')
  if (startedBySmoke && !keepRunning) await stop()
  if (!keepRunning) await rm(smokeFixtureRoot, { recursive: true, force: true })
  if (failed.length > 0) {
    console.error(
      `\nUI smoke failed: ${failed.length} failed, ${skipped.length} skipped, ${results.length} total`,
    )
    process.exit(1)
  }
  console.log(`\nUI smoke passed: ${results.length}/${results.length}`)
}

main().catch(async (error) => {
  try {
    await stopWebFixture()
  } catch {
    // best effort cleanup
  }
  if (startedBySmoke && !keepRunning) {
    try {
      await stop()
    } catch {
      // best effort cleanup
    }
  }
  if (!keepRunning) await rm(smokeFixtureRoot, { recursive: true, force: true }).catch(() => {})
  console.error(error)
  process.exit(1)
})
