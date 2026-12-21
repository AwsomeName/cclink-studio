// Run after electron-vite build. Exercise the workbench event sent by workbench_open_file
// without calling a model or opening the developer's own workspace.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { firstUse, makeHome, writeDiary } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ||= resolve('out')
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-md-body-')))
console.log('Temporary workspace', root)
let session
try {
  session = await makeHome(root, 'test', {
    launchTimeout: 60000,
    browserAutomationMode: 'legacy-cdp',
  })
  const page = await session.launch({ HOME: session.home, CFFIXED_USER_HOME: session.home })
  const workspaceKey = await firstUse(session, { disableAutomation: true })
  assert.ok(workspaceKey.startsWith(session.home + '/'))
  await page.evaluate(() => window.cclinkStudio.settings.set({ markdownAutoSave: false }))
  const metadata = '---\ntitle: "周计划"  \ntags: [A, B]\n---'
  const image = '\u00a0<img src="周计划.assets/image-1.png" alt="image-1.png" width="441">'
  await writeDiary(
    workspaceKey,
    '计划',
    '周计划.assets/image-1.png',
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  const body =
    [
      metadata,
      '# AIR 眼镜与 Studio 工作计划',
      '确认首板接线。[^1]',
      image,
      '| 日期 | 任务 |\n| --- | --- |\n| 周一 | 测试 |',
      '- [ ] 拍照',
      '[^1]: 断电后开始。',
    ].join('\n\n') + '\n'
  const path = await writeDiary(workspaceKey, '计划', '周计划.md', body)
  const open = async () => {
    await session.app.evaluate(
      ({ BrowserWindow }, request) => {
        BrowserWindow.getAllWindows()
          .find((win) => win.isVisible() && win.webContents.getURL().includes('index.html'))
          .webContents.send('eda:openFileRequest', request)
      },
      { workspaceKey, path },
    )
  }
  await open()
  const edit = page
    .locator('.markdown-editor-wrapper .tiptap[contenteditable=true]')
    .filter({ hasText: 'AIR 眼镜' })
  await edit.waitFor()
  await edit.locator('[data-markdown-image][data-sized="441"] img').waitFor()
  assert.equal(await edit.locator('table td').first().innerText(), '周一')
  assert.equal(await edit.locator('.markdown-footnote span').textContent(), '断电后开始。')
  assert.equal(await readFile(path, 'utf8'), body)
  const source = page.getByRole('button', { name: '切到源码', exact: true })
  await source.click()
  const code = page.locator('.cm-content')
  await code.waitFor()
  await code.locator('.cm-line').filter({ hasText: '确认首板' }).click()
  await page.keyboard.press('End')
  await page.keyboard.insertText('待复核')
  await page.getByRole('button', { name: '切到正文', exact: true }).click()
  await edit.getByText(/待复核/).waitFor()
  await source.click()
  await code.waitFor()
  await open()
  await edit.getByText(/待复核/).waitFor()
  assert.equal(await page.locator('.tab-title').filter({ hasText: '周计划.md' }).count(), 1)
  await edit.locator('input[type=checkbox]').check()
  await edit.locator('td').last().click()
  await page.keyboard.press('End')
  await page.keyboard.insertText('记录')
  // Fault injection only in the isolated test window. Drop the table on the verification
  // parse, then let the next attempt run through the real parser.
  await edit.evaluate((element) => {
    const parser = element.editor.markdown
    const parse = parser.parse.bind(parser)
    parser.parse = (text) => {
      parser.parse = parse
      const result = parse(text)
      result.content = result.content.filter((node) => node.type !== 'table')
      return result
    }
  })
  await page.keyboard.press('ControlOrMeta+s')
  const alert = page
    .locator('.markdown-editor-wrapper [role=alert]')
    .filter({ hasText: '草稿仍可编辑' })
  await alert.waitFor()
  assert.equal(await readFile(path, 'utf8'), body)
  assert.ok(await edit.isVisible())
  assert.match(await edit.locator('td').last().innerText(), /记录/)
  // Capture the report inside the disposable renderer, leaving the system clipboard alone.
  const report = await alert
    .getByRole('button', { name: '复制诊断日志' })
    .evaluate(async (button) => {
      const clipboard = navigator.clipboard
      let copied
      clipboard.writeText = async (text) => {
        copied = text
      }
      try {
        button.click()
        return copied
      } finally {
        delete clipboard.writeText
      }
    })
  const diagnostic = JSON.parse(report.split('```json\n')[1].split('\n```')[0])
  assert.notEqual(diagnostic.source.hash, diagnostic.serialized.hash)
  assert.ok(diagnostic.roundTrip.differences.some((item) => item.key === 'tableRows'))
  assert.ok(!report.includes('确认首板接线'))
  await alert.getByRole('button', { name: /定位到第/ }).click()
  await alert.getByRole('button', { name: '重试保存' }).click()
  await alert.waitFor({ state: 'detached' })
  const until = Date.now() + 10000
  let saved
  do {
    await page.waitForTimeout(120)
    saved = await readFile(path, 'utf8')
  } while (!saved.includes('记录') && Date.now() < until)
  const resources =
    '<!-- cclink-document: {"version":1,"resources":"周计划.assets/manifest.json"} -->'
  assert.ok(saved.startsWith(resources + '\n\n' + metadata))
  assert.ok(saved.includes('\n\n' + image + '\n\n'))
  assert.match(saved, /待复核/)
  assert.match(saved, /\[x\] 拍照/)
  assert.match(saved, /记录/)
  assert.ok(saved.endsWith('[^1]: 断电后开始。\n'))
  await source.click()
  await code.waitFor()
  await session.close()
  const restarted = await session.launch({ HOME: session.home, CFFIXED_USER_HOME: session.home })
  await restarted.locator('.tab-title').filter({ hasText: '周计划.md' }).first().click()
  const restored = restarted
    .locator('.tiptap[contenteditable=true]')
    .filter({ hasText: 'AIR 眼镜' })
  await restored.locator('table').waitFor()
  await restored.locator('[data-markdown-image][data-sized="441"] img').waitFor()
  assert.ok(await restored.locator('input[type=checkbox]').isChecked())
  assert.equal(await readFile(path, 'utf8'), saved)
  // Reproduce the old parser losing NBSP on its verification pass. Quit with the
  // failed draft pending, then reopen with the unmodified parser and save normally.
  await restored.locator('td').last().click()
  await restarted.keyboard.press('End')
  await restarted.keyboard.insertText('未保存补记')
  await restored.evaluate((element) => {
    const parser = element.editor.markdown
    const parse = parser.parse.bind(parser)
    parser.parse = (text) => parse(text.replace('\u00a0<img', '<img'))
  })
  await restarted.keyboard.press('ControlOrMeta+s')
  await restarted.locator('.markdown-conflict-banner').filter({ hasText: '正文内容' }).waitFor()
  assert.equal(await readFile(path, 'utf8'), saved)
  await session.close()
  const recovered = await session.launch({ HOME: session.home, CFFIXED_USER_HOME: session.home })
  await recovered.locator('.tab-title').filter({ hasText: '周计划.md' }).first().click()
  const draft = recovered.locator('.tiptap[contenteditable=true]').filter({ hasText: '未保存补记' })
  await draft.locator('[data-markdown-image][data-sized="441"] img').waitFor()
  assert.equal(await readFile(path, 'utf8'), saved)
  await draft.locator('td').last().click()
  await recovered.keyboard.press('ControlOrMeta+s')
  const deadline = Date.now() + 10000
  let result
  do {
    await recovered.waitForTimeout(100)
    result = await readFile(path, 'utf8')
  } while (!result.includes('未保存补记') && Date.now() < deadline)
  assert.ok(result.includes('未保存补记'))
  assert.ok(result.includes('\n\n' + image + '\n\n'))
  assert.match(result, /待复核/)
  assert.match(result, /\[x\] 拍照/)
  console.log(
    'PASS Agent open, source switch, blocked table loss with diagnostics, retry, sized image and adjacent space, recovery and save of a blocked draft after restart',
  )
} catch (error) {
  if (session?.page && !session.page.isClosed())
    console.error(
      (
        await session.page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 900),
    )
  throw error
} finally {
  await session?.close()
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
