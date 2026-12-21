// Real Electron acceptance for adding a CodexHost machine by pasting its login link
// (docs/design/codexhost-pairing-flow-2026-12-09). Run `npx electron-vite build` first.
//
// Uses fake CodexHost servers started here on this computer's LAN address with tokens generated
// for this run only; no real CodexHost token is read or typed. Disposable Studio profile.
// Screenshots go to argv[2] (default docs/design/codexhost-pairing-flow-2026-12-09/acceptance).
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, writeFile, rm, readFile, stat } from 'node:fs/promises'
import { hostname, networkInterfaces, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const repository = resolve(import.meta.dirname, '..')
const evidence = resolve(
  process.argv[2] ?? join(repository, 'docs/design/codexhost-pairing-flow-2026-12-09/acceptance'),
)
await mkdir(evidence, { recursive: true })

const lanIp = Object.values(networkInterfaces())
  .flat()
  .find(
    (entry) =>
      entry &&
      entry.family === 'IPv4' &&
      !entry.internal &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address),
  )?.address
assert.ok(lanIp, 'this computer needs a private LAN IPv4 address for the acceptance run')

const remoteToken = randomBytes(32).toString('base64url')
const localToken = randomBytes(24).toString('base64url')
const officeToken = randomBytes(32).toString('base64url')

/** Minimal CodexHost Web: manifest + the read-only RPCs the board calls. */
function fakeCodexHost({ hostname, nodeId, token }) {
  return createServer((request, response) => {
    const auth = request.headers.authorization ?? ''
    const sent = auth.startsWith('Bearer ') ? auth.slice(7) : ''
    const remote = request.socket.remoteAddress ?? ''
    const loopback = /^(::ffff:)?127\.|^::1$/.test(remote)
    if (sent.startsWith('limit')) {
      response.writeHead(429, { 'content-type': 'text/plain' }).end('too many attempts')
      return
    }
    if (sent === localToken && !loopback) {
      response
        .writeHead(401, { 'content-type': 'text/plain' })
        .end(
          'authentication required\nA local token only works through a direct connection to the Web service on its original local port. For LAN access or an SSH forward to another port, run codexhost web pair on the host to get a remote access token.',
        )
      return
    }
    if (sent !== token) {
      response.writeHead(401, { 'content-type': 'text/plain' }).end('authentication required')
      return
    }
    if (request.method === 'GET' && request.url === '/api/peer/v1/manifest') {
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ version: '0.35.1', hostname, platform: 'darwin', nodeId }))
      return
    }
    if (request.method === 'POST' && request.url === '/api/ch/v1/rpc') {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        const { method } = JSON.parse(body)
        const results = {
          'codexhost/harness/plugins/list': {
            plugins: [{ id: 'antigravity', name: 'Antigravity CLI' }],
          },
          'codexhost/harness/inspect': { status: 'ready' },
          'codexhost/harness/accounts/list': {
            accounts: [
              {
                harnessId: 'antigravity',
                harnessName: 'Antigravity CLI',
                email: 'tester@example.com',
                credits: {
                  label: 'Gemini · 5h',
                  periodType: 'five_hour',
                  usedPercent: 14,
                },
              },
            ],
          },
          'codexhost/account/list': { phase: 'ready', accounts: [], currentAccountId: null },
          'codexhost/account/refresh': { phase: 'ready', accounts: [], currentAccountId: null },
        }
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ result: results[method] ?? {} }))
      })
      return
    }
    response.writeHead(404).end()
  })
}

async function listen(server) {
  await new Promise((done) => server.listen(0, '0.0.0.0', done))
  return server.address().port
}

const study = fakeCodexHost({
  hostname: 'Fake-Study-Mac',
  nodeId: 'fake-node-study',
  token: remoteToken,
})
const studyViaRelay = fakeCodexHost({
  hostname: 'Fake-Study-Mac',
  nodeId: 'fake-node-study',
  token: remoteToken,
})
const office = fakeCodexHost({
  hostname: 'Fake-Office-Linux',
  nodeId: 'fake-node-office',
  token: officeToken,
})
const localServer = fakeCodexHost({
  hostname: 'Fake-Local-Mac',
  nodeId: 'fake-node-local',
  token: localToken,
})
await new Promise((done) => localServer.listen(0, '127.0.0.1', done))
const localPort = localServer.address().port
const studyPort = await listen(study)
const secondPort = await listen(studyViaRelay)
const officePort = await listen(office)
const studyLink = `http://${lanIp}:${studyPort}/#token=${remoteToken}`
const secondOrigin = `http://${lanIp}:${secondPort}`
const officeOrigin = `http://${lanIp}:${officePort}`
const limitedToken = `limit${randomBytes(16).toString('hex')}`

const temporary = await mkdtemp(join(tmpdir(), 'studio-codexhost-paste-'))
const profile = join(temporary, 'profile')
await mkdir(profile)
await mkdir(join(temporary, 'documents'))
await writeFile(
  join(profile, 'settings.json'),
  JSON.stringify({
    componentSetupPageSeenVersion: 99,
    startupWorkspaceTarget: 'unfiled',
    browserAutomationMode: 'legacy-cdp',
  }),
)
await writeFile(
  join(temporary, 'launch.cjs'),
  `
const {app} = require('electron');
app.setPath('documents', ${JSON.stringify(join(temporary, 'documents'))});
app.setAppPath(${JSON.stringify(repository)});
require(${JSON.stringify(resolve(repository, process.env.CCLINK_HOST_SMOKE_OUT ?? 'out', 'main/index.js'))});
`,
)
const connectionsFile = join(profile, 'codexhost', 'connections.json')
const pass = (check) => console.log('PASS', check)
const guard = setTimeout(() => {
  console.log('TIMEOUT: acceptance exceeded 240s')
  process.exit(2)
}, 240_000)
guard.unref()

let app
try {
  app = await _electron.launch({
    timeout: 30000,
    executablePath: electronPath,
    args: [join(temporary, 'launch.cjs')],
    cwd: repository,
    env: Object.fromEntries(
      Object.entries({
        // Local discovery and CLI probes must see only this disposable profile.
        PATH: '/usr/bin:/bin',
        HOME: temporary,
        TMPDIR: temporary,
        ELECTRON_RUN_AS_NODE: '',
        ELECTRON_RENDERER_URL: '',
        CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      }).filter(([, value]) => value !== ''),
    ),
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  await page.setViewportSize?.({ width: 1440, height: 960 })
  const item = page.locator('[data-status-item="runtime-quota"]')
  await item.waitFor()
  const overlay = page.locator('.fixed-space-overlay')
  if (await overlay.isVisible()) {
    await overlay.getByRole('button', { name: '关闭首次使用' }).first().click()
    await overlay.waitFor({ state: 'hidden' })
  }
  await item.click()
  await page.locator('.rq-popover').getByRole('button', { name: '完整看板 ↗' }).click()
  await page.locator('.compute-slots h2', { hasText: '运行时额度' }).waitFor()
  assert.equal(await page.getByRole('button', { name: /添加机器|添加主机/ }).count(), 0)
  const quota = page.locator('.compute-slots')
  const assertReadOnly = async (panel) => {
    assert.equal(
      await panel
        .getByRole('button', {
          name: /接入|更新连接|管理远程|添加主机|添加远程|移除|重命名|检查连接|查看诊断/,
        })
        .count(),
      0,
    )
  }
  await assertReadOnly(quota)
  const manage = page.locator('.settings-nav').getByRole('button', { name: 'CodexHost' })
  await manage.click()
  await page.getByRole('heading', { name: 'CodexHost', exact: true }).waitFor()
  assert.equal(await page.locator('.rd-agent').count(), 0)
  await page.locator('.cs-hosts', { hasText: '还没有添加其他电脑' }).waitFor()
  assert.ok(
    await page
      .locator('.cs-hosts')
      .getByRole('button', { name: /^(检查全部连接|正在检查…)$/ })
      .isVisible(),
  )
  assert.ok(
    await page.locator('.settings-nav').getByRole('button', { name: 'CodexHost' }).isVisible(),
  )
  await page.getByRole('button', { name: '允许访问本机', exact: true }).click()
  await page.locator('.rd-local').getByText(hostname(), { exact: false }).first().waitFor()
  await page.getByRole('button', { name: '我连接的主机', exact: true }).click()
  pass('运行时额度 has no host actions; settings navigation opens CodexHost')

  const search = page.getByPlaceholder('搜索设置')
  for (const [query, section] of [
    ['远程主机', 'CodexHost'],
    ['添加电脑', 'CodexHost'],
    ['CodexHost', 'CodexHost'],
    ['添加远程主机', 'CodexHost'],
    ['远程连接', 'CodexHost'],
    ['接入', 'CodexHost'],
    ['重命名主机', 'CodexHost'],
    ['查看 IP', 'CodexHost'],
    ['检查连接', 'CodexHost'],
    ['额度', '运行时额度'],
  ]) {
    await search.fill(query)
    const first = page.locator('.settings-search-result').first()
    await first.waitFor()
    assert.match(await first.innerText(), new RegExp(section), `search “${query}”`)
  }
  await search.fill('')
  pass('settings search: 远程主机 / 添加电脑 / CodexHost lead to CodexHost, 额度 to 运行时额度')

  const dialog = page.locator('.cs-connect-dialog')
  const paste = async (value) => {
    await app.evaluate(({ clipboard }, text) => {
      clipboard.readText = () => text
    }, value)
    await dialog.getByRole('button', { name: '从剪贴板粘贴', exact: true }).click()
  }
  const domHasSecret = async () => {
    const markup = await page.locator('html').innerHTML()
    const values = await page
      .locator('input, textarea')
      .evaluateAll((fields) => fields.map((field) => field.value))
    return [remoteToken, officeToken, localToken, limitedToken].some(
      (secret) => markup.includes(secret) || values.some((value) => value.includes(secret)),
    )
  }
  const testConnection = dialog.getByRole('button', { name: '测试连接', exact: true })
  const addHost = dialog.getByRole('button', { name: '添加主机', exact: true })
  const hostName = dialog.getByPlaceholder('例如：书房 Mac')
  const assertPreview = async (source) => {
    const preview = dialog.locator('.cs-preview', { hasText: source })
    await preview.waitFor()
    assert.match(await preview.innerText(), /••••/)
    await dialog.getByText('局域网明文传输（HTTP）', { exact: true }).waitFor()
    assert.equal(await dialog.locator('textarea.cs-paste').count(), 0)
    assert.equal(await domHasSecret(), false)
  }

  await page.getByRole('button', { name: '＋ 添加主机' }).click()
  const guide = dialog.locator('.cs-pair-guide')
  await guide.getByText('其他方式获取链接').click()
  for (const label of [
    '另一台电脑 · 被控端',
    'npm i -g @codexhost/cli',
    '获取登录链接',
    'codexhost web pair --lan',
    '传到本机',
  ]) {
    await guide.getByText(label, { exact: true }).waitFor()
  }
  const route = guide.getByRole('combobox', { name: '连接方式' })
  await route.waitFor()
  assert.deepEqual(await route.locator('option').allTextContents(), [
    '同一 Wi-Fi',
    'Tailscale',
    '官方加密中转',
  ])
  await dialog.locator('.cs-pair-local').getByRole('textbox', { name: '登录链接' }).waitFor()
  assert.ok(await testConnection.isDisabled())
  await page.screenshot({ path: join(evidence, '1-empty.png') })

  await paste(JSON.stringify({ name: 'clipboard-example' }))
  const unrelated = dialog.getByRole('status').filter({ hasText: '看起来你粘的是一段普通 JSON' })
  await unrelated.getByText(/通用剪贴板可能还没同步/).waitFor()
  assert.ok(await testConnection.isDisabled())
  assert.equal(await domHasSecret(), false)
  await unrelated.getByRole('button', { name: '清空并重新粘贴' }).click()

  await paste(`http://127.0.0.1:${studyPort}/?token=${localToken}`)
  await dialog.locator('.cs-callout', { hasText: '本机登录链接' }).waitFor()
  assert.ok(await testConnection.isDisabled())
  assert.equal(await domHasSecret(), false)
  await page.screenshot({ path: join(evidence, '2-local-link.png') })
  pass('a local 127.0.0.1/?token= link is refused offline with an explanation')

  await paste(`http://${lanIp}:${studyPort}/`)
  await dialog.getByRole('button', { name: '带此地址转去手动填写' }).click()
  assert.equal(await dialog.locator('input').first().inputValue(), `http://${lanIp}:${studyPort}`)
  pass('an address without token offers the manual form prefilled with that address')
  await dialog.getByRole('button', { name: '← 回到粘贴整条链接' }).click()

  await paste(studyLink)
  await assertPreview('来自登录链接')
  await assert.rejects(stat(connectionsFile), { code: 'ENOENT' })
  await page.screenshot({ path: join(evidence, '3-ready-lan.png') })

  await testConnection.click()
  const checks = dialog.locator('.cs-preview[role="status"]')
  await checks.getByText(/✓ 网络可达/).waitFor()
  await checks.getByText('✓ 令牌有效', { exact: true }).waitFor()
  await checks
    .getByText(/✓ 版本兼容 · v0.35.1 · darwin · Fake-Study-Mac · fake-node-study/)
    .waitFor()
  assert.equal(await hostName.inputValue(), 'Fake-Study-Mac')
  assert.equal(await domHasSecret(), false)
  await assert.rejects(stat(connectionsFile), { code: 'ENOENT' })
  await addHost.click()
  await dialog.waitFor({ state: 'hidden', timeout: 30000 })
  const card = page.locator('.cs-hosts .cs-node', { hasText: 'Fake-Study-Mac' })
  await card.waitFor()
  const success = page.locator('.cs-hosts .cs-pair-success', {
    hasText: '已保存主机「Fake-Study-Mac」',
  })
  await success.waitFor()
  await success.getByRole('button', { name: '查看运行时额度 ↗' }).click()
  await page.locator('.compute-slots h2', { hasText: '运行时额度' }).waitFor()
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.cs-node')].some(
        (node) =>
          node.textContent.includes('Fake-Study-Mac') &&
          node.textContent.includes('te****er@example.com'),
      ),
    null,
    { timeout: 30000 },
  )
  const capsule = page.locator('.rq-remote-btn')
  await capsule.filter({ hasText: '14%' }).waitFor()
  assert.match(await capsule.innerText(), /1机/)
  assert.match(await capsule.getAttribute('title'), /Fake-Study-Mac.*14%/)
  await item.filter({ hasText: /订阅额度 · 未接入|未登录/ }).waitFor()
  const localStatusText = (await item.innerText()).replace(/\s+/g, ' ').trim()
  assert.doesNotMatch(localStatusText, /按量/)
  assert.ok(
    localStatusText === '订阅额度 · 未接入' || localStatusText.includes('未登录'),
    `unexpected local quota status bar text: ${localStatusText}`,
  )
  assert.match(
    await page.locator('.compute-slots .cs-node', { hasText: '本机' }).innerText(),
    /Studio 直用 · 按量，见模型用量/,
  )

  // Open from the local status bar entry → open host switcher → still open after 1.5s → pick remote.
  await item.click()
  const popover = page.locator('.rq-popover')
  await popover.waitFor()
  const localSwitcher = popover.getByRole('button', { name: '选择主机：本机' })
  await localSwitcher.waitFor()
  await assertReadOnly(popover)
  assert.equal((await localSwitcher.innerText()).replace(/\s+/g, ' ').trim(), '● 本机 ▾')
  await popover.locator('.rq-foot').waitFor()
  assert.equal(await popover.locator('[data-claude-subscription]').count(), 0)
  const boxBeforeMenu = await popover.boundingBox()
  assert.ok(boxBeforeMenu)
  await localSwitcher.click()
  const hostMenu = popover.locator('.rq-host-menu')
  await hostMenu.waitFor()
  await assertReadOnly(popover)
  const boxWithMenu = await popover.boundingBox()
  assert.ok(boxWithMenu)
  assert.ok(Math.abs(boxWithMenu.height - boxBeforeMenu.height) <= 1)
  await new Promise((done) => setTimeout(done, 1500))
  assert.equal(await hostMenu.isVisible(), true, 'host switcher menu must stay open after 1.5s')
  await hostMenu.getByRole('option', { name: /Fake-Study-Mac/ }).click()
  await hostMenu.waitFor({ state: 'hidden' })
  const remoteBlock = popover.locator('.rq-body-scroll .rq-remote-host', {
    hasText: 'te****er@example.com',
  })
  await remoteBlock.waitFor()
  assert.doesNotMatch(await remoteBlock.innerText(), /观测于|192\.168\./, 'no host header row')
  assert.ok(
    await popover.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    'the popover must not scroll sideways',
  )
  const switcherBox = await popover.locator('.rq-switcher').boundingBox()
  assert.ok(switcherBox && switcherBox.width <= 177, 'the host switcher keeps its width cap')
  const remoteSwitcher = popover.getByRole('button', { name: '选择主机：Fake-Study-Mac' })
  assert.equal((await remoteSwitcher.innerText()).replace(/\s+/g, ' ').trim(), '● Fake-Study-Mac ▾')
  const boxAfterSwitch = await popover.boundingBox()
  assert.ok(boxAfterSwitch)
  assert.ok(
    Math.abs(boxAfterSwitch.y + boxAfterSwitch.height - (boxBeforeMenu.y + boxBeforeMenu.height)) <=
      1,
    'top-* popover bottom edge must stay anchored when content height changes',
  )
  await page.keyboard.press('Escape')
  await popover.waitFor({ state: 'hidden' })
  pass('local entry → switcher menu stays open > 1.5s → selects remote without bottom-edge jump')

  await capsule.click()
  await page
    .locator('.rq-body-scroll .rq-remote-host', { hasText: 'te****er@example.com' })
    .waitFor()
  await page.screenshot({ path: join(evidence, '4a-remote-quota-popover.png') })
  await page.keyboard.press('Escape')
  // Disconnect only the disposable study server, retaining its last successful snapshot.
  await new Promise((resolve) => study.close(resolve))
  try {
    await page.getByRole('button', { name: '刷新本机与远端运行时额度', exact: true }).click()
    await capsule.filter({ hasText: '离线' }).waitFor()
    assert.doesNotMatch(await capsule.innerText(), /%/)
    await capsule.click()
    const history = page.locator('.rq-body-scroll .rq-remote-host')
    await history.waitFor()
    assert.match(await history.innerText(), /上次 \d{2}:\d{2}，已离线/)
    assert.match(await history.innerText(), /上次 14%/)
    await page.getByRole('button', { name: '选择主机：Fake-Study-Mac' }).click()
    const offlineRow = page.getByRole('option').filter({ hasText: 'Fake-Study-Mac' })
    assert.match(await offlineRow.innerText(), /离线/)
    assert.doesNotMatch(await offlineRow.innerText(), /%/)
    await page.screenshot({ path: join(evidence, '4b-host-switcher-offline.png') })
    await page.keyboard.press('Escape')
    await offlineRow.waitFor({ state: 'hidden' })
    await history.waitFor()
    await page.keyboard.press('Escape')
  } finally {
    await new Promise((resolve) => study.listen(studyPort, '0.0.0.0', resolve))
  }
  const saved = JSON.parse(await readFile(connectionsFile, 'utf8'))
  assert.equal(saved.connections[0].name, 'Fake-Study-Mac')
  assert.equal(saved.connections[0].remoteNodeId, 'fake-node-study')
  assert.equal((await stat(connectionsFile)).mode & 0o777, 0o600)
  assert.equal(await domHasSecret(), false)
  await page.screenshot({ path: join(evidence, '4-added.png'), fullPage: true })
  pass(
    'Testing then adding verifies, names the card after the host, probes it, stores 0600 with nodeId',
  )
  await assertReadOnly(quota)
  assert.ok(!(await quota.innerText()).includes(lanIp))
  await manage.click()
  await card.waitFor()
  await card.getByText('远程', { exact: true }).waitFor()
  assert.ok((await card.innerText()).includes(lanIp + ':' + studyPort))
  async function manageCard(locator) {
    const show = locator.getByRole('button', { name: '管理', exact: true })
    if (await show.isVisible()) await show.click()
  }
  await manageCard(card)
  await card.getByRole('button', { name: /^(原址重试|检查连接)$/ }).click()
  await card.getByText('在线', { exact: true }).waitFor()
  await card.getByRole('button', { name: '重命名' }).click()
  const rename = card.getByRole('textbox', { name: '主机名称' })
  await rename.fill('取消的名字')
  await rename.press('Escape')
  await rename.waitFor({ state: 'hidden' })
  assert.equal(
    JSON.parse(await readFile(connectionsFile, 'utf8')).connections[0].name,
    'Fake-Study-Mac',
  )
  await card.getByRole('button', { name: '重命名' }).click()
  await rename.fill('  书房 Air  ')
  await rename.press('Enter')
  await card.getByText('书房 Air', { exact: true }).waitFor()
  const renamed = JSON.parse(await readFile(connectionsFile, 'utf8')).connections[0]
  assert.deepEqual(renamed, { ...saved.connections[0], name: '书房 Air' })
  await page.locator('.settings-nav').getByRole('button', { name: '运行时额度' }).click()
  await quota.getByText('书房 Air', { exact: true }).waitFor()
  await assertReadOnly(quota)
  await manage.click()
  await card.waitFor()
  pass(
    'the host card owns connection checks and rename; Escape cancels, Enter saves only the name and the quota view follows',
  )

  await page.getByRole('button', { name: '＋ 添加主机' }).click()
  await paste(`URL: ${secondOrigin}\nToken: ${remoteToken}`)
  await assertPreview('来自 URL / Token 两行')
  await testConnection.click()
  await dialog.locator('.cs-compare').waitFor()
  assert.equal(await domHasSecret(), false)
  assert.equal(JSON.parse(await readFile(connectionsFile, 'utf8')).connections.length, 1)
  await page.screenshot({ path: join(evidence, '5-duplicate.png') })
  pass('the same computer under another address is recognised by device id (no second card)')
  await dialog.getByRole('button', { name: '更新为新地址与令牌' }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 30000 })
  await page.waitForFunction(
    (port) => document.querySelector('.cs-hosts')?.textContent?.includes(`:${port}`),
    secondPort,
  )
  assert.equal(await page.locator('.cs-hosts .cs-node', { hasText: 'Fake-Study-Mac' }).count(), 1)
  pass('“更新为新地址与令牌” replaces the address in place, still one card')

  await manageCard(card)
  await card.getByRole('button', { name: '更新连接' }).click()
  await dialog.waitFor()
  const beforeUpdate = await readFile(connectionsFile, 'utf8')
  await paste(JSON.stringify({ url: officeOrigin, token: officeToken }))
  await assertPreview('来自 web pair --json')
  await testConnection.click()
  const other = dialog.getByRole('alert').filter({ hasText: '这个链接属于另一台电脑' })
  await other.waitFor()
  assert.ok(await dialog.getByRole('button', { name: '验证并更新' }).isDisabled())
  assert.ok((await readFile(connectionsFile, 'utf8')) === beforeUpdate)
  assert.equal(await domHasSecret(), false)
  await page.screenshot({ path: join(evidence, '6-update-other-machine.png') })
  await other.getByRole('button', { name: '将「Fake-Office-Linux」作为新主机添加' }).click()
  assert.equal(await hostName.inputValue(), 'Fake-Office-Linux')
  assert.ok((await readFile(connectionsFile, 'utf8')) === beforeUpdate)
  await addHost.click()
  const officeCard = page.locator('.cs-hosts .cs-node', { hasText: 'Fake-Office-Linux' })
  await officeCard.waitFor()
  const paired = JSON.parse(await readFile(connectionsFile, 'utf8')).connections
  assert.equal(paired.length, 2)
  assert.ok(
    paired.some(
      (entry) => entry.remoteNodeId === 'fake-node-study' && entry.origin === secondOrigin,
    ),
  )
  assert.ok(
    paired.some(
      (entry) => entry.remoteNodeId === 'fake-node-office' && entry.origin === officeOrigin,
    ),
  )
  assert.equal(await domHasSecret(), false)
  // The same three-host view must identify the local server without a real login link.
  const localDir = join(temporary, '.codexhost')
  await mkdir(localDir, { mode: 0o700 })
  const localOrigin = 'http://127.0.0.1:' + localPort
  await writeFile(
    join(localDir, 'web-service-ready.json'),
    JSON.stringify({
      web_pid: process.pid,
      version: '0.35.1',
      address: localOrigin,
      loginUrl: localOrigin + '/?token=' + localToken,
    }),
    { mode: 0o600 },
  )
  const checkAll = page
    .locator('.cs-hosts .cs-header')
    .getByRole('button', { name: '检查全部连接', exact: true })
  await checkAll.click()
  await page.locator('.cs-hosts').getByRole('button', { name: '一键接入' }).click()
  const confirmImport = page.getByRole('dialog', { name: '接入本机 CodexHost' })
  await confirmImport.waitFor()
  assert.equal(JSON.parse(await readFile(connectionsFile, 'utf8')).connections.length, 2)
  await confirmImport.getByRole('button', { name: '确认接入' }).click()
  const here = page.locator('.cs-hosts .cs-host', { hasText: localOrigin.slice(7) })
  await here.getByText('本机', { exact: true }).waitFor()
  assert.equal(await page.locator('.cs-hosts .cs-host').count(), 3)
  await page.screenshot({ path: join(evidence, '6a-three-hosts.png') })
  await page.locator('.settings-nav').getByRole('button', { name: '运行时额度' }).click()
  await quota.getByText('书房 Air', { exact: true }).waitFor()
  await assertReadOnly(quota)
  await page.screenshot({ path: join(evidence, '6b-quota.png') })
  await manage.click()
  await manageCard(here)
  await here.getByRole('button', { name: '移除' }).click()
  await page
    .getByRole('dialog', { name: '移除 本机 CodexHost' })
    .getByRole('button', { name: '移除', exact: true })
    .click()
  await here.waitFor({ state: 'detached' })
  await page.locator('.cs-hosts').getByRole('button', { name: '一键接入' }).waitFor()
  await rm(join(localDir, 'web-service-ready.json'))
  await checkAll.click()
  await page
    .locator('.cs-hosts')
    .getByRole('button', { name: '一键接入' })
    .waitFor({ state: 'hidden' })
  pass(
    'three host cards distinguish local from remote; local import requires confirmation and returns after removal',
  )
  await manageCard(officeCard)
  await officeCard.getByRole('button', { name: '移除' }).click()
  await page
    .getByRole('dialog', { name: '移除 Fake-Office-Linux' })
    .getByRole('button', { name: '移除', exact: true })
    .click()
  await officeCard.waitFor({ state: 'detached' })

  await page.getByRole('button', { name: '＋ 添加主机' }).click()
  await paste(`http://${lanIp}:${officePort}/#token=${localToken}`)
  await assertPreview('来自登录链接')
  await testConnection.click()
  await dialog.locator('.cs-callout', { hasText: '这是本机令牌' }).waitFor()
  assert.equal(await domHasSecret(), false)
  await page.screenshot({ path: join(evidence, '7-error-local-token.png') })
  pass('a local token sent to another address reports “本机令牌，不能跨电脑” (401)')

  await dialog.getByRole('button', { name: '清除并重新粘贴' }).click()
  await paste(`http://${lanIp}:${officePort}/#token=${limitedToken}`)
  await assertPreview('来自登录链接')
  await testConnection.click()
  await dialog.locator('.cs-callout', { hasText: '限流' }).waitFor()
  const countdown = dialog.getByRole('button', { name: /^[1-9]\d* 秒后可重试$/ })
  assert.ok(await countdown.isDisabled())
  const initialSeconds = Number.parseInt(await countdown.innerText(), 10)
  await page.waitForFunction((initial) => {
    const button = document.querySelector('.cs-connect-dialog button[type="submit"]')
    const remaining = Number.parseInt(button?.textContent ?? '', 10)
    return button?.disabled && remaining > 0 && remaining < initial
  }, initialSeconds)
  assert.equal(await domHasSecret(), false)
  await page.screenshot({ path: join(evidence, '8-error-429.png') })
  pass('429 shows the rate limit and a countdown on the button')
  await dialog.getByRole('button', { name: '取消' }).click()
  assert.equal(JSON.parse(await readFile(connectionsFile, 'utf8')).connections.length, 1)
  pass('failed attempts saved nothing')

  await manageCard(card)
  await card.getByRole('button', { name: '移除' }).click()
  const remove = page.locator('.cs-dialog', { hasText: '移除不会让令牌失效' })
  await remove.waitFor()
  await page.screenshot({ path: join(evidence, '9-remove.png') })
  await remove.getByRole('button', { name: '移除', exact: true }).click()
  await card.waitFor({ state: 'detached' })
  assert.equal(JSON.parse(await readFile(connectionsFile, 'utf8')).connections.length, 0)
  pass('remove explains it does not revoke the token, then deletes the local copy')

  await page.getByRole('button', { name: '返回工作台' }).click()
  await page.getByRole('button', { name: '新建或打开项目' }).click()
  await page.locator('.wo-panel').getByRole('button', { name: '远程项目', exact: true }).click()
  await page.getByRole('button', { name: /CodexHost 远程/ }).click()
  await page.getByText('还没有添加 CodexHost 电脑').waitFor()
  await page.getByRole('button', { name: '＋ 添加电脑' }).first().click()
  await page.getByRole('heading', { name: 'CodexHost', exact: true }).waitFor()
  await page.getByRole('button', { name: '＋ 添加主机' }).waitFor()
  await page.screenshot({ path: join(evidence, '10-picker-to-hosts.png') })
  pass('with no computer, the CodexHost workspace picker’s “＋ 添加电脑” opens CodexHost')
} catch (error) {
  const page = await app?.firstWindow().catch(() => null)
  if (page) {
    await page.screenshot({ path: join(evidence, 'failure.png'), fullPage: true }).catch(() => {})
    const text = await page
      .locator('.settings-content')
      .innerText()
      .catch(() => '')
    console.log(
      '---- board at failure ----\n' +
        text.slice(text.indexOf('Fake-Study-Mac') - 20, text.indexOf('Fake-Study-Mac') + 1500),
    )
  }
  throw error
} finally {
  await app?.close().catch(() => {})
  for (const server of [study, studyViaRelay, office, localServer]) server.close()
  await rm(temporary, { recursive: true, force: true })
  console.log('cleaned', temporary)
}
