// Run with pnpm dev serving the current renderer; uses a disposable Electron profile.
// Pass --timezone-only to verify the Settings selection and persistence across restart.
// Long labels / update / toast are explicit UI fixtures, with no network or Git writes.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
import { closeFirstUseDialog } from './first-use-dialog.mjs'

const repository = resolve(import.meta.dirname, '..')
const timezoneOnly = process.argv.includes('--timezone-only')
const rendererUrl = process.env.ELECTRON_RENDERER_URL || 'http://localhost:5173'
const temporary = await mkdtemp(join(tmpdir(), 'studio-clock-'))
const evidence =
  process.env.CCLINK_STUDIO_SMOKE_EVIDENCE_DIR ||
  join(repository, 'docs/testing', timezoneOnly ? 'status-bar-clock-timezone' : 'status-bar-clock')
await mkdir(evidence, { recursive: true })
await mkdir(join(temporary, 'profile'))
await mkdir(join(temporary, 'home'))
await mkdir(join(temporary, 'documents'))
await writeFile(
  join(temporary, 'profile/settings.json'),
  JSON.stringify({
    componentSetupPageSeenVersion: 99,
    browserAutomationMode: 'legacy-cdp',
    ...(timezoneOnly ? { startupWorkspaceTarget: 'unfiled' } : {}),
  }),
)
await writeFile(
  join(temporary, 'launch.cjs'),
  `
const {app} = require('electron');
app.setPath('home', ${JSON.stringify(join(temporary, 'home'))});
app.setPath('documents', ${JSON.stringify(join(temporary, 'documents'))});
app.setAppPath(${JSON.stringify(repository)});
require(${JSON.stringify(join(repository, 'out/main/index.js'))});
`,
)
let app
let page
const checks = []
const pass = (check) => {
  checks.push(check)
  console.log('PASS', check)
}
const launch = () =>
  _electron.launch({
    executablePath: electronPath,
    timeout: 60000,
    args: [join(temporary, 'launch.cjs')],
    cwd: repository,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: rendererUrl,
      CCLINK_STUDIO_TEST_USER_DATA_PATH: join(temporary, 'profile'),
    },
  })
const openClockSettings = async () => {
  if (!(await page.locator('.settings-page').isVisible())) {
    await page.locator('[title="Studio 设置"]').first().click()
  }
  await page.getByRole('button', { name: '外观', exact: true }).click()
  const select = page.getByLabel('状态栏时区', { exact: true })
  await select.waitFor()
  return select
}
const simulateSeoulAtNewYear = async () => {
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Seoul' })
  await page.clock.setFixedTime(new Date('2026-12-31T15:30:00Z'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
}
const waitForClock = (text) =>
  page.waitForFunction(
    (text) => document.querySelector('.status-bar-clock')?.title.includes(text),
    text,
  )

async function verifyTimeZoneSetting() {
  app = await launch()
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await simulateSeoulAtNewYear()
  await waitForClock('2027/01/01 周五 · 00:30（Asia/Seoul）')
  const timezone = await openClockSettings()
  assert.equal(await timezone.inputValue(), 'system')
  await timezone.selectOption('Asia/Shanghai')
  await waitForClock('2026/12/31 周四 · 23:30（Asia/Shanghai）')
  pass('choosing mainland China in Settings updates the clock across the date boundary')
  await page.locator('#studio-settings-page').getByRole('button', { name: '返回工作台' }).click()
  await page.locator('.settings-page').waitFor({ state: 'hidden' })
  await app.close()

  app = await launch()
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await simulateSeoulAtNewYear()
  await waitForClock('2026/12/31 周四 · 23:30（Asia/Shanghai）')
  const restoredTimezone = await openClockSettings()
  assert.equal(await restoredTimezone.inputValue(), 'Asia/Shanghai')
  await restoredTimezone.selectOption('system')
  await waitForClock('2027/01/01 周五 · 00:30（Asia/Seoul）')
  pass('timezone survives an Electron restart and can be switched back to system time')
}

async function addRunningWork() {
  await page.evaluate(async () => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const agent = useAgentStore.getState()
    agent.setLoading(true, agent.createConversation({ activate: false }))
  })
}

// Optional real MP4 capture in the disposable Studio window only.
async function verifyNarrowRecording() {
  const project = join(temporary, 'home', '录屏验收多状态组合')
  await mkdir(project)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, project)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).first().click()
  await page
    .getByRole('button', { name: /打开已有项目/ })
    .first()
    .click()
  await page.locator('.status-bar-workspace').filter({ hasText: '录屏验收' }).waitFor()
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(400, 780),
  )
  await page.locator('.status-more').click()
  await page
    .locator('.status-more-panel')
    .getByRole('button', { name: '录屏', exact: true })
    .click()
  await app.evaluate(({ app, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win.isFocused()) {
      app.focus({ steal: true })
      win.focus()
    }
  })
  await page.waitForFunction(() => document.hasFocus())
  await page.getByRole('button', { name: '开始录制', exact: true }).click()
  const stop = page.locator('.status-bar .recording-trigger.live')
  const failure = page.locator('.recording-popover [role="alert"]')
  await stop.or(failure).first().waitFor()
  if (await failure.isVisible()) throw Error(await failure.innerText())
  await page.waitForFunction(() =>
    /[1-9]/.test(document.querySelector('.recording-duration')?.textContent ?? ''),
  )
  assert.equal(await page.evaluate(() => innerWidth), 400)
  await addRunningWork()
  await installQuotaFixture()
  await page.evaluate(async () => {
    const { useVoiceInputStore } =
      await import('/src/features/voice-input/voice-input-controller.ts')
    window.statusFixture.setCount(8)
    useVoiceInputStore.setState({
      notice: { owner: 'fixture', action: 'copy', text: '测试文字', message: '语音文字未插入' },
    })
  })
  await page.locator('.voice-status').waitFor()
  await page.locator('[data-host-id="codexhost:fixture-8"]').waitFor()
  const combined = await checkBarBounds(400)
  assert.match(combined.fit, /stacked/, JSON.stringify(combined))
  await page.locator('.status-bar').screenshot({ path: join(evidence, 'recording-400.png') })
  await page.locator('.status-more').click()
  await page.locator('.status-more-panel').waitFor()
  await page.keyboard.press('Escape')
  await stop.click()
  await page.getByText('录屏已保存', { exact: true }).waitFor()
  const state = await page.evaluate(() =>
    window.cclinkStudio.window.recording({ action: 'status' }),
  )
  assert.equal(state.phase, 'saved')
  assert.equal(state.workspacePath, project)
  assert(state.frames > 0)
  await page.keyboard.press('Escape')
  await page.evaluate(async () => {
    const { useVoiceInputStore } =
      await import('/src/features/voice-input/voice-input-controller.ts')
    useVoiceInputStore.setState({ notice: null })
    window.statusFixture.restore()
  })
  const restored = await checkBarBounds(400)
  assert.doesNotMatch(restored.fit, /stacked/, JSON.stringify(restored))
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1461, 780),
  )
  pass('400px: More and real stop/save with pending voice text, running work and eight hosts')
}

async function installQuotaFixture() {
  // Only the fixture owns remote identities and refresh results. No pairing or network I/O.
  await page.evaluate(async () => {
    const { useRuntimeQuotaStore } =
      await import('/src/features/runtime-quota/runtime-quota-store.ts')
    const previous = useRuntimeQuotaStore.getState()
    const now = Date.now()
    const runtime = (runtimeId, usedPercent) => ({
      runtimeId,
      name: runtimeId,
      status: 'ready',
      observedAt: now,
      executionScope: 'studio-direct',
      accounts: [
        {
          accountId: runtimeId,
          displayLabel: 'fixture',
          authState: 'authenticated',
          observedAt: now,
          windows: [
            {
              windowId: runtimeId,
              label: '周',
              scope: null,
              periodType: 'weekly',
              resetsAt: null,
              usedPercent,
              observedAt: now,
            },
          ],
        },
      ],
    })
    const node = (name, idx) => ({
      name,
      nodeId: idx === 0 ? 'local' : 'codexhost:fixture-' + idx,
      source: idx === 0 ? 'local' : 'codexhost',
      thisMachine: idx === 0,
      online: idx !== 8,
      status: idx === 8 ? 'offline' : 'online',
      diagnostics: [],
      observedAt: now,
      probedAt: now,
      capabilities: { reportsQuotas: true },
      runtimes:
        idx === 0
          ? [runtime('codex', 3), runtime('antigravity', 9), runtime('claude-local', 7)]
          : [runtime('codex', 55)],
    })
    const nodes = [
      '本机',
      '美区-Air',
      '副Mac-Pro',
      '主机A',
      '主机B',
      '主机C',
      '主机D',
      '主机E',
      'GPU-01',
    ].map(node)
    const calls = []
    useRuntimeQuotaStore.setState({
      refreshIfStale: () => {},
      refreshThisMachine: async () => calls.push('local'),
      refreshNodes: async (ids) => calls.push(...ids),
    })
    window.statusFixture = {
      calls,
      restore: () => useRuntimeQuotaStore.setState(previous),
      setCount: (n) =>
        useRuntimeQuotaStore.setState({
          board: { nodes: nodes.slice(0, n + 1), sources: [], refreshedAt: now },
        }),
    }
  })
}

async function checkBarBounds(width) {
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))),
      ),
  )
  const metrics = await page.locator('.status-bar').evaluate((bar) => {
    const visible = Array.from(bar.querySelectorAll('button')).filter((b) =>
      b.checkVisibility({ visibilityProperty: true }),
    )
    const clipped = visible.filter((b) => {
      const r = b.getBoundingClientRect()
      return (
        r.left < 0 ||
        r.right > innerWidth ||
        !b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
      )
    })
    return {
      clockFits: ['.status-bar-clock', '.status-bar-center'].every((selector) => {
        const el = bar.querySelector(selector)
        return el.scrollWidth <= el.clientWidth + 1
      }),
      width: innerWidth,
      clipped: clipped.map((b) => b.title),
      text: bar.innerText.replaceAll('\n', ' '),
      fit: bar.dataset.fit,
    }
  })
  assert(metrics.clockFits, JSON.stringify(metrics))
  assert.equal(metrics.width, width)
  assert.deepEqual(metrics.clipped, [])
  return metrics
}

async function verifyRemoteLayout() {
  await installQuotaFixture()
  await page.evaluate(async () => {
    const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
    const { useFsStore } = await import('/src/stores/fs-store.ts')
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const { useUpdateStore } = await import('/src/stores/update-store.ts')
    useTabStore.setState({ activeTabId: null })
    useUpdateStore.setState((s) => ({
      snapshot: { ...s.snapshot, phase: 'idle', availableRelease: null },
    }))
    useFsStore.setState({ switchingPath: null })
    useWorkspaceStore.setState({
      activeWorkspaceRef: {
        kind: 'remote',
        transport: 'codexhost',
        endpointId: 'fixture-2',
        workspaceId: 'fixture',
        path: '/fixture',
        endpointName: '副Mac-Pro',
      },
      refreshRemoteStatus: async () => {},
    })
    window.statusFixture.setCount(2)
  })
  const resize = async (width) => {
    await page.setViewportSize({ width, height: 780 })
    const metrics = await checkBarBounds(width)
    if ([1461, 1000, 400].includes(width) && metrics.text.includes('副Mac-Pro'))
      await page
        .locator('.status-bar')
        .screenshot({ path: join(evidence, 'remote-' + width + '.png') })
  }
  const workspace = page.locator('.status-bar-workspace .status-bar-text')
  await resize(1461)
  assert(await workspace.evaluate((e) => e.scrollWidth <= e.clientWidth))
  assert.equal(await page.locator('.rq-chip-name:visible').count(), 2)
  await page.locator('[data-host-id="codexhost:fixture-1"]').click()
  await page.locator('[data-host-action]').click()
  await page.locator('.rq-refresh-btn').click()
  assert.deepEqual(await page.evaluate(() => window.statusFixture.calls), [
    'codexhost:fixture-1',
    'local',
  ])
  assert.match(await workspace.innerText(), /副Mac-Pro/)
  pass('wide remote names and separate refresh scopes without workspace activation')
  await page.evaluate(() => window.statusFixture.setCount(8))
  for (const width of [1200, 1000, 860, 770, 700, 540, 480, 400]) await resize(width)
  assert(await page.locator('[data-host-id="codexhost:fixture-8"]').isVisible())
  await page.locator('[data-host-overview]').click()
  await page.locator('.rq-host-list').waitFor()
  assert.equal(await page.locator('[data-open-host]').count(), 8)
  await page.keyboard.press('Escape')
  const more = page.locator('.status-more')
  const choose = async (name) => {
    await more.click()
    await page.locator('.status-more-panel').getByRole('button', { name }).click()
  }
  await choose(/Git/)
  await page.locator('.home-sync-panel').waitFor()
  await page.keyboard.press('Escape')
  await choose('朗读')
  await page.locator('.tts-player-panel').waitFor()
  await more.press('Enter')
  const menu = page.locator('.status-more-panel')
  await menu.waitFor()
  assert.equal(await page.locator('.tts-player-panel').count(), 0)
  await menu.getByRole('button', { name: '录屏', exact: true }).press('Enter')
  await page.locator('.recording-popover').waitFor()
  assert(await page.locator('.recording-primary').isDisabled())
  await more.press('Space')
  await menu.waitFor()
  assert.equal(await page.locator('.recording-popover').count(), 0)
  await page.keyboard.press('Escape')
  pass('keyboard activation switches between More, TTS and recording without stacking panels')
  await choose('刷新本机运行时额度')
  assert.deepEqual(await page.evaluate(() => window.statusFixture.calls), [
    'codexhost:fixture-1',
    'local',
    'local',
  ])
  await page.locator('.rq-trigger-btn').click()
  await page.locator('.rq-popover-body').waitFor()
  await page.keyboard.press('Escape')
  await page.evaluate(async () => {
    const { useFsStore } = await import('/src/stores/fs-store.ts')
    const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
    const { useGitStore } = await import('/src/stores/git-store.ts')
    const path = useGitStore.getState().workspacePath
    useFsStore.setState({ workspacePath: path })
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path } })
  })
  await page.locator('.git-status-trigger').waitFor({ state: 'attached' })
  await resize(400)
  await choose('Git 状态')
  await page.getByRole('dialog', { name: 'Git 状态', exact: true }).waitFor()
  await more.press('Enter')
  await menu.waitFor()
  assert.equal(await page.locator('.git-status-popover').count(), 0)
  await page.keyboard.press('Escape')
  await verifyDownloadActions()
  await resize(1440)
  await page.locator('.status-bar-clock').waitFor()
  pass(
    'offline host, overview, Git, TTS, recording permissions and local quota remain reachable at 400px',
  )
}

async function verifyDownloadActions() {
  for (const width of [400, 540, 700]) {
    await page.setViewportSize({ width, height: 780 })
    await page.evaluate(async () => {
      const { useToastStore } = await import('/src/components/common/Toast.tsx')
      useToastStore
        .getState()
        .show('已下载：' + '项目现场调试视频最终验收文件'.repeat(5) + '.mp4（下载）', 'success', {
          durationMs: 8000,
          actions: ['在 Finder 中显示', '打开'].map((label) => ({
            label,
            run: () => window.statusFixture.calls.push(label),
          })),
        })
    })
    await page.locator('.toast-dismiss').waitFor()
    assert.equal(await page.locator('.toast-action').count(), 2)
    await checkBarBounds(width)
    await page.locator('.toast-action').last().click()
    assert.equal(await page.evaluate(() => window.statusFixture.calls.pop()), '打开')
    await page.locator('.toast').waitFor({ state: 'detached' })
  }
  pass('long download success keeps both actions and dismissal inside the window')
}

async function verifyClockLayout() {
  app = await launch()
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (error) => console.error('renderer', error.message))
  await page.locator('.status-bar-clock').waitFor({ timeout: 90000 })
  await closeFirstUseDialog(page)
  if (process.argv.includes('--recording')) await verifyNarrowRecording()
  else await addRunningWork()
  await page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    useTabStore
      .getState()
      .openTab({ type: 'browser', title: '时钟布局验收', icon: '🌐', initialUrl: 'about:blank' })
  })
  await page.locator('.status-bar-url').waitFor({ state: 'attached' })
  await page.evaluate(async () => {
    const { useGitStore } = await import('/src/stores/git-store.ts')
    const { useUpdateStore } = await import('/src/stores/update-store.ts')
    const { useBrowserStore } = await import('/src/stores/browser-store.ts')
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const { useFsStore } = await import('/src/stores/fs-store.ts')
    const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
    const workspacePath = useFsStore.getState().workspacePath || '/fixture/status-bar'
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: workspacePath } })
    useFsStore.setState({ workspacePath })
    useGitStore.setState({
      workspacePath,
      loadWorkspace: async () => {},
      refresh: async () => {},
      snapshot: {
        workspacePath,
        availability: 'available',
        branch: 'feature/' + 'long-branch-name-'.repeat(15),
        changeCount: 123456,
        additions: 123456,
        deletions: 78910,
        conflictedCount: 0,
        changes: [],
        repositoryName: 'clock-fixture',
        detached: false,
        upstream: null,
      },
    })
    useFsStore.setState({ switchingPath: '/fixture/' + '很长的工作空间名称'.repeat(15) })
    const id = useTabStore.getState().activeTabId
    useBrowserStore.setState((state) => ({
      tabs: {
        ...state.tabs,
        [id]: { ...state.tabs[id], url: 'https://example.test/' + 'long-path/'.repeat(80) },
      },
    }))
    useUpdateStore.setState((state) => ({
      snapshot: {
        ...state.snapshot,
        phase: 'available',
        availableRelease: {
          version: '12345.67890.12345',
          tag: 'v12345.67890.12345',
          channel: 'stable',
          architecture: 'arm64',
          minimumSystemVersion: '13.0',
          publishedAt: '2026-11-10T00:00:00.000Z',
          releaseNotes: 'UI fixture',
          prerelease: false,
          asset: {
            name: 'fixture.dmg',
            size: 1024,
            url: 'https://example.test/fixture.dmg',
            sha256: '0'.repeat(64),
          },
        },
      },
    }))
  })
  const runningWork = page.getByRole('button', { name: /^后台工作 · 1 进行中$/ })
  for (const width of [1470, 1400, 1125, 1124, 1100, 900, 785, 784, 760, 640, 480]) {
    await app.evaluate(
      ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 780),
      width,
    )
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
    const layout = await page.evaluate(() => {
      const box = (node) => {
        const r = node.getBoundingClientRect()
        return { left: r.left, right: r.right, width: r.width, top: r.top, bottom: r.bottom }
      }
      const bar = document.querySelector('.status-bar')
      const clock = document.querySelector('.status-bar-clock')
      return {
        viewport: innerWidth,
        bar: box(bar),
        clock: box(clock),
        height: bar.clientHeight,
        full: getComputedStyle(document.querySelector('.status-bar-clock-full')).display !== 'none',
        sides: ['left', 'right'].map((side) => {
          const group = document.querySelector('.status-bar-' + side)
          return {
            side,
            ...box(group),
            items: [...group.children]
              .filter(
                (e) =>
                  e.getBoundingClientRect().width > 0 &&
                  getComputedStyle(e).visibility === 'visible',
              )
              .map(box),
          }
        }),
      }
    })
    assert.equal(layout.height, 24)
    if (width >= 760) assert(layout.clock.width > 0, JSON.stringify(layout))
    for (const item of [
      ...(layout.clock.width ? [layout.clock] : []),
      ...layout.sides.flatMap((side) => side.items),
    ]) {
      assert(
        item.top >= layout.bar.top - 0.5 && item.bottom <= layout.bar.bottom + 0.5,
        JSON.stringify(layout),
      )
    }
    const [left, right] = layout.sides
    assert(
      left.left >= 0 && right.right <= layout.viewport && left.right <= right.left,
      JSON.stringify(layout),
    )
    if (layout.clock.width) {
      assert(left.right <= layout.clock.left && layout.clock.right <= right.left)
      if (Math.abs(left.width - right.width) < 1)
        assert(Math.abs((layout.clock.left + layout.clock.right) / 2 - layout.viewport / 2) < 1)
    }
    if (width >= 1400) assert(layout.full)
    assert(await runningWork.isVisible())
    for (const side of layout.sides) {
      let previous = side.left
      for (const item of side.items) {
        assert(item.left >= previous - 1 && item.right <= side.right + 1, JSON.stringify(layout))
        previous = item.right
      }
    }
    if ([1400, 900, 640].includes(width))
      await page.screenshot({ path: join(evidence, `width-${width}.png`) })
    pass(`width ${width}: adaptive, 24px high, correct format, long labels contained`)
  }
  await runningWork.click()
  await page
    .getByRole('region', { name: '后台工作' })
    .getByRole('heading', { name: '进行中' })
    .waitFor()
  await page.keyboard.press('Escape')
  pass('running work remains accessible at the narrowest width')
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(900, 780),
  )
  await page.locator('.git-status-trigger').click()
  const popover = page.getByRole('dialog', { name: 'Git 状态', exact: true })
  await popover.waitFor()
  const hit = await popover.evaluate((e) => {
    const r = e.getBoundingClientRect()
    return e.contains(document.elementFromPoint(r.x + 20, r.y + 20))
  })
  assert(hit, 'Git popover must not be clipped by the new layout')
  await page.keyboard.press('Escape')
  if (await page.locator('.status-more').isVisible()) {
    await page.locator('.status-more').click()
    await page
      .locator('.status-more-panel button')
      .filter({ hasText: /可更新至|检查更新/ })
      .click()
  } else await page.locator('.update-badge').click()
  await page.locator('.update-panel').waitFor()
  await page.keyboard.press('Escape')
  pass('Git popover and update panel remain usable')

  await verifyRemoteLayout()
  await page.clock.install({ time: new Date('2026-12-31T23:59:59') })
  await page.clock.pauseAt(new Date('2026-12-31T23:59:59'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  assert.match(await page.locator('.status-bar-clock').innerText(), /12\/31.* · 23:59/)
  await page.clock.runFor(1000)
  await page.waitForFunction(() =>
    document.querySelector('.status-bar-clock').textContent.includes('01/01 · 00:00'),
  )
  assert.match(await page.locator('.status-bar-clock').getAttribute('title'), /2027\/01\/01 周五/)
  await page.clock.fastForward(7 * 60 * 60 * 1000)
  assert.match(await page.locator('.status-bar-clock').innerText(), /07:00/)
  await page.clock.setSystemTime(new Date('2027-01-02T09:18:00'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.waitForFunction(() =>
    document.querySelector('.status-bar-clock').textContent.includes('01/02 · 09:18'),
  )
  pass('minute rollover, new year, delayed timer and focus catch-up use current wall time')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'America/New_York' })
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  assert.match(await page.locator('.status-bar-clock').getAttribute('title'), /America\/New_York/)
  pass('timezone changes are reflected without remounting the clock')
  await page.evaluate(async () => {
    const { useToastStore } = await import('/src/components/common/Toast.tsx')
    useToastStore
      .getState()
      .show('这是很长的提示消息，用于确认它不会覆盖左右信息。'.repeat(10), 'error')
  })
  await page.locator('.toast').waitFor()
  assert.equal(await page.locator('.status-bar-clock').isVisible(), false)
  const toast = await page.locator('.toast').boundingBox()
  const center = await page.locator('.status-bar-center').boundingBox()
  assert(toast.x >= center.x - 1 && toast.x + toast.width <= center.x + center.width + 1)
  await page.clock.runFor(8100)
  await page.locator('.status-bar-clock').waitFor()
  pass('long toast replaces the clock within the center slot, then restores it')
}

try {
  if (timezoneOnly) await verifyTimeZoneSetting()
  else await verifyClockLayout()
  await writeFile(
    join(evidence, 'result.json'),
    JSON.stringify(
      { checks, rendererUrl, clockTests: 'simulated time; no OS sleep or system clock changes' },
      null,
      2,
    ) + '\n',
  )
} catch (error) {
  await page?.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {})
  throw error
} finally {
  // Exit only this disposable instance; a fixture may intentionally leave UI state
  // (such as workspace switching) that would block the normal close confirmation.
  const child = app?.process()
  const exited =
    child && child.exitCode === null
      ? new Promise((done) => child.once('exit', done))
      : Promise.resolve()
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await exited
  await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
