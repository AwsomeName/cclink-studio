#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

// Real Electron, service, IPC and controller; only the remote transport is a fixture.
// Uses an existing dev renderer and a separate profile, without signing in or sending remote work.
const rootDir = fileURLToPath(new URL('..', import.meta.url))
const rendererOrigin =
  process.argv.find((value) => value.startsWith('--renderer='))?.slice('--renderer='.length) ||
  'http://localhost:5173'
const runDir = await mkdtemp(join(tmpdir(), 'studio-tool-approval-'))
const bundlePath = join(runDir, 'remote-service.cjs')
const setupPath = join(runDir, 'setup.cjs')
const entryPath = join(runDir, 'remote-service-entry.ts')
const userData = join(runDir, 'user-data')
await mkdir(userData)
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({
    browserAutomationMode: 'legacy-cdp',
    componentSetupPageSeenVersion: 99,
  }),
)
await symlink(join(rootDir, 'node_modules'), join(runDir, 'node_modules'), 'dir')
await writeFile(
  entryPath,
  `export { CclinkRemoteService } from ${JSON.stringify(join(rootDir, 'src/main/cclink-remote/cclink-remote-service.ts'))};
export { PermissionManager } from ${JSON.stringify(join(rootDir, 'src/main/mcp/permission.ts'))};
export { AgentToolAuthorizationBroker } from ${JSON.stringify(join(rootDir, 'src/main/agent-core/tools/agent-tool-authorization-broker.ts'))};
export { createCclinkEnvelope } from ${JSON.stringify(join(rootDir, 'src/shared/cclink.ts'))};`,
)
await build({
  configFile: false,
  root: rootDir,
  logLevel: 'warn',
  build: {
    ssr: entryPath,
    outDir: runDir,
    emptyOutDir: false,
    minify: false,
    rollupOptions: { output: { format: 'cjs', entryFileNames: 'remote-service.cjs' } },
  },
})
await writeFile(
  setupPath,
  `const { app } = require('electron');
app.setPath('home', ${JSON.stringify(runDir)});
app.setPath('documents', ${JSON.stringify(runDir)});
globalThis.toolApprovalModule = require(${JSON.stringify(bundlePath)});`,
)
let app, page
try {
  app = await _electron.launch({
    executablePath: electronPath,
    args: ['-r', setupPath, rootDir],
    cwd: rootDir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: rendererOrigin,
      CCLINK_STUDIO_TEST_USER_DATA_PATH: userData,
      CLAUDE_CONFIG_DIR: join(runDir, 'claude-config'),
    },
    timeout: 30_000,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  const fixture = await app.evaluate(async ({ ipcMain, BrowserWindow }) => {
    const {
      CclinkRemoteService,
      createCclinkEnvelope,
      PermissionManager,
      AgentToolAuthorizationBroker,
    } = globalThis.toolApprovalModule
    const ref = {
      kind: 'remote',
      transport: 'cclink',
      endpointId: 'approval-fixture-agent',
      workspaceId: 'approval-fixture-workspace',
      path: '/approval-fixture',
    }
    const session = {
      id: 'approval-fixture-session',
      name: '计划审批回归',
      serverId: ref.endpointId,
      workspaceId: ref.workspaceId,
      workspacePath: ref.path,
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
      messageCount: 0,
      contextUsage: 0,
    }
    const service = new CclinkRemoteService({}, null, {
      load: async () => ({ version: 1, sessions: [session], messages: {} }),
      save: async () => {},
    })
    await service.initialize()
    const permissions = new PermissionManager(BrowserWindow.getAllWindows()[0])
    const broker = new AgentToolAuthorizationBroker(permissions)
    service.setToolAuthorizationHost({
      planRemoteToolAuthorization: (input) => broker.planRemoteTool(input),
      getPermissionMode: () => permissions.getMode(),
    })
    const originalSettingsSet = ipcMain._invokeHandlers.get('settings:set')
    ipcMain.removeHandler('settings:set')
    ipcMain.handle('settings:set', async (event, input) => {
      const result = await originalSettingsSet(event, input)
      if (result.success) permissions.setMode(result.settings.permissionMode)
      return result
    })
    service.connect = async () => ({ state: 'online' })
    service.getStatus = async () => ({
      ref,
      state: 'online',
      compatibility: 'compatible',
      workspacePath: ref.path,
      capabilities: {
        file: { tree: false, read: false },
        shell: { pty: false },
        agent: { session: true, stream: true },
      },
    })
    let automaticAck = false
    const sent = []
    const listeners = new Set()
    service.getRequestRouter().attach({
      sendMessage: async (serverId, message) => {
        sent.push({ serverId, message })
        if (automaticAck)
          queueMicrotask(() => {
            for (const listener of listeners)
              listener({
                serverId,
                message: {
                  ...createCclinkEnvelope('tool_approval_ack', { request_id: message.request_id }),
                  session_id: message.session_id,
                  tool_use_id: message.tool_use_id,
                  approved: message.approved,
                  status: 'accepted',
                },
              })
          })
      },
      onMessage: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    })
    service.onRealtimeEvent((event) => {
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send('cclink:realtimeEvent', event)
    })
    const handle = (channel, fn) => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, (_event, input) => fn(input))
    }
    handle('remote:getStatus', () => service.getStatus())
    handle('cclink:listSessions', () => [session])
    handle('cclink:listMessages', () => service.listMessages(session.id))
    handle('cclink:resolveToolApproval', (input) => service.resolveToolApproval(input))
    const emit = (message) => service.handleProtocolMessage(ref.endpointId, message)
    const event = {
      ...createCclinkEnvelope('agent_tool', { request_id: 'plan-request' }),
      session_id: session.id,
      msg_id: 'plan-message',
      tool: 'ExitPlanMode',
      tool_use_id: 'plan-tool',
      input: { plan: '仅验证审批卡，不运行远程命令。' },
      state: 'pending',
      requires_approval: true,
    }
    globalThis.toolApprovalSmoke = {
      sent,
      async requestApproval() {
        service.activeAgentRequests.set(session.id, {
          requestId: 'plan-request',
          permissionMode: permissions.getMode(),
        })
        await emit({ ...event, cc_type: 'stream_start' })
        await emit({ ...event, state: 'executing', requires_approval: undefined })
        await emit(event)
      },
      ack() {
        const response = {
          ...createCclinkEnvelope('tool_approval_ack', {
            request_id: sent[0].message.request_id,
          }),
          session_id: session.id,
          tool_use_id: event.tool_use_id,
          approved: true,
          status: 'accepted',
        }
        for (const listener of listeners) listener({ serverId: ref.endpointId, message: response })
      },
      async replay() {
        await emit({
          ...event,
          request_id: undefined,
          state: 'executing',
          requires_approval: false,
        })
        await emit(event)
      },
      async complete() {
        await emit({ ...event, state: 'completed', requires_approval: false, output: '计划已确认' })
        await emit({
          ...event,
          cc_type: 'stream_end',
          exit_code: 0,
          final_text: 'APPROVAL_SMOKE_COMPLETED',
        })
      },
      async finishPolicy() {
        await emit({
          ...event,
          cc_type: 'stream_end',
          request_id: 'policy-run',
          exit_code: 0,
          final_text: 'STRICT_DONE',
        })
      },
      async regularTools(requestId = 'policy-run') {
        automaticAck = true
        service.activeAgentRequests.set(session.id, {
          requestId,
          permissionMode: permissions.getMode(),
        })
        service.setSessionStatus(session.id, 'active')
        service.emitRealtime({ type: 'sessions', serverId: ref.endpointId, sessionId: session.id })
        for (const [id, tool, input] of [
          ['read', 'Read', { file_path: '/approval-fixture/a.ts' }],
          ['write', 'Write', { file_path: '/approval-fixture/a.ts', content: 'export {}' }],
          ['build', 'Bash', { command: 'pnpm build', cwd: ref.path }],
        ])
          await emit({
            ...event,
            request_id: requestId,
            tool_use_id: requestId + '-' + id,
            msg_id: requestId + '-' + id,
            tool,
            input,
          })
      },
      async deleteTool() {
        await emit({
          ...event,
          request_id: 'next-run',
          tool_use_id: 'delete',
          tool: 'Bash',
          input: { command: 'rm canary' },
        })
      },
      snapshot: () => service.listMessages(session.id),
    }
    return { ref, session }
  })
  await page.evaluate(async ({ ref, session }) => {
    const queueModule = await (
      await fetch('/src/features/cclink-remote/remote-message-queue.ts')
    ).text()
    const storeUrl = queueModule.match(/from "([^"]*\/cclink-store\.ts[^"]*)"/)[1]
    const { useCclinkStore } = await import(storeUrl)
    const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    const { useSettingsStore } = await import('/src/stores/settings-store.ts')
    if (!(await useSettingsStore.getState().updateSettings({ permissionMode: 'strict' }))) {
      throw new Error('Could not set the initial strict policy')
    }
    await useCclinkStore.getState().initialize()
    useCclinkStore.setState({
      initialized: true,
      realtime: { state: 'online' },
      session: { loggedIn: true, user: { id: 'fixture-account' } },
      sessions: [session],
      selectedSessionId: session.id,
      activeSessionsRef: ref,
      connectRealtime: async () => true,
    })
    useWorkspaceStore.getState().commitActiveWorkspace(ref)
    useUIStore.getState().setAgentPanelMode('right', 'user')
  }, fixture)
  const panel = page.locator('[data-agent-panel-runtime="remote"]').first()
  await panel.locator('textarea').waitFor({ state: 'visible' })
  await app.evaluate(() => globalThis.toolApprovalSmoke.requestApproval())
  const approve = panel.getByRole('button', { name: '允许本次操作', exact: true })
  await approve.waitFor()
  const firstUse = page.getByRole('button', { name: '关闭首次使用' })
  if (await firstUse.isVisible()) await firstUse.click()
  assert.equal(await approve.count(), 1)
  assert.equal(await app.evaluate(() => globalThis.toolApprovalSmoke.sent.length), 0)
  await page.screenshot({ path: join(runDir, 'approval-visible.png') })
  await approve.click()
  const waiting = panel.getByRole('button', { name: '等待 Agent 确认…', exact: true })
  await waiting.waitFor()
  assert(await waiting.isDisabled())
  assert.equal(await app.evaluate(() => globalThis.toolApprovalSmoke.sent.length), 1)
  await app.evaluate(() => globalThis.toolApprovalSmoke.ack())
  await waiting.waitFor({ state: 'hidden' })
  await app.evaluate(() => globalThis.toolApprovalSmoke.replay())
  assert.equal(await approve.count(), 0)
  assert.equal(await app.evaluate(() => globalThis.toolApprovalSmoke.sent.length), 1)
  await app.evaluate(() => globalThis.toolApprovalSmoke.complete())
  await panel.getByText('APPROVAL_SMOKE_COMPLETED', { exact: true }).waitFor()
  await page.screenshot({ path: join(runDir, 'approval-completed.png') })
  const messages = await app.evaluate(() => globalThis.toolApprovalSmoke.snapshot())
  assert.equal(messages.find((message) => message.type === 'agentTool').tool.state, 'completed')
  // The actual shared menu persists through settings:set; the fixture only replaces the remote transport.
  await panel.locator('[data-agent-action="permissionMode"]').click()
  await page.getByRole('button', { name: '严格 所有工具操作都先确认', exact: true }).click()
  await panel.locator('[data-agent-action="permissionMode"]').filter({ hasText: '严格' }).waitFor()
  await app.evaluate(() => globalThis.toolApprovalSmoke.regularTools())
  await approve.nth(2).waitFor()
  assert.equal(await approve.count(), 3)
  assert.equal(await app.evaluate(() => globalThis.toolApprovalSmoke.sent.length), 1)
  await page.screenshot({ path: join(runDir, 'strict-three-confirmations.png') })
  await panel.locator('[data-agent-action="permissionMode"]').click()
  await page
    .getByRole('button')
    .filter({ has: page.locator('strong', { hasText: '自动（AI 自评）' }) })
    .click()
  await page.waitForFunction(
    async () => (await window.cclinkStudio.settings.getAll()).permissionMode === 'auto',
  )
  await panel.getByText(/本轮仍为「严格」，下一轮使用「自动（AI 自评）」/).waitFor()
  assert.equal(await approve.count(), 3)
  assert.equal(await app.evaluate(() => globalThis.toolApprovalSmoke.sent.length), 1)
  // Resolve each retained request explicitly before the remote turn can finish.
  for (let i = 2; i >= 0; i--) {
    await approve.nth(i).click()
    await approve.nth(i).waitFor({ state: 'hidden' })
  }
  const retained = await app.evaluate(() =>
    globalThis.toolApprovalSmoke.sent.slice(1).map((item) => item.message),
  )
  assert.equal(retained.length, 3)
  assert(retained.every((item) => item.approved && item.explicit_user_decision === true))
  await app.evaluate(() => globalThis.toolApprovalSmoke.finishPolicy())
  await approve.first().waitFor({ state: 'hidden' })
  await app.evaluate(() => globalThis.toolApprovalSmoke.regularTools('next-run'))
  assert.equal(await app.evaluate(() => globalThis.toolApprovalSmoke.sent.length), 7)
  const decisions = await app.evaluate(() =>
    globalThis.toolApprovalSmoke.sent.slice(4).map((item) => item.message),
  )
  assert(decisions.every((item) => item.approved && item.explicit_user_decision === false))
  await page.screenshot({ path: join(runDir, 'automatic-regular-tools.png') })
  await app.evaluate(() => globalThis.toolApprovalSmoke.deleteTool())
  await approve.waitFor()
  await panel.getByText('删除类操作（rm）需要逐次确认', { exact: true }).waitFor()
  assert.equal(await app.evaluate(() => globalThis.toolApprovalSmoke.sent.length), 7)
  await page.screenshot({ path: join(runDir, 'delete-still-confirmed.png') })
  await panel.getByRole('button', { name: '拒绝', exact: true }).click()
  await approve.waitFor({ state: 'hidden' })
  const rejection = await app.evaluate(() => globalThis.toolApprovalSmoke.sent.at(-1).message)
  assert.equal(rejection.approved, false)
  assert.equal(rejection.explicit_user_decision, true)
  assert.equal(
    await page.evaluate(async () => (await window.cclinkStudio.settings.getAll()).permissionMode),
    'auto',
  )
  await page.reload()
  assert.equal(
    await page.evaluate(async () => (await window.cclinkStudio.settings.getAll()).permissionMode),
    'auto',
  )
  await writeFile(
    join(runDir, 'result.json'),
    JSON.stringify(
      {
        ok: true,
        remoteTransportStubbed: true,
        messages,
        checks: [
          'manual ACK and replay',
          'strict mode',
          'pending approvals stay strict until next turn',
          'continuous read/write/build',
          'delete refusal',
          'settings persisted',
        ],
        decisions,
      },
      null,
      2,
    ),
  )
  console.log(JSON.stringify({ ok: true, remoteTransportStubbed: true, runDir }))
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  await writeFile(join(runDir, 'failure.txt'), String(error))
  console.error(JSON.stringify({ ok: false, runDir, error: String(error) }))
  process.exitCode = 1
} finally {
  await app?.close().catch(() => {})
}
