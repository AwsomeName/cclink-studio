import { makeHome } from './diary-acceptance-lib.mjs'
import { selectHosting } from './sidebar-entry-lib.mjs'
import { mkdtemp, writeFile, mkdir, rm, readFile, readdir, cp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
const shots = resolve('.cache/agent-artifacts/local-backend-hosting-phase1')
await mkdir(shots, { recursive: true })
const dir = await mkdtemp(resolve('.cache/local-test-'))
const groups = new Set()
let s, page
async function until(check, ms = 15000) {
  const end = Date.now() + ms
  let result
  do {
    try {
      result = await check()
      if (result) return result
    } catch (e) {
      result = e
    }
    await sleep(150)
  } while (Date.now() < end)
  throw Error('Timeout ' + check + ' ' + result)
}
async function free(port = 0) {
  const server = createServer().listen(port, '127.0.0.1')
  await once(server, 'listening')
  const value = server.address().port
  await new Promise((r) => server.close(r))
  return value
}
async function fixture(name) {
  const root = join(s.home, name)
  await mkdir(root)
  const port = await free()
  const pkg = async (line = 'node server.js') =>
    writeFile(join(root, 'package.json'), JSON.stringify({ name, scripts: { start: line } }))
  await pkg()
  await writeFile(
    join(root, 'server.js'),
    `
 const http=require('http'),fs=require('fs')
 const mode=process.env.NODE_ENV
 fs.appendFileSync('../'+require('./package.json').name+'.runs',process.pid+'\\n')
 console.log('Loading application · '+process.version)
 console.log('Authorization: Bearer fixture-secret-test')
 console.error('token=fixture-secret-test')
 if(mode==='crash'){console.error('fixture crash');process.exit(1)}
 if(mode==='ignore'){process.on('SIGTERM',()=>{});require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},500)'])}
 http.createServer((q,r)=>{
 if(q.url==='/health'){r.end('ready');return}
 r.setHeader('Content-Type','text/html')
 if(q.url==='/login')r.setHeader('Set-Cookie','sid=ok; Path=/; HttpOnly')
 r.end(q.headers.cookie==='sid=ok'?'signed in':'<a href="/login">sign in</a>')
 }).listen(${port},'127.0.0.1',()=>console.log('Listening on http://127.0.0.1:${port}'))
 setInterval(()=>console.log('GET /health 200 OK'),1200)
 `,
  )
  return {
    root,
    name,
    port,
    pkg,
    runs: () =>
      readFile(join(s.home, name + '.runs'), 'utf8').then(
        (v) => v.trim().split('\n').map(Number),
        () => [],
      ),
  }
}
const button = (name) => page.getByRole('button', { name, exact: true })
const row = (f) => page.locator('.project-strip-item[data-project-path="' + f.root + '"]').first()
async function open(f) {
  await s.pickDirectory(f.root)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page.locator('.project-strip-item.active[data-project-path="' + f.root + '"]').waitFor()
  await until(() => call(f))
}
async function close(f) {
  await row(f).click({ button: 'right' })
  await page.locator('[data-context-action="project.close"]').click()
  await row(f).waitFor({ state: 'detached' })
}
async function launch() {
  page = await s.launch({ HOME: s.home })
  page.on('pageerror', (e) => console.log('renderer', e.message.slice(0, 250)))
  await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL().includes('index.html'))
      ?.setSize(1530, 990),
  )
  await button('新建或打开项目').waitFor()
  if (await button('关闭首次使用').isVisible()) await button('关闭首次使用').click()
}
async function call(f, input = { action: 'list' }) {
  const r = await page.evaluate(
    ([root, i]) => window.cclinkStudio.localBackends.workspace(root, i),
    [f.root, input],
  )
  assert(r.ok, JSON.stringify(r))
  for (const item of r.value.items) if (item.pid) groups.add(item.pid)
  return r.value
}
const item = async (f) => (await call(f)).items[0]
async function running(f) {
  return until(async () => {
    const i = await item(f)
    return i?.state === 'running' && i.healthStatus === 200 && i
  })
}
async function shot(name) {
  await page.screenshot({ path: join(shots, 'local-' + name + '.png') })
}
function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function quit() {
  const start = Date.now()
  await s.close()
  console.log('quit', Date.now() - start)
  assert(Date.now() - start <= 12000)
}
async function files(f) {
  return (await readdir(f.root)).sort()
}
async function configure(f, mode = 'test') {
  const [old] = (await until(() => call(f))).items
  const draft = (await call(f, { action: 'detect' })).drafts[0].draft
  draft.start.env.NODE_ENV = mode
  draft.autoStart = true
  draft.health = { path: '/health' }
  const input = { action: 'configure', draft, id: old?.id, revision: old?.revision }
  const { preview } = await call(f, { ...input, preview: true })
  return (await call(f, { ...input, acceptFingerprint: preview.fingerprint })).items[0]
}
async function mcp(f, name, args) {
  return s.app.evaluate(
    async (_, { root, name, args }) => {
      const host = globalThis.testRuntime.toolHost
      const session = host.createToolSession({
        conversationId: 'backend-' + 'a'.repeat(64),
        agentRunId: 'smoke',
        workspaceKey: root,
        permissionMode: 'full',
        agentBackend: 'codex',
        trustedWorkspace: { kind: 'local', workspaceKey: root, rootPath: root },
      })
      try {
        const res = await fetch('http://127.0.0.1:' + host.getPort() + '/mcp?session=' + session, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: args },
          }),
        })
        const { result } = await res.json()
        if (result.isError) throw Error(result.content[0].text)
        return JSON.parse(result.content[0].text)
      } finally {
        host.releaseToolSession(session)
      }
    },
    { root: f.root, name, args },
  )
}
// Instrument only the disposable main bundle. No debugger or runtime reference in the product.
async function instrument() {
  const build = join(dir, 'build')
  await cp(resolve('.cache/diary-build'), build, { recursive: true })
  const file = join(build, 'main/index.js')
  const main = await readFile(file, 'utf8')
  const bootstrap = 'await bootstrapRuntime(runtime, windowOptions);'
  const marker = 'class LocalBackendService {'
  assert(main.includes(bootstrap) && main.includes(marker))
  await writeFile(
    file,
    main
      .replace(bootstrap, bootstrap + ' globalThis.testRuntime=runtime;')
      .replace(marker, 'globalThis.probePeak=0;' + marker)
      .replace(
        /this.notify\(\{ root: \w+\.project.path \}\);/,
        'globalThis.probePeak=Math.max(globalThis.probePeak,[...this.sessions.values()].filter(s=>s.view.state==="starting").length);$&',
      ),
  )
  process.env.DIARY_BUILD = build
}

try {
  await instrument()
  s = await makeHome(dir, 'isolated', { background: true, browserAutomationMode: 'legacy-cdp' })
  const a = await fixture('studio-api'),
    b = await fixture('sandbox-api')
  await launch()
  await open(a)
  await selectHosting(page, 'cloud')
  assert.deepEqual(await a.runs(), [])
  const baseline = await files(a)
  console.log('S1')
  await page.locator('.hosting-heading button').click()
  await button('本地服务').click()
  await page.locator('.local-host pre').filter({ hasText: 'server.js' }).waitFor()
  await page.getByLabel('健康检查路径').fill('/health')
  const auto = page.getByLabel('打开项目时自动启动')
  assert(!(await auto.isChecked()))
  const save = button('保存（暂不启动）')
  await until(() => save.isEnabled())
  await shot('add-detect')
  await save.click()
  await page.locator('.local-indicator').filter({ hasText: '已停止' }).waitFor()
  assert.deepEqual(await a.runs(), [])
  console.log('S2')
  await page.locator('.local-host header').getByText('启动', { exact: true }).click()
  const first = await running(a)
  console.log('running', first.pid)
  await auto.click()
  await until(async () => (await item(a)).autoStart)
  await page.locator('.local-indicator').filter({ hasText: '运行中' }).waitFor()
  await shot('overview')
  await page.locator('.local-host nav').getByText('日志').click()
  await page
    .locator('.local-terminal')
    .getByText(/REDACTED/)
    .first()
    .waitFor()
  await shot('logs')
  const logs = await call(a, { action: 'logs', id: first.id })
  assert(!JSON.stringify(logs).includes('fixture-secret-test'))
  const output = JSON.stringify(await mcp(a, 'local_backend', { action: 'logs', id: first.id }))
  assert(!output.includes('fixture-secret-test') && output.includes('REDACTED'))
  console.log('S15')
  await button('打开页面').click()
  const isolated = async () =>
    s.app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((w) => w.getURL().startsWith('https://studio-local-'))
        ?.executeJavaScript('document.body.innerText'),
    )
  await until(async () => (await isolated()) === 'sign in')
  await s.app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .find((w) => w.getURL().startsWith('https://studio-local-'))
      .executeJavaScript('document.querySelector("a").click()'),
  )
  await sleep(500)
  await s.app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .find((w) => w.getURL().startsWith('https://studio-local-'))
      .reload(),
  )
  await until(async () => (await isolated()) === 'signed in')
  const tabs = await mcp(a, 'browser_list_tabs', {})
  assert.equal(tabs.tabs.length, 0)
  console.log('S14')
  await open(b)
  await row(a).click()
  assert.equal((await running(a)).pid, first.pid)
  await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL().includes('index.html'))
      .close(),
  )
  await sleep(500)
  await s.app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().includes('index.html'),
    )
    if (w.isVisible()) throw Error('not hidden')
    w.showInactive()
  })
  assert.equal((await running(a)).pid, first.pid)
  await button('新建或打开项目').click()
  await button('更多方式').click()
  await button('进入未归档').click()
  await page.reload()
  await page.waitForSelector('.main-window')
  await row(a).click()
  assert.equal((await running(a)).pid, first.pid)
  console.log('S4')
  await close(a)
  await until(() => !alive(first.pid))
  await free(a.port)
  await open(a)
  const second = await running(a)
  assert.notEqual(second.pid, first.pid)
  console.log('S3')
  await quit()
  assert(!alive(second.pid))
  await free(a.port)
  await launch()
  await row(a).click()
  const third = await running(a)
  assert.notEqual(third.pid, second.pid)
  console.log('restart ok')
  // Crash the disposable Studio, keeping the detached fixture alive.
  const studio = s.app.process()
  const exited = once(studio, 'exit')
  studio.kill('SIGKILL')
  await exited
  s.app = null
  assert(alive(third.pid))
  await launch()
  await row(a).click()
  const recovered = await running(a)
  assert(!alive(third.pid))
  assert.notEqual(recovered.pid, third.pid)
  console.log('S8 recovered', recovered.pid)
  await selectHosting(page, 'cloud')
  await page.locator('.hosting-sidebar').getByRole('button', { name: a.name, exact: true }).click()
  await call(a, { action: 'stop', id: first.id })
  const external = createServer().listen(a.port, '127.0.0.1')
  try {
    await once(external, 'listening')
    await page.locator('.local-host header').getByText('启动', { exact: true }).click()
    await page
      .locator('.local-host [role=alert]')
      .filter({ hasText: 'PID ' + process.pid })
      .waitFor()
    const blocked = await item(a)
    assert.equal(blocked.code, 'PORT_BUSY')
    assert.match(blocked.reason, /node/i)
    assert(external.listening)
    console.log('S9')
  } finally {
    await new Promise((r) => external.close(r))
  }
  await configure(a, 'crash')
  const before = (await a.runs()).length
  await call(a, { action: 'start', id: first.id })
  await until(async () => (await item(a)).state === 'failed')
  assert.equal((await a.runs()).length - before, 3)
  await page.locator('.local-terminal').getByText('fixture crash').waitFor()
  await page.locator('.local-host nav').getByText('日志').click()
  await page.getByLabel('最近 5 次运行').selectOption({ index: 2 })
  await page.locator('.local-terminal').getByText('fixture crash').waitFor()
  await page.getByText('交给助手分析', { exact: true }).click()
  await until(async () =>
    (
      await page
        .locator('[data-agent-landmark="composer"] .agent-input:visible')
        .last()
        .innerText({ timeout: 1000 })
    ).includes('local_backend'),
  )
  console.log('S10')
  await configure(a, 'ignore')
  await call(a, { action: 'start', id: first.id })
  const stubborn = await running(a)
  await call(a, { action: 'stop', id: first.id })
  assert(!alive(-stubborn.pid))
  await free(a.port)
  console.log('S7')
  await configure(a)
  await call(a, { action: 'start', id: first.id })
  const prior = await running(a)
  await close(a)
  await until(() => !alive(-prior.pid))
  await free(a.port)
  await a.pkg('node server.js --changed')
  await open(a)
  await until(async () => (await item(a)).code === 'COMMAND_CHANGED')
  await selectHosting(page, 'cloud')
  await page.locator('.hosting-sidebar').getByRole('button', { name: a.name, exact: true }).click()
  await page.getByText('确认新命令并启动', { exact: true }).waitFor()
  const changed = await item(a)
  assert(!changed.approved.command.includes('--changed') && changed.command.includes('--changed'))
  await page.getByText('确认新命令并启动', { exact: true }).click()
  const accepted = await running(a)
  console.log('S13')
  await row(b).click()
  const other = await configure(b)
  await call(b, { action: 'start', id: other.id })
  const bRun = await running(b)
  await close(a)
  await until(() => !alive(accepted.pid))
  await free(a.port)
  assert.equal((await running(b)).pid, bRun.pid)
  await open(a)
  const next = await running(a)
  await close(a)
  await until(() => !alive(next.pid))
  await free(a.port)
  assert(alive(bRun.pid))
  console.log('S5')
  await open(a)
  await running(a)
  for (let n = 0; n < 10; n++) {
    await close(a)
    await open(a)
  }
  const last = await running(a)
  await sleep(1200)
  assert.deepEqual(
    (await a.runs()).filter((pid) => alive(pid)),
    [last.pid],
  )
  console.log('S12')
  const c = await fixture('third-api')
  await open(c)
  await configure(c)
  await quit()
  await launch()
  const all = [a, b, c]
  await until(async () =>
    (await Promise.all(all.map(async (f) => (await f.runs()).some((pid) => alive(pid))))).every(
      Boolean,
    ),
  )
  for (const f of all) {
    await row(f).click()
    await running(f)
  }
  const peak = await s.app.evaluate(() => globalThis.probePeak)
  assert(peak > 0 && peak <= 2)
  console.log('S11 peak', peak)
  assert.deepEqual(await files(a), baseline)
  console.log('S16')
  await quit()
  for (const f of all) {
    for (const pid of await f.runs()) assert(!alive(-pid))
    await free(f.port)
  }
  console.log('S6 PASS S1–S16')
} catch (e) {
  if (s?.app)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 2000 })
          .catch(() => '')
      ).slice(0, 2400),
    )
  throw e
} finally {
  await s?.close().catch(() => {})
  // Even on a failed assertion, only signal a fixture whose stdout is still in this profile.
  if (s) {
    const saved = await readFile(join(s.profile, 'local-backend-runs.json'), 'utf8').catch(
      () => null,
    )
    if (saved)
      for (const ref of JSON.parse(saved).items) if (ref.pid === ref.group) groups.add(ref.pid)
    for (const pid of groups) {
      if (!Number.isSafeInteger(pid) || pid <= 1 || !alive(-pid)) continue
      const files = execFileSync(
        '/usr/sbin/lsof',
        ['-nP', '-a', '-g', String(pid), '-d', '1', '-Fn'],
        { encoding: 'utf8' },
      )
      assert(
        files
          .split('\n')
          .some((line) => line.startsWith('n' + join(s.profile, 'local-backend-logs') + '/')),
      )
      process.kill(-pid, 'SIGKILL')
      await until(() => !alive(-pid))
    }
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
}
