import { composerValue } from './lib/agent-composer.mjs'
import { selectCapability } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'

// Isolate NSPasteboard and the workspace. Never overwrite the user's general pasteboard.
if (process.platform !== 'darwin') throw Error('Finder paste smoke requires macOS')
await mkdir(resolve('.cache'), { recursive: true })
const root = await realpath(await mkdtemp(resolve('.cache/paste-smoke-')))
console.log('Temporary workspace', root)
process.env.DIARY_BUILD ??= 'out'
let session
try {
  session = await makeHome(root, 'studio', { background: true })
  const project = join(session.home, 'project')
  const dest = join(project, '资料')
  await mkdir(dest, { recursive: true })
  const files = [join(session.home, '报价 单.pdf'), join(session.home, '清单.xlsx')]
  for (const file of files) await writeFile(file, 'sample ' + file)
  const png = join(session.home, '预览.png')
  await writeFile(
    png,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  files.push(png)
  await writeFile(join(project, 'note.md'), '# Note')
  await writeFile(
    join(session.profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 2,
      browserAutomationMode: 'legacy-cdp',
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: project,
      claudeRuntimeSource: 'system',
    }),
  )
  await writeFile(
    join(session.profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        [project]: {
          workspaceKey: project,
          workspacePath: project,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
  const launcher = join(session.home, 'launch.cjs')
  // Substitute a private macOS pasteboard for the two fixed clipboard scripts.
  // Finder publishes file reference URLs, not path URLs.
  const boardScript = `$.NSPasteboard.pasteboardWithUniqueName
 const entries=$.NSMutableArray.alloc.init
 ${files.map((f) => 'entries.addObject($.NSURL.fileURLWithPath(' + JSON.stringify(f) + ').fileReferenceURL)').join('\n')}
 board.writeObjects(entries)`
  const shim = `
 const cp=require('node:child_process')
 const original=cp.execFile
 const execute=require('node:util').promisify(original)
 cp.execFile=function(...args){return original(...args)}
 cp.execFile[require('node:util').promisify.custom]=function(exe,args,...rest){
   if(exe==='/usr/bin/osascript' && args[3]?.includes('pasteboardItems')){
     args=[...args]
     args[3]=args[3].replace('$.NSPasteboard.generalPasteboard',${JSON.stringify(boardScript)}).replace('JSON.stringify','board.releaseGlobally;JSON.stringify')
   }
   return execute(exe,args,...rest)
 }
 require('node:module').syncBuiltinESMExports()
 `
  await writeFile(launcher, shim + (await readFile(launcher, 'utf8')))
  const p = await session.launch({
    HOME: session.home,
    CODEX_HOME: join(root, 'codex'),
    TMPDIR: root,
  })
  p.setDefaultTimeout(6500)
  const close = p.getByRole('button', { name: '关闭首次使用' })
  if (await close.isVisible()) await close.click()
  await selectCapability(p, '文件')
  const folder = p.locator('.file-tree-item').filter({ hasText: '资料' }).first()
  await folder.click()
  const paste = () => p.keyboard.press('Meta+v')
  await paste()
  const tree = p.locator('.file-tree')
  await tree.getByText('报价 单.pdf', { exact: true }).waitFor()
  await folder.click()
  await paste()
  await tree.getByText('清单 副本.xlsx', { exact: true }).waitFor()
  assert.equal(await readFile(join(dest, '清单 副本.xlsx'), 'utf8'), 'sample ' + files[1])
  const rect = await tree.boundingBox()
  await tree.click({ position: { x: 8, y: rect.height - 6 } })
  await paste()
  await tree.getByText('报价 单.pdf', { exact: true }).nth(1).waitFor()
  assert.equal(await readFile(join(project, '报价 单.pdf'), 'utf8'), 'sample ' + files[0])
  console.log('PASS Finder batch, duplicate and root')
  const field = p.locator('.agent-input:visible').first()
  await field.fill('核对')
  await session.app.evaluate(({ dialog }) => {
    globalThis.confirmations = []
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1)
      if (options.title !== '附加本机文件') return { response: options.cancelId ?? 1 }
      globalThis.confirmations.push(options.detail)
      return { response: globalThis.confirmations.length === 1 ? 1 : 0 }
    }
  })
  // Real disk-backed Chromium Files. Only the paste event is synthesized.
  const picker = p.locator('.agent-composer-menu-wrap input[type=file]').first()
  const add = async () => {
    await picker.evaluate((el) => {
      el.addEventListener(
        'change',
        (e) => {
          e.stopImmediatePropagation()
          const data = new DataTransfer()
          for (const f of el.files) data.items.add(f)
          document
            .querySelector('.agent-input')
            .dispatchEvent(
              new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
            )
          el.value = ''
        },
        { once: true, capture: true },
      )
    })
    await picker.setInputFiles(files)
  }
  await add()
  const countConfirmations = () => session.app.evaluate(() => globalThis.confirmations.length)
  for (let i = 0; i < 60 && !(await countConfirmations()); i++) await p.waitForTimeout(50)
  assert.equal(await countConfirmations(), 1)
  const preview = p.locator('.agent-image-attachment img')
  assert.equal(await preview.count(), 0)
  const attachments = p.locator('.composer-att-file strong')
  assert.equal(await attachments.count(), 0)
  assert.equal(await composerValue(field), '核对')
  await add()
  await attachments.nth(1).waitFor()
  await preview.waitFor()
  assert.equal(await preview.count(), 1)
  assert.deepEqual(await attachments.allTextContents(), ['报价 单.pdf', '清单.xlsx'])
  assert.equal(await session.app.evaluate(() => globalThis.confirmations.length), 2)
  await p.getByRole('button', { name: '移除 清单.xlsx' }).click()
  assert.equal(await attachments.count(), 1)
  await p.getByRole('button', { name: '移除 预览.png' }).click()
  await field.fill('')
  await p.locator('.agent-send-btn.agent-composer-labeled-action:enabled').first().waitFor()
  console.log(
    'PASS mixed file and image paste, cancel, confirmation, removal and file-only send enabled',
  )
  // Delay the last file check in this disposable main process. Block model calls
  // even if a regression lets the submission through after Stop.
  await session.app.evaluate(({ ipcMain }) => {
    globalThis.pasteSendCount = 0
    ipcMain.removeHandler('agent:sendMessage')
    ipcMain.handle('agent:sendMessage', () => {
      globalThis.pasteSendCount++
      return { success: false, error: 'Unexpected send during paste smoke' }
    })
    ipcMain.removeHandler('fs:resolveLocalFile')
    ipcMain.handle(
      'fs:resolveLocalFile',
      (_event, path) =>
        new Promise((resolve) => {
          globalThis.releasePasteCheck = () => resolve({ path, size: 1, workspacePath: null })
        }),
    )
  })
  await field.fill('确认前停止')
  const previewRow = p.locator('.agent-message.user').filter({ hasText: '确认前停止' })
  await p.locator('[data-agent-action="send"]:visible').first().click()
  const stop = p.locator('[data-agent-action="stop"]:visible').first()
  await stop.waitFor()
  await previewRow.first().waitFor()
  assert.equal(await session.app.evaluate(() => typeof globalThis.releasePasteCheck), 'function')
  await stop.click()
  await attachments.first().waitFor()
  await previewRow.first().waitFor({ state: 'detached' })
  assert.equal(await composerValue(field), '确认前停止')
  await session.app.evaluate(() => globalThis.releasePasteCheck())
  await p.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  assert.equal(await session.app.evaluate(() => globalThis.pasteSendCount), 0)
  assert.equal(await previewRow.count(), 0)
  assert.deepEqual(await attachments.allTextContents(), ['报价 单.pdf'])
  console.log('PASS stop during preflight restores the file draft and prevents dispatch')
} catch (e) {
  if (session?.page) console.log((await session.page.locator('body').innerText()).slice(-1000))
  throw e
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true })
}
