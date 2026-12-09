#!/usr/bin/env node
// Real-app acceptance for editor_mkdir / editor_move (docs/design/agent-file-move-tool-2026-12-07).
// Launches the built Studio with an isolated profile and a synthetic workspace, then lets the
// real default Agent backend organise files. Requires `electron-vite build` and a logged-in agent.
// Covers AC-1 (batch organise, zero loss), AC-2 (open tab follows), AC-3 (dirty refusal),
// AC-4 (no overwrite) and AC-6 (one batch confirmation without "always allow").
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, relative, resolve, basename, dirname } from 'node:path'
import { _electron as electron } from 'playwright-core'

const runDir = await mkdtemp(join(tmpdir(), 'studio-file-move-real-'))
const workspace = await mkdtemp(join(homedir(), '.cclink-file-move-smoke-'))
const userData = join(runDir, 'user-data')
await mkdir(userData)
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({
    lastWorkspacePath: workspace,
    recentWorkspacePaths: [workspace],
    componentSetupPageSeenVersion: 99,
    permissionMode: 'auto-except-destructive',
    // AC-3 needs a draft that stays unsaved while the agent runs.
    markdownAutoSave: false,
  }),
)

const production = join(workspace, '生产')
const seed = {
  '方案.md': '# 方案\n\n![示意](方案.assets/diagram.png)\n\n唯一标记 plan-0001\n',
  '方案.assets/diagram.png': 'png-bytes-0002',
  '说明.md': '# 说明\n\n唯一标记 notes-0003\n',
  'BOM_v1.xlsx': 'xlsx-bytes-0004',
  'BOM_v2.xlsx': 'xlsx-bytes-0005',
  '主板.SchDoc': 'schdoc-bytes-0006',
  '主板.PcbDoc': 'pcbdoc-bytes-0007',
  '电源.SchDoc': 'schdoc-bytes-0008',
  '规格书.pdf': 'pdf-bytes-0009',
  '测试报告.pdf': 'pdf-bytes-0010',
  '资料包_v1.zip': 'zip-bytes-0011',
  '资料包_v2.zip': 'zip-bytes-0012',
}
for (const [path, content] of Object.entries(seed)) {
  await mkdir(dirname(join(production, path)), { recursive: true })
  await writeFile(join(production, path), content)
}

async function walk(root) {
  const out = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const path = join(root, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(path)))
    else out.push(path)
  }
  return out
}
const hash = async (path) => createHash('sha256').update(await readFile(path)).digest('hex')
async function snapshot() {
  const map = new Map()
  for (const path of await walk(workspace)) map.set(relative(workspace, path), await hash(path))
  return map
}
const exists = (path) => stat(path).then(() => true, () => false)

let app
let page
const report = []
try {
  const before = await snapshot()
  const env = { ...process.env, CCLINK_STUDIO_TEST_USER_DATA_PATH: userData }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  app = await electron.launch({ args: [resolve('.')], env })
  page = await app.firstWindow()
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, workspace)
  // settings.json reopens the workspace; the file tree lives behind the "文件" navigation entry.
  await page.getByText('文件', { exact: true }).first().click()
  await page.locator('.file-tree-item').filter({ hasText: '生产' }).first().waitFor({ timeout: 30_000 })
  await page
    .locator('.app-topbar-agent-actions')
    .getByRole('button', { name: '新建项目会话', exact: true })
    .last()
    .click()
  await page.evaluate(() => {
    window.__moveCheck = { events: [], errors: [], complete: false }
    window.cclinkStudio.agent.onStreamEvent((event) => window.__moveCheck.events.push(event))
    window.cclinkStudio.agent.onError((error) =>
      window.__moveCheck.errors.push({ code: error.code, message: error.message }),
    )
    window.cclinkStudio.agent.onComplete(() => {
      window.__moveCheck.complete = true
    })
  })

  async function openFile(name) {
    const row = page.locator('.file-tree-item').filter({ hasText: name }).first()
    await row.waitFor({ timeout: 15_000 })
    await row.click()
    const editor = page.locator('.tiptap[contenteditable="true"]')
    await editor.waitFor({ timeout: 15_000 })
    return editor
  }
  async function expandProduction() {
    const row = page.locator('.file-tree-item').filter({ hasText: '生产' }).first()
    if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
  }

  /** Send one prompt and drive the run to completion; returns tool-related evidence. */
  async function ask(label, prompt, { approve = true, timeout = 300_000 } = {}) {
    await page.evaluate(() => {
      window.__moveCheck.events = []
      window.__moveCheck.errors = []
      window.__moveCheck.complete = false
    })
    await page.locator('[data-agent-landmark="composer"] textarea:visible').last().fill(prompt)
    await page.locator('[data-agent-action="send"]:visible').last().click()
    const cards = []
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      const state = await page.evaluate(() => ({
        complete: window.__moveCheck.complete,
        errors: window.__moveCheck.errors.length,
      }))
      if (state.complete || state.errors) break
      const card = page.locator('.tool-confirmation-card').last()
      if (await card.isVisible().catch(() => false)) {
        const text = await card.innerText()
        const buttons = await card.locator('button').allInnerTexts()
        cards.push({ text, buttons })
        await page.screenshot({ path: join(runDir, `${label}-confirmation-${cards.length}.png`) })
        await card
          .getByRole('button', { name: approve ? '允许' : '拒绝', exact: true })
          .click()
        await card.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {})
      }
      await page.waitForTimeout(1000)
    }
    const result = await page.evaluate(() => window.__moveCheck)
    assert.ok(result.complete || result.errors.length, `${label}: agent run did not finish`)
    const raw = JSON.stringify(result.events)
    const text = result.events
      .filter((event) => event.event?.type === 'text-delta')
      .map((event) => event.event.text)
      .join('')
    const toolNames = [...raw.matchAll(/editor_(move|mkdir|list|read|write)|"Bash"|"shell"|"exec_command"/g)].map(
      (match) => match[0],
    )
    const entry = { label, cards, errors: result.errors, toolNames: [...new Set(toolNames)], text }
    report.push(entry)
    await writeFile(join(runDir, `${label}-events.json`), JSON.stringify(result.events, null, 2))
    await page.screenshot({ path: join(runDir, `${label}.png`) })
    return { ...entry, raw }
  }

  // AC-2 preparation: keep 方案.md open and clean before the batch move.
  await expandProduction()
  await openFile('方案.md')

  // AC-1 + AC-6: batch organise with one confirmation card.
  const organise = await ask(
    'ac1-organise',
    '请把工作区里 生产/ 目录下的全部资料按类型归类到 生产/ 的子目录中（例如文档、BOM、原理图与PCB、规格与报告、压缩包），' +
      '保留所有版本和压缩包，不要删除、覆盖或新建任何文件，也不要写索引。直接执行，完成后简要列出移动结果。',
  )
  assert.deepEqual(organise.errors, [])
  assert.ok(organise.raw.includes('editor_move'), 'AC-1: agent should call editor_move')
  const after = await snapshot()
  const beforeHashes = [...before.values()].sort()
  const afterHashes = [...after.values()].sort()
  assert.deepEqual(afterHashes, beforeHashes, 'AC-1: every file survives with identical bytes')
  const rootFiles = (await readdir(production, { withFileTypes: true })).filter((e) => e.isFile())
  assert.equal(rootFiles.length, 0, `AC-1: 生产/ root should be organised, left ${rootFiles.map((e) => e.name)}`)
  const planPath = [...after.keys()].find((path) => basename(path) === '方案.md')
  assert.ok(planPath && planPath !== join('生产', '方案.md'), 'AC-1: 方案.md moved')
  assert.ok(
    await exists(join(workspace, dirname(planPath), '方案.assets', 'diagram.png')),
    'AC-1: 方案.assets moved with its document',
  )
  const confirmation = organise.cards.find((card) => card.text.includes('editor_move'))
  assert.ok(confirmation, 'AC-6: a batch confirmation card appeared for editor_move')
  assert.ok(!confirmation.buttons.some((label) => label.includes('始终允许')), 'AC-6: no always-allow')

  // AC-2: the open tab followed the move; saving writes to the new path only.
  const editor = page.locator('.tiptap[contenteditable="true"]')
  assert.ok((await editor.innerText()).includes('plan-0001'), 'AC-2: tab still shows 方案.md')
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' 跟随保存 follow-save')
  await page.keyboard.press('Meta+s')
  await page.waitForFunction(
    async (path) => {
      try {
        return (await window.cclinkStudio.fs.readTextDocument(path)).content.includes('follow-save')
      } catch {
        return false
      }
    },
    join(workspace, planPath),
    { timeout: 15_000 },
  )
  assert.equal(await exists(join(production, '方案.md')), false, 'AC-2: old path not recreated')

  // AC-3: unsaved draft refuses the move and leaves the file in place.
  const notesPath = [...after.keys()].find((path) => basename(path) === '说明.md')
  for (const folder of dirname(notesPath).split('/')) {
    const row = page.locator('.file-tree-item').filter({ hasText: folder }).first()
    await row.waitFor({ timeout: 15_000 })
    if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
  }
  await openFile('说明.md')
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' 未保存草稿 dirty-draft')
  const dirty = await ask(
    'ac3-dirty',
    `请把 ${notesPath} 重命名为同目录下的 说明_改名.md。只使用 Studio 的 editor_move 工具，若工具拒绝就停止并告诉我原因，不要用 shell。`,
  )
  assert.ok(await exists(join(workspace, notesPath)), 'AC-3: dirty file not moved')
  assert.equal(
    await exists(join(workspace, dirname(notesPath), '说明_改名.md')),
    false,
    'AC-3: no renamed copy',
  )
  assert.ok(dirty.raw.includes('EDITOR_SESSION_DIRTY'), 'AC-3: tool returned EDITOR_SESSION_DIRTY')
  await page.keyboard.press('Meta+s')

  // AC-4: an existing target is never overwritten.
  const bomPath = [...after.keys()].find((path) => basename(path) === 'BOM_v1.xlsx')
  const conflictDir = join(workspace, dirname(bomPath), '归档')
  await mkdir(conflictDir, { recursive: true })
  await writeFile(join(conflictDir, 'BOM_v1.xlsx'), 'existing-original-0099')
  const conflict = await ask(
    'ac4-conflict',
    `请把 ${bomPath} 移动到 ${join(dirname(bomPath), '归档', 'BOM_v1.xlsx')}。只使用 Studio 的 editor_move 工具；目标已存在时不要覆盖、不要改名，停止并告诉我。`,
  )
  assert.equal(
    await readFile(join(conflictDir, 'BOM_v1.xlsx'), 'utf8'),
    'existing-original-0099',
    'AC-4: target untouched',
  )
  assert.equal(await readFile(join(workspace, bomPath), 'utf8'), 'xlsx-bytes-0004', 'AC-4: source stays')
  assert.ok(conflict.raw.includes('EEXIST'), 'AC-4: tool returned EEXIST')

  await writeFile(join(runDir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(`PASS AC-1 AC-2 AC-3 AC-4 AC-6 in the real app\nARTIFACTS ${runDir}`)
} catch (error) {
  await writeFile(join(runDir, 'report.json'), JSON.stringify(report, null, 2)).catch(() => {})
  if (page) {
    await page.screenshot({ path: join(runDir, 'failure.png'), fullPage: true }).catch(() => {})
    await writeFile(join(runDir, 'failure.txt'), await page.locator('body').innerText().catch(() => ''))
  }
  console.error(`FAIL ${error.stack}\nARTIFACTS ${runDir}\nWORKSPACE ${workspace}`)
  process.exitCode = 1
} finally {
  await app?.close().catch(() => {})
  if (!process.exitCode) await rm(workspace, { recursive: true, force: true })
}
