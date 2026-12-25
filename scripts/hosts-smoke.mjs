// Real Electron check of the hosts hub: isolated profile/HOME and a fake `ssh` that never leaves this Mac.
//   npx electron-vite build --outDir .cache/hosts-build && DIARY_BUILD=.cache/hosts-build node scripts/hosts-smoke.mjs [screenshot-dir]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'hosts-smoke-')))
const shots = process.argv[2] ? resolve(process.argv[2]) : null
if (shots) await mkdir(shots, { recursive: true })
const banner = createServer((socket) => {
  socket.on('error', () => {})
  socket.end('SSH-2.0-smoke\r\n')
})
await new Promise((done) => banner.listen(0, '127.0.0.1', done))
const { port } = banner.address()
const log = join(root, 'ssh.log')
let session
let page
const step = (text) => console.log('ok', text)
const shot = (name) => shots && page.screenshot({ path: join(shots, name + '.png') })
const readLog = () => readFile(log, 'utf8').catch(() => '')
const until = async (check, what) => {
  for (let i = 0; i < 60; i += 1) {
    if (await check()) return
    await new Promise((done) => setTimeout(done, 150))
  }
  throw new Error('timeout: ' + what)
}

try {
  session = await makeHome(root, 'studio', { background: true })
  const project = join(session.home, '示例项目')
  const bin = join(root, 'bin')
  const sshDir = join(session.home, '.ssh')
  await Promise.all([project, bin, sshDir].map((path) => mkdir(path, { recursive: true })))
  await writeFile(
    join(bin, 'ssh'),
    `#!/bin/sh\necho "start $$ $*" >> '${log}'\necho "fake ssh $$: $*"\nwhile IFS= read -r line; do echo "input $$ $line" >> '${log}'; echo "got $line"; done\n`,
  )
  await chmod(join(bin, 'ssh'), 0o755)
  const config = join(sshDir, 'config')
  await writeFile(
    config,
    `Host *\n  ServerAliveInterval 30\n\nHost demo-web\n  HostName 127.0.0.1\n  Port ${port}\n  User deploy\n\nHost demo-nas\n  HostName 192.168.77.9\n  User admin\n`,
  )
  const digest = async () =>
    createHash('sha256')
      .update(await readFile(config))
      .digest('hex')
  const before = await digest()
  await writeFile(
    join(session.profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 2,
      browserAutomationMode: 'legacy-cdp',
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: project,
      claudeRuntimeSource: 'system',
    }),
  )
  await writeFile(
    join(session.profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {
        global: {
          version: 1,
          workspaceId: 'global',
          workspaceKey: null,
          workspacePath: null,
          ownerKey: null,
          updatedAt: Date.now(),
          sections: {
            projectStrip: {
              version: 3,
              openProjectPaths: [project],
              openRemoteWorkspaceRefs: [],
              pinnedWorkspaceKeys: [],
            },
          },
        },
      },
      localWorkspaces: {
        [project]: {
          workspaceKey: project,
          workspacePath: project,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
  page = await session.launch({
    HOME: session.home,
    CODEX_HOME: join(root, 'codex'),
    TMPDIR: root,
    PATH: bin + ':' + process.env.PATH,
  })
  await page.locator('.project-strip-list .project-strip-item.active:enabled').waitFor()
  const wizard = page.getByRole('button', { name: '关闭首次使用' })
  if (await wizard.isVisible()) await wizard.click()

  const entry = page.locator('.project-strip').getByRole('button', { name: '主机', exact: true })
  const sidebar = page.getByRole('region', { name: '主机管理' })
  const row = (name) => sidebar.locator('.hosts-row').filter({ hasText: name })
  const tabs = page.locator('.tab-bar [role="tab"]')
  const tabTexts = async () => (await tabs.allTextContents()).map((text) => text.trim())
  await entry.click()
  await sidebar.waitFor()
  await row('本机').waitFor()
  await shot('1-empty')
  step('主机入口打开工作台')

  await sidebar.getByRole('button', { name: /导入/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('demo-web').first().waitFor()
  assert.equal(await dialog.getByRole('checkbox').count(), 2)
  await shot('2-import')
  for (const box of await dialog.getByRole('checkbox').all()) await box.check()
  await dialog.locator('button.primary').click()
  await dialog.waitFor({ state: 'detached' })
  await row('demo-web').waitFor()
  await row('demo-nas').getByText('局域网').waitFor()
  assert.equal(await digest(), before)
  step('导入两台主机，跳过 Host *，原 config 未改')

  await row('demo-web').click()
  await page.locator('.hosts-pill.online').waitFor()
  await shot('3-overview')
  const overview = page.locator('.hosts-overview')
  await page
    .getByRole('button', { name: /新建 SSH 终端/ })
    .first()
    .click()
  await until(async () => (await readLog()).includes('start'), 'ssh launch')
  await page.locator('.xterm').first().waitFor()
  const webTabs = await tabTexts()
  assert.equal(webTabs.length, 2, webTabs.join('|'))
  await page.waitForTimeout(500)
  await page.locator('.xterm:visible').click()
  await page.keyboard.type('hello-one\n')
  await until(async () => (await readLog()).includes('hello-one'), 'first input')
  await row('demo-web').getByLabel('1 个活跃终端').waitFor()
  await shot('4-terminal')
  const webPid = /input (\d+) hello-one/.exec(await readLog())[1]
  step('SSH 终端启动: ' + (await readLog()).split('\n')[0])

  await row('demo-nas').click()
  await overview.waitFor()
  await page.getByText(/其他主机 1 个终端后台保活/).waitFor()
  assert.equal((await tabTexts()).length, 1, (await tabTexts()).join('|'))
  await shot('5-other-host')
  await page
    .getByRole('button', { name: /新建 SSH 终端/ })
    .first()
    .click()
  await until(async () => (await readLog()).split('start ').length === 3, 'second ssh')
  assert.match(await readLog(), /StrictHostKeyChecking=accept-new/)
  assert.equal((await tabTexts()).length, 2)
  step('切换主机后只显示该主机标签，局域网自动接受新指纹')

  await page.locator('.project-strip-list .project-strip-item').click()
  await sidebar.waitFor({ state: 'detached' })
  assert.ok(!(await tabTexts()).some((text) => /demo-/.test(text)), (await tabTexts()).join('|'))
  await shot('6-project')
  await entry.click()
  await row('demo-web').click()
  await tabs.nth(1).click()
  await page.locator('.xterm:visible').click()
  await page.waitForTimeout(500)
  await page.keyboard.type('hello-two\n')
  await until(async () => (await readLog()).includes(`input ${webPid} hello-two`), 'same process')
  await page.waitForTimeout(300)
  await shot('7-back')
  const rows = await page
    .locator('.xterm:visible .xterm-rows')
    .textContent()
    .catch(() => null)
  if (rows) assert.match(rows, /hello-one[\s\S]*hello-two/)
  step('切项目再切回，同一进程继续响应' + (rows ? '，输出保留' : ''))

  await tabs.first().click()
  await overview.waitFor()
  const ai = page.getByRole('switch', { name: '交给 AI 使用' })
  assert.equal(await ai.getAttribute('aria-checked'), 'false')
  await ai.click()
  await dialog.waitFor()
  assert.equal(await dialog.locator('ol > li').count(), 3)
  await shot('8-ai-confirm')
  await dialog.locator('button.primary').click()
  await dialog.waitFor({ state: 'detached' })
  await page.locator('.hosts-preview').waitFor()
  await page.getByRole('switch', { name: '生产主机保护' }).click()
  await page.locator('.hosts-tag.production').first().waitFor()
  await page.locator('.hosts-preview').scrollIntoViewIfNeeded()
  await shot('9-ai-on')
  step('交给 AI 需确认，生产保护可开启')

  await sidebar.getByRole('button', { name: /添加 SSH/ }).click()
  await dialog.waitFor()
  await dialog.locator('select').first().selectOption('password')
  await shot('10-add')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })

  const saved = JSON.parse(await readFile(join(session.profile, 'hosts', 'hosts.json'), 'utf8'))
  await session.close()
  page = await session.launch({
    HOME: session.home,
    CODEX_HOME: join(root, 'codex'),
    TMPDIR: root,
    PATH: bin + ':' + process.env.PATH,
  })
  const restored = page.getByRole('region', { name: '主机管理' })
  await page.locator('.project-strip-list .project-strip-item').first().waitFor()
  if (!(await restored.isVisible()))
    await page.locator('.project-strip').getByRole('button', { name: '主机', exact: true }).click()
  for (const name of ['demo-web', 'demo-nas'])
    await restored.locator('.hosts-row').filter({ hasText: name }).waitFor()
  assert.equal((saved.hosts ?? []).length, 2)
  await shot('11-restart')
  step('重启后主机保留')
} catch (error) {
  if (page && !page.isClosed()) {
    console.log((await page.locator('body').innerText()).slice(0, 2500))
    await shot('failure')
  }
  console.log(await readLog())
  throw error
} finally {
  await session?.close().catch(() => {})
  banner.close()
  await rm(root, { recursive: true, force: true })
}
console.log('hosts smoke passed')
