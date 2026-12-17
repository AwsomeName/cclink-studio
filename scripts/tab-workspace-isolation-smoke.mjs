// Real Studio renderer, preload, IPC and filesystem. Synthetic Agent file events,
// no account, external Agent or existing profile required.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, symlink, rm, stat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
import { resolveConfig } from 'electron-vite'
import { build, createServer } from 'vite'
import { closeFirstUseDialog } from './first-use-dialog.mjs'

const root = await realpath(await mkdtemp(join(homedir(), '.studio-tab-isolation-')))
console.log('Isolated Tab smoke', root)
const profile = join(root, 'profile')
const small = join(root, 'air-app')
const big = join(root, '我的空间')
const other = join(root, 'air-app-copy')
let server
let app
let page
async function launch() {
  app = await _electron.launch({
    executablePath: electronPath,
    args: [root],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      ELECTRON_RENDERER_URL: server.resolvedUrls.local[0].replace(/\/$/, ''),
    },
    timeout: 30000,
  })
  page = await app.firstWindow()
  page.on('pageerror', (error) => console.error('Renderer error', error.message))
  page.on('console', (message) => {
    if (message.text().includes('[WorkspaceSwitch] 步骤较慢')) console.log(message.text())
  })
  await page.waitForSelector('.main-window', { timeout: 45000 })
  await closeFirstUseDialog(page, 1000)
  await page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const { getWorkspaceStateKey, getWorkspaceStateOwnerKey } =
      await import('/src/utils/workspace-state.ts')
    const { flushPendingWorkbenchTabWrites } = await import('/src/utils/workbench-tab-model.ts')
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    window.switchTest = {
      key: getWorkspaceStateKey,
      owner: getWorkspaceStateOwnerKey,
      open: openWorkspaceRef,
      tabs: useTabStore.getState,
      flush: flushPendingWorkbenchTabWrites,
    }
  })
}
async function open(path) {
  return page.evaluate(async (target) => {
    const t = window.switchTest
    const start = performance.now()
    await t.open({ kind: 'local', path: target })
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    if (t.key() !== target) throw Error('Wrong active project')
    return Math.round(performance.now() - start)
  }, path)
}
try {
  const projects = [small, big, other]
  await Promise.all([...projects, profile].map((path) => mkdir(path)))
  for (const name of [
    '01_整机装配.step',
    'notes.md',
    'readme.txt',
    'index.html',
    'board.gbr',
    'test.work.md',
    'preview.pdf',
  ])
    await writeFile(join(small, name), 'fixture')
  await writeFile(join(big, 'focus.txt'), 'keep focus')
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'studio-switch-smoke', version: '0.0.1', main: 'out/main/index.js' }),
  )
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: small,
      recentWorkspacePaths: projects,
      componentSetupPageSeenVersion: 99,
    }),
  )
  await writeFile(
    join(profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: Object.fromEntries(
        projects.map((path, i) => [
          String(i),
          {
            workspaceKey: path,
            workspacePath: path,
            ownerKey: null,
            updatedAt: Date.now(),
            storage: 'fallback',
            projectId: null,
          },
        ]),
      ),
    }),
  )
  process.env.NODE_ENV_ELECTRON_VITE = 'development'
  const { config } = await resolveConfig({ logLevel: 'error' }, 'serve')
  for (const part of ['main', 'preload']) {
    config[part].build.outDir = join(root, 'out', part)
    await build(config[part])
  }
  server = await createServer({
    ...config.renderer,
    server: { host: 'localhost', port: 0 },
    cacheDir: join(root, 'vite'),
  })
  await server.listen()
  await launch()
  await open(small)
  const send = async (request) =>
    app.evaluate(({ BrowserWindow }, payload) => {
      const window = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes('localhost'),
      )
      window.webContents.send('eda:openFileRequest', payload)
    }, request)
  const read = () =>
    page.evaluate(() => {
      const t = window.switchTest
      const state = t.tabs()
      return {
        workspace: t.key(),
        active: state.activeTabId,
        tabs: state.tabs.map((tab) => [tab.type, tab.title, tab.workspaceRef?.path]),
      }
    })
  const file = (name) => ({ workspaceKey: small, path: join(small, name) })
  await send(file('readme.txt'))
  await page.waitForFunction(() => window.switchTest.tabs().getActiveTab()?.title === 'readme.txt')
  await open(big)
  await send({ workspaceKey: big, path: join(big, 'focus.txt') })
  await page.waitForFunction(() => window.switchTest.tabs().getActiveTab()?.title === 'focus.txt')
  const focused = (await read()).active
  await writeFile(join(big, 'quiet.txt'), 'same workspace')
  await send({
    workspaceKey: big,
    path: join(big, 'quiet.txt'),
    conversationId: 'background-thread',
  })
  await page.waitForFunction(() =>
    window.switchTest.tabs().tabs.some((t) => t.title === 'quiet.txt'),
  )
  const before = await read()
  assert.equal(before.active, focused)
  await send(file('01_整机装配.step').path)
  await send({ workspaceKey: big, path: file('notes.md').path })
  await send({ workspaceKey: small, path: join(other, 'leak.txt') })
  for (const name of [
    '01_整机装配.step',
    '01_整机装配.step',
    'index.html',
    'board.gbr',
    'test.work.md',
    'preview.pdf',
    'notes.md',
  ])
    await send({ ...file(name), conversationId: 'air-thread' })
  await page.waitForFunction(
    async (path) => {
      const t = window.switchTest
      await t.flush()
      const { tabs } = await window.cclinkStudio.workbenchTabs.getProjection({
        workspaceKey: path,
        ownerKey: t.owner(),
      })
      return tabs.some((tab) => tab.title === 'notes.md')
    },
    small,
    { timeout: 12000 },
  )
  assert.deepEqual(await read(), before)
  const verify = async () => {
    await open(small)
    const { tabs } = await read()
    console.log(
      'Source tabs',
      tabs.map((t) => t.slice(0, 2)),
    )
    assert.ok(tabs.every((t) => t[2] === small))
    assert.equal(tabs.filter((t) => t[1] === '01_整机装配.step').length, 1)
    for (const type of [
      'model',
      'editor',
      'file-preview',
      'browser',
      'work-task',
      'hardware-gerber',
    ])
      assert.ok(
        tabs.some((t) => t[0] === type),
        type,
      )
    assert.ok(tabs.some((t) => t[1] === 'readme.txt'))
    assert.ok(!tabs.some((t) => t[1] === 'leak.txt'))
    await page.getByText('01_整机装配.step', { exact: true }).first().waitFor({ state: 'visible' })
    await open(big)
    assert.deepEqual(await read(), before)
    assert.equal(await page.getByText('01_整机装配.step', { exact: true }).count(), 0)
    await page.evaluate(() => window.switchTest.flush())
  }
  await verify()
  await app.close()
  await launch()
  await verify()
  console.log('PASS: background file isolation, foreground focus, switching, restart')
} finally {
  const child = app?.process()
  const cleanup = setTimeout(() => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }, 10000)
  try {
    await app?.close()
  } finally {
    clearTimeout(cleanup)
    await server?.close()
    await rm(root, { recursive: true, force: true })
    await assert.rejects(stat(root), { code: 'ENOENT' })
  }
}
