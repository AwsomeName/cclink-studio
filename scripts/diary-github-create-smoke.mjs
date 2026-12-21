// Simulated GitHub API, real Electron and a disposable local Git remote.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { makeHome } from './diary-acceptance-lib.mjs'

const exec = promisify(execFile)
const shots = process.argv[2]
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-create-smoke-')))
const s = await makeHome(root, 'gh', { browserAutomationMode: 'legacy-cdp' })
// Local Git sources must sit inside the app's home folder.
const bare = join(s.home, 'tester-my-space.git')
await exec('git', ['init', '--bare', '--initial-branch=main', bare])
try {
  const page = await s.launch({
    HOME: s.home,
    CFFIXED_USER_HOME: s.home,
    CODEX_HOME: join(root, 'codex'),
  })
  await s.app.evaluate((_electron, bare) => {
    const json = (status, body) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    const realFetch = globalThis.fetch
    globalThis.__githubCalls = []
    globalThis.fetch = async (url, init) => {
      const u = String(url)
      if (!u.startsWith('https://api.github.com')) return realFetch(url, init)
      const path = u.slice('https://api.github.com'.length)
      const method = init?.method ?? 'GET'
      globalThis.__githubCalls.push(`${method} ${path}`)
      if (path === '/user') return json(200, { login: 'tester' })
      if (path === '/repos/tester/public-diary')
        return json(200, {
          name: 'public-diary',
          full_name: 'tester/public-diary',
          clone_url: 'https://github.com/tester/public-diary.git',
          private: false,
          permissions: { push: true },
        })
      if (path.startsWith('/repos/')) return json(404, { message: 'Not Found' })
      if (path === '/user/repos' && method === 'POST') {
        const { name, private: priv } = JSON.parse(init.body)
        if (!priv) return json(422, { message: 'must be private' })
        return json(201, { name, full_name: `tester/${name}`, clone_url: bare, private: true })
      }
      return json(404, { message: 'Not Found' })
    }
  }, bare)
  const saved = await page.evaluate(() =>
    window.cclinkStudio.gitBackup.saveAccount({ username: 'tester', token: 'test-token' }),
  )
  assert(saved.success, JSON.stringify(saved))
  const wizard = page.getByRole('dialog', { name: '设置我的空间' })
  const enter = wizard.getByRole('button', { name: '进入我的空间' })
  await enter.waitFor()
  assert.equal(await wizard.locator('input').count(), 0)
  if (shots) await page.screenshot({ path: join(shots, 'first.png') })
  await enter.click()
  await page.getByRole('article', { name: '今天的日记' }).waitFor()
  const rootPath = await s.fixedRoot()
  const tasks = await page.evaluate(
    (path) => window.cclinkStudio.scheduledTasks.list(path),
    rootPath,
  )
  assert(
    tasks.success && tasks.tasks.length === 4 && tasks.tasks.every((t) => !t.activation.enabled),
  )
  await page.locator('.status-bar .diary-sync').click()
  const panel = page.locator('.ds-page')
  await panel.getByText('当前仅保存在本机').waitFor()
  if (shots) await page.screenshot({ path: join(shots, 'sync.png') })
  await panel.getByRole('button', { name: /新建私有仓库/ }).click()
  const confirm = panel.getByRole('button', { name: '确认建库并同步' })
  const name = panel.getByLabel('GitHub 仓库名')
  for (const invalid of ['.', '..', 'invalid name']) {
    await name.fill(invalid)
    assert(await confirm.isDisabled())
  }
  await name.fill('public-diary')
  await panel.getByRole('button', { name: '去 GitHub 设置' }).click()
  await page.locator('#studio-settings-page').getByLabel('GitHub 用户名').waitFor()
  await page.getByRole('button', { name: '返回工作台', exact: true }).click()
  assert.equal(await name.inputValue(), 'public-diary')
  assert(!(await s.app.evaluate(() => globalThis.__githubCalls)).includes('POST /user/repos'))
  await confirm.click()
  await panel
    .getByRole('alert')
    .filter({ hasText: /同名仓库/ })
    .waitFor()
  assert(
    !(
      await page.evaluate(
        (path) => window.cclinkStudio.git.getPersonalSpaceSyncStatus(path),
        rootPath,
      )
    ).configured,
  )
  await panel.getByLabel('GitHub 仓库名').fill('my-space')
  await confirm.click()
  await panel.getByRole('heading', { name: '已同步' }).waitFor({ timeout: 30000 })
  const calls = await s.app.evaluate(() => globalThis.__githubCalls)
  assert(calls.includes('POST /user/repos'), JSON.stringify(calls))
  // The first sync pushed My Space into the new repository.
  let log = ''
  for (let i = 0; i < 60 && !log; i += 1) {
    log = await exec('git', ['--git-dir', bare, 'log', '--oneline', '-1', 'main'])
      .then((r) => r.stdout.trim())
      .catch(() => '')
    if (!log) await page.waitForTimeout(1000)
  }
  assert(log, 'new repository received the first sync')
  await panel
    .getByText(/tester-my-space/)
    .first()
    .waitFor()
  if (shots) await page.screenshot({ path: join(shots, 'connected.png') })
  await panel.getByRole('button', { name: '管理' }).click()
  await panel.getByRole('button', { name: '断开仓库连接' }).click()
  await panel.getByRole('button', { name: '确认断开' }).click()
  await panel.getByText('当前仅保存在本机').waitFor()
  console.log('PASS local first use, explicit GitHub creation, sync and disconnect:', log)
} catch (e) {
  await s.fail(e)
} finally {
  await s.close()
  await rm(root, { recursive: true, force: true })
}
