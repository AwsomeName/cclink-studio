// Real Electron + real Git: the one-time 同步 choice for ordinary projects (效果稿 ①–⑤,
// docs/features/project-sync-product-design.md「强制选择、默认同步」). GitHub's API is answered by a
// stub in the main process and Git traffic is redirected to a local bare repository, so no network
// and no real account are used. Simulated data only.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/project-sync-choice-smoke.mjs
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const exec = promisify(execFile)
const shots = resolve('docs/design/project-sync-choice-2026-11-30/acceptance')
await mkdir(shots, { recursive: true })
const root = await makeRoot('.cclink-project-sync-choice-')
const bare = join(root, 'design-notes.git')
await exec('git', ['init', '--bare', '--initial-branch=main', bare])
const REPO_URL = 'https://github.com/tester/design-notes.git'
// The repository an older Studio's 手动 Git 备份 pushed to (⑥).
const backupBare = join(root, 'library.git')
await exec('git', ['init', '--bare', '--initial-branch=main', backupBare])
const BACKUP_URL = 'https://github.com/tester/library.git'
const git = async (args) =>
  (await exec('git', ['-c', 'core.quotepath=false', '--git-dir', bare, ...args])).stdout.trim()

async function project(home, name, extra = {}) {
  const path = join(home, name)
  await mkdir(join(path, '.cclink-studio'), { recursive: true })
  await writeFile(
    join(path, '.cclink-studio', 'workspace-settings.json'),
    JSON.stringify({ version: 1, name, type: 'general', ...extra }),
  )
  await writeFile(join(path, '说明.md'), `# ${name}\n`)
  return path
}

async function openAt(session, path) {
  const settings = JSON.parse(await readFile(join(session.profile, 'settings.json'), 'utf8'))
  await writeFile(
    join(session.profile, 'settings.json'),
    JSON.stringify({ ...settings, lastWorkspacePath: path, recentWorkspacePaths: [path] }),
  )
}

/** GitHub stub + Git redirect; `globalThis.__githubDown` makes repository creation fail. */
async function connectGitHub(session) {
  await session.app.evaluate(
    (_electron, { bare, url, backupBare, backupUrl }) => {
      const json = (status, body) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        })
      const repo = {
        name: 'design-notes',
        full_name: 'tester/design-notes',
        clone_url: url,
        private: true,
        permissions: { push: true },
        pushed_at: new Date().toISOString(),
      }
      const realFetch = globalThis.fetch
      globalThis.fetch = async (input, init) => {
        const u = String(input)
        if (!u.startsWith('https://api.github.com')) return realFetch(input, init)
        const path = u.slice('https://api.github.com'.length)
        const method = init?.method ?? 'GET'
        if (path === '/user') return json(200, { login: 'tester' })
        if (path === '/user/repos' && method === 'POST') {
          if (globalThis.__githubDown) throw new TypeError('fetch failed')
          globalThis.__repoCreated = true
          return json(201, repo)
        }
        if (path === '/repos/tester/library')
          return json(200, {
            name: 'library',
            full_name: 'tester/library',
            clone_url: backupUrl,
            private: true,
            permissions: { push: true },
          })
        if (path === '/repos/tester/design-notes')
          return globalThis.__repoCreated ? json(200, repo) : json(404, { message: 'Not Found' })
        if (path.startsWith('/user/repos?'))
          return json(200, globalThis.__repoCreated ? [repo] : [])
        return json(404, { message: 'Not Found' })
      }
      const childProcess = process.mainModule.require('node:child_process')
      const realExecFile = childProcess.execFile
      childProcess.execFile = (file, args, ...rest) =>
        realExecFile(
          file,
          Array.isArray(args)
            ? args.map((a) => (a === url ? bare : a === backupUrl ? backupBare : a))
            : args,
          ...rest,
        )
    },
    { bare, url: REPO_URL, backupBare, backupUrl: BACKUP_URL },
  )
  const saved = await session.page.evaluate(() =>
    window.cclinkStudio.gitBackup.saveAccount({ username: 'tester', token: 'test-token' }),
  )
  assert(saved.success, JSON.stringify(saved))
  await session.page.evaluate(() => window.dispatchEvent(new Event('focus')))
}

async function checked(locator) {
  for (let i = 0; i < 50; i++) {
    if (await locator.isChecked().catch(() => false)) return
    await new Promise((r) => setTimeout(r, 200))
  }
  assert.fail('option was not selected by default')
}

const syncStatus = (page) => page.getByRole('button', { name: /^同步：/ })

const S = await makeHome(root, 'mac')
try {
  // ② An existing project that is not a Git repository asks once, on its home, without a dialog.
  const library = await project(S.home, '资料库')
  const air = await project(S.home, 'air-app')
  await exec('git', ['init', '--initial-branch=main', air])
  await openAt(S, library)
  let page = await S.launch()
  await connectGitHub(S)
  const banner = page.getByRole('region', { name: '这个项目要同步吗' })
  await banner.waitFor()
  await banner.getByRole('radio', { name: /在 GitHub 新建私有仓库/ }).waitFor()
  await checked(banner.getByRole('radio', { name: /在 GitHub 新建私有仓库/ }))
  await syncStatus(page).filter({ hasText: '尚未选择同步' }).waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0, 'the choice is not a dialog')
  await page.screenshot({ path: join(shots, '2-first-open.png') })
  console.log('PASS ② first open shows the choice on the home, defaulting to a private repository')

  // 下一步 carries the pick into 项目设置 › 同步 to show what the first round would upload.
  await banner.getByRole('button', { name: '下一步：看会上传什么' }).click()
  const panel = page.getByRole('region', { name: '项目同步' })
  await panel.getByText('第一次会上传什么').waitFor()
  await checked(panel.getByRole('radio', { name: /在 GitHub 新建私有仓库/ }))
  await page.screenshot({ path: join(shots, '2-next-scope.png') })
  await page.getByRole('button', { name: '返回首页' }).click()
  await banner.waitFor()
  console.log('PASS ② 下一步 opens 项目设置 › 同步 with the same choice and the upload preview')

  // ③ 暂不同步 is remembered; the card and status bar say what it means.
  await banner.getByText('使用已保存的 GitHub 账号').waitFor()
  await banner.getByRole('radio', { name: /暂不同步/ }).check()
  await banner.getByRole('button', { name: '确定暂不同步' }).click()
  await banner.waitFor({ state: 'detached' })
  await syncStatus(page).filter({ hasText: '手机和 iPad 上看不到' }).waitFor()
  await page
    .locator('section[aria-label="同步"]')
    .getByText('这个项目只在这台电脑上，手机和 iPad 上看不到')
    .waitFor()
  await page.screenshot({ path: join(shots, '3-deferred.png') })
  await S.close()
  page = await S.launch()
  await syncStatus(page).filter({ hasText: '手机和 iPad 上看不到' }).waitFor()
  assert.equal(await page.getByRole('region', { name: '这个项目要同步吗' }).count(), 0)
  console.log('PASS ③ 暂不同步 is remembered across a restart and shown on the card and status bar')

  // ④ A folder that is already a Git repository skips the choice and keeps the Git item.
  await S.close()
  await openAt(S, air)
  page = await S.launch()
  await connectGitHub(S)
  await page.locator('section[aria-label="同步"]').getByText('由 Git 管理').waitFor()
  assert.equal(await page.getByRole('region', { name: '这个项目要同步吗' }).count(), 0)
  assert.equal(await syncStatus(page).count(), 0, 'Git repositories keep the Git status item')
  await page.screenshot({ path: join(shots, '4-git-managed.png') })
  console.log('PASS ④ a Git repository skips the choice and shows 由 Git 管理')

  // ① + ⑤ New project: 同步到哪里 defaults to a new private repository; GitHub being unreachable
  // still creates and opens the project, and the home offers 重试 / 改为暂不同步.
  await S.app.evaluate(() => {
    globalThis.__githubDown = true
  })
  await page.getByRole('button', { name: '新建或打开项目' }).click()
  await page.getByRole('button', { name: /新建项目…/ }).click()
  const form = page.getByRole('region', { name: '新建项目表单' })
  await form.getByLabel('新项目名称').fill('design-notes')
  await S.pickDirectory(S.home)
  await form.getByRole('button', { name: '选择父目录' }).click()
  const where = form.getByRole('region', { name: '同步到哪里' })
  await where.getByRole('radio', { name: /在 GitHub 新建私有仓库/ }).waitFor()
  await checked(where.getByRole('radio', { name: /在 GitHub 新建私有仓库/ }))
  assert.equal(await where.getByLabel('GitHub 仓库名').inputValue(), 'design-notes')
  await page.screenshot({ path: join(shots, '1-new-project.png') })
  await form.getByRole('button', { name: '创建并同步' }).click()
  const failed = page.getByRole('region', { name: '这个项目要同步吗' })
  await failed.getByText('仓库没有建成').waitFor({ timeout: 30000 })
  await failed.getByRole('button', { name: '改为暂不同步' }).waitFor()
  await readFile(join(S.home, 'design-notes', '.cclink-studio', 'workspace-settings.json'))
  await page.screenshot({ path: join(shots, '5-offline.png') })
  console.log(
    'PASS ⑤ offline: the project is created and opened; the home explains and offers retry',
  )

  await S.app.evaluate(() => {
    globalThis.__githubDown = false
  })
  await failed.getByRole('button', { name: '重试' }).click()
  await syncStatus(page).filter({ hasText: '已同步' }).waitFor({ timeout: 60000 })
  assert.equal(await page.getByRole('region', { name: '这个项目要同步吗' }).count(), 0)
  const uploaded = (await git(['ls-tree', '-r', '--name-only', 'main'])).split('\n')
  assert(uploaded.includes('.cclink-studio/workspace-settings.json'), uploaded.join('\n'))
  await page.screenshot({ path: join(shots, '1-new-project-synced.png') })
  console.log('PASS ① 重试 creates the private repository and completes the first round')

  // ⑥ A project an older Studio backed up with 手动 Git 备份 is a Git repository, but one Studio
  // made: the home offers 改为自动同步（沿用原仓库）, which keeps the repository and its history.
  await S.close()
  const old = await project(S.home, '旧备份资料')
  await exec('git', ['init', '--initial-branch=main', old])
  // The backup pushes by remote name; send that GitHub address to the local bare repository.
  await exec('git', ['-C', old, 'config', `url.${backupBare}.insteadOf`, BACKUP_URL])
  await openAt(S, old)
  page = await S.launch()
  await connectGitHub(S)
  const backedUp = await page.evaluate((args) => window.cclinkStudio.gitBackup.backup(args), {
    workspacePath: old,
    repositoryInput: BACKUP_URL,
  })
  assert(backedUp.success, JSON.stringify(backedUp))
  const before = await exec('git', ['--git-dir', backupBare, 'rev-list', '--count', 'main'])
  await writeFile(join(old, '新资料.md'), '备份之后新加的\n')
  await S.close()
  page = await S.launch()
  await connectGitHub(S)
  const offer = page.getByRole('region', { name: '这个项目要同步吗' })
  await offer.getByText('这个项目用过手动 Git 备份，要改为自动同步吗？').waitFor()
  await offer.getByText('github.com/tester/library').waitFor()
  await page.screenshot({ path: join(shots, '6-backup-offer.png') })
  await offer.getByRole('button', { name: '改为自动同步（沿用原仓库）' }).click()
  await syncStatus(page).filter({ hasText: '已同步' }).waitFor({ timeout: 60000 })
  assert.equal(await page.getByRole('region', { name: '这个项目要同步吗' }).count(), 0)
  const uploadedOld = (
    await exec('git', [
      '-c',
      'core.quotepath=false',
      '--git-dir',
      backupBare,
      'ls-tree',
      '-r',
      '--name-only',
      'main',
    ])
  ).stdout
  assert.match(uploadedOld, /新资料\.md/)
  const after = await exec('git', ['--git-dir', backupBare, 'rev-list', '--count', 'main'])
  assert(Number(after.stdout) > Number(before.stdout), 'history kept and extended, not replaced')
  await page.screenshot({ path: join(shots, '6-backup-adopted.png') })
  console.log('PASS ⑥ a manual-backup project switches to automatic sync, keeping its repository')

  await S.close()
  console.log('PASS project sync choice smoke')
} catch (e) {
  await S.fail(e)
}
