// Run after electron-vite build. All fixture edits take place in an isolated personal workspace.
import { pinSidebarEntries, selectCapability } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, rename, realpath } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { _electron } from 'playwright-core'
import { makeHome, firstUse, writeDiary, SPACE_DIARY } from './diary-acceptance-lib.mjs'

// Only explicit Codex runs use the installed CLI's login and consume model quota.
const componentCodex = process.argv.includes('--component-codex')
const componentCheck = componentCodex || process.argv.includes('--component')
const layoutCodex = process.argv.includes('--layout-codex')
const actionCodex = process.argv.includes('--action-codex')
const businessCodex = actionCodex || process.argv.includes('--business-codex')
const realCodex =
  componentCodex || layoutCodex || businessCodex || process.argv.includes('--real-codex')
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'personal-app-')))
console.log('isolated root', root)
let s, page
const launch = async () => {
  const env = {
    HOME: s.home,
    CFFIXED_USER_HOME: s.home,
    CODEX_HOME: realCodex
      ? process.env.CODEX_HOME || join(homedir(), '.codex')
      : join(root, 'codex'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CCLINK_STUDIO_PACKAGED_SMOKE: '1',
    CCLINK_STUDIO_TEST_USER_DATA_PATH: s.profile,
  }
  if (process.env.PERSONAL_PACKAGED_EXE) {
    s.app = await _electron.launch({
      executablePath: process.env.PERSONAL_PACKAGED_EXE,
      args: [],
      env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: '', ELECTRON_RENDERER_URL: '' },
    })
    const actual = await s.app.evaluate(({ app }) => [
      app.getPath('home'),
      app.getPath('userData'),
      app.isPackaged,
    ])
    assert.equal(await realpath(actual[0]), s.home)
    assert.equal(await realpath(actual[1]), s.profile)
    assert.equal(actual[2], true)
    page = s.page = await s.app.firstWindow()
    await page.waitForSelector('.main-window')
    console.log('PASS isolated packaged app')
  } else {
    try {
      page = await s.launch(env)
    } catch (error) {
      if (s.page)
        console.error(
          'startup',
          s.page.url(),
          (
            await s.page
              .locator('body')
              .innerText({ timeout: 1500 })
              .catch(() => '')
          ).slice(0, 500),
          (await s.page.pageErrors()).map((e) => e.stack?.slice(0, 450)),
        )
      throw error
    }
  }
  await s.app.evaluate(({ app }) => {
    globalThis.guestErrors = []
    app.on('web-contents-created', (_e, w) => {
      w.on('console-message', (_event, details) => {
        if (w.getURL().startsWith('studio-personal:'))
          globalThis.guestErrors.push(details.message.slice(0, 250))
      })
      w.on('did-fail-load', (_event, code, message, url) => {
        if (url.startsWith('studio-personal:')) globalThis.guestErrors.push([code, message])
      })
    })
  })
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => console.error('renderer', e.message.slice(0, 180)))
}
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const click = async (name) =>
  ['个性化', '今天', '日记', '主页', '同步'].includes(name)
    ? selectCapability(page, name)
    : button(name).click()
const settings = async () => {
  if (!(await page.locator('.space-settings').isVisible())) await click('个性化')
}
const applySample = async () => {
  await page.locator('.space-confirm button.primary').click()
  await page.locator('.space-confirm').waitFor({ state: 'hidden' })
  await page.getByRole('tab', { name: '项目首页' }).first().click()
}
const restoreDefault = async () => {
  await settings()
  await page.getByRole('switch', { name: '使用我的 Git 代码', checked: true }).click()
  await page.getByRole('switch', { name: '使用我的 Git 代码', checked: false }).waitFor()
  await page.getByRole('tab', { name: '项目首页' }).first().click()
}
const guest = (code) =>
  s.app.evaluate(async ({ BrowserWindow }, code) => {
    const v = BrowserWindow.getAllWindows()
      .flatMap((w) => w.contentView.children)
      .filter((child) => child.webContents?.getURL().startsWith('studio-personal://'))
      .sort((a, b) => b.webContents.id - a.webContents.id)[0]
    if (!v) return null
    return v.webContents.executeJavaScript(code)
  }, code)
const waitGuest = async (text) => {
  for (let i = 0; i < 60; i++) {
    if ((await guest('document.body.innerText').catch(() => ''))?.includes(text)) return
    await page.waitForTimeout(120)
  }
  throw Error('未显示 ' + text)
}
async function enterName(name) {
  await guest(`(()=>{
 const field=document.querySelector('input')
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(name)})
 field.dispatchEvent(new Event('input',{bubbles:true}))
 })()`)
}
async function add(name) {
  await enterName(name)
  await guest("document.querySelector('form button').click()")
  await waitGuest(name)
}
async function scriptedEdits(space, source, data) {
  console.log('PASS legacy standalone app')
  await add('陈同学')
  assert.equal(JSON.parse(await readFile(data, 'utf8')).data.students.length, 1)
  const code = await readFile(source, 'utf8')
  const withNav = code
    .replace('科研工作台', '研究小组')
    .replace('学生管理', '学生名册')
    .replace('const [name,', 'const [summary, showSummary] = useState(false); const [name,')
    .replace(
      '<form',
      `<nav><button onClick={()=>showSummary(true)}>总览</button>
      <button onClick={()=>showSummary(false)}>学生</button></nav>
      {summary ? <p>小组共 {data.students.length} 人</p> : <section><form`,
    )
    .replace('</main>', '</section>}</main>')
  await writeFile(source, withNav)
  await settings()
  await click('预览修改')
  await waitGuest('学生名册')
  await applySample()
  await waitGuest('陈同学')
  await guest("document.querySelector('nav button').click()")
  await waitGuest('小组共 1 人')
  await guest("document.querySelector('nav button:last-child').click()")
  await waitGuest('陈同学')
  const revised = (await readFile(source, 'utf8'))
    .replace('学生名单', '毕业名单')
    .replace('topic: string', 'topic: string; graduation?: string')
    .replace(
      '<strong>{row.name}</strong>',
      `<strong>{row.name}</strong>
 <label>毕业日期<input aria-label="毕业日期" type="date" defaultValue={row.graduation || ''} onChange={async e=>{
  const graduation=e.currentTarget.value
  const next={...data,students:data.students.map(s=>s.id===row.id?{...s,graduation}:s)}
  await studio.save(next)
  setData(next)
 }}/></label><span>{row.graduation||'毕业日期待填写'}</span>`,
    )
  await writeFile(source, revised)
  await settings()
  await click('预览修改')
  await waitGuest('毕业名单')
  await applySample()
  await waitGuest('毕业日期待填写')
  await guest(`(()=>{
 const input=document.querySelector('[aria-label=毕业日期]')
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'2028-07-01')
 input.dispatchEvent(new Event('input',{bubbles:true}))
 })()`)
  await waitGuest('2028-07-01')
  assert.equal(JSON.parse(await readFile(data, 'utf8')).data.students[0].graduation, '2028-07-01')
  console.log('PASS real save, two source edits and graduation date')
  await s.close()
  await launch()
  await click('我的空间')
  await waitGuest('陈同学')
  await waitGuest('2028-07-01')
  console.log('PASS restart')
  await s.app.evaluate(({ dialog }) => {
    const show = dialog.showMessageBox
    dialog.showMessageBox = async (...args) => {
      if (args.at(-1).message !== '个人应用还有未保存的修改') return show(...args)
      dialog.showMessageBox = show
      return { response: 0, checkboxChecked: false }
    }
  })
  await enterName('未保存')
  await settings()
  await page.getByRole('switch', { name: '使用我的 Git 代码', checked: true }).click()
  await page.getByText(/切换已取消/).waitFor()
  await page.getByRole('tab', { name: '项目首页' }).first().click()
  await waitGuest('陈同学')
  assert.equal(await guest("document.querySelector('input').value"), '未保存')
  await add('吴同学')
  console.log('PASS cancelling default preserves draft')
  const broken = revised + '\nconst bad = <'
  await writeFile(source, broken)
  await settings()
  await click('预览修改')
  await page.locator('.personal-app-panel [role=alert]').filter({ hasText: '编译失败' }).waitFor()
  await page.getByRole('tab', { name: '项目首页' }).first().click()
  await waitGuest('陈同学')
  const status = () =>
    execFileSync('git', ['-C', space, 'status', '--porcelain', '-uall'], { encoding: 'utf8' })
  const before = status(),
    payload = await readFile(data, 'utf8')
  await restoreDefault()
  await page.locator('.personal-diary-home').first().waitFor()
  assert.equal(await readFile(source, 'utf8'), broken)
  assert.equal(await readFile(data, 'utf8'), payload)
  assert.equal(status(), before)
  assert.equal(await guest('true'), null)
  console.log('PASS syntax error, default, source/data/Git untouched')
  await writeFile(source, revised)
  await click('个性化')
  await settings()
  await click('预览修改')
  await waitGuest('毕业名单')
  assert.equal(await guest("document.body.innerText.includes('陈同学')"), false)
  await applySample()
  await waitGuest('陈同学')
  await waitGuest('吴同学')
  await waitGuest('2028-07-01')
  console.log('PASS repair and reactivate')
  await s.close()
  await writeFile(source, revised.replace('学生名册', '学生档案'))
  await launch()
  await click('我的空间')
  await settings()
  await page.getByText(/定制源码需重新预览确认/).waitFor()
  assert.equal(await guest('true'), null)
  await settings()
  await click('预览修改')
  await waitGuest('学生档案')
  assert.equal(await guest("document.body.innerText.includes('陈同学')"), false)
  await writeFile(source, revised)
  await waitGuest('学生名册')
  console.log('PASS code change requires approval, preview refreshes without real data')
  await s.close()
  await rename(join(space, '.git'), join(root, 'disabled-git'))
  await launch()
  await click('我的空间')
  await settings()
  await page.getByText('请先启用 Git', { exact: true }).waitFor()
  assert.equal(await guest('true'), null)
  await click('切回默认')
  await page.getByRole('tab', { name: '项目首页' }).first().click()
  await page.locator('.personal-diary-home').first().waitFor()
  assert.equal(await readFile(data, 'utf8'), payload)
  console.log('PASS Git disabled prevents loading approved code and preserves data')
}
try {
  s = await makeHome(root, 'local')
  if (realCodex) {
    const settings = join(s.profile, 'settings.json')
    const base = JSON.parse(await readFile(settings, 'utf8'))
    await writeFile(settings, JSON.stringify({ ...base, permissionMode: 'auto' }))
  }
  await launch()
  let importFrom
  if (layoutCodex || componentCheck) {
    // Seed the same editor before and after. Empty days can start an unrelated AI draft.
    importFrom = join(root, 'sample')
    for (const offset of [0, 1]) {
      const date = new Date(Date.now() - offset * 86400000)
      const timeZone = 'Asia/Shanghai'
      const [y, m, d] = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(date).split('-')
      const weekday = new Intl.DateTimeFormat('zh-CN', { timeZone, weekday: 'short' }).format(date)
      await writeDiary(
        importFrom,
        SPACE_DIARY,
        y + '/' + m + '/' + m + d + '_' + weekday + '.md',
        offset ? '# 昨天的原文\n' : '# 今天的原文\n',
      )
    }
  }
  const space = await firstUse(s, { importFrom, disableAutomation: true })
  await pinSidebarEntries(
    s.page,
    '主页',
    '事务',
    '科技日报',
    '定时整理',
    '财务',
    '健康',
    '饮食',
    '心理',
    '个性化',
  )
  const source = join(space, '应用', 'App.tsx'),
    data = join(space, '应用数据', '个人应用.json')
  if (componentCheck) {
    const { checkComponent } = await import('./space-component-check.mjs')
    await checkComponent({ page, space, click, guest, waitGuest, real: componentCodex })
    await s.close()
    await launch()
    await click('我的空间')
    await page.locator('.personal-diary-home').waitFor()
    await click('日记')
    const editor = page.locator('article[aria-label="当天日记"] .tiptap')
    await editor.getByText('局部组件原文验证').first().waitFor()
    if (componentCodex) await waitGuest('阅读计数 0')
    else await page.getByRole('heading', { name: /阅读笔记/ }).waitFor()
    await click('个性化')
    const toggle = page.getByRole('switch', { name: '使用我的 Git 代码' })
    await toggle.click()
    await page.getByRole('switch', { name: '使用我的 Git 代码', checked: false }).waitFor()
    await click('日记')
    await page.locator('.personal-diary-home').waitFor()
    await click('日记')
    await editor.getByText('局部组件原文验证').first().waitFor()
    assert.equal(await guest('true'), null)
    assert.equal(await page.locator('.personal-action-slot').count(), 0)
    assert.equal(await page.getByRole('heading', { name: /阅读笔记/ }).count(), 0)
    console.log('PASS React changes after restart and default recovery')
  } else if (layoutCodex) {
    const { checkDiaryLayout } = await import('./space-layout-check.mjs')
    await checkDiaryLayout({ page, space, click, guest, real: true })
    await s.close()
    await launch()
    await click('我的空间')
    await page.locator('.personal-diary-home').waitFor()
    await click('日记')
    const editor = page.locator('article[aria-label="当天日记"] .tiptap')
    await editor.getByText('布局后原文保存').first().waitFor()
    assert.equal(await editor.evaluate((node) => getComputedStyle(node).maxWidth), '516px')
    assert.equal(await guest('true'), null)
    await click('个性化')
    const toggle = page.getByRole('switch', { name: '使用我的 Git 代码' })
    await toggle.click()
    await page.getByRole('switch', { name: '使用我的 Git 代码', checked: false }).waitFor()
    await click('日记')
    await page.locator('.personal-diary-home').waitFor()
    await click('日记')
    await editor.getByText('布局后原文保存').first().waitFor()
    assert.equal(await editor.evaluate((node) => getComputedStyle(node).maxWidth), '760px')
    assert(existsSync(join(space, '应用/日记-布局.css')))
    console.log('PASS Codex layout and original diary after restart and return to default')
  } else if (businessCodex) {
    const { checkPageCodex } = await import('./space-business-check.mjs')
    await checkPageCodex({ page, space, click, guest, waitGuest, actionCodex })
    await s.close()
    await launch()
    await click('我的空间')
    await click('主页')
    await waitGuest('课题计数')
    if (actionCodex)
      await page.locator('.diary-long-term-home .plan-card').getByText('课题计划').first().waitFor()
    console.log('PASS real AI business page after launch')
  } else {
    const { checkParity } = await import('./space-parity-check.mjs')
    const legacy = process.argv.includes('--legacy')
    if (legacy) {
      await settings()
      await click('启用本地 Git')
      await page.getByRole('switch', { name: '使用我的 Git 代码' }).click()
      await page.locator('.space-permission input').check()
      await applySample()
      await restoreDefault()
    }
    const differences = legacy
      ? []
      : await checkParity({
          page,
          space,
          source,
          data,
          click,
          guest,
          waitGuest,
        })
    const { checkBusiness } = await import('./space-business-check.mjs')
    if (!legacy) await checkBusiness({ app: s.app, page, space, source, click, guest, waitGuest })
    // Use a legacy fixture only in this disposable workspace, after verifying the actual default.
    for (const name of ['App.tsx', 'style.css', 'README.md']) {
      await writeFile(
        join(space, '应用', name),
        await readFile(join('scripts/fixtures/personal-app-students', name)),
      )
    }
    await click('个性化')
    await settings()
    await click('预览修改')
    await waitGuest('学生管理')
    assert.deepEqual(await guest('[typeof require,typeof window.cclinkStudio,typeof process]'), [
      'undefined',
      'undefined',
      'undefined',
    ])
    assert.equal(await guest("fetch('/private').then(response=>response.status)"), 403)
    assert.equal(await guest("fetch('https://example.invalid/').then(()=>false,()=>true)"), true)
    await add('预览学生')
    assert(!existsSync(data))
    console.log('PASS Git gate, preview isolation')
    await applySample()
    await waitGuest('学生管理')
    if (realCodex) {
      const { checkCodexEdits } = await import('./personal-app-codex-check.mjs')
      await checkCodexEdits({ page, source, data, click, waitGuest, guest, add })
      await s.close()
      await launch()
      await click('我的空间')
      await waitGuest('研究组名册')
      await waitGuest('陈同学')
      assert.equal(await guest("document.querySelector('input[type=date]')?.value"), '2028-07-01')
      console.log('PASS real Codex edits and saved date survive restart')
    } else await scriptedEdits(space, source, data)
    assert.deepEqual(differences, [], '启用前后页面截图不同')
  }
} catch (e) {
  if (page && !page.isClosed()) {
    console.error(
      (
        await page
          .locator('.project-home-shell')
          .first()
          .innerText({ timeout: 400 })
          .catch(() => '')
      ).slice(0, 320),
    )
    console.error(await s.app.evaluate(() => globalThis.guestErrors.slice(-15)))
    console.error(await guest('document.body.innerText.slice(0,300)').catch(() => ''))
    console.error(
      await page
        .locator('.personal-app-panel')
        .innerText({ timeout: 600 })
        .catch(() => ''),
    )
    console.error(
      await s.app.evaluate(({ webContents }) =>
        webContents.getAllWebContents().map((w) => w.getURL().split(':')[0]),
      ),
    )
  }
  throw e
} finally {
  try {
    await s?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
  assert(!existsSync(root))
  console.log('cleaned', root)
}
