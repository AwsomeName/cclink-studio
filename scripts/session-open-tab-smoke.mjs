// Real Studio renderer in an isolated profile. Remote projects use offline store fixtures.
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
  }, workspace)
  const side = page.locator('.agent-panel-side')
  const button = side.locator('[data-agent-action="open-tab"]')
  const input = side.locator('[data-agent-landmark="composer"] textarea')
  const center = page.locator('.workbench-content .agent-panel-center')
  const composer = center.locator('[data-agent-landmark="composer"] textarea')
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
    await button.click()
    await page.waitForSelector('.workbench-content .agent-panel-center textarea:focus')
    assert.equal(await button.getAttribute('data-tab-open'), 'true')
    assert.equal(await composer.inputValue(), draft)
    assert.equal(await center.locator('[data-agent-action="open-tab"]').count(), 0)
    await composer.fill(draft + '-edit')
    assert.equal(await input.inputValue(), draft + '-edit')
    await button.press('Enter')
    await page.waitForSelector('.workbench-content .agent-panel-center textarea:focus')
    const ids = await page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      return useTabStore
        .getState()
        .tabs.filter((t) => ['conversation', 'remote-conversation'].includes(t.type))
        .map((t) => t.id)
    })
    assert.equal(ids.length, 1)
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
        () => document.querySelector('.agent-panel-side textarea')?.value === '',
      )
      await input.fill('另一条未发消息')
      assert.equal(await composer.inputValue(), draft + '-edit')
      await select('example')
    }
    const tab = page.locator('.tab-bar [data-workbench-tab-id="' + ids[0] + '"]')
    await tab.hover()
    await tab.locator('.tab-close').click()
    await center.waitFor({ state: 'detached' })
    assert.equal(await button.getAttribute('data-tab-open'), null)
    assert.equal(await input.inputValue(), draft + '-edit')
    console.log('PASS', transport, 'open, focus, shared draft, deduplication, close')
  }
} finally {
  try {
    await studio.stop()
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}
