#!/usr/bin/env node
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

const studio = createDevelopmentSmoke(import.meta.url, { requires: 'components', persistent: true })
const { runDir } = studio
const userDataPath = join(runDir, 'user-data')
const screenshotPath = join(runDir, 'managed-runtime-installed.png')
const reuseUserData = process.argv.includes('--reuse-user-data')
async function connectRenderer(firstRun = false) {
  const browser = await studio.launch()
  const { page } = browser
  await page.setViewportSize({ width: 1440, height: 920 })
  await page.waitForSelector('.main-window', { timeout: 20000 })
  const dismiss = page.getByRole('button', { name: '关闭首次使用', exact: true })
  await page.locator('.status-bar').waitFor()
  if (firstRun) {
    await page.locator('.settings-page .component-table').waitFor({ timeout: 15000 })
    await dismiss.waitFor()
  }
  // The first-use portal bubbles clicks through the top bar, returning to
  // the workbench. Escape dismisses just the overlay, preserving the section.
  if (await dismiss.isVisible()) {
    await page.keyboard.press('Escape')
    await dismiss.waitFor({ state: 'hidden' })
  }
  return { browser, page }
}

async function openComponents(page) {
  if ((await page.locator('.settings-page').count()) === 0) {
    await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
    await page.waitForSelector('.settings-page', { timeout: 10_000 })
  }
  const componentsNav = page.locator('.settings-nav-item', { hasText: '组件管理' })
  if ((await componentsNav.count()) !== 1) throw new Error('组件管理导航不唯一')
  await componentsNav.click()
  await page.waitForSelector('.component-table', { timeout: 10_000 })
  const row = page.locator('.component-table tbody tr', { hasText: 'Claude Code Runtime' })
  if ((await row.count()) !== 1) throw new Error('Claude Runtime 清单行不唯一')
  return row
}

function assertIncludes(values, expected, message) {
  if (!values.some((value) => value.includes(expected))) {
    throw new Error(`${message}: ${JSON.stringify(values)}`)
  }
}

async function main() {
  try {
    if (!reuseUserData) await rm(userDataPath, { recursive: true, force: true })
    const first = await connectRenderer(!reuseUserData)
    if (!reuseUserData) {
      await first.page.locator('.settings-page .component-table').waitFor({ timeout: 15000 })
    }
    const firstRow = await openComponents(first.page)
    const before = await firstRow.locator('td').allTextContents()
    if (
      !before.some(
        (value) =>
          value.includes('未安装') ||
          value.includes('已安装 · system') ||
          value.includes('已启用 · Studio 管理') ||
          value.includes('已安装 · 待启用'),
      )
    ) {
      throw new Error(`首次安装状态不明确: ${JSON.stringify(before)}`)
    }
    assertIncludes(before, '仅 2.1.211', '没有显示限定版本')
    assertIncludes(before, '2.1.211', '没有显示可用版本')
    if (studio.offline) {
      await first.page.screenshot({ path: join(runDir, 'components-offline.png') })
      console.log(
        'PASS offline component list and version; skipped installation, update and activation',
      )
      return
    }
    const installButton = firstRow.getByRole('button', { name: /^(安装并启用|启用 Studio 版本)$/ })
    if (!before.some((value) => value.includes('已启用 · Studio 管理'))) {
      if (!(await installButton.isEnabled())) throw new Error('Claude Runtime 安装按钮不可用')
      await installButton.click()
      await first.page.waitForFunction(
        () => {
          const row = Array.from(document.querySelectorAll('.component-table tbody tr')).find(
            (candidate) => candidate.textContent?.includes('Claude Code Runtime'),
          )
          return row?.textContent?.includes('已启用 · Studio 管理') ?? false
        },
        undefined,
        { timeout: 10 * 60 * 1000 },
      )
    }
    const afterInstall = await firstRow.locator('td').allTextContents()
    assertIncludes(afterInstall, '已启用 · Studio 管理', '安装完成后没有自动启用')
    assertIncludes(afterInstall, '版本 2.1.211', '安装版本没有更新')
    if ((await firstRow.getByRole('button', { name: '安装并启用', exact: true }).count()) !== 0) {
      throw new Error('已安装版本仍显示安装按钮')
    }
    for (const action of ['检查', '修复并启用']) {
      if (!(await firstRow.getByRole('button', { name: action, exact: true }).isEnabled())) {
        throw new Error(`Claude Runtime ${action}按钮不可用`)
      }
    }
    await firstRow.getByRole('button', { name: '检查', exact: true }).click()
    await first.page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll('.settings-description')).some((candidate) =>
          candidate.textContent?.includes('当前可信目录没有更新'),
        ),
      undefined,
      { timeout: 30_000 },
    )
    await first.page.screenshot({ path: screenshotPath, fullPage: true })
    await first.browser.close()

    const replacement = await connectRenderer()
    const replacementRow = await openComponents(replacement.page)
    const afterReplacement = await replacementRow.locator('td').allTextContents()
    assertIncludes(afterReplacement, '已启用 · Studio 管理', '重启后启用状态丢失')
    assertIncludes(afterReplacement, '版本 2.1.211', '替换 App 后版本信息丢失')
    if (await replacementRow.getByRole('button', { name: '卸载', exact: true }).isEnabled()) {
      throw new Error('正在使用的 Studio 版本不应允许卸载')
    }
    const saved = await replacement.page.evaluate(() => window.cclinkStudio.settings.getAll())
    if (saved.claudeRuntimeSource !== 'managed' || saved.claudeCodePath !== '') {
      throw new Error('安装后的运行时选择未持久化')
    }
    await replacement.browser.close()

    process.stdout.write(
      `${JSON.stringify(
        {
          success: true,
          firstRunOpenedComponents: !reuseUserData,
          installedVersion: '2.1.211',
          appReplacementReuse: true,
          updateCheck: 'no trusted update',
          automaticActivation: true,
          uninstallWhileSelected: 'blocked',
          screenshotPath,
        },
        null,
        2,
      )}\n`,
    )
  } finally {
    await studio.stop()
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
