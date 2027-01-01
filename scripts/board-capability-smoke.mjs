// Opt-in. Real Electron, isolated Studio state and synthetic files.
import { mkdir, readFile, writeFile, rm, mkdtemp, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { makeHome } from './diary-acceptance-lib.mjs'
import { selectCapability } from './sidebar-entry-lib.mjs'
const shots = resolve(process.argv[2] || '.cache/agent-artifacts/board-capability')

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
  const board = join(project, '主板')
  const second = join(project, '副板')
  const report = join(board, '检查报告.md')
  const pcb =
    '|RECORD=Board|FILENAME=PCB 5.0 Binary File|VERSION=5.00|KIND0=0|VX0=0mil|VY0=0mil|KIND1=0|VX1=1000mil|VY1=0mil|KIND2=0|VX2=1000mil|VY2=1000mil|KIND3=0|VX3=0mil|VY3=1000mil\n|RECORD=Track|LAYER=TOP|X1=100mil|Y1=100mil|X2=200mil|Y2=200mil|WIDTH=10mil\n|RECORD=Component|ID=0|X=500mil|Y=300mil|LAYER=TOP|ROTATION=90|SOURCEDESIGNATOR=U5|PATTERN=SOIC8|COMMENT=LM358'
  for (const dir of [board, second]) {
    await mkdir(dir)
    await writeFile(
      join(dir, 'bom_Main.csv'),
      'Designator,Value,Footprint\nU5,LM358,SOIC8\nR1,10k,0402\n',
    )
  }
  await writeFile(join(board, 'coord_Main.csv'), 'Designator,X,Y\nR1,1,1\n')
  await writeFile(join(board, 'Main.PcbDoc'), pcb)
  await writeFile(report, '手工打样记录 C0402 V2')
  const old = join(project, '评测.work.md')
  const bytes = `---
cclink: work/1
id: 2c1e7f4a-1b2c-4d3e-8f90-123456789abc
title: 样机评测
mode: board-check
status: running
resources:
  - path: 主板
    access: read
requirements: []
on_finish: confirm-then-commit
created: '2026-11-30T16:20:00+08:00'
---

## 要做什么

核对续航数据

## 记录

- 曾编辑正文
`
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

  const bound = () =>
    page.locator('.bound-video-title').filter({ hasText: '硬件生产专属会话 · 主板' }).waitFor()
  await start()
  await open(project)
  await selectCapability(page, '硬件生产')
  const sidebar = page.locator('.board-sidebar')
  const select = (name) => sidebar.getByRole('button', { name, exact: true }).click()
  await select('主板')
  await bound()
  await select('检查生产资料')
  await button('检查报告.md').click()
  const article = page.locator('.board-workspace article')
  const ref = article.getByRole('button', { name: 'U5', exact: true }).first()
  await page.locator('.board-workspace article button').first().waitFor()
  await shot('01-report')
  await ref.click()
  await page.getByText('坐标文件里没有这个位号', { exact: true }).waitFor()
  await page.getByText('300%', { exact: true }).first().waitFor()
  await shot('02-locate')
  await button('查看 BOM 行').click()
  await page.locator('tr.current button').first().click()
  await button('查看坐标表').click()
  await page
    .locator('.board-scroll')
    .getByText(/没有位号 U5/)
    .waitFor()
  await shot('03-coordinates')
  await writeFile(report, (await readFile(report, 'utf8')) + '\n手写尾注')
  await select('检查生产资料')
  await button('检查报告.md').click()
  await article.getByText('手写尾注', { exact: true }).waitFor()
  const text = await readFile(report, 'utf8')
  assert.ok(text.startsWith('手工打样记录 C0402 V2') && text.endsWith('手写尾注'))
  assert.equal(text.match(/cclink:production:start/g).length, 1)
  await chat().fill('核对 U5')
  await select('副板')
  await page.getByText(/没有找到 Altium PCB/).waitFor()
  await shot('04-missing')
  await writeFile(join(second, '检查报告.md'), '手写记录')
  await writeFile(join(second, 'Bad.PcbDoc'), 'broken')
  await select('检查生产资料')
  await button('重试检查').waitFor()
  await shot('04-error')
  await writeFile(join(second, 'Bad.PcbDoc'), pcb)
  await button('重试检查').click()
  await page.locator('.board-drawing .altium-preview').waitFor()
  assert.ok((await readFile(join(second, '检查报告.md'), 'utf8')).startsWith('手写记录'))
  await select('主板')
  await bound()
  assert.equal(await chat().textContent(), '核对 U5')
  await open(other)
  await item(project).click()
  await active(project)
  await bound()
  await page.locator('.board-workspace article button').first().waitFor()
  await shot('05-switch')
  await s.close()
  await start()
  await active(project)
  await bound()
  await page.locator('.board-workspace article button').first().waitFor()
  assert.equal(await chat().textContent(), '核对 U5')
  await shot('06-restart')
  await page.locator('.board-sidebar').locator('summary').last().click()
  await page.locator('.board-sidebar').locator('details button').last().click()
  await button('用硬件生产继续').click()
  await bound()
  await page.waitForFunction(() =>
    document.querySelector('.agent-input')?.textContent?.includes('核对续航数据'),
  )
  assert.equal(await readFile(old, 'utf8'), bytes)
  await shot('07-history')
  console.log('PASS board report, navigation, project switch, restart, history')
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
