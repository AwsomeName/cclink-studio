import { openTestTerminal, writeAndObserve } from './terminal-smoke-pty.mjs'
import { mkdtemp, realpath, rm, mkdir, writeFile, access } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
const directory = await realpath(await mkdtemp(join(tmpdir(), 'terminal-output-')))
console.log('isolated directory', directory)
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT = String(43000 + Math.floor(Math.random() * 1000))
const studio = createDevelopmentSmoke(import.meta.url, { directory, scenario: 'terminal-output' })
try {
  const workspace = join(studio.home, 'project')
  const profile = join(directory, 'user-data')
  await mkdir(workspace, { recursive: true })
  await mkdir(profile)
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace],
    }),
  )
  await writeFile(
    join(profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        [workspace]: {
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
  const { page, fixture } = await studio.launch()
  page.setDefaultTimeout(12000)
  const dismiss = page.getByRole('button', { name: '关闭首次使用' })
  if (await dismiss.isVisible()) await dismiss.click()
  await page.evaluate(async (path) => {
    await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef({ kind: 'local', path })
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    useAgentStore.getState().createConversation({
      id: 'agent-123-smoke',
      activate: true,
      runtimeBinding: { kind: 'codex' },
      runtime: {
        location: 'local',
        transport: 'local',
        backend: 'cclink-studio-agent',
        workspaceRef: { kind: 'local', path },
      },
    })
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('right', 'user')
  }, workspace)
  const target = await openTestTerminal(page, 'Terminal · smoke A')
  const emit = (marker) =>
    writeAndObserve(
      page,
      target.id,
      "printf '%s%s\\n' 'RESULT-' '" + marker + "'\r",
      'RESULT-' + marker,
    )
  await emit('FIRST')
  await page
    .locator('.agent-resource-empty-trigger:visible, .agent-resource-at-btn:visible')
    .first()
    .click()
  await page.locator('.agent-resource-menu-row').filter({ hasText: 'Terminal · smoke A' }).click()
  const chip = page.locator('.agent-resource-chip[data-kind="terminal"]:visible').first()
  await chip.waitFor()
  assert.match(await chip.innerText(), /只读/)
  const binding = await page.evaluate(async () => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const s = useAgentStore.getState(),
      c = s.conversations[s.activeConversationId]
    const ref = c.mountedResources.find((r) => r.kind === 'terminal').ref
    return { tabId: ref.tabId, conversationId: c.id, key: ref.terminalMount }
  })
  assert.equal(binding.tabId, target.tabId)
  await fixture('scenario:bind', { ...binding, workspaceKey: workspace })
  const read = async () => {
    const r = await fixture('scenario:read')
    assert.ok(!r.isError, r.content[0].text)
    return JSON.parse(r.content[0].text).output
  }
  assert.match(await read(), /RESULT-FIRST/)
  await emit('SECOND')
  assert.match(await read(), /RESULT-SECOND/)
  await page.evaluate(async (id) => {
    const { useTerminalStore } = await import('/src/stores/terminal-store.ts')
    useTerminalStore.getState().clearOutput(id)
  }, target.id)
  assert.doesNotMatch(await read(), /RESULT-/)
  await chip.locator('.agent-resource-chip-close').click()
  assert.equal((await fixture('scenario:read')).isError, true)
  await fixture('scenario:release')
  console.log('PASS Electron PTY → @ mount → MCP → latest → clear → revoke')
} finally {
  await studio.stop()
  await rm(directory, { recursive: true, force: true })
  await assert.rejects(access(directory), { code: 'ENOENT' })
}
