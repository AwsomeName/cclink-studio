// Run after electron-vite build --outDir .cache/step-fit-1215. No model calls or real user files.
import assert from 'node:assert/strict'
import {
  mkdtemp,
  copyFile,
  readFile,
  mkdir,
  realpath,
  rm,
  writeFile,
  readdir,
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'
import { sidebarEntry } from './sidebar-entry-lib.mjs'

process.env.DIARY_BUILD ??= '.cache/step-fit-1215'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-speaker-')))
console.log('Isolated profile', root)
const cable = process.argv.includes('--cable')
const motion = process.argv.includes('--motion')
const curved = process.argv.includes('--curved')
async function makeCurved(project, original) {
  const require = createRequire(import.meta.url)
  const wasmBinary = await readFile(
    join(dirname(require.resolve('replicad-opencascadejs')), 'replicad_single.wasm'),
  )
  const r = require('replicad')
  r.setOC(
    await require('replicad-opencascadejs')({
      wasmBinary,
      print: () => undefined,
      printErr: () => undefined,
    }),
  )
  if (motion || cable) {
    const step = async (path, shape) =>
      writeFile(path, Buffer.from(await (await shape.blobSTEP()).arrayBuffer()))
    await step(original, r.makeBaseBox(70, 20, 5))
    if (cable) {
      await step(join(project, '窄口.step'), r.makeCylinder(0.65, 2, [2.996852, 7.41747, 5.7]))
      await step(join(project, '让位.step'), r.makeCylinder(0.65, 2, [2.996852, 7.41747, 6.6]))
      return
    }
    await step(join(project, '中途干涉.step'), r.makeCylinder(2, 6, [-1, 34, 0]))
    await step(join(project, '固定件.step'), r.makeCylinder(2, 6, [-40, -22, 0]))
    return
  }
  const save = async (path, body) =>
    writeFile(
      path,
      Buffer.from(await (await body.rotate(12, [0, 0, 0], [1, 0, 0]).blobSTEP()).arrayBuffer()),
    )
  const shell = r
    .makeCylinder(40, 70, [-35, 0, -40], [1, 0, 0])
    .cut(r.makeCylinder(34, 72, [-36, 0, -40], [1, 0, 0]))
    .intersect(r.makeBox([-35, -10, -10], [35, 10, 2]))
  const lid = () => r.makeBox([-30, -9, 1.4], [30, 9, 2.4])
  await save(original, shell)
  await save(join(project, '盖板.step'), lid())
  await save(join(project, '压线件.step'), lid().fuse(r.makeBox([7, -2, 0.2], [10, 2, 1.6])))
}
let s
try {
  s = await makeHome(root, 'studio')
  const project = join(s.home, 'test')
  await mkdir(join(project, '.cclink-studio'), { recursive: true })
  await writeFile(
    join(project, '.cclink-studio', 'workspace-settings.json'),
    JSON.stringify({ version: 1, name: '试配验证', type: 'general' }),
  )
  const original = join(project, '试件 A.STP')
  if (curved || motion || cable) await makeCurved(project, original)
  else await copyFile('scripts/fixtures/part-edit/底座/model.step', original)
  const before = await readFile(original)
  await writeFile(
    join(s.profile, 'settings.json'),
    JSON.stringify({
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
    CODEX_HOME: join(root, 'codex'),
  })
  page.on('pageerror', (e) => console.error('renderer:', e.message.slice(0, 300)))
  const click = async (name) => page.getByRole('button', { name, exact: true }).first().click()
  await (await sidebarEntry(page, '结构设计')).click()
  await click('打开 STEP ▾')
  await page.locator('.step-picker').getByText('试件 A.STP', { exact: false }).click()
  await click('结构设计 · 修改副本')
  await page.locator('.part-edit-viewer canvas').waitFor()
  await click('测量 · 喇叭安装')
  const panel = page.locator('.speaker-fit')
  const fill = async (name, n) => panel.getByLabel(name, { exact: true }).fill(String(n))
  await page.locator('.part-edit-viewer canvas').click()
  await click('将点选处设为开口中心')
  assert(await panel.getByLabel('X', { exact: true }).inputValue())
  await page.locator('.part-edit-pick').getByText('清除', { exact: true }).click()
  if (cable) {
    const choose = async (name) => {
      await click('选择镜框 STEP ▾')
      await panel.locator('.step-picker').getByText(name, { exact: false }).click()
    }
    const set = async (d) => {
      for (const [k, v] of Object.entries(d)) await fill(k, v)
    }
    await panel.getByRole('checkbox', { name: '检查镜腿开合' }).check()
    await choose('窄口.step')
    await set({
      轴点AX: 0,
      轴点AY: 0,
      轴点AZ: 0,
      轴点BX: 0,
      轴点BY: 0,
      轴点BZ: 5,
      '收拢角 °': 90,
      要求净距: 0.2,
    })
    await panel.getByRole('checkbox', { name: '跨铰链软线' }).check()
    await click('载入镜框供点选')
    await panel.getByText('取镜腿端 B', { exact: true }).waitFor()
    await click('取镜腿端 B')
    await page.locator('.part-edit-viewer canvas').click()
    assert(await panel.getByLabel('镜腿端 BX', { exact: true }).inputValue())
    const anchor = { '镜框端 AX': -7, '镜框端 AY': -5, '镜框端 AZ': 5.6 }
    await set({
      ...anchor,
      '镜腿端 BX': 8,
      '镜腿端 BY': 0,
      '镜腿端 BZ': 5.6,
      自由线长: 16.3,
      线外径: 0.9,
      最小弯曲半径: 3,
      总净余量: 0.1,
      可用弓高: 6,
    })
    await click('检查开合与软线')
    const far = panel.getByRole('button', { name: /两端最远处/ })
    await far.waitFor({ timeout: 90000 })
    assert.match(await far.innerText(), /至少缺 0.302 mm/)
    await far.click()
    const angle = async () => Number(await panel.getByLabel('折叠角', { exact: true }).inputValue())
    assert(Math.abs((await angle()) - 35.54) < 0.02)
    await click('播放开合')
    await page.waitForFunction(
      () => +document.querySelector('input[aria-label="折叠角"]').value > 38,
    )
    await click('暂停开合')
    const lip = panel.getByRole('button', { name: /最窄处/ })
    await lip.click()
    assert((await angle()) > 58 && (await angle()) < 78)
    assert.match(await lip.innerText(), /余量 -0.2 mm/)
    assert(await panel.locator('.cable-band').filter({ hasText: '夹线风险' }).count())
    if (process.env.STEP_SCREENSHOT) await page.screenshot({ path: process.env.STEP_SCREENSHOT })
    await click('把软线检查发到右侧草稿')
    await panel.getByText(/配合数据已放入/).waitFor()
    await set({
      自由线长: 17,
      X: -18,
      Y: 0,
      Z: 5,
      直径: 8,
      总厚: 3,
      切深: 2,
      每侧余量: 0.2,
      最小壁厚: 0.8,
      盖下净高: 2,
    })
    assert(!(await far.isVisible()))
    await panel.getByPlaceholder('料号、卡尺读数或图纸版本').fill('试件卡尺')
    const preview = async () => {
      await panel.getByRole('checkbox', { name: /已核对/ }).check()
      await click('计算并预览开槽')
    }
    await preview()
    await panel.getByText(/已禁止另存/).waitFor({ timeout: 90000 })
    assert(await panel.getByText('确认另存试装 STEP').isDisabled())
    assert(!(await panel.locator('.cable-band').filter({ hasText: '线长不足' }).count()))
    assert(await panel.locator('.cable-band').filter({ hasText: '夹线风险' }).count())
    await choose('让位.step')
    assert.equal(await panel.getByLabel('镜框端 AX', { exact: true }).inputValue(), '')
    await set(anchor)
    await preview()
    await panel.getByText(/已复核所选活动件/).waitFor({ timeout: 90000 })
    await click('确认另存试装 STEP')
    await panel.getByText(/打开试装件/).waitFor({ timeout: 90000 })
    const bench = panel.locator('.cable-bench')
    const toggle = () => bench.locator(':scope > summary').click()
    await toggle()
    await click('载入并检查试装件')
    await bench.getByRole('button', { name: '录入记录' }).waitFor({ timeout: 90000 })
    await click('录入记录')
    await set({
      线材料号与批次: '软线 · 示例批次',
      同组试验条件: '示例 · 室温 10 次/分 · 断路',
      测力样件: 'A01',
      仪器与校准依据: '示例测力计',
      '量程上限 N': 2,
      '拉力上限 N': 0.75,
      上限依据: '演示值',
      目标开合次数: 30000,
    })
    await bench.getByRole('checkbox').check()
    await bench.getByLabel('原始单位').selectOption('mN')
    await bench
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'test.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('0,70,60\n40,860,580\n50,700,670\n90,90,80'),
      })
    await fill(
      '样件记录',
      'A01,12000,失效,断路\nA02,20000,未失效\nA03,24500,失效\nA04,36000,失效\nA05,40000,未失效\nA06,48000,未失效',
    )
    await click('开合拉力')
    await click('定位峰值')
    assert.equal(await angle(), 40)
    assert.match(await bench.innerText(), /收拢 40° · 0.86 N/)
    assert.match(await bench.innerText(), /1 个测点超限/)
    const capture = async (kind) => {
      await bench
        .getByRole('button', { name: '开合拉力' })
        .evaluate((el) => el.scrollIntoView({ block: 'start' }))
      if (process.env.STEP_SCREENSHOT)
        await page.screenshot({
          path: process.env.STEP_SCREENSHOT.replace('.png', '-' + kind + '.png'),
        })
    }
    await capture('force')
    await click('展开峰值 · 50° · 0.67 N')
    assert.equal(await angle(), 50)
    await click('定位峰值')
    await click('疲劳寿命')
    assert.match(await bench.innerText(), /62.5%/)
    assert.match(await bench.innerText(), /36,000 次/)
    await bench.getByText(/A01 · 12,000/).click()
    await bench.getByText(/断路 · 按首次失效/).waitFor()
    await capture('life')
    await fill('目标开合次数', 50000)
    assert.match(await bench.innerText(), /证据不足/)
    await fill('目标开合次数', 30000)
    await click('保存试验')
    await bench.getByText(/已保存 · 本次试验/).waitFor({ timeout: 10000 })
    await page.reload()
    await page.locator('.part-edit-viewer canvas').waitFor()
    if (!(await panel.isVisible())) await click('测量 · 喇叭安装')
    if (!(await bench.evaluate((el) => el.open))) await toggle()
    await bench.getByRole('combobox', { name: /试验记录/ }).selectOption({ index: 1 })
    await bench.getByText(/已保存 · 本次试验/).waitFor()
    const replay = bench.getByRole('button', { name: '复查此版本' })
    if (await replay.isVisible()) await replay.click()
    await click('定位峰值')
    assert.equal(await angle(), 40)
    await click('放入 AI 草稿')
    await panel.getByText(/配合数据已放入/).waitFor()
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('textarea,[contenteditable=true]')).some((el) =>
        (el.value ?? el.textContent).includes('软线试验记录和几何风险'),
      ),
    )
    await fill('自由线长', 18)
    assert(await bench.getByText(/历史版本/).isVisible())
    assert(await bench.getByRole('button', { name: '定位峰值' }).isDisabled())
    console.log(
      'PASS trial STEP, import, measured peak, censored cycles, goal, save/reopen, draft, invalidation',
    )
    assert(before.equals(await readFile(original)))
    console.log(
      'PASS cable, picking, independent stretch/pinch, report, blocked export, changed STEP, clear and saved',
    )
  } else if (motion) {
    const choose = async (name) => {
      await click('选择镜框 STEP ▾')
      await panel.locator('.step-picker').getByText(name, { exact: false }).click()
    }
    await panel.getByRole('checkbox', { name: '检查镜腿开合' }).check()
    await choose('中途干涉.step')
    for (const [k, v] of [
      ['轴点AX', -35],
      ['轴点AY', 0],
      ['轴点AZ', 0],
      ['轴点BX', -35],
      ['轴点BY', 0],
      ['轴点BZ', 5],
      ['收拢角 °', 90],
      ['要求净距', 0.3],
    ])
      await fill(k, v)
    await click('只检查镜腿与镜框')
    await panel.getByText('定位首次检出接触').waitFor({ timeout: 90000 })
    await click('定位首次检出接触')
    const a = Number(await panel.getByLabel('折叠角', { exact: true }).inputValue())
    assert(a > 25 && a < 45)
    await click('播放开合')
    await page.waitForFunction(
      (v) => Math.abs(+document.querySelector('input[aria-label="折叠角"]').value - v) > 1,
      a,
    )
    await click('暂停开合')
    await click('定位首次检出接触')
    if (process.env.STEP_SCREENSHOT)
      await page.screenshot({ path: process.env.STEP_SCREENSHOT.replace('.png', '-contact.png') })
    await fill('X', -18)
    await fill('Y', 0)
    await fill('Z', 5)
    for (const [k, v] of [
      ['直径', 8],
      ['总厚', 3],
      ['切深', 2],
      ['每侧余量', 0.2],
      ['最小壁厚', 0.8],
      ['盖下净高', 2],
    ])
      await fill(k, v)
    await panel.getByRole('checkbox', { name: /同时开出线槽/ }).check()
    for (const [k, v] of [
      ['线束宽', 1.2],
      ['线束厚', 1],
      ['出线长度', 28],
      ['线槽深', 1],
      ['线侧余量', 0.2],
    ])
      await fill(k, v)
    await panel.getByRole('checkbox', { name: '弯曲走线' }).check()
    for (const [k, v] of [
      ['绕行偏移', 3.8],
      ['弯段跨度', 24],
      ['要求最小半径', 20],
      ['可用线长', 31],
    ])
      await fill(k, v)
    await panel.getByPlaceholder('料号、卡尺读数或图纸版本').fill('试件卡尺')
    assert(await panel.getByRole('alert').filter({ hasText: '弯曲半径不足' }).isVisible())
    await fill('要求最小半径', 4)
    await click('换到另一侧绕行')
    assert.equal(await panel.getByLabel('绕行偏移', { exact: true }).inputValue(), '-3.8')
    await click('换到另一侧绕行')
    await panel.getByRole('checkbox', { name: /保护一处/ }).check()
    for (const [k, v] of [
      ['柱心X', 0],
      ['柱心Y', 0],
      ['柱心Z', 5],
      ['保护半径', 2.4],
    ])
      await fill(k, v)
    const preview = async () => {
      await panel.getByRole('checkbox', { name: /已核对/ }).check()
      await click('计算并预览开槽')
    }
    await preview()
    await panel.getByText(/已禁止另存/).waitFor({ timeout: 90000 })
    assert(await panel.getByText('确认另存试装 STEP').isDisabled())
    await click('查看开合区间与回放')
    await panel.locator('.motion-track [data-status=contact]').first().waitFor()
    await choose('固定件.step')
    await preview()
    await panel.getByText(/已复核所选活动件/).waitFor({ timeout: 90000 })
    await panel.getByText(/弯曲半径 .*需线长/).scrollIntoViewIfNeeded()
    if (process.env.STEP_SCREENSHOT) await page.screenshot({ path: process.env.STEP_SCREENSHOT })
    await click('确认另存试装 STEP')
    await panel.getByText(/打开试装件/).waitFor({ timeout: 90000 })
    assert(before.equals(await readFile(original)))
    console.log(
      'PASS bent wire, mid-sweep contact, playback, blocked export, clear recheck and export',
    )
  } else {
    await fill('X', 0)
    await fill('Y', 0)
    await fill('Z', curved ? 0 : 20)

    if (curved) {
      await click('按 STEP 曲面定位')
      await panel.getByText(/已贴合 STEP/).waitFor()
      await fill('曲面起伏上限', 0.5)
      await fill('直径', 8)
      await fill('总厚', 4)
      await fill('切深', 3)
      await fill('每侧余量', 0.2)
      await fill('最小壁厚', 1)
      await panel.getByRole('checkbox', { name: /同时开出线槽/ }).check()
      for (const [key, val] of [
        ['线束宽', 1.2],
        ['线束厚', 1.6],
        ['出线长度', 10],
        ['线槽深', 1],
        ['线侧余量', 0.2],
      ])
        await fill(key, val)
      await click('选择盖板 STEP ▾')
      await panel.locator('.step-picker').getByText('压线件.step', { exact: false }).click()
      await fill('盖板最小间距', 0.2)
    } else {
      await click('沿朝向测工作件实体区间')
      await panel.getByText(/厚 20/).waitFor()
      await panel.getByLabel('显示剖面').selectOption('+X')
      await fill('直径', 10)
      await fill('总厚', 4)
      await fill('切深', 3)
      await fill('每侧余量', 0.2)
      await fill('最小壁厚', 1)
      await fill('盖下净高', 2)
      await panel.getByRole('checkbox', { name: /保护一处/ }).check()
      await fill('柱心X', 8)
      await fill('柱心Y', 0)
      await fill('柱心Z', 20)
      await fill('保护半径', 1.5)
    }
    await click('准备发图给 AI')
    await panel.getByText(/请附照片/).waitFor()
    await panel.getByPlaceholder('料号、卡尺读数或图纸版本').fill('测试卡尺')
    await panel.getByRole('checkbox', { name: /已核对/ }).check()
    await click('只检查当前位置 · 不开槽')
    await panel.getByText(/可能干涉/).waitFor()
    await click('计算并预览开槽')
    if (curved) {
      await panel.getByRole('alert').filter({ hasText: '压住线束' }).waitFor()
      assert.equal(await panel.getByText('确认另存试装 STEP').count(), 0)
      await click('选择盖板 STEP ▾')
      await panel.locator('.step-picker').getByText('盖板.step', { exact: false }).click()
      await panel.getByRole('checkbox', { name: /已核对/ }).check()
      await click('计算并预览开槽')
      await panel.getByText(/与线束间距 0.8 mm/).waitFor()
    }
    await panel.getByText(curved ? /中心余厚 3/ : /中心余厚 17/).waitFor()
    await click('看工作件')
    await click('看候选')
    await panel.getByPlaceholder('如 右镜腿-B，留空自动编号').fill('壳体-B')
    await panel.getByLabel('显示剖面').selectOption('')
    await click('把配合数据发给 AI 分析')
    await panel.getByText(/配合数据已放入/).waitFor()
    if (process.env.STEP_SCREENSHOT) await page.screenshot({ path: process.env.STEP_SCREENSHOT })
    if (curved) {
      await click('沿线剖视')
      await click('暂隐上盖')
      await click('叠加上盖')
      if (process.env.STEP_SCREENSHOT)
        await page.screenshot({
          path: process.env.STEP_SCREENSHOT.replace(/\.png$/, '-section.png'),
        })
      await click('退出沿线剖视')
    }
    await panel.getByRole('checkbox', { name: /已核对/ }).uncheck()
    assert(await panel.getByText('确认另存试装 STEP').isDisabled())
    await panel.getByRole('checkbox', { name: /已核对/ }).check()
    if (curved) {
      const name = join(project, '盖板.step')
      const lid = await readFile(name)
      await writeFile(name, Buffer.concat([lid, Buffer.from('\n')]))
      await click('确认另存试装 STEP')
      await panel.getByRole('alert').filter({ hasText: '重新预览' }).waitFor()
      await writeFile(name, lid)
      await click('计算并预览开槽')
      await panel.getByText(/与线束间距 0.8 mm/).waitFor()
    }
    await click('确认另存试装 STEP')
    await panel.getByText(/打开试装件/).waitFor()
    await panel.getByPlaceholder('样件批次 / 喇叭编号').fill('T01')
    await panel.getByPlaceholder('装入、合盖、出线或卡点实测').fill('测试退回，出线有压痕')
    await panel.locator('select').last().selectOption('退回')
    await click('记录试装')
    await panel.getByText('已写入本次工作记录').waitFor()
    await panel.getByText(/打开试装件/).click()
    await page.locator('.model-viewer-file').filter({ hasText: '试装-' }).first().waitFor()
    const designs = join(project, '产品设计')
    const records = await Promise.all(
      (await readdir(designs)).map(async (name) =>
        JSON.parse(await readFile(join(designs, name, 'design.json'), 'utf8')),
      ),
    )
    assert(
      records.some((d) =>
        d.trials.some((t) =>
          t.results.some((r) => r.outcome === '退回' && r.detail.includes('T01')),
        ),
      ),
    )
    await page
      .getByRole('button', { name: '结构设计 · 修改副本', exact: true })
      .filter({ visible: true })
      .click()
    await page
      .getByRole('button', { name: '测量 · 喇叭安装', exact: true })
      .filter({ visible: true })
      .click()
    const nextPanel = page.locator('.speaker-fit:visible')
    for (const [name, value] of [
      ['X', curved ? 9 : 0],
      ['Y', 0],
      ['Z', curved ? 0 : 20],
      ['向内测深', curved ? 0.5 : 1],
    ])
      await nextPanel.getByLabel(name, { exact: true }).fill(String(value))
    await nextPanel.getByRole('button', { name: curved ? '量Y向净距' : '量X向净距' }).click()
    await nextPanel.getByText(curved ? /两侧净距 1.6357 mm/ : /两侧净距 10.4 mm/).waitFor()
    assert(before.equals(await readFile(original)))
    console.log('PASS STEP import, section, fit preview, export, trial and reopen')
  }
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
