// Exercise the real Electron main/renderer handoff with synthetic macOS events.
// Finder registration, Dock delivery, TCC and Spaces still require an installed build.
import assert from 'node:assert/strict'
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
import { seedWorkspaceProfile } from './smoke-workspace-profile.mjs'

if (process.platform !== 'darwin') throw Error('Run on macOS after pnpm build')
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-finder-smoke-')))
let session
try {
  session = await makeHome(root, 'user', {
    browserAutomationMode: 'legacy-cdp',
    launchTimeout: 60000,
  })
  const a = join(session.home, 'ProjectA'),
    b = join(session.home, 'ProjectB')
  const outside = join(session.home, 'private.work.md')
  const alias = join(session.home, 'alias.md')
  const first = join(b, 'first.md')
  const second = join(b, 'second.txt')
  const video = join(session.home, 'stream.ts')
  await Promise.all([mkdir(a), mkdir(b)])
  await writeFile(first, 'FIRST')
  await writeFile(second, 'SECOND')
  await writeFile(join(a, 'other.md'), 'OTHER')
  await writeFile(outside, 'EXTERNAL')
  await symlink(outside, alias)
  await writeFile(video, Buffer.from([71, 0, 1]))
  await seedWorkspaceProfile(session.profile, a)
  const state = join(session.profile, 'workspace-state.json')
  const data = JSON.parse(await readFile(state, 'utf8'))
  data.localWorkspaces.other = {
    ...data.localWorkspaces.fixture,
    workspaceKey: b,
    workspacePath: b,
  }
  await writeFile(state, JSON.stringify(data))
  await writeFile(
    join(session.profile, 'settings.json'),
    JSON.stringify({
      browserAutomationMode: 'legacy-cdp',
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: a,
      recentWorkspacePaths: [a, b],
    }),
  )
  await appendFile(
    join(session.home, 'launch.cjs'),
    `
    if(app.isReady()) throw Error('expected pre-ready launch')
    for (const file of ${JSON.stringify([first, second])}) {
      let handled=false
      app.emit('open-file',{preventDefault(){handled=true}},file)
      if(!handled) throw Error('lost early open-file')
    }
  `,
  )
  const p = await session.launch()
  p.setDefaultTimeout(20000)
  await p.context().setOffline(true)
  await session.app.evaluate(({ dialog, BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setSize(1420, 900)
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
  })
  const send = (...files) =>
    session.app.evaluate(({ app }, paths) => {
      for (const file of paths) app.emit('open-file', { preventDefault() {} }, file)
    }, files)
  const active = (path) =>
    p
      .locator('.project-strip-item[data-project-path="' + path + '"][aria-current=page]')
      .first()
      .waitFor()
  const body = (text) => p.locator('.ProseMirror:visible').filter({ hasText: text }).last()
  const tab = (name) => p.locator('[data-workbench-tab-id]').filter({ hasText: name })
  await active(b)
  await body('FIRST').waitFor()
  await tab('second.txt').first().waitFor()
  console.log('PASS pre-ready batch selects B and focuses first')
  const focusChat = async () => {
    await p.keyboard.press('Meta+Shift+j')
    await p.locator('[data-agent-panel-variant="center"]:visible').first().waitFor()
  }
  await focusChat()
  await send(outside)
  await body('EXTERNAL').waitFor()
  await p
    .locator('.local-file-bar')
    .getByText(/普通 Markdown/)
    .waitFor()
  await body('EXTERNAL').click()
  await p.keyboard.insertText('UNSAVED')
  await tab('first.md').first().click()
  await body('FIRST').waitFor()
  await focusChat()
  await session.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize())
  await send(alias)
  await body('UNSAVED').waitFor()
  assert.equal(await tab('private.work.md').count(), 1)
  assert.equal(
    await session.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].isMinimized(),
    ),
    false,
  )
  assert.equal(await readFile(outside, 'utf8'), 'EXTERNAL')
  console.log('PASS external Markdown, realpath, unsaved edit and minimized window')
  await send(video)
  await p
    .getByText(/检测到二进制内容/)
    .first()
    .waitFor()
  await send(join(a, 'other.md'))
  await active(a)
  await body('OTHER').waitFor()
  await p.getByRole('button', { name: '返回原项目' }).first().click()
  await active(b)
  await tab('private.work.md').first().click()
  await body('UNSAVED').waitFor()
  console.log('PASS binary fallback and round trip with draft')
  await send(join(session.profile, 'settings.json'))
  await p
    .getByText(/Studio 自身数据目录/)
    .first()
    .waitFor()
  assert.equal(await tab('settings.json').count(), 0)
  const blocked = join(session.home, 'blocked.md')
  await writeFile(blocked, 'PRIVATE')
  await chmod(blocked, 0)
  const bundle = join(session.home, 'Example.app')
  const cloud = join(session.home, '.note.icloud')
  await mkdir(bundle)
  await writeFile(cloud, '')
  await send(blocked, bundle, cloud, join(session.home, 'missing.txt'))
  await p.getByRole('button', { name: '处理权限问题' }).waitFor()
  for (const reason of ['文件不存在', '应用程序包', 'iCloud 云端', 'macOS 未允许']) {
    await p.getByText(reason, { exact: false }).first().waitFor()
  }
  for (const name of ['blocked.md', 'Example.app', '.note.icloud', 'missing.txt'])
    assert.equal(await tab(name).count(), 0)
  await p.getByRole('button', { name: '查看其他文件' }).click()
  await p.getByRole('button', { name: '下一个文件' }).click()
  await p.getByRole('button', { name: '在 Finder 中显示' }).first().waitFor()
  assert.ok((await p.locator('.toast').innerText()).includes('.note.icloud'))
  await send(blocked, cloud)
  await p.getByRole('button', { name: '处理权限问题' }).click()
  await p.getByRole('button', { name: '打开系统设置' }).first().waitFor()
  await chmod(blocked, 0o600)
  await p.getByRole('button', { name: '重试', exact: true }).first().click()
  await body('PRIVATE').waitFor()
  console.log('PASS protected path, EACCES retry, app bundle, iCloud placeholder and missing file')
  await session.close()
  session = await makeHome(root, 'welcome', { browserAutomationMode: 'legacy-cdp' })
  const fresh = await session.launch()
  await fresh.context().setOffline(true)
  const welcome = fresh.getByRole('dialog', { name: '设置我的空间' })
  await welcome.waitFor()
  await send(outside)
  await welcome.waitFor({ state: 'detached' })
  await fresh
    .locator('.ProseMirror:visible')
    .filter({ hasText: 'EXTERNAL' })
    .last()
    .click({ trial: true })
  console.log('PASS warm Finder open over first-use setup')
} catch (error) {
  if (session?.page && !session.page.isClosed()) {
    console.log('tabs', await session.page.locator('[data-workbench-tab-id]').allInnerTexts())
    console.log((await session.page.locator('body').innerText()).slice(0, 1500))
    console.log('alerts', await session.page.locator('[role=alert]').allInnerTexts())
  }
  throw error
} finally {
  try {
    await session?.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}
