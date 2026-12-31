// Manual loopback acceptance. Only a disposable Host profile and Git repository are used.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, realpath, writeFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
import { startSmokeHost, endSmokeProcesses } from './codexhost-smoke-processes.mjs'
import { rememberOfflineProject } from './smoke-workspace-profile.mjs'
const directory = await realpath(await mkdtemp(join(tmpdir(), 'studio-host-read-git-')))
console.log('Isolated Git smoke', directory)
const studio = createDevelopmentSmoke(import.meta.url, { directory })
const path = join(directory, 'demo')
const profile = join(directory, 'user-data')
const env = {
  HOME: directory,
  PATH: process.env.PATH,
  USER: process.env.USER,
  TMPDIR: directory,
  CODEX_HOME: join(directory, 'codex'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
}
const git = (...args) => execFileSync('git', args, { cwd: path, env, encoding: 'utf8' }).trim()
let page
try {
  await mkdir(path)
  await mkdir(env.CODEX_HOME)
  await mkdir(join(profile, 'codexhost'), { recursive: true })
  git('init', '-q', '-b', 'fixture-git')
  git('config', 'user.name', 'Git Smoke')
  git('config', 'user.email', 'smoke@example.invalid')
  git('remote', 'add', 'origin', 'https://smoke:hidden@github.com/example/demo.git')
  const write = (text) => writeFile(join(path, 'README.md'), text + '\n')
  await write('initial')
  git('add', 'README.md')
  git('commit', '-qm', 'Seed for remote Git')
  await write('staged-only')
  git('add', 'README.md')
  await write('worktree-only')
  const fingerprint = () => [
    git('rev-parse', 'HEAD'),
    git('diff', '--cached'),
    git('diff'),
    git('status', '--porcelain'),
  ]
  const before = fingerprint()
  const { origin, token } = await startSmokeHost(directory, { cwd: path, env })
  const id = randomUUID()
  await writeFile(
    join(profile, 'codexhost', 'connections.json'),
    JSON.stringify({
      schemaVersion: 1,
      connections: [{ id, name: 'Test Mac', origin, token, addedAt: Date.now() }],
    }),
    { mode: 0o600 },
  )
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({ componentSetupPageSeenVersion: 99, startupWorkspaceTarget: 'unfiled' }),
  )
  page = (await studio.launch()).page
  page.setDefaultTimeout(20000)
  const startup = page.getByRole('button', { name: '关闭首次使用', exact: true }).first()
  if (await startup.isVisible()) await startup.click()
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: id,
    workspaceId: path,
    path,
    endpointName: 'Test Mac',
  }
  async function openRemote(root) {
    const target = { ...ref, workspaceId: root, path: root }
    await rememberOfflineProject(page, target)
    await page.evaluate(async (ref) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      const { showWorkspaceHome } =
        await import('/src/features/workspace-open/workspace-home-navigation.ts')
      await openWorkspaceRef(ref, { confirmedRemote: true })
      if (!showWorkspaceHome(ref)) throw Error('Activation failed')
    }, target)
  }
  await openRemote(path)
  const bar = page.locator('.status-remote-git')
  await bar.filter({ hasText: 'fixture-git' }).waitFor()
  assert.equal(await bar.locator('.git-status-change-count').innerText(), '1')
  const dialog = page.getByRole('dialog', { name: 'Git 同步', exact: true })
  for (const entry of [page.locator('.home-sync-button'), bar]) {
    await entry.click()
    await dialog.getByText('fixture-git', { exact: true }).waitFor()
    assert((await dialog.innerText()).includes(path))
    assert.equal(await dialog.getByRole('button', { name: /提交并|推送|拉取/ }).count(), 0)
    await page.keyboard.press('Escape')
  }
  await bar.click()
  await dialog.getByRole('button', { name: /查看变更/ }).click()
  const items = page.locator('.git-change-item')
  await items.nth(1).waitFor()
  await items.first().click()
  await page.locator('.git-diff-content').filter({ hasText: '+staged-only' }).waitFor()
  await items.nth(1).click()
  await page.locator('.git-diff-content').filter({ hasText: '+worktree-only' }).waitFor()
  await page.getByRole('button', { name: '最近提交', exact: true }).click()
  await page.locator('.git-read-history').getByText('Seed for remote Git').waitFor()
  assert.equal(
    await page.locator('.git-read-history code').first().getAttribute('title'),
    before[0],
  )
  await page.keyboard.press('Escape')
  await page.locator('.project-sidebar-footer button').click()
  await page
    .getByRole('region', { name: '当前项目配置' })
    .getByText('fixture-git', { exact: true })
    .waitFor()
  await page
    .getByRole('region', { name: '当前项目配置' })
    .getByRole('button', { name: 'https://github.com/example/demo', exact: true })
    .waitFor()
  await page.screenshot({ path: process.env.SMOKE_SHOT || join(directory, 'config.png') })
  for (const [root, reason] of [
    [join(path, 'nested'), '非仓库根目录'],
    [join(directory, 'unversioned'), '未建仓'],
  ]) {
    await mkdir(root)
    await openRemote(root)
    await bar.filter({ hasText: reason }).waitFor()
    await bar.click()
    assert.equal(await dialog.getByRole('button', { name: /查看变更|最近提交/ }).count(), 0)
    await page.keyboard.press('Escape')
  }
  await openRemote(path)
  await bar.filter({ hasText: 'fixture-git' }).waitFor()
  assert.deepEqual(fingerprint(), before)
  console.log(
    'PASS CodexHost status, three entries, staged and unstaged diff, history, root isolation, non-repository and unchanged repository',
  )
} catch (error) {
  if (page)
    console.log(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(-850),
    )
  throw error
} finally {
  try {
    await studio.stop()
  } finally {
    await endSmokeProcesses(directory)
    // Allow the disposable launcher to finish writing its shutdown log.
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
    await assert.rejects(stat(directory), { code: 'ENOENT' })
  }
}
