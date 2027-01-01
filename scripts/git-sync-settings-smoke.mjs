// Real Electron + real Git acceptance for 项目设置 › 远程与同步, slice 1
// (docs/features/git-sync-settings.md). Two isolated app homes:
//   A: a folder that is already a Git repository (手动 Git)
//   C: a plain folder, then set up project sync against a stubbed GitHub + local bare repository;
//      slice 3 then sets this computer's project sync options and changes the repository
//   D: a Git repository whose upstream has moved on (slice 2)
// No network and no real account are used. Simulated data only.
//   pnpm exec electron-vite build --outDir .cache/git-sync-build && \
//     DIARY_BUILD=.cache/git-sync-build node scripts/git-sync-settings-smoke.mjs
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { makeHome, makeRoot } from './diary-acceptance-lib.mjs'

const exec = promisify(execFile)
const shots = resolve('docs/design/git-sync-settings-2026-12-06/acceptance')
await mkdir(shots, { recursive: true })
const root = await makeRoot('.cclink-git-sync-settings-')
const bare = join(root, 'notes.git')
await exec('git', ['init', '--bare', '--initial-branch=main', bare])
const REPO_URL = 'https://github.com/tester/notes.git'
const bare2 = join(root, 'notes2.git')
await exec('git', ['init', '--bare', '--initial-branch=main', bare2])
const REPO2_URL = 'https://github.com/tester/notes2.git'
// A private repository that already holds another project.
const bare3 = join(root, 'others.git')
await exec('git', ['init', '--bare', '--initial-branch=main', bare3])
{
  const seed = join(root, 'others-seed')
  await exec('git', ['clone', '-q', bare3, seed])
  await writeFile(join(seed, '别的项目.md'), '另一个项目')
  await exec('git', ['add', '--', '别的项目.md'], { cwd: seed })
  await exec('git', ['-c', 'user.name=o', '-c', 'user.email=o@x', 'commit', '-q', '-m', 'x'], {
    cwd: seed,
  })
  await exec('git', ['push', '-q', 'origin', 'main'], { cwd: seed })
}
const REPO3_URL = 'https://github.com/tester/others.git'

async function project(home, name, { repository }) {
  const path = join(home, name)
  await mkdir(join(path, '.cclink-studio'), { recursive: true })
  await writeFile(join(path, 'README.md'), '# 资料\n')
  if (repository) {
    const git = (args) => exec('git', args, { cwd: path })
    await git(['init', '--initial-branch=main'])
    await git(['config', 'user.email', 'smoke@example.invalid'])
    await git(['config', 'user.name', 'Smoke'])
    await git(['add', 'README.md'])
    await git(['commit', '-m', 'init'])
  }
  await writeFile(
    join(path, '.cclink-studio', 'workspace-settings.json'),
    JSON.stringify({ version: 1, name, type: 'general' }),
  )
  return path
}

async function openAt(session, path) {
  const settings = JSON.parse(await readFile(join(session.profile, 'settings.json'), 'utf8'))
  await writeFile(
    join(session.profile, 'settings.json'),
    JSON.stringify({ ...settings, lastWorkspacePath: path, recentWorkspacePaths: [path] }),
  )
  await writeFile(
    join(session.profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        smoke: {
          workspaceKey: path,
          workspacePath: path,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
}

async function connectGitHub(session) {
  await session.app.evaluate(
    (_electron, { remotes }) => {
      const json = (status, body) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        })
      const repos = Object.fromEntries(
        Object.keys(remotes).map((url, index) => {
          const name = url
            .split('/')
            .pop()
            .replace(/\.git$/, '')
          return [
            name,
            {
              id: 201 + index,
              name,
              full_name: `tester/${name}`,
              clone_url: url,
              private: true,
              permissions: { push: true },
              pushed_at: new Date().toISOString(),
            },
          ]
        }),
      )
      const realFetch = globalThis.fetch
      globalThis.fetch = async (input, init) => {
        const u = String(input)
        if (!u.startsWith('https://api.github.com')) return realFetch(input, init)
        const path = u.slice('https://api.github.com'.length)
        const method = init?.method ?? 'GET'
        if (path === '/user') return json(200, { id: 101, login: 'tester' })
        const named = /^\/repos\/tester\/([^/?]+)$/.exec(path)
        if (named && repos[named[1]]) return json(200, repos[named[1]])
        if (path.startsWith('/repos/')) return json(404, { message: 'Not Found' })
        if (path === '/user/repos' && method === 'POST') return json(201, repos.notes)
        if (path.startsWith('/user/repos?')) return json(200, Object.values(repos))
        return json(404, { message: 'Not Found' })
      }
      const childProcess = process.mainModule.require('node:child_process')
      const realExecFile = childProcess.execFile
      childProcess.execFile = (file, args, ...rest) => {
        // Redirect transport only. Keep the real HTTPS origin in the isolated Git config.
        const remote = Array.isArray(args) && args.find((arg) => Object.hasOwn(remotes, arg))
        if (remote && args.some((arg) => ['clone', 'fetch', 'push', 'ls-remote'].includes(arg)))
          return realExecFile(
            file,
            ['-c', `url.${remotes[remote]}.insteadOf=${remote}`, ...args],
            ...rest,
          )
        return realExecFile(file, args, ...rest)
      }
    },
    { remotes: { [REPO_URL]: bare, [REPO2_URL]: bare2, [REPO3_URL]: bare3 } },
  )
  const saved = await session.page.evaluate(() =>
    window.cclinkStudio.gitBackup.saveAccount({ username: 'tester', token: 'test-token' }),
  )
  assert(saved.success, JSON.stringify(saved))
}

async function dismissFirstRun(page) {
  const close = page.getByRole('button', { name: '关闭首次使用' })
  if (await close.isVisible().catch(() => false)) await close.click()
}

async function openProjectSettings(page) {
  await page.getByRole('button', { name: '项目设置', exact: true }).last().click()
  await page.getByRole('region', { name: '项目基本信息' }).waitFor()
}

const clipboard = (session) => session.app.evaluate(({ clipboard }) => clipboard.readText())

const A = await makeHome(root, 'mac-a', { browserAutomationMode: 'legacy-cdp' })
const C = await makeHome(root, 'mac-c', { browserAutomationMode: 'legacy-cdp' })
const D = await makeHome(root, 'mac-d', { browserAutomationMode: 'legacy-cdp' })
try {
  // ── A: the folder is already a Git repository ─────────────────────────────
  const projectA = await project(A.home, 'neu-risk', { repository: true })
  await openAt(A, projectA)
  const page = await A.launch()
  await dismissFirstRun(page)
  await openProjectSettings(page)
  for (const name of ['项目基本信息', '本地目录', '远程与同步'])
    await page.getByRole('region', { name }).waitFor()
  const sync = page.getByRole('region', { name: '项目同步' })
  await sync.getByText('手动 Git 仓库').waitFor()
  const ignored = await exec(
    'git',
    ['check-ignore', '--', '.cclink-studio/workspace-settings.json'],
    { cwd: projectA },
  )
  assert.equal(ignored.stdout.trim(), '.cclink-studio/workspace-settings.json')
  await sync.getByText('未纳入 Git（被忽略规则排除，或尚未保存）').waitFor()
  const body = await page.locator('.workspace-settings-form').innerText()
  assert(!body.includes('仅在本机 · 配置有未提交变更'), 'old contradictory line is gone')
  assert(!body.includes('将项目配置纳入 Git（仅暂存）'), 'old share button is gone')
  await sync.getByText('分支').first().waitFor()
  await page.screenshot({ path: join(shots, 'a-git-managed.png') })
  console.log('PASS A: three groups; 手动 Git shows branch, upstream and the real config state')

  await sync.getByRole('button', { name: '把项目配置加入 Git 暂存' }).click()
  await sync.getByText('已暂存，等待你提交').waitFor()
  const staged = (await exec('git', ['diff', '--cached', '--name-only'], { cwd: projectA })).stdout
  assert.match(staged, /workspace-settings\.json/)
  assert.equal(
    await sync.getByRole('button', { name: '把项目配置加入 Git 暂存' }).count(),
    0,
    'no stage button once staged',
  )
  const history = page.getByLabel('最近同步记录')
  await history.locator('summary').click()
  await history
    .locator('li')
    .filter({ hasText: /手动 Git · 暂存项目配置 · 完成/ })
    .waitFor()
  console.log('PASS A: staging the config updates the state and is recorded in 最近同步记录')

  // A real failure: push without an upstream.
  const pushed = await page.evaluate(async (path) => {
    const snap = await window.cclinkStudio.git.getSnapshot(path)
    return window.cclinkStudio.git.push({ workspacePath: path, expectedHeadOid: snap.headOid })
  }, projectA)
  assert.equal(pushed.success, false)
  await history.getByRole('button', { name: '刷新' }).click()
  await history
    .locator('li')
    .filter({ hasText: /手动 Git · 推送 · 失败/ })
    .waitFor()
  await page.screenshot({ path: join(shots, 'a-history.png') })

  await history.getByRole('button', { name: '复制同步诊断' }).click()
  await page.getByText('同步诊断已复制').waitFor()
  const copied = await clipboard(A)
  assert.match(copied, /# Git 与项目同步诊断/)
  assert.match(copied, /模式：手动 Git/)
  assert.match(copied, /push \| 结果=failed/)
  assert(!copied.includes(A.home), 'no absolute home path in the copied diagnostics')
  console.log('PASS A: a push failure shows in the history and in 复制同步诊断 (sanitized)')

  await page.getByRole('button', { name: '框架日志' }).click()
  await page.getByText('框架诊断日志已复制').waitFor()
  const report = await clipboard(A)
  assert.match(report, /## Git 与项目同步/)
  assert.match(report, /share-settings \| 结果=succeeded/)
  console.log('PASS A: 框架日志 now has a 「Git 与项目同步」 section')

  await history.getByRole('button', { name: '查看排查日志' }).click()
  await page.getByText('运行状态与诊断').first().waitFor()
  await page.screenshot({ path: join(shots, 'a-diagnostics.png') })
  console.log('PASS A: 查看排查日志 opens 运行状态与诊断')
  // Studio now restores its dedicated settings space across restarts.
  await page.getByRole('button', { name: '返回工作台' }).click()
  await page.getByRole('button', { name: '项目设置', exact: true }).first().waitFor()
  await A.close()

  // Restart: the project's last records survive.
  await A.launch()
  await dismissFirstRun(A.page)
  await openProjectSettings(A.page)
  await A.page
    .getByLabel('最近同步记录')
    .locator('li')
    .filter({ hasText: /推送 · 失败/ })
    .waitFor()
  console.log('PASS A: the history survives a restart')
  await A.close()

  // ── C: a plain folder, then project sync ─────────────────────────────────
  const projectC = await project(C.home, 'notes', { repository: false })
  await openAt(C, projectC)
  const pageC = await C.launch()
  await dismissFirstRun(pageC)
  await connectGitHub(C)
  await openProjectSettings(pageC)
  const syncC = pageC.getByRole('region', { name: '项目同步' })
  await syncC.getByText('第一次会上传什么').waitFor()
  await pageC.getByLabel('最近同步记录').locator('summary').getByText('暂无同步记录').waitFor()
  assert.equal(await pageC.getByRole('button', { name: /加入 Git 暂存|纳入 Git/ }).count(), 0)
  await pageC.screenshot({ path: join(shots, 'c-not-repository.png') })
  console.log('PASS C: a plain folder shows setup and no Git staging button')

  await syncC.getByRole('radio', { name: /在 GitHub 新建私有仓库/ }).check()
  await syncC.getByLabel('GitHub 仓库名').fill('notes')
  await syncC.getByRole('button', { name: '保存并同步' }).click()
  await syncC
    .locator('.workspace-settings-badge')
    .filter({ hasText: /^已同步 ·/ })
    .waitFor({ timeout: 60000 })
  await pageC
    .getByLabel('最近同步记录')
    .locator('summary')
    .getByText(/项目同步 · 同步 · 首次设置 · 完成/)
    .waitFor()
  assert.equal(await pageC.getByRole('button', { name: /加入 Git 暂存|纳入 Git/ }).count(), 0)
  await pageC.screenshot({ path: join(shots, 'c-project-sync.png') })
  console.log('PASS C: after setup the round is recorded with its trigger; still no staging button')

  // ── C (slice 3): this computer's project sync options ──────────────────────
  const tree = async (repo) =>
    (
      await exec('git', ['-c', 'core.quotepath=false', 'ls-tree', '-r', '--name-only', 'main'], {
        cwd: repo,
      })
    ).stdout
      .split('\n')
      .filter(Boolean)
  const options = syncC.getByLabel('项目同步设置')
  await options.locator('summary').click()
  await syncC.locator('summary').filter({ hasText: '同步范围' }).click()
  const excludes = options.getByLabel('额外不上传')
  const apply = options.getByRole('button', { name: '应用并刷新同步范围' })
  await excludes.fill('!/.env\n../a')
  await options
    .getByRole('alert')
    .filter({ hasText: /不能用 ! 把已排除的内容加回来/ })
    .waitFor()
  assert(await apply.isDisabled(), 'a rule that adds files back cannot be applied')
  await mkdir(join(projectC, 'exports'), { recursive: true })
  await writeFile(join(projectC, 'exports', '成片.txt'), '导出')
  await excludes.fill('exports/')
  await apply.click()
  await options.getByText('已应用，同步范围已按新规则刷新。').waitFor()
  await syncC.getByText('你设置的额外不上传').waitFor()
  await options.getByLabel('单个文件上限').selectOption('10')
  await options.getByLabel('大量删除暂停线').selectOption('5')
  await options.getByLabel('文本冲突处理').selectOption('keep-both')
  // Changing 什么时候同步 restarts the timers; it is not entering the project again.
  await options.getByLabel('什么时候同步').selectOption('enter-only')
  await pageC.waitForTimeout(2500)
  await options.getByLabel('什么时候同步').selectOption('manual')
  await syncC.getByText('仅手动（只在我点「立即同步」时）').first().waitFor()
  await writeFile(join(projectC, '大图.psd'), '')
  await truncate(join(projectC, '大图.psd'), 15 * 1024 * 1024)
  await mkdir(join(projectC, '资料'), { recursive: true })
  for (let i = 0; i < 6; i++) await writeFile(join(projectC, '资料', `${i}.md`), String(i))
  await writeFile(join(projectC, '稿件.md'), '一\n')
  const historyC = pageC.getByLabel('最近同步记录')
  assert.equal(
    await historyC.getByText(/项目同步 · 同步 · 进入项目/).count(),
    0,
    'changing the schedule started a round',
  )
  const manualRounds = () =>
    historyC
      .locator('li')
      .filter({ hasText: /项目同步 · 同步 · 手动 · 完成/ })
      .count()
  const before = await manualRounds()
  await syncC.getByRole('button', { name: '立即同步' }).click()
  await pageC.waitForFunction(
    ([n]) =>
      [...document.querySelectorAll('[aria-label="最近同步记录"] li')].filter((li) =>
        /项目同步 · 同步 · 手动 · 完成/.test(li.textContent ?? ''),
      ).length > n,
    [before],
    { timeout: 60000 },
  )
  const uploaded = await tree(bare)
  assert(uploaded.includes('资料/5.md') && uploaded.includes('稿件.md'), uploaded.join(','))
  assert(!uploaded.some((p) => p.startsWith('exports/')), 'extra exclude was uploaded')
  assert(!uploaded.includes('大图.psd'), 'a 15 MB file passed the 10 MB limit')
  await pageC.screenshot({ path: join(shots, 'e-options.png'), fullPage: true })
  console.log('PASS C3: extra excludes and the 10 MB limit decide what is uploaded; ! is refused')

  const otherMac = join(C.home, 'other-mac')
  const gitO = (args) =>
    exec('git', ['-c', 'user.name=o', '-c', 'user.email=o@x', ...args], { cwd: otherMac })
  await exec('git', ['clone', bare, otherMac])
  await gitO(['rm', '-r', '-q', '资料'])
  await gitO(['commit', '-q', '-m', 'delete 6'])
  await gitO(['push', '-q', 'origin', 'main'])
  await syncC.getByRole('button', { name: '立即同步' }).click()
  await syncC.getByText('另一台电脑删除了 6 个文件').waitFor({ timeout: 60000 })
  await pageC.screenshot({ path: join(shots, 'e-deletion-limit-5.png') })
  await syncC.getByRole('button', { name: '照做，删除这些文件' }).click()
  await syncC.getByRole('button', { name: '立即同步' }).waitFor({ timeout: 60000 })
  console.log('PASS C3: 6 incoming deletions pause at the 5-file line')

  await writeFile(join(otherMac, '稿件.md'), '二\n')
  await gitO(['commit', '-q', '-am', 'edit'])
  await gitO(['push', '-q', 'origin', 'main'])
  await writeFile(join(projectC, '稿件.md'), '三\n')
  await syncC.getByRole('button', { name: '立即同步' }).click()
  await syncC.getByText('两份内容需要你决定').waitFor({ timeout: 60000 })
  assert.equal(await syncC.getByText('告诉 AI 怎么处理').count(), 0)
  await syncC.getByRole('radio', { name: '两份都留（另一份加后缀）' }).check()
  await pageC.screenshot({ path: join(shots, 'e-keep-both.png') })
  await syncC.getByRole('button', { name: '继续同步' }).click()
  await syncC.getByRole('button', { name: '立即同步' }).waitFor({ timeout: 60000 })
  assert.equal(await readFile(join(projectC, '稿件.md'), 'utf8'), '三\n')
  console.log('PASS C3: with 只保留两份 a text conflict is a file choice, no AI')

  await syncC.getByRole('button', { name: '更换私有仓库地址…' }).click()
  const change = syncC.getByLabel('更换私有仓库地址')
  await change.getByLabel('新的仓库地址').fill('git@github.com:tester/notes2.git')
  await change.getByRole('alert').waitFor()
  assert(await change.getByRole('button', { name: '更换并同步' }).isDisabled())
  await change.getByLabel('新的仓库地址').fill('https://github.com/tester/others')
  await change.getByRole('button', { name: '更换并同步' }).click()
  await change
    .getByRole('alert')
    .filter({ hasText: /未更换：新仓库里已有和这个项目无关的内容/ })
    .waitFor({ timeout: 60000 })
  assert.equal(await syncC.getByRole('heading', { name: '同步暂停' }).count(), 0)
  assert.equal(await pageC.getByText('同步暂停 · 查看原因').count(), 0)
  await pageC.screenshot({ path: join(shots, 'e-change-refused.png') })
  await assert.rejects(readFile(join(projectC, '别的项目.md')))
  assert(!(await tree(bare3)).includes('稿件.md'), 'refused repository received the project')
  await change.getByRole('button', { name: '取消' }).click()
  const notesHead = (await exec('git', ['rev-parse', 'main'], { cwd: bare })).stdout
  await writeFile(join(projectC, '补充.md'), '仍然同步到原仓库')
  await syncC.getByRole('button', { name: '立即同步' }).click()
  for (let i = 0; i < 120 && !(await tree(bare)).includes('补充.md'); i++)
    await pageC.waitForTimeout(500)
  await syncC.getByRole('button', { name: '立即同步' }).waitFor({ timeout: 60000 })
  assert(
    (await tree(bare)).includes('补充.md'),
    'the next round did not go to the original repository',
  )
  assert.notEqual((await exec('git', ['rev-parse', 'main'], { cwd: bare })).stdout, notesHead)
  assert(!(await tree(bare3)).includes('补充.md'))
  console.log(
    'PASS C3: a repository holding another project is refused; sync stays on the original',
  )

  await syncC.getByRole('button', { name: '更换私有仓库地址…' }).click()
  await change.getByLabel('新的仓库地址').fill('https://github.com/tester/notes2')
  await change.getByRole('button', { name: '更换并同步' }).click()
  await syncC
    .getByRole('button', { name: 'https://github.com/tester/notes2', exact: true })
    .waitFor({ timeout: 60000 })
  await syncC.locator('.project-sync-kv').getByText('私有', { exact: true }).waitFor()
  await pageC.waitForFunction(
    () => !document.querySelector('[aria-label="更换私有仓库地址"]'),
    null,
    { timeout: 60000 },
  )
  const moved = await tree(bare2)
  assert(moved.includes('稿件.md') && !moved.some((p) => p.startsWith('exports/')), moved.join(','))
  console.log('PASS C3: the repository address changes to another private repository')
  await C.close()

  await C.launch()
  await dismissFirstRun(C.page)
  await connectGitHub(C)
  await openProjectSettings(C.page)
  const optionsAgain = C.page.getByLabel('项目同步设置')
  assert.equal(await optionsAgain.getByLabel('什么时候同步').inputValue(), 'manual')
  assert.equal(await optionsAgain.getByLabel('单个文件上限').inputValue(), '10')
  assert.equal(await optionsAgain.getByLabel('额外不上传').inputValue(), 'exports/')
  await C.page.waitForTimeout(4000)
  assert.equal(
    await C.page
      .getByLabel('最近同步记录')
      .getByText(/项目同步 · 同步 · 进入项目/)
      .count(),
    0,
    'manual schedule still synced on entering',
  )
  console.log('PASS C3: options survive a restart; 仅手动 does not sync on entering')

  await C.close()
  // ── D (slice 2): a Git repository with an upstream that has moved on ─────────
  const projectD = await project(D.home, 'handbook', { repository: true })
  const gitD = (args, cwd = projectD) => exec('git', args, { cwd })
  await writeFile(
    join(projectD, '旧章节.md'),
    Array.from({ length: 600 }, (_, i) => `第 ${i} 行`).join('\n'),
  )
  await gitD(['add', '--', '旧章节.md', '.cclink-studio/workspace-settings.json'])
  await gitD(['commit', '-m', 'handbook'])
  const upstream = join(D.home, 'handbook.git')
  await exec('git', ['init', '--bare', '--initial-branch=main', upstream])
  await gitD(['remote', 'add', 'origin', upstream])
  await gitD(['push', '-u', 'origin', 'main'])
  const other = join(D.home, 'other-copy')
  await exec('git', ['clone', upstream, other])
  await gitD(['config', 'user.email', 'other@example.invalid'], other)
  await gitD(['config', 'user.name', 'Other'], other)
  await writeFile(join(other, '新章节.md'), '# 新章节\n')
  await gitD(['add', '新章节.md'], other)
  await gitD(['commit', '-m', 'new chapter'], other)
  await gitD(['push'], other)
  const headBefore = (await gitD(['rev-parse', 'HEAD'])).stdout.trim()

  await openAt(D, projectD)
  const pageD = await D.launch()
  await dismissFirstRun(pageD)
  await openProjectSettings(pageD)
  const remote = pageD.getByLabel('远端更新')
  await remote.getByRole('button', { name: '检查远端更新' }).click()
  await remote.getByText(/远端有 1 个文件的更新（落后 1 个提交）/).waitFor()
  assert.equal(
    (await gitD(['rev-parse', 'HEAD'])).stdout.trim(),
    headBefore,
    'check never moves HEAD',
  )
  console.log('PASS D: 检查远端更新 shows 1 incoming file and leaves the worktree alone')

  // Local untracked work blocks the pull and is never touched.
  await writeFile(join(projectD, '草稿.md'), '本地草稿\n')
  await remote.getByRole('button', { name: '检查远端更新' }).click()
  await remote.getByRole('button', { name: '核对差异并拉取…' }).click()
  await remote.getByText('新章节.md').first().waitFor()
  await remote.getByText(/不能拉取：有未提交或未跟踪的本地内容/).waitFor()
  assert(await remote.getByRole('button', { name: '确认快进拉取' }).isDisabled())
  await pageD.screenshot({ path: join(shots, 'd-pull-blocked.png') })
  console.log('PASS D: with local untracked work the pull is refused and explained')

  await rm(join(projectD, '草稿.md'))
  await remote.getByRole('button', { name: '检查远端更新' }).click()
  await remote.getByRole('button', { name: '核对差异并拉取…' }).click()
  await remote.getByRole('button', { name: '确认快进拉取' }).click()
  await remote.getByText(/已快进到远端版本/).waitFor()
  assert.equal(await readFile(join(projectD, '新章节.md'), 'utf8'), '# 新章节\n')
  assert.equal(
    (await gitD(['rev-parse', 'HEAD'])).stdout.trim(),
    (await gitD(['rev-parse', 'origin/main'])).stdout.trim(),
  )
  const historyD = pageD.getByLabel('最近同步记录')
  if (!(await historyD.evaluate((el) => el.open))) await historyD.locator('summary').click()
  await historyD
    .locator('li')
    .filter({ hasText: /手动 Git · 拉取 · 手动 · 完成/ })
    .waitFor()
  await historyD
    .getByText(/手动 Git · 检查远端 · 手动 · 完成/)
    .first()
    .waitFor()
  await pageD.screenshot({ path: join(shots, 'd-pulled.png') })
  console.log('PASS D: after review the fast-forward pull lands and is recorded')

  // Preferences are saved on this computer and survive a restart.
  await pageD.getByLabel('自动检查远端更新').selectOption('workspace-enter')
  await pageD.waitForFunction(
    async (path) =>
      (await window.cclinkStudio.git.getSyncPrefs(path)).fetchInterval === 'workspace-enter',
    projectD,
  )

  // Big deletion: the commit needs an explicit 「我已核对」.
  await rm(join(projectD, '旧章节.md'))
  await pageD
    .locator('#project-sync .project-sync-kv')
    .getByText(/行数 \+0 −600/)
    .waitFor()
  await pageD.getByRole('button', { name: '打开 Git 面板' }).click()
  await pageD.getByRole('button', { name: '提交与推送' }).click()
  const dialog = pageD.getByLabel('Git 提交')
  const latest = dialog.getByRole('button', { name: '使用最新状态' })
  await dialog.getByLabel('包含未暂存的更改').waitFor()
  if (await latest.isVisible().catch(() => false)) await latest.click()
  await dialog.getByLabel('包含未暂存的更改').check()
  await dialog.getByText(/这次提交删除 600 行、1 个文件，超过提醒线/).waitFor()
  assert(await dialog.getByRole('button', { name: '提交', exact: true }).isDisabled())
  await pageD.screenshot({ path: join(shots, 'd-commit-warning.png') })
  await dialog.getByLabel('我已核对这次大改动').check()
  assert(await dialog.getByRole('button', { name: '提交', exact: true }).isEnabled())
  console.log('PASS D: a 600-line deletion needs 「我已核对」 before 提交')
  await D.close()

  await D.launch()
  await dismissFirstRun(D.page)
  await openProjectSettings(D.page)
  assert.equal(await D.page.getByLabel('自动检查远端更新').inputValue(), 'workspace-enter')
  await D.page
    .getByLabel('最近同步记录')
    .locator('summary')
    .getByText(/检查远端 · 进入项目 · 完成/)
    .waitFor()
  console.log('PASS D: the preference survives a restart and checks the upstream on entering')
  await D.close()

  console.log('PASS git sync settings smoke')
  await rm(root, { recursive: true, force: true })
} catch (e) {
  await D.fail(e).catch(() => {})
  await C.fail(e).catch(() => {})
  await A.fail(e)
}
