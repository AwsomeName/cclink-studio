// macOS, after electron-vite build. Only --privacy visits the real Desktop and Downloads.
// Native picker and save responses are scripted. EACCES comes from an actual unreadable directory.
import assert from 'node:assert/strict'
import {
  realpath,
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  symlink,
  chmod,
  rm,
  readdir,
} from 'node:fs/promises'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
import { seedWorkspaceProfile } from './smoke-workspace-profile.mjs'
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-local-browse-')))
const s = await makeHome(root, 'user', { browserAutomationMode: 'legacy-cdp' })
const a = join(s.home, 'First'),
  downloads = join(s.home, 'Downloads'),
  sub = join(downloads, 'Second'),
  blocked = join(downloads, 'denied'),
  file = join(downloads, 'note.md')
const remote = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'offline',
  workspaceId: 'fixture',
  path: '/offline',
  label: 'OfflineHost',
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms))
async function check(fn, label) {
  for (let i = 0; i < 70; i++) {
    if (await fn()) {
      console.log('PASS', label)
      return
    }
    await delay(150)
  }
  throw Error(label)
}
let p
async function launch() {
  p = await s.launch()
  p.setDefaultTimeout(9000)
  p.on('pageerror', (e) => console.log('PAGE', e.message.slice(0, 250)))
  await p.context().setOffline(true)
  await p.locator('.project-strip-item.active').first().waitFor()
  await s.app.evaluate(({ dialog, BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setSize(1420, 900)
    global.answers = []
    global.prompts = []
    dialog.showMessageBox = async (...args) => {
      const opt = args.at(-1)
      global.prompts.push(opt)
      return global.answers.shift() || { response: 1, checkboxChecked: false }
    }
  })
}
const tab = (name) => p.locator('[data-workbench-tab-id]').filter({ hasText: name }).first()
const row = (name) =>
  p
    .locator('.folder-browser-label')
    .filter({ hasText: new RegExp('^' + name + '$') })
    .first()
const picker = async (path, keys = 'Meta+Shift+o') => {
  await s.pickDirectory(path)
  await p.keyboard.press(keys)
}
const grid = () => p.locator('.folder-browser-list[aria-busy=false]')
const prompts = async () => s.app.evaluate(() => global.prompts)
const active = (path) =>
  p.locator('.project-strip-item[data-project-path="' + path + '"][aria-current=page]').first()
const edit = async (text) => {
  const e = p.locator('.ProseMirror:visible').last()
  await e.click()
  await p.keyboard.press('Meta+End')
  await p.keyboard.insertText(text)
  await delay(200)
  await p.keyboard.press('Meta+s')
}
try {
  await Promise.all([a, sub, blocked].map((x) => mkdir(x, { recursive: true })))
  await writeFile(file, 'MEETING')
  const alias = join(downloads, 'alias.md')
  await symlink(file, alias)
  const other = join(sub, 'other.md')
  await writeFile(other, 'ANOTHER PROJECT')
  const formats = join(s.home, 'Formats')
  await mkdir(formats)
  for (const name of ['short.work.md', 'daily.longterm.md', 'board.gbr', 'placeholder.icloud'])
    await writeFile(join(formats, name), 'EXTERNAL DOCUMENT')
  await writeFile(join(formats, 'video.ts'), Buffer.from([86, 0, 2]))
  await mkdir(join(formats, 'Example.app'))
  await symlink(join(formats, 'Example.app'), join(formats, 'package-link'))
  await writeFile(join(a, 'inside.md'), 'NORMAL')
  await writeFile(
    join(downloads, 'image.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  await writeFile(join(downloads, 'page.html'), '<h1>LocalPage</h1>')
  await writeFile(
    join(downloads, 'test.pdf'),
    Buffer.from(
      'JVBERi0xLjMKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSIC9GMiAzIDAgUgo+PgplbmRvYmoKMiAwIG9iago8PAovQmFzZUZvbnQgL0hlbHZldGljYSAvRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZyAvTmFtZSAvRjEgL1N1YnR5cGUgL1R5cGUxIC9UeXBlIC9Gb250Cj4+CmVuZG9iagozIDAgb2JqCjw8Ci9CYXNlRm9udCAvSGVsdmV0aWNhLUJvbGQgL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcgL05hbWUgL0YyIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udAo+PgplbmRvYmoKNCAwIG9iago8PAovQ29udGVudHMgOCAwIFIgL01lZGlhQm94IFsgMCAwIDU5NS4yNzU2IDg0MS44ODk4IF0gL1BhcmVudCA3IDAgUiAvUmVzb3VyY2VzIDw8Ci9Gb250IDEgMCBSIC9Qcm9jU2V0IFsgL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSSBdCj4+IC9Sb3RhdGUgMCAvVHJhbnMgPDwKCj4+IAogIC9UeXBlIC9QYWdlCj4+CmVuZG9iago1IDAgb2JqCjw8Ci9QYWdlTW9kZSAvVXNlTm9uZSAvUGFnZXMgNyAwIFIgL1R5cGUgL0NhdGFsb2cKPj4KZW5kb2JqCjYgMCBvYmoKPDwKL0F1dGhvciAoYW5vbnltb3VzKSAvQ3JlYXRpb25EYXRlIChEOjIwMjYwODMwMjAyODE2KzA4JzAwJykgL0NyZWF0b3IgKGFub255bW91cykgL0tleXdvcmRzICgpIC9Nb2REYXRlIChEOjIwMjYwODMwMjAyODE2KzA4JzAwJykgL1Byb2R1Y2VyIChSZXBvcnRMYWIgUERGIExpYnJhcnkgLSBcKG9wZW5zb3VyY2VcKSkgCiAgL1N1YmplY3QgKHVuc3BlY2lmaWVkKSAvVGl0bGUgKHVudGl0bGVkKSAvVHJhcHBlZCAvRmFsc2UKPj4KZW5kb2JqCjcgMCBvYmoKPDwKL0NvdW50IDEgL0tpZHMgWyA0IDAgUiBdIC9UeXBlIC9QYWdlcwo+PgplbmRvYmoKOCAwIG9iago8PAovRmlsdGVyIFsgL0FTQ0lJODVEZWNvZGUgL0ZsYXRlRGVjb2RlIF0gL0xlbmd0aCAxNjcKPj4Kc3RyZWFtCkdhcnAkM3Q/aj0mNFlXTTxMY3I9T0xfbjZDL0hHZiZnbzpzXEwrKSdNPjVgO0xkbDcqLF8nZmtEaE9vTikwWGNNPmFaQFozLTlyTmZWOWBjTko/az9ybjFRbUJBWT1bLCdCXEY1b1c6PT88Vl1LPXFqcyFFM2pMKlVPLitSVSYjUS0tKnIpI250T15kZyNhLVVbXi8kIVxtMCM0ckZlUzBQRHEwc34+ZW5kc3RyZWFtCmVuZG9iagp4cmVmCjAgOQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwNjEgMDAwMDAgbiAKMDAwMDAwMDEwMiAwMDAwMCBuIAowMDAwMDAwMjA5IDAwMDAwIG4gCjAwMDAwMDAzMjEgMDAwMDAgbiAKMDAwMDAwMDUyNCAwMDAwMCBuIAowMDAwMDAwNTkyIDAwMDAwIG4gCjAwMDAwMDA4NTMgMDAwMDAgbiAKMDAwMDAwMDkxMiAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9JRCAKWzxkMmM1NzE2MDk2YWE5NDJiMDllNDI4YjQ3YTA2NWE2Nj48ZDJjNTcxNjA5NmFhOTQyYjA5ZTQyOGI0N2EwNjVhNjY+XQolIFJlcG9ydExhYiBnZW5lcmF0ZWQgUERGIGRvY3VtZW50IC0tIGRpZ2VzdCAob3BlbnNvdXJjZSkKCi9JbmZvIDYgMCBSCi9Sb290IDUgMCBSCi9TaXplIDkKPj4Kc3RhcnR4cmVmCjExNjkKJSVFT0YK',
      'base64',
    ),
  )
  await symlink(s.profile, join(downloads, 'protected'))
  await chmod(blocked, 0)
  await seedWorkspaceProfile(s.profile, a)
  const state = join(s.profile, 'workspace-state.json')
  const data = JSON.parse(await readFile(state, 'utf8'))
  data.workspaces.global = {
    version: 1,
    workspaceId: 'global',
    ownerKey: null,
    workspaceKey: null,
    workspacePath: null,
    updatedAt: Date.now(),
    sections: {
      projectStrip: { version: 3, openProjectPaths: [a], openRemoteWorkspaceRefs: [remote] },
    },
  }
  await writeFile(state, JSON.stringify(data))
  await writeFile(
    join(s.profile, 'settings.json'),
    JSON.stringify({
      browserAutomationMode: 'legacy-cdp',
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: a,
      recentWorkspacePaths: [a],
      markdownAutoSave: true,
    }),
  )
  await launch()
  await active(a).waitFor()
  console.log('PASS startup')
  const plus = p.locator('.tab-create-plus-button:visible').first()
  await plus.click()
  await p.getByRole('menuitem', { name: '打开文件…', exact: true }).waitFor()
  await s.pickDirectory(downloads)
  await p.getByRole('menuitem', { name: '打开文件夹…', exact: true }).click()
  await row('note.md').waitFor()
  const labels = await p.locator('.folder-browser-label').allInnerTexts()
  assert.deepEqual(labels.slice(0, 3).sort(), ['Second', 'denied', 'protected'])
  console.log('PASS menu and folders first')
  await p.getByRole('button', { name: '切换到图标视图' }).click()
  await p.locator('.folder-browser-icons').waitFor()
  await p.getByRole('button', { name: '切换到列表视图' }).click()
  console.log('PASS list and grid views')
  await row('Second').dblclick()
  await p.locator('.folder-browser-crumb.current').filter({ hasText: 'Second' }).waitFor()
  await p.keyboard.press('Meta+ArrowUp')
  await row('note.md').waitFor()
  const filter = p.getByLabel('过滤此文件夹')
  await filter.fill('pdf')
  assert.equal(await p.locator('.folder-browser-label').count(), 1)
  await filter.fill('')
  console.log('PASS navigate, filter')
  await row('denied').dblclick()
  await p.getByRole('button', { name: '打开系统设置' }).waitFor()
  await chmod(blocked, 0o700)
  await p.getByRole('button', { name: '重试', exact: true }).click()
  await grid().waitFor()
  console.log('PASS real EACCES with retry')
  await p.getByLabel('后退', { exact: true }).click()
  await row('protected').dblclick()
  await p.getByText('这是 Studio 自己的数据目录', { exact: false }).waitFor()
  await picker(s.profile)
  await tab('profile').waitFor()
  await p.getByText('这是 Studio 自己的数据目录', { exact: false }).waitFor()
  console.log('PASS protected + link')
  await p.locator('.folder-browser-crumb[title="/"]').click()
  await row('Applications').dblclick()
  await grid().waitFor()
  await picker(join(homedir(), 'Library'))
  await tab('Library').waitFor()
  await grid().waitFor()
  assert.ok(await p.locator('.folder-browser-label').count())
  console.log('PASS root, Applications, Library')
  await picker(downloads)
  await row('image.png').dblclick()
  await p.locator('.file-preview.image img').waitFor()
  await tab('Downloads').click()
  await row('test.pdf').dblclick()
  await p.locator('[data-pdf-preview-status=ready] canvas').waitFor()
  await check(
    () => p.locator('[data-pdf-preview-status=ready] canvas').evaluate((c) => c.width > 300),
    'PDF page rendered',
  )
  await tab('Downloads').click()
  await row('page.html').dblclick()
  await check(
    () =>
      s.app.evaluate(async ({ webContents }) => {
        const w = webContents.getAllWebContents().find((w) => w.getURL().endsWith('/page.html'))
        return (
          !!w &&
          (await w.executeJavaScript(
            'document.body?.innerText.includes("LocalPage") && !window.cclinkStudio',
          ))
        )
      }),
    'HTML view isolated, PNG and PDF tabs',
  )
  await tab('Downloads').click()
  await row('note.md').dblclick()
  await tab('note.md').locator('.local-tab-badge').filter({ hasText: '外部' }).waitFor()
  const bar = () => p.locator('.local-file-bar')
  await bar().getByText('项目外首次保存需确认', { exact: false }).waitFor()
  await bar().getByRole('button', { name: '将所在文件夹作为项目打开' }).waitFor()
  await bar().getByRole('button', { name: '在 Finder 中显示' }).waitFor()
  await edit('CANCEL')
  await check(async () => (await prompts()).length === 1, 'save prompt')
  assert.ok((await prompts())[0].detail.includes(file))
  assert.equal(await readFile(file, 'utf8'), 'MEETING')
  await tab('Downloads').click()
  await row('alias.md').dblclick()
  await p.locator('.ProseMirror:visible').filter({ hasText: 'CANCEL' }).waitFor()
  await picker(alias, 'Meta+o')
  await p.locator('.ProseMirror:visible').filter({ hasText: 'CANCEL' }).waitFor()
  assert.equal(await tab('alias.md').count(), 0)
  assert.equal(await p.locator('[data-workbench-tab-id]').filter({ hasText: 'note.md' }).count(), 1)
  console.log('PASS file link and picker preserve dirty content')
  await s.app.evaluate(() => global.answers.push({ response: 0, checkboxChecked: true }))
  await p.keyboard.press('Meta+s')
  await check(
    async () => (await readFile(file, 'utf8')).includes('CANCEL'),
    'confirm after cancel retains draft',
  )
  await edit('SECOND')
  await check(async () => (await readFile(file, 'utf8')).includes('SECOND'), 'session save')
  assert.equal((await prompts()).length, 2)
  await p.keyboard.press('Meta+w')
  await tab('note.md').waitFor({ state: 'detached' })
  await picker(file, 'Meta+o')
  await s.app.evaluate(() => global.answers.push({ response: 0, checkboxChecked: false }))
  await edit('THIRD')
  await check(
    async () => (await prompts()).length === 3 && (await readFile(file, 'utf8')).includes('THIRD'),
    'close clears grant',
  )
  await s.app.evaluate(
    ({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths })
    },
    [join(a, 'inside.md'), file],
  )
  await plus.click()
  await p.getByRole('menuitem', { name: '打开文件…', exact: true }).click()
  await tab('inside.md').waitFor()
  assert.equal(await p.locator('[data-workbench-tab-id]').filter({ hasText: 'note.md' }).count(), 1)
  const tree = p.locator('.file-tree-name').getByText('inside.md', { exact: true })
  if (!(await tree.isVisible()))
    await p.getByRole('button', { name: '文件', exact: true }).first().click()
  await tree.click()
  await p.locator('.ProseMirror:visible').filter({ hasText: 'NORMAL' }).waitFor()
  await picker(a)
  await row('inside.md').dblclick()
  await p.locator('.ProseMirror:visible').filter({ hasText: 'NORMAL' }).waitFor()
  assert.equal(
    await p.locator('[data-workbench-tab-id]').filter({ hasText: 'inside.md' }).count(),
    1,
  )
  console.log('PASS multi-select and file tree deduplication')
  await tab('Downloads').click()
  await row('Second').dblclick()
  await grid().waitFor()
  await s.pickDirectory(sub)
  await p.getByRole('button', { name: '作为项目打开', exact: true }).click()
  await active(sub).waitFor()
  assert.equal(await tab('note.md').count(), 0)
  await p
    .locator('.project-strip-item[data-project-path="' + a + '"]')
    .first()
    .click()
  await active(a).waitFor()
  await tab('note.md').waitFor()
  await tab('Second').click()
  await grid().waitFor()
  console.log('PASS project activation / switch')
  await row('other.md').dblclick()
  await bar().getByRole('button', { name: '切换到「Second」' }).waitFor()
  await active(a).waitFor()
  await bar().getByRole('button', { name: '切换到「Second」' }).click()
  await active(sub).waitFor()
  await p.locator('.ProseMirror:visible').filter({ hasText: 'ANOTHER PROJECT' }).waitFor()
  assert.equal(await bar().count(), 0)
  await p
    .locator('.project-strip-item[data-project-path="' + a + '"]')
    .first()
    .click()
  await active(a).waitFor()
  await tab('Second').click()
  console.log('PASS switch to matched project only on request')
  await picker(join(formats, 'video.ts'), 'Meta+o')
  await p.locator('.file-preview-message-detail').filter({ hasText: '二进制' }).waitFor()
  await p.keyboard.press('Meta+w')
  await tab('video.ts').waitFor({ state: 'detached' })
  await p.keyboard.press('Meta+Shift+t')
  await p.locator('.file-preview-message-detail').filter({ hasText: '二进制' }).waitFor()
  await tab('Second').click()
  console.log('PASS reopen binary without text decoding')
  const dir = join(a, '.cclink-studio', 'state')
  for (const name of await readdir(dir))
    if (name.endsWith('.json')) {
      const str = await readFile(join(dir, name), 'utf8')
      assert.ok(!str.includes('/Downloads/'), 'project snapshot external path')
    }
  console.log('PASS project snapshot')
  await s.close()
  await launch()
  await tab('note.md').waitFor()
  await tab('Second').click()
  await p.locator('.folder-browser-crumb.current').filter({ hasText: 'Second' }).waitFor()
  console.log('PASS restart')
  await p.locator('.project-strip-remote-item .project-strip-item').first().click()
  await p.locator('.project-strip-remote-item .project-strip-item.active').first().waitFor()
  await picker(file, 'Meta+o')
  await p.locator('.ProseMirror:visible').filter({ hasText: 'THIRD' }).waitFor()
  await picker(downloads)
  await row('note.md').waitFor()
  await p.locator('.folder-browser-local').filter({ hasText: '未上传到远程主机' }).waitFor()
  await tab('note.md').click()
  await bar().getByText('未上传到远程主机', { exact: false }).waitFor()
  await tab('note.md').locator('.local-tab-badge').filter({ hasText: '本机' }).waitFor()
  await tab('note.md').click({ button: 'right' })
  await p.getByRole('menu', { name: '上下文菜单' }).waitFor()
  assert.equal(await p.getByRole('menuitem', { name: /发送到.*会话|添加到.*上下文/ }).count(), 0)
  await p.keyboard.press('Escape')
  console.log('PASS offline remote workspace and Agent isolation')
  await picker(formats)
  await row('Example.app').dblclick()
  await p
    .getByText(/不能打开 macOS 应用程序包/)
    .first()
    .waitFor()
  await row('package-link').dblclick()
  await row('placeholder.icloud').dblclick()
  await p
    .getByText(/文件仅在 iCloud 云端/)
    .first()
    .waitFor()
  assert.equal(await tab('placeholder.icloud').count(), 0)
  for (const name of ['short.work.md', 'daily.longterm.md']) {
    await row(name).dblclick()
    await bar().getByText('以普通 Markdown 打开', { exact: false }).waitFor()
    await p.locator('.ProseMirror:visible').filter({ hasText: 'EXTERNAL DOCUMENT' }).waitFor()
    await tab('Formats').click()
  }
  for (const [name, reason] of [
    ['board.gbr', '浏览多图层'],
    ['video.ts', '二进制'],
  ]) {
    await row(name).dblclick()
    await p.locator('.file-preview-message-detail').filter({ hasText: reason }).waitFor()
    await tab('Formats').click()
  }
  console.log('PASS package, iCloud placeholder, work documents, Gerber and binary')
  await picker(join(downloads, 'page.html'), 'Meta+o')
  const htmlTab = p.locator('[data-workbench-tab-id][aria-selected=true]').first()
  await bar().getByText('page.html', { exact: false }).waitFor()
  await htmlTab.click({ button: 'right' })
  await p.getByRole('menuitem', { name: '移至新窗口' }).click()
  await check(
    () =>
      s.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some(
          (w) => w.isVisible() && w.webContents.getURL().includes('auxiliary'),
        ),
      ),
    'detached HTML window',
  )
  const focusMain = async () => {
    const win = await s.app.browserWindow(p)
    await win.evaluate((w) => w.focus())
    await check(() => win.evaluate((w) => w.isFocused()), 'focus main window')
    await win.dispose()
  }
  await focusMain()
  await picker(join(downloads, 'page.html'), 'Meta+o')
  await check(
    () =>
      s.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getFocusedWindow()?.webContents.getURL().includes('auxiliary'),
      ),
    'refocus detached HTML',
  )
  await focusMain()
  if (process.argv.includes('--privacy'))
    for (const name of ['Downloads', 'Desktop']) {
      await picker(join(homedir(), name))
      await p.locator('.folder-browser-crumb.current').filter({ hasText: name }).waitFor()
      await p
        .locator('.folder-browser-list[aria-busy=false],.folder-browser-empty[role=alert]')
        .first()
        .waitFor({ timeout: 30000 })
      if (await p.locator('.folder-browser-empty[role=alert]').count()) {
        await p.getByRole('button', { name: '打开系统设置' }).waitFor()
        console.log('SYSTEM', name, 'denied')
      } else console.log('SYSTEM', name, 'listed')
    }
} catch (e) {
  console.error(e)
  if (p && !p.isClosed()) {
    console.log('tabs', await p.locator('[data-workbench-tab-id]').allInnerTexts())
    console.log('state', await p.locator('[role=alert]').allInnerTexts())
    console.log(
      'prompts',
      (await prompts().catch(() => [])).map((x) => x.message),
    )
  }
  process.exitCode = 1
} finally {
  await chmod(blocked, 0o700).catch(() => {})
  try {
    await s.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}
