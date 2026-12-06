// Real Electron acceptance for the runtime quota entry (status bar, popover, local CodexHost
// import, Agent runtime menu, settings board). Run `pnpm build` first. Disposable profile; probes
// the real local Codex / agy / CodexHost on this computer, read-only. Screenshots go to argv[2]
// (default docs/design/runtime-quota-2026-12-06/acceptance).
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execSync } from 'node:child_process'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const repository = resolve(import.meta.dirname, '..')
const evidence = resolve(
  process.argv[2] ?? join(repository, 'docs/design/runtime-quota-2026-12-06/acceptance'),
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
  await page.setViewportSize?.({ width: 1440, height: 900 })
  const item = page.locator('[data-status-item="runtime-quota"]')
  await item.waitFor()
  await page.waitForTimeout(4000)
  assert.match(await item.innerText(), /额度 · 未检查/)
  const pid = app.process().pid
  const rows = execSync('ps -A -o pid=,ppid=,command=')
    .toString()
    .split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
  const tree = new Set([pid])
  for (let changed = true; changed; ) {
    changed = false
    for (const [, child, parent] of rows)
      if (tree.has(Number(parent)) && !tree.has(Number(child))) {
        tree.add(Number(child))
        changed = true
      }
  }
  const probes = rows.filter(
    ([, child, , command]) =>
      tree.has(Number(child)) && /app-server|agy usage|agy --version/.test(command),
  )
  assert.equal(probes.length, 0, 'startup must not start codex app-server or agy usage')
  pass('startup: status bar shows “额度 · 未检查” and no probe process was started')
  await page.screenshot({ path: join(evidence, '1-startup.png') })

  const overlay = page.locator('.fixed-space-overlay')
  if (await overlay.isVisible()) {
    await overlay.getByRole('button', { name: '关闭首次使用' }).first().click()
    await overlay.waitFor({ state: 'hidden' })
  }
  await item.click()
  const popover = page.locator('.rq-popover')
  await popover.waitFor()
  pass('clicking the status item opens the popover')
  await page.waitForFunction(
    () => !document.querySelector('.rq-popover')?.textContent?.includes('正在检查'),
    null,
    { timeout: 60000 },
  )
  const popText = await popover.innerText()
  console.log('---- popover ----\n' + popText + '\n-----------------')
  assert.match(popText, /Codex/)
  assert.match(popText, /Antigravity/)
  assert.match(popText, /Claude Code/)
  const label = await item.innerText()
  assert.doesNotMatch(label, /未检查/)
  pass(`popover refreshed this machine; status bar now “${label.trim()}”`)
  await page.screenshot({ path: join(evidence, '2-popover-after-refresh.png') })

  const discovery = popover.locator('.rq-discovery')
  if (await discovery.isVisible()) {
    pass('local CodexHost was detected and offered for import')
    const connections = join(profile, 'codexhost', 'connections.json')
    const before = await readFile(connections, 'utf8').catch(() => null)
    assert.equal(before, null, 'nothing is saved before confirmation')
    await discovery.getByRole('button', { name: '一键接入' }).click()
    const dialog = page.locator('.rq-dialog')
    await dialog.waitFor()
    await page.screenshot({ path: join(evidence, '3-import-confirm.png') })
    assert.equal(await readFile(connections, 'utf8').catch(() => null), null)
    pass('the confirmation dialog shows and nothing is saved yet')
    await dialog.getByRole('button', { name: '确认接入' }).click()
    await dialog.waitFor({ state: 'hidden', timeout: 30000 })
    await popover.waitFor()
    await page.waitForFunction(
      () => document.querySelector('.rq-popover')?.textContent?.includes('本机 CodexHost'),
      null,
      { timeout: 30000 },
    )
    await page.waitForTimeout(1500)
    const saved = await readFile(connections, 'utf8')
    assert.match(saved, /127\.0\.0\.1:4400/)
    const after = await popover.innerText()
    console.log('---- popover after import ----\n' + after + '\n-----------------')
    assert.doesNotMatch(after, /token=/)
    pass('confirmed import saves the loopback node and shows it in the popover')
    await page.screenshot({ path: join(evidence, '4-popover-with-codexhost.png') })
  } else {
    console.log('SKIP local CodexHost not running or already imported')
  }

  await page.keyboard.press('Escape')
  await popover.waitFor({ state: 'hidden' })
  await page.locator('[title="运行环境"]').first().click()
  const menu = page.locator('.agent-runtime-menu')
  await menu.waitFor()
  await menu.locator('.agent-runtime-quota').waitFor()
  const quotaText = await menu.locator('.agent-runtime-quota').innerText()
  console.log('runtime menu quota:', quotaText)
  assert.match(quotaText, /额度：.*已用 \d+/)
  await page.screenshot({ path: join(evidence, '6-runtime-menu.png') })
  pass('Agent “运行环境” menu shows the cached Codex quota without probing')
  await page.keyboard.press('Escape')
  await item.click()
  await popover.waitFor()
  await popover.getByRole('button', { name: '完整看板 ↗' }).click()
  await page.locator('.compute-slots h2', { hasText: '运行时额度' }).waitFor()
  pass('“完整看板” opens Settings → 运行时额度')
  await page.waitForTimeout(1500)
  await page.screenshot({ path: join(evidence, '5-settings-board.png'), fullPage: true })
  await page.getByRole('button', { name: '查看历史 Token 用量 ↗' }).click()
  await page.locator('.model-usage-settings').waitFor()
  await page.getByRole('button', { name: '查看各运行时实时套餐额度 ↗' }).click()
  await page.locator('.compute-slots').waitFor()
  pass('运行时额度 ⇄ 模型用量 links work both ways')
} finally {
  await app?.close().catch(() => {})
  await rm(temporary, { recursive: true, force: true })
  console.log('cleaned', temporary)
}
