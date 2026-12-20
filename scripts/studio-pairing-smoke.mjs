// Run after electron-vite build. Two independent profiles and real LAN/TLS sockets.
// Replace only the native directory panel with a disposable fixture. Never print invitation data.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
const root = resolve(import.meta.dirname, '..')
const temp = await mkdtemp(join(tmpdir(), 'studio-pairing-ui-'))
const apps = []
const shared = join(temp, 'Desktop')
const button = (page, name) => page.getByRole('button', { name, exact: true })
async function launch(name) {
  const profile = join(temp, name)
  await mkdir(profile)
  const documents = join(profile, 'documents')
  await mkdir(documents)
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'unfiled',
      browserAutomationMode: 'legacy-cdp',
    }),
  )
  const entry = join(profile, 'launch.cjs')
  await writeFile(
    entry,
    `
 const {app,dialog}=require('electron')
 app.setPath('documents',${JSON.stringify(documents)})
 app.setAppPath(${JSON.stringify(root)})
 const open=dialog.showOpenDialog.bind(dialog)
 dialog.showOpenDialog=(...args)=>args.at(-1)?.buttonLabel==='选择共享目录'?Promise.resolve({canceled:false,filePaths:[${JSON.stringify(shared)}]}):open(...args)
 require(${JSON.stringify(resolve(root, process.env.CCLINK_HOST_SMOKE_OUT ?? 'out', 'main/index.js'))})
 `,
  )
  const env = { ...process.env, HOME: profile, CCLINK_STUDIO_TEST_USER_DATA_PATH: profile }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  const app = await _electron.launch({
    timeout: 30000,
    executablePath: electronPath,
    args: [entry],
    env,
    cwd: root,
  })
  apps.push(app)
  const page = await app.firstWindow()
  page.setDefaultTimeout(18000)
  await page.locator('[data-status-item="runtime-quota"]').waitFor()
  const overlay = page.locator('.fixed-space-overlay')
  if (await overlay.isVisible()) await button(overlay, '关闭首次使用').first().click()
  await button(page, 'Studio 设置').click()
  await page.locator('.settings-nav-item', { hasText: '远程设备与主机' }).click()
  await page.locator('summary', { hasText: '局域网目录共享' }).click()
  await button(page, '显示配对码').waitFor()
  return page
}
try {
  await mkdir(join(shared, 'demo-cloud'), { recursive: true })
  await writeFile(join(shared, 'demo-cloud', 'README.md'), 'Studio local pairing verified')
  const host = await launch('host')
  const peer = await launch('peer')
  console.log('PASS independent settings pages')
  await button(host, '显示配对码').click()
  const code = (await host.locator('.sp-dialog .sp-code').innerText()).replace(/\s/g, '')
  assert.ok(/^\d{6}$/u.test(code))
  await button(peer, '连接电脑').click()
  await peer.getByLabel('6 位配对码', { exact: true }).fill(code)
  await button(peer, '连接').click()
  await host.locator('.sp-match').waitFor()
  assert.ok(
    (await host.locator('.sp-match').innerText()) === (await peer.locator('.sp-match').innerText()),
  )
  assert.ok(await button(host, '允许连接').isDisabled())
  await button(host, '选择文件夹').click()
  await host.locator('.sp-dialog input[type="checkbox"]').check()
  await button(host, '允许连接').click()
  await button(host, '完成').click()
  await button(peer.locator('.sp-dialog'), '浏览项目').click()
  console.log('PASS code, verification, consent, picker handoff')
  await button(peer, '浏览目录').click()
  await button(peer, '进入 demo-cloud').click()
  await button(peer, '打开“demo-cloud”').click()
  await peer.getByRole('button', { name: /^文件/ }).first().click()
  const tree = peer.locator('.remote-file-tree')
  await tree.locator('.remote-tree-row', { hasText: 'README.md' }).click()
  await peer.getByText('Studio local pairing verified', { exact: false }).first().waitFor()
  console.log('PASS remote directory and README')
  await button(host, '撤销授权').click()
  await peer.waitForFunction(
    async () =>
      !(await window.cclinkStudio.studioPairing({ action: 'status' })).state.devices.length,
  )
  const result = await peer.evaluate(() => window.cclinkStudio.codexHostWorkspace.listMachines())
  assert.ok(result.success && result.value.length === 0)
  console.log('PASS revoked machine removed')
} finally {
  for (const app of apps.reverse()) await app.close().catch(() => app.process().kill())
  await rm(temp, { recursive: true, force: true })
}
