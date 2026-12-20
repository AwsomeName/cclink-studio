#!/usr/bin/env node
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startTestHost, checkTestHost } from './agent-follow-up-host.mjs'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

// Isolated Electron using the selected local runtime. No Runtime stubs.
// Default: stop and replace. --supplement: Cmd/Ctrl+Enter steers the same Run.
// --queued: click the middle queue row, then send one paused row while idle.
const queued = process.argv.includes('--queued')
const supplement = queued || process.argv.includes('--supplement')
const runtimeKind = process.argv.includes('--codex')
  ? 'codex'
  : process.argv.includes('--local-claude')
    ? 'claude-local'
    : 'claude-code'
const editor = process.argv.includes('--editor')
const workbench = process.argv.includes('--workbench')
const center = process.argv.includes('--center')
process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), '.studio-follow-up-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(43500 + Math.floor(Math.random() * 1000))
const studio = createDevelopmentSmoke(import.meta.url, { requires: 'agent' })
const { runDir } = studio
// Studio resolves local workspace keys with realpath (macOS /var aliases /private/var).
const workspace = join(await realpath(studio.home), 'workspace')
console.log(JSON.stringify({ runDir, runtimeKind }))
const userData = join(runDir, 'user-data')
if (studio.offline) throw Error('Follow-up requires a live runtime')
let host
let page
const id = 'follow-up-smoke'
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
  if (process.env.STUDIO_TEST_HOST_RUNTIME)
    host = await startTestHost(runDir, userData, process.env.STUDIO_TEST_HOST_RUNTIME)
  page = (await studio.launch()).page
  assert(page, 'Studio renderer did not start')
  await page.waitForSelector('.main-window', { timeout: 30000 })
  await page
    .getByRole('button', { name: '关闭首次使用' })
    .first()
    .click({ timeout: 3000 })
    .catch(() => {})
  if (host) await checkTestHost(page, workspace, host.id)
  else await checkLocal()
  async function checkLocal() {
    await page.evaluate(
      async ({ workspace, id, center, runtimeKind, editor }) => {
        const { useAppPageStore } = await import('/src/stores/app-page-store.ts')
        useAppPageStore.getState().showWorkbench()
        await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
        const { openWorkspaceRef } =
          await import('/src/features/workspace-open/workspace-open-controller.ts')
        await openWorkspaceRef({ kind: 'local', path: workspace })
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        const { useUIStore } = await import('/src/stores/ui-store.ts')
        useAgentStore.getState().createConversation({
          id,
          activate: true,
          runtimeBinding: { kind: runtimeKind },
          runtime: {
            location: 'local',
            transport: 'local',
            backend: 'cclink-studio-agent',
            workspaceRef: { kind: 'local', path: workspace },
          },
        })
        if (editor) {
          if (!(await window.cclinkStudio.agent.setScope(id, { kind: 'editor' })))
            throw Error('Editor scope unavailable')
          useAgentStore.getState().setScope({ kind: 'editor' }, id)
        }
        useUIStore.getState().showAgentChat()
        useUIStore.getState().setAgentPanelMode(center ? 'center' : 'right', 'user')
      },
      { workspace, id, center, runtimeKind, editor },
    )
    let composer = page
      .locator('[data-agent-command-conversation="follow-up-smoke"] textarea:visible')
      .first()
    await composer.waitFor({ state: 'visible' })

    await page.evaluate(() => {
      window.followUpRunEvents = []
      window.cclinkStudio.agent.onRunStatus((record) =>
        window.followUpRunEvents.push({ ...record, observedAt: Date.now() }),
      )
    })
    await composer.fill(
      editor || (runtimeKind === 'codex' && supplement)
        ? '请仅用中文列出 20 个软件设计原则，最后回复 ORIGINAL_DONE。不调用工具。'
        : '请使用 Bash 执行 sleep 30，等待结束后回复 ORIGINAL_DONE。仅执行这条等待命令，不读取或修改文件。',
    )
    await composer.press('Enter')
    await page.waitForFunction(
      async (id) => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        return useAgentStore.getState().conversations[id]?.runStatus === 'running'
      },
      id,
      { timeout: 45000 },
    )
    await composer.fill('请只回复 QUEUE_B，不调用工具。')
    await composer.press('Enter')
    const correction =
      '补充当前任务：最终只回复 STEER_OK，不要回复 ORIGINAL_DONE，不要再调用新工具。'
    if (queued) {
      await composer.fill(correction)
      await composer.press('Enter')
    }
    await composer.fill('请只回复 QUEUE_C，不调用工具。')
    await composer.press('Enter')
    const secondRow = () =>
      composer
        .locator('xpath=ancestor::*[@data-agent-command-conversation][1]/..')
        .locator('.agent-message-queue li')
        .nth(1)
    const readyDeadline = Date.now() + 60000
    let ready = false
    while (Date.now() < readyDeadline) {
      ready = await page.evaluate(
        async ({ id, runtimeKind, editor }) => {
          const { useAgentStore } = await import('/src/stores/agent-store.ts')
          const c = useAgentStore.getState().conversations[id]
          return Boolean(
            c.supplementSupported &&
            (editor ||
              runtimeKind === 'codex' ||
              c.messages.some((m) => m.content.some((b) => b.type === 'tool_use'))),
          )
        },
        { id, runtimeKind, editor },
      )
      if (ready) break
      if (
        await page.evaluate(
          async (id) =>
            !(await import('/src/stores/agent-store.ts')).useAgentStore.getState().conversations[id]
              .loading,
          id,
        )
      )
        break
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    assert(ready, 'Runtime supplement capability/tool boundary not reached')
    if (supplement) {
      await page.getByRole('button', { name: '暂停队列', exact: true }).click()
      await composer.fill(queued ? '操作期间继续输入的草稿' : correction)
      if (!queued) {
        await page.getByRole('button', { name: '更多发送方式' }).click()
        await page.screenshot({ path: join(runDir, 'supplement-menu.png') })
        await page.getByRole('button', { name: '更多发送方式' }).click()
      }
      if (workbench) {
        const opened = await page.evaluate(
          async (id) =>
            (
              await import('/src/features/agent-conversations/conversation-workbench.ts')
            ).openConversationInWorkbench(id),
          id,
        )
        assert(opened, 'Could not open workbench tab')
        composer = page.locator(
          '.agent-panel-center [data-agent-command-conversation="follow-up-smoke"] textarea.agent-input:visible',
        )
        await composer.waitFor({ timeout: 8000 })
        assert(
          (await page.locator('.agent-message-queue:visible').last().locator('li').count()) ===
            (queued ? 3 : 2),
          'Workbench queue is missing',
        )
      }
      if (queued) {
        const row = secondRow()
        assert((await row.innerText()).includes('STEER_OK'), 'Wrong queue target')
        await row.getByRole('button', { name: '立即发送' }).click({ timeout: 5000 })
      } else await composer.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
    } else {
      await composer.fill('请只回复 REPLACEMENT_OK，不调用工具。')
      await page.getByRole('button', { name: '更多发送方式' }).click()
      await page.screenshot({ path: join(runDir, 'follow-up-menu.png') })
      await page.getByRole('button', { name: '停止并执行这条', exact: false }).click()
    }
    if (!queued) {
      await page.waitForFunction(
        async (id) => {
          const { useAgentStore } = await import('/src/stores/agent-store.ts')
          return !useAgentStore.getState().conversations[id].input
        },
        id,
        { timeout: 5000 },
      )
      await composer.fill('操作期间继续输入的草稿')
    }
    const replacementDeadline = Date.now() + 120000
    let complete = false
    while (Date.now() < replacementDeadline) {
      complete = await page.evaluate(
        async ({ id, supplement }) => {
          const { useAgentStore } = await import('/src/stores/agent-store.ts')
          const c = useAgentStore.getState().conversations[id]
          return Boolean(
            c &&
            !c.loading &&
            c.messages.some(
              (m) =>
                m.role === 'assistant' &&
                (supplement ? /STEER_OK$/ : /REPLACEMENT_OK/).test(m.rawText?.trim() || ''),
            ),
          )
        },
        { id, supplement },
      )
      if (complete) break
      if (
        supplement &&
        (await page.evaluate(
          async (id) =>
            !(await import('/src/stores/agent-store.ts')).useAgentStore.getState().conversations[id]
              .loading,
          id,
        ))
      )
        break
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    const result = await page.evaluate(async (id) => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const c = useAgentStore.getState().conversations[id]
      return {
        runStatus: c.runStatus,
        input: c.input,
        queued: c.queuedMessages.map((x) => x.content),
        pause: c.messageQueuePauseReason,
        messages: c.messages.map((m) => ({
          role: m.role,
          text: m.rawText,
          supplement: m.supplement,
        })),
        events: window.followUpRunEvents,
      }
    }, id)
    await writeFile(join(runDir, 'observed.json'), JSON.stringify(result, null, 2))
    assert(complete, 'Follow-up task did not complete')
    assert(
      result.queued.length === 2 &&
        result.queued[0].includes('QUEUE_B') &&
        result.queued[1].includes('QUEUE_C'),
      'Original queue not preserved',
    )
    assert(result.pause, 'Original queue not paused')
    assert(result.input === '操作期间继续输入的草稿', 'Later draft overwritten')
    if (supplement) {
      assert(
        result.messages.some((m) => m.supplement?.status === 'received'),
        'Supplement receipt missing',
      )
      assert(
        new Set(result.events.filter((e) => e.conversationId === id).map((e) => e.runId)).size ===
          1,
        'Supplement started another Studio Run',
      )
    } else {
      const cancelled = result.events.find(
        (e) => e.conversationId === id && e.status === 'cancelled',
      )
      const replacement = result.events.find(
        (e) => e.conversationId === id && e.status === 'running' && e.runId !== cancelled?.runId,
      )
      assert(
        cancelled && replacement && replacement.observedAt >= cancelled.observedAt,
        'Replacement preceded Runtime cancellation',
      )
      assert(
        result.messages.filter((m) => m.role === 'user' && m.text.includes('REPLACEMENT_OK'))
          .length === 1,
        'Replacement sent more than once',
      )
    }
    if (queued) {
      console.log('PASS original Run received middle row, draft and paused queue intact')
      const row = secondRow()
      assert((await row.innerText()).includes('QUEUE_C'), 'Wrong idle queue target')
      await row.getByRole('button', { name: '立即发送' }).click({ timeout: 5000 })
      await page.waitForFunction(
        async (id) => {
          const { useAgentStore } = await import('/src/stores/agent-store.ts')
          const c = useAgentStore.getState().conversations[id]
          return (
            !c.loading &&
            c.runStatus === 'completed' &&
            c.queuedMessages.length === 1 &&
            c.queuedMessages[0].content.includes('QUEUE_B') &&
            c.messageQueuePauseReason &&
            c.input === '操作期间继续输入的草稿' &&
            c.messages.some((m) => m.role === 'assistant' && m.rawText?.trim() === 'QUEUE_C') &&
            new Set(
              window.followUpRunEvents.filter((e) => e.conversationId === id).map((e) => e.runId),
            ).size === 2
          )
        },
        id,
        { timeout: 60000 },
      )
      console.log('PASS idle selection started one new Run and left the first row paused')
    }
    await page.screenshot({
      path: join(runDir, supplement ? 'supplement-complete.png' : 'replacement-complete.png'),
    })
    await writeFile(
      join(runDir, 'result.json'),
      JSON.stringify({ runtimeWasStubbed: false, supplement, center, ...result }, null, 2),
    )
    console.log(JSON.stringify({ ok: true, runtimeWasStubbed: false, runDir }))
  }
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  const state = await page
    ?.evaluate(async (id) => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const c = useAgentStore.getState().conversations[id]
      return {
        active: useAgentStore.getState().activeConversationId,
        composers: Array.from(
          document.querySelectorAll('[data-agent-command-conversation]'),
          (el) => el.dataset.agentCommandConversation,
        ),
        host: document.querySelector('.chs-panel')?.innerText?.slice(-350),
        status: c?.runStatus,
        runtime: c?.runtimeBinding,
        ready: c?.supplementSupported,
        queue: c?.queuedMessages?.length,
        receipts: c?.messages.map((m) => m.supplement?.status).filter(Boolean),
        last: c?.messages.at(-1)?.rawText?.slice(0, 180),
        toast: document.querySelector('.toast')?.textContent,
      }
    }, id)
    .catch(() => null)
  console.error(JSON.stringify({ ok: false, error: error.message, state, runDir }))
  process.exitCode = 1
} finally {
  await studio.stop()
  await host?.stop()
  await rm(runDir, { force: true, recursive: true, maxRetries: 3 })
}
