#!/usr/bin/env node
// ADR 0053 in a real Electron window: an affair is a folder in its project's 交办/ folder.
// New affairs land there, the save-location settings are gone, affairs saved the pre-0053 way
// (我的空间/Owner 事务 + userData/owner-directories) are moved on the next start, and a damaged
// journal turns its affair read-only without hiding the others. Isolated home and profile.
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/affair-in-project-smoke.mjs
import assert from 'node:assert/strict'
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeRoot, makeHome, firstUse } from './diary-acceptance-lib.mjs'

const root = await makeRoot('.cclink-affair-')
const s = await makeHome(root, 'affair')
const shots = process.env.AFFAIR_SHOTS ?? join(root, 'shots')
await mkdir(shots, { recursive: true })
const shot = (name) => s.page.screenshot({ path: join(shots, name + '.png') })
const exists = (path) => lstat(path).then(() => true, () => false)
const step = (text) => console.log('PASS', text)

const record = (title, ownerId, workspaceHome) => ({
  id: crypto.randomUUID(),
  title,
  goal: title,
  sources: [],
  confirmed: false,
  updated: 0,
  attempt: null,
  run: null,
  issue: '',
  result: null,
  method: null,
  research: { plan: null, phase: 'draft', chat: [], log: [], docs: [], report: null },
  ownerId,
  workspaceHome,
})

try {
  let page = await s.launch()
  const space = await firstUse(s)
  const project = join(s.home, '机器人项目')
  await mkdir(project)

  // 1. A new affair in project X is created in X/交办/<标题>/, nothing new in My Space.
  const make = (input) =>
    page.evaluate(async ({ home, name, affair }) => {
      const api = window.cclinkStudio
      const bot = await api.ownerProfiles.create({
        workspaceHome: home,
        name,
        avatar: { glyph: '研', color: 'blue' },
        roleRef: null,
        duty: '',
        level: 'ask',
      })
      return api.ownerDirectories.save({ ...affair, ownerId: bot.id }, 0)
    }, input)
  const inMine = await make({
    home: { kind: 'personal' },
    name: '个人助理',
    affair: record('个人读书笔记', null, { kind: 'personal' }),
  })
  await s.pickDirectory(project)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page
    .locator(`.project-strip-item[data-project-path="${project}"][aria-current="page"]`)
    .first()
    .waitFor()
  const inX = await make({
    home: { kind: 'local', path: project },
    name: '机器人助理',
    affair: record('机器人选型调研', null, { kind: 'local', path: project }),
  })
  const created = { inX, inMine }
  assert.equal(created.inX.directory.path, join(project, '交办', '机器人选型调研'))
  assert(await exists(join(project, '交办', '机器人选型调研', '事务.md')))
  assert(await exists(join(project, '交办', '机器人选型调研', '事务配置.md')))
  assert.equal(created.inMine.directory.path, join(space, '交办', '个人读书笔记'))
  assert(!(await exists(join(space, 'Owner 事务'))), '我的空间不应再有 Owner 事务')
  const journal = JSON.parse(
    await readFile(join(project, '交办', '机器人选型调研', '.owner.json'), 'utf8'),
  )
  assert(!('workspaceHome' in journal.record), '交办记录不应再存归属')
  step('1 在项目里新建的交办，文件夹在 <项目>/交办/<标题>/；我的空间没有 Owner 事务')

  // 2. Project X's left 交办 lists only its own affair.
  await page.locator('[data-project-nav-button]:not([aria-pressed="true"])').click().catch(() => {})
  await page.getByRole('button', { name: '交办', exact: true }).click()
  const tree = page.locator('.own-exec-tree')
  const listed = await page.evaluate(() => window.cclinkStudio.ownerDirectories.list())
  assert.deepEqual(listed.errors, [])
  assert.equal(listed.items.length, 2)
  // The affairs were saved through IPC directly; refresh the list as a user would.
  await tree.getByRole('button', { name: '刷新交办' }).click()
  await tree.locator(`[data-owner-row="${created.inX.id}"]`).waitFor()
  assert.equal(await tree.locator(`[data-owner-row="${created.inMine.id}"]`).count(), 0)
  await shot('2-project-handoffs')
  await tree.locator(`[data-owner-row="${created.inX.id}"] .own-tree-row`).click()
  const bar = page.locator(`[data-affair-home-bar="${created.inX.id}"]`)
  await page.locator('[data-affair-settings]').click()
  await bar.waitFor()
  assert.match(await bar.innerText(), /所在项目 机器人项目/)
  assert.match(await bar.innerText(), /机器人项目\/交办\/机器人选型调研/)
  assert.equal(await page.getByLabel('改归属').count(), 0)
  await shot('2b-affair-location')
  step('2 项目左栏只列本项目的交办；交办页写明所在项目和文件位置，没有“改归属”')

  // 4. Bot 全局默认 has no save location any more.
  await page.getByRole('button', { name: 'Studio 设置' }).click()
  await page.getByRole('button', { name: 'Bot 全局默认' }).click()
  await page.getByRole('heading', { name: 'Bot 全局默认' }).waitFor()
  assert.equal(await page.getByText('新事务保存位置').count(), 0)
  await shot('4-bot-defaults')
  step('4 Bot 全局默认里不再有“新事务保存位置”')

  // 7. A damaged journal makes that affair read-only and keeps the others listed.
  const marker = join(project, '交办', '机器人选型调研', '.owner.json')
  const good = await readFile(marker, 'utf8')
  await writeFile(marker, '{ 坏了')
  const broken = await page.evaluate(() => window.cclinkStudio.ownerDirectories.list())
  assert(broken.errors.some((e) => e.includes('无法读取') && e.includes('机器人选型调研')))
  assert(broken.items.some((a) => a.id === created.inMine.id))
  await writeFile(marker, good)
  const healed = await page.evaluate(() => window.cclinkStudio.ownerDirectories.list())
  assert.deepEqual(healed.errors, [])
  assert(healed.items.some((a) => a.id === created.inX.id))
  step('7 交办记录损坏时只读并说明原因，其他交办照常；恢复后回到正常')

  // 5. Affairs saved the pre-0053 way are moved into their project on the next start.
  await s.close()
  const legacy = join(s.profile, 'owner-directories')
  const oldBase = join(space, 'Owner 事务')
  await mkdir(oldBase)
  const oldFolder = join(oldBase, '旧的个人调研')
  await rename(created.inMine.directory.path, oldFolder)
  const stat = await lstat(oldFolder)
  await mkdir(legacy, { recursive: true })
  await writeFile(
    join(legacy, created.inMine.id),
    JSON.stringify({ path: oldFolder, ino: stat.ino, dev: stat.dev }),
  )
  await rm(join(s.profile, 'affairs'), { recursive: true, force: true })
  page = await s.launch()
  const after = await page.evaluate(() => window.cclinkStudio.ownerDirectories.list())
  assert.deepEqual(after.errors, [])
  const moved = after.items.find((a) => a.id === created.inMine.id)
  assert.equal(moved?.directory.path, join(space, '交办', '旧的个人调研'))
  assert.equal(moved.title, '个人读书笔记')
  assert(!(await exists(oldBase)), '迁移后旧的 Owner 事务目录应已删除')
  assert(!(await readdir(legacy)).includes(created.inMine.id), '旧登记应已删除')
  assert(await exists(legacy + '.bak-pre-0053'), '迁移前应有备份')
  assert(after.items.some((a) => a.id === created.inX.id))
  step('5 旧版保存在 我的空间/Owner 事务 的交办，重启后迁入 我的空间/交办，内容完整、留有备份')
  await s.close()
  console.log('PASS affair-in-project', root)
} catch (e) {
  await s.fail(e)
}
