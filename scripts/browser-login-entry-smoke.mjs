// Isolated Electron and synthetic local login. --real-codex explicitly uses the installed Codex through Studio.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
import { tmpdir } from 'node:os'
import { readFile } from 'node:fs/promises'

const realCodex = process.argv.includes('--real-codex')
const dir = await mkdtemp(join(tmpdir(), 'browser-login-'))
const studio = createDevelopmentSmoke(import.meta.url, {
  directory: dir,
  requires: realCodex ? 'agent' : undefined,
  scenario: 'login',
})
if (realCodex && studio.offline) throw Error('Live Agent disabled in offline mode')
const workspace = join(studio.home, 'workspace')
const profile = join(dir, 'user-data')
let documentRequests = 0
let firstNavigationRequests = 0
const site = createServer((req, res) => {
  if (req.url === '/login') documentRequests++
  if (req.url === '/login?navigate') firstNavigationRequests++
  res.setHeader('Cache-Control', 'no-store')
  const login = req.headers.cookie?.includes('fixture=active') ? 'yes' : 'no'
  res.setHeader('X-Fixture-Login', login)
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end(
    `<html data-login="${login}">` +
      '<title>本地网站</title><input id="draft"><button onclick="document.cookie=\'fixture=active; Max-Age=3600; Path=/\'; this.textContent=\'已登录\'">登录</button><button type="button" id="record" onclick="window.receipts.push(document.querySelector(\'#draft\').value);document.querySelector(\'#receipt\').textContent=window.receipts.join(\' / \')">记录</button><output id="receipt"></output><div hidden id="saved">已就绪</div><script>window.boot=crypto.randomUUID(); window.receipts=[]</script>',
  )
})
let browser, page
async function waitFor(fn, reason, timeout = 45000) {
  const end = Date.now() + timeout
  do {
    if (!studio.running()) throw Error('Studio exited')
    const result = await fn()
    if (result) return result
    await delay(200)
  } while (Date.now() < end)
  throw Error(reason)
}
async function launch() {
  browser = await studio.launch()
  page = browser.page
  const dismiss = page.getByRole('button', { name: '关闭首次使用' })
  if (await dismiss.isVisible()) await dismiss.click()
  page.setDefaultTimeout(30000)
  page.on('pageerror', (error) => console.error('renderer error', error.message))
  // A cold renderer can outlast the main bundle on a busy development machine.
  await page.waitForSelector('.main-window', { timeout: 210000 })
  await page.evaluate(async (path) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    const { showWorkspaceHome } =
      await import('/src/features/workspace-open/workspace-home-navigation.ts')
    const ref = { kind: 'local', path }
    await openWorkspaceRef(ref)
    showWorkspaceHome(ref)
  }, workspace)
}
const stop = studio.stop
async function startCodexProbe(target, url) {
  const conversationId = 'browser-login-' + randomUUID()
  const runId = 'run-' + randomUUID()
  const before = 'before-' + randomUUID().slice(0, 8)
  const after = 'after-' + randomUUID().slice(0, 8)
  const identity = async () =>
    page.evaluate(async (workspace) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const tab = useTabStore.getState().getActiveTab()
      const browser = window.cclinkStudio.browser
      const id = await browser.getActiveViewId(workspace)
      if (!id || tab?.id !== id) return null
      const runtime = await browser.getRuntimeIdentity(id)
      const diagnostics = await browser.getRuntimeDiagnostics(id)
      return {
        id,
        generation: runtime?.runtimeGeneration,
        webContentsId: diagnostics.webContentsId,
        profile: diagnostics.profileId,
        account: tab.webResourceRef?.accountId,
        draft: tab.webResourceDraftRef?.draftId,
      }
    }, workspace)
  const initial = await waitFor(identity, 'missing visible page')
  assert.ok(initial.draft && !initial.account && initial.webContentsId && initial.profile)
  const boot = await target.evaluate(() => window.boot)
  await browser.fixture('releasePage', initial.id)
  const observe = () => browser.fixture('scenario:observe', initial.id)
  const receipt = async () => (await observe()).receipts
  // sendMessage resolves at the end of the run. Observe live BrowserTask events while it runs.
  await page.evaluate(
    async ({ conversationId, runId, workspace, tabId, url, before, after }) => {
      const api = window.cclinkStudio.agent
      window.__loginApprovals = []
      api.onRequestConfirmation((e) => window.__loginApprovals.push(e.toolName))
      window.__loginSend = null
      void api
        .sendMessage(conversationId, {
          runtimeBinding: { kind: 'codex' },
          runId,
          workspaceRef: { kind: 'local', path: workspace },
          resources: [
            {
              id: 'browser:' + tabId,
              kind: 'browser',
              label: '测试网页',
              ref: { type: 'browser', tabId, workspaceKey: workspace, sourceUrl: url },
            },
          ],
          message:
            '在挂载的本地测试网页完成两次记录。只用 cclink_studio 浏览器工具，按顺序逐个调用，禁止并行、刷新、跳转、打开账号、新建页面或使用其他工具。先 browser_fill 把 #draft 填为 ' +
            before +
            '，browser_click 点击 #record 一次。然后调用 browser_wait_for_selector 等待 #saved 可见，timeout 30000，期间测试者会保存账号。等成功后 browser_fill 把同一 #draft 改成 ' +
            after +
            '，再 browser_click 点击 #record 一次。最后 browser_extract 读取 #receipt，只回复读到的内容。若操作失败请直接报告。',
        })
        .then(
          (result) => {
            window.__loginSend = result
          },
          (error) => {
            window.__loginSend = { success: false, error: String(error) }
          },
        )
    },
    { conversationId, runId, workspace, tabId: initial.id, url, before, after },
  )
  const progress = async () =>
    page.evaluate(
      async ({ conversationId, runId }) => {
        const { agent, browser } = window.cclinkStudio
        const run = await agent.getRunStatus(conversationId, runId)
        const state = await agent.getStatus(conversationId)
        const tasks = (await browser.listTasks()).filter((t) => t.correlation?.agentRunId === runId)
        const task = tasks.at(-1)
        const logs = task ? await browser.listActionLogs(task.id) : []
        return {
          send: window.__loginSend,
          status: run?.status,
          error: run?.errorMessage,
          runtime: state.runtimeBinding?.kind,
          stage: state.codexDiagnostic?.stage,
          version: state.codexDiagnostic?.runtimeVersion,
          sent: state.codexDiagnostic?.modelRequestSent,
          approvals: window.__loginApprovals,
          task,
          count: tasks.length,
          logs,
        }
      },
      { conversationId, runId },
    )
  let last = ''
  const check = async () => {
    const info = await progress()
    const line = JSON.stringify([
      info.runtime,
      info.version,
      info.stage,
      info.status,
      info.logs.map((l) => l.action + ' ' + l.status),
    ])
    if (last !== line) {
      console.log('Studio', line)
      last = line
    }
    if (info.send && !info.send.success) throw Error(info.send.error)
    assert.deepEqual(info.approvals, [])
    if (
      info.status === 'failed' ||
      info.status === 'cancelled' ||
      info.logs.some((l) => l.status === 'failed')
    )
      throw Error(info.error || info.logs.find((l) => l.errorMessage)?.errorMessage || info.status)
    return info
  }
  const first = await waitFor(
    async () => {
      const info = await check()
      if (info.status === 'succeeded') throw Error('Codex ended before save')
      if (info.logs.some((l) => l.action === 'click' && l.status === 'succeeded')) return info
    },
    'missing Codex pre-save click',
    120000,
  )
  assert.equal(first.task.tabId, initial.id)
  assert.equal(first.task.correlation.profileId, initial.profile)
  assert.ok(!first.task.correlation.accountId)
  assert.deepEqual(await receipt(), [before])
  console.log('PASS Codex before save', before, 'webContents', initial.webContentsId)
  return {
    before,
    observe,
    async finish(account) {
      const saved = await waitFor(async () => {
        const live = await identity()
        return live?.account === account && live
      }, 'account binding missing')
      assert.deepEqual(saved, { ...initial, account, draft: undefined })
      assert.deepEqual(await receipt(), [before])
      await browser.fixture('scenario:show', initial.id)
      const end = await waitFor(
        async () => {
          const info = await check()
          return (
            info.send?.success &&
            info.status === 'succeeded' &&
            info.task?.status === 'completed' &&
            info
          )
        },
        'missing Codex completion',
        120000,
      )
      assert.equal(end.runtime, 'codex')
      assert.equal(end.count, 1)
      assert.equal(end.task.id, first.task.id)
      assert.equal(end.task.tabId, initial.id)
      assert.equal(end.task.correlation.profileId, initial.profile)
      assert.equal(end.task.correlation.accountId, account)
      assert.ok(end.logs.every((l) => l.status === 'succeeded' && l.tabId === initial.id))
      assert.deepEqual(
        end.logs
          .filter((l) => ['click', 'fill', 'navigate', 'newTab'].includes(l.action))
          .map((l) => l.action),
        ['fill', 'click', 'fill', 'click'],
      )
      assert.deepEqual(await receipt(), [before, after])
      const result = await observe()
      assert.equal(result.draft, after)
      assert.equal(result.boot, boot)
      assert.equal(result.loggedIn, true)
      assert.deepEqual(await identity(), saved)
      assert.equal(documentRequests, 1)
      console.log(
        'PASS Codex after save',
        after,
        'webContents',
        saved.webContentsId,
        'same document, profile, task & login, no prompts',
      )
    },
  }
}
try {
  console.log('isolated run', dir)
  await new Promise((ok, reject) => site.once('error', reject).listen(0, '127.0.0.1', ok))
  const url = 'http://127.0.0.1:' + site.address().port + '/login'
  await mkdir(join(workspace, '.cclink-studio'), { recursive: true })
  await mkdir(profile)
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace],
      componentSetupPageSeenVersion: 99,
    }),
  )
  await writeFile(
    join(workspace, '.cclink-studio/workspace-brief.json'),
    JSON.stringify({
      version: 1,
      summary: '测试网页',
      facts: [{ id: 'url', label: '网站', value: url }],
    }),
  )
  async function activePage(expected) {
    const id = await waitFor(
      () =>
        page.evaluate(async () => {
          const { useTabStore } = await import('/src/stores/tab-store.ts')
          const tab = useTabStore.getState().getActiveTab()
          return tab?.type === 'browser' ? tab.id : null
        }),
      'Missing active browser',
    )
    return browser.view(id, expected)
  }
  const findSite = () => activePage(url)
  await launch()
  await page.getByRole('button', { name: url, exact: true }).first().click()
  let target = await findSite()
  const save = page.getByRole('button', { name: '保存账号和登录状态', exact: true })
  await save.waitFor()
  const tabById = (id) => page.locator(`[data-workbench-tab-id="${id}"]`).first()
  const existing = await page.evaluate(
    async () => (await import('/src/stores/tab-store.ts')).useTabStore.getState().activeTabId,
  )
  async function ordinary(suffix, blank = false) {
    const requested = url + '?' + suffix
    await page.evaluate(
      async ({ workspace, requested, blank }) => {
        const { openDefaultBrowserTab } =
          await import('/src/features/web-resources/open-default-browser-tab.ts')
        await openDefaultBrowserTab(
          { kind: 'local', path: workspace },
          { initialUrl: blank ? 'about:blank' : requested },
        )
      },
      { workspace, requested, blank },
    )
    if (blank) {
      const address = page.locator('.url-input:visible').first()
      if (!(await address.isVisible()))
        await page.locator('.browser-site-chip:visible').first().click()
      await address.fill(requested)
      await address.press('Enter')
    }
    return activePage(requested)
  }
  async function checkRefresh(view, expected) {
    const reload = page.locator('.browser-reload-button[aria-label="刷新"]:visible').first()
    await reload.waitFor()
    const [loaded] = await Promise.all([
      view.waitForResponse((r) => r.url() === view.url() && r.request().isNavigationRequest(), {
        timeout: 45000,
      }),
      // Response headers can arrive while the previous document still reports "loaded".
      view.waitForEvent('load', { timeout: 45000 }),
      reload.click(),
    ])
    assert.equal(loaded.headers()['x-fixture-login'], expected)
  }
  let shared
  if (!realCodex) {
    await target.locator('#draft').fill('保留内容')
    shared = await ordinary('before-login')
    await checkRefresh(shared, 'no')
    await tabById(existing).click()
  }
  await target.getByRole('button', { name: '登录' }).click()
  if (shared) {
    await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const store = useTabStore.getState()
      store.activateTab(store.tabs.find((t) => t.initialUrl?.endsWith('?before-login')).id)
    })
    await checkRefresh(shared, 'yes')
    const peerUrl = shared.url()
    await shared.goto(peerUrl.replace('127.0.0.1', 'localhost'))
    const refused = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const tab = useTabStore.getState().getActiveTab()
      return window.cclinkStudio.webResources.saveDraft({
        workspaceRef: tab.workspaceRef,
        tabId: tab.id,
        draftId: tab.webResourceDraftRef.draftId,
        displayName: 'wrong-site',
      })
    })
    assert.equal(refused.error?.code, 'DRAFT_MISMATCH')
    await shared.goto(peerUrl)
    await checkRefresh(shared, 'yes')
    const closed = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const { closeTabWithDraftPolicy } = await import('/src/utils/close-tab.ts')
      return closeTabWithDraftPolicy(useTabStore.getState().activeTabId)
    })
    assert.equal(closed, true)
    await tabById(existing).click()
    console.log('PASS cross-site save rejected and original session preserved')
    console.log('PASS second ordinary page before login → toolbar refresh sees login on server')
  }
  const boot = await target.evaluate(() => window.boot)
  const probe = realCodex ? await startCodexProbe(target, url) : null
  await save.click()
  // Focus switches back from the native browser view. Clear the suggested
  // website title before typing and verify the exact label before submission.
  const name = page.getByLabel('账号手机号或平台用户名')
  await name.click()
  await name.clear()
  await name.fill('local-user')
  assert.equal(await name.inputValue(), 'local-user')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await save.waitFor({ state: 'hidden' })
  await page
    .locator('.browser-account-button:visible')
    .getByText('local-user', { exact: true })
    .waitFor()
  const live = probe
    ? await probe.observe()
    : await target.evaluate(() => ({
        boot: window.boot,
        draft: document.querySelector('#draft').value,
      }))
  assert.equal(live.boot, boot)
  assert.equal(live.draft, probe?.before ?? '保留内容')
  const account = await page.evaluate(async (path) => {
    const result = await window.cclinkStudio.webResources.getSnapshot({
      workspaceRef: { kind: 'local', path },
    })
    return result.data.accounts.find((a) => a.label === 'local-user')?.id
  }, workspace)
  assert.ok(account)
  if (probe) {
    await probe.finish(account)
    target = await browser.view(existing, url)
  }
  console.log('PASS project home → login → save, same live document')
  const newTabId = 'browser-request-' + randomUUID()
  if (!realCodex) {
    const reopened = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const { reopenLastClosedTabs } = await import('/src/features/tab-recovery/tab-recovery.ts')
      const result = await reopenLastClosedTabs()
      const tab = useTabStore.getState().getActiveTab()
      return {
        count: result.restored,
        account: tab?.webResourceRef?.accountId,
        draft: !!tab?.webResourceDraftRef,
        url: tab?.initialUrl,
      }
    })
    assert.deepEqual(reopened, { count: 1, account, draft: false, url: url + '?before-login' })
    const restored = await activePage(reopened.url)
    assert.notEqual(restored, shared)
    await checkRefresh(restored, 'yes')
    console.log('PASS close peer → save account → reopen peer with same account, URL and login')
    const after = await ordinary('after-save', true)
    await checkRefresh(after, 'yes')
    await page.locator('.browser-account-button:visible').first().click()
    await page
      .getByRole('button', { name: /添加账号/ })
      .first()
      .click()
    await save.waitFor()
    const isolated = await activePage(url)
    assert.notEqual(isolated, target)
    await checkRefresh(isolated, 'no')
    await isolated.getByRole('button', { name: '登录' }).click()
    const normal = await ordinary('after-other')
    await checkRefresh(normal, 'yes')
    await normal.evaluate(() => {
      document.cookie = 'fixture=; Max-Age=0; Path=/'
    })
    await tabById(existing).click()
    await checkRefresh(target, 'no')
    assert.equal(await isolated.evaluate(() => document.cookie.includes('fixture=active')), true)
    await target.getByRole('button', { name: '登录' }).click()
    console.log(
      'PASS saved login via blank address bar, Add account isolated, logout only affects ordinary tabs',
    )
  }
  // Exercise the same background projection used by web_account_open, without an external Agent.
  const priorIds = await page.evaluate(async () =>
    (await import('/src/stores/tab-store.ts')).useTabStore.getState().tabs.map((t) => t.id),
  )
  const originalDocument = await target.evaluate(() => window.boot)
  const accountTab = await page.evaluate(
    async ({ workspace, account, requestId }) => {
      const { openResolvedWebResourceTab } =
        await import('/src/features/web-resources/web-resource-tab.ts')
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const workspaceRef = { kind: 'local', path: workspace }
      const result = await window.cclinkStudio.webResources.resolveLaunch({
        workspaceRef,
        accountId: account,
      })
      if (!result.success) throw Error(result.error.message)
      const id = openResolvedWebResourceTab(result.data, workspaceRef, requestId)
      return { id, active: useTabStore.getState().activeTabId, url: result.data.entryUrl }
    },
    { workspace, account, requestId: randomUUID() },
  )
  assert.equal(accountTab.active, existing)
  assert.notEqual(accountTab.id, existing)
  await tabById(accountTab.id).click()
  assert(!priorIds.includes(accountTab.id))
  const peer = await browser.view(accountTab.id, accountTab.url)
  assert.equal(await peer.locator('html').getAttribute('data-login'), 'yes')
  assert.equal(await target.evaluate(() => window.boot), originalDocument)
  console.log('PASS explicit account → separate task page with login on initial load')
  // Agent requests create background tabs. Select that exact tab before checking its toolbar.
  await page.evaluate(
    async ({ workspace, url, newTabId }) => {
      const { openRequestedBrowserTab } =
        await import('/src/bootstrap/use-browser-open-requests.ts')
      await openRequestedBrowserTab({
        workspaceKey: workspace,
        forceNew: true,
        newTabId,
        initialUrl: url + '?second',
      })
    },
    { workspace, url, newTabId },
  )
  await tabById(newTabId).click()
  await save.waitFor()
  const second = await browser.view(newTabId, url + '?second')
  assert.equal(await second.locator('html').getAttribute('data-login'), 'no')
  assert.equal(await second.evaluate(() => document.cookie.includes('fixture=active')), false)
  console.log('PASS Agent request → visible saveable page, separate account')
  const mountedOn = await page.evaluate(
    async ({ tabId, workspaceKey }) => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const { createTabConversationCommands } =
        await import('/src/features/context-actions/domains/tab-conversation-actions.ts')
      const command = createTabConversationCommands().find(
        (item) => item.id === 'workbench.mountTabToConversation',
      )
      await command.action({
        source: 'context-menu',
        target: { kind: 'tab', tabId, workspaceKey, tabType: 'browser' },
      })
      const { activeConversationId, conversations } = useAgentStore.getState()
      if (conversations[activeConversationId].mountedResources.at(-1)?.ref.tabId !== tabId)
        throw Error('page was not mounted')
      return activeConversationId
    },
    { tabId: newTabId, workspaceKey: workspace },
  )
  await tabById(newTabId).hover()
  await tabById(newTabId).locator('.tab-close').click()
  await waitFor(
    () =>
      page.evaluate(async (id) => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        const { buildAgentSendPayload } =
          await import('/src/features/agent-conversations/payload.ts')
        const { activeConversationId, conversations } = useAgentStore.getState()
        if (activeConversationId !== id) return false
        const payload = buildAgentSendPayload('打开新网页', conversations[id])
        return !payload.resources.some((resource) => resource.kind === 'browser')
      }, mountedOn),
    'closed page still attached to the next request',
  )
  console.log('PASS mount → close → same conversation has no stale browser target')
  const firstNavigationId = 'browser-request-' + randomUUID()
  await page.evaluate(
    async ({ workspace, id }) => {
      const { openRequestedBrowserTab } =
        await import('/src/bootstrap/use-browser-open-requests.ts')
      await openRequestedBrowserTab({
        workspaceKey: workspace,
        forceNew: true,
        newTabId: id,
        initialUrl: 'about:blank',
      })
    },
    { workspace, id: firstNavigationId },
  )
  await tabById(firstNavigationId).click()
  await waitFor(
    () =>
      page.evaluate(async (id) => {
        const { useBrowserStore } = await import('/src/stores/browser-store.ts')
        return useBrowserStore.getState().tabs[id]?.ready
      }, firstNavigationId),
    'missing blank browser view',
  )
  await page.evaluate(({ id, url }) => window.cclinkStudio.browser.navigate(id, url), {
    id: firstNavigationId,
    url: url + '?navigate',
  })
  await waitFor(
    () =>
      page.evaluate(
        async ({ id, workspace }) =>
          (await window.cclinkStudio.browser.getActiveViewId(workspace)) === id,
        { id: firstNavigationId, workspace },
      ),
    'first navigation did not activate the requested view',
  )
  await save.waitFor()
  assert.equal(
    await page.evaluate((id) => window.cclinkStudio.browser.getCurrentURL(id), firstNavigationId),
    url + '?navigate',
  )
  // A restored descriptor created before the fix can arrive without either binding.
  await page.evaluate(
    async ({ workspace, url }) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      useTabStore.getState().openTab({
        type: 'browser',
        title: 'legacy',
        icon: 'B',
        initialUrl: url + '?legacy',
        workspaceRef: { kind: 'local', path: workspace },
        forceNew: true,
      })
    },
    { workspace, url },
  )
  await activePage(url + '?legacy')
  await save.waitFor()
  assert.ok(
    await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      return Boolean(useTabStore.getState().getActiveTab()?.webResourceDraftRef?.draftId)
    }),
  )
  console.log('PASS legacy descriptor → saveable session before native page load')
  assert.equal(firstNavigationRequests, 1)
  console.log('PASS first navigation → one request, exact blank tab visible and saveable')
  await delay(1500)
  await browser.close({ restarting: true })
  await launch()
  await page.evaluate(
    async ({ workspace, account }) => {
      const { resolveAndOpenWebResourceTab } =
        await import('/src/features/web-resources/web-resource-tab.ts')
      await resolveAndOpenWebResourceTab(account, { kind: 'local', path: workspace })
    },
    { workspace, account },
  )
  assert.equal(
    await (await findSite()).evaluate(() => document.cookie.includes('fixture=active')),
    true,
  )
  console.log('PASS restart → reopen saved account, session preserved')
} catch (error) {
  if (!realCodex)
    console.error((await readFile(studio.logFile, 'utf8').catch(() => '')).slice(-600))
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 550),
    )
  throw error
} finally {
  await stop()
  site.closeAllConnections()
  site.close()
  await rm(dir, { recursive: true, force: true })
  assert.ok(!existsSync(dir))
  console.log('cleaned', dir)
}
