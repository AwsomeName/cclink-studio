#!/usr/bin/env node
// Run after pnpm build. All transcripts and writes use an isolated test profile.
import { rmSync } from 'node:fs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile, readFile, rm, appendFile } from 'node:fs/promises'
import { zstdCompressSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'

const repository = resolve(import.meta.dirname, '..')
const root = await realpath(await mkdtemp(join(repository, '.conversation-import-')))
// Playwright can reject several debugger promises before launch returns an app handle.
const cleanupFailedLaunch = () => {
  if (!app) rmSync(root, { recursive: true, force: true })
}
let app
process.env.TMPDIR = root
process.once('exit', cleanupFailedLaunch)
try {
  const profile = join(root, 'profile')
  const home = join(root, 'home')
  const documents = join(root, 'documents')
  await Promise.all([profile, home, documents].map((path) => mkdir(path)))
  const workspace = join(home, 'project')
  await mkdir(workspace)
  await writeFile(
    join(profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        [workspace]: {
          workspaceKey: workspace,
          workspacePath: workspace,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: workspace,
      componentSetupPageSeenVersion: 2,
      claudeRuntimeSource: 'system',
    }),
  )
  const launcher = join(root, 'launch.cjs')
  await writeFile(
    launcher,
    `const {app}=require('electron');
app.setPath('home',${JSON.stringify(home)});
app.setPath('documents',${JSON.stringify(documents)});
app.setAppPath(${JSON.stringify(repository)});
require(${JSON.stringify(join(repository, 'out/main/index.js'))});`,
  )

  async function launch() {
    app = await _electron.launch({
      executablePath: electronPath,
      args: [launcher],
      cwd: repository,
      env: {
        ...process.env,
        HOME: home,
        TMPDIR: root,
        CODEX_HOME: join(root, 'codex'),
        ELECTRON_RUN_AS_NODE: '',
        ELECTRON_RENDERER_URL: '',
        CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
        CLAUDE_CONFIG_DIR: join(root, 'claude'),
      },
      timeout: 30000,
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    await page.waitForSelector('.main-window')
    const dock = page.locator('.dock-heading')
    await dock.waitFor()
    const wizard = page.getByRole('button', { name: '关闭首次使用' })
    if (await wizard.isVisible()) await wizard.click()
    if ((await dock.getAttribute('aria-expanded')) === 'false') await dock.click()
    await page.locator('.dock-recover').waitFor()
    return page
  }

  async function snapshot(page) {
    return page.evaluate(async (workspace) => {
      const identity = await window.cclinkStudio.identity.getLocalIdentity()
      const state = await window.cclinkStudio.workspaceState.get(
        workspace,
        `local:${identity.localId}`,
      )
      return state.sections.agentConversations
    }, workspace)
  }

  const codex = join(root, 'codex', 'archived_sessions')
  const claude = join(root, 'claude', 'projects', workspace.replace(/[^a-z0-9]/gi, '-'))
  await Promise.all([codex, claude].map((path) => mkdir(path, { recursive: true })))
  const rollout = join(codex, 'rollout-abc.jsonl.zst')
  const transcript = join(claude, 'xyz.jsonl')
  const lines = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
  await writeFile(
    rollout,
    zstdCompressSync(
      Buffer.from(
        lines([
          {
            timestamp: 1000,
            type: 'session_meta',
            payload: { id: 'abc', cwd: workspace, originator: 'Codex Desktop', source: 'vscode' },
          },
          {
            timestamp: 2000,
            type: 'event_msg',
            payload: { type: 'task_started', turn_id: 'first' },
          },
          {
            timestamp: 3000,
            type: 'event_msg',
            payload: { type: 'user_message', message: 'Synthetic Codex' },
          },
          {
            timestamp: 4000,
            type: 'event_msg',
            payload: { type: 'agent_message', message: 'Codex reply' },
          },
        ]),
      ),
    ),
  )
  const row = (type, uuid, parentUuid, content, timestamp) => ({
    type,
    uuid,
    parentUuid,
    message: { content },
    timestamp,
    cwd: workspace,
    sessionId: 'xyz',
    entrypoint: 'cli',
  })
  await writeFile(
    transcript,
    lines([
      row('user', 'u', null, 'Synthetic Claude', 1000),
      row('assistant', 'a', 'u', 'Claude reply', 2000),
    ]),
  )
  const hashes = () =>
    Promise.all(
      [rollout, transcript].map(async (file) =>
        createHash('sha256')
          .update(await readFile(file))
          .digest('hex'),
      ),
    )
  const initial = await hashes()
  async function open(page) {
    await page.locator('.dock-recover').click()
    return page.locator('.codex-recovery-dialog')
  }
  async function apply(dialog, count) {
    const boxes = dialog.getByRole('checkbox')
    await boxes.first().waitFor()
    assert.equal(await boxes.count(), count)
    for (const box of await boxes.all()) {
      assert.equal(await box.isChecked(), false)
      await box.check()
    }
    await dialog.locator('.codex-recovery-primary').click()
    await dialog.locator('ul[role=status] li').first().waitFor()
    assert.equal(await dialog.locator('ul[role=status] li').count(), count)
    assert.equal(await dialog.locator('.codex-recovery-failed').count(), 0)
    await dialog.getByText('关闭', { exact: true }).click()
  }
  async function check(page) {
    const saved = Object.values((await snapshot(page)).conversations).filter((c) => c.importedFrom)
    assert.equal(saved.length, 2)
    for (const c of saved) {
      const codex = c.title === 'Synthetic Codex'
      assert.equal(c.sessionId, null)
      assert.deepEqual(
        c.importedFrom,
        codex
          ? { source: 'codex', sessionId: 'abc', lastTurnId: 'first' }
          : { source: 'claude', sessionId: 'xyz', lastTurnId: 'u' },
      )
      assert.equal(c.messages[1].content[0].text, codex ? 'Codex reply' : 'Claude reply')
      await page
        .locator('.dock-session-open[data-conversation-id="' + c.id + '"]')
        .first()
        .waitFor()
    }
  }
  let page = await launch()
  await apply(await open(page), 2)
  await check(page)
  await app.close()
  app = null
  page = await launch()
  await check(page)
  const dialog = await open(page)
  await dialog.getByText('没有可导入的会话').waitFor()
  await dialog.getByText('关闭', { exact: true }).click()
  assert.deepEqual(await hashes(), initial)
  await appendFile(
    transcript,
    lines([
      row('user', 'u2', 'a', 'Second', 3000),
      row('assistant', 'a2', 'u2', 'Second reply', 4000),
    ]),
  )
  const updated = await hashes()
  await apply(await open(page), 1)
  const copies = Object.values((await snapshot(page)).conversations).filter(
    (c) => c.importedFrom?.source === 'claude',
  )
  assert.equal(copies.length, 1)
  assert.equal(copies[0].importedFrom.lastTurnId, 'u2')
  assert.equal(copies[0].messages.length, 4)
  assert.deepEqual(await hashes(), updated)
  console.log('PASS import, restart, deduplication, append and source integrity')
} finally {
  try {
    await app?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
    process.off('exit', cleanupFailedLaunch)
  }
}
