import { seedWorkspaceProfile, rememberOfflineProject } from './smoke-workspace-profile.mjs'
// node scripts/project-tools-smoke.mjs --offline
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, writeFile, rm, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
const directory = await realpath(await mkdtemp(join(tmpdir(), 'studio-project-tools-')))
console.log('Isolated profile and project', directory)
let studio, page
try {
  studio = createDevelopmentSmoke(import.meta.url, { directory, scenario: 'project-tools' })
  const path = join(studio.home, 'demo')
  const profile = join(directory, 'user-data')
  await mkdir(path)
  await mkdir(profile)
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: path,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim()
  await writeFile(join(path, 'README.md'), 'local file')
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      lastWorkspacePath: path,
      recentWorkspacePaths: [path],
    }),
  )
  await seedWorkspaceProfile(profile, path)
  const browser = await studio.launch()
  page = browser.page
  page.setDefaultTimeout(12000)
  const grid = page.locator('.activity-grid').first()
  const tile = (name) => grid.getByRole('button', { name, exact: true })
  const checkGrid = async (count) => {
    const labels = await grid.evaluate((container) => {
      const buttons = Array.from(container.querySelectorAll('button'))
      return buttons.map((el) => {
        const rect = el.getBoundingClientRect()
        if (rect.width < 52 || rect.height < 46) throw Error('Undersized tile ' + el.textContent)
        return el.innerText.trim()
      })
    })
    assert.equal(labels.length, count)
    await page.locator('.activity-bar .activity-all').waitFor()
    const local = count === 14
    assert.deepEqual(labels.slice(local ? 12 : 11), local ? ['写作', '视频创作'] : [])
    assert.deepEqual(labels.slice(0, local ? 12 : 11), [
      '首页',
      ...(local ? ['App 开发'] : []),
      '文件',
      '进度',
      '刷新',
      '同步',
      '设置',
      '交办',
      'Bot',
      '会话',
      '终端',
      '浏览器',
    ])
  }
  const dialog = page.getByRole('dialog', { name: 'Git 同步', exact: true })
  const status = page.locator('.git-status-trigger')
  const startup = page.getByRole('button', { name: '关闭首次使用', exact: true }).first()
  if (await startup.isVisible()) await startup.click()
  await tile('同步').waitFor()
  await checkGrid(14)
  await tile('同步').click()
  await dialog.getByRole('button', { name: '初始化本地 Git' }).waitFor()
  await page.keyboard.press('Escape')
  await assert.rejects(stat(join(path, '.git')), { code: 'ENOENT' })
  await tile('设置').click()
  await page.locator('#project-sync').getByText('打开 Git 同步').click()
  await dialog.getByRole('button', { name: '初始化本地 Git' }).click()
  await dialog.getByText('关联已有的 GitHub 空私有仓库', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(git('remote'), '')
  assert.equal(git('branch', '--show-current'), 'main')
  assert.equal(git('rev-list', '--all', '--count'), '0')
  git('config', '--local', 'user.email', 'smoke@example.invalid')
  git('config', '--local', 'user.name', 'Studio Smoke')
  git('branch', '-m', 'local-only')
  await tile('项目首页').click()
  await tile('刷新').click()
  await status.filter({ hasText: 'local-only' }).waitFor()
  console.log('PASS explicit init from project settings without commit or remote')
  assert.match(await status.innerText(), /local-only/)
  await tile('同步').click()
  await dialog.getByText('未设置上游', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.home-sync-button').click()
  await dialog.getByText('未设置上游', { exact: true }).waitFor()
  await dialog.getByText('仅本地提交…').click()
  const commit = page.getByRole('dialog', { name: 'Git 提交', exact: true })
  await commit.getByLabel('提交信息').fill('isolated local commit')
  assert(await commit.getByRole('button', { name: '提交并推送' }).isDisabled())
  await commit.getByRole('button', { name: '提交', exact: true }).click()
  await commit.getByText('提交成功', { exact: true }).waitFor()
  const head = git('rev-parse', 'HEAD')
  assert.equal(git('show', 'HEAD:README.md'), 'local file')
  assert.equal(git('remote'), '')
  await commit.getByLabel('关闭 Git 窗口').click()
  await writeFile(join(path, 'README.md'), 'uncommitted')
  await tile('刷新').click()
  await tile('同步').click()
  await dialog.getByText('打开项目终端').waitFor()
  await page.keyboard.press('Escape')
  await status.click()
  await page.locator('.git-status-popover').waitFor()
  console.log('PASS local sidebar and toolbar share unconfigured Git')
  const ref = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'smoke-host',
    workspaceId: path,
    endpointName: 'Test Mac',
    path,
  }
  const activate = async (ref) =>
    page.evaluate(async (ref) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      const { showWorkspaceHome } =
        await import('/src/features/workspace-open/workspace-home-navigation.ts')
      await openWorkspaceRef(ref, { confirmedRemote: true })
      if (!showWorkspaceHome(ref)) throw Error('Open workspace failed')
    }, ref)
  await rememberOfflineProject(page, ref)
  await activate(ref)
  await page.locator('.studio-home').getByText('远程项目 1', { exact: true }).waitFor()
  assert.equal(
    await page.locator('.git-status-trigger,.git-status-popover,.git-operation-dialog').count(),
    0,
  )
  assert.deepEqual(
    await page.evaluate(async () => {
      const { useGitStore } = await import('/src/stores/git-store.ts')
      const { useGitBackupStore } = await import('/src/stores/git-backup-store.ts')
      return [useGitStore.getState().workspacePath, useGitBackupStore.getState().workspacePath]
    }),
    [null, null],
  )
  await checkGrid(11)
  assert(await tile('终端').isDisabled())
  await tile('文件').click()
  await page.getByText('remote-1.md', { exact: true }).first().waitFor()
  await browser.fixture('scenario:change')
  await tile('刷新').click()
  await page.getByText('remote-2.md', { exact: true }).first().waitFor()
  await page.locator('.studio-home').getByText('远程项目 2', { exact: true }).waitFor()
  await tile('进度').click()
  await page
    .locator('.studio-home')
    .getByText(/远端校准/)
    .first()
    .waitFor()
  await tile('项目首页').click()
  const access = dialog.getByText(/当前连接未提供 Git 接口/)
  for (const trigger of [
    tile('同步'),
    page.locator('.home-sync-button'),
    page.locator('.status-remote-git').filter({ hasText: 'Git · 暂不支持' }),
  ]) {
    await trigger.click()
    await access.waitFor()
    assert.match(await dialog.innerText(), /Test Mac/)
    assert((await dialog.innerText()).includes(path))
    assert.doesNotMatch(await dialog.innerText(), /local-only|初始化本地 Git|仅本地提交/)
    assert.equal(await dialog.getByText('打开远程终端').count(), 0)
    await dialog.getByText('准备检查消息').click()
    await dialog.getByText('复制消息').waitFor()
    await page.keyboard.press('Escape')
  }
  await tile('同步').click()
  await dialog.getByText('同步设置与记录').click()
  const settings = page.locator('#project-sync')
  await settings.getByText(/当前连接未提供 Git 接口/).waitFor()
  await tile('项目首页').click()
  const command = await page.evaluate(async () => {
    const { useCommandStore } = await import('/src/stores/command-store.ts')
    return useCommandStore.getState().executeCommand('workspace.settings', { source: 'palette' })
  })
  assert.equal(command.ok, true, command.message)
  await settings.getByText(/当前连接未提供 Git 接口/).waitFor()
  await tile('项目首页').click()
  await page
    .locator('.project-strip-remote-item .project-strip-item.active')
    .click({ button: 'right' })
  await page.getByRole('menu').getByText('项目设置', { exact: true }).click()
  await settings.getByText(/当前连接未提供 Git 接口/).waitFor()
  assert.equal(await settings.locator('.project-sync-history').count(), 0)
  await browser.fixture('scenario:disconnect')
  await settings.getByText('重新检查').click()
  await settings.getByText(/设备离线/).waitFor()
  assert.equal(await settings.getByText('准备检查消息').count(), 0)
  console.log(
    'PASS same path remote isolation, files, refresh, progress, all Git entries and offline state',
  )
  await browser.fixture('scenario:connect')
  await activate({
    ...ref,
    transport: 'cclink',
    endpointId: 'smoke-agent',
    workspaceId: 'smoke-project',
  })
  await tile('设置').click()
  await settings.getByText('打开远程终端').waitFor()
  assert(await tile('终端').isEnabled())
  await tile('同步').click()
  await dialog.getByText('打开远程终端').waitFor()
  await browser.fixture('scenario:files-only')
  await dialog.getByText('重新检查').click()
  await dialog.getByText(/会话不可用/).waitFor()
  assert(await tile('终端').isDisabled())
  assert.equal(await dialog.getByText('打开远程终端').count(), 0)
  assert.equal(await dialog.getByText('准备检查消息').count(), 0)
  await browser.fixture('scenario:connect')
  await dialog.getByText('重新检查').click()
  await dialog.getByText('打开远程终端').waitFor()
  await dialog.getByText('准备检查消息').waitFor()
  assert(await tile('终端').isEnabled())
  console.log('PASS device capability loss and recovery without switching project')
  await browser.fixture('scenario:upgrade')
  await dialog.getByText('重新检查').click()
  await dialog.getByText(/版本不兼容/).waitFor()
  assert(await tile('终端').isDisabled())
  assert.equal(await dialog.getByText('打开远程终端').count(), 0)
  await activate({ kind: 'local', path })
  await status.waitFor()
  assert.match(await status.innerText(), /local-only/)
  assert.equal(await dialog.count(), 0)
  assert.equal(git('branch', '--show-current'), 'local-only')
  assert.equal(git('remote'), '')
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('diff', '--name-only'), 'README.md')
  console.log('PASS PTY capability and return to original local branch')
} catch (error) {
  if (page)
    console.log(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 1200),
    )
  throw error
} finally {
  await studio?.stop()
  await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  await assert.rejects(stat(directory), { code: 'ENOENT' })
}
