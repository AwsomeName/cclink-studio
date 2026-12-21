import { openTestTerminal, writeAndObserve } from './terminal-smoke-pty.mjs'
// Explicit opt-in only. Uses real CLI logins, sends synthetic terminal output to paid models.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import {
  mkdtemp,
  realpath,
  rm,
  mkdir,
  writeFile,
  access,
  copyFile,
  readFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
const kind = process.argv[2]
assert(['codex', 'claude-local', 'claude-code', 'opencode'].includes(kind))
const binding = kind === 'opencode' ? { kind: 'acp', implementationId: 'opencode' } : { kind }
const directory = await realpath(await mkdtemp(join(tmpdir(), 'terminal-acceptance-')))
console.log(kind, directory)
const tag = () => randomBytes(7).toString('hex').toUpperCase()
const conversation = 'agent-' + Date.now() + '-' + tag().toLowerCase()
const other = tag()
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT = String(43000 + Math.floor(Math.random() * 3000))
for (const key of Object.keys(process.env))
  if (/^(ANTHROPIC_|CLAUDE_|OPENAI_)|^CLAUDECODE$/.test(key)) delete process.env[key]
process.env.SHELL = '/bin/sh'
const consumer = kind === 'opencode' ? 'opencode' : kind === 'claude-code' ? 'claude' : undefined
if (consumer) process.env.CCLINK_TERMINAL_TEST_CONSUMER = consumer
const studio = createDevelopmentSmoke(import.meta.url, {
  directory,
  requires: 'agent',
  scenario: consumer ? 'terminal-live' : undefined,
})
const path = join(studio.home, 'project')
const profile = join(directory, 'user-data')
let page
try {
  assert(!studio.offline)
  if (consumer) {
    const root = join(homedir(), 'Library/Application Support/CCLink Studio/runtime-components')
    const sub = consumer === 'claude' ? 'claude-runtime/darwin-arm64' : 'opencode'
    const version =
      consumer === 'claude' ? '2.1.211' : (await readFile(join(root, sub, 'active'), 'utf8')).trim()
    assert(/^\d+\.\d+\.\d+$/.test(version))
    const target = join(profile, 'runtime-components', sub)
    await mkdir(join(target, version), { recursive: true })
    for (const file of consumer === 'claude'
      ? ['claude', 'install-record.json']
      : ['opencode', 'models.json']) {
      await copyFile(join(root, sub, version, file), join(target, version, file))
    }
    if (consumer === 'opencode') await writeFile(join(target, 'active'), version)
    console.log('runtime', version)
  }
  await mkdir(path, { recursive: true })
  await mkdir(profile, { recursive: true })
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      lastWorkspacePath: path,
      recentWorkspacePaths: [path],
      permissionMode: 'auto',
      ...(consumer === 'claude'
        ? { claudeRuntimeSource: 'managed', claudeManagedVersion: '2.1.211' }
        : {}),
    }),
  )
  await writeFile(
    join(profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        [path]: {
          workspaceKey: path,
          workspacePath: path,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
  ;({ page } = await studio.launch())
  page.setDefaultTimeout(15000)
  const dismiss = page.getByRole('button', { name: '关闭首次使用' })
  if (await dismiss.isVisible()) await dismiss.click()
  if (consumer)
    binding.selection = await page.evaluate(
      async ({ consumer, locationModelPath }) => {
        const { selectionOf } = await import('/@fs/' + locationModelPath)
        const r = await window.cclinkStudio.credentials.connections({ action: 'status' })
        if (!r.success || r.state.items.length !== 1) throw Error('missing linked model')
        return selectionOf(r.state.items[0], consumer)
      },
      { consumer, locationModelPath: join(process.cwd(), 'src/shared/model-connections.ts') },
    )
  await page.evaluate(
    async ({ path, conversation, binding }) => {
      await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef({ kind: 'local', path })
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      useAgentStore.getState().createConversation({
        id: conversation,
        activate: true,
        runtimeBinding: binding,
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: { kind: 'local', path },
        },
      })
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useUIStore.getState().setAgentPanelMode('right', 'user')
      const api = window.cclinkStudio.agent
      window.testAgent = () => useAgentStore.getState().conversations[conversation]
      api.onStreamEvent((e) => {
        if (e.conversationId === conversation) window.turn?.events.push(e)
      })
      api.onError((e) => {
        if (e.conversationId === conversation && window.turn)
          window.turn.error = e.code + ' ' + e.message
      })
      api.onComplete((e) => {
        if (e.conversationId === conversation && window.turn) window.turn.complete = true
      })
    },
    { path, conversation, binding },
  )
  function print(id, tag, state) {
    const clear = state.startsWith('FAIL') || state.startsWith('UNMOUNTED') ? '\\033[2J' : ''
    const data = "printf '" + clear + "%s %s%s\\n' '" + state + "' 'RUN-' '" + tag + "'\r"
    return writeAndObserve(page, id, data, 'RUN-' + tag)
  }
  const { id: a, tabId } = await openTestTerminal(page, 'Terminal · smoke A')
  const first = tag()
  await print(a, first, 'FAIL Worker Timeout')
  await page
    .locator('.agent-resource-empty-trigger:visible, .agent-resource-at-btn:visible')
    .first()
    .click()
  await page.locator('.agent-resource-menu-row').filter({ hasText: 'Terminal · smoke A' }).click()
  const chip = page.locator('.agent-resource-chip[data-kind="terminal"]:visible').first()
  await chip.waitFor()
  assert.match(await chip.innerText(), /只读/)
  assert.equal(
    await page.evaluate(
      () => window.testAgent().mountedResources.find((r) => r.kind === 'terminal')?.ref.tabId,
    ),
    tabId,
  )
  const { id: b } = await openTestTerminal(page, 'Terminal · smoke B')
  assert.notEqual(a, b)
  await print(b, other, 'UNMOUNTED')
  const ask = async (prompt, marker, deny = false) => {
    if (consumer)
      assert.equal(
        await page.evaluate(() => window.testAgent().runtimeBinding.selection?.model),
        'deepseek-flash',
      )
    await page.evaluate(() => {
      window.turn = { events: [], start: window.testAgent().messages.length }
    })
    const input = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
    await input.fill(prompt)
    await page.locator('[data-agent-action="send"]:visible').last().click()
    const start = Date.now()
    console.log(kind, 'sent', deny ? 'reject' : 'read')
    let rejected = false
    while (Date.now() - start < 180000) {
      const state = await page.evaluate(async () => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        const c = window.testAgent()
        const sys = c.messages.slice(window.turn.start).find((m) => m.role === 'system')
        return {
          failure: sys && JSON.stringify(sys.content).slice(0, 170),
          status: c.runStatus,
          ended: !!(window.turn.error || window.turn.complete),
          pending: useAgentStore.getState().pendingConfirmations.map((e) => e.toolName),
        }
      })
      if (state.failure?.includes('发送失败') || (state.failure && state.status === 'failed'))
        throw Error(state.failure)
      if (
        Date.now() - start > 12000 &&
        !state.ended &&
        (await page.evaluate(
          () =>
            window.turn.events.length === 0 &&
            window.testAgent().messages.length === window.turn.start,
        ))
      ) {
        throw Error(
          'Message not sent: ' +
            (await page.evaluate(() =>
              [...document.querySelectorAll('[role=dialog],.agent-panel,.agent-notice')]
                .map((e) => e.innerText.slice(-240))
                .join('')
                .slice(-400),
            )),
        )
      }
      if (state.ended) break
      if (Date.now() - start > 9000 && !state.status)
        throw Error(
          'no active run ' +
            (state.failure || (await page.locator('[role="dialog"]').allTextContents()))
              .toString()
              .slice(0, 130),
        )
      if (state.pending.length) {
        if (!deny || state.pending.some((n) => n !== 'terminal_read_output'))
          throw Error('unexpected approval ' + state.pending.join(','))
        await page.getByRole('button', { name: '拒绝', exact: true }).last().click()
        rejected = true
      }
      await page.waitForTimeout(350)
    }
    await page.waitForTimeout(300)
    const report = await page.evaluate(
      ({ marker, other }) => {
        const t = window.turn,
          c = window.testAgent(),
          blocks = c.messages
            .slice(t.start)
            .filter((m) => m.role === 'assistant')
            .flatMap((m) => m.content)
        const text = blocks
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('')
        const tools = blocks.filter((b) => b.type === 'tool_use').map((b) => b.name)
        const results = blocks.filter((b) => b.type === 'tool_result')
        const summary = JSON.stringify(results)
        return {
          binding: c.runtimeBinding?.kind,
          implementation: c.runtimeBinding?.implementationId,
          complete: t.complete,
          status: c.runStatus,
          sys: c.messages
            .slice(t.start)
            .filter((m) => m.role === 'system')
            .map((m) => JSON.stringify(m.content).slice(0, 160)),
          error: t.error?.slice(0, 180),
          events: t.events.length,
          tools,
          results: results.length,
          summary: summary.match(/读取 [^"\\]{1,100}/)?.[0],
          outputLeaked: summary.includes(marker),
          correct: text.includes(marker),
          wrong: JSON.stringify(t.events).includes(other),
          answer: text.slice(-230),
        }
      },
      { marker, other },
    )
    console.log(
      kind,
      JSON.stringify({ ...report, rejected, ms: Date.now() - start }).replace(
        /(sk-|Bearer |token=)[\w.-]+/gi,
        '[redacted]',
      ),
    )
    if (!deny) assert.match(report.summary ?? '', /读取 .+ · [1-9]\d* 行/)
    if (deny) assert(!report.summary)
    assert.equal(report.binding, binding.kind)
    if (kind === 'opencode') assert.equal(report.implementation, 'opencode')
    assert(report.complete && !report.error, 'turn failed')
    assert.equal(report.wrong, false)
    assert.equal(report.outputLeaked, false)
    assert(
      report.tools.some((n) => n?.includes('terminal_read_output')) &&
        report.tools.every((n) => n === 'ToolSearch' || n?.includes('terminal_read_output')),
      'terminal_read_output only',
    )
    assert.equal(report.correct, !deny)
    if (deny) assert(rejected)
  }
  await ask(
    '你看看，报错了。只读我挂载的终端，原样回复最后一条测试结果行，包含 RUN 编号。不要执行命令或读文件。',
    first,
  )
  const second = tag()
  await print(a, second, 'PASS Worker')
  await ask('现在呢？重新读取挂载的终端，只回最新结果行和 RUN 编号。不要执行命令或读文件。', second)
  const third = tag()
  await print(a, third, 'RESTRICTED')
  await page.evaluate(async () => {
    const { useSettingsStore } = await import('/src/stores/settings-store.ts')
    await useSettingsStore.getState().updateSettings({ permissionMode: 'strict' })
  })
  await ask(
    '再读一次挂载终端，回复最新 RUN 编号。若拒绝则仅回复已拒绝。不得执行命令或读文件。',
    third,
    true,
  )
  assert.doesNotMatch(await readFile(studio.logFile, 'utf8'), /非法 Terminal 状态迁移/)
  console.log('PASS', kind)
} catch (e) {
  if (page)
    console.log(
      'ui',
      await page
        .evaluate(() => ({
          status: window.testAgent?.()?.status,
          errors: Array.from(document.querySelectorAll('.toast,.agent-panel-notice')).map((e) =>
            e.textContent.slice(0, 120),
          ),
        }))
        .catch(() => null),
    )
  console.error(String(e).slice(0, 460))
  process.exitCode = 1
} finally {
  try {
    await studio.stop()
  } finally {
    await rm(directory, { recursive: true, force: true })
    await assert.rejects(access(directory), { code: 'ENOENT' })
  }
}
