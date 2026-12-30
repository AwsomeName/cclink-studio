// Opt-in real local conversations with synthetic prompts, no project files or application profile.
import { checkFooter, longPrompt } from './branch-footer-smoke.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

const dir = await realpath(await mkdtemp(join(tmpdir(), 'studio-branch-chat-')))
console.log('Temporary Studio:', dir)
process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = dir
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT = String(44000 + Math.floor(Math.random() * 2000))
const studio = createDevelopmentSmoke(import.meta.url, { requires: 'agent' })
const kind = process.argv.includes('--local-claude')
  ? 'claude-local'
  : process.argv.includes('--studio-claude')
    ? 'claude-code'
    : 'codex'
const fixture = process.argv.includes('--loopback') && kind !== 'codex'
const places = [
  '湖滨公园 北山街 断桥残雪 白堤 平湖秋月 孤山 浙江省博物馆 西泠印社 西泠桥 岳庙 曲院风荷 苏堤春晓',
  '花港观鱼 太子湾公园 浴鹄湾 乌龟潭 茅家埠 郭庄 杨公堤 杭州花圃 植物园 灵隐寺 飞来峰 永福寺',
  '法喜寺 龙井村 九溪烟树 钱塘江大桥 六和塔 虎跑公园 满觉陇 净慈寺 雷峰塔 长桥公园 柳浪闻莺 钱王祠',
]
  .join(' ')
  .split(' ')
const tips = [
  '沿步道欣赏湖景，适合拍照。',
  '建议上午出发，避开人流。',
  '预留半小时，放慢脚步。',
  '傍晚光线柔和，适合散步。',
]
const server = createServer(async (req, res) => {
  if (!req.url?.startsWith('/v1/messages')) return res.writeHead(404).end()
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks).toString()
  const city = body.includes('苏州') ? '苏州' : body.includes('杭州') ? '杭州' : '未收到历史'
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const event = (type, data) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  event('message_start', {
    message: {
      id: 'msg_' + randomUUID(),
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
      text:
        body.includes('36 个景点') && !body.includes('苏州') && !body.includes('约定的城市名')
          ? '## 杭州 · 三日步行路线\n\n' +
            places
              .map((name, i) => i + 1 + '. ' + name + ' · ' + tips[i % tips.length])
              .join('\n') +
            '\n\n**出行建议** · 从湖滨出发，沿湖步行，傍晚在长桥看日落。'
          : city,
    },
  })
  event('content_block_stop', { index: 0 })
  event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } })
  event('message_stop', {})
  res.end()
})
const path = join(studio.home, 'demo'),
  profile = join(dir, 'user-data')
let page
const panel = () => page.locator('.agent-chat-compact:visible')
const composer = () => panel().locator('textarea:visible').first()
const snapshot = () =>
  page.evaluate(async () => {
    const state = (await import('/src/stores/agent-store.ts')).useAgentStore.getState()
    const c = state.conversations[state.activeConversationId]
    return {
      id: c.id,
      branch: c.branch?.sourceId,
      count: c.branchPoints?.length ?? 0,
      status: c.runStatus,
      input: c.input,
      lines: c.messages.filter((m) => m.id !== 'welcome').map((m) => m.rawText),
      hasSession: !!c.sessionId,
    }
  })
async function send(text) {
  const before = await snapshot()
  await composer().fill(text)
  await composer().press('Enter')
  const deadline = Date.now() + 120000
  let after
  do {
    await new Promise((resolve) => setTimeout(resolve, 300))
    after = await snapshot()
    if (
      after.lines.length > before.lines.length &&
      ['failed', 'completed', 'interrupted'].includes(after.status)
    )
      break
  } while (Date.now() < deadline)
  console.log('Turn', after.status, after.hasSession, after.count)
  assert.equal(after.status, 'completed')
  assert.equal(after.count, before.count + 1)
  return after.lines.at(-1)
}
async function launch(create) {
  const instance = await studio.launch()
  page = instance.page
  page.setDefaultTimeout(12000)
  await page
    .getByRole('button', { name: '关闭首次使用' })
    .first()
    .click({ timeout: 2500 })
    .catch(() => {})
  await page.evaluate(
    async ({ path, kind, create }) => {
      const { useAppPageStore } = await import('/src/stores/app-page-store.ts')
      useAppPageStore.getState().showWorkbench()
      await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef({ kind: 'local', path })
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      if (create && kind === 'claude-code')
        await window.cclinkStudio.settings.setSecret('apiKey', 'studio-ui-test-key')
      if (create)
        useAgentStore.getState().createConversation({
          activate: true,
          runtimeBinding: { kind },
          runtime: {
            location: 'local',
            transport: 'local',
            backend: 'cclink-studio-agent',
            workspaceRef: { kind: 'local', path },
          },
        })
      useUIStore.getState().showAgentChat()
      useUIStore.getState().setAgentPanelMode('right', 'user')
    },
    { path, kind, create },
  )
  await composer().waitFor()
  return instance
}
try {
  const config = {}
  const shots = process.env.BRANCH_SMOKE_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (name) => {
    if (shots) await panel().screenshot({ path: join(shots, name + '.png') })
  }
  if (kind === 'claude-code' && !fixture)
    throw Error('Studio Claude 验收使用 --loopback 和 STUDIO_TEST_CLAUDE_PATH')
  if (fixture) {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const apiBaseUrl = 'http://127.0.0.1:' + server.address().port
    for (const key of Object.keys(process.env))
      if (/^(ANTHROPIC_|CLAUDE_)/.test(key)) delete process.env[key]
    Object.assign(process.env, {
      ANTHROPIC_BASE_URL: apiBaseUrl,
      ANTHROPIC_AUTH_TOKEN: 'fixture-only',
      CLAUDE_CONFIG_DIR: join(dir, 'claude'),
      ANTHROPIC_MODEL: 'claude-sonnet-4-6',
    })
    await mkdir(join(dir, 'claude'))
    if (kind === 'claude-code')
      Object.assign(config, {
        provider: 'glm',
        apiFormat: 'anthropic',
        apiBaseUrl,
        modelName: 'glm-4-flash',
        claudeRuntimeSource: 'custom',
        claudeCodePath: process.env.STUDIO_TEST_CLAUDE_PATH,
      })
  }
  await mkdir(path)
  await mkdir(profile)
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      ...config,
      componentSetupPageSeenVersion: 99,
      autoProjectAccess: 'workspace',
      lastWorkspacePath: path,
      recentWorkspacePaths: [path],
    }),
  )
  await writeFile(
    join(profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        [path]: {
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
  const instance = await launch(true)
  if (fixture)
    await page.evaluate(async () => {
      const { useClaudeComponentStatusStore } =
        await import('/src/stores/claude-component-status-store.ts')
      const result = await useClaudeComponentStatusStore.getState().installSdk()
      if (!result?.success) throw Error(result?.error || 'Claude 连接组件安装失败')
    })
  const parent = (await snapshot()).id
  await send(longPrompt)
  const resize = async (width, theme) => {
    await page.evaluate(
      async ([width, theme]) => {
        ;(await import('/src/stores/theme-store.ts')).useThemeStore.getState().setTheme(theme)
        ;(await import('/src/stores/ui-store.ts')).useUIStore.getState().setAgentPanelWidth(width)
      },
      [width, theme],
    )
    await page.waitForTimeout(300)
  }
  const reply = panel().locator('.agent-message.assistant').first()
  await resize(640, 'dark')
  await checkFooter(page, reply)
  await shot('01-long')
  await resize(380, 'dark')
  await checkFooter(page, reply)
  const width = (await panel().boundingBox()).width
  console.log('Narrow panel', width)
  assert(Math.abs(width - 380) < 15)
  await shot('05-narrow')
  await resize(640, 'light')
  await checkFooter(page, reply)
  await shot('06-light')
  await resize(640, 'dark')
  // Exercise a legacy reply and an actual main-process rejection in the isolated profile.
  const patch = async (changes) =>
    page.evaluate(async (changes) => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const { activeConversationId: id, conversations } = useAgentStore.getState()
      const source = conversations[id]
      useAgentStore.setState({
        conversations: { ...conversations, [id]: { ...source, ...changes } },
      })
      return { branchPoints: source.branchPoints }
    }, changes)
  // Replay the same content across the streaming/settled boundary so native
  // token timing cannot mask a layout jump when the buttons appear.
  const layout = async (streaming) => {
    await page.evaluate(async (streaming) => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const { activeConversationId: id, conversations } = useAgentStore.getState()
      const source = conversations[id]
      const messages = source.messages.map((m) =>
        m.id === source.branchPoints[0].messageId ? { ...m, isStreaming: streaming } : m,
      )
      useAgentStore.setState({ conversations: { ...conversations, [id]: { ...source, messages } } })
    }, streaming)
    await reply.locator(streaming ? '.streaming-cursor' : '.message-branch').waitFor()
    if (streaming) assert.equal(await reply.locator('.message-footer-row button').count(), 0)
    return reply.evaluate((el) => {
      const footer = el.querySelector('.message-footer-row').getBoundingClientRect()
      const row = el.getBoundingClientRect()
      return [footer.height, footer.y - row.y, row.height]
    })
  }
  const generating = await layout(true)
  assert.deepEqual(await layout(false), generating)
  console.log('PASS stable streaming footer and reply dimensions', generating)
  const saved = await patch({ branchPoints: [] })
  const button = reply.locator('.message-branch')
  await reply.locator('[data-tts-action]').focus()
  await page.keyboard.press('Tab')
  await reply.getByRole('tooltip').waitFor()
  assert(await button.evaluate((el) => document.activeElement === el))
  await button.hover()
  assert.equal(await button.getAttribute('aria-disabled'), 'true')
  await reply.getByRole('tooltip').waitFor()
  await shot('02-disabled')
  const box = await button.boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  assert.equal((await snapshot()).id, parent)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' })
  await page.locator('.context-menu-disabled-reason', { hasText: '该回复未记录分支位置' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.context-menu').waitFor({ state: 'hidden' })
  await patch({
    branchPoints: saved.branchPoints.map((point) => ({ ...point, runId: randomUUID() })),
  })
  await button.click()
  const failure = reply.locator('.branch-failure')
  await failure.waitFor()
  assert.match(await failure.innerText(), /缺少匹配的原生会话位置/)
  assert.deepEqual(await failure.getByRole('button').allTextContents(), ['关闭'])
  await page.mouse.move(2, 2)
  await failure.scrollIntoViewIfNeeded()
  await shot('03-failure')
  await failure.getByText('关闭').click()
  await patch(saved)
  await send('本轮是对话测试，将城市改为苏州，不调用工具。仅答“已更新”。')
  await composer().fill('原会话草稿')
  await (await checkFooter(page, reply)).click()
  await panel().locator('.branch-origin').waitFor({ timeout: 40000 })
  await panel().locator('.branch-boundary').scrollIntoViewIfNeeded()
  await page.mouse.move(2, 2)
  await shot('04-branch')
  const child = await snapshot()
  assert.equal(child.branch, parent)
  assert.equal(child.count, 1)
  assert.equal(child.input, '')
  assert(!child.lines.join('').includes('苏州'))
  console.log('Forked at first reply')
  await composer().fill('分支草稿')
  await panel().locator('.branch-origin button').click()
  await panel().locator('.branch-links button').first().click()
  assert.equal((await snapshot()).input, '原会话草稿')
  await panel().locator('.branch-list button').first().click()
  assert.equal((await snapshot()).input, '分支草稿')
  assert.match(await send('不调用工具，只回复之前约定的城市名。'), /杭州/)
  await page.evaluate(async (path) => {
    await (await import('/src/stores/agent-store.ts')).persistConversationWorkspaceByKey(path)
  }, path)
  await instance.close({ restarting: true })
  await launch(false)
  await panel().locator('.branch-origin').waitFor()
  assert.equal((await snapshot()).id, child.id)
  await panel().locator('.branch-origin button').click()
  assert.equal((await snapshot()).input, '原会话草稿')
  assert.match(await send('不要调用工具，只回复当前约定的城市名。'), /苏州/)
  console.log('PASS independent history, drafts, replies, restart and return')
  const openTab = await page.evaluate(
    async (id) =>
      (
        await import('/src/features/agent-conversations/conversation-workbench.ts')
      ).openConversationInWorkbench(id),
    parent,
  )
  assert(openTab)
  const center = page.locator('.agent-panel-center:visible')
  await center.locator('.message-branch').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '从这里新建分支' }).click()
  await center.locator('.branch-origin button').waitFor({ timeout: 40000 })
  await center.locator('.branch-origin button').click()
  await center.getByText('2 个分支', { exact: false }).first().click()
  assert.equal(await center.locator('.branch-list button').count(), 2)
  assert.equal(
    await page.evaluate(
      async (parent) =>
        (await import('/src/stores/tab-store.ts')).useTabStore
          .getState()
          .tabs.filter((t) => t.conversation?.sessionId === parent).length,
      parent,
    ),
    1,
  )
  console.log('PASS center tab, two children, return to original tab')
} catch (error) {
  if (page) {
    const c = await snapshot().catch(() => null)
    console.log(
      'Current state',
      c?.status,
      c?.hasSession,
      c?.count,
      c?.lines
        .filter((l) => /失败|不可用|未登录|未找到|错误|无法/.test(l))
        .at(-1)
        ?.slice(0, 120),
    )
    console.log(
      await page
        .locator('[role="alert"],.toast,.agent-panel-notice')
        .allTextContents()
        .catch(() => []),
    )
  }
  throw error
} finally {
  server.close()
  await studio.stop()
  await rm(dir, { recursive: true, force: true, maxRetries: 4 })
}
