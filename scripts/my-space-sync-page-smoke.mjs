// Isolated Electron profile, real Git over a local bare repository. No external accounts.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome, firstUse } from './diary-acceptance-lib.mjs'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-space-sync-ui-')))
console.log('Isolated home:', root)
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=Studio Test', '-c', 'user.email=test@localhost', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()
let s
try {
  s = await makeHome(root, 'demo', { browserAutomationMode: 'legacy-cdp' })
  const p = await s.launch({
    HOME: s.home,
    CFFIXED_USER_HOME: s.home,
    CODEX_HOME: join(root, 'codex'),
  })
  const shots = process.argv[2]
  const shot = async (name) => {
    if (shots) await p.screenshot({ path: join(shots, name + '.png'), scale: 'css' })
  }
  const panel = p.locator('.ds-page')
  const click = async (name) => panel.getByRole('button', { name, exact: true }).click()
  const state = async (name) =>
    panel.locator('.ds-intro h3').filter({ hasText: name }).waitFor({ timeout: 30000 })
  const workspace = await firstUse(s)
  await p.locator('.status-bar .diary-sync').click()
  await panel.getByText('当前仅保存在本机').waitFor()
  const remote = join(s.home, 'space.git'),
    peer = join(root, 'peer')
  const dir = (
    await p.evaluate((path) => window.cclinkStudio.workspaceState.getSettings(path), workspace)
  ).settings.diary.directory
  const file = dir + '/测试.md'
  await writeFile(join(workspace, file), '周会时间待定\n')
  git(root, 'init', '--bare', '--initial-branch=main', remote)
  await panel.getByRole('button', { name: /连接已有仓库/ }).click()
  await panel.getByLabel('Git 项目地址').fill(remote)
  await click('检查仓库')
  await click('确认连接并双向同步')
  await state('已同步')
  assert.equal(git(workspace, 'remote', 'get-url', 'origin'), remote)
  assert.equal(git(workspace, 'rev-parse', '@{u}'), git(remote, 'rev-parse', 'main'))
  // Intercept the copy inside this isolated renderer. Never replace the user's clipboard.
  await p.evaluate(() =>
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (text) => {
        window.testCopied = text
      },
    }),
  )
  await click('复制地址')
  await panel.getByText('已复制', { exact: true }).waitFor()
  assert.equal(await p.evaluate(() => window.testCopied), remote)
  await click('查看详情')
  await panel.getByText('默认不随空间同步').waitFor()
  await click('收起')
  await click('管理')
  await click('更换仓库')
  await p.keyboard.press('Escape')
  await panel.locator('dialog').waitFor({ state: 'detached' })
  assert.equal(git(remote, 'show', 'main:' + file), '周会时间待定')
  console.log('connected, scope, cancellation OK')
  git(root, 'clone', remote, peer)
  await mkdir(join(workspace, '计划'), { recursive: true })
  await writeFile(join(workspace, '计划', '同步验收.md'), '本周的计划')
  await writeFile(join(workspace, file), '周会下午两点\n')
  await state('待上传 2 项')
  await writeFile(join(peer, file), '周会下午三点\n')
  git(peer, 'commit', '-am', 'peer')
  git(peer, 'push')
  // A repository decision and a content decision can be pending at the same time.
  // After restoring the reviewed address the conflict must be actionable.
  git(workspace, 'remote', 'set-url', 'origin', join(s.home, 'moved.git'))
  if (await panel.getByText('复制地址', { exact: true }).isVisible()) await click('复制地址')
  await state('同步已暂停')
  await click('恢复原地址…')
  await click('检查仓库')
  await click('确认并同步')
  await state('两份内容需要你决定')
  assert.equal(git(workspace, 'remote', 'get-url', 'origin'), remote)
  assert.equal(git(workspace, 'rev-parse', '@{u}'), git(remote, 'rev-parse', 'main'))
  assert.notEqual(git(workspace, 'rev-parse', 'HEAD'), git(remote, 'rev-parse', 'main'))
  assert.match(await panel.locator('.ds-intro').innerText(), /待上传 2 项/)
  await shot('conflict')
  assert.equal(await readFile(join(workspace, file), 'utf8'), '周会下午两点\n')
  await panel.getByLabel('全部采用仓库的写法').check()
  await click('稍后处理')
  await click('继续处理')
  assert(await panel.getByLabel('全部采用仓库的写法').isChecked())
  // A decision must be tied to the versions the user actually compared.
  await writeFile(join(peer, file), '周会下午五点\n')
  git(peer, 'commit', '-am', 'peer updated again')
  git(peer, 'push')
  await click('确认并同步')
  await panel.getByText('周会下午五点', { exact: true }).waitFor({ timeout: 30000 })
  assert(await panel.getByRole('button', { name: '确认并同步' }).isDisabled())
  await panel.getByLabel('全部采用仓库的写法').check()
  await click('确认并同步')
  await state('已同步')
  assert.equal(await readFile(join(workspace, file), 'utf8'), '周会下午五点\n')
  assert.equal(git(remote, 'show', 'main:计划/同步验收.md'), '本周的计划')
  assert.equal(git(workspace, 'rev-parse', 'HEAD'), git(remote, 'rev-parse', 'main'))
  console.log('pending, conflict, resume, verified both ends OK')
  await rename(remote, remote + '.offline')
  await writeFile(join(workspace, file), '改到下午四点\n')
  await state('待上传 1 项')
  await click('立即同步')
  await panel.getByRole('button', { name: '重试同步' }).waitFor({ timeout: 30000 })
  await rename(remote + '.offline', remote)
  await click('重试同步')
  await state('已同步')
  await panel.getByRole('button', { name: /查看全部/ }).click()
  assert((await panel.locator('.ds-record').count()) >= 4)
  await panel.locator('.ds-history').getByText('收起').click()
  await p
    .locator('.workspace-sidebar-shell')
    .getByRole('button', { name: '同步', exact: true })
    .click()
  await state('已同步')
  await shot('synced')
  const replacement = join(s.home, 'other.git')
  await click('管理')
  await click('更换仓库')
  await panel.getByLabel('Git 项目地址').fill(replacement)
  await click('检查仓库')
  await panel.locator('dialog [role=alert]').waitFor()
  await click('取消')
  await click('管理')
  await panel.locator('dialog').getByText(remote, { exact: false }).waitFor()
  git(root, 'init', '--bare', '--initial-branch=main', replacement)
  await click('更换仓库')
  await panel.getByLabel('Git 项目地址').fill(replacement)
  await click('检查仓库')
  await click('确认更换并同步')
  await panel.locator('dialog').waitFor({ state: 'detached', timeout: 30000 })
  await state('已同步')
  assert.equal(git(replacement, 'show', 'main:' + file), '改到下午四点')
  assert.equal(git(workspace, 'remote', 'get-url', 'origin'), replacement)
  // A hosting service's new default must not redirect the reviewed upstream.
  git(replacement, 'branch', 'archive', 'main')
  git(replacement, 'symbolic-ref', 'HEAD', 'refs/heads/archive')
  await p.evaluate(() => {
    window.testCopied = 'unchanged'
  })
  git(workspace, 'remote', 'set-url', 'origin', remote)
  // Reading a stale address must recheck the live configuration even without a watch event.
  if (await panel.getByText('复制地址', { exact: true }).isVisible()) await click('复制地址')
  await state('同步已暂停')
  assert.equal(await p.evaluate(() => window.testCopied), 'unchanged')
  assert.doesNotMatch(await panel.innerText(), /同步遇到冲突/)
  await shot('origin-paused')
  await click('使用当前地址…')
  await click('取消')
  assert.equal(git(workspace, 'remote', 'get-url', 'origin'), remote)
  await click('恢复原地址…')
  await click('检查仓库')
  await panel.getByText(/已检查 main 分支/).waitFor()
  await click('确认并同步')
  await state('已同步')
  assert.equal(git(workspace, 'remote', 'get-url', 'origin'), replacement)
  assert.equal(git(workspace, 'rev-parse', '--abbrev-ref', '@{u}'), 'origin/main')
  assert.equal(git(workspace, 'rev-parse', '@{u}'), git(replacement, 'rev-parse', 'main'))
  console.log('PASS origin and upstream, copy, cancel and confirmed restore')
  console.log(
    'PASS My Space sync page: offline retry, history, entry points, failed and successful switch',
  )
} catch (error) {
  if (s?.page)
    console.error(
      (
        await s.page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 1800),
    )
  throw error
} finally {
  await s?.close()
  await rm(root, { recursive: true, force: true })
}
