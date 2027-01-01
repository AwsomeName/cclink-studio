// Real Studio renderer, preload, IPC and filesystem. Synthetic Agent file events,
// no account, external Agent or existing profile required.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  rename,
  readFile,
  cp,
  mkdir,
  mkdtemp,
  writeFile,
  symlink,
  rm,
  stat,
  realpath,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, relative } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
import { resolveConfig } from 'electron-vite'
import { createServer as createHttpServer } from 'node:http'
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
  // Both operations begin in one renderer turn. The actual Git clone must
  // finish on disk while only the later selection gets an activation.
  const cloneParent = join(root, 'clones')
  await mkdir(cloneParent)
  await app.evaluate(({ dialog }, parent) => {
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original
      return { canceled: false, filePaths: [parent] }
    }
  }, cloneParent)
  const cloneResult = await page.evaluate(
    async ({ root, bare, big }) => {
      const { cloneAndOpenWorkspace } =
        await import('/src/features/workspace-open/local-workspace-open.ts')
      const selection = await window.cclinkStudio.dialog.showOpenDialog({ selectDirectory: true })
      if (selection.filePaths[0] !== root) throw Error('Git parent not selected')
      const pending = cloneAndOpenWorkspace({
        action: 'clone',
        url: bare,
        destinationParent: root,
        destinationName: 'late-clone',
      }).then(
        () => 'opened',
        (e) => e.message,
      )
      await window.switchTest.open({ kind: 'local', path: big })
      const message = await pending
      const { ref } = await window.cclinkStudio.workspaceState.getActivation()
      return { message, main: ref.path, renderer: window.switchTest.key() }
    },
    { root: cloneParent, bare, big },
  )
  assert.match(cloneResult.message, /打开请求已失效/)
  assert.equal(cloneResult.main, big)
  assert.equal(cloneResult.renderer, big)
  assert.equal(
    git(join(cloneParent, 'late-clone'), 'rev-parse', 'HEAD'),
    git(bare, 'rev-parse', 'main'),
  )
  console.log('PASS real clone completes on disk without reopening over a later project')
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
      const operations = [
        api.git.commit({
          workspacePath: small,
          expectedRevision: original.revision,
          message: 'stale',
          pathsToStage: ['same.txt'],
        }),
        api.fs.writeFile(small + '/same.txt', 'stale'),
        api.fs.move(small + '/same.txt', big + '/moved.txt'),
      ]
      const rejected = await Promise.all(
        operations.map(async (op, i) => {
          const name = ['commit', 'writeFile', 'move'][i]
          let timer
          try {
            return await Promise.race([
              op.then(
                () => 'fulfilled',
                () => 'rejected',
              ),
              new Promise((_, reject) => {
                timer = setTimeout(() => reject(Error('Stale operation timed out: ' + name)), 20000)
              }),
            ])
          } finally {
            clearTimeout(timer)
          }
        }),
      )
      const active = await api.workspaceState.getActivation()
      await api.fs.createFile(big + '/only-in-b.txt')
      return {
        targets: [
          active.ref.path,
          useFsStore.getState().workspacePath,
          useWorkspaceStore.getState().activeWorkspaceRef.path,
        ],
        denied: rejected,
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
  // Same affair identity copied to three roots must have independent discussion sessions.
  const taskA = await page.evaluate(async (root) => {
    const result = await window.cclinkStudio.projectAffair.createProjectAffair({
      root,
      title: '隔离验收',
      goal: '保留草稿',
      acceptance: '各项目独立',
    })
    if (!result.success) throw Error(result.error)
    return result.data.path
  }, small)
  const copyAffair = async (root) => {
    const target = join(root, relative(small, taskA))
    await mkdir(dirname(dirname(target)), { recursive: true })
    await cp(dirname(taskA), dirname(target), { recursive: true })
    return target
  }
  const taskB = await copyAffair(big)
  const taskChat = (path, draft) =>
    page.evaluate(
      async ({ path, draft }) => {
        const { showAffairDiscussion } = await import('/src/features/task-tabs/task-actions.ts')
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        const id = await showAffairDiscussion(path, '隔离验收', { create: !!draft, draft })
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
  const taskC = await copyAffair(other)
  await open(other)
  assert.equal(await taskChat(taskC), null)
  const chatC = await taskChat(taskC, 'linked only')
  assert.equal(chatC.root, other)
  assert.equal(chatC.input, 'linked only')
  assert.equal(new Set([chatA.id, chatB.id, chatC.id]).size, 3)
  await open(small)
  assert.deepEqual(await taskChat(taskA), chatA)
  console.log('PASS copied project affair, independent bindings and drafts')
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
      'project-document',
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
  // A manual BrowserTask has no Agent workspace binding. Its real Chromium
  // download may be saved explicitly, but cannot silently inherit the front project.
  await open(small)
  const tabId = 'unbound-download'
  const http = createHttpServer((req, res) => {
    if (req.url === '/file') {
      res.setHeader('Content-Disposition', 'attachment; filename="fixture.txt"')
      res.end('isolated-output')
    } else res.end('<title>Download fixture</title>')
  })
  await new Promise((ok, fail) => http.once('error', fail).listen(0, '127.0.0.1', ok))
  const base = 'http://127.0.0.1:' + http.address().port
  try {
    const task = await page.evaluate(
      async ({ tabId, base }) => {
        const { workspaceState, browser } = window.cclinkStudio
        const active = await workspaceState.getActivation()
        await browser.createView(tabId, undefined, {
          workspaceKey: active.ref.path,
          generation: active.generation,
        })
        await browser.navigate(tabId, base + '/')
        return browser.startTask(tabId, 'local download')
      },
      { tabId, base },
    )
    await page.waitForFunction(
      async ({ tabId, base }) =>
        (await window.cclinkStudio.browser.getCurrentURL(tabId)) === base + '/',
      { tabId, base },
    )
    await app.evaluate(({ webContents }, base) => {
      const view = webContents.getAllWebContents().find((w) => w.getURL() === base + '/')
      view.downloadURL(base + '/file')
    }, base)
    await page.waitForFunction(
      async (taskId) =>
        (await window.cclinkStudio.browser.listDownloads()).some(
          (d) => d.taskRunId === taskId && d.status === 'completed',
        ),
      task.id,
    )
    const record = await page.evaluate(
      async (taskId) =>
        (await window.cclinkStudio.browser.listDownloads()).find((d) => d.taskRunId === taskId),
      task.id,
    )
    assert.equal(record.workspaceKey, null)
    await open(big)
    const denied = await page.evaluate(
      (id) =>
        window.cclinkStudio.browser.keepDownloadToWorkspace(id).then(
          () => false,
          (e) => e.message.includes('另存为'),
        ),
      record.id,
    )
    assert.ok(denied)
    for (const path of [small, big])
      await assert.rejects(stat(join(path, '.cclink-studio', 'downloads', task.id)), {
        code: 'ENOENT',
      })
    const explicit = join(root, 'chosen.txt')
    await app.evaluate(({ dialog }, filePath) => {
      const original = dialog.showSaveDialog
      dialog.showSaveDialog = async () => {
        dialog.showSaveDialog = original
        return { canceled: false, filePath }
      }
    }, explicit)
    await page.evaluate((id) => window.cclinkStudio.browser.saveDownloadAs(id), record.id)
    assert.equal(await readFile(explicit, 'utf8'), 'isolated-output')
    console.log(
      'PASS Chromium temporary download stays unbound after switch and saves only to chosen file',
    )
  } finally {
    http.closeAllConnections()
    await new Promise((ok) => http.close(ok))
    await page.evaluate((id) => window.cclinkStudio.browser.destroyView(id), tabId)
  }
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

  // Only an explicitly opened external editor tab can ask for a native save.
  // Its session grant must never authorize a delayed ordinary project write.
  const note = join(small, 'external-note.txt')
  await writeFile(note, 'initial')
  await app.evaluate(({ dialog }, path) => {
    const original = dialog.showMessageBox
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1)
      if (!options.detail?.includes(path)) return original(...args)
      dialog.showMessageBox = original
      return { response: 0, checkboxChecked: true }
    }
  }, note)
  const saved = await page.evaluate(async (path) => {
    const { openLocalFile } = await import('/src/features/local-browse/open-local-path.ts')
    const { useEditorStore } = await import('/src/stores/editor-store.ts')
    await openLocalFile(path)
    if (!window.switchTest.tabs().getActiveTab()?.localExternal) throw Error('No external editor')
    const editor = useEditorStore.getState()
    await editor.openFile(path)
    editor.updateContent(path, 'approved')
    await editor.saveFile(path)
    return Promise.allSettled([
      window.cclinkStudio.fs.writeFile(path, 'stale'),
      window.cclinkStudio.fs.saveTextDocument({ filePath: path, content: 'stale', force: true }),
    ]).then((items) => items.map((item) => item.status))
  }, note)
  assert.deepEqual(saved, ['rejected', 'rejected'])
  assert.equal(await readFile(note, 'utf8'), 'approved')
  assert.equal(await page.evaluate(() => window.switchTest.key()), big)
  console.log('PASS explicit external tab save succeeds, unrelated writes cannot reuse its grant')
  // Inject the post-click IPC payload, without requesting OS notification access.
  // Use a production conversation, a real switch and the real archive action.
  await open(small)
  const noticeId = await page.evaluate(async (path) => {
    const { startProjectConversation } =
      await import('/src/features/agent-conversations/project-conversations.ts')
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const { useToastStore } = await import('/src/components/common/Toast.tsx')
    const id = startProjectConversation({ kind: 'local', path }, undefined, 'notice draft')
    const run = {
      conversationId: id,
      runId: 'notice-run',
      workspaceKey: path,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    }
    useAgentStore.getState().applyRuntimeRunStatus({ ...run, status: 'running', completedAt: null })
    useAgentStore
      .getState()
      .applyRuntimeRunStatus({ ...run, status: 'succeeded', completedAt: Date.now() })
    window.switchTest.toast = useToastStore.getState
    window.switchTest.agent = useAgentStore.getState
    return id
  }, small)
  const click = (workspaceKey, runId = 'notice-run') =>
    app.evaluate(
      ({ BrowserWindow }, event) => {
        BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().includes('localhost'))
          .webContents.send('scheduledTasks:reminderEvent', event)
      },
      { kind: 'conversation', id: noticeId, workspaceKey, runId },
    )
  const deniedNotice = async (path, runId) => {
    await page.evaluate(() => window.switchTest.toast().dismiss())
    const before = await read()
    await click(path, runId)
    await page.waitForFunction(() => {
      const toast = window.switchTest.toast()
      return toast.visible && toast.message.includes('来源会话')
    })
    assert.deepEqual(await read(), before)
    assert.equal(before.workspace, big)
  }
  await open(big)
  await deniedNotice(big)
  await deniedNotice(small, 'outdated-run')
  const noticeState = () =>
    page.evaluate((id) => {
      const test = window.switchTest
      const c = test.agent().conversations[id]
      const tab = test.tabs().getActiveTab()
      return {
        path: test.key(),
        source: c?.runtime?.workspaceRef?.path,
        run: c?.lastRunId,
        archived: !!c?.archivedAt,
        tab: tab?.type,
        toast: test.toast().message,
      }
    }, noticeId)
  assert.equal((await noticeState()).run, 'notice-run')
  await page.evaluate(() => window.switchTest.toast().dismiss())
  await click(small)
  await page
    .waitForFunction(
      ({ id, path }) =>
        window.switchTest.key() === path &&
        window.switchTest.tabs().getActiveTab()?.conversation?.sessionId === id,
      { id: noticeId, path: small },
    )
    .catch(async (error) => {
      console.error('Notice state', await noticeState())
      throw error
    })
  await page.evaluate(async (id) => window.switchTest.agent().archiveConversation(id), noticeId)
  await open(big)
  await deniedNotice(small)
  assert.deepEqual(await taskChat(taskB), chatB)
  console.log(
    'PASS notification IPC preserves B on wrong source, stale run and archive, live notice returns to A',
  )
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
