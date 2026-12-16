#!/usr/bin/env node
// Markdown P0/P2 acceptance (docs/design/markdown-review-2026-12-08.md): real Electron, isolated profile.
// Real Electron, isolated home/profile/workspace, simulated documents; no model or account.
// Agent steps are driven at the boundary the Agent tools use: A4 writes the file on disk exactly
// as editor_write does (FileService.writeFile), A5 sends the same editor:saveRequest IPC that
// editor_save sends. Each item records PASS / FAIL / PARTIAL / NOT-COVERED with evidence instead
// of stopping at the first failure.
//
//   pnpm exec electron-vite build --outDir .cache/diary-build
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/markdown-p0-p2-acceptance.mjs [evidenceDir]
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const repository = resolve(import.meta.dirname, '..')
const build = resolve(repository, process.env.DIARY_BUILD ?? '.cache/diary-build')
const evidence = resolve(process.argv[2] ?? '/tmp/cclink-markdown-p0p2-evidence')
const root = await realpath(await mkdtemp(join(homedir(), '.cclink-markdown-p0p2-')))
const home = join(root, 'home')
const workspace = join(home, 'workspace')
const profile = join(root, 'profile')
await Promise.all([home, workspace, profile, evidence].map((p) => mkdir(p, { recursive: true })))

const results = []
function record(id, status, summary, details = {}) {
  results.push({ id, status, summary, ...details })
  console.log(`${status.padEnd(12)} ${id} ${summary}`)
  for (const [key, value] of Object.entries(details))
    console.log(`             ${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
}

// ---------- fixtures ----------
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


// ---------- fixtures ----------
await writeFile(join(workspace, 'a1.md'), '# 占位\n')
await writeFile(join(workspace, 's1.md'), '代码块：\n')
await writeFile(join(workspace, 's2.md'), '中文：\n')
await writeFile(join(workspace, 's3.md'), '粘贴：\n')
const S4_SOURCE = [
  '# 公式与图',
  '',
  '当 $0$、$2n$ 与 $E=mc^2$ 成立，价格$5和$10，区间 $5~$10，变量 $FOO、$BAR。',
  '',
  '$$',
  'a+b',
  '$$',
  '',
  '```mermaid',
  'graph TD',
  '  开始-->结束',
  '```',
  '',
  '要修改的段落：原文。',
  '',
].join('\n')
await writeFile(join(workspace, 's4.md'), S4_SOURCE)
const S5_SOURCE = [
  '# 第一章',
  ...Array.from({ length: 60 }, (_, i) => `第一章正文 ${i}。\n`),
  '## 第二节',
  ...Array.from({ length: 60 }, (_, i) => `第二节正文 ${i}。\n`),
  '# 第三章',
  ...Array.from({ length: 60 }, (_, i) => `第三章正文 ${i}。\n`),
].join('\n')
await writeFile(join(workspace, 's5.md'), S5_SOURCE)
await writeFile(join(workspace, 's6.ts'), 'export const a = 1\n')
await writeFile(join(workspace, 'f1.md'), '正文 $\\alpha$ 结尾\n')
await writeFile(join(workspace, 'f2.md'), '第一行\n')
await mkdir(join(workspace, 'assets'), { recursive: true })
await writeFile(join(workspace, 'assets', 'a.png'), png(40, 30, false))
await writeFile(join(workspace, 'f3.md'), '前文 ![示意图](assets/a.png) 后文\n')

await writeFile(
  join(profile, 'settings.json'),
  JSON.stringify({
    componentSetupPageSeenVersion: 2,
    startupWorkspaceTarget: 'resume',
    lastWorkspacePath: workspace,
    recentWorkspacePaths: [workspace],
    claudeRuntimeSource: 'system',
  }),
)
await writeFile(
  join(profile, 'workspace-state.json'),
  JSON.stringify({
    version: 2,
    workspaces: {},
    localWorkspaces: {
      [workspace]: {
        workspaceKey: workspace,
        workspacePath: workspace,
        ownerKey: null,
        updatedAt: Date.now(),
        storage: 'fallback',
        projectId: null,
      },
    },
  }),
)
const launcher = join(root, 'launch.cjs')
await writeFile(
  launcher,
  `const {app}=require('electron');app.setPath('home',${JSON.stringify(home)});app.setPath('documents',${JSON.stringify(home)});app.setAppPath(${JSON.stringify(repository)});require(${JSON.stringify(join(build, 'main/index.js'))});`,
)

// ---------- app helpers ----------
let app
let page
const disk = (name) => readFile(join(workspace, name), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(check, label, timeout = 10_000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await check().catch(() => false)) return true
    await sleep(100)
  }
  throw new Error(`Timed out: ${label}`)
}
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
  await page.waitForSelector('.main-window')
  await page.setViewportSize?.({ width: 1500, height: 950 })
  // A fresh profile opens the My Space first-use wizard; this run is about a plain project.
  const wizard = page.getByRole('dialog', { name: '设置我的空间' })
  if (await wizard.isVisible({ timeout: 3000 }).catch(() => false)) {
    await wizard.getByRole('button', { name: '关闭首次使用' }).click()
    await wizard.waitFor({ state: 'detached' }).catch(() => {})
  }
  if (
    !(await page
      .locator('.file-tree-name')
      .getByText('a1.md', { exact: true })
      .isVisible()
      .catch(() => false))
  ) {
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
}
async function shot(name) {
  await page.screenshot({ path: join(evidence, `${name}.png`) }).catch(() => {})
}
async function revealTree() {
  if (
    !(await page
      .locator('.file-tree-name')
      .first()
      .isVisible()
      .catch(() => false))
  )
    await page.getByRole('button', { name: '文件', exact: true }).first().click()
  await page.locator('.file-tree-name').first().waitFor()
}
async function openFile(name) {
  const tab = page.locator('.tab-title').getByText(name, { exact: true })
  if (await tab.count()) await tab.first().click()
  else {
    await revealTree()
    await page.locator('.file-tree-name').getByText(name, { exact: true }).click()
  }
  await sleep(600)
}
const editor = () => page.locator('.tiptap[contenteditable="true"]')
const tabFor = (name) =>
  page.locator('.tab').filter({ has: page.locator('.tab-title', { hasText: name }) })
async function closeTab(name) {
  await tabFor(name).first().hover()
  await tabFor(name).first().locator('.tab-close, [aria-label*="关闭"]').first().click()
}
async function stubMessageBox(response) {
  await app.evaluate(({ dialog }, value) => {
    globalThis.__prompts = []
    dialog.showMessageBox = async (...args) => {
      const options = args.length > 1 ? args[1] : args[0]
      globalThis.__prompts.push({ message: options.message, buttons: options.buttons })
      return { response: value, checkboxChecked: false }
    }
  }, response)
}
const prompts = () => app.evaluate(() => globalThis.__prompts ?? [])
async function typeAtEnd(text) {
  await editor().locator('p').last().click()
  await page.keyboard.press('End')
  await page.keyboard.type(text)
}
/** Changed lines as a unified diff body (- before / + after), via the system diff. */
async function lineDiff(before, after) {
  const a = join(root, 'diff-before')
  const b = join(root, 'diff-after')
  await writeFile(a, before)
  await writeFile(b, after)
  const out = spawnSync('diff', ['-U0', a, b], { encoding: 'utf8' }).stdout
  return out.split('\n').filter((line) => /^[-+](?![-+]{2} )/.test(line))
}

// ONLY=A4,A8 runs a subset while iterating on a fix.
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null
async function step(id, fn) {
  if (only && !only.has(id)) return
  try {
    await fn()
  } catch (error) {
    await shot(`${id}-error`)
    record(id, 'ERROR', '脚本步骤异常，结论未得出', { error: String(error?.message ?? error) })
  }
}

try {
  await launch()

  async function endOf(name) {
    await openFile(name)
    await editor().locator('p').last().click()
    await page.keyboard.press('End')
  }
  async function save() {
    await page.keyboard.press('Meta+s')
    await sleep(800)
  }


  await step('P0-1', async () => {
    await endOf('s1.md')
    await page.keyboard.press('Enter')
    await page.keyboard.type('···')
    await page.keyboard.press('Enter')
    const enterBlock = await editor().locator('pre').count()
    await page.keyboard.type('x = 1')
    await page.keyboard.press('ArrowDown')
    await editor().locator('p').last().click().catch(() => {})
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('｀｀｀C#')
    await page.keyboard.type(' ')
    const spaceBlocks = await editor().locator('pre').count()
    await page.keyboard.type('var y = 2;')
    await editor().locator('pre').last().press('Meta+ArrowDown').catch(() => {})
    await editor().click({ position: { x: 5, y: 5 } }).catch(() => {})
    await editor().locator('p').first().click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('……')
    await page.keyboard.press('Enter')
    const afterEllipsis = await editor().locator('pre').count()
    await save()
    const text = await disk('s1.md')
    await shot('P0-1')
    const ok =
      enterBlock === 1 &&
      spaceBlocks === 2 &&
      afterEllipsis === 2 &&
      text.includes('```\nx = 1\n```') &&
      /```c#\nvar y = 2;\n```/i.test(text) &&
      text.includes('……')
    record('P0-1', ok ? 'PASS' : 'FAIL', '··· 回车、｀｀｀C# 空格变代码块；…… 回车不变；无语言落盘为 ```', {
      enterBlock,
      spaceBlocks,
      afterEllipsis,
      disk: text,
    })
  })

  await step('P0-2', async () => {
    await endOf('s2.md')
    await page.keyboard.press('Enter')
    await page.keyboard.type('这是**重点**和user_id_list', { delay: 40 })
    const strong = await editor().locator('strong').count()
    await page.keyboard.press('Enter')
    await page.keyboard.type('1。 第一项', { delay: 40 })
    const ol = await editor().locator('ol').count()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('》 引用内容', { delay: 40 })
    const quote = await editor().locator('blockquote').count()
    // Opened after another tab's editor unmounted; must keep the ProseMirror base style.
    const whiteSpace = await editor().evaluate((el) => getComputedStyle(el).whiteSpace)
    await save()
    const text = await disk('s2.md')
    await shot('P0-2')
    const ok =
      strong === 1 &&
      ol === 1 &&
      quote === 1 &&
      whiteSpace === 'break-spaces' &&
      !text.includes('\u00a0') &&
      /这是\*\*重点\*\*和user\\?_id\\?_list/.test(text) &&
      text.includes('1. 第一项') &&
      text.includes('> 引用内容')
    record('P0-2', ok ? 'PASS' : 'FAIL', '中文紧邻 ** 加粗、1。 有序、》 引用（新输入的 _ 被 Tiptap 写成 \\_ 属既有行为，单独记录）', {
      strong,
      ol,
      quote,
      whiteSpace,
      underscoreEscaped: text.includes('user\\_id'),
      disk: text,
    })
  })

  await step('P0-3', async () => {
    const md = '# 粘贴标题\n\n- [ ] 待办\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n'
    await endOf('s3.md')
    await page.keyboard.press('Enter')
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), md)
    await page.keyboard.press('Meta+v')
    await sleep(500)
    const h1 = await editor().locator('h1').count()
    const table = await editor().locator('table').count()
    const task = await editor().locator('ul[data-type="taskList"], li[data-type="taskItem"]').count()
    await page.keyboard.press('Meta+z')
    await sleep(300)
    const h1AfterUndo = await editor().locator('h1').count()
    await app.evaluate(({ clipboard }) => clipboard.writeText('# 字面标题'))
    await page.keyboard.press('Meta+Shift+v')
    await sleep(500)
    const literal = await editor().innerText()
    const h1Plain = await editor().locator('h1').count()
    await save()
    const text = await disk('s3.md')
    await shot('P0-3')
    const ok = h1 === 1 && table === 1 && task > 0 && h1AfterUndo === 0 && h1Plain === 0 && literal.includes('# 字面标题')
    record('P0-3', ok ? 'PASS' : 'FAIL', '⌘V 纯文本 Markdown 渲染、⌘Z 一步撤销、⇧⌘V 保留字面', {
      h1,
      table,
      task,
      h1AfterUndo,
      h1Plain,
      disk: text,
    })
  })

  await step('P2-2', async () => {
    await openFile('s4.md')
    await waitFor(async () => (await page.locator('.katex').count()) >= 4, 'katex rendered', 15_000).catch(() => {})
    await waitFor(async () => (await page.locator('img[alt="Mermaid 图表"]').count()) === 1, 'mermaid rendered', 20_000).catch(() => {})
    const katex = await page.locator('.katex').count()
    const mermaid = await page.locator('img[alt="Mermaid 图表"]').count()
    const mermaidBox = await page.locator('img[alt="Mermaid 图表"]').first().boundingBox().catch(() => null)
    const mermaidWidth = mermaidBox ? Math.round(mermaidBox.width) : 0
    const mermaidHeight = mermaidBox ? Math.round(mermaidBox.height) : 0
    const hints = await page.getByText(/\d+ 项提示/).count()
    const prose = await editor().innerText()
    await shot('P2-2-render')
    await editor().locator('p').getByText('要修改的段落').click()
    await page.keyboard.press('End')
    await page.keyboard.type('已改。')
    await save()
    const after = await disk('s4.md')
    const diff = await lineDiff(S4_SOURCE, after)
    const ok =
      katex >= 4 &&
      mermaid === 1 &&
      mermaidWidth >= 60 &&
      mermaidHeight >= 60 &&
      hints === 0 &&
      prose.includes('价格$5和$10') &&
      prose.includes('$FOO、$BAR') &&
      diff.length === 2 &&
      diff[1] === '+要修改的段落：原文。已改。'
    record('P2-2', ok ? 'PASS' : 'FAIL', '$0$/$2n$/$E=mc^2$/$$ 渲染、Mermaid 渲染、金额与变量保持字面、同文其他段编辑仅一行 diff', {
      katex,
      mermaid,
      mermaidWidth,
      mermaidHeight,
      hints,
      diff,
    })
  })

  await step('P2-1', async () => {
    await openFile('s5.md')
    const toggle = page.getByRole('button', { name: /大纲/ }).first()
    await toggle.click()
    await sleep(400)
    const items = page.locator('[class*="outline"] button, [class*="outline"] a, [role="navigation"] button')
    const count = await items.count()
    const target = page.locator('[class*="outline"]').getByText('第三章', { exact: true }).first()
    await target.click()
    await sleep(600)
    const visible = await editor().locator('h1').getByText('第三章').isVisible()
    const inView = await editor()
      .locator('h1')
      .getByText('第三章')
      .evaluate((el) => {
        const r = el.getBoundingClientRect()
        return r.top >= 0 && r.top < window.innerHeight
      })
    await shot('P2-1')
    record('P2-1', count >= 3 && visible && inView ? 'PASS' : 'FAIL', '大纲列出标题，点击“第三章”跳转到视口内', { count, visible, inView })
  })

  await step('P2-3', async () => {
    await openFile('s5.md')
    await page.getByRole('button', { name: /切到源码/ }).first().click()
    await sleep(1500)
    const cm = await page.locator('.cm-editor').count()
    const gutters = await page.locator('.cm-lineNumbers').count()
    const firstLine = await page.locator('.cm-content .cm-line').first().innerText().catch(() => '')
    await shot('P2-3-source')
    await page.getByRole('button', { name: /切到正文/ }).first().click().catch(() => {})
    await sleep(800)
    await openFile('s6.ts')
    await sleep(800)
    const tsTextarea = await page.locator('textarea').count()
    const tsCm = await page.locator('.cm-editor:visible').count()
    await shot('P2-3-ts')
    const ok = cm >= 1 && gutters >= 1 && tsTextarea >= 1 && tsCm === 0
    record('P2-3', ok ? 'PASS' : 'FAIL', '.md 源码为 CodeMirror（带行号）；.ts 仍为 textarea', { cm, gutters, firstLine, tsTextarea, tsCm })
  })
  await step('F1', async () => {
    await openFile('f1.md')
    await waitFor(async () => (await page.locator('.katex').count()) >= 1, 'katex', 15_000)
    await page.locator('.markdown-preview-node button[title="编辑源码"]').first().click()
    const field = page.getByLabel('公式源码').first()
    await field.waitFor({ state: 'visible' })
    await page.keyboard.press('End')
    for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace', { delay: 40 })
    const fieldVisible = await field.isVisible().catch(() => false)
    await page.keyboard.press('Meta+s')
    await sleep(900)
    const savedEmpty = await disk('f1.md')
    await editor().locator('p').first().click().catch(() => {})
    await page.keyboard.press('Meta+z')
    await sleep(400)
    const katexAfterUndo = await page.locator('.katex').count()
    await save()
    const savedUndo = await disk('f1.md')
    await shot('F1')
    const ok =
      !savedEmpty.includes('$') && savedEmpty.includes('正文') && savedEmpty.includes('结尾') &&
      katexAfterUndo === 1 && savedUndo.includes('$\\alpha$')
    record('F1', ok ? 'PASS' : 'FAIL', '公式框逐字删空不失焦 ⌘S → 磁盘删除公式；一次 ⌘Z 恢复完整 $\\alpha$', {
      fieldVisible, savedEmpty, katexAfterUndo, savedUndo,
    })
  })

  await step('F2', async () => {
    await endOf('f2.md')
    await page.keyboard.type('AAA')
    await save()
    await writeFile(join(workspace, 'f2.md'), '外部新内容\n')
    await waitFor(async () => (await editor().innerText()).includes('外部新内容'), 'auto reload', 15_000)
    await editor().locator('p').first().click()
    await page.keyboard.press('Meta+z')
    await page.keyboard.press('Meta+z')
    await sleep(400)
    const afterAuto = (await editor().innerText()).trim()
    await page.keyboard.press('End')
    await page.keyboard.type('BBB')
    await sleep(300)
    await writeFile(join(workspace, 'f2.md'), '第二次外部\n')
    const reload = page.getByRole('button', { name: /^重新载入/ }).first()
    await reload.waitFor({ state: 'visible', timeout: 15_000 })
    await shot('F2-banner')
    await reload.click()
    await waitFor(async () => (await editor().innerText()).includes('第二次外部'), 'manual reload', 10_000)
    await editor().locator('p').first().click()
    await page.keyboard.press('Meta+z')
    await page.keyboard.press('Meta+z')
    await sleep(400)
    const afterManual = (await editor().innerText()).trim()
    await shot('F2')
    const ok = afterAuto === '外部新内容' && afterManual === '第二次外部'
    record('F2', ok ? 'PASS' : 'FAIL', '无脏自动重载 / 横幅重新载入后 ⌘Z 不回退旧编辑', { afterAuto, afterManual })
  })

  await step('F3', async () => {
    await openFile('f3.md')
    await waitFor(async () => (await editor().locator('img').count()) >= 1, 'image', 10_000)
    const para = editor().locator('p').first()
    await para.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+End')
    const menuItem = (name) => page.getByRole('menuitem', { name, exact: true }).first()
    await para.getByText('后文').click({ button: 'right' }).catch(() => para.click({ button: 'right' }))
    await menuItem('复制').click()
    await sleep(300)
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText())
    await para.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+End')
    await para.click({ button: 'right', position: { x: 4, y: 6 } })
    await menuItem('剪切').click()
    await sleep(400)
    const imgAfterCut = await editor().locator('img').count()
    const cutText = await app.evaluate(({ clipboard }) => clipboard.readText())
    await editor().locator('p').first().click()
    await page.keyboard.press('Meta+v')
    await sleep(800)
    const imgAfterPaste = await editor().locator('img').count()
    await save()
    const text = await disk('f3.md')
    await shot('F3')
    const ok =
      copied.includes('![示意图](assets/a.png)') && cutText.includes('![示意图](assets/a.png)') &&
      imgAfterCut === 0 && imgAfterPaste === 1 && /前文 ?!\[示意图\]\(assets\/a\.png\) ?后文/.test(text)
    record('F3', ok ? 'PASS' : 'FAIL', '图文混选右键复制/剪切带 ![alt](src)，粘回恢复图片并保存', {
      copied, cutText, imgAfterCut, imgAfterPaste, disk: text,
    })
  })
} finally {
  await writeFile(
    join(evidence, 'results.json'),
    JSON.stringify({ results, verifiedAt: new Date().toISOString() }, null, 2),
  )
  if (app) await app.close().catch(() => {})
  if (existsSync(root)) await rm(root, { recursive: true, force: true })
  console.log('Evidence:', evidence)
}
