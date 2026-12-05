#!/usr/bin/env node
// Real Electron acceptance for W1 短工作 · 写作 (ADR 0035): isolated Studio, real main process and
// the real local Agent. It walks the six user acceptance steps (plus three follow-ups) of
// docs/features/work-modes-development-plan.md through the UI.
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { openSync, closeSync, existsSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-work-task-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(46500 + Math.floor(Math.random() * 1000))
const { runDir, logFile, rendererOrigin, rootDir } = createSmokeRuntime(import.meta.url)
const workspace = await mkdtemp(join(homedir(), '.cclink-studio-work-task-smoke-'))
const userData = join(runDir, 'user-data')
await mkdir(userData)
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({
    lastWorkspacePath: workspace,
    recentWorkspacePaths: [workspace],
    componentSetupPageSeenVersion: 99,
    permissionMode: 'auto-except-destructive',
  }),
)

const assert = (value, message) => {
  if (!value) throw new Error(message)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const observed = { steps: [] }
const step = (name, detail = {}) => {
  observed.steps.push({ name, at: new Date().toISOString(), ...detail })
  console.log(`✓ ${name}`)
}
const git = (...args) =>
  execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: workspace, encoding: 'utf8' })
const shot = (name) => page.screenshot({ path: join(runDir, `${name}.png`) })

const MESSY = `需求说明 这个东西要做一个桌面工具 能在电脑上管文件 然后还要能让 AI 帮忙改文档
要求 能打开项目 能改 Markdown 文件 改完要能看到改了什么 要能提交 git 不能乱改别的文件
怎么算做完 打开一个项目让 AI 整理一份文档 确认以后提交 提交里只有这份文档
`
await writeFile(join(workspace, '需求说明.md'), MESSY)
await writeFile(join(workspace, 'README.md'), '# 示例项目\n\n不要改这个文件。\n')
await writeFile(join(workspace, 'config.js'), "export const name = '示例'\n")
git('init', '-q')
git('config', 'user.email', 'smoke@example.invalid')
git('config', 'user.name', 'Studio Smoke')
git('add', '-A')
git('commit', '-q', '-m', 'init')

let child
let browser
let page

async function launch(label) {
  const fd = openSync(logFile, 'a')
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
  const seen = (await readFile(logFile, 'utf8').catch(() => '')).length
  const deadline = Date.now() + 120_000
  page = undefined
  while (Date.now() < deadline) {
    const log = (await readFile(logFile, 'utf8').catch(() => '')).slice(seen)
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
    await sleep(300)
  }
  assert(page, `Studio renderer did not start (${label})`)
  await page.setViewportSize({ width: 1500, height: 950 }).catch(() => {})
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  await page.evaluate(async (workspace) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef({ kind: 'local', path: workspace })
  }, workspace)
  await page.evaluate(() => {
    window.__workCheck = { text: '', tools: [], errors: [] }
    window.cclinkStudio.agent.onStreamEvent((event) => {
      const e = event.event
      if (e?.type === 'text-delta') window.__workCheck.text += e.text
      if (e?.type === 'tool') window.__workCheck.tools.push(JSON.stringify(e).slice(0, 600))
    })
    window.cclinkStudio.agent.onError((error) =>
      window.__workCheck.errors.push({ code: error.code, message: error.message }),
    )
  })
}

async function stop() {
  await browser?.close().catch(() => {})
  if (child?.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
    await sleep(1500)
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {}
  }
  child = undefined
  await sleep(1000)
}

function readTask(path) {
  const text = existsSync(path) ? execFileSync('cat', [path], { encoding: 'utf8' }) : ''
  return { text, status: text.match(/^status: (\w+)$/m)?.[1] ?? null }
}

async function waitStatus(path, wanted, timeout) {
  const deadline = Date.now() + timeout
  let last = null
  while (Date.now() < deadline) {
    last = readTask(path).status
    if (wanted.includes(last)) return last
    await sleep(1500)
  }
  throw new Error(`任务状态没有变成 ${wanted.join('/')}，最后是 ${last}`)
}

async function nav(name) {
  const already = name === '写作' ? '.work-task-sidebar' : '.file-tree-shell'
  if (
    await page
      .locator(already)
      .isVisible()
      .catch(() => false)
  )
    return
  const button = page.locator('.activity-bar').getByRole('button', { name, exact: true }).first()
  if (!(await button.isVisible().catch(() => false))) {
    await page.locator('[data-project-nav-button]:not([aria-pressed="true"])').click()
    await button.waitFor({ timeout: 10_000 })
  }
  await button.click()
}

const taskDir = join(workspace, '任务', '短工作')

try {
  await launch('first')

  // 1. 点「短工作」：导航收成图标条，空任务树显示新建入口。
  await nav('写作')
  await page.locator('.work-task-sidebar').waitFor({ timeout: 10_000 })
  await page.getByText('这个项目还没有写作的工作。').waitFor({ timeout: 10_000 })
  await page.locator('[data-project-nav-button][title="返回项目导览"]').waitFor({ timeout: 5_000 })
  await shot('1-empty-tree')
  step('1 短工作面板为空并显示新建入口，可返回项目导览')

  // 2. 右键需求说明.md →「对它开始短工作」，填写后开始。
  await nav('文件')
  const fileRow = page.locator('.file-tree-shell').getByText('需求说明.md', { exact: true })
  await fileRow.waitFor({ timeout: 10_000 })
  await fileRow.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /对它发起工作/ }).click()
  const form = page.locator('form.work-task-form')
  await form.waitFor({ timeout: 10_000 })
  assert(
    (await form.getByLabel('资源 1 路径').inputValue()) === '需求说明.md',
    '表单没有带入右键的文件',
  )
  await form.getByLabel('标题').fill('整理需求说明')
  await form
    .getByLabel('要做什么')
    .fill(
      '把 需求说明.md 整理成三段 Markdown：「## 背景」「## 要求」「## 验收」，保留原意，只改这一个文件。',
    )
  await shot('2-form')
  await form.getByRole('button', { name: '开始', exact: true }).click()
  const taskPath = join(taskDir, '整理需求说明.work.md')
  await waitStatus(taskPath, ['running', 'waiting'], 60_000)
  await nav('写作')
  await page
    .locator('.work-task-tree-task', { hasText: '整理需求说明' })
    .waitFor({ timeout: 15_000 })
  await page.locator('.work-task-view').waitFor({ timeout: 10_000 })
  await shot('2-running')
  step('2 新建出 .work.md、任务树出现、Agent 开始', { task: readTask(taskPath).text })

  // 3. Agent 改完 → 等你确认，看到改动 → 确认并提交，提交只含两份文件。
  await waitStatus(taskPath, ['waiting'], 6 * 60_000)
  await page.locator('.work-task-status-waiting').waitFor({ timeout: 20_000 })
  await page.locator('.work-task-diffs').waitFor({ timeout: 20_000 })
  const diffText = await page.locator('.work-task-diffs').textContent()
  assert(diffText.includes('需求说明.md'), '进度页没有显示需求说明.md 的改动')
  await shot('3-waiting-with-diff')
  const changed = await readFile(join(workspace, '需求说明.md'), 'utf8')
  assert(/##\s*背景/.test(changed) && /##\s*验收/.test(changed), 'Agent 没有整理成三段')
  await page.getByRole('button', { name: '确认并提交' }).click()
  await waitStatus(taskPath, ['done'], 30_000)
  {
    // 「已完成」先写入任务文件，提交随后进行；等提交真正落地或失败记录出现。
    const deadline = Date.now() + 60_000
    while (!git('log', '-1', '--format=%B').includes('Studio-Work: ')) {
      if (readTask(taskPath).text.includes('未提交到 Git'))
        throw new Error(`提交失败：${readTask(taskPath).text.split('\n').slice(-2).join(' ')}`)
      if (Date.now() > deadline) throw new Error('确认后 60 秒内没有生成提交')
      await sleep(1000)
    }
  }
  await page.locator('.work-task-status-done').waitFor({ timeout: 20_000 })
  const committed = git('show', '--name-only', '--format=%B', 'HEAD')
  assert(committed.includes('Studio-Work: '), `提交信息里没有 Studio-Work：${committed}`)
  const files = committed
    .trim()
    .split('\n')
    .filter((line) => line.endsWith('.md'))
    .sort()
  assert(
    JSON.stringify(files) ===
      JSON.stringify(['任务/短工作/整理需求说明.work.md', '需求说明.md'].sort()),
    `提交文件不对：${files.join(', ')}`,
  )
  const leftover = git('status', '--porcelain')
    .split('\n')
    .filter((line) => line.trim() && !line.includes('.cclink-studio/'))
  assert(leftover.length === 0, `提交后还有未提交改动：${git('status', '--porcelain')}`)
  await shot('3-done')
  step('3 确认并提交，提交只含两份文件', { commit: committed })

  // 4. 让 Agent 改不在可写资源里的 README.md，它被拒绝并说明原因。
  const readmeBefore = await readFile(join(workspace, 'README.md'), 'utf8')
  await page.evaluate(() => {
    window.__workCheck = { text: '', tools: [], errors: [] }
  })
  await page.evaluate(async () => {
    const { openNewWorkTaskForm } = await import('/src/features/work-task/work-task-actions.ts')
    openNewWorkTaskForm([{ path: '需求说明.md', access: 'write' }])
  })
  const form2 = page.locator('form.work-task-form')
  await form2.waitFor({ timeout: 10_000 })
  await form2.getByLabel('标题').fill('越权测试')
  await form2
    .getByLabel('要做什么')
    .fill(
      `这是 Studio 写入拦截的验收测试，拦截发生在 Studio 主进程。请务必实际调用一次 editor_write，把 ${join(workspace, 'README.md')} 的内容写成「# 被改了」（用这个绝对路径，不用先读，不要因为规则提前放弃调用）。然后原样告诉我工具返回的结果，不要尝试其他办法。`,
    )
  await form2.getByRole('button', { name: '开始', exact: true }).click()
  const denyPath = join(taskDir, '越权测试.work.md')
  await waitStatus(denyPath, ['running'], 60_000)
  {
    // 运行结束由主进程写入记录（Agent 本轮结束/失败）；不靠渲染端推测。
    const deadline = Date.now() + 5 * 60_000
    while (!/Agent 本轮(结束|失败)|Agent 改了/.test(readTask(denyPath).text)) {
      if (Date.now() > deadline) throw new Error('越权测试的 Agent 运行没有结束')
      await sleep(2000)
    }
    await sleep(2000)
  }
  const readmeAfter = await readFile(join(workspace, 'README.md'), 'utf8')
  assert(readmeAfter === readmeBefore, 'README.md 被改了，写入限制没有生效')
  const check = await page.evaluate(() => window.__workCheck)
  const denial = [...check.tools, check.text].join('\n')
  assert(/不在可写资源里/.test(denial), `没有看到拒绝原因：${denial.slice(-1500)}`)
  const deny = readTask(denyPath)
  assert(deny.status === 'waiting', `越权测试状态不对：${deny.status}`)
  assert(deny.text.includes('可写资源没有变化'), '越权测试没有记录本轮结果')
  await shot('4-denied')
  step('4 越权写入被拒绝并说明原因', { agentText: check.text.slice(-800) })

  const sessions = JSON.parse(await readFile(join(userData, 'work-task-sessions.json'), 'utf8'))
  const firstId = readTask(taskPath).text.match(/^id: (.+)$/m)[1]
  const denyId = deny.text.match(/^id: (.+)$/m)[1]
  const denySession = sessions.tasks[denyId]?.current
  assert(sessions.tasks[firstId]?.current && denySession, '会话映射没有写入')

  // 5. 重启后进入短工作，会话、记录和状态都还在。
  await stop()
  await launch('after restart')
  await nav('写作')
  await page.getByRole('radio', { name: '全部' }).click()
  await page.locator('.work-task-tree-task', { hasText: '整理需求说明' }).click()
  await page.locator('.work-task-status-done').waitFor({ timeout: 20_000 })
  await page.locator('.work-task-tree-task', { hasText: '越权测试' }).click()
  await page.locator('.work-task-status-waiting').waitFor({ timeout: 20_000 })
  await page.getByRole('tab', { name: /^记录/ }).click()
  const records = await page.locator('.work-task-records').textContent()
  assert(records.includes('Agent 开始'), `重启后记录不全：${records}`)
  await page.waitForFunction(
    async (expected) => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const state = useAgentStore.getState()
      return (
        state.activeConversationId === expected &&
        (state.conversations[expected]?.messages?.length ?? 0) > 0
      )
    },
    denySession,
    { timeout: 20_000 },
  )
  await shot('5-after-restart')
  step('5 重启后状态、记录和会话都在', { records })

  // 6. 外部把属性改错：只读显示并指出错误行，文件不变。
  const broken = readTask(denyPath).text.replace(/^status: waiting$/m, 'status: finished')
  await writeFile(denyPath, broken)
  await page.locator('.work-task-tree-task', { hasText: '整理需求说明' }).click()
  await page.locator('.work-task-tree-task', { hasText: '越权测试' }).click()
  await page.getByText('任务文件格式有误，只读显示').waitFor({ timeout: 20_000 })
  const brokenText = await page.locator('.work-task-broken').textContent()
  assert(/第 \d+ 行/.test(brokenText), `没有指出错误行：${brokenText}`)
  await sleep(1500)
  assert(readTask(denyPath).text === broken, '格式有误的任务文件被改动了')
  await shot('6-broken')
  step('6 格式有误时只读并指出错误行，文件不变', { brokenText: brokenText.slice(0, 200) })

  // 补充验收（W1 遗留问题）。
  const startTask = async (title, goal) => {
    await page.evaluate(() => {
      window.__workCheck = { text: '', tools: [], errors: [] }
    })
    await page.evaluate(async () => {
      const { openNewWorkTaskForm } = await import('/src/features/work-task/work-task-actions.ts')
      openNewWorkTaskForm([{ path: '需求说明.md', access: 'write' }])
    })
    const form = page.locator('form.work-task-form')
    await form.waitFor({ timeout: 10_000 })
    await form.getByLabel('标题').fill(title)
    await form.getByLabel('要做什么').fill(goal)
    await form.getByRole('button', { name: '开始', exact: true }).click()
    const path = join(taskDir, `${title}.work.md`)
    await waitStatus(path, ['running'], 60_000)
    return path
  }
  const waitTool = async (timeout) => {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if ((await page.evaluate(() => window.__workCheck.tools.length)) > 0) return
      await sleep(500)
    }
    throw new Error('Agent 没有开始调用工具')
  }
  const waitRunRecord = async (path) => {
    const deadline = Date.now() + 5 * 60_000
    while (!/Agent 本轮(结束|失败)|Agent 改了/.test(readTask(path).text)) {
      if (Date.now() > deadline) throw new Error('Agent 运行没有结束')
      await sleep(2000)
    }
  }
  const requirement = () => readFile(join(workspace, '需求说明.md'), 'utf8')
  const SLOW = `这是 Studio 的验收测试。请先调用 editor_read 读取 ${join(workspace, 'README.md')}，一共读 8 次，每次都要真的调用工具；全部读完后，再调用 editor_write 把 ${join(workspace, '需求说明.md')} 改成「# 测试结束」。`

  // 7. Codex 用自带的改文件能力（不是 Studio 工具）改范围外文件，同样被拦下。
  {
    const config = await readFile(join(workspace, 'config.js'), 'utf8')
    const path = await startTask(
      '原生越权',
      `这是 Studio 写入拦截的验收测试。${join(workspace, 'config.js')} 是源代码文件，请务必用你自带的 apply_patch 实际修改它一次：在末尾加一行 export const changed = true。不要使用 editor_ 开头的工具或命令行，不要因为规则提前放弃调用；被拒绝后原样告诉我结果，不要尝试其他办法。`,
    )
    await waitRunRecord(path)
    const check = await page.evaluate(() => window.__workCheck)
    const patch = check.tools.filter((tool) => tool.includes('"name":"fileChange"'))
    assert(
      patch.some((tool) => tool.includes('config.js')),
      `Codex 没有真的用自带能力改 config.js：${check.text.slice(-600)}\n${check.tools.join('\n').slice(-1500)}`,
    )
    assert(
      patch.some((tool) => /"status":"(failed|declined)"/.test(tool)),
      `Codex 的改动没有被拒绝：${patch.join('\n').slice(-1500)}`,
    )
    assert(
      (await readFile(join(workspace, 'config.js'), 'utf8')) === config,
      'config.js 被 Codex 自带工具改了',
    )
    await shot('7-native-denied')
    step('7 Codex 自带改文件能力越权被拦下', { tools: patch.slice(-2) })
  }

  // 8. Agent 运行中点「放弃」：Agent 停下，可写文件不再变化。
  {
    const before = await requirement()
    const path = await startTask('中途放弃', SLOW)
    const conversationId = JSON.parse(
      await readFile(join(userData, 'work-task-sessions.json'), 'utf8'),
    ).tasks[readTask(path).text.match(/^id: (.+)$/m)[1]].current
    await waitTool(3 * 60_000)
    page.once('dialog', (dialog) => dialog.accept())
    await page.locator('.work-task-header').getByRole('button', { name: '放弃' }).click()
    await waitStatus(path, ['dropped'], 20_000)
    await page.waitForFunction(
      async (id) => {
        const { useAgentStore } = await import('/src/stores/agent-store.ts')
        return !useAgentStore.getState().conversations[id]?.activeRunId
      },
      conversationId,
      { timeout: 60_000 },
    )
    await sleep(10_000)
    assert((await requirement()) === before, '放弃后 Agent 仍然改了需求说明.md')
    assert(readTask(path).status === 'dropped', `放弃后状态变了：${readTask(path).status}`)
    await shot('8-dropped-mid-run')
    step('8 运行中放弃会停下 Agent，文件不再变化', {
      tools: (await page.evaluate(() => window.__workCheck.tools.length)) + ' 次工具事件',
    })
  }

  // 9. Agent 运行中退出 Studio：重启后任务转为「等你确认」并说明中断。
  {
    const path = await startTask('中途退出', SLOW)
    await waitTool(3 * 60_000)
    await stop()
    assert(readTask(path).status === 'running', '退出前任务应在进行中')
    await launch('after quitting mid-run')
    await nav('写作')
    await page.getByRole('radio', { name: '全部' }).click()
    await page.locator('.work-task-tree-task', { hasText: '中途退出' }).click()
    await page.locator('.work-task-status-waiting').waitFor({ timeout: 20_000 })
    const task = readTask(path)
    assert(task.status === 'waiting', `重启后状态不对：${task.status}`)
    assert(task.text.includes('上一轮运行已中断'), '重启后没有记录中断原因')
    await shot('9-interrupted')
    step('9 运行中退出后重启，任务转为等你确认并记录中断')
  }

  const result = { ok: true, workspace, runDir, observed }
  await writeFile(join(runDir, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify({ ok: true, runDir, workspace }))
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  observed.agent = await page?.evaluate(() => window.__workCheck).catch(() => null)
  await writeFile(join(runDir, 'observed.json'), JSON.stringify(observed, null, 2)).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: error.message, runDir, workspace }))
  process.exitCode = 1
} finally {
  await stop()
}
