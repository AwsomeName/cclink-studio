// Real Electron, disposable app profile, current out/ build. An affair whose agreed sources
// cannot finish a required outcome: the user sees the per-outcome judgment and three choices,
// and confirming a revision goes through the main process and is written to 事务配置.md.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electron from 'electron'
const root = resolve(import.meta.dirname, '..'),
  dir = await mkdtemp(join(tmpdir(), 'studio-owner-blocked-'))
const shots = process.env.OWNER_BLOCKED_SHOTS
for (const k of ['home', 'documents', 'profile']) await mkdir(join(dir, k))
await writeFile(
  join(dir, 'profile/settings.json'),
  JSON.stringify({ componentSetupPageSeenVersion: 2 }),
)
const launcher = join(dir, 'launch.cjs')
await writeFile(
  launcher,
  `const {app}=require('electron');app.setPath('home',${JSON.stringify(join(dir, 'home'))});app.setPath('documents',${JSON.stringify(join(dir, 'documents'))});app.setAppPath(${JSON.stringify(root)});require(${JSON.stringify(resolve(root, 'out', 'main/index.js'))})`,
)
const repo = 'BioinformaticsFMRP/TCGAbiolinks'
const url = 'https://github.com/' + repo + '/blob/' + '1'.repeat(40) + '/vignettes/subtypes.Rmd'
const quote = 'Integrated Genomic Characterization of Papillary Thyroid Carcinoma'
const blockOf = (proposal) => ({
  kind: 'sources',
  reason: '两个仓库里没有 SII 的定义，也没有近期直接研究这一关联的论文，照原来源再查不会有新证据。',
  outcomes: [
    { index: 1, state: 'miss', why: '只核实到 2014 年的基因组论文' },
    { index: 2, state: 'ok', why: '亚型资料与差异表达教程原文' },
  ],
  gaps: [
    { text: 'SII 的定义与计算式', why: '软件仓库里没有，需要临床文献原文', required: true },
    { text: '可配对血常规的公开队列', why: '仓库只有格式说明和测试样例', required: false },
  ],
  proposal,
  at: Date.now(),
})
const app = await _electron.launch({
  executablePath: electron,
  args: [launcher],
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '',
    ELECTRON_RENDERER_URL: '',
    CCLINK_STUDIO_TEST_USER_DATA_PATH: join(dir, 'profile'),
  },
})
const snap = (page, name) => shots && page.screenshot({ path: join(shots, name + '.png') })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(18000)
  await page.locator('.main-window').waitFor()
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1340, 860),
  )
  // First use of 我的空间 creates the personal space that Owner affair directories live in.
  const start = page.getByRole('button', { name: '开始使用', exact: true })
  if (!(await start.isVisible().catch(() => false)))
    await page.getByRole('button', { name: '我的空间', exact: true }).first().click()
  await start.click()
  await start.waitFor({ state: 'detached' })
  // Seed two stopped affairs through the same IPC the app uses: confirm, read, then stop.
  const seeded = await page.evaluate(
    async ({ repo, url, quote, blocks }) => {
      const api = window.cclinkStudio.ownerDirectories
      const ids = []
      for (const [n, block] of blocks.entries()) {
        const id = crypto.randomUUID()
        const title = n ? '联网未启用的停下事务' : '甲状腺乳头状癌 XXX 与 SII'
        let a = await api.save(
          {
            id,
            title,
            goal: '调研 XXX 在甲状腺乳头状癌中的表达及与 SII 的相关性',
            sources: [],
            confirmed: false,
            updated: Date.now(),
            attempt: null,
            run: null,
            issue: '',
            result: null,
            method: null,
            research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
          },
          0,
        )
        a.research.plan = {
          scope: '表达、临床与 SII 四个环节',
          output: '面向初学者的中文调研简报',
          repos: [repo],
          outcomes: [
            { text: '相关论文推荐表', required: true },
            { text: '开源项目对照', required: true },
          ],
        }
        a.research.phase = 'ready'
        a = await api.save(a, a.directory.revision)
        a = await api.confirm(id, a.directory.revision)
        a.research.docs = [
          {
            repo,
            url,
            path: 'vignettes/subtypes.Rmd',
            startLine: 101,
            text: quote,
            sha: 'a'.repeat(40),
            at: 1,
          },
        ]
        a.research.phase = 'decide'
        a.research.block = block
        a.research.chat.push({ who: 'Owner', text: block.reason })
        a = await api.save(a, a.directory.revision)
        ids.push(id)
      }
      return ids
    },
    {
      repo,
      url,
      quote,
      blocks: [
        blockOf({ repos: ['cBioPortal/cbioportal'], folders: [], web: false, why: '队列研究说明' }),
        blockOf({ repos: [], folders: [], web: true, why: '论文摘要页能给出定义' }),
      ],
    },
  )
  // The Owner list is read at startup; reload so the window reads the seeded affairs.
  await page.reload()
  await page.locator('.main-window').waitFor()
  // Affairs live in the project's 交办 (ADR 0042); without a home they belong to My Space.
  await page.getByRole('button', { name: '交办', exact: true }).click()
  const tree = page.locator('.own-exec-tree')
  await tree.waitFor()
  const rowOf = (title) => tree.locator('[data-owner-row]', { hasText: title }).first()
  const row = rowOf('甲状腺乳头状癌 XXX 与 SII')
  await row.waitFor()
  assert.match(await row.innerText(), /待你决定/)
  await snap(page, 'blocked-01-list')
  await row.locator('.own-tree-row').first().click()

  const block = page.locator('[data-owner-block="sources"]')
  await block.waitFor()
  assert.match(await block.innerText(), /相关论文推荐表[\s\S]*缺证据|缺证据[\s\S]*相关论文推荐表/)
  assert.match(await block.innerText(), /SII 的定义与计算式/)
  const decide = page.locator('[data-owner-decide="sources"]')
  const text = await decide.innerText()
  for (const option of ['扩大来源', '先交付已核实部分', '改目标'])
    assert.ok(text.includes(option), '缺少选项：' + option)
  assert.ok(!(await page.getByRole('button', { name: '从这里继续' }).count()), '不应原样重跑')
  assert.match(await page.locator('[data-owner-chips]').innerText(), /待你决定/)
  await snap(page, 'blocked-02-decide')

  await decide.getByRole('button', { name: '查看约定修订' }).click()
  const confirm = page.locator('[data-owner-confirm-revision]')
  await confirm.waitFor()
  assert.match(await confirm.innerText(), /\+ 来源：cBioPortal\/cbioportal/)
  assert.match(await page.locator('[data-owner-chips]').innerText(), /等我确认/)
  await snap(page, 'blocked-03-confirm')
  await confirm.getByRole('button', { name: '确认修订并继续' }).click()
  await confirm.waitFor({ state: 'detached' })
  const saved = await page.evaluate(
    async (id) =>
      (await window.cclinkStudio.ownerDirectories.list()).items.find((x) => x.id === id),
    seeded[0],
  )
  assert.deepEqual(saved.research.plan.repos, [repo, 'cBioPortal/cbioportal'])
  assert.equal(saved.research.amendments.length, 1)
  assert.equal(saved.research.docs.length, 1)
  const config = await page.evaluate(
    (id) => window.cclinkStudio.ownerDirectories.preview(id, '事务配置.md'),
    seeded[0],
  )
  assert.match(config, /已确认的约定 · v2/)
  assert.match(config, /增加来源：cBioPortal\/cbioportal；只补：SII 的定义与计算式/)
  await snap(page, 'blocked-04-after-confirm')

  // Without the web service, widening to the web points to settings instead of a revision.
  await rowOf('联网未启用的停下事务').locator('.own-tree-row').first().click()
  const offline = page.locator('[data-owner-decide="sources"]')
  await offline.getByText('本机还不能联网', { exact: false }).waitFor()
  assert.equal(await offline.getByRole('button', { name: '查看约定修订' }).count(), 0)
  await snap(page, 'blocked-05-web-off')
  console.log('owner blocked smoke ok', {
    phaseAfterConfirm: saved.research.phase,
    issue: saved.issue,
  })
} catch (e) {
  if (shots)
    await (await app.firstWindow()).screenshot({ path: join(shots, 'failed.png') }).catch(() => {})
  throw e
} finally {
  await app.close().catch(() => {})
  await rm(dir, { recursive: true, force: true })
}
