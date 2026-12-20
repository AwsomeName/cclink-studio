// Bundled only in the disposable development copy. No parent command channel.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow } from 'electron'
import { PlaywrightViewConnection } from '../src/main/playwright/playwright-view-connection'

const root = process.cwd()
const userDataPath = join(root, 'user-data')
const installedApp = join(process.resourcesPath, '../..')
const stepFixturePath = join(root, 'cube.stp')
const screenshotPath = join(root, 'managed-runtime-packaged-reuse.png')
const offline = process.env.npm_config_offline === 'true'
const phase = process.env.STUDIO_MANAGED_PHASE
assert(app.isPackaged && !process.send && (phase === 'app-a' || phase === 'app-b'))
assert.equal(process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH, userDataPath)
assert.equal(process.env.HOME, join(root, 'home'))
assert.equal(
  process.resourcesPath,
  join(root, 'Applications', installedApp.split('/').at(-1), 'Contents', 'Resources'),
)
for (const path of ['home', 'appData', 'downloads', 'desktop', 'documents', 'crashDumps'])
  app.setPath(path, process.env.HOME)
app.setAppLogsPath(process.env.HOME)
const load = createRequire(__filename)
if (offline) load('./offline.cjs')
const subject = join(process.resourcesPath, 'subject.asar')
const manifest = load(join(subject, 'package.json'))
load(join(subject, manifest.main))

const installRecordPath = join(
  userDataPath,
  'runtime-components',
  'claude-runtime',
  'darwin-arm64',
  '2.1.211',
  'install-record.json',
)
const resourceInstallRecords = {
  'OCCT Runtime': join(
    userDataPath,
    'runtime-components',
    'occt-runtime',
    '0.0.23',
    'install-record.json',
  ),
  'Android scrcpy server': join(
    userDataPath,
    'runtime-components',
    'scrcpy-server',
    '2.3.1',
    'install-record.json',
  ),
  'agent-device Android Helper': join(
    userDataPath,
    'runtime-components',
    'agent-device-android-helpers',
    '0.17.2',
    'install-record.json',
  ),
}
async function openClaudeRow(page) {
  if ((await page.locator('.settings-page').count()) === 0) {
    await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
    await page.waitForSelector('.settings-page', { timeout: 10_000 })
  }
  await page.locator('.settings-nav-item', { hasText: '组件管理' }).click()
  await page.waitForSelector('.component-table', { timeout: 10_000 })
  const row = page.locator('.component-table tbody tr', { hasText: 'Claude Code Runtime' })
  assert((await row.count()) === 1, 'Claude Runtime 清单行不唯一')
  return row
}

async function componentRow(page, name) {
  const row = page.locator('.component-table tbody tr', { hasText: name })
  assert((await row.count()) === 1, `${name} 清单行不唯一`)
  return row
}

async function installRuntimeResource(page, name, expectedState) {
  const row = await componentRow(page, name)
  const button = row.getByRole('button', { name: '安装' })
  assert(await button.isEnabled(), `${name} 安装按钮不可用`)
  await button.click()
  await page.waitForFunction(
    ({ rowName, state }) => {
      const target = Array.from(document.querySelectorAll('.component-table tbody tr')).find(
        (candidate) => candidate.textContent?.includes(rowName),
      )
      return target?.textContent?.includes(state) ?? false
    },
    { rowName: name, state: expectedState },
    { timeout: 10 * 60 * 1000 },
  )
  assert(
    (await row.getByRole('button', { name: '安装' }).count()) === 0,
    `${name} 安装后仍允许重复安装`,
  )
}

async function verifyRuntimeResource(page, name, expectedState, version) {
  await page.waitForFunction(
    ({ rowName, state }) => {
      const target = Array.from(document.querySelectorAll('.component-table tbody tr')).find(
        (candidate) => candidate.textContent?.includes(rowName),
      )
      return target?.textContent?.includes(state) ?? false
    },
    { rowName: name, state: expectedState },
    { timeout: 60_000 },
  )
  const row = await componentRow(page, name)
  const cells = await row.locator('td').allTextContents()
  assert(
    cells.some((value) => value.includes(`版本 ${version}`)),
    `${name} 版本丢失`,
  )
  assert((await row.getByRole('button', { name: '安装' }).count()) === 0, `${name} 错误要求重装`)
}

async function acceptNextDialog(page) {
  page.once('dialog', async (dialog) => {
    await dialog.accept()
  })
}

async function waitForManagedRuntimeActive(page, timeoutMs = 60_000) {
  const startedAt = Date.now()
  let lastStatus = null
  while (Date.now() - startedAt < timeoutMs) {
    lastStatus = await page.evaluate(() => window.cclinkStudio.settings.getClaudeRuntimeStatus())
    if (lastStatus.success && lastStatus.status?.active?.source === 'managed') return lastStatus
    await new Promise((resolveWait) => setTimeout(resolveWait, 500))
  }
  throw new Error(`等待 managed Runtime 激活超时：${JSON.stringify(lastStatus)}`)
}

async function install(page) {
  const firstRow = await openClaudeRow(page)
  const firstCells = await firstRow.locator('td').allTextContents()
  assert(
    firstCells.some((value) => value.includes('仅 2.1.211')),
    'App A 未显示限定版本',
  )
  const installButton = firstRow.getByRole('button', { name: /^(安装|安装并启用)$/ })
  assert(await installButton.isEnabled(), 'App A 安装按钮不可用')
  await installButton.click()
  await page.waitForFunction(
    () => {
      const row = Array.from(document.querySelectorAll('.component-table tbody tr')).find(
        (candidate) => candidate.textContent?.includes('Claude Code Runtime'),
      )
      const failed = Array.from(document.querySelectorAll('.settings-description')).some(
        (candidate) => candidate.textContent?.includes('DOWNLOAD_FAILED'),
      )
      return /已(?:安装|启用) · Studio 管理/.test(row?.textContent ?? '') || failed
    },
    undefined,
    { timeout: 10 * 60 * 1000 },
  )
  const installStatus = await page.evaluate(() =>
    window.cclinkStudio.runtimeComponents.getManagedClaudeStatus(),
  )
  assert(
    installStatus.phase === 'installed',
    `App A managed Runtime 安装失败：${JSON.stringify(installStatus.failure)}`,
  )
  await installRuntimeResource(page, 'OCCT Runtime', '已安装 · Studio 管理')
  await installRuntimeResource(page, 'Android scrcpy server', '已安装 · Studio 管理')
  await installRuntimeResource(page, 'agent-device Android Helper', '已下载 · 待宿主支持')
  const managedCad = await page.evaluate(async (inputPath) => {
    await window.cclinkStudio.settings.set({ cadBackend: 'occt-experimental' })
    return {
      status: await window.cclinkStudio.cad.getBackendStatus(),
      conversion: await window.cclinkStudio.cad.convertModel({
        inputPath,
        targetFormat: 'stl',
        force: true,
      }),
    }
  }, stepFixturePath)
  assert(
    managedCad.status.available && managedCad.status.source === 'managed',
    `packaged App 未使用受管 OCCT：${JSON.stringify(managedCad.status)}`,
  )
  assert(
    managedCad.conversion.success && managedCad.conversion.metadata?.generator.includes('managed'),
    `packaged App 受管 OCCT 转换失败：${JSON.stringify(managedCad.conversion)}`,
  )
  const persistedConfig = await page.evaluate(async () => {
    const secretResult = await window.cclinkStudio.settings.setSecret(
      'apiKey',
      'packaged-smoke-placeholder-not-a-real-key',
    )
    const settingsResult = await window.cclinkStudio.settings.set({
      modelName: 'claude-sonnet-4-6',
      permissionMode: 'strict',
      claudeRuntimeSource: 'managed',
      claudeManagedVersion: '2.1.211',
    })
    const connectionResult = await window.cclinkStudio.settings.testClaudeModelConnection({
      source: 'managed',
      version: '2.1.211',
    })
    const serviceAddressResult = await window.cclinkStudio.settings.set({
      apiBaseUrl: 'https://runtime-smoke.invalid/anthropic',
    })
    return { settingsResult, secretResult, connectionResult, serviceAddressResult }
  })
  assert(persistedConfig.settingsResult.success, 'App A 测试配置写入失败')
  assert(persistedConfig.secretResult.success, 'App A 测试凭证写入失败')
  assert(persistedConfig.serviceAddressResult.success, 'App A 自定义服务地址写入失败')
  assert(
    persistedConfig.connectionResult.success &&
      !persistedConfig.connectionResult.result?.success &&
      persistedConfig.connectionResult.result?.code === 'AUTHENTICATION_FAILED',
    `managed SDK 协议链路没有返回预期认证失败：${JSON.stringify(persistedConfig.connectionResult)}`,
  )
  const originalRecord = await readFile(installRecordPath, 'utf8')
  const originalResourceRecords = Object.fromEntries(
    await Promise.all(
      Object.entries(resourceInstallRecords).map(async ([name, path]) => [
        name,
        await readFile(path, 'utf8'),
      ]),
    ),
  )
  await writeFile(
    join(root, 'records.json'),
    JSON.stringify({ originalRecord, originalResourceRecords }),
    { flag: 'wx' },
  )
}
async function verifyReuse(page) {
  const { originalRecord, originalResourceRecords } = JSON.parse(
    await readFile(join(root, 'records.json'), 'utf8'),
  )
  const secondRow = await openClaudeRow(page)
  await page.waitForFunction(
    () => {
      const row = Array.from(document.querySelectorAll('.component-table tbody tr')).find(
        (candidate) => candidate.textContent?.includes('Claude Code Runtime'),
      )
      return /已(?:安装|启用) · Studio 管理/.test(row?.textContent ?? '')
    },
    undefined,
    { timeout: 60_000 },
  )
  const secondCells = await secondRow.locator('td').allTextContents()
  assert(
    secondCells.some((value) => /已(?:安装|启用) · Studio 管理/.test(value)),
    '替换 .app 后 managed Runtime 安装状态丢失',
  )
  assert(
    secondCells.some((value) => value.includes('版本 2.1.211')),
    '替换 .app 后 managed Runtime 版本丢失',
  )
  assert(
    (await secondRow.getByRole('button', { name: /^(安装|安装并启用)$/ }).count()) === 0,
    '替换后错误地要求重装',
  )
  assert((await readFile(installRecordPath, 'utf8')) === originalRecord, '替换后安装记录被改写')
  await verifyRuntimeResource(page, 'OCCT Runtime', '已安装 · Studio 管理', '0.0.23')
  await verifyRuntimeResource(page, 'Android scrcpy server', '已安装 · Studio 管理', '2.3.1')
  await verifyRuntimeResource(page, 'agent-device Android Helper', '已下载 · 待宿主支持', '0.17.2')
  for (const [name, path] of Object.entries(resourceInstallRecords)) {
    assert(
      (await readFile(path, 'utf8')) === originalResourceRecords[name],
      `替换后 ${name} 安装记录被改写`,
    )
  }
  const replacementState = await page.evaluate(async () => ({
    settings: await window.cclinkStudio.settings.getAll(),
    secretStatus: await window.cclinkStudio.settings.getSecretStatus(),
  }))
  assert(
    replacementState.settings.modelName === 'claude-sonnet-4-6' &&
      replacementState.settings.apiBaseUrl === 'https://runtime-smoke.invalid/anthropic' &&
      replacementState.settings.permissionMode === 'strict' &&
      replacementState.settings.claudeRuntimeSource === 'managed' &&
      replacementState.settings.claudeManagedVersion === '2.1.211',
    '替换 .app 后用户配置丢失',
  )
  assert(replacementState.secretStatus.apiKeyConfigured, '替换 .app 后本地凭证丢失')
  const replacementRuntime = await waitForManagedRuntimeActive(page)
  assert(
    replacementRuntime.success && replacementRuntime.status?.active?.source === 'managed',
    `替换 .app 后 managed Runtime 未恢复为 active：${JSON.stringify(replacementRuntime)}`,
  )
  await page.screenshot({ path: screenshotPath, fullPage: true })

  await secondRow.getByRole('button', { name: '检查', exact: true }).click()
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.settings-description')).some((candidate) =>
        candidate.textContent?.includes('当前可信目录没有更新'),
      ),
    undefined,
    { timeout: 30_000 },
  )

  const switchedToSystem = await page.evaluate(() =>
    window.cclinkStudio.settings.set({ claudeRuntimeSource: 'system' }),
  )
  assert(switchedToSystem.success, `切换系统 Runtime 失败：${JSON.stringify(switchedToSystem)}`)
  const switchedStatus = await page.evaluate(() =>
    window.cclinkStudio.settings.getClaudeRuntimeStatus(),
  )
  assert(
    switchedStatus.success && switchedStatus.status?.active?.source === 'system',
    `系统 Runtime 未启用：${JSON.stringify(switchedStatus)}`,
  )
  await page.waitForFunction(
    () => {
      const row = Array.from(document.querySelectorAll('.component-table tbody tr')).find(
        (candidate) => candidate.textContent?.includes('Claude Code Runtime'),
      )
      const button = Array.from(row?.querySelectorAll('button') ?? []).find(
        (candidate) => candidate.textContent?.trim() === '卸载',
      )
      return Boolean(button && !(button instanceof HTMLButtonElement && button.disabled))
    },
    undefined,
    { timeout: 30_000 },
  )
  await acceptNextDialog(page)
  await secondRow.getByRole('button', { name: '卸载', exact: true }).click()
  await page.waitForFunction(
    () => {
      const row = Array.from(document.querySelectorAll('.component-table tbody tr')).find(
        (candidate) => candidate.textContent?.includes('Claude Code Runtime'),
      )
      return Boolean(row?.textContent?.includes('安装') && !row.textContent.includes('Studio 管理'))
    },
    undefined,
    { timeout: 30_000 },
  )
  const uninstalledClaude = await page.evaluate(() =>
    window.cclinkStudio.runtimeComponents.getManagedClaudeStatus(),
  )
  assert(
    uninstalledClaude.health === 'not-installed' &&
      uninstalledClaude.installedVersions.length === 0,
    `Claude Runtime 卸载状态错误：${JSON.stringify(uninstalledClaude)}`,
  )
  const secretAfterUninstall = await page.evaluate(() =>
    window.cclinkStudio.settings.getSecretStatus(),
  )
  assert(secretAfterUninstall.apiKeyConfigured, '卸载 Claude Runtime 错误删除了 API Key')

  const occtRow = await componentRow(page, 'OCCT Runtime')
  await acceptNextDialog(page)
  await occtRow.getByRole('button', { name: '卸载', exact: true }).click()
  await page.waitForFunction(
    () => {
      const row = Array.from(document.querySelectorAll('.component-table tbody tr')).find(
        (candidate) => candidate.textContent?.includes('OCCT Runtime'),
      )
      return Boolean(row?.textContent?.includes('已安装 · 随应用'))
    },
    undefined,
    { timeout: 30_000 },
  )
  const occtAfterUninstall = await page.evaluate(
    async (inputPath) => ({
      resources: await window.cclinkStudio.runtimeComponents.listRuntimeResources(),
      cad: await window.cclinkStudio.cad.getBackendStatus(),
      conversion: await window.cclinkStudio.cad.convertModel({
        inputPath,
        targetFormat: 'stl',
        force: true,
      }),
    }),
    stepFixturePath,
  )
  assert(
    occtAfterUninstall.resources.find((item) => item.componentId === 'occt-runtime')
      ?.installedVersion === null,
    'OCCT 管理版本卸载状态错误',
  )
  assert(
    occtAfterUninstall.cad.available && occtAfterUninstall.cad.source !== 'managed',
    `OCCT 卸载后没有回退随 App 资源：${JSON.stringify(occtAfterUninstall.cad)}`,
  )
  assert(
    occtAfterUninstall.conversion.success &&
      occtAfterUninstall.conversion.metadata?.generator.includes('bundled'),
    `OCCT 卸载后内置 Runtime 转换失败：${JSON.stringify(occtAfterUninstall.conversion)}`,
  )

  const scrcpyRow = await componentRow(page, 'Android scrcpy server')
  await acceptNextDialog(page)
  await scrcpyRow.getByRole('button', { name: '卸载', exact: true }).click()
  await page.waitForFunction(
    () => {
      const row = Array.from(document.querySelectorAll('.component-table tbody tr')).find(
        (candidate) => candidate.textContent?.includes('Android scrcpy server'),
      )
      return Boolean(row?.textContent?.includes('已安装 · 随应用'))
    },
    undefined,
    { timeout: 30_000 },
  )
  const scrcpyResources = await page.evaluate(() =>
    window.cclinkStudio.runtimeComponents.listRuntimeResources(),
  )
  assert(
    scrcpyResources.find((item) => item.componentId === 'scrcpy-server')?.installedVersion === null,
    'scrcpy 管理版本卸载状态错误',
  )
  await stat(join(installedApp, 'Contents', 'Resources', 'scrcpy-server.jar'))
  await page.evaluate(() => window.cclinkStudio.settings.clearSecret('apiKey'))
}
async function checkOffline(page) {
  const row = await openClaudeRow(page)
  assert.match(await row.innerText(), /2\.1\.211/)
  if (phase === 'app-a') {
    const saved = await page.evaluate(() =>
      window.cclinkStudio.settings.set({ apiBaseUrl: 'https://runtime-smoke.invalid/anthropic' }),
    )
    assert(saved.success)
  } else {
    const settings = await page.evaluate(() => window.cclinkStudio.settings.getAll())
    assert.equal(settings.apiBaseUrl, 'https://runtime-smoke.invalid/anthropic')
    await page.screenshot({ path: screenshotPath })
  }
}

async function run() {
  await app.whenReady()
  assert.equal(app.getPath('userData'), userDataPath)
  const url = pathToFileURL(join(subject, 'out/renderer/index.html')).href
  const deadline = Date.now() + 60000
  let wc
  while (Date.now() < deadline) {
    wc = BrowserWindow.getAllWindows()
      .map((w) => w.webContents)
      .find((c) => c.getURL() === url && !c.isLoadingMainFrame())
    if (wc) break
    await delay(100)
  }
  assert(wc, 'Missing packaged renderer')
  const connection = new PlaywrightViewConnection({
    contents: wc,
    signal: AbortSignal.timeout(3600000),
    isCurrent: () => !wc.isDestroyed() && wc.getURL() === url,
    isBackgroundTask: () => true,
  })
  try {
    const page = await connection.acquire()
    await page.locator('.main-window').waitFor()
    await page.locator('.status-bar').waitFor()
    const dismiss = page.getByRole('button', { name: '关闭首次使用', exact: true })
    if (await dismiss.isVisible()) await dismiss.click()
    if (offline) await checkOffline(page)
    else if (phase === 'app-a') await install(page)
    else await verifyReuse(page)
    await writeFile(
      join(root, phase + '.json'),
      JSON.stringify({ phase, offline, renderer: page.url() }),
      { flag: 'wx' },
    )
  } finally {
    await connection.release()
  }
}
run().then(
  () => app.quit(),
  (error) => {
    console.error(error)
    app.exit(1)
  },
)
