// Real Electron + real settings UI + real Electron sessions + a local counting proxy.
// Uses an isolated profile; never touches the user's Studio settings or system proxy.
// Optional: if a local Clash-style proxy listens on a common port, also checks real reachability.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const root = await mkdtemp(join(tmpdir(), 'studio-network-proxy-'))
const profile = join(root, 'profile')
const home = join(root, 'home')
const documents = join(root, 'documents')
const repository = resolve(import.meta.dirname, '..')
await Promise.all([profile, home, documents].map((p) => mkdir(p, { recursive: true })))
await writeFile(
  join(profile, 'settings.json'),
  JSON.stringify({
    // Playwright Electron needs a DevTools endpoint in this disposable profile.
    browserAutomationMode: 'legacy-cdp',
    componentSetupPageSeenVersion: 2,
    claudeRuntimeSource: 'system',
  }),
)
const launcher = join(root, 'launch.cjs')
await writeFile(
  launcher,
  `const {app}=require('electron');app.setPath('home',${JSON.stringify(home)});app.setPath('documents',${JSON.stringify(documents)});app.setAppPath(${JSON.stringify(repository)});require(${JSON.stringify(join(repository, 'out/main/index.js'))});`,
)

// Counting proxy: records CONNECT targets, then refuses the tunnel (no real egress needed).
const seen = []
const proxy = createServer((req, res) => {
  seen.push(`HTTP ${req.url}`)
  res.writeHead(502).end()
})
proxy.on('connect', (req, socket) => {
  seen.push(`CONNECT ${req.url}`)
  socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
})
await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
const fakeProxyUrl = `http://127.0.0.1:${proxy.address().port}`

const realProxyPort = await firstOpenPort([7897, 7890, 7899, 10809, 6152])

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
  page.setDefaultTimeout(15000)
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

const mainState = (url) =>
  app.evaluate(
    async ({ session }, url) => ({
      env: {
        HTTPS_PROXY: process.env.HTTPS_PROXY ?? null,
        NO_PROXY: process.env.NO_PROXY ?? null,
      },
      defaultSession: await session.defaultSession.resolveProxy(url),
      // A partition created after the setting was applied, like a new browser profile.
      newPartition: await (async () => {
        // A partition created after the setting changed (like a new website-account profile)
        // must pick up Studio's proxy from the session-created hook, not the OS proxy.
        const created = session.fromPartition(`persist:smoke-${Date.now()}`)
        const expected = await session.defaultSession.resolveProxy(url)
        let resolved = ''
        for (let i = 0; i < 20 && resolved !== expected; i++) {
          await new Promise((r) => setTimeout(r, 50))
          resolved = await created.resolveProxy(url)
        }
        return resolved
      })(),
      loopback: await session.defaultSession.resolveProxy('http://127.0.0.1:9/'),
    }),
    url,
  )

async function applyManual(url) {
  await page.getByLabel('代理模式').selectOption('manual')
  await page.getByLabel('代理地址').fill(url)
  await page.getByRole('button', { name: '应用', exact: true }).click()
  await page.getByText(`已生效：${url}`).waitFor()
}

try {
  // Keep screenshots disposable by default and never replace an existing evidence set.
  const evidenceRoot = process.argv[2] ? resolve(process.argv[2]) : root
  await mkdir(evidenceRoot, { recursive: true })
  const evidence = await mkdtemp(join(evidenceRoot, 'network-proxy-'))
  console.log('Proxy screenshots:', evidence)
  await launch()
  await page.getByText('已关闭：Studio 不接管网络', { exact: false }).waitFor()
  pass('default mode is 关闭 (Studio does not take over any traffic)')

  // Invalid address is blocked in the UI and in the main process.
  await page.getByLabel('代理模式').selectOption('manual')
  await page.getByLabel('代理地址').fill('https://127.0.0.1:7890')
  assert(await page.getByRole('button', { name: '应用', exact: true }).isDisabled())
  const rejected = await page.evaluate(() =>
    window.cclinkStudio.settings.set({ networkProxyMode: 'manual', networkProxyUrl: 'nope:abc' }),
  )
  assert.equal(rejected.success, false, JSON.stringify(rejected))
  pass('invalid proxy address cannot be saved (UI + main process)')

  await applyManual(fakeProxyUrl)
  const manual = await mainState('https://www.google.com/')
  assert.equal(manual.env.HTTPS_PROXY, fakeProxyUrl)
  assert(manual.env.NO_PROXY.includes('127.0.0.1'))
  assert.equal(manual.defaultSession, `PROXY ${fakeProxyUrl.replace('http://', '')}`)
  assert.equal(manual.newPartition, manual.defaultSession)
  assert.equal(manual.loopback, 'DIRECT')
  pass('manual: browser sessions (incl. new partitions) + child env use proxy, loopback direct')

  await page.getByRole('button', { name: '测试连接', exact: true }).click()
  await page.getByLabel('连接测试结果').waitFor()
  assert(
    seen.some((line) => line.startsWith('CONNECT www.google.com:443')),
    seen.join('\n'),
  )
  assert(
    seen.some((line) => line.startsWith('CONNECT api.anthropic.com:443')),
    seen.join('\n'),
  )
  pass(`测试连接 traffic really went through the configured proxy (${seen.length} requests)`)

  const curl = await app.evaluate(async () => {
    const { execFileSync } = process.mainModule.require('node:child_process')
    try {
      return execFileSync(
        'curl',
        ['-sS', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '5', 'https://example.com/'],
        {
          env: process.env,
          encoding: 'utf8',
        },
      )
    } catch (error) {
      return `error: ${String(error.stderr || error.message)}`
    }
  })
  assert(
    seen.some((line) => line.startsWith('CONNECT example.com:443')),
    `curl: ${curl}`,
  )
  pass('a child process (curl) inheriting Studio env goes through the proxy')
  await page.screenshot({ path: join(evidence, 'manual-fake-proxy.png') })

  await page.getByLabel('代理模式').selectOption('direct')
  await page.getByRole('button', { name: '应用', exact: true }).click()
  await page.getByText('已生效：全部直连，忽略系统代理').waitFor()
  const direct = await mainState('https://www.google.com/')
  assert.equal(direct.env.HTTPS_PROXY, null)
  assert.equal(direct.defaultSession, 'DIRECT')
  assert.equal(direct.newPartition, 'DIRECT')
  pass('direct: env cleared and every session resolves DIRECT')

  if (realProxyPort) {
    const realUrl = `http://127.0.0.1:${realProxyPort}`
    await page.getByRole('button', { name: '检测本机代理', exact: true }).click()
    assert.equal(await page.getByLabel('代理地址').inputValue(), realUrl)
    pass(`检测本机代理 found ${realUrl}`)
    await page.getByRole('button', { name: '应用', exact: true }).click()
    await page.getByText(`已生效：${realUrl}`).waitFor()
    await page.getByRole('button', { name: '测试连接', exact: true }).click()
    await page.getByLabel('连接测试结果').waitFor()
    const results = await page.getByLabel('连接测试结果').innerText()
    console.log(results)
    assert(results.includes('✓ Google'), results)
    pass('real local proxy: Google reachable through Studio browser network stack')
    await page.screenshot({ path: join(evidence, 'manual-real-proxy.png') })
  } else {
    console.log('SKIP real proxy reachability (no local proxy port open)')
  }

  await app.close()
  await launch()
  const expected = realProxyPort ? `http://127.0.0.1:${realProxyPort}` : null
  if (expected) {
    await page.getByText(`已生效：${expected}`).waitFor()
    const restored = await mainState('https://www.google.com/')
    assert.equal(restored.env.HTTPS_PROXY, expected)
    pass('setting persists and is applied on restart before first use')
  } else {
    await page.getByText('已生效：全部直连，忽略系统代理').waitFor()
    pass('setting persists across restart')
  }
  console.log(JSON.stringify({ result: 'PASS' }))
} finally {
  await app?.close().catch(() => undefined)
  proxy.close()
  await rm(root, { recursive: true, force: true })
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
