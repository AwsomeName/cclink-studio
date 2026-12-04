import assert from 'node:assert/strict'
import { join } from 'node:path'

// Both controllers use the real Electron UI; remote sessions remain transport fixtures.
export async function runSessionNavigationParitySmoke({ page, app, ref, localPath, dir }) {
  const resize = (width) =>
    app.evaluate(({ BrowserWindow }, width) => {
      BrowserWindow.getAllWindows()[0].setSize(width, 1000)
    }, width)
  const presentation = (mode) => page.locator(`[data-agent-navigation="${mode}"]`).waitFor()
  // 会话列表只在左侧（2026-12-04）：列表在左侧「会话」侧栏，右栏始终是聊天。
  const list = page.locator('.sidebar-sessions')
  const openList = async () => {
    if (
      !(await list
        .locator('[data-conversation-id]')
        .first()
        .isVisible()
        .catch(() => false))
    )
      await page.locator('button.activity-bar-icon[aria-label="会话"]').click()
    await list.locator('[data-conversation-id]').first().waitFor()
  }
  const measure = () =>
    page.evaluate(() => {
      const rect = (selector) => {
        const { x, width, right } = document.querySelector(selector).getBoundingClientRect()
        return { x, width, right }
      }
      return {
        chat: rect('.agent-workspace-chat'),
        list: rect('.sidebar'),
        workbench: rect('.workbench'),
      }
    })
  const results = {}
  for (const kind of ['local', 'remote']) {
    await resize(1440)
    const sessionId = await page.evaluate(
      async ({ kind, ref, localPath }) => {
        const { useWorkspaceStore, useUIStore } = window.controlsSmoke
        const workspaceRef = kind === 'local' ? { kind: 'local', path: localPath } : ref
        useWorkspaceStore.getState().commitActiveWorkspace(workspaceRef)
        let id = 'idle'
        if (kind === 'local') {
          const { useAgentStore } = await import('/src/stores/agent-store.ts')
          const { createConversationRuntimeForWorkspace } =
            await import('/src/features/agent-conversations/view-model.ts')
          id = useAgentStore.getState().createConversation({
            runtime: createConversationRuntimeForWorkspace(workspaceRef),
            activate: true,
          })
          useAgentStore.getState().renameConversation(id, '本地布局对照')
        }
        const ui = useUIStore.getState()
        ui.hideSidebar()
        ui.setAgentPanelMode('right', 'user')
        ui.setAgentPanelWidth(700)
        ui.setAgentListWidth(200)
        ui.showAgentSessions()
        return id
      },
      { kind, ref, localPath },
    )
    await openList()
    await presentation('chat')
    const before = await measure()
    const row = list.locator(`[data-conversation-id="${sessionId}"]`)
    await row.click()
    await presentation('chat')
    const collapsed = await measure()
    // 在左侧选会话不改变右栏和中间区的宽度。
    assert.deepEqual(collapsed, before, kind)

    const input = page.locator('.agent-workspace-chat .agent-input')
    const height = () => input.evaluate((el) => el.getBoundingClientRect().height)
    await input.fill('')
    const emptyHeight = await height()
    assert.equal(emptyHeight, 64, kind)
    await input.fill(Array.from({ length: 8 }, (_, index) => `第 ${index + 1} 行`).join('\n'))
    const growingHeight = await height()
    assert(growingHeight > emptyHeight && growingHeight < 240, kind)
    await input.fill('多行输入\n'.repeat(50))
    assert.equal(await height(), 240, kind)
    assert(await input.evaluate((el) => el.scrollHeight > el.clientHeight), kind)
    await input.fill('布局对照草稿')

    await resize(860)
    await presentation('chat')
    await openList()
    assert(!(await page.locator('.agent-workspace-chat').evaluate((el) => el.inert)), kind)
    await row.click()
    await presentation('chat')
    assert.equal(await input.inputValue(), '布局对照草稿', kind)
    await resize(1440)
    await presentation('chat')
    assert.deepEqual(await measure(), collapsed, kind)
    await input.fill('')
    assert.equal(await height(), emptyHeight, kind)
    await page.screenshot({ path: join(dir, `${kind}-navigation-parity.png`) })
    results[kind] = { before, collapsed, emptyHeight, growingHeight, maxHeight: 240 }
  }
  assert.deepEqual(
    { ...results.remote, before: undefined, collapsed: undefined },
    { ...results.local, before: undefined, collapsed: undefined },
  )
  return results
}
