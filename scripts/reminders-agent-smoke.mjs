// Opt-in real Codex integration. Uses the installed CLI's own login, one disposable
// workspace and one live Mac notification. No generated/replayed notification clicks.
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { firstUse, makeHome } from './diary-acceptance-lib.mjs'

if (!process.argv.includes('--real-codex'))
  throw Error('This test uses a real Codex turn. Pass --real-codex.')
process.env.DIARY_BUILD = resolve(process.env.DIARY_BUILD || 'out')
await mkdir('.cache', { recursive: true })
const root = await realpath(
  await mkdtemp(join(process.env.REMINDER_TEST_ROOT || resolve('.cache'), 'agent-check-')),
)
console.log('Acceptance root', root)
const key = randomUUID().slice(0, 6)
const title = 'Studio 提醒验收 ' + key
const content = '起身喝水 ' + key
const id = 'reminder-check-' + key
const runId = randomUUID()
const hhmm = (t) => new Date(t).toTimeString().slice(0, 5)
let s
let clickedAt = 0
let visibleAt = 0
try {
  const executablePath = execFileSync(process.execPath, ['scripts/prepare-dev-electron.mjs'], {
    encoding: 'utf8',
  }).trim()
  s = await makeHome(root, 'mac', { launchTimeout: 60000, executablePath })
  await writeFile(
    join(s.profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      permissionMode: 'auto',
      notifyApproval: false,
      notifySuccess: false,
      notifyFailure: false,
    }),
  )
  const page = await s.launch()
  page.setDefaultTimeout(30000)
  const project = await firstUse(s, { disableAutomation: true })
  assert(project.startsWith(root + '/'))
  const target = Math.ceil((Date.now() + 110000) / 60000) * 60000
  const old = hhmm(target + 60000),
    next = hhmm(target)
  const raw = [
    '---',
    'cclink: reminder/1',
    'id: ' + randomUUID(),
    'title: ' + title,
    'timezone: ' + Intl.DateTimeFormat().resolvedOptions().timeZone,
    '---',
    '',
    '## 提醒',
    '',
    '| 编号 | 触发规则 | 通知内容 |',
    '| --- | --- | --- |',
    '| water | 每天 ' + old + ' | ' + content + ' |',
    '',
    '只改时间，保留此备注。',
    '',
  ].join('\n')
  const expected = raw.replace(old, next)
  const created = await page.evaluate(
    ({ scope, raw }) =>
      window.cclinkStudio.scheduledTasks.reminder({ action: 'create', scope, raw }),
    { scope: project, raw },
  )
  assert(created.ok, created.error)
  const file = created.saved
  const path = join(project, '提醒', '本机', file)
  assert.equal(await readFile(path, 'utf8'), raw)
  console.log('Plan', file, 'change', old, '→', next, 'expected', content)
  await s.app.evaluate(({ Notification, screen }, text) => {
    const show = Notification.prototype.show
    globalThis.reminderEvidence = []
    Notification.prototype.show = function (...args) {
      if (this.title === text) {
        globalThis.reminderEvidence.push({ event: 'request', at: Date.now() })
        this.prependOnceListener('click', () => {
          globalThis.reminderClickDisplay = screen.getDisplayNearestPoint(
            screen.getCursorScreenPoint(),
          ).id
        })
        for (const event of ['show', 'click', 'close', 'failed'])
          this.once(event, (_, reason) =>
            globalThis.reminderEvidence.push({
              event,
              at: Date.now(),
              ...(event === 'failed' ? { reason } : {}),
            }),
          )
      }
      return show.apply(this, args)
    }
  }, content)
  page.on('console', (m) => {
    if (m.text().startsWith('[reminder-check]')) console.log(m.text())
  })
  const result = await page.evaluate(
    async ({ id, runId, project, file, old, next, expected }) => {
      const { agent, scheduledTasks } = window.cclinkStudio
      const evidence = { tools: [], approved: 0, errors: [], status: '', answer: '' }
      window.reminderResults = evidence
      window.reminderClicks = []
      scheduledTasks.onReminder((e) => {
        if (e.kind === 'plan') window.reminderClicks.push(e)
      })
      agent.onRequestConfirmation(async (c) => {
        if (c.conversationId !== id || c.runId !== runId) return
        const yes =
          c.toolName === 'reminder_save' &&
          c.allowAlways === false &&
          c.summary.some((x) => x.value === file) &&
          c.summary.some((x) => x.value.trim() === expected.trim())
        console.log('[reminder-check] review', c.toolName, yes)
        if (yes) evidence.approved++
        await agent.resolveToolConfirmation(c.id, yes, false)
      })
      agent.onStreamEvent((e) => {
        if (e.conversationId !== id) return
        for (const tool of ['reminder_list', 'reminder_save'])
          if (JSON.stringify(e).includes(tool) && !evidence.tools.includes(tool))
            evidence.tools.push(tool)
      })
      agent.onRunStatus((e) => {
        if (e.conversationId === id) evidence.status = e.status
      })
      agent.onComplete((e) => {
        if (e.conversationId === id) evidence.answer = String(e.result || '').slice(-350)
      })
      agent.onError((e) => {
        if (e.conversationId === id) evidence.errors.push(e.message.slice(0, 300))
      })
      await agent.setScope(id, { kind: 'all' })
      return agent.sendMessage(id, {
        runId,
        runtimeBinding: { kind: 'codex' },
        workspaceRef: { kind: 'local', path: project },
        message:
          '请用 reminder_list 和 reminder_save 修改当前项目的提醒文档「' +
          file +
          '」，把每天 ' +
          old +
          ' 的喝水提醒改为每天 ' +
          next +
          '。保留其他所有字符、备注与换行。只调用这两个 Studio 工具，不用命令或其他工具，若不可用就如实说明。请核对保存结果后简短回复。',
      })
    },
    { id, runId, project, file, old, next, expected },
  )
  assert(result.success, result.error)
  const deadline = Date.now() + 155000
  let state
  do {
    await delay(1000)
    state = await page.evaluate(() => window.reminderResults)
  } while (
    !state.errors.length &&
    !['failed', 'succeeded', 'cancelled'].includes(state.status) &&
    !state.answer &&
    Date.now() < deadline
  )
  console.log('Turn', state)
  assert.equal(state.approved, 1)
  assert(state.tools.includes('reminder_list') && state.tools.includes('reminder_save'))
  assert.equal((await readFile(path, 'utf8')).trim(), expected.trim())
  const list = () =>
    page.evaluate(
      (scope) => window.cclinkStudio.scheduledTasks.reminder({ action: 'list', scope }),
      project,
    )
  const saved = (await list()).items.find((i) => i.file === file)
  assert(saved.enabled && !saved.problem)
  assert.equal(saved.upcoming[0].at, target)
  console.log('PASS live Agent edit and reschedule', next)
  let events = []
  let delivered = false
  const win = await s.app.browserWindow(page)
  const row = page.locator('.settings-content .rem-focus')
  async function inspectDestination() {
    // Observe only. Focusing the page or scrolling here would mask a broken jump.
    const active = await s.app.evaluate(({ app }) => app.isActive())
    const display = await win.evaluate((w) => ({
      bounds: w.getBounds(),
      fullScreen: w.isFullScreen(),
    }))
    const sameDisplay = await s.app.evaluate(
      ({ screen }, bounds) =>
        screen.getDisplayMatching(bounds).id === globalThis.reminderClickDisplay,
      display.bounds,
    )
    const windowState = await win.evaluate((w) => ({
      visible: w.isVisible(),
      minimized: w.isMinimized(),
      focused: w.isFocused(),
    }))
    const inView = await row.evaluateAll(
      (nodes, expected) => {
        if (nodes.length !== 1 || !document.hasFocus() || document.visibilityState !== 'visible')
          return false
        const element = nodes[0]
        const rect = element.getBoundingClientRect()
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        return (
          !!hit &&
          element.contains(hit) &&
          element.innerText.includes(expected.text) &&
          element.innerText.includes(expected.time)
        )
      },
      { text: content, time: next },
    )
    console.log('Destination', { active, ...windowState, inView, sameDisplay })
    return (
      active &&
      windowState.visible &&
      !windowState.minimized &&
      windowState.focused &&
      inView &&
      (sameDisplay || display.fullScreen)
    )
  }
  const until = target + 10 * 60_000
  while (Date.now() < until) {
    const current = await s.app.evaluate(() => globalThis.reminderEvidence)
    if (events.length !== current.length) {
      events = current
      console.log('Native', events)
    }
    if (events.some((e) => e.event === 'failed')) break
    if (!delivered && events.length && !events.some((e) => e.event === 'click')) {
      delivered = await s.app.evaluate(
        async ({ Notification }, text) =>
          (await Notification.getHistory()).some((n) => n.title === text),
        content,
      )
      if (delivered) console.log('PASS Mac Notification Center contains', content)
    }
    const click = events.find((e) => e.event === 'click')
    if (click) {
      clickedAt = click.at
      if (!visibleAt && (await inspectDestination())) {
        visibleAt = Date.now()
        console.log('PASS foreground window and visible row', content)
      }
      if (!visibleAt && Date.now() - clickedAt > 10_000) break
      if (visibleAt && Date.now() > target + 65000) break
    }
    await delay(events.length ? 250 : 1000)
  }
  console.log('Record', (await list()).items.find((i) => i.file === file)?.last)
  const requests = events.filter((e) => e.event === 'request')
  assert.equal(requests.length, 1)
  assert(requests[0].at >= target && requests[0].at < target + 60000)
  assert(!events.some((e) => e.event === 'failed'), 'macOS rejected the notification')
  assert(
    events.some((e) => e.event === 'click'),
    'No native notification click observed',
  )
  const clicks = await page.evaluate(() => window.reminderClicks)
  assert.equal(clicks.length, 1)
  assert.equal(clicks[0].file, file)
  assert.equal(clicks[0].scope, project)
  assert.equal(clicks[0].row, 'water')
  assert(visibleAt, 'Notification did not show the matching row in the foreground')
  console.log('PASS Mac notification → native click → matching settings row. Old time silent.')
} finally {
  // A late click must not cause the window to disappear immediately after verification.
  if (clickedAt) {
    console.log('Keeping Studio open for visual inspection for at least 90 seconds after the click')
    await delay(Math.max(0, (visibleAt || clickedAt) + 90_000 - Date.now()))
  }
  await s?.close().catch(() => s.app?.process().kill())
  await rm(root, { recursive: true, force: true })
  console.log('Cleaned', root)
}
