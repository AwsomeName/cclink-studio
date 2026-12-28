#!/usr/bin/env node
// Real local subscriptions. Only send synthetic markers in an isolated Studio workspace.
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir, symlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const liveGlm = process.argv.includes('--live-glm')
const ownOnly = process.argv.includes('--live-own')
const liveProfile = join(homedir(), 'Library/Application Support/CCLink Studio')
if (liveGlm || ownOnly)
  assert(
    !process.env.STUDIO_TEST_HOST_RUNTIME &&
      !process.argv.includes('--quota') &&
      !process.argv.includes('--fixture'),
  )
const root = await mkdtemp(join(homedir(), '.studio-agent-handoff-'))
const userData = join(root, 'user-data')
const workspace = join(root, 'workspace')
console.log('isolated fixture', root)
const hostRuntime = process.env.STUDIO_TEST_HOST_RUNTIME
const hostData = join(root, 'host')
const hostEnv = {
  ...process.env,
  HOME: root,
  CODEXHOST_DATA_DIR: hostData,
  CODEX_HOME: process.env.CODEX_HOME ?? join(homedir(), '.codex'),
  CODEXHOST_WEB_TOKEN: randomUUID(),
}
let host
const quota = process.argv.includes('--quota')
const fixture = quota || process.argv.includes('--fixture')
const machineId = randomUUID()
const remote = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  if (req.url?.startsWith('/api/ch/v1/')) {
    const { method, params } = JSON.parse(body)
    if (method === 'turn/start') remote.push(params.input)
    const result =
      method === 'thread/start'
        ? { thread: { id: 'mock-review', cwd: '/scratch' } }
        : method === 'turn/start'
          ? { turn: { id: 'mock-turn' } }
          : {
              configuration: { effectivePermissionModeId: ':read-only' },
              cursor: { epoch: 'e1', sequence: 2 },
              turnsPage: {
                data: remote.length
                  ? [
                      {
                        id: 'mock-turn',
                        status: 'completed',
                        items: [
                          { id: 'u', type: 'userMessage', content: remote[0] },
                          { id: 'm', type: 'agentMessage', text: 'REVIEW732' },
                        ],
                      },
                    ]
                  : [],
              },
            }
    return res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ result }))
  }
  if (!req.url?.startsWith('/v1/messages')) return res.writeHead(404).end()
  const glm =
    req.headers['x-api-key'] === 'studio-ui-test-key' ||
    req.headers.authorization === 'Bearer studio-ui-test-key'
  const marker = body.includes('PEAR7162') && body.includes('MINT549')
  if (marker) console.log('loopback', glm ? 'Studio API' : 'Claude', marker)
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const event = (type, data) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  event('message_start', {
    message: {
      id: 'msg_studio_ui',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: [],
      stop_reason: null,
      usage: { input_tokens: 1, output_tokens: 0 },
    },
  })
  event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  event('content_block_delta', {
    index: 0,
    delta: {
      type: 'text_delta',
      text: marker ? (glm ? 'API7162' : 'PEAR7162/MINT549') : 'MISSING',
    },
  })
  event('content_block_stop', { index: 0 })
  event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } })
  event('message_stop', {})
  res.end()
})

let app
try {
  await mkdir(userData)
  await mkdir(workspace)
  const config = {}
  if (liveGlm) {
    const { provider, apiFormat, apiBaseUrl, modelName } = JSON.parse(
      await readFile(join(liveProfile, 'settings.json'), 'utf8'),
    )
    assert(
      provider === 'glm' &&
        apiFormat === 'anthropic' &&
        apiBaseUrl.replace(/\/$/, '') === 'https://open.bigmodel.cn/api/anthropic' &&
        /^glm-[\w.-]+$/i.test(modelName),
      'Expected Studio GLM configuration',
    )
    const managed = join(
      liveProfile,
      'runtime-components/claude-runtime',
      process.platform + '-' + process.arch,
    )
    const version = (await readdir(managed))
      .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .at(-1)
    assert(version)
    Object.assign(config, {
      provider,
      apiFormat,
      apiBaseUrl,
      modelName,
      claudeRuntimeSource: 'custom',
      claudeCodePath: join(managed, version, 'claude'),
    })
    await mkdir(join(userData, 'credentials'), { mode: 0o700 })
    await symlink(
      join(liveProfile, 'credentials/credentials.json'),
      join(userData, 'credentials/credentials.json'),
    )
    console.log('Real Studio provider', provider, modelName, version)
  }
  if (fixture || hostRuntime) {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    let origin = 'http://127.0.0.1:' + server.address().port
    if (hostRuntime) {
      await new Promise((resolve) => server.close(resolve))
      host = spawn(
        process.execPath,
        [
          hostRuntime,
          '--host',
          '127.0.0.1',
          '--port',
          new URL(origin).port,
          '--ch-launcher',
          resolve(hostRuntime, '../../bin/codexhost'),
          '--ch-host-runtime',
          resolve(hostRuntime, '../host-runtime.mjs'),
          '--ch-node',
          process.execPath,
          '--ch-codex-home',
          hostEnv.CODEX_HOME,
          '--ch-data',
          hostData,
          '--data',
          join(hostData, 'web'),
          '--harness',
          'codex',
        ],
        { env: hostEnv, cwd: root, stdio: ['ignore', 'ignore', 'pipe'] },
      )
      let reason = ''
      host.stderr.on('data', (chunk) => {
        const line = String(chunk)
          .split('\n')
          .find((s) => s.includes('Error:'))
        if (line) reason = line.slice(0, 180).replaceAll(hostEnv.CODEXHOST_WEB_TOKEN, '[redacted]')
      })
      for (let n = 0; n < 80; n++) {
        if (host.exitCode !== null) throw Error('CodexHost exit ' + host.exitCode + ' ' + reason)
        if (
          await fetch(origin).then(
            () => true,
            () => false,
          )
        )
          break
        await delay(250)
      }
      console.log('disposable Host up')
    }
    await mkdir(join(userData, 'codexhost'))
    await writeFile(
      join(userData, 'codexhost', 'connections.json'),
      JSON.stringify({
        schemaVersion: 1,
        connections: [
          {
            id: machineId,
            name: 'Fixture Mac',
            origin,
            token: hostEnv.CODEXHOST_WEB_TOKEN,
            addedAt: Date.now(),
          },
        ],
      }),
      { mode: 0o600 },
    )
    if (fixture)
      Object.assign(config, {
        provider: 'glm',
        apiFormat: 'anthropic',
        apiBaseUrl: origin,
        modelName: 'glm-4-flash',
        claudeRuntimeSource: 'custom',
        claudeCodePath: process.env.STUDIO_TEST_CLAUDE_PATH,
      })
  }
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      ...config,
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace],
      componentSetupPageSeenVersion: 99,
      permissionMode: 'strict',
    }),
  )
  const env = { ...process.env, CCLINK_STUDIO_TEST_USER_DATA_PATH: userData }
  for (const key of Object.keys(env))
    if (/^(ELECTRON_|CLAUDECODE|CCLINK_STUDIO_EXPERIMENTAL_AGENT_BACKEND)/.test(key))
      delete env[key]
  if (fixture) {
    for (const key of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDE_)/.test(key)) delete env[key]
    await mkdir(join(root, 'claude'))
    Object.assign(env, {
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
      ANTHROPIC_BASE_URL: config.apiBaseUrl,
      ANTHROPIC_AUTH_TOKEN: 'fixture-only',
      ANTHROPIC_MODEL: 'claude-sonnet-4-6',
    })
  }
  if (quota) env.PATH = root + ':' + env.PATH
  if (quota) env.CODEX_HOME = root
  async function installLimit() {
    await writeFile(
      join(root, 'codex'),
      '#!' +
        process.execPath +
        '\n' +
        String.raw`
const emit=value=>console.log(JSON.stringify(value))
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line)
 if(id===undefined)return
 let result={}
 if(method==='account/read')result={account:{type:'chatgpt'},requiresOpenaiAuth:true}
 if(method==='config/read')result={config:{}}
 if(method==='thread/start'||method==='thread/resume')result={thread:{id:params.threadId||'mock-codex'},modelProvider:'openai',approvalPolicy:'untrusted',approvalsReviewer:'user',sandbox:{type:'readOnly',networkAccess:false,writableRoots:[]}}
 if(method==='mcpServerStatus/list')result={data:[{name:'cclink_studio',tools:{}}]}
 if(method==='turn/start'){
  emit({id,result:{turn:{id:'mock-turn'}}})
  setTimeout(()=>emit({method:'turn/completed',params:{threadId:params.threadId,turn:{id:'mock-turn',status:'failed',error:{message:'Simulated limit',codexErrorInfo:'usageLimitExceeded'}}}}),100)
  return
 }
 emit({id,result})
})
`,
      { mode: 0o700 },
    )
  }
  if (quota) await installLimit()
  if (process.argv.includes('--native-login')) {
    for (const key of Object.keys(env)) if (key.startsWith('ANTHROPIC_')) delete env[key]
  }
  let page, runtime, input
  async function openStudio() {
    app = await electron.launch({ args: [resolve('.')], env })
    page = await app.firstWindow()
    page.setDefaultTimeout(18000)
    await page.waitForSelector('.main-window')
    await page.evaluate(() => {
      const api = window.cclinkStudio.agent
      window.events = { runs: [], streams: [] }
      api.onRunStatus((e) => window.events.runs.push(e))
      api.onStreamEvent((e) => window.events.streams.push(e))
    })
    runtime = page.locator('[data-agent-action="runtime"]:visible').last()
    input = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
  }
  await openStudio()
  const menu = () => page.locator('.handoff')
  const action = (name) => menu().getByRole('button', { name, exact: true }).click()
  const slotButton = (name) =>
    menu()
      .locator('.handoff-row button')
      .filter({ has: page.getByText(name, { exact: true }) })
  const allowApi = async (useNow) => {
    await page.getByLabel(/允许使用当前 API/).check()
    await action(useNow ? '允许并切换' : '仅允许')
  }
  await app.evaluate(({ dialog }, ws) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [ws] })
  }, workspace)
  await page
    .getByRole('button', { name: '关闭首次使用' })
    .first()
    .click({ timeout: 4500 })
    .catch(() => {})
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page.locator('.wo-panel').waitFor({ state: 'hidden' })
  await page
    .locator('.app-topbar-agent-actions')
    .getByRole('button', { name: '新建项目会话', exact: true })
    .last()
    .click()
  let chat
  const hostSeed = 'PINE' + randomUUID().slice(0, 8).toUpperCase()
  if (hostRuntime)
    await turn('不要使用工具。记住本次代号 ' + hostSeed + '，只回复 ACK73。', 'ACK73', 'codex')
  if (fixture || hostRuntime) {
    await page.evaluate(
      async ({ machineId, fixture }) => {
        const api = window.cclinkStudio
        if (!(await api.codexHostWorkspace.setChatEnabled({ machineId, enabled: true })).success)
          throw Error('chat permission')
        if (fixture) await api.settings.setSecret('apiKey', 'studio-ui-test-key')
      },
      { machineId, fixture },
    )
    {
      await runtime.click()
      await page.getByRole('button', { name: /借用远端 Codex/ }).click()
      await page.getByLabel('远端主机', { exact: true }).selectOption(machineId)
      const material = page.getByLabel('发送材料', { exact: true })
      if (hostRuntime) {
        await page.getByRole('button', { name: '带入最近对话文字' }).click()
        const recent = await material.inputValue()
        assert(recent.includes(hostSeed) && recent.includes('ACK73'))
        assert(!recent.includes(workspace))
        await material.fill(
          '请根据这段聊天记录回答最后的问题。\n' +
            recent +
            '\n问题：原代号是什么？再生成一个 R 加六位随机数字的新代号。只输出「原代号/新代号」，不要调用工具。',
        )
      } else await material.fill('只发送这一句')
      assert.equal(remote.length, 0)
      await page.getByRole('button', { name: /确认发送至/ }).click()
      await page
        .getByText(
          hostRuntime
            ? /以下是评审意见|远端评审(已中断|失败)|重新查询，不会重发|未启动远端/
            : /以下是评审意见.*REVIEW732/s,
        )
        .first()
        .waitFor({ timeout: hostRuntime ? 65000 : 15000 })
        .catch(async (error) => {
          console.log((await page.locator('.agent-message:visible').allInnerTexts()).slice(-4))
          throw error
        })
      if (hostRuntime) {
        console.log(
          'UI handoff status',
          (await page.locator('.agent-message:visible').allInnerTexts()).slice(-3),
        )
        const sessions = JSON.parse(
          await readFile(join(userData, 'codexhost/sessions.json'), 'utf8'),
        ).sessions
        assert.equal(sessions.length, 1)
        const state = await page.evaluate(async (sessionId) => {
          const r = await window.cclinkStudio.codexHostWorkspace.readSession({
            sessionId,
            recent: true,
          })
          if (!r.success) return [{ state: r.error.code }]
          return r.value.turns.map((t) => ({
            state: t.state,
            images: t.items.find((x) => x.kind === 'user')?.images ?? 0,
            reason: t.interruptReason,
            items: t.items.map((item) => item.kind),
          }))
        }, sessions[0].id)
        console.log('Host readback', state)
        assert.equal(state[0]?.state, 'completed')
      }
      if (!hostRuntime) assert.deepEqual(remote, [[{ type: 'text', text: '只发送这一句' }]])
      console.log('PASS remote preview and reply, loopback Host')
    }
  }
  async function turn(text, expected, kind) {
    await page.evaluate(() => {
      window.events.runs = []
      window.events.streams = []
    })
    const start = Date.now()
    console.log('starting', kind)
    await input.fill(text)
    await page.locator('[data-agent-action="send"]:visible').last().click()
    await page
      .waitForFunction(() => window.events.runs.some((x) => x.completedAt), null, {
        timeout: 110000,
      })
      .catch(async (error) => {
        const progress = await page.evaluate(() => ({
          states: window.events.runs.map((r) => r.status),
          events: [...new Set(window.events.streams.map((e) => [e.type, e.subtype].join('/')))],
        }))
        console.log('timeout', progress)
        throw error
      })
    const result = await page.evaluate(
      ({ expected, kind }) => {
        const { runs, streams } = window.events
        const final = runs.find((x) => x.completedAt)
        return {
          id: final.conversationId,
          status: final.status,
          code: final.errorCode,
          detail: final.errorMessage?.slice(0, 180),
          marker: JSON.stringify(streams).includes(expected),
          binding: streams.some((e) => e.runtimeBinding?.kind === kind),
        }
      },
      { expected, kind },
    )
    const answer = page.locator('.agent-message.assistant:visible').last()
    if (result.status === 'succeeded') {
      await page
        .waitForFunction(
          (x) =>
            Array.from(document.querySelectorAll('.agent-message.assistant'))
              .at(-1)
              ?.textContent?.includes(x),
          expected,
          { timeout: 3000 },
        )
        .catch(() => {})
      const visible = await answer.innerText()
      result.marker = visible.includes(expected)
      if (hostRuntime) console.log('observed local answer', visible.slice(-180))
    }
    console.log(kind, Date.now() - start, result)
    chat ??= result.id
    assert.equal(result.id, chat)
    assert.equal(result.status, 'succeeded')
    assert(result.marker && result.binding)
    return answer.innerText()
  }
  async function pick(name, label) {
    await runtime.click()
    await slotButton(name).click()
    if (label === 'GLM') await allowApi(true)
    await page.waitForFunction(
      (label) =>
        [...document.querySelectorAll('[data-agent-action="runtime"]')].some(
          (x) => x.offsetWidth && x.textContent.includes(label),
        ),
      label,
      { timeout: 25000 },
    )
  }
  if (liveGlm || ownOnly) {
    const seed = 'JADE' + randomUUID().slice(0, 7).toUpperCase()
    if (!ownOnly)
      await turn('禁止使用工具。记住首个代号 ' + seed + '，只回复 ACK73。', 'ACK73', 'codex')
    await pick(liveGlm ? 'GLM' : '本机 Claude', liveGlm ? 'GLM' : '本机 Claude')
    const answer = await turn(
      ownOnly
        ? '请不要调用工具，只回复 PING642。'
        : '不要使用工具。请从先前的用户消息找到首个代号，并自行新建一个以 R 开头后面跟六位随机数字的代号。只输出首个代号、斜杠、新代号。',
      ownOnly ? 'PING642' : seed,
      liveGlm ? 'claude-code' : 'claude-local',
    )
    if (liveGlm) {
      const pair = answer.match(new RegExp(seed + '/R[0-9]{6}'))?.[0]
      assert(pair, 'GLM did not return both markers')
      console.log('verified GLM response', pair)
      await pick('Codex', 'Codex')
      await turn(
        '不要使用工具。逐字复述上一位助手刚刚返回的两个代号和分隔符，只输出那一行。',
        pair,
        'codex',
      )
      console.log('PASS real round trip through Studio API')
    }
  } else if (hostRuntime) {
    const review = await page
      .locator('.agent-message:visible')
      .filter({ hasText: '以下是评审意见' })
      .last()
      .innerText()
    console.log('observed review', hostSeed, review.slice(-180))
    const pair = review.match(new RegExp(hostSeed + '/R[0-9]{6}'))?.[0]
    assert(pair, 'Host did not return the original marker and a new one')
    console.log('verified remote pair', pair)
    await turn(
      '不使用工具。请逐字复述最后一次远端回复中的完整一行，保留全部后缀和分隔符。只输出那一行。',
      pair,
      'codex',
    )
    console.log('PASS real CodexHost round trip', pair)
  } else if (quota) {
    await runtime.click()
    assert.equal(await menu().locator('.handoff-sort, .agent-runtime-card, input').count(), 0)
    assert.match(await menu().locator('.handoff-row button.selected').innerText(), /Codex/)
    const bounds = await menu().evaluate((el) => [el.offsetWidth, el.offsetHeight, el.scrollWidth])
    assert(bounds[0] <= 368 && bounds[1] < 460 && bounds[2] <= bounds[0])
    const capture = async (name) => {
      if (process.env.STUDIO_HANDOFF_SCREENSHOTS) {
        await page.locator('.agent-runtime-menu').screenshot({
          path: join(process.env.STUDIO_HANDOFF_SCREENSHOTS, name + '.png'),
        })
      }
    }
    assert(!(await menu().innerText()).includes('CodexHost'))
    await capture('studio')
    // Electron often has no Playwright viewport override. Check the actual render size.
    const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    await page.setViewportSize({ width: 320, height: 480 })
    await page.waitForFunction(() => {
      const el = document.querySelector('.handoff-body')
      const box = document.querySelector('.agent-runtime-menu')?.getBoundingClientRect()
      return (
        innerWidth === 320 &&
        innerHeight === 480 &&
        box &&
        box.left >= 0 &&
        box.top >= 0 &&
        box.right <= innerWidth &&
        box.bottom <= innerHeight &&
        el &&
        el.scrollWidth <= el.clientWidth &&
        el.scrollHeight <= el.clientHeight
      )
    })
    console.log('PASS 320 × 480 runtime menu fits the viewport without scrolling')
    await page.setViewportSize(size)
    const sentBeforePreview = remote.length
    await action('用其他连接新建会话')
    await menu().locator('.handoff-review').waitFor()
    await action('返回算力位')
    await menu()
      .getByRole('button', { name: /借用远端 Codex/ })
      .click()
    await page.getByLabel('远端主机', { exact: true }).selectOption(machineId)
    await page.getByLabel('发送材料', { exact: true }).fill('只预览，不发送')
    await page.keyboard.press('Escape')
    assert.equal(remote.length, sentBeforePreview)
    await action('额度与设置')
    await capture('details')
    await menu()
      .getByRole('button', { name: /检测本机 Codex/ })
      .waitFor()
    await page.keyboard.press('Escape')
    await menu()
      .getByRole('button', { name: /自动接手/ })
      .click()
    await capture('rules')
    await page.getByLabel(/额度耗尽后按顺序自动接手/).check()
    await action('返回算力位')
    await slotButton('GLM').click()
    await capture('permission')
    assert(await menu().getByRole('button', { name: '允许并切换' }).isDisabled())
    await allowApi(false)
    assert((await runtime.innerText()).includes('Codex'))
    assert(await menu().getByRole('button', { name: '上移 Codex' }).isDisabled())
    const rows = menu().locator('.sortable-row')
    await rows
      .first()
      .locator('.drag-handle')
      .dragTo(rows.nth(1), { targetPosition: { x: 12, y: 28 } })
    await menu().locator('[data-slot="claude-local"] .default-tag').waitFor()
    await capture('sort')
    await action('上移 Codex')
    await menu().locator('[data-slot="codex"] .default-tag').waitFor()
    for (const position of [3, 2]) {
      await action('上移 GLM')
      await menu()
        .locator('[data-slot="claude-code"]:nth-child(' + position + ')')
        .waitFor()
    }
    assert.match(await menu().locator('.row-main.selected').innerText(), /Codex/)
    await page.keyboard.press('Escape')
    await input.fill('不要使用工具。请记住 PEAR7162 和 MINT549。')
    await page.locator('[data-agent-action="send"]:visible').last().click()
    await page.waitForFunction(() => window.events.runs.some((x) => x.completedAt))
    const first = await page.evaluate(() => window.events.runs.find((x) => x.completedAt))
    console.log('simulated failure', first.errorCode)
    assert.equal(first.errorCode, 'quota_exhausted')
    {
      await page
        .waitForFunction(
          () => window.events.runs.some((x) => x.completedAt && x.status === 'succeeded'),
          null,
          { timeout: 30000 },
        )
        .catch(async (error) => {
          console.log((await page.locator('.agent-message:visible').allInnerTexts()).slice(-4))
          throw error
        })
      const completed = await page.evaluate(() => window.events.runs.filter((x) => x.completedAt))
      assert.equal(completed.length, 2)
      assert.equal(completed[1].conversationId, first.conversationId)
      assert.notEqual(completed[1].runId, first.runId)
      await page
        .getByText(/API7162/)
        .first()
        .waitFor()
      assert.equal(await page.locator('.agent-message.user:visible').count(), 1)
      console.log('PASS reordered Codex → Studio API on hard quota, prompt appears once')
      await input.fill('切换后保留这条草稿')
      await pick('Codex', 'Codex')
      assert.equal(await input.inputValue(), '切换后保留这条草稿')
      assert.equal(await page.locator('.agent-message.user:visible').count(), 1)
      assert.equal(
        await page.evaluate(() => window.events.runs.filter((r) => r.completedAt).length),
        2,
      )
      console.log('PASS one-click switch back to local Codex without sending')
    }
  } else {
    await turn('不要使用工具。请记住代号 PEAR7162，只回复 OK7162。', 'OK7162', 'codex')
    await pick('本机 Claude', '本机 Claude')
    await turn(
      '不要使用工具。只回复上条用户请求中的代号，随后加上 /MINT549。',
      'PEAR7162',
      'claude-local',
    )
    if (fixture) {
      await pick('GLM', 'GLM')
      await turn('仅核对原始代号，返回接口结果。', 'API7162', 'claude-code')
    }
    await pick('Codex', 'Codex')
    await turn(
      '不要使用工具。回复最早的代号和此前要求附加的英文数字，按原顺序用斜杠拼接。',
      'PEAR7162/MINT549',
      'codex',
    )
    console.log(
      fixture
        ? 'PASS: same conversation, Codex → Claude → GLM → Codex'
        : 'PASS: same conversation, Codex → Claude → Codex',
    )
  }
} finally {
  if (app) await closeStudio(app)
  if (host) {
    host.kill()
    await Promise.race([new Promise((resolve) => host.once('exit', resolve)), delay(3000)])
    if (host.exitCode === null && !host.signalCode) host.kill('SIGKILL')
    spawnSync('codexhost', ['host', 'stop'], { env: hostEnv, stdio: 'ignore', timeout: 10000 })
  }
  server.closeAllConnections()
  server.close()
  await rm(root, { recursive: true, force: true })
}

async function closeStudio(instance) {
  const timer = setTimeout(() => instance.process().kill('SIGKILL'), 8000)
  try {
    await instance.close().catch(() => instance.process().kill())
  } finally {
    clearTimeout(timer)
  }
}
