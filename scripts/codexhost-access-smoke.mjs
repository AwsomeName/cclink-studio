// Two real Studio profiles. Only the CodexHost Web service and the clipboard are fixtures.
// Set CCLINK_PAIR_MODULE to a local CodexHost web-server.mjs to run its --pair implementation
// against the loopback fixture. No user's Host, login links, home or settings are used.
import { composerValue } from './lib/agent-composer.mjs'
import { _electron } from 'playwright-core'
import electron from 'electron'
import assert from 'node:assert/strict'
import { watchPromptSuggestion } from './watch-prompt-suggestion.mjs'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { closeFirstUseDialog } from './first-use-dialog.mjs'

const repo = resolve(import.meta.dirname, '..')
const entry = resolve(repo, process.env.CCLINK_HOST_SMOKE_OUT ?? 'out', 'main/index.js')
const ip = Object.values(networkInterfaces())
  .flat()
  .find(
    (a) =>
      a?.family === 'IPv4' &&
      !a.internal &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address),
  )?.address
assert.ok(ip, 'A private IPv4 interface is required')
const secret = randomBytes(32).toString('base64url')
const local = randomBytes(24).toString('base64url')
const project = '/demo/access-fixture'
let marker = 'remote-workspace-verified'
let epoch = 'first'
let restarting = false
let rejectedWhileStarting = 0
let events
let treeReads = 0
const turns = []
const thread = { id: 'smoke-thread', cwd: project }
let compactPreflights = 0
let failReadback = false
let rejectSnapshot = false
let loseReceipt = false
let showReceipt = false

const json = (res, value) =>
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value))
let readmeReads = 0
const peer = createServer(async (req, res) => {
  if (req.headers.authorization !== 'Bearer ' + secret) return res.writeHead(401).end()
  if (restarting) {
    rejectedWhileStarting++
    return res.writeHead(503).end()
  }
  if (req.url.startsWith('/api/ch/v1/events')) {
    events = res
    res.writeHead(200, { 'content-type': 'application/x-ndjson' })
    res.write(
      JSON.stringify({ type: 'hello', reset: epoch !== 'first', cursor: { epoch, sequence: 1 } }) +
        '\n',
    )
    return
  }
  if (req.url === '/api/peer/v1/manifest')
    return json(res, {
      version: '0.55.0',
      hostname: 'Demo-Air',
      platform: 'darwin',
      nodeId: 'test-machine-air',
      epoch,
      capabilities: { workspaceFiles: 1 },
      projects: [{ id: 'project1', path: project, name: 'access-fixture', threadIds: [] }],
    })
  let body = ''
  for await (const part of req) body += part
  const { method, payload, params, knownTurns } = JSON.parse(body || '{}')
  if (req.url === '/api/ch/v1/snapshot') {
    if (failReadback) return res.writeHead(500).end()
    if (rejectSnapshot) return res.writeHead(503).end()
    return json(res, {
      result: {
        thread,
        cursor: { epoch, sequence: 1 },
        turnsPage: {
          data: turns.map((turn) => {
            const fingerprint = epoch + '-' + turn.id + '-' + showReceipt
            if (knownTurns?.some((row) => row.id === turn.id && row.fingerprint === fingerprint)) {
              compactPreflights++
              return { id: turn.id, status: turn.status, items: [], unchanged: true, fingerprint }
            }
            return {
              ...turn,
              ...(knownTurns ? { fingerprint } : {}),
              items: turn.items.map((item) =>
                showReceipt ? item : { ...item, clientId: undefined },
              ),
            }
          }),
        },
        interactions: [],
      },
    })
  }
  if (req.url === '/api/ch/v1/rpc') {
    if (method === 'turn/start') {
      assert.equal(params.threadId, thread.id)
      const n = turns.length + 1
      const turn = {
        id: 'turn-' + n,
        status: 'completed',
        startedAt: n,
        items: [
          {
            id: 'user-' + n,
            type: 'userMessage',
            content: params.input,
            clientId: params.clientUserMessageId,
          },
          {
            id: 'answer-' + n,
            type: 'agentMessage',
            text:
              'fixture-answer-' +
              n +
              (n === 1 && params.input[0].text.includes('[[CCLINK_NEXT:')
                ? '\n[[CCLINK_NEXT:检查窄屏布局]]'
                : ''),
          },
        ],
      }
      turns.unshift(turn)
      if (loseReceipt) return res.destroy()
      if (n === 3) failReadback = true
      return json(res, { result: { turn: { id: turn.id } } })
    }
    const results = {
      'thread/list': { data: [], nextCursor: null },
      'thread/start': { thread },
      'thread/read': { thread },
      'codexhost/harness/plugins/list': { plugins: [] },
      'codexhost/account/list': { phase: 'ready', accounts: [], currentAccountId: null },
    }
    return json(res, { result: results[method] ?? {} })
  }
  if (req.url === '/api/peer/v1/workspace-files/rpc') {
    if (method !== 'workspaceFiles/list' && payload?.args?.path !== 'README.md')
      return json(res, { result: { ok: false, code: 'NOT_FOUND', message: 'Not found' } })
    if (method === 'workspaceFiles/readBytes') {
      const { offset = 0, length = marker.length } = payload.args.options?.range ?? {}
      const value = {
        offset,
        bytes: marker.length,
        absolutePath: project + '/README.md',
        version: epoch,
        eof: offset + length === marker.length,
      }
      const form = new FormData()
      form.set('metadata', JSON.stringify({ result: { ok: true, value } }))
      form.set('bytes-0', new Blob([marker.slice(offset, offset + length)]), 'bytes')
      const response = new Response(form)
      readmeReads++
      return res
        .writeHead(200, Object.fromEntries(response.headers))
        .end(Buffer.from(await response.arrayBuffer()))
    }
    if (method === 'workspaceFiles/list') treeReads++
    if (method === 'workspaceFiles/read') readmeReads++
    const value =
      method === 'workspaceFiles/list'
        ? { entries: [{ type: 'file', name: 'README.md' }] }
        : {
            absolutePath: project + '/README.md',
            bytes: marker.length,
            ...(method === 'workspaceFiles/read' ? { text: marker } : {}),
            version: epoch,
            eof: true,
          }
    return json(res, { result: { ok: true, value } })
  }
  res.writeHead(404).end()
})
let origin
let reads = 0
const official = 'https://fixture.r.chost.dev/'
let lan = true
let relay = false
let reconnecting = false
let lanCalls = 0
let relayCalls = 0
let releaseRelay
const waitForLanCopy = new Promise((resolve) => {
  releaseRelay = resolve
})
const web = createServer(async (req, res) => {
  if (
    req.headers.authorization !== 'Bearer ' + local ||
    ![
      '/api/codexhost/accessTokenGet',
      '/api/codexhost/relayPair',
      '/api/codexhost/lanSet',
    ].includes(req.url)
  )
    return res.writeHead(401).end()
  let body = ''
  for await (const part of req) body += part
  const rpc = JSON.parse(body)
  if (
    req.url === '/api/codexhost/lanSet' &&
    rpc.method === 'codexhost/lanSet' &&
    rpc.payload.args.enabled === true
  ) {
    lanCalls++
    lan = true
    return json(res, { result: { ok: true, value: { changed: true } } })
  }
  if (
    req.url === '/api/codexhost/relayPair' &&
    rpc.method === 'codexhost/relayPair' &&
    rpc.payload.args.host === 'relay.chost.dev'
  ) {
    if (!relayCalls) await waitForLanCopy
    relay = true
    relayCalls++
    return json(res, { result: { ok: true, value: { url: official, token: secret } } })
  }
  if (rpc.method !== 'codexhost/accessTokenGet') return res.writeHead(400).end()
  reads++
  json(res, {
    result: {
      ok: true,
      value: {
        secret,
        ...(relay
          ? {
              relay: {
                enabled: true,
                kind: 'official',
                officialHost: 'relay.chost.dev',
                state: reconnecting
                  ? { status: 'connecting' }
                  : { status: 'connected', url: official },
              },
            }
          : {}),
        background: { lan },
        networkUrls: [
          ...(relay && !reconnecting ? [{ kind: 'relay', url: official }] : []),
          ...(lan ? [{ kind: 'lan', url: origin + '/' }] : []),
        ],
      },
    },
  })
})
await mkdir(join(repo, '.cache'), { recursive: true })
const temp = await mkdtemp(join(repo, '.cache/access-pair-'))
console.log('Isolated Studio pair', temp)
const apps = []
const button = (p, name) => p.getByRole('button', { name, exact: true })
async function launch(name) {
  const home = join(temp, name)
  // Fixed spaces under HOME must be separate from Studio's protected userData tree.
  const profile = join(temp, name + '-profile')
  await mkdir(profile)
  await mkdir(join(home, 'documents'), { recursive: true })
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'unfiled',
      browserAutomationMode: 'legacy-cdp',
    }),
  )
  const file = join(home, 'app.cjs')
  await writeFile(
    file,
    `const {app,clipboard}=require('electron')
 require('node:os').hostname=()=> 'Demo-Mac.local'
 let fixture=''
 clipboard.readText=()=>fixture
 clipboard.writeText=value=>{fixture=value}
 app.setPath('home',${JSON.stringify(home)})
 app.setPath('documents',${JSON.stringify(join(home, 'documents'))})
 app.setAppPath(${JSON.stringify(repo)})
 require(${JSON.stringify(entry)})`,
  )
  const app = await _electron.launch({
    timeout: 30000,
    executablePath: electron,
    args: [file],
    cwd: repo,
    env: {
      HOME: home,
      TMPDIR: home,
      PATH: '/usr/bin:/bin',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
    },
  })
  apps.push(app)
  const p = await app.firstWindow()
  p.setDefaultTimeout(18000)
  await closeFirstUseDialog(p)
  await button(p, 'Studio 设置').click()
  await p.locator('.settings-nav-item', { hasText: 'CodexHost' }).click()
  if (name === 'host') await button(p, '允许访问本机').click()
  return { p, app }
}
try {
  peer.listen(0, ip)
  await once(peer, 'listening')
  origin = 'http://' + ip + ':' + peer.address().port
  web.listen(0, '127.0.0.1')
  await once(web, 'listening')
  const address = 'http://127.0.0.1:' + web.address().port
  const home = join(temp, 'host'),
    prefix = join(home, '.local'),
    cli = join(prefix, 'lib/node_modules/@codexhost/cli')
  const name = '@codexhost/cli-darwin-' + process.arch
  const payload = join(cli, 'node_modules', name)
  for (const dir of [prefix, cli, payload]) await mkdir(join(dir, 'bin'), { recursive: true })
  await mkdir(join(payload, 'app'))
  await mkdir(join(home, '.codexhost'), { mode: 0o700 })
  for (const [dir, n] of [
    [cli, '@codexhost/cli'],
    [payload, name],
  ])
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: n, version: '0.35.1' }))
  for (const file of ['desktop-controller.mjs', 'web-server.mjs', 'host-runtime.mjs'])
    await writeFile(join(payload, 'app', file), '')
  await writeFile(
    join(payload, 'bin/codexhost'),
    '#!/bin/sh\nexec "' + process.execPath + '" "' + join(cli, 'bin/codexhost.js') + '" "$@"\n',
    { mode: 0o700 },
  )
  await writeFile(join(prefix, 'bin/node'), '#!/bin/sh\nexec "' + process.execPath + '" "$@"\n', {
    mode: 0o700,
  })
  const version = '0.35.1'
  const ready = {
    pid: process.pid,
    web_pid: process.pid,
    version,
    runtime: join(payload, 'app/web-server.mjs'),
    executable: execFileSync('/bin/ps', ['-p', String(process.pid), '-ww', '-o', 'comm='], {
      encoding: 'utf8',
    }).trim(),
    address,
    loginUrl: address + '/?token=' + local,
  }
  const pairModule = process.env.CCLINK_PAIR_MODULE
  await writeFile(
    join(cli, 'bin/codexhost.js'),
    `
 if(process.argv[2]==='autostart'){
  const fs=require('fs'), item=require('os').homedir()+'/.mock-login-item'
  if(process.argv[3]==='status')console.log(fs.existsSync(item)?fs.readFileSync(item,'utf8'):'off')
  else fs.writeFileSync(item,process.argv[3])
  process.exit(0)
 }
 const runtimeArgs=${JSON.stringify(['--node', join(prefix, 'bin/node'), '--host-runtime', join(payload, 'app/host-runtime.mjs'), '--web-runtime', join(payload, 'app/web-server.mjs')])}
 const lan=process.argv[10]==='--lan'
 const flags=lan?['--lan']:['--relay','relay.chost.dev']
 if(process.argv.slice(2).join(' ')!==['web','pair',...runtimeArgs,...flags,'--non-interactive','--json'].join(' '))process.exit(2)
 const ready=${JSON.stringify(ready)}
 require('fs').writeFileSync(require('os').homedir()+'/.codexhost/web-service-ready.json',JSON.stringify(ready),{mode:0o600})
 ${
   pairModule
     ? `process.stdout.write(require('child_process').execFileSync(process.execPath,[${JSON.stringify(pairModule)},'--pair',...flags,'--json','--non-interactive'],{input:ready.loginUrl}))`
     : `const method=lan?'codexhost/lanSet':'codexhost/relayPair'
 fetch(ready.address+'/api/'+method,{method:'POST',headers:{authorization:'Bearer '+new URL(ready.loginUrl).searchParams.get('token')},body:JSON.stringify({method,payload:{args:lan?{enabled:true}:{host:'relay.chost.dev'}}})}).then(()=>console.log(JSON.stringify(lan?${JSON.stringify({ url: origin + '/', token: secret })}:${JSON.stringify({ url: official, token: secret })})))`
 }
 `,
    { mode: 0o600 },
  )
  const settings = join(home, '.codexhost', 'web', 'service.json')
  await mkdir(join(home, '.codexhost', 'web'), { mode: 0o700 })
  await writeFile(settings, JSON.stringify({ host: '0.0.0.0' }), { mode: 0o600 })
  const a = await launch('host')
  const startup = a.p.locator('.rd-startup')
  await button(startup, '开启自启').click()
  await button(startup, '取消').click()
  await button(startup, '开启自启').click()
  await button(startup, '确认开启').click()
  await button(startup, '关闭自启').click()
  await button(startup, '确认关闭').click()
  await button(startup, '开启自启').waitFor()
  const bad = await a.p.evaluate(() =>
    window.cclinkStudio.computeSlots.localAccess({ action: 'enable', route: 'lan' }),
  )
  assert.equal(bad.error.code, 'INVALID_INPUT')
  const lanRow = a.p.getByRole('group', { name: '可信局域网', exact: true })
  const relayRow = a.p.getByRole('group', { name: '官方加密中转', exact: true })
  const enable = button(a.p, '开启并生成登录链接')
  const openLan = button(lanRow, '开启可信局域网')
  const openRelay = button(relayRow, '开启官方加密中转')
  const refresh = button(a.p.locator('.rd-access').first(), '刷新状态')
  const screenshot = process.env.CCLINK_ACCESS_SCREENSHOT
  if (screenshot) {
    await a.p.setViewportSize({ width: 1440, height: 900 })
    await openLan.waitFor()
    await a.p.waitForFunction(() => document.querySelector('.rd-local button:enabled'))
    await a.p.screenshot({ path: screenshot })
  }
  await openRelay.click()
  await a.p.getByRole('checkbox', { name: /同时恢复已保存的局域网/ }).waitFor()
  assert.ok(await enable.isDisabled())
  await button(a.p.locator('.rd-dialog'), '取消').click()
  assert.equal(reads, 0)
  const enableLan = async () => {
    await openLan.click()
    assert.ok(await enable.isDisabled())
    await a.p.getByRole('checkbox', { name: /重启 Web/ }).check()
    await enable.click()
    await button(lanRow, '复制登录链接').waitFor()
  }
  const verifyCopy = async (row, url) => {
    await button(row, '复制登录链接').click()
    await button(row, '已复制').waitFor()
    assert.ok(
      (await a.app.evaluate(({ clipboard }) => clipboard.readText())) === url + '#token=' + secret,
    )
    assert.ok(!(await a.p.content()).includes(secret))
  }
  await enableLan()
  assert.equal(await a.app.evaluate(({ clipboard }) => clipboard.readText().length), 0)
  await verifyCopy(lanRow, origin + '/')
  const link = await a.app.evaluate(({ clipboard }) => clipboard.readText())
  assert.ok(link === origin + '/#token=' + secret)
  assert.ok(reads >= (pairModule ? 3 : 2))
  assert.ok(!(await a.p.content()).includes(secret))
  console.log(
    'PASS host confirms LAN restart, reads actual route twice, copies only remote credential',
  )
  const b = await launch('controller')
  await b.app.evaluate(({ clipboard }, link) => clipboard.writeText(link), link)
  await button(b.p, '＋ 添加主机').click()
  const dialog = b.p.locator('.cs-connect-dialog')
  await button(dialog, '从剪贴板粘贴').click()
  await button(dialog, '测试连接').click()
  await dialog.getByText(/版本兼容.*Demo-Air/).waitFor()
  await button(dialog, '添加主机').click()
  const card = b.p.locator('.cs-host', { hasText: 'Demo-Air' })
  await button(card, '打开远程项目').click()
  const picker = b.p.locator('.chs-picker')
  await picker.getByText('access-fixture', { exact: true }).first().dblclick()
  await button(b.p, '浏览文件').first().click()
  await b.p.locator('.remote-tree-row', { hasText: 'README.md' }).first().click()
  await b.p.getByText(marker, { exact: false }).first().waitFor()
  assert.ok(readmeReads > 0)
  assert.ok(!(await b.p.content()).includes(secret))
  console.log('PASS other Studio verifies identity, saves host, opens project and reads README')
  const beforeRestart = { treeReads, readmeReads }
  assert.ok(events, 'opening a project must also open its event stream')
  restarting = true
  events.end()
  const deadline = Date.now() + 30000
  while (!rejectedWhileStarting && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 100))
  assert.ok(rejectedWhileStarting, 'the controller should retry the saved address')
  epoch = 'second'
  marker = 'remote-workspace-after-restart'
  restarting = false
  await b.p.getByText(marker, { exact: false }).first().waitFor({ timeout: 45000 })
  assert.ok(readmeReads > beforeRestart.readmeReads && treeReads > beforeRestart.treeReads)
  console.log(
    'PASS host restart: reconnect original project, reread tree and open README after epoch change',
  )
  const beforeReset = { treeReads, readmeReads }
  epoch = 'third'
  marker = 'remote-workspace-after-stream-reset'
  events.write(
    JSON.stringify({ type: 'hello', reset: true, cursor: { epoch, sequence: 1 } }) + '\n',
  )
  await b.p.getByText(marker, { exact: false }).first().waitFor()
  assert.ok(treeReads > beforeReset.treeReads && readmeReads > beforeReset.readmeReads)
  console.log('PASS epoch change on an open stream refreshes both directory and README')
  const panel = b.p.locator('.chs-panel')
  const input = panel.getByRole('textbox', { name: '对话消息', exact: true })
  const send = button(panel.locator('[data-agent-landmark="action-bar"]'), '发送')
  await input.fill('fixture first')
  await send.click()
  const consent = b.p.getByRole('dialog', { name: /开启.*CodexHost 对话/ })
  await consent.getByRole('checkbox').check()
  await button(consent, '确认开启并发送').click()
  await panel.getByText('fixture-answer-1', { exact: true }).first().waitFor()
  await panel.locator('.agent-prompt-suggestion').waitFor()
  assert.ok(!(await panel.innerText()).includes('CCLINK_NEXT'))
  await input.press('Enter')
  assert.equal(await composerValue(input), '检查窄屏布局')
  assert.equal(turns.length, 1)
  console.log('PASS first snapshot suggestion adopted without sending or exposing metadata')
  await input.fill('')
  await panel.locator('.agent-prompt-suggestion').filter({ hasText: '检查窄屏布局' }).waitFor()
  await input.fill('fixture next')
  rejectSnapshot = true
  await send.click()
  await panel
    .getByText(/消息未发送/)
    .first()
    .waitFor()
  assert.equal(turns.length, 1)
  assert.ok(
    (await input.innerText()).includes('fixture next') ||
      (await composerValue(input)) === 'fixture next',
  )
  rejectSnapshot = false
  await panel.getByText('已连接', { exact: true }).first().waitFor({ timeout: 45000 })
  console.log('PASS preflight failure submits zero turns and retains the draft on reconnect')
  loseReceipt = true
  const oldHintAppeared = await watchPromptSuggestion(panel, '检查窄屏布局')
  await send.click()
  await button(panel, '核对原会话').waitFor()
  assert.equal(turns.length, 2)
  assert.equal(await oldHintAppeared(), false, 'previous Host suggestion flashed after send')
  await input.fill('later draft')
  assert.ok(await send.isDisabled())
  showReceipt = true
  loseReceipt = false
  await button(panel, '核对原会话').click()
  await button(panel, '核对原会话').waitFor({ state: 'hidden' })
  await panel.getByText('fixture-answer-2', { exact: true }).first().waitFor()
  assert.ok(
    (await input.innerText()).includes('later draft') ||
      (await composerValue(input)) === 'later draft',
  )
  assert.equal(turns.length, 2)
  await send.click()
  await panel
    .getByText(/远端已接收，正在同步回复/)
    .first()
    .waitFor()
  assert.equal(turns.length, 3)
  failReadback = false
  await button(panel, '刷新会话').first().click()
  await panel.getByText('fixture-answer-3', { exact: true }).first().waitFor()
  assert.ok(compactPreflights >= 2)
  console.log('PASS preflight skips unchanged turns while full readback still shows the reply')
  console.log('PASS confirmed submission survives failed readback and refresh without resending')
  assert.equal(turns.length, 3)
  console.log(
    'PASS lost receipt reconciles by exact ID, no replay, later draft sent in same thread',
  )
  await a.p.bringToFront()
  await openRelay.click()
  await enable.click()
  try {
    await relayRow.getByText('正在开启…').waitFor()
    await verifyCopy(lanRow, origin + '/')
  } finally {
    releaseRelay()
  }
  await button(relayRow, '复制登录链接').waitFor()
  await button(lanRow, '已复制').waitFor()
  await refresh.click()
  await button(lanRow, '复制登录链接').waitFor()
  assert.equal(relayCalls, 1)
  if (screenshot) {
    await a.p.waitForFunction(() => document.querySelector('.rd-local button:enabled'))
    await a.p.screenshot({
      path: join(screenshot, '..', 'both.png'),
      mask: [lanRow.locator('code')],
      maskColor: '#555',
    })
  }
  await verifyCopy(relayRow, official)
  await verifyCopy(lanRow, origin + '/')
  console.log('PASS enable relay alongside LAN and copy each verified link')
  // The renderer writes plain addresses through the browser clipboard. Keep this
  // separate from the Electron fixture above and never touch the user's clipboard.
  await a.p.evaluate(() => {
    const writes = []
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (text) => {
        if (window.rejectAddress) throw new Error('clipboard unavailable')
        if (!writes.length) {
          await new Promise((resolve) => {
            window.finishFirstAddressWrite = resolve
          })
        }
        writes.push(text)
      },
    })
    window.addressWrites = writes
  })
  const beforeCheck = reads
  const previousLanCalls = lanCalls
  await button(a.p, '我连接的主机').click()
  await button(a.p, '允许访问本机').click()
  const checkAndCopy = button(relayRow, '核实并复制地址')
  await checkAndCopy.waitFor()
  assert.equal(reads, beforeCheck)
  await checkAndCopy.click()
  await a.p.waitForFunction(() => !!window.finishFirstAddressWrite)
  await lanRow.locator('code').waitFor()
  assert.ok(await button(lanRow, '复制登录链接').isDisabled())
  assert.ok(await button(relayRow, '复制登录链接').isDisabled())
  await a.p.evaluate(() => window.finishFirstAddressWrite())
  await a.p.waitForFunction(() => window.addressWrites.length === 1)
  assert.equal(reads, beforeCheck + 1)
  await a.p.evaluate(() => (window.rejectAddress = true))
  await lanRow.locator('code').click()
  const manual = lanRow.getByRole('textbox', { name: '手动复制地址' })
  await manual.waitFor()
  assert.ok(
    (await manual.evaluate((input) =>
      input.value.slice(input.selectionStart, input.selectionEnd),
    )) === origin,
  )
  await a.p.evaluate(() => (window.rejectAddress = false))
  await button(lanRow, '重试').click()
  await lanRow.getByText('地址已复制').waitFor()
  const relayOrigin = new URL(official).origin
  await button(relayRow, '复制地址 ' + relayOrigin).press('Enter')
  await relayRow.getByText('地址已复制').waitFor()
  const addresses = await a.p.evaluate(() => window.addressWrites)
  assert.equal(addresses.length, 3)
  assert.ok(addresses.every((value, i) => value === [relayOrigin, origin, relayOrigin][i]))
  assert.ok((await a.app.evaluate(({ clipboard }) => clipboard.readText())) === link)
  assert.equal(lanCalls, previousLanCalls)
  assert.equal(relayCalls, 1)
  console.log(
    'PASS row check, click and keyboard copy only the selected origin without enabling access',
  )
  reconnecting = true
  await refresh.click()
  await relayRow.getByText('连接中', { exact: true }).waitFor()
  assert.equal(await button(relayRow, '复制登录链接').count(), 0)
  await verifyCopy(lanRow, origin + '/')
  reconnecting = false
  lan = false
  await writeFile(settings, JSON.stringify({ host: '127.0.0.1', relayEnabled: true }))
  await refresh.click()
  await openLan.waitFor()
  await button(relayRow, '复制登录链接').waitFor()
  const previousCalls = lanCalls
  await enableLan()
  assert.equal(lanCalls, previousCalls + 1)
  await verifyCopy(lanRow, origin + '/')
  await verifyCopy(relayRow, official)
  assert.equal(relayCalls, 1)
  console.log('PASS relay reconnect leaves LAN usable, enabling LAN leaves relay intact')
  await rm(join(home, '.codexhost', 'web-service-ready.json'))
  await writeFile(settings, JSON.stringify({ host: '0.0.0.0', relayEnabled: true }))
  await refresh.click()
  await openRelay.click()
  await a.p.getByRole('checkbox', { name: /同时恢复已保存的局域网/ }).check()
  await enable.click()
  await button(relayRow, '复制登录链接').waitFor()
  await button(lanRow, '复制登录链接').waitFor()
  console.log('PASS cold start with both saved listeners after explicit consent')
} catch (e) {
  const page = await apps
    .at(-1)
    ?.firstWindow()
    .catch(() => null)
  if (page)
    console.log(
      (await page.locator('body').innerText())
        .replaceAll(local, '[redacted]')
        .replaceAll(secret, '[redacted]')
        .slice(-1100),
    )
  throw e
} finally {
  releaseRelay()
  events?.end()
  for (const app of apps.reverse()) await app.close().catch(() => {})
  peer.close()
  web.close()
  await rm(temp, { recursive: true, force: true })
}
