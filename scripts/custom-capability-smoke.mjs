// ADR 0103. Real isolated WebContentsViews and disk, no model traffic or network Git remote.
import { composerValue } from './lib/agent-composer.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFile,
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
    ({ webContents }, { slot, code }) => {
      const wc = webContents
        .getAllWebContents()
        .find(
          (w) =>
            w.getURL().startsWith('studio-capability:') &&
            w.getURL().endsWith('/' + slot + '.html'),
        )
      if (!wc) throw Error('missing ' + slot)
      return wc.executeJavaScript(code)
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
      bridge.runtime.sendMessage = async (_text, conversationId, options) =>
        bridge.handleRuntimeEvent({
          conversationId,
          runId: options.runId,
          type: 'complete',
          data: { result: 'ok' },
        })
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
async function remoteSmoke(first) {
  await s.app.evaluate(() => {
    const smoke = globalThis.__cclinkSmoke
    const dir = '/simulated/.cclink-studio/capabilities/cards/'
    const files = {
      [dir + 'capability.json']: JSON.stringify({
        schemaVersion: 1,
        id: 'cards',
        name: 'Remote Cards',
        createdAt: new Date().toISOString(),
        hasSidebar: true,
        data: [{ path: 'data/*.json', access: 'readwrite', list: true }],
      }),
      [dir + 'instructions.md']: 'Read rows',
      [dir + 'main.html']: '<body>original</body>',
      [dir + 'sidebar.html']: '<body>sidebar</body>',
      '/simulated/data/row.json': '{"n":1}',
    }
    let online = true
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
  })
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
  const create = await sidebarEntry(page, '新建能力')
  assert(await create.isDisabled())
  assert.equal(await create.getAttribute('title'), '当前连接没有可用的远端 Agent，无法新建能力')
  assert(await (await sidebarEntry(page, 'App 开发')).isDisabled())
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
  const original = await run('main', 'location.href')
  await s.app.evaluate(() => globalThis.__cclinkSmoke.connection(false))
  await page.getByText(/离线，内容截至/).waitFor()
  assert.equal((await info()).online, false)
  assert.equal(await run('main', 'location.href'), original)
  await assert.rejects(data(), /unavailable/)
  await s.app.evaluate(() => globalThis.__cclinkSmoke.connection(true))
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
      const id = 'sim-' + (sessions.size + 1)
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
      target.send('auth:sessionChanged', {
        loggedIn: true,
        user: {
          id: 'sim-user',
          nickname: 'Demo',
          avatarUrl: '',
          loginMethod: 'phone',
          lastLoginAt: 1,
          phone: null,
        },
      })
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
    await button('工作模式').click()
    await page.locator('.cc-agent[data-mode="work"]').waitFor()
    await check('work ready', () => button('新开会话').isEnabled())
    const draft = await run(
      'main',
      'studioCapability.sendToWorkAgent({message:"Update data",submit:true})',
    )
    assert.equal(draft.status, 'drafted')
    await check('work draft', async () =>
      (await composerValue(composer, { timeout: 600 })).includes('Update data'),
    )
    await composer.press('Enter')
    await check('work session', () => bound('work'))
    assert.notEqual(await bound('work'), design)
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
    await button('恢复远端').click()
    await page.getByText(/已完成 · 已恢复远端/).waitFor({ timeout: 12000 })
    assert.equal(await html(), original)
    assert.equal(await bound('design'), design)
    if (id === 'gamma') {
      await s.app.evaluate(() => globalThis.__cclinkSmoke.disable())
      await button('开启远程对话').waitFor({ timeout: 10000 })
      assert.equal(await html(), original)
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
try {
  s = await makeHome(root, 'home', { browserAutomationMode: 'legacy-cdp' })
  const first = join(s.home, 'demo'),
    second = join(s.home, 'clone')
  const dir = join(first, '.cclink-studio/capabilities/cards')
  const business = join(first, 'data/cards/row.json')
  await mkdir(join(first, 'data/cards'), { recursive: true })
  await writeFile(business, '{}')
  await writeFile(join(s.home, 'outside'), 'private')
  for (const key of fixtures)
    await copyFile(
      'src/shared/work-task/fixtures/' + key + '.work.md',
      join(first, key + '.work.md'),
    )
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
  await (await sidebarEntry(page, 'Cards')).click()
  await trust().waitFor()
  await count(0)
  assert.equal(await session('design'), null)
  await trust().click()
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
  await seedRemote()
  await close()
  await launch()
  await tab(first).waitFor()
  await check('restored active tab', () => page.locator('.cc-main').isVisible())
  await page.getByText('选区 · 第一项').first().waitFor()
  assert.equal(await mode('work'), work)
  assert.equal(await mode('design'), design)
  console.log('8 restart and both conversation IDs OK')
  await (await sidebarEntry(page, '文件')).click()
  for (const key of fixtures) {
    const filename = key + '.work.md',
      path = join(first, filename),
      dest = join(first, key + '.md')
    const original = await hash(path)
    await page.locator('.file-tree-item.file').filter({ hasText: filename }).first().click()
    const legacy = page.locator('.work-task-broken:visible')
    await legacy.getByText('旧版自定义工作，仅供查看').waitFor()
    assert.equal(await legacy.locator('button').count(), 2)
    const report = await legacy.locator('pre').textContent()
    assert.match(report, /^# /)
    await s.app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, dest)
    await legacy.getByText('导出 Markdown').click()
    await legacy.getByText('已导出 Markdown').waitFor()
    assert.equal(await readFile(dest, 'utf8'), report + '\n')
    await legacy.getByText('以 Markdown 打开').click()
    await legacy.waitFor({ state: 'hidden' })
    assert.equal(await hash(path), original)
  }
  await page.locator('.file-tree-item.file').filter({ hasText: 'damaged.work.md' }).first().click()
  await page
    .locator('.ProseMirror:visible, .cm-content:visible')
    .filter({ hasText: 'BROKEN_WORK_RAW' })
    .first()
    .waitFor()
  console.log('9 four historical files, export, source hashes and damaged file fallback OK')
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
} catch (e) {
  if (s?.app && page) {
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
