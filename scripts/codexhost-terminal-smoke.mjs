// Real Studio + original CodexHost. Disposable profiles only, no login or model turn.
import { selectCapability } from './sidebar-entry-lib.mjs'
import { once } from 'node:events'
import WebSocket from 'ws'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, realpath, writeFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
import { startSmokeHost, endSmokeProcesses } from './codexhost-smoke-processes.mjs'
import { rememberOfflineProject } from './smoke-workspace-profile.mjs'
import { createFromTabMenu } from './tab-create-menu.mjs'
import { writeAndObserve } from './terminal-smoke-pty.mjs'

const directory = await realpath(await mkdtemp(join(tmpdir(), 'studio-host-terminal-')))
console.log('Isolated terminal smoke', directory)
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT = String(44000 + Math.floor(Math.random() * 1000))
const studio = createDevelopmentSmoke(import.meta.url, {
  directory,
  scenario: 'codexhost-terminal',
})
const profile = join(directory, 'user-data')
const cwd = join(directory, 'Demo A')
const other = join(directory, 'Demo B')
const codex = join(directory, '.codex')
let page, viewer
try {
  for (const p of [cwd, other, codex, join(profile, 'codexhost')])
    await mkdir(p, { recursive: true })
  await writeFile(
    join(codex, 'config.toml'),
    `model="gpt-5.4"
model_provider="lab"
approval_policy="on-request"
sandbox_mode="read-only"
[model_providers.lab]
name="lab"
base_url="http://127.0.0.1:1/v1"
wire_api="responses"
requires_openai_auth=false
supports_websockets=false
`,
  )
  const { origin, token } = await startSmokeHost(directory, {
    cwd: directory,
    env: {
      HOME: directory,
      PATH: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin:' + process.env.PATH,
      USER: process.env.USER,
      TMPDIR: directory,
      CODEX_HOME: codex,
      ZDOTDIR: directory,
      HISTFILE: '/dev/null',
      LANG: 'en_US.UTF-8',
    },
  })
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
  const id = randomUUID()
  const rpc = async (method, args) => {
    const response = await fetch(origin + '/api/' + method, {
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      method: 'POST',
      redirect: 'error',
      body: JSON.stringify({
        type: 'client-request',
        method,
        rpcId: randomUUID(),
        payload: { args },
      }),
      signal: AbortSignal.timeout(8000),
    })
    const { result } = await response.json()
    assert(result?.ok, method + ' failed')
    return result.value
  }
  const drafts = async () =>
    (await rpc('session/list', { request: { limit: 50 } })).items.filter((row) =>
      row.sessionId.startsWith('draft-'),
    )
  await writeFile(
    join(profile, 'codexhost', 'connections.json'),
    JSON.stringify({
      schemaVersion: 1,
      connections: [{ id, name: 'Test Mac', origin, token, addedAt: Date.now() }],
    }),
    { mode: 0o600 },
  )
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({ componentSetupPageSeenVersion: 99, startupWorkspaceTarget: 'unfiled' }),
  )
  const app = await studio.launch()
  page = app.page
  page.setDefaultTimeout(16000)
  page.on('pageerror', (e) => console.log('renderer exception', e.name, e.message.slice(0, 135)))
  const startup = page.getByRole('button', { name: '关闭首次使用', exact: true }).first()
  if (await startup.isVisible()) await startup.click()
  const openProject = async (path) => {
    const ref = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: id,
      workspaceId: path,
      path,
      endpointName: 'Test Mac',
    }
    await rememberOfflineProject(page, ref)
    await page.evaluate(async (ref) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef(ref, { confirmedRemote: true })
    }, ref)
  }
  await openProject(cwd)
  await page.locator('.cap-select-btn').waitFor()
  async function waitForState(check, arg) {
    const deadline = Date.now() + 16000
    do {
      if (await page.evaluate(check, arg)) return
      await wait(50)
    } while (Date.now() < deadline)
    throw Error('Timed out waiting for ' + check)
  }
  await waitForState(async () => {
    const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
    return useWorkspaceStore.getState().remoteStatus?.capabilities?.shell?.pty
  })
  assert.equal((await drafts()).length, 0)
  const ready = async (previousId) => {
    await waitForState(async (previousId) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const terminal = useTabStore.getState().getActiveTab()?.terminal
      return terminal?.status === 'running' && terminal.sessionId !== previousId
    }, previousId)
    await page.locator('.codexhost-terminal-access[data-access=writable]').waitFor()
    assert.match(await page.locator('.codexhost-terminal-host').innerText(), /Test Mac/)
    assert.equal(await page.locator('.codexhost-terminal-path').innerText(), cwd)
    return page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const tab = useTabStore.getState().getActiveTab()
      return { id: tab.terminal.sessionId, tabId: tab.id }
    })
  }
  await selectCapability(page, '终端')
  const first = await ready()
  console.log('PASS sidebar opens CodexHost terminal')
  await page.locator('.xterm-screen').click()
  await page.keyboard.type("printf 'UI=%s\\n' READY")
  await page.keyboard.press('Enter')
  await waitForState(async (id) => {
    const { useTerminalStore } = await import('/src/stores/terminal-store.ts')
    return useTerminalStore
      .getState()
      .outputBySessionId[id]?.some((l) => l.text.includes('UI=READY'))
  }, first.id)
  await writeAndObserve(page, first.id, 'pwd\r', cwd)
  await writeAndObserve(
    page,
    first.id,
    'export STUDIO_MARK=alpha; printf \'SET:%s\\n\' "$STUDIO_MARK"\r',
    'SET:alpha',
  )
  console.log('PASS actual xterm input and project working directory')
  await writeAndObserve(
    page,
    first.id,
    "export PRE_PID=$$; printf 'START:%s\\n' pid\r",
    'START:pid',
  )
  await app.fixture('scenario:disconnect', id)
  await page.locator('.codexhost-terminal-access[data-access=reconnecting]').waitFor()
  const blocked = await page.evaluate(
    (id) =>
      window.cclinkStudio.terminal.writePty({ terminalSessionId: id, data: 'export REPLAY=1\r' }),
    first.id,
  )
  assert.equal(blocked.success, false)
  assert.equal((await ready()).id, first.id)
  await writeAndObserve(
    page,
    first.id,
    'test "$PRE_PID" = "$$" && printf \'SAME:%s\\n\' "${REPLAY:-none}"\r',
    'SAME:none',
  )
  console.log('PASS reconnect to same PID, no replay')
  await createFromTabMenu(page, '终端')
  const second = await ready(first.id)
  assert.notEqual(first.id, second.id)
  await writeAndObserve(
    page,
    second.id,
    'printf \'OTHER:%s\\n\' "${STUDIO_MARK:-empty}"\r',
    'OTHER:empty',
  )
  assert.equal((await drafts()).length, 2)
  await openProject(other)
  const wrong = await page.evaluate(
    (id) => window.cclinkStudio.terminal.writePty({ terminalSessionId: id, data: 'pwd\r' }),
    first.id,
  )
  assert.equal(wrong.success, false)
  assert.equal(
    (
      await page.evaluate(
        (id) =>
          window.cclinkStudio.terminal.resizePty({
            terminalSessionId: id,
            size: { columns: 92, rows: 32 },
          }),
        first.id,
      )
    ).success,
    false,
  )
  assert.equal(
    (await page.evaluate((id) => window.cclinkStudio.terminal.terminatePty(id), first.id)).success,
    false,
  )
  await openProject(cwd)
  await page.evaluate(async (id) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    useTabStore.getState().activateTab(id)
  }, first.tabId)
  assert.equal((await ready()).id, first.id)
  await writeAndObserve(page, first.id, 'printf \'BACK:%s\\n\' "$STUDIO_MARK"\r', 'BACK:alpha')
  console.log('PASS menu, isolated shells, workspace switch and return')
  async function closeTab(tabId, choice) {
    await app.fixture('scenario:confirm', choice)
    const removed = await page.evaluate(async (id) => {
      const { closeTabWithDraftPolicy } = await import('/src/utils/close-tab.ts')
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      return (
        (await closeTabWithDraftPolicy(id)) && !useTabStore.getState().tabs.some((t) => t.id === id)
      )
    }, tabId)
    assert.equal(removed, true)
  }
  await closeTab(second.tabId, '终止并关闭')
  const exited = await page.evaluate(
    (id) => window.cclinkStudio.terminal.writePty({ terminalSessionId: id, data: 'exit 7\r' }),
    first.id,
  )
  assert(exited.success, exited.error)
  await page.locator('.codexhost-terminal-access[data-access=exited]').waitFor()
  for (let i = 0; i < 50 && (await drafts()).length; i++) await wait(100)
  assert.equal((await drafts()).length, 0)
  assert.equal(
    await page.evaluate(
      async (id) =>
        (await window.cclinkStudio.terminal.listSessions()).find((s) => s.sessionId === id)
          ?.exitCode,
      first.id,
    ),
    7,
  )
  console.log('PASS close, exit, retained tab and terminal draft cleanup')
  async function pendingTab() {
    await app.fixture('scenario:hold-environment')
    await selectCapability(page, '终端')
    await app.fixture('scenario:environment-pending')
    assert.equal((await drafts()).length, 1)
    return page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      return useTabStore.getState().getActiveTab().id
    })
  }
  await closeTab(await pendingTab(), '终止并关闭')
  assert.equal((await drafts()).length, 0)
  console.log('PASS closing during startup cleans up the original draft')
  const failedTab = await pendingTab()
  const activate = (tabId) =>
    page.evaluate(async (id) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      useTabStore.getState().activateTab(id)
    }, tabId)
  await activate(first.tabId)
  await page.locator('.codexhost-terminal-access[data-access=exited]').waitFor()
  await app.fixture('scenario:fail-environment')
  await waitForState(async (id) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    return useTabStore.getState().tabs.find((tab) => tab.id === id)?.terminal?.status === 'error'
  }, failedTab)
  await activate(failedTab)
  await page.locator('.codexhost-terminal-access[data-access=error]').waitFor()
  assert.equal((await drafts()).length, 0)
  console.log('PASS background startup failure reaches the original tab and stays final')
  await selectCapability(page, '终端')
  const third = await ready()
  const [{ sessionId }] = await drafts()
  const [{ id: terminalId }] = await rpc('terminal/list', { sessionId })
  viewer = new WebSocket(origin.replace('http', 'ws') + '/api/remote.mux', {
    headers: { Authorization: 'Bearer ' + token },
  })
  await once(viewer, 'open', { signal: AbortSignal.timeout(8000) })
  viewer.send(
    JSON.stringify({
      type: 'open',
      streamId: randomUUID(),
      endpoint: 'terminal/attach',
      payload: { args: { agentId: sessionId, id: terminalId } },
    }),
  )
  await page.locator('.codexhost-terminal-access[data-access=readonly]').waitFor()
  assert.equal(
    (
      await page.evaluate(
        (id) => window.cclinkStudio.terminal.writePty({ terminalSessionId: id, data: 'exit\r' }),
        third.id,
      )
    ).success,
    false,
  )
  await closeTab(third.tabId, '关闭视图')
  assert.equal((await rpc('terminal/list', { sessionId }))[0]?.state, 'running')
  const history = await page.evaluate(async (id) => {
    const sessions = await window.cclinkStudio.terminal.listSessions()
    const record = sessions.find((session) => session.sessionId === id)
    return (
      record && {
        attachable: record.attachable,
        detached: record.detached,
        exitedAt: record.exitedAt,
        detail: record.errorMessage,
      }
    )
  }, third.id)
  assert.equal(history?.attachable, false)
  assert.equal(history.detached, true)
  assert.equal(history.exitedAt, undefined)
  assert.doesNotMatch(history.detail ?? '', /已请求终止|进程已结束/)
  await rpc('terminal/close', { agentId: sessionId, id: terminalId })
  console.log('PASS second viewer owns input, closing readonly view preserves shell')
} catch (error) {
  if (page)
    console.log(
      await page
        .evaluate(async () => {
          const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
          const { useTabStore } = await import('/src/stores/tab-store.ts')
          const state = useWorkspaceStore.getState()
          const sessions = await window.cclinkStudio.terminal.listSessions()
          return {
            sessions: sessions.map((s) => [s.status, s.errorMessage]),
            capability: state.remoteStatus?.capabilities?.shell,
            host: state.remoteStatus?.state,
            tabs: useTabStore.getState().tabs.map((t) => t.terminal?.status),
            terminal: document.querySelector('.terminal-page-bar')?.innerText,
          }
        })
        .catch(() => null),
    )
  throw error
} finally {
  try {
    await studio.stop()
  } finally {
    viewer?.terminate()

    await endSmokeProcesses(directory)
    await wait(1200)
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
    await assert.rejects(stat(directory), { code: 'ENOENT' })
  }
}
