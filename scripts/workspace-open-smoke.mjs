// Run against a freshly built Studio. The picker is stubbed, all workspace I/O is real.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD = resolve(process.argv[2] || 'out')
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-open-')))
console.log('Workspace smoke:', root)
let session
try {
  session = await makeHome(root, 'home', { browserAutomationMode: 'legacy-cdp' })
  const home = session.home
  const parent = join(home, 'projects')
  const original = join(parent, 'AI 眼镜')
  const moved = join(home, '移动后')
  const other = join(home, '独立目录')
  await Promise.all([original, other].map((p) => mkdir(p, { recursive: true })))
  await writeFile(join(original, '原稿.md'), '原文件')
  const launch = async () => {
    const page = await session.launch({ HOME: home, CODEX_HOME: join(root, 'codex') })
    page.setDefaultTimeout(8000)
    const firstUse = page.getByRole('button', { name: '关闭首次使用' })
    if (await firstUse.first().isVisible()) await firstUse.first().click()
    return page
  }
  let page = await launch()
  const panel = () => page.locator('.wo-panel')
  const btn = (name) => panel().getByRole('button', { name })
  const open = async () => {
    await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
    await panel().waitFor()
  }
  const closed = () => panel().waitFor({ state: 'detached' })
  const shot = async (name) => {
    if (process.env.WORKSPACE_OPEN_SHOTS)
      await panel().screenshot({
        path: join(process.env.WORKSPACE_OPEN_SHOTS, name + '.png'),
        scale: 'css',
      })
  }
  await open()
  await btn('从 Git 下载').click()
  await btn('其他 Git 地址').click()
  await panel().getByLabel('获取项目仓库地址').waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await btn('远程项目').click()
  await btn('CodexHost').waitFor()
  await page.keyboard.press('Escape')
  await btn('更多方式').click()
  await btn('进入未归档').waitFor()
  assert.equal(await btn('接回公司资料').count(), 0)
  await page.keyboard.press('Escape')
  await session.app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
  })
  await btn('打开文件夹').click()
  await btn('新建项目').waitFor()
  await session.pickDirectory(original)
  await btn('打开文件夹').click()
  await closed()
  await open()
  await btn(/AI 眼镜/).waitFor()
  await shot('open')
  await btn('新建项目').click()
  await panel().getByLabel('新项目名称').fill('AI 眼镜')
  await session.pickDirectory(parent)
  await btn('选择父目录').click()
  await btn('打开已有文件夹').waitFor()
  await panel().getByText('~/projects/AI 眼镜 · 不会覆盖原文件。', { exact: true }).waitFor()
  await shot('collision')
  await btn('改用').click()
  await btn('电子开发').click()
  await btn('设置同步').click()
  await panel().getByText('上传范围').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await panel().getByLabel('新项目名称').inputValue(), 'AI 眼镜 2')
  assert.equal(await btn('电子开发').getAttribute('aria-pressed'), 'true')
  await shot('create')
  await btn('仅在本机创建').click()
  await closed()
  const created = join(parent, 'AI 眼镜 2')
  const config = (path) =>
    readFile(join(path, '.cclink-studio/workspace-settings.json'), 'utf8').then(JSON.parse)
  assert.equal((await config(created)).type, 'electronics')
  assert.equal(await readFile(join(original, '原稿.md'), 'utf8'), '原文件')
  console.log('PASS existing, collision, back, creation')
  await rename(original, moved)
  await open()
  await btn('搜索最近项目').click()
  await panel().getByLabel('搜索项目').fill('眼镜')
  await btn(/重新定位/).click()
  await session.pickDirectory(other)
  await btn('选择文件夹').click()
  await btn('作为独立项目打开').waitFor()
  await session.pickDirectory(moved)
  await btn('重新选择').click()
  await btn('更新位置并打开').click()
  await closed()
  await open()
  assert.equal(
    await panel()
      .locator('button[title]')
      .evaluateAll((nodes, old) => nodes.some((n) => n.title === old), original),
    false,
  )
  await btn('新建项目').click()
  await panel().getByLabel('新项目名称').fill('随记')
  await btn('日记').click()
  await btn('创建并打开').click()
  await closed()
  assert.equal((await config(join(parent, '随记'))).type, 'diary')
  console.log('PASS search, identity, relocation, parent reuse, diary')
  await session.close()
  page = await launch()
  await open()
  await panel().locator('button[title]').filter({ hasText: 'AI 眼镜 2' }).click()
  await closed()
  await open()
  await panel().getByText('AI 眼镜 2', { exact: true }).first().waitFor()
  console.log('PASS restart and reopen')
  await panel().getByText('~/projects/AI 眼镜 2', { exact: true }).waitFor()
  await shot('recent')
  await btn('新建项目').click()
  await panel().getByLabel('新项目名称').fill('AI 眼镜 2')
  await session.pickDirectory(parent)
  await btn('选择父目录').click()
  await btn('打开已有文件夹').click()
  await closed()
  await open()
  await page.keyboard.press('Escape')
  // A saved test account, no external fetch or Git push. Explicitly fail new repository creation.
  await session.app.evaluate(() => {
    globalThis.fetch = async (input, options) => {
      const { hostname, pathname } = new URL(String(input))
      if (hostname !== 'api.github.com') throw Error('Offline smoke')
      const respond = (body, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        })
      if (pathname === '/user') return respond({ login: 'tester' })
      if (pathname === '/user/repos' && options?.method === 'POST')
        return respond({ message: 'offline' }, 503)
      const repo = {
        full_name: 'tester/notes',
        name: 'notes',
        private: true,
        permissions: { push: true },
        clone_url: 'https://github.com/tester/notes.git',
      }
      if (pathname === '/user/repos') return respond([repo])
      if (pathname === '/repos/tester/notes') return respond(repo)
      if (pathname === '/repos/tester/public') return respond({ ...repo, private: false })
      return respond({}, 404)
    }
  })
  const saved = await page.evaluate(() =>
    window.cclinkStudio.gitBackup.saveAccount({ username: 'tester', token: 'test-token' }),
  )
  assert(saved.success)
  await open()
  await btn('从 Git 下载').click()
  await panel()
    .getByRole('button', { name: /tester\/notes/ })
    .click()
  await btn('下载并打开').waitFor()
  await page.keyboard.press('Escape')
  await btn('tester/notes').waitFor()
  await page.keyboard.press('Escape')
  await btn('新建项目').click()
  await panel().getByLabel('新项目名称').fill('studio-notes')
  await session.pickDirectory(parent)
  await btn('选择父目录').click()
  await btn('设置同步').click()
  await panel().getByText('GitHub · tester').waitFor()
  await panel().getByLabel('同步到').selectOption('url')
  await panel().getByLabel('仓库地址').fill('https://github.com/tester/public')
  await panel()
    .getByText(/公开的/)
    .waitFor()
  assert(await btn('创建并同步').isDisabled())
  await panel().getByLabel('仓库地址').fill('https://github.com/tester/notes')
  await panel()
    .getByText(/私有且可写/)
    .waitFor()
  assert(await btn('创建并同步').isEnabled())
  await shot('sync')
  await panel().getByLabel('同步到').selectOption('create')
  await btn('创建并同步').click()
  await closed()
  await page
    .getByText(/已在本机创建，同步未完成/)
    .first()
    .waitFor({ timeout: 20000 })
  assert.equal((await config(join(parent, 'studio-notes'))).name, 'studio-notes')
  console.log('PASS Git source, repository visibility, write permission and offline fallback')
} catch (error) {
  console.error(
    (
      await session?.page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(-1300),
  )
  throw error
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
