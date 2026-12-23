// macOS, isolated profile. Never exit Desktop or send a message.
import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, rm, writeFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const repo = resolve(import.meta.dirname, '..')
const output = resolve(repo, process.env.CCLINK_HOST_SMOKE_OUT ?? 'out')
const cache = join(repo, '.cache')
await mkdir(cache, { recursive: true })
const temp = await mkdtemp(join(cache, 'studio-desktop-'))
console.log('Isolated profile', temp)
let app
try {
  const profile = join(temp, 'profile')
  await mkdir(profile)
  await mkdir(join(temp, 'documents'))
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'unfiled',
      browserAutomationMode: 'legacy-cdp',
    }),
  )
  const fixtures = process.env.CCLINK_HOST_PACKAGE_FIXTURES
  if (fixtures) {
    const downloads = join(profile, 'external-tools/downloads')
    await mkdir(downloads, { recursive: true })
    for (const part of ['cli', 'cli-darwin-arm64', 'node']) {
      await copyFile(
        join(fixtures, part + '.tgz'),
        join(downloads, 'codexhost-0.55.0-' + part + '.tgz'),
      )
    }
  }
  const entry = join(temp, 'launch.cjs')
  await writeFile(
    entry,
    `
    const {app}=require('electron')
    app.setPath('documents',${JSON.stringify(join(temp, 'documents'))})
    app.setAppPath(${JSON.stringify(repo)})
    require(${JSON.stringify(join(output, 'main/index.js'))})
  `,
  )
  app = await _electron.launch({
    timeout: 30000,
    executablePath: electronPath,
    args: [entry],
    cwd: repo,
    env: {
      HOME: temp,
      TMPDIR: temp,
      PATH: '/usr/bin:/bin',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
    },
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  await page.locator('[data-status-item="runtime-quota"]').waitFor()
  const overlay = page.locator('.fixed-space-overlay')
  if (await overlay.isVisible())
    await overlay.getByRole('button', { name: '关闭首次使用' }).first().click()
  await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
  await page.locator('.settings-nav-item', { hasText: 'CodexHost' }).click()
  await page.getByRole('button', { name: '允许访问本机', exact: true }).click()
  const card = page.getByRole('region', { name: '本机 Codex' })
  await card.getByRole('button', { name: '重新检测' }).waitFor()
  await card.getByText(/未找到可核验的|未找到官方/).waitFor()
  assert.equal(await card.getByText('用 CodexHost 打开', { exact: true }).count(), 0)
  await card.getByRole('button', { name: '重新检测' }).click()
  await card.getByText(/未找到可核验的|未找到官方/).waitFor()
  const invalid = await page.evaluate(() =>
    window.cclinkStudio.computeSlots.localDesktop({ action: 'open', path: 'invalid' }),
  )
  assert.equal(invalid.error.code, 'INVALID_INPUT')
  console.log('PASS isolated Settings, missing component, recheck and IPC rejection')
  const hostTool = page.locator('[data-tool="codexhost"]')
  await hostTool.getByText('去组件管理 →').click()
  const install = hostTool.getByRole('button', { name: /一键安装/ })
  await install.waitFor({ timeout: 110000 })
  assert.equal(await hostTool.count(), 1)
  assert.equal(await hostTool.evaluate((el) => el === document.activeElement), true)
  assert.equal(await page.locator('[data-tool="codex"] + [data-tool="codexhost"]').count(), 1)
  if (fixtures || process.env.CCLINK_HOST_DOWNLOAD_SMOKE === '1') {
    await install.click()
    await hostTool
      .getByRole('progressbar')
      .or(hostTool.getByText(/校验文件|安装中/))
      .first()
      .waitFor()
    if (!fixtures) {
      await hostTool.getByRole('button', { name: '暂停' }).click()
      await hostTool
        .getByText(/已暂停/)
        .first()
        .waitFor()
      await hostTool.getByRole('button', { name: '继续安装' }).click()
      console.log('PASS paused and resumed without leaving component management')
    }
    await hostTool.getByText('← 返回本机设置').click()
    await hostTool
      .getByText('就绪', { exact: true })
      .or(hostTool.getByText(/安装失败/))
      .first()
      .waitFor({ timeout: 360000 })
    assert.match(await hostTool.innerText(), /就绪/)
    await card.getByText('CodexHost 0.55.0', { exact: true }).waitFor()
    await card.getByRole('button', { name: /用 CodexHost (打开|重启)/ }).waitFor()
    assert.equal(await hostTool.getByRole('button', { name: '卸载' }).count(), 0)
    console.log('PASS actual isolated install, returning to the same progress and local Desktop')
  } else {
    await hostTool.getByText('← 返回本机设置').click()
    await card.getByText(/未找到可核验的|未找到官方/).waitFor()
  }
  if (await card.getByText(/未找到可核验的/).count()) {
    // Simulate a global package outside PATH. Fake executables can only fail and
    // record an accidental invocation. Leave the user's Desktop entirely alone.
    const prefix = join(temp, '.local')
    const cli = join(prefix, 'lib/node_modules/@codexhost/cli')
    const platform = '@codexhost/cli-darwin-' + process.arch
    const payload = join(cli, 'node_modules', platform)
    for (const dir of [prefix, cli, payload]) await mkdir(join(dir, 'bin'), { recursive: true })
    await mkdir(join(payload, 'app'))
    for (const [dir, name] of [
      [cli, '@codexhost/cli'],
      [payload, platform],
    ]) {
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name, version: '0.41.0' }))
    }
    const marker = join(temp, 'unexpected-launch')
    for (const file of [join(prefix, 'bin/node'), join(payload, 'bin/codexhost')])
      await writeFile(file, '#!/bin/sh\necho invoked > "$HOME/unexpected-launch"\nexit 1\n', {
        mode: 0o700,
      })
    for (const file of [
      join(cli, 'bin/codexhost.js'),
      join(payload, 'app/host-runtime.mjs'),
      join(payload, 'app/desktop-controller.mjs'),
      join(payload, 'app/web-server.mjs'),
    ])
      await writeFile(file, '')
    await card.getByRole('button', { name: '重新检测' }).click()
    await card.getByText('CodexHost 0.41.0', { exact: true }).waitFor()
    await hostTool.getByText('版本 0.41.0', { exact: true }).waitFor()
    assert.equal(await hostTool.getByText('未安装', { exact: true }).count(), 0)
    const restart = card.getByRole('button', { name: '用 CodexHost 重启…' })
    if (await restart.isVisible()) {
      await restart.click()
      await card.getByRole('button', { name: '退出后用 CodexHost 打开' }).click()
      await card.getByText(/等待你在 Codex 菜单/).waitFor()
      await card.getByRole('button', { name: '取消' }).click()
      await card.getByText(/已取消/).waitFor()
      console.log('PASS running Desktop, explicit wait and cancellation')
    } else {
      await card.getByRole('button', { name: '用 CodexHost 打开' }).waitFor()
    }
    await page.getByPlaceholder('搜索设置').fill('安装 CodexHost')
    await page.locator('.settings-search-result', { hasText: '安装 CodexHost' }).first().click()
    await hostTool.getByRole('button', { name: '重新检测' }).click()
    await hostTool.getByText(/使用本机已有安装/).waitFor()
    assert.equal(await install.count(), 0)
    assert.equal(await hostTool.getByRole('button', { name: '卸载' }).count(), 0)
    assert.equal(await stat(marker).catch(() => null), null)
    console.log('PASS fixture outside PATH, no implicit launch')
  }
} finally {
  await app?.close()
  await rm(temp, { recursive: true, force: true })
}
