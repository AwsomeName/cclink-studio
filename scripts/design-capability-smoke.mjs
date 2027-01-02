import { Worker } from 'node:worker_threads'
import { once } from 'node:events'
import { randomUUID, createHash } from 'node:crypto'
import { rename, copyFile } from 'node:fs/promises'
// Opt-in. Real Electron, isolated Studio state and synthetic files.
import { mkdir, readFile, writeFile, rm, mkdtemp, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { makeHome } from './diary-acceptance-lib.mjs'
import { selectCapability } from './sidebar-entry-lib.mjs'
const shots = resolve(process.argv[2] || '.cache/agent-artifacts/design-capability')

const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-file-abilities-')))
console.log('isolated root', root)
let s, page
const shot = (name) => page.screenshot({ scale: 'css', path: join(shots, name + '.png') })
try {
  await mkdir(shots, { recursive: true })
  s = await makeHome(root, 'desktop', { browserAutomationMode: 'legacy-cdp', background: true })
  const project = join(s.home, '样机项目')
  const other = join(s.home, '另一项目')
  for (const d of [project, other]) await mkdir(d)

  const original = await readFile('scripts/fixtures/part-edit/底座/model.step')
  const second = await readFile(
    'docs/design/ai-glasses-suite-2026-11-26/03-enclosure/product-v1/shape-cases/wedge.step',
  )
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const dir = join(project, '产品设计', '旧底座')
  await mkdir(dir, { recursive: true })
  const source = join(project, '底座.step')
  await writeFile(source, original)
  await writeFile(join(project, '上盖.step'), original)
  await writeFile(join(project, '附件.step'), second)
  await writeFile(join(dir, 'V1.step'), second)
  await writeFile(join(dir, 'V2.step'), original)
  await writeFile(join(dir, 'model.step'), original)
  await copyFile('scripts/fixtures/part-edit/底座/model.stl', join(dir, 'model.stl'))
  const assembly = [
    {
      path: '底座.step',
      hash: hash(original),
      solid: 0,
      role: 'target',
      offset: [0, 0, 0],
      rotation: [0, 0, 0],
    },
    {
      path: '附件.step',
      hash: hash(second),
      solid: 0,
      role: 'reference',
      offset: [200, 0, 0],
      rotation: [0, 0, 0],
    },
  ]
  const trials = []
  const records = []
  for (const [i, bytes] of [second, original].entries()) {
    const file = '试装-' + (i + 1) + '.step'
    await writeFile(join(dir, file), bytes)
    const receipt = {
      file,
      input: hash(bytes),
      output: hash(bytes),
      fit: {
        shape: 'box',
        width: 10,
        length: 12,
        height: 4,
        x: 0,
        y: 0,
        z: 20,
        axis: '+Z',
        turn: 30,
        clearance: 0.2,
        depth: 3,
        minWall: 1,
        cover: 2,
        source: '卡尺',
      },
    }
    const outcome = i ? '通过' : '退回'
    trials.push({ receipt, outcome })
    records.push(
      '采纳零件 V' + (i + 1) + '.step · ' + randomUUID() + ' · ' + hash(bytes),
      '仅供试配 · 试装件凭据 ' + JSON.stringify(receipt),
      '实物试装 · ' +
        outcome +
        ' · ' +
        file +
        ' · SHA-256 ' +
        hash(bytes) +
        ' · 批次/配件 A · 测试备注',
    )
  }
  const old = join(project, '设计旧底座.work.md')
  const bytes = [
    '---',
    'cclink: work/1',
    'id: ' + randomUUID(),
    'mode: part-edit',
    'title: 旧底座',
    'status: waiting',
    "created: '2026-12-31'",
    'resources: [{path: 产品设计/旧底座, access: write}, {path: 附件.step, access: read}]',
    'assembly: ' + JSON.stringify(assembly),
    '---',
    '## 要做什么',
    '原件 底座.step（SHA-256 ' + hash(original) + '），参考外廓。',
    '## 记录',
    ...records.map((r) => '- ' + r),
    '',
  ].join('\n')
  await writeFile(old, bytes)
  const start = async () => {
    page = await s.launch()
    await s.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(1500, 950),
    )
    page.on('pageerror', (e) => console.log('renderer', e.message))
    await page.evaluate(() => {
      window.runs = []
      window.cclinkStudio.agent.onRunStatus((e) =>
        window.runs.push({
          id: e.conversationId,
          status: e.status,
          done: !!e.completedAt,
          mode: e.permissionMode,
        }),
      )
    })
    const wizard = page.getByRole('button', { name: '关闭首次使用' }).first()
    if (await wizard.isVisible()) await wizard.click()
  }
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const item = (path) =>
    page.locator('.project-strip-item[data-project-path="' + path + '"]').first()
  const active = (path) =>
    page
      .locator('.project-strip-item[data-project-path="' + path + '"][aria-current=page]')
      .first()
      .waitFor()
  async function open(path) {
    await s.pickDirectory(path)
    await button('新建或打开项目').click()
    await page.getByRole('button', { name: /打开已有项目/ }).click()
    await active(path)
  }
  const chat = () => page.locator('[data-agent-landmark="composer"] .agent-input:visible').last()

  const bound = (name) =>
    page
      .locator('.bound-video-title')
      .filter({ hasText: '结构设计专属会话 · ' + name })
      .waitFor({ timeout: 90000 })
  const click = async (name) => button(name).click({ timeout: 60000 })
  const viewer = () => page.locator('.part-edit-viewer canvas')
  const historical = async () => {
    const list = page.locator('.design-library details').last()
    if (!(await list.getAttribute('open')) && !(await list.locator('button').first().isVisible()))
      await list.locator('summary').click()
    await list.locator('button').first().click()
  }
  await start()
  await open(project)
  await selectCapability(page, '结构设计')
  await click('打开 STEP ▾')
  await page.locator('.step-picker').getByText('上盖.step', { exact: false }).first().click()
  await click('结构设计 · 修改副本')
  await bound('上盖')
  await viewer().waitFor()
  await shot('01-copy')
  const folder = join(project, '产品设计', '上盖')
  const version = join(folder, 'V1.step')
  await assert.rejects(readFile(version))
  await click('核验几何')
  await button('采纳为 V1.step').waitFor()
  await shot('02-verified')
  await click('采纳为 V1.step')
  await button('V1.step · 已锁定').waitFor()
  await page
    .locator('.bambu-open-bar')
    .getByText(/当前内容已采纳为 V1.step/)
    .waitFor()
  assert(await button('在 Bambu Studio 中打开').isDisabled())
  assert.deepEqual(await readFile(version), original)
  await shot('03-v1')
  await viewer().click()
  await click('测量 · 喇叭安装')
  await page.locator('.speaker-fit').first().waitFor()
  await chat().fill('上盖草稿')
  await shot('04-fit')
  await writeFile(source, second)
  await historical()
  await page.getByText(/已停止转换/).waitFor()
  await shot('05-stop')
  await assert.rejects(readFile(join(dir, 'design.json')))
  await writeFile(source, original)
  await rename(source, join(project, '移动后.step'))
  await click('重新核对')
  await click('重新指定原件 ▾')
  await page
    .locator('.design-check .step-picker')
    .getByText(/移动后.step/)
    .click()
  await button('新建 design.json 并进入设计').waitFor({ timeout: 60000 })
  await shot('06-migrate')
  await click('新建 design.json 并进入设计')
  await bound('旧底座')
  await viewer().waitFor({ timeout: 60000 })
  const data = JSON.parse(await readFile(join(dir, 'design.json'), 'utf8'))
  assert.equal(data.migratedFromLegacyHash, hash(bytes))
  assert.deepEqual(data.assembly, [{ ...assembly[0], path: '移动后.step' }, assembly[1]])
  assert.deepEqual(
    data.versions.map((v) => v.hash),
    [hash(second), hash(original)],
  )
  assert.deepEqual(
    data.trials.map((t) => ({ receipt: t.receipt, outcome: t.results[0].outcome })),
    trials,
  )
  await click('装配')
  await shot('07-assembly')
  await click('喇叭试装记录')
  await chat().fill('旧底座草稿')
  await shot('08-trials')
  await historical()
  await button('打开已有设计').waitFor()
  await shot('09-reuse')
  await click('打开已有设计')
  await bound('旧底座')
  await click('上盖')
  await bound('上盖')
  await button('收起试配').waitFor()
  assert.equal(await chat().textContent(), '上盖草稿')
  await click('旧底座')
  await bound('旧底座')
  await open(other)
  await item(project).click()
  await active(project)
  await bound('旧底座')
  await page.locator('.design-versions summary').first().waitFor()
  await shot('10-switch')
  await s.close()
  await start()
  await active(project)
  await bound('旧底座')
  await page.locator('.design-versions summary').first().waitFor()
  assert.equal(await chat().textContent(), '旧底座草稿')
  await shot('11-restart')
  // Generate two real revisions on disk with the shipped OCCT worker, without a live model account.
  async function revise(code, generation) {
    const jobDir = join(root, 'cad-' + generation)
    await mkdir(jobDir)
    const worker = new Worker(
      join(resolve(process.env.DIARY_BUILD), 'main', 'cad-script-worker.js'),
      { workerData: { jobDir, code, timeoutMs: 60000 } },
    )
    try {
      const [result] = await once(worker, 'message')
      assert.ok(result.ok, result.message)
      for (const name of ['model.step', 'model.stl'])
        await copyFile(join(jobDir, name), join(dir, name))
      const id = randomUUID()
      await writeFile(
        join(dir, 'revision.json'),
        JSON.stringify({
          kind: 'cad-script-revision',
          id,
          parentId: null,
          partName: '旧底座',
          generation,
          brief: '修改尺寸',
          outputHash: hash(await readFile(join(dir, 'model.step'))),
          previewHash: hash(await readFile(join(dir, 'model.stl'))),
          codeHash: hash(code),
          base: null,
          engine: result.engine,
          createdAt: new Date().toISOString(),
          measurements: result.measurements,
        }),
      )
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    } finally {
      await worker.terminate()
    }
  }
  await click('工作副本')
  await revise('return makeBox([-500,-500,-500],[500,500,500])', 1)
  await page
    .getByText(/候选 · /)
    .first()
    .waitFor()
  await click('核验几何')
  await page
    .locator('.design-versions aside')
    .filter({ hasText: '装配干涉' })
    .waitFor({ timeout: 60000 })
  assert(await button('重新核验几何').isDisabled())
  await assert.rejects(readFile(join(dir, 'V3.step')))
  await shot('12-geometry-failed')
  await click('修订候选尺寸')
  await revise('return makeBox([0,0,0],[24,18,5])', 2)
  await click('重新核验几何')
  await click('采纳为 V3.step')
  await page.getByText('V3.step · 未试装', { exact: true }).waitFor()
  await shot('13-v3')
  const adopted = JSON.parse(await readFile(join(dir, 'design.json'), 'utf8'))
  assert.deepEqual(adopted.trials, data.trials)
  assert.equal(adopted.versions[2].hash, hash(await readFile(join(dir, 'V3.step'))))

  assert.equal(await readFile(old, 'utf8'), bytes)
  assert.deepEqual(await readFile(join(dir, 'V1.step')), second)
  assert.deepEqual(await readFile(join(dir, 'V2.step')), original)
  assert.deepEqual(await readFile(join(project, '移动后.step')), original)
  console.log(
    'PASS design copy, V1, stop, relink, conversion, reuse, assembly, trial, switch, restart, geometry failure, revision and V3',
  )
} catch (e) {
  if (page && !page.isClosed()) {
    console.log((await page.locator('body').innerText()).slice(-1300))
    await shot('diagnostic')
  }
  throw e
} finally {
  await s?.close()
  await rm(root, { recursive: true, force: true })
  await assert.rejects(realpath(root), { code: 'ENOENT' })
}
