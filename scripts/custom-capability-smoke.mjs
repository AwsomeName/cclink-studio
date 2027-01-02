// ADR 0103. Real isolated WebContentsViews and disk, no model traffic or network Git remote.
import { composerValue } from './lib/agent-composer.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFile,
  cp,
  rename,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { makeHome } from './diary-acceptance-lib.mjs'
import { sidebarEntry } from './sidebar-entry-lib.mjs'

const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-capability-')))
const artifacts = join(process.cwd(), '.cache/agent-artifacts/capability-as-home-dev')
const shot = async (name) => {
  await mkdir(artifacts, { recursive: true })
  await page.screenshot({ path: join(artifacts, name + '.png') })
  // Native children are separate compositors and may be missing from a renderer screenshot.
  const bytes = await s.app.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
      (v) =>
        v.webContents?.getURL().endsWith('/main.html') &&
        v.webContents?.getURL().startsWith('studio-capability:'),
    )
    return view ? (await view.webContents.capturePage()).toPNG().toString('base64') : null
  })
  if (bytes) await writeFile(join(artifacts, name + '-main.png'), Buffer.from(bytes, 'base64'))
}
const fixtures = ['quote-draft', 'quote-done', 'review-draft', 'review-done']
const hash = async (p) =>
  createHash('sha256')
    .update(await readFile(p))
    .digest('hex')
let s, page, project
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const trust = () => button('信任并运行此版本')
const check = async (label, fn) => {
  const end = Date.now() + 20000
  let last
  do {
    try {
      if (await fn()) return
    } catch (e) {
      last = e
    }
    await delay(120)
  } while (Date.now() < end)
  throw Error(label, { cause: last })
}
const resize = (width, height) =>
  s.app.evaluate(
    ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size),
    [width, height],
  )
const views = () =>
  s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]
      .contentView.children.filter((v) => v.webContents?.getURL().startsWith('studio-capability:'))
      .map((v) => ({ url: v.webContents.getURL(), ...v.getBounds() })),
  )
const count = async (n) => {
  await check('attached views ' + n, async () => {
    if (n && (await page.evaluate(() => document.hidden))) await page.bringToFront()
    return (await views()).length === n
  })
}
const run = (slot, code) =>
  s.app.evaluate(
    async ({ BrowserWindow }, { slot, code }) => {
      const wc = BrowserWindow.getAllWindows()[0]
        .contentView.children.map((child) => child.webContents)
        .find(
          (w) =>
            w?.getURL().startsWith('studio-capability:') &&
            w.getURL().endsWith('/' + slot + '.html'),
        )
      if (!wc) throw Error('missing ' + slot)
      let timer
      try {
        return await Promise.race([
          wc.executeJavaScript(code),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(Error('Guest timeout ' + slot + ' ' + code.slice(0, 50))),
              5000,
            )
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    },
    { slot, code },
  )
const api = (method, args = {}) =>
  page.evaluate(({ method, input }) => window.cclinkStudio.customCapability[method](input), {
    method,
    input: { workspaceRef: { kind: 'local', path: project }, id: 'cards', ...args },
  })
const session = async (mode) => (await api('session', { mode })).conversationId
async function mode(name) {
  await button(name === 'work' ? '工作模式' : '定制模式').click()
  await check(
    name + ' session',
    async () =>
      (await session(name)) &&
      (await page.locator('.cc-agent[data-mode="' + name + '"]').isVisible()) &&
      (await button('新开会话').isEnabled()),
  )
  return session(name)
}
const homeTab = () => page.locator('[data-home-tab=true]:visible').first()
const homeSetting = () => page.locator('.cc-home-settings:visible')
const sides = () =>
  page.evaluate(() => ({
    panel: document.querySelector('.activity-panel[data-panel]')?.dataset.panel,
    session: document
      .querySelector('[data-conversation-id][aria-current=true],.session-sidebar-row.active')
      ?.getAttribute('data-conversation-id'),
    draft: document.querySelector('.agent-workspace-chat .agent-input')?.textContent,
  }))
async function returnHome() {
  const before = await sides()
  await homeTab().click()
  await button('用它工作').waitFor()
  await check(
    'visible home slot',
    async () => (await views()).filter((v) => v.url.endsWith('/main.html')).length === 1,
  )
  assert.deepEqual(await sides(), before)
}
async function setHome(name, label, review = false) {
  const before = await sides()
  await page.locator('.project-sidebar-footer button').filter({ hasText: '项目设置' }).click()
  const row = homeSetting().locator('.cc-home-option').filter({ hasText: name })
  await row.getByRole('button').click()
  if (review) {
    const card = page.locator('dialog .cc-trust')
    await card.getByText(/可打开项目文件/).waitFor()
    await shot(label + '-trust')
    await card.getByText('取消', { exact: true }).click()
    assert.equal(await row.getAttribute('data-current'), 'false')
    await row.getByRole('button').click()
    await card.getByText('信任并设为首页', { exact: true }).click()
  }
  await row.getByText('当前', { exact: true }).waitFor()
  assert.deepEqual(await sides(), before)
  await shot(label + '-settings')
  await button('查看首页').click()
  await button('用它工作').waitFor()
  await check('home visible ' + label, async () =>
    (await views()).some((v) => v.url.endsWith('/main.html')),
  )
  assert.deepEqual(await sides(), before)
  await shot(label + '-home')
}
async function homeMenu(name) {
  await page.locator('.cc-home').getByRole('button', { name: '更多操作' }).click()
  await page.locator('.unified-context-menu').getByText(name, { exact: true }).click()
}
async function homeActions(label) {
  await homeMenu('查看默认首页')
  await page
    .getByText(/正在临时查看默认首页/)
    .first()
    .waitFor()
  await shot(label + '-temporary')
  await page.getByRole('button', { name: /^返回「/ }).click()
  await homeMenu('项目首页设置')
  await homeSetting().waitFor()
  await returnHome()
  await homeMenu('恢复默认首页')
  await page.locator('.cc-home').waitFor({ state: 'detached' })
  await page.locator('.workspace-home-frame .home-tools').waitFor()
}
async function openFromHome(path, label, remote = false) {
  await check('home slot for file', async () =>
    (await views()).some((v) => v.url.endsWith('/main.html')),
  )
  await assert.rejects(run('main', 'studioCapability.openFile("' + path + '")'), /denied/)
  await run(
    'main',
    '(()=>{const b=document.createElement("button");b.textContent="打开项目文件";b.style="position:fixed;left:0;top:0;width:150px;height:48px";b.onclick=()=>studioCapability.openFile("' +
      path +
      '").catch(e=>b.textContent=e.message);document.body.append(b)})()',
  )
  await s.app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].contentView.children.find((v) =>
      v.webContents?.getURL().endsWith('/main.html'),
    ).webContents
    wc.focus()
    for (const type of ['mouseDown', 'mouseUp'])
      wc.sendInputEvent({ type, button: 'left', x: 36, y: 24, clickCount: 1 })
  })
  await page
    .locator('[role=tab]')
    .filter({ hasText: path.split('/').pop() })
    .first()
    .waitFor()
  if (remote)
    await page.locator('.remote-file-header').getByText('只读', { exact: true }).first().waitFor()
  await shot(label + '-file')
  await returnHome()
}
// Observe the isolated shell from document creation, before Playwright can attach.
// Only the disposable launcher's default session sees this probe.
async function launchWithHomeProbe() {
  const launcher = join(s.home, 'launch.cjs')
  const original = await readFile(launcher, 'utf8')
  const probe = join(s.home, 'home-probe.cjs')
  await writeFile(
    probe,
    '(' +
      (() => {
        const observer = new MutationObserver(() => {
          const frame = document.querySelector('.workspace-home-frame')
          if (!frame || !frame.getClientRects().length) return
          const trace = document.documentElement.dataset
          if (frame.querySelector('.home-tools')) trace.defaultSeen = 'yes'
          if (frame.querySelector('.cc-home-loading')) trace.loadingSeen = 'yes'
          if (frame.querySelector('.cc-home')) {
            trace.customSeen = 'yes'
            observer.disconnect()
          }
        })
        observer.observe(document, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style'],
        })
      }).toString() +
      ')()',
  )
  const register =
    "require('electron').app.once('ready',()=>require('electron').session.defaultSession.registerPreloadScript({type:'frame',filePath:" +
    JSON.stringify(probe) +
    '}));'
  await writeFile(launcher, register + original)
  try {
    await launch()
  } finally {
    await writeFile(launcher, original)
  }
  await button('用它工作').waitFor()
  const trace = await page.evaluate(() => ({ ...document.documentElement.dataset }))
  assert.equal(trace.customSeen, 'yes')
  assert.equal(trace.loadingSeen, 'yes')
  assert.equal(trace.defaultSeen, undefined)
}
async function launch() {
  page = await s.launch({
    CCLINK_API_URL: 'https://example.invalid',
    HOME: s.home,
    CFFIXED_USER_HOME: s.home,
    CODEX_HOME: join(root, 'codex'),
    CCLINK_STUDIO_PACKAGED_SMOKE: '1',
    CCLINK_STUDIO_SMOKE_HOOKS: '1',
  })
  await resize(1520, 940)
  await button('新建或打开项目').waitFor()
  if (await button('关闭首次使用').isVisible()) await button('关闭首次使用').click()
  await check('controlled Agent', () =>
    s.app.evaluate(() => {
      const bridge = globalThis.__cclinkSmoke?.agentBridge
      if (!bridge?.runtime) return false
      globalThis.__cclinkSmoke.releaseMessages = []
      bridge.runtime.sendMessage = async (_text, conversationId, options) => {
        globalThis.__cclinkSmoke.releaseMessages.push(_text)
        return bridge.handleRuntimeEvent({
          conversationId,
          runId: options.runId,
          type: 'complete',
          data: { result: 'ok' },
        })
      }
      return true
    }),
  )
}
const tab = (folder) =>
  page.locator('.project-strip-item[data-project-path="' + folder + '"]').first()
async function open(folder) {
  await s.pickDirectory(folder)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await tab(folder).waitFor()
  project = folder
}
const projects = ['alpha', 'beta', 'gamma', 'delta'].map((endpointId) => ({
  kind: 'remote',
  transport: endpointId === 'delta' ? 'cclink' : 'codexhost',
  endpointId,
  workspaceId: 'opaque',
  path: '/simulated',
  label: endpointId,
}))
async function seedRemote() {
  await s.app.evaluate(async (_electron, refs) => {
    const state = globalThis.__cclinkSmoke.workspaceState
    const { sections } = await state.getSnapshot(null, null)
    await state.setSection(
      null,
      'projectStrip',
      { ...sections.projectStrip, version: 3, openRemoteWorkspaceRefs: refs },
      null,
    )
  }, projects)
}
async function installRemote(connected = true, extra = {}) {
  await s.app.evaluate(
    ({ ipcMain }, { connected, extra }) => {
      const smoke = globalThis.__cclinkSmoke
      const dir = '/simulated/.cclink-studio/capabilities/cards/'
      const files = {
        [dir + 'capability.json']: JSON.stringify({
          schemaVersion: 1,
          id: 'cards',
          name: 'Remote Cards',
          createdAt: '2027-01-02T00:00:00.000Z',
          hasSidebar: true,
          data: [{ path: 'data/*.json', access: 'readwrite', list: true }],
        }),
        [dir + 'instructions.md']: 'Read rows',
        [dir + 'main.html']: '<body>original</body>',
        [dir + 'sidebar.html']: '<body>sidebar</body>',
        '/simulated/data/row.json': '{"n":1}',
        ...extra,
      }
      let online = connected
      const provider = {
        treeLimit: 2000,
        getStatus: async (ref) => ({
          ref,
          state: online ? 'online' : 'offline',
          capabilities: {
            file: { tree: true, read: true },
            agent: { session: ['gamma', 'delta'].includes(ref.endpointId), stream: true },
            shell: { terminalRead: false },
          },
        }),
        listFileTree: async ({ path }) => {
          const names = new Set(
            Object.keys(files)
              .filter((k) => k.startsWith(path + '/'))
              .map((k) => k.slice(path.length + 1).split('/')[0]),
          )
          const children = [...names].map((name) => {
            const full = path + '/' + name
            return { path: full, name, type: full in files ? 'file' : 'directory' }
          })
          return { success: online, tree: { path, type: 'directory', children } }
        },
        readDocumentAsset: async (_ref, path) =>
          online && path in files ? Buffer.from(files[path]) : null,
      }
      ipcMain.removeHandler('remote:preview')
      ipcMain.handle('remote:preview', (_e, { path }) => ({
        success: true,
        value: { kind: 'text', text: files[path], complete: true, sha256: 'fake' },
      }))
      ipcMain.removeHandler('remote:getStatus')
      ipcMain.handle('remote:getStatus', async (_e, ref) => ({
        ...(await provider.getStatus(ref)),
        compatibility: 'compatible',
      }))
      smoke.files = files
      smoke.provider = provider
      smoke.capabilityService.options.provider = () => provider
      smoke.connection = (value) => {
        online = value
        if (online) {
          files[dir + 'main.html'] = '<body>updated</body>'
          files['/simulated/data/row.json'] = '{"n":2}'
        }
        smoke.capabilityService.remoteChanged(() => true, !online)
      }
    },
    { connected, extra },
  )
}
async function openRemoteFixture(extra = {}) {
  await installRemote(true, extra)
  const switchTo = async (id) => {
    await page
      .locator('[data-workspace-key="codexhost://' + id + '/opaque"]')
      .first()
      .click()
    await check(
      'active project ' + id,
      async () =>
        await page.evaluate(
          async (id) =>
            (await window.cclinkStudio.workspaceState.getActivation()).ref.endpointId === id,
          id,
        ),
    )
  }
  await switchTo('alpha')
  return switchTo
}
async function remoteSmoke(first) {
  const switchTo = await openRemoteFixture()
  const create = await sidebarEntry(page, '新建能力')
  assert(await create.isDisabled())
  assert.equal(await create.getAttribute('title'), '当前连接没有可用的远端 Agent，无法新建能力')
  // ADR 0113 enables read-only App views. Cloud storage is still local only.
  assert(await (await sidebarEntry(page, 'App 开发')).isEnabled())
  assert(await (await sidebarEntry(page, '云盘')).isDisabled())
  await (await sidebarEntry(page, 'Remote Cards')).click()
  await trust().waitFor()
  await count(0)
  assert(await page.locator('.cc-trust').getByText('main.html', { exact: true }).count())
  await trust().click()
  await count(2)
  const info = () => run('main', 'studioCapability.getInfo()')
  assert.deepEqual(await info(), {
    workspaceKind: 'remote',
    online: true,
    canWriteFiles: false,
    readOnlyReason: '远程项目暂不支持写入',
  })
  const data = () => run('main', 'studioCapability.readFile("data/row.json").then(r=>r.content)')
  assert.equal(await data(), '{"n":1}')
  assert.match(
    await run(
      'main',
      'studioCapability.writeFile("data/row.json","bad",{expectedHash:null}).catch(e=>e.message)',
    ),
    /read-only/,
  )
  await run('sidebar', 'studioCapability.setState({selection:{id:"A",title:"Alpha"}})')
  assert.equal(await run('main', 'studioCapability.getState().then(r=>r.state.selection.id)'), 'A')
  await setHome('Remote Cards', 'remote')
  await homeActions('remote')
  await setHome('Remote Cards', 'remote-reset')
  const original = await run('main', 'location.href')
  await s.app.evaluate(() => globalThis.__cclinkSmoke.connection(false))
  await page.getByText(/离线，内容截至/).waitFor()
  await count(2)
  await shot('remote-offline')
  await assert.rejects(
    run('main', 'studioCapability.openFile("data/row.json")'),
    /denied|unavailable/,
  )
  assert(await button('用它工作').isDisabled())
  await assert.rejects(
    run('main', 'studioCapability.sendToWorkAgent({message:"offline"})'),
    /unavailable/,
  )
  assert.equal((await info()).online, false)
  assert.equal(await run('main', 'location.href'), original)
  await assert.rejects(data(), /unavailable/)
  await s.app.evaluate(() => globalThis.__cclinkSmoke.connection(true))
  await button('查看并信任新版').waitFor()
  await count(2)
  await button('用它工作').click()
  await button('信任并更新').waitFor()
  assert.equal(await run('main', 'document.body.innerText'), 'original')
  assert.equal(await data(), '{"n":2}')
  await button('信任并更新').click()
  await check(
    'trusted update',
    async () => (await run('main', 'document.body.innerText')) === 'updated',
  )
  await count(2)
  for (let i = 0; i < 5; i++) {
    await switchTo('beta')
    if (i === 0) await (await sidebarEntry(page, 'Remote Cards')).click()
    await trust().waitFor()
    await count(0)
    await switchTo('alpha')
    await count(2)
    assert.equal(
      await run('main', 'studioCapability.getState().then(r=>r.state.selection.id)'),
      'A',
    )
  }
  await returnHome()
  await tab(first).click()
  await page.getByText('选区 · 第一项').first().waitFor()
  await close()
  await launch()
  await installRemote(false)
  await switchTo('alpha')
  await page.getByText('远程未连接', { exact: true }).first().waitFor()
  await count(0)
  await shot('remote-cold')
  await s.app.evaluate(() => globalThis.__cclinkSmoke.connection(true))
  await button('用它工作').waitFor()
  await count(1)
  await shot('remote-reconnected')
  await tab(first).click()
  await page.getByText('选区 · 第一项').first().waitFor()
  await count(2)
  console.log(
    'Remote trust, native slots, data, read-only, offline, reconnect and project isolation OK',
  )
}
// Mock the two remote session APIs, keeping Studio's real renderer queues, main capability
// workspace, registry, readback, native views and bridge in the loop.
async function sessionSmoke(first) {
  await s.app.evaluate(({ ipcMain, BrowserWindow }) => {
    const smoke = globalThis.__cclinkSmoke
    const cap = smoke.capabilityService
    const target = BrowserWindow.getAllWindows()[0].webContents
    const files = smoke.files
    const sessions = new Map()
    const handle = (name, f) => {
      ipcMain.removeHandler(name)
      ipcMain.handle(name, (_event, ...args) => f(...args))
    }
    const ok = (value) => ({ success: true, value })
    const host = (name, f) =>
      handle('codexhost-workspace:' + name, async (input) => ok(await f(input)))
    const create = async ({ ref, name, capability, text }) => {
      const key = String(sessions.size + 1)
      const id = ref.transport === 'codexhost' ? 'ch1:' + key.padStart(43, 'a') : 'sim-' + key
      const binding = await cap.captureBinding(ref, capability)
      const session = {
        id,
        name: name || id,
        title: name || id,
        serverId: ref.endpointId,
        machineId: ref.endpointId,
        workspaceId: ref.workspaceId,
        workspacePath: ref.path,
        status: 'idle',
        harness: 'codex',
        origin: 'studio',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messageCount: 0,
        contextUsage: 0,
      }
      sessions.set(id, { session, ref, turns: [], messages: [] })
      const receipt = text ? await send({ sessionId: id, text, capability }) : {}
      await binding.commit(id)
      return { ...session, ...receipt }
    }
    const send = async ({ sessionId, text, content, capability, submissionId }) => {
      const { ref, messages, turns } = sessions.get(sessionId)
      const raw = text ?? content
      const wire = await cap.remotePrompt(ref, sessionId, raw, capability)
      const info = JSON.parse(wire.split('[Studio 自定义能力 v1 开始]\n')[1].split('\n')[0])
      const turnId = sessionId + '-' + (turns.length + 1)
      const message = {
        id: turnId,
        type: 'user',
        content: raw,
        timestamp: Math.floor(Date.now() / 1000),
      }
      const event = { type: 'conversation', serverId: ref.endpointId, sessionId, ref }
      if (content)
        target.send('cclink:realtimeEvent', { ...event, submissionId, message, phase: 'started' })
      if (raw.startsWith('【Studio 能力操作 ')) {
        if (info.mode !== 'design') throw Error('wrong operation mode')
        const request = JSON.parse(raw.split('\n').at(-1))
        for (const change of request.changes) {
          const path = ref.path + '/' + request.directory + '/' + change.path
          if (change.content === null) delete files[path]
          else files[path] = change.content
        }
      } else if (info.mode === 'design') {
        files[ref.path + '/' + info.directory + '/main.html'] =
          '<body>Designed ' + info.capabilityId + '</body>'
      } else {
        files[ref.path + '/data/' + info.capabilityId + '/row.json'] = '{"n":3}'
      }
      messages.push(message)
      turns.push({
        id: turnId,
        state: 'completed',
        items: [{ id: turnId, kind: 'user', text: raw }],
      })
      if (content) target.send('cclink:realtimeEvent', { ...event, phase: 'completed' })
      cap.remoteChanged((r) => r.endpointId === ref.endpointId)
      return { turnId, success: true }
    }
    const list = (ref) =>
      [...sessions.values()]
        .filter((v) => v.ref.endpointId === ref.endpointId)
        .map((v) => v.session)
    host('list-sessions', ({ ref }) => ({
      machineName: 'Sim',
      link: 'online',
      chatEnabled: !smoke.disabled,
      sessions: list(ref),
    }))
    host('create-session', create)
    host('read-session', ({ sessionId }) => {
      const { session, turns } = sessions.get(sessionId)
      return { session, turns, interactions: [], epoch: 'sim', link: 'online' }
    })
    host('send-message', send)
    handle('cclink:listSessions', list)
    handle('cclink:createSession', create)
    handle('cclink:sendAgentMessage', send)
    handle('cclink:listMessages', (id) => sessions.get(id)?.messages ?? [])
    const workspace = { id: 'opaque', path: '/simulated', name: 'delta', serverId: 'delta' }
    const server = {
      id: 'delta',
      name: 'Sim',
      status: 'online',
      hostname: 'delta',
      os: 'Linux',
      agentVersion: '0.8.41',
      lastSeen: Date.now(),
      workspaces: [workspace],
    }
    smoke.cclinkRemote.status = { state: 'online' }
    smoke.cclinkRemote.servers.set('delta', server)
    handle('cclink:connectRealtime', () => ({ state: 'online' }))
    handle('cclink:getRealtimeStatus', () => ({ state: 'online' }))
    handle('cclink:openWorkspace', () => workspace)
    handle('cclink:listServers', () => [server])
    handle('remote:getStatus', async (ref) => ({
      ...(await smoke.provider.getStatus(ref)),
      compatibility: 'compatible',
    }))
    cap.options.accountId = () => 'sim-user'
    cap.options.provider = (ref) =>
      ref.transport === 'codexhost'
        ? smoke.provider
        : {
            ...smoke.provider,
            treeLimit: 500,
            readDocumentAsset: undefined,
            readFile: async ({ path }) => ({
              success: true,
              file: { complete: true, path, content: files[path] },
            }),
          }
    smoke.login = () => {
      const session = {
        loggedIn: true,
        user: {
          id: 'sim-user',
          nickname: 'Demo',
          avatarUrl: '',
          loginMethod: 'phone',
          lastLoginAt: 1,
          phone: null,
        },
      }
      smoke.cclinkRemote.auth.currentSession = () => session
      target.send('auth:sessionChanged', session)
      target.send('cclink:realtimeStatus', { state: 'online' })
    }
    smoke.disable = () => {
      smoke.disabled = true
      target.send('codexhost-workspace:session-changed', {
        machineId: 'gamma',
        link: 'online',
        sessionIds: 'all',
      })
    }
  })
  for (const ref of projects.slice(2)) {
    const id = ref.endpointId
    if (id === 'delta') await s.app.evaluate(() => globalThis.__cclinkSmoke.login())
    const key = ref.transport + '://' + id + '/opaque'
    await page
      .locator('[data-workspace-key="' + key + '"]')
      .first()
      .click()
    await check(
      'activate ' + id,
      async () =>
        await page.evaluate(
          async (id) =>
            (await window.cclinkStudio.workspaceState.getActivation()).ref.endpointId === id,
          id,
        ),
    )
    const create = await sidebarEntry(page, '新建能力')
    await check('can create ' + id, () => create.isEnabled())
    await create.click()
    await page.locator('.cap-create input:not([type=checkbox])').fill(id)
    await button('创建能力').click()
    await page.locator('.cc-agent[data-mode="design"]').waitFor({ timeout: 15000 })
    const bound = async (mode) =>
      (await api('session', { workspaceRef: ref, id, mode })).conversationId
    await check('design binding', () => bound('design'))
    const design = await bound('design')
    await count(1)
    const html = () => run('main', 'document.body.innerText')
    const original = await html()
    const originalSource = await s.app.evaluate(
      (_electron, id) =>
        globalThis.__cclinkSmoke.files[
          '/simulated/.cclink-studio/capabilities/' + id + '/main.html'
        ],
      id,
    )
    assert.ok(originalSource)
    await check('healthy snapshot', async () =>
      (await api('snapshots', { workspaceRef: ref, id })).some((v) => v.health === 'ready'),
    )
    await button('定制左栏').click()
    const composer = page.locator('.agent-workspace-chat .agent-input:visible').last()
    await check('design draft', async () =>
      (await composerValue(composer, { timeout: 600 })).includes('sidebar.html'),
    )
    await composer.press('Enter')
    await button('信任并更新').waitFor({ timeout: 12000 })
    assert.equal(await html(), original)
    await button('信任并更新').click()
    await check('designed', async () => (await html()) === 'Designed ' + id)
    console.log(id, 'remote design OK')
    await setHome(id, id)
    await openFromHome('data/row.json', id, true)
    await button('用它工作').click()
    await page.locator('.cc-agent[data-mode="work"]').waitFor()
    await check('work ready', () => button('新开会话').isEnabled())
    await returnHome()
    const draft = await run(
      'main',
      'studioCapability.sendToWorkAgent({message:"Update data",submit:true})',
    )
    assert.equal(draft.status, 'drafted')
    await page.locator('.cc-agent[data-mode="work"]').waitFor()
    await check('work draft', async () =>
      (await composerValue(composer, { timeout: 600 })).includes('Update data'),
    )
    await composer.press('Enter')
    await check('work session', () => bound('work'))
    assert.notEqual(await bound('work'), design)
    console.log(id, 'home, file and work session OK')
    await page.locator('.cc-side').getByText('row.json').waitFor({ timeout: 10000 })
    assert.equal(
      await run('main', 'studioCapability.readFile("data/' + id + '/row.json").then(r=>r.content)'),
      '{"n":3}',
    )
    await button('快照与恢复').click()
    await page
      .getByRole('button', { name: /在本机查看上一版/ })
      .first()
      .click()
    await page.getByText(/仅本机预览，远端未改变/).waitFor()
    assert.equal(await html(), original)
    assert.equal((await run('main', 'studioCapability.getInfo()')).canWriteFiles, false)
    await button('返回当前版').click()
    await check('return to current', async () => (await html()) === 'Designed ' + id)
    await button('快照与恢复').click()
    await page
      .getByRole('button', { name: /在本机查看上一版/ })
      .first()
      .click()
    await page.getByText(/仅本机预览，远端未改变/).waitFor()
    console.log(id, 'preview and return OK')
    await button('恢复远端').click()
    await page
      .locator('.cc-operation')
      .filter({ hasText: '已回读远程文件并核验' })
      .waitFor({ timeout: 12000 })
    await page.getByText(/仅本机预览，远端未改变/).waitFor({ state: 'detached' })
    await check('restored current page', async () => (await html()) === original)
    assert.equal(
      await s.app.evaluate(
        (_electron, id) =>
          globalThis.__cclinkSmoke.files[
            '/simulated/.cclink-studio/capabilities/' + id + '/main.html'
          ],
        id,
      ),
      originalSource,
    )
    assert.equal(await bound('design'), design)
    if (id === 'gamma') {
      await s.app.evaluate(() => globalThis.__cclinkSmoke.disable())
      await button('开启远程对话').waitFor({ timeout: 10000 })
      assert.equal(await html(), original)
      await page.locator('.project-sidebar-footer button').filter({ hasText: '项目设置' }).click()
      assert(
        await homeSetting()
          .getByRole('button', { name: /新建能力作首页/ })
          .isDisabled(),
      )
      assert(
        await homeSetting()
          .locator('.cc-home-option')
          .filter({ hasText: 'Remote Cards' })
          .getByRole('button')
          .isEnabled(),
      )
    }
    console.log(
      'Remote ' +
        ref.transport +
        ' create, design, consent, work, data, preview and verified restore OK',
    )
    await tab(first).click()
  }
}

async function close() {
  if (!s?.app) return
  const proc = s.app.process()
  const pids = await s.app.evaluate(({ app }) => app.getAppMetrics().map((m) => m.pid))
  await s.close()
  for (const pid of new Set([proc.pid, ...pids]))
    await check('process exit ' + pid, () => {
      try {
        process.kill(pid, 0)
        return false
      } catch (e) {
        return e.code === 'ESRCH'
      }
    })
}
async function releaseSmoke() {
  const project = join(s.home, 'release-demo')
  const dir = '.cclink-studio/capabilities/release'
  const shots = '.cache/agent-artifacts/release-capability-dev'
  await mkdir(shots, { recursive: true })
  await cp(dir, join(project, dir), { recursive: true })
  await launch()
  await open(project)
  await (await sidebarEntry(page, '发版')).click()
  await trust().waitFor()
  await count(0)
  await page.screenshot({ path: join(shots, 'trust.png') })
  await trust().click()
  await count(1)
  const guest = (code) => run('main', code)
  const shown = (text) =>
    check(text, async () => (await guest('document.body.innerText')).includes(text))
  const capture = async (name) => {
    await delay(300)
    const png = await s.app.evaluate(async ({ webContents, nativeImage }) => {
      const wc = webContents
        .getAllWebContents()
        .find((w) => w.getURL().startsWith('studio-capability:'))
      const image = await wc.capturePage()
      return nativeImage
        .createFromBuffer(image.toPNG())
        .resize({ width: await wc.executeJavaScript('innerWidth') })
        .toPNG()
        .toString('base64')
    })
    await writeFile(join(shots, name + '.png'), Buffer.from(png, 'base64'))
  }
  const click = async (id) => {
    await s.app.evaluate(async ({ webContents }, id) => {
      const wc = webContents
        .getAllWebContents()
        .find((w) => w.getURL().startsWith('studio-capability:'))
      const { x, y, width, height } = await wc.executeJavaScript(
        'document.getElementById("' + id + '").getBoundingClientRect().toJSON()',
      )
      wc.focus()
      for (const type of ['mouseDown', 'mouseUp'])
        wc.sendInputEvent({
          type,
          x: Math.round(x + width / 2),
          y: Math.round(y + height / 2),
          button: 'left',
          clickCount: 1,
        })
    }, id)
  }
  await shown('尚未获取')
  await click('btn-refresh')
  await page
    .getByText(/只运行一次 node scripts/)
    .first()
    .waitFor()
  assert.equal(await guest('document.getElementById("btn-launch").disabled'), true)
  const file = join(project, 'outputs/release-status.json')
  await mkdir(join(project, 'outputs'))
  const data = {
    version: '0.3.71',
    branch: 'main',
    next: '0.3.72',
    phase: 'idle',
    blocked: [],
    steps: Array(6).fill(false),
    commits: ['修复主机互传覆盖与恢复竞态', '更新发版操作说明', '核对远程项目的文件变化'].map(
      (title, i) => ({
        title,
        sha: createHash('sha256').update(title).digest('hex').slice(0, 9),
        time: Date.now() - 60000 * i,
      }),
    ),
  }
  const update = async (patch) => {
    await writeFile(file + '.tmp', JSON.stringify({ ...data, updated: Date.now(), ...patch }))
    await rename(file + '.tmp', file)
  }
  await update({})
  await shown('待发布 3 条提交')
  await guest('document.getElementById("toast").classList.remove("show")')
  await capture('ready')
  await click('btn-opts')
  await guest(
    'document.getElementById("opt-ver").value="0.3.70";document.getElementById("opt-ver").dispatchEvent(new Event("input"))',
  )
  assert.equal(await guest('document.getElementById("btn-launch").disabled'), true)
  await guest(
    'document.getElementById("opt-ver").value="0.4.0";document.getElementById("opt-ver").dispatchEvent(new Event("input"));document.getElementById("opt-note").value="仅模拟，禁止执行"',
  )
  await shown('一键发版 v0.4.0')
  await click('btn-launch')
  await page
    .getByText(/一键发版 v0.4.0.*仅模拟/)
    .first()
    .waitFor()
  await check('two runtime messages', () =>
    s.app.evaluate(() => globalThis.__cclinkSmoke.releaseMessages.length === 2),
  )
  const messages = await s.app.evaluate(() => globalThis.__cclinkSmoke.releaseMessages)
  assert.match(messages[0], /status.mjs refresh/)
  assert.match(messages[1], /一键发版 v0.4.0.*仅模拟/)
  const active = {
    target: '0.4.0',
    steps: [true, true, true, false, false, false],
    current: '123456789',
    repairs: 1,
    phase: 'fix',
  }
  await update(active)
  await shown('自动修复中')
  await guest('document.getElementById("toast").classList.remove("show")')
  await capture('fix')
  await update({ ...active, phase: 'ask' })
  await shown('待你确认')
  await capture('ask')
  await update({ ...active, updated: Date.now() - 181000 })
  await shown('进度已停更')
  assert.equal(await guest('document.querySelectorAll(".pulse,.step.run,.step.fix").length'), 0)
  await capture('stale')
  await update({
    ...active,
    phase: 'done',
    version: '0.4.0',
    next: '0.4.1',
    steps: Array(6).fill(true),
    release: {
      url: 'https://github.com/AwsomeName/cclink-studio/releases/tag/v0.4.0',
      dmg: 'https://github.com/AwsomeName/cclink-studio/releases/download/v0.4.0/cclink-studio-0.4.0-arm64.dmg',
    },
  })
  await shown('已发布内容')
  await shown('复制 DMG 直链')
  await capture('done')
  await update({ branch: 'feature', blocked: ['当前分支不是 main'] })
  await shown('不能发版')
  assert.equal(await guest('document.querySelectorAll(".step.fail").length'), 0)
  await capture('blocked')
  await update({ commits: [] })
  await shown('没有新的待发布提交')
  assert(await guest('document.getElementById("btn-launch").disabled'))
  await update({})
  await shown('待发布 3 条提交')
  await s.app.evaluate(({ BrowserWindow }) => {
    const v = BrowserWindow.getAllWindows()[0].contentView.children.find((v) =>
      v.webContents?.getURL().startsWith('studio-capability:'),
    )
    v.setBounds({ ...v.getBounds(), width: 480 })
  })
  await check('480px', () => guest('innerWidth===480'))
  await capture('ready-480')
  assert(
    await guest(
      'innerWidth===480 && document.body.scrollWidth<=480 && document.querySelector(".main").scrollWidth<=480 && getComputedStyle(document.getElementById("stepper")).gridTemplateColumns.split(" ").length===3',
    ),
  )
  await seedRemote()
  await close()
  await launch()
  await tab(project).waitFor()
  const files = { '/simulated/outputs/release-status.json': await readFile(file, 'utf8') }
  for (const entry of await readdir(dir))
    files['/simulated/' + dir + '/' + entry] = await readFile(join(dir, entry), 'utf8')
  await openRemoteFixture(files)
  await (await sidebarEntry(page, '发版')).click()
  await trust().click()
  await count(1)
  await shown('待发布 3 条提交')
  assert.equal(await guest('studioCapability.getInfo().then(v=>v.workspaceKind)'), 'remote')
  await s.app.evaluate(() => globalThis.__cclinkSmoke.connection(false))
  await page.getByText(/离线，内容截至/).waitFor()
  await guest('read()')
  await shown('远程已断开')
  await shown('修复主机互传覆盖')
  assert(
    await guest(
      'document.getElementById("btn-refresh").disabled && document.getElementById("btn-launch").disabled',
    ),
  )
  await capture('offline')
  await s.app.evaluate(() => globalThis.__cclinkSmoke.connection(true))
  await shown('待发布 3 条提交')
  assert(
    await guest(
      '!document.getElementById("btn-refresh").disabled && !document.getElementById("btn-launch").disabled',
    ),
  )
  console.log('Simulated remote disconnect, retained rows and reconnect OK')
  console.log(
    'Release discovery, trust, both submitted messages, atomic updates, stale, blockers and 480px OK',
  )
}
async function standardSmoke() {
  const first = join(s.home, 'demo'),
    second = join(s.home, 'clone')
  const dir = join(first, '.cclink-studio/capabilities/cards')
  const business = join(first, 'data/cards/row.json')
  await mkdir(join(first, 'data/cards'), { recursive: true })
  await writeFile(business, '{}')
  await writeFile(join(s.home, 'outside'), 'private')
  for (const key of fixtures)
    await copyFile('src/shared/history/fixtures/' + key + '.work.md', join(first, key + '.work.md'))
  await writeFile(
    join(first, 'damaged.work.md'),
    '---\nmode: custom\ncustom: [\n---\nBROKEN_WORK_RAW',
  )
  await launch()
  await open(first)
  await (await sidebarEntry(page, '新建能力')).click()
  await page.locator('.cap-create input:not([type=checkbox])').fill('Cards')
  await button('创建能力').click()
  await page.locator('.cc-agent[data-mode="design"]').waitFor()
  await page.locator('.cc-side .cc-list').getByText('row.json').waitFor()
  await count(1)
  assert.deepEqual((await readdir(dir)).sort(), ['capability.json', 'instructions.md', 'main.html'])
  await check('initial session', () => session('design'))
  const design = await session('design'),
    work = await mode('work')
  assert.notEqual(design, work)
  console.log('1 skeleton, default list and separate conversations OK')
  const main = join(dir, 'main.html'),
    manifest = join(dir, 'capability.json')
  const html =
    '<body>Cards<script>studioCapability.onStateChange(e=>document.body.dataset.selected=e.state.selection?.id)</script>'
  await writeFile(join(dir, 'sidebar.html'), '<body>Side</body>')
  await writeFile(
    manifest,
    JSON.stringify({ ...JSON.parse(await readFile(manifest, 'utf8')), hasSidebar: true }),
  )
  await writeFile(main, html)
  await trust().click()
  await count(2)
  await run('sidebar', 'studioCapability.setState({selection:{id:"one",title:"第一项"}})')
  await check(
    'state event',
    async () => (await run('main', 'document.body.dataset.selected')) === 'one',
  )
  await page.getByText('选区 · 第一项').first().waitFor()
  console.log('2 dual slots and selection OK')
  const result = await run(
    'main',
    '(' +
      (async () => {
        const api = window.studioCapability,
          path = 'data/cards/row.json'
        const { hash } = await api.readFile(path)
        await api.writeFile(path, '{"done":true}', { expectedHash: hash })
        const denied = async (fn) => {
          try {
            await fn()
            return false
          } catch {
            return true
          }
        }
        let blocked = false
        window.addEventListener(
          'securitypolicyviolation',
          (event) => {
            if (event.effectiveDirective === 'connect-src') blocked = true
          },
          { once: true },
        )
        const networkDenied = await denied(() => fetch('https://example.invalid/'))
        await new Promise((resolve) => setTimeout(resolve, 100))
        return [
          (await api.readFile(path)).content,
          await denied(() => api.writeFile(path, 'bad', { expectedHash: hash })),
          await denied(() => api.readFile('../outside')),
          await denied(() => api.readFile('.cclink-studio/capabilities/cards/main.html')),
          await denied(() => api.writeFile('outside.json', 'bad', { expectedHash: null })),
          networkDenied && blocked,
          typeof window.cclinkStudio,
          typeof window.require,
        ]
      }).toString() +
      ')()',
  )
  assert.deepEqual(result, [
    '{"done":true}',
    true,
    true,
    true,
    true,
    true,
    'undefined',
    'undefined',
  ])
  assert.equal(await readFile(business, 'utf8'), result[0])
  const before = await hash(business)
  console.log('3 data CAS, paths, network and preload isolation OK')
  await button('查看源码').click()
  await count(0)
  await page.locator('.cc-dialog header button').click()
  await count(2)
  await (await sidebarEntry(page, 'Cards')).click({ button: 'right' })
  await page.locator('.unified-context-menu').getByText('设为项目首页', { exact: true }).waitFor()
  await page.getByText('重命名能力', { exact: true }).first().waitFor()
  await count(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await count(2)
  const divider = await page.getByRole('separator', { name: '侧栏宽度', exact: true }).boundingBox()
  const x = divider.x + divider.width / 2,
    y = divider.y + divider.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 62, y, { steps: 6 })
  await count(0)
  await page.mouse.up()
  await count(2)
  await resize(1260, 818)
  const aligned = async () => {
    const actual = await views()
    for (const slot of ['main', 'sidebar']) {
      const rect = await page
        .locator(slot === 'main' ? '.cc-main .cc-slot' : '.cc-side .cc-slot')
        .boundingBox()
      const native = actual.find((v) => v.url.endsWith('/' + slot + '.html'))
      const zoom = await s.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.getZoomFactor(),
      )
      if (
        !native ||
        !rect ||
        ['x', 'y', 'width', 'height'].some((k) => Math.abs(native[k] - rect[k] * zoom) > 2)
      )
        return false
    }
    return true
  }
  await check('window resize', aligned)
  for (const factor of [1.1, 1]) {
    await s.app.evaluate(
      ({ BrowserWindow }, v) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(v),
      factor,
    )
    await check('zoom ' + factor, aligned)
  }
  console.log('4 floating surfaces, drag, resize and zoom OK')
  const currentHash = (await api('open')).hash
  await check('dual-slot version marked ready', async () => {
    const { entries } = JSON.parse(
      await readFile(join(s.profile, 'custom-capabilities/registry.json'), 'utf8'),
    )
    return Object.values(entries).some(
      ({ health }) => health?.hash === currentHash && health.status === 'ready',
    )
  })
  await button('使用默认列表').click()
  await button('启用自定义左栏').waitFor()
  await count(1)
  await check('ready snapshot', async () =>
    (await api('snapshots')).some((s) => s.health === 'ready'),
  )
  await writeFile(main, '<body><script>throw Error("PROBE_ERR")</script>')
  await trust().waitFor()
  await count(0)
  assert.equal(await page.getByText(/PROBE_ERR/).count(), 0)
  console.log('5 external edit blocked pending trust OK')
  await trust().click()
  await page
    .locator('.cc-notice')
    .getByText(/PROBE_ERR/)
    .first()
    .waitFor()
  await button('发给定制 Agent 修复').click()
  await check('repair draft', async () =>
    (await composerValue(page.locator('.agent-input:visible').last(), { timeout: 500 })).includes(
      'PROBE_ERR',
    ),
  )
  await button('一键恢复上一版').click()
  await count(2)
  assert.equal(await readFile(main, 'utf8'), html)
  assert.equal(await hash(business), before)
  console.log('6 error, repair draft and restore OK')

  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Smoke',
        '-c',
        'user.email=smoke@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      {
        cwd: first,
        encoding: 'utf8',
        env: { ...process.env, HOME: s.home, GIT_CONFIG_NOSYSTEM: '1' },
      },
    )
  git('init', '-q')
  git('add', '.cclink-studio/capabilities/cards')
  git('commit', '-qm', 'Portable definition')
  assert.equal(git('ls-files').trim().split('\n').length, 4)
  git('clone', '--no-local', '--quiet', '.', second)
  await open(second)
  await setHome('Cards', 'clone', true)
  assert.equal(await session('design'), null)
  await homeMenu('恢复默认首页')
  await (await sidebarEntry(page, 'Cards')).click()
  await count(2)
  assert.equal(
    await run('main', '(async()=> (await studioCapability.getState()).state.selection??null)()'),
    null,
  )
  assert.notEqual(await mode('work'), work)
  assert.notEqual(await mode('design'), design)
  await run('sidebar', 'studioCapability.setState({selection:{id:"two",title:"第二项"}})')
  await tab(first).click()
  project = first
  await page.getByText('选区 · 第一项').first().waitFor()
  await count(2)
  assert.equal(await session('work'), work)
  assert.equal(await session('design'), design)
  console.log('7 Git clone, fresh trust and project isolation OK')
  await (await sidebarEntry(page, '文件')).click()
  await setHome('Cards', 'local')
  await count(1)
  await run('main', 'window.homeMarker="same-instance"')
  await openFromHome('data/cards/row.json', 'local')
  await button('用它工作').click()
  await page.locator('.cc-agent[data-mode="work"]').waitFor()
  await count(2)
  assert.equal(await run('main', 'window.homeMarker'), 'same-instance')
  await returnHome()
  assert.equal(await run('main', 'window.homeMarker'), 'same-instance')
  await homeActions('local')
  await setHome('Cards', 'local-reset')
  const beforeEdit = await run('main', 'document.body.innerText')
  await writeFile(main, '<body>untrusted replacement</body>')
  await button('查看并信任新版').waitFor()
  assert.equal(await run('main', 'document.body.innerText'), beforeEdit)
  assert.equal(await run('main', 'window.homeMarker'), 'same-instance')
  await shot('local-trusted-previous')
  await rm(main)
  await page
    .getByText(/暂显示默认首页。首页设置已保留/)
    .first()
    .waitFor()
  await shot('local-missing')
  await writeFile(main, html)
  await button('用它工作').waitFor()
  await count(2)
  await tab(second).click()
  await check(
    'isolated second project',
    async () =>
      await page.evaluate(async () => {
        const { ref } = await window.cclinkStudio.workspaceState.getActivation()
        return (
          ref.kind === 'local' &&
          ref.path.endsWith('/clone') &&
          (await window.cclinkStudio.customCapability.home({ workspaceRef: ref })) === null
        )
      }),
  )
  await tab(first).click()
  await button('用它工作').waitFor()
  await seedRemote()
  await close()
  await launchWithHomeProbe()
  await tab(first).waitFor()
  await button('用它工作').waitFor()
  await shot('local-restart')
  await button('用它工作').click()
  await check('restored active tab', () => page.locator('.cc-main').isVisible())
  await page.getByText('选区 · 第一项').first().waitFor()
  assert.equal(await mode('work'), work)
  assert.equal(await mode('design'), design)
  console.log('8 restart and both conversation IDs OK')
  await (await sidebarEntry(page, '文件')).click()
  for (const key of fixtures) {
    const filename = key + '.work.md',
      path = join(first, filename)
    const original = await hash(path)
    await page.locator('.file-tree-item.file').filter({ hasText: filename }).first().click()
    const legacy = page.locator('.history-view:visible')
    await legacy.getByText('查看原文').click()
    const expected = await readFile(path, 'utf8')
    await check(
      'raw content of ' + filename,
      async () => (await legacy.locator('pre').textContent()) === expected,
    )
    assert.equal(await hash(path), original)
  }
  await page.locator('.file-tree-item.file').filter({ hasText: 'damaged.work.md' }).first().click()
  await page
    .locator('.history-view pre:visible')
    .filter({ hasText: 'BROKEN_WORK_RAW' })
    .first()
    .waitFor()
  console.log('9 four historical files, raw Markdown, source hashes and damaged file fallback OK')
  await (await sidebarEntry(page, 'Cards')).click()
  await count(2)
  await remoteSmoke(first)
  await sessionSmoke(first)
  const exitFile = join(root, 'exit.json')
  await s.app.evaluate(({ app, webContents }, path) => {
    const views = globalThis.__cclinkSmoke.capabilityViews
    const closed = []
    for (const item of views.instances.values()) {
      for (const [obj, method] of [
        [item, 'sourceWatch'],
        [item.dataWatch, 'stop'],
      ]) {
        const original = obj[method].bind(obj)
        obj[method] = () => {
          closed.push(method)
          return original()
        }
      }
    }
    // Studio prevents will-quit while it awaits shutdownRuntime; measure at actual exit.
    app.once('quit', () => {
      const remaining = webContents
        .getAllWebContents()
        .filter((w) => w.getURL().startsWith('studio-capability:')).length
      process
        .getBuiltinModule('fs')
        .writeFileSync(path, JSON.stringify({ remaining, slots: views.instances.size, closed }))
    })
  }, exitFile)
  await close()
  const exit = JSON.parse(await readFile(exitFile, 'utf8'))
  assert.equal(exit.remaining, 0, JSON.stringify(exit))
  assert.equal(exit.slots, 0)
  assert(exit.closed.includes('sourceWatch') && exit.closed.includes('stop'))
}
try {
  s = await makeHome(root, 'home', { browserAutomationMode: 'legacy-cdp' })
  if (process.argv.includes('--release')) await releaseSmoke()
  else await standardSmoke()
} catch (e) {
  console.error(e)
  if (s?.app && page) {
    await shot('failure').catch(() => {})
    console.error(
      JSON.stringify(
        await s.app
          .evaluate(({ webContents }) => {
            const manager = globalThis.__cclinkSmoke?.capabilityViews
            return {
              views: webContents
                .getAllWebContents()
                .filter((w) => w.getURL().startsWith('studio-capability:'))
                .map((w) => w.getURL()),
              slots: [...(manager?.instances.values() ?? [])].map((i) => ({
                status: i.status,
                rects: [...i.rects],
                generation: i.generation,
              })),
            }
          })
          .catch(() => null),
      ),
    )
    console.error(
      await views().catch(() => null),
      JSON.stringify(
        await page
          .evaluate(() => ({
            hidden: document.hidden,
            classes: document.body.className,
            slots: Array.from(document.querySelectorAll('.cc-slot')).map((el) => {
              const r = el.getBoundingClientRect()
              return {
                rect: r.toJSON(),
                top: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.className,
              }
            }),
          }))
          .catch(() => null),
      ),
    )
  }
  console.error(
    (
      await page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(-1250),
  )
  throw e
} finally {
  try {
    await close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
  assert(!existsSync(root))
}
console.log('10 exit cleanup, watchers, processes and isolated home OK')
