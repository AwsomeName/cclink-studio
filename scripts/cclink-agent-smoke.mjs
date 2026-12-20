#!/usr/bin/env node

import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

const studio = createDevelopmentSmoke(import.meta.url, { requires: 'agent' })

const conversationId = `cclink-agent-smoke-${Date.now()}`
const workspacePath = process.cwd()
function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function runTurn(page, input) {
  return page.evaluate(
    ({ id, runId, message, workspace, sessionId, fingerprint }) =>
      new Promise((resolve, reject) => {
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
          event.conversationId === id && (!event.runId || event.runId === runId)
        const offStream = window.cclinkStudio.agent.onStreamEvent((event) => {
          if (belongsToRun(event)) events.push(event)
        })
        const offComplete = window.cclinkStudio.agent.onComplete((result) => {
          if (belongsToRun(result)) finish(resolve, { events, result })
        })
        const offError = window.cclinkStudio.agent.onError((error) => {
          if (belongsToRun(error))
            finish(reject, new Error(`${error.code || 'error'}: ${error.message}`))
        })
        const timeout = setTimeout(
          () => finish(reject, new Error(`cclink-agent turn timed out: ${runId}`)),
          180_000,
        )
        window.cclinkStudio.agent
          .sendMessage(id, {
            message,
            runId,
            workspaceRef: { kind: 'local', path: workspace },
            ...(sessionId
              ? { sessionId, sessionCompatibilityFingerprint: fingerprint }
              : { sessionId: null }),
          })
          .then((accepted) => {
            if (!accepted.success) {
              finish(reject, new Error(accepted.error || 'Agent request rejected'))
            }
          })
          .catch((error) => finish(reject, error))
      }),
    input,
  )
}

async function main() {
  assert(
    process.env.CCLINK_STUDIO_EXPERIMENTAL_AGENT_BACKEND === 'cclink-agent',
    'set CCLINK_STUDIO_EXPERIMENTAL_AGENT_BACKEND=cclink-agent',
  )
  assert(process.env.CCLINK_AGENT_CLI_PATH, 'set CCLINK_AGENT_CLI_PATH to the chatcc executable')
  const { page } = await studio.launch()
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  assert(
    !(await page.locator('body').innerText()).includes('登录后继续'),
    'unexpected CCLink login wall',
  )
  const authSession = await page.evaluate(() => window.cclinkStudio.auth.checkSession())
  assert(!authSession.loggedIn && !authSession.user, 'cclink-agent smoke must run while logged out')
  const workspace = await page.evaluate(async (path) => {
    const resolved = await window.cclinkStudio.workspaceState.resolveLocalWorkspace(path)
    if (!resolved.valid || !resolved.workspacePath) return resolved
    const activated = await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(
      resolved.workspacePath,
    )
    return { ...resolved, activated }
  }, workspacePath)
  assert(workspace.valid && workspace.workspacePath, 'smoke workspace is unavailable')
  assert(
    workspace.activated?.success,
    workspace.activated?.error || 'smoke workspace activation failed',
  )

  const first = await runTurn(page, {
    id: conversationId,
    runId: `${conversationId}-1`,
    message: '记住校验词是“海盐蓝”，先只回复“已记住”。不要使用任何工具。',
    workspace: workspacePath,
    sessionId: null,
    fingerprint: null,
  })
  const firstStatus = await page.evaluate(
    (id) => window.cclinkStudio.agent.getStatus(id),
    conversationId,
  )
  assert(String(first.result?.result || '').includes('已记住'), 'first turn did not confirm memory')
  assert(firstStatus.sessionId, 'first turn did not persist runtime session id')
  assert(
    first.events.some(
      (event) => event.protocol === 'studio-agent-event-v1' && event.event?.type === 'text-delta',
    ),
    'first turn did not deliver text deltas',
  )

  const second = await runTurn(page, {
    id: conversationId,
    runId: `${conversationId}-2`,
    message: '我刚才让你记住的校验词是什么？只回复校验词。不要使用任何工具。',
    workspace: workspacePath,
    sessionId: firstStatus.sessionId,
    fingerprint: firstStatus.sessionCompatibilityFingerprint,
  })
  assert(String(second.result?.result || '').includes('海盐蓝'), 'second turn lost session context')
  const secondRun = await page.evaluate(
    ({ id, runId }) => window.cclinkStudio.agent.getRunStatus(id, runId),
    { id: conversationId, runId: `${conversationId}-2` },
  )
  assert(
    secondRun?.status === 'succeeded',
    `second run status is ${secondRun?.status || 'missing'}`,
  )

  console.log(
    JSON.stringify(
      {
        success: true,
        ccLinkLoginRequired: false,
        ccLinkLoggedIn: false,
        workspacePath: workspace.workspacePath,
        streamedFirstTurn: true,
        sessionIdPersisted: true,
        secondTurnContinued: true,
        firstDeltaEvents: first.events.filter((event) => event.event?.type === 'text-delta').length,
        secondDeltaEvents: second.events.filter((event) => event.event?.type === 'text-delta')
          .length,
        secondRunStatus: secondRun.status,
      },
      null,
      2,
    ),
  )
}

main()
  .catch((error) => {
    console.error(`[cclink-agent-smoke] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
  .finally(studio.stop)
