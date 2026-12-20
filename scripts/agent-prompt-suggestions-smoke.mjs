#!/usr/bin/env node
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { openSync, closeSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

// Default uses a synthetic terminal event and prediction with real Electron, settings and input.
// Live runs make up to three short requests, including the edited follow-up.
const live = process.argv.find((a) => a.startsWith('--live='))?.slice(7)
if (live && !['codex', 'claude-local', 'claude-code'].includes(live))
  throw Error('Unsupported runtime')
process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(homedir(), '.studio-suggestions-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(43500 + Math.floor(Math.random() * 1000))
const { runDir, logFile, rendererOrigin, rootDir } = createSmokeRuntime(import.meta.url)
const workspace = join(runDir, 'workspace')
console.log(JSON.stringify({ runDir, live }))
const userData = join(runDir, 'user-data')
let child
let browser
let page
const id = 'agent-123-suggestions'
const assert = (value, message) => {
  if (!value) throw new Error(message)
}

try {
  await mkdir(workspace)
  await mkdir(userData)
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      ...(live === 'claude-code' && {
        claudeRuntimeSource: 'custom',
        claudeCodePath:
          process.env.STUDIO_SUGGESTION_RUNTIME ||
          join(
            rootDir,
            '.agent-runtime-staging',
            process.platform + '-' + process.arch,
            process.platform === 'win32' ? 'claude.exe' : 'claude',
          ),
      }),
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
        'follow-up-smoke': {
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
  const fd = openSync(logFile, 'w')
  try {
    child = spawn('bash', ['scripts/dev.sh'], {
      cwd: rootDir,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '',
        CCLINK_STUDIO_TEST_USER_DATA_PATH: userData,
        CCLINK_STUDIO_RENDERER_PORT: new URL(rendererOrigin).port,
      },
      detached: true,
      stdio: ['ignore', fd, fd],
    })
  } finally {
    closeSync(fd)
  }
  const deadline = Date.now() + 120000
  while (Date.now() < deadline) {
    assert(child.exitCode === null && !child.signalCode, 'Studio exited during startup')
    const log = await readFile(logFile, 'utf8').catch(() => '')
    const match = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)
    if (match) {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${match[1]}`)
      page = browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((candidate) => candidate.url().startsWith(rendererOrigin))
      if (page) break
      await browser.close()
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  assert(page, 'Studio renderer did not start')
  await page.waitForSelector('.main-window', { timeout: 75000 })
  await page
    .getByRole('button', { name: '关闭首次使用' })
    .first()
    .click({ timeout: 3000 })
    .catch(() => {})
  // Configure a disposable account in the normal settings UI. The test never
  // reads a key or points Electron at the user's real profile.
  if (live === 'claude-code') {
    await page.evaluate(async () => {
      const { useAppPageStore } = await import('/src/stores/app-page-store.ts')
      useAppPageStore.getState().openSettings('provider-keys')
    })
    console.log(
      '在临时设置中添加测试连接，在「Agent 与模型」关联内置 Claude 并设为默认。请确认测试会话使用 API。',
    )
    await page.waitForFunction(
      async () => {
        const result = await window.cclinkStudio.credentials.connections({ action: 'status' })
        return result.success && result.state.items.some((item) => item.bindings.claude?.preferred)
      },
      null,
      { polling: 1000, timeout: 300000 },
    )
  }
  await page.evaluate(
    async ({ workspace, id, live }) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef({ kind: 'local', path: workspace })
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      const { useSettingsStore } = await import('/src/stores/settings-store.ts')
      const { deliverPromptSuggestion } =
        await import('/src/features/agent-composer/use-prompt-suggestion.ts')
      const store = useAgentStore.getState()
      let selection
      if (live === 'claude-code') {
        const { useAppPageStore } = await import('/src/stores/app-page-store.ts')
        useAppPageStore.getState().showWorkbench()
        const result = await window.cclinkStudio.credentials.connections({ action: 'status' })
        const item = result.success && result.state.items.find((i) => i.bindings.claude?.preferred)
        if (!item) throw Error('Missing default Claude connection')
        const { generation, model, effort } = item.bindings.claude
        selection = { id: item.id, provider: item.provider, generation, model, effort }
      }
      store.createConversation({
        id,
        activate: true,
        runtimeBinding: { kind: live || 'codex', ...(selection && { selection }) },
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: { kind: 'local', path: workspace },
        },
      })
      const ui = useUIStore.getState()
      if (live) {
        window.cclinkStudio.agent.onError((event) => {
          if (event.conversationId === id) window.suggestionSmoke.failure = event.code
        })
      }
      ui.showAgentChat()
      ui.setAgentPanelMode('right', 'user')
      window.suggestionSmoke = {
        current: () => useAgentStore.getState().conversations[id],
        settings: () => useSettingsStore.getState(),
        mode: (m) => ui.setAgentPanelMode(m, 'user'),
        begin: () => {
          const runId = store.beginRun(id)
          store.applyRuntimeRunStatus({
            conversationId: id,
            runId,
            status: 'running',
            workspaceKey: workspace,
            startedAt: Date.now(),
          })
          return runId
        },
        complete: (runId) => store.finishStreamingMessage(id, runId),
        predict: (runId, patch) =>
          deliverPromptSuggestion({
            type: 'prompt_suggestion',
            conversationId: id,
            workspaceKey: workspace,
            runId,
            suggestion: '补充窄屏测试',
            ...patch,
          }),
      }
    },
    { workspace, id, live },
  )
  page.setDefaultTimeout(12000)
  const frame = page.locator('[data-agent-command-conversation="' + id + '"]:visible')
  let input = frame.locator('textarea.agent-input:visible').first()
  let ghost = frame.locator('.agent-prompt-suggestion:visible').first()
  await input.waitFor()
  assert(
    await page.evaluate(
      () => window.suggestionSmoke.settings().settings.promptSuggestions === true,
    ),
    'not enabled by default',
  )
  if (live) {
    let sent = 0
    const prompts =
      live === 'codex'
        ? [
            '我想给登录页做移动端适配，先帮我整理一份简短的测试计划，之后还要把它展开为测试用例。不要调用工具或读写文件。',
            '先列出两个手机窄屏用例，下一步还有横屏用例。不要调用工具。',
          ]
        : [
            '我们在准备产品更新公告。新功能是切换项目时自动恢复上次打开的标签页。先帮我写一段简短的公告，后面我还想打磨标题。不需要调用工具或读写文件。',
            '正文再短一点吧，定稿后还想选一个更吸引人的标题。请不要调用工具。',
          ]
    for (const message of prompts) {
      sent++
      await input.fill(message)
      // The native API consent dialog can hold the key event until dismissed.
      await input.press('Enter', { timeout: live === 'claude-code' ? 300000 : 12000 })
      const started = Date.now()
      await page.waitForFunction((count) => {
        const c = window.suggestionSmoke.current()
        return (
          c.runStatus === 'failed' ||
          (c.messages.filter((m) => m.role === 'user').length === count &&
            (c.loading || c.runStatus === 'completed'))
        )
      }, sent)
      await page.waitForFunction(() => !window.suggestionSmoke.current().loading, null, {
        timeout: 90000,
      })
      const status = await page.evaluate(() => window.suggestionSmoke.current().runStatus)
      console.log({ status, elapsedMs: Date.now() - started })
      assert(status === 'completed', 'live request failed')
      if (
        await ghost.waitFor({ timeout: 10000 }).then(
          () => true,
          () => false,
        )
      )
        break
    }
    assert(await ghost.isVisible(), 'no live suggestion')
    assert(
      await page.evaluate(() =>
        window.suggestionSmoke.current().messages.every((m) => !m.rawText?.includes('CCLINK_NEXT')),
      ),
      'marker in transcript',
    )
    const suggestion = await ghost.locator('span').textContent()
    await input.press('Enter')
    const draft = await input.inputValue()
    assert(draft.length > 0 && suggestion === draft, 'wrong adoption')
    const userMessages = () =>
      page.evaluate(() =>
        window.suggestionSmoke
          .current()
          .messages.filter((m) => m.role === 'user')
          .map((m) => m.rawText),
      )
    assert((await userMessages()).length === sent, 'adoption sent a message')
    const edited =
      live === 'codex'
        ? '先给一个简短的窄屏用例，后面还要测试横屏。不要调用工具。'
        : '再给我三个适合这段公告的标题，不用调用工具。'
    await input.fill(edited)
    assert(
      await page.evaluate(() =>
        window.suggestionSmoke.settings().updateSettings({ promptSuggestions: false }),
      ),
      'disable failed',
    )
    await input.press('Enter')
    await page.waitForFunction(() => window.suggestionSmoke.current().loading)
    await page.waitForFunction(() => !window.suggestionSmoke.current().loading, null, {
      timeout: 90000,
    })
    const messages = await userMessages()
    assert(messages.length === sent + 1 && messages.at(-1) === edited, 'wrong message sent')
    assert(
      await page.evaluate(
        () =>
          window.suggestionSmoke.current().runStatus === 'completed' &&
          window.suggestionSmoke
            .current()
            .messages.every((m) => !m.rawText?.includes('CCLINK_NEXT')),
      ),
      'resumed output failed',
    )
    assert(!(await ghost.isVisible()), 'hint after disable')
    console.log({ editedFollowUp: true })
  } else {
    await page.evaluate(async () => {
      const { useAppPageStore } = await import('/src/stores/app-page-store.ts')
      useAppPageStore.getState().openSettings('agent-capabilities')
    })
    const toggle = page.getByRole('switch', { name: '下一句建议' })
    await toggle.waitFor()
    for (const next of [false, true]) {
      await toggle.click()
      await page.waitForFunction(
        (next) => window.suggestionSmoke.settings().settings.promptSuggestions === next,
        next,
      )
      assert((await toggle.getAttribute('aria-checked')) === String(next), 'incorrect switch')
      assert(
        JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')).promptSuggestions ===
          next,
        'not persisted',
      )
    }
    await page.evaluate(async () => {
      const { useAppPageStore } = await import('/src/stores/app-page-store.ts')
      useAppPageStore.getState().showWorkbench()
    })
    const start = async () => {
      const run = await page.evaluate(() => window.suggestionSmoke.begin())
      await page.waitForFunction(() => window.suggestionSmoke.current().runStatus === 'running')
      await page.evaluate((run) => window.suggestionSmoke.complete(run), run)
      return run
    }
    const predict = async (run, patch) =>
      page.evaluate(({ run, patch }) => window.suggestionSmoke.predict(run, patch), { run, patch })
    const setting = async (enabled) =>
      assert(
        await page.evaluate(
          (enabled) =>
            window.suggestionSmoke.settings().updateSettings({ promptSuggestions: enabled }),
          enabled,
        ),
        'setting write failed',
      )
    for (const mode of ['right', 'center', 'workbench']) {
      if (mode === 'workbench') {
        assert(
          await page.evaluate(
            async (id) =>
              (
                await import('/src/features/agent-conversations/conversation-workbench.ts')
              ).openConversationInWorkbench(id),
            id,
          ),
          'workbench missing',
        )
        input = page
          .locator(
            '.agent-panel-center [data-agent-command-conversation="' +
              id +
              '"] textarea.agent-input:visible',
          )
          .last()
        ghost = page
          .locator(
            '.agent-panel-center [data-agent-command-conversation="' +
              id +
              '"] .agent-prompt-suggestion:visible',
          )
          .last()
      } else await page.evaluate((mode) => window.suggestionSmoke.mode(mode), mode)
      await input.waitFor()
      const run = await start()
      await predict(run, { workspaceKey: 'wrong' })
      await predict(run, { conversationId: 'wrong' })
      await predict(run, { runId: 'wrong' })
      await page.evaluate(() => new Promise(requestAnimationFrame))
      assert(!(await ghost.isVisible()), 'wrong workspace')
      await predict(run)
      await ghost.waitFor()
      assert((await input.inputValue()) === '', 'leaked into draft')
      await input.press('Tab')
      assert((await input.inputValue()) === '补充窄屏测试', 'Tab failed')
      assert(
        await input.evaluate(
          (node) =>
            node.selectionStart === node.value.length && node.selectionEnd === node.value.length,
        ),
        'caret not at end',
      )
      await input.fill('')
      await predict(await start())
      await ghost.waitFor()
      await input.press('Shift+Enter')
      assert((await input.inputValue()) === '\n', 'Shift+Enter adopted a suggestion')
      await ghost.waitFor({ state: 'hidden' })
      await input.fill('')
      await predict(await start())
      await ghost.waitFor()
      await input.focus()
      await page.keyboard.down('Enter')
      await page.keyboard.down('Enter')
      await page.keyboard.up('Enter')
      assert((await input.inputValue()) === '补充窄屏测试', 'held Enter sent the draft')
      await setting(false)
      assert((await input.inputValue()) === '补充窄屏测试', 'setting dropped draft')
      await input.fill('')
      await predict(await start())
      assert(!(await ghost.isVisible()), 'disabled')
      await setting(true)
      const late = await start()
      await input.fill('自己的输入')
      await input.fill('')
      await predict(late)
      assert(!(await ghost.isVisible()), 'late suggestion')
      await predict(await start())
      await ghost.waitFor()
      await input.dispatchEvent('compositionstart', { data: '拼' })
      await ghost.waitFor({ state: 'hidden' })
      await input.dispatchEvent('compositionend', { data: '' })
      await predict(await start())
      await ghost.waitFor()
      await input.press('Escape')
      await ghost.waitFor({ state: 'hidden' })
      const pending = await start()
      await input.press('Escape')
      await predict(pending)
      await page.evaluate(() => new Promise(requestAnimationFrame))
      assert(!(await ghost.isVisible()), 'hint appeared after Escape')
      await predict(await start())
      await ghost.waitFor()
      await setting(false)
      await ghost.waitFor({ state: 'hidden' })
      await setting(true)
      assert(!(await ghost.isVisible()), 'old hint restored after re-enabling')
      console.log({ mode, ok: true })
    }
  }
  console.log({ ok: true, live })
} catch (error) {
  console.error(error.message)
  // A native model confirmation or unresponsive renderer can block evaluate().
  // Even then, always reach the isolated process group cleanup below.
  if (page) {
    const report = page
      .evaluate(async (id) => {
        const c = window.suggestionSmoke?.current()
        const summary = {
          runStatus: c?.runStatus,
          binding: c?.runtimeBinding?.kind,
          inputLength: c?.input?.length,
          mounts: c?.mountedResources?.length,
          code: window.suggestionSmoke?.failure,
        }
        if (c?.activeRunId) await window.cclinkStudio.agent.abort(id, c.activeRunId)
        return summary
      }, id)
      .catch(() => null)
    console.error(
      await Promise.race([
        report,
        new Promise((resolve) => setTimeout(() => resolve('renderer unavailable'), 3000).unref()),
      ]),
    )
  }
  process.exitCode = 1
} finally {
  const log = await readFile(logFile, 'utf8').catch(() => '')
  console.log(
    log
      .split('\n')
      .filter((line) => line.includes('[AgentSuggestion]'))
      .slice(-6),
  )
  if (child?.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 1000))
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {}
  }
  await browser?.close().catch(() => {})
  await rm(runDir, { force: true, recursive: true, maxRetries: 3 })
}
