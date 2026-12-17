import { join } from 'node:path'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'

export async function checkBusiness({ app, page, space, source, click, guest, waitGuest }) {
  const dir = join(space, '应用', 'space-views')
  const nav = page.locator('.activity-grid[aria-label="项目功能"]').first()
  const select = (name) => nav.getByRole('button', { name, exact: true }).click()
  const until = async (expr) => {
    for (let i = 0; i < 90; i++) {
      if (await guest(expr).catch(() => false)) return
      await page.waitForTimeout(120)
    }
    throw Error('Guest condition failed ' + expr)
  }
  await select('个性化')
  await writeFile(source, await readFile('resources/personal-app/template/App.tsx'))
  const changes = [
    [
      'DiarySyncView.tsx',
      'aria-label="我的空间同步"',
      'aria-label="我的空间同步" data-personal="同步"',
    ],
    [
      'PersonalDiaryHome.tsx',
      '<div className="diary-today">',
      '<div className="diary-today" data-personal="今天">',
    ],
    [
      'DiaryDayView.tsx',
      '<div className="diary-today">',
      '<div className="diary-today" data-personal="日记">',
    ],
    [
      'DiaryLongTermHome.tsx',
      '<h2>主页</h2>',
      '<h2 data-personal="主页">研究课题 · {list.length}</h2>',
    ],
    [
      'DiaryPlans.tsx',
      '<div className="diary-plan-layout">',
      '<div className="diary-plan-layout" data-personal="计划"><b>本期日记 {dated.length} 篇</b>',
    ],
    [
      'DiaryTasksView.tsx',
      '<div className="diary-tasks">',
      '<div className="diary-tasks" data-personal="定时整理"><b>任务数 {tasks.length}</b>',
    ],
    [
      'DiaryAffairsView.tsx',
      'aria-label={words.page}',
      'data-personal="事务" aria-label={words.page}',
    ],
    [
      'TechDailyDayView.tsx',
      'className="diary-today techdaily-day"',
      'data-personal="科技日报" className="diary-today techdaily-day"',
    ],
    [
      'DiaryLedgerView.tsx',
      '<h2>{kind.title}</h2>',
      '<h2 data-personal={kind.title}>我的{kind.title} · {kind.fields.length} 项</h2>',
    ],
  ]
  for (const [file, from, to] of changes) {
    const path = join(dir, file)
    const text = await readFile(path, 'utf8')
    assert(text.includes(from), from)
    await writeFile(path, text.replace(from, to))
  }
  await click('预览我的应用')
  await page.locator('.space-permission').waitFor({ timeout: 12000 })
  const confirm = page.getByRole('button', { name: '确认应用', exact: true })
  assert(await confirm.isDisabled())
  await until("document.querySelector('.tiptap')?.innerText.includes('示例日记')")
  assert.equal(
    await guest(
      "fetch('/records',{method:'POST',body:JSON.stringify({op:'list',path:''})}).then(r=>r.status)",
    ),
    403,
  )
  await page.locator('.space-permission input').check()
  await confirm.click()
  await until("document.querySelector('.tiptap')?.innerText.includes('启用后继续编辑')")
  const rpc = (body) =>
    guest(
      "fetch('/records',{method:'POST',body:JSON.stringify(" +
        JSON.stringify(body) +
        ')}).then(r=>r.status)',
    )
  for (const path of [
    '../secrets',
    '.git/config',
    '应用/App.tsx',
    '个人计划/../应用/App.tsx',
    '私人.md',
  ])
    assert.equal(await rpc({ op: 'read', path }), 400)
  assert.equal(await rpc({ op: 'terminal' }), 400)
  console.log('PASS sandbox preview, explicit permission, access boundaries')
  // Accept only the known fixture save in this isolated test. No project code can approve this.
  await app.evaluate(({ dialog }) => {
    const show = dialog.showMessageBox
    dialog.showMessageBox = async (win, options) => {
      dialog.showMessageBox = show
      const known =
        options.message === '个性化页面请求操作' &&
        options.detail.includes('空间日记补充') &&
        options.detail.includes('个人计划/')
      globalThis.spaceSaveConfirmed = known
      return { response: known ? 1 : 0, checkboxChecked: false }
    }
  })
  await guest(`(()=>{const field=document.querySelector('.tiptap')
    field.focus();const selection=getSelection();selection.selectAllChildren(field);selection.collapseToEnd()
    document.execCommand('insertParagraph');document.execCommand('insertText',false,'空间日记补充')})()`)
  await until("!!document.querySelector('.toolbar-save-action')")
  await guest("document.querySelector('.toolbar-save-action').click()")
  await until("!!document.querySelector('.toolbar-save-state')")
  assert(await app.evaluate(() => globalThis.spaceSaveConfirmed))
  console.log('PASS custom diary save after host confirmation')
  for (const name of [
    '今天',
    '主页',
    '日记',
    '计划',
    '事务',
    '科技日报',
    '定时整理',
    '健康',
    '饮食',
    '心理',
    '同步',
    '财务',
  ]) {
    await select(name)
    await until('!!document.querySelector(\'[data-personal="' + name + '"]\')')
    if (name === '计划')
      await until("document.querySelector('.tiptap')?.innerText.includes('空间计划测试')")
    if (name === '日记')
      await until("document.querySelector('.tiptap')?.innerText.includes('空间日记补充')")
    if (name === '主页') await waitGuest('研究课题')
    await page.waitForTimeout(250)
    const errors = await guest(
      "Array.from(document.querySelectorAll('[role=alert]')).map(n=>n.innerText)",
    )
    if (name === '饮食' && errors.length === 1) assert.match(errors[0], /^没有可用的本地 Agent/)
    else assert.deepEqual(errors, [], name)
    console.log('PASS local React', name)
  }
  await guest(`(()=>{const field=document.querySelector('.diary-ledger-add input[placeholder="花销"]')
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'138')
 field.dispatchEvent(new Event('input',{bubbles:true}))})()`)
  await guest("document.querySelector('.diary-ledger-add button').click()")
  await until("document.querySelector('.diary-ledger-add input[placeholder=花销]').value===''")
  assert.match(await readFile(join(space, '财务.md'), 'utf8'), /138/)
  await select('个性化')
  await click('切回默认')
  await select('财务')
  await page
    .locator('.diary-ledger')
    .getByText(/明细 · 共 1 条/)
    .click()
  await page.locator('.diary-ledger').getByText(/138/).first().waitFor()
  assert.match(await readFile(join(dir, 'DiaryLedgerView.tsx'), 'utf8'), /我的\{kind.title\}/)
  console.log('PASS ledger write and original page reads it, source retained')
}

// No script writes the source in this test. Only run with --business-codex.
export async function checkPageCodex({ page, space, click, guest, waitGuest, actionCodex }) {
  await click('个性化')
  await click('启用本地 Git')
  await click('开启个性化')
  await page.locator('.space-permission input').check()
  await click('确认应用')
  await page.locator('.space-permission').waitFor({ state: 'hidden' })
  await page.locator('.personal-diary-home').waitFor()
  await click('个性化')
  const file = actionCodex
    ? join(space, '应用', 'App.tsx')
    : join(space, '应用', 'space-views', 'DiaryLongTermHome.tsx')
  const before = await readFile(file, 'utf8')
  await sendSpaceEdit(
    page,
    click,
    (actionCodex
      ? "只编辑 应用/App.tsx，在原文件追加 export const actions = { '主页': Counter } 和 Counter 组件，保留 Space 和原有声明。"
      : '只编辑 应用/space-views/DiaryLongTermHome.tsx 一个文件。在主页 overview 的 h2 标题旁边') +
      '加一个 React 按钮，文字为“课题计数 0”，用 useState 保持数字，点击一次加一，文字变成“课题计数 1”。不要改别的文件，不要执行命令，不要读取资料，直接修改源码。',
  )
  const updated = await readFile(file, 'utf8')
  assert.notEqual(updated, before)
  if (actionCodex) assert.match(updated, /export const actions\s*=/)
  await click('个性化')
  await click('预览修改')
  await page.locator('.personal-app-actions').getByText('主页', { exact: true }).click()
  await waitGuest('课题计数 0')
  await page
    .locator('.space-permission')
    .filter({ hasText: actionCodex ? '新增控件 · 主页。' : '局部组件 · 主页。' })
    .waitFor()
  await page.locator('.space-permission input').check()
  await click('确认应用')
  await page.locator('.space-permission').waitFor({ state: 'hidden' })
  await page.locator('.personal-diary-home').waitFor()
  assert.equal(await guest('true'), null)
  await click('主页')
  await waitGuest('课题计数 0')
  await guest(
    "Array.from(document.querySelectorAll('button')).find(b=>b.innerText.includes('课题计数')).click()",
  )
  await waitGuest('课题计数 1')
  await checkOriginalHome({ page, space, guest })
  await click('同步')
  await page
    .getByLabel('我的空间同步')
    .getByRole('radio', { name: /使用已有仓库地址/ })
    .waitFor()
  assert.equal(await guest('true'), null)
  await click('今天')
  await page.locator('.personal-diary-home').waitFor()
  assert.equal(await guest('true'), null)
  console.log('PASS actual Codex changed homepage, counter works, native Today and sync retained')
}

export async function checkOriginalHome({ page, space, guest }) {
  const home = page.locator('.diary-long-term-home')
  await home.locator('.home-topbar .personal-action-slot').waitFor()
  assert.equal(
    await guest(
      "fetch('/records',{method:'POST',body:JSON.stringify({op:'list',path:''})}).then(r=>r.status)",
    ),
    403,
  )
  await home.getByLabel('长期计划名称').fill('课题计划')
  await home.getByRole('button', { name: '新建长期计划' }).click()
  const editor = home.locator('.plan-detail-editor[data-file="课题计划.md"] .tiptap')
  await editor.waitFor()
  await editor.click()
  await editor.press('Meta+ArrowDown')
  await editor.press('Enter')
  await page.keyboard.insertText('原编辑器保存验证')
  await editor.press('Meta+s')
  const path = join(space, '计划', '长期', '课题计划.md')
  for (let i = 0; i < 50 && !(await readFile(path, 'utf8')).includes('原编辑器保存验证'); i++)
    await page.waitForTimeout(100)
  assert.match(await readFile(path, 'utf8'), /原编辑器保存验证/)
  await home.locator('.back-home-btn').click()
  await home.locator('.plan-card').first().waitFor()
  console.log(
    'PASS sandbox toolbar cannot read records, original plan form and editor saved to disk',
  )
}

export async function sendSpaceEdit(page, click, request) {
  await click('让 AI 修改')
  const input = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
  const label = await page.locator('[data-agent-action="runtime"]:visible').last().innerText()
  assert.match(label, /Codex/)
  const prefix = await input.inputValue()
  assert.match(prefix, /应用\/README.md/)
  await input.fill(prefix + request)
  await page.evaluate(() => {
    const api = window.cclinkStudio.agent
    window.__businessCheck = { started: false, done: false }
    api.onStreamEvent((e) => {
      if (e.type === 'system' && e.subtype === 'init' && e.session_id)
        window.__businessCheck.started = true
    })
    api.onComplete(() => {
      window.__businessCheck.done = true
    })
    api.onError((e) => {
      window.__businessCheck.error = e.code || 'agent error'
    })
  })
  await page.locator('[data-agent-action="send"]:visible').last().click()
  console.log('Sent one isolated page edit through', label)
  for (let i = 0; i < 240; i++) {
    await page.waitForTimeout(1000)
    const state = await page.evaluate(() => window.__businessCheck)
    if (state.error) throw Error(state.error)
    if (state.done) {
      assert(state.started)
      break
    }
    if (await page.locator('.tool-confirmation-card:visible').count())
      throw Error('Codex needs approval')
    if (i === 239) throw Error('Timed out waiting for local Codex')
  }
}
