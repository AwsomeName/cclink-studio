#!/usr/bin/env node
import { openPanelCommand, sidebarEntry } from './sidebar-entry-lib.mjs'
// Isolated real Agent check and archived Markdown compatibility.
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'

import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-longterm-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(46500 + Math.floor(Math.random() * 1000))
const studio = createDevelopmentSmoke(import.meta.url, { requires: 'agent' })
const { runDir } = studio
const workspace = await mkdtemp(join(studio.home, '.cclink-studio-longterm-smoke-'))
let userData = join(runDir, 'user-data')
const writeSettings = async () => {
  await mkdir(userData, { recursive: true })
  await writeFile(
    join(userData, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        smoke: {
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
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace],
      componentSetupPageSeenVersion: 99,
      permissionMode: 'auto',
    }),
  )
}
await writeSettings()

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

await mkdir(join(workspace, '主板资料'))
await writeFile(
  join(workspace, '主板资料', 'BOM.md'),
  '# 主板 BOM\n\n| 位号 | 型号 |\n| --- | --- |\n| U1 | LT6911C |\n| U2 | RT8010 |\n| C1 | 10uF |\n',
)
await writeFile(
  join(workspace, '主板资料', '坐标.md'),
  '# 贴片坐标\n\n| 位号 | X | Y |\n| --- | --- | --- |\n| U1 | 36.2 | 11.1 |\n| C1 | 20.0 | 5.0 |\n',
)
git('init', '-q')
git('config', 'user.email', 'smoke@example.invalid')
git('config', 'user.name', 'Studio Smoke')
git('add', '-A')
git('commit', '-q', '-m', 'init')

let page

async function launch() {
  page = (await studio.launch(userData)).page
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

const stop = studio.stop

const id = randomUUID()
const archive = join(workspace, '主板周检.longterm.md')
const original =
  '---\ncclink: longterm/1\nid: ' +
  randomUUID() +
  '\ntitle: 主板周检\nduty: 核对 BOM.md 的位号是否都有坐标，报告缺失项。\nresources: [{path: 主板资料, access: read}]\nschedule: {kind: weekly, time: "09:00", weekdays: [1], timezone: UTC}\nrules: [逐项对照]\nscheduled_task: ' +
  id +
  '\ncreated: 2026-12-01\n---\n## 积累的经验\n\n注意漏项\n\n## 运行记录\n\n- 历史记录\n'
await writeFile(archive, original)
const inspect = () =>
  page.evaluate((root) => window.cclinkStudio.scheduledTasks.inspect(root), workspace)
const form = () => page.locator('.scheduled-task-tab:visible')
async function files() {
  if (!(await page.locator('.file-tree-shell').isVisible()))
    await (await sidebarEntry(page, '文件')).click()
  return page.locator('.file-tree-shell').getByText('主板周检.longterm.md', { exact: true })
}
try {
  await launch()
  const file = await files()
  await file.click()
  await page.locator('.ProseMirror:visible').filter({ hasText: '历史记录' }).waitFor()
  await file.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '打开对应的定时任务…' }).click()
  const instruction = await form().getByLabel('任务内容').inputValue()
  assert(/逐项对照/.test(instruction) && /注意漏项/.test(instruction), '缺少规则或经验')
  assert(
    (await form().getByLabel('文件或目录，每行一个（可留空）').inputValue()) === '主板资料/',
    '目录类型丢失',
  )
  const before = await inspect()
  assert(before.success && !before.tasks.length, '打开旧档不应登记')
  await shot('1-prefill')
  await form().getByRole('button', { name: '保存', exact: true }).click()
  await form().getByText('已保存 · 已暂停').waitFor()
  const [task] = (await inspect()).tasks
  assert(!task.activation.enabled && task.definition.id !== id, '应新建暂停任务')
  await form().getByRole('button', { name: '立即运行', exact: true }).click()
  const deadline = Date.now() + 480000
  let run
  while (Date.now() < deadline) {
    run = (
      await page.evaluate(
        ({ workspace, id }) => window.cclinkStudio.scheduledTasks.listRuns(workspace, id),
        { workspace, id: task.definition.id },
      )
    ).runs[0]
    if (run && !['queued', 'running'].includes(run.status)) break
    await sleep(2000)
  }
  assert(run?.status === 'completed' && run.artifact, '未产出检查报告')
  const report = await readFile(join(workspace, run.artifact.relativePath), 'utf8')
  assert(report.includes('结论：发现问题') && report.includes('U2'), '未报告 U2 缺坐标')
  assert((await readFile(archive, 'utf8')) === original, '执行改写了旧档')
  step('旧档只预填，保存后真实运行，报告进入定时任务账本')
  await stop()
  // An existing registration retains the same ID even in a fresh profile.
  const shared = join(workspace, '.cclink-studio', 'shared', 'scheduled-tasks')
  await mkdir(shared, { recursive: true })
  const { schedule, resources, outputPolicy } = task.definition
  const stored = {
    schemaVersion: 2,
    id,
    revision: 1,
    title: '原登记',
    schedule,
    resources,
    outputPolicy,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    instruction:
      '这是 CCLink Studio 周期值守「主板周检」（任务文件 主板周检.longterm.md）。\n' + instruction,
  }
  await writeFile(join(shared, id + '.json'), JSON.stringify(stored))
  userData = join(runDir, 'user-data-other-computer')
  await writeSettings()
  await launch()
  await (await files()).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '打开对应的定时任务…' }).click()
  await form().getByRole('heading', { name: '原登记' }).waitFor()
  await form().getByRole('button', { name: '删除', exact: true }).waitFor()
  await form().getByLabel('任务名称').fill('更新原登记')
  await form().getByRole('button', { name: '保存', exact: true }).click()
  await form().getByText('已保存 · 已暂停').waitFor()
  await openPanelCommand(page, '打开定时任务')
  await page.locator('.scheduled-task-sidebar-item', { hasText: '更新原登记' }).waitFor()
  const updated = (await inspect()).tasks.find((t) => t.definition.id === id)
  assert(
    !updated.activation.enabled &&
      updated.definition.source === 'shared' &&
      updated.definition.resources.some((r) => r.kind === 'directory' && r.path === '主板资料'),
    '来源、启用或目录发生变化',
  )
  assert((await readFile(archive, 'utf8')) === original, '编辑改写了旧档')
  step('已有登记可编辑，另一设备默认未启用，原件不变')
  const result = { ok: true, workspace, runDir, observed }
  await writeFile(join(runDir, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify({ ok: true, runDir, workspace }))
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  await writeFile(join(runDir, 'observed.json'), JSON.stringify(observed, null, 2)).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: error.message, runDir, workspace }))
  process.exitCode = 1
} finally {
  await stop()
}
