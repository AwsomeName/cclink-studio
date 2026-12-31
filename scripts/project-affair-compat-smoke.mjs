// Uses the built Electron application with a disposable profile. No model, upload or publication.
import { selectCapability } from './sidebar-entry-lib.mjs'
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
  const archive = join(project, '旧档.longterm.md')
  await writeFile(archive, '历史原文')
  const page = await s.launch({})
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const show = async () => {
    if (!(await page.locator('.project-affair-sidebar').isVisible()))
      await selectCapability(page, '交办')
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
  const catalog = await page.evaluate(() => window.cclinkStudio.projectAffair.listProjectAffairs())
  assert.deepEqual(catalog.data, [])
  assert.equal(await readFile(join(folder, '事务.md'), 'utf8'), '# 旧调研\n')
  assert.equal(JSON.parse(await readFile(join(folder, '.owner.json'), 'utf8')).record.id, id)
  console.log('✓ 旧调研不进入清单，保留原件和 journal')
  const views = {
    writing: '.work-task-header',
    'board-check': '[role="tab"]:has-text("板子")',
    publishing: '.publishing-top',
    'part-edit': '[role="tab"]:has-text("3D")',
    'ai-video': '[role="tab"]:has-text("预览")',
    custom: 'h1:has-text("专业custom")',
  }
  const paths = await page.evaluate(
    async ({ project, modes }) => {
      const api = window.cclinkStudio.workTask
      const paths = {}
      for (const mode of modes) {
        const title = '专业' + mode
        if (mode === 'publishing') {
          const rejected = await api.create({ title, mode, resources: [], goal: '原始要求' })
          if (rejected.success || !rejected.error.includes('已停止新建'))
            throw Error('发布短工作仍可新建')
          continue
        }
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
            : await api.create({ title, mode, resources: [], goal: '原始要求' })
        if (!r.success) throw Error(mode + r.error)
        paths[mode] = (r.data.snapshot ?? r.data).path
      }
      return paths
    },
    { project, modes: Object.keys(views) },
  )
  paths.publishing = join(project, '专业publishing.work.md')
  const legacy = (await readFile(paths.writing, 'utf8'))
    .replace('专业writing', '专业publishing')
    .replace('mode: writing', 'mode: publishing')
    .replace(/^id: .+$/m, 'id: ' + randomUUID())
  await writeFile(paths.publishing, legacy)
  const originals = new Map()
  for (const p of Object.values(paths)) originals.set(p, await readFile(p, 'utf8'))
  for (const [mode, selector] of Object.entries(views)) {
    await show()
    const item = page.locator('[data-project-affair] button').filter({ hasText: '专业' + mode })
    await item.click({ timeout: 12000 })
    await page.locator(selector).filter({ visible: true }).first().waitFor({ timeout: 12000 })
    if (mode !== 'custom')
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
  await selectCapability(page, '写作')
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
      const catalog = await window.cclinkStudio.projectAffair.listProjectAffairs()
      const work = await api.list()
      return {
        paths: catalog.data.map((i) => i.path).sort(),
        direct: work.data.map((i) => i.path).sort(),
      }
    })
  const before = await check(page)
  assert.deepEqual(before.direct, Object.values(paths).sort())
  assert.deepEqual(before.paths, before.direct)
  await s.close()
  const again = await s.launch({})
  await again
    .locator(`.project-strip-item[data-project-path="${project}"][aria-current="page"]`)
    .first()
    .waitFor()
  assert.deepEqual(await check(again), before)
  assert.equal(await readFile(archive, 'utf8'), '历史原文')
  console.log('✓ 两个入口读取同一批原件，重启不列出或改动旧档')
} catch (e) {
  if (s?.page && !s.page.isClosed())
    console.error((await s.page.locator('body').innerText()).slice(0, 950))
  throw e
} finally {
  await s?.close()
  await rm(root, { recursive: true, force: true })
}
