// Real Electron acceptance for continuing another client's Thread (ADR 0058).
// Needs `npx electron-vite build` and a disposable CodexHost Web on this computer (environment:
// scripts/codexhost-remote-workspace-smoke.mjs). Computer B's Codex Desktop is played by a
// separate official `codex app-server` process, which is what Codex Desktop itself runs and which
// shares nothing with the Host but ~/.codex. Sends a few short text-only messages to real Codex.
//   CH_PROJECT, CH_DATA   project folder and data folder of that Host
//   CODEX_BIN             codex executable; default: the one inside ChatGPT.app
//   CH_PIDS               optional: Host processes to end for the offline check
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const repository = resolve(import.meta.dirname, '..')
const origin = process.env.CH_ORIGIN ?? 'http://127.0.0.1:4410'
const project = process.env.CH_PROJECT
const dataDir = process.env.CH_DATA
assert.ok(project && dataDir, 'set CH_PROJECT and CH_DATA')
const codexBin =
  process.env.CODEX_BIN ??
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
const evidence = resolve(process.argv[2] ?? join(tmpdir(), 'codexhost-threads-evidence'))
await mkdir(evidence, { recursive: true })
const token = JSON.parse(await readFile(join(dataDir, 'web/auth.json'), 'utf8')).token
const tag = randomUUID().slice(0, 6)
const pass = (check) => console.log('PASS', check)

const machineId = randomUUID()
const temporary = await mkdtemp(join(tmpdir(), 'studio-codexhost-threads-'))
const profile = join(temporary, 'profile')
await mkdir(join(profile, 'codexhost'), { recursive: true })
await mkdir(join(temporary, 'documents'))
await writeFile(
  join(profile, 'settings.json'),
  JSON.stringify({ componentSetupPageSeenVersion: 99, startupWorkspaceTarget: 'unfiled' }),
)
await writeFile(
  join(profile, 'codexhost', 'connections.json'),
  JSON.stringify({
    schemaVersion: 1,
    connections: [{ id: machineId, name: 'Mac B', origin, token, addedAt: Date.now() }],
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

/** Codex Desktop on computer B. Refuses every approval; the prompts need none. */
async function openDesktop() {
  const child = spawn(codexBin, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] })
  const waiting = new Map()
  const turns = new Map()
  let next = 0
  const write = (value) => child.stdin.write(JSON.stringify(value) + '\n')
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    if (message.id !== undefined && message.method)
      write({ id: message.id, result: { decision: 'decline' } })
    else if (message.id !== undefined) waiting.get(message.id)?.(message)
    else if (message.method === 'turn/completed') turns.get(message.params.threadId)?.()
  })
  const call = async (method, params = {}) => {
    const id = ++next
    const answer = await new Promise((done) => {
      waiting.set(id, done)
      write({ id, method, params })
    })
    if (answer.error) throw new Error(answer.error.message)
    return answer.result
  }
  await call('initialize', {
    clientInfo: { name: 'Codex Desktop', title: 'Codex Desktop', version: '1' },
    capabilities: { experimentalApi: true },
  })
  write({ method: 'initialized' })
  return {
    call,
    async start(text) {
      const { thread } = await call('thread/start', { cwd: project, sandbox: 'read-only' })
      return { id: thread.id, done: await this.send(thread.id, text) }
    },
    /** Resolves once the turn was accepted, to a function that waits for its end. */
    async send(threadId, text) {
      const ended = new Promise((done) => turns.set(threadId, done))
      await call('turn/start', { threadId, input: [{ type: 'text', text }] })
      return () => ended
    },
    close: () =>
      new Promise((done) => {
        if (child.exitCode !== null || child.signalCode) return done()
        child.once('exit', done)
        child.kill()
      }),
  }
}

async function web(method, params) {
  const response = await fetch(origin + '/api/ch/v1/rpc', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ method, params }),
  })
  const body = await response.json()
  assert.ok(body.result, `${method}: ${JSON.stringify(body.error)}`)
  return body.result
}

let app
let page
let desktop
const guard = setTimeout(() => {
  console.log('TIMEOUT: acceptance exceeded 15 minutes')
  process.exit(2)
}, 900_000)
guard.unref()
const shot = (name) => page.screenshot({ path: join(evidence, name) })
const row = (id) => page.locator(`.project-sessions-dock [data-conversation-id="${id}"]`)
const panel = () => page.locator('.chs-panel')
const answer = (text) => panel().locator('.agent-message.assistant', { hasText: text })
const asked = (text) => panel().locator('.agent-message.user', { hasText: text })
// As in local chats a completed turn has no line of its own: the reply stands and nothing runs.
const finished = () =>
  page.locator(
    '.chs-panel:not(:has([data-agent-action="stop"])) .agent-messages > .agent-message.assistant:nth-last-child(2):not(.streaming)',
  )
const send = async (text) => {
  await panel().getByRole('textbox', { name: '对话消息', exact: true }).fill(text)
  await panel()
    .locator('[data-agent-landmark="action-bar"]')
    .getByRole('button', { name: '发送' })
    .click()
}

try {
  // B: a session from Codex Desktop, which then keeps the session open.
  desktop = await openDesktop()
  const first = await desktop.start(`不要运行命令，只回复 desk-${tag}-one`)
  await first.done()

  app = await _electron.launch({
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
  page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  await page.locator('[data-status-item="runtime-quota"]').waitFor()
  const overlay = page.locator('.fixed-space-overlay')
  if (await overlay.isVisible().catch(() => false)) {
    await overlay.getByRole('button', { name: '关闭首次使用' }).first().click()
    await overlay.waitFor({ state: 'hidden' })
  }
  await page.getByRole('button', { name: '新建或打开项目' }).click()
  await page.locator('.wo-panel').getByRole('button', { name: '远程项目', exact: true }).click()
  await page.getByRole('button', { name: /CodexHost 远程/ }).click()
  await page.getByLabel('搜索项目名或粘贴路径').fill(project)
  await page.getByRole('button', { name: '检查并打开' }).click()
  await row(first.id).waitFor()
  await shot('t1-listed.png')
  pass('A lists the session B created in Codex Desktop as soon as the project opens')

  await row(first.id).click()
  await answer(`desk-${tag}-one`).waitFor()
  await shot('t2-history.png')
  await (
    await desktop.send(first.id, `不要运行命令，只回复 desk-${tag}-two`)
  )()
  await answer(`desk-${tag}-two`).waitFor()
  pass('A shows the history, B can still write, and A follows B’s next message by itself')

  // B still has the session open: A must not lose or misplace the message.
  const message = `不要运行命令，只回复 studio-${tag}`
  await send(message)
  const consent = page.getByRole('dialog', { name: /开启 Mac B 的 CodexHost 对话/ })
  await consent.getByRole('checkbox').check()
  await consent.getByRole('button', { name: '确认开启并发送' }).click()
  await panel().getByText('正在那台电脑的另一个程序').waitFor()
  assert.equal(
    await panel().getByRole('textbox', { name: '对话消息', exact: true }).inputValue(),
    message,
  )
  await shot('t3-held.png')
  pass('while B has the session open for writing, A says so and keeps the typed message')

  await desktop.close()
  desktop = undefined
  // The Host does not know this session's permission: Studio asks once, then sends.
  const questions = []
  page.on('dialog', (dialog) => {
    questions.push(dialog.message())
    void dialog.accept()
  })
  await panel()
    .locator('[data-agent-landmark="action-bar"]')
    .getByRole('button', { name: '发送' })
    .click()
  await answer(`studio-${tag}`).waitFor({ timeout: 120_000 })
  await finished().waitFor()
  assert.ok(questions.length <= 1 && questions.every((text) => text.includes('仍要在这个会话里')))
  await shot('t4-continued.png')
  desktop = await openDesktop()
  const seen = await desktop.call('thread/read', { threadId: first.id, includeTurns: true })
  assert.equal(seen.thread.id, first.id)
  assert.equal(seen.thread.turns.length, 3)
  assert.ok(JSON.stringify(seen.thread.turns[2]).includes(`studio-${tag}`))
  pass('A continues the same Thread and B reads A’s message and the answer in it')

  // Sessions and states made elsewhere while A just watches.
  const second = await desktop.start(
    `不要运行命令。从 1 数到 400，每行一个数字，最后一行写 live-${tag}`,
  )
  await row(second.id).waitFor({ timeout: 30_000 })
  await row(second.id)
    .locator('xpath=..')
    .getByText(/运行/)
    .first()
    .waitFor({ timeout: 30_000 })
    .then(() => pass('A shows the new session B is running right now'))
  await row(second.id).click()
  await panel().getByText('可能正在另一端执行').first().waitFor()
  await shot('t5-running-elsewhere.png')
  await second.done()
  await answer(`live-${tag}`).waitFor({ timeout: 60_000 })
  await finished().waitFor()
  await shot('t6-finished.png')
  pass('the state changes to finished in A when B’s turn ends')

  const { thread } = await web('thread/start', { cwd: project })
  await page.waitForTimeout(8000)
  assert.equal(await row(thread.id).count(), 0, 'a Thread nobody wrote in is not a session')
  await web('turn/start', {
    threadId: thread.id,
    input: [{ type: 'text', text: `不要运行命令，只回复 web-${tag}` }],
  })
  await row(thread.id).waitFor({ timeout: 15_000 })
  await row(thread.id).click()
  await answer(`web-${tag}`).waitFor({ timeout: 120_000 })
  await shot('t7-web.png')
  pass('a session from CodexHost Web appears by event; an empty helper Thread does not')

  await row(first.id).click()
  await asked(`studio-${tag}`).waitFor()
  assert.equal(await row(first.id).count(), 1)
  const index = await readFile(join(profile, 'codexhost', 'remote-threads.json'), 'utf8')
  assert.ok(!index.includes(token))
  assert.equal(
    JSON.parse(await readFile(join(profile, 'codexhost', 'sessions.json'), 'utf8')).sessions.length,
    0,
    'continuing must not copy sessions into the index of sessions Studio created',
  )
  pass('Studio keeps no second copy of these sessions')

  const pids = (process.env.CH_PIDS ?? '').split(/\s+/).filter(Boolean)
  if (pids.length) {
    for (const pid of pids)
      try {
        process.kill(Number(pid), 'SIGTERM')
      } catch {
        // already gone
      }
    await panel().locator('.agent-panel-status', { hasText: '离线' }).waitFor({ timeout: 60_000 })
    await row(first.id).waitFor()
    await row(second.id).waitFor()
    await shot('t8-offline.png')
    pass('offline, the last session list stays visible')
  }
  console.log('thread ids:', first.id, second.id, thread.id)
} catch (error) {
  console.error('FAIL', error)
  if (page) await shot('failure.png').catch(() => {})
  throw error
} finally {
  await desktop?.close()
  await app?.close().catch(() => {})
  await rm(temporary, { recursive: true, force: true })
}
