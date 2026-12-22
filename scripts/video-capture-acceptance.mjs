// Opt-in only. Uses a temporary fixture and the configured Studio Agent.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { cp, readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { manual } from './smoke-pdf-sample.mjs'

export async function prepareCapture(workspace) {
  await cp(
    'scripts/fixtures/kicad-editing-regressions/unassigned.kicad_pcb',
    join(workspace, 'sample.kicad_pcb'),
  )
  await writeFile(join(workspace, 'manual.pdf'), manual())
  await cp('scripts/fixtures/part-edit/底座/model.stl', join(workspace, 'model.stl'))
}
export async function runCapture(page, workspace, output) {
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const open = async (name) => {
    await page.evaluate(async () =>
      (await import('/src/stores/ui-store.ts')).useUIStore.getState().showPanel('files'),
    )
    await page
      .locator('.file-tree-item.file')
      .filter({ hasText: name })
      .first()
      .click({ timeout: 12000 })
  }
  const board = page.getByTestId('board-canvas').first()
  await open('sample.kicad_pcb')
  await board.waitFor({ timeout: 20000 })
  await button('录屏').click()
  await button('1×').click()
  await button('开始录制').click()
  await button('停止录制').waitFor({ timeout: 15000 })
  const start = Date.now()
  const waitUntil = async (target) => {
    await page.waitForTimeout(Math.max(0, start + target * 1000 - Date.now()))
  }
  const log = (msg) => console.log(((Date.now() - start) / 1000).toFixed(1), msg)
  const composer = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
  await waitUntil(3)
  await composer.fill(
    '测试板 sample.kicad_pcb 已打开。请直接用 board_edit 把 C1 向右移动 12 毫米。只调用一次编辑，不保存，不操作其他文件。',
  )
  await waitUntil(6)
  await composer.press('Enter')
  log('sent')

  const bar = page.locator('.sch-review-bar').getByRole('button', { name: '全部保留' }).first()
  while (!(await bar.isVisible()) && Date.now() - start < 110000) {
    await page.evaluate(async () => {
      const store = (await import('/src/stores/agent-store.ts')).useAgentStore.getState()
      for (const r of store.pendingConfirmations) {
        await window.cclinkStudio.agent.resolveToolConfirmation(
          r.id,
          /(?:^|__)board_(?:read|edit)$/.test(r.toolName),
        )
        store.removePendingConfirmation(r.id)
      }
    })
    await page.waitForTimeout(1000)
  }
  assert(await bar.isVisible(), '未见改板审阅条')
  log('review')
  await page.waitForTimeout(4000)
  await bar.click()
  log('accepted')
  await waitUntil(115)
  await open('manual.pdf')
  log('pdf')
  await waitUntil(134)
  await open('sample.kicad_pcb')
  await board.waitFor({ timeout: 8000 })
  log('board')
  await waitUntil(153)
  await open('model.stl')
  await page.locator('.model-viewer-canvas canvas').first().waitFor({ timeout: 10000 })
  log('model')
  await waitUntil(173)
  await open('sample.kicad_pcb')
  await board.waitFor({ timeout: 5000 })
  await waitUntil(180.2)
  await button('停止录制').click()
  await button('剪成演示视频').waitFor({ timeout: 30000 })
  const state = await page.evaluate(() =>
    window.cclinkStudio.window.recording({ action: 'status' }),
  )
  assert.equal(state.phase, 'saved')
  const source = join(workspace, '录屏', state.fileName)
  const track = source.slice(0, -4) + '.studio-rec.jsonl'
  const marks = (await readFile(track, 'utf8'))
    .trim()
    .split('\n')
    .map((m) => JSON.parse(m))
  assert(
    marks.length >= 5 &&
      marks.every(
        (m) =>
          Object.keys(m).sort().join(',') === 'at,kind' && m.at >= 0 && m.at <= state.frames / 30,
      ),
  )
  await cp(source, join(output, state.fileName))
  await cp(track, join(output, state.fileName.slice(0, -4) + '.studio-rec.jsonl'))
  const video = JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-count_frames',
      '-show_streams',
      '-of',
      'json',
      source,
    ]),
  ).streams[0]
  console.log('frames', video.nb_read_frames, 'duration', video.duration, 'markers', marks.length)
  assert(Number(video.nb_read_frames) === state.frames && state.frames >= 5400)
  await button('剪成演示视频').click()
  const selected = page.locator('.video-recordings button[aria-pressed=true]')
  await selected.waitFor({ timeout: 10000 })
  assert((await selected.innerText()).includes(state.fileName))
  await page.getByRole('button', { name: /创建工程目录并进入工作台/ }).click()
  await page.locator('.video-frame video').waitFor({ timeout: 30000 })
  console.log('PASS capture to editor')
}
