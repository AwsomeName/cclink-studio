// Real Studio renderer, preload, IPC and filesystem. Synthetic Agent file events,
// no account, external Agent or existing profile required.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  rename,
  readFile,
  copyFile,
  mkdir,
  mkdtemp,
  writeFile,
  symlink,
  rm,
  stat,
  realpath,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
import { resolveConfig } from 'electron-vite'
import { build, createServer } from 'vite'
import { closeFirstUseDialog } from './first-use-dialog.mjs'

const root = await realpath(await mkdtemp(join(tmpdir(), '.studio-tab-isolation-')))
console.log('Isolated Tab smoke', root)
const profile = join(root, 'profile')
const small = join(root, 'air-app')
const big = join(root, '我的空间')
const other = join(root, 'air-app-copy')
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
let linked = false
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
    if (
      ['warning', 'error'].includes(message.type()) &&
      /^\[(WorkspaceSwitch|FsStore|WorkspaceTransition)\]/u.test(message.text())
    )
      console.log(message.text())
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
  const bare = join(root, 'origin.git')
  git(root, 'init', '--quiet', '--bare', '-b', 'main', bare)
  for (const cwd of [small, big]) {
    git(cwd, 'init', '--quiet', '-b', 'main')
    git(cwd, 'config', 'user.name', 'Isolation')
    git(cwd, 'config', 'user.email', 'test@example.invalid')
    await writeFile(join(cwd, '.gitignore'), '.cclink-studio/\n')
    await writeFile(join(cwd, 'same.txt'), 'base')
    git(cwd, 'add', '.')
    git(cwd, 'commit', '--quiet', '-m', 'base')
    await writeFile(join(cwd, 'same.txt'), cwd === small ? 'A' : 'B')
  }
  git(small, 'worktree', 'add', '--quiet', '--detach', other, 'HEAD')
  linked = true
  git(small, 'push', '--quiet', bare, 'main')
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'studio-switch-smoke', version: '0.0.1', main: 'index.cjs' }),
  )
  await writeFile(
    join(root, 'index.cjs'),
    "const { app } = require('electron'); app.setPath('home', __dirname); app.setPath('documents', __dirname); require('./out/main/index.js')",
  )
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      browserAutomationMode: 'legacy-cdp',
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
    server: { host: 'localhost', port: 0, hmr: false, watch: null },
    cacheDir: join(root, 'vite'),
  })
  await server.listen()
  await launch()
  await open(small)
  const original = await page.evaluate(async (path) => {
    const api = window.cclinkStudio
    const snapshot = await api.git.getSnapshot(path)
    const { useGitStore } = await import('/src/stores/git-store.ts')
    await useGitStore.getState().loadWorkspace(path)
    useGitStore.getState().openOperationDialog('commit')
    return { revision: snapshot.revision, activation: await api.workspaceState.getActivation() }
  }, small)
  const disk = () => [
    git(small, 'rev-parse', 'HEAD'),
    git(big, 'rev-parse', 'HEAD'),
    git(bare, 'rev-parse', 'main'),
    ...[small, big].flatMap((path) => [
      git(path, 'write-tree'),
      git(path, 'diff', '--', 'same.txt'),
    ]),
  ]
  const beforeSwitch = disk()
  await open(big)
  await page.waitForFunction(() => !document.querySelector('[aria-label="关闭 Git 窗口"]'))
  const evidence = await page.evaluate(
    async ({ small, big, original }) => {
      const api = window.cclinkStudio
      const { useFsStore } = await import('/src/stores/fs-store.ts')
      const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
      const rejected = await Promise.allSettled([
        api.git.commit({
          workspacePath: small,
          expectedRevision: original.revision,
          message: 'stale',
          pathsToStage: ['same.txt'],
        }),
        api.fs.writeFile(small + '/same.txt', 'stale'),
        api.fs.move(small + '/same.txt', big + '/moved.txt'),
      ])
      const active = await api.workspaceState.getActivation()
      await api.fs.createFile(big + '/only-in-b.txt')
      return {
        targets: [
          active.ref.path,
          useFsStore.getState().workspacePath,
          useWorkspaceStore.getState().activeWorkspaceRef.path,
        ],
        denied: rejected.map((r) => r.status),
        aligned: active.generation === useWorkspaceStore.getState().generation,
      }
    },
    { small, big, original },
  )
  assert.deepEqual(evidence, {
    targets: [big, big, big],
    denied: ['rejected', 'rejected', 'rejected'],
    aligned: true,
  })
  assert.deepEqual(disk(), beforeSwitch)
  await stat(join(big, 'only-in-b.txt'))
  await assert.rejects(stat(join(small, 'only-in-b.txt')), { code: 'ENOENT' })
  await open(small)
  const stale = await page.evaluate(
    async ({ big, original }) => {
      const api = window.cclinkStudio.workspaceState
      const { ref, generation } = original.activation
      return api.setActiveLocalWorkspace(big, 'selection', {
        expected: { ref, generation },
        requestId: crypto.randomUUID(),
      })
    },
    { big, original },
  )
  assert.equal(stale.success, false)
  assert.deepEqual(disk(), beforeSwitch)
  console.log(
    'PASS A → B → A, stale activation, Git index/HEAD/bare ref, file write and move isolation',
  )
  // Copy an actual .work.md including its frontmatter id. Use the production
  // conversation entry without ever starting a model or a publishing run.
  const taskA = await page.evaluate(async () => {
    const created = await window.cclinkStudio.workTask.create({
      title: '隔离验收',
      mode: 'writing',
      goal: '保留草稿',
      resources: [{ path: 'same.txt', access: 'write' }],
    })
    if (!created.success) throw Error(created.error)
    return created.data.path
  })
  const taskB = join(big, 'copy.work.md')
  await copyFile(taskA, taskB)
  const taskChat = (path, draft) =>
    page.evaluate(
      async ({ path, draft }) => {
        const { showWorkTaskConversation } =
          await import('/src/features/work-task/work-task-actions.ts')
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        const id = await showWorkTaskConversation(path, '隔离验收', { create: !!draft, draft })
        if (!id) return null
        const state = useAgentStore.getState()
        const chat = state.conversations[id]
        return {
          id,
          active: state.activeConversationId,
          root: chat.runtime.workspaceRef.path,
          input: chat.input,
        }
      },
      { path, draft },
    )
  const chatA = await taskChat(taskA, 'A only')
  assert.equal(chatA.input, 'A only')
  assert.equal(chatA.active, chatA.id)
  assert.equal(chatA.root, small)
  await open(big)
  assert.equal(await taskChat(taskB), null)
  const chatB = await taskChat(taskB, 'B only')
  assert.equal(chatB.input, 'B only')
  assert.notEqual(chatB.id, chatA.id)
  assert.equal(chatB.active, chatB.id)
  assert.equal(chatB.root, big)
  const taskC = join(other, 'linked.work.md')
  await copyFile(taskA, taskC)
  await open(other)
  assert.equal(await taskChat(taskC), null)
  const chatC = await taskChat(taskC, 'linked only')
  assert.equal(chatC.root, other)
  assert.equal(chatC.input, 'linked only')
  assert.equal(new Set([chatA.id, chatB.id, chatC.id]).size, 3)
  await open(small)
  assert.deepEqual(await taskChat(taskA), chatA)
  console.log('PASS copied work file, independent bindings and drafts')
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
    const projection = await page.evaluate(async () => {
      const tab = window.switchTest.tabs().tabs.find((t) => t.type === 'browser')
      window.switchTest.tabs().activateTab(tab.id)
      const active = await window.cclinkStudio.workspaceState.getActivation()
      return { id: tab.id, generation: active.generation, workspaceKey: active.ref.path }
    })
    // Match the native view actually attached to the main window against
    // the active tab. A renderer selection alone doesn't prove visibility.
    const visibleIds = () =>
      app.evaluate(({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows().find((win) =>
          win.webContents.getURL().includes('localhost'),
        )
        return main.contentView.children
          .filter((view) => view.webContents && view.getVisible())
          .map((view) => view.webContents.id)
      })
    let nativeId
    let sample
    const end = Date.now() + 10000
    do {
      const visible = await visibleIds()
      const selected = await page.evaluate(async ({ id, workspaceKey }) => {
        const browser = window.cclinkStudio.browser
        const active = await browser.getActiveViewId(workspaceKey)
        if (active !== id) return { active }
        const { visibleTabId, webContentsId } = await browser.getRuntimeDiagnostics(id)
        return { active, visibleTabId, webContentsId }
      }, projection)
      sample = { visible, selected, expected: projection.id }
      if (selected.visibleTabId === projection.id && visible.includes(selected.webContentsId)) {
        nativeId = selected.webContentsId
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    } while (Date.now() < end)
    assert(nativeId, JSON.stringify(sample))
    await open(big)
    await page.evaluate(async ({ id, generation, workspaceKey }) => {
      const api = window.cclinkStudio.browser
      await api.reconcileViews({
        generation,
        workspaceKey,
        views: [{ tabId: id, profileId: null }],
        activeTabId: id,
      })
      if (await api.getActiveViewId(workspaceKey)) throw Error('stale page stole the new host')
    }, projection)
    assert.equal((await visibleIds()).includes(nativeId), false)
    console.log('PASS native browser hides at commit and rejects previous host projection')
    assert.deepEqual(await read(), before)
    assert.equal(await page.getByText('01_整机装配.step', { exact: true }).count(), 0)
    await page.evaluate(() => window.switchTest.flush())
  }
  await verify()
  await app.close()
  await launch()
  await verify()
  assert.deepEqual(await taskChat(taskB), chatB)
  await open(small)
  assert.deepEqual(await taskChat(taskA), chatA)
  await open(other)
  assert.deepEqual(await taskChat(taskC), chatC)
  console.log('PASS restored independent copies and drafts including a linked Git worktree')
  // An activation token alone is insufficient when a different physical
  // project appears behind the same directory name.
  await open(big)
  // A real PTY keeps its original cwd while the user changes projects. Send
  // markers only to files in the isolated worktrees, never to a real session.
  const sessionId = 'isolation-' + Date.now()
  const startTerminal = (path) =>
    page.evaluate(
      async ({ path, sessionId }) => {
        const runtime = {
          location: 'local',
          transport: 'local',
          backend: 'local-shell',
          workspaceRef: { kind: 'local', path },
          cwd: path,
          shell: '/bin/sh',
        }
        return window.cclinkStudio.terminal.startPty({ terminalSessionId: sessionId, runtime })
      },
      { path, sessionId },
    )
  const typeTerminal = (data) =>
    page.evaluate(
      ({ data, sessionId }) =>
        window.cclinkStudio.terminal.writePty({ terminalSessionId: sessionId, data: data + '\r' }),
      { data, sessionId },
    )
  const marker = async (name) => {
    for (let i = 0; i < 100; i++) {
      const value = await readFile(join(big, name), 'utf8').catch(() => null)
      if (value) return value.trim()
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw Error('missing isolated PTY marker: ' + name)
  }
  const started = await startTerminal(big)
  assert.ok(started.success, started.error)
  try {
    assert.ok(
      (
        await typeTerminal(
          'pwd -P > .pty-start; while [ ! -e .pty-continue ]; do sleep 0.1; done; pwd -P > .pty-finished',
        )
      ).success,
    )
    assert.equal(await marker('.pty-start'), big)
    await open(small)
    assert.equal((await typeTerminal('pwd -P > .wrong-project')).success, false)
    assert.equal((await startTerminal(small)).success, false)
    await writeFile(join(big, '.pty-continue'), 'ok')
    assert.equal(await marker('.pty-finished'), big)
    await open(big)
    const attached = await startTerminal(big)
    assert.equal(attached.success, true)
    assert.equal(attached.processId, started.processId)
    assert.ok((await typeTerminal('pwd -P > .pty-return')).success)
    assert.equal(await marker('.pty-return'), big)
    for (const path of [small, big])
      await assert.rejects(stat(join(path, '.wrong-project')), { code: 'ENOENT' })
    const session = await page.evaluate(
      async (id) =>
        (await window.cclinkStudio.terminal.listSessions()).find((s) => s.sessionId === id),
      sessionId,
    )
    assert.equal(session.runtime.workspaceRef.path, big)
    console.log(
      'PASS live PTY keeps cwd and PID, rejects input and duplicate session attach from another project',
    )
  } finally {
    await page.evaluate((id) => window.cclinkStudio.terminal.terminatePty(id), sessionId)
  }

  const parked = join(root, 'parked')
  await rename(big, parked)
  try {
    await mkdir(big)
    await writeFile(join(big, 'same.txt'), 'replacement')
    const denied = await page.evaluate(async (path) => {
      const api = window.cclinkStudio
      const writes = await Promise.allSettled([
        api.fs.writeFile(path + '/same.txt', 'late'),
        api.fs.createFile(path + '/late.txt'),
      ])
      return writes.map((result) => result.status)
    }, big)
    assert.deepEqual(denied, ['rejected', 'rejected'])
    assert.equal(await readFile(join(big, 'same.txt'), 'utf8'), 'replacement')
    await assert.rejects(stat(join(big, 'late.txt')), { code: 'ENOENT' })
    console.log('PASS replaced workspace rejects writes under unchanged activation')
  } finally {
    await rename(big, join(root, 'replacement'))
    await rename(parked, big)
  }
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
    if (linked) git(small, 'worktree', 'remove', '--force', other)
    await rm(root, { recursive: true, force: true })
    await assert.rejects(stat(root), { code: 'ENOENT' })
  }
}
