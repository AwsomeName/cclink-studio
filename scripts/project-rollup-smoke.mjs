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
 const text=JSON.stringify(data.markdown?{markdown:data.markdown+'\\n\\n## 重排样例\\n'}:{target:null,text:'隔离样本验证进展'})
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
  await button('更新依据').click()
  assert.equal(await page.getByRole('switch', { name: /默认关闭/ }).isChecked(), false)
  await button('‹ 返回正文').click()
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
  await button('更多').click()
  await page.getByRole('menuitem', { name: '刷新汇总资料' }).click()
  await button('收到 1 份新汇报 · 手动补录').waitFor()
  assert.equal(
    await readFile(path, 'utf8').then((text) => text.includes('隔离样本验证进展')),
    false,
  )
  await button('更新依据').click()
  await button('立即增量整理').click()
  await doc().locator('.ru-strip').getByRole('button', { name: '取消运行' }).waitFor()
  await page.locator('.ru-sources').waitFor({ state: 'hidden' })
  await page.locator('.ru-pending').waitFor({ timeout: 30000 })
  const before = await readFile(path, 'utf8')
  assert.ok(before.includes('手写计划') && !before.includes('隔离样本验证进展'))
  assert.match(await page.locator('.ru-strip').innerText(), /本机 agy.*gemini-test/)
  await session.close()
  page = await start()
  await button('更新依据').click()
  await button('返回正文核对').click()
  await button('按插入块查看').click()
  await page.locator('.ru-diff').getByText('隔离样本验证进展').waitFor()
  await button('逐行对比 (Diff)').click()
  await button('基于最新正文安全应用').click()
  await page.locator('.ru-pending').waitFor({ state: 'hidden' })
  await doc()
    .locator('.tiptap')
    .getByText(/隔离样本验证进展/)
    .first()
    .waitFor()
  await doc().locator('.tiptap table img').first().waitFor()
  await edit('补充计划')
  await page.waitForFunction(() => document.body.innerText.includes('补充计划'))
  await session.close()
  const saved = await readFile(path, 'utf8')
  assert.match(saved, /\.\.\/\.\.\/assets\/[a-f0-9]{64}\.png/)
  assert.match(saved, /report\/device/)
  assert.match(saved, /补充计划/)
  page = await start()
  await button('按规则重写').click()
  await page
    .locator('.ru-diff')
    .getByText(/重排样例/)
    .waitFor()
  assert.equal(await readFile(path, 'utf8'), saved)
  await session.close()
  page = await start()
  await page
    .locator('.ru-diff')
    .getByText(/重排样例/)
    .waitFor()
  assert.equal(await readFile(path, 'utf8'), saved)
  await button('基于最新正文安全应用').click()
  await page.locator('.ru-pending').waitFor({ state: 'hidden' })
  assert.match(await readFile(path, 'utf8'), /重排样例/)
  console.log(
    'PASS rollup, ACP attribution, restart, apply, image round trip and confirmed rewrite',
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
