// Only copied to the isolated smoke app. The test window has no user data or external navigation.
/* eslint-disable @typescript-eslint/no-require-imports -- Electron loads the fixture before ready. */
const { app, BrowserWindow, session, webContents } = require('electron')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const { connect } = require('node:tls')
const { createServer } = require('node:http')
const { setTimeout: wait } = require('node:timers/promises')
const fs = require('node:fs')
const profile = __dirname + '/profile'
fs.mkdirSync(profile)
for (const k of ['userData', 'sessionData', 'downloads', 'crashDumps']) app.setPath(k, profile)
app.setAppLogsPath(profile)
const f = require('./fixture.cjs')
f.configureAppCommandLine(app)
async function main() {
  await app.whenReady()
  app.dock?.hide()
  const html = createServer((_, res) =>
    res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end(
        '<h1>STAGE_A</h1><button id="test" onclick="document.querySelector(\'h1\').innerText=\'STAGE_B\'">test</button>',
      ),
  )
  html.listen(0, '127.0.0.1')
  await once(html, 'listening')
  const win = new BrowserWindow({
    width: 900,
    height: 560,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  await win.loadURL('about:blank')
  const tabId = 'A',
    profileId = 'test-A',
    workspaceKey = 'remote:codexhost:fixture',
    url = 'http://127.0.0.1:' + html.address().port + '/test'
  session
    .fromPartition(f.browserProfilePartition(profileId))
    .webRequest.onBeforeRequest((d, cb) => cb({ cancel: d.url !== url }))
  const m = new f.BrowserManager(win, { zoomMode: 'manual' }),
    tasks = new f.BrowserTaskRuntime(win)
  const rt = {
    browserManager: m,
    browserTaskRuntime: tasks,
    capabilities: new f.RuntimeCapabilityRegistry(),
    browserDownloadStore: new f.BrowserDownloadStore(win),
  }
  m.attachTaskRuntime(tasks)
  m.attachDownloads(rt.browserDownloadStore, tasks)
  m.reconcileViews({ workspaceKey, views: [{ tabId, profileId }], activeTabId: null })
  m.updateBounds({ x: 0, y: 0, width: 800, height: 400 })
  await m.createView(tabId, url, { workspaceKey, profileId })
  await m.navigate(tabId, url)
  m.setRendererProjectionActive(tabId)
  await f.startBrowserAutomation(rt)
  assert.ok(rt.playwrightBridge?.availableOnDemand)
  const tools = new f.McpToolHost({
    needsConfirmation: () => true,
    requestConfirmation: async (name) => ['browser_extract', 'browser_click'].includes(name),
  })
  tools.registerModule(new f.BrowserToolModule(rt.playwrightBridge, tasks, m))
  const port = await tools.start()
  const socket = connect({
    ...JSON.parse(fs.readFileSync(__dirname + '/fixture-tls.json')),
    host: '127.0.0.1',
    servername: 'localhost',
    port: Number(process.env.LAB_PORT),
    minVersion: 'TLSv1.3',
  })
  await once(socket, 'secureConnect')
  assert.ok(socket.authorized)
  const link = new f.Link(socket)
  link.authorize()
  let grant
  const denied = { ok: false, text: 'not_granted' }
  link.handle = async ({ op, call }) => {
    if (op !== 'web' || !grant) return denied
    try {
      return { ok: true, text: await grant.call(call) }
    } catch {
      return denied
    }
  }
  link.closed = () => grant?.release(false)
  const conversationId = await link.call({ op: 'new' })
  async function settle() {
    for (let i = 0; i < 100; i++) {
      await wait(100)
      const result = await link.call({ op: 'snapshot' })
      if (result) return result
    }
    throw Error('Turn did not finish')
  }
  function mount(turnId, dropDuringRead = false) {
    const task = tasks.startTask({
      tabId,
      goal: 'test page',
      correlation: {
        workspaceKey,
        conversationId,
        agentRunId: turnId,
        profileId,
        agentSessionRef: 'fixture',
      },
    })
    const token = tools.createToolSession({
      conversationId,
      agentRunId: turnId,
      workspaceKey,
      trustedWorkspace: { kind: 'remote', workspaceKey },
    })
    const controller = new AbortController()
    const identity = m.getViewRuntimeIdentity(tabId)
    let ref
    const call = f.bindWebTabTurn({
      threadId: conversationId,
      turnId,
      mode: 'operate',
      signal: controller.signal,
      isCurrent: () =>
        !socket.destroyed &&
        tasks.getTask(task.id)?.status === 'running' &&
        m.getViewWorkspaceKey(tabId) === workspaceKey &&
        m.getViewProfileId(tabId) === profileId &&
        m.getViewRuntimeIdentity(tabId)?.webContentsId === identity.webContentsId &&
        webContents.fromId(identity.webContentsId)?.getURL() === url,
      execute: async (op) => {
        if (op.name === 'browser_click') assert.equal(op.arguments.ref, ref)
        ref = undefined
        const response = await fetch('http://127.0.0.1:' + port + '/mcp?session=' + token, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: op.name,
              arguments: { selector: op.name === 'browser_extract' ? 'h1' : '#test' },
            },
          }),
        })
        const { result, error } = await response.json()
        assert.ok(!error && !result.isError)
        if (op.name === 'browser_click') return 'clicked'
        const stage = result.content[0].text.match(/STAGE_[AB]/)?.[0]
        assert.ok(stage)
        if (dropDuringRead) link.close()
        ref = randomUUID()
        return stage + ' ref=' + ref
      },
    })
    return {
      task,
      call,
      release(finished) {
        controller.abort()
        tools.releaseToolSession(token)
        if (finished) tasks.finishTask(task.id)
        else tasks.cancelTask(task.id)
        grant = undefined
      },
    }
  }
  await link.call({ op: 'text' })
  assert.deepEqual(await settle(), [])
  console.log('PASS text-only first turn')
  grant = mount(await link.call({ op: 'attached' }))
  const { task } = grant
  assert.deepEqual(await settle(), [
    ['browser_extract', 'completed'],
    ['browser_click', 'completed'],
    ['browser_extract', 'completed'],
  ])
  grant.release(true)
  console.log('PASS same thread, read A → click → read B over authenticated Link')
  await link.call({ op: 'revoked' })
  assert.deepEqual(await settle(), [['browser_extract', 'failed']])
  assert.deepEqual(
    tasks.listActionLogs(task.id).map((x) => x.action + '-' + x.status),
    ['extract-succeeded', 'click-succeeded', 'extract-succeeded'],
  )
  console.log('PASS next turn refused, no fourth action')
  grant = mount(await link.call({ op: 'disconnect' }), true)
  const finalTask = grant.task
  const closed = once(socket, 'close')
  await Promise.race([closed, settle().then(() => assert.fail('unexpected completion'))]).catch(
    (error) => {
      if (!socket.destroyed) throw error
    },
  )
  await closed
  assert.deepEqual(
    tasks.listActionLogs(finalTask.id).map((x) => x.status),
    ['succeeded'],
  )
  assert.equal(tasks.getTask(finalTask.id).status, 'cancelled')
  assert.equal(grant, undefined)
  console.log('PASS disconnect cancels the active test grant')
  await tools.stop()
  await f.stopBrowserAutomation(rt)
  html.close()
}
main()
  .then(() => app.exit(0))
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
