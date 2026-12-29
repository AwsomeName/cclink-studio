// Run with node scripts/cclink-pairing-smoke.mjs. Build and fixtures live under one isolated root.
import assert from 'node:assert/strict'
import { _electron } from 'playwright-core'
import electron from 'electron'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'
const { build } = createRequire(createRequire(import.meta.url).resolve('vite'))('esbuild')

await mkdir('.cache', { recursive: true })
const root = await mkdtemp(resolve('.cache/pairing-smoke-'))
console.log('Isolated pairing check:', root)

const requests = []
let agents = []
const setup = 'CC-ABCDEFGHJKLMNPQR'
const cloud = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const input = JSON.parse(body)
  requests.push(input)
  const send = (data) => res.end(JSON.stringify({ code: 'OK', data }))
  switch (input.type) {
    case 'desktopSendSmsCode':
      return send({})
    case 'desktopRefresh':
    case 'desktopLoginByPhone':
      return send({
        user: { id: 'fixture', imUserId: 'fixture', phone: '13800000001' },
        session: { accessToken: 'demo-access', refreshToken: 'demo-refresh', expiresIn: 3600 },
        im: { userId: 'demo-client', userSig: 'demo-sig', sdkAppId: 123 },
      })
    case 'generateSetupCode':
      return send({ setup_code: setup, tcb_env: 'demo', expires_in: 120 })
    case 'getPairedAgents':
      return send({ agents })
    default:
      return res.end(JSON.stringify({ code: 'UNKNOWN_REQUEST' }))
  }
})
// Assemble the production settings section, picker, preload and remote service in isolation.
// Stand-ins cover only the external services, the Agent and the unrelated quota board.
let app
try {
  const bundle = (file, options) =>
    build({
      bundle: true,
      outfile: join(root, file),
      logLevel: 'silent',
      ...options,
    })
  await bundle('preload.cjs', {
    entryPoints: ['src/preload/index.ts'],
    platform: 'browser',
    format: 'cjs',
    define: { 'process.env.NODE_ENV': '"production"' },
    external: ['electron'],
  })
  await bundle('main.cjs', {
    platform: 'node',
    packages: 'external',
    define: { 'import.meta.url': 'fixtureUrl' },
    banner: { js: "const fixtureUrl=require('node:url').pathToFileURL(__filename).href;" },
    stdin: {
      resolveDir: resolve('.'),
      contents: `
      import {app, BrowserWindow, ipcMain} from 'electron'
      import {pathToFileURL} from 'node:url'
      import {join} from 'node:path'
      import {createTrustedRendererGuard} from './src/main/ipc/trusted-renderer-guard'
      import {CclinkRemoteService} from './src/main/cclink-remote/cclink-remote-service'
      import {CclinkAuthService} from './src/main/cclink-remote/auth-service'
      import {TimTransport} from './src/main/cclink-remote/tim-transport'
      import {registerCclinkRemoteIpc} from './src/main/cclink-remote/cclink-remote-ipc'
      app.setPath('userData',__dirname)
      app.whenReady().then(()=>{
        const win = new BrowserWindow({show:false, webPreferences:{preload:join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}})
        const url=pathToFileURL(join(__dirname,'index.html')).href
        const base=process.env.FIXTURE_URL
        const auth=new CclinkAuthService(base,__dirname)
        auth.initialize()
        let receive
        const service=new CclinkRemoteService(auth,base,undefined,()=>new TimTransport({
          onStatus:()=>()=>{},onCustomMessage:fn=>{receive=fn;return ()=>{}},
          async login(){}, async logout(){},
          async sendCustomMessage(from,payload){
            const q=JSON.parse(payload)
            let reply
            if(q.cc_type==='server_meta_request')reply={cc_type:'server_meta',agent_id:from,hostname:'Mac mini',os:'macOS'}
            if(q.cc_type==='file_tree_request')reply={cc_type:'file_tree_response',path:'/sample',items:[{name:'Fixture folder',type:'directory'}],workspace_id:'fixture-workspace'}
            if(reply)receive({from,payload:JSON.stringify({...q,...reply})})
          }
        }))
        registerCclinkRemoteIpc(win,service,createTrustedRendererGuard(win,url))
        ipcMain.handle('compute-slots:get-board',()=>({success:true,value:{nodes:[]}}))
        ipcMain.handle('compute-slots:discover-local-codexhost',()=>({success:true,value:null}))
        const status={supported:true,enabled:true,phase:'unpaired',agentId:null}
        ipcMain.handle('cclink-agent-host:getStatus',()=>status)
        ipcMain.handle('cclink-agent-host:pair',(_,code)=>{
          if(code==='CC-RETRY@demo'){
            status.phase='waiting'
            status.detail='暂时无法核验 Agent 授权，稍后自动重试'
            return {success:false, error:status.detail, status}
          }
          const success=code===${JSON.stringify(setup + '@demo')}
          if(success) status.phase='starting'
          return {success, status}
        })
        globalThis.agentPhase=phase=>{
          status.phase=phase
          status.detail=null
          if(phase==='online') status.agentId='fixture-local-agent'
        }
        win.webContents.on('preload-error',(_event,_file,error)=>{globalThis.preloadError=error.message})
        win.loadURL(url)
      })
    `,
    },
  })
  await bundle('renderer.js', {
    platform: 'browser',
    jsx: 'automatic',
    alias: { '@shared': resolve('src/shared') },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' },
    stdin: {
      loader: 'tsx',
      resolveDir: resolve('src/renderer/src'),
      contents: `
      import {createRoot} from 'react-dom/client'
      import {RemoteDevicesSection} from './components/settings/RemoteDevicesSection'
      import {WorkspaceOpenSurface} from './features/workspace-open/WorkspaceOpenSurface'
      createRoot(document.getElementById('root')).render(<><RemoteDevicesSection service="cclink" onOpenQuota={()=>{}}/><WorkspaceOpenSurface anchorRef={{current:null}}/></>)
    `,
    },
  })
  await writeFile(
    join(root, 'index.html'),
    '<html><head><meta charset="UTF-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>',
  )
  cloud.listen(0, 'localhost')
  await once(cloud, 'listening')
  app = await _electron.launch({
    executablePath: electron,
    args: [join(root, 'main.cjs')],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      HOME: root,
      FIXTURE_URL: 'http://localhost:' + cloud.address().port,
    },
    timeout: 60000,
  })
  const p = await app.firstWindow()
  p.setDefaultTimeout(20000)
  p.on('pageerror', (err) => console.error('Renderer failure:', err.message))
  await p.waitForLoadState()
  const preloadError = await app.evaluate(() => globalThis.preloadError)
  if (preloadError) throw new Error(preloadError)
  await p.getByRole('button', { name: '允许访问本机', exact: true }).click()
  await p.getByRole('button', { name: '输入配对码', exact: true }).click()
  await p.getByLabel('配对码', { exact: true }).fill('CC-RETRY@demo')
  await p.getByRole('button', { name: '确认配对并授权' }).click()
  await p.getByText(/暂时无法核验 Agent 授权/).waitFor()
  await app.evaluate(() => globalThis.agentPhase('online'))
  await p.getByRole('status').filter({ hasText: '已连接，已配对设备' }).waitFor()
  assert.equal(await p.getByText(/暂时无法核验 Agent 授权/).count(), 0)
  await p.getByLabel('配对码', { exact: true }).fill(setup + '@demo')
  await p.getByRole('button', { name: '确认配对并授权' }).click()
  await p.getByRole('status').filter({ hasText: '正在连接…' }).waitFor()
  assert.equal(await p.getByText(/已配对。请回到发码设备/).count(), 0)
  await app.evaluate(() => globalThis.agentPhase('online'))
  await p.getByText(/已配对。请回到发码设备/).waitFor()
  await app.evaluate(() => globalThis.agentPhase('waiting'))
  await p.getByRole('status').filter({ hasText: '暂时未连接' }).waitFor()
  assert.equal(await p.getByText(/已配对。请回到发码设备/).count(), 0)
  await p.getByRole('button', { name: '输入配对码', exact: true }).click()
  assert.equal(await p.getByLabel('配对码', { exact: true }).inputValue(), '')
  const d = p.locator('dialog.cc-pair')
  await p.getByRole('button', { name: '我连接的主机', exact: true }).click()
  await p.getByRole('button', { name: '＋ 配对新主机', exact: true }).click()
  assert.equal(await d.getByRole('tab').count(), 0)
  await d.getByLabel('手机号').fill('13800000001')
  await d.getByText('获取验证码').click()
  await d.getByText(/秒后重发/).waitFor()
  await d.getByLabel('短信验证码').fill('123456')
  await d.getByText('登录并连接远程服务', { exact: true }).click()
  const issue = d.getByRole('button', { name: '生成配对码' })
  await issue.waitFor()
  assert.ok(!requests.some((x) => x.type === 'generateSetupCode'))
  await issue.click()
  await d.getByText(setup + '@demo', { exact: true }).waitFor()
  assert.equal(requests.filter((x) => x.type === 'generateSetupCode').length, 1)
  const check = d.getByText('检查配对结果', { exact: true })
  await check.click()
  await d.getByText(/暂未发现新增主机/).waitFor()
  agents = [
    { agent_id: 'agent-1', hostname: 'Mac mini', current_device_paired: true, status: 'offline' },
  ]
  await check.click()
  await d.getByText('Mac mini', { exact: true }).waitFor()
  assert.equal(await d.locator('code').count(), 0)
  const browse = d.getByRole('button', { name: '打开远程项目' })
  assert.ok(await browse.isDisabled())
  agents[0].status = 'online'
  await d.getByText('刷新状态').click()
  await browse.click()
  await p.getByText('Fixture folder', { exact: true }).waitFor()
  await p.getByText('返回设备', { exact: true }).click()
  const picker = p.locator('.workspace-open-remote-step')
  await picker.getByRole('button', { name: '＋ 添加 CCLink 主机' }).click()
  await d.getByText('Mac mini', { exact: true }).waitFor()
  await p.keyboard.press('Escape')
  await d.waitFor({ state: 'detached' })
  await picker.getByText('已配对设备', { exact: true }).waitFor()
  assert.equal(requests.filter((x) => x.type === 'generateSetupCode').length, 1)
  console.log(
    'PASS Electron pairing entry, consent, code, freshness, offline, directory and picker',
  )
} catch (e) {
  console.error(e.message.slice(0, 1300))
  const p = app?.windows()[0]
  if (p)
    console.error(
      await p
        .locator('body')
        .innerText({ timeout: 2000 })
        .catch(() => ''),
    )
  process.exitCode = 1
} finally {
  try {
    await app?.close()
  } finally {
    cloud.closeAllConnections()
    cloud.close()
    await rm(root, { recursive: true, force: true })
  }
}
