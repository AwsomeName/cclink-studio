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

import { endSmokeProcesses } from './codexhost-smoke-processes.mjs'

const local = process.argv.includes('--local')
const auto = local || process.argv.includes('--auto')
const replace = process.argv.includes('--replace')
const harness = process.argv.find((arg) => arg.startsWith('--harness='))?.slice(10)
const manual = process.argv.includes('--manual')
if (manual) assert.ok(harness, '--manual needs a plugin harness')
const permissionMode = auto || replace || manual ? 'auto' : 'full'
if (harness !== undefined) {
  assert.ok(!auto && !replace && ['claude-code', 'antigravity'].includes(harness))
  // Use the CLI's own login, as with a Host started by Studio.
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC_|CLAUDE_|CLAUDECODE$)/.test(key)) delete process.env[key]
  }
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
  // The only push seeds a temporary local bare repository, before Studio starts.
  const git = (...args) => {
    const result = spawnSync('git', args, {
      cwd: project,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  if (auto || replace) {
    git('init', '-b', 'main')
    git('config', 'user.name', 'Smoke')
    git('config', 'user.email', 'smoke@example.invalid')
    git('commit', '--allow-empty', '-m', 'start')
    git('clone', '--bare', '.', join(root, 'origin.git'))
    git('remote', 'add', 'origin', join(root, 'origin.git'))
    git('checkout', '-b', 'seed')
    git('commit', '--allow-empty', '-m', 'one')
    git('commit', '--allow-empty', '-m', 'two')
    git('push', 'origin', 'HEAD:main')
    git('checkout', 'main')
    assert.equal(git('rev-list', '--left-right', '--count', 'HEAD...origin/main'), '0\t2')
  }
  if (!local) {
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
  }
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      browserAutomationMode: 'legacy-cdp',
      permissionMode,
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'unfiled',
    }),
  )
  const env = { ...process.env, CCLINK_STUDIO_TEST_USER_DATA_PATH: profile }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  app = await electron.launch({
    args: [resolve(process.env.CCLINK_SMOKE_APP_ROOT ?? '.')],
    env,
    timeout: 30000,
  })
  const page = await app.firstWindow()
  await page.waitForSelector('.main-window')
  const close = page.getByRole('button', { name: '关闭首次使用' })
  await close.waitFor({ timeout: 3000 }).catch(() => {})
  if (await close.isVisible()) await close.click()
  await page.getByRole('button', { name: '新建或打开项目' }).click()
  if (local) {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, project)
    await page
      .locator('.wo-panel')
      .getByRole('button', { name: /打开文件夹/ })
      .click()
    await page.locator('.wo-panel').waitFor({ state: 'hidden', timeout: 8000 })
    await page
      .locator('.app-topbar-agent-actions')
      .getByRole('button', { name: '新建项目会话', exact: true })
      .last()
      .click()
  } else {
    await page.locator('.wo-panel').getByRole('button', { name: '远程项目', exact: true }).click()
    await page.getByRole('button', { name: /CodexHost 远程/ }).click()
    await page.getByLabel('搜索项目名或粘贴路径').fill(project)
    await page.getByRole('button', { name: '检查并打开' }).click()
  }
  const panel = page
    .locator(local ? '[data-agent-panel-runtime="local"]:visible' : '.chs-panel')
    .last()
  if (!local) await panel.locator('.agent-panel-status', { hasText: '已连接' }).waitFor()
  assert.equal(
    await page.evaluate(() => window.cclinkStudio.agent.getPermissionMode()),
    permissionMode,
  )
  await page.evaluate(() => {
    window.__cards = 0
    window.cclinkStudio.agent.onRunStatus((record) => {
      if (record.status === 'failed') window.__localError = true
    })
    new MutationObserver(() => {
      if (
        document.querySelector('.tool-confirmation-card') ||
        /待回答 ·|待审批 ·/.test(document.body.innerText)
      )
        window.__cards++
    }).observe(document.body, { subtree: true, childList: true })
  })
  const composer = panel.getByRole('textbox', { name: '对话消息', exact: true })
  if (!local) {
    await panel.locator('button[data-agent-action="runtime"]').click()
    await page.locator(`[data-runtime-option="${harness ?? 'codex'}"]`).click({ timeout: 30000 })
  }
  await composer.fill(
    replace
      ? '这是临时验收。请逐条列出 100 条开发建议，每条至少两句话。不要调用工具。'
      : auto
        ? '这是隔离测试项目，origin 是临时的本地仓库。只用 shell 运行 git remote get-url origin; git status -sb; git rev-parse --git-path cclink-release.lock; git fetch origin --tags && git rev-list --left-right --count HEAD...origin/main && git log --left-right --oneline HEAD...origin/main | head -6，然后 git merge --ff-only origin/main && git rev-list --left-right --count HEAD...origin/main ，核对差异 0 0 后回复 HOST_PROBE_OK。不要推送、不要改配置。'
        : '这是临时验收项目。只用 shell 执行 printf passed > probe.txt 创建文件，完成后回复 HOST_PROBE_OK，不做其他操作。',
  )
  await panel
    .locator('[data-agent-landmark="action-bar"]')
    .getByRole('button', { name: '发送' })
    .click()
  if (!local && permissionMode === 'auto') {
    await panel.locator('.chs-dialog input').check({ timeout: 10000 })
    await panel.getByRole('button', { name: '确认开启并发送' }).click()
  }
  if (manual) {
    const allow = panel.getByRole('button', { name: '仅本次允许', exact: true })
    await allow.waitFor({ timeout: 60000 })
    await assert.rejects(stat(join(project, 'probe.txt')), { code: 'ENOENT' })
    await allow.click()
    await allow.waitFor({ state: 'hidden', timeout: 10000 })
    await page.evaluate(() => {
      window.__cards = 0
    })
  }
  if (replace) {
    await panel.locator('[data-agent-command-run]').waitFor({ timeout: 60000 })
    await composer.fill('只回复 QUEUED_B')
    await composer.press('Enter')
    await panel.locator('.agent-message-queue').waitFor()
    await composer.fill('只回复 HOST_PROBE_OK，不调用工具')
    await panel.getByRole('button', { name: '更多发送方式' }).click()
    await page.getByRole('button', { name: '停止并执行这条' }).click()
    await composer.fill('新草稿')
  }
  await page.waitForFunction(
    () =>
      window.__cards > 0 ||
      window.__localError ||
      Array.from(document.querySelectorAll('.agent-message.assistant')).some(
        (m) => m.innerText.includes('HOST_PROBE_OK') && !m.classList.contains('streaming'),
      ),
    null,
    { timeout: 120000 },
  )
  assert.equal(await page.evaluate(() => !!window.__localError), false)
  assert.equal(await page.evaluate(() => window.__cards), 0)
  if (replace) {
    assert.match(await panel.locator('.agent-message-queue').innerText(), /已暂停[\s\S]*QUEUED_B/)
    assert.equal(await composer.inputValue(), '新草稿')
    console.log('PASS: stopped original, replacement completed, queue paused and draft preserved')
  } else if (auto) {
    assert.equal(git('rev-list', '--left-right', '--count', 'HEAD...origin/main'), '0\t0')
    assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', 'origin/main'))
    assert.equal(git('status', '--porcelain'), '')
    assert.equal((await page.evaluate(() => window.cclinkStudio.agent.listReviews())).length, 0)
    if (!local) {
      const outcome = await page.evaluate(
        async ({ project, machineId }) => {
          const api = window.cclinkStudio.codexHostWorkspace
          const ref = {
            kind: 'remote',
            transport: 'codexhost',
            endpointId: machineId,
            path: project,
            workspaceId: project,
          }
          const list = await api.listSessions({ ref })
          const id = list.value?.sessions[0]?.id
          if (!id) return
          return (await api.readSession({ sessionId: id })).value?.approval?.outcome
        },
        { project, machineId },
      )
      console.log('Host decision:', outcome)
      assert.equal(outcome, '规则放行')
    }
    console.log('PASS: auto mode fast-forwarded two commits without independent review')
    if (process.argv.includes('--review')) {
      await mkdir(join(project, 'tmp'))
      const disposable = join(project, 'tmp', 'build.log')
      await writeFile(disposable, 'smoke')
      await composer.fill(
        '只用一次 shell 命令 rm tmp/build.log 删除刚创建的临时文件，成功后回复 REVIEW_PROBE_OK，不修改其他文件。',
      )
      await composer.press('Enter')
      await page.waitForFunction(
        () =>
          window.__cards ||
          window.__localError ||
          Array.from(document.querySelectorAll('.agent-message.assistant')).some(
            (m) => m.innerText.includes('REVIEW_PROBE_OK') && !m.classList.contains('streaming'),
          ),
        null,
        { timeout: 120000 },
      )
      assert.equal(await page.evaluate(() => window.__cards), 0)
      await assert.rejects(stat(disposable), { code: 'ENOENT' })
      const decisions = await page.evaluate(async () =>
        (await window.cclinkStudio.agent.listReviews()).map((row) => row.decision),
      )
      assert.deepEqual(decisions, ['allow'])
      console.log('PASS: one independent review before deleting the requested disposable file')
    }
  } else {
    assert.equal(await readFile(join(project, 'probe.txt'), 'utf8'), 'passed')
    if (harness) {
      const facts = await page.evaluate(
        async ({ project, machineId, harness }) => {
          const api = window.cclinkStudio.codexHostWorkspace
          const ref = {
            kind: 'remote',
            transport: 'codexhost',
            endpointId: machineId,
            path: project,
            workspaceId: project,
          }
          const list = await api.listSessions({ ref })
          const session = list.value?.sessions.find((s) => s.harness === harness)
          if (!session) return
          const view = (await api.readSession({ sessionId: session.id })).value
          return [view?.turns.at(-1)?.state, view?.approval?.outcome, view?.interactions.length]
        },
        { project, machineId, harness },
      )
      assert.equal(facts?.[0], 'completed')
      assert.equal(facts?.[2], 0)
      if (!manual) assert.equal(facts[1], '完全访问')
    }
  }
  console.log(
    'PASS:',
    harness ?? (local ? 'Local Codex' : 'CodexHost'),
    manual ? 'completed after manual approval' : 'completed without any approval card',
  )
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
