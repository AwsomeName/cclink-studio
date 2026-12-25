// Opt in only. Runs real local CLIs with synthetic prompts and an isolated project.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
import { startSmokeHost, endSmokeProcesses } from './codexhost-smoke-processes.mjs'
const repo = resolve(import.meta.dirname, '..')
const out = resolve(process.argv[2] ?? join(repo, 'out'))
const root = await mkdtemp(join(tmpdir(), 'studio-handoff-'))
const project = join(root, 'sample')
const profile = join(root, 'profile')
let app, page
const closeTest = async () => {
  if (!app) return
  const child = app.process()
  const guard = setTimeout(() => {
    if (child.exitCode === null) child.kill('SIGKILL')
  }, 6000)
  try {
    await app.close().catch(() => {})
  } finally {
    clearTimeout(guard)
  }
}
try {
  await mkdir(project)
  await mkdir(join(root, 'documents'))
  await mkdir(join(profile, 'codexhost'), { recursive: true })
  // Match the isolated CLI profile used by the existing full-access smoke.
  const hostEnv = { ...process.env }
  for (const key of Object.keys(hostEnv))
    if (/^(ANTHROPIC_|CLAUDE_|CLAUDECODE$)/.test(key)) delete hostEnv[key]
  const { origin, token } = await startSmokeHost(root, { cwd: project, env: hostEnv })
  const id = randomUUID()
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      browserAutomationMode: 'legacy-cdp',
      permissionMode: 'strict',
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'unfiled',
    }),
  )
  await writeFile(
    join(profile, 'codexhost', 'connections.json'),
    JSON.stringify({
      schemaVersion: 1,
      connections: [{ id, name: 'Test Host', origin, token, addedAt: Date.now() }],
    }),
    { mode: 0o600 },
  )
  const launch = join(root, 'launch.cjs')
  await writeFile(
    launch,
    [
      "const {app}=require('electron')",
      'app.setPath("documents",' + JSON.stringify(join(root, 'documents')) + ')',
      'app.setAppPath(' + JSON.stringify(repo) + ')',
      'require(' + JSON.stringify(join(out, 'main/index.js')) + ')',
    ].join('\n'),
  )
  const env = { ...process.env, CCLINK_STUDIO_TEST_USER_DATA_PATH: profile }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const open = async () => {
    app = await _electron.launch({
      timeout: 30000,
      executablePath: electronPath,
      args: [launch],
      cwd: repo,
      env,
    })
    console.log('Launched isolated Electron')
    page = await app.firstWindow({ timeout: 30000 })
    console.log('Window ready')
    page.on('pageerror', (err) => console.log('page error', err.message.slice(0, 180)))
    page.on('dialog', async (d) => {
      if (d.type() === 'confirm' && d.message().includes('仍要在这个会话里继续')) await d.accept()
      else await d.dismiss()
    })
    page.setDefaultTimeout(25000)
    await page.locator('[data-status-item="runtime-quota"]').waitFor()
    console.log('Studio ready')
    const overlay = page.locator('.fixed-space-overlay')
    if (await overlay.isVisible())
      await overlay.getByRole('button', { name: '关闭首次使用' }).first().click()
    if (!(await page.locator('.chs-panel').count())) {
      await page.getByRole('button', { name: '新建或打开项目' }).click()
      await page.locator('.wo-panel').getByRole('button', { name: '远程项目', exact: true }).click()
      await page.getByRole('button', { name: /CodexHost 远程/ }).click()
      await page.getByLabel('搜索项目名或粘贴路径').fill(project)
      await page.getByRole('button', { name: '检查并打开' }).click()
    }
    await page.locator('.chs-panel .agent-panel-status', { hasText: '已连接' }).waitFor()
  }
  await open()
  console.log('Project ready')
  const panel = page.locator('.chs-panel')
  const draft = panel.getByRole('textbox', { name: '对话消息', exact: true })
  const send = () => panel.locator('[data-agent-action="send"]').click()
  const marker = 'CHAIN' + randomUUID().slice(0, 8)
  await draft.fill('记住本次标记 ' + marker + '。只回复这个标记，禁止调用任何工具。')
  await send()
  const consent = page.getByRole('dialog', { name: /开启 Test Host/ })
  await consent.getByRole('checkbox').check()
  await consent.getByRole('button', { name: '确认开启并发送' }).click()
  const rpc = async (method, params) => {
    const response = await fetch(origin + '/api/ch/v1/rpc', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ method, params }),
    })
    const body = await response.json()
    assert.ok(body.result, method)
    return body.result
  }
  const seen = new Set()
  async function checkReply(harness) {
    await panel
      .locator('.agent-message.assistant')
      .last()
      .filter({ hasText: marker })
      .waitFor({ timeout: 100000 })
    await panel.locator('[data-agent-action="stop"]').waitFor({ state: 'hidden', timeout: 45000 })
    const threads = (await rpc('thread/list', { cwd: await realpath(project), limit: 30 })).data
    const active = threads.filter((t) => !seen.has(t.id) && (t.name || t.preview))
    assert.equal(active.length, 1)
    const row = active[0]
    const info = await rpc('codexhost/thread/inspect', { threadId: row.id })
    assert.equal(info.harnessId ?? 'codex', harness)
    if (seen.size) assert.equal(info.handoff?.sourceThreadId, Array.from(seen).at(-1))
    const turns = (
      await rpc('thread/turns/list', {
        threadId: row.id,
        sortDirection: 'desc',
        limit: 5,
        itemsView: 'full',
      })
    ).data
    assert.equal(turns.length, 1)
    assert.ok(turns[0].items.some((i) => i.type === 'agentMessage' && i.text.includes(marker)))
    seen.add(row.id)
    console.log('PASS', harness, 'turn and chain', seen.size)
  }
  await checkReply('codex')
  for (const harness of ['claude-code', 'antigravity', 'codex']) {
    const prompt = '刚才的标记是什么？只回复标记，不使用任何工具。'
    await draft.fill(prompt)
    await panel.locator('[data-agent-action="runtime"]').click()
    await page.locator('[data-runtime-option="' + harness + '"]:enabled').click()
    await page.getByRole('button', { name: '确认切换', exact: true }).click()
    const divider = panel.locator('.agent-timeline-status', { hasText: '带入' })
    await divider.nth(seen.size - 1).waitFor()
    console.log('PASS verified handoff', harness)
    assert.equal(await draft.inputValue(), prompt)
    await panel
      .locator('.agent-message.assistant')
      .nth(seen.size - 1)
      .waitFor()
    assert.equal(await panel.locator('.agent-message.user').count(), seen.size)
    await send()
    await panel
      .locator('.agent-message.assistant')
      .nth(seen.size)
      .filter({ hasText: marker })
      .waitFor({ timeout: 100000 })
    await checkReply(harness)
  }
  await panel.getByText('展开详情', { exact: true }).first().click()
  await panel.getByText('查看原段工具输出', { exact: true }).click()
  await panel
    .locator('.agent-timeline-status', { hasText: '带入' })
    .first()
    .waitFor({ state: 'hidden' })
  console.log('PASS returned to original')
  const schedule = process.argv.includes('--reserve')
  if (schedule) {
    await draft.fill(
      '禁止调用工具。请分 60 行逐行写出从 1 到 60 的数字和对应平方，最后一行加上之前的标记。',
    )
    await send()
    await panel.locator('[data-agent-action="stop"]').waitFor()
    await panel.locator('[data-agent-action="runtime"]').click()
    await page.locator('[data-runtime-option="claude-code"]:enabled').click()
    await page.getByRole('button', { name: '确认预约', exact: true }).click()
    await panel.getByText('取消预约', { exact: true }).waitFor()
    for (const msg of ['只回复 A', '只回复 B']) {
      await draft.fill(msg)
      await draft.press('Enter')
      await panel.getByText(msg, { exact: true }).first().waitFor()
    }
    console.log('PASS reserved and queued two messages')
    await panel
      .locator('.agent-timeline-status', { hasText: '带入' })
      .first()
      .waitFor({ timeout: 100000 })
    const threads = (await rpc('thread/list', { cwd: await realpath(project), limit: 30 })).data
    const branches = threads.filter((t) => !seen.has(t.id))
    assert.equal(branches.length, 1)
    const info = await rpc('codexhost/thread/inspect', { threadId: branches[0].id })
    assert.equal(info.harnessId, 'claude-code')
    assert.equal(info.handoff?.sourceThreadId, Array.from(seen)[0])
    assert.equal(info.handoff?.boundaryTurnNumber, 2)
    for (const [threadId, expected] of [
      [branches[0].id, 0],
      [Array.from(seen)[0], 2],
    ]) {
      const result = await rpc('thread/turns/list', {
        threadId,
        sortDirection: 'desc',
        limit: 5,
        itemsView: 'full',
      })
      assert.equal(result.data.length, expected)
    }
    console.log('PASS branched after completed turn without sending queued messages')
  }
  await closeTest()
  await wait(500)
  await open()
  // One row per conversation; the second handoff of the first segment is a branch of its own.
  await page.locator('.dock-session-open[title*="接手"]').first().waitFor()
  assert.equal(await page.locator('.dock-session-row').count(), schedule ? 2 : 1)
  console.log('PASS recovered single row after restart')
} catch (error) {
  console.log('Failed step', error.message.slice(0, 520))
  if (page && !page.isClosed())
    console.log(
      'panel state',
      (await page.locator('.chs-panel,.chs-dialog,.agent-composer-menu,.toast').allInnerTexts())
        .join(' ')
        .slice(-680),
    )
  throw error
} finally {
  await closeTest()
  await endSmokeProcesses(root)
  await rm(root, { recursive: true, force: true })
}
