// ADR 0031 real acceptance: real Electron + real settings UI + real mihomo download (pinned hash)
// + a local fake subscription. Isolated profile; never touches the user's Studio data.
// If a local Clash-style proxy is listening, the subscription also contains a node that chains
// to it, so real reachability (Google) through the built-in core is checked too.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const exec = promisify(execFile)
const root = await mkdtemp(join(tmpdir(), 'studio-proxy-core-'))
const profile = join(root, 'profile')
const home = join(root, 'home')
const documents = join(root, 'documents')
const repository = resolve(import.meta.dirname, '..')
const evidence = join(repository, 'docs/testing/network-proxy')
await Promise.all([profile, home, documents, evidence].map((p) => mkdir(p, { recursive: true })))
await writeFile(
  join(profile, 'settings.json'),
  JSON.stringify({ componentSetupPageSeenVersion: 2, claudeRuntimeSource: 'system' }),
)
const launcher = join(root, 'launch.cjs')
await writeFile(
  launcher,
  `const {app}=require('electron');app.setPath('home',${JSON.stringify(home)});app.setPath('documents',${JSON.stringify(documents)});app.setAppPath(${JSON.stringify(repository)});require(${JSON.stringify(join(repository, 'out/main/index.js'))});`,
)

// Counting upstream "node": records CONNECT targets, refuses the tunnel.
const seen = []
const upstream = createServer((req, res) => {
  seen.push(`HTTP ${req.url}`)
  res.writeHead(502).end()
})
upstream.on('connect', (req, socket) => {
  socket.on('error', () => undefined)
  seen.push(`CONNECT ${req.url}`)
  socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
})
await listen(upstream)
const realPort = await firstOpenPort([7897, 7890, 7899])
const SECRET_TOKEN = 'tok-' + Math.random().toString(36).slice(2)
let subscriptionHits = 0
const subscription = createServer((req, res) => {
  subscriptionHits += 1
  const nodes = [
    `  - {name: 测试节点A, type: http, server: 127.0.0.1, port: ${upstream.address().port}}`,
    `  - {name: 测试节点B, type: http, server: 127.0.0.1, port: ${upstream.address().port}}`,
    ...(realPort
      ? [`  - {name: 本机Clash, type: http, server: 127.0.0.1, port: ${realPort}}`]
      : []),
  ]
  res.setHeader('content-type', 'text/yaml; charset=utf-8')
  res.end(`proxies:\n${nodes.join('\n')}\n`)
})
await listen(subscription)
const subscriptionUrl = `http://127.0.0.1:${subscription.address().port}/sub?token=${SECRET_TOKEN}`

let app
let page
const pass = (name) => console.log('PASS ' + name)

async function launch() {
  app = await _electron.launch({
    executablePath: electronPath,
    args: [launcher],
    cwd: repository,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      CLAUDE_CONFIG_DIR: join(root, 'claude-config'),
    },
    timeout: 30000,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  await page.waitForSelector('.main-window')
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 1000),
  )
  const firstUse = page.getByRole('button', { name: '关闭首次使用' })
  if (await firstUse.isVisible().catch(() => false)) await firstUse.click()
  if (!(await page.locator('.settings-page').count()))
    await page.getByRole('button', { name: 'Studio 设置' }).click()
  await page.locator('.settings-nav-item').filter({ hasText: '网络与代理' }).click()
  await page.getByRole('heading', { name: '网络与代理' }).waitFor()
}

const coreStatus = () => page.evaluate(() => window.cclinkStudio.settings.getProxyCoreStatus())
async function until(check, message, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(message)
}
async function corePid() {
  try {
    const { stdout } = await exec('pgrep', ['-f', join(profile, 'proxy-core')])
    return Number(stdout.trim().split('\n')[0]) || null
  } catch {
    return null
  }
}
async function testConnection() {
  await page.getByRole('button', { name: '测试连接', exact: true }).click()
  await page.getByRole('button', { name: '测试连接', exact: true }).waitFor()
  await page.getByLabel('连接测试结果').waitFor()
  return page.getByLabel('连接测试结果').innerText()
}

try {
  await launch()
  await page.getByLabel('代理模式').selectOption('core')
  assert(await page.getByRole('button', { name: '应用', exact: true }).isDisabled())
  pass('应用 is blocked until the core is installed and a subscription is saved')

  await page.getByRole('button', { name: '安装内核', exact: true }).click()
  await page.getByText('内核已安装，并通过了官方发布哈希校验。').waitFor({ timeout: 300000 })
  const binary = join(profile, 'runtime-components/proxy-core-mihomo/1.19.34/mihomo')
  assert.equal((await stat(binary)).mode & 0o777, 0o700)
  pass('真实下载并校验 mihomo 1.19.34，安装为仅当前用户可执行')

  await page.getByLabel('订阅链接').fill(subscriptionUrl)
  await page.getByRole('button', { name: '保存订阅', exact: true }).click()
  await page.getByText('已保存：127.0.0.1').waitFor()
  const settingsFile = await readFile(join(profile, 'settings.json'), 'utf8')
  assert(!settingsFile.includes(SECRET_TOKEN), 'subscription leaked into settings.json')
  pass('订阅保存到凭证文件，普通设置和界面都不出现令牌')

  await page.getByRole('button', { name: '应用', exact: true }).click()
  await page.getByText('已生效：内置内核').waitFor()
  await until(async () => (await coreStatus()).phase === 'running', 'core did not start')
  const running = await coreStatus()
  assert.equal(running.nodeCount, realPort ? 3 : 2)
  assert(subscriptionHits >= 1, 'core never fetched the subscription')
  await page.getByText(/运行中 · mihomo v?1\.19\.34/).waitFor()
  pass(`内核运行中，订阅解析出 ${running.nodeCount} 个节点`)

  const config = await readFile(join(profile, 'proxy-core/config.yaml'), 'utf8')
  assert.equal((await stat(join(profile, 'proxy-core/config.yaml'))).mode & 0o777, 0o600)
  const parsed = JSON.parse(config)
  assert.equal(parsed['bind-address'], '127.0.0.1')
  assert.equal(parsed['allow-lan'], false)
  pass('生成的配置只监听回环、不开放局域网，文件权限 0600')

  const route = await app.evaluate(async ({ session }) => ({
    env: process.env.HTTPS_PROXY,
    browser: await session.defaultSession.resolveProxy('https://www.google.com/'),
  }))
  assert.equal(route.env, `http://127.0.0.1:${running.mixedPort}`)
  assert.equal(route.browser, `PROXY 127.0.0.1:${running.mixedPort}`)
  pass('浏览器 Session 与子进程环境都指向内核端口')

  await page.getByLabel('节点').selectOption('测试节点B')
  await until(async () => (await coreStatus()).selected === '测试节点B', 'node select failed')
  seen.length = 0
  await testConnection()
  assert(
    seen.some((line) => line.startsWith('CONNECT www.google.com:443')),
    seen.join('\n'),
  )
  pass('选中“测试节点B”后，测试连接的流量经由内核到达该节点')
  await page.screenshot({ path: join(evidence, 'core-fake-node.png') })

  if (realPort) {
    await page.getByLabel('节点').selectOption('本机Clash')
    await until(async () => (await coreStatus()).selected === '本机Clash', 'select failed')
    const results = await testConnection()
    console.log(results)
    assert(results.includes('✓ Google'), results)
    pass('真实连通：Studio → 内置内核 → 本机 Clash → Google 可达')
    await page.screenshot({ path: join(evidence, 'core-real-node.png') })
  } else console.log('SKIP real reachability (no local proxy port)')

  const pid = await corePid()
  assert(pid, 'core pid not found')
  process.kill(pid, 'SIGKILL')
  await until(async () => {
    const next = await corePid()
    return next !== null && next !== pid && (await coreStatus()).phase === 'running'
  }, 'core was not restarted after a crash')
  assert.equal((await coreStatus()).restarts, 1)
  pass('内核被强制结束后自动重启，Studio 路线不变')

  await page.getByRole('button', { name: '删除', exact: true }).click()
  await page.getByText('订阅已删除，内核已停止。').waitFor()
  assert.equal(await corePid(), null)
  seen.length = 0
  const failed = await testConnection()
  assert(failed.includes('✗ Google'), failed)
  assert.equal(seen.length, 0)
  const afterStop = await app.evaluate(async ({ session }) =>
    session.defaultSession.resolveProxy('https://www.google.com/'),
  )
  assert.notEqual(afterStop, 'DIRECT')
  pass('内核停止后 Studio 走代理的请求明确失败，没有改成直连')

  await page.getByLabel('订阅链接').fill(subscriptionUrl)
  await page.getByRole('button', { name: '保存订阅', exact: true }).click()
  await until(async () => (await coreStatus()).phase === 'running', 'core did not restart')
  await app.close()
  await launch()
  await until(async () => (await coreStatus()).phase === 'running', 'core not started on boot')
  const rebooted = await app.evaluate(async ({ session }) =>
    session.defaultSession.resolveProxy('https://www.google.com/'),
  )
  assert.match(rebooted, /^PROXY 127\.0\.0\.1:\d+$/)
  pass('重启 Studio 后内核自动启动，第一次联网前路线已指向内核')
  await app.close()
  app = null
  await until(async () => (await corePid()) === null, 'core survived Studio quit', 8000)
  pass('退出 Studio 时内核进程随之结束')
  console.log(JSON.stringify({ result: 'PASS' }))
} finally {
  await app?.close().catch(() => undefined)
  const stray = await corePid()
  if (stray) process.kill(stray, 'SIGKILL')
  upstream.close()
  subscription.close()
  await rm(root, { recursive: true, force: true })
}

function listen(server) {
  return new Promise((r) => server.listen(0, '127.0.0.1', r))
}

function firstOpenPort(ports) {
  return ports.reduce(
    (previous, port) =>
      previous.then(
        (found) =>
          found ??
          new Promise((resolvePort) => {
            const socket = connect({ host: '127.0.0.1', port })
            const done = (open) => {
              socket.destroy()
              resolvePort(open ? port : null)
            }
            socket.setTimeout(400, () => done(false))
            socket.once('connect', () => done(true))
            socket.once('error', () => done(false))
          }),
      ),
    Promise.resolve(null),
  )
}
