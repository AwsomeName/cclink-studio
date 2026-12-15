#!/usr/bin/env node
// Actual Electron + real user-supplied Altium files. Never adds fixtures to the repository.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { openSync, closeSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createSmokeRuntime } from './smoke-runtime.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR ??= `/tmp/cclink-altium-acceptance-${Date.now()}`
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39876'
const { rootDir, runDir, logFile, rendererOrigin } = createSmokeRuntime(import.meta.url)
const workspacePath = resolve(
  process.argv.slice(2).find((arg) => arg !== '--') || join(rootDir, '生产/20260210_pcb_原理图'),
)
const names = [
  'power_audio.SchDoc',
  'type-c_in_mipi_out.SchDoc',
  'MCU.schdoc',
  'LCD.PcbDoc',
  'TYPEC_DP_TO_MIPI_V2_0.PrjPcb',
]
const hashes = async () =>
  Object.fromEntries(
    await Promise.all(
      names.map(async (name) => [
        name,
        createHash('sha256')
          .update(await readFile(join(workspacePath, name)))
          .digest('hex'),
      ]),
    ),
  )
const before = await hashes()
await mkdir(runDir, { recursive: true })
await mkdir(join(rootDir, '.cache'), { recursive: true })
const corruptWorkspace = await mkdtemp(join(rootDir, '.cache', 'altium-smoke-'))
await writeFile(join(corruptWorkspace, 'broken.SchDoc'), 'not an Altium document')
// A same-named CFB copy with an unused trailing sector still renders, but has a new revision.
await writeFile(
  join(corruptWorkspace, names[0]),
  Buffer.concat([await readFile(join(workspacePath, names[0])), Buffer.alloc(512)]),
)
let child, browser
const results = []
const errors = []
const wheelErrors = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(predicate, label, timeout = 45_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await predicate()
    if (value) return value
    await sleep(250)
  }
  throw new Error(`Timeout: ${label}`)
}
async function openWorkspace(page, path) {
  const opened = await page.evaluate(async (path) => {
    // Use the normal main-owned recent-workspace registry, not renderer-supplied authority.
    await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    return openWorkspaceRef({ kind: 'local', path })
  }, path)
  assert(opened, 'workspace opened')
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('hidden')
    useUIStore.getState().showPanel('files')
  })
}
async function waitDrawing(page, name) {
  await page
    .locator('[data-testid="altium-drawing"]')
    .filter({ hasText: name })
    .waitFor({ timeout: 20_000 })
  await waitFor(
    () =>
      page
        .locator('.altium-stage > img')
        .evaluateAll((images) => images.some((img) => img.complete && img.naturalWidth > 0)),
    `render ${name}`,
  )
}
async function capture(page, name) {
  await page.screenshot({ path: join(runDir, `${name}.png`) })
}

try {
  await mkdir(join(runDir, 'user-data'), { recursive: true })
  await writeFile(
    join(runDir, 'user-data', 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: Object.fromEntries(
        [workspacePath, corruptWorkspace].map((path, index) => [
          String(index),
          {
            workspaceKey: path,
            workspacePath: path,
            ownerKey: null,
            updatedAt: Date.now(),
            storage: 'fallback',
            projectId: null,
          },
        ]),
      ),
    }),
  )
  await writeFile(
    join(runDir, 'user-data', 'settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspacePath,
      recentWorkspacePaths: [workspacePath, corruptWorkspace],
      componentSetupPageSeenVersion: 2,
    }),
  )
  const fd = openSync(logFile, 'w')
  child = spawn('bash', ['scripts/dev.sh'], {
    cwd: rootDir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: join(runDir, 'user-data'),
      CCLINK_STUDIO_RENDERER_PORT: process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT,
    },
    detached: true,
    stdio: ['ignore', fd, fd],
  })
  closeSync(fd)
  const port = await waitFor(
    async () => {
      const log = await readFile(logFile, 'utf8').catch(() => '')
      return (
        log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1] ||
        log.match(/\[CCLink Studio\] CDP .*?:\s*(\d+)/)?.[1]
      )
    },
    'Electron CDP',
    90_000,
  )
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  const page = await waitFor(
    () =>
      browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => p.url().startsWith(`${rendererOrigin}/`)),
    'renderer',
  )
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.text().includes('Unable to preventDefault inside passive'))
      wheelErrors.push(message.text())
  })
  await page.setViewportSize({ width: 1560, height: 1000 })
  await page.waitForSelector('.main-window')
  await waitFor(
    () =>
      page.evaluate(async () => {
        const { useFsStore } = await import('/src/stores/fs-store.ts')
        return !useFsStore.getState().loading && !useFsStore.getState().switchingPath
      }),
    'initial workspace',
  )
  await openWorkspace(page, workspacePath)

  for (const name of names.slice(0, 4)) {
    await page.locator('.file-tree-item.file').filter({ hasText: name }).click()
    await waitDrawing(page, name)
    assert.equal(await page.getByRole('region', { name: '当前内容版面' }).count(), 0)
    const toolbarBox = await page.getByRole('toolbar', { name: '图纸工具栏' }).boundingBox()
    assert.equal(Math.round(toolbarBox.height), 40)
    const statusBox = await page.locator('.cv-statusbar').boundingBox()
    assert.equal(Math.round(statusBox.height), 24)
    const result = await page.evaluate(
      (path) => window.cclinkStudio.fs.renderFile(path),
      join(workspacePath, name),
    )
    assert.equal(result.kind, 'altium-drawing')
    const svg = Buffer.from(result.content, 'base64').toString()
    assert(svg.includes('<svg'))
    assert(!svg.includes('<script'))
    if (name === 'power_audio.SchDoc') {
      for (const label of ['CS4344', 'PAM8404', 'U9', 'U5'])
        assert(svg.includes(label), `power label ${label}`)
      assert.equal(result.guide, 'cs4344-audio-v1')
    } else {
      assert.equal(result.guide, undefined)
    }
    if (name === 'LCD.PcbDoc') {
      assert(result.layers.includes('TOP') && result.layers.includes('BOTTOM'))
      assert.equal(result.counts.find((entry) => entry.label === '走线').value, 3811)
      assert.equal(result.counts.find((entry) => entry.label === '焊盘').value, 559)
      for (const dimension of ['16.76', '9.91', '46.09', '19.95'])
        assert(svg.includes(`>${dimension}</text>`), `linear dimension ${dimension}`)
      assert(!svg.includes('>10mil</text>'), 'TEXTFORMAT is not the measured dimension')
      assert(!result.layers.includes('MIDLAYER2') && !result.layers.includes('PLANE1'))
    }
    await capture(page, name)
    if (name === 'power_audio.SchDoc') {
      const panel = page.getByRole('region', { name: 'U9 原图导读' })
      for (const [side, cap, net, input, pins] of [
        ['左', 'C83', 'AUDIO_L_O', 'INL+（20 脚）', '3、4'],
        ['右', 'C82', 'AUDIO_R_O', 'INR+（16 脚）', '1、2'],
      ]) {
        await page.getByRole('button', { name: '在原图选中 U9' }).click()
        await panel
          .getByLabel('问 U9')
          .fill(side === '左' ? '声音接下来去了哪里？' : '右声道去了哪里？')
        await panel.getByLabel('问 U9').press('Enter')
        await panel.getByText(side + '声道先到电容 ' + cap).waitFor()
        if (side === '左') await capture(page, 'U9-first-hop')
        await panel.getByRole('button', { name: '越过电容，看下一段' }).click()
        await page.getByRole('button', { name: '在原图跟随同名网络' }).click()
        assert((await panel.innerText()).includes(input))
        if (side === '左') await capture(page, 'U9-U5-input')
        await panel.getByRole('button', { name: '上一步' }).click()
        assert((await panel.locator('strong').innerText()).includes(net))
        await panel.getByRole('button', { name: '跳到 U5 旁的同名标签' }).click()
        await panel.getByRole('button', { name: '看 U5 的一对输出' }).click()
        await panel.getByRole('button', { name: '跟到板上接口 J9' }).click()
        await panel.getByText('到达 J9 的 ' + pins + ' 脚').waitFor()
        await capture(page, 'U9-J9-' + (side === '左' ? 'left' : 'right'))
        await panel.getByRole('button', { name: '结束导读' }).click()
      }
      await page.getByRole('button', { name: '定位 U9 · 带我读图' }).click()
      const viewOptionsBtn = page.getByRole('button', { name: '视图选项', exact: true })
      await viewOptionsBtn.click()
      await page.getByRole('dialog', { name: '视图选项' }).waitFor()
      await page.getByLabel('缩放灵敏度', { exact: true }).waitFor()
      await page.getByLabel(/标出重叠文字（\d+ 处）/).waitFor()
      await page.getByLabel('显示隐藏文字', { exact: true }).check()
      assert(await viewOptionsBtn.evaluate((el) => el.classList.contains('has-active-option')))
      await panel.waitFor({ state: 'detached' })
      await waitFor(
        () => page.getByLabel('显示隐藏文字', { exact: true }).isEnabled(),
        'hidden text',
      )
      await waitDrawing(page, name)
      const src = await page.locator('.altium-stage > img').getAttribute('src')
      const hiddenSvg = Buffer.from(src.split(',')[1], 'base64').toString()
      assert(hiddenSvg.includes('U6') && hiddenSvg.includes('EA3059C'))
      await capture(page, 'power-hidden-text')
      await page.getByLabel('显示隐藏文字', { exact: true }).uncheck()
      await waitFor(
        () => page.getByLabel('显示隐藏文字', { exact: true }).isEnabled(),
        'normal text',
      )
      assert(!(await viewOptionsBtn.evaluate((el) => el.classList.contains('has-active-option'))))
      await page.keyboard.press('Escape')
      await page.getByRole('dialog', { name: '视图选项' }).waitFor({ state: 'detached' })
      assert.equal(
        await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
        '视图选项',
      )
      await viewOptionsBtn.click()
      await page.getByRole('dialog', { name: '视图选项' }).waitFor()
      const stageBox = await page.locator('.altium-stage').boundingBox()
      await page.mouse.click(stageBox.x + 24, stageBox.y + 24)
      await page.getByRole('dialog', { name: '视图选项' }).waitFor({ state: 'detached' })
      assert.equal(
        await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
        '视图选项',
      )
    }
    if (name === 'type-c_in_mipi_out.SchDoc') {
      // Tidying moves text but never litters the sheet with marks unless asked.
      const marks = page.locator('.altium-overlap-mark')
      await page.getByRole('button', { name: '整理文字（只读）', exact: true }).click()
      await page.getByText(/^已挪开 \d+ 段文字/).waitFor()
      assert.equal(await marks.count(), 0)
      await capture(page, 'type-c-tidied')
      await page.getByRole('button', { name: '视图选项', exact: true }).click()
      await page.getByLabel(/标出重叠文字（\d+ 处）/).check()
      await page.keyboard.press('Escape')
      assert((await marks.count()) > 0)
      assert.equal(await marks.locator('text').count(), 0)
      await capture(page, 'type-c-tidied-marked')
      await marks.first().click()
      await page.getByRole('region', { name: '重叠文字逐项展开' }).waitFor()
      await page.getByRole('button', { name: '关闭', exact: true }).click()
      await page.getByRole('button', { name: '视图选项', exact: true }).click()
      await page.getByLabel(/标出重叠文字（\d+ 处）/).uncheck()
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: '看原图排版', exact: true }).click()
      // Opening an overlap zooms in on it.
      await page.getByRole('button', { name: '适合窗口', exact: true }).click()
    }
    await page.getByRole('button', { name: '放大图纸', exact: true }).click()
    assert.equal(await page.getByLabel('图纸缩放', { exact: true }).textContent(), '125%')
    await page.getByRole('button', { name: '适合窗口', exact: true }).click()
    assert.equal(await page.getByLabel('图纸缩放', { exact: true }).textContent(), '100%')
    results.push({ file: name, counts: result.counts, warnings: result.warnings, rendered: true })
    console.log(`PASS ${name}: actual file tree → parser worker → rendered image`)
  }

  const layerSelect = page.getByLabel('PCB 层', { exact: true })
  const allSource = await page.locator('.altium-stage > img').getAttribute('src')
  for (const layer of ['TOP', 'BOTTOM', 'MID2']) {
    if (!(await layerSelect.locator(`option[value="${layer}"]`).count())) continue
    await layerSelect.selectOption(layer)
    await waitDrawing(page, 'LCD.PcbDoc')
    await waitFor(() => layerSelect.isEnabled(), 'layer load')
    assert.notEqual(await page.locator('.altium-stage > img').getAttribute('src'), allSource)
    await capture(page, `LCD-${layer}`)
  }
  const stage = page.locator('.altium-stage')
  const bounds = await stage.boundingBox()
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width / 2 + 80, bounds.y + bounds.height / 2 + 40)
  await page.mouse.up()
  assert(
    (await page.locator('.altium-stage > img').getAttribute('style')).includes(
      'translate(80px, 40px)',
    ),
  )
  await page.getByRole('button', { name: '适合窗口', exact: true }).click()
  await page.setViewportSize({ width: 720, height: 900 })
  await waitFor(async () => {
    const box = await page.locator('[data-testid="altium-drawing"]').boundingBox()
    return box && box.width < 560
  }, 'narrow container < 560px')
  const narrowToolbar = await page.getByRole('toolbar', { name: '图纸工具栏' }).boundingBox()
  assert.equal(Math.round(narrowToolbar.height), 40)
  assert.equal(await page.locator('.cv-statusbar').isVisible(), false)
  await page.getByRole('button', { name: '视图选项', exact: true }).click()
  const narrowDialog = page.getByRole('dialog', { name: '视图选项' })
  await narrowDialog.waitFor()
  await narrowDialog.getByRole('button', { name: '重新加载' }).waitFor()
  await narrowDialog.getByRole('button', { name: '系统打开' }).waitFor()
  await capture(page, 'LCD-narrow-menu')
  await page.keyboard.press('Escape')
  await narrowDialog.waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 1560, height: 1000 })
  console.log('PASS PCB layer switching, zoom, pan, fit and narrow single-line degradation')

  await page.locator('.file-tree-item.file').filter({ hasText: names[4] }).click()
  await page.getByTestId('altium-project').waitFor()
  assert.equal(await page.locator('.altium-project-document button:enabled').count(), 4)
  assert.equal(await page.locator('.altium-project-document button:disabled').count(), 2)
  await capture(page, 'project')
  await page
    .locator('.altium-project-document')
    .filter({ hasText: 'power_audio.SchDoc' })
    .getByRole('button')
    .click()
  await waitDrawing(page, 'power_audio.SchDoc')
  const audioStage = await page.locator('.altium-stage').boundingBox()
  await page.mouse.move(
    audioStage.x + audioStage.width * 0.3,
    audioStage.y + audioStage.height * 0.62,
  )
  for (let i = 0; i < 8; i++) {
    await page.mouse.wheel(0, -100)
    await sleep(30)
  }
  await capture(page, 'power-audio-detail')
  const zoomBeforeHorizontalWheel = await page.getByLabel('图纸缩放', { exact: true }).textContent()
  await page.mouse.wheel(100, 0)
  await sleep(100)
  assert.equal(
    await page.getByLabel('图纸缩放', { exact: true }).textContent(),
    zoomBeforeHorizontalWheel,
  )
  assert.deepEqual(wheelErrors, [])
  console.log('PASS project navigation and explicit missing references')

  // Reproduce changing a render option followed immediately by rapid file switching.
  await page.getByRole('button', { name: '视图选项', exact: true }).click()
  await page.getByLabel('显示隐藏文字', { exact: true }).check()
  for (const name of names.slice(1, 4)) {
    await page.locator('.file-tree-item.file').filter({ hasText: name }).click()
  }
  await waitDrawing(page, 'LCD.PcbDoc')
  for (const name of names.slice(0, 4)) {
    await page.locator('.file-tree-item.file').filter({ hasText: name }).click()
    await waitDrawing(page, name)
    assert.equal(await page.getByRole('region', { name: '当前内容版面' }).count(), 0)
    const toolbarBox = await page.getByRole('toolbar', { name: '图纸工具栏' }).boundingBox()
    assert.equal(Math.round(toolbarBox.height), 40)
    const statusBox = await page.locator('.cv-statusbar').boundingBox()
    assert.equal(Math.round(statusBox.height), 24)
  }
  console.log('PASS rapid file switching after changing render options')

  const writes = await page.evaluate(
    async (path) => {
      const outcomes = []
      for (const action of [
        () => window.cclinkStudio.fs.readTextDocument(path),
        () => window.cclinkStudio.fs.writeFile(path, 'bad'),
        () =>
          window.cclinkStudio.fs.saveTextDocument({ filePath: path, content: 'bad', force: true }),
      ]) {
        try {
          await action()
          outcomes.push('unexpected success')
        } catch (error) {
          outcomes.push(String(error))
        }
      }
      return outcomes
    },
    join(workspacePath, names[0]),
  )
  assert(writes.every((message) => message.includes('ALTIUM_READ_ONLY')))
  console.log('PASS stale text-editor read/save paths rejected')

  await openWorkspace(page, corruptWorkspace)
  await page.locator('.file-tree-item.file').filter({ hasText: 'broken.SchDoc' }).click()
  await page.getByText('无法预览文件', { exact: true }).waitFor()
  assert.equal(await page.locator('.altium-stage > img').count(), 0)
  await capture(page, 'corrupt-fallback')
  await page.locator('.file-tree-item.file').filter({ hasText: names[0] }).click()
  await waitDrawing(page, names[0])
  assert.equal(await page.getByRole('button', { name: '在原图选中 U9' }).count(), 0)
  await openWorkspace(page, workspacePath)
  await page.locator('.file-tree-item.file').filter({ hasText: names[0] }).click()
  await waitDrawing(page, names[0])

  // Restore default hidden-text option before closing tabs so cold-open part locate runs in default mode.
  await page.getByRole('button', { name: '视图选项', exact: true }).click()
  await page.getByRole('dialog', { name: '视图选项' }).waitFor()
  const hiddenToggle = page.getByLabel('显示隐藏文字', { exact: true })
  if (await hiddenToggle.isChecked()) {
    await hiddenToggle.uncheck()
    await waitFor(() => hiddenToggle.isEnabled(), 'restore default hidden text')
    await waitDrawing(page, names[0])
  }
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: '视图选项' }).waitFor({ state: 'detached' })

  // Inject an Agent message with real designators + counterexamples while only the folder is mounted.
  await page.evaluate(async (folderPath) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    for (const tab of [...useTabStore.getState().tabs]) {
      if (tab.type === 'file-preview') useTabStore.getState().closeTab(tab.id)
    }
    useUIStore.getState().setAgentPanelMode('right', 'user')
    const agent = useAgentStore.getState()
    agent.addMountedResource({
      id: 'smoke-mounted-altium-folder',
      kind: 'folder',
      label: '20260210_pcb_原理图',
      detail: folderPath,
      ref: { type: 'folder', path: folderPath },
    })
    agent.addUserMessage('请梳理电源与音频支路的关键元件')
    const runId = agent.beginRun()
    agent.startStreamingMessage('smoke-part-links-reply', undefined, runId)
    agent.appendStreamDelta(
      [
        '电源芯片 U6、分压电阻 `R35`、音频通道 R49 与网络 `PMIC_10W` 如下：',
        '',
        '| 支路 | 电感 | 输出 |',
        '| --- | --- | --- |',
        '| 第一路：LX1、FB1 | 右下 LW2 | 3.3V |',
        '',
        '引脚 EN1、VIN3、GND1 不作为元件链接。',
      ].join('\n'),
    )
    agent.finishStreamingMessage(undefined, runId)
  }, workspacePath)

  for (const designator of ['U6', 'R35', 'R49', 'LW2']) {
    await page
      .locator(`.conversation-markdown-part-link[data-part-designator="${designator}"]`)
      .waitFor({ timeout: 20_000 })
  }
  const renderedLinkDesignators = await page
    .locator('.conversation-markdown-part-link')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-part-designator')))
  for (const forbidden of ['LX1', 'FB1', 'EN1', 'VIN3', 'GND1', 'PMIC_10W', '3.3V']) {
    assert(
      !renderedLinkDesignators.includes(forbidden),
      `counterexample ${forbidden} must not render as a part link`,
    )
  }

  // Cold-open power_audio.SchDoc by clicking LW2 inside the Markdown table.
  await page.locator('.conversation-markdown-part-link[data-part-designator="LW2"]').click()
  await waitDrawing(page, 'power_audio.SchDoc')
  await page
    .locator('[data-testid="altium-part-highlight-layer"] [data-highlighted-designator="LW2"]')
    .waitFor()
  await page.getByTestId('altium-part-callout').filter({ hasText: 'LW2' }).waitFor()
  const lw2Labels = await page
    .locator('.altium-hl-label-box')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-label-text')))
  assert.deepEqual(lw2Labels.sort(), ['1.5uH', 'LW2'])
  const lw2Zoom = Number.parseInt(
    (await page.getByLabel('图纸缩放', { exact: true }).textContent()) ?? '0',
    10,
  )
  assert(lw2Zoom >= 160, `expected adaptive zoom >= 160%, got ${lw2Zoom}%`)
  await page.locator('.altium-stage[data-locating]').waitFor({ state: 'detached' })
  const centerDelta = await page.evaluate(() => {
    const stageEl = document.querySelector('.altium-stage')
    const boxes = [...document.querySelectorAll('.altium-hl-symbol-box, .altium-hl-label-box')].map(
      (el) => el.getBoundingClientRect(),
    )
    const sr = stageEl.getBoundingClientRect()
    const left = Math.min(...boxes.map((b) => b.left))
    const right = Math.max(...boxes.map((b) => b.right))
    const top = Math.min(...boxes.map((b) => b.top))
    const bottom = Math.max(...boxes.map((b) => b.bottom))
    return Math.hypot(
      (left + right) / 2 - (sr.left + sr.right) / 2,
      (top + bottom) / 2 - (sr.top + sr.bottom) / 2,
    )
  })
  assert(centerDelta < 24, `expected LW2 focus box centered in stage, delta=${centerDelta}`)
  const screenStrokeWidth = await page
    .locator('.altium-hl-symbol-box')
    .evaluate(
      (el) =>
        parseFloat(getComputedStyle(el).strokeWidth) *
        new DOMMatrix(getComputedStyle(el.ownerSVGElement).transform).a,
    )
  assert(screenStrokeWidth <= 2.5, `symbol stroke obscures LW2 at ${lw2Zoom}% zoom`)
  await page.locator('.altium-hl-pulse-ring').waitFor({ state: 'detached' })
  await capture(page, 'part-link-lw2')

  // Same-sheet locate on U6 (hidden source labels -> floating L3 callout shows U6 · EA3059C).
  await page.locator('.conversation-markdown-part-link[data-part-designator="U6"]').click()
  await page
    .locator('[data-testid="altium-part-highlight-layer"] [data-highlighted-designator="U6"]')
    .waitFor()
  const u6CalloutText = await page.getByTestId('altium-part-callout').innerText()
  assert(
    u6CalloutText.includes('U6') && u6CalloutText.includes('EA3059C'),
    `U6 callout: ${u6CalloutText}`,
  )

  // Cross-document candidate R49 (present in power_audio.SchDoc and LCD.PcbDoc) -> switch to PCB -> Esc clear.
  await page.locator('.conversation-markdown-part-link[data-part-designator="R49"]').click()
  await page
    .locator('[data-testid="altium-part-highlight-layer"] [data-highlighted-designator="R49"]')
    .waitFor()
  await page.locator('.altium-callout-switch').filter({ hasText: 'LCD.PcbDoc' }).click()
  await waitDrawing(page, 'LCD.PcbDoc')
  await page
    .locator('[data-testid="altium-part-highlight-layer"] [data-highlighted-designator="R49"]')
    .waitFor()
  await page.keyboard.press('Escape')
  await page.getByTestId('altium-part-callout').waitFor({ state: 'detached' })
  await page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    for (const tab of useTabStore.getState().tabs) {
      if (tab.type === 'file-preview') useTabStore.getState().closeTab(tab.id)
    }
    useAgentStore.getState().removeMountedResource('smoke-mounted-altium-folder')
  })
  await page.locator('.conversation-markdown-part-link').first().waitFor({ state: 'detached' })
  await page.getByText('右下 LW2', { exact: true }).waitFor()
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('hidden')
  })
  console.log(
    'PASS conversation part links cold-open, adaptive center, 3-layer highlight and PCB switch',
  )
  assert.deepEqual(await hashes(), before)
  assert.deepEqual(errors, [])
  await writeFile(
    join(runDir, 'acceptance.json'),
    JSON.stringify(
      {
        workspacePath,
        hashes: before,
        results,
        checks: [
          'file-tree',
          'u9-two-channel-walkthrough-to-j9',
          'guide-revision-gate',
          'rendered-images',
          'layer-switch',
          'zoom-pan-fit',
          'project-links',
          'read-only',
          'corrupt-fallback',
          'workspace-return',
          'rapid-file-switching',
          'wheel-without-passive-errors',
          'linear-dimensions',
          'canonical-layer-selector',
          'conversation-part-links-locate-and-switch',
        ],
        errors,
        wheelErrors,
      },
      null,
      2,
    ),
  )
  console.log(`PASS original source hashes unchanged; evidence: ${runDir}`)
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await browser?.close()
  if (child?.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {}
    await sleep(750)
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {}
  }
  await rm(corruptWorkspace, { recursive: true, force: true })
}
