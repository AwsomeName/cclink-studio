import { makeHome } from './diary-acceptance-lib.mjs'
import { mkdtemp, rm, realpath, stat, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-memory-check-')))
console.log('隔离目录', root)
let session
try {
  const bare = join(root, 'empty.git')
  execFileSync('git', ['init', '--bare', '--initial-branch=main', bare])
  // Exercise Git over the local filesystem only. Refuse any unrecognised transport.
  await writeFile(
    join(root, 'git'),
    `#!/bin/sh
exec /usr/bin/git -c protocol.allow=never -c protocol.file.allow=always -c "url.$MEMORY_BARE.insteadOf=https://github.com/tester/my-memory.git" "$@"
`,
    { mode: 0o700 },
  )
  session = await makeHome(root, 'home', {
    browserAutomationMode: 'legacy-cdp',
    background: true,
    launchTimeout: 60000,
  })
  const start = () =>
    session.launch({
      HOME: session.home,
      PATH: root + delimiter + process.env.PATH,
      MEMORY_BARE: bare,
      CFFIXED_USER_HOME: session.home,
      CODEX_HOME: join(root, 'codex'),
      CCLINK_STUDIO_PACKAGED_SMOKE: '1',
    })
  let page = await start()
  const click = async (name) => page.getByRole('button', { name, exact: true }).first().click()
  const enter = async () => {
    await page.locator('.app-topbar-global-group .app-topbar-memory').waitFor()
    await page.locator('.app-topbar-global-group .app-topbar-memory').click()
    await page.locator('#studio-memory-page .pm-page').waitFor()
  }
  await page.locator('.main-window').waitFor()
  await enter()
  // Symmetric toggle back to workbench and re-enter without initializing 我的空间
  await page.locator('.app-topbar-global-group .app-topbar-memory').click()
  await page.locator('#studio-memory-page').waitFor({ state: 'detached' })
  await enter()
  await page.locator('.pm-folders .pm-row button').click()
  await page.getByLabel('文件夹名称').fill('写作')
  await click('确认保存范围')
  await page.locator('.pm-folders>button').filter({ hasText: '写作' }).click()
  await click('＋ 新建记忆')
  await page.locator('dialog.pm input[aria-label="标题"]').fill('周报')
  await page.locator('dialog.pm textarea').fill('先写结论')
  await click('确认保存')
  await page
    .locator('.pm-grid pre')
    .getByText('先写结论')
    .or(page.locator('.pm-grid pre').filter({ hasText: '先写结论' }))
    .first()
    .waitFor()
  await page
    .locator('.pm-page input[type=file]')
    .setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('第二条') })
  await click('确认保存')
  await page.locator('.pm-grid pre').filter({ hasText: '第二条' }).waitFor()
  await page.locator('.pm-page input[type=search]').fill('结论')
  await page.locator('.pm-grid pre').filter({ hasText: '先写结论' }).waitFor()
  await page.locator('.pm-grid article').getByText('文件夹设置').click()
  await page.locator('dialog.pm input[type=checkbox]').first().check()
  await click('确认保存范围')
  await click('调整范围与注入')
  await page.locator('dialog.pm input[type=checkbox]').last().check()
  await click('确认保存')
  await page
    .locator('.pm-page')
    .getByText(/已开启全局注入/)
    .waitFor()
  await page
    .locator('.pm-page')
    .getByRole('button', { name: /同步管理/ })
    .click()
  await page.locator('dialog.pm').getByText('先连接 GitHub 账号').waitFor()
  assert(
    await page
      .locator('dialog.pm')
      .getByRole('button', { name: '预览并设置' })
      .first()
      .isDisabled(),
  )
  await page.locator('dialog.pm').getByRole('button', { name: 'Cloudflare', exact: true }).click()
  assert.ok(await page.locator('dialog.pm').getByText('一键部署私人阅读服务').isDisabled())
  await click('关闭')
  await session.close()
  const file = join(session.profile, 'personal-memory.json')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  const legacy = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(legacy.entries.length, 2)
  // Select an empty folder to exercise the legacy migration against a real empty bare repository.
  legacy.folders.push({
    id: crypto.randomUUID(),
    name: '归档',
    search: false,
    github: true,
    cloudflare: false,
  })
  legacy.github.destination = 'tester/my-space'
  await writeFile(file, JSON.stringify(legacy))
  page = await start()
  await page.locator('.main-window').waitFor()
  await session.app.evaluate(() => {
    const fetch = globalThis.fetch
    const repo = {
      name: 'my-memory',
      full_name: 'tester/my-memory',
      private: true,
      permissions: { push: true },
      clone_url: 'https://github.com/tester/my-memory.git',
    }
    let created = false
    let targetChecks = 0
    globalThis.fetch = async (url, init) => {
      const base = 'https://api.github.com'
      if (!String(url).startsWith(base)) return fetch(url, init)
      const path = String(url).slice(base.length)
      // Change the token owner after binding and verifying the empty destination.
      if (path === '/user')
        return Response.json({ login: targetChecks >= 2 ? 'different-user' : 'tester' })
      if (path === '/user/repos' && init.method === 'POST') {
        const body = JSON.parse(init.body)
        if (!created && body.private === true && body.name === repo.name) {
          created = true
          return Response.json(repo, { status: 201 })
        }
      }
      if (path === '/repos/tester/my-memory' && created) {
        targetChecks++
        return Response.json(repo)
      }
      // Old repository is inaccessible. Cleanup must not reach Git or undo the new binding.
      return Response.json({}, { status: 404 })
    }
  })
  const saved = await page.evaluate(() =>
    window.cclinkStudio.gitBackup.saveAccount({ username: 'tester', token: 'fixture-only' }),
  )
  assert(saved.success)
  await enter()
  const dialog = page.locator('dialog.pm')
  await click('同步管理')
  await dialog.getByText('历史沿用「我的空间」').waitFor()
  await click('一键剥离并新建独立仓库')
  assert.equal(await dialog.getByLabel('新独立仓库名').inputValue(), 'my-memory')
  assert(await dialog.getByRole('checkbox', { name: /归档/ }).isChecked())
  assert(await dialog.getByRole('radio').first().isChecked())
  await click('确认新建并剥离迁移')
  await dialog.getByText('原仓库记忆分支未清理成功').waitFor()
  const migrated = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(migrated.githubRepository, 'tester/my-memory')
  assert(migrated.github.absentAt && !migrated.github.head)
  assert.equal(execFileSync('git', ['-C', bare, 'for-each-ref'], { encoding: 'utf8' }), '')
  await dialog.getByText('已核实 0 条').waitFor()
  assert.match(migrated.pendingCleanup[0].error, /账号或权限校验失败/)
  assert(migrated.folders.find((f) => f.name === '归档').github)
  assert.equal(migrated.pendingCleanup[0].repository, 'tester/my-space')
  await click('忽略，我自行在 GitHub 处理')
  await dialog.getByText('原仓库记忆分支未清理成功').waitFor({ state: 'detached' })
  await click('解绑仓库')
  await dialog.getByRole('radio').last().check()
  await click('确认解绑')
  await dialog.getByText('未绑定独立仓库').waitFor()
  const unbound = JSON.parse(await readFile(file, 'utf8'))
  assert(!unbound.githubRepository && !unbound.github.destination && !unbound.pendingCleanup)
  assert(unbound.folders.every((f) => !f.github))
  assert.deepEqual(unbound.entries, legacy.entries)
  await click('关闭')
  await page.locator('.pm-item').filter({ hasText: '周报' }).click()
  await page
    .locator('.pm-page')
    .getByText(/已开启全局注入/)
    .waitFor()
  await click('编辑、移动或删除')
  await page.locator('dialog.pm select').first().selectOption({ label: '未分类' })
  await click('确认保存')
  await page
    .locator('.pm-page')
    .getByText(/文件夹未授权/)
    .waitFor()
  await click('编辑、移动或删除')
  await click('删除')
  await click('确认删除')
  await page.locator('.pm-grid pre').filter({ hasText: '第二条' }).waitFor()
  assert.ok(!(await readFile(file, 'utf8')).includes('先写结论'))
  console.log(
    'PASS 个人记忆 · 本机编辑与授权、重启、模拟 GitHub 建仓剥离、裸仓零条目核实、账号不符拦截清理、解绑、未授权部署拦截',
  )
} catch (e) {
  if (session?.page && !session.page.isClosed())
    console.error(
      (
        await session.page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(0, 1200),
    )
  throw e
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true })
  assert.equal(await stat(root).catch(() => null), null)
}
