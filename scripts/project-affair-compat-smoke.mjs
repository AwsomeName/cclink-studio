// Uses the built Electron application with a disposable profile. No model, upload or publication.
import { createHash, randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'
const root = await mkdtemp(join(tmpdir(), 'affair-compat-'))
let s
try {
  s = await makeHome(root, 'desktop', { browserAutomationMode: 'legacy-cdp', background: true })
  const project = join(s.home, '本地样机')
  const folder = join(project, '交办', '旧调研')
  await mkdir(folder, { recursive: true })
  const id = randomUUID()
  const record = {
    id,
    title: '旧调研',
    goal: '检验光学参数',
    sources: [],
    confirmed: false,
    updated: 1,
    attempt: null,
    run: null,
    issue: '',
    result: null,
    method: null,
    research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
  }
  const hashes = {}
  for (const [name, content] of Object.entries({
    '事务.md': '# 旧调研\n',
    '工作记录.md': '# 工作记录\n\n原始备注\n',
  })) {
    await writeFile(join(folder, name), content)
    hashes[name] = createHash('sha256').update(content).digest('hex')
  }
  await writeFile(
    join(folder, '.owner.json'),
    JSON.stringify({
      version: 1,
      revision: 1,
      pending: false,
      record,
      hashes,
      history: [{ at: 1, text: '原始备注' }],
    }),
  )
  await writeFile(join(project, '样本.md'), '样本')
  const page = await s.launch({})
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const show = async () => {
    if (!(await page.locator('.own-exec-tree').isVisible())) await button('交办').click()
    await button('刷新交办').click()
  }
  await s.pickDirectory(project)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator(`.project-strip-item[data-project-path="${project}"][aria-current="page"]`)
    .first()
    .waitFor()
  await show()
  const row = page.locator('[data-owner-row="' + id + '"]')
  await row.getByRole('button', { name: '展开' }).click({ timeout: 12000 })
  await row.getByText('迁为项目交办').click()
  await row.getByText('备份并迁移').click()
  await page.getByLabel('方案.md', { exact: true }).waitFor({ timeout: 12000 })
  await button('记录').click()
  await page.locator('.project-affair pre').filter({ hasText: '原始备注' }).waitFor()
  assert.equal(await row.count(), 0)
  assert.match(await readFile(join(folder, '事务.md'), 'utf8'), new RegExp(id))
  console.log('✓ 原路径迁移旧调研，保留编号和历史，移除旧写入口')
  const views = {
    writing: '.work-task-header',
    'board-check': '[role="tab"]:has-text("板子")',
    publishing: '.publishing-top',
    'part-edit': '[role="tab"]:has-text("3D")',
    'ai-video': '[role="tab"]:has-text("预览")',
    custom: 'h1:has-text("专业custom")',
    longterm: '.longterm-view',
  }
  const paths = await page.evaluate(
    async ({ project, modes }) => {
      const api = window.cclinkStudio.workTask
      const paths = {}
      for (const mode of modes) {
        const title = '专业' + mode
        const r =
          mode === 'custom'
            ? await api.review({
                kind: 'create',
                root: project,
                title,
                input: {
                  source: '粘贴',
                  request: '',
                  rows: [{ name: '样机', category: '问题', price: 1, days: 1 }],
                  mode: {
                    id: crypto.randomUUID(),
                    version: 1,
                    rules: {
                      name: '复盘',
                      kind: 'review',
                      priority: 'price',
                      price: 100,
                      days: 12,
                      group: true,
                      instructions: '',
                      output: '结论',
                      fields: [{ name: '建议', required: true }],
                    },
                  },
                },
              })
            : mode === 'longterm'
              ? await api.createLongterm({
                  title,
                  duty: '检查样本',
                  resources: ['样本.md'],
                  schedule: { kind: 'daily', time: '08:00', timezone: 'UTC' },
                  rules: [],
                  trialRun: false,
                })
              : await api.create({ title, mode, resources: [], goal: '原始要求' })
        if (!r.success) throw Error(mode + r.error)
        paths[mode] = (r.data.snapshot ?? r.data).path
      }
      return paths
    },
    { project, modes: Object.keys(views) },
  )
  const originals = new Map()
  for (const p of Object.values(paths)) originals.set(p, await readFile(p, 'utf8'))
  for (const [mode, selector] of Object.entries(views)) {
    await show()
    const item = page.locator('[data-project-affair] button').filter({ hasText: '专业' + mode })
    await item.click({ timeout: 12000 })
    await page.locator(selector).filter({ visible: true }).first().waitFor({ timeout: 12000 })
    if (!['custom', 'longterm'].includes(mode))
      await page
        .locator('.work-task-header h2')
        .filter({ hasText: '专业' + mode })
        .waitFor()
    console.log('✓ 项目交办打开原视图', mode)
  }
  for (const [p, original] of originals) assert.equal(await readFile(p, 'utf8'), original)
  await show()
  await page.locator('[data-project-affair] button').filter({ hasText: '专业writing' }).click()
  const details = page.locator('.work-task-details:visible')
  const detailTab = page.getByRole('tab', { name: '详情', exact: true })
  await detailTab.click()
  await details.getByText('修改', { exact: true }).click()
  await details.locator('textarea').fill('交办修改后的目标')
  await details.getByText('保存', { exact: true }).click()
  await details.getByText('交办修改后的目标').waitFor()
  await page.locator('.activity-bar').getByRole('button', { name: '写作', exact: true }).click()
  await page.locator('.work-task-sidebar[aria-label="写作"]').getByText('专业writing').click()
  await detailTab.click()
  await details.getByText('交办修改后的目标').waitFor()
  await details.getByText('修改', { exact: true }).click()
  await details.locator('textarea').fill('不能覆盖磁盘')
  await page.evaluate(async (path) => {
    const api = window.cclinkStudio.workTask
    const original = await api.read({ path })
    const result = await api.updateGoal({
      path,
      expectedHash: original.data.hash,
      goal: '另一个入口修改的目标',
    })
    if (!result.success) throw Error(result.error)
  }, paths.writing)
  await details.getByRole('alert').waitFor()
  assert.ok(await details.getByText('保存', { exact: true }).isDisabled())
  assert.equal(await details.locator('textarea').inputValue(), '不能覆盖磁盘')
  await details.getByText('取消', { exact: true }).click()
  await details.getByText('另一个入口修改的目标').waitFor()
  assert.match(await readFile(paths.writing, 'utf8'), /另一个入口修改的目标/)
  console.log('✓ 交办与写作共用目标，冲突保留编辑稿且不覆盖外部修改')
  const check = async (p) =>
    p.evaluate(async () => {
      const api = window.cclinkStudio.workTask
      const catalog = await api.listProjectAffairs()
      const duties = await api.listLongterm()
      const work = await api.list()
      return {
        paths: catalog.data.map((i) => i.path).sort(),
        direct: [...duties.data, ...work.data].map((i) => i.path).sort(),
        clock: duties.data[0].scheduledTask,
      }
    })
  const before = await check(page)
  assert.ok(before.clock)
  assert.deepEqual(before.direct, Object.values(paths).sort())
  assert.deepEqual(before.paths, [...before.direct, join(folder, '事务.md')].sort())
  await s.close()
  const again = await s.launch({})
  await again
    .locator(`.project-strip-item[data-project-path="${project}"][aria-current="page"]`)
    .first()
    .waitFor()
  assert.deepEqual(await check(again), before)
  console.log('✓ 两个入口读取同一批原件，重启不重建任务或更换定时登记')
} catch (e) {
  if (s?.page && !s.page.isClosed())
    console.error((await s.page.locator('body').innerText()).slice(0, 950))
  throw e
} finally {
  await s?.close()
  await rm(root, { recursive: true, force: true })
}
