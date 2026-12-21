// Real Electron acceptance for runtime quota status bar v3 (icons, ↻ refresh/cancel, click to
// open/close, narrow widths). Run `pnpm build` first. Disposable profile; probes the real local
// Codex / agy / Claude read-only. Set CCLINK_SMOKE_CLAUDE_QUOTA=1 to require a live subscription. Screenshots go to argv[2]
// (default docs/design/runtime-quota-statusbar-v3-2026-12-07/acceptance).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const repository = resolve(import.meta.dirname, '..')
const evidence = resolve(
  process.argv[2] ??
    join(repository, 'docs/design/runtime-quota-statusbar-v3-2026-12-07/acceptance'),
)
await mkdir(evidence, { recursive: true })
const rendererUrl = process.env.ELECTRON_RENDERER_URL || ''
const temporary = await mkdtemp(join(tmpdir(), 'studio-quota-'))
const profile = join(temporary, 'profile')
await mkdir(profile)
await mkdir(join(temporary, 'documents'))
await writeFile(
  join(profile, 'settings.json'),
  JSON.stringify({
    componentSetupPageSeenVersion: 99,
    startupWorkspaceTarget: 'unfiled',
    browserAutomationMode: 'legacy-cdp',
  }),
)
await writeFile(
  join(temporary, 'launch.cjs'),
  `
const {app, ipcMain} = require('electron');
const handle = ipcMain.handle.bind(ipcMain);
globalThis.quotaCalls = { refresh: 0, cancel: 0 };
ipcMain.handle = (channel, handler) => {
  if (!['compute-slots:refresh','compute-slots:cancel'].includes(channel)) return handle(channel, handler);
  return handle(channel, (...args) => {
    globalThis.quotaCalls[channel.split(':')[1]]++;
    return handler(...args);
  });
};
app.setPath('documents', ${JSON.stringify(join(temporary, 'documents'))});
app.setAppPath(${JSON.stringify(repository)});
require(${JSON.stringify(resolve(repository, process.env.CCLINK_SMOKE_OUT_DIR || 'out', 'main/index.js'))});
`,
)
const pass = (check) => console.log('PASS', check)
const guard = setTimeout(() => {
  console.log('TIMEOUT: acceptance exceeded 240s')
  process.exit(2)
}, 240_000)
guard.unref()
let app
try {
  // Optional disposable Web instance on this computer (CH_DATA and CH_ORIGIN).
  const withHost = process.env.CCLINK_SMOKE_CLAUDE_HOST === '1'
  if (withHost) {
    const origin = process.env.CH_ORIGIN
    assert.match(origin ?? '', /^http:\/\/127\.0\.0\.1:\d+$/)
    const { token } = JSON.parse(await readFile(join(process.env.CH_DATA, 'web/auth.json'), 'utf8'))
    await mkdir(join(profile, 'codexhost'), { mode: 0o700 })
    await writeFile(
      join(profile, 'codexhost', 'connections.json'),
      JSON.stringify({
        schemaVersion: 1,
        connections: [{ id: randomUUID(), name: '验收 Host', origin, token, addedAt: Date.now() }],
      }),
      { mode: 0o600 },
    )
  }
  app = await _electron.launch({
    executablePath: electronPath,
    args: [join(temporary, 'launch.cjs')],
    cwd: repository,
    env: Object.fromEntries(
      Object.entries({
        ...process.env,
        ELECTRON_RUN_AS_NODE: '',
        ELECTRON_RENDERER_URL: rendererUrl,
        CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      }).filter(([, value]) => value !== ''),
    ),
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  const shot = (name) => page.screenshot({ path: join(evidence, name) })
  const bar = page.locator('.rq-status')
  const refresh = page.locator('.rq-refresh-btn')
  const trigger = page.locator('[data-status-item="runtime-quota"]')
  const popover = page.locator('.rq-popover')
  const calls = () => app.evaluate(() => globalThis.quotaCalls)
  const cancelKey = page.getByRole('button', { name: '取消刷新本机运行时额度', exact: true })
  await trigger.waitFor()
  await page.waitForTimeout(3000)
  const overlay = page.locator('.fixed-space-overlay')
  if (await overlay.isVisible()) {
    await overlay.getByRole('button', { name: '关闭首次使用' }).first().click()
    await overlay.waitFor({ state: 'hidden' })
  }
  assert.match(await trigger.innerText(), /未检查/)
  assert.equal(await page.locator('.rq-gauge').count(), 0, 'gauge ring removed')
  assert.deepEqual(await calls(), { refresh: 0, cancel: 0 })
  pass('startup: ↻ + “未检查”, no gauge ring')
  await bar.screenshot({ path: join(evidence, '1-bar-unchecked.png') })

  // ↻ refreshes this machine without opening the popover.
  await refresh.click()
  await cancelKey.waitFor()
  assert.equal(await popover.isVisible(), false, '↻ must not open the popover')
  assert.equal(await refresh.getAttribute('aria-label'), '取消刷新本机运行时额度')
  pass('↻ starts a refresh; popover stays closed; key turns into cancel')
  await page.waitForFunction(
    () =>
      document.querySelector('.rq-refresh-btn')?.getAttribute('aria-label') ===
      '刷新本机运行时额度',
    null,
    { timeout: 90000 },
  )
  const icons = await page.locator('.rq-seg:visible .rq-runtime-icon').count()
  const values = await trigger.innerText()
  console.log(
    'bar after refresh:',
    JSON.stringify(values),
    'icons:',
    icons,
    'label:',
    await trigger.getAttribute('aria-label'),
  )
  assert.ok(icons >= 1, 'segments carry runtime icons')
  assert.doesNotMatch(values, /Codex|agy|Claude/, 'runtime names are gone from the bar')
  assert.equal(await popover.isVisible(), false)
  pass(`refresh done without popover; bar “${values.replace(/\s+/g, ' ').trim()}”`)
  await bar.screenshot({ path: join(evidence, '2-bar-after-refresh.png') })
  await shot('2-window-after-refresh.png')

  // Compare the observation itself: a live countdown can tick during cancellation.
  const localObservation = () =>
    page.evaluate(async () => {
      const result = await window.cclinkStudio.computeSlots.getBoard()
      if (!result.success) throw new Error(result.error.message)
      const local = result.value.nodes.find((node) => node.source === 'local')
      return { observedAt: local.observedAt, runtimes: local.runtimes }
    })
  const cached = await localObservation()
  if (withHost || process.env.CCLINK_SMOKE_CLAUDE_QUOTA === '1') {
    const entries = cached.runtimes.filter((runtime) => runtime.runtimeId === 'claude-local')
    assert.equal(entries.length, 1, 'one Claude subscription after refresh without a conversation')
    const [claude] = entries
    assert.equal(claude.errorCode, null, claude.detail ?? 'Claude probe failed')
    const windows = claude.accounts[0].windows
    for (const period of ['five_hour', 'weekly']) {
      const window = windows.find((item) => item.periodType === period && !item.scope)
      assert.equal(typeof window?.usedPercent, 'number', period)
    }
    await trigger.click()
    await popover.waitFor()
    const cards = popover.locator('.rq-card').filter({ hasText: '本机 Claude' })
    assert.equal(await cards.count(), 1)
    const cardText = await cards.innerText()
    for (const window of windows) assert.ok(cardText.includes('已用 ' + window.usedPercent + '%'))
    await cards.screenshot({ path: join(evidence, 'claude-subscription.png') })
    pass('Claude subscription windows on first refresh, no conversation')
    if (withHost) {
      const host = await page.evaluate(async () => {
        const result = await window.cclinkStudio.computeSlots.getBoard()
        if (!result.success) throw new Error(result.error.message)
        return result.value.nodes.find((node) => node.source === 'codexhost')
      })
      assert.ok(host?.online && host.thisMachine, 'expected a live loopback CodexHost')
      const hosted = host.runtimes.find((item) => item.runtimeId === 'claude-code')
      assert.ok(hosted && ['ready', 'exhausted'].includes(hosted.status), hosted?.status)
      const hostWindows = hosted.accounts.flatMap((account) => account.windows)
      const hostCard = popover
        .locator('.rq-card')
        .filter({ hasText: 'Claude Code' })
        .filter({ hasNotText: '本机 Claude' })
      assert.equal(await hostCard.count(), 0)
      await popover.locator('.rq-toggle').click()
      await hostCard.waitFor()
      const text = await hostCard.innerText()
      for (const window of windows.filter((item) => !item.scope)) {
        const other = hostWindows.find(
          (item) =>
            !item.scope &&
            (item.periodType === window.periodType ||
              (window.periodType === 'weekly' && item.periodType === 'seven_day')),
        )
        assert.equal(other?.usedPercent, window.usedPercent)
        assert.ok(text.includes('已用 ' + other.usedPercent + '%'))
      }
      await hostCard.screenshot({ path: join(evidence, 'claude-codexhost.png') })
      pass('direct and loopback Claude agree, duplicate folds and expands')
    }
    await trigger.click()
    await popover.waitFor({ state: 'hidden' })
  }
  const beforeCancel = await calls()
  await refresh.click()
  await cancelKey.click()
  await page.waitForFunction(
    () =>
      document.querySelector('.rq-refresh-btn')?.getAttribute('aria-label') ===
      '刷新本机运行时额度',
    null,
    { timeout: 30000 },
  )
  const afterCancel = await calls()
  assert.equal(afterCancel.refresh, beforeCancel.refresh + 1)
  assert.ok(afterCancel.cancel > beforeCancel.cancel, 'cancel must reach an active probe')
  assert.deepEqual(await localObservation(), cached)
  pass('cancelling mid-refresh keeps the previous values')

  // Click toggles the popover; clicking again closes it without refreshing.
  await trigger.click()
  await popover.waitFor()
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true')
  await page.waitForTimeout(1500)
  await shot('3-popover-open.png')
  const cardIcons = await popover.locator('.rq-runtime-head .rq-runtime-icon').count()
  assert.ok(cardIcons >= 1, 'popover cards carry icons')
  const beforeClose = await calls()
  await trigger.click()
  await popover.waitFor({ state: 'hidden' })
  await page.waitForTimeout(300)
  assert.equal(await popover.isVisible(), false, 'second click closes and it stays closed')
  assert.deepEqual(await calls(), beforeClose, 'closing must not issue a refresh or cancel')
  pass('click opens popover; second click closes without another probe')

  // ↻ while the popover is open neither closes it.
  await trigger.click()
  await popover.waitFor()
  await page.waitForFunction(
    () =>
      document.querySelector('.rq-refresh-btn')?.getAttribute('aria-label') ===
      '刷新本机运行时额度',
    null,
    { timeout: 90000 },
  )
  await refresh.click()
  await cancelKey.waitFor()
  assert.equal(await popover.isVisible(), true, '↻ keeps the popover open')
  pass('↻ with the popover open keeps it open')
  await cancelKey.click()
  await page.keyboard.press('Escape')
  await popover.waitFor({ state: 'hidden' })

  for (const key of ['Enter', 'Space']) {
    await trigger.focus()
    await page.keyboard.press(key)
    await popover.waitFor()
    await page.keyboard.press('Tab')
    assert.ok(
      await popover.evaluate((el) => el.contains(document.activeElement)),
      'Tab enters dialog controls',
    )
    await page.keyboard.press('Escape')
    await popover.waitFor({ state: 'hidden' })
    assert.ok(
      await trigger.evaluate((el) => el === document.activeElement),
      'Esc restores trigger focus',
    )
  }
  await trigger.click()
  await popover.waitFor()
  await page.locator('.status-bar').click({ position: { x: 1, y: 1 } })
  await popover.waitFor({ state: 'hidden' })
  pass('keyboard entry, Escape focus return and outside dismissal')

  for (const width of [1280, 1080, 1079, 1000, 880, 879, 860]) {
    await app.evaluate(
      ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 800),
      width,
    )
    await page.waitForFunction((w) => window.innerWidth === w, width)
    const wide = trigger.locator('.rq-seg:not(.rq-seg-narrow-only)')
    const cheap = wide.filter({
      has: page.locator('.rq-seg-value', { hasText: /^(按量|—|未检查)$/ }),
    })
    const expected =
      width >= 1080
        ? await wide.count()
        : width < 880
          ? 1
          : (await wide.count()) - (await cheap.count())
    const visible = await page.locator('.rq-seg:visible').count()
    assert.equal(visible, expected, `visible runs at ${width}px`)
    if (width < 880) assert.equal(await trigger.locator('.rq-seg-primary:visible').count(), 1)
    console.log(
      `width ${width}: visible segments ${visible}, text`,
      JSON.stringify((await trigger.innerText()).replace(/\s+/g, ' ')),
    )
    if (width === 1000 || width === 860)
      await bar.screenshot({ path: join(evidence, `4-bar-${width}.png`) })
  }
  pass('narrow widths captured')
} finally {
  await app?.close().catch(() => {})
  await rm(temporary, { recursive: true, force: true })
  clearTimeout(guard)
}
