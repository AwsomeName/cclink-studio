import { sendSpaceEdit } from './space-business-check.mjs'
// Called by personal-app-smoke.mjs --real-codex only. This code never writes app source or records.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

export async function checkCodexEdits({ page, source, data, click, waitGuest, guest, add }) {
  const ask = async (round, task) => {
    const before = await readFile(source, 'utf8')
    const original = await readFile(data, 'utf8')
    await click('个性化')
    await sendSpaceEdit(page, click, task + ' 本轮仅改应用/App.tsx。')
    assert.notEqual(await readFile(source, 'utf8'), before)
    assert.equal(await readFile(data, 'utf8'), original)
    console.log('PASS dedicated Codex edit', round)
  }
  await add('陈同学')
  await ask(
    1,
    '把标题“学生管理”改成“研究组名册”，在表单外加两个切换按钮“学生”和“总览”，默认显示学生页并保留原有表单和列表。总览页显示“学生总数”及人数。',
  )
  await page.getByRole('tab', { name: '项目首页' }).first().click()
  await waitGuest('学生管理')
  await click('个性化')
  await click('预览修改')
  await waitGuest('研究组名册')
  assert.equal(await guest("document.body.innerText.includes('陈同学')"), false)
  await click('确认应用')
  await page.locator('.space-confirm').waitFor({ state: 'hidden' })
  await page.getByRole('tab', { name: '项目首页' }).first().click()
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
  await ask(
    2,
    '在刚才的名册里，给名单中的每一位学生增加始终可见的“毕业日期”日期输入框，选好日期就自动保存，重新打开还可以查看和修改，保留原有记录和导航。',
  )
  await click('预览修改')
  await waitGuest('研究组名册')
  await click('确认应用')
  await page.locator('.space-confirm').waitFor({ state: 'hidden' })
  await page.getByRole('tab', { name: '项目首页' }).first().click()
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
