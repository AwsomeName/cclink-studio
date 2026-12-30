// Point LOCAL_APP_FIXTURE at a trusted checkout with installed dependencies and a production build.
// Only the system job lookup is simulated. No real launch agents, data directories or .env files.
import { openProjectApps, selectHosting, selectCapability } from './sidebar-entry-lib.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import {
  readdir,
  mkdtemp,
  realpath,
  symlink,
  mkdir,
  writeFile,
  cp,
  rm,
  readFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { makeHome } from './diary-acceptance-lib.mjs'

// --navigation uses an isolated local HTML page to check tab ownership without a business login.
const navigationOnly = process.argv.includes('--navigation')
const fixture = process.env.LOCAL_APP_FIXTURE
assert(
  (navigationOnly || fixture) && process.platform === 'darwin',
  'Set LOCAL_APP_FIXTURE to a prepared local checkout on macOS',
)
const root = await realpath(await mkdtemp(join(tmpdir(), 'registered-app-')))
console.log('Isolated root', root)
let child, studio, web
const checkout = join(root, 'deployment')
const project = join(root, 'home', 'projects', 'project')
const label = 'org.example.test-local-' + randomUUID()
const repo = 'example/operations'
const password = randomUUID()
const git = (cwd, ...args) =>
  execFileSync(
    '/usr/bin/git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=Demo',
      '-c',
      'user.email=demo@example.invalid',
      ...args,
    ],
    { cwd, env: { HOME: root, GIT_CONFIG_NOSYSTEM: '1' } },
  )
const hash = async (file) =>
  createHash('sha256')
    .update(await readFile(join(checkout, file)))
    .digest('hex')
async function run() {
  const build = resolve(process.env.DIARY_BUILD || 'out')
  await cp(build, join(root, 'out'), { recursive: true, dereference: true })
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
  process.env.DIARY_BUILD = join(root, 'out')
  for (const folder of [checkout, project]) {
    await mkdir(folder, { recursive: true })
    git(folder, 'init', '--initial-branch=main', '--quiet')
    git(folder, 'remote', 'add', 'origin', 'https://github.com/' + repo + '.git')
    await writeFile(join(folder, 'STUDIO_HOME.md'), '# Local demo\n\nIntegration test\n')
    git(folder, 'add', 'STUDIO_HOME.md')
    git(folder, 'commit', '-qm', 'test')
  }
  if (navigationOnly) {
    await mkdir(join(checkout, 'frontend/dist'), { recursive: true })
    await writeFile(
      join(checkout, 'frontend/dist/index.html'),
      '<!doctype html><meta charset="utf-8"><h1>Local frontend</h1>',
    )
    await writeFile(
      join(checkout, 'server.js'),
      `
      const html = require('node:fs').readFileSync('frontend/dist/index.html')
      require('node:http').createServer((req,res) => {
        res.setHeader('Content-Type','text/html; charset=utf-8')
        res.end(html)
      }).listen(Number(process.env.PORT),'127.0.0.1',()=>console.log('127.0.0.1:'+process.env.PORT))
    `,
    )
  } else {
    for (const file of [
      'server.js',
      'db.js',
      'package.json',
      'frontend/dist',
      'services',
      'routes',
    ]) {
      await cp(join(fixture, file), join(checkout, file), { recursive: true })
    }
    await symlink(join(fixture, 'node_modules'), join(checkout, 'node_modules'), 'dir')
  }
  const probe = createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  child = spawn(process.execPath, [join(checkout, 'server.js'), '--production'], {
    cwd: checkout,
    env: {
      HOME: root,
      PATH: '/usr/bin:/bin',
      PORT: String(port),
      ADMIN_PASSWORD: password,
      ADMIN_ENCRYPTION_KEY: randomUUID().replaceAll('-', '').repeat(2),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stderr.on('data', (s) => console.error('fixture', String(s).slice(0, 200)))
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('Fixture did not listen')), 10000)
    child.stdout.on('data', (s) => {
      if (String(s).includes('127.0.0.1:')) {
        clearTimeout(timeout)
        resolve()
      }
    })
    child.once('exit', () => {
      clearTimeout(timeout)
      reject(Error('Fixture stopped'))
    })
  })
  studio = await makeHome(root, 'home', {
    launchTimeout: 120000,
    browserAutomationMode: 'legacy-cdp',
  })
  const jobs = join(studio.home, 'Library', 'LaunchAgents')
  await mkdir(jobs, { recursive: true })
  await writeFile(
    join(jobs, label + '.plist'),
    JSON.stringify({
      Label: label,
      WorkingDirectory: checkout,
      ProgramArguments: [process.execPath, join(checkout, 'server.js'), '--production'],
    }),
    { mode: 0o600 },
  )
  const registration = {
    repository: repo,
    name: '本机管理后台',
    version: '0.1.0',
    port,
    label,
    directory: checkout,
    server: await hash('server.js'),
    frontend: await hash('frontend/dist/index.html'),
  }
  await writeFile(
    join(studio.profile, 'registered-application.json'),
    JSON.stringify(registration),
    { mode: 0o600 },
  )
  const launcher = join(studio.home, 'launch.cjs')
  const original = await readFile(launcher, 'utf8')
  const setup = `const cp=require('node:child_process'), real=cp.execFile
 const execute=(file,args,...other)=> {
    if(file==='/bin/launchctl'&&args.join(' ')==='list'){
      const callback=other.at(-1)
      process.nextTick(()=>callback(null,'${child.pid}\\t0\\t${label}\\n',''))
      return {}
    }
    return real(file,args,...other)
 }
 execute[require('node:util').promisify.custom]=async (...args)=>new Promise((res,rej)=>execute(...args,(err,stdout,stderr)=>err?rej(err):res({stdout,stderr})))
 cp.execFile=execute
 require('node:module').syncBuiltinESMExports()
 `
  await writeFile(launcher, setup + original)
  const page = await studio.launch({
    HOME: studio.home,
    CFFIXED_USER_HOME: studio.home,
    CODEX_HOME: join(root, 'codex'),
    CCLINK_STUDIO_PACKAGED_SMOKE: '1',
  })
  page.setDefaultTimeout(45000)
  console.log('Studio ready')
  page.on('pageerror', (e) => console.error('renderer', e.message.slice(0, 140)))
  const close = page.getByRole('button', { name: '关闭首次使用' }).first()
  if (await close.isVisible()) await close.click()
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  await click('新建或打开项目')
  await studio.pickDirectory(project)
  await page.locator('.wo-panel').getByRole('button', { name: '打开文件夹' }).first().click()
  await page.locator('.wo-panel').waitFor({ state: 'hidden' })
  await selectHosting(page, 'frontend')
  await page.locator('.hosting-landing').getByText('新建 HTML').waitFor()
  assert.doesNotMatch(
    await page.locator('.hosting-sidebar').innerText(),
    /本机管理后台|项目自定义应用|原版管理端|发版测试清单/,
  )
  const openRegistered = async () => {
    await openProjectApps(page)
    await page
      .locator('.project-apps')
      .getByRole('button', { name: '本机管理后台', exact: true })
      .click()
  }
  await selectHosting(page, 'local', '本机管理后台')
  await page.locator('.hosting-page article').filter({ hasText: '系统管理 · 仅连接' }).waitFor()
  assert.equal(await page.locator('.hosting-page').getByText('停止', { exact: true }).count(), 0)
  await openRegistered()
  console.log('Registered application visible')
  await click('返回应用')
  await page.locator('.project-apps').waitFor()
  await openRegistered()
  await click('确认并检查')
  await page.waitForSelector('.registered-ready,.registered-application [role=alert]')
  const problem = page.locator('.registered-application [role=alert]')
  if (await problem.count()) throw Error(await problem.textContent())
  await click('连接并打开')
  console.log('PASS confirmation, OS process and deployment checks')
  const waitFor = async (fn) => {
    for (let i = 0; i < 350; i++) {
      if (await fn()) return
      await page.waitForTimeout(100)
    }
    throw Error('Timed out')
  }
  await waitFor(
    () =>
      (web = studio.app
        .context()
        .pages()
        .find((p) => p.url().startsWith('https://studio-local-'))),
  )
  web.setDefaultTimeout(25000)
  if (navigationOnly) {
    await web.getByText('Local frontend').waitFor()
    await selectCapability(page, '默认能力')
    await page.locator('.workspace-home-frame').waitFor()
    assert.equal(await page.locator('.registered-application').count(), 0)
    await openRegistered()
    await page.locator('.hosting-page').waitFor({ state: 'hidden' })
    assert.equal(
      studio.app
        .context()
        .pages()
        .filter((p) => p.url().startsWith('https://studio-local-')).length,
      1,
    )
    await selectHosting(page, 'local', '本机管理后台')
    await page
      .locator('.hosting-page')
      .getByText(/系统管理 · 仅连接/)
      .waitFor()
    assert.doesNotMatch(
      await page.locator('.hosting-page').innerText(),
      /添加前端|停止管理端|启动服务/,
    )
    console.log('PASS original frontend, tab reuse, project home and connection-only service')
    return
  }
  await web.locator('input[type=password]').waitFor()
  await web.locator('#operator').fill('demo')
  await web.locator('input[type=password]').fill(password)
  await web.locator('button[type=submit]').click()
  await web.getByText('发版测试', { exact: true }).first().click()
  await web.getByText('新增测试项', { exact: true }).first().click()
  const modal = web.locator('.ant-modal:visible').last()
  await modal.locator('#title').fill('Demo check')
  await modal.locator('.ant-modal-footer .ant-btn-primary').click()
  await modal.waitFor({ state: 'hidden' })
  await web.getByText('新批次', { exact: true }).click()
  await modal.locator('#name').fill('Studio acceptance')
  await modal.locator('.ant-modal-footer .ant-btn-primary').click()
  const note = web.getByPlaceholder('描述 / bug').first()
  await note.fill('Persist from Studio')
  await note.blur()
  const api = async (path, options) => {
    const r = await fetch('http://127.0.0.1:' + port + '/api/' + path, options)
    assert(r.ok)
    return r.json()
  }
  const login = await api('auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operator: 'independent', password }),
  })
  const headers = { authorization: 'Bearer ' + login.token }
  const runs = await api('tests/runs', { headers })
  assert.equal(runs[0].name, 'Studio acceptance')
  await waitFor(async () =>
    (await api('tests/runs/' + runs[0].id + '/results', { headers })).some(
      (row) => row.note === 'Persist from Studio',
    ),
  )
  console.log('PASS original login, add item, batch, note and independent readback')
  await selectCapability(page, '默认能力')
  await openProjectApps(page)
  const hosting = page.locator('.project-apps')
  const backend = page.locator('.hosting-page')
  await hosting.getByText('新建自定义应用', { exact: true }).click()
  await hosting.getByLabel('前端名称').fill('运营看板')
  await hosting.getByLabel('设为默认应用').check()
  await hosting.getByText('创建并预览').click()
  await page.locator('.hosting-preview .personal-guest-slot').waitFor()
  await waitFor(async () =>
    studio.app
      .context()
      .pages()
      .some((p) => p.url().startsWith('studio-personal://')),
  )
  const guest = studio.app
    .context()
    .pages()
    .find((p) => p.url().startsWith('studio-personal://'))
  await guest.getByText('运营看板', { exact: true }).waitFor()
  const dir = join(project, '应用', '前端')
  const [frontendId] = await readdir(dir)
  assert.match(await readFile(join(dir, frontendId, 'App.tsx'), 'utf8'), /运营看板/)
  await click('专用 Agent')
  await page
    .locator('.space-agent')
    .getByText(/运营看板/)
    .waitFor()
  await selectCapability(page, '默认能力')
  await page.getByRole('button', { name: '打开应用', exact: true }).first().click()
  await page.locator('.hosting-preview').waitFor()
  assert.equal(
    studio.app
      .context()
      .pages()
      .filter((p) => p.url().startsWith('studio-personal://')).length,
    1,
  )
  await selectHosting(page, 'local', '本机管理后台')
  await backend.getByRole('heading', { name: '本机管理后台', exact: true }).waitFor()
  assert.equal(await backend.getByText('新建自定义应用').count(), 0)
  await openProjectApps(page)
  await hosting.getByText('新建自定义应用', { exact: true }).click()
  await hosting.getByLabel('前端名称').fill('版本看板')
  await hosting.getByText('创建并预览').click()
  await page.locator('.hosting-preview').getByText('版本看板', { exact: true }).waitFor()
  const other = () =>
    studio.app
      .context()
      .pages()
      .find((p) => p !== guest && p.url().startsWith('studio-personal://'))
  await waitFor(() => !!other())
  await other().getByText('版本看板', { exact: true }).waitFor()
  assert.notEqual(new URL(other().url()).host, new URL(guest.url()).host)
  assert.equal((await readdir(dir)).length, 2)
  await click('专用 Agent')
  await page
    .locator('.space-agent')
    .getByText(/版本看板/)
    .waitFor()
  assert.equal(
    await page
      .locator('.space-agent')
      .getByText(/运营看板/)
      .count(),
    0,
  )
  await selectCapability(page, '默认能力')
  await page.getByRole('button', { name: '打开应用', exact: true }).first().click()
  await page.locator('.hosting-preview').getByText('运营看板', { exact: true }).waitFor()
  console.log('PASS separate frontend origins, scoped panels and unchanged default')
  if (process.env.HOSTING_SHOTS) {
    await openProjectApps(page)
    await hosting.getByText('运营看板', { exact: true }).waitFor()
    await page.screenshot({ path: join(process.env.HOSTING_SHOTS, 'hosting-live.png') })
  }
  console.log('PASS isolated React frontend, Git source, scoped agent entry and default app')
  await openRegistered()
  assert.equal(await note.inputValue(), 'Persist from Studio')
  assert.equal(
    studio.app
      .context()
      .pages()
      .filter((p) => p.url().startsWith('https://studio-local-')).length,
    1,
  )
  await web.reload()
  await waitFor(async () => (await note.inputValue()) === 'Persist from Studio')
  await web.getByText('退出', { exact: true }).click()
  await web.locator('input[type=password]').waitFor()
  console.log('PASS tab reuse, reload persistence and logout')
  await writeFile(join(checkout, 'server.js'), '// changed registration')
  await web.reload()
  await web.getByText(/后台连接已失效/).waitFor()
  console.log('PASS changed server blocked before next request')
  const secondProject = join(root, 'home', 'projects', 'separate')
  await mkdir(secondProject)
  await click('新建或打开项目')
  await studio.pickDirectory(secondProject)
  await page.locator('.wo-panel').getByRole('button', { name: '打开文件夹' }).first().click()
  await page.locator('.wo-panel').waitFor({ state: 'hidden' })
  await selectHosting(page, 'local')
  await backend.getByRole('heading', { name: '后台任务', exact: true }).waitFor()
  assert.doesNotMatch(
    await page.locator('.hosting-sidebar').innerText(),
    /本机管理后台|运营看板|版本看板/,
  )
  await selectHosting(page, 'frontend')
  await page.locator('.hosting-landing').getByText('新建 HTML', { exact: true }).waitFor()
  assert.doesNotMatch(
    await page.locator('.hosting-sidebar').innerText(),
    /本机管理后台|运营看板|版本看板/,
  )
  await waitFor(
    () =>
      !studio.app
        .context()
        .pages()
        .some((p) => p.url().startsWith('studio-personal://')),
  )
  console.log('PASS second project has independent catalog and no stale views')
}
try {
  await run()
} catch (e) {
  if (studio?.page)
    console.log(
      'Isolated Studio:',
      await studio.page
        .locator('body')
        .innerText({ timeout: 2000 })
        .then((s) => s.slice(-760))
        .catch(() => '<closed>'),
    )
  if (web)
    console.log(
      'Synthetic view:',
      await web
        .locator('body')
        .innerText({ timeout: 1000 })
        .then((s) => s.slice(0, 200))
        .catch(() => 'unavailable'),
    )
  throw e
} finally {
  try {
    await studio?.close()
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }
    await rm(root, { recursive: true, force: true })
  }
}
