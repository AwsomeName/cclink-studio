import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, writeFile, lstat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { app, desktopCapturer, webContents, type WebContents } from 'electron'
import type { Page } from 'playwright-core'
import { PlaywrightViewConnection } from '../playwright/playwright-view-connection'
import type { CclinkStudioRuntimeState } from './app-runtime'
import type { CheckProfile } from './packaged-check-profile'

// Two fixed checks only. No command channel, injected script, caller-supplied
// target, or remote debugger. All inputs and outputs live in the temporary run.
export async function seedCheck({ root, workspace, profile: userData }: CheckProfile) {
  await mkdir(workspace)
  const windows = process.platform === 'win32'
  if (!windows) assert.equal(process.platform, 'darwin')
  const projectId = `studio-packaged-${Date.now()}`
  await mkdir(join(workspace, '.cclink-studio'))
  await writeFile(
    join(workspace, '.cclink-studio/project.json'),
    JSON.stringify({
      version: 1,
      projectId,
      createdAt: Date.now(),
    }),
  )
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace],
      componentSetupPageSeenVersion: 99,
    }),
  )
  await writeFile(
    join(userData, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {
        global: {
          version: 1,
          workspaceId: 'global',
          ownerKey: null,
          workspaceKey: null,
          workspacePath: null,
          updatedAt: Date.now(),
          sections: {
            projectStrip: {
              version: 3,
              openProjectPaths: [workspace],
              openRemoteWorkspaceRefs: [],
            },
          },
        },
      },
      // My Space only ever uses its fixed folder; leave it unset so the fixture stays an
      // ordinary project and the real fixed folder is never touched.
      fixedSpaces: {
        version: 1,
        personal: null,
        company: null,
        legacyDefaultPath: '',
      },
      localWorkspaces: {
        fixture: {
          workspaceKey: workspace,
          workspacePath: workspace,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId,
        },
      },
    }),
  )

  if (windows) return
  await writeFile(
    join(workspace, '朗读安装包验收.md'),
    '# 安装包朗读验收\n\n这是独立安装包中的真实中文语音，测试 English 和数字 2026。\n',
  )
  const model = join(root, 'model')
  if (existsSync(model)) {
    assert((await lstat(model)).isDirectory())
    await cp(model, join(userData, 'runtime-components', 'kokoro-tts-model', '1.1-zh'), {
      recursive: true,
      filter: async (file) => {
        const info = await lstat(file)
        assert(info.isFile() || info.isDirectory())
        return true
      },
    })
  }
}

async function waitFor<T>(
  fn: () => T | Promise<T>,
  label: string,
  timeout = 90000,
): Promise<NonNullable<T>> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await fn()
    if (value) return value
    await delay(150)
  }
  throw new Error('Timeout: ' + label)
}

async function withPage<T>(contents: WebContents, url: string, check: (page: Page) => Promise<T>) {
  const connection = new PlaywrightViewConnection({
    contents,
    signal: AbortSignal.timeout(800000),
    isCurrent: () => contents.getURL() === url,
  })
  try {
    const page = await connection.acquire()
    page.setDefaultTimeout(30000)
    assert.equal(page.url(), url)
    return await check(page)
  } finally {
    await connection.release()
  }
}

async function checkSpeech(page: Page, { workspace, root }: CheckProfile) {
  const runDir = root
  const snap = () => page.evaluate(() => window.cclinkStudio.localTts.getSnapshot())
  const closeFirstUse = page.getByRole('button', { name: '关闭首次使用' })
  if (await closeFirstUse.isVisible().catch(() => false)) await closeFirstUse.click()
  // Select only the registered temporary fixture; never the machine's real default space.
  await page.locator(`.project-strip-item[data-project-path=${JSON.stringify(workspace)}]`).click()
  await page.getByRole('button', { name: /^当前能力：/ }).click()
  const capabilities = page.getByRole('listbox', { name: '常驻能力列表' })
  await capabilities.getByRole('option', { name: '文件', exact: true }).click()
  await capabilities.waitFor({ state: 'detached' })
  await page.locator('.file-tree-item.file').filter({ hasText: '朗读安装包验收.md' }).click()
  await page.locator('.tiptap[contenteditable=true]').waitFor()
  // The previous release exposed the document button; current UX uses the bottom player.
  const oldButton = page.locator('.editor-toolbar .tts-source-button').first()
  if (await oldButton.count()) await oldButton.click()
  else {
    await page.getByLabel('展开本地朗读播放器').click()
    await page.getByRole('button', { name: '朗读当前内容', exact: true }).click()
  }
  if ((await snap()).resource?.health !== 'healthy') {
    assert(process.env.npm_config_offline !== 'true', 'Offline check requires a verified TTS model')
    if (!(await page.getByRole('button', { name: '下载并安装', exact: true }).isVisible()))
      await page.getByLabel('展开本地朗读播放器').click()
    await page.getByRole('button', { name: '下载并安装', exact: true }).click()
    await waitFor(
      async () => {
        const s = await snap()
        assert.notEqual(s.resource?.phase, 'failed', JSON.stringify(s.resource?.failure))
        return s.resource?.health === 'healthy'
      },
      'model installation',
      600_000,
    )
    await page.getByRole('button', { name: '播放', exact: true }).click()
  }
  const playing = await waitFor(async () => {
    const s = await snap()
    assert.notEqual(s.phase, 'failed', JSON.stringify(s.error))
    return s.phase === 'playing' && s
  }, 'real HTMLAudio playing event')
  assert(playing && playing.audioKey && playing.resource)
  assert.equal(playing.resource.health, 'healthy')
  const clip = await page.evaluate(
    (key) => window.cclinkStudio.localTts.audio(key),
    playing.audioKey,
  )
  assert(clip)
  const wav = Buffer.from(clip.base64, 'base64')
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert(clip.duration > 0 && wav.length > 44)
  assert(
    wav.subarray(44).some((byte) => byte !== 0),
    'Synthesized PCM must not be silent',
  )
  await writeFile(join(runDir, 'speech.wav'), wav)
  await page.screenshot({ path: join(runDir, 'playing.png') })
  await waitFor(async () => {
    const s = await snap()
    assert.notEqual(s.phase, 'failed', JSON.stringify(s.error))
    return s.phase === 'ended'
  }, 'natural playback completion')

  return {
    modelHealth: playing.resource.health,
    segmentCount: playing.segments.length,
    firstClipDuration: clip.duration,
    firstClipBytes: wav.length,
    phase: 'ended',
  }
}

async function checkWindows(
  page: Page,
  { workspace, root: evidence }: CheckProfile,
  runtime: CclinkStudioRuntimeState,
) {
  const checks = ['installed application starts without login using isolated userData']
  await page.screenshot({ path: join(evidence, 'workbench.png') })
  await page.locator('.project-strip-item.active').first().waitFor()
  const controls = await page.evaluate(() => {
    const overlay = (
      navigator as Navigator & {
        windowControlsOverlay?: { visible: boolean; getTitlebarAreaRect(): DOMRect }
      }
    ).windowControlsOverlay
    const buttons = [...document.querySelectorAll('.app-topbar-right button')]
    return {
      visible: overlay?.visible,
      left: overlay?.getTitlebarAreaRect().right ?? 0,
      width: window.innerWidth,
      right: Math.max(...buttons.map((button) => button.getBoundingClientRect().right)),
    }
  })
  assert(controls.visible, 'Native window buttons must be visible')
  assert(controls.width - controls.left > 60, JSON.stringify(controls))
  assert(
    controls.right <= controls.left,
    'Top bar overlaps window buttons: ' + JSON.stringify(controls),
  )
  checks.push('native window buttons are visible and do not cover the top bar')
  // Page screenshots omit native buttons; keep a real window capture as evidence.
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: 1600, height: 1000 },
  })
  const own = sources.find((source) => source.id === runtime.mainWindow?.getMediaSourceId())
  if (own) await writeFile(join(evidence, 'window.png'), own.thumbnail.toPNG())
  const file = join(workspace, 'windows-smoke.md')
  const fileResult = await page.evaluate(
    async ({ workspace, file }) => {
      const { ref } = await window.cclinkStudio.workspaceState.getActivation()
      if (ref.kind !== 'local' || ref.path !== workspace)
        throw new Error('Workspace was not restored')
      await window.cclinkStudio.fs.writeFile(file, '# Windows smoke\n\nFile round trip')
      return window.cclinkStudio.fs.readFile(file)
    },
    { workspace, file },
  )
  assert.match(fileResult.content, /File round trip/)
  checks.push('restored local workspace file write and read through preload IPC')

  const sessionId = `windows-smoke-${Date.now()}`
  const terminal = await page.evaluate(
    async ({ workspace, sessionId, shell }) => {
      const events: Array<{ kind: string; data?: string }> = []
      const off = window.cclinkStudio.terminal.onExecutionEvent((event) => {
        if (event.sessionId === sessionId) events.push(event)
      })
      try {
        const started = await window.cclinkStudio.terminal.startPty({
          terminalSessionId: sessionId,
          runtime: {
            location: 'local',
            transport: 'local',
            backend: 'local-shell',
            workspaceRef: { kind: 'local', path: workspace },
            cwd: workspace,
            shell,
          },
          size: { columns: 80, rows: 24 },
        })
        if (!started.success) throw new Error(started.error)
        const written = await window.cclinkStudio.terminal.writePty({
          terminalSessionId: sessionId,
          data: '@echo off\recho cclink-windows-pty>pty-result.txt\rtype pty-result.txt\r',
        })
        if (!written.success) throw new Error(written.error)
        const start = Date.now()
        while (Date.now() - start < 15_000) {
          const output = events
            .filter((event) => event.kind === 'output')
            .map((event) => event.data)
            .join('')
          if (output.includes('cclink-windows-pty')) return { started, output }
          await new Promise((resolveWait) => setTimeout(resolveWait, 100))
        }
        throw new Error('Windows PTY 没有输出')
      } finally {
        await window.cclinkStudio.terminal.terminatePty(sessionId)
        off()
      }
    },
    { workspace, sessionId, shell: 'cmd.exe' },
  )
  await waitFor(
    () =>
      readFile(join(workspace, 'pty-result.txt'), 'utf8').then(
        (text) => text.trim() === 'cclink-windows-pty',
        () => false,
      ),
    'PTY 命令实际执行',
  )
  assert.ok(terminal.started.success)
  checks.push('native Windows PTY executes a command and returns output')

  const fixture = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(
      '<!doctype html><title>Windows packaged browser</title><h1>Windows browser works</h1>',
    )
  })
  try {
    await new Promise<void>((resolve, reject) => {
      fixture.once('error', reject)
      fixture.listen(0, '127.0.0.1', resolve)
    })
    const bound = fixture.address()
    assert(bound && typeof bound === 'object')
    const url = `http://127.0.0.1:${bound.port}/`
    const dismiss = page.getByRole('button', { name: '关闭首次使用', exact: true })
    if (await dismiss.isVisible()) await dismiss.click()
    await page.locator('.tab-create-plus-button:visible').first().click()
    await page
      .getByRole('menu', { name: '新建', exact: true })
      .getByRole('menuitem', { name: '网页', exact: true })
      .click()
    const address = page.getByRole('textbox', { name: '浏览器地址', exact: true })
    const site = page.locator('.browser-site-chip:visible')
    await address.or(site).first().waitFor()
    if (!(await address.isVisible())) await site.click()
    await address.fill(url)
    await address.press('Enter')

    const manager = runtime.browserManager
    assert(manager)
    const target = await waitFor(
      () => {
        const active = manager.getActiveViewId()
        const id = active && manager.getViewRuntimeIdentity(active)?.webContentsId
        const view = id && webContents.fromId(id)
        return view && view.getURL() === url && !view.isLoadingMainFrame() && view
      },
      'embedded browser navigation',
      30000,
    )
    assert(typeof target === 'object')
    await withPage(target, url, async (browserPage) => {
      await browserPage.getByRole('heading', { name: 'Windows browser works' }).waitFor()
      await browserPage.screenshot({ path: join(evidence, 'browser.png') })
    })
    checks.push('embedded browser opens and renders a page through the workbench UI')
    return { checks }
  } finally {
    fixture.closeAllConnections()
    fixture.close()
  }
}

export async function runPackagedCheck(
  runtime: CclinkStudioRuntimeState,
  paths: CheckProfile,
  html: string,
) {
  assert.equal(app.getPath('userData'), paths.profile)
  const contents = runtime.mainWindow?.webContents
  assert(contents)
  const url = pathToFileURL(html).href
  await waitFor(
    () => contents.getURL() === url && !contents.isLoadingMainFrame(),
    'bundled renderer',
    60000,
  )
  const result = await withPage(contents, url, async (page) => {
    await page.locator('.main-window').waitFor()
    assert.equal(await page.locator('.runtime-unavailable').count(), 0)
    await page.locator('.status-bar').waitFor()
    const diagnostics = await page.evaluate(() => window.cclinkStudio.workspaceState.diagnostics())
    assert.equal(resolve(diagnostics.userDataPath), resolve(paths.profile))
    try {
      return process.platform === 'win32'
        ? await checkWindows(page, paths, runtime)
        : await checkSpeech(page, paths)
    } catch (error) {
      await page.screenshot({ path: join(paths.root, 'failed.png'), timeout: 3000 }).catch(() => {})
      throw error
    }
  })
  await writeFile(
    join(paths.root, 'result.json'),
    JSON.stringify(
      { ...result, renderer: 'file://', platform: process.platform, arch: process.arch },
      null,
      2,
    ),
    { flag: 'wx' },
  )
}
