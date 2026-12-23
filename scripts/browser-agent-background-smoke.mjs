import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
import { seedWorkspaceProfile } from './smoke-workspace-profile.mjs'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-agent-background-')))
const studio = createDevelopmentSmoke(import.meta.url, { directory: root, scenario: 'background' })
const workspace = join(studio.home, 'workspace')
let page
const visits = []
const server = createServer((req, res) => {
  visits.push(req.url)
  res.setHeader('Content-Type', 'text/html;charset=utf-8')
  res.end(
    '<title>cs</title><input autofocus id=q><button id=b onclick="this.textContent=123;this.dataset.hits=Number(this.dataset.hits||0)+1">test</button><a id=link href="/child" target="_blank">查看详情</a><button id=pay>付款</button>',
  )
})
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port + '/focus'
  await mkdir(workspace)
  await mkdir(join(root, 'user-data'))
  await writeFile(
    join(root, 'user-data/settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace],
      componentSetupPageSeenVersion: 99,
    }),
  )
  await seedWorkspaceProfile(join(root, 'user-data'), workspace)
  const browser = await studio.launch()
  page = browser.page
  const fixture = (name, arg) => browser.fixture('scenario:' + name, arg)
  await browser.fixture('focusMain')
  page.setDefaultTimeout(8000)
  await page
    .getByRole('button', { name: '关闭首次使用' })
    .click({ timeout: 2500 })
    .catch(() => {})
  await page
    .getByRole('button', { name: '返回工作台', exact: true })
    .click({ timeout: 2000 })
    .catch(() => {})
  await wait(350)
  await page.evaluate(async (path) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef({ kind: 'local', path })
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    useAgentStore.getState().createConversation({
      id: 'background-smoke',
      activate: true,
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
        workspaceRef: { kind: 'local', path },
      },
    })
    useUIStore.getState().setAgentPanelMode('right', 'user')
  }, workspace)
  const input = page.locator('[data-agent-panel-runtime="local"] textarea:visible').first()

  const conversationId = await page.evaluate(
    async () =>
      (await import('/src/stores/agent-store.ts')).useAgentStore.getState().activeConversationId,
  )
  assert(conversationId)
  const context = {
    conversationId,
    agentRunId: randomUUID(),
    workspaceKey: workspace,
    agentGoal: '检查后台网页',
  }
  const invoke = async (name, params = {}) => {
    try {
      return await fixture('invoke', { name, params, context })
    } catch (error) {
      throw new Error([name, params.selector ?? params.url ?? '', error.message].join(' '), {
        cause: error,
      })
    }
  }
  const current = () =>
    page
      .locator('.tab.active')
      .first()
      .getAttribute('data-workbench-tab-id', { timeout: 500 })
      .catch(() => null)
  const focused = () => fixture('focused')
  const status = () => fixture('list', workspace)
  const view = page.getByRole('button', { name: '查看网页', exact: true }).first()
  const observe = (tabId, url) => fixture('observe', { tabId, url })
  // A local run can issue its first browser call after the user has switched projects.
  const elsewhere = join(workspace, 'other')
  await mkdir(elsewhere)
  const switchTo = (path) =>
    page.evaluate(async (path) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef({ kind: 'local', path })
    }, path)
  const local = {
    ...context,
    agentRunId: randomUUID(),
    conversationId: randomUUID(),
    trustedWorkspace: { kind: 'local', rootPath: workspace, workspaceKey: workspace },
  }
  const localTool = (name, params = {}) => fixture('invoke', { name, params, context: local })
  await switchTo(elsewhere)
  const otherTab = await current()
  await input.fill('切换项目仍保留输入')
  await input.evaluate((el) => {
    el.focus()
    el.setSelectionRange(1, 4)
  })
  const keepOther = async () => {
    assert.equal(await current(), otherTab)
    assert.deepEqual(
      await input.evaluate((el) => [
        el === document.activeElement,
        el.value,
        el.selectionStart,
        el.selectionEnd,
      ]),
      [true, '切换项目仍保留输入', 1, 4],
    )
    assert.deepEqual(await fixture('list', elsewhere), [])
  }
  const blank = await localTool('new_tab')
  assert.equal(blank.url, 'about:blank')
  const retry = await localTool('navigate', { url: url + '?retry' })
  await localTool('wait_for_selector', { selector: '#q' })
  assert.equal((await observe(retry.tabId, url + '?retry')).attached, false)
  await keepOther()
  const sibling = await localTool('new_tab', { url: url + '?sibling' })
  await localTool('wait_for_selector', { selector: '#link' })
  await localTool('click', { selector: '#link' })
  let popup
  for (let i = 0; i < 80 && !popup; i++) {
    popup = (await status()).find((v) => v.url.endsWith('/child'))
    if (!popup) await wait(100)
  }
  assert(popup)
  await localTool('switch_tab', { tabId: popup.tabId })
  await localTool('click', { selector: '#b' })
  assert.equal((await localTool('extract', { selector: '#b' })).text, '123')
  await keepOther()
  const localB = {
    ...local,
    agentRunId: randomUUID(),
    conversationId: randomUUID(),
    workspaceKey: elsewhere,
    trustedWorkspace: { kind: 'local', rootPath: elsewhere, workspaceKey: elsewhere },
  }
  const toolB = (name, params = {}) => fixture('invoke', { name, params, context: localB })
  const [b] = await Promise.all([
    toolB('navigate', { url: url + '?projectB' }),
    localTool('fill', { selector: '#q', value: 'A 的内容' }),
  ])
  await toolB('fill', { selector: '#q', value: 'B 的内容' })
  assert.equal((await observe(b.tabId, url + '?projectB')).input[0], 'B 的内容')
  assert.equal((await observe(popup.tabId, new URL('/child', url).href)).input[0], 'A 的内容')
  assert.equal((await fixture('list', elsewhere)).length, 1)
  assert.equal(await current(), otherTab)
  await fixture('finish', localB.conversationId)
  await localTool('switch_tab', { tabId: sibling.tabId })
  await localTool('close_tab', { tabId: popup.tabId })
  await switchTo(workspace)
  const restored = await page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const { useBrowserStore } = await import('/src/stores/browser-store.ts')
    return useTabStore
      .getState()
      .tabs.map((t) => [t.id, useBrowserStore.getState().tabs[t.id]?.url])
  })
  assert(
    restored.some(([id, u]) => id === retry.tabId && u === url + '?retry'),
    JSON.stringify(restored),
  )
  assert(restored.some(([id]) => id === sibling.tabId))
  assert(!restored.some(([id]) => id === popup.tabId))
  assert(![sibling.tabId, retry.tabId].includes(await current()))
  assert.equal(visits.filter((v) => v === '/focus?retry').length, 1)
  console.log('PASS background project open, navigation, sibling, popup, close and restore')
  await fixture('finish', local.conversationId)
  await input.click()
  await input.fill('测试输入')
  const firstFocus = await focused()
  const firstActive = await current()
  console.log('initial', firstFocus, firstActive)
  const first = await invoke('navigate', { url: url + '?one' })
  console.log('created', first, await current(), await focused(), await status())
  assert.equal(await focused(), firstFocus)
  assert.equal(await current(), firstActive)
  await fixture('insert')
  assert.equal(await input.inputValue(), '测试输入继续')
  await invoke('wait_for_selector', { selector: '#q' })
  console.log('dimensions', (await observe(first.tabId, url + '?one')).size)
  await invoke('fill', { selector: '#q', value: '后台一' })
  await invoke('click', { selector: '#b' })
  assert.equal((await invoke('extract', { selector: '#b' })).text, '123')
  await view.click()
  await wait(450)
  assert.equal(await current(), first.tabId)
  // Reproduce typing next to an already visible task page.
  await input.click()
  await input.fill('输入途中')
  await invoke('navigate', { url: url + '?beside' })
  await invoke('fill', { selector: '#q', value: '网页输入' })
  assert.equal(await current(), first.tabId)
  assert.equal(await focused(), firstFocus)
  assert(await input.evaluate((el) => document.activeElement === el))
  await page.keyboard.insertText('继续')
  assert.equal(await input.inputValue(), '输入途中继续')
  await page.locator('.tab-create-plus-button').first().click()
  await page.getByRole('menuitem', { name: 'Markdown', exact: true }).click()
  const editor = page.locator('.ProseMirror:visible').last()
  await editor.click()
  await page.keyboard.insertText('笔记内容')
  const noteId = await current()
  assert(noteId && noteId !== first.tabId)
  const noteFocus = await focused()
  await editor.evaluate((el) => {
    globalThis.imeEnds = 0
    el.addEventListener('compositionend', () => globalThis.imeEnds++)
  })
  await fixture('compose')
  assert((await editor.innerText()).includes('zhong'))
  await invoke('navigate', { url: url + '?note' })
  await invoke('wait_for_selector', { selector: '#b' })
  await invoke('click', { selector: '#b' })
  const afterClick = await observe(first.tabId, url + '?note')
  assert.equal(afterClick.hits, 1)
  assert.equal(afterClick.attached, false)
  assert.equal(await current(), noteId)
  assert.equal(await focused(), noteFocus)
  assert.equal(
    await editor.evaluate((el) => el.contains(document.activeElement) && globalThis.imeEnds === 0),
    true,
  )
  console.log('PASS detached navigation, single click and uninterrupted composition')
  await fixture('commit')
  assert((await editor.innerText()).includes('笔记内容中'))
  const foreground = await fixture('front')
  await wait(150)
  const frontWindow = () => fixture('frontId')
  assert.equal(await frontWindow(), foreground)
  await invoke('navigate', { url: url + '?one' })
  await invoke('wait_for_selector', { selector: '#b' })
  await invoke('click', { selector: '#b' })
  assert.equal((await observe(first.tabId, url + '?one')).hits, 1)
  assert.equal(await frontWindow(), foreground)
  assert.equal(await fixture('frontBlurs'), 0)
  await fixture('destroyFront')
  await view.click()
  await wait(350)
  const userWeb = () => observe(first.tabId, url + '?one')
  console.log('on screen', (await userWeb()).size)
  await fixture('select', { tabId: first.tabId, url: url + '?one' })
  const webFocus = await focused()
  assert.notEqual(webFocus, firstFocus)
  await fixture('watch')
  const keep = async () => {
    assert.equal(await current(), first.tabId)
    assert(await fixture('stillVisible', webFocus))
    assert.equal(await fixture('blurs'), 0)
    assert.deepEqual((await userWeb()).input, ['我在前台', 1, 3])
  }
  // Leave the first page with the user. A separate run must never take it back.
  await fixture('finish', conversationId)
  context.agentRunId = randomUUID()
  const second = await invoke('new_tab', { url: url + '?two' })
  console.log('second', second, await current(), await focused())
  await keep()
  await invoke('navigate', { url: url + '?three' })
  await invoke('fill', { selector: '#q', value: '后台二' })
  assert.equal((await observe(second.tabId, url + '?three')).input[0], '后台二')
  await keep()
  await invoke('click', { selector: '#link' })
  await wait(550)
  console.log('popup', await status())
  const child = (await status()).find((v) => v.url.endsWith('/child'))
  assert(child)
  await invoke('switch_tab', { tabId: child.tabId })
  await invoke('click', { selector: '#b' })
  assert.equal((await invoke('extract', { selector: '#b' })).text, '123')
  await invoke('switch_tab', { tabId: second.tabId })
  await keep()
  await assert.rejects(invoke('switch_tab', { tabId: first.tabId }), /只允许/)
  await assert.rejects(invoke('close_tab', { tabId: first.tabId }), /只允许/)
  const other = { ...context, conversationId: randomUUID(), agentRunId: randomUUID() }
  await assert.rejects(
    fixture('invoke', { name: 'close_tab', params: { tabId: first.tabId }, context: other }),
    /未绑定/,
  )
  await keep()
  await assert.rejects(invoke('click', { selector: '#pay' }), /付款|人工/)
  await keep()
  await page.getByRole('button', { name: '去处理', exact: true }).first().click()
  await wait(350)
  assert.equal(await current(), second.tabId)
  await page
    .locator('.agent-panel-activity')
    .getByRole('button', { name: '继续', exact: true })
    .first()
    .click()
  await wait(200)
  await invoke('extract', { selector: '#b' })
  await page
    .locator('[data-workbench-tab-id="' + first.tabId + '"]')
    .first()
    .click()
  const backgroundTab = page.locator('[data-workbench-tab-id="' + second.tabId + '"]').first()
  await backgroundTab.hover()
  await backgroundTab.locator('.tab-close').click()
  await wait(350)
  await assert.rejects(invoke('navigate', { url: url + '?unwanted' }), /中断|失效|关闭/)
  assert.equal(await current(), first.tabId)
  assert.equal((await userWeb()).url, url + '?one')
  // Start again in B. No automation is issued by this second process.
  await switchTo(elsewhere)
  const restarted = await studio.launch()
  page = restarted.page
  await switchTo(workspace)
  const afterRestart = await page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const { useBrowserStore } = await import('/src/stores/browser-store.ts')
    return {
      pages: useTabStore
        .getState()
        .tabs.map((t) => [t.id, useBrowserStore.getState().tabs[t.id]?.url]),
      tasks: await window.cclinkStudio.browser.listTasks(),
    }
  })
  assert(afterRestart.pages.some(([id, u]) => id === retry.tabId && u === url + '?retry'))
  assert(!afterRestart.pages.some(([id]) => [popup.tabId, b.tabId, second.tabId].includes(id)))
  assert(!afterRestart.tasks.some((t) => t.status === 'running'))
  assert.equal(visits.filter((v) => v === '/focus?retry').length, 1)
  console.log('PASS restart with inactive project, no action replay')
  console.log('PASS')
} catch (e) {
  console.error(
    (
      await page
        ?.locator('body')
        .innerText({ timeout: 1000 })
        .catch(() => '')
    )?.slice(0, 400),
  )
  console.error(String(e.stack || e).slice(0, 800))
  process.exitCode = 1
} finally {
  server.close()
  server.closeAllConnections()
  await studio.stop()
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
