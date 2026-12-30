// Real Studio renderer in an isolated profile. Remote projects use offline store fixtures.
import { composerValue } from './lib/agent-composer.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

const directory = await realpath(await mkdtemp(join(tmpdir(), 'studio-session-tab-')))
console.log('Isolated profile', directory)
const studio = createDevelopmentSmoke(import.meta.url, { directory })
try {
  const workspace = await mkdtemp(join(studio.home, 'sample-'))
  const userData = join(directory, 'user-data')
  await mkdir(userData)
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({ componentSetupPageSeenVersion: 99 }),
  )
  await writeFile(
    join(userData, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        sample: {
          workspaceKey: workspace,
          workspacePath: workspace,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
  const { page } = await studio.launch()
  page.setDefaultTimeout(10000)
  const close = page.getByRole('button', { name: '关闭首次使用', exact: true })
  await close.waitFor({ timeout: 3000 }).catch(() => {})
  if (await close.isVisible()) await close.click()
  await page.evaluate(async (path) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef({ kind: 'local', path })
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('right', 'user')
    useUIStore.getState().setAgentPanelWidth(350)
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const messages = [
      ['user', '项目计划里还有哪些待办？'],
      ['assistant', '还有两项待办。\n\n1. 核对设计稿里的项目名称。\n2. 补齐验收日期和负责人。'],
      ['user', '先核对名称，保留我的标注。'],
      ['assistant', '两份文档的项目名称一致。个人标注已保留，验收日期和负责人仍待补充。'],
    ].map(([role, text], index) => ({
      id: 'example-' + index,
      timestamp: Date.now() - (4 - index) * 60000,
      role,
      rawText: text,
      content: [{ type: 'text', text }],
    }))
    useAgentStore.setState(({ conversations, activeConversationId: id }) => ({
      messages,
      conversations: { ...conversations, [id]: { ...conversations[id], messages } },
    }))
  }, workspace)
  const side = page.locator('.agent-panel-side')
  const button = side.locator('[data-agent-action="open-tab"]')
  const input = side.locator('[data-agent-landmark="composer"] .agent-input')
  const center = page.locator('.workbench-content .agent-panel-center')
  const composer = center.locator('[data-agent-landmark="composer"] .agent-input')
  const presentation = (panel) =>
    panel.evaluate((node) => {
      const color = (selector) => getComputedStyle(node.querySelector(selector)).backgroundColor
      return {
        header: color('.agent-panel-header:has(.agent-panel-header-main)'),
        card: color('.agent-input-card'),
        slot: color('.agent-input-card .agent-input-top-slot'),
        actions: [...node.querySelectorAll('[data-agent-action]')]
          .map((action) => action.dataset.agentAction)
          .filter((name) => name !== 'open-tab'),
        placeholder: node.querySelector('.agent-input').dataset.placeholder,
      }
    })
  for (const transport of ['local', 'cclink', 'cclink-draft', 'codexhost', 'codexhost-draft']) {
    if (transport !== 'local')
      await page.evaluate(async (scenario) => {
        const ref = {
          kind: 'remote',
          transport: scenario.split('-')[0],
          endpointId: 'fixture',
          workspaceId: 'sample',
          path: '/sample',
        }
        const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
        const { setWorkspaceStateRef } = await import('/src/utils/workspace-state.ts')
        const { useTabStore } = await import('/src/stores/tab-store.ts')
        if (ref.transport === 'codexhost') {
          const { useCodexHostSessionStore } =
            await import('/src/features/codexhost-workspace/codexhost-session-store.ts')
          const session = {
            id: 'example',
            machineId: ref.endpointId,
            workspacePath: ref.path,
            title: '远程会话',
            harness: 'codex',
            createdAt: 1,
            updatedAt: 1,
          }
          useCodexHostSessionStore.setState({
            loadWorkspace: async () => {},
            links: { fixture: 'offline' },
            views: { example: { session, turns: [], interactions: [] } },
            workspaces: {
              'codexhost://fixture/sample': {
                selectedSessionId: scenario.endsWith('draft') ? null : 'example',
                data: { sessions: [session], machineName: 'Demo-Mac.local', link: 'offline' },
              },
            },
          })
        } else {
          const { useCclinkStore } = await import('/src/stores/cclink-store.ts')
          useCclinkStore.setState({
            initialize: async () => {},
            loadSessions: async () => {},
            loadMessages: async () => {},
            activeSessionsRef: ref,
            selectedSessionId: scenario.endsWith('draft') ? null : 'example',
            sessions: scenario.endsWith('draft')
              ? []
              : [
                  {
                    id: 'example',
                    serverId: ref.endpointId,
                    workspacePath: ref.path,
                    workspaceId: ref.workspaceId,
                    status: 'idle',
                    name: '远程会话',
                    createdAt: 1,
                    updatedAt: 1,
                    messageCount: 0,
                    contextUsage: 0,
                  },
                ],
          })
        }
        setWorkspaceStateRef(ref)
        useWorkspaceStore.getState().commitActiveWorkspace(ref)
        useTabStore.setState({ tabs: [], activeTabId: null })
      }, transport)
    console.log('Checking', transport)
    const draft = '草稿-' + transport
    await button.waitFor()
    await input.fill(draft)
    const log = ['开头 ' + transport, ...Array(38).fill('  <日志>'), '末行  '].join('\r\n')
    await input.evaluate((element, text) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', text)
      element.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }),
      )
    }, log)
    await side.locator('.agent-input-card .pasted-text-open').waitFor()
    assert.equal(await composerValue(input), draft)
    await button.click()
    await page.waitForSelector('.workbench-content .agent-panel-center .agent-input:focus')
    assert.equal(await button.getAttribute('data-tab-open'), 'true')
    assert.equal(await composerValue(composer), draft)
    await center.locator('.agent-input-card .pasted-text-open').click()
    const preview = page.locator('.pasted-text-dialog')
    assert.equal(await preview.locator('pre').textContent(), log)
    await page.keyboard.press('Escape')
    await preview.waitFor({ state: 'detached' })
    await side.locator('.agent-input-card .pasted-text-open').click()
    await preview.getByRole('button', { name: '还原为正文' }).click()
    assert.equal(await composerValue(composer), draft + '\n' + log)
    assert.equal(await center.locator('.agent-input-card .pasted-text-open').count(), 0)
    await composer.fill(draft)
    console.log('PASS', transport, 'shared long paste, exact preview, restore')
    assert.equal(await center.locator('[data-agent-action="open-tab"]').count(), 0)
    if (transport === 'local') {
      for (const panel of [side, center]) {
        await panel.locator('.agent-chat-author time').first().waitFor()
        assert.equal(await panel.locator('.agent-chat-author time').count(), 2)
        assert.equal(await panel.locator('.agent-message .message-actions').count(), 4)
      }
      await center.locator('.conversation-edit-title').click()
      await center.getByLabel('会话标题').fill('核对项目计划')
      await center.getByLabel('个人标注').fill('检查草稿和资源')
      await center.getByRole('button', { name: '保存', exact: true }).click()
      for (const panel of [side, center]) {
        assert.equal(
          await panel.locator('.conversation-edit-title strong').textContent(),
          '核对项目计划',
        )
        assert.equal(await panel.locator('.agent-chat-note').textContent(), '检查草稿和资源')
      }
      await side.locator('.agent-chat-note').click()
      await side.getByLabel('会话标题').press('Escape')
      assert.equal(await composerValue(composer), draft)
      // Hold the real settings write until both copies have observed the pending change.
      await page.evaluate(async () => {
        const { useSettingsStore } = await import('/src/stores/settings-store.ts')
        const { updateSettings } = useSettingsStore.getState()
        const ready = new Promise((resolve) => {
          window.finishPermissionWrite = () => {
            useSettingsStore.setState({ updateSettings })
            delete window.finishPermissionWrite
            resolve()
          }
        })
        useSettingsStore.setState({
          updateSettings: async (patch) => {
            if (patch.permissionMode) await ready
            return updateSettings(patch)
          },
        })
      })
      const permission = (panel) => panel.locator('[data-agent-action="permissionMode"]')
      try {
        await permission(center).click()
        await page.locator('.agent-permission-options').getByText('严格', { exact: true }).click()
        assert.equal(await permission(center).isDisabled(), true)
        assert.equal(await permission(side).isDisabled(), true, 'shared permission write pending')
      } finally {
        await page.evaluate(() => window.finishPermissionWrite())
      }
      for (const panel of [side, center]) {
        await panel
          .locator('[data-agent-action="permissionMode"]:enabled')
          .filter({ hasText: '严格' })
          .waitFor()
      }
    }
    if (process.env.CCLINK_AGENT_PAGE_EVIDENCE) {
      const evidence = process.env.CCLINK_AGENT_PAGE_EVIDENCE
      await mkdir(evidence, { recursive: true })
      await page.screenshot({ path: join(evidence, 'session-tab-' + transport + '.png') })
    }
    const expected = await presentation(side)
    assert.deepEqual(await presentation(center), expected, transport)
    assert.equal(expected.actions.filter((action) => action === 'contextUsage').length, 1)
    for (const panel of [center, side]) {
      assert.equal(
        await panel.locator('.agent-context-bar, .agent-resource-bar, .agent-skill-strip').count(),
        0,
      )
      await panel.locator('[data-agent-action="contextUsage"]').click()
      await page.locator('.agent-context-usage-menu').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.agent-context-usage-menu').waitFor({ state: 'hidden' })
      if (transport === 'local') {
        await panel.locator('.agent-resource-empty-trigger').click()
        await page.locator('.agent-resource-menu').waitFor()
        await page.keyboard.press('Escape')
        await page.locator('.agent-resource-menu').waitFor({ state: 'hidden' })
      }
    }
    await composer.fill(draft + '-edit')
    assert.equal(await composerValue(input), draft + '-edit')
    await button.press('Enter')
    await page.waitForSelector('.workbench-content .agent-panel-center .agent-input:focus')
    const ids = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      return useTabStore
        .getState()
        .tabs.filter((t) => ['conversation', 'remote-conversation'].includes(t.type))
        .map((t) => t.id)
    })
    assert.equal(ids.length, 1)
    if (transport === 'local') {
      const originalId = await page.evaluate(async () => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        return useAgentStore.getState().activeConversationId
      })
      await input.fill('/new')
      await input.press('Enter')
      await page.waitForFunction(async (id) => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        return useAgentStore.getState().activeConversationId !== id
      }, originalId)
      await input.fill('另一条未发消息')
      assert.equal(await composerValue(composer), '')
      await composer.fill(draft + '-edit')
      assert.equal(await composerValue(input), '另一条未发消息')
      await page.evaluate(async (id) => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        useAgentStore.getState().switchConversation(id)
      }, originalId)
      await page.waitForFunction(
        (value) => document.querySelector('.agent-panel-side .agent-input')?.textContent === value,
        draft + '-edit',
      )

      await page.evaluate(async () => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        const store = useAgentStore.getState()
        for (let i = 0; i < 20; i++)
          store.addUserMessage(
            i + ' 这条消息随窗口宽度重新换行。'.repeat(10),
            store.activeConversationId,
          )
      })
      for (const panel of [center, side]) await checkConversationLayout(panel)
    }
    if (transport === 'codexhost') {
      const select = (id) =>
        page.evaluate(async (selectedSessionId) => {
          const { useCodexHostSessionStore: store } =
            await import('/src/features/codexhost-workspace/codexhost-session-store.ts')
          const key = 'codexhost://fixture/sample'
          store.setState((state) => ({
            workspaces: { [key]: { ...state.workspaces[key], selectedSessionId } },
          }))
        }, id)
      await select(null)
      await page.waitForFunction(
        () => document.querySelector('.agent-panel-side .agent-input')?.textContent === '',
      )
      await input.fill('另一条未发消息')
      assert.equal(await composerValue(composer), draft + '-edit')
      await select('example')
    }
    const tab = page.locator('.tab-bar [data-workbench-tab-id="' + ids[0] + '"]')
    await tab.hover()
    await tab.locator('.tab-close').click()
    await center.waitFor({ state: 'detached' })
    assert.equal(await button.getAttribute('data-tab-open'), null)
    assert.equal(await composerValue(input), draft + '-edit')
    console.log('PASS', transport, 'open, focus, shared draft, deduplication, close')
  }
} finally {
  try {
    await studio.stop()
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function checkConversationLayout(panel) {
  const result = await panel.evaluate(async (node) => {
    const list = node.querySelector('.agent-messages')
    const handle = node.querySelector('.agent-composer-resize-handle')
    const toolbar = node.querySelector('.agent-composer-toolbar')
    const originalStyle = node.style.cssText
    const settle = async () => {
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame)
    }
    const bottomGap = () => list.scrollHeight - list.clientHeight - list.scrollTop
    const wheel = (deltaY, deltaX = 0) =>
      list.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY, deltaX }))
    // Simulate a resource resolving after the last render, without changing the timeline.
    const expansion = document.createElement('div')
    try {
      Object.assign(node.style, {
        position: 'fixed',
        width: '496px',
        height: '810px',
        transition: 'none',
      })
      await settle()
      const rows = list.querySelectorAll('[data-scroll-message]')
      rows[rows.length - 1].append(expansion)
      expansion.style.height = '220px'
      await settle()
      const afterGrowth = bottomGap()
      wheel(100000)
      await settle()
      wheel(0, 60)
      node.style.height = '750px'
      await settle()
      const afterHorizontal = bottomGap()
      wheel(-1200)
      await settle()
      const top = () => list.getBoundingClientRect().top
      const anchor = [...rows].find((row) => row.getBoundingClientRect().bottom > top())
      const offset = () => anchor.getBoundingClientRect().top - top()
      const before = offset()
      node.style.width = '320px'
      await settle()
      const moved = Math.abs(offset() - before)
      handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientY: 700 }))
      window.dispatchEvent(new PointerEvent('pointermove', { clientY: 0 }))
      window.dispatchEvent(new PointerEvent('pointerup'))
      await settle()
      node.style.height = '480px'
      await settle()
      const clipped = toolbar.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom
      return { afterGrowth, afterHorizontal, moved, clipped, historyGap: bottomGap() }
    } finally {
      expansion.remove()
      handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      node.style.cssText = originalStyle
      await settle()
      wheel(100000)
      await settle()
    }
  })
  console.log('Conversation layout', result)
  assert(Math.abs(result.afterGrowth) < 2, 'Late resource growth hid the last reply')
  assert(Math.abs(result.afterHorizontal) < 2, 'Horizontal scrolling cancelled following')
  assert(result.moved < 2 && result.historyGap > 500, 'Resizing lost the reading position')
  assert(result.clipped <= 0, 'Reducing pane height clipped the composer toolbar')
}
