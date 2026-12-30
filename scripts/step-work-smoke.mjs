// Run after electron-vite build --outDir .cache/step-work. --linked exercises Blender + pocket on a curved shell. --multi-face uses three tangent arcs instead. Default is offline. --live-cad sends a synthetic modelling task via the installed local CLI.
import assert from 'node:assert/strict'
import { mkdtemp, copyFile, readFile, mkdir, realpath, rm, writeFile } from 'node:fs/promises'

import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'
import { sidebarEntry } from './sidebar-entry-lib.mjs'

process.env.DIARY_BUILD ??= '.cache/step-work'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-assembly-')))
console.log('Isolated profile', root)
const live = process.argv.includes('--live-cad')
let s
try {
  s = await makeHome(root, 'studio', { launchTimeout: 60000 })
  const project = join(s.home, 'test')
  await mkdir(join(project, '.cclink-studio'), { recursive: true })
  await writeFile(
    join(project, '.cclink-studio', 'workspace-settings.json'),
    JSON.stringify({ version: 1, name: '试配验证', type: 'general' }),
  )
  const original = join(project, '试件 A.STP')
  await copyFile('scripts/fixtures/part-edit/底座/model.step', original)
  await mkdir(join(project, '结构'))
  await copyFile(original, join(project, '结构', '参照.step'))
  const require = createRequire(import.meta.url)
  const wasmBinary = await readFile(
    join(dirname(require.resolve('replicad-opencascadejs')), 'replicad_single.wasm'),
  )
  const r = require('replicad')
  r.setOC(
    await require('replicad-opencascadejs')({ wasmBinary, print: () => {}, printErr: () => {} }),
  )
  const assembly = r.makeCompound(
    Array.from({ length: 8 }, (_, i) => r.makeBox([i * 14, 0, 0], [i * 14 + 10, 12, 6 + i])),
  )
  const multi = join(project, '八件总装.step')
  const bytes = Buffer.from(await (await assembly.blobSTEP()).arrayBuffer())
  await writeFile(multi, bytes)
  const across = process.argv.includes('--multi-face')
  const linked = across || process.argv.includes('--linked')
  const curvedPath = join(project, '曲面镜腿.step')
  const skin = across
    ? r
        .draw([-10, -49.06])
        .threePointsArcTo([-2, -49.96], [-6, -49.65595268])
        .tangentArcTo([2, -49.96])
        .tangentArcTo([10, -49.06])
        .lineTo([10, -48.2])
        .lineTo([-10, -48.2])
        .close()
        .sketchOnPlane('XY', -6)
        .extrude(12)
    : r.makeSphere(50).intersect(r.makeBox([-10, -51, -6], [10, -48.2, 6]))
  const originalSkin = Buffer.from(await (await skin.blobSTEP()).arrayBuffer())
  if (linked) await writeFile(curvedPath, originalSkin)
  const before = await readFile(original)
  await writeFile(
    join(s.profile, 'settings.json'),
    JSON.stringify({
      browserAutomationMode: 'legacy-cdp',
      componentSetupPageSeenVersion: 99,
      lastWorkspacePath: project,
      recentWorkspacePaths: [project],
    }),
  )
  await writeFile(
    join(s.profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        smoke: {
          workspaceKey: project,
          workspacePath: project,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
  const page = await s.launch({
    HOME: s.home,
    CFFIXED_USER_HOME: s.home,
    ...(live
      ? { CODEX_HOME: process.env.CODEX_HOME || join(process.env.HOME, '.codex') }
      : { CODEX_HOME: join(root, 'codex') }),
  })
  page.setDefaultTimeout(linked || process.argv.includes('--outer-form') ? 120000 : 45000)
  page.on('pageerror', (e) => console.error('renderer:', e.message.slice(0, 300)))
  const click = async (name) => page.getByRole('button', { name, exact: true }).first().click()
  await (await sidebarEntry(page, '结构设计')).click()
  const setup = page.locator('.assembly-modal')
  const start = async (title, count = 2) => {
    await setup.getByLabel('工作名称').fill(title)
    await setup
      .getByLabel('修改要求')
      .fill('只改' + title + '，在上表面中心增加一个 2 × 2 × 2 mm 的凸台')
    await click('开始工作')
    await page.locator('.assembly-sidebar strong').filter({ hasText: title }).waitFor()
    await page
      .locator('.part-edit-bar')
      .getByText('整机 ' + count + ' 件')
      .waitFor()
    await page
      .locator('.tab.pinned.active')
      .and(page.getByRole('tab', { name: new RegExp(title) }))
      .waitFor()
  }
  const tab = (title) =>
    page
      .locator('.tab.pinned')
      .filter({ has: page.locator('span') })
      .and(page.getByRole('tab', { name: new RegExp(title) }))
  const linkedOnly = linked && !live && !process.argv.includes('--outer-form')
  if (!linkedOnly) {
    await click('从项目文件选择 STEP')
    await setup.getByLabel('试件 A.STP').check()
    await click('▸ 结构')
    await setup.getByLabel('参照.step').check()
    await click('预览整机')
    await setup.getByRole('button', { name: '参照 · 1' }).click()
    await setup.getByRole('spinbutton').nth(3).fill('62')
    await setup.getByRole('spinbutton').nth(3).blur()
    await click('下一步 · 选择修改件')
    await setup.getByRole('checkbox', { name: '参照 · 1' }).check()
    await start('右镜腿')
    const side = (title) => page.locator('.work-task-tree-task').filter({ hasText: title })
    const check = async (title) => {
      await page.locator('.work-task-tree-task.active').filter({ hasText: title }).waitFor()
      await page.locator('.assembly-sidebar strong').filter({ hasText: title }).waitFor()
      await page.locator('.part-edit-bar').getByText('整机 2 件').waitFor()
      await page.waitForFunction(
        (t) =>
          Array.from(document.querySelectorAll('textarea,[contenteditable=true]')).some((el) =>
            (el.value ?? el.textContent).includes('只改' + t),
          ),
        title,
      )
      assert.equal(await tab(title).count(), 1)
      assert.equal(await tab(title).getAttribute('aria-selected'), 'true')
    }
    await check('右镜腿')
    await click('沿用原装配新建工作')
    await setup.getByRole('button', { name: /参照 · 1/ }).click()
    await click('设为修改件')
    await start('左镜腿')
    await check('左镜腿')
    await tab('右镜腿').click()
    await check('右镜腿')
    await side('左镜腿').click()
    await check('左镜腿')
    await side('左镜腿').click()
    await check('左镜腿')
    await page.locator('.assembly-sidebar').getByRole('button', { name: '隔离' }).click()
    await page.locator('.part-edit-viewer canvas').click()
    await page.locator('.part-edit-pick').getByText(/点选/).waitFor()
    await click('告诉 Agent 这里')
    const sessions = await page.evaluate(async () => {
      const list = await window.cclinkStudio.workTask.list()
      return Promise.all(
        list.data.map(
          async (x) => (await window.cclinkStudio.workTask.getSession({ path: x.path })).data,
        ),
      )
    })
    assert.equal(sessions.length, 2)
    assert(sessions.every(Boolean))
    assert.equal(new Set(sessions).size, 2)
    if (process.argv.includes('--outer-form')) {
      await tab('右镜腿').click()
      await check('右镜腿')
      await page.locator('.assembly-sidebar').getByRole('button', { name: '隔离' }).click()
      const originalSession = await page.evaluate(async () => {
        const list = await window.cclinkStudio.workTask.list()
        const task = list.data.find((x) => x.title === '右镜腿')
        return (await window.cclinkStudio.workTask.getSession({ path: task.path })).data
      })
      await click('Blender 外形')
      const canvas = page.locator('.part-edit-viewer canvas')
      await canvas.click()
      await page.locator('.part-edit-pick').getByText(/点选/).waitFor()
      let originalCanvas = await canvas.elementHandle()
      const panel = page.locator('.outer-form')
      page.setDefaultTimeout(180000)
      await page.getByLabel('过渡长度').fill('8')
      await click('预览外形')
      await panel.getByText(/Blender .* · 外形草案/).waitFor()
      await page.getByLabel('外侧隆起').press('ArrowRight')
      assert.equal(await panel.getByText(/Blender .* · 外形草案/).count(), 0)
      await click('预览外形')
      await panel.getByText(/Blender .* · 外形草案/).waitFor()
      await click('CAD 结构')
      await panel.getByText('CAD 结构候选').waitFor()
      await panel.getByText(/隆起 0.55 mm/).waitFor()
      await click('Blender 外形')
      await panel.getByText(/Blender .* · 外形草案/).waitFor()
      await click('带回 CAD 重建')
      await panel.getByText('CAD 结构候选').waitFor()
      assert(await originalCanvas.evaluate((node) => node.isConnected))
      const pickRow = (name) =>
        page.locator('.assembly-row').filter({ hasText: name }).locator('button').first().click()
      await pickRow('参照 · 1')
      assert(await panel.getByRole('button', { name: '采纳并保存 V2' }).isDisabled())
      await pickRow('试件 A · 1')
      originalCanvas = await canvas.elementHandle()
      await click('对比原件')
      assert(await panel.getByRole('button', { name: '采纳并保存 V2' }).isDisabled())
      await click('查看候选')
      assert(await originalCanvas.evaluate((node) => node.isConnected))
      await click('采纳并保存 V2')
      await page.getByText('已采纳 V2.step', { exact: true }).waitFor()
      assert.equal(await tab('右镜腿').count(), 1)
      assert.equal(await tab('右镜腿').getAttribute('aria-selected'), 'true')
      assert(await originalCanvas.evaluate((node) => node.isConnected))
      const task = await page.evaluate(async () => {
        const list = await window.cclinkStudio.workTask.list()
        const p = list.data.find((x) => x.title === '右镜腿').path
        return {
          session: (await window.cclinkStudio.workTask.getSession({ path: p })).data,
          doc: (await window.cclinkStudio.workTask.read({ path: p })).data.document,
        }
      })
      assert.equal(task.session, originalSession)
      const saved = join(
        project,
        task.doc.properties.resources.find((x) => x.access === 'write').path,
        'V2.step',
      )
      const solid = await r.importSTEP(new Blob([await readFile(saved)]))
      assert(r.measureVolume(solid) > r.measureVolume(await r.importSTEP(new Blob([before]))))
      await click('Blender 外形')
      await panel.getByText(/沿用上次选区/).waitFor()
      await click('放弃草案')
      await page.getByLabel('回看零件版本').selectOption('V2.step')
      console.log(
        'PASS Blender preview, CAD rebuild, same canvas + pinned work, STEP version readback, resume + discard',
      )
    }
    if (live) {
      await tab('右镜腿').click()
      await check('右镜腿')
      const code = 'return base.fuse(makeBox([-1,-1,19],[1,1,22]))'
      const field = page.locator('.agent-input:visible, textarea.agent-start-input:visible').first()
      await field.fill(
        '仅对本次临时测试工作副本调用一次 cad_run_script，partDir 用短工作指定可写目录，brief 为顶部凸台，code 严格使用 ' +
          code +
          ' 。不要传其他参数，不要读写其他文件。返回实测尺寸后结束。',
      )
      await field.press('Enter')
      const save = page.getByRole('button', { name: '采纳并保存 V2' })
      const deadline = Date.now() + 150000
      while (Date.now() < deadline) {
        if (await save.isEnabled({ timeout: 500 }).catch(() => false)) break
        const prompt = page.locator('.conversation-confirmation-item:visible').first()
        if (await prompt.isVisible()) {
          const text = await prompt.innerText()
          if (!/cad_run_script|自由建模|建模脚本|零件修改|修改零件/.test(text))
            throw Error('unexpected tool: ' + text.slice(0, 220))
          console.log('CAD prompt', text.slice(0, 230))
          await prompt
            .getByRole('button', { name: /^允许(一次)?$/ })
            .first()
            .click()
        }
        await page.waitForTimeout(800)
      }
      await save.click()
      await page.getByText('已采纳 V2.step', { exact: true }).waitFor()
      await page.getByLabel('回看零件版本').selectOption('V2.step')
      await page.getByRole('button', { name: '沿用V2.step新建工作' }).click()
      await setup.getByRole('button', { name: /试件 A · 1 V2/ }).waitFor()
      await setup.getByText(/60 × 40 × 22/).waitFor()
      await start('续改')
      await page.getByText('基线 V2', { exact: true }).waitFor()
      console.log('PASS live CAD, approval, version readback and reuse')
    }
    await click('新建结构设计')
    await setup.getByLabel('八件总装.step').check()
    await click('预览整机')
    await setup.getByText('整机 · 8 件').waitFor()
    await click('下一步 · 选择修改件')
    await setup.getByRole('button', { name: /八件总装 · 7/ }).click()
    await click('设为修改件')
    await setup.getByRole('checkbox', { name: /八件总装 · 8/ }).check()
    await start('八件装配', 8)
    assert.equal(await page.locator('.assembly-row').count(), 8)
    await page
      .locator('.assembly-sidebar')
      .getByRole('button', { name: /八件总装 · 8.*只读/ })
      .first()
      .click()
    await page
      .locator('.part-edit-bar')
      .getByText(/修改件 · 八件总装 · 7/)
      .waitFor()
  }
  if (linked) {
    page.setDefaultTimeout(180000)
    await click(linkedOnly ? '从项目文件选择 STEP' : '新建结构设计')
    await setup.getByLabel('曲面镜腿.step').check()
    await click('预览整机')
    await click('下一步 · 选择修改件')
    await start('曲面联动', 1)
    await click('测量 · 喇叭安装')
    const speaker = page.locator('.speaker-fit')
    for (const [name, val] of Object.entries({
      X: 0,
      Y: -48.2,
      Z: 0,
      直径: 2,
      总厚: 1.2,
      切深: 0.9,
      每侧余量: 0.1,
      最小壁厚: 1,
    })) {
      await speaker.getByLabel(name, { exact: true }).fill(String(val))
    }
    await speaker.getByLabel('朝外').selectOption('+Y')
    await speaker.getByLabel('尺寸依据').fill('模拟样件')
    await speaker.getByLabel('已核对实测值、朝向及切削范围').check()
    await click('联动调整外形')
    await page.locator('.outer-form').waitFor()
    await page.evaluate(() => {
      const panel = document.querySelector('.outer-form')
      const observer = new MutationObserver(() =>
        console.log('form status', panel.querySelector('[role=status]')?.textContent),
      )
      observer.observe(panel, { characterData: true, childList: true, subtree: true })
    })
    page.on('console', (m) => {
      if (m.text().startsWith('form status')) console.log(m.text())
    })
    const panel = page.locator('.outer-form')
    const read = async (pattern) => {
      await page.waitForFunction((p) => {
        const el = document.querySelector('.outer-form')
        if (!el) return false
        const status = el.querySelector('[role=status]')?.textContent ?? ''
        return (
          new RegExp(p).test(el.innerText) ||
          /失败|不足|偏差超过|锐边|缩小|重选|内腔|已变化|超出|请选择|有误|错误|背面的外壁选点|触及/.test(
            status,
          )
        )
      }, pattern.source)
      assert.match(await panel.innerText(), pattern)
    }
    await click('只开槽')
    await click('计算开槽')
    await read(/槽底预留不足/)
    assert.equal(await panel.getByText('采纳并保存 V2').count(), 0)
    console.log('PASS blocked thin floor')
    await click('外扩')
    const canvas = page.locator('.part-edit-viewer canvas')
    await canvas.click()
    await page.locator('.part-edit-pick').getByText('告诉 Agent 这里').waitFor({ timeout: 15000 })
    await panel.getByLabel('过渡长度').fill('14')
    await panel.getByLabel('过渡宽度').fill('8')
    for (let i = 0; i < 2; i++) await panel.getByLabel('外侧隆起').press('ArrowRight')
    const rebuild = async () => {
      await click('预览外形')
      await read(/Blender .* · 外形草案/)
      await click('CAD 结构')
      await read(/CAD 结构候选/)
      assert.match(await panel.innerText(), /喇叭重叠 0 mm³/)
      if (across) {
        assert.match(await panel.innerText(), /覆盖 3 张连续外壁面/)
        assert.match(await panel.innerText(), /13 处截面/)
      }
    }
    await rebuild()
    await click('查看槽底剖面')
    await click('退出剖面')
    const save = async (n) => {
      await click('采纳并保存 V' + n)
      await page.waitForFunction((n) => {
        const panel = document.querySelector('.outer-form')
        return (
          document.body.innerText.includes('已采纳 V' + n + '.step') ||
          (panel &&
            !panel.querySelector('button:last-child')?.disabled &&
            /错误|失败|请重新|不足|已变化|超出|不同/.test(panel.innerText))
        )
      }, n)
      assert(await page.getByText('已采纳 V' + n + '.step', { exact: true }).isVisible())
      assert.equal(await tab('曲面联动').count(), 1)
      assert.equal(await tab('曲面联动').getAttribute('aria-selected'), 'true')
      const dir = await page.evaluate(async () => {
        const list = await window.cclinkStudio.workTask.list()
        const path = list.data.find((x) => x.title === '曲面联动').path
        const task = await window.cclinkStudio.workTask.read({ path })
        return task.data.document.properties.resources.find((x) => x.access === 'write').path
      })
      return join(project, dir, 'V' + n + '.step')
    }
    const section = async (file) => {
      const model = await r.importSTEP(new Blob([await readFile(file)]))
      const edges = model.intersect(r.makeLine([0, -55, 0], [0, -45, 0])).edges
      assert.equal(edges.length, 1)
      return [edges[0].startPoint.toTuple()[1], edges[0].endPoint.toTuple()[1]].sort(
        (a, b) => a - b,
      )
    }
    const v2 = await save(2)
    const v2bytes = await readFile(v2)
    const first = await section(v2)
    assert(first[0] < -50.1 && Math.abs(first[1] + 49.1) < 0.001)
    console.log('PASS', across ? 'three faces' : 'compound curvature', 'Blender + slot, V2', first)
    await click('Blender 外形')
    await click('内收')
    await panel.getByLabel('联动槽总深').fill('0.25')
    await panel.getByLabel('内收量').press('Home')
    for (let i = 0; i < 4; i++) await panel.getByLabel('内收量').press('ArrowRight')
    await rebuild()
    const v3 = await save(3)
    const second = await section(v3)
    assert(second[0] > -49.98 && Math.abs(second[1] + 48.45) < 0.001)
    assert(originalSkin.equals(await readFile(curvedPath)))
    assert(v2bytes.equals(await readFile(v2)))
    console.log('PASS inward, changed slot, V3 and preserved source + V2', second)
  }
  assert(bytes.equals(await readFile(multi)))
  assert(before.equals(await readFile(original)))
  if (!linkedOnly)
    console.log(
      'PASS project STEP, placement, targets, references, two-way pinned tabs, picking and independent sessions',
    )
} catch (e) {
  if (s?.page)
    console.error(
      (
        await s.page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 2600),
    )
  throw e
} finally {
  try {
    await s?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
