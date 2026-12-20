// Run after building Studio. Uses a signed release ZIP, real ACP and a local Responses fixture.
// The key is synthetic. No API traffic, personal credentials or project input are needed.
import { homedir } from 'node:os'
import { _electron as electron } from 'playwright-core'
import { rm, mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
const root = resolve(process.env.STUDIO_OPENCODE_APP || '.')
const archives = process.env.STUDIO_OPENCODE_FIXTURES
// Supply a local Claude executable to exercise Studio's API-key backend alongside OpenCode.
const claude = process.env.STUDIO_OPENCODE_CLAUDE
assert(archives, 'STUDIO_OPENCODE_FIXTURES must contain 2.6.4.zip')
const dir = await mkdtemp(join(homedir(), '.cclink-opencode-smoke-'))
const workspace = join(dir, 'workspace'),
  userData = join(dir, 'profile')
console.log('Isolated Studio:', dir)
let app, page
const button = (name) => page.getByRole('button', { name, exact: true }).first()
async function runSmoke() {
  await mkdir(userData)
  await mkdir(workspace)
  await mkdir(join(userData, 'credentials'))
  await writeFile(
    join(userData, 'credentials/credentials.json'),
    JSON.stringify({
      schemaVersion: 1,
      records: {
        'agent:default': {
          kind: 'api-key',
          fields: { apiKey: 'legacy-fixture' },
          updatedAt: new Date().toISOString(),
        },
      },
    }),
  )
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace],
      componentSetupPageSeenVersion: 99,
      permissionMode: 'strict',
      ...(claude ? { claudeRuntimeSource: 'custom', claudeCodePath: resolve(claude) } : {}),
      provider: 'deepseek',
      apiFormat: 'anthropic',
      apiBaseUrl: 'https://api.deepseek.com/anthropic',
      backendType: 'claude-code',
      modelName: 'deepseek-flash',
    }),
  )
  const env = { ...process.env, CCLINK_STUDIO_TEST_USER_DATA_PATH: userData }
  for (const k of Object.keys(env))
    if (/^(ELECTRON_|OPENAI_|ANTHROPIC_|CLAUDE_)/.test(k)) delete env[k]
  async function launch(offset = 0) {
    app = await electron.launch({ args: [root], env, timeout: 90000 })
    app.process().stderr.on('data', (data) => {
      if (/preload|Uncaught|TypeError/.test(String(data))) console.log(String(data).slice(0, 400))
    })
    page = await app.firstWindow()
    page.setDefaultTimeout(45000)
    page.on('pageerror', (err) => console.log('Page error', err.message.slice(0, 140)))
    await page.waitForSelector('.main-window, .desktop-required')
    console.log('window ready')
    await app.evaluate(
      ({ dialog }, [root, ws, offset]) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [ws] })
        const fetchReal = global.fetch
        global.metrics = { prompts: offset, confirmations: 0, grants: [], shared: [] }
        dialog.showMessageBox = async (...args) => {
          if (['本机 OpenCode', '内置 Claude Code'].includes(args.at(-1).title)) {
            global.metrics.grants.push(args.at(-1).detail)
            global.metrics.confirmations++
            return { response: 1 }
          }
          return { response: 0 }
        }
        global.fetch = async (url, opts) => {
          if (
            String(url).startsWith(
              'https://github.com/anomalyco/opencode/releases/download/v2.6.4/',
            )
          ) {
            return new Response(
              process
                .getBuiltinModule('stream')
                .Readable.toWeb(
                  process
                    .getBuiltinModule('fs')
                    .createReadStream(root + '/2.6.4.zip', { highWaterMark: 1024 * 1024 }),
                ),
            )
          }
          if (
            String(url) === 'https://api.deepseek.com/models' &&
            opts.headers.Authorization === 'Bearer legacy-fixture'
          )
            return Response.json({ data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] })
          const chat = String(url) === 'https://api.deepseek.com/chat/completions'
          if (chat || String(url).startsWith('https://api.deepseek.com/anthropic/v1/messages')) {
            if (new Headers(opts.headers).get('authorization') !== 'Bearer legacy-fixture')
              throw Error('Unexpected shared credential')
            if (String(url).endsWith('count_tokens')) return Response.json({ input_tokens: 2 })
            const body = JSON.parse(opts.body)
            const { model } = body
            const text = chat ? 'STUDIO-DEEPSEEK-OK' : 'STUDIO-CLAUDE-OK'
            global.metrics.shared.push({
              route: chat ? 'opencode' : 'claude',
              model,
              thinking: body.thinking?.type,
              crossTalk: JSON.stringify(body.messages).includes(
                chat ? 'STUDIO-CLAUDE-OK' : 'STUDIO-DEEPSEEK-OK',
              ),
            })
            const stream = (data) =>
              new Response(data, { headers: { 'Content-Type': 'text/event-stream' } })
            if (chat) {
              const chunk = {
                id: 'chatcmpl-test',
                object: 'chat.completion.chunk',
                created: 1,
                model,
              }
              const events = [
                {
                  ...chunk,
                  choices: [
                    { index: 0, delta: { role: 'assistant', content: text }, finish_reason: null },
                  ],
                },
                {
                  ...chunk,
                  choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                  usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
                },
              ]
              return stream(
                events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('') +
                  'data: [DONE]\n\n',
              )
            }
            const message = {
              id: 'msg_fixture',
              type: 'message',
              role: 'assistant',
              content: [],
              model,
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 2, output_tokens: 1 },
            }
            if (!body.stream)
              return Response.json({
                ...message,
                content: [{ type: 'text', text }],
                stop_reason: 'end_turn',
              })
            const events = [
              { type: 'message_start', message },
              { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
              { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
              { type: 'content_block_stop', index: 0 },
              {
                type: 'message_delta',
                delta: { stop_reason: 'end_turn', stop_sequence: null },
                usage: { output_tokens: 3 },
              },
              { type: 'message_stop' },
            ]
            return stream(
              events
                .map((e) => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n')
                .join(''),
            )
          }
          if (String(url) === 'https://api.openai.com/v1/models')
            return Response.json(
              { data: [{ id: 'gpt-5.4' }] },
              { status: opts.headers.Authorization === 'Bearer fixture' ? 200 : 401 },
            )
          if (String(url) === 'https://api.openai.com/v1/responses') {
            if (opts.headers.Authorization !== 'Bearer fixture')
              throw Error('Unexpected credential')
            const body = JSON.parse(opts.body)
            if (body.model !== 'gpt-5.4') throw Error('Unexpected OpenAI model')
            if (global.metrics.prompts === 4)
              global.metrics.continuity = JSON.stringify(body.input).includes(
                'STUDIO-OPENCODE-OK-4',
              )
            global.metrics.prompts++
            global.metrics.count = body.tools.length
            global.metrics.native = body.tools.some((t) => !t.name.startsWith('studio_'))
            global.metrics.effort = body.reasoning?.effort
            const msg = 'STUDIO-OPENCODE-OK-' + global.metrics.prompts
            const item = {
              type: 'message',
              id: 'msg_abc',
              status: 'completed',
              role: 'assistant',
              content: [{ type: 'output_text', text: msg, annotations: [] }],
            }
            const response = {
              id: 'resp_' + global.metrics.prompts,
              object: 'response',
              created_at: 1790000000,
              status: 'completed',
              model: 'gpt-5.4',
              output: [item],
              usage: {
                input_tokens: 10,
                output_tokens: 5,
                total_tokens: 15,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens_details: { reasoning_tokens: 0 },
              },
            }
            const lines = [
              {
                type: 'response.created',
                response: { ...response, status: 'in_progress', output: [] },
              },
              {
                type: 'response.output_item.added',
                output_index: 0,
                item: { ...item, status: 'in_progress', content: [] },
              },
              {
                type: 'response.content_part.added',
                output_index: 0,
                content_index: 0,
                item_id: item.id,
                part: { type: 'output_text', text: '', annotations: [] },
              },
              {
                type: 'response.output_text.delta',
                item_id: item.id,
                output_index: 0,
                content_index: 0,
                delta: msg,
              },
              {
                type: 'response.output_text.done',
                item_id: item.id,
                output_index: 0,
                content_index: 0,
                text: msg,
              },
              { type: 'response.output_item.done', output_index: 0, item },
              { type: 'response.completed', response },
            ]
            if ([1, 3, 6].includes(global.metrics.prompts)) {
              const i = global.metrics.prompts
              const args = JSON.stringify({
                filePath: ws + '/verify.md',
                content: 'studio-proof-' + i,
              })
              const call = {
                type: 'function_call',
                id: 'fc_' + i,
                call_id: 'call_' + i,
                name: 'studio_editor_write',
                arguments: args,
                status: 'completed',
              }
              lines.splice(
                1,
                lines.length - 1,
                {
                  type: 'response.output_item.added',
                  output_index: 0,
                  item: { ...call, status: 'in_progress', arguments: '' },
                },
                {
                  type: 'response.function_call_arguments.delta',
                  item_id: call.id,
                  output_index: 0,
                  delta: args,
                },
                {
                  type: 'response.function_call_arguments.done',
                  item_id: call.id,
                  output_index: 0,
                  arguments: args,
                },
                { type: 'response.output_item.done', output_index: 0, item: call },
                { type: 'response.completed', response: { ...response, output: [call] } },
              )
            }
            return new Response(
              lines
                .map(
                  (l, i) =>
                    'event: ' +
                    l.type +
                    '\ndata: ' +
                    JSON.stringify({ ...l, sequence_number: i }) +
                    '\n\n',
                )
                .join(''),
              { headers: { 'Content-Type': 'text/event-stream' } },
            )
          }
          if (/api\.(openai|deepseek|anthropic)\.com|opencode\.ai/.test(String(url)))
            throw Error('Unexpected upstream')
          return fetchReal(url, opts)
        }
      },
      [resolve(archives), workspace, offset],
    )
    await page
      .getByRole('button', { name: '关闭首次使用' })
      .first()
      .click({ timeout: 3000 })
      .catch(() => {})
  }
  await launch()
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await page.locator('.wo-panel').waitFor({ state: 'hidden' })
  await page
    .locator('.app-topbar-agent-actions')
    .getByRole('button', { name: '新建项目会话', exact: true })
    .last()
    .click()
  const menu = page.locator('[data-agent-action="runtime"]:visible').last()
  await menu.click()
  await page.locator('.handoff').getByText('本机 OpenCode').waitFor()
  if (process.env.STUDIO_OPENCODE_SCREENSHOTS)
    await page
      .locator('.agent-runtime-menu')
      .screenshot({ path: join(process.env.STUDIO_OPENCODE_SCREENSHOTS, 'menu.png'), scale: 'css' })
  console.log('unconfigured menu OK')
  await page.locator('.handoff').getByText('本机 OpenCode').click()
  await page.locator('.mc').getByText('一键安装').waitFor()
  if (process.env.STUDIO_OPENCODE_SCREENSHOTS)
    await page.locator('.mc').screenshot({
      path: join(process.env.STUDIO_OPENCODE_SCREENSHOTS, 'settings.png'),
      scale: 'css',
    })
  console.log('unconfigured settings OK')
  await button('组件管理').click()
  await page
    .locator('.component-table tr')
    .filter({ hasText: '本机 OpenCode' })
    .getByText('一键安装')
    .click()
  await page.getByText('配置 API Key ↗', { exact: true }).click()
  await page.locator('.mc').waitFor()
  await button('管理密钥 →').click()
  const provider = (name) => page.locator('.mc-nav button').filter({ hasText: name }).first()
  await provider('DeepSeek').click()
  await page.getByText('已关联 2 / 3').waitFor()
  const openCodeRow = page.locator('.mc-use').filter({ hasText: '本机 OpenCode' })
  await openCodeRow.getByText('关联使用').click()
  await button('确认关联').click()
  await page.getByText('已关联 3 / 3').waitFor()
  const readSecrets = () => readFile(join(userData, 'credentials/credentials.json'), 'utf-8')
  assert.equal((await readSecrets()).split('legacy-fixture').length, 2)
  assert(!(await page.locator('.mc').innerText()).includes('legacy-fixture'))
  console.log('DeepSeek legacy shared with 3 consumers OK')
  if (process.env.STUDIO_OPENCODE_SCREENSHOTS)
    await page.locator('.mc').screenshot({
      path: join(process.env.STUDIO_OPENCODE_SCREENSHOTS, 'shared.png'),
      scale: 'css',
    })
  await provider('OpenAI').click()
  await button('添加 OpenAI 密钥').click()
  const key = page.locator('.mc input[type=password]')
  await key.fill('fixture')
  await button('验证并保存').click()
  await button('替换').click()
  await key.fill('wrong')
  await button('验证并替换').click()
  await page.getByText(/OpenAI 拒绝此密钥/).waitFor()
  await page.locator('.mc').getByText('取消', { exact: true }).click()
  await openCodeRow.getByText('关联使用').click()
  await page.locator('.mc input[type=checkbox]').check()
  await button('确认关联').click()
  await openCodeRow.getByText('设置', { exact: true }).click()
  await page.getByText('Studio 管理 · 2.6.4').waitFor({ timeout: 240000 })
  console.log('install OK')
  if (claude) return checkSharedConnections(launch)
  await page.locator('.mc select').last().selectOption('high')
  await page.getByText('已保存，已有会话不受影响。').waitFor()
  await button('新建 OpenCode 会话').click()
  const input = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
  for (let i = 1; i <= 2; i++) {
    await input.fill('本机测试 ' + i)
    await input.press('Enter')
    await Promise.race([
      button(i === 1 ? '拒绝' : '允许').click({ timeout: 120000 }),
      page
        .getByText(/OpenCode 不支持所选|OpenCode 未返回所选/)
        .first()
        .waitFor({ timeout: 121000 })
        .then(() => {
          throw Error('ACP model selection failed')
        }),
    ])
    await page
      .getByText('STUDIO-OPENCODE-OK-' + i * 2, { exact: false })
      .first()
      .waitFor({ timeout: 120000 })
    await page.waitForFunction(
      async () =>
        !(await window.cclinkStudio.runtimeComponents.openCode({ action: 'status' })).active,
    )
    const file = await readFile(join(workspace, 'verify.md'), 'utf8').catch(() => null)
    assert.equal(file, i === 1 ? null : 'studio-proof-3')
    console.log('strict', i, file)
  }
  console.log('turns', await app.evaluate(() => global.metrics))
  const metrics = await app.evaluate(() => global.metrics)
  assert.equal(metrics.confirmations, 1)
  assert.equal(metrics.native, false)
  assert.equal(metrics.prompts, 4)
  assert.equal(metrics.effort, 'high')
  await app.close()
  await launch(4)
  await page
    .locator('[data-agent-action="runtime"]:visible')
    .filter({ hasText: 'OpenCode' })
    .first()
    .waitFor()
  const resumed = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
  await resumed.fill('续聊测试')
  await resumed.press('Enter')
  await page
    .getByText('STUDIO-OPENCODE-OK-5', { exact: false })
    .first()
    .waitFor({ timeout: 120000 })
  const restored = await app.evaluate(() => global.metrics)
  assert.equal(restored.confirmations, 1)
  assert.equal(restored.continuity, true)
  console.log('restart: native history and fresh billing consent OK')
  await page.waitForFunction(
    async () =>
      !(await window.cclinkStudio.runtimeComponents.openCode({ action: 'status' })).active,
  )
  await resumed.fill('停止测试')
  await resumed.press('Enter')
  await button('拒绝').waitFor({ timeout: 120000 })
  await page.locator('[data-agent-action="stop"]:visible').last().click()
  await page.waitForFunction(
    async () =>
      !(await window.cclinkStudio.runtimeComponents.openCode({ action: 'status' })).active,
  )
  assert.equal(await readFile(join(workspace, 'verify.md'), 'utf8'), 'studio-proof-3')
  const deadline = Date.now() + 15000
  let terminal
  do {
    const history = JSON.parse(await readFile(join(userData, 'agent-runtime/state.json'), 'utf8'))
    terminal = history.runs.at(-1)?.status
    if (terminal === 'cancelled' || terminal === 'failed') break
    await new Promise((r) => setTimeout(r, 150))
  } while (Date.now() < deadline)
  assert.equal(terminal, 'cancelled')
  console.log('cancel before write and persisted cancellation OK')
}

try {
  await runSmoke()
} catch (e) {
  console.error(e.message.slice(0, 500))
  if (page && !page.isClosed() && process.env.STUDIO_OPENCODE_SCREENSHOTS)
    await page
      .screenshot({
        path: join(process.env.STUDIO_OPENCODE_SCREENSHOTS, 'failure.png'),
        scale: 'css',
      })
      .catch(() => {})
  if (page && !page.isClosed()) console.log((await page.locator('body').innerText()).slice(-900))
  if (app) console.log(await app.evaluate(() => global.metrics).catch(() => null))
  process.exitCode = 1
} finally {
  await app?.close().catch(() => {})
  await rm(dir, { recursive: true, force: true })
}

async function checkSharedConnections(launch) {
  const saved = () => page.getByText('已保存，已有会话不受影响。').waitFor()
  const input = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
  const active = page.locator('[data-agent-action="runtime"]:visible').last()
  const closeMenu = async () => {
    await page.keyboard.press('Escape')
    await page.locator('.agent-runtime-menu').waitFor({ state: 'hidden', timeout: 5000 })
  }
  const send = async (prompt, reply) => {
    await input.fill(prompt)
    await input.press('Enter')
    await page.getByText(reply, { exact: false }).first().waitFor({ timeout: 120000 })
    await page.waitForFunction(
      async () =>
        !(await window.cclinkStudio.runtimeComponents.openCode({ action: 'status' })).active,
    )
  }
  await page.locator('.mc').getByRole('button', { name: 'DeepSeek', exact: true }).click()
  const prefs = page.locator('.mc-pair select')
  await prefs.first().selectOption('deepseek-v4-pro')
  await saved()
  await prefs.last().selectOption('off')
  await saved()
  await button('新建 OpenCode 会话').click()
  console.log('Explicit OpenCode selection:', await active.innerText())
  await send('只回复测试标记 A', 'STUDIO-DEEPSEEK-OK')
  const first = await app.evaluate(() => global.metrics)
  assert.equal(first.prompts, 0)
  assert.equal(first.confirmations, 1)
  assert.match(first.grants[0], /DeepSeek.*主账户.*deepseek-v4-pro/)
  assert.deepEqual(first.shared, [
    { route: 'opencode', model: 'deepseek-v4-pro', thinking: 'disabled', crossTalk: false },
  ])
  console.log('DeepSeek via non-default OpenCode connection OK')
  await active.click()
  await button('用其他连接新建会话').click()
  await page
    .locator('.handoff-review')
    .getByText(/当前 · DeepSeek/)
    .waitFor()
  await button('返回算力位').click()
  const current = page.locator('.handoff-row button.selected')
  console.log('Selected connection row:', await current.innerText())
  if (process.env.STUDIO_OPENCODE_SCREENSHOTS)
    await page.locator('.agent-runtime-menu').screenshot({
      path: join(process.env.STUDIO_OPENCODE_SCREENSHOTS, 'active.png'),
      scale: 'css',
    })
  assert.match(await current.innerText(), /DeepSeek.*deepseek-v4-pro/)
  await closeMenu()
  await button('Studio 设置').click()
  await page.locator('.settings-nav').getByText('Agent 与模型', { exact: true }).click()
  await page.locator('.mc-nav button').filter({ hasText: '内置 Claude Code' }).click()
  await button('新建 Claude Code 会话').click()
  console.log('Explicit Claude selection:', await active.innerText())
  await send('只回复测试标记 B', 'STUDIO-CLAUDE-OK')
  const end = await app.evaluate(() => global.metrics)
  assert.equal(end.prompts, 0)
  assert.equal(end.confirmations, 2)
  assert.match(end.grants[1], /内置 Claude Code.*deepseek.*主账户.*deepseek-flash/)
  assert(end.shared.some((c) => c.route === 'claude'))
  assert(
    end.shared
      .filter((c) => c.route === 'claude')
      .every((c) => c.model === 'deepseek-flash' && !c.crossTalk),
  )
  console.log('DeepSeek via Studio Claude Code and isolated conversation OK', end.shared)
  await active.click()
  await button('用其他连接新建会话').click()
  await page
    .locator('.handoff-review')
    .getByText(/当前 · DeepSeek/)
    .waitFor()
  await button('返回算力位').click()
  assert.match(await current.innerText(), /DeepSeek.*deepseek-flash/)
  if (process.env.STUDIO_OPENCODE_SCREENSHOTS)
    await page.locator('.agent-runtime-menu').screenshot({
      path: join(process.env.STUDIO_OPENCODE_SCREENSHOTS, 'claude.png'),
      scale: 'css',
    })
  await closeMenu()

  // Select the default from the handoff menu, change that default before sending, then restart.
  await page
    .locator('.app-topbar-agent-actions')
    .getByRole('button', { name: '新建项目会话', exact: true })
    .last()
    .click()
  await active.filter({ hasText: 'Codex' }).waitFor()
  await active.click()
  await page.locator('.handoff-row button').filter({ hasText: 'gpt-5.4' }).click()
  await active.filter({ hasText: 'OpenCode' }).waitFor()
  await input.fill('handoff draft')
  await button('Studio 设置').click()
  await page.locator('.settings-nav').getByText('Agent 与模型', { exact: true }).click()
  await page.locator('.mc-nav button').filter({ hasText: '本机 OpenCode' }).click()
  await page.locator('.mc').getByRole('button', { name: 'DeepSeek', exact: true }).click()
  await button('设为新会话默认').click()
  await saved()
  await button('返回工作台').click()
  await active.click()
  await button('用其他连接新建会话').click()
  await page
    .locator('.handoff-review')
    .getByText(/当前 · OpenAI/)
    .waitFor()
  await button('返回算力位').click()
  assert.match(await current.innerText(), /OpenAI.*gpt-5.4/)
  await closeMenu()
  assert.equal(await input.inputValue(), 'handoff draft')
  console.log('Changing the default kept the handoff draft on OpenAI')
  await app.close()
  await launch(6)
  const resumed = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
  await page
    .locator('[data-agent-action="runtime"]:visible')
    .filter({ hasText: 'OpenCode' })
    .first()
    .waitFor()
  assert.equal(await resumed.inputValue(), 'handoff draft')
  await resumed.press('Enter')
  await page
    .getByText('STUDIO-OPENCODE-OK-7', { exact: false })
    .first()
    .waitFor({ timeout: 100000 })
  const afterRestart = await app.evaluate(() => global.metrics)
  assert.equal(afterRestart.confirmations, 1)
  assert.match(afterRestart.grants[0], /OpenAI.*gpt-5.4/)
  assert.deepEqual(afterRestart.shared, [])
  console.log('First actual turn after restart used the original OpenAI account OK')
}
