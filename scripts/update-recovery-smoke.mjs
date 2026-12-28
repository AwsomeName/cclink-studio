#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createViewSmokeRuntime } from './smoke-view-driver.mjs'

process.env.CCLINK_STUDIO_UPDATE_CURRENT_VERSION = '1.0.0'

const { runDir, launch, stop } = createViewSmokeRuntime(import.meta.url)
const userDataPath = join(runDir, 'user-data')
const cacheRoot = join(userDataPath, 'updates')
const assetName = 'cclink-studio-1.2.3-arm64.dmg'
const assetContent = Buffer.from('CCLink Studio verified update recovery smoke')
const assetSha256 = createHash('sha256').update(assetContent).digest('hex')
const manifest = {
  schemaVersion: 3,
  channel: 'stable',
  tag: 'v1.2.3',
  version: '1.2.3',
  sourceSha: 'a'.repeat(40),
  minimumSystemVersion: '13.0',
  assets: {
    arm64: {
      dmg: { name: assetName, size: assetContent.length, sha256: assetSha256 },
    },
  },
}

const releaseDirectory = join(cacheRoot, `1.2.3-arm64-${digestManifest(manifest).slice(0, 12)}`)

async function main() {
  await rm(userDataPath, { recursive: true, force: true })
  await mkdir(releaseDirectory, { recursive: true })
  await writeFile(join(releaseDirectory, assetName), assetContent, { mode: 0o600 })
  await writeFile(
    join(releaseDirectory, 'verified.json'),
    `${JSON.stringify(
      {
        schemaVersion: 3,
        manifest,
        manifestDigest: digestManifest(manifest),
        architecture: 'arm64',
        publishedAt: '2026-07-29T00:00:00.000Z',
        releaseNotes: 'Update recovery smoke fixture',
        prerelease: false,
        asset: { name: assetName, size: assetContent.length, sha256: assetSha256 },
        verifiedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  )

  const browser = await launch()
  try {
    const page = browser.page
    await page.waitForSelector('.main-window', { timeout: 30_000 })
    const updateButton = page.locator('[title="检查和下载 CCLink Studio 更新"]')
    await updateButton.waitFor({ state: 'visible', timeout: 10_000 })
    const label = await updateButton.innerText()
    assert(label.includes('更新已下载'), `expected restored update status, received: ${label}`)
    await page.addLocatorHandler(page.getByRole('dialog', { name: '设置我的空间' }), async () => {
      await page.getByRole('button', { name: '关闭首次使用' }).click()
    })
    await updateButton.click()
    await page
      .getByText('更新已下载，请打开安装包手工替换', { exact: true })
      .waitFor({ state: 'visible', timeout: 10_000 })
    await page
      .getByRole('button', { name: '打开安装包', exact: true })
      .waitFor({ state: 'visible', timeout: 10_000 })
    await page.getByRole('button', { name: '检查更新', exact: true }).waitFor({ state: 'visible' })
    await checkManualGuide(page)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.main-window', { timeout: 30_000 })
    const restoredAfterReload = await page
      .locator('[title="检查和下载 CCLink Studio 更新"]')
      .innerText()
    assert(
      restoredAfterReload.includes('更新已下载'),
      `renderer reload lost update state: ${restoredAfterReload}`,
    )
    console.log('PASS update cache restores into the real Studio UI - readyToInstall')

    // Exercise the signed-build shortcut in the renderer. The development main process
    // has no installer, so its real readiness check must stop the request.
    await page.evaluate(async () => {
      const { useUpdateStore } = await import('/src/stores/update-store.ts')
      const { snapshot, setSnapshot } = useUpdateStore.getState()
      if (snapshot.canInstallAutomatically) throw new Error('Expected a manual-only test build')
      setSnapshot({ ...snapshot, canInstallAutomatically: true })
    })
    await page.getByRole('button', { name: '查看更新详情', exact: true }).click()
    const panel = page.getByRole('dialog', { name: 'CCLink Studio 更新' })
    await panel.getByRole('button', { name: '稍后安装', exact: true }).click()
    await page
      .locator('.status-bar')
      .getByRole('button', { name: '安装并重启', exact: true })
      .click()
    await panel.getByText('自动安装不可用', { exact: false }).waitFor({ state: 'visible' })
    console.log('PASS one status-bar click runs the main-process installation check')
    await panel.getByRole('button', { name: '稍后安装', exact: true }).click()
    await checkBackgroundInstallation(page, panel)
  } finally {
    await browser.close()
    await stop()
    await rm(userDataPath, { recursive: true, force: true })
  }
}

// Exercise the rendered states without opening Finder or requesting a real quit.
async function checkManualGuide(page) {
  const panel = page.getByRole('dialog', { name: 'CCLink Studio 更新' })
  for (const [step, primary] of [
    ['work', '重新检查'],
    ['guide', '退出 Studio'],
    ['confirm', '退出并去替换'],
  ]) {
    await page.evaluate(async (step) => {
      const { useUpdateStore } = await import('/src/stores/update-store.ts')
      const { snapshot, setSnapshot } = useUpdateStore.getState()
      const impacts =
        step === 'work'
          ? [
              {
                kind: 'editor',
                severity: 'blocked',
                editorTabId: 'doc',
                label: 'a.md',
                detail: '未保存',
              },
              {
                kind: 'terminal',
                severity: 'blocked',
                terminal: { sessionId: 't1', canEnd: false },
                label: '终端',
                detail: '正在运行',
              },
            ]
          : []
      setSnapshot({
        ...snapshot,
        installationTrust: 'unofficial',
        installedInApplications: false,
        currentAppFolderLabel: '下载',
        manualGuide: { step, id: 'guide', impacts },
      })
    }, step)
    await panel.locator('button.primary').filter({ hasText: primary }).waitFor({ state: 'visible' })
    assert((await panel.locator('button.primary').count()) === 1, 'multiple primary actions')
    const body = panel.locator('.update-panel-body')
    const dimensions = await body.evaluate((el) => [el.scrollHeight, el.clientHeight])
    assert(dimensions[0] <= dimensions[1] + 1, step + ' requires scrolling ' + dimensions.join('/'))
    if (step === 'work') {
      assert(
        (await panel.getByRole('button', { name: '查看', exact: true }).count()) === 2,
        'missing work links',
      )
      assert(!(await panel.locator('.update-guide-group').count()), 'guide obscures pending work')
    } else assert((await body.innerText()).includes('「下载」'), 'missing location guidance')
  }
  console.log('PASS simulated manual update guide: work, location, confirmation and layout')
}

// A dev build has no signed Helper. Replay only the service events and exercise the real UI.
async function checkBackgroundInstallation(page, panel) {
  const badge = page.locator('.status-bar .update-badge')
  const guard = page.locator('.update-input-guard')
  const setPhase = (phase) =>
    page.evaluate(async (phase) => {
      const { useUpdateStore } = await import('/src/stores/update-store.ts')
      const { snapshot, setSnapshot } = useUpdateStore.getState()
      setSnapshot({
        ...snapshot,
        phase,
        canInstallAutomatically: true,
        error:
          phase === 'readyToInstall'
            ? { code: 'install_failed', userMessage: '安装进程已停止', retryable: true }
            : null,
      })
    }, phase)
  await page.evaluate(() => {
    const input = document.createElement('textarea')
    input.id = 'update-smoke-editor'
    input.style.cssText = 'position:fixed;top:80px;left:80px;z-index:1000'
    document.body.append(input)
  })
  const editor = page.locator('#update-smoke-editor')
  for (const [phase, label] of [
    ['checkingInstaller', '1/3 校验安装包'],
    ['copyingUpdate', '2/3 复制新版'],
    ['verifyingUpdate', '3/3 验证新版'],
    ['savingWorkspace', '保存工作台'],
    ['installing', '正在重启'],
  ]) {
    await setPhase(phase)
    await badge.filter({ hasText: label }).waitFor({ state: 'visible' })
    assert(
      !(await panel.isVisible()) && (await badge.isDisabled()),
      'unexpected update modal or repeat action',
    )
    if (phase === 'savingWorkspace' || phase === 'installing') {
      await guard.waitFor({ state: 'visible' })
      await page.keyboard.press('x')
      assert((await editor.inputValue()) === 'aaa', 'input leaked during final handoff')
    } else {
      assert(!(await guard.isVisible()), 'workbench frozen during preparation')
      await editor.click()
      await page.keyboard.press('a')
    }
  }
  await setPhase('readyToInstall')
  await panel.getByText('安装进程已停止').waitFor({ state: 'visible' })
  assert(!(await guard.isVisible()), 'input guard survived failure')
  await panel.getByRole('button', { name: '稍后安装', exact: true }).click()
  await editor.click()
  await page.keyboard.press('b')
  assert((await editor.inputValue()) === 'aaab', 'input did not recover')
  console.log(
    'PASS simulated installation events in Studio: progress, typing, final guard and error recovery',
  )
}

function digestManifest(value) {
  return createHash('sha256').update(stableStringify(value)).digest('hex')
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

main().catch(async (error) => {
  try {
    await stop()
  } catch {
    // Best effort process cleanup.
  }
  await rm(userDataPath, { recursive: true, force: true }).catch(() => undefined)
  console.error(`FAIL update cache recovery smoke - ${error.message || String(error)}`)
  process.exit(1)
})
