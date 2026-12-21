// Real Electron acceptance smoke: 「我的空间 · 主页」 (docs/features/personal-space-home-redesign.md §8)
// Uses isolated home/profile, isolated trash interception, real mouse drag selection, and fictional
// mockup data (docs/design/my-space-home-2026-12-13/mockup.html).
// Run:
//   pnpm exec electron-vite build --outDir .cache/diary-build && node scripts/diary-home-smoke.mjs
import { pinSidebarEntries } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { makeRoot, makeHome, writeDiary, firstUse, SPACE_DIARY } from './diary-acceptance-lib.mjs'

const shots = resolve(
  process.env.DIARY_HOME_SHOTS || 'docs/design/my-space-home-2026-12-13/acceptance',
)
await mkdir(shots, { recursive: true })

function shanghaiTodayParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const get = (key) => parts.find((p) => p.type === key).value
  const year = get('year')
  const month = get('month')
  const day = get('day')
  const weekday = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    weekday: 'short',
  }).format(now)
  return {
    year,
    month,
    day,
    weekday,
    iso: `${year}-${month}-${day}`,
    rel: `${year}/${month}/${month}${day}_${weekday}.md`,
  }
}

const today = shanghaiTodayParts()

const TODAY_DECISION =
  '正式版定在年付 98 元、取消月付档，给首批内测老用户留 68 元早鸟价，下周三发收款页。'

const TODAY_DIARY_MD = `# ${today.iso} ${today.weekday}

今日体重：67.8 kg
昨日睡眠：7.2 小时（00:10–07:25）
昨日花销：58 元（买菜与挂耳咖啡）

## 昨日总结

把 Windows 双屏 150% 缩放截图偏移的复现条件抓到了，打包发给群里三位双屏用户验证；睡前整理完 38 份内测回访问卷。

## 今日待做

- [x] 统计首批 38 位内测用户的两周留存率与付费意愿分布
- [x] 敲定「拾图」正式版定价与内测老用户早鸟价
- [ ] 写好收款页常见问答与激活码发信模板

## 强调事项

下周三发收款页前不再塞任何新功能，只修影响激活与截图落盘的阻塞问题。

## 今日打卡

【10:15】跑完留存统计：38 位内测用户里有 24 人每周打开 5 天以上，重度用户每天检索十几次；但问卷里 17 人明确提到对小工具“按月自动扣费”有抵触，更接受按年付一次买个省心。

【16:30】重新核了一遍成本：OCR 全部走系统原生接口后服务端几乎零算力成本，全年域名加证书不到 260 元，年付定在百元内毛利依然很稳，不用靠高单价筛掉早期种子用户。

【22:40】晚饭后把定价彻底拍板了：${TODAY_DECISION}
`

const SEP16_DECISION = '四季度不再接新外包，全力做桌面截图整理工具。'

const SEP16_DIARY_MD = `# 2026-09-16 周三

今日体重：68.4 kg
昨日睡眠：6.5 小时（23:50–06:20）
昨日花销：46 元（午饭 22，地铁与美式 24）

## 昨日总结

下午又被上个定制项目的甲方拉进群临时改报表导出格式，来回核对字段折腾四个半小时，自己想做的桌面截图工具一行代码没写。

## 今日待做

- [x] 拉出前八个月两单外包的实际工时与净到手收入，算清真实时薪
- [x] 给城南教培刘总回电话，明确婉拒二期题库定制单
- [x] 初始化桌面截图工具本地仓库，跑通全局快捷键截屏落盘

## 强调事项

不要因为眼前四五万的确定进账，再把今年最后三个月的整块研发时间卖碎了。

## 今日打卡

【11:20】上午把账彻底算透了：前两单定制外包看着进账 7.2 万，但前后拉扯 14 周、开会和需求返工占掉近四成时间，折算真实时薪不到 130 元，写完代码全归甲方、一点复利都没有。按现在每月 6800 元生活开销算，手头存款还能踏实撑 11 个月，再不切出来永远起不了头。

【15:10】给刘总打完电话说明情况，把需求文档礼貌退回了。推掉城南教培机构的 4.5 万定制外包单；${SEP16_DECISION}

【21:45】晚上一口气把 macOS 截图目录监听和 SQLite 全文索引跑通了，好久没有这种整晚不被消息打断的推进感。
`

const WORK_PLAN_MD = `# 工作计划

## 计划

- 负责音频网关固件与低延迟传输链路，年底前把端到端延迟压进 18ms
- 每周三下午固定留半天做代码审阅与新人带教，排期不塞满到 100%

## 正在做的事

- [ ] 完成双麦降噪版板级功耗复测并冻结 v2.4 发布分支
- [ ] 整理四季度三次线上音频断流故障的根因复盘清单

## 记录

- 2026-11-26 和硬件组定死协议变更先跑回放测试，不再口头改寄存器定义。
- 2026-12-11 双麦固件连续压测 48 小时零死机，下周二交付产线试产。
`

// Includes legacy trailing `*起草来源：手写*` to verify old long-term files are compatible and do not show footer as prose.
const HEALTH_FAMILY_MD = `# 健康与家庭


*起草来源：手写*
`

const LIFE_PLAN_MD = `# 人生计划

家庭现金储备始终维持在 18 个月日常开销以上，不加杠杆买期房

每年五月带父母做一次全面体检，国庆留出五天整块时间陪家人短途出游

工作日 23:45 前熄灯，每周三次 5 公里慢跑，把体脂率稳在 18% 左右

买超过两千块的大件前先搁置两周，确认每周至少用三次再下单
`

const BUSINESS_INITIAL_RECORDS = [
  ['2026-09-06', '盘点上半年账目，存款够撑 11 个月日常开销，决定留出整块时间试一次自有产品。'],
  [
    '2026-09-16',
    '推掉城南教培机构的 4.5 万定制外包单；四季度不再接新外包，全力做桌面截图整理工具。',
  ],
  ['2026-09-27', '老客户维护合同改成每季度半天巡检，每月保底进账 2500 元且不再占工作日整块精力。'],
  ['2026-10-08', '工具定名「拾图」并注册域名，服务器与证书全年固定成本压在 260 元以内。'],
  ['2026-10-12', '第一版原型自己连续用满一周，找旧报错截图从翻五分钟降到按关键词两秒出结果。'],
  ['2026-10-19', '明确只做本地截图归档与文字检索，不碰团队云空间与多人批注，守住单人维护边界。'],
  [
    '2026-10-28',
    'OCR 识别改调 macOS Vision 与 Windows 原生接口，安装包缩到 14MB 且服务端零算力成本。',
  ],
  ['2026-11-05', '发出首篇演示帖两天收到 26 份内测申请，优先挑每天高频截屏的研发和产品经理入群。'],
  ['2026-11-14', '砍掉跨设备云同步，改用导出加密备份包方案，避开早期对象存储账单与隐私合规风险。'],
  ['2026-11-21', '收款选个体户直连微信与支付宝，暂不上海外渠道，省掉初期合规开销。'],
  ['2026-12-03', '内测满 38 人后关闭公开报名，先把高分屏截图模糊修完再放量。'],
]

const BUSINESS_PLAN_MD = `# 商业计划

## 计划

- 聚焦单人可维护的桌面截图归档工具「拾图」，首年目标 600 位年付用户（约 5.5 万元）。
- 四季度起停接定制外包，只留老客户每季度半天巡检，每周保住 25 小时整块研发时间。
- 坚持本地存储加系统原生 OCR 架构，每月服务器、域名与证书固定开销压在 300 元以内。

## 正在做的事

- [ ] 下周三上线微信与支付宝收款页，向 38 位内测老用户开放 68 元早鸟通道
- [ ] 修完 Windows 双屏 150% 缩放截图偏移问题，发 v0.9.4 候选包
- [x] 完成首批 38 位内测用户两周留存统计与定价问卷回访

## 记录

${BUSINESS_INITIAL_RECORDS.map(([d, t]) => `- ${d} ${t}`).join('\n')}
`

const CAREER_PLAN_MD = `# 职业计划

## 计划

- 三年内深耕端侧音视频系统工程，保持一线动手写核心模块的能力
- 每年对外沉淀两篇完整的性能调优长文，不追短期热点框架

## 正在做的事

- [ ] 补齐 Rust 跨平台音频采集层环形缓冲实现与基准测试
- [x] 完成三季度音频抖动缓冲区压测报告

## 记录

- 2026-10-19 退掉三个低质技术群，业余学习精力只留给音频信号处理一门课。
- 2026-12-06 婉拒纯协调岗猎头邀约，现阶段脱离代码管十个人只会把技术底子耗空。
`

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const LONG_30_PLAN_NAME = '端侧低延迟音频网关与跨平台桌面截图归档工具长期商业化路线规划'
assert.equal(Array.from(LONG_30_PLAN_NAME).length, 30)

async function resizeWindow(session, width = 1440, height = 900) {
  await session.app.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win) win.setSize(size.width, size.height)
    },
    { width, height },
  )
  await session.page.waitForFunction(
    (targetWidth) => Math.abs(window.innerWidth - targetWidth) <= 2,
    width,
  )
  await session.page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  )
}

/**
 * Redirects `electron.shell.trashItem` inside the isolated Electron instance to `trashDir` so
 * smoke tests never touch the user's real macOS Trash and can directly inspect trashed file bytes.
 */
async function installIsolatedTrash(session, trashDir) {
  await mkdir(trashDir, { recursive: true })
  await session.app.evaluate(({ shell }, targetTrashDir) => {
    const fs = process.getBuiltinModule('node:fs/promises')
    const path = process.getBuiltinModule('node:path')
    shell.trashItem = async (itemPath) => {
      await fs.mkdir(targetTrashDir, { recursive: true })
      await fs.rename(itemPath, path.join(targetTrashDir, path.basename(itemPath)))
    }
  }, trashDir)
}

/**
 * Performs a real mouse drag selection across `targetSubstring` inside the visible diary
 * `.tiptap[contenteditable="true"]` editor (never calling `getSelection().addRange`), asserts the
 * resulting browser selection equals `targetSubstring`, waits for `.markdown-selection-toolbar`,
 * and returns viewport coordinates inside the selected text for a real right-click.
 */
async function dragSelectEditorSubstring(page, targetSubstring) {
  const coords = await page.evaluate(async (needle) => {
    const editable = document.querySelector('.diary-today-editor .tiptap[contenteditable="true"]')
    if (!(editable instanceof HTMLElement)) {
      throw new Error('未找到可编辑的日记正文 .tiptap')
    }
    const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT)
    let matchedNode = null
    let startOffset = -1
    while (walker.nextNode()) {
      const value = walker.currentNode.nodeValue ?? ''
      const idx = value.indexOf(needle)
      if (idx !== -1) {
        matchedNode = walker.currentNode
        startOffset = idx
        break
      }
    }
    if (!matchedNode || startOffset < 0) {
      throw new Error(`未在编辑器中找到目标文本：${needle}`)
    }
    matchedNode.parentElement?.scrollIntoView({ block: 'center' })
    // Side panels may still be sliding: measure only once the text has stopped moving.
    let previous = ''
    for (let stable = 0, tries = 0; stable < 5 && tries < 100; tries += 1) {
      await new Promise((r) => setTimeout(r, 50))
      const box = matchedNode.parentElement?.getBoundingClientRect()
      const current = box ? [box.x, box.y, box.width, box.height].join() : ''
      stable = current === previous ? stable + 1 : 0
      previous = current
    }

    const endOffset = startOffset + needle.length
    const firstCharRange = document.createRange()
    firstCharRange.setStart(matchedNode, startOffset)
    firstCharRange.setEnd(matchedNode, startOffset + 1)
    const firstRect = firstCharRange.getClientRects()[0] ?? firstCharRange.getBoundingClientRect()

    const lastCharRange = document.createRange()
    lastCharRange.setStart(matchedNode, endOffset - 1)
    lastCharRange.setEnd(matchedNode, endOffset)
    const lastRects = lastCharRange.getClientRects()
    const lastRect =
      lastRects.length > 0 ? lastRects[lastRects.length - 1] : lastCharRange.getBoundingClientRect()

    return {
      startX: firstRect.left + 1,
      startY: firstRect.top + firstRect.height / 2,
      endX: lastRect.right - 1,
      endY: lastRect.top + lastRect.height / 2,
      rightClickX: Math.round(firstRect.left + Math.min(24, Math.max(4, firstRect.width * 0.6))),
      rightClickY: Math.round(firstRect.top + firstRect.height / 2),
    }
  }, targetSubstring)

  await page.mouse.move(coords.startX, coords.startY)
  await page.mouse.down()
  await page.mouse.move(coords.endX, coords.endY, { steps: 14 })
  await page.mouse.up()

  await page.locator('.markdown-selection-toolbar').waitFor({ state: 'visible' })
  const selectedText = await page.evaluate(() => (window.getSelection()?.toString() ?? '').trim())
  assert.equal(selectedText, targetSubstring)

  return { x: coords.rightClickX, y: coords.rightClickY }
}

/**
 * Performs a real mouse drag selection across a paragraph spanning inline links and inline images
 * (multiple DOM nodes) from the start of `startToken` to the end of `endToken`.
 */
async function dragSelectAcrossParagraph(page, startToken, endToken) {
  const coords = await page.evaluate(
    async ({ startNeedle, endNeedle }) => {
      const editable = document.querySelector('.diary-today-editor .tiptap[contenteditable="true"]')
      if (!(editable instanceof HTMLElement)) {
        throw new Error('未找到可编辑的日记正文 .tiptap')
      }
      const paragraphs = Array.from(editable.querySelectorAll('p'))
      const paragraph = paragraphs.find((p) => {
        const text = p.textContent ?? ''
        return text.includes(startNeedle) && text.includes(endNeedle)
      })
      if (!paragraph) {
        throw new Error(`未找到同时包含 "${startNeedle}" 与 "${endNeedle}" 的段落`)
      }
      paragraph.scrollIntoView({ block: 'center' })
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
      let startNode = null
      let startOffset = -1
      let endNode = null
      let endOffset = -1
      while (walker.nextNode()) {
        const value = walker.currentNode.nodeValue ?? ''
        if (!startNode) {
          const idx = value.indexOf(startNeedle)
          if (idx !== -1) {
            startNode = walker.currentNode
            startOffset = idx
          }
        }
        const endIdx = value.lastIndexOf(endNeedle)
        if (endIdx !== -1) {
          endNode = walker.currentNode
          endOffset = endIdx + endNeedle.length
        }
      }
      if (!startNode || !endNode) {
        throw new Error('未能在段落内定位起止文本节点')
      }

      const firstCharRange = document.createRange()
      firstCharRange.setStart(startNode, startOffset)
      firstCharRange.setEnd(startNode, startOffset + 1)
      const firstRect = firstCharRange.getClientRects()[0] ?? firstCharRange.getBoundingClientRect()

      const lastCharRange = document.createRange()
      lastCharRange.setStart(endNode, endOffset - 1)
      lastCharRange.setEnd(endNode, endOffset)
      const lastRects = lastCharRange.getClientRects()
      const lastRect =
        lastRects.length > 0
          ? lastRects[lastRects.length - 1]
          : lastCharRange.getBoundingClientRect()

      return {
        startX: firstRect.left + 1,
        startY: firstRect.top + firstRect.height / 2,
        endX: lastRect.right - 1,
        endY: lastRect.top + lastRect.height / 2,
        rightClickX: Math.round(firstRect.left + Math.min(20, Math.max(4, firstRect.width * 0.6))),
        rightClickY: Math.round(firstRect.top + firstRect.height / 2),
      }
    },
    { startNeedle: startToken, endNeedle: endToken },
  )

  await page.mouse.move(coords.startX, coords.startY)
  await page.mouse.down()
  await page.mouse.move(coords.endX, coords.endY, { steps: 16 })
  await page.mouse.up()

  await page.locator('.markdown-selection-toolbar').waitFor({ state: 'visible' })
  return { x: coords.rightClickX, y: coords.rightClickY }
}

/**
 * Verifies that `topbarSelector` (`.home-topbar` or `.plan-detail-topbar`) does not overflow
 * horizontally and none of its visible buttons/headings/switcher regions overlap or protrude out
 * of the topbar bounds.
 */
async function assertTopbarNoOverlapOrOverflow(page, topbarSelector, contextLabel) {
  const report = await page.evaluate((selector) => {
    const topbar = document.querySelector(selector)
    if (!(topbar instanceof HTMLElement)) {
      return { ok: false, reason: `未找到顶栏 ${selector}` }
    }
    const barRect = topbar.getBoundingClientRect()
    if (barRect.width <= 0 || barRect.height <= 0) {
      return { ok: false, reason: `顶栏尺寸异常：${barRect.width}x${barRect.height}` }
    }
    if (topbar.scrollWidth > topbar.clientWidth + 1) {
      return {
        ok: false,
        reason: `顶栏发生横向溢出：scrollWidth=${topbar.scrollWidth} > clientWidth=${topbar.clientWidth}`,
      }
    }

    const isVisible = (el) => {
      if (!(el instanceof HTMLElement)) return false
      const style = window.getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden') return false
      const rect = el.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    }

    // Collect top-level controls that must stay completely inside `topbar` and never intersect:
    // - `.home-topbar`: `h2` + all buttons inside `.home-topbar-right`
    // - `.plan-detail-topbar`: `.back-home-btn`, `.plan-switcher` container, + all buttons inside `.plan-detail-actions`
    const items = []
    const heading = topbar.querySelector('h2')
    if (isVisible(heading)) {
      items.push({
        label: `h2(${heading.textContent?.trim()})`,
        rect: heading.getBoundingClientRect(),
      })
    }
    const switcher = topbar.querySelector('.plan-switcher')
    if (isVisible(switcher)) {
      const swRect = switcher.getBoundingClientRect()
      if (swRect.width < 80) {
        return { ok: false, reason: `.plan-switcher 被挤压过窄：width=${swRect.width}` }
      }
      items.push({ label: '.plan-switcher', rect: swRect })
    }
    for (const btn of topbar.querySelectorAll('button')) {
      if (switcher && switcher.contains(btn)) continue
      if (!isVisible(btn)) continue
      const name =
        btn.getAttribute('aria-label') ||
        btn.getAttribute('title') ||
        btn.textContent?.trim() ||
        'button'
      items.push({ label: `button(${name})`, rect: btn.getBoundingClientRect() })
    }

    for (const item of items) {
      const r = item.rect
      if (
        r.left < barRect.left - 1 ||
        r.right > barRect.right + 1 ||
        r.top < barRect.top - 1 ||
        r.bottom > barRect.bottom + 1
      ) {
        return {
          ok: false,
          reason: `${item.label} 溢出顶栏边界：item=[${r.left.toFixed(1)},${r.top.toFixed(1)},${r.right.toFixed(1)},${r.bottom.toFixed(1)}] bar=[${barRect.left.toFixed(1)},${barRect.top.toFixed(1)},${barRect.right.toFixed(1)},${barRect.bottom.toFixed(1)}]`,
        }
      }
    }

    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i]
        const b = items[j]
        const overlapsX = a.rect.left < b.rect.right - 1 && a.rect.right > b.rect.left + 1
        const overlapsY = a.rect.top < b.rect.bottom - 1 && a.rect.bottom > b.rect.top + 1
        if (overlapsX && overlapsY) {
          return {
            ok: false,
            reason: `${a.label} 与 ${b.label} 发生重叠`,
          }
        }
      }
    }

    if (isVisible(switcher)) {
      const tabs = Array.from(switcher.querySelectorAll('button')).filter(isVisible)
      for (let i = 0; i < tabs.length; i += 1) {
        for (let j = i + 1; j < tabs.length; j += 1) {
          const ar = tabs[i].getBoundingClientRect()
          const br = tabs[j].getBoundingClientRect()
          const overlapsX = ar.left < br.right - 1 && ar.right > br.left + 1
          const overlapsY = ar.top < br.bottom - 1 && ar.bottom > br.top + 1
          if (overlapsX && overlapsY) {
            return {
              ok: false,
              reason: `切换标签 ${tabs[i].textContent?.trim()} 与 ${tabs[j].textContent?.trim()} 重叠`,
            }
          }
        }
      }
    }

    return { ok: true, checkedCount: items.length }
  }, topbarSelector)

  assert.equal(report.ok, true, `[${contextLabel}] ${report.reason ?? ''}`)
}

function assertTextUnderPlanSection(markdown, expectedLine) {
  const planIdx = markdown.indexOf('## 计划')
  const doingIdx = markdown.indexOf('## 正在做的事')
  const recordIdx = markdown.indexOf('## 记录')
  const lineIdx = markdown.indexOf(expectedLine)
  assert(planIdx !== -1 && doingIdx > planIdx && recordIdx > doingIdx, markdown)
  assert(
    lineIdx > planIdx && lineIdx < doingIdx,
    `期望「${expectedLine}」落在 ## 计划 与 ## 正在做的事 之间，实际内容：\n${markdown}`,
  )
  assert(
    markdown.trimEnd().endsWith('## 记录'),
    `期望末尾 ## 记录 标题未被误写入，实际内容：\n${markdown}`,
  )
}

const root = await makeRoot('.cclink-diary-home-')
const sEmpty = await makeHome(root, 'empty-start')
const sMain = await makeHome(root, 'main-flow')
let activeSession = sEmpty
let failed = false

try {
  // =========================================================================
  // 场景 C：首次空白起步
  // 1) 新建第一份「职业计划」后不点任何地方直接打字 → 断言写进 `## 计划` 下方，点 `‹ 主页` 首帧立即显示最新摘要
  // 2) 新建第二份「阅读计划」后立刻点击「计划」标题、⌘→、回车、打字 → 断言不被延迟聚焦抢光标，同样写进 `## 计划` 下方
  // 3) 新建第三份「暂存构想」不打字直接离开 → 断言磁盘模板零变化；给「阅读计划」输入未保存内容后直接删除 → 断言隔离废纸篓文件含最后那段未保存文字
  // 4) 切「计划」页确认仅剩周度、月度、年度
  // =========================================================================
  {
    const emptyHistory = join(sEmpty.home, '空白起步历史')
    const emptyTrashDir = join(sEmpty.home, 'trash')
    await writeDiary(emptyHistory, SPACE_DIARY, today.rel, TODAY_DIARY_MD)

    const page = await sEmpty.launch()
    await resizeWindow(sEmpty, 1440, 900)
    await installIsolatedTrash(sEmpty, emptyTrashDir)
    const emptySpace = await firstUse(sEmpty, { importFrom: emptyHistory })
    await pinSidebarEntries(sEmpty.page, '主页')

    const bar = page.getByRole('group', { name: '项目功能' })
    const navButtons = (await bar.locator('button').allInnerTexts()).map((t) => t.trim())
    assert.deepEqual(navButtons.slice(0, 3), ['今天', '日记', '计划'])
    assert.equal(navButtons.at(-2), '主页')

    await bar.getByRole('button', { name: '主页', exact: true }).click()
    const home = page.locator('.diary-long-term-home')
    await home.getByRole('heading', { name: '还没有长期计划' }).waitFor()
    assert.equal(await home.locator('.plan-card').count(), 0)
    // Before confirming creation, `计划/长期` must not exist on disk.
    await assert.rejects(access(join(emptySpace, '计划', '长期')))
    await page.screenshot({ path: join(shots, '01-empty-home.png') })

    // --- C-1：新建后不点任何地方直接打字 ---
    const input = home.getByRole('textbox', { name: '长期计划名称' })
    await input.click()
    await page.keyboard.type('职业计划')
    await home.getByRole('button', { name: '新建长期计划' }).click()

    await home
      .locator('.plan-detail-editor[data-file="职业计划.md"] .tiptap[contenteditable="true"]')
      .waitFor()
    assert.equal(await home.getAttribute('data-view'), 'detail')
    assert.equal(
      await bar.getByRole('button', { name: '主页', exact: true }).getAttribute('aria-current'),
      'page',
    )
    const careerFile = join(emptySpace, '计划', '长期', '职业计划.md')
    const initialCareerDisk = await readFile(careerFile, 'utf8')
    assert.equal(initialCareerDisk, '# 职业计划\n\n## 计划\n\n## 正在做的事\n\n## 记录\n')
    assert(!initialCareerDisk.includes('起草来源'))

    // Do NOT click anywhere in the editor: type two lines directly into the initial caret position.
    await page.keyboard.insertText('三年内深耕端侧音视频系统工程')
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('每年对外沉淀两篇性能调优长文')

    await home.locator('.back-home-btn').click()
    await page.waitForSelector('.diary-long-term-home[data-view="overview"]')
    // Immediately read card text on the first overview frame (no polling wait for text replacement).
    const careerCardText = await home.locator('.plan-card', { hasText: '职业计划' }).innerText()
    assert(!careerCardText.includes('尚未填写内容'), `返回总览闪出了旧空态：${careerCardText}`)
    assert(careerCardText.includes('三年内深耕端侧音视频系统工程'), careerCardText)
    assert(careerCardText.includes('每年对外沉淀两篇性能调优长文'), careerCardText)

    const savedCareerDisk = await readFile(careerFile, 'utf8')
    assertTextUnderPlanSection(savedCareerDisk, '三年内深耕端侧音视频系统工程')
    assertTextUnderPlanSection(savedCareerDisk, '每年对外沉淀两篇性能调优长文')

    // --- C-2：新建第二份，立刻点击「计划」标题、⌘→、回车、打字（不用 macOS 的 End） ---
    await home.getByRole('button', { name: '新建长期计划' }).click()
    const topbarInput = home.getByRole('textbox', { name: '长期计划名称' })
    await topbarInput.waitFor({ state: 'visible' })
    await page.keyboard.insertText('阅读计划')
    await page.keyboard.press('Enter')

    const readingPlanHeading = home
      .locator('.plan-detail-editor[data-file="阅读计划.md"] .tiptap[contenteditable="true"] h2', {
        hasText: '计划',
      })
      .first()
    await readingPlanHeading.click()
    await page.keyboard.press('Meta+ArrowRight')
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('每月精读一本系统架构原著')

    await home.locator('.back-home-btn').click()
    await page.waitForSelector('.diary-long-term-home[data-view="overview"]')
    const readingCardText = await home.locator('.plan-card', { hasText: '阅读计划' }).innerText()
    assert(!readingCardText.includes('尚未填写内容'), `返回总览闪出了旧空态：${readingCardText}`)
    assert(readingCardText.includes('每月精读一本系统架构原著'), readingCardText)

    const readingFile = join(emptySpace, '计划', '长期', '阅读计划.md')
    const savedReadingDisk = await readFile(readingFile, 'utf8')
    assertTextUnderPlanSection(savedReadingDisk, '每月精读一本系统架构原著')

    // --- C-3：新建不打字直接离开，磁盘文件保持原模板；编辑未保存内容后直接删除，废纸篓内文件含未保存内容 ---
    await home.getByRole('button', { name: '新建长期计划' }).click()
    await topbarInput.waitFor({ state: 'visible' })
    await page.keyboard.insertText('暂存构想')
    await page.keyboard.press('Enter')
    await home
      .locator('.plan-detail-editor[data-file="暂存构想.md"] .tiptap[contenteditable="true"]')
      .waitFor()
    await home.locator('.back-home-btn').click()
    await page.waitForSelector('.diary-long-term-home[data-view="overview"]')
    const untouchedDisk = await readFile(join(emptySpace, '计划', '长期', '暂存构想.md'), 'utf8')
    assert.equal(untouchedDisk, '# 暂存构想\n\n## 计划\n\n## 正在做的事\n\n## 记录\n')

    await home.locator('.plan-card', { hasText: '阅读计划' }).click()
    const readingLine = home
      .locator('.plan-detail-editor[data-file="阅读计划.md"] .tiptap[contenteditable="true"] p', {
        hasText: '每月精读一本系统架构原著',
      })
      .first()
    await readingLine.click()
    await page.keyboard.press('Meta+ArrowRight')
    await page.keyboard.press('Enter')
    // Type unsaved text and immediately delete without pressing ⌘S or waiting for autosave.
    await page.keyboard.insertText('删除前未自动保存的尾段')
    await home.getByRole('button', { name: '删除', exact: true }).click()
    await home.getByRole('button', { name: '确认删除', exact: true }).click()
    await page.waitForSelector('.diary-long-term-home[data-view="overview"]')
    assert.equal(await home.locator('.plan-card', { hasText: '阅读计划' }).count(), 0)
    await assert.rejects(access(readingFile))
    const trashedReadingDisk = await readFile(join(emptyTrashDir, '阅读计划.md'), 'utf8')
    assert(
      trashedReadingDisk.includes('删除前未自动保存的尾段'),
      `废纸篓文件缺少删除前未保存内容：\n${trashedReadingDisk}`,
    )

    // Switch to `计划` page and verify only 周度 / 月度 / 年度 remain.
    await bar.getByRole('button', { name: '计划', exact: true }).click()
    const plansView = page.locator('.workspace-sidebar-shell .plan-navigation')
    await plansView.locator('.diary-plan-modes').waitFor()
    assert.deepEqual(
      (await plansView.locator('.diary-plan-modes button').allInnerTexts()).map((t) => t.trim()),
      ['周度', '月度', '年度'],
    )
    assert.equal(await plansView.getByRole('button', { name: '长期', exact: true }).count(), 0)

    await sEmpty.close()
  }

  // =========================================================================
  // 场景 A & 场景 B：mockup 5 份长期计划、真实鼠标拖选 + 右键「记到主页…」、深浅色总览、页内编辑、
  // 「让 AI 调整」、1440w+会话面板与 1000w 响应式截图及顶栏不重叠/不溢出断言、点击三个月前蓝色日期回跳历史日记
  // =========================================================================
  activeSession = sMain
  const history = join(sMain.home, '模拟个人空间历史')
  const mainTrashDir = join(sMain.home, 'trash')
  await writeDiary(history, SPACE_DIARY, today.rel, TODAY_DIARY_MD)
  await writeDiary(
    history,
    SPACE_DIARY,
    '2026/09/0915_周二.md',
    '# 2026-09-15 周二\n\n前一日记录。\n',
  )
  await writeDiary(history, SPACE_DIARY, '2026/09/0916_周三.md', SEP16_DIARY_MD)
  await writeDiary(
    history,
    SPACE_DIARY,
    '2026/09/子目录/内测访谈纪要.md',
    '# 内测访谈纪要\n\n## 定价结论\n\n年付 98 元最受认可。\n',
  )
  const sep18AssetsHistoryDir = join(history, SPACE_DIARY, '2026/09/0918_周五.assets')
  await mkdir(sep18AssetsHistoryDir, { recursive: true })
  await writeFile(join(sep18AssetsHistoryDir, '收款页草图.png'), TINY_PNG)
  await writeDiary(
    history,
    SPACE_DIARY,
    '2026/09/0918_周五.md',
    '# 2026-09-18 周五\n\n后一日记录：核对 [访谈纪要](子目录/内测访谈纪要.md#定价结论) 与收款草图 ![收款页草图](0918_周五.assets/收款页草图.png) 后确认下周上线。\n',
  )

  const page = await sMain.launch()
  await resizeWindow(sMain, 1440, 900)
  await installIsolatedTrash(sMain, mainTrashDir)
  const space = await firstUse(sMain, { importFrom: history })
  await pinSidebarEntries(sMain.page, '主页')

  const longDir = join(space, '计划', '长期')
  await mkdir(longDir, { recursive: true })
  await writeFile(join(longDir, '工作计划.md'), WORK_PLAN_MD, 'utf8')
  await writeFile(join(longDir, '健康与家庭.md'), HEALTH_FAMILY_MD, 'utf8')
  await writeFile(join(longDir, '人生计划.md'), LIFE_PLAN_MD, 'utf8')
  await writeFile(join(longDir, '商业计划.md'), BUSINESS_PLAN_MD, 'utf8')
  await writeFile(join(longDir, '职业计划.md'), CAREER_PLAN_MD, 'utf8')

  const bar = page.getByRole('group', { name: '项目功能' })

  // Ensure we are on `今天` with today's diary open, record disk bytes before capture, select via real mouse drag, then right-click.
  await page.locator('.diary-today-editor .tiptap[contenteditable="true"]').waitFor()
  const todayDiaryPath = join(space, SPACE_DIARY, today.rel)
  const todayDiaryBytesBefore = await readFile(todayDiaryPath)
  const rightClickPt = await dragSelectEditorSubstring(page, TODAY_DECISION)
  await page.mouse.click(rightClickPt.x, rightClickPt.y, { button: 'right' })

  const contextMenu = page.locator('.unified-context-menu[role="menu"]')
  const recordMenuItem = contextMenu.getByRole('menuitem', { name: '记到主页…' })
  await recordMenuItem.waitFor({ state: 'visible' })
  await page.screenshot({ path: join(shots, '02-today-context-menu.png') })

  await recordMenuItem.click()
  const picker = page.locator('.floating-plan-picker')
  await picker.waitFor({ state: 'visible' })
  await picker.locator('.picker-list .picker-item').first().waitFor()
  const optionNames = (
    await picker.locator('.picker-list .picker-item > span').allInnerTexts()
  ).map((t) => t.trim())
  assert.deepEqual(optionNames, ['工作计划', '健康与家庭', '人生计划', '商业计划', '职业计划'])

  // Real keyboard ArrowDown × 3 selects `商业计划` (index 3), then Enter confirms.
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await picker.locator('.picker-item.active', { hasText: '商业计划' }).waitFor({ state: 'visible' })
  const highlighted = await picker
    .locator('.picker-item')
    .evaluateAll(
      (items) =>
        items.filter((item) => getComputedStyle(item).backgroundColor !== 'rgba(0, 0, 0, 0)')
          .length,
    )
  assert.equal(highlighted, 1, '小框里只能有一项高亮')
  await page.screenshot({ path: join(shots, '03-plan-picker-popover.png') })

  await page.keyboard.press('Enter')
  await page.locator('.toast-success', { hasText: '已记到「商业计划」' }).waitFor()
  // The plan name in the result must be fully readable.
  assert(
    await page
      .locator('.toast-success .toast-message')
      .evaluate((node) => node.scrollWidth <= node.clientWidth),
    '轻提示被截断，看不全记到了哪份计划',
  )
  await page.screenshot({ path: join(shots, '04-recorded-toast.png') })

  // Still on `今天` page, diary file byte-for-byte identical, selection text preserved, disk plan updated.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  )
  const todayDiaryBytesAfter = await readFile(todayDiaryPath)
  assert.equal(
    Buffer.compare(todayDiaryBytesBefore, todayDiaryBytesAfter),
    0,
    '记入前后当天日记文件必须逐字节一致',
  )
  const selectedAfterTodayRecord = await page.evaluate(() =>
    (window.getSelection()?.toString() ?? '').trim(),
  )
  assert.equal(selectedAfterTodayRecord, TODAY_DECISION, '记入后日记选区文字不应改变')
  assert.equal(
    await bar.getByRole('button', { name: '今天', exact: true }).getAttribute('aria-current'),
    'page',
  )
  const businessPath = join(longDir, '商业计划.md')
  const businessAfterRecord = await readFile(businessPath, 'utf8')
  assert(businessAfterRecord.includes(`- ${today.iso} ${TODAY_DECISION}`), businessAfterRecord)

  // Open `主页` overview: check 5 cards sorted in zh-CN order, 3-section summaries, dark & light screenshots.
  await bar.getByRole('button', { name: '主页', exact: true }).click()
  const home = page.locator('.diary-long-term-home')
  await home.locator('.plan-card').nth(4).waitFor()
  await assertTopbarNoOverlapOrOverflow(page, '.home-topbar', '1440w 总览')

  const cardTitles = (await home.locator('.plan-card-title').allInnerTexts()).map((t) => t.trim())
  assert.deepEqual(cardTitles, ['工作计划', '健康与家庭', '人生计划', '商业计划', '职业计划'])

  const healthCardText = await home.locator('.plan-card', { hasText: '健康与家庭' }).innerText()
  assert(healthCardText.includes('尚未填写内容，点击开始写'), healthCardText)
  assert(!healthCardText.includes('起草来源'), healthCardText)

  const lifeCard = home.locator('.plan-card', { hasText: '人生计划' })
  assert.equal(await lifeCard.locator('.plan-card-plan p').count(), 4)
  assert.equal(await lifeCard.locator('.plan-card-doing').count(), 0)
  assert.equal(await lifeCard.locator('.plan-card-records').count(), 0)

  const businessCard = home.locator('.plan-card', { hasText: '商业计划' })
  assert.equal(await businessCard.locator('.plan-card-plan p').count(), 2)
  assert.equal(await businessCard.locator('.plan-card-doing .doing-line').count(), 2)
  const businessCardDates = (await businessCard.locator('button.record-date').allInnerTexts()).map(
    (t) => t.trim(),
  )
  assert.deepEqual(businessCardDates, [today.iso, '2026-12-03'])

  await page.screenshot({ path: join(shots, '05-overview-dark.png') })

  // Switch to light theme via Command Palette (`切换主题`), capture light overview, then switch back to dark.
  await page.keyboard.press('Meta+Shift+P')
  const paletteInput = page.locator('.command-palette input').first()
  await paletteInput.waitFor({ state: 'visible' })
  await paletteInput.fill('切换主题')
  await page.locator('.command-palette').getByText('切换主题（深色/浅色）').first().click()
  await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'light')
  await page.waitForTimeout(600) // let colour transitions finish
  const lightCard = await home
    .locator('.plan-card')
    .first()
    .evaluate((node) => getComputedStyle(node).backgroundColor)
  console.log('light card background:', lightCard)
  await page.screenshot({ path: join(shots, '06-overview-light.png') })

  await page.keyboard.press('Meta+Shift+P')
  await paletteInput.waitFor({ state: 'visible' })
  await paletteInput.fill('切换主题')
  await page.locator('.command-palette').getByText('切换主题（深色/浅色）').first().click()
  await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark')

  // Focus `商业计划` card with keyboard and press Enter to open in-page (no new workbench tab).
  await businessCard.focus()
  await page.keyboard.press('Enter')
  await home.locator('.plan-detail-editor[data-file="商业计划.md"]').waitFor()
  assert.equal(
    await bar.getByRole('button', { name: '主页', exact: true }).getAttribute('aria-current'),
    'page',
  )
  await assertTopbarNoOverlapOrOverflow(page, '.plan-detail-topbar', '1440w 单份页')

  // Verify reading column width <= 760px.
  const proseWidth = await home
    .locator('.plan-detail-editor .tiptap')
    .evaluate((el) => el.getBoundingClientRect().width)
  assert(proseWidth <= 761, `Expected reading column <= 760px, got ${proseWidth}`)

  const sep16Span = home.locator('.md-record-date[data-record-date="2026-09-16"]').first()
  await sep16Span.waitFor({ state: 'visible' })
  await sep16Span.scrollIntoViewIfNeeded()
  await sep16Span.hover()
  await page.screenshot({ path: join(shots, '07-plan-detail-dark.png') })

  // Clicking text AFTER the blue date places the caret normally for editing without jumping to 日记:
  // actually type characters and verify on disk that they land on the `- 2026-09-16 ...` record line.
  const sep16Box = await sep16Span.boundingBox()
  await page.mouse.click(sep16Box.x + sep16Box.width + 48, sep16Box.y + sep16Box.height / 2)
  assert.equal(
    await bar.getByRole('button', { name: '主页', exact: true }).getAttribute('aria-current'),
    'page',
  )
  const INLINE_EDIT_TOKEN = '【已核实】'
  await page.keyboard.insertText(INLINE_EDIT_TOKEN)
  await page.keyboard.press('Meta+s')
  let editedBusinessMd = ''
  for (let attempt = 0; attempt < 40; attempt += 1) {
    editedBusinessMd = await readFile(businessPath, 'utf8')
    if (editedBusinessMd.includes(INLINE_EDIT_TOKEN)) break
    await page.waitForTimeout(50)
  }
  const editedSep16Line = editedBusinessMd
    .split(/\r?\n/)
    .find((line) => line.startsWith('- 2026-09-16 '))
  assert(
    editedSep16Line && editedSep16Line.includes(INLINE_EDIT_TOKEN),
    `在蓝色日期后方输入的文字未落在 2026-09-16 记录行：${editedBusinessMd}`,
  )

  // First collapse the right conversation panel if open, then click topbar `让 AI 调整`:
  // verify the panel expands, its composer textarea holds active focus with prefilled text,
  // and topbar still preserves the ＋ create menu without overlap or overflow.
  assert.equal(await home.locator('.plan-detail-topbar .tab-create-plus-button').count(), 1)
  const collapseBeforeAiBtn = page.getByRole('button', { name: '收起对话面板' })
  if (await collapseBeforeAiBtn.isVisible().catch(() => false)) {
    await collapseBeforeAiBtn.click()
  }
  await page.locator('.agent-side-shell.collapsed').waitFor({ state: 'attached' })
  await home.getByRole('button', { name: '让 AI 调整', exact: true }).click()
  await page.waitForFunction(() => {
    const shell = document.querySelector('.agent-side-shell:not(.collapsed)')
    if (!(shell instanceof HTMLElement) || shell.getBoundingClientRect().width <= 0) return false
    const active = document.activeElement
    return (
      active instanceof HTMLTextAreaElement &&
      shell.contains(active) &&
      active.value.includes('调整计划 计划/长期/商业计划.md：')
    )
  })

  // --- 响应式与右侧会话面板打开校验（1440w + 右侧会话面板打开：单份页 + 总览） ---
  await assertTopbarNoOverlapOrOverflow(
    page,
    '.plan-detail-topbar',
    '1440w+右侧会话面板打开 单份页',
  )
  await page.screenshot({ path: join(shots, '08-detail-1440-session-open.png') })

  await home.locator('.back-home-btn').click()
  await page.waitForSelector('.diary-long-term-home[data-view="overview"]')
  await assertTopbarNoOverlapOrOverflow(page, '.home-topbar', '1440w+右侧会话面板打开 总览')
  await page.screenshot({ path: join(shots, '09-overview-1440-session-open.png') })

  // --- 响应式窄窗口校验（1000w：同时校验会话面板打开与收起两种状态下的总览 + 单份页） ---
  await resizeWindow(sMain, 1000, 900)
  await assertTopbarNoOverlapOrOverflow(page, '.home-topbar', '1000w+右侧会话面板打开 总览')
  await home.locator('.plan-card', { hasText: '商业计划' }).click()
  await home.locator('.plan-detail-editor[data-file="商业计划.md"]').waitFor()
  await assertTopbarNoOverlapOrOverflow(
    page,
    '.plan-detail-topbar',
    '1000w+右侧会话面板打开 单份页',
  )

  // Collapse the right session panel for the standard 1000w overview & detail screenshots + assertions.
  const collapseChatBtn = page.getByRole('button', { name: '收起对话面板' })
  if (await collapseChatBtn.isVisible().catch(() => false)) {
    await collapseChatBtn.click()
  }
  await assertTopbarNoOverlapOrOverflow(page, '.plan-detail-topbar', '1000w 单份页')
  await page.screenshot({ path: join(shots, '10-detail-1000w.png') })

  await home.locator('.back-home-btn').click()
  await page.waitForSelector('.diary-long-term-home[data-view="overview"]')
  await assertTopbarNoOverlapOrOverflow(page, '.home-topbar', '1000w 总览')
  await page.screenshot({ path: join(shots, '11-overview-1000w.png') })

  // Restore 1440w and re-open `商业计划` to verify inline blue date jump & memory of open plan.
  await resizeWindow(sMain, 1440, 900)
  await home.locator('.plan-card', { hasText: '商业计划' }).click()
  await home.locator('.plan-detail-editor[data-file="商业计划.md"]').waitFor()

  // Click the blue `2026-09-16` date in `商业计划` body -> jumps to `日记` (`0916_周三.md`) and syncs calendar.
  await sep16Span.waitFor({ state: 'visible' })
  await sep16Span.scrollIntoViewIfNeeded()
  await sep16Span.click()
  await page.locator('.diary-today-editor').getByText('2026-09-16 周三').first().waitFor()
  assert.equal(
    await bar.getByRole('button', { name: '日记', exact: true }).getAttribute('aria-current'),
    'page',
  )
  const sep16Cell = page
    .locator('.diary-calendar')
    .getByRole('gridcell', { name: /2026-09-16 有日记/ })
  await sep16Cell.waitFor({ state: 'visible' })
  assert.equal(await sep16Cell.getAttribute('aria-selected'), 'true')
  await page.screenshot({ path: join(shots, '12-jump-historical-diary.png') })

  // From historical diary `2026-09-16`, drag-select with real mouse and right-click `记到主页…` into `工作计划`,
  // verifying it records `2026-09-16` (the diary's own date, NOT wall-clock today!).
  const histPt = await dragSelectEditorSubstring(page, SEP16_DECISION)
  await page.mouse.click(histPt.x, histPt.y, { button: 'right' })
  await contextMenu.getByRole('menuitem', { name: '记到主页…' }).click()
  await picker.waitFor({ state: 'visible' })
  // First item in picker is `工作计划`; press Enter as soon as the list is there.
  await picker.locator('.picker-list .picker-item').first().waitFor()
  await page.keyboard.press('Enter')
  await page.locator('.toast-success', { hasText: '已记到「工作计划」' }).waitFor()
  const workPlanDisk = await readFile(join(longDir, '工作计划.md'), 'utf8')
  assert(workPlanDisk.includes(`- 2026-09-16 ${SEP16_DECISION}`), workPlanDisk)

  // Click left sidebar `主页` again: because `‹ 主页` was NOT clicked before leaving for `日记`, returns directly to `商业计划`.
  await bar.getByRole('button', { name: '主页', exact: true }).click()
  await home.locator('.plan-detail-editor[data-file="商业计划.md"]').waitFor()
  assert.equal(await home.getAttribute('data-view'), 'detail')

  // Open historical diary `2026-09-18` containing a relative link + relative image, drag-select the
  // paragraph, and record it via `+ 新建长期计划` with a 30-Chinese-character plan name:
  // 1) 30-character name toast in 1440w window is not truncated and carries full `title`;
  // 2) rewritten relative link & image paths in the plan file resolve on disk to the original files.
  await bar.getByRole('button', { name: '日记', exact: true }).click()
  const sep18Cell = page
    .locator('.diary-calendar')
    .getByRole('gridcell', { name: /2026-09-18 有日记/ })
  await sep18Cell.waitFor({ state: 'visible' })
  await sep18Cell.click()
  await page.locator('.diary-today-editor').getByText('2026-09-18 周五').first().waitFor()

  const richPt = await dragSelectAcrossParagraph(page, '核对 ', '后确认下周上线。')
  await page.mouse.click(richPt.x, richPt.y, { button: 'right' })
  await contextMenu.getByRole('menuitem', { name: '记到主页…' }).click()
  await picker.waitFor({ state: 'visible' })
  await picker.getByRole('option', { name: /新建长期计划/ }).click()
  const createInput = picker.getByLabel('新建长期计划名称')
  await createInput.waitFor({ state: 'visible' })
  await createInput.fill(LONG_30_PLAN_NAME)
  await page.keyboard.press('Enter')

  const expectedLongToast = `已记到「${LONG_30_PLAN_NAME}」`
  await page.locator('.toast-success', { hasText: expectedLongToast }).waitFor()
  const longToastMetrics = await page.locator('.toast-success .toast-message').evaluate((node) => ({
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
    title: node.getAttribute('title') || node.closest('.toast')?.getAttribute('title') || '',
    barHeight: document.querySelector('.status-bar')?.getBoundingClientRect().height ?? 0,
  }))
  assert(
    longToastMetrics.scrollWidth <= longToastMetrics.clientWidth,
    `30 字计划名成功提示在 1440w 窗口被截断：scrollWidth=${longToastMetrics.scrollWidth} > clientWidth=${longToastMetrics.clientWidth}`,
  )
  assert.equal(longToastMetrics.title, expectedLongToast)
  assert(longToastMetrics.barHeight <= 26, `状态栏发生换行：height=${longToastMetrics.barHeight}`)

  const longPlanPath = join(longDir, `${LONG_30_PLAN_NAME}.md`)
  const longPlanDisk = await readFile(longPlanPath, 'utf8')
  const linkMatch = /\[访谈纪要\]\((?:<([^>\n]+)>|([^\s)\n]+))\)/.exec(longPlanDisk)
  const imgMatch = /!\[收款页草图\]\((?:<([^>\n]+)>|([^\s)\n]+))\)/.exec(longPlanDisk)
  assert(linkMatch, `计划文件未保留相对链接语法：${longPlanDisk}`)
  assert(imgMatch, `计划文件未保留相对图片语法：${longPlanDisk}`)

  const rawLinkDest = linkMatch[1] ?? linkMatch[2]
  const rawImgDest = imgMatch[1] ?? imgMatch[2]
  assert(rawLinkDest.endsWith('#定价结论'), `相对链接锚点丢失：${rawLinkDest}`)
  const resolvedLinkTarget = resolve(longDir, decodeURIComponent(rawLinkDest.split('#')[0]))
  const resolvedImgTarget = resolve(longDir, decodeURIComponent(rawImgDest.split('#')[0]))
  assert.equal(resolvedLinkTarget, join(space, SPACE_DIARY, '2026/09/子目录/内测访谈纪要.md'))
  assert.equal(
    resolvedImgTarget,
    join(space, SPACE_DIARY, '2026/09/0918_周五.assets/收款页草图.png'),
  )
  assert((await readFile(resolvedLinkTarget, 'utf8')).includes('年付 98 元最受认可'))
  assert.equal(Buffer.compare(await readFile(resolvedImgTarget), TINY_PNG), 0)
  await assert.rejects(() => access(join(longDir, '0918_周五.assets')), /ENOENT/)

  console.log('PASS diary-home-smoke — screenshots saved to:', shots)
} catch (error) {
  failed = true
  await activeSession.fail(error)
} finally {
  await sEmpty.close().catch(() => {})
  await sMain.close().catch(() => {})
  if (!failed) {
    await rm(root, { recursive: true, force: true })
  } else {
    console.error('Kept temporary acceptance directory for debugging:', root)
  }
}
