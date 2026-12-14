#!/usr/bin/env node
import { sidebarEntry } from './sidebar-entry-lib.mjs'

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

const { runDir, logFile, rendererOrigin, runRestart } = createSmokeRuntime(import.meta.url)
const workspacePath = join(
  homedir(),
  `.cclink-studio-scheduled-task-smoke-${process.pid}-${Date.now()}`,
)
let browser = null
let started = false

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function readLog() {
  return readFile(logFile, 'utf8').catch(() => '')
}

async function waitForCdpPort(timeoutMs = 30_000, previousLog = '') {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    const completeLog = await readLog()
    const log =
      previousLog && completeLog.startsWith(previousLog)
        ? completeLog.slice(previousLog.length)
        : completeLog
    const match =
      log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//) ||
      log.match(/\[CCLink Studio\] CDP .*?:\s*(\d+)/)
    if (match) return match[1]
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`CDP port not found in ${logFile}`)
}

async function findRendererPage() {
  const startedAt = Date.now()
  while (Date.now() - startedAt < 20_000) {
    const page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => candidate.url().startsWith(`${rendererOrigin}/`))
    if (page) return page
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`Renderer page ${rendererOrigin}/ not found`)
}

async function openScheduledTaskPanel(page) {
  const current = await page.evaluate(() => ({
    active: document.querySelector('.activity-panel')?.getAttribute('data-panel') ?? null,
    sidebarVisible: Boolean(document.querySelector('.sidebar')),
  }))
  if (current.active !== 'scheduled-tasks' || !current.sidebarVisible) {
    await (await sidebarEntry(page, '定时调度')).click()
    await page.waitForTimeout(500)
  }
}

async function waitForTerminalRun(page, taskId, timeoutMs = 180_000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    const result = await page.evaluate(
      ({ path, id }) => window.cclinkStudio.scheduledTasks.listRuns(path, id),
      { path: workspacePath, id: taskId },
    )
    assert(result.success, result.error?.message || 'scheduled-task run history failed')
    const run = result.runs[0]
    if (run && !['queued', 'running'].includes(run.status)) return run
    await page.waitForTimeout(500)
  }
  throw new Error('scheduled task run did not reach a terminal state')
}

async function queryScheduledTasksThroughAgent(page) {
  const conversationId = `scheduled-task-query-smoke-${Date.now()}`
  const runId = `scheduled-task-query-run-${Date.now()}`
  return page.evaluate(
    ({ conversationId: id, runId: queryRunId, workspace }) =>
      new Promise(async (resolve, reject) => {
        const events = []
        let settled = false
        const finish = (callback, value) => {
          if (settled) return
          settled = true
          clearTimeout(timeout)
          offStream()
          offComplete()
          offError()
          callback(value)
        }
        const belongsToRun = (event) =>
          event.conversationId === id && (!event.runId || event.runId === queryRunId)
        const offStream = window.cclinkStudio.agent.onStreamEvent((event) => {
          if (belongsToRun(event)) events.push(event)
        })
        const offComplete = window.cclinkStudio.agent.onComplete((result) => {
          if (belongsToRun(result)) finish(resolve, { events, result })
        })
        const offError = window.cclinkStudio.agent.onError((error) => {
          if (belongsToRun(error)) finish(reject, new Error(error.message))
        })
        const timeout = setTimeout(
          () => finish(reject, new Error('ordinary Agent scheduled-task query timed out')),
          180_000,
        )
        try {
          await window.cclinkStudio.agent.setScope(id, { kind: 'all' })
          const accepted = await window.cclinkStudio.agent.sendMessage(id, {
            message:
              '当前有哪些定时任务？请以 Studio 当前工作空间事实为准，列出名称、启用状态、下次运行和最近运行摘要。',
            runId: queryRunId,
            workspaceRef: { kind: 'local', path: workspace },
          })
          if (!accepted.success) {
            finish(reject, new Error(accepted.error || 'Agent query was rejected'))
          }
        } catch (error) {
          finish(reject, error)
        }
      }),
    { conversationId, runId, workspace: workspacePath },
  )
}

async function assertFileMissing(filePath, message) {
  try {
    await readFile(filePath, 'utf8')
    throw new Error(message)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

async function main() {
  await mkdir(workspacePath, { recursive: true })
  await writeFile(join(workspacePath, 'README.md'), '# Scheduled task smoke\n', 'utf8')
  runRestart('stop')
  await rm(join(dirname(logFile), 'user-data'), { recursive: true, force: true })
  await mkdir(join(runDir, 'user-data'), { recursive: true })
  await writeFile(
    join(runDir, 'user-data', 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        smoke: {
          workspaceKey: workspacePath,
          workspacePath,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
    'utf8',
  )
  await rm(logFile, { force: true })

  const previousLog = await readLog()
  runRestart('start')
  started = true
  browser = await chromium.connectOverCDP(
    `http://127.0.0.1:${await waitForCdpPort(30_000, previousLog)}`,
  )
  let page = await findRendererPage()
  await page.setViewportSize({ width: 1440, height: 920 })
  await page.waitForSelector('.main-window', { timeout: 30_000 })

  const apiReadyStartedAt = Date.now()
  while (Date.now() - apiReadyStartedAt < 30_000) {
    const ready = await page.evaluate(async () => {
      try {
        await window.cclinkStudio.settings.getAll()
        await window.cclinkStudio.workspaceState.get()
        return true
      } catch {
        return false
      }
    })
    if (ready) break
    await page.waitForTimeout(250)
  }

  const configured = await page.evaluate(async (path) => {
    await window.cclinkStudio.workspaceState.listLocalWorkspaces()
    const resolved = await window.cclinkStudio.workspaceState.resolveLocalWorkspace(path)
    const active = await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(path)
    const settings = await window.cclinkStudio.settings.set({ recentWorkspacePaths: [path] })
    return { resolved, active, settings }
  }, workspacePath)
  assert(
    configured.resolved.valid &&
      configured.resolved.workspacePath === workspacePath &&
      configured.active.success &&
      configured.active.activeWorkspace?.workspacePath === workspacePath &&
      configured.settings.success,
    `failed to configure smoke workspace: ${JSON.stringify(configured)}`,
  )
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.main-window', { timeout: 30_000 })

  await openScheduledTaskPanel(page)
  const sidebarState = await page.evaluate(() => {
    const sidebar = document.querySelector('.sidebar')
    return {
      visible: Boolean(sidebar),
      title: document.querySelector('.sidebar-header-title')?.textContent?.trim() ?? null,
      text: sidebar?.textContent?.trim().slice(0, 500) ?? null,
      panelError:
        document.querySelector('.panel-error-fallback, .error-boundary')?.textContent?.trim() ??
        null,
      shell:
        document.querySelector('.workspace-sidebar-shell')?.textContent?.trim().slice(0, 500) ??
        null,
      activeActivity: document.querySelector('.activity-panel')?.getAttribute('data-panel') ?? null,
    }
  })
  assert(
    sidebarState.activeActivity === 'scheduled-tasks',
    `scheduled-task activity did not activate: ${JSON.stringify(sidebarState)}`,
  )
  assert(
    sidebarState.visible && sidebarState.title === '定时调度',
    `scheduled-task sidebar did not open: ${JSON.stringify(sidebarState)}`,
  )
  await page
    .locator(
      '.scheduled-task-sidebar-empty, .scheduled-task-sidebar-message, .scheduled-task-sidebar-list',
    )
    .first()
    .waitFor({ timeout: 10_000 })

  await page.locator('[aria-label="新建定时任务"]').click()
  await page.waitForSelector('.scheduled-task-tab', { timeout: 10_000 })
  const editorScrollState = await page.locator('.scheduled-task-tab').evaluate((element) => {
    const tab = element
    const initialScrollTop = tab.scrollTop
    tab.scrollTop = tab.scrollHeight
    const result = {
      clientHeight: tab.clientHeight,
      scrollHeight: tab.scrollHeight,
      scrollTop: tab.scrollTop,
      overflowY: getComputedStyle(tab).overflowY,
    }
    tab.scrollTop = initialScrollTop
    return result
  })
  assert(
    editorScrollState.overflowY === 'auto' &&
      editorScrollState.scrollHeight > editorScrollState.clientHeight &&
      editorScrollState.scrollTop > 0,
    `scheduled-task editor is not vertically scrollable: ${JSON.stringify(editorScrollState)}`,
  )
  await page.getByLabel('任务名称').fill('Smoke 每周工作总结')
  await page.getByLabel('任务内容').fill('读取当前工作空间资料，并生成 create-only Markdown 周报。')
  await page.getByLabel('文件或目录，每行一个（可留空）').fill(join(workspacePath, 'README.md'))
  await page.getByLabel('结果保存到').selectOption('history')
  await page.getByRole('button', { name: '保存并在此设备启用' }).click()
  await page
    .locator('.scheduled-task-save-status')
    .filter({ hasText: /已保存并启用|已启用/ })
    .waitFor({ timeout: 10_000 })
  assert(
    (await page.locator('.tab.active .tab-dirty-dot').count()) === 0,
    'saved scheduled-task tab still shows a dirty dot',
  )
  const savedTaskRow = page.locator('.scheduled-task-sidebar-item', {
    hasText: 'Smoke 每周工作总结',
  })
  await savedTaskRow.waitFor({ timeout: 10_000 })
  assert(
    (await savedTaskRow.innerText()).includes('下次：'),
    'enabled scheduled task did not immediately appear in the sidebar',
  )

  const saved = await page.evaluate(
    (path) => window.cclinkStudio.scheduledTasks.list(path),
    workspacePath,
  )
  assert(saved.success, saved.error?.message || 'scheduled-task list failed')
  assert(saved.tasks.length === 1, `expected one task, got ${saved.tasks.length}`)
  assert(saved.tasks[0].definition.revision === 1, 'first revision should be 1')
  assert(saved.tasks[0].activation.enabled, 'task should be enabled on this device')
  assert(
    saved.tasks[0].definition.resources.some(
      (resource) => resource.kind === 'file' && resource.path === 'README.md',
    ),
    'absolute resource path was not normalized inside the workspace',
  )

  const taskId = saved.tasks[0].definition.id
  await page.getByRole('button', { name: '立即运行', exact: true }).click()
  const run = await waitForTerminalRun(page, taskId)
  assert(
    run.status === 'completed',
    `scheduled task run failed: ${run.status} ${run.error?.code || ''} ${run.error?.message || ''}`,
  )
  assert(run.taskRevision === 1, 'run did not pin the saved revision')
  assert(run.artifact?.relativePath, 'completed run did not expose an artifact')
  assert(
    run.artifact.relativePath.startsWith('.cclink-studio/scheduled-task-results/'),
    `history result was written to an unexpected path: ${run.artifact.relativePath}`,
  )
  const artifactContent = await readFile(join(workspacePath, run.artifact.relativePath), 'utf8')
  assert(artifactContent.trim().length > 0, 'generated Markdown is empty')

  await assertFileMissing(
    join(workspacePath, '.claude', 'scheduled_tasks.json'),
    'Agent query precondition unexpectedly contains Claude native scheduled tasks',
  )
  const capabilities = await page.evaluate(async () => ({
    status: await window.cclinkStudio.agent.getStatus(),
    modules: await window.cclinkStudio.agent.listToolModules(),
  }))
  const scheduledTaskModule = capabilities.modules.find((module) => module.id === 'scheduled-task')
  assert(
    scheduledTaskModule?.enabled &&
      scheduledTaskModule.available &&
      scheduledTaskModule.tools.map((tool) => tool.name).join(',') ===
        'scheduled_task_list,scheduled_task_get_runtime_status,scheduled_task_list_runs',
    `scheduled-task capability is not ready: ${JSON.stringify(scheduledTaskModule)}`,
  )
  assert(
    capabilities.status.nativeSchedulingPolicy?.enforced &&
      capabilities.status.nativeSchedulingPolicy?.loopSkillDisabled &&
      capabilities.status.nativeSchedulingPolicy?.sdkSkillOverride === 'off' &&
      capabilities.status.nativeSchedulingPolicy?.preToolUseGuard,
    `native scheduling policy is not enforced: ${JSON.stringify(capabilities.status.nativeSchedulingPolicy)}`,
  )
  const agentQuery = await queryScheduledTasksThroughAgent(page)
  const serializedAgentQuery = JSON.stringify(agentQuery)
  assert(
    serializedAgentQuery.includes('scheduled_task_list'),
    'ordinary Agent did not call the Studio scheduled-task list tool',
  )
  const agentAnswer = agentQuery.result?.result
  assert(
    typeof agentAnswer === 'string' &&
      agentAnswer.includes('Smoke 每周工作总结') &&
      /启用/.test(agentAnswer) &&
      /下次/.test(agentAnswer) &&
      /最近|完成/.test(agentAnswer),
    `ordinary Agent did not return a user-readable task summary: ${agentAnswer || 'empty'}`,
  )
  assert(
    serializedAgentQuery.includes('Smoke 每周工作总结') &&
      serializedAgentQuery.includes(taskId) &&
      serializedAgentQuery.includes(run.id) &&
      serializedAgentQuery.includes('completed') &&
      serializedAgentQuery.includes(String(saved.tasks[0].activation.nextRunAt)),
    `Agent tool facts do not match the sidebar/service snapshot: ${serializedAgentQuery.slice(-2_000)}`,
  )
  for (const nativeTool of [
    'CronCreate',
    'CronDelete',
    'CronList',
    'ScheduleWakeup',
    'RemoteTrigger',
  ]) {
    assert(
      !new RegExp(`"name"\\s*:\\s*"${nativeTool}"`).test(serializedAgentQuery),
      `ordinary Agent used native scheduling tool ${nativeTool}`,
    )
  }
  await assertFileMissing(
    join(workspacePath, '.claude', 'scheduled_tasks.json'),
    'ordinary Agent query created Claude native scheduled tasks',
  )
  await page.getByRole('button', { name: '查看运行结果' }).click()
  await page
    .locator('.tab-title', { hasText: run.artifact.relativePath.split('/').at(-1) })
    .waitFor({
      timeout: 10_000,
    })

  await page.locator('.tab-title', { hasText: 'Smoke 每周工作总结' }).click()
  await page.getByRole('button', { name: '暂停' }).click()
  await page.getByRole('status').getByText('已在此设备暂停').waitFor({ timeout: 10_000 })

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  await openScheduledTaskPanel(page)
  const taskRow = page.locator('.scheduled-task-sidebar-item', {
    hasText: 'Smoke 每周工作总结',
  })
  await taskRow.waitFor({ timeout: 10_000 })
  assert(
    (await taskRow.innerText()).includes('已在此设备暂停'),
    'paused activation was not restored',
  )
  await page.getByLabel('搜索定时任务').fill('不存在的任务')
  await page.getByText('没有符合条件的定时任务').waitFor({ timeout: 5_000 })
  await page.getByLabel('搜索定时任务').fill('')
  await page.getByLabel('筛选定时任务状态').selectOption('enabled')
  await page.getByText('没有符合条件的定时任务').waitFor({ timeout: 5_000 })
  await page.getByLabel('筛选定时任务状态').selectOption('paused')
  await taskRow.waitFor({ timeout: 5_000 })
  await taskRow.click()
  assert(
    (await page.locator('.tab-title', { hasText: 'Smoke 每周工作总结' }).count()) === 1,
    'opening a saved task created a duplicate logical tab',
  )

  const definition = JSON.parse(
    await readFile(
      join(workspacePath, '.cclink-studio', 'scheduled-tasks', `${taskId}.json`),
      'utf8',
    ),
  )
  assert(definition.schemaVersion === 2, 'local definition was not upgraded to schema v2')
  assert(!('workspaceRef' in definition), 'device workspace path leaked into v2 definition')
  assert(!('enabled' in definition), 'device activation leaked into workspace definition')

  page.once('dialog', (dialog) => dialog.accept())
  await page.getByText('随项目共享', { exact: true }).click()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page
    .getByRole('status')
    .getByText(/当前设备保持暂停/)
    .waitFor({ timeout: 10_000 })
  const sharedDefinitionPath = join(
    workspacePath,
    '.cclink-studio',
    'shared',
    'scheduled-tasks',
    `${taskId}.json`,
  )
  const sharedDefinition = JSON.parse(await readFile(sharedDefinitionPath, 'utf8'))
  assert(sharedDefinition.schemaVersion === 2, 'shared definition schema is not v2')
  assert(!('workspaceRef' in sharedDefinition), 'absolute workspace path leaked into shared JSON')
  await assertFileMissing(
    join(workspacePath, '.cclink-studio', 'scheduled-tasks', `${taskId}.json`),
    'local definition remained after a completed local-to-shared conversion',
  )
  const sharedSnapshot = await page.evaluate(
    ({ path, id }) => window.cclinkStudio.scheduledTasks.get(path, id),
    { path: workspacePath, id: taskId },
  )
  assert(
    sharedSnapshot.success &&
      sharedSnapshot.task.definition.source === 'shared' &&
      !sharedSnapshot.task.activation.enabled,
    'shared conversion did not remain paused on this device',
  )
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '在此设备启用', exact: true }).click()
  await page
    .getByRole('status')
    .getByText(/已在此设备启用/)
    .waitFor({ timeout: 10_000 })

  const outsideRejected = await page.evaluate((path) => {
    return window.cclinkStudio.scheduledTasks.save({
      workspacePath: path,
      title: 'Smoke 越界输出',
      instruction: '生成 Markdown。',
      schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' },
      resources: [{ kind: 'workspace' }],
      outputPolicy: {
        directory: '../outside',
        fileNameTemplate: 'escaped.md',
        mode: 'create-only',
      },
      enable: false,
    })
  }, workspacePath)
  assert(
    !outsideRejected.success && outsideRejected.error?.code === 'SCHEDULED_TASK_INVALID',
    'workspace traversal output was not rejected',
  )

  const unsupportedSaved = await page.evaluate((path) => {
    return window.cclinkStudio.scheduledTasks.save({
      workspacePath: path,
      title: 'Smoke 禁止 Terminal',
      instruction: '运行 Terminal 命令并生成 Markdown。',
      schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' },
      resources: [{ kind: 'workspace' }],
      outputPolicy: {
        directory: 'docs/定时任务',
        fileNameTemplate: 'terminal-must-not-run.md',
        mode: 'create-only',
      },
      enable: false,
    })
  }, workspacePath)
  assert(
    unsupportedSaved.success,
    unsupportedSaved.error?.message || 'unsupported task save failed',
  )
  await page.evaluate(
    ({ path, taskId: id }) =>
      window.cclinkStudio.scheduledTasks.runNow({ workspacePath: path, taskId: id }),
    { path: workspacePath, taskId: unsupportedSaved.task.definition.id },
  )
  const unsupportedRun = await waitForTerminalRun(page, unsupportedSaved.task.definition.id)
  assert(
    unsupportedRun.status === 'failed' && unsupportedRun.error?.message.includes('不支持 Terminal'),
    'unsupported Terminal action did not fail closed',
  )
  const unsupportedTaskRow = page.locator('.scheduled-task-sidebar-item', {
    hasText: 'Smoke 禁止 Terminal',
  })
  await unsupportedTaskRow.waitFor({ timeout: 10_000 })
  await unsupportedTaskRow.click()
  const failedRunCard = page.locator('.scheduled-task-run.failed', {
    hasText: '不支持 Terminal',
  })
  await failedRunCard.waitFor({ timeout: 10_000 })
  const copyLogButton = failedRunCard.getByRole('button', { name: '复制日志' })
  const copyLogAlignment = await failedRunCard.evaluate((card) => {
    const actions = card.querySelector('.scheduled-task-run-actions')
    const button = actions?.querySelector('button')
    if (!actions || !button) return null
    const cardBounds = card.getBoundingClientRect()
    const buttonBounds = button.getBoundingClientRect()
    return {
      justifyContent: getComputedStyle(actions).justifyContent,
      rightInset: cardBounds.right - buttonBounds.right,
    }
  })
  assert(
    copyLogAlignment?.justifyContent === 'flex-end' &&
      copyLogAlignment.rightInset >= 8 &&
      copyLogAlignment.rightInset <= 18,
    `copy-log action is not right aligned: ${JSON.stringify(copyLogAlignment)}`,
  )
  await copyLogButton.click()
  await page.getByText('定时任务运行日志已复制').waitFor({ timeout: 5_000 })
  const copiedFailureLog = await page.evaluate(() => navigator.clipboard.readText())
  assert(
    copiedFailureLog.includes('# CCLink Studio 定时任务运行日志') &&
      copiedFailureLog.includes(unsupportedRun.id) &&
      copiedFailureLog.includes('SCHEDULED_TASK_INVALID') &&
      copiedFailureLog.includes('不支持 Terminal'),
    `failed run log was not copied with actionable facts: ${copiedFailureLog.slice(0, 1_000)}`,
  )
  assert(
    !copiedFailureLog.includes('运行 Terminal 命令并生成 Markdown。'),
    'scheduled task instruction leaked into the copied failure log',
  )

  const cancelSaved = await page.evaluate((path) => {
    return window.cclinkStudio.scheduledTasks.save({
      workspacePath: path,
      title: 'Smoke 立即取消',
      instruction: '读取 README.md 并生成 Markdown。',
      schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' },
      resources: [{ kind: 'workspace' }],
      outputPolicy: {
        directory: 'docs/定时任务',
        fileNameTemplate: 'cancelled-must-not-exist.md',
        mode: 'create-only',
      },
      enable: false,
    })
  }, workspacePath)
  assert(cancelSaved.success, cancelSaved.error?.message || 'cancel task save failed')
  const cancelStarted = await page.evaluate(
    ({ path, taskId: id }) =>
      window.cclinkStudio.scheduledTasks.runNow({ workspacePath: path, taskId: id }),
    { path: workspacePath, taskId: cancelSaved.task.definition.id },
  )
  assert(cancelStarted.success, cancelStarted.error?.message || 'cancel task did not start')
  const cancelled = await page.evaluate(
    ({ path, runId }) =>
      window.cclinkStudio.scheduledTasks.cancelRun({ workspacePath: path, runId }),
    { path: workspacePath, runId: cancelStarted.run.id },
  )
  assert(cancelled.success && cancelled.run.status === 'cancelled', 'run did not cancel')

  const autoRunAt = Date.now() + 4_000
  const autoSaved = await page.evaluate(
    ({ path, runAt }) =>
      window.cclinkStudio.scheduledTasks.save({
        workspacePath: path,
        title: 'Smoke 到点自动执行',
        instruction: '读取 README.md 并生成一份简短的 Markdown 摘要。',
        schedule: { kind: 'once', runAt, timezone: 'UTC' },
        resources: [{ kind: 'workspace' }, { kind: 'file', path: 'README.md' }],
        outputPolicy: {
          directory: 'docs/定时任务',
          fileNameTemplate: 'auto-scheduled.md',
          mode: 'create-only',
        },
        enable: true,
      }),
    { path: workspacePath, runAt: autoRunAt },
  )
  assert(autoSaved.success, autoSaved.error?.message || 'failed to save automatic task')
  const autoRun = await waitForTerminalRun(page, autoSaved.task.definition.id)
  assert(
    autoRun.status === 'completed' && autoRun.trigger === 'scheduled',
    `automatic run failed: ${autoRun.status} ${autoRun.error?.message || ''}`,
  )
  assert(
    (await readFile(join(workspacePath, 'docs/定时任务/auto-scheduled.md'), 'utf8')).trim(),
    'automatic run did not create Markdown',
  )

  const exitRunAt = Date.now() + 4_000
  const exitSaved = await page.evaluate(
    ({ path, runAt }) =>
      window.cclinkStudio.scheduledTasks.save({
        workspacePath: path,
        title: 'Smoke 退出后不得执行',
        instruction: '读取 README.md 并生成 Markdown。',
        schedule: { kind: 'once', runAt, timezone: 'UTC' },
        resources: [{ kind: 'workspace' }],
        outputPolicy: {
          directory: 'docs/定时任务',
          fileNameTemplate: 'exit-should-not-exist.md',
          mode: 'create-only',
        },
        enable: true,
      }),
    { path: workspacePath, runAt: exitRunAt },
  )
  assert(exitSaved.success, exitSaved.error?.message || 'failed to save exit task')
  await browser.close()
  browser = null
  runRestart('stop')
  started = false
  await new Promise((resolve) => setTimeout(resolve, 6_000))
  await assertFileMissing(
    join(workspacePath, 'docs/定时任务/exit-should-not-exist.md'),
    'App exit task created a file while Studio was stopped',
  )
  assert(
    runRestart('status').includes('not running'),
    'Studio still has a managed background process after stop',
  )

  const restartLog = await readLog()
  runRestart('start')
  started = true
  browser = await chromium.connectOverCDP(
    `http://127.0.0.1:${await waitForCdpPort(30_000, restartLog)}`,
  )
  page = await findRendererPage()
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  const missedRun = await waitForTerminalRun(page, exitSaved.task.definition.id, 30_000)
  assert(
    missedRun.status === 'missed',
    `exit occurrence did not reconcile to missed: ${missedRun.status}`,
  )
  const runtimeStatus = await page.evaluate(() =>
    window.cclinkStudio.scheduledTasks.getRuntimeStatus(),
  )
  assert(runtimeStatus.systemScheduler === 'none', 'unexpected system scheduler registration')
  await assertFileMissing(
    join(workspacePath, 'docs/定时任务/terminal-must-not-run.md'),
    'unsupported Terminal task created an artifact',
  )
  await assertFileMissing(
    join(workspacePath, 'docs/定时任务/cancelled-must-not-exist.md'),
    'cancelled task produced a late artifact',
  )

  console.log(
    `PASS scheduled task M8.2 + ST-A0/A1 - manual=${run.id}, agentQuery=scheduled_task_list, automatic=${autoRun.id}, cancelled=${cancelStarted.run.id}, denied=${unsupportedRun.id}, missed=${missedRun.id}, artifact=${run.artifact.relativePath}, systemScheduler=none`,
  )
}

try {
  await main()
} catch (error) {
  console.error(`FAIL scheduled task M8.2 - ${error.stack || error.message || String(error)}`)
  process.exitCode = 1
} finally {
  if (browser) await browser.close().catch(() => {})
  if (started) {
    try {
      runRestart('stop')
    } catch {
      // The smoke result above is more actionable than a redundant shutdown error.
    }
  }
  await rm(workspacePath, { recursive: true, force: true })
}
