#!/usr/bin/env node
import { composerValue } from './lib/agent-composer.mjs'
import { mkdtemp, mkdir, readFile, realpath, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

// Default uses a synthetic terminal event and prediction with real Electron, settings and input.
// Live runs make up to three short requests, including the edited follow-up.
const live = process.argv.find((a) => a.startsWith('--live='))?.slice(7)
if (live && !['codex', 'claude-local', 'claude-code', 'agy'].includes(live))
  throw Error('Unsupported runtime')
process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), '.studio-suggestions-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(43500 + Math.floor(Math.random() * 1000))
const studio = createDevelopmentSmoke(import.meta.url, {
  requires: live ? 'agent' : undefined,
  scenario: live ? undefined : 'prompt-suggestion',
})
const { rootDir, runDir, logFile } = studio
if (live && studio.offline) throw Error('Live Agent disabled in offline mode')
const workspace = join(await realpath(studio.home), 'workspace')
console.log(JSON.stringify({ runDir, live }))
const userData = join(runDir, 'user-data')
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
  const launch = await studio.launch()
  page = launch.page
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
        runtimeBinding:
          live === 'agy'
            ? { kind: 'acp', implementationId: 'agy' }
            : { kind: live || 'codex', ...(selection && { selection }) },
        runtime: {
          location: 'local',
          transport: 'local',
          backend: 'cclink-studio-agent',
          workspaceRef: { kind: 'local', path: workspace },
        },
      })
      if (!live) {
        const conversation = useAgentStore.getState().conversations[id]
        await window.cclinkStudio.agent.restoreConversation(
          id,
          null,
          conversation.configuration,
          null,
          [],
          conversation.runtimeBinding,
          conversation.runtime.workspaceRef,
        )
      }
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
        complete: (runId) => {
          store.startStreamingMessage('reply-' + runId, id, runId)
          store.appendContentBlock({ type: 'text', text: '已检查布局' }, id)
          store.finishStreamingMessage(id, runId)
        },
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
  let input = frame.locator('.agent-input:visible').first()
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
    const draft = await composerValue(input)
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
    const start = async (whileRunning) => {
      const run = await page.evaluate(() => window.suggestionSmoke.begin())
      await page.waitForFunction(() => window.suggestionSmoke.current().runStatus === 'running')
      if (whileRunning) await whileRunning()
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
    // Renderer input and the fixture driver travel over independent IPC channels.
    const waitForFixtureCount = async (field, expected) => {
      const deadline = Date.now() + 5000
      do {
        const counts = await launch.fixture('scenario:counts')
        if (counts[field] >= expected) return counts
        await page.evaluate(() => new Promise(requestAnimationFrame))
      } while (Date.now() < deadline)
      throw new Error('Missing suggestion fixture event: ' + field)
    }
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
    // Keep ProseMirror's selection in sync before deleting a one-line draft.
    const clearDraft = async (editor) => {
      await editor.press('End')
      await editor.press('Shift+Home')
      await editor.press('Backspace')
      assert((await composerValue(editor)) === '', 'draft did not clear')
    }
    const undo = () => input.press(modifier + '+z')
    const redo = () => input.press(modifier + '+Shift+z')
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
              '"] .agent-input:visible',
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
      assert((await composerValue(input)) === '', 'leaked into draft')
      await input.press('Tab')
      assert((await composerValue(input)) === '补充窄屏测试', 'Tab failed')
      assert(
        await input.evaluate(
          (node) =>
            getSelection().isCollapsed && getSelection().anchorOffset === node.textContent.length,
        ),
        'caret not at end',
      )
      const focused = () => input.evaluate((node) => node === document.activeElement)
      const before = await launch.fixture('scenario:counts')
      // Nothing has been typed yet, so only the adoption itself can enable the menu item.
      await input.evaluate((node) =>
        node.dispatchEvent(
          new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            inputType: 'historyUndo',
          }),
        ),
      )
      await ghost.filter({ hasText: '补充窄屏测试' }).waitFor()
      assert((await composerValue(input)) === '', 'menu undo did not clear adoption')
      await redo()
      assert((await composerValue(input)) === '补充窄屏测试', 'redo after menu undo')
      await undo()
      assert((await composerValue(input)) === '', 'undo did not clear adoption')
      await ghost.filter({ hasText: '补充窄屏测试' }).waitFor()
      await redo()
      assert((await composerValue(input)) === '补充窄屏测试', 'redo damaged adoption')
      await input.press('Escape')
      await clearDraft(input)
      await ghost.filter({ hasText: '补充窄屏测试' }).waitFor()
      assert((await launch.fixture('scenario:counts')).started === before.started, 'regenerated')
      await input.press('Escape')
      await ghost.waitFor({ state: 'hidden' })
      await input.press('Tab')
      await waitForFixtureCount('started', before.started + 1)
      await ghost.filter({ hasText: '正在生成建议… · Esc 取消' }).waitFor()
      await input.press('Tab')
      assert(await focused(), 'Tab moved focus while generating')
      await input.press('Enter')
      await input.press('Escape')
      await ghost.waitFor({ state: 'hidden' })
      assert(await focused(), 'cancel moved focus')
      const after = await waitForFixtureCount('cancelled', before.cancelled + 1)
      assert(
        after.started === before.started + 1 &&
          after.cancelled === before.cancelled + 1 &&
          after.sent === before.sent,
        'single flight / cancellation',
      )
      const generateAndAdopt = async (counts, trigger = 'Enter') => {
        await input.press(trigger)
        await ghost.filter({ hasText: '正在生成建议' }).waitFor()
        await waitForFixtureCount('started', counts.started + 1)
        await launch.fixture('scenario:finish')
        await ghost.filter({ hasText: '补充键盘测试' }).waitFor()
        assert((await composerValue(input)) === '', 'generation changed draft')
        await input.press('Enter')
        const adopted = await launch.fixture('scenario:counts')
        assert(
          (await composerValue(input)) === '补充键盘测试' &&
            (await focused()) &&
            adopted.started === counts.started + 1 &&
            adopted.sent === counts.sent,
          'manual adoption failed or sent a message',
        )
      }
      await generateAndAdopt(after, 'Tab')
      for (const key of ['Tab', 'Shift+Tab']) {
        await input.focus()
        await input.press(key)
        assert(!(await focused()), key + ' trapped')
        assert((await composerValue(input)) === '补充键盘测试', key + ' changed the draft')
      }
      console.log({ mode, manual: true, cancel: true, focus: true })
      await clearDraft(input)
      await predict(await start())
      await ghost.waitFor()
      await input.press('Shift+Enter')
      assert((await composerValue(input)) === '\n', 'Shift+Enter adopted a suggestion')
      await ghost.waitFor({ state: 'hidden' })
      await input.press('Backspace')
      await predict(await start())
      await ghost.waitFor()
      await input.focus()
      await page.keyboard.down('Enter')
      await page.keyboard.down('Enter')
      await page.keyboard.up('Enter')
      assert((await composerValue(input)) === '补充窄屏测试', 'held Enter sent the draft')
      await setting(false)
      assert((await composerValue(input)) === '补充窄屏测试', 'setting dropped draft')
      await clearDraft(input)
      await predict(await start())
      const disabled = await launch.fixture('scenario:counts')
      await input.press('Enter')
      await page.evaluate(() => new Promise(requestAnimationFrame))
      const silent = await launch.fixture('scenario:counts')
      assert(
        silent.started === disabled.started &&
          silent.sent === disabled.sent &&
          !(await ghost.isVisible()),
        'disabled Enter requested, submitted or showed a hint',
      )
      await input.press('Tab')
      assert(!(await focused()), 'disabled Tab trapped')
      await setting(true)
      const late = await start()
      await input.fill('自己的输入')
      await clearDraft(input)
      await predict(late)
      await ghost.filter({ hasText: '补充窄屏测试' }).waitFor()
      await predict(await start())
      await ghost.waitFor()
      await input.dispatchEvent('compositionstart', { data: '拼' })
      await ghost.waitFor({ state: 'hidden' })
      await input.dispatchEvent('compositionend', { data: '' })
      await ghost.filter({ hasText: '补充窄屏测试' }).waitFor()
      await input.press('Escape')
      await ghost.waitFor({ state: 'hidden' })
      const ignored = await start(async () => {
        assert((await composerValue(input)) === '', 'expected an empty draft during the run')
        await input.press('Escape')
      })
      await page.waitForFunction((run) => {
        const c = window.suggestionSmoke.current()
        return c.runStatus === 'completed' && c.lastRunId === run
      }, ignored)
      await predict(ignored)
      await page.evaluate(() => new Promise(requestAnimationFrame))
      assert(!(await ghost.isVisible()), 'hint appeared after Escape during the run')
      console.log({ mode, ignoredWhileRunning: true })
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
      await start()
      await generateAndAdopt(await launch.fixture('scenario:counts'))
      await input.press('End')
      await input.pressSequentially('abc')
      assert((await composerValue(input)) === '补充键盘测试abc', 'typed text corrupted adoption')
      await undo()
      assert((await composerValue(input)) === '补充键盘测试', 'typing did not form a separate step')
      await redo()
      assert((await composerValue(input)) === '补充键盘测试abc', 'redo duplicated typed text')
      await undo()
      await input.press('Enter')
      const sent = await waitForFixtureCount('sent', before.sent + 1)
      assert(sent.sent === before.sent + 1, 'expected exactly one send')
      await page.waitForFunction(() => {
        const c = window.suggestionSmoke.current()
        return c.lastRunConfigurationReceipt?.runId === c.activeRunId && Boolean(c.activeRunId)
      })
      await page.evaluate(() => {
        const smoke = window.suggestionSmoke
        smoke.complete(smoke.current().activeRunId)
      })
      assert(
        (await composerValue(input)) === '' && !(await ghost.isVisible()),
        'old hint after send',
      )
      await undo()
      assert(
        (await composerValue(input)) === '补充键盘测试',
        'undo after send restores only the draft',
      )
      await redo()
      assert((await composerValue(input)) === '', 'redo after send')
      assert((await launch.fixture('scenario:counts')).sent === before.sent + 1, 'duplicate send')
      console.log({ mode, undo: true, redo: true, restoredDraftOnly: true, ok: true })
    }
    await page.evaluate(async (id) => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const store = useAgentStore.getState()
      window.suggestionSmoke.mode('right')
      store.switchConversation(id)
      store.addUserMessage('检查布局', id)
    }, id)
    await frame.locator('.agent-input').first().waitFor()
    const finalRun = await start()
    await predict(finalRun)
    await frame.locator('.agent-prompt-suggestion').first().waitFor()
    const other = await page.evaluate(async (id) => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const store = useAgentStore.getState()
      const other = store.createConversation({
        runtimeBinding: { kind: 'acp', implementationId: 'agy' },
        runtime: store.conversations[id].runtime,
        activate: true,
      })
      store.addUserMessage('对照会话', other)
      const run = store.beginRun(other)
      store.startStreamingMessage('reply-' + run, other, run)
      store.appendContentBlock({ type: 'text', text: '已检查' }, other)
      store.finishStreamingMessage(other, run)
      return other
    }, id)
    const panel = (target) =>
      page
        .locator('.agent-panel-side [data-agent-command-conversation="' + target + '"]:visible')
        .first()
    const switchTo = async (target) => {
      await page.evaluate(async (id) => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        useAgentStore.getState().switchConversation(id)
      }, target)
      await panel(target).waitFor()
    }
    await panel(other).waitFor()
    assert(
      !(await panel(other).locator('.agent-prompt-suggestion').count()),
      'hint crossed conversations',
    )
    await switchTo(id)
    await panel(id).locator('.agent-prompt-suggestion').waitFor()
    const restarted = await studio.launch()
    page = restarted.page
    await page.evaluate(async (path) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef({ kind: 'local', path })
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useUIStore.getState().showAgentChat()
      useUIStore.getState().setAgentPanelMode('right', 'user')
    }, workspace)
    await switchTo(id)
    const restored = panel(id).locator('.agent-prompt-suggestion')
    await restored.waitFor({ timeout: 12000 })
    const editor = panel(id).locator('.agent-input')
    assert((await restored.locator('span').textContent()) === '补充窄屏测试', 'wrong restored hint')
    assert((await composerValue(editor)) === '', 'restored as draft')
    await editor.press('Tab')
    assert((await composerValue(editor)) === '补充窄屏测试', 'restored hint not editable')
    await clearDraft(editor)
    await switchTo(other)
    await switchTo(id)
    await restored.filter({ hasText: '补充窄屏测试' }).waitFor()
    await switchTo(other)
    const otherInput = panel(other).locator('.agent-input')
    await otherInput.press('Tab')
    await panel(other)
      .locator('.agent-prompt-suggestion')
      .filter({ hasText: '正在生成建议' })
      .waitFor()
    await restarted.fixture('scenario:finish')
    await panel(other)
      .locator('.agent-prompt-suggestion')
      .filter({ hasText: '补充键盘测试' })
      .waitFor()
    assert(
      (await restarted.fixture('scenario:counts')).started === 1,
      'duplicate restored prediction',
    )
    console.log({ switched: true, restarted: true, adopted: true, agyManual: true })
  }
  console.log({ ok: true, live })
} catch (error) {
  console.error(error.stack)
  // A native model confirmation or unresponsive renderer can block evaluate().
  // Even then, always reach the isolated process group cleanup below.
  if (page) {
    const report = page
      .evaluate(async (id) => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        const c = useAgentStore.getState().conversations[id]
        const summary = {
          runStatus: c?.runStatus,
          hasRun: Boolean(c?.lastRunId),
          hasSavedHint: Boolean(localStorage.getItem('cclink.composer.suggestions.v1')),
          binding: c?.runtimeBinding?.implementationId ?? c?.runtimeBinding?.kind,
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
  await studio.stop()
  await rm(runDir, { force: true, recursive: true, maxRetries: 3 })
}
