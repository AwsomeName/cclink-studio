import { strict as assert } from 'node:assert'
import { join, basename } from 'node:path'
import { mkdtemp, realpath, rm, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
import { selectCapability } from './sidebar-entry-lib.mjs'
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-rollup-')))
console.log('Isolated rollup', root)
let session
try {
  session = await makeHome(root, 'rollup', {
    background: true,
    browserAutomationMode: 'legacy-cdp',
  })
  const bin = join(session.home, '.local/bin')
  await mkdir(bin, { recursive: true })
  // Exercise the normal executable discovery, ACP handshake, text turn and model event.
  await writeFile(
    join(bin, 'agy'),
    `#!${process.execPath}
const send=data=>console.log(JSON.stringify({jsonrpc:'2.0',...data}))
if(process.argv[2]==='--version')console.log('1.5.18')
else if(process.argv[2]==='models')console.log('gemini-test  Test model')
else if(process.argv[2]==='acp')require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {method,id,params}=JSON.parse(line)
 if(method==='initialize')send({id,result:{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.18'},agentCapabilities:{loadSession:true,sessionCapabilities:{resume:{}}},authMethods:[]}})
 if(method==='session/new'){
 if(params.mcpServers.length)process.exit(2)
 send({id,result:{sessionId:'test',models:{currentModelId:'gemini-test',availableModels:[{modelId:'gemini-test',name:'Test'}]}}})
 }
 if(method==='session/prompt'){
 const prompt=params.prompt.find(x=>x.type==='text').text
 const data=JSON.parse(prompt.trim().split('\\n').at(-1))
 const text=JSON.stringify(data.markdown?{markdown:data.markdown+'\\n\\n## 重排样例\\n'}:/看不出方向/.test(data.body)?{entries:[{target:null,group:null,title:'待定方向',text:'方向未定'}]}:{entries:[{target:data.items[0].key,text:'隔离样本验证进展',plan:'继续实测'},{target:null,group:data.groups[0],title:'新增样例',text:'新事项进展',plan:'安排装配'}]})
 setTimeout(()=>{
 send({method:'session/update',params:{sessionId:'test',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
 send({id,result:{stopReason:'end_turn'}})
 },500)
 }
})`,
    { mode: 0o700 },
  )
  const settings = join(session.profile, 'settings.json')
  await writeFile(
    settings,
    JSON.stringify({
      ...JSON.parse(await readFile(settings)),
      runtimeOrders: { local: ['agy', 'codex', 'claude-code', 'claude-local'] },
    }),
  )
  const hub = join(root, 'hub')
  await mkdir(join(hub, 'projects'), { recursive: true })
  await writeFile(
    join(hub, 'projects/registry.json'),
    JSON.stringify({
      projects: [{ id: 'device', scope: '测试项目', state: 'active', repo: null }],
    }),
  )
  const start = async (first = false) => {
    const page = await session.launch({
      HOME: session.home,
      PATH: bin + ':' + process.env.PATH,
      CODEX_HOME: join(root, 'codex'),
      GH_CONFIG_DIR: join(root, 'gh'),
    })
    const dismiss = page.getByRole('button', { name: '关闭首次使用' })
    if (await dismiss.isVisible()) await dismiss.click()
    await page.locator('.project-strip-spaces button').nth(2).click()
    if (first) {
      await session.pickDirectory(hub)
      await page.locator('.project-hub').getByText('选择汇总目录').click()
      await page.locator('.hub-card').first().waitFor()
    }
    await selectCapability(page, '项目')
    await page.locator('.pj-doc:visible .tiptap table').first().waitFor()
    await page.locator('.ru-strip:visible').waitFor()
    return page
  }
  let page = await start(true)
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const doc = () => page.locator('.pj-doc:visible')
  const path = await doc().getAttribute('data-document')
  const date = basename(path, '.md')
  const dir = join(hub, 'reports/device')
  await mkdir(join(dir, 'assets', date.slice(0, 7)), { recursive: true })
  const image = 'assets/' + date.slice(0, 7) + '/a.png'
  await writeFile(
    join(dir, image),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR2QAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  await writeFile(join(dir, date + '.md'), '实测完成 ![图](' + image + ')')
  assert.equal(await page.getByRole('switch', { name: /自动更新/ }).isChecked(), false)
  await button('规则').click()
  await doc().locator('.tiptap').first().click()
  await page.keyboard.insertText('只依据实测')
  await button('内容').click()
  assert.equal(await page.locator('.ru-pending').count(), 0)
  const edit = async (value) => {
    await doc().locator('tbody td').last().click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(value)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
    // A visible edit can still be in flight when Electron closes and persists drafts.
    await doc().getByTitle('所有更改均已保存').first().waitFor({ state: 'attached' })
    assert.ok((await readFile(path, 'utf8')).includes(value))
  }
  await edit('手写计划')
  const status = (text) => page.locator('.ru-status:visible', { hasText: text }).waitFor()
  const shot = async (name) => {
    if (!process.env.ROLLUP_SHOTS) return
    await mkdir(process.env.ROLLUP_SHOTS, { recursive: true })
    await page.screenshot({ path: join(process.env.ROLLUP_SHOTS, name + '.png') })
  }
  // Reopening the page discovers the report without touching the document.
  await session.close()
  page = await start()
  await button('更新汇总 · 1 份新汇报').waitFor()
  await shot('1-before')
  const before = await readFile(path, 'utf8')
  assert.ok(before.includes('手写计划') && !before.includes('隔离样本验证进展'))
  // One click writes, even though the document was edited by hand today.
  await button('更新汇总 · 1 份新汇报').click()
  await button('取消').waitFor()
  await status('个项目写入')
  const written = await readFile(path, 'utf8')
  assert.match(written, /隔离样本验证进展（report\/device）/)
  assert.match(written, /\| 新增样例 \| .*新事项进展.*\| 安排装配（来源：device） \|/)
  assert.match(written, /手写计划/)
  assert.match(written, /\.\.\/\.\.\/assets\/[a-f0-9]{64}\.png/)
  assert.ok(!written.includes('待归类'))
  await doc().locator('.tiptap table img').first().waitFor()
  await button('查看改动').click()
  await page.locator('.ru-changes').getByText('新增样例').waitFor()
  await page.waitForTimeout(2700)
  assert.ok(
    await doc()
      .getByRole('button', { name: '更多', exact: true })
      .evaluate((el) => {
        const bar = el.closest('.editor-toolbar').getBoundingClientRect()
        return el.getBoundingClientRect().right <= bar.right
      }),
  )
  await shot('2-changes')
  await button('加入计划').click()
  await button('已加入计划').waitFor()
  assert.match(await readFile(path, 'utf8'), /手写计划<br>继续实测/)
  // Undo survives a restart and keeps what was typed after the update.
  await session.close()
  page = await start()
  await page.locator('.ru-status:visible').waitFor()
  await doc().locator('.tiptap h2').first().click()
  await page.keyboard.press('End')
  await page.keyboard.insertText('（更新后补写）')
  await button('撤销').click()
  await status('已撤销本次写入')
  const undone = await readFile(path, 'utf8')
  assert.equal(undone.replace('（更新后补写）', ''), before)
  assert.notEqual(undone, before)
  await doc().locator('.tiptap').getByText('新增样例').waitFor({ state: 'detached' })
  await button('更新汇总 · 1 份新汇报').click()
  await status('个项目写入')
  // Unchanged blob: explicit replay still runs, and only confirmation replaces the write.
  const replay = async () => {
    await button('更多').click()
    await page.getByRole('menuitem', { name: '重新汇总今日汇报' }).click()
    await page.locator('.ru-pending').getByText('重新汇总今日汇报 · 确认对比').waitFor()
  }
  const original = await readFile(path, 'utf8')
  await replay()
  await page.locator('.ru-pending').getByRole('button', { name: '取消', exact: true }).click()
  await page.locator('.ru-pending').waitFor({ state: 'hidden' })
  assert.equal(await readFile(path, 'utf8'), original)
  await replay()
  await button('确认写入').click()
  await status('已重新汇总')
  assert.equal((await readFile(path, 'utf8')).split('隔离样本验证进展').length, 2)
  // A report nobody can place asks for a group once.
  await writeFile(join(dir, date + '.md'), '看不出方向')
  await button('更新汇总').click()
  const pick = page.locator('.ru-undecided:visible')
  await pick.waitFor()
  await shot('3-group')
  await pick.getByLabel('分组', { exact: true }).selectOption({ index: 1 })
  await pick.getByRole('button', { name: '写入', exact: true }).click()
  await pick.waitFor({ state: 'detached' })
  assert.match(await readFile(path, 'utf8'), /\| 待定方向 \| .*方向未定/)
  // Rearranging is only a preview until it is confirmed, also across a restart.
  const saved = await readFile(path, 'utf8')
  const rearrange = async () => {
    await button('更多').click()
    await page.getByRole('menuitem', { name: '按规则重写（重排全文）' }).click()
    await page
      .locator('.ru-diff')
      .getByText(/重排样例/)
      .waitFor()
  }
  await rearrange()
  await shot('4-rearrange')
  await page.locator('.ru-pending').getByRole('button', { name: '取消', exact: true }).click()
  await page.locator('.ru-pending').waitFor({ state: 'hidden' })
  assert.equal(await readFile(path, 'utf8'), saved)
  await rearrange()
  await session.close()
  page = await start()
  await page.locator('.ru-pending').waitFor()
  assert.equal(await readFile(path, 'utf8'), saved)
  await button('确认替换正文').click()
  await page.locator('.ru-pending').waitFor({ state: 'hidden' })
  assert.match(await readFile(path, 'utf8'), /重排样例/)
  console.log(
    'PASS one-click update, plan advice, undo after restart, group choice and confirmed rearrange',
  )
} catch (e) {
  if (session?.page && !session.page.isClosed())
    console.error((await session.page.locator('body').innerText()).slice(0, 1600))
  throw e
} finally {
  try {
    await session?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
