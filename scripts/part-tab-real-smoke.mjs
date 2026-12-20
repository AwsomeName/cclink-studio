#!/usr/bin/env node
// Real Electron acceptance for part Tab S1 (认出版本): isolated Studio, real main process.
// A workspace with three older 产品造型 versions is adopted as 「底座」 through the UI, the
// second version is confirmed as current, Studio is restarted, and the confirmed version must
// still be current. Finally a version folder is deleted on disk and the Tab must say so.
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await mkdtemp(join(tmpdir(), 'studio-part-tab-'))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(45500 + Math.floor(Math.random() * 1000))
const studio = createDevelopmentSmoke(import.meta.url)
const { runDir } = studio
const workspace = await mkdtemp(join(studio.home, '.cclink-studio-part-tab-smoke-'))
const userData = join(runDir, 'user-data')
await mkdir(userData)
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({ lastWorkspacePath: workspace, recentWorkspacePaths: [workspace] }),
)

const assert = (value, message) => {
  if (!value) throw new Error(message)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const observed = { steps: [] }
const step = (name, detail = {}) => observed.steps.push({ name, ...detail })

function boxStl(x, y, z) {
  const v = [
    [0, 0, 0],
    [x, 0, 0],
    [x, y, 0],
    [0, y, 0],
    [0, 0, z],
    [x, 0, z],
    [x, y, z],
    [0, y, z],
  ]
  const faces = [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 6],
    [4, 6, 7],
    [0, 1, 5],
    [0, 5, 4],
    [1, 2, 6],
    [1, 6, 5],
    [2, 3, 7],
    [2, 7, 6],
    [3, 0, 4],
    [3, 4, 7],
  ]
  const body = faces
    .map(
      (f) =>
        `facet normal 0 0 0\nouter loop\n${f.map((i) => `vertex ${v[i].join(' ')}`).join('\n')}\nendloop\nendfacet`,
    )
    .join('\n')
  return `solid box\n${body}\nendsolid box\n`
}

async function writeVersion({ parentId, generation, brief, size, createdAt }) {
  const id = randomUUID()
  const folder = join(workspace, '产品造型', id)
  await mkdir(folder, { recursive: true })
  await writeFile(
    join(folder, 'revision.json'),
    JSON.stringify(
      {
        kind: 'cad-script-revision',
        id,
        parentId,
        partName: '底座',
        generation,
        brief,
        codeHash: 'a'.repeat(64),
        base: null,
        engine: 'replicad 1.2.1',
        createdAt,
        measurements: {
          bounds: {
            min: { x: 0, y: 0, z: 0 },
            max: { x: size[0], y: size[1], z: size[2] },
            size: { x: size[0], y: size[1], z: size[2] },
          },
          volumeMm3: size[0] * size[1] * size[2],
          surfaceAreaMm2: 1,
          solidCount: 1,
          faceCount: 6,
          valid: true,
        },
      },
      null,
      2,
    ),
  )
  await writeFile(join(folder, 'model.stl'), boxStl(...size))
  return id
}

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
}

const stop = studio.stop

async function openPartChooser() {
  await page.evaluate(async (workspace) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    useTabStore.getState().openTab({
      type: 'part',
      title: '零件',
      icon: '◇',
      workspaceRef: { kind: 'local', path: workspace },
    })
  }, workspace)
}

try {
  const v1 = await writeVersion({
    parentId: null,
    generation: 1,
    brief: '直壁初版 60×40×20',
    size: [60, 40, 20],
    createdAt: '2026-11-28T08:00:00.000Z',
  })
  const v2 = await writeVersion({
    parentId: v1,
    generation: 2,
    brief: '加宽底面到 70 mm',
    size: [70, 40, 20],
    createdAt: '2026-11-29T08:00:00.000Z',
  })
  const v3 = await writeVersion({
    parentId: v2,
    generation: 3,
    brief: '试着加高到 28 mm',
    size: [70, 40, 28],
    createdAt: '2026-11-30T08:00:00.000Z',
  })

  await launch()
  await openPartChooser()
  const adopt = page.locator('.part-chooser-row').filter({ hasText: '3 个版本' })
  await adopt.waitFor({ timeout: 15_000 })
  assert((await adopt.locator('input').inputValue()) === '底座', '旧版本没有带出零件名「底座」')
  await page.screenshot({ path: join(runDir, '1-chooser.png') })
  step('chooser shows the old chain with its name')
  await adopt.getByRole('button', { name: '归为零件' }).click()

  await page.locator('.part-view').waitFor({ timeout: 15_000 })
  const labels = await page.locator('.part-version-label').allTextContents()
  assert(
    JSON.stringify(labels) === JSON.stringify(['底座·第3版', '底座·第2版', '底座·第1版']),
    `版本列表不对：${labels.join(', ')}`,
  )
  step('part tab lists versions newest first', { labels })
  await page.locator('.part-version').filter({ hasText: '底座·第2版' }).click()
  await page.getByRole('button', { name: '把第2版设为当前' }).click()
  await page
    .locator('.part-version.current')
    .filter({ hasText: '底座·第2版' })
    .waitFor({ timeout: 10_000 })
  await sleep(1500)
  await page.screenshot({ path: join(runDir, '2-current-set.png') })
  const partDir = join(workspace, '结构设计', '底座')
  const manifest = JSON.parse(await readFile(join(partDir, '零件.json'), 'utf8'))
  assert(manifest.currentVersionId === v2, '零件.json 没有记录第2版为当前')
  assert(manifest.legacy?.rootId === v1, '零件.json 没有记录旧版本链')
  step('current version confirmed and written', { manifest })

  await stop()
  await launch()
  const restoredTab = await page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    return useTabStore
      .getState()
      .tabs.filter((t) => t.type === 'part')
      .map((t) => ({ title: t.title, filePath: t.filePath }))
  })
  step('tabs after restart', { restoredTab })
  await openPartChooser()
  const listed = page.locator('.part-chooser-list button', { hasText: '底座' })
  if (
    !(await page
      .locator('.part-view')
      .isVisible()
      .catch(() => false))
  ) {
    await listed.waitFor({ timeout: 15_000 })
    await listed.click()
  }
  await page.locator('.part-view').waitFor({ timeout: 15_000 })
  await page
    .locator('.part-version.current')
    .filter({ hasText: '底座·第2版' })
    .waitFor({ timeout: 10_000 })
  const header = await page.locator('.part-header').textContent()
  assert(header.includes('当前：底座·第2版'), `重启后当前版本不对：${header}`)
  await sleep(1500)
  await page.screenshot({ path: join(runDir, '3-after-restart.png') })
  step('current survives restart', { header })

  await rm(join(workspace, '产品造型', v2), { recursive: true })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.locator('.part-issues').waitFor({ timeout: 10_000 })
  const issues = await page.locator('.part-issues').textContent()
  assert(issues.includes('当前版本') && issues.includes('不见了'), `删除后没有提示：${issues}`)
  assert(issues.includes('上一版'), `没有提示第3版的上一版不见了：${issues}`)
  const after = await page.locator('.part-version-label').allTextContents()
  assert(
    JSON.stringify(after) === JSON.stringify(['底座·第3版', '底座·第1版']),
    `删掉第2版后列表不对：${after.join(', ')}`,
  )
  await page.screenshot({ path: join(runDir, '4-deleted.png') })
  step('deleted version reported', { issues, after })

  const result = { ok: true, workspace, runDir, versions: [v1, v2, v3], observed }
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
