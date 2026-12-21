// Shared helpers for real-Electron diary acceptance runs (isolated home/profile, simulated data).
import { mkdtemp, mkdir, writeFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

export const shots = resolve('docs/design/personal-diary-space-2026-11-17/acceptance')

export async function makeRoot(prefix) {
  const root = await realpath(await mkdtemp(join(homedir(), prefix)))
  console.log('Acceptance artifacts:', root)
  return root
}

export async function makeHome(
  root,
  scenario,
  {
    appHome,
    launchTimeout = 30000,
    executablePath = electronPath,
    browserAutomationMode,
    background = false,
  } = {},
) {
  const home = join(root, scenario)
  const profile = join(home, 'profile')
  await mkdir(profile, { recursive: true })
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      // Playwright Electron needs a DevTools endpoint in this disposable profile.
      browserAutomationMode,
      componentSetupPageSeenVersion: 2,
      claudeRuntimeSource: 'system',
      permissionMode: 'auto',
    }),
  )
  const launcher = join(home, 'launch.cjs')
  // Avoid routing the user's keystrokes to a disposable test window on macOS.
  const activation =
    background && process.platform === 'darwin' ? "app.setActivationPolicy('prohibited');" : ''
  await writeFile(
    launcher,
    `const {app}=require('electron'); ${activation}app.setPath('home',${JSON.stringify(appHome ?? home)});app.setPath('documents',${JSON.stringify(appHome ?? home)});app.setAppPath(${JSON.stringify(resolve('.'))});require(${JSON.stringify(resolve(process.env.DIARY_BUILD ? process.env.DIARY_BUILD + '/main/index.js' : '.cache/diary-build/main/index.js'))});`,
  )
  const session = { home, profile, app: null, page: null }
  session.launch = async (extraEnv = {}) => {
    session.app = await _electron.launch({
      executablePath,
      args: [launcher],
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '',
        ELECTRON_RENDERER_URL: '',
        CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
        CLAUDE_CONFIG_DIR: join(root, 'claude'),
        ...extraEnv,
      },
      timeout: launchTimeout,
    })
    session.page = await session.app.firstWindow()
    session.page.setDefaultTimeout(15000)
    await session.page.waitForSelector('.main-window')
    return session.page
  }
  session.close = async () => {
    if (session.app) await session.app.close()
    session.app = null
  }
  session.pickDirectory = async (path) =>
    session.app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] })
    }, path)
  session.fixedRoot = () =>
    session.page.evaluate(
      async () =>
        (await window.cclinkStudio.workspaceState.getFixedSpaces()).personal?.workspacePath ?? null,
    )
  session.fail = async (e) => {
    if (session.app) {
      const p = await session.app.firstWindow()
      console.log((await p.locator('body').innerText()).slice(0, 4000))
      await p.screenshot({ path: join(home, 'failure.png') })
      await session.close()
    }
    throw e
  }
  return session
}

export async function writeDiary(projectRoot, diaryDir, rel, body) {
  const file = join(projectRoot, diaryDir, rel)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, body)
  return file
}

// Enter locally, import, or restore. A local import can subsequently opt into sync.
export async function firstUse(s, { importFrom, url, shot } = {}) {
  const page = s.page
  const wizard = page.getByRole('dialog', { name: '设置我的空间' })
  if (!(await wizard.isVisible()))
    await page.getByRole('button', { name: '我的空间', exact: true }).first().click()
  const enter = wizard.getByRole('button', { name: '进入我的空间' })
  await enter.waitFor()
  const connect = async (panel) => {
    await panel.getByLabel('Git 项目地址').fill(url)
    await panel.getByRole('button', { name: '检查仓库' }).click()
    const confirm = panel.getByRole('button', { name: '确认连接并双向同步' })
    await confirm.waitFor()
    if (shot && !importFrom) await page.screenshot({ path: shot })
    await confirm.click()
  }
  if (importFrom) {
    await wizard.getByRole('button', { name: /导入本地日记/ }).click()
    await s.pickDirectory(importFrom)
    await wizard.getByRole('button', { name: '选择文件夹…' }).click()
    await wizard.getByLabel('导入核对').waitFor()
    if (shot) await page.screenshot({ path: shot })
    await wizard.getByRole('button', { name: /确认复制/ }).click()
  } else if (url) {
    await wizard.getByRole('button', { name: /从已有仓库恢复/ }).click()
    await connect(wizard)
  } else {
    if (shot) await page.screenshot({ path: shot })
    await enter.click()
  }
  await wizard.waitFor({ state: 'detached', timeout: 30000 })
  await page.locator('.personal-diary-home').first().waitFor()
  if (url && importFrom) {
    await page.getByRole('article', { name: '今天的日记' }).waitFor()
    await page.locator('.status-bar .diary-sync').click()
    const panel = page.locator('.ds-page')
    await panel.getByRole('button', { name: /连接已有仓库/ }).click()
    await connect(panel)
    await panel.getByRole('heading', { name: '已同步' }).waitFor()
    await page
      .locator('.workspace-sidebar-shell')
      .getByRole('button', { name: '今天', exact: true })
      .first()
      .click()
  }
  return s.fixedRoot()
}

// Real AI smoke scenarios must explicitly opt in on their isolated device.
export async function enableDailyDraft(page, workspacePath) {
  await page.evaluate(async (path) => {
    const api = window.cclinkStudio.scheduledTasks
    const list = await api.list(path)
    const { definition } = list.tasks.find((t) => t.definition.title === '每日起草')
    const result = await api.setEnabled({
      workspacePath: path,
      taskId: definition.id,
      enabled: true,
      expectedExecutionDigest: definition.executionDigest,
      expectedSource: definition.source,
    })
    if (!result.success) throw Error(result.error.message)
  }, workspacePath)
}

/** My Space's diary folder inside its fixed root. */
export const SPACE_DIARY = '个人计划'
