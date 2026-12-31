// ADR 0062. Uses the local Codex login and disposable files only.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, readFile, symlink, rm, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const root = await mkdtemp(join(tmpdir(), 'studio-full-access-'))
console.log('Isolated smoke:', root)
const project = join(root, 'project')
const external = join(root, 'external')
const profile = join(root, 'profile')
const nonce = randomUUID()
let app
try {
  await Promise.all([project, external, profile].map((path) => mkdir(path)))
  await writeFile(join(external, 'note.md'), nonce)
  await writeFile(join(external, 'scratch.txt'), 'temporary')
  await symlink(external, join(project, '研发日记'))
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: project,
      recentWorkspacePaths: [project],
      componentSetupPageSeenVersion: 99,
      permissionMode: 'full',
      browserAutomationMode: 'legacy-cdp',
    }),
  )
  const env = { ...process.env, CCLINK_STUDIO_TEST_USER_DATA_PATH: profile }
  for (const key of Object.keys(env))
    if (/^(ANTHROPIC_|CLAUDE_|ELECTRON_)/.test(key) || key === 'CLAUDECODE') delete env[key]
  app = await electron.launch({ args: [resolve('.')], env, timeout: 30000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  const close = page.getByRole('button', { name: '关闭首次使用' })
  await close.waitFor({ timeout: 3000 }).catch(() => {})
  if (await close.isVisible()) await close.click()
  await page
    .locator('.app-topbar-agent-actions')
    .getByRole('button', { name: '新建项目会话', exact: true })
    .last()
    .click()
  assert.equal(await page.evaluate(() => window.cclinkStudio.agent.getPermissionMode()), 'full')
  await page.evaluate(() => {
    window.__probe = { finished: false, errors: [], tools: [], cards: 0 }
    const api = window.cclinkStudio.agent
    api.onStreamEvent(({ event }) => {
      if (event?.type === 'tool') window.__probe.tools.push(event.name)
    })
    api.onComplete(() => {
      window.__probe.finished = true
    })
    api.onError((error) => {
      window.__probe.errors.push(error.message)
    })
    new MutationObserver(() => {
      if (document.querySelector('.tool-confirmation-card')) window.__probe.cards++
    }).observe(document.body, { subtree: true, childList: true })
  })
  async function ask(prompt) {
    await page.evaluate(() => {
      window.__probe.finished = false
    })
    await page.locator('[data-agent-landmark="composer"] .agent-input:visible').last().fill(prompt)
    await page.locator('[data-agent-action="send"]:visible').last().click()
    await page.waitForFunction(
      () => window.__probe.finished || window.__probe.errors.length || window.__probe.cards,
      null,
      { timeout: 120_000 },
    )
    const result = await page.evaluate(() => window.__probe)
    console.log(result)
    assert.deepEqual(result.errors, [])
    assert.equal(result.cards, 0)
    assert.equal((await page.evaluate(() => window.cclinkStudio.agent.listReviews())).length, 0)
    return result.tools.join(',')
  }
  const tools = await ask(
    '这是隔离临时目录的验收。只使用 Studio editor_list 列出 ' +
      join(project, '研发日记') +
      ' 软链接目录，再用 editor_read 读取其中的 note.md，用 editor_write 将其内容原样写到同目录 copy.md。不要使用其他工具。',
  )
  for (const name of ['editor_list', 'editor_read', 'editor_write'])
    assert.ok(tools.includes(name), name)
  assert.equal((await readFile(join(external, 'copy.md'), 'utf8')).trim(), nonce)
  await ask(
    '只运行一条命令 rm ' +
      join(project, '研发日记', 'scratch.txt') +
      ' 删除这个临时验收文件。不要做其他操作。',
  )
  await assert.rejects(stat(join(external, 'scratch.txt')), { code: 'ENOENT' })
  console.log('PASS: linked directory, external read/write and command on resume')
} finally {
  await app?.close()
  await rm(root, { recursive: true, force: true })
  await assert.rejects(stat(root), { code: 'ENOENT' })
}
