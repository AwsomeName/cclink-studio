#!/usr/bin/env node
import { composerPlaceholder, composerValue } from './lib/agent-composer.mjs'
import assert from 'node:assert/strict'
import { watchPromptSuggestion } from './watch-prompt-suggestion.mjs'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

// --real uses a separately launched development profile, with interactive login if needed.
const real = process.argv.includes('--real')
const arg = (name) =>
  process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3)
if (
  arg('profile-root') &&
  (!real || process.argv.includes('--offline') || process.env.npm_config_offline === 'true')
)
  throw Error('Only an explicitly online test can reuse a dedicated profile')
const directory = arg('profile-root') || (await mkdtemp(join(tmpdir(), 'studio-remote-queue-')))
const studio = createDevelopmentSmoke(import.meta.url, {
  directory,
  requires: real ? 'components' : undefined,
  scenario: real ? undefined : 'remote-queue',
})
if (real && studio.offline) throw Error('Real remote mode requires online access')
const { runDir } = studio
const ref = real
  ? JSON.parse(arg('workspace-ref') || 'null')
  : {
      kind: 'remote',
      transport: 'cclink',
      endpointId: 'queue-fixture-agent',
      workspaceId: 'queue-fixture-workspace',
      path: '/queue-fixture',
    }
assert(ref?.kind === 'remote', '--real requires --workspace-ref=<RemoteWorkspaceRef JSON>')
let page
try {
  if (!real) {
    const userData = join(runDir, 'user-data')
    await mkdir(userData)
    await writeFile(
      join(userData, 'settings.json'),
      JSON.stringify({ componentSetupPageSeenVersion: 2 }),
    )
  }
  const browser = await studio.launch()
  page = browser.page
  const queueFixture = (action, value) => browser.fixture('scenario:' + action, value)
  if (!real) {
    await page.getByRole('button', { name: '关闭首次使用', exact: true }).click()
    await queueFixture('install', ref)
  } else {
    console.log('Waiting for sign-in in the isolated Studio window', runDir)
    await page.waitForFunction(
      async () => (await window.cclinkStudio.auth.checkSession()).loggedIn,
      undefined,
      { timeout: 180000, polling: 1000 },
    )
  }
  const connectPanel = () =>
    page.evaluate(
      async ({ ref, real }) => {
        const queueModule = await (
          await fetch('/src/features/cclink-remote/remote-message-queue.ts')
        ).text()
        const storeUrl = queueModule.match(/from "([^"]*\/cclink-store\.ts[^"]*)"/)[1]
        const { useCclinkStore } = await import(storeUrl)
        const { useWorkspaceStore } = await import('/src/stores/workspace-store.ts')
        const { useUIStore } = await import('/src/stores/ui-store.ts')
        await useCclinkStore.getState().initialize()
        if (real) {
          if (!useCclinkStore.getState().session.loggedIn)
            throw new Error('请先在 Studio 登录 CCLink')
          if (!(await useCclinkStore.getState().connectRealtime()))
            throw new Error('CCLink 实时连接未就绪')
          const { openWorkspaceRef } =
            await import('/src/features/workspace-open/workspace-open-controller.ts')
          await openWorkspaceRef(ref)
          await useCclinkStore.getState().createSession(ref, '消息队列验收（纯文本）')
        } else {
          const session = await window.cclinkStudio.cclink.createSession({ ref, name: '队列验收' })
          useCclinkStore.setState({
            initialized: true,
            realtime: { state: 'online' },
            session: { loggedIn: true, user: { id: 'fixture-account' } },
            sessions: [session],
            selectedSessionId: session.id,
            activeSessionsRef: ref,
            connectRealtime: async () => {
              useCclinkStore.setState({ realtime: { state: 'online' } })
              return true
            },
          })
          useWorkspaceStore.getState().commitActiveWorkspace(ref)
        }
        useUIStore.getState().setAgentPanelMode('right', 'user')
      },
      { ref, real },
    )
  await connectPanel()
  const panel = page.locator('[data-agent-panel-runtime="remote"]').first()
  const input = panel.locator('.agent-input')
  const queue = panel.getByRole('region', { name: '待发送消息' })
  const inputTop = () => input.evaluate((node) => node.getBoundingClientRect().top)
  const sendDirect = async (text, screenshotName) => {
    if (!real) await queueFixture('holdNextSend')
    await input.fill(text)
    const send = panel.locator('[data-agent-action="send"]:enabled')
    await send.waitFor()
    const before = await inputTop()
    if ((await panel.getAttribute('data-agent-panel-variant')) === 'center') await send.click()
    else await input.press('Enter')
    if (!real) {
      await panel.getByRole('button', { name: '发送中…', exact: true }).waitFor()
      assert.equal(
        await queue.count(),
        0,
        'The current direct submission must never be a waiting item',
      )
      assert.equal(await composerPlaceholder(input), '正在发送当前消息…')
      assert.equal(await inputTop(), before, 'Waiting for a receipt moved the composer')
      assert.equal(await composerValue(input), '')
      const row = panel.locator('.agent-message.user').filter({ hasText: text })
      await row.waitFor({ state: 'visible' })
      assert.match(await row.innerText(), /发送中/)
      await page.screenshot({ path: join(runDir, screenshotName) })
      await queueFixture('projectSend')
      await panel.getByRole('button', { name: '加入队列', exact: true }).waitFor()
      assert.equal(await inputTop(), before, 'Receiving a receipt moved the composer')
      assert.equal(await row.count(), 1)
      assert.doesNotMatch(await row.innerText(), /发送中/)
      await queueFixture('acceptSend')
    }
  }
  await input.waitFor({ state: 'visible' })
  for (const number of [1, 2, 3]) {
    const text = `请只回复 REMOTE_QUEUE_${number}，不要调用工具。`
    if (number === 1) await sendDirect(text, 'remote-first-direct.png')
    else {
      await input.fill(text)
      await input.press('Enter')
    }
  }
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-agent-panel-runtime="remote"] .agent-message-queue li')
        .length === 2,
  )
  await page.screenshot({ path: join(runDir, 'remote-queue-side.png') })
  await panel.getByRole('button', { name: '更多发送方式', exact: true }).click()
  assert.equal(
    await panel.getByRole('button', { name: '补充当前任务', exact: false }).isDisabled(),
    true,
  )
  assert.equal(
    await panel.getByRole('button', { name: '停止并执行这条', exact: false }).isDisabled(),
    true,
  )
  await page.screenshot({ path: join(runDir, 'remote-follow-up-unavailable.png') })
  await panel.getByRole('button', { name: '更多发送方式', exact: true }).press('Escape')

  if (!real) {
    await queue.getByRole('button', { name: '暂停队列', exact: true }).click()
    await queueFixture('complete')
    assert.equal(await queueFixture('count'), 1)
    await queue.getByRole('button', { name: '继续队列', exact: true }).click()
    await page.waitForFunction(
      () => document.querySelectorAll('.agent-message-queue li').length === 1,
    )
    await queueFixture('complete')
    await page.waitForFunction(
      () => document.querySelectorAll('.agent-message-queue li').length === 0,
    )
    await queueFixture('complete')
  }
  await page.waitForFunction(
    async () => {
      const queueModule = await (
        await fetch('/src/features/cclink-remote/remote-message-queue.ts')
      ).text()
      const storeUrl = queueModule.match(/from "([^"]*\/cclink-store\.ts[^"]*)"/)[1]
      const { useCclinkStore } = await import(storeUrl)
      const { remoteAgentComposerKey } =
        await import('/src/features/cclink-remote/remote-message-queue-state.ts')
      const s = useCclinkStore.getState(),
        id = s.selectedSessionId
      return (
        s.sessions.find((session) => session.id === id)?.status === 'idle' &&
        (s.messages[remoteAgentComposerKey(s.activeSessionsRef, id)] ?? []).filter(
          (message) => message.type === 'agentText' && /REMOTE_QUEUE_[123]/.test(message.content),
        ).length === 3 &&
        Object.values(s.remoteMessageQueues).every((queue) => !queue.items.length)
      )
    },
    null,
    { timeout: 180_000 },
  )
  const result = await page.evaluate(async () => {
    const queueModule = await (
      await fetch('/src/features/cclink-remote/remote-message-queue.ts')
    ).text()
    const storeUrl = queueModule.match(/from "([^"]*\/cclink-store\.ts[^"]*)"/)[1]
    const { useCclinkStore } = await import(storeUrl)
    const { remoteAgentComposerKey } =
      await import('/src/features/cclink-remote/remote-message-queue-state.ts')
    const s = useCclinkStore.getState()
    return {
      messages: s.messages[remoteAgentComposerKey(s.activeSessionsRef, s.selectedSessionId)],
      status: s.sessions.find((session) => session.id === s.selectedSessionId)?.status,
    }
  })
  if (!real) {
    for (const mode of ['right', 'center']) {
      await page.evaluate(async (mode) => {
        const { useUIStore } = await import('/src/stores/ui-store.ts')
        useUIStore.getState().setAgentPanelMode(mode, 'user')
      }, mode)
      const sentBeforeFailure = await queueFixture('count')
      await sendDirect(`FAIL_THEN_RETRY_${mode}`, `remote-direct-${mode}.png`)
      await panel.getByRole('button', { name: '停止', exact: true }).waitFor()
      await page.waitForFunction(
        () => document.querySelectorAll('.agent-message-queue li').length === 0,
      )
      await queueFixture('fail')
      await panel.getByRole('button', { name: '发送', exact: true }).waitFor()
      assert.equal(await queue.count(), 0, 'A failed single message must not leave a paused queue')
      assert.equal(
        await panel.locator('.agent-composer-queue-hint').count(),
        0,
        'A failed single message must not leave a queue hint',
      )
      assert.equal(
        await queueFixture('count'),
        sentBeforeFailure + 1,
        'A failure must not retry automatically',
      )
      await page.screenshot({ path: join(runDir, `remote-failure-ready-${mode}.png`) })
      await input.fill(`MANUAL_RETRY_${mode}`)
      if (mode === 'right') await input.press('Enter')
      else await panel.getByRole('button', { name: '发送', exact: true }).click()
      await panel.getByRole('button', { name: '停止', exact: true }).waitFor()
      await page.waitForFunction(
        () => document.querySelectorAll('.agent-message-queue li').length === 0,
      )
      assert.equal(await queueFixture('count'), sentBeforeFailure + 2)
      assert.equal(await queueFixture('last'), `MANUAL_RETRY_${mode}`)
      await page.screenshot({ path: join(runDir, `remote-failure-retry-${mode}.png`) })
      await queueFixture('complete', '检查窄屏布局')
      await panel.getByRole('button', { name: '发送', exact: true }).waitFor()
      await panel.locator('.agent-prompt-suggestion').waitFor({ timeout: 5000 })
      assert.equal(await composerValue(input), '')
      await input.press(mode === 'right' ? 'Enter' : 'Tab')
      assert.equal(await composerValue(input), '检查窄屏布局')
      assert.equal(await queueFixture('count'), sentBeforeFailure + 2)
      // Use the editor's selection path. fill('') can delete before ProseMirror
      // has synchronized Chromium's select-all on the contenteditable.
      await input.press('End')
      await input.press('Shift+Home')
      await input.press('Backspace')
      assert.equal(await composerValue(input), '', mode + ': adopted suggestion was not cleared')
      await panel.locator('.agent-prompt-suggestion').filter({ hasText: '检查窄屏布局' }).waitFor()
      await input.press('Tab')
      const oldHintAppeared = await watchPromptSuggestion(panel, '检查窄屏布局')
      await input.press('Enter')
      await panel.getByRole('button', { name: '停止', exact: true }).waitFor()
      assert.equal(await queueFixture('last'), '检查窄屏布局')
      await queueFixture('complete')
      await panel.getByRole('button', { name: '发送', exact: true }).waitFor()
      assert.equal(await composerValue(input), '')
      assert.equal(await oldHintAppeared(), false, 'previous CCLink suggestion flashed after send')
    }
    for (const mode of ['right', 'center']) {
      await page.evaluate(async (mode) => {
        const { useUIStore } = await import('/src/stores/ui-store.ts')
        useUIStore.getState().setAgentPanelMode(mode, 'user')
      }, mode)
      await input.fill(`QUESTION_${mode}`)
      await input.press('Enter')
      await panel.getByRole('button', { name: '停止', exact: true }).waitFor()
      await page.waitForFunction(
        () => document.querySelectorAll('.agent-message-queue li').length === 0,
      )
      const sentBeforeReply = await queueFixture('count')
      const text = '先全部停掉，后面需要恢复哪个我再说。'
      if (mode === 'center') {
        await input.fill(text)
        await input.press('Enter')
        await queue.waitFor()
      }
      await queueFixture('ask')
      const card = panel.locator('.agent-question-card').last()
      await card.getByRole('button', { name: '直接用文字回复', exact: true }).waitFor()
      assert.equal(
        await card.getByRole('button', { name: '提交回答', exact: true }).isDisabled(),
        true,
      )
      if (mode === 'right') {
        await card.getByRole('button', { name: '直接用文字回复', exact: true }).click()
        assert.equal(await input.evaluate((element) => element === document.activeElement), true)
        await input.fill(text)
        await input.press('Enter')
      } else {
        await queue.getByRole('button', { name: '用此消息回复', exact: true }).click()
      }
      await panel.getByRole('button', { name: '等待确认', exact: true }).waitFor()
      assert.equal(
        await card.getByRole('button', { name: '等待 Agent 确认…', exact: true }).isDisabled(),
        true,
      )
      if (mode === 'right') {
        assert.equal(await composerValue(input), text)
        await queueFixture('confirmAnswer', false)
        await card.getByText('夹具：回复未确认，请重试', { exact: true }).waitFor()
        assert.equal(await composerValue(input), text)
        await panel.getByRole('button', { name: '直接回复', exact: true }).click()
      } else {
        assert.equal(await queue.locator('li').count(), 1)
        assert.equal(
          await queue.getByRole('button', { name: '删除', exact: true }).isDisabled(),
          true,
        )
        await queueFixture('confirmAnswer', false)
        await card.getByText('夹具：回复未确认，请重试', { exact: true }).waitFor()
        assert.equal(await queue.locator('li').count(), 1)
        await queue.getByRole('button', { name: '用此消息回复', exact: true }).click()
      }
      await page.screenshot({ path: join(runDir, `remote-question-reply-pending-${mode}.png`) })
      await queueFixture('confirmAnswer', true)
      await card.getByRole('button', { name: '已回答', exact: true }).waitFor()
      await page.waitForFunction(
        () => document.querySelectorAll('.agent-message-queue li').length === 0,
      )
      assert.equal(await composerValue(input), '')
      assert.equal(await queueFixture('count'), sentBeforeReply)
      assert.deepEqual(await queueFixture('answers'), { market: text, breadth: text })
      assert.equal(await card.getByLabel('大盘链').inputValue(), '')
      assert.equal(await card.getByLabel('宽度数据').inputValue(), '')
      await page.screenshot({ path: join(runDir, `remote-question-replied-${mode}.png`) })
      await queueFixture('complete')
      await panel.getByRole('button', { name: '发送', exact: true }).waitFor()
    }
    await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useUIStore.getState().setAgentPanelMode('right', 'user')
    })
    await input.fill('第四条测试消息')
    await input.press('Enter')
    await input.fill('第五条待修改')
    await input.press('Enter')
    await queue.getByRole('button', { name: '编辑', exact: true }).last().click()
    assert.equal(await composerValue(input), '第五条待修改')
    await input.fill('第五条修改后')
    await input.press('Enter')
    await panel.getByRole('button', { name: '停止', exact: true }).click()
    await page.waitForFunction(() =>
      document.querySelector('.agent-message-queue')?.textContent.includes('已请求停止任务'),
    )
    await page.evaluate(async () => {
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useUIStore.getState().setAgentPanelMode('center', 'user')
    })
    await page.screenshot({ path: join(runDir, 'remote-queue-center-paused.png') })
    await page
      .getByRole('region', { name: '待发送消息' })
      .getByRole('button', { name: '删除', exact: true })
      .last()
      .click()
    await queue.waitFor({ state: 'hidden' })
    await input.fill('重启前已接收')
    await input.press('Enter')
    await panel.getByRole('button', { name: '停止', exact: true }).waitFor()
    for (const text of ['重启排队一', '重启排队二']) {
      await input.fill(text)
      await input.press('Enter')
      await queue.getByText(text, { exact: true }).waitFor()
    }
    // Also exercise the independent CodexHost store without pairing or running a Host.
    const hostDraft = async (write) =>
      page.evaluate(async (write) => {
        const { useCodexHostSessionStore: host, codexHostDraftKey } =
          await import('/src/features/codexhost-workspace/codexhost-session-store.ts')
        const key = codexHostDraftKey(
          {
            kind: 'remote',
            transport: 'codexhost',
            endpointId: 'demo',
            workspaceId: '/project',
            path: '/project',
          },
          null,
        )
        if (write) host.getState().updateDraft(key, () => ({ text: 'Host 草稿', images: [] }))
        return host.getState().drafts[key]?.text
      }, write)
    await hostDraft(true)
    await input.fill('退出前最后一行')
    const restart = async () => {
      const next = await studio.launch()
      page = next.page
      await page.getByRole('button', { name: '关闭首次使用', exact: true }).click()
      await next.fixture('scenario:install', ref)
      await connectPanel()
      return next
    }
    const reopened = await restart()
    const restored = page.locator('[data-agent-panel-runtime="remote"]').first()
    const paused = restored.getByRole('region', { name: '待发送消息' })
    await paused.getByRole('button', { name: '继续队列' }).waitFor()
    assert.deepEqual(await paused.locator('.agent-message-queue-content span').allTextContents(), [
      '重启排队一',
      '重启排队二',
    ])
    assert.equal(await composerValue(restored.locator('.agent-input')), '退出前最后一行')
    assert.equal(await reopened.fixture('scenario:count'), 0)
    assert.equal(await hostDraft(false), 'Host 草稿')
    await reopened.fixture('scenario:holdNextSend')
    await paused.getByRole('button', { name: '继续队列' }).click()
    await paused.getByText('正在发送', { exact: true }).waitFor()
    await page.waitForFunction(async () => {
      const { useCclinkStore } = await import('/src/stores/cclink-store.ts')
      return Object.values(useCclinkStore.getState().remoteMessageQueues).some(
        (q) => q.awaitingCompletion,
      )
    })
    assert.equal(await reopened.fixture('scenario:last'), '重启排队一')
    const interrupted = await restart()
    const review = page.getByRole('region', { name: '待发送消息' })
    await review.getByText('送达待核对', { exact: true }).waitFor()
    await review.getByRole('button', { name: '继续队列' }).click()
    assert.equal(await interrupted.fixture('scenario:count'), 0)
    assert.equal(await review.locator('li').count(), 2)
  }
  await writeFile(
    join(runDir, 'result.json'),
    JSON.stringify(
      {
        ok: true,
        runtimeWasStubbed: !real,
        ...result,
        ...(!real
          ? {
              failureRetryVerified: ['right-enter', 'center-button'],
              directSendVerified: [
                'first-message-no-queue',
                'right-no-queue-during-receipt',
                'center-no-queue-during-receipt',
                'only-follow-ups-queued',
              ],
              questionReplyVerified: [
                'right-enter',
                'rejection-preserves-draft',
                'button-retry',
                'center-queued-reply',
                'queued-reply-retry-clears-empty-pause',
                'ack-before-removal',
                'no-option-selected',
                'no-duplicate-normal-message',
              ],
            }
          : {}),
      },
      null,
      2,
    ),
  )
  console.log(JSON.stringify({ ok: true, runtimeWasStubbed: !real, runDir }))
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  await writeFile(join(runDir, 'failure.txt'), String(error))
  console.error(
    JSON.stringify({ ok: false, runtimeWasStubbed: !real, runDir, error: String(error) }),
  )
  process.exitCode = 1
} finally {
  await studio.stop()
}
