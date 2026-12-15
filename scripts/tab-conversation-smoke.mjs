#!/usr/bin/env node
// 真实 Electron 验收：标签右键发送到会话、选其他会话、从会话移除。隔离 userData，不发消息给模型。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const temp = await realpath(await mkdtemp(join(tmpdir(), 'cclink-tab-conversation-')))
process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = join(temp, 'run')
process.env.CCLINK_STUDIO_SCREEN_NAME = `cclink-tab-conversation-${process.pid}`
const { chromium } = await import('playwright-core')
const { createSmokeRuntime } = await import('./smoke-runtime.mjs')
const { logFile, rendererOrigin, runDir, runRestart } = createSmokeRuntime(import.meta.url)
const shots = process.env.CCLINK_SMOKE_SCREENSHOTS || join(temp, 'shots')
// 项目必须在用户主目录下。
const project = await mkdtemp(join(homedir(), 'cclink-tab-conversation-'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let browser
let page
let passed = false

const server = createServer((request, response) => {
  const name = request.url.slice(1) || 'home'
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(`<!doctype html><title>${name}</title><h1>${name}</h1>`)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

async function connect() {
  for (let i = 0; i < 120; i++) {
    const log = await readFile(logFile, 'utf8').catch(() => '')
    const port =
      log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1] ??
      log.match(/\[CCLink Studio\] CDP .*?:\s*(\d+)/)?.[1]
    if (port) {
      browser ??= await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined)
      const found = browser
        ?.contexts()
        .flatMap((context) => context.pages())
        .find((item) => item.url().startsWith(`${rendererOrigin}/`))
      if (found) return found
    }
    await sleep(1_000)
  }
  throw new Error(`应用没有启动，日志：${logFile}`)
}

const open = (tab) =>
  page.evaluate(async (draft) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    useTabStore.getState().openTab({ icon: '', forceNew: true, ...draft })
  }, tab)
const tab = (title) => page.locator('.tab-bar [data-workbench-tab-id]', { hasText: title }).first()
const state = () =>
  page.evaluate(async () => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const { conversations, activeConversationId } = useAgentStore.getState()
    return {
      active: activeConversationId,
      mounted: Object.fromEntries(
        Object.values(conversations).map((item) => [
          item.id,
          item.mountedResources.map((resource) => resource.label),
        ]),
      ),
      messages: Object.values(conversations).flatMap((item) =>
        item.messages.filter((message) => message.role === 'user'),
      ).length,
    }
  })
const choose = async (title, action) => {
  await tab(title).click({ button: 'right' })
  await page.locator(`[data-context-action="${action}"]`).click()
}
const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) })

try {
  await mkdir(join(runDir, 'user-data'), { recursive: true })
  await mkdir(shots, { recursive: true })
  await writeFile(join(project, 'note.md'), '# 说明\n')
  await writeFile(
    join(runDir, 'user-data', 'settings.json'),
    JSON.stringify({ componentSetupPageSeenVersion: 1 }),
  )
  await writeFile(
    join(runDir, 'user-data', 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        smoke: {
          workspaceKey: project,
          workspacePath: project,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
  runRestart('start')
  page = await connect()
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  await page.evaluate(async (path) => {
    const result = await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(path)
    if (!result.success) throw new Error(result.error)
  }, project)
  await page.reload()
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  await sleep(2_500)
  await page.setViewportSize({ width: 1440, height: 900 })

  await open({ type: 'browser', title: '浏览器', initialUrl: `${origin}/one` })
  await tab('one').waitFor({ timeout: 20_000 })
  await open({ type: 'browser', title: '浏览器', initialUrl: `${origin}/two` })
  await tab('two').waitFor({ timeout: 20_000 })
  await open({ type: 'editor', title: 'note.md', filePath: join(project, 'note.md') })
  await tab('note.md').waitFor()
  await tab('one').click()
  await sleep(1_000)

  await tab('one').click({ button: 'right' })
  await page.locator('[data-context-action="tab.send-to-conversation"]').waitFor()
  await shot('1-menu')
  await page.locator('[data-context-action="tab.send-to-conversation"]').click()
  await page.locator('.agent-resource-chip', { hasText: 'one' }).waitFor()
  await page.locator('.tab-icon.in-conversation').waitFor()
  assert.match(await tab('one').getAttribute('title'), /已挂到会话/)
  console.log('PASS 发送网页到当前会话，标签出现标记')

  await choose('two', 'tab.send-to-conversation')
  const first = (await state()).active
  assert.deepEqual((await state()).mounted[first], ['one', 'two'])
  const operated = page.locator('.agent-resource-chip', { hasText: '操作此页' })
  assert.match(await operated.first().textContent(), /two/)
  assert.ok(await page.getByText('操作此页', { exact: true }).isVisible(), '标记不可见')
  await choose('one', 'tab.send-to-conversation')
  assert.match(await operated.first().textContent(), /one/)
  await shot('2-two-pages')
  console.log('PASS 多个网页以最后发送的为准')

  await choose('note.md', 'tab.send-to-other-conversation')
  await shot('3-choices')
  await page.keyboard.press('Escape')
  await page.locator('[data-context-action="tab.send-to-other-conversation"]').waitFor()
  await page.locator('[data-context-action="tab.send-to-other-conversation"]').click()
  await page.locator('[data-context-action="tab.send-to-other-conversation:new"]').click()
  await page.locator('.agent-resource-chip', { hasText: 'note.md' }).waitFor()
  const second = (await state()).active
  assert.notEqual(second, first)
  console.log('PASS 列表 Esc 返回上一级；新建会话并发送文件')

  await choose('note.md', 'tab.send-to-other-conversation')
  await page.locator(`[data-context-action="tab.send-to-other-conversation:${first}"]`).click()
  await page.locator('.agent-resource-chip', { hasText: 'one' }).waitFor()
  assert.equal((await state()).active, first)
  assert.ok((await state()).mounted[first].includes('note.md'))
  console.log('PASS 发送到已有的其他会话并切换过去')

  await choose('note.md', 'tab.remove-from-conversation')
  await shot('4-remove-choices')
  await page.locator(`[data-context-action="tab.remove-from-conversation:${second}"]`).click()
  assert.deepEqual((await state()).mounted[second], [])
  await choose('note.md', 'tab.remove-from-conversation')
  assert.ok(!(await state()).mounted[first].includes('note.md'))
  assert.equal((await state()).messages, 0)
  await shot('5-removed')
  console.log('PASS 从会话移除，全程没有自动发送消息')
  passed = true
} catch (error) {
  console.error('FAIL', error)
  await page?.screenshot({ path: join(shots, 'fail.png') }).catch(() => {})
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => {})
  try {
    runRestart('stop')
  } catch {
    // 停止失败不覆盖验收结论。
  }
  server.close()
  await rm(project, { recursive: true, force: true }).catch(() => {})
  if (passed) await rm(temp, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
  else console.error(`保留现场：${temp}`)
}
