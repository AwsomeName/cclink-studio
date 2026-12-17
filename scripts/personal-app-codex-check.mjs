// Called by personal-app-smoke.mjs --real-codex only. This code never writes app source or records.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

export async function checkCodexEdits({ page, source, data, click, waitGuest, guest, add }) {
  const input = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
  const runtime = page.locator('[data-agent-action="runtime"]:visible').last()
  const label = await runtime.innerText()
  assert.match(label, /Codex/, 'Expected local Codex as the active runtime')
  console.log('Runtime', label)
  await runtime.click()
  await page.getByRole('button', { name: /Codex（默认）/ }).waitFor()
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const api = window.cclinkStudio.agent
    api.onStreamEvent((e) => {
      const state = window.__personalCheck
      if (!state) return
      if (e.type === 'system' && e.subtype === 'init' && e.session_id) state.init = true
      state.count++
      if (e.event?.type === 'text-delta') state.text += e.event.text
      for (const name of JSON.stringify(e).match(
        /editor_read|editor_write|apply_patch|exec_command/g,
      ) || [])
        if (!state.tools.includes(name)) state.tools.push(name)
    })
    api.onError((e) => {
      if (window.__personalCheck) window.__personalCheck.error = [e.code, e.message?.slice(0, 260)]
    })
    api.onComplete(() => {
      if (window.__personalCheck) window.__personalCheck.done = true
    })
  })
  const hash = async () =>
    createHash('sha256')
      .update(await readFile(source))
      .digest('hex')
      .slice(0, 12)
  const ask = async (round, task) => {
    const before = await hash()
    const original = await readFile(data, 'utf8')
    const prefix = await input.inputValue()
    assert.match(prefix, /应用\/README.md/)
    await input.fill(
      prefix +
        task +
        ' 本轮仅改应用/App.tsx，直接修改文件，不要运行命令、安装依赖或读取资料。完成后简单说改了什么。',
    )
    await page.evaluate(() => {
      window.__personalCheck = { count: 0, init: false, done: false, tools: [], text: '' }
    })
    await page.locator('[data-agent-action="send"]:visible').last().click()
    console.log('Submitted via Studio composer', round, before)
    for (let i = 0; i < 300; i++) {
      await page.waitForTimeout(1000)
      const state = await page.evaluate(() => window.__personalCheck)
      if (i % 20 === 0 || state.error || state.done)
        console.log(
          round,
          state.count,
          state.init,
          state.tools,
          state.error || '',
          state.text.slice(-185),
        )
      if (state.error) throw Error('Studio Agent error')
      if (state.done) {
        assert(state.init, 'Agent session did not initialize')
        const after = await hash()
        assert.notEqual(before, after, 'Codex did not change App.tsx')
        assert.equal(await readFile(data, 'utf8'), original)
        console.log('PASS Codex edit', round, after, 'data unchanged')
        return
      }
      const card = page.locator('.tool-confirmation-card:visible').last()
      if (await card.isVisible())
        throw Error('Approval requested: ' + (await card.innerText()).slice(0, 300))
    }
    throw Error('Timed out waiting for Codex')
  }
  await add('陈同学')
  await ask(
    1,
    '把标题“学生管理”改成“研究组名册”，在表单外加两个切换按钮“学生”和“总览”，默认显示学生页并保留原有表单和列表。总览页显示“学生总数”及人数。',
  )
  await waitGuest('学生管理')
  await click('预览修改')
  await waitGuest('研究组名册')
  assert.equal(await guest("document.body.innerText.includes('陈同学')"), false)
  await click('确认应用')
  await waitGuest('陈同学')
  await guest(
    "Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()==='总览').click()",
  )
  await waitGuest('学生总数')
  assert.match(await guest('document.body.innerText'), /1/)
  await guest(
    "Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()==='学生').click()",
  )
  await waitGuest('陈同学')
  console.log('PASS navigation and old student')
  await click('让 AI 修改')
  await ask(
    2,
    '在刚才的名册里，给名单中的每一位学生增加始终可见的“毕业日期”日期输入框，选好日期就自动保存，重新打开还可以查看和修改，保留原有记录和导航。',
  )
  await click('预览修改')
  await waitGuest('研究组名册')
  await click('确认应用')
  await waitGuest('陈同学')
  await guest(`(()=>{
    const field=document.querySelector('input[type=date]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'2028-07-01')
    field.dispatchEvent(new Event('input',{bubbles:true}))
    field.dispatchEvent(new Event('change',{bubbles:true}))
    field.blur()
  })()`)
  for (let i = 0; i < 50; i++) {
    const saved = JSON.parse(await readFile(data, 'utf8')).data.students
    if (
      saved.length === 1 &&
      saved[0].name === '陈同学' &&
      Object.values(saved[0]).includes('2028-07-01')
    ) {
      console.log('PASS date saved on original student')
      return
    }
    await page.waitForTimeout(150)
  }
  throw Error('Date was not saved')
}
