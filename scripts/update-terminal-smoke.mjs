#!/usr/bin/env node
// Real-app check: idle terminals are recognised; busy ones are named, shown and ended from the
// update panel. Everything it creates stays in one run directory, printed at the end.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(43500 + Math.floor(Math.random() * 1500))
const studio = createDevelopmentSmoke(import.meta.url)
const { runDir } = studio
const projectA = join(studio.home, 'project-a'),
  projectB = join(studio.home, 'project-b')
const userData = join(runDir, 'user-data')
for (const directory of [projectA, projectB, userData]) await mkdir(directory)
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({ lastWorkspacePath: projectA, recentWorkspacePaths: [projectA, projectB] }),
)
await writeFile(
  join(userData, 'workspace-state.json'),
  JSON.stringify({
    version: 2,
    workspaces: {},
    localWorkspaces: Object.fromEntries(
      [projectA, projectB].map((path) => [
        path.split('/').at(-1),
        {
          workspaceKey: path,
          workspacePath: path,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      ]),
    ),
  }),
)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function assert(value, message) {
  if (!value) throw new Error(message)
}
async function until(read, accept, message) {
  let last
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(200)) {
    last = await read()
    if (accept(last)) return last
  }
  throw new Error(`${message}: ${JSON.stringify(last)}`)
}

let page
const openProject = (path) =>
  page.evaluate(async (path) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef({ kind: 'local', path })
  }, path)
const openTerminal = (path) =>
  page.evaluate(async (path) => {
    const { buildTerminalTabDraft } = await import('/src/utils/terminal-tab.ts')
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const draft = buildTerminalTabDraft({ kind: 'local', path })
    useTabStore.getState().openTab({ ...draft, workspaceRef: { kind: 'local', path } })
    return draft.terminal.sessionId
  }, path)
const activity = (id) => page.evaluate((id) => window.cclinkStudio.terminal.inspectActivity(id), id)
const status = (id) =>
  page.evaluate(
    async (id) =>
      (await window.cclinkStudio.terminal.listSessions()).find((s) => s.sessionId === id)?.status,
    id,
  )
const activeSession = () =>
  page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const { tabs, activeTabId } = useTabStore.getState()
    return tabs.find((tab) => tab.id === activeTabId)?.terminal?.sessionId ?? null
  })
const write = (id, data) =>
  page.evaluate(
    ([id, data]) => window.cclinkStudio.terminal.writePty({ terminalSessionId: id, data }),
    [id, data],
  )
// Automatic installation needs a signed build, so the blocked result is supplied here.
const showBlocked = (id, cwd, command) =>
  page.evaluate(
    async ([id, cwd, command]) => {
      const { useUpdateStore } = await import('/src/stores/update-store.ts')
      const snapshot = {
        ...useUpdateStore.getState().snapshot,
        phase: 'readyToInstall',
        operationId: 'smoke',
        canInstallAutomatically: true,
        error: null,
      }
      const impact = {
        kind: 'terminal',
        severity: 'blocked',
        label: `终端 · ${cwd.split('/').at(-1)}`,
        detail: `${cwd}\n正在运行：${command}`,
        terminal: { sessionId: id, canEnd: true },
      }
      useUpdateStore.setState({
        snapshot,
        panelOpen: true,
        installPreparation: { ok: false, confirmationToken: null, snapshot, impacts: [impact] },
      })
    },
    [id, cwd, command],
  )

try {
  page = (await studio.launch()).page
  await openProject(projectA)
  const idle = await openTerminal(projectA)
  await until(
    () => status(idle),
    (s) => s === 'running',
    'Terminal did not start',
  )
  await until(
    () => activity(idle),
    (a) => a.state === 'idle',
    'Idle shell is not recognised',
  )
  console.log('PASS idle shell is recognised')

  await page.evaluate(async (id) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const { closeTabWithDraftPolicy } = await import('/src/utils/close-tab.ts')
    const tab = useTabStore.getState().tabs.find((t) => t.terminal?.sessionId === id)
    await closeTabWithDraftPolicy(tab.id)
  }, idle)
  await until(
    () => status(idle),
    (s) => s === 'exited',
    'Closed idle terminal kept running',
  )
  console.log('PASS closing an idle terminal ends it')

  const busy = await openTerminal(projectA)
  await until(
    () => status(busy),
    (s) => s === 'running',
    'Terminal did not start',
  )
  await sleep(3_000)
  await write(busy, 'sleep 600\r')
  const work = await until(
    () => activity(busy),
    (a) => a.state === 'busy',
    'Command not detected',
  )
  assert(work.command === 'sleep 600', `Wrong command: ${work.command}`)
  console.log('PASS running command is named')

  await openProject(projectB)
  await showBlocked(busy, projectA, work.command)
  const panel = page.locator('.update-panel')
  await panel.waitFor()
  await page.screenshot({ path: join(runDir, 'update-panel.png') })
  await panel.getByRole('button', { name: '查看', exact: true }).click()
  await until(activeSession, (id) => id === busy, 'The terminal was not opened')
  await page.locator('.xterm').waitFor()
  assert((await panel.count()) === 0, 'Panel still covers the terminal')
  assert((await activity(busy)).state === 'busy', 'Viewing disturbed the command')
  await page.screenshot({ path: join(runDir, 'viewed-terminal.png') })
  console.log('PASS 查看 switches project and opens the running terminal')

  await showBlocked(busy, projectA, work.command)
  await panel.getByRole('button', { name: '结束这些命令并安装' }).click()
  await until(
    () => status(busy),
    (s) => s === 'exited',
    'Listed terminal was not ended',
  )
  console.log('PASS the listed terminal is ended (a dev build stops before installing)')
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => undefined)
  console.error(`FAIL ${error.stack}`)
  process.exitCode = 1
} finally {
  await studio.stop()
  console.log(`Run directory: ${runDir}`)
}
