// macOS, after electron-vite build. Only --privacy visits the real Desktop and Downloads.
// Native picker and save responses are scripted. EACCES comes from an actual unreadable directory.
import { selectCapability } from './sidebar-entry-lib.mjs'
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
  p.setDefaultTimeout(18000)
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
  const e = p.locator('.tiptap.ProseMirror:visible').last()
  await e.focus()
  await p.keyboard.press('Meta+End')
  await p.keyboard.insertText(text)
  await delay(200)
  await p.keyboard.press('Meta+s')
}
const finderOpen = (path) =>
  s.app.evaluate(({ app }, filePath) => {
    app.emit('open-file', { preventDefault() {} }, filePath)
  }, path)

async function verifyEditorRecovery() {
  const dir = join(s.home, 'Recovery')
  const shortcut = join(s.home, 'Shortcut')
  await mkdir(dir)
  await symlink(dir, shortcut)
  const target = join(dir, 'target.md')
  const peer = join(dir, 'peer.md')
  const source = join(dir, 'source.md')
  await writeFile(target, 'ORIGINAL')
  await writeFile(source, 'COPY')
  const saveAs = async (name, filePath) => {
    await s.app.evaluate(({ dialog }, dest) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: dest })
    }, filePath)
    await tab(name).click({ button: 'right' })
    await p.getByRole('menuitem', { name: /另存为/ }).click()
  }
  const editor = (text) => p.locator('.tiptap.ProseMirror:visible').filter({ hasText: text })
  const expectCancel = async (path, text) => {
    const before = (await prompts()).length
    const disk = await readFile(path, 'utf8')
    await edit(text)
    await check(
      async () => (await prompts()).slice(before).some((item) => item.detail?.includes(path)),
      'external confirmation ' + text,
    )
    assert.equal(await readFile(path, 'utf8'), disk)
  }
  await picker(target, 'Meta+o')
  await editor('ORIGINAL').waitFor()
  await expectCancel(target, 'UNSAVED')
  await picker(source, 'Meta+o')
  await editor('COPY').waitFor()
  for (const dest of [target, join(shortcut, 'target.md')]) {
    await saveAs('source.md', dest)
    const warning = p.getByText(/target.md.*正打开着且有未保存的修改/).first()
    await warning.waitFor()
    assert.equal(await readFile(target, 'utf8'), 'ORIGINAL')
    await tab('target.md').click()
    await editor('UNSAVED').waitFor()
    await expectCancel(target, dest === target ? 'REJECTED' : 'ALIAS')
    await tab('source.md').click()
  }
  await saveAs('source.md', peer)
  await tab('peer.md').waitFor()
  await p.keyboard.press('Meta+w')
  await tab('peer.md').waitFor({ state: 'detached' })
  await picker(peer, 'Meta+o')
  await editor('COPY').waitFor()
  await expectCancel(peer, 'REOPENED')
  await p.keyboard.press('Meta+w')
  await tab('peer.md').waitFor({ state: 'detached' })
  await tab('target.md').click()
  await p.keyboard.press('Meta+w')
  await tab('target.md').waitFor({ state: 'detached' })
  console.log('PASS direct and alias conflict before write, no leaked Save As approval')

  const task = join(dir, 'external.work.md')
  const inside = join(a, 'copied-task.work.md')
  await writeFile(task, 'INVALID TASK')
  await picker(task, 'Meta+o')
  await editor('INVALID TASK').waitFor()
  await saveAs('external.work.md', inside)
  await p
    .getByText(/任务文件格式有误/)
    .first()
    .waitFor()
  await tab('copied.md').click()
  await editor('COPIED').waitFor()
  await finderOpen(inside)
  await p
    .getByText(/任务文件格式有误/)
    .first()
    .waitFor()
  await check(
    async () =>
      (await p.locator('[data-workbench-tab-id]').filter({ hasText: 'copied-task' }).count()) === 1,
    'project task view after external Save As',
  )

  const html = join(dir, 'draft.html')
  const original = '<h1>original</h1>'
  const draft = 'HTML-KEEP' + original
  await writeFile(html, original)
  await picker(html, 'Meta+o')
  const previewId = await tab('draft.html').getAttribute('data-workbench-tab-id')
  await tab('draft.html').click({ button: 'right' })
  await p.getByRole('menuitem', { name: '以源码打开' }).click()
  const area = p.getByLabel('HTML 源码', { exact: true })
  await area.waitFor()
  const preview = p.locator('[data-workbench-tab-id="' + previewId + '"]')
  await preview.click()
  await p.keyboard.press('Meta+w')
  await preview.waitFor({ state: 'detached' })
  await tab('draft.html').click()
  await area.waitFor()
  await area.fill(draft)
  const before = (await prompts()).length
  await p.keyboard.press('Meta+s')
  await check(
    async () => (await prompts()).slice(before).some((item) => item.detail?.includes(html)),
    'cancel HTML save',
  )
  const switchTo = async (path) => {
    await p
      .locator('.project-strip-item[data-project-path="' + path + '"]')
      .first()
      .click()
    await active(path).waitFor()
  }
  for (const via of ['retry', 'Finder']) {
    await switchTo(sub)
    await rm(html)
    await switchTo(a)
    await tab('draft.html').click()
    const recovered = p.locator('textarea[readonly]:visible').first()
    await recovered.waitFor()
    assert.equal(await recovered.inputValue(), draft)
    await writeFile(html, original)
    if (via === 'retry') await p.getByRole('button', { name: '重试', exact: true }).click()
    else await finderOpen(html)
    await area.waitFor()
    assert.equal(await area.inputValue(), draft)
    const count = (await prompts()).length
    await s.app.evaluate(() => global.answers.push({ response: 2 }))
    await p.keyboard.press('Meta+w')
    await check(
      async () =>
        (await prompts()).slice(count).some((item) => item.message.includes('draft.html')),
      via + ' restores HTML source and prompts before close',
    )
    assert.equal(await area.inputValue(), draft)
    assert.equal(await readFile(html, 'utf8'), original)
  }
  await p.keyboard.press('Meta+w')
  await tab('draft.html').waitFor({ state: 'detached' })
}

async function verifyLinkRetry() {
  const folder = join(s.home, 'Links')
  const child = join(folder, 'Child')
  await mkdir(child, { recursive: true })
  await writeFile(join(child, 'first.md'), 'KEYBOARD')
  await writeFile(join(blocked, 'restricted.md'), 'RETRY')
  await symlink(join(blocked, 'restricted.md'), join(folder, 'restricted-link.md'))
  await chmod(blocked, 0)
  await picker(child)
  await row('first.md').waitFor()
  await p.keyboard.press('ArrowDown')
  await grid().locator('[aria-selected=true]').waitFor()
  await p.keyboard.press('Meta+ArrowUp')
  await row('restricted-link.md').dblclick()
  await p.getByRole('button', { name: '打开系统设置' }).waitFor()
  await chmod(blocked, 0o700)
  await p.getByRole('button', { name: '重试', exact: true }).click()
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'RETRY' }).waitFor()
  console.log('PASS initial keyboard focus, EACCES link and retry')
  await p.keyboard.press('Meta+w')
  await tab('Links').click()
  await p.keyboard.press('Meta+w')
}

try {
  await Promise.all([a, sub, blocked].map((x) => mkdir(x, { recursive: true })))
  await writeFile(file, 'MEETING')
  const nested = join(a, 'Nested')
  const nestedNote = join(nested, 'child.md')
  await mkdir(nested)
  await writeFile(nestedNote, 'CHILD')
  const recovery = join(downloads, 'recover.md')
  const changed = join(downloads, 'changed.ts')
  await writeFile(recovery, 'RECOVERY')
  await writeFile(changed, 'text before restart')
  const alias = join(downloads, 'alias.md')
  await symlink(file, alias)
  const other = join(sub, 'other.md')
  await writeFile(other, 'ANOTHER PROJECT')
  const formats = join(s.home, 'Formats')
  await mkdir(formats)
  await writeFile(join(formats, 'test.kicad_pro'), '{}')
  await writeFile(join(formats, 'child.kicad_sch'), '(kicad_sch)')
  for (const name of ['short.work.md', 'daily.longterm.md', 'board.gbr', 'placeholder.icloud'])
    await writeFile(join(formats, name), 'EXTERNAL DOCUMENT')
  await writeFile(join(formats, 'video.ts'), Buffer.from([86, 0, 2]))
  await mkdir(join(formats, 'Example.app'))
  await symlink(join(formats, 'Example.app'), join(formats, 'package-link'))
  await writeFile(join(a, 'inside.md'), 'NORMAL')
  await symlink(join(a, 'inside.md'), join(a, 'inside-link.md'))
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
  await filter.fill('Second')
  await row('Second').click({ button: 'right' })
  await p.getByRole('menuitem', { name: '打开', exact: true }).click()
  await row('other.md').waitFor()
  assert.equal(await filter.inputValue(), '')
  await p.getByLabel('后退', { exact: true }).click()
  await row('note.md').waitFor()
  console.log('PASS context navigation and filter reset')
  await row('denied').dblclick()
  await p.getByRole('button', { name: '打开系统设置' }).waitFor()
  await chmod(blocked, 0o700)
  await p.getByRole('button', { name: '重试', exact: true }).click()
  await grid().waitFor()
  console.log('PASS real EACCES with retry')
  await verifyLinkRetry()
  await tab('denied').click()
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
  await s.app.evaluate(({ shell }) => {
    shell.showItemInFolder = (path) => {
      global.revealed = path
    }
  })
  await p.locator('.file-preview').getByRole('button', { name: '在 Finder 中显示' }).click()
  await check(
    async () => (await s.app.evaluate(() => global.revealed)) === join(downloads, 'image.png'),
    'image Finder target',
  )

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
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'CANCEL' }).waitFor()
  await picker(alias, 'Meta+o')
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'CANCEL' }).waitFor()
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
  if (!(await tree.isVisible())) await selectCapability(p, '文件')
  await p.locator('.file-tree-name').getByText('inside-link.md', { exact: true }).dblclick()
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'NORMAL' }).waitFor()
  assert.equal(await tab('inside-link.md').count(), 0)
  console.log('PASS project tree follows internal file alias into existing tab')
  await tree.click()
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'NORMAL' }).waitFor()
  await picker(a)
  await row('inside.md').click({ button: 'right' })
  await p.getByRole('menuitem', { name: /添加到 Agent 上下文/ }).click()
  await p
    .getByText(/已挂到会话/)
    .first()
    .waitFor()
  console.log('PASS explicit project file attachment without sending')
  await row('inside.md').dblclick()
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'NORMAL' }).waitFor()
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
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'ANOTHER PROJECT' }).waitFor()
  assert.equal(await bar().count(), 0)
  await p
    .locator('.project-strip-item[data-project-path="' + a + '"]')
    .first()
    .click()
  await active(a).waitFor()
  await tab('Second').click()
  console.log('PASS switch to matched project only on request')
  // The child is still part of A until the user registers Nested.
  await picker(nestedNote, 'Meta+o')
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'CHILD' }).waitFor()
  assert.equal(await bar().count(), 0)
  await picker(nested)
  await row('child.md').waitFor()
  await s.pickDirectory(nested)
  await p.getByRole('button', { name: '作为项目打开', exact: true }).click()
  await active(nested).waitFor()
  const beforeChildSave = (await prompts()).length
  await picker(nestedNote, 'Meta+o')
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'CHILD' }).waitFor()
  assert.equal(await bar().count(), 0)
  await edit('OWNER')
  await check(
    async () => (await readFile(nestedNote, 'utf8')).includes('OWNER'),
    'ordinary save in owning project',
  )
  assert.equal((await prompts()).length, beforeChildSave)
  const originalChild = await readFile(nestedNote, 'utf8')
  await p
    .locator('.project-strip-item[data-project-path="' + a + '"]')
    .first()
    .click()
  await active(a).waitFor()
  await tab('child.md').click()
  await bar().getByRole('button', { name: '切换到「Nested」' }).waitFor()
  await tab('child.md').click({ button: 'right' })
  await p.getByRole('menu', { name: '上下文菜单' }).waitFor()
  assert.equal(await p.getByRole('menuitem', { name: /发送到当前会话|重命名文件/ }).count(), 0)
  await p.keyboard.press('Escape')
  for (const source of ['Finder', 'folder', 'picker']) {
    if (source === 'picker') await picker(nestedNote, 'Meta+o')
    else if (source === 'folder') {
      await tab('Nested').click()
      await row('child.md').dblclick()
    } else {
      await s.app.evaluate(
        ({ app }, paths) => {
          for (const path of paths) app.emit('open-file', { preventDefault() {} }, path)
        },
        [nestedNote, join(a, 'inside.md')],
      )
    }
    await bar().getByRole('button', { name: '切换到「Nested」' }).waitFor()
    await active(a).waitFor()
    const before = (await prompts()).length
    await edit('NESTED-UNSAVED')
    await check(
      async () => (await prompts()).slice(before).some((item) => item.detail?.includes(nestedNote)),
      'nested root requires confirmation via ' + source,
    )
    assert.equal(await readFile(nestedNote, 'utf8'), originalChild)
    if (source === 'Finder') {
      await check(
        async () => (await readFile(state, 'utf8')).includes('NESTED-UNSAVED'),
        'new child private draft',
      )
      for (const path of [nested, a]) {
        await p
          .locator('.project-strip-item[data-project-path="' + path + '"]')
          .first()
          .click()
        await active(path).waitFor()
      }
      await tab('child.md').click()
      await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'NESTED-UNSAVED' }).waitFor()
      await picker(nestedNote, 'Meta+o')
      await check(
        async () =>
          (await p.locator('[data-workbench-tab-id]').filter({ hasText: 'child.md' }).count()) ===
          1,
        'nested tab deduplication',
      )
      await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'NESTED-UNSAVED' }).waitFor()
      // Simulate interruption in this isolated profile after the dirty snapshot has landed.
      // A normal quit would explicitly ask the user to save or discard the draft.
      const closed = s.app.waitForEvent('close')
      await s.app.evaluate(({ app }) => {
        setTimeout(() => app.exit(0), 100)
      })
      await closed
      await launch()
      await active(a).waitFor()
      await tab('child.md').click()
      await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'NESTED-UNSAVED' }).waitFor()
      await bar().getByRole('button', { name: '切换到「Nested」' }).waitFor()
      assert.equal(await readFile(nestedNote, 'utf8'), originalChild)
      console.log(
        'PASS register child after opening, cancel save, switch and restart with draft intact',
      )
    }
    await p.keyboard.press('Meta+w')
    await tab('child.md').waitFor({ state: 'detached' })
  }
  await picker(changed, 'Meta+o')
  await tab('changed.ts').waitFor()
  await picker(recovery, 'Meta+o')
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'RECOVERY' }).waitFor()
  await edit('KEEP-DRAFT')
  await check(
    async () => (await readFile(state, 'utf8')).includes('KEEP-DRAFT'),
    'private dirty snapshot',
  )
  await s.app.evaluate(({ app }) => {
    global.answers.push({ response: 2 })
    app.quit()
  })
  await check(
    async () => (await prompts()).some((item) => item.title === '退出 Studio'),
    'quit confirmation',
  )
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'KEEP-DRAFT' }).waitFor()
  await rm(recovery)
  await p
    .locator('.project-strip-item[data-project-path="' + sub + '"]')
    .first()
    .click()
  await active(sub).waitFor()
  await p
    .locator('.project-strip-item[data-project-path="' + a + '"]')
    .first()
    .click()
  await active(a).waitFor()
  await tab('recover.md').click()
  await p.locator('textarea[readonly]').first().waitFor()
  assert.ok((await p.locator('textarea[readonly]').first().inputValue()).includes('KEEP-DRAFT'))
  await writeFile(recovery, 'RECOVERY')
  await p.getByRole('button', { name: '重试', exact: true }).click()
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'KEEP-DRAFT' }).waitFor()
  await p.keyboard.press('Meta+w')
  await tab('recover.md').waitFor({ state: 'detached' })
  console.log('PASS quit cancellation, missing draft and retry')
  await picker(downloads)
  await row('note.md').click()
  await p.evaluate(() => {
    window.copiedPaths = []
    navigator.clipboard.writeText = async (text) => {
      window.copiedPaths.push(text)
    }
  })
  await p.keyboard.press('Meta+Alt+c')
  await check(
    async () => (await p.evaluate(() => window.copiedPaths[0])) === file,
    'copy selected path via shortcut',
  )
  await row('note.md').click({ button: 'right' })
  await p.getByRole('menuitem', { name: '复制路径' }).waitFor()
  assert.equal(await p.getByRole('menuitem', { name: /添加到 Agent 上下文/ }).count(), 0)
  await p.getByRole('menuitem', { name: '复制路径' }).click()
  assert.deepEqual(await p.evaluate(() => window.copiedPaths), [file, file])
  await p.evaluate(() => {
    delete navigator.clipboard.writeText
  })
  await row('note.md').dragTo(p.locator('.agent-input:visible').first())
  await check(
    async () => (await prompts()).some((item) => item.title === '附加本机文件'),
    'explicit Agent drop confirmation',
  )
  const point = async (locator) => {
    const box = await locator.boundingBox()
    assert.ok(box)
    return [box.x + box.width / 2, box.y + box.height / 2]
  }
  await tab('note.md').scrollIntoViewIfNeeded()
  await row('test.pdf').scrollIntoViewIfNeeded()
  await p.mouse.move(...(await point(row('test.pdf'))))
  await p.mouse.down()
  const [tx, ty] = await point(tab('note.md'))
  await p.mouse.move(tx, ty + 65, { steps: 8 })
  await p.mouse.move(tx, ty, { steps: 8 })
  const target = p.locator('.tiptap.ProseMirror:visible').last()
  await target.waitFor()
  await p.mouse.move(...(await point(target.locator('p').first())), { steps: 12 })
  await p.mouse.up()
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'test.pdf' }).waitFor()
  await p.keyboard.press('Meta+z')
  console.log('PASS Markdown drop via editor tab')
  await picker(join(formats, 'test.kicad_pro'), 'Meta+o')
  const kicad = p.locator('[data-testid=kicad-drawing]')
  await kicad.getByText(/项目外仅供预览/).waitFor()
  assert.equal(await kicad.locator('form').count(), 0)
  await kicad.getByRole('button', { name: '打开', exact: true }).click()
  await bar()
    .getByText(/child.kicad_sch/)
    .waitFor()
  console.log('PASS external KiCad opens child locally')
  const binary = join(formats, 'video.ts')
  await s.app.evaluate(({ shell }) => {
    shell.openPath = async () => ''
  })
  await p.evaluate((path) => window.cclinkStudio.fs.openPath(path), binary)
  await s.app.evaluate(
    ({ app }, path) => app.emit('open-file', { preventDefault() {} }, path),
    binary,
  )
  assert.ok((await prompts()).some((item) => item.message.includes('被系统返回')))
  assert.equal(await tab('video.ts').count(), 0)
  await picker(binary, 'Meta+o')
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
      assert.ok(
        !str.includes('NESTED-UNSAVED') && !str.includes(nestedNote),
        'nested draft privacy',
      )
    }
  console.log('PASS project snapshot')
  for (const name of ['save', 'discard']) {
    const path = join(formats, name + '.md')
    await writeFile(path, 'ON DISK')
    await picker(path, 'Meta+o')
    await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'ON DISK' }).waitFor()
    await edit('QUIT-' + name)
    await check(
      async () => (await prompts()).some((item) => item.detail?.includes(path)),
      'defer save until quit ' + name,
    )
  }
  await s.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (...args) => {
      const opt = args.at(-1)
      const save =
        opt.title === '退出 Studio'
          ? opt.message.includes('save.md')
          : opt.detail?.includes('/save.md')
      return { response: save ? 0 : 1, checkboxChecked: false }
    }
  })
  await s.close()
  assert.ok((await readFile(join(formats, 'save.md'), 'utf8')).includes('QUIT-save'))
  assert.equal(await readFile(join(formats, 'discard.md'), 'utf8'), 'ON DISK')
  assert.ok(!(await readFile(state, 'utf8')).includes('QUIT-discard'))
  console.log('PASS quit save and discard')
  await writeFile(changed, Buffer.from([0, 1, 2]))
  await launch()
  await tab('changed.ts').click()
  await p.locator('.file-preview-message-detail').filter({ hasText: '二进制' }).waitFor()
  console.log('PASS restart rechecks bytes')
  await tab('note.md').waitFor()
  await tab('Second').click()
  await p.locator('.folder-browser-crumb.current').filter({ hasText: 'Second' }).waitFor()
  console.log('PASS restart')
  const center = async () => {
    await p.keyboard.press('Meta+Shift+j')
    await p.locator('[data-agent-panel-variant="center"]:visible').first().waitFor()
  }
  await center()
  await picker(downloads)
  await row('note.md').waitFor()
  await center()
  await picker(file, 'Meta+o')
  await bar().waitFor()
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'THIRD' }).waitFor()
  console.log('PASS open file and folder over center chat')
  const copy = join(a, 'copied.md')
  await s.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, copy)
  await tab('note.md').click({ button: 'right' })
  await p.getByRole('menuitem', { name: /另存为/ }).click()
  await tab('copied.md').waitFor()
  assert.equal(await bar().count(), 0)
  await picker(copy, 'Meta+o')
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'THIRD' }).waitFor()
  const beforeCopySave = (await prompts()).length
  await edit('COPIED')
  await check(
    async () => (await readFile(copy, 'utf8')).includes('COPIED'),
    'ordinary save after external Save As',
  )
  assert.equal((await prompts()).length, beforeCopySave)
  assert.equal((await readFile(file, 'utf8')).includes('COPIED'), false)
  await verifyEditorRecovery()
  await picker(file, 'Meta+o')
  await bar().waitFor()
  await p.locator('.project-strip-remote-item .project-strip-item').first().click()
  await p.locator('.project-strip-remote-item .project-strip-item.active').first().waitFor()
  await picker(file, 'Meta+o')
  await p.locator('.tiptap.ProseMirror:visible').filter({ hasText: 'THIRD' }).waitFor()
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
  await p.keyboard.press('Meta+w')
  await tab('note.md').waitFor({ state: 'detached' })
  await p.keyboard.press('Meta+Shift+t')
  await bar().getByText('未上传到远程主机', { exact: false }).waitFor()
  console.log('PASS remote reopens local file')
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
    if (name === 'short.work.md')
      await bar().getByText('以普通 Markdown 打开', { exact: false }).waitFor()
    await p
      .locator('.tiptap.ProseMirror:visible')
      .filter({ hasText: 'EXTERNAL DOCUMENT' })
      .waitFor()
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
  await p.getByRole('menuitem', { name: '移至新窗口' }).waitFor()
  assert.equal(await p.getByRole('menuitem', { name: '复制此页' }).count(), 0)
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
