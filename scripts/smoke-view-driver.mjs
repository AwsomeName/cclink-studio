import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { join, dirname, basename } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { once } from 'node:events'
import { closeSync, openSync, mkdirSync, mkdtempSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { resolveConfig } from 'electron-vite'
import { build, createServer } from 'vite'
import { createSmokeRuntime } from './smoke-runtime.mjs'

const require = createRequire(import.meta.url)
const { inprocess, server } = require('playwright-core/lib/coreBundle')

// Playwright 1.60 waitForFunction tests the Promise itself for truthiness.
// Await the renderer/IPC result before polling again; keep JSHandle semantics
// for callers that consume the successful state snapshot.
export async function waitForAsyncFunction(page, predicate, arg, options = {}) {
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

// The same pinned Playwright dispatcher used by the single-page bridge, with
// its transport entirely in the test process and the inherited child channel.
async function connectPage(transport) {
  assert.equal(require('playwright-core/package.json').version, '1.60.0')
  const template = inprocess.playwright._connection
  const client = new template.constructor(template._platform)
  client.useRawBuffers()
  const channel = new server.DispatcherConnection(true)
  channel.onmessage = (message) => client.dispatch(message)
  client.onmessage = (message) => channel.dispatch(message)
  const api = server.createPlaywright({ sdkLanguage: 'javascript' })
  const preLaunchedBrowser = await api.chromium._connectOverCDPImpl(
    server.nullProgress,
    transport,
    async () => transport.close(),
    { noDefaults: true },
  )
  new server.PlaywrightDispatcher(new server.RootDispatcher(channel), api, {
    denyLaunch: true,
    sharedBrowser: true,
    preLaunchedBrowser,
  })
  const browser = client.getObjectWithKnownName('Playwright')._preLaunchedBrowser()
  channel.onmessage = (message) => setImmediate(() => client.dispatch(message))
  client.onmessage = (message) => setImmediate(() => channel.dispatch(message))
  const pages = browser.contexts().flatMap((c) => c.pages())
  assert.equal(pages.length, 1)
  return pages[0]
}

async function prepare(directory, origin, integration, scenario) {
  const outDir = join(directory, 'out')
  const { config } = await resolveConfig(
    {
      build: { outDir },
      logLevel: 'error',
    },
    'serve',
    'development',
  )
  // Inject into this disposable build only, before bundling can rename symbols.
  const marker = 'await bootstrapRuntime(runtime, windowOptions)'
  config.main.plugins.unshift({
    name: 'isolated-workbench-driver',
    enforce: 'pre',
    transform(source, id) {
      if (id !== join(process.cwd(), 'src/main/index.ts')) return
      assert.equal(source.split(marker).length, 2)
      const live = integration === 'agent' && scenario === 'terminal-live'
      return (
        "import {registerViewDebugger} from './browser/browser-debugger-access'\n" +
        (live ? "import {useLinkedModel} from '../../scripts/terminal-live-model.mjs'\n" : '') +
        source.replace(
          marker,
          marker +
            (live ? '; await useLinkedModel(runtime)' : '') +
            '; globalThis.startSmokeHost(runtime,registerViewDebugger);',
        )
      )
    },
  })
  await build(config.main)
  await build(config.preload)
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({
      name: 'studio-fixture',
      version: require('../package.json').version,
      main: 'index.cjs',
    }),
  )
  await cp(new URL('./smoke-view-host.cjs', import.meta.url), join(directory, 'index.cjs'))
  await cp(new URL('./smoke-view-offline.cjs', import.meta.url), join(directory, 'offline.cjs'))
  if (scenario && scenario !== 'terminal-live') {
    assert(
      [
        'prompt-suggestion',
        'remote-queue',
        'codexhost-clone',
        'codexhost-terminal',
        'background',
        'login',
        'project-tools',
        'remote-frontends',
        'terminal-output',
        'pdf-read',
        'active-check',
      ].includes(scenario),
    )
    await cp(
      new URL('./smoke-' + scenario + '-fixture.cjs', import.meta.url),
      join(directory, 'scenario.cjs'),
    )
  }
  if (integration) await writeFile(join(directory, 'manual-integration'), '1', { flag: 'wx' })
  await symlink(join(process.cwd(), 'node_modules'), join(directory, 'node_modules'), 'dir')
  const vite = await createServer({
    ...config.renderer,
    // Other Studio windows can be rebuilding dependencies during a recording.
    ...(process.argv.includes('--live-view') ? { cacheDir: join(directory, 'vite-cache') } : {}),
    server: {
      ...config.renderer.server,
      port: Number(new URL(origin).port),
      host: 'localhost',
      strictPort: true,
      // A recording may span several minutes. Keep its renderer on the same source version.
      ...(process.argv.includes('--live-view') ? { hmr: false, watch: null } : {}),
    },
  })
  try {
    await vite.listen()
    // An empty Vite cache can still be scanning the dependency graph when
    // Electron starts. Complete the scan before timing the renderer itself.
    const scan = vite.environments.client.depsOptimizer?.scanProcessing
    if (scan) await bounded(scan, 'Vite dependency scan', 180_000)
    await bounded(vite.warmupRequest('/src/main.tsx'), 'Vite renderer entry', 120_000)
    return vite
  } catch (error) {
    await vite.close()
    throw error
  }
}
function bounded(job, label, ms = 30000) {
  let timeout
  const deadline = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error('Timeout: ' + label)), ms)
  })
  return Promise.race([job, deadline]).finally(() => clearTimeout(timeout))
}

// A real-agent acceptance command needs the developer's CLI environment. Only
// those commands opt in, never the CI runner or an explicitly offline run.
export function createDevelopmentSmoke(
  url,
  { directory, requires, persistent = false, scenario } = {},
) {
  const offline = process.argv.includes('--offline') || process.env.npm_config_offline === 'true'
  if (requires) assert(['agent', 'components'].includes(requires))
  const integration = !offline && requires
  const runtime = createSmokeRuntime(url)
  const runDir =
    directory ??
    process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??
    (persistent
      ? join(runtime.runDir, 'managed-runtime')
      : mkdtempSync(join(tmpdir(), 'studio-development-')))
  const kicad = /\/kicad-[a-z0-9-]+-smoke\.mjs$/.test(url)
  const home = join(runDir, 'home')
  mkdirSync(home, { recursive: true })
  return {
    ...createRuntime(
      {
        ...runtime,
        runDir,
        kicad,
        terminal:
          /\/(?:composer-inline-pills|conversation-command|terminal-output|update-terminal)-smoke\.mjs$/.test(
            url,
          ),
        logFile: join(runDir, 'cclink-studio-dev.log'),
      },
      integration,
      true,
      scenario,
    ),
    offline,
  }
}

export function createViewSmokeRuntime(url) {
  return createRuntime({
    ...createSmokeRuntime(url),
    fileClipboard: basename(new URL(url).pathname) === 'workflow-smoke.mjs',
  })
}

function createRuntime(
  { runDir, logFile, rootDir, rendererOrigin, kicad, terminal, fileClipboard },
  integration,
  development = false,
  scenario,
) {
  let directory, vite, child, exited

  const home = join(runDir, 'home')
  async function stopChild(interrupt = false) {
    if (!child) return
    const current = child
    child = null
    if (current.exitCode !== null || current.signalCode !== null)
      throw new Error('Studio exited unexpectedly')
    if (current.connected) current.send({ quit: true, interrupt })
    try {
      await bounded(exited, 'Electron shutdown', 60000)
    } catch {
      current.kill('SIGKILL')
      await exited
      const tail = (await readFile(logFile, 'utf8').catch(() => ''))
        .split('\n')
        .filter((line) => !line.includes('WorkspaceRecoveryDiagnostics'))
        .slice(-6)
      throw new Error('Electron failed to exit: ' + tail.join(' | '))
    }
    assert(
      current.checked && current.exitCode === 0,
      'Electron exited without a clean shutdown check',
    )
  }
  async function stop() {
    try {
      await stopChild()
    } finally {
      await vite?.close()
      vite = null
      if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 4 })
      directory = null
    }
  }
  async function launch(
    profile = join(runDir, 'user-data'),
    { freerouting, shell = '/bin/sh' } = {},
  ) {
    assert.equal(dirname(profile), runDir)
    assert.match(basename(profile), /^user-data(?:-other-computer)?$/)
    await stopChild()
    await mkdir(home, { recursive: true })
    await mkdir(profile, { recursive: true })
    try {
      if (kicad && !vite) {
        const source = process.env.KICAD_APP ?? join(homedir(), 'Applications/KiCad/KiCad.app')
        const parent = join(home, 'Applications/KiCad')
        await mkdir(parent, { recursive: true })
        await symlink(source, join(parent, 'KiCad.app'), 'dir').catch((error) => {
          if (error.code !== 'EEXIST') throw error
        })
      }
      if (!vite) {
        directory = await mkdtemp(join(runDir, 'smoke-app-'))
        vite = await prepare(directory, rendererOrigin, integration, scenario)
      }
      const log = openSync(logFile, 'a', 0o600)
      try {
        child = spawn(require('electron'), [directory], {
          cwd: directory,
          stdio: ['ignore', log, log, 'ipc'],
          env: {
            HOME: home,
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            SHELL: shell,
            LANG: 'en_US.UTF-8',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            CODEX_HOME: join(home, 'codex'),
            CLAUDE_CONFIG_DIR: join(home, 'claude'),
            ...(integration === 'agent'
              ? {
                  ...process.env,
                  CODEX_HOME: process.env.CODEX_HOME,
                  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
                }
              : integration
                ? { PATH: process.env.PATH }
                : {}),
            CFFIXED_USER_HOME: home,
            TMPDIR: home,
            CCLINK_STUDIO_TEST_FREEROUTING: freerouting,
            CCLINK_SMOKE_TERMINAL: terminal ? '1' : undefined,
            CCLINK_SMOKE_FILE_CLIPBOARD: fileClipboard ? '1' : undefined,
            CCLINK_SMOKE_KICAD: kicad ? '1' : undefined,
            CCLINK_SMOKE_HOME: home,
            ELECTRON_RUN_AS_NODE: undefined,
            CCLINK_STUDIO_UPDATE_CURRENT_VERSION: process.env.CCLINK_STUDIO_UPDATE_CURRENT_VERSION,
            CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
            ELECTRON_RENDERER_URL: rendererOrigin,
          },
        })
      } finally {
        closeSync(log)
      }
      const app = child
      console.log('Isolated Studio PID', app.pid, 'directory', directory)
      exited = once(app, 'exit')
      const views = new Map()
      let counter = 0,
        ready
      const startup = new Promise((resolve) => {
        ready = resolve
      })
      app.on('message', (message) => {
        if (message.ready) ready()
        if (message.stopped) app.checked = true
        const view = views.get(message.key)
        if (!view) return
        if (message.attached) view.attached(message.value)
        if (message.error) view.failed(new Error(message.error))
        // IPC can batch Page.getFrameTree and context creation in one tick.
        // Allow Playwright to install frame listeners between protocol events.
        if (message.packet) setImmediate(() => view.onmessage?.(message.packet))
        if (message.closed) {
          views.delete(message.key)
          view.onclose?.()
        }
      })
      app.once('exit', () => {
        for (const view of views.values()) view.onclose?.()
        views.clear()
      })
      await bounded(
        Promise.race([
          startup,
          exited.then(() => {
            throw new Error('Electron stopped during startup')
          }),
        ]),
        'Studio startup',
        60000,
      )
      async function attach(tabId, url, auxiliary = false) {
        const key = ++counter
        const transport = {
          send: (packet) => {
            if (app.connected) app.send({ key, packet })
          },
          close: () => {
            if (app.connected) app.send({ key, close: true })
          },
        }
        const attached = new Promise((resolve, reject) => {
          transport.attached = resolve
          transport.failed = reject
        })
        views.set(key, transport)
        app.send({ key, attach: { tabId, url, auxiliary } })
        try {
          await bounded(attached, 'native view')
          const page = await bounded(connectPage(transport), 'Playwright view')
          page.setDefaultTimeout(30000)
          return page
        } catch (error) {
          transport.close()
          views.delete(key)
          throw error
        }
      }
      async function fixture(action, tabId) {
        const key = ++counter
        try {
          return await bounded(
            new Promise((attached, failed) => {
              views.set(key, { attached, failed })
              app.send({ key, fixture: action, tabId })
            }),
            action,
            // Keep the outer IPC deadline beyond the Playwright action deadline so its
            // selector, lifecycle and dispatch diagnostics are preserved on failure.
            action === 'scenario:invoke' ? 45000 : 30000,
          )
        } finally {
          views.delete(key)
        }
      }
      const page = await attach()
      await page.waitForURL(rendererOrigin + '/**', {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      })
      await bounded(
        page.evaluate(() => document.readyState),
        'workbench execution context',
        12000,
      )
      // Vite can report DOMContentLoaded while the workbench is still loading its modules.
      if (development) await page.locator('.main-window').waitFor({ timeout: 90000 })
      console.log('PASS isolated workbench without Chromium debugging port or pipe')
      return {
        page,
        view: attach,
        fixture,
        auxiliary: () => attach(undefined, undefined, true),
        async waitForExit() {
          const [code] = await bounded(exited, 'main window shutdown', 60000)
          if (child === app) child = null
          assert.equal(code, 0)
        },
        interrupt: () => stopChild(true),
        close: async ({ restarting = false } = {}) => {
          if (child !== app) return
          if (restarting || !process.argv.includes('--keep-running')) return stopChild()
          for (const view of views.values()) view.close?.()
          // Keep Vite serving the inspector's window only until the developer quits it.
          app.once('exit', () => {
            if (child !== app) return
            child = null
            void stop().catch((error) => {
              console.error(error)
              process.exitCode = 1
            })
          })
        },
      }
    } catch (error) {
      console.error((await readFile(logFile, 'utf8').catch(() => '')).slice(-1400))
      await stop().catch(console.error)
      throw error
    }
  }
  return {
    rootDir,
    runDir,
    home,
    logFile,
    rendererOrigin,
    launch,
    stop,
    running: () => Boolean(child && child.exitCode === null && child.signalCode === null),
  }
}
