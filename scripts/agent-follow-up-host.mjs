// Real loopback CodexHost and the local Codex login, scoped to the disposable smoke directory.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

// CodexHost may detach both the service launcher and its node worker from Web.
// Restrict cleanup to group leaders launched with this fixture's exact data and ready paths.
export async function stopTestServices(root) {
  const data = join(root, 'host')
  function groups() {
    const rows = execFileSync('ps', ['-axo', 'pid=,pgid=,command='], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
    return rows.split('\n').flatMap((row) => {
      const match = row.match(/^\s*(\d+)\s+(\d+)\s+/)
      return match &&
        match[1] === match[2] &&
        row.includes('host-runtime.mjs ') &&
        row.includes(' --data ' + data + ' ') &&
        row.includes(' --ready-file ' + data + '/service-launches/')
        ? [Number(match[1])]
        : []
    })
  }
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    const pids = groups()
    if (!pids.length) return
    for (const id of pids) {
      try {
        process.kill(-id, signal)
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
    await sleep(1200)
  }
  assert.deepEqual(groups(), [])
}

export async function startTestHost(root, profile, entry) {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = String(socket.address().port)
  await new Promise((done) => socket.close(done))
  const origin = 'http://127.0.0.1:' + port
  const token = randomUUID(),
    id = randomUUID()
  const data = join(root, 'host')
  const codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex')
  await mkdir(data)
  await mkdir(join(profile, 'codexhost'))
  await writeFile(
    join(profile, 'codexhost', 'connections.json'),
    JSON.stringify({
      schemaVersion: 1,
      connections: [{ id, name: 'Test Host', origin, token, addedAt: Date.now() }],
    }),
    { mode: 0o600 },
  )
  const host = spawn(
    process.execPath,
    [
      entry,
      '--host',
      '127.0.0.1',
      '--port',
      port,
      '--ch-launcher',
      resolve(entry, '../../bin/codexhost'),
      '--ch-host-runtime',
      resolve(entry, '../host-runtime.mjs'),
      '--ch-node',
      process.execPath,
      '--ch-codex-home',
      codexHome,
      '--ch-data',
      data,
      '--data',
      join(data, 'web'),
      '--harness',
      'codex',
    ],
    {
      env: {
        ...process.env,
        HOME: root,
        CODEXHOST_DATA_DIR: data,
        CODEX_HOME: codexHome,
        CODEXHOST_WEB_TOKEN: token,
      },
      cwd: root,
      detached: true,
      stdio: 'ignore',
    },
  )
  return {
    id,
    host,
    async stop() {
      try {
        process.kill(-host.pid, 'SIGTERM')
      } catch {}
      if (host.exitCode === null && !host.signalCode)
        await Promise.race([once(host, 'exit'), sleep(2000)])
      try {
        process.kill(-host.pid, 'SIGKILL')
      } catch {}
      await stopTestServices(root)
    },
  }
}

export async function checkTestHost(page, workspace, id) {
  await page.evaluate(
    async ({ workspace, id }) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef({
        kind: 'remote',
        transport: 'codexhost',
        workspaceId: workspace,
        path: workspace,
        endpointId: id,
      })
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useUIStore.getState().showAgentChat()
      useUIStore.getState().setAgentPanelMode('right', 'user')
    },
    { workspace, id },
  )
  const panel = page.locator('.chs-panel')
  await panel.locator('.agent-panel-status', { hasText: '已连接' }).waitFor()
  const input = panel.getByRole('textbox', { name: '对话消息', exact: true })
  await input.fill('不调用任何工具，列举 30 个软件设计原则，最后回复 ORIGINAL_DONE。')
  await input.press('Enter')
  const dialog = panel.getByRole('dialog', { name: '开启 Test Host 的 CodexHost 对话' })
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认开启并发送' }).click()
  const active = panel.locator('[data-agent-command-host="codexhost"][data-agent-command-run]')
  await active.waitFor()
  const turn = await active.getAttribute('data-agent-command-run')
  const session = await active.getAttribute('data-agent-command-conversation')
  await input.fill('只回复 QUEUE_B')
  await input.press('Enter')
  await panel.getByRole('button', { name: '暂停队列', exact: true }).click()
  await input.fill('最终只回复 STEER_OK，不要继续列举，不调用任何工具。')
  await input.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
  await page.waitForFunction(
    () => document.querySelector('.chs-panel textarea')?.value === '',
    null,
    { timeout: 5000 },
  )
  await input.fill('后写草稿')
  await page.waitForFunction(
    async (id) => {
      const { useCodexHostSessionStore } =
        await import('/src/features/codexhost-workspace/codexhost-session-store.ts')
      const r = useCodexHostSessionStore.getState().steering[id]
      return r && r.status !== 'pending'
    },
    session,
    { timeout: 45000 },
  )
  const result = await page.evaluate(async (id) => {
    const { useCodexHostSessionStore } =
      await import('/src/features/codexhost-workspace/codexhost-session-store.ts')
    const s = useCodexHostSessionStore.getState()
    const r = s.steering[id]
    return {
      status: r.status,
      error: r.error,
      turn: r.turnId,
      replacement: r.replacementTurnId,
      queue: s.outboxes[id]?.items.length,
    }
  }, session)
  assert.equal(result.status, 'received', result.error)
  assert.equal(result.turn, turn)
  assert.equal(result.replacement, undefined)
  assert.equal(result.queue, 1)
  await panel
    .locator('.agent-message.assistant:not(.streaming)', { hasText: 'STEER_OK' })
    .last()
    .waitFor({ timeout: 90000 })
  assert.equal(await input.inputValue(), '后写草稿')
  assert.equal(await panel.locator('.agent-message-queue li').count(), 1)
  console.log('PASS CodexHost: same turn, STEER_OK, queue and draft preserved')
}
