// Real Studio renderer, preload, IPC and filesystem. Synthetic history and stream,
// no account, external Agent or existing profile required.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, symlink, rm, stat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
import { resolveConfig } from 'electron-vite'
import { build, createServer } from 'vite'
import { closeFirstUseDialog } from './first-use-dialog.mjs'

const root = await realpath(await mkdtemp(join(homedir(), '.studio-switch-')))
console.log('Isolated switch smoke', root)
const profile = join(root, 'profile')
const small = join(root, 'small')
const big = join(root, 'large')
const other = join(root, 'other')
const bundled = process.env.STUDIO_SWITCH_BUILD === '1'
const fragmented = process.env.STUDIO_SWITCH_FRAGMENTED === '1'
// My Space: a large Bot desk and a migrated default chat beside its legacy original.
const personal = process.env.STUDIO_SWITCH_PERSONAL === '1'
let server
let app
let page
async function launch() {
  app = await _electron.launch({
    executablePath: electronPath,
    args: [root],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      ELECTRON_RENDERER_URL: !server ? '' : server.resolvedUrls.local[0].replace(/\/$/, ''),
    },
    timeout: 30000,
  })
  page = await app.firstWindow()
  page.on('pageerror', (error) => console.error('Renderer error', error.message))
  page.on('console', (message) => {
    if (message.text().includes('[WorkspaceSwitch] 步骤较慢')) console.log(message.text())
  })
  await page.waitForSelector('.main-window', { timeout: 45000 })
  await closeFirstUseDialog(page, 1000)
  await page.evaluate(async () => {
    const { useAgentStore, flushAgentConversationWorkspaceState } =
      window.switchFixture ?? (await import('/src/stores/agent-store.ts'))
    const { useEditorStore } = window.switchFixture ?? (await import('/src/stores/editor-store.ts'))
    const { getWorkspaceStateOwnerKey, getWorkspaceStateKey, flushPendingWorkspaceStateWrites } =
      window.switchFixture ?? (await import('/src/utils/workspace-state.ts'))
    const { openWorkspaceRef } =
      window.switchFixture ??
      (await import('/src/features/workspace-open/workspace-open-controller.ts'))
    window.switchTest = {
      agent: useAgentStore.getState,
      editor: useEditorStore.getState,
      owner: getWorkspaceStateOwnerKey,
      key: getWorkspaceStateKey,
      open: openWorkspaceRef,
      flush: async () => {
        await flushAgentConversationWorkspaceState()
        await flushPendingWorkspaceStateWrites()
      },
    }
  })
}
async function open(path) {
  const elapsed = await page.evaluate(async (target) => {
    const t = window.switchTest
    const start = performance.now()
    await t.open({ kind: 'local', path: target })
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    if (t.key() !== target) throw Error('Wrong active project')
    return Math.round(performance.now() - start)
  }, path)
  if (process.env.STUDIO_SWITCH_TIMINGS === '1') {
    const { entries } = JSON.parse(
      await readFile(join(profile, 'workspace-switch-trace.json'), 'utf8'),
    )
    const id = entries.at(-1)?.switchId
    console.log(
      elapsed,
      entries
        .filter((e) => e.switchId === id && e.elapsedMs >= 15)
        .map((e) => [e.stage, e.elapsedMs]),
    )
  }
  return elapsed
}
try {
  const projects = [small, big, other]
  await Promise.all([...projects, profile].map((path) => mkdir(path)))
  await writeFile(join(big, 'draft.md'), 'original file')
  await writeFile(join(big, 'draft.txt'), 'untouched')
  await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'studio-switch-smoke', version: '0.0.1', main: 'out/main/index.js' }),
  )
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      startupWorkspaceTarget: 'resume',
      // Playwright's Electron launch needs a debugging port in this disposable profile only.
      browserAutomationMode: 'legacy-cdp',
      lastWorkspacePath: small,
      recentWorkspacePaths: projects,
      componentSetupPageSeenVersion: 99,
    }),
  )
  await writeFile(
    join(profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: Object.fromEntries(
        projects.map((path, i) => [
          String(i),
          {
            workspaceKey: path,
            workspacePath: path,
            ownerKey: null,
            updatedAt: Date.now(),
            storage: 'fallback',
            projectId: null,
          },
        ]),
      ),
    }),
  )
  if (bundled) {
    // Only the disposable build gets these store references. Shipped renderer
    // bundles cannot import the Vite development URLs used by the fixture.
    const { config } = await resolveConfig({ logLevel: 'error' }, 'build', 'production')
    config.renderer.plugins.unshift({
      name: 'isolated-switch-fixture',
      enforce: 'pre',
      transform(code, id) {
        if (!id.endsWith('/src/renderer/src/main.tsx')) return
        return (
          code +
          `
import { useAgentStore, flushAgentConversationWorkspaceState } from '/src/stores/agent-store.ts'
import { useEditorStore } from '/src/stores/editor-store.ts'
import { getWorkspaceStateOwnerKey, getWorkspaceStateKey, flushPendingWorkspaceStateWrites } from '/src/utils/workspace-state.ts'
import { openWorkspaceRef } from '/src/features/workspace-open/workspace-open-controller.ts'
import { createAgentConversationState } from '/src/features/agent-conversations/conversation-state.ts'
window.switchFixture = { useAgentStore, flushAgentConversationWorkspaceState, useEditorStore,
  getWorkspaceStateOwnerKey, getWorkspaceStateKey, flushPendingWorkspaceStateWrites,
  openWorkspaceRef, createAgentConversationState }
`
        )
      },
    })
    for (const part of ['main', 'preload', 'renderer']) {
      config[part].build ??= {}
      config[part].build.outDir = join(root, 'out', part)
      await build(config[part])
    }
  } else {
    process.env.NODE_ENV_ELECTRON_VITE = 'development'
    const { config } = await resolveConfig({ logLevel: 'error' }, 'serve')
    for (const part of ['main', 'preload']) {
      config[part].build.outDir = join(root, 'out', part)
      await build(config[part])
    }
    server = await createServer({
      ...config.renderer,
      server: { host: 'localhost', port: 0 },
      cacheDir: join(root, 'vite'),
    })
    await server.listen()
  }
  await launch()
  await open(other)
  await open(small)
  await page.evaluate(
    async ({ path, fragmented, personal }) => {
      const t = window.switchTest
      const api = window.cclinkStudio.workspaceState
      const { createAgentConversationState } =
        window.switchFixture ??
        (await import('/src/features/agent-conversations/conversation-state.ts'))
      const ids = Array.from({ length: 23 }, (_, i) => 'switch-' + i)
      for (const [i, id] of ids.entries()) {
        const conv = createAgentConversationState(id, { workspaceRef: { kind: 'local', path } })
        // Approximate the log's 1.16M text characters and 61.47M serialized characters.
        conv.messages = Array.from({ length: 50 }, (_, j) => ({
          id: id + '-' + j,
          role: 'assistant',
          timestamp: Date.now(),
          content: [
            { type: 'text', text: id + ' item ' + j + ' abc'.repeat(248) },
            ...(fragmented && i === 0
              ? Array.from({ length: 66 }, (_, k) => ({
                  type: 'tool_result',
                  tool_use_id: 'tool-' + j + '-' + k,
                  content: j + ':' + k + '文🙂' + 'z'.repeat(4500),
                }))
              : []),
          ],
          fixtureData: 'x'.repeat(i === 0 ? (fragmented ? 0 : 299000) : 41000),
          isStreaming: false,
        }))
        const result = await api.setSection(
          path,
          'agentConversations',
          {
            schemaVersion: 2,
            conversations: { [id]: JSON.parse(JSON.stringify(conv)) },
            conversationOrder: ids,
            activeConversationId: ids[0],
          },
          t.owner(),
        )
        if (!result.success) throw Error(result.error)
      }
      for (const id of personal ? ['owner-desk-switch', 'agent-default'] : []) {
        const conv = createAgentConversationState(id, { workspaceRef: { kind: 'local', path } })
        conv.messages = Array.from({ length: 50 }, (_, j) => ({
          id: id + '-' + j,
          role: 'assistant',
          timestamp: Date.now(),
          content: [{ type: 'tool_result', tool_use_id: 'tool-' + j, content: 'y'.repeat(299000) }],
          isStreaming: false,
        }))
        ids.push(id)
        const result = await api.setSection(
          path,
          'agentConversations',
          {
            schemaVersion: 2,
            conversations: { [id]: JSON.parse(JSON.stringify(conv)) },
            conversationOrder: ids,
            activeConversationId: ids[0],
          },
          t.owner(),
        )
        if (!result.success) throw Error(result.error)
      }
      await t.flush()
    },
    { path: big, fragmented, personal },
  )
  const ordinary = [await open(other), await open(small)]
  const cold = await open(big)
  console.log({ ordinary, cold })
  await page.evaluate(async () => {
    const t = window.switchTest
    if (!t.agent().conversations['switch-0']) throw Error('Missing fixture')
    const path = t.key() + '/draft.md'
    await t.editor().openFile(path)
    t.editor().updateContent(path, 'new markdown')
    const text = t.key() + '/draft.txt'
    await t.editor().openFile(text)
    t.editor().updateContent(text, 'new draft')
    t.editor().initVirtualFile('virtual:switch-test', 'unsaved note')
    t.agent().setInput('pending text', 'switch-0')
    t.agent().addPendingImages(
      [{ id: 'photo', name: 'draft.png', mediaType: 'image/png', data: 'AA==', size: 1 }],
      'switch-1',
    )
    t.agent().startStreamingMessage('tail', 'switch-0')
    t.agent().appendStreamDelta('first', 'switch-0')
  })
  const outgoing = await open(small)
  const stress = process.env.STUDIO_SWITCH_STRESS === '1'
  let ticks = 0
  let streamingReturn = 0
  if (stress) {
    await app.evaluate(() => {
      let previous = performance.now()
      globalThis.switchMaxLag = 0
      globalThis.switchTimer = setInterval(() => {
        const now = performance.now()
        globalThis.switchMaxLag = Math.max(globalThis.switchMaxLag, now - previous - 20)
        previous = now
      }, 20)
    })
    await page.evaluate(() => {
      const t = window.switchTest
      t.agent().appendContentBlock(
        { type: 'tool_result', tool_use_id: 'test', content: 'z'.repeat(8873 * 1024) },
        'switch-0',
      )
      t.ticks = 0
      t.timer = setInterval(() => {
        if (!t.agent().conversations['switch-0'].streamingMessageId) return
        t.agent().appendStreamDelta('.', 'switch-0')
        t.ticks++
      }, 40)
    })
    await page.waitForTimeout(2950)
    streamingReturn = await open(big)
    const maxMainLag = await app.evaluate(() => {
      clearInterval(globalThis.switchTimer)
      return Math.round(globalThis.switchMaxLag)
    })
    console.log({ streamingReturn, maxMainLag })
    ticks = await page.evaluate(() => {
      clearInterval(window.switchTest.timer)
      return window.switchTest.ticks
    })
    assert.ok(ticks > 0)
  }
  await page.evaluate((stress) => {
    const t = window.switchTest
    if (!stress) t.agent().appendStreamDelta(' second', 'switch-0')
    t.agent().finishStreamingMessage('switch-0')
  }, stress)
  const returning = stress ? streamingReturn : await open(big)
  const warm = []
  for (let n = 0; n < 3; n++) warm.push([await open(small), await open(big)])
  const reads = JSON.parse(await readFile(join(profile, 'workspace-switch-trace.json'), 'utf8'))
    .entries.filter((e) => e.stage === '读取目标项目快照' && e.elapsedMs !== undefined)
    .slice(-6)
    .map((e) => e.elapsedMs)
  console.log({ outgoing, returning, warm, reads })
  if (personal) {
    const bodies = await page.evaluate(() =>
      Object.values(window.switchTest.agent().conversations)
        .filter((c) => /^(owner-desk-switch|agent-default-)/.test(c.id))
        .map((c) => [
          c.messages.length,
          c.messages.every((m) => m.content[0]?.content === 'y'.repeat(299000)),
        ]),
    )
    assert.deepEqual(bodies, [
      [50, true],
      [50, true],
    ])
  }
  async function verify(restarted) {
    const stats = await page.evaluate(async (fragmented) => {
      const t = window.switchTest
      await t.flush()
      const state = t.agent()
      const conversations = Object.values(state.conversations).filter((c) =>
        c.id.startsWith('switch-'),
      )
      return {
        count: conversations.length,
        messages: conversations.reduce((a, c) => a + c.messages.length, 0),
        toolIntact: state.conversations['switch-0']?.messages
          .at(-1)
          ?.content.some(
            (block) => block.type === 'tool_result' && block.content === 'z'.repeat(8873 * 1024),
          ),
        last: state.conversations['switch-0']?.messages.at(-1)?.rawText,
        input: state.conversations['switch-0']?.input,
        image: state.conversations['switch-1']?.pendingImages?.[0]?.data,
        draft: t.editor().files['virtual:switch-test']?.currentContent,
        text: t.editor().files[t.key() + '/draft.txt']?.currentContent,
        dirty: t.editor().isDirty(t.key() + '/draft.txt'),
        intact: conversations.every((c) =>
          c.messages
            .slice(0, 50)
            .every(
              (m, i) =>
                m.id === c.id + '-' + i &&
                m.content[0]?.text === c.id + ' item ' + i + ' abc'.repeat(248) &&
                (fragmented && c.id === 'switch-0'
                  ? m.content.length === 67 &&
                    m.content
                      .slice(1)
                      .every(
                        (block, k) =>
                          block.type === 'tool_result' &&
                          block.tool_use_id === 'tool-' + i + '-' + k &&
                          block.content === i + ':' + k + '文🙂' + 'z'.repeat(4500),
                      )
                  : m.fixtureData === 'x'.repeat(c.id === 'switch-0' ? 299000 : 41000)),
            ),
        ),
      }
    }, fragmented)
    assert.equal(stats.count, 23)
    assert.equal(stats.messages, 1151)
    if (stress) {
      assert.equal(stats.toolIntact, true)
      assert.equal(stats.last, 'first' + '.'.repeat(ticks))
    } else assert.equal(stats.last, 'first second')
    assert.equal(stats.draft, 'unsaved note')
    assert.equal(stats.text, 'new draft')
    assert.equal(stats.dirty, true)
    assert.equal((await readFile(join(big, 'draft.md'), 'utf8')).trim(), 'new markdown')
    assert.equal(await readFile(join(big, 'draft.txt'), 'utf8'), 'untouched')
    assert.equal(stats.intact, true)
    assert.equal(stats.input, 'pending text')
    assert.equal(stats.image, restarted ? undefined : 'AA==')
  }
  await verify(false)
  await app.close()
  app = null
  await launch()
  if (!(await page.evaluate((path) => window.switchTest.key() === path, big))) await open(big)
  await verify(true)
  assert.ok(
    Math.max(...ordinary) < 300 &&
      // The extra histories are read once. Unchanged returns must still be fast.
      Math.max(...(personal ? [] : [cold, returning]), outgoing, ...warm.flat()) < 500,
    'Switch latency exceeded budget',
  )
  console.log('PASS: switched, returned and restarted with intact message bodies and editor draft')
} finally {
  const child = app?.process()
  const cleanup = setTimeout(() => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }, 10000)
  try {
    await app?.close()
  } finally {
    clearTimeout(cleanup)
    await server?.close()
    await rm(root, { recursive: true, force: true })
    await assert.rejects(stat(root), { code: 'ENOENT' })
  }
}
