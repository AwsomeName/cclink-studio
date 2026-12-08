// Real Electron acceptance for runtime quota status bar v3 (icons, ↻ refresh/cancel, click to
// open/close, narrow widths). Run `pnpm build` first. Disposable profile; probes the real local
// Codex / agy read-only. Screenshots go to argv[2]
// (default docs/design/runtime-quota-statusbar-v3-2026-12-07/acceptance).
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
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
  JSON.stringify({ componentSetupPageSeenVersion: 99, startupWorkspaceTarget: 'unfiled' }),
)
await writeFile(
  join(temporary, 'launch.cjs'),
  `
const {app} = require('electron');
app.setPath('documents', ${JSON.stringify(join(temporary, 'documents'))});
app.setAppPath(${JSON.stringify(repository)});
require(${JSON.stringify(join(repository, 'out/main/index.js'))});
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
  await trigger.waitFor()
  await page.waitForTimeout(3000)
  const overlay = page.locator('.fixed-space-overlay')
  if (await overlay.isVisible()) {
    await overlay.getByRole('button', { name: '关闭首次使用' }).first().click()
    await overlay.waitFor({ state: 'hidden' })
  }
  assert.match(await trigger.innerText(), /未检查/)
  assert.equal(await page.locator('.rq-gauge').count(), 0, 'gauge ring removed')
  pass('startup: ↻ + “未检查”, no gauge ring')
  await bar.screenshot({ path: join(evidence, '1-bar-unchecked.png') })

  // ↻ refreshes this machine without opening the popover.
  await refresh.click()
  await page.waitForTimeout(300)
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
  const icons = await page.locator('.rq-seg .rq-runtime-icon').count()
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

  // Cancel mid-refresh keeps the previous values.
  await refresh.click()
  await page.waitForTimeout(400)
  await refresh.click()
  await page.waitForFunction(
    () =>
      document.querySelector('.rq-refresh-btn')?.getAttribute('aria-label') ===
      '刷新本机运行时额度',
    null,
    { timeout: 30000 },
  )
  await page.waitForTimeout(500)
  const afterCancel = await trigger.innerText()
  console.log('bar after cancel:', JSON.stringify(afterCancel))
  assert.equal(
    afterCancel.replace(/\s+/g, ' ').trim(),
    values.replace(/\s+/g, ' ').trim(),
    'cancel keeps previous values',
  )
  pass('cancelling mid-refresh keeps the previous values')

  // Click toggles the popover; clicking again closes it without refreshing.
  await trigger.click()
  await popover.waitFor()
  assert.equal(await trigger.getAttribute('aria-expanded'), 'true')
  await page.waitForTimeout(1500)
  await shot('3-popover-open.png')
  const cardIcons = await popover.locator('.rq-runtime-head .rq-runtime-icon').count()
  assert.ok(cardIcons >= 1, 'popover cards carry icons')
  const busyBefore = await refresh.getAttribute('aria-label')
  await trigger.click()
  await popover.waitFor({ state: 'hidden' })
  await page.waitForTimeout(300)
  assert.equal(await popover.isVisible(), false, 'second click closes and it stays closed')
  pass(
    `click opens popover (cards with icons), second click closes it; refresh key was “${busyBefore}”`,
  )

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
  await page.waitForTimeout(400)
  assert.equal(await popover.isVisible(), true, '↻ keeps the popover open')
  pass('↻ with the popover open keeps it open')
  await refresh.click() // cancel
  await page.keyboard.press('Escape')
  await popover.waitFor({ state: 'hidden' })

  // Keyboard: Enter on the trigger opens.
  await trigger.focus()
  await page.keyboard.press('Enter')
  await popover.waitFor()
  await page.keyboard.press('Escape')
  await popover.waitFor({ state: 'hidden' })
  pass('keyboard Enter opens, Esc closes')

  for (const width of [1000, 860]) {
    await app.evaluate(
      ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 800),
      width,
    )
    await page.waitForTimeout(800)
    const visible = await page.locator('.rq-seg:visible').count()
    console.log(
      `width ${width}: visible segments ${visible}, text`,
      JSON.stringify((await trigger.innerText()).replace(/\s+/g, ' ')),
    )
    await bar.screenshot({ path: join(evidence, `4-bar-${width}.png`) })
  }
  pass('narrow widths captured')
} finally {
  await app?.close().catch(() => {})
  await rm(temporary, { recursive: true, force: true })
  clearTimeout(guard)
}
