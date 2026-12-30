import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readdir, mkdtemp, realpath, rm, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { makeHome } from './diary-acceptance-lib.mjs'
process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-report-')))
console.log('Isolated reporting', root)
let session
try {
  session = await makeHome(root, 'reporting', {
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
 const text=prompt.includes('feature-B')?'完成 feature-B':'完成图文汇报验证'
 send({method:'session/update',params:{sessionId:'test',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
 send({id,result:{stopReason:'end_turn'}})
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
  async function openAt(session, path) {
    const settings = JSON.parse(await readFile(join(session.profile, 'settings.json'), 'utf8'))
    await writeFile(
      join(session.profile, 'settings.json'),
      JSON.stringify({ ...settings, lastWorkspacePath: path, recentWorkspacePaths: [path] }),
    )
    await writeFile(
      join(session.profile, 'workspace-state.json'),
      JSON.stringify({
        version: 2,
        workspaces: {},
        localWorkspaces: {
          smoke: {
            workspaceKey: path,
            workspacePath: path,
            ownerKey: null,
            updatedAt: Date.now(),
            storage: 'fallback',
            projectId: null,
          },
        },
      }),
    )
  }

  const bare = join(root, 'hub.git'),
    project = join(session.home, 'project'),
    remote = join(session.home, 'remote')
  const git = (cwd, ...args) =>
    execFileSync('git', ['-c', 'user.name=Smoke', '-c', 'user.email=s@example.invalid', ...args], {
      cwd,
      stdio: 'pipe',
    })
      .toString()
      .trim()
  git(root, 'init', '--bare', bare)
  for (const cwd of [project, remote]) {
    await mkdir(join(cwd, '.cclink-studio'), { recursive: true })
    await writeFile(
      join(cwd, '.cclink-studio', 'workspace-settings.json'),
      JSON.stringify({ version: 1, name: '示例项目', type: 'general' }),
    )
    git(cwd, 'init', '-b', 'main')
    await writeFile(
      join(cwd, 'screen.png'),
      await readFile('docs/design/project-daily-reporting-2026-12-30/preview-1-local-settings.png'),
    )
    git(cwd, 'add', '.')
    git(cwd, 'commit', '-m', '界面完成')
  }
  await openAt(session, project)
  const state = join(root, 'visibility')
  await writeFile(
    join(bin, 'gh'),
    `#!/bin/sh
v=$(cat "${state}")
if [ "$v" = offline ];then exit 1;fi
if [ "$1" = auth ];then exit 0;fi
if [ "$2" = user ];then exit 0;fi
if [ "$2" = repos/test/hub/contents/projects/registry.json ];then echo '{"projects":[{"id":"device","repo":"org/app"},{"id":"remote","repo":"org/remote"}]}';exit 0;fi
if [ "$1" = api ];then
 path=$(echo "$4" | cut -d '?' -f 1 | cut -d '/' -f 5-)
 id=$(echo "$path" | cut -d '/' -f 2)
 exec git -C "${bare}" show "report/$id:$path"
fi
echo "{\\"visibility\\":\\"$v\\",\\"viewerPermission\\":\\"WRITE\\"}"
`,
    { mode: 0o700 },
  )
  const actualGit = execFileSync('which', ['git']).toString().trim()
  await writeFile(
    join(bin, 'git'),
    `#!/bin/sh
exec "${actualGit}" -c "url.${bare}.insteadOf=https://github.com/test/hub.git" "$@"
`,
    { mode: 0o700 },
  )
  const gitconfig = join(root, 'gitconfig')
  await writeFile(gitconfig, '[url "' + bare + '"]\n insteadOf = https://github.com/test/hub.git\n')
  const env = {
    HOME: session.home,
    PATH: bin + ':' + process.env.PATH,
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_CONFIG_NOSYSTEM: '1',
    CODEX_HOME: join(root, 'codex'),
    GH_CONFIG_DIR: join(root, 'gh'),
    TMPDIR: root,
  }
  const launcher = join(session.home, 'launch.cjs')
  // Expose only the disposable process's runtime for substituting the absent remote transport.
  await writeFile(
    launcher,
    `const Module=require('node:module'),old=Module._extensions['.js'];
Module._extensions['.js']=function(m,p){
 if(p!==${JSON.stringify(resolve(process.env.DIARY_BUILD, 'main/index.js'))})return old(m,p)
 const text=require('fs').readFileSync(p,'utf8').replace(/function registerDailyReport\\(runtime, [^)]+\\) \\{/,s=>s+'globalThis.smokeRuntime=runtime;')
 return m._compile(text,p)
};\n` + (await readFile(launcher, 'utf8')),
  )
  async function launch() {
    const page = await session.launch(env)
    const dismiss = page.getByRole('button', { name: '关闭首次使用' })
    if (await dismiss.isVisible()) await dismiss.click()
    await page.getByRole('button', { name: '项目设置', exact: true }).last().click()
    await page.locator('.dr').waitFor()
    return page
  }
  let page = await launch()
  const card = () => page.locator('.dr')
  await card().getByLabel('私有汇报仓库').fill('test/public')
  await card().getByLabel('项目标识').fill('device')
  for (const [v, label] of [
    ['PUBLIC', '不是私有仓库'],
    ['offline', '去登录'],
    ['PRIVATE', '已开启'],
  ]) {
    if (v === 'offline') {
      assert(await card().getByRole('switch').isDisabled())
      await card().getByLabel('私有汇报仓库').fill('test/hub')
    }
    await writeFile(state, v)
    if (v === 'PRIVATE') {
      await card().getByLabel('项目标识').fill('unregistered')
      await card().getByRole('switch').click()
      await card().getByText('项目标识未登记', { exact: false }).waitFor()
      assert(!existsSync(join(project, '.cclink-studio/daily-report.json')))
      await card().getByLabel('项目标识').fill('device')
    }
    await card().getByRole('switch').click()
    await card().getByText(label, { exact: false }).waitFor()
  }
  assert(git(project, 'check-ignore', '.cclink-studio/daily-report.json'))
  await session.close()
  await rm(join(session.profile, 'daily-reporting'), { recursive: true, force: true })
  page = await launch()
  await card().getByText('由本机定时触发', { exact: true }).click()
  await card().getByText('立即汇报').click()
  await card().locator('button:enabled').filter({ hasText: '查看日报' }).waitFor({ timeout: 60000 })
  assert.match(git(bare, 'show', 'report/device:reports/device/latest.json'), /assets\//)
  const localBefore = JSON.parse(git(bare, 'show', 'report/device:reports/device/latest.json'))
  await writeFile(join(project, 'feature.ts'), 'export const featureB=true')
  git(project, 'add', 'feature.ts')
  git(project, 'commit', '-m', 'fix ipc contract parsing feature-B')
  await card().getByText('立即汇报').click()
  await card().getByText('查看日报').click({ timeout: 60000 })
  await page.locator('.project-hub .dr tbody tr[aria-selected=true]').waitFor()
  await card()
    .locator('article')
    .getByText(/完成 feature-B/)
    .or(card().locator('article').filter({ hasText: '完成 feature-B' }))
    .first()
    .waitFor()
  assert.match(await card().locator('article').innerText(), /完成图文汇报验证/)
  await card().locator('article img').waitFor()
  const localAfter = JSON.parse(git(bare, 'show', 'report/device:reports/device/latest.json'))
  assert.deepEqual(localAfter.images, localBefore.images)
  assert.notEqual(localAfter.headOid, localBefore.headOid)
  const remoteHead = git(remote, 'rev-parse', 'HEAD')
  await session.app.evaluate(
    (_electron, { remote, node }) => {
      const rt = globalThis.smokeRuntime,
        cc = rt.cclinkRemoteService
      rt.workspaceStateService.listOpenRemoteWorkspaces = () => [
        {
          kind: 'remote',
          path: remote,
          endpointId: 'smoke',
          workspaceId: 'remote',
          transport: 'cclink',
        },
      ]
      let reply = '',
        archived = false
      cc.connect = async () => ({ state: 'online' })
      cc.getStatus = async () => ({
        state: 'online',
        runtime: 'claude-code',
        capabilityProbe: { response: { model: 'smoke-claude' } },
        capabilities: { file: { create: true, delete: true } },
      })
      const fs = process.getBuiltinModule('fs')
      cc.createFile = async ({ path, content }) => {
        const source = process
          .getBuiltinModule('zlib')
          .gunzipSync(process.getBuiltinModule('buffer').Buffer.from(content, 'base64'))
          .toString()
        if (source.includes('test/hub') || source.includes('"projectId":"remote"'))
          throw Error('private configuration in cache')
        fs.writeFileSync(path, content, { flag: 'wx' })
        return { success: true }
      }
      cc.deleteFile = async ({ path }) => {
        fs.unlinkSync(path)
        return { success: true }
      }
      cc.readFile = async ({ path }) => ({
        success: true,
        file: {
          content: process.getBuiltinModule('fs').readFileSync(path, 'utf8'),
          complete: true,
        },
      })
      cc.createSession = async (_ref, _name, _cap, daily) => {
        if (!daily) throw Error()
        return { id: 'test' }
      }
      cc.sendAgentMessage = async (_ref, id, text, ...args) => {
        if (args.at(-1) !== true || Buffer.byteLength(text) > 8192) throw Error()
        const command = text.split('\n').at(-1)
        if (!command.startsWith('node -e " ') || !command.endsWith('"')) throw Error()
        const out = process
          .getBuiltinModule('child_process')
          .execFileSync(
            node,
            ['-e', 'process.getBuiltinModule=undefined;' + command.slice(9, -1)],
            { cwd: remote, encoding: 'utf8' },
          )
        if (out.startsWith('DRAFT')) {
          const [, dir, digest] = out.match(/^DRAFT (.+?) ([a-f0-9]{64}) /)
          const selection = JSON.parse(out.split('候选配图：').at(-1))
          fs.writeFileSync(dir + '/draft.md', '模拟远端汇报')
          fs.writeFileSync(dir + '/images.json', JSON.stringify(selection))
          const git = (...args) =>
            process
              .getBuiltinModule('child_process')
              .execFileSync(
                'git',
                ['-c', 'user.name=Smoke', '-c', 'user.email=test@example.invalid', ...args],
                { cwd: remote },
              )
          fs.writeFileSync(remote + '/during.txt', 'next run')
          git('add', 'during.txt')
          git('commit', '-m', 'late change')
          reply = process
            .getBuiltinModule('child_process')
            .execFileSync(
              node,
              ['-e', 'process.getBuiltinModule=undefined;' + command.slice(9, -1), digest],
              {
                cwd: remote,
                encoding: 'utf8',
              },
            )
          if (fs.existsSync(dir)) throw Error('temp not removed')
        } else reply = out
        return { success: true }
      }
      cc.listSessions = async () => [{ id: 'test', status: 'idle' }]
      cc.listMessages = () => [{ type: 'agentText', content: reply }]
      cc.setSessionArchived = () => {
        archived = true
      }
      globalThis.didArchive = () => archived
    },
    { remote, node: process.execPath },
  )
  const [unbound] = await page.evaluate(
    (path) =>
      window.cclinkStudio.dailyReport.command({
        action: 'read',
        ref: {
          kind: 'remote',
          path,
          endpointId: 'smoke',
          workspaceId: 'remote',
          transport: 'cclink',
        },
      }),
    remote,
  )
  assert.equal(unbound.config, undefined)
  assert.equal(unbound.error, undefined)
  const [result] = await page.evaluate(
    (path) =>
      window.cclinkStudio.dailyReport.command({
        action: 'bind',
        ref: {
          kind: 'remote',
          path,
          endpointId: 'smoke',
          workspaceId: 'remote',
          transport: 'cclink',
        },
        config: { version: 1, enabled: true, repo: 'test/hub', projectId: 'remote' },
      }),
    remote,
  )
  assert.equal(result.error, undefined)
  assert(await session.app.evaluate(() => globalThis.didArchive()))
  assert.equal(
    JSON.parse(await readFile(join(remote, '.cclink-studio/daily-report.json'))).projectId,
    'remote',
  )
  const [remoteRun] = await page.evaluate(
    (ref) => window.cclinkStudio.dailyReport.command({ action: 'run', ref }),
    result.ref,
  )
  assert.equal(remoteRun.status, '已汇报', remoteRun.error)
  const receipt = JSON.parse(git(bare, 'show', 'report/remote:reports/remote/latest.json'))
  assert.equal(receipt.headOid, remoteHead)
  assert.notEqual(receipt.headOid, git(remote, 'rev-parse', 'HEAD'))
  assert.equal(receipt.engine.model, 'smoke-claude')
  assert.equal(receipt.engine.harness, 'claude-code')
  assert.equal(receipt.images.length, 1)
  assert(
    !(await readdir(join(remote, '.cclink-studio'))).some((name) => name.startsWith('report-')),
  )
  assert.match(remoteRun.notice, /下次汇报/)
  assert.match(
    git(bare, 'show', 'report/remote:reports/remote/' + receipt.reportDate + '.md'),
    /模拟远端汇报/,
  )
  await session.app.evaluate(() => {
    const cc = globalThis.smokeRuntime.cclinkRemoteService
    const { sendAgentMessage, listMessages } = cc
    globalThis.restoreCC = () => Object.assign(cc, { sendAgentMessage, listMessages })
    cc.sendAgentMessage = async () => ({ success: true })
    cc.listMessages = () => [{ type: 'system', content: '采编测试失败，稍后重试' }]
  })
  const [failed] = await page.evaluate(
    (ref) => window.cclinkStudio.dailyReport.command({ action: 'run', ref }),
    result.ref,
  )
  assert.equal(failed.status, '失败')
  assert.equal(failed.sessionId, 'test')
  await page
    .locator('.dr tbody tr')
    .filter({ hasText: '采编测试失败' })
    .or(page.locator('.dr tbody tr').filter({ hasText: '远端汇报会话失败' }))
    .first()
    .click()
  await page.getByRole('button', { name: '查看执行会话' }).click()
  await page.locator('.dr article').filter({ hasText: '采编测试失败，稍后重试' }).waitFor()
  await page.locator('.dr tbody tr').filter({ hasText: '本机' }).first().click()
  await page.locator('.dr article img').waitFor()
  assert(
    await page
      .locator('.dr article img')
      .evaluate((img) => img.naturalWidth > 0 && img.naturalWidth <= 1600),
  )
  assert.match(await page.locator('.dr article').innerText(), /完成图文汇报验证/)
  await session.app.evaluate(() => {
    const cc = globalThis.smokeRuntime.cclinkRemoteService
    globalThis.liveStatus = cc.getStatus
    cc.getStatus = async () => ({ state: 'offline' })
  })
  const [paused] = await page.evaluate(
    ({ ref, config }) =>
      window.cclinkStudio.dailyReport.command({
        action: 'bind',
        ref,
        config: { ...config, enabled: false },
      }),
    result,
  )
  assert.equal(paused.owned, false)
  assert.equal(paused.config.enabled, false)
  await session.app.evaluate(() => {
    globalThis.restoreCC()
    globalThis.smokeRuntime.cclinkRemoteService.getStatus = globalThis.liveStatus
  })
  await session.app.evaluate(async () => {
    const svc = globalThis.smokeRuntime.dailyReportService
    svc.flow.onWake(Date.now() + 310000)
    await Promise.all([...svc.syncing.values()])
  })
  assert.equal(
    JSON.parse(await readFile(join(remote, '.cclink-studio/daily-report.json'))).enabled,
    false,
  )
  await session.app.evaluate(async () => {
    await globalThis.smokeRuntime.dailyReportService.catchUp()
  })
  await rm(join(remote, '.cclink-studio/daily-report.json'))
  await page.evaluate(
    (ref) => window.cclinkStudio.dailyReport.command({ action: 'read', ref }),
    result.ref,
  )

  await page.locator('.dr tbody tr').filter({ hasText: '配置已丢失' }).click()
  await page.locator('.dr article').filter({ hasText: '重新绑定' }).waitFor()
  console.log(
    'PASS binding, private-only, gh guidance, takeover, agent, branch, simulated CCLink, Hub preview',
  )
} catch (e) {
  if (session?.page && !session.page.isClosed())
    console.error((await session.page.locator('body').innerText()).slice(-1100))
  throw e
} finally {
  try {
    await session?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
    assert(!existsSync(root))
  }
}
