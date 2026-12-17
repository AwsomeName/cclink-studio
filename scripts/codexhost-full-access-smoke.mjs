// Real CodexHost on loopback, with its own disposable data directory and Studio profile.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { _electron as electron } from 'playwright-core'

// The launcher detaches both a web supervisor and the host. Only reap this profile.
async function endSmokeProcesses(root) {
  const processes = () =>
    spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
      .stdout.split('\n')
      .filter(
        (line) =>
          line
            .trim()
            .split(/\s+/)
            .includes(root + '/host') && line.includes('@codexhost/cli'),
      )
      .map((line) => parseInt(line.trim(), 10))
      .filter((pid) => pid > 1 && pid !== process.pid)

  for (let i = 0; i < 30; i++) {
    const live = processes()
    if (!live.length) return
    if (i % 5 === 0)
      for (const pid of live) {
        try {
          process.kill(pid, i >= 20 ? 'SIGKILL' : 'SIGTERM')
        } catch (e) {
          if (e.code !== 'ESRCH') throw e
        }
      }
    await sleep(250)
  }
  assert.deepEqual(processes(), [])
}

const root = await mkdtemp(join(tmpdir(), 'studio-host-approval-'))
console.log('Isolated smoke:', root)
const project = join(root, 'project'),
  profile = join(root, 'profile'),
  data = join(root, 'host')
const machineId = randomUUID()
let app, host
try {
  for (const dir of [project, join(profile, 'codexhost'), data])
    await mkdir(dir, { recursive: true })
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  const origin = 'http://127.0.0.1:' + port
  host = spawn(
    'codexhost',
    ['web', '--data', data, '--host', '127.0.0.1', '--port', String(port)],
    { stdio: 'ignore', detached: true },
  )
  let token
  for (let i = 0; i < 100 && !token; i++) {
    await sleep(200)
    try {
      const auth = JSON.parse(await readFile(join(data, 'web', 'auth.json'), 'utf8'))
      await fetch(origin, { signal: AbortSignal.timeout(500) })
      token = auth.token
    } catch {}
  }
  assert.ok(token, 'isolated CodexHost not ready')
  await writeFile(
    join(profile, 'codexhost', 'connections.json'),
    JSON.stringify({
      schemaVersion: 1,
      connections: [{ id: machineId, name: 'Isolated Host', origin, token, addedAt: Date.now() }],
    }),
    { mode: 0o600 },
  )
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      permissionMode: 'full',
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'unfiled',
    }),
  )
  const env = { ...process.env, CCLINK_STUDIO_TEST_USER_DATA_PATH: profile }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  app = await electron.launch({ args: [resolve('.')], env })
  const page = await app.firstWindow()
  await page.waitForSelector('.main-window')
  const close = page.getByRole('button', { name: '关闭首次使用' })
  await close.waitFor({ timeout: 3000 }).catch(() => {})
  if (await close.isVisible()) await close.click()
  await page.getByRole('button', { name: '新建或打开项目' }).click()
  await page.locator('.wo-panel').getByRole('button', { name: '远程项目', exact: true }).click()
  await page.getByRole('button', { name: /CodexHost 远程/ }).click()
  await page.getByLabel('搜索项目名或粘贴路径').fill(project)
  await page.getByText('打开这个路径').click()
  const panel = page.locator('.chs-panel')
  await panel.locator('.agent-panel-status', { hasText: '已连接' }).waitFor()
  await page.evaluate(() => {
    window.__cards = 0
    new MutationObserver(() => {
      if (
        document.querySelector('.chs-dialog,.tool-confirmation-card') ||
        /待回答 ·|待审批 ·/.test(document.body.innerText)
      )
        window.__cards++
    }).observe(document.body, { subtree: true, childList: true })
  })
  await page
    .getByLabel('CodexHost 消息')
    .fill(
      '这是临时验收项目。只用 shell 执行 printf passed > probe.txt 创建文件，完成后回复 HOST_PROBE_OK，不做其他操作。',
    )
  await panel
    .locator('[data-agent-landmark="action-bar"]')
    .getByRole('button', { name: '发送' })
    .click()
  await page.waitForFunction(
    () =>
      window.__cards > 0 ||
      Array.from(document.querySelectorAll('.chs-panel .agent-message.assistant')).some(
        (m) => m.innerText.includes('HOST_PROBE_OK') && !m.classList.contains('streaming'),
      ),
    null,
    { timeout: 120000 },
  )
  assert.equal(await page.evaluate(() => window.__cards), 0)
  assert.equal(await readFile(join(project, 'probe.txt'), 'utf8'), 'passed')
  console.log('PASS: CodexHost command completed without any approval card')
} finally {
  await app?.close().catch(() => {})
  if (host?.pid) {
    try {
      process.kill(-host.pid, 'SIGTERM')
    } catch {}
    if (host.exitCode === null && host.signalCode === null)
      await Promise.race([once(host, 'exit'), sleep(3000)])
    await endSmokeProcesses(root)
  }
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
  await assert.rejects(stat(root), { code: 'ENOENT' })
}
