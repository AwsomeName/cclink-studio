import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

const surfaces = {
  今天: '.diary-today-editor .tiptap',
  主页: '.diary-long-term-home',
  日记: 'article[aria-label="当天日记"]',
  计划: '.diary-plan-layout',
  事务: '.diary-affairs',
  科技日报: '.techdaily-day',
  定时整理: '.diary-tasks',
  财务: '.diary-ledger[aria-label="财务"]',
  健康: '.diary-ledger[aria-label="健康"]',
  饮食: '.diary-ledger[aria-label="饮食"]',
  心理: '.diary-ledger[aria-label="心理"]',
  同步: '.diary-sync-panel',
}

export async function checkParity({ page, space, source, data, click, guest, waitGuest }) {
  // Keep the same report on disk in all three passes. With an empty folder,
  // the scheduled catch-up can legitimately change the UI halfway through.
  const [year, month, day] = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
  })
    .format(new Date())
    .split('-')
  const reports = join(space, '科技日报', year, month)
  await mkdir(reports, { recursive: true })
  await writeFile(join(reports, month + day + '.md'), '# 空间日报测试\n', { flag: 'wx' })
  const nav = page.locator('.activity-grid[aria-label="项目功能"]').first()
  let homeEdited = false
  const toggle = page.getByRole('switch', { name: '使用我的 Git 代码' })
  const apply = async (target = '今天') => {
    await page.locator('.space-permission input').check()
    await page.locator('.space-confirm button.primary').click()
    await page.locator('.space-permission').waitFor({ state: 'hidden' })
    if (target) await nav.getByRole('button', { name: target, exact: true }).click()
    else await page.getByRole('tab', { name: '项目首页' }).first().click()
  }
  const select = async (name) => {
    await nav.getByRole('button', { name, exact: true }).click()
    if (surfaces[name])
      await page
        .locator('.personal-diary-home ' + surfaces[name])
        .first()
        .waitFor()
  }
  const today = page.locator(surfaces.今天).first()
  const typeLine = async (editor, line) => {
    await editor.click()
    await editor.press('Meta+ArrowDown')
    await editor.press('Enter')
    await page.keyboard.insertText(line)
    await editor.press('Meta+s')
    await editor.getByText(line, { exact: false }).first().waitFor()
  }
  const stable = async (element, name) => {
    // Wait for consecutive identical frames in each mode independently.
    // Never use the other mode's image to choose a frame.
    const capture = () => element.screenshot({ animations: 'disabled', caret: 'hide' })
    let png = await capture()
    let matches = 0
    for (let attempt = 1; ; attempt++) {
      await page.waitForTimeout(160)
      const next = await capture()
      matches = next.equals(png) ? matches + 1 : 0
      if (matches === 2) return next
      assert(attempt < 12, name + ' 画面未稳定')
      if (!matches) console.log(name, 'waiting for stable frame', attempt)
      png = next
    }
  }
  const snapshot = async () => {
    const result = {}
    // The shadow of the status bar's save toast overlaps the bottom of the panel.
    const toast = page.locator('.toast:visible')
    if (await toast.count())
      console.log(
        'Before comparison:',
        (await toast.allTextContents()).map((t) => t.slice(0, 90)),
      )
    await toast.first().waitFor({ state: 'hidden', timeout: 10000 })
    for (const [name, selector] of Object.entries(surfaces)) {
      if (homeEdited && name === '主页') continue
      await select(name)
      if (name === '科技日报')
        await page.locator(selector).getByText('空间日报测试').first().waitFor()
      if (name === '计划' || name === '今天') {
        await page
          .locator(selector)
          .first()
          .getByText(name === '计划' ? '空间计划测试' : '空间日记测试')
          .first()
          .waitFor()
      }
      await page.mouse.move(2, 2)
      await page.evaluate(() => document.fonts.ready.then(() => true))
      await toast.first().waitFor({ state: 'hidden', timeout: 10000 })
      // An active project must use the full reviewed UI, with no guest covering it.
      assert.equal(await guest('true'), null)
      const panel = page.locator('.personal-workspace-home').first()
      const dimensions = await panel.boundingBox()
      assert(dimensions.width > 0 && dimensions.height > 0)
      assert.equal(await page.locator('.personal-diary-home').count(), 1)
      const png = await stable(panel, name)
      const bar = page.locator('.activity-bar').first()
      const sidebar = await stable(bar, name + ' 左栏')
      result[name] = {
        hash: createHash('sha256').update(png).digest('hex'),
        png,
        text: await panel.innerText(),
        dimensions,
        controls: await panel
          .locator('button,input,select,textarea,[contenteditable]')
          .evaluateAll((nodes) =>
            nodes.map((n) => [
              n.tagName,
              n.getAttribute('type'),
              n.getAttribute('aria-label'),
              n.getAttribute('title'),
              n.disabled,
              n.getAttribute('contenteditable'),
            ]),
          ),
        nav: await nav.innerText(),
        sidebar,
        entries: await bar
          .locator('button, summary')
          .evaluateAll((nodes) =>
            nodes.map((el) => [
              el.innerText,
              el.getAttribute('aria-label'),
              el.getAttribute('aria-selected'),
              el.getAttribute('aria-current'),
              el.getAttribute('aria-pressed'),
              el.disabled,
              el.getBoundingClientRect().toJSON(),
            ]),
          ),
        calendar: await page.locator('.activity-calendar').isVisible(),
      }
    }
    return result
  }
  const blank = page.getByRole('button', { name: '空白模板（未经 AI 起草）', exact: true }).first()
  await today.or(blank).first().waitFor({ timeout: 25000 })
  if (await blank.isVisible()) await blank.click()
  await today.waitFor()
  await typeLine(today, '空间日记测试')
  await page
    .locator('.diary-today-editor .toolbar-save-control')
    .filter({ hasText: '已保存' })
    .first()
    .waitFor()
  await select('计划')
  const plan = page.locator('.diary-plan-layout')
  const planNav = page.locator('.workspace-sidebar-shell .plan-navigation')
  await plan.getByRole('button', { name: '空白计划' }).click()
  await typeLine(plan.locator('.tiptap[contenteditable=true]').first(), '空间计划测试')
  await page.waitForTimeout(450)
  await select('个性化')
  await page.getByText('请先启用 Git', { exact: true }).waitFor()
  assert(!existsSync(source))
  assert(await toggle.isDisabled())
  await click('启用本地 Git')
  await page.getByText('本地 Git 已启用', { exact: true }).first().waitFor()
  const exercise = async () => {
    await select('今天')
    await select('文件')
    const shortcuts = page.getByLabel('日记快捷入口')
    await shortcuts.getByRole('button', { name: '今天的日记' }).waitFor()
    await page.locator('.file-tree-item.selected').filter({ hasText: /\.md/ }).first().waitFor()
    const files = await shortcuts.innerText()
    await page.locator('.activity-panel-close').click()
    await select('今天')
    const calendar = page.getByLabel('日记日历')
    await calendar.getByRole('button', { name: '上个月' }).click()
    await calendar.getByRole('button', { name: '下个月' }).click()
    await calendar
      .getByRole('gridcell', { name: /有日记/ })
      .first()
      .click()
    await page.locator(surfaces.日记).getByText('空间日记测试').first().waitFor()
    await select('主页')
    if (homeEdited) {
      await waitGuest('只改主页')
      assert(await page.getByLabel('长期计划名称', { exact: true }).first().isVisible())
    } else {
      const field = page.getByLabel('长期计划名称', { exact: true }).first()
      await field.fill('测试课题')
      assert.equal(await field.inputValue(), '测试课题')
      await field.fill('')
    }
    await select('计划')
    await planNav.getByRole('button', { name: '月度', exact: true }).click()
    await plan.getByRole('button', { name: '空白计划' }).waitFor()
    await planNav.getByRole('button', { name: '周度', exact: true }).click()
    await plan.getByText('空间计划测试').first().waitFor()
    await select('定时整理')
    await page.locator('.diary-task-row').filter({ hasText: '每日起草' }).first().click()
    const instruction = page.getByLabel('任务内容').first()
    await instruction.waitFor()
    const task = await instruction.inputValue()
    assert(task.length > 0)
    await select('同步')
    const sync = page.getByRole('region', { name: '我的空间同步' })
    await sync.getByRole('radio', { name: /使用已有仓库地址/ }).check()
    const url = sync.getByLabel('Git 项目地址')
    await url.fill('https://example.invalid/space.git')
    assert(await sync.getByRole('button', { name: '保存并同步' }).isEnabled())
    await url.fill('')
    assert(await sync.getByRole('button', { name: '保存并同步' }).isDisabled())
    await select('今天')
    await today.getByText('空间日记测试').first().waitFor()
    return { files, task }
  }
  const controlsBefore = await exercise()
  const before = await snapshot()
  console.log('PASS default pages', Object.keys(before))
  await select('个性化')
  await toggle.click()
  await page.getByLabel('预览页面').waitFor()
  await waitGuest('示例日记')
  assert(!existsSync(data))
  assert.deepEqual((await readdir(join(space, '应用'))).sort(), [
    'App.tsx',
    'README.md',
    'space-views',
    'style.css',
  ])
  const original = await readFile(source, 'utf8')
  assert(!original.includes('学生管理'))
  await page.getByText(/项目源码与随包版本一致/).waitFor()
  await apply()
  await today.getByText('空间日记测试').first().waitFor()
  await select('个性化')
  await page.getByRole('switch', { name: '使用我的 Git 代码', checked: true }).waitFor()
  assert.deepEqual(await exercise(), controlsBefore)
  console.log(
    'PASS file tree, calendar, long-term plan form, week/month switch, task details and Git form before and after activation',
  )
  const compare = async () => {
    const after = await snapshot()
    assert.equal(Object.keys(after).length, homeEdited ? 11 : 12)
    for (const name of Object.keys(after)) {
      assert.deepEqual(after[name].controls, before[name].controls, name + ' 操作控件')
      assert.deepEqual(after[name].nav, before[name].nav)
      assert.deepEqual(after[name].entries, before[name].entries, name + ' 左栏和日历控件')
      assert.equal(after[name].calendar, before[name].calendar)
      assert.deepEqual(after[name].dimensions, before[name].dimensions)
    }
    const changed = Object.keys(after).filter((k) => before[k].hash !== after[k].hash)
    const navChanges = Object.keys(after).filter((k) => !before[k].sidebar.equals(after[k].sidebar))
    for (const name of [...changed, ...navChanges]) {
      const part = navChanges.includes(name) ? 'sidebar' : 'png'
      const bounds = await page.evaluate(
        async (urls) => {
          const [a, b] = await Promise.all(
            urls.map(async (url) => {
              const img = new Image()
              img.src = url
              await img.decode()
              const canvas = document.createElement('canvas')
              canvas.width = img.width
              canvas.height = img.height
              const ctx = canvas.getContext('2d')
              ctx.drawImage(img, 0, 0)
              return ctx.getImageData(0, 0, img.width, img.height)
            }),
          )
          const left = new Uint32Array(a.data.buffer)
          const right = new Uint32Array(b.data.buffer)
          let x1 = a.width,
            y1 = a.height,
            x2 = 0,
            y2 = 0,
            pixels = 0
          for (let i = 0; i < left.length; i++) {
            if (left[i] === right[i]) continue
            const x = i % a.width,
              y = Math.floor(i / a.width)
            x1 = Math.min(x1, x)
            y1 = Math.min(y1, y)
            x2 = Math.max(x2, x)
            y2 = Math.max(y2, y)
            pixels++
          }
          return { pixels, x1, y1, x2, y2 }
        },
        [before[name], after[name]].map(
          (s) => 'data:image/png;base64,' + s[part].toString('base64'),
        ),
      )
      console.log(
        name,
        part,
        bounds,
        before[name].text === after[name].text
          ? 'same text'
          : [before[name].text, after[name].text],
      )
    }
    assert.deepEqual(navChanges, [], '左栏截图')
    console.log(
      'PASS all page dimensions, nav, calendar and persisted diary + plan. Screenshot differences:',
      changed,
    )

    return changed
  }
  const changed = await compare()
  const home = join(space, '应用/space-views/DiaryLongTermHome.tsx')
  const stockHome = await readFile(home, 'utf8')
  await select('个性化')
  await writeFile(
    home,
    stockHome.replace('<h2>主页</h2>', '<h2>主页<button>只改主页</button></h2>'),
  )
  await click('预览修改')
  await page.locator('.space-permission').filter({ hasText: '局部组件 · 主页。' }).waitFor()
  await apply()
  homeEdited = true
  await today.getByText('空间日记测试').first().waitFor()
  assert.deepEqual(await exercise(), controlsBefore)
  assert.deepEqual(await compare(), [], '单改主页后其他页面截图不同')
  console.log('PASS changed homepage, other 11 pages keep original screenshots and controls')
  await select('今天')
  // Use the same shortcut with no special dialog approval after enabling the app.
  await typeLine(today, '启用后继续编辑')
  await page
    .locator('.diary-today-editor .toolbar-save-control')
    .filter({ hasText: '已保存' })
    .first()
    .waitFor()
  await select('日记')
  await page.locator(surfaces.日记).getByText('启用后继续编辑').first().waitFor()
  await select('计划')
  await typeLine(plan.locator('.tiptap[contenteditable=true]').first(), '启用后的周计划')
  const file = await plan.locator('.diary-plan-editor').getAttribute('data-file')
  const path = join(space, '计划', '周', file.slice(0, 4), file)
  for (let i = 0; i < 50 && !(await readFile(path, 'utf8')).includes('启用后的周计划'); i++)
    await page.waitForTimeout(100)
  assert.match(await readFile(path, 'utf8'), /启用后的周计划/)
  console.log('PASS original editor, shortcut and on-disk plan save without additional approval')
  await select('个性化')
  await writeFile(home, stockHome)
  homeEdited = false
  const { checkDiaryLayout } = await import('./space-layout-check.mjs')
  await checkDiaryLayout({ page, space, click, guest, real: false })
  const ledger = join(space, '应用/space-views/DiaryLedgerView.tsx')
  const stockLedger = await readFile(ledger, 'utf8')
  await writeFile(
    ledger,
    '/* @space-pages 财务 */\n' +
      stockLedger.replace(
        '<h2>{kind.title}</h2>',
        "<h2>{kind.title === '财务' ? '个人账本' : kind.title}</h2>",
      ),
  )
  await click('预览修改')
  await page.locator('.space-permission').filter({ hasText: '定制页面 · 财务。' }).waitFor()
  await apply()
  await nav.getByRole('button', { name: '财务', exact: true }).click()
  await waitGuest('个人账本')
  for (const other of ['健康', '饮食', '心理']) {
    await select(other)
    assert.equal(await guest('true'), null)
    assert.equal(
      await page
        .locator(surfaces[other] + ' h2')
        .first()
        .innerText(),
      other,
    )
  }
  await select('个性化')
  await writeFile(ledger, stockLedger)
  console.log('PASS scoped finance edit keeps the three other ledger pages in Studio')
  await writeFile(
    source,
    original
      .replace("home: '今天'", "home: '主页'")
      .replace("{ id: '计划' }", "{ id: '计划', label:'课题', note:'项目计划' }"),
  )
  await click('预览修改')
  await page
    .getByLabel('预览页面')
    .locator('option', { hasText: '课题' })
    .waitFor({ state: 'attached' })
  await apply('主页')
  await page.locator('.diary-long-term-home').waitFor()
  assert.equal(await guest('true'), null)
  await select('课题')
  await page.getByText('项目计划', { exact: true }).first().waitFor()
  await plan.getByText('空间计划测试').first().waitFor()
  await select('个性化')
  const edited = await readFile(source, 'utf8')
  await writeFile(
    source,
    edited
      .replace("home: '主页'", "home: 'custom:students'")
      .replace(
        "{ id: '事务' }",
        "{id:'custom:students',label:'学生'},{id:'custom:courses',label:'课程'},{id:'应用',label:'实验室'},{ id:'事务' }",
      ) +
      "\nexport const pages={'custom:students':({studio})=> <main>学生名单<button onClick={()=>studio.navigate('custom:courses')}>下一页</button></main>, 'custom:courses':()=> <main>课程清单</main>}" +
      "\nexport default function App({studio}){return <main>{studio.preview?'预览实验室':'正式实验室'}</main>}",
  )
  await click('预览修改')
  await page.getByLabel('预览页面').waitFor()
  await waitGuest('学生名单')
  await guest("document.querySelector('main button').click()")
  await waitGuest('课程清单')
  assert.equal(await nav.getByRole('button', { name: '课程', exact: true }).count(), 0)
  await apply('学生')
  await waitGuest('学生名单')
  await guest("document.querySelector('main button').click()")
  await waitGuest('课程清单')
  assert.equal(
    await nav.getByRole('button', { name: '课程', exact: true }).getAttribute('aria-current'),
    'page',
  )
  assert.equal(
    await guest(
      "fetch('/navigate',{method:'POST',body:JSON.stringify('个性化')}).then(r=>r.status)",
    ),
    403,
  )
  await select('实验室')
  for (let i = 0; i < 50 && (await guest('document.body.innerText')) !== '正式实验室'; i++)
    await page.waitForTimeout(100)
  assert.equal(await guest('document.body.innerText'), '正式实验室')
  await select('今天')
  await today.getByText('启用后继续编辑').first().waitFor()
  assert.equal(await guest('true'), null)
  await select('个性化')
  await writeFile(
    source,
    original +
      `
    import {useState} from 'react'
    function Counter() {
      const [n,setN] = useState(0)
      return <button onClick={()=>setN(n+1)}>计划计数 {n}</button>
    }
    export const actions = { '主页': Counter }
  `,
  )
  await click('预览修改')
  await page.locator('.space-permission').filter({ hasText: '新增控件 · 主页。' }).waitFor()
  await apply()
  await select('主页')
  await waitGuest('计划计数 0')
  await guest("document.querySelector('button').click()")
  await waitGuest('计划计数 1')
  const info = await guest("fetch('/data').then(r=>r.json())")
  assert.equal(info.records, false)
  assert.equal(info.folders, undefined)
  const { checkOriginalHome } = await import('./space-business-check.mjs')
  await checkOriginalHome({ page, space, guest })
  await select('个性化')
  await toggle.click()
  await page.getByRole('switch', { checked: false }).first().waitFor()
  await select('今天')
  await today.getByText('启用后继续编辑').first().waitFor()
  assert((await readFile(source, 'utf8')).includes('计划计数'))
  assert(!existsSync(data))
  console.log('PASS custom home, multiple routes, changed label, original files, default recovery')
  return changed
}
