import assert from 'node:assert/strict'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Opt-in exercise for kicad-board-routing-smoke.mjs --agent --live-view.
// The temporary board is blank. All design edits come from the actual local Agent.
export async function exerciseLiveBoard(page, path, runDir, focusMain) {
  const newBoard = process.argv.includes('--new-board')
  let original = newBoard ? null : await readFile(path, 'utf8')
  if (newBoard) await assert.rejects(readFile(path), { code: 'ENOENT' })
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('right')
    window.__pcb = {
      errors: [],
      events: [],
      done: false,
      visibility: [],
      tools: [],
      runs: [],
      text: '',
      backend: '',
    }
    document.addEventListener('visibilitychange', () =>
      window.__pcb.visibility.push([Date.now(), document.visibilityState]),
    )
    window.cclinkStudio.agent.onRunStatus((run) => {
      if (run.status === 'running')
        window.__pcb.runs.push({ protected: run.boardDesign === true, mode: run.permissionMode })
    })
    window.cclinkStudio.agent.onStreamEvent(({ event, runtimeBinding }) => {
      if (runtimeBinding?.kind) window.__pcb.backend = runtimeBinding.kind
      if (event?.type === 'tool' && event.action === 'start') window.__pcb.tools.push(event.name)
      if (event?.type === 'text-delta') window.__pcb.text += event.text
    })
    window.cclinkStudio.agent.onError((e) => window.__pcb.errors.push(e.message))
    window.cclinkStudio.agent.onComplete(() => (window.__pcb.done = true))
    window.cclinkStudio.eda.onOpenFileRequest((e) => {
      if (e.board) window.__pcb.events.push(e.board)
    })
  })
  const message =
    '请根据这个项目的原理图设计 PCB，做成 24 × 18 mm 的双层板，摆好元件，完成布线，地线用过孔接到底层并铺铜。'
  console.log(message)
  await page.locator('[data-agent-landmark="composer"] textarea:visible').last().fill(message)
  await page.locator('[data-agent-action="send"]:visible').last().click()
  const view = page.getByRole('button', { name: '查看 PCB', exact: true }).last()
  const editor = page.getByTestId('kicad-board-editor')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const deadline = Date.now() + 240_000
  const capture = process.argv.includes('--frames')
  if (capture) await mkdir(join(runDir, 'frames'), { recursive: true })
  let count = 0,
    started = false,
    last = '',
    motion = false,
    normalMotion = false,
    focused = false
  const placements = new Map()
  const revisions = new Set()
  while (Date.now() < deadline) {
    const check = await page.evaluate(() => window.__pcb)
    if (check.tools.length > count) {
      console.log('Agent tools', check.tools.slice(count))
      count = check.tools.length
    }
    assert.deepEqual(check.errors, [])
    const newest = check.events.at(-1)
    if (newest && newest.label !== last) {
      console.log(Date.now(), newest.phase, newest.revision, newest.label)
      last = newest.label
    }
    const permission = page.locator('.tool-confirmation-card').last()
    if (await permission.isVisible()) {
      assert.match(await permission.innerText(), /board_|电路板/)
      await permission.getByRole('button', { name: '允许', exact: true }).click()
    }
    assert(
      !check.events.some((e) => e.phase === 'waiting'),
      'ordinary design never waits for recording',
    )
    if (!started && newest) {
      assert.equal(check.events[0].phase, 'ready')
      if (newBoard) {
        assert(check.tools.includes('board_create'))
        original = await readFile(path, 'utf8')
        assert.doesNotMatch(original, /\((footprint|segment|via|zone|gr_rect)\s/)
      }
      await view.click({ timeout: 9000 })
      await editor.waitFor()
      assert.equal(await editor.getByTestId('board-start').count(), 0)
      await button('录屏').click()
      await focusMain()
      await button('开始录制').click()
      await button('停止录制').waitFor({ timeout: 12000 })
      await page.mouse.move(5, 5)
      started = true
    }
    if (started) {
      const shown = await page.evaluate(() => {
        const node = document.querySelector('[data-testid="kicad-board-editor"]')
        const slide = node?.querySelector('.pcb-slide')
        return (
          node && {
            position: slide?.getBoundingClientRect().x,
            painted: node.querySelector('canvas.pcb-base')?.dataset.paintedRevision,
            rev: node.dataset.revision,
            visible: node.checkVisibility() && node.clientWidth > 0,
            full: node.matches(':popover-open') && node.clientWidth >= innerWidth - 1,
            motion: !!node.querySelector('.pcb-live-delta'),
          }
        )
      })
      assert(shown?.visible, 'board editor is visible')
      if (focused) assert(shown.full, 'studio live board fills viewport')
      else normalMotion ||= shown.motion
      if (shown.position !== undefined) {
        const samples = placements.get(shown.rev) ?? new Set()
        samples.add(Math.round(shown.position))
        placements.set(shown.rev, samples)
      }
      motion ||= shown.motion
      if (shown.painted === shown.rev) revisions.add(Number(shown.rev))
      if (!focused && normalMotion && revisions.has(2)) {
        await editor.getByTestId('board-focus').click()
        await editor.getByRole('button', { name: '停止录制' }).waitFor({ timeout: 4000 })
        await page.mouse.move(5, 5)
        focused = true
      }
      if (capture)
        await page.screenshot({
          path: join(runDir, 'frames', Date.now() + '-' + shown.rev + '.jpg'),
          quality: 90,
        })
    }
    if (check.done) break
    await page.waitForTimeout(capture && started ? 55 : 200)
  }
  const check = await page.evaluate(() => window.__pcb)
  console.log('Agent', check.backend, check.runs, check.text.slice(-500))
  await writeFile(
    join(runDir, 'design.json'),
    JSON.stringify(
      {
        message,
        newBoard,
        backend: check.backend,
        runs: check.runs,
        tools: check.tools,
        changes: check.events.map(({ phase, revision, label }) => ({ phase, revision, label })),
        painted: [...revisions],
        unchanged: (await readFile(path, 'utf8')) === original,
      },
      null,
      2,
    ),
  )
  if (started) {
    const recording = await page.evaluate(() =>
      window.cclinkStudio.window.recording({ action: 'status' }),
    )
    console.log('Before stop', recording.phase, recording.elapsedMs, check.visibility)
    if (recording.phase === 'recording') await button('停止录制').click()
    await page.getByText('录屏已保存', { exact: true }).waitFor({ timeout: 30000 })
    const clip = await page.locator('.recording-path').innerText()
    assert(clip.startsWith(join(path, '..', '录屏') + '/') && clip.endsWith('.mp4'))
    await copyFile(clip, join(runDir, 'studio.mp4'))
    assert.equal(recording.phase, 'recording', 'recording lasted until drawing finished')
    await page.keyboard.press('Escape')
    await page.locator('.recording-popover').waitFor({ state: 'hidden' })
    assert(await editor.locator('.recording-slot').isVisible())
  }
  const checkScope = (state) => {
    assert.equal(state.backend, 'codex')
    assert(
      state.runs.length && state.runs.every((r) => r.protected),
      'all turns restricted by main',
    )
    const allowed = [
      'editor_list',
      'schematic_read',
      'board_read',
      'board_create',
      'board_update_from_schematic',
      'board_edit',
      'board_fill_zones',
    ]
    assert(
      state.tools.includes('board_edit') && state.tools.every((name) => allowed.includes(name)),
      JSON.stringify(state.tools),
    )
  }
  checkScope(check)
  assert(normalMotion && focused, 'normal view animated before focus')
  assert(started && check.done, 'agent reached and finished live drawing')
  const applied = check.events.filter((e) => e.phase === 'applied')
  assert(applied.length >= 8, 'distinct geometry edits')
  assert(
    applied.every((e) => revisions.has(e.revision)),
    'every applied revision visible',
  )
  assert(
    [...placements.values()].some((s) => s.size > 1),
    'a component visibly moved across frames',
  )
  assert(motion, 'geometry animation on actual board')
  await page.screenshot({ path: join(runDir, 'focused.png') })
  await editor.getByTestId('board-canvas').hover({ force: true })
  await page.mouse.wheel(0, -160)
  await editor.getByRole('button', { name: '恢复跟随' }).click()
  await page.keyboard.press('Escape')
  await editor.locator('.sch-review-bar').waitFor()
  await page.locator('.status-bar .recording-trigger').waitFor()
  assert.equal(await page.locator('.recording-root').count(), 1)
  assert.equal(await readFile(path, 'utf8'), original)
  const snapshot = await page.evaluate((p) => window.cclinkStudio.eda.checkDocumentDisk(p), path)
  assert(snapshot.dirty && snapshot.review?.origin === 'agent')
  for (const pattern of [/\(footprint /, /\(segment\s/, /\(via\s/, /\(filled_polygon\s/])
    assert.match(snapshot.text, pattern)
  await page.screenshot({ path: join(runDir, 'review.png') })
  const followup = '继续，把 R1 向右移 0.2 毫米。'
  await page.evaluate(() => {
    window.__pcb.done = false
    window.__pcb.text = ''
  })
  await page.locator('[data-agent-landmark="composer"] textarea:visible').last().fill(followup)
  await page.locator('[data-agent-action="send"]:visible').last().click()
  await page.waitForFunction(() => window.__pcb.done || window.__pcb.errors.length, null, {
    timeout: 120000,
  })
  const next = await page.evaluate(() => window.__pcb)
  console.log('Follow-up', next.runs, next.tools.slice(check.tools.length), next.text.slice(-240))
  assert.deepEqual(next.errors, [])
  assert(next.runs.length > check.runs.length)
  checkScope(next)
  assert(
    next.events
      .slice(check.events.length)
      .some((e) => e.phase === 'applied' && e.label.includes('R1')),
  )
  assert.equal(await readFile(path, 'utf8'), original)
  await writeFile(
    join(runDir, 'continue.json'),
    JSON.stringify(
      {
        followup,
        runs: next.runs,
        tools: next.tools.slice(check.tools.length),
        steps: next.events.slice(check.events.length).map((e) => e.label),
      },
      null,
      2,
    ),
  )
  await editor.getByRole('button', { name: '全部撤销' }).click()
  await editor.locator('.sch-review-bar').waitFor({ state: 'hidden' })
  const reverted = await page.evaluate((p) => window.cclinkStudio.eda.checkDocumentDisk(p), path)
  assert.equal(reverted.text, original)
  console.log('PASS visible revisions', Array.from(revisions))
}
