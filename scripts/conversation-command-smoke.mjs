#!/usr/bin/env node
import { mkdtemp, mkdir, writeFile, rename, rm, symlink, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

// Use an isolated App profile; never restart the user's running Studio instance.
process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await realpath(
  await mkdtemp(join(tmpdir(), 'studio-command-run-smoke-')),
)
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(42000 + Math.floor(Math.random() * 1500))
const studio = createDevelopmentSmoke(import.meta.url, { scenario: 'project-tools' })
const { runDir } = studio
console.log('Smoke directory:', runDir)
const workspace = await mkdtemp(join(studio.home, '.cclink-studio-command-run-smoke-'))
const userData = join(runDir, 'user-data')
await mkdir(userData)
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({
    componentSetupPageSeenVersion: 99,
    lastWorkspacePath: workspace,
    recentWorkspacePaths: [workspace],
  }),
)
await writeFile(
  join(userData, 'workspace-state.json'),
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
function assert(value, message) {
  if (!value) throw new Error(message)
}

const results = []
let page
async function seedMessage(id, source, streaming = false, kind = 'claude-code', tools = []) {
  await page.evaluate(
    async ({ id, source, streaming, kind, tools }) => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const store = useAgentStore.getState()
      const conversation = store.conversations['command-run-smoke']
      const message = {
        id,
        role: 'assistant',
        content: [...tools, { type: 'text', text: source }],
        rawText: source,
        timestamp: Date.now(),
        isStreaming: streaming,
      }
      useAgentStore.setState({
        conversations: {
          ...store.conversations,
          [conversation.id]: { ...conversation, runtimeBinding: { kind }, messages: [message] },
        },
        messages: [message],
      })
    },
    { id, source, streaming, kind, tools },
  )
  await page
    .locator('.conversation-markdown-code-block:visible')
    .first()
    .waitFor({ state: 'visible' })
}
async function sessions() {
  return page.evaluate(() => window.cclinkStudio.terminal.listSessions())
}
async function waitSession(messageId, predicate) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const session = (await sessions()).find(
      (item) => item.codeBlockSource?.messageId === messageId && predicate(item),
    )
    if (session) return session
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Session condition failed: ${messageId}`)
}
function output(session) {
  return (session.outputBuffer ?? []).map((line) => line.text).join('')
}
async function activeTab() {
  return page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const state = useTabStore.getState()
    return state.tabs.find((tab) => tab.id === state.activeTabId) ?? null
  })
}
async function waitForTab(matches) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const tab = await activeTab()
    if (tab && matches(tab)) return tab
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw Error('Expected workbench Tab was not activated')
}
function activeTerminalInput() {
  return page.locator('.terminal-pty-shell:visible .xterm-helper-textarea')
}
async function waitForTerminalView(sessionId) {
  await waitForTab((tab) => tab.terminal?.sessionId === sessionId)
  await activeTerminalInput().waitFor({ state: 'attached', timeout: 10000 })
}

async function centerAgent() {
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('center', 'user')
  })
  await page.locator('.agent-panel-center-shell').waitFor({ timeout: 5000 })
}
async function approve() {
  const button = page.getByRole('button', { name: '允许一次', exact: true })
  await button.waitFor({ state: 'visible' })
  await button.click()
}
async function run(id, command) {
  await seedMessage(id, `\`\`\`sh\n${command}\n\`\`\``)
  await page.getByRole('button', { name: '在终端运行代码块', exact: true }).click()
}
async function terminalInput(text) {
  const input = activeTerminalInput()
  await input.focus()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}
function pass(name) {
  results.push({ name, status: 'pass' })
  console.log(`PASS ${name}`)
}

try {
  await writeFile(
    join(workspace, 'prompt.py'),
    "answer = input('Enter code: ')\nprint('ACK=' + answer, flush=True)\n",
  )
  await writeFile(
    join(workspace, 'password.py'),
    "import getpass\ngetpass.getpass('Password: ')\nprint('PASSWORD-ACCEPTED', flush=True)\n",
  )
  await writeFile(
    join(workspace, 'background.py'),
    "import time\nprint('BACKGROUND-START', flush=True)\ntime.sleep(3)\nprint('BACKGROUND-END', flush=True)\n",
  )
  const browser = await studio.launch()
  page = browser.page
  const dismiss = page.getByRole('button', { name: '关闭首次使用' })
  if (await dismiss.isVisible()) await dismiss.click()
  await page.evaluate(async (path) => {
    await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef({ kind: 'local', path })
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useAgentStore.getState().createConversation({
      id: 'command-run-smoke',
      runtimeBinding: { kind: 'claude-code' },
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

  await seedMessage('streaming', '```sh\npwd\n```', true)
  assert(
    await page.getByRole('button', { name: '在终端运行代码块' }).isDisabled(),
    'Streaming command is executable',
  )
  await seedMessage('incomplete', '```sh\necho incomplete')
  assert(
    (await page.locator('.conversation-markdown-code-run').count()) === 0,
    'Incomplete command is executable',
  )
  await seedMessage('non-shell', '```ts\nconst value = 1\n```')
  assert(
    (await page.locator('.conversation-markdown-code-run').count()) === 0,
    'Non-shell code is executable',
  )
  pass('streaming / incomplete / non-shell blocks cannot run')

  const plan = join(workspace, '方案 1B.md')
  await writeFile(plan, '# 推进计划\n\n文档打开验收')
  await writeFile(join(runDir, 'outside.md'), '# 外部')
  await symlink(join(runDir, 'outside.md'), join(workspace, 'alias.md'))
  const tools = [
    {
      type: 'tool_use',
      id: 'write',
      name: 'editor_write',
      input: { filePath: plan, content: '# 推进计划' },
    },
    { type: 'tool_result', tool_use_id: 'write', content: '{"verified":true,"persisted":true}' },
  ]
  const reply =
    '打开 **《推进计划》** 或 [原文](<方案 1B.md>)\n\nalias.md\n\n\x60pwd\x60 和 \x60ls\x60\n\n\x60\x60\x60sh\npwd\n\x60\x60\x60'
  let docId
  for (const kind of ['codex', 'claude-code', 'claude-local']) {
    await seedMessage(kind, reply, false, kind, tools)
    if (kind === 'codex') await centerAgent()
    await page.getByRole('button', { name: '《推进计划》', exact: true }).click()
    await waitForTab((tab) => tab.filePath === plan)
    await page.getByText('文档打开验收', { exact: true }).first().waitFor({ timeout: 10000 })
    docId ??= (await activeTab()).id
    await page.getByRole('button', { name: '原文', exact: true }).click()
    assert((await activeTab()).id === docId, 'File Tab not reused')
    await page.getByRole('button', { name: 'alias.md', exact: true }).click()
    await page
      .getByText(/文件不在会话所属工作空间内|链接目录需要重新授权/)
      .first()
      .waitFor({ timeout: 5000 })
    assert((await activeTab()).id === docId, 'Followed external symlink')
    const inline = page.locator('.conversation-inline-command button')
    assert((await inline.count()) === 2, 'Missing inline command')
    if (kind === 'codex') await centerAgent()
    await inline.first().click()
    const session = await waitSession(
      kind,
      (s) => s.commandHistory?.length === 1 && output(s).includes(workspace),
    )
    await waitForTerminalView(session.sessionId)
    await inline.first().click()
    assert((await activeTab()).terminal.sessionId === session.sessionId, 'Did not reuse Terminal')
    await inline.last().click()
    const second = await waitSession(
      kind,
      (s) => s.codeBlockSource.inlineIndex === 1 && s.commandHistory?.length === 1,
    )
    await waitForTerminalView(second.sessionId)
    assert(second.sessionId !== session.sessionId, 'Two commands shared a session')
    pass(
      kind +
        ' opens title, reuses document, blocks external link and runs distinct inline commands',
    )
  }

  await writeFile(join(workspace, 'other.md'), '# 推进计划\n\n另一个版本')
  await seedMessage('choose', reply, false, 'codex', [
    ...tools,
    {
      type: 'tool_use',
      id: 'other',
      name: 'Write',
      input: { file_path: 'other.md', content: '# 推进计划' },
    },
    { type: 'tool_result', tool_use_id: 'other', content: 'ok' },
  ])
  const title = page.getByRole('button', { name: '《推进计划》', exact: true })
  await title.click()
  await page
    .getByRole('dialog', { name: '选择同名文档' })
    .getByRole('button', { name: '取消' })
    .click()
  await title.click()
  await page.getByRole('button', { name: 'other.md', exact: true }).click()
  await waitForTab((tab) => tab.filePath === join(workspace, 'other.md'))
  await page.getByText('另一个版本', { exact: true }).first().waitFor({ timeout: 8000 })
  pass('duplicate document titles require a cancellable path selection')

  await run('stale-command', 'mkdir stale-marker')
  const allow = page.getByRole('button', { name: '允许一次', exact: true })
  await allow.waitFor({ state: 'visible' })
  await seedMessage('replacement', '\x60\x60\x60sh\npwd\n\x60\x60\x60')
  await allow.waitFor({ state: 'hidden', timeout: 5000 })
  const stale = await waitSession('stale-command', (s) => s.status === 'idle')
  assert(!stale.processId && !stale.commandHistory?.length, 'Stale message started a command')
  pass('removing the source message cancels pending approval')

  await run('multi-line', 'cd .\nprintf "MULTI-DONE\\n"')
  await approve()
  const multi = await waitSession(
    'multi-line',
    (s) => s.commandHistory?.length === 1 && output(s).includes('MULTI-DONE'),
  )
  await waitForTerminalView(multi.sessionId)
  pass('approved multi-line block starts in one Terminal')

  await seedMessage('background-pwd', '```sh\npwd\n```')
  // Two user clicks in one frame exercise the action's concurrency guard.
  await page.locator('.conversation-markdown-code-run').evaluate((button) => {
    button.click()
    button.click()
  })
  const pwd = await waitSession(
    'background-pwd',
    (s) => s.commandHistory?.length === 1 && output(s).includes(workspace),
  )
  await waitForTerminalView(pwd.sessionId)
  assert(
    (await sessions()).filter((s) => s.codeBlockSource?.messageId === 'background-pwd').length ===
      1,
    'Duplicate session created',
  )
  await page.getByRole('button', { name: '查看终端代码块' }).waitFor()
  await page.screenshot({ path: join(runDir, 'background-command.png') })
  await page.getByRole('button', { name: '查看终端代码块' }).click()
  await waitForTerminalView(pwd.sessionId)
  assert(
    (await activeTab()).terminal.sessionId === pwd.sessionId,
    'View did not attach the original PTY',
  )
  pass('pwd uses conversation cwd, opens in a Terminal Tab, deduplicates and can be viewed')

  await run('background-long', 'python3 background.py')
  await approve()
  const long = await waitSession('background-long', (s) => output(s).includes('BACKGROUND-START'))
  await waitForTerminalView(long.sessionId)
  await page.evaluate(async (id) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    useTabStore.getState().activateTab(id)
  }, docId)
  await waitSession('background-long', (s) => output(s).includes('BACKGROUND-END'))
  assert((await activeTab()).id === docId, 'background output stole focus')
  pass('long command opens Terminal and keeps running when switching tabs')

  await run('dynamic-prompt', 'python3 prompt.py')
  await approve()
  const prompt = await waitSession('dynamic-prompt', (s) => output(s).includes('Enter code:'))
  await waitForTerminalView(prompt.sessionId)
  assert(
    (await activeTab())?.terminal?.sessionId === prompt.sessionId,
    'Dynamic prompt did not reveal its terminal',
  )
  await terminalInput('READY')
  await waitSession('dynamic-prompt', (s) => output(s).includes('ACK=READY'))
  await page.screenshot({ path: join(runDir, 'interactive-command.png') })
  pass('runtime input prompt opens the terminal and accepts real keyboard input')

  await run('password-prompt', 'python3 password.py')
  await approve()
  const password = await waitSession('password-prompt', (s) => output(s).includes('Password:'))
  await waitForTerminalView(password.sessionId)
  assert(
    (await activeTab())?.terminal?.sessionId === password.sessionId,
    'Password prompt did not reveal its terminal',
  )
  await terminalInput('studio-smoke-disposable-secret')
  const passwordDone = await waitSession('password-prompt', (s) =>
    output(s).includes('PASSWORD-ACCEPTED'),
  )
  assert(
    !JSON.stringify(passwordDone).includes('studio-smoke-disposable-secret'),
    'Raw password input was persisted',
  )
  pass('password prompt opens terminal; typed password is not persisted')

  await run('known-interactive', 'read answer; printf "READ=%s\\n" "$answer"')
  await approve()
  const read = await waitSession('known-interactive', (s) => s.status === 'running')
  await waitForTerminalView(read.sessionId)
  assert(
    (await activeTab())?.terminal?.sessionId === read.sessionId,
    'Silent interactive read did not open terminal',
  )
  await terminalInput('LOCAL')
  await waitSession('known-interactive', (s) => output(s).includes('READ=LOCAL'))
  pass('known interactive command opens terminal even without a prompt')

  await run('denied', 'mkdir denied-marker')
  await page.getByRole('button', { name: '拒绝', exact: true }).click()
  await page.getByRole('button', { name: '在终端运行代码块', exact: true }).waitFor()
  const denied = await waitSession('denied', (s) => s.status === 'idle')
  assert(!denied.processId && !denied.commandHistory?.length, 'Denied command started a process')
  pass('permission rejection does not execute')

  await run('missing-directory', 'mkdir never-created')
  await page.getByRole('button', { name: '允许一次', exact: true }).waitFor()
  await rename(workspace, workspace + '-away')
  try {
    await approve()
    const failed = await waitSession('missing-directory', (s) => s.status === 'error')
    assert(!failed.processId, 'Missing cwd fell back to another directory')
    await page.screenshot({ path: join(runDir, 'failed-command.png') })
  } finally {
    await rename(workspace + '-away', workspace)
  }
  pass('directory removed during confirmation fails without a cwd fallback')

  await seedMessage('background-pwd', '```sh\npwd\n```')
  await page.evaluate(async () => {
    const { flushAgentConversationWorkspaceState } = await import('/src/stores/agent-store.ts')
    await flushAgentConversationWorkspaceState()
  })
  await page.reload()
  const restoredButton = page.locator('[data-code-command*="background-pwd"]')
  await restoredButton.waitFor({ timeout: 15000 })
  await restoredButton.click()
  assert(
    (await sessions()).find((s) => s.sessionId === pwd.sessionId)?.commandHistory.length === 1,
    'Reload reran the command',
  )
  pass('renderer reload recovers the original session without rerunning')
  await page.screenshot({ path: join(runDir, 'verified-studio.png') })
  await checkRemote(browser)
  console.log(JSON.stringify({ runDir, workspace, results }, null, 2))
} catch (error) {
  console.error(error)
  if (page) await page.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  console.error(`Evidence: ${runDir}`)
  process.exitCode = 1
} finally {
  if (page && !process.env.CCLINK_COMMAND_SMOKE_KEEP_OPEN)
    for (const session of await sessions().catch(() => [])) {
      await page
        .evaluate((id) => window.cclinkStudio.terminal.terminatePty(id), session.sessionId)
        .catch(() => {})
    }
  if (!process.env.CCLINK_COMMAND_SMOKE_KEEP_OPEN) {
    await studio.stop()
    if (!process.exitCode) await rm(runDir, { recursive: true, force: true })
  }
}

async function checkRemote(browser) {
  const ref = {
    kind: 'remote',
    transport: 'cclink',
    endpointId: 'smoke-agent',
    endpointName: '测试研发机',
    workspaceId: 'smoke-project',
    path: '/remote-only/studio-smoke',
  }
  const session = await browser.fixture('scenario:conversation', ref)
  const inputs = () => browser.fixture('scenario:inputs')
  const change = async (action) => {
    await browser.fixture('scenario:' + action)
    await page.evaluate(async (action) => {
      const { useCclinkStore } = await import('/src/stores/cclink-store.ts')
      const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
      const servers = useCclinkStore.getState().servers
      const status = action === 'disconnect' ? 'offline' : 'online'
      if (servers[0].status === status) await useWorkspaceStore.getState().refreshRemoteStatus()
      else useCclinkStore.setState({ servers: [{ ...servers[0], status }] })
    }, action)
  }
  await page.evaluate(
    async ({ ref, session }) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      const { useCclinkStore } = await import('/src/stores/cclink-store.ts')
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
      await useCclinkStore.getState().initialize()
      const online = {
        initialized: true,
        session: { loggedIn: true, user: { id: 'fixture' } },
        realtime: { state: 'online' },
        connectRealtime: async () => true,
        servers: [{ id: ref.endpointId, status: 'online' }],
      }
      useCclinkStore.setState(online)
      await openWorkspaceRef(ref, { confirmedRemote: true })
      if (useWorkspaceStore.getState().activeWorkspaceRef.path !== ref.path)
        throw Error('Remote activation failed')
      useCclinkStore.setState({
        ...online,
        activeSessionsRef: ref,
        selectedSessionId: session.id,
        sessions: [session],
      })
      await useCclinkStore.getState().loadMessages(session.id, ref)
      useUIStore.getState().setAgentPanelMode('right', 'user')
    },
    { ref, session },
  )
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('《远程计划》').click({ timeout: 10000 })
  const doc = await waitForTab((tab) => tab.remoteFile?.path === ref.path + '/STUDIO_HOME.md')
  await page.waitForFunction(
    () =>
      document.body.innerText.includes('远程文档正文验收') ||
      [...document.querySelectorAll('textarea')].some((el) =>
        el.value.includes('远程文档正文验收'),
      ),
    undefined,
    { timeout: 10000 },
  )
  await button('原文').click()
  assert(
    doc.id === (await activeTab()).id && doc.workspaceRef.endpointId === ref.endpointId,
    'Remote Tab not reused',
  )
  pass('remote tool result and explicit link open the same remote document')
  const runBlock = button('在终端运行代码块')
  const unavailable = page.locator('.conversation-command-unavailable:visible')
  for (const mode of ['no-pty', 'disconnect']) {
    await change(mode)
    await unavailable.first().waitFor({ timeout: 5000 })
    assert(
      !(await page.locator('[data-code-command]:visible').count()),
      'Unavailable remote still allows execution',
    )
    await change('connect')
    await runBlock.waitFor({ timeout: 5000 })
  }
  pass('offline and missing PTY disable execution and reconnect never replays')
  await button('在终端运行行内命令').click()
  const pwd = await waitSession(
    'remote-reply',
    (s) =>
      s.status === 'running' && s.codeBlockSource.inlineIndex === 0 && output(s).includes(ref.path),
  )
  await waitForTerminalView(pwd.sessionId)
  assert(
    pwd.runtime.cwd === ref.path && pwd.runtime.endpointId === ref.endpointId,
    'Wrong remote target',
  )
  await button('查看终端行内命令').click()
  const sent = await inputs()
  assert(
    sent.length === 1 && sent[0].agent === ref.endpointId && sent[0].data === 'pwd\n',
    'Wrong remote PTY input',
  )
  pass('remote inline command opens the matching Terminal and writes to that device once')
  await runBlock.click()
  await button('允许一次').waitFor({ timeout: 5000 })
  await change('disconnect')
  await button('允许一次').waitFor({ state: 'hidden', timeout: 5000 })
  await change('connect')
  await runBlock.click()
  await button('拒绝').click()
  await runBlock.waitFor()
  assert((await inputs()).length === 1, 'Disconnect or denial started a command')
  await runBlock.click()
  await approve()
  const multi = await waitSession(
    'remote-reply',
    (s) => s.status === 'running' && s.sessionId !== pwd.sessionId,
  )
  await waitForTerminalView(multi.sessionId)
  const final = await inputs()
  assert(
    final.length === 2 && final[1].data.includes('pwd\nls'),
    'Expected one multi-line submission',
  )
  pass('remote approvals cancel on disconnect, permit denial and submit a multi-line block once')
}
