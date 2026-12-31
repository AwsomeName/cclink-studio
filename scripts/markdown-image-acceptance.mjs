#!/usr/bin/env node
// Markdown image sizing and image attach acceptance
// (docs/design/markdown-image-size-multimodal-2026-11-25/mockup.html).
// Real Electron, isolated home/profile/workspace, simulated documents; no model or account.
//
//   pnpm exec electron-vite build --outDir .cache/diary-build
//   node scripts/markdown-image-acceptance.mjs [evidenceDir] [--flow-only | --drag-only]
import { selectCapability } from './sidebar-entry-lib.mjs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const flowOnly = process.argv.includes('--flow-only')
const dragOnly = process.argv.includes('--drag-only')
const repository = resolve(import.meta.dirname, '..')
const build = resolve(repository, process.env.DIARY_BUILD ?? '.cache/diary-build')
const evidence = resolve(
  process.argv.slice(2).find((arg) => !arg.startsWith('--')) ??
    '/tmp/cclink-markdown-image-evidence',
)
const root = await realpath(await mkdtemp(join(homedir(), '.cclink-markdown-image-')))
const home = join(root, 'home')
const workspace = join(home, 'workspace')
const profile = join(root, 'profile')
await Promise.all([home, workspace, profile, evidence].map((p) => mkdir(p, { recursive: true })))

function png(width, height, noise) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf) => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  const rows = []
  for (let y = 0; y < height; y++)
    rows.push(Buffer.from([0]), noise ? randomBytes(width * 4) : Buffer.alloc(width * 4, 0x80))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows), { level: noise ? 0 : 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const results = []
function record(id, ok, summary, details = {}) {
  results.push({ id, status: ok ? 'PASS' : 'FAIL', summary, ...details })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${summary}`)
  for (const [key, value] of Object.entries(details))
    console.log(`     ${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
}
const sha = async (path) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex')

await mkdir(join(workspace, 'doc.assets'))
await writeFile(join(workspace, 'doc.assets', 'a.png'), png(600, 400, false))
await writeFile(join(workspace, 'doc.assets', 'b.png'), png(500, 300, true))
await writeFile(
  join(workspace, 'drawing.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg" width="213" height="151"><rect width="100%" height="100%" fill="red"/></svg>',
)
// A different origin, no extension, no CORS headers. Copy must work after it goes offline.
const networkImage = png(373, 233, false)
const server = createServer((_request, response) => {
  response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=3600' })
  response.end(networkImage)
})
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
server.unref()
const networkUrl = `http://127.0.0.1:${server.address().port}/img?asset=1`
const SOURCE = [
  '# 选型',
  '',
  '| 事项 | 照片 |',
  '| --- | --- |',
  '| 喇叭 A | ![喇叭A](doc.assets/a.png) |',
  '',
  '上午测了喇叭 A，见图：',
  '',
  '![喇叭B](doc.assets/b.png)',
  '',
  '结论待定。',
  '',
  '| 部件 | 记录 |',
  '| --- | --- |',
  // As an earlier version saved a cell holding text, an image and text (U+001F separators).
  '| 外壳 | 喇叭集成\u001f![修角](doc.assets/b.png)\u001f光机外侧修角 |',
  '',
  '段内配图 ![段内](doc.assets/a.png) 后面的说明文字。',
  '',
  `![网络配图](${networkUrl})`,
  '',
].join('\n')
const upper = '<img src="doc.assets/a.png" alt="旧图 A" width="208">'
const lower = '<img src="doc.assets/b.png" alt="旧图 B" title="保留标题" width="164">'
const third = '<img src="doc.assets/a.png" alt="旧图 C" width="124">'
await writeFile(
  join(workspace, 'doc.md'),
  dragOnly
    ? ['拖动图片', upper, lower, '下方正文', third].join('\n\n')
    : flowOnly
      ? '<img src="doc.assets/a.png" alt="参考图" width="128">\n\n排期记录\n'
      : SOURCE,
)
const hashA = await sha(join(workspace, 'doc.assets', 'a.png'))
const hashB = await sha(join(workspace, 'doc.assets', 'b.png'))

await writeFile(
  join(profile, 'settings.json'),
  JSON.stringify({
    // Playwright Electron needs a DevTools endpoint in this disposable profile.
    browserAutomationMode: 'legacy-cdp',
    componentSetupPageSeenVersion: 2,
    startupWorkspaceTarget: 'resume',
    lastWorkspacePath: workspace,
    recentWorkspacePaths: [workspace],
    claudeRuntimeSource: 'system',
    markdownAutoSave: false,
  }),
)
const launcher = join(root, 'launch.cjs')
await writeFile(
  launcher,
  `const {app}=require('electron');app.setPath('home',${JSON.stringify(home)});app.setPath('documents',${JSON.stringify(home)});app.setAppPath(${JSON.stringify(repository)});require(${JSON.stringify(join(build, 'main/index.js'))});`,
)

let app
let page
const pageErrors = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const disk = () => readFile(join(workspace, 'doc.md'), 'utf8')
const editor = () => page.locator('.tiptap[contenteditable="true"]')
const shot = (name) => page.screenshot({ path: join(evidence, `${name}.png`) }).catch(() => {})

async function launch() {
  app = await _electron.launch({
    executablePath: electronPath,
    args: [launcher],
    cwd: repository,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
    },
    timeout: 30_000,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(10_000)
  page.on('console', (message) => {
    if (message.type() === 'error') console.log('[renderer error]', message.text().slice(0, 300))
  })
  page.on('pageerror', (error) => {
    pageErrors.push(String(error).slice(0, 300))
    console.log('[page error]', String(error).slice(0, 300))
  })
  await page.waitForSelector('.main-window')
  const wizard = page.getByRole('dialog', { name: '设置我的空间' })
  if (await wizard.isVisible({ timeout: 3000 }).catch(() => false)) {
    await wizard.getByRole('button', { name: '关闭首次使用' }).click()
    await wizard.waitFor({ state: 'detached' }).catch(() => {})
  }
  const tree = page.locator('.file-tree-name').getByText('doc.md', { exact: true })
  if (!(await tree.isVisible().catch(() => false))) {
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
    }, workspace)
    await page
      .getByRole('button', { name: /新建.*打开/ })
      .first()
      .click()
    await page
      .getByRole('button', { name: /打开已有项目/ })
      .first()
      .click()
    await sleep(1500)
  }
  if (!(await tree.isVisible().catch(() => false))) await selectCapability(page, '文件')
  await tree.click()
  await editor().waitFor()
  await page.locator('.markdown-image-sizer img').first().waitFor()
}
async function relaunch() {
  await app.close()
  await launch()
}

async function checkImageDrag() {
  const img = (name) => editor().locator('img[alt="旧图 ' + name + '"]')
  const marker = () => page.locator('.markdown-image-insertion')
  const read = async () => {
    await img('B').waitFor()
    return editor()
      .locator('.markdown-image-sizer img')
      .evaluateAll(async (images) => {
        await Promise.all(images.map((image) => image.decode()))
        return images.map((image) => {
          const { x, y, width } = image.getBoundingClientRect()
          return { alt: image.alt, x, y, width }
        })
      })
  }
  const drag = async (side, cancel = false, target = 'A') => {
    const a = await img(target).boundingBox()
    const b = await img('B').boundingBox()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await page.mouse.down()
    const x = side === 'blank' ? a.x + a.width + 50 : a.x + a.width * (side === 'left' ? 0.2 : 0.8)
    await page.mouse.move(x, a.y + a.height / 2, { steps: 12 })
    await marker().waitFor({ timeout: 3000 })
    const line = await marker().boundingBox()
    const correct = side === 'left' ? line.x < a.x : line.x >= a.x + a.width
    if (cancel) await page.keyboard.press('Escape')
    else if (side === 'blank') await shot('drag-insertion')
    await page.mouse.up()
    await marker().waitFor({ state: 'detached' })
    return correct && !(await page.locator('.markdown-image-ghost').count())
  }
  const initial = await read()
  const cancelled = await drag('right', true)
  record(
    'drag-cancel',
    cancelled &&
      JSON.stringify(await read()) === JSON.stringify(initial) &&
      (await page.locator('.tab.active .tab-dirty-dot').count()) === 0,
    'Esc 取消，旧图仍在原位且文档未改动',
  )
  const leftMarker = await drag('left')
  const left = await read()
  record(
    'drag-left',
    leftMarker && left[0].alt === '旧图 B' && left[0].y === left[1].y && left[0].x < left[1].x,
    '拖到上图左半边，蓝线和最终左右顺序一致',
    { left },
  )
  await page.keyboard.press('Meta+z')
  await editor().locator('figure img').nth(1).waitFor()
  const undo = await read()
  record(
    'drag-undo',
    JSON.stringify(undo) === JSON.stringify(initial),
    '一次撤销恢复两个独立段落',
    { undo },
  )
  const rightMarker = await drag('blank')
  const right = await read()
  await page.keyboard.press('Meta+s')
  await page.locator('.tab.active .tab-dirty-dot').waitFor({ state: 'detached' })
  const saved = await disk()
  record(
    'drag-right-save',
    rightMarker &&
      right[0].alt === '旧图 A' &&
      right[0].y === right[1].y &&
      saved.includes(upper + lower) &&
      saved.includes('下方正文') &&
      saved.split('doc.assets/a.png').length === 3 &&
      saved.split('doc.assets/b.png').length === 2,
    '拖到右侧留白，保存时两条原引用只出现一次且写在同一行',
    { right },
  )
  await relaunch()
  const reopened = await read()
  await shot('drag-reopened')
  record(
    'drag-reopen',
    JSON.stringify(reopened) === JSON.stringify(right) &&
      reopened[0].width === 208 &&
      reopened[1].width === 164 &&
      (await img('B').getAttribute('title')) === '保留标题' &&
      reopened[0].x < reopened[1].x &&
      reopened[0].y === reopened[1].y &&
      (await editor().locator('p .markdown-image-caption:visible').count()) === 2 &&
      (await sha(join(workspace, 'doc.assets', 'a.png'))) === hashA &&
      (await sha(join(workspace, 'doc.assets', 'b.png'))) === hashB,
    '重启后保持并排、图注、标题和原宽度，原文件未改动',
    { reopened },
  )
  await drag('left')
  const swapped = await read()
  await page.keyboard.press('Meta+s')
  await page.locator('.tab.active .tab-dirty-dot').waitFor({ state: 'detached' })
  const reordered = await disk()
  await relaunch()
  const final = await read()
  record(
    'drag-reorder',
    swapped[0].alt === '旧图 B' &&
      reordered.includes(lower + upper) &&
      JSON.stringify(final) === JSON.stringify(swapped) &&
      final[0].y === final[1].y &&
      pageErrors.length === 0,
    '同排换序再保存、重启仍是左 B 右 A',
    { final, pageErrors },
  )
  await img('A').dblclick()
  await page.getByRole('dialog', { name: '查看原图' }).waitFor()
  await page.keyboard.press('Escape')
  record(
    'drag-viewer',
    !(await page.getByRole('dialog', { name: '查看原图' }).isVisible()),
    '双击预览和 Esc 关闭仍然可用',
  )
  await drag('right', false, 'C')
  const survivor = editor().locator('figure:has(img[alt="旧图 A"]) figcaption')
  await survivor.waitFor()
  const moved = await read()
  record(
    'drag-survivor',
    (await survivor.innerText()) === '旧图 A' &&
      moved[0].width === 208 &&
      moved[1].alt === '旧图 C' &&
      moved[2].alt === '旧图 B' &&
      moved[1].y === moved[2].y &&
      pageErrors.length === 0,
    '跨行拖走一张图，原行剩图立即显示图注并保留宽度',
    { moved },
  )
  await page.keyboard.press('Meta+z')
}

async function checkImageFlow() {
  const pictures = () => editor().locator('p .markdown-image-node.inline img')
  const positions = () =>
    pictures().evaluateAll((images) =>
      images.map((image) => {
        const { x, y, width } = image.getBoundingClientRect()
        return [x, y, width]
      }),
    )
  const paste = async (names) => {
    // Deliver real File objects without changing the user's system clipboard.
    await editor().evaluate(
      (el, { names, data }) => {
        for (const name of names) {
          const clipboardData = new DataTransfer()
          clipboardData.items.add(
            new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name, {
              type: 'image/png',
            }),
          )
          el.dispatchEvent(
            new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
          )
        }
      },
      { names, data: png(480, 180, false).toString('base64') },
    )
  }
  const save = async () => {
    await page.keyboard.press('Meta+s')
    await page.locator('.tab.active .tab-dirty-dot').waitFor({ state: 'detached' })
    return disk()
  }
  await editor().getByText('排期记录', { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await paste(['left.png', 'right.png'])
  await pictures().nth(1).waitFor()
  await pictures().evaluateAll((images) => Promise.all(images.map((image) => image.decode())))
  const before = await positions()
  await shot('flow-paste')
  record(
    'flow-paste',
    before.length === 2 &&
      before[0][1] === before[1][1] &&
      before[1][0] > before[0][0] &&
      before[0][2] === 280,
    '连续粘贴两张图自动并排',
    { before },
  )
  await pictures().first().click()
  const handle = editor().locator('.markdown-image-resize-handle')
  const h = await handle.boundingBox()
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
  await page.mouse.down()
  await page.mouse.move(h.x + h.width / 2 - 80, h.y + h.height / 2, { steps: 6 })
  await page.mouse.up()
  const after = await positions()
  const saved = await save()
  const line = saved.split('\n').find((l) => l.includes('left.png')) ?? ''
  record(
    'flow-save',
    after[0][2] === 200 && after[1][2] === before[1][2] && /width="200">.*right.png/.test(line),
    '独立调整左图宽度，两张图片写入同一行',
    { line, after },
  )
  await relaunch()
  await pictures().nth(1).waitFor()
  await pictures().evaluateAll((images) => Promise.all(images.map((image) => image.decode())))
  const reopened = await positions()
  await shot('flow-reopened')
  record(
    'flow-reopen',
    reopened[0][1] === reopened[1][1] && reopened[0][2] === 200 && reopened[1][2] === 280,
    '重启后保留并排及独立宽度',
    { reopened },
  )
  // Resize outside contenteditable so ProseMirror never interprets the test as a document edit.
  const pane = page.locator('.tiptap-editor:has(.tiptap[contenteditable=true])').first()
  await pane.evaluate((p) => {
    p.style.maxWidth = '340px'
  })
  const wrapped = await positions()
  await pane.evaluate((p) => {
    p.style.removeProperty('max-width')
  })
  const restored = await positions()
  record(
    'flow-wrap',
    wrapped.length === 2 &&
      restored.length === 2 &&
      wrapped[0][1] < wrapped[1][1] &&
      restored[0][1] === restored[1][1] &&
      (await disk()) === saved &&
      (await page.locator('.tab.active .tab-dirty-dot').count()) === 0,
    '窄栏折行，放宽恢复，不改文档',
    { wrapped, restored },
  )
  await pictures().last().click()
  await page.keyboard.press('Enter')
  await paste(['below.png'])
  await pictures().nth(2).waitFor()
  const split = await save()
  await relaunch()
  await editor().locator('figure img[alt="below.png"]').waitFor()
  record(
    'flow-split',
    split.includes(line + '\n\n![below.png]') &&
      (await pictures().count()) === 2 &&
      pageErrors.length === 0,
    'Enter 后粘贴另起一行，重启仍为上二下一',
    { pageErrors },
  )

  // A user can extend an old, independently sized figure after reopening the file.
  const original = editor().locator('figure img[alt="参考图"]')
  await original.click()
  await paste(['new.png'])
  const row = () => editor().locator('p:has(img[alt="参考图"]) .markdown-image-node.inline img')
  await row().nth(1).waitFor()
  const extended = await save()
  await relaunch()
  await row().nth(1).waitFor()
  await row().evaluateAll((images) => Promise.all(images.map((image) => image.decode())))
  const pair = await row().evaluateAll((images) =>
    images.map((img) => {
      const { x, y, width } = img.getBoundingClientRect()
      return { alt: img.alt, x, y, width }
    }),
  )
  record(
    'flow-extend',
    pair.length === 2 &&
      pair[0].width === 128 &&
      pair[0].y === pair[1].y &&
      pair[0].x < pair[1].x &&
      pair[1].alt === 'new.png' &&
      extended.includes('alt="参考图" width="128">![new.png]') &&
      pageErrors.length === 0,
    '点击已保存的单图后粘贴，重启后旧图保留宽度，新图位于右侧',
    { pair },
  )
  await shot('flow-extended')
}

async function checkImages() {
  const tableImage = page.locator('td .markdown-image-node').first()
  const tableImg = tableImage.locator('img')
  const before = await tableImg.boundingBox()

  // 1) Click selects and shows the handle; drag shrinks; save writes the strict tag.
  await tableImg.click()
  const handle = tableImage.locator('.markdown-image-resize-handle')
  await handle.waitFor()
  const h = await handle.boundingBox()
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
  await page.mouse.down()
  await page.mouse.move(h.x - 60, h.y + h.height / 2, { steps: 6 })
  const badge = await tableImage
    .locator('.markdown-image-width-badge')
    .innerText()
    .catch(() => '')
  await shot('1-dragging')
  await page.mouse.move(h.x - 120, h.y + h.height / 2, { steps: 6 })
  await page.mouse.up()
  await sleep(300)
  const after = await tableImg.boundingBox()
  await page.keyboard.press('Meta+s')
  await sleep(1200)
  const saved = await disk()
  const tag = /<img src="doc\.assets\/a\.png" alt="喇叭A" width="(\d+)">/.exec(saved)
  record(
    'size-save',
    Boolean(tag) && after.width < before.width - 80,
    '单击后拖手柄缩小，保存为 <img … width>',
    {
      widthBefore: Math.round(before.width),
      widthAfter: Math.round(after.width),
      badgeWhileDragging: badge,
      savedRow: saved.split('\n').find((line) => line.includes('喇叭 A')),
    },
  )

  // 2) Reopen: width persists, document still editable (not out-of-scope).
  await relaunch()
  const reopened = await page.locator('td .markdown-image-node img').first().boundingBox()
  const blocked = await page
    .locator('.markdown-parse-blocked')
    .isVisible()
    .catch(() => false)
  record(
    'size-reopen',
    Math.abs(reopened.width - after.width) <= 2 && !blocked,
    '重开后宽度不变，文档仍可所见即所得编辑',
    {
      widthAfterReopen: Math.round(reopened.width),
      parseBlocked: blocked,
    },
  )

  // 3) Double-click opens the original; Esc closes; nothing changes.
  await page.locator('td .markdown-image-node img').first().dblclick()
  const viewer = page.getByRole('dialog', { name: '查看原图' })
  await viewer.waitFor()
  await page.waitForFunction(() =>
    /\d+×\d+/.test(document.querySelector('.markdown-image-viewer-meta')?.textContent ?? ''),
  )
  const meta = await viewer.locator('.markdown-image-viewer-meta').innerText()
  await shot('3-viewer')
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  const dirtyAfterView = await page.locator('.tab.active .tab-dirty-dot').count()
  record(
    'viewer',
    meta.includes('600×400') && dirtyAfterView === 0,
    '双击弹出原图并显示原始尺寸，Esc 关闭且无改动',
    { meta, dirtyAfterView },
  )

  // 3b) Click an image and press ⌘C: the system clipboard holds the picture, not empty text.
  const readClipboardImage = () =>
    app.evaluate(({ clipboard }) => {
      const image = clipboard.readImage()
      return { size: image.getSize(), formats: clipboard.availableFormats() }
    })
  const waitForClipboardImage = async (expected) => {
    let copied = await readClipboardImage()
    for (let i = 0; i < 20 && copied.size.width !== expected.width; i++) {
      await sleep(150)
      copied = await readClipboardImage()
    }
    return copied
  }
  const copyImageBy = async (selector, expected) => {
    await app.evaluate(({ clipboard }) => clipboard.writeText('before-copy'))
    // Images load only near the viewport: bring the node in first, then click the picture.
    const node = page.locator(selector).first()
    await node.scrollIntoViewIfNeeded()
    await node.locator('img').click()
    await page.keyboard.press('Meta+c')
    return waitForClipboardImage(expected)
  }
  const blockCopy = await copyImageBy(
    'figure.markdown-image-node:has(img[alt="喇叭B"]), figure.markdown-image-node:has(figcaption:text-is("喇叭B"))',
    {
      width: 500,
      height: 300,
    },
  )
  const inlineCopy = await copyImageBy('p .markdown-image-node.inline', {
    width: 600,
    height: 400,
  })
  const dirtyAfterCopy = await page.locator('.tab.active .tab-dirty-dot').count()
  record(
    'copy-image',
    blockCopy.size.width === 500 &&
      blockCopy.size.height === 300 &&
      inlineCopy.size.width === 600 &&
      inlineCopy.size.height === 400 &&
      dirtyAfterCopy === 0,
    '单击图片后 ⌘C，系统剪贴板得到原图（块级与行内），文档无改动',
    { blockCopy, inlineCopy, dirtyAfterCopy },
  )

  // Right-click a different picture from the one selected. The viewer shows a resized table image.
  const copyFromMenu = async (image, width) => {
    await app.evaluate(({ clipboard }) => clipboard.writeText('before-copy'))
    await image.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '复制图片', exact: true }).click()
    return waitForClipboardImage({ width })
  }
  const bodyCopy = await copyFromMenu(page.locator('figure img[alt="喇叭B"]'), 500)
  await page.locator('td .markdown-image-node img').first().dblclick()
  const original = viewer.locator('img')
  await original.click({ button: 'right' })
  const menu = page.getByRole('menu', { name: '上下文菜单' })
  await menu.waitFor()
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  const viewerCopy = await copyFromMenu(original, 600)
  const viewerStillOpen = await viewer.isVisible()
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  const dirtyAfterMenu = await page.locator('.tab.active .tab-dirty-dot').count()
  record(
    'copy-image-menu',
    bodyCopy.size.width === 500 &&
      bodyCopy.size.height === 300 &&
      viewerCopy.size.width === 600 &&
      viewerCopy.size.height === 400 &&
      viewerStillOpen &&
      dirtyAfterMenu === 0,
    '正文和查看原图右键复制图片，剪贴板尺寸与原图一致，Esc 先关菜单，文档无改动',
    { bodyCopy, viewerCopy, viewerStillOpen, dirtyAfterMenu },
  )

  const network = page.locator('img[alt="网络配图"]')
  await network.scrollIntoViewIfNeeded()
  await network.evaluate((image) => image.decode())
  const onlineBody = await copyFromMenu(network, 373)
  await network.dblclick()
  await original.evaluate((image) => image.decode())
  server.close()
  const onlineViewer = await copyFromMenu(original, 373)
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  record(
    'copy-network-image',
    [onlineBody, onlineViewer].every(
      (image) =>
        image.size.width === 373 &&
        image.size.height === 233 &&
        image.formats.includes('image/png'),
    ),
    '跨域图片正文与原图均可复制，原图复制时图片服务器已关闭',
    { onlineBody, onlineViewer },
  )
  const input = page.locator('.agent-input:visible, textarea.agent-start-input:visible').first()
  await input.press('Meta+v')
  const attachment = page.locator('.agent-image-attachment')
  const thumbnail = attachment.locator('img')
  await thumbnail.waitFor()
  const pastedWidth = await thumbnail.evaluate(async (image) => {
    await image.decode()
    return image.naturalWidth
  })
  const thumbCopy = await copyFromMenu(thumbnail, 373)
  await thumbnail.click()
  const expanded = page.locator('.agent-image-preview-scroll img')
  const expandedCopy = await copyFromMenu(expanded, 373)
  if (await expanded.isVisible()) await page.keyboard.press('Escape')
  record(
    'paste-network-image',
    pastedWidth === 373 && thumbCopy.size.width === 373 && expandedCopy.size.width === 373,
    '网络图粘贴为待发送图片，缩略图和预览均可再次复制',
    { pastedWidth, thumbCopy, expandedCopy },
  )
  await attachment.locator('.agent-image-remove').click()
  await attachment.waitFor({ state: 'detached' })

  // 4) Drag back to full width writes plain Markdown again; ⌘Z restores the width.
  const img2 = page.locator('td .markdown-image-node').first()
  await img2.locator('img').click()
  const h2 = await img2.locator('.markdown-image-resize-handle').boundingBox()
  await page.mouse.move(h2.x + h2.width / 2, h2.y + h2.height / 2)
  await page.mouse.down()
  await page.mouse.move(h2.x + 900, h2.y + h2.height / 2, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Meta+s')
  await sleep(1200)
  const reset = await disk()
  const resetOk = reset.includes('| 喇叭 A | ![喇叭A](doc.assets/a.png) |')
  await editor().press('Meta+z')
  await page.keyboard.press('Meta+s')
  await sleep(1200)
  const undone = await disk()
  record(
    'size-reset-undo',
    resetOk && /width="\d+"/.test(undone),
    '拖回铺满写回 ![]()，⌘Z 恢复宽度',
    {
      resetRow: reset.split('\n').find((line) => line.includes('喇叭 A')),
      afterUndoRow: undone.split('\n').find((line) => line.includes('喇叭 A')),
    },
  )

  // 5) Select the paragraph with the second image and send it: the image goes along.
  const para = editor().locator('p', { hasText: '上午测了' })
  const conclusion = editor().locator('p', { hasText: '结论待定' })
  const a = await para.boundingBox()
  const b = await conclusion.boundingBox()
  await page.mouse.move(a.x + 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 10 })
  await page.mouse.up()
  await page
    .locator('.markdown-selection-toolbar')
    .getByRole('button', { name: /发送到会话|发给会话/ })
    .click()
  const strip = page.getByLabel('本条消息的待发送附件')
  await strip.waitFor({ timeout: 20_000 })
  await page.locator('.agent-input .reference-pill[data-kind="file-range"]').first().waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.agent-image-attachment').length > 0)
  const chips = await page.locator('.agent-image-attachment').count()
  const toast = await page
    .getByText(/附带 \d+ 张图片/)
    .first()
    .innerText()
    .catch(() => '')
  await shot('5-attached')
  record(
    'attach',
    chips === 1 && toast.includes('附带 1 张图片'),
    '选区含 1 张本地图，发给会话时自动附图',
    { chips, toast },
  )

  // 6) Delete an image that shares a table cell with text (it used to throw on every edit).
  const errorsBefore = pageErrors.length
  const cellImage = page.locator('td .markdown-image-node img').nth(1)
  await cellImage.scrollIntoViewIfNeeded()
  await cellImage.click()
  await page.keyboard.press('Backspace')
  await sleep(400)
  const goneInView = (await page.locator('td .markdown-image-node').count()) === 1
  await page.keyboard.press('Meta+s')
  await sleep(1200)
  const afterDelete = await disk()
  const row = afterDelete.split('\n').find((line) => line.includes('外壳')) ?? ''
  await shot('6-cell-image-deleted')
  record(
    'cell-delete',
    goneInView &&
      pageErrors.length === errorsBefore &&
      !row.includes('修角](') &&
      row.includes('喇叭集成') &&
      row.includes('光机外侧修角') &&
      !afterDelete.includes('\u001f'),
    '表格单元格中与文字同格的图片可删除，保存后不再写入 U+001F',
    { row, newPageErrors: pageErrors.slice(errorsBefore) },
  )

  // 7) An image on a line of text shows inline and can be deleted.
  const inlineErrors = pageErrors.length
  const inlineNode = page.locator('p .markdown-image-node.inline').first()
  await inlineNode.scrollIntoViewIfNeeded()
  const lineText = editor().locator('p', { hasText: '后面的说明文字' })
  const inlineShown =
    (await inlineNode.count()) === 1 &&
    (await lineText.locator('.markdown-image-node').count()) === 1
  await shot('7-inline-image')
  await inlineNode.locator('img').click()
  await page.keyboard.press('Backspace')
  await sleep(400)
  await page.keyboard.press('Meta+s')
  await sleep(1200)
  const afterInline = await disk()
  const line = afterInline.split('\n').find((text) => text.includes('后面的说明文字')) ?? ''
  record(
    'inline-delete',
    inlineShown &&
      pageErrors.length === inlineErrors &&
      !line.includes('![段内]') &&
      line.includes('段内配图') &&
      (await page.locator('p .markdown-image-node.inline').count()) === 0,
    '段落中与文字同行的图片按行内显示，可删除且文字保留',
    { line, newPageErrors: pageErrors.slice(inlineErrors) },
  )

  // 8) Originals untouched.
  const same =
    (await sha(join(workspace, 'doc.assets', 'a.png'))) === hashA &&
    (await sha(join(workspace, 'doc.assets', 'b.png'))) === hashB
  record('originals', same, '所有操作后原图文件哈希不变')
  const svg = page.locator('.file-tree-name').getByText('drawing.svg', { exact: true })
  const treeCopy = await copyFromMenu(svg, 213)
  await svg.click()
  const fileCopy = await copyFromMenu(page.locator('.file-preview-image-stage img'), 213)
  record(
    'copy-svg',
    [treeCopy, fileCopy].every((image) => image.size.width === 213 && image.size.height === 151),
    '直接从文件树和独立预览复制 SVG 为图片',
    { treeCopy, fileCopy },
  )
}

try {
  await launch()
  if (dragOnly) await checkImageDrag()
  else if (flowOnly) await checkImageFlow()
  else await checkImages()
} catch (error) {
  await shot('error')
  console.error('ERROR', error)
  results.push({ id: 'script', status: 'ERROR', error: String(error?.message ?? error) })
} finally {
  if (server.listening) server.close()
  await writeFile(
    join(evidence, 'results.json'),
    JSON.stringify({ results, at: new Date().toISOString() }, null, 2),
  )
  if (app) await app.close().catch(() => {})
  await rm(root, { recursive: true, force: true })
  console.log('Evidence:', evidence)
  if (results.some((item) => item.status !== 'PASS')) process.exitCode = 1
}
