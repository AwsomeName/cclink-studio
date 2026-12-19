// Real Electron acceptance for conversations in a CodexHost remote workspace (ADR 0045 P1).
// Run `npx electron-vite build` first and start a disposable CodexHost Web (see
// scripts/codexhost-remote-workspace-smoke.mjs for the environment). This sends real messages
// to Codex on that Host. CH_PIDS lists the CodexHost processes to kill for the offline check.
// The token is read from CH_DATA/web/auth.json into the disposable profile and never printed.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const repository = resolve(import.meta.dirname, '..')
const origin = process.env.CH_ORIGIN ?? 'http://127.0.0.1:4410'
const project = process.env.CH_PROJECT
const dataDir = process.env.CH_DATA
assert.ok(project && dataDir, 'set CH_PROJECT and CH_DATA')
const evidence = resolve(process.argv[2] ?? join(tmpdir(), 'codexhost-conversation-evidence'))
await mkdir(evidence, { recursive: true })
const token = JSON.parse(await readFile(join(dataDir, 'web/auth.json'), 'utf8')).token
const target = join(project, 'test-p1.txt')
await rm(target, { force: true })

const machineId = randomUUID()
const temporary = await mkdtemp(join(tmpdir(), 'studio-codexhost-conversation-'))
const profile = join(temporary, 'profile')
await mkdir(join(profile, 'codexhost'), { recursive: true })
await mkdir(join(temporary, 'documents'))
await writeFile(
  join(profile, 'settings.json'),
  JSON.stringify({
    permissionMode: 'strict',
    componentSetupPageSeenVersion: 99,
    startupWorkspaceTarget: 'unfiled',
  }),
)
await writeFile(
  join(profile, 'codexhost', 'connections.json'),
  JSON.stringify({
    schemaVersion: 1,
    connections: [{ id: machineId, name: 'Acceptance Mac', origin, token, addedAt: Date.now() }],
  }),
  { mode: 0o600 },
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
  console.log('TIMEOUT: acceptance exceeded 15 minutes')
  process.exit(2)
}, 900_000)
guard.unref()

/** Plays the CodexHost Web: talks to the same Thread over the client channel. */
async function web(path, body) {
  const response = await fetch(origin + path, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return response.json()
}

async function launch() {
  const app = await _electron.launch({
    executablePath: electronPath,
    args: [join(temporary, 'launch.cjs')],
    cwd: repository,
    env: Object.fromEntries(
      Object.entries({
        ...process.env,
        ELECTRON_RUN_AS_NODE: '',
        ELECTRON_RENDERER_URL: '',
        CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      }).filter(([, value]) => value !== ''),
    ),
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  await page.locator('[data-status-item="runtime-quota"]').waitFor()
  const overlay = page.locator('.fixed-space-overlay')
  if (await overlay.isVisible().catch(() => false)) {
    await overlay.getByRole('button', { name: '关闭首次使用' }).first().click()
    await overlay.waitFor({ state: 'hidden' })
  }
  return { app, page }
}

let app
let page
const shot = (name) => page.screenshot({ path: join(evidence, name) })
const lastTurnState = () => page.locator('.chs-panel .agent-timeline-status').last()
// As in local chats a completed turn has no line of its own: the reply stands and nothing runs.
const finished = () =>
  page.locator(
    '.chs-panel:not(:has([data-agent-action="stop"])) .agent-messages > .agent-message.assistant:nth-last-child(2):not(.streaming)',
  )

async function sendInPanel(text) {
  await page
    .locator('.chs-panel')
    .getByRole('textbox', { name: '对话消息', exact: true })
    .fill(text)
  await page
    .locator('.chs-panel [data-agent-landmark="action-bar"]')
    .getByRole('button', { name: '发送' })
    .click()
}

try {
  ;({ app, page } = await launch())
  await page.getByRole('button', { name: '新建或打开项目' }).click()
  await page.locator('.wo-panel').getByRole('button', { name: '远程项目', exact: true }).click()
  await page.getByRole('button', { name: /CodexHost 远程/ }).click()
  await page.getByLabel('搜索项目名或粘贴路径').fill(project)
  await page.getByRole('button', { name: '检查并打开' }).click()
  const panel = page.locator('.chs-panel')
  await panel.waitFor()
  await panel.locator('[data-agent-action="runtime"]').click()
  await page.locator('[data-runtime-option="codex"]:enabled').waitFor({ timeout: 2000 })
  await page.keyboard.press('Escape')
  await panel.locator('.agent-panel-status', { hasText: '已连接' }).waitFor()
  await shot('c1-panel.png')
  pass('the workspace panel connects to the machine and offers a new session')

  // 1. First send asks for the whole-computer risk, then sends without retyping.
  const ask =
    '在项目根目录用 shell 命令 printf hello > test-p1.txt 创建文件，不要做别的，完成后回复 ok。'
  await sendInPanel(ask)
  const dialog = page.getByRole('dialog', { name: /开启 Acceptance Mac 的 CodexHost 对话/ })
  await dialog.waitFor()
  assert.ok(await dialog.getByRole('button', { name: '确认开启并发送' }).isDisabled())
  await shot('c2-consent.png')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认开启并发送' }).click()
  await dialog.waitFor({ state: 'hidden' })
  pass('the first send asks to confirm the whole-computer risk, then sends the message')

  // 2. Deny: the turn is interrupted and no file is written.
  const card = page.locator('.chs-panel .tool-confirmation-card').first()
  await card.waitFor({ timeout: 120_000 })
  assert.match(
    await card.innerText(),
    /拒绝会直接停止当前轮次|拒绝这次审批会直接停止|“拒绝并停止本轮”会中断当前轮次/,
  )
  await shot('c3-approval.png')
  await card.getByRole('button', { name: '拒绝并停止本轮' }).click()
  await lastTurnState()
    .filter({ hasText: '已中断（拒绝审批终止本轮）' })
    .waitFor({ timeout: 60_000 })
  assert.equal(existsSync(target), false, 'denied write must not create the file')
  await shot('c4-denied.png')
  pass('“拒绝并停止本轮” ends the turn as 已中断（拒绝审批终止本轮）; no file was written')

  // 3. Allow once: the file is written and the turn completes.
  await sendInPanel(ask)
  for (let round = 0; round < 5; round += 1) {
    const done = finished()
    const approval = page.locator('.chs-panel .tool-confirmation-card').first()
    await Promise.race([done.waitFor({ timeout: 120_000 }), approval.waitFor({ timeout: 120_000 })])
    if (await done.isVisible()) break
    await approval.getByRole('button', { name: '仅本次允许' }).click()
    await approval.waitFor({ state: 'detached', timeout: 30_000 }).catch(() => {})
  }
  await finished().waitFor({ timeout: 120_000 })
  assert.equal((await readFile(target, 'utf8')).trim(), 'hello')
  const studioMessages = panel.locator('.agent-message.user', { hasText: ask })
  assert.equal(await studioMessages.count(), 2)
  assert.equal(await studioMessages.filter({ hasText: '同步追加 ·' }).count(), 0)
  await shot('c5-allowed.png')
  pass('“仅本次允许” lets Codex write test-p1.txt (hello) and the turn ends 已完成')

  assert.equal(await panel.getByText('远端已结束此审批').count(), 0, 'Studio answered it itself')

  // 4. A message sent from the CodexHost Web side shows up without touching Studio.
  const index = JSON.parse(await readFile(join(profile, 'codexhost', 'sessions.json'), 'utf8'))
  const threadId = index.sessions[0].id
  assert.equal(index.sessions.length, 1)
  assert.ok(!JSON.stringify(index).includes(token))
  const started = await web('/api/ch/v1/rpc', {
    method: 'turn/start',
    params: {
      threadId,
      input: [{ type: 'text', text: '这条来自 Web：不要运行任何命令，只回复 web-sync-ok' }],
    },
  })
  assert.ok(started.result, 'web turn/start accepted')
  await page
    .locator('.chs-panel .agent-message.user', { hasText: '同步追加 · 这条来自 Web' })
    .waitFor({ timeout: 60_000 })
  await page
    .locator('.chs-panel .agent-message.assistant', { hasText: 'web-sync-ok' })
    .waitFor({ timeout: 120_000 })
  await shot('c6-web-sync.png')
  pass('a message added from the CodexHost Web side appears in Studio by itself')

  // 5. Stop a long turn.
  await finished().waitFor({ timeout: 120_000 })
  await sendInPanel('运行 shell 命令 sleep 120，然后回复 done。')
  const stopButton = page
    .locator('.chs-panel [data-agent-landmark="action-bar"]')
    .getByRole('button', { name: '停止' })
  await stopButton.waitFor({ timeout: 60_000 })
  const pending = page.locator('.chs-panel .tool-confirmation-card').first()
  if (await pending.isVisible({ timeout: 15_000 }).catch(() => false)) {
    await pending.getByRole('button', { name: '仅本次允许' }).click()
  }
  await page.waitForTimeout(4000)
  await stopButton.click()
  await lastTurnState().filter({ hasText: '已中断（手动停止）' }).waitFor({ timeout: 60_000 })
  await shot('c7-stopped.png')
  pass('停止 interrupts the running turn: 已中断（手动停止）')

  // 6. Restart Studio: the workspace and its Studio-created session come back.
  await app.close()
  ;({ app, page } = await launch())
  const strip = page.getByRole('button', { name: /proj/ }).first()
  await strip.waitFor()
  await strip.click()
  await page.locator('.chs-panel .agent-panel-status', { hasText: '已连接' }).waitFor()
  await page
    .locator('.chs-panel .agent-message.assistant', { hasText: 'web-sync-ok' })
    .waitFor({ timeout: 60_000 })
  await shot('c8-restored.png')
  pass('after restarting Studio the workspace and its session are restored from CodexHost')

  // 7. Quit CodexHost completely: the workspace goes offline; local work is unaffected.
  const pids = (process.env.CH_PIDS ?? '').split(/\s+/).filter(Boolean)
  assert.ok(pids.length, 'set CH_PIDS to the CodexHost process ids')
  for (const pid of pids) {
    try {
      process.kill(Number(pid), 'SIGTERM')
    } catch {
      // already gone
    }
  }
  const quitAt = Date.now()
  await page
    .locator('.chs-panel .agent-panel-status', { hasText: '离线' })
    .waitFor({ timeout: 60_000 })
  const offlineAfter = Math.round((Date.now() - quitAt) / 1000)
  assert.ok(
    await page
      .locator('.chs-panel [data-agent-landmark="action-bar"]')
      .getByRole('button', { name: '发送' })
      .isDisabled(),
  )
  await shot('c9-offline.png')
  pass(`after CodexHost quits the workspace shows 离线 in ${offlineAfter}s and cannot send`)

  await page.getByRole('button', { name: '新建或打开项目' }).click()
  await page.getByRole('button', { name: '更多方式' }).click()
  await page.getByRole('button', { name: '进入未归档' }).click()
  await page.getByText('我们应该在 未归档 中构建什么').waitFor()
  assert.ok(
    await page
      .getByPlaceholder(/输入消息，@ 挂资源/)
      .first()
      .isEnabled(),
  )
  await shot('c10-local.png')
  pass('local work keeps working: 未归档 opens and the local Agent composer is usable')

  assert.equal(
    await page.evaluate((secret) => document.documentElement.outerHTML.includes(secret), token),
    false,
  )
  pass('the CodexHost token is not in the renderer')
} catch (error) {
  if (page) await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => {})
  throw error
} finally {
  await app?.close().catch(() => {})
  await rm(temporary, { recursive: true, force: true })
  console.log('cleaned', temporary)
}
