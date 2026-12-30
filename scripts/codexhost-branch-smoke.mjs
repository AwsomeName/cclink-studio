// Opt in only. Real CodexHost and Electron, synthetic prompts, isolated project and profile.
// Run `npx electron-vite build` first. Uses the CLI's own login and a little real quota.
//   node scripts/codexhost-branch-smoke.mjs [--harness=claude-code|antigravity]
// Threads created in the temporary project are deleted at the end.
import { checkFooter, longPrompt } from './branch-footer-smoke.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import electronPath from 'electron'
import { _electron } from 'playwright-core'
import { closeFirstUseDialog } from './first-use-dialog.mjs'
import { endSmokeProcesses, startSmokeHost } from './codexhost-smoke-processes.mjs'

const repo = resolve(import.meta.dirname, '..')
const harness =
  process.argv.find((arg) => arg.startsWith('--harness='))?.slice('--harness='.length) ?? 'codex'
const shots = process.env.BRANCH_SMOKE_SHOTS
const root = await mkdtemp(join(tmpdir(), 'studio-host-branch-'))
console.log('Temporary Host:', root)
const project = join(root, 'sample')
const profile = join(root, 'profile')
let app, page, rpc, cwd
// Other runtimes are only listed under the exact folder they recorded, native Codex under both
// the /var alias and the real path.
const listOurs = async (limit) => {
  const pages = await Promise.all(
    [project, cwd].map((path) => rpc('thread/list', { cwd: path, limit })),
  )
  return [
    ...new Map(pages.flatMap((page) => page.data).map((thread) => [thread.id, thread])).values(),
  ]
}
const closeStudio = async () => {
  if (!app) return
  const child = app.process()
  const guard = setTimeout(() => child.exitCode === null && child.kill('SIGKILL'), 6000)
  await app.close().catch(() => {})
  clearTimeout(guard)
  app = undefined
}
const shot = async (name) => {
  if (shots) await page.screenshot({ path: join(shots, harness + '-' + name + '.png') })
}
try {
  await mkdir(project)
  await mkdir(join(root, 'documents'))
  await mkdir(join(profile, 'codexhost'), { recursive: true })
  if (shots) await mkdir(shots, { recursive: true })
  cwd = await realpath(project)
  const hostEnv = { ...process.env }
  for (const key of Object.keys(hostEnv))
    if (/^(ANTHROPIC_|CLAUDE_|CLAUDECODE$|CODEXHOST_)/.test(key)) delete hostEnv[key]
  const { origin, token } = await startSmokeHost(root, { cwd: project, env: hostEnv })
  rpc = async (method, params) => {
    const response = await fetch(origin + '/api/ch/v1/rpc', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ method, params }),
    })
    const body = await response.json()
    assert.ok(body.result, method + ' ' + JSON.stringify(body.error ?? {}).slice(0, 200))
    return body.result
  }
  // A new Host starts its runtimes on the first read. Keep that out of the UI timings.
  const cold = Date.now()
  await rpc('thread/list', { cwd, limit: 30 })
  console.log('Host first list', Date.now() - cold, 'ms')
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
      connections: [{ id: randomUUID(), name: 'Test Host', origin, token, addedAt: Date.now() }],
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
      'require(' + JSON.stringify(join(repo, 'out/main/index.js')) + ')',
    ].join('\n'),
  )
  const env = { ...process.env, CCLINK_STUDIO_TEST_USER_DATA_PATH: profile }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const open = async () => {
    app = await _electron.launch({
      timeout: 60000,
      executablePath: electronPath,
      args: [launch],
      cwd: repo,
      env,
    })
    page = await app.firstWindow({ timeout: 30000 })
    page.on('pageerror', (error) => console.log('page error', error.message.slice(0, 180)))
    page.setDefaultTimeout(25000)
    await closeFirstUseDialog(page)
    await page.locator('[data-status-item="runtime-quota"]').waitFor()
    if (!(await page.locator('.chs-panel').count())) {
      await page.getByRole('button', { name: '新建或打开项目' }).click()
      await page.locator('.wo-panel').getByRole('button', { name: '远程项目', exact: true }).click()
      await page.getByRole('button', { name: /CodexHost 远程/ }).click()
      await page.getByLabel('搜索项目名或粘贴路径').fill(project)
      await page.getByRole('button', { name: '检查并打开' }).click()
    }
    await page
      .locator('.chs-panel .agent-panel-status', { hasText: '已连接' })
      .waitFor({ timeout: 90000 })
  }
  await open()
  console.log('Studio and isolated Host ready')
  const panel = page.locator('.chs-panel:visible').first()
  let view = panel
  const draft = () => view.getByRole('textbox', { name: '对话消息', exact: true })
  const replies = () => view.locator('.agent-message.assistant')
  const idle = () =>
    view.locator('[data-agent-action="stop"]').waitFor({ state: 'hidden', timeout: 60000 })
  const ask = async (text, expected, first) => {
    const count = await replies().count()
    await draft().fill(text)
    await view.locator('[data-agent-action="send"]').click()
    if (first) {
      const consent = page.getByRole('dialog', { name: /开启 Test Host/ })
      await consent.getByRole('checkbox').check()
      await consent.getByRole('button', { name: '确认开启并发送' }).click()
    }
    await replies().nth(count).filter({ hasText: expected }).waitFor({ timeout: 120000 })
    await idle()
  }
  if (harness !== 'codex') {
    await view.locator('[data-agent-action="runtime"]').click()
    await page.locator('[data-runtime-option="' + harness + '"]:enabled').click()
  }
  const only = '只回复城市名，不使用任何工具。'
  await ask(longPrompt, '杭州', true)
  await checkFooter(page, replies().first())
  await ask('城市改成苏州。' + only, '苏州')
  const threads = () => listOurs(30)
  const [source] = await threads()
  await draft().fill('原会话草稿')
  await wait(1500)

  const branch = async () => {
    const known = new Set((await threads()).map((t) => t.id))
    await draft().focus()
    await (await checkFooter(page, replies().first())).click()
    await view.locator('.branch-origin').waitFor({ timeout: 60000 })
    // A branch already shows its own origin, so wait for the new Thread itself.
    let created = []
    for (let i = 0; i < 60 && !created.length; i++) {
      await wait(500)
      created = (await threads()).filter((t) => !known.has(t.id))
    }
    assert.equal(created.length, 1)
    await view.getByRole('button', { name: '从这里新建分支' }).first().waitFor()
    return created[0].id
  }
  const first = await branch()
  assert.equal(await replies().count(), 1)
  assert.equal(await draft().inputValue(), '')
  assert.equal(await view.getByText('从这里开始新分支').count(), 1)
  await shot('branch')
  const read = async (threadId) =>
    (await rpc('thread/turns/list', { threadId, limit: 10, itemsView: 'full' })).data
  assert.equal((await read(first)).length, 1)
  console.log('PASS branch ends at the chosen reply with an empty composer')
  await ask('现在的城市是什么？' + only, '杭州')
  assert.equal((await read(source.id)).length, 2)
  console.log('PASS branch keeps its own context')

  await view.locator('.branch-origin button').click()
  await replies().nth(1).filter({ hasText: '苏州' }).waitFor()
  assert.equal(await draft().inputValue(), '原会话草稿')
  await view
    .locator('.branch-links')
    .getByRole('button', { name: /1 个分支/ })
    .waitFor()
  console.log('PASS origin link returns to the source and its draft')
  await replies().first().locator('.message-branch').focus()
  await wait(300)
  assert.equal(
    await replies()
      .first()
      .locator('.message-actions')
      .evaluate((el) => getComputedStyle(el).opacity),
    '1',
  )
  const second = await branch()
  assert.notEqual(second, first)
  await view.locator('.branch-origin button').click()
  const links = view.locator('.branch-links')
  await links.getByRole('button', { name: /2 个分支/ }).click()
  assert.equal(await links.locator('.branch-list button').count(), 2)
  await shot('source')
  console.log('PASS second branch is listed')
  await draft().fill('')
  await ask('现在的城市是什么？' + only, '苏州')
  console.log('PASS source keeps its own context')
  await links.locator('.branch-list button').first().click()
  await view.locator('.branch-origin').waitFor()
  await branch()
  console.log('PASS branch of a branch')

  await closeStudio()
  await wait(500)
  await open()
  view = page.locator('.chs-panel:visible').first()
  await page.locator('.dock-session-open[title*="⑂"]').first().waitFor()
  await page.locator('.dock-session-open[title*="⑂"]').last().click()
  await view.locator('.branch-origin').waitFor()
  await view.locator('.branch-origin button:enabled').waitFor()
  await shot('restart')
  console.log('PASS branch relations survive a restart')
} catch (error) {
  console.log('Failed step', error.message.slice(0, 600))
  if (page && !page.isClosed()) {
    await shot('failure').catch(() => {})
    console.log(
      'panel state',
      (await page.locator('.chs-panel,.toast,[role="dialog"]').allInnerTexts())
        .join(' ')
        .slice(-900),
    )
  }
  throw error
} finally {
  await closeStudio()
  if (rpc && cwd) {
    for (const thread of await listOurs(50).catch(() => []))
      await rpc('thread/delete', { threadId: thread.id }).catch((error) =>
        console.log('Thread left behind', thread.id, error.message),
      )
  }
  await endSmokeProcesses(root)
  await rm(root, { recursive: true, force: true })
}
