// macOS, after electron-vite build. Covers the nine cases in tab-open-folder-2026-12-21.
// The picker and confirmation return scripted answers. Files, IPC, views and project switches are real.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
import { seedWorkspaceProfile } from './smoke-workspace-profile.mjs'

process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-save-recovery-')))
const read = (path) => readFile(path, 'utf8')
const wait = async (predicate, message) => {
  for (let n = 0; n < 100; n++) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw Error(message)
}
const session = await makeHome(root, 'user', { browserAutomationMode: 'legacy-cdp' })
const a = join(session.home, 'First'),
  outside = join(session.home, 'External'),
  b = join(a, 'Second')
try {
  await mkdir(b, { recursive: true })
  await mkdir(outside)
  await writeFile(join(b, 'child.md'), 'CHILD')
  await seedWorkspaceProfile(session.profile, a)
  await writeFile(
    join(session.profile, 'settings.json'),
    JSON.stringify({
      browserAutomationMode: 'legacy-cdp',
      componentSetupPageSeenVersion: 99,
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: a,
      recentWorkspacePaths: [a],
      markdownAutoSave: false,
    }),
  )
  const p = await session.launch()
  p.setDefaultTimeout(12000)
  await p.context().setOffline(true)
  const project = (path) =>
    p.locator('.project-strip-item[data-project-path="' + path + '"]').first()
  const active = (path) =>
    p
      .locator('.project-strip-item[data-project-path="' + path + '"][aria-current=page]')
      .first()
      .waitFor()
  await active(a)
  await session.app.evaluate(({ dialog, BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setSize(1420, 900)
    global.answers = []
    dialog.showMessageBox = async () => ({ response: global.answers.shift() ?? 1 })
  })
  const choose = (dest) =>
    session.app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, dest)
  const press = (keys) => p.keyboard.press(keys)
  const tabs = (name) => p.locator('[data-workbench-tab-id]').filter({ hasText: name })
  const selected = () => p.locator('[data-workbench-tab-id][aria-selected=true]').first()
  const id = (tab) => tab.getAttribute('data-workbench-tab-id')
  const tabById = (key) => p.locator('[data-workbench-tab-id="' + key + '"]')
  const editor = p.locator('.ProseMirror:visible').last()
  const source = p.getByLabel('HTML 源码', { exact: true })
  const pick = async (path) => {
    await session.pickDirectory(path)
    await press('Meta+o')
    await selected()
      .filter({ hasText: path.split('/').at(-1) })
      .waitFor()
  }
  const menu = async (tab, name) => {
    await tab.click({ button: 'right' })
    await p.getByRole('menuitem', { name }).first().click()
  }
  const saveAs = async (dest) => {
    await choose(dest)
    await menu(selected(), /另存为/)
  }
  const switchTo = async (path) => {
    await project(path).click()
    await active(path)
  }
  const finder = (path) =>
    session.app.evaluate(({ app }, filePath) => {
      app.emit('open-file', { preventDefault() {} }, filePath)
    }, path)
  const waitDisk = async (path, body) =>
    wait(async () => (await read(path).catch(() => null)) === body, '未写入 ' + path)
  const missing = (path) => assert.rejects(read(path), { code: 'ENOENT' })
  const closeDraft = async (dest) => {
    await choose(dest)
    await session.app.evaluate(() => global.answers.push(0))
    await press('Meta+w')
  }
  for (const label of ['only', 'populated']) {
    const dir = join(outside, label + '.assets'),
      manifest = join(dir, 'manifest.json')
    await mkdir(dir)
    await writeFile(manifest, 'custom')
    if (label === 'populated') await writeFile(join(dir, 'photo.png'), 'image')
    await p.locator('.tab-create-plus-button:visible').first().click()
    await p
      .getByRole('menuitem', { name: /Markdown/ })
      .first()
      .click()
    await editor.focus()
    await p.keyboard.insertText('FRESH')
    await editor.filter({ hasText: 'FRESH' }).waitFor()
    const draft = tabById(await id(selected()))
    const dest = join(outside, label + '.md')
    await closeDraft(dest)
    await p
      .getByText(/目标资源目录已存在/)
      .first()
      .waitFor()
    await missing(dest)
    assert.equal(await read(manifest), 'custom')
    if (label === 'populated') assert.equal(await read(join(dir, 'photo.png')), 'image')
    assert.equal(await editor.innerText(), 'FRESH')
    const safe = join(outside, label + '-copy.md')
    await closeDraft(safe)
    await waitDisk(safe, 'FRESH')
    await draft.waitFor({ state: 'detached' })
  }
  console.log('PASS P0-1 close uses the same resource guard and preserves the draft')
  for (const ext of ['txt', 'html', 'md']) {
    const dest = join(outside, 'race.' + ext)
    await writeFile(dest, 'OLD')
    await choose(dest)
    const selection = await p.evaluate(() =>
      window.cclinkStudio.dialog.showSaveDialog({ editorSaveAs: true }),
    )
    await writeFile(dest, 'NEWER')
    const result = await p.evaluate(async ({ filePath, saveAsId, markdownTargetHash }) => {
      const fs = window.cclinkStudio.fs
      if (!filePath.endsWith('.md'))
        return (await fs.saveTextDocument({ filePath, content: 'COPY', saveAsId, force: true }))
          .status
      try {
        await fs.saveMarkdownDocumentAs({
          targetPath: filePath,
          content: 'COPY',
          expectedHash: markdownTargetHash,
          saveAsId,
        })
        return 'saved'
      } catch (e) {
        if (!String(e).includes('目标已变化')) throw e
        return 'conflict'
      }
    }, selection)
    assert.equal(result, 'conflict')
    assert.equal(await read(dest), 'NEWER')
  }
  console.log('PASS P0-2 picker rejects changes before commit for text, HTML and Markdown')
  await session.pickDirectory(b)
  await press('Meta+Shift+o')
  await p.locator('.folder-browser-label').filter({ hasText: 'child.md' }).waitFor()
  await session.pickDirectory(b)
  await p.getByRole('button', { name: '作为项目打开', exact: true }).click()
  await active(b)
  const from = join(outside, 'other.md')
  await writeFile(from, 'OTHER')
  for (const [owner, writer, name] of [
    [b, a, 'inside.md'],
    [a, b, 'private.md'],
  ]) {
    await switchTo(owner)
    const dest = join(b, name)
    await writeFile(dest, 'BASE')
    await pick(dest)
    await editor.filter({ hasText: 'BASE' }).waitFor()
    await editor.focus()
    await press('Meta+End')
    await p.keyboard.insertText('-DIRTY')
    await editor.filter({ hasText: 'BASE-DIRTY' }).waitFor()
    await switchTo(writer)
    await pick(from)
    await editor.filter({ hasText: 'OTHER' }).waitFor()
    await saveAs(dest)
    await p
      .getByText(/另一个工作空间有未保存/)
      .first()
      .waitFor()
    assert.equal(await read(dest), 'BASE')
    await switchTo(owner)
    await tabs(name).first().click()
    await editor.filter({ hasText: 'BASE-DIRTY' }).waitFor()
  }
  console.log('PASS P0-3 project and external drafts protected across switches')
  await tabs('other.md').first().click()
  const childCopy = join(b, 'copy.md')
  await saveAs(childCopy)
  await waitDisk(childCopy, 'OTHER')
  await selected().filter({ hasText: 'copy.md' }).filter({ hasText: '外部' }).waitFor()
  console.log('PASS P1-6 selected child project destination remains external')
  const assets = join(outside, 'links.assets', 'data')
  await mkdir(assets, { recursive: true })
  await writeFile(join(assets, 'manifest.json'), 'nested')
  await writeFile(join(outside, 'links.assets', 'image.png'), 'image')
  const links = join(outside, 'links.md')
  await writeFile(links, '[meta](links.assets/data/manifest.json) [pic](links.assets/image.png)')
  await pick(links)
  await editor.filter({ hasText: 'meta' }).waitFor()
  const copy = join(a, 'twin.md')
  await saveAs(copy)
  await tabs('twin.md').first().waitFor()
  assert.ok((await read(copy)).includes('twin.assets/data/manifest.json'))
  assert.equal(await read(join(a, 'twin.assets', 'data', 'manifest.json')), 'nested')
  assert.equal(await read(join(a, 'twin.assets', 'image.png')), 'image')
  assert.equal(await read(join(assets, 'manifest.json')), 'nested')
  console.log('PASS P1-5 nested manifest is a regular attachment')

  const original = '<h1>original</h1>'
  const openPair = async (name) => {
    const path = join(outside, name)
    await writeFile(path, original)
    await pick(path)
    const previewId = await id(selected())
    await menu(tabById(previewId), '以源码打开')
    await source.waitFor()
    await wait(async () => (await source.inputValue()) === original, 'HTML source did not load')
    return { path, previewId, sourceId: await id(selected()) }
  }
  const lose = async (path) => {
    await switchTo(b)
    await rm(path)
    await switchTo(a)
    await p.locator('.local-file-recovery').waitFor()
  }
  for (const view of ['source', 'preview']) {
    const name = view + '.html'
    const { path, previewId, sourceId } = await openPair(name)
    await lose(path)
    const closed = tabById(view === 'source' ? sourceId : previewId)
    await closed.click()
    await press('Meta+w')
    await closed.waitFor({ state: 'detached' })
    await writeFile(path, original)
    await press('Meta+Shift+t')
    await wait(async () => (await tabs(name).count()) === 2, 'missing reopened ' + view)
    await p.locator('.local-file-recovery').waitFor({ state: 'hidden' })
    if (view === 'source') await source.waitFor()
    else
      await wait(
        () =>
          session.app.evaluate(
            ({ webContents }, suffix) =>
              webContents.getAllWebContents().some((w) => w.getURL().endsWith('/' + suffix)),
            name,
          ),
        'restored preview',
      )
  }
  console.log('PASS P1-1 history restores each unavailable view independently')
  const name = 'pair.html'
  const { path, previewId, sourceId } = await openPair(name)
  await source.fill('UNSAVED')
  await lose(path)
  await tabById(previewId).click()
  await writeFile(path, original)
  await session.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1080, 660),
  )
  const retry = p.getByRole('button', { name: '重试', exact: true })
  assert.ok((await p.locator('.editor-group.focused > .browser-toolbar-shell').count()) <= 1)
  assert.ok(
    (await p.locator('.editor-group.focused > .workbench-content').boundingBox())?.height > 0,
  )
  await retry.click()
  await retry.waitFor({ state: 'hidden' })
  await menu(tabById(previewId), '以源码打开')
  await source.waitFor()
  assert.equal(await id(selected()), sourceId)
  assert.equal(await source.inputValue(), 'UNSAVED')
  assert.equal(await tabs(name).count(), 2)
  await finder(path)
  await wait(async () => (await id(selected())) === previewId, 'Finder priority')
  assert.equal(await tabs(name).count(), 2)
  console.log('PASS P1-2 reuses the unavailable source and its draft, Finder prefers preview')
  await tabById(sourceId).click()
  await lose(path)
  await tabById(sourceId).click()
  await writeFile(path, original)
  await retry.focus()
  await press('Enter')
  await source.waitFor()
  assert.equal(await source.inputValue(), 'UNSAVED')
  await session.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1420, 900),
  )
  console.log('PASS P1-3 mouse and keyboard retry at reduced height')
  const target = join(outside, 'target.html')
  await writeFile(target, '<h1>OLD</h1>')
  await pick(target)
  const targetId = await id(selected())
  const previewText = () =>
    session.app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((w) => w.getURL().endsWith('/target.html'))
        ?.executeJavaScript('document.body.innerText')
        .catch(() => null),
    )
  await wait(async () => (await previewText()) === 'OLD', 'initial HTML')
  await tabById(sourceId).click()
  await source.fill('<h1>NEW</h1>')
  await saveAs(target)
  await waitDisk(target, '<h1>NEW</h1>')
  await finder(target)
  await wait(
    async () => (await id(selected())) === targetId && (await previewText()) === 'NEW',
    'stale HTML after save',
  )
  console.log('PASS P1-4 Finder displays the committed copy in the original preview')
} finally {
  try {
    await session.close()
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}
