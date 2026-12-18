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
const remoteLimit = process.argv.includes('--remote-limit')
if (remoteLimit) assert(process.argv.includes('--quota') && !process.env.STUDIO_TEST_HOST_RUNTIME)
const hostQuota = process.argv.includes('--host-quota')
const testImages = process.argv.includes('--images')
if (testImages) assert(hostQuota || (process.argv.includes('--quota') && !remoteLimit))
if (hostQuota)
  assert(
    process.env.STUDIO_TEST_HOST_RUNTIME &&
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
                        ...(remoteLimit
                          ? {
                              status: 'failed',
                              error: { codexErrorInfo: 'usageLimitExceeded', message: 'mock' },
                              items: [{ id: 'u', type: 'userMessage', content: remote[0] }],
                            }
                          : {
                              status: 'completed',
                              items: [
                                { id: 'u', type: 'userMessage', content: remote[0] },
                                { id: 'm', type: 'agentMessage', text: 'REVIEW732' },
                              ],
                            }),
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
    const origin = 'http://127.0.0.1:' + server.address().port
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
  if (quota || hostQuota) env.PATH = root + ':' + env.PATH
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
  // Only the pixels contain the answers. The bottom rows are never requested until the final turn.
  const codes = Array.from({ length: 3 }, () =>
    Array.from({ length: 2 }, () =>
      String(100000 + (parseInt(randomUUID().slice(0, 8), 16) % 900000)),
    ),
  )
  async function attach(index) {
    const data = await page.evaluate((rows) => {
      const canvas = document.createElement('canvas')
      canvas.width = 760
      canvas.height = 360
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, 760, 360)
      ctx.font = 'bold 116px Menlo'
      ctx.textAlign = 'center'
      ctx.fillStyle = '#0035af'
      ctx.fillText(rows[0], 380, 134)
      ctx.fillStyle = '#ac1000'
      ctx.fillText(rows[1], 380, 307)
      return canvas.toDataURL().split(',')[1]
    }, codes[index])
    const name = 'card-' + index + '.png'
    await page
      .locator('.agent-composer-toolbar:visible input[type=file]')
      .last()
      .setInputFiles({
        name,
        mimeType: 'image/png',
        buffer: Buffer.from(data, 'base64'),
      })
    await page
      .getByRole('button', { name: '预览发送图片 ' + name })
      .last()
      .waitFor()
  }
  if (testImages) await attach(0)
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
    if (!remoteLimit && !(testImages && quota)) {
      let approved
      if (hostQuota) {
        await installLimit()
        if (testImages) await attach(1)
        const question = testImages
          ? '禁止调用工具。按顺序读出两张图各自上面蓝色的一行数字，仅输出两串数字，用一个斜杠分隔。请不要说出下排。后面单发图片时仅回复新图上面的蓝色数字。'
          : '不调用工具。请说出我上一轮请你记住的代号，生成一个 R 开头加六位随机数字的新代号。只回复原代号、斜杠、新代号。'
        assert(!question.includes(hostSeed))
        await input.fill(question)
        await runtime.click()
        const up = page.getByRole('button', { name: '上移 CodexHost' })
        await up.click()
        await up.click()
        const slot = page.locator('.handoff-row').nth(1)
        assert((await slot.innerText()).includes('CodexHost'))
        await slot.locator('button').first().click()
        await page.getByLabel('远端主机', { exact: true }).selectOption(machineId)
        approved = await page.getByLabel('远端接力预览').inputValue()
        assert(
          approved.includes(hostSeed) && approved.includes('ACK73') && approved.endsWith(question),
        )
        assert(!approved.includes(workspace))
        if (testImages) assert(codes.flat().every((code) => !approved.includes(code)))
        await page.getByRole('button', { name: /授权本会话并开启自动接力/ }).click()
        assert.equal(await input.inputValue(), question)
        await page.evaluate(() => {
          window.events.runs = []
        })
        await page.locator('[data-agent-action="send"]:visible').last().click()
        await page.waitForFunction(() => window.events.runs.some((x) => x.completedAt))
        const failure = await page.evaluate(() => window.events.runs.find((x) => x.completedAt))
        await rm(join(root, 'codex'))
        console.log('injected local failure', failure.errorCode, failure.conversationId)
        assert.equal(failure.errorCode, 'quota_exhausted')
        assert.equal(failure.conversationId, chat)
      } else {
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
      }
      await page
        .getByText(
          hostRuntime
            ? /本轮接力回复|以下是评审意见|远端(评审|接力)(已中断|失败)|重新查询，不会重发|未启动远端|未切换算力位/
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
        const state = await page.evaluate(
          async ({ sessionId, approved }) => {
            const r = await window.cclinkStudio.codexHostWorkspace.readSession({
              sessionId,
              recent: true,
            })
            if (!r.success) return [{ state: r.error.code }]
            return r.value.turns.map((t) => ({
              state: t.state,
              exact: t.items.find((x) => x.kind === 'user')?.text === approved,
              images: t.items.find((x) => x.kind === 'user')?.images ?? 0,
              reason: t.interruptReason,
              items: t.items.map((item) => item.kind),
            }))
          },
          { sessionId: sessions[0].id, approved },
        )
        console.log('Host readback', state)
        assert.equal(state[0]?.state, 'completed')
        if (hostQuota) {
          assert.equal(state.length, 1)
          assert(state[0].exact)
          if (testImages) assert.equal(state[0].images, 2)
          assert.equal(await page.locator('.agent-message.user:visible').count(), 2)
          assert.equal(await page.getByText(/额度耗尽，自动交接至 CodexHost/).count(), 1)
          console.log('PASS automatically sent only the preview once after hard quota')
        }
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
    if (label === 'GLM') await page.getByLabel(/允许使用当前 API/).check()
    await page.locator('.handoff-row button').filter({ hasText: name }).first().click()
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
      .filter({ hasText: hostQuota ? '本轮接力回复' : '以下是评审意见' })
      .last()
      .innerText()
    console.log('observed review', hostSeed, review.slice(-180))
    const pair = testImages
      ? codes
          .slice(0, 2)
          .map((c) => c[0])
          .join('/')
      : review.match(new RegExp(hostSeed + '/R[0-9]{6}'))?.[0]
    assert(pair, 'Host did not return the original marker and a new one')
    console.log('verified remote pair', pair)
    if (testImages) {
      assert(review.includes(pair))
      assert(codes.every((c) => !review.includes(c[1])))
      assert.equal(await input.inputValue(), '')
      assert.equal(await page.locator('.agent-image-attachment:visible').count(), 0)
    }
    if (hostQuota) {
      assert((await runtime.innerText()).includes('CodexHost'))
      if (process.argv.includes('--restart')) {
        await closeStudio(app)
        await openStudio()
        await page
          .locator('.agent-message:visible')
          .filter({ hasText: pair })
          .first()
          .waitFor({ timeout: 18000 })
          .catch(async (error) => {
            console.log(
              'after relaunch',
              await page.locator('[data-agent-action="runtime"]:visible').allInnerTexts(),
            )
            throw error
          })
        assert((await runtime.innerText()).includes('CodexHost'))
        console.log('PASS reopened real Studio with Host selected')
      }
      if (testImages) {
        assert.equal(
          await page.locator('.agent-message.user:visible img.message-image-preview').count(),
          2,
        )
        await attach(2)
      }
      const follow = testImages
        ? ''
        : '不要调用工具。把你上一条给的两个代号原样复述，在末尾加上 /NEXT 。只输出这一行。'
      await page.evaluate(() => {
        window.events.runs = []
      })
      await input.fill(follow)
      await page.locator('[data-agent-action="send"]:visible').last().click()
      await page
        .locator('.agent-message:visible')
        .filter({
          hasText: /本轮接力回复|未启动远端接力|远端接力失败|远端接力已中断|重新查询，不会重发/,
        })
        .nth(1)
        .waitFor({ timeout: 65000 })
        .catch(async (error) => {
          console.log((await page.locator('.agent-message:visible').allInnerTexts()).slice(-4))
          throw error
        })
      const historyPrompt =
        '不要用工具。回看本会话全部三张图片，按出现的先后顺序读每张图下面红色的一行，严格仅回复三串数字，用斜杠分隔。'
      const historyAnswer = codes.map((c) => c[1]).join('/')
      if (testImages) {
        const reply = await page
          .locator('.agent-message:visible')
          .filter({ hasText: '本轮接力回复' })
          .last()
          .innerText()
        console.log('pure image answer', reply.slice(-140))
        assert(reply.includes(codes[2][0]) && codes.every((c) => !reply.includes(c[1])))
        assert.equal(await page.locator('.agent-image-attachment:visible').count(), 0)
        await input.fill(historyPrompt)
        await page.locator('[data-agent-action="send"]:visible').last().click()
        await page
          .locator('.agent-message:visible')
          .filter({
            hasText: /本轮接力回复|未启动远端接力|远端接力失败|远端接力已中断|重新查询，不会重发/,
          })
          .nth(2)
          .waitFor({ timeout: 65000 })
      }
      const sessions = JSON.parse(
        await readFile(join(userData, 'codexhost/sessions.json'), 'utf8'),
      ).sessions
      assert.equal(sessions.length, 1)
      console.log(
        'UI follow-up',
        (await page.locator('.agent-message:visible').allInnerTexts()).slice(-2),
      )
      const turns = await page.evaluate(async (sessionId) => {
        const result = await window.cclinkStudio.codexHostWorkspace.readSession({
          sessionId,
          recent: true,
        })
        if (!result.success) throw Error(result.error.code)
        return result.value.turns.map((t) => ({
          state: t.state,
          images: t.items.find((i) => i.kind === 'user')?.images ?? 0,
          question: t.items.find((i) => i.kind === 'user')?.text,
          answer: t.items.filter((i) => i.kind === 'assistant').at(-1)?.text,
        }))
      }, sessions[0].id)
      assert.equal(turns.length, testImages ? 3 : 2)
      assert.equal(turns[1].question, testImages ? '请查看我发送的图片。' : follow)
      assert.equal(turns[1].state, 'completed')
      assert.equal(turns[1].answer?.trim(), testImages ? codes[2][0] : pair + '/NEXT')
      if (testImages) {
        assert.deepEqual(
          turns.map((t) => t.images),
          [2, 1, 0],
        )
        assert.equal(turns[2].question, historyPrompt)
        assert.equal(turns[2].state, 'completed')
        assert.equal(turns[2].answer?.trim(), historyAnswer)
        assert.equal(await page.locator('.agent-message.user:visible').count(), 4)
        console.log(
          'PASS original, new, historical images',
          codes,
          turns.map((t) => t.images),
        )
      }
      assert.equal(await page.evaluate(() => window.events.runs.length), 0)
      assert((await runtime.innerText()).includes('CodexHost'))
      console.log(
        'PASS consecutive completed turns on one Host thread, no local runs',
        turns[1].answer,
      )
      await pick('Codex（默认）', 'Codex')
      assert(!(await runtime.innerText()).includes('CodexHost'))
    }
    await turn(
      '不使用工具。请逐字复述最后一次远端回复中的完整一行，保留全部后缀和分隔符。只输出那一行。',
      testImages ? codes.map((c) => c[1]).join('/') : hostQuota ? pair + '/NEXT' : pair,
      'codex',
    )
    console.log('PASS real CodexHost round trip', pair)
  } else if (quota) {
    await runtime.click()
    await page.getByLabel(/额度耗尽后按顺序自动接手/).check()
    await page.getByLabel(/允许使用当前 API/).check()
    await page.getByRole('button', { name: /上移 GLM/ }).click()
    if (remoteLimit || testImages) {
      const up = page.getByRole('button', { name: '上移 CodexHost' })
      await up.click()
      await up.click()
      await page.locator('.handoff-row').nth(1).locator('button').first().click()
      await page.getByLabel('远端主机', { exact: true }).selectOption(machineId)
      await page.getByRole('button', { name: /授权本会话并开启自动接力/ }).click()
    } else await page.keyboard.press('Escape')
    await input.fill('不要使用工具。请记住 PEAR7162 和 MINT549。')
    await page.locator('[data-agent-action="send"]:visible').last().click()
    await page.waitForFunction(() => window.events.runs.some((x) => x.completedAt))
    const first = await page.evaluate(() => window.events.runs.find((x) => x.completedAt))
    console.log('simulated failure', first.errorCode)
    assert.equal(first.errorCode, 'quota_exhausted')
    if (testImages) {
      await page
        .getByText(/本轮接力回复.*REVIEW732/s)
        .first()
        .waitFor()
      assert.equal(remote.length, 1)
      assert.deepEqual(
        remote[0].map((item) => item.type),
        ['text', 'image'],
      )
      assert(remote[0][1].url.startsWith('data:image/png;base64,'))
      assert.equal(await input.inputValue(), '')
      assert.equal(await page.locator('.agent-image-attachment:visible').count(), 0)
      console.log('PASS simulated end-to-end image failover')
    } else {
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
      if (remoteLimit) {
        assert.equal(remote.length, 1)
        assert(remote[0][0].text.includes('PEAR7162'))
        assert.equal(await page.getByText(/CodexHost → glm-4-flash/).count(), 1)
        console.log('PASS Codex → CodexHost → Studio API on two hard limits, prompt appears once')
      } else console.log('PASS reordered Codex → Studio API on hard quota, prompt appears once')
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
