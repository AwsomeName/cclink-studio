// Real Electron, disposable app profile, current out/ build. An affair whose agreed sources
// cannot finish a required outcome: the user sees the per-outcome judgment and three choices,
// and confirming a revision goes through the main process and is written to 事务配置.md.
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'
const dir = await makeRoot('.cclink-owner-blocked-')
const session = await makeHome(dir, 'desktop')
const shots = process.env.OWNER_BLOCKED_SHOTS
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
const snap = (page, name) => shots && page.screenshot({ path: join(shots, name + '.png') })
try {
  const page = await session.launch()
  await firstUse(session)
  // Seed two stopped affairs through the same IPC the app uses: confirm, read, then stop.
  const seeded = await page.evaluate(
    async ({ repo, url, quote, blocks }) => {
      const api = window.cclinkStudio.ownerDirectories
      const { id: ownerId } = await window.cclinkStudio.ownerProfiles.create({
        name: '研究员',
        workspaceHome: { kind: 'personal' },
        roleRef: null,
        duty: '核对资料',
        level: 'edits',
        avatar: { glyph: '研', color: 'blue' },
      })
      const ids = []
      for (const [n, block] of blocks.entries()) {
        const id = crypto.randomUUID()
        const title = n ? '联网未启用的停下事务' : '甲状腺乳头状癌 XXX 与 SII'
        let a = await api.save(
          {
            id,
            title,
            ownerId,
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
  assert.match(await row.innerText(), /缺证据/)
  await snap(page, 'blocked-01-list')
  await row.locator('.own-tree-row').first().click()

  const block = page.locator('[data-owner-block="sources"]')
  await block.waitFor()
  assert.match(await block.innerText(), /相关论文推荐表[\s\S]*缺证据|缺证据[\s\S]*相关论文推荐表/)
  assert.match(await block.innerText(), /SII 的定义与计算式/)
  await page.locator('.own-board-status a').click()
  const card = page.locator('[data-desk-ask="' + seeded[0] + '"]')
  await card.getByRole('button', { name: '按现有证据先交付' }).waitFor()
  await snap(page, 'blocked-02-decide')
  await card.getByRole('button', { name: '补充来源并继续' }).click()
  await card
    .getByText(/cBioPortal\/cbioportal/)
    .first()
    .waitFor()
  await snap(page, 'blocked-03-confirm')
  await card.getByRole('button', { name: '确认修订并继续' }).click()
  await page.waitForFunction(
    async (id) =>
      (await window.cclinkStudio.ownerDirectories.get(id)).research.amendments?.length === 1,
    seeded[0],
  )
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
  const offline = page.locator('[data-desk-ask="' + seeded[1] + '"]')
  await offline.getByRole('button', { name: '补充来源并继续' }).click()
  await offline.getByRole('alert').waitFor()
  assert.equal(await offline.getByRole('button', { name: '确认修订并继续' }).count(), 0)
  await snap(page, 'blocked-05-web-off')
  console.log('owner blocked smoke ok', {
    phaseAfterConfirm: saved.research.phase,
    issue: saved.issue,
  })
} catch (e) {
  if (shots) await session.page.screenshot({ path: join(shots, 'failed.png') }).catch(() => {})
  throw e
} finally {
  await session.close()
  await rm(dir, { recursive: true, force: true })
}
