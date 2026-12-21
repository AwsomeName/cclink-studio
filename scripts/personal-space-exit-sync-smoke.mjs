// Real Electron + real Git, synthetic diary text only. The "GitHub" is a bare repository inside
// a temporary test folder; nothing touches the user's own My Space, accounts or network.
//
// Mac mini (A) saves a diary line: it stays local ("待上传"). Quitting Studio uploads it once.
// A then saves again while the remote is unreachable and quits: quitting stays bounded, the text
// stays on A, and the next start shows it is still waiting. After the remote comes back a manual
// round sends it, and MacBook Pro (B) gets both lines on first use.
//
// Run after: electron-vite build --outDir .cache/space-sync-build
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

process.env.DIARY_BUILD ||= '.cache/space-sync-build'
const { makeHome, writeDiary, firstUse, SPACE_DIARY } = await import('./diary-acceptance-lib.mjs')

const exec = promisify(execFile)
const git = async (cwd, args) =>
  (
    await exec('git', ['-c', 'credential.helper=', ...args], {
      cwd,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
  ).stdout.trim()
const waitFor = async (what, check, ms = 30_000) => {
  const end = Date.now() + ms
  for (;;) {
    const value = await check().catch(() => null)
    if (value) return value
    if (Date.now() > end) throw Error('等待超时：' + what)
    await new Promise((r) => setTimeout(r, 300))
  }
}

const root = await realpath(await mkdtemp(join(tmpdir(), 'space-exit-sync-')))
const shots = process.argv[2] || null
console.log('Isolated test folder:', root)
const result = {}
const now = new Date()
const mm = String(now.getMonth() + 1).padStart(2, '0')
const dd = String(now.getDate()).padStart(2, '0')
const file = `${now.getFullYear()}/${mm}/${mm}${dd}_周${'日一二三四五六'[now.getDay()]}.md`
const rel = `${SPACE_DIARY}/${file}`

const a = await makeHome(root, 'mac-mini')
const b = await makeHome(root, 'macbook-pro', { appHome: root })
const remote = join(a.home, 'remote.git')
const spaceA = join(a.home, 'CCLink Studio', '我的空间')
const remoteText = () => git(remote, ['show', `main:${rel}`]).catch(() => '')
const remoteCommits = async () =>
  Number(await git(remote, ['rev-list', '--count', 'main']).catch(() => '0'))
const statusBar = (page) => page.locator('.diary-sync').first().innerText()
const shot = async (page, name) => {
  if (shots) await page.screenshot({ path: join(shots, name + '.png') })
}
const typeLine = async (page, text) => {
  const editor = page.locator('.personal-diary-home .tiptap[contenteditable=true]').first()
  await editor.waitFor()
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText(text)
  await waitFor('自动保存到本机', async () =>
    (await readFile(join(spaceA, rel), 'utf8')).includes(text),
  )
}

try {
  await git(root, ['init', '--bare', '--initial-branch=main', remote])
  await writeDiary(spaceA, SPACE_DIARY, file, '# 今天\n上午写了计划\n')

  // 1. First use on the Mac mini with the private repository's address.
  let page = await a.launch()
  page.on('dialog', (d) => void d.accept())
  await firstUse(a)
  await page.locator('.status-bar .diary-sync').click()
  const panel = page.getByRole('region', { name: '我的空间同步' })
  await panel.getByRole('button', { name: /连接已有仓库/ }).click()
  await panel.getByLabel('Git 项目地址').fill(remote)
  await panel.getByRole('button', { name: '检查仓库' }).click()
  await panel.getByRole('button', { name: '确认连接并双向同步' }).click()
  await waitFor('首次同步上传', async () => (await remoteText()).includes('上午写了计划'))
  await waitFor('底栏显示已同步', async () => /已同步/.test(await statusBar(page)))

  // 2. Saving only writes this Mac.
  await page
    .locator('.workspace-sidebar-shell')
    .getByRole('button', { name: '今天', exact: true })
    .click()
  const before = await remoteCommits()
  await typeLine(page, '下午沿河散步')
  result.afterSave = await waitFor('底栏显示待上传', async () => {
    const text = await statusBar(page)
    return /待上传/.test(text) && text
  })
  await new Promise((r) => setTimeout(r, 2_000))
  assert.equal(await remoteCommits(), before, '保存后不应立即上传')
  await shot(page, 'exit-sync-1-pending')

  // 3. Quitting Studio uploads once.
  let started = Date.now()
  await a.close()
  result.quitOnlineMs = Date.now() - started
  assert.match(await remoteText(), /下午沿河散步/, '正常退出应上传待上传内容')
  assert.equal(await remoteCommits(), before + 1, '退出只产生一次上传')

  // 4. Save again, lose the network, quit: bounded, and the text stays here.
  page = await a.launch()
  page.on('dialog', (d) => void d.accept())
  await page.locator('.personal-diary-home').first().waitFor()
  await waitFor('重新进入后已同步', async () => /已同步/.test(await statusBar(page)))
  await typeLine(page, '晚上读了两章书')
  await waitFor('底栏显示待上传', async () => /待上传/.test(await statusBar(page)))
  await rename(remote, remote + '.offline')
  started = Date.now()
  await a.close()
  result.quitOfflineMs = Date.now() - started
  assert.ok(result.quitOfflineMs < 25_000, '断网时退出必须有界')
  assert.match(await readFile(join(spaceA, rel), 'utf8'), /晚上读了两章书/)

  // 5. Next start: still waiting, and the sync page says why.
  page = await a.launch()
  page.on('dialog', (d) => void d.accept())
  await page.locator('.personal-diary-home').first().waitFor()
  const waiting = await page.evaluate(
    (p) => window.cclinkStudio.git.getPersonalSpaceSyncStatus(p),
    spaceA,
  )
  result.afterOfflineQuit = waiting
  assert.ok(waiting.pendingFiles >= 1, '重启后仍应显示待上传')
  assert.equal(waiting.lastExit?.outcome, 'failed')
  result.statusBarAfterRestart = await statusBar(page)
  await page.locator('.diary-sync').first().click()
  result.syncPageNote = await waitFor('同步页说明上次退出', async () => {
    const text = await page.locator('body').innerText()
    return /上次退出 Studio/.test(text) && text.match(/上次退出 Studio[^\n]*/)[0]
  })
  await shot(page, 'exit-sync-2-restart')

  // 6. Network back: a manual round sends it exactly once.
  await rename(remote + '.offline', remote)
  const sent = await remoteCommits()
  await page
    .getByRole('region', { name: '我的空间同步' })
    .getByRole('button', { name: '重试同步' })
    .click()
  await waitFor('重试后底栏更新', async () => /已同步/.test(await statusBar(page)))
  assert.match(await remoteText(), /晚上读了两章书/)
  assert.equal(await remoteCommits(), sent + 1)
  result.records = (
    await page.evaluate((p) => window.cclinkStudio.git.listSyncEvents(p), spaceA)
  ).map((e) => `${e.trigger ?? '-'}:${e.outcome}${e.reasonCode ? ':' + e.reasonCode : ''}`)
  assert.ok(result.records.some((r) => r.startsWith('exit:succeeded')))
  assert.ok(result.records.some((r) => r.startsWith('exit:failed')))
  await a.close()

  // 7. The MacBook Pro gets both lines from the same repository.
  const pageB = await b.launch()
  pageB.on('dialog', (d) => void d.accept())
  const spaceB = await firstUse(b, { url: remote, disableAutomation: true })
  const textB = await readFile(join(spaceB, rel), 'utf8')
  assert.match(textB, /下午沿河散步/)
  assert.match(textB, /晚上读了两章书/)
  await shot(pageB, 'exit-sync-3-macbook')
  await b.close()
  console.log('PASS personal-space exit sync', JSON.stringify(result, null, 2))
} catch (error) {
  console.log('PARTIAL', JSON.stringify(result, null, 2))
  await a.fail(error).catch(() => {})
  await b.fail(error).catch(() => {})
  process.exitCode = 1
} finally {
  await a.close().catch(() => {})
  await b.close().catch(() => {})
  if (!process.exitCode) await rm(root, { recursive: true, force: true })
  else console.log('Kept for inspection:', root)
}
