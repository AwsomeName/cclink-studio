// Built Studio, isolated home and local bare Git remote. No live agents, accounts or publishing.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeHome, firstUse, writeDiary, SPACE_DIARY } from './diary-acceptance-lib.mjs'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-cleanup-')))
console.log('Isolated profile', root)
const s = await makeHome(root, 'demo', { browserAutomationMode: 'legacy-cdp' })
const old = join(s.home, 'old-project'),
  remote = join(s.home, 'shared.git')
const git = (dir, ...args) =>
  execFileSync('git', ['-c', 'credential.helper=', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()
const launch = async () => {
  const page = await s.launch({
    HOME: s.home,
    CFFIXED_USER_HOME: s.home,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  })
  page.on('dialog', (d) => void d.accept())
  return page
}
async function sync(page, path, setup = false) {
  for (let n = 0; n < 30; n++) {
    const result = await page.evaluate(
      ({ path, url }) =>
        window.cclinkStudio.git.transfer({
          action: 'diary-sync',
          workspacePath: path,
          ...(url ? { url, trigger: 'setup' } : {}),
        }),
      { path, url: setup ? remote : undefined },
    )
    if (result.success) {
      assert.equal(result.snapshot.remoteUrl, remote, 'missing personal sync binding')
      return
    }
    if (!/正在执行|同步期间内容发生变化/.test(result.error?.message ?? ''))
      throw Error(JSON.stringify(result.error))
    await page.waitForTimeout(500)
  }
  throw Error('sync timeout')
}
async function save(page, path, title) {
  return await page.evaluate(
    async ({ workspacePath, title }) => {
      const result = await window.cclinkStudio.scheduledTasks.save({
        workspacePath,
        title,
        instruction: '整理参考资料。',
        schedule: { kind: 'once', runAt: Date.now() + 86400000, timezone: 'Asia/Shanghai' },
        resources: [{ kind: 'workspace' }],
        outputPolicy: {
          directory: '资料',
          fileNameTemplate: '{date}-整理.md',
          mode: 'create-only',
        },
        enable: true,
      })
      if (!result.success) throw Error(JSON.stringify(result.error))
      return result.task
    },
    { workspacePath: path, title },
  )
}
const inspect = (page, path) =>
  page.evaluate(
    async (path) => (await window.cclinkStudio.scheduledTasks.inspect(path)).tasks,
    path,
  )
try {
  git(root, 'init', '--bare', '--initial-branch=main', remote)
  let page = await launch()
  const personal = await firstUse(s, { disableAutomation: true })
  const note = '测试日记.md'
  await writeDiary(personal, SPACE_DIARY, note, 'before\n')
  await sync(page, personal, true)
  git(root, 'clone', remote, old)
  await s.pickDirectory(old)
  await page
    .getByRole('button', { name: /新建.打开/ })
    .first()
    .click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  const tab = page.locator('[data-project-path$="/old-project"]').first()
  await tab.waitFor()
  const oldTasks = [await save(page, old, '每日简报'), await save(page, old, '每周计划和总结')]
  const workspaceId = oldTasks[0].activation.workspaceId
  await tab.click({ button: 'right' })
  await page.getByText('关闭项目', { exact: true }).last().click()
  await page.getByRole('button', { name: '仅关闭视图' }).click()
  await tab.waitFor({ state: 'detached' })
  await page.locator('.personal-diary-home').first().waitFor()
  const protectedTask = await save(page, personal, '每日简报')
  await sync(page, personal)
  await s.close()
  // Age only the isolated strip record. Keep real time for the scheduler and Git sync.
  const stateFile = join(s.profile, 'workspace-state.json')
  const state = JSON.parse(await readFile(stateFile, 'utf8'))
  const strip = Object.values(state.workspaces)
    .map((snapshot) => snapshot.sections.projectStrip)
    .find((item) => item?.closedAt?.[old])
  assert.ok(strip, 'closing a project should persist its local closure time')
  strip.closedAt[old] = Date.now() - 8 * 86400000
  await writeFile(stateFile, JSON.stringify(state))
  const runs = oldTasks.map(({ definition: d }) => {
    const id = randomUUID()
    return {
      schemaVersion: 2,
      id,
      occurrenceKey: 'manual:' + workspaceId + ':' + d.id + ':' + id,
      taskId: d.id,
      taskRevision: d.revision,
      taskExecutionDigest: d.executionDigest,
      workspaceId,
      workspaceRef: { kind: 'local', path: old },
      conversationId: '',
      trigger: 'manual',
      scheduledFor: null,
      status: 'failed',
      currentStep: '测试失败',
      createdAt: Date.now() - 100,
      startedAt: Date.now() - 100,
      finishedAt: Date.now(),
    }
  })
  await writeFile(
    join(s.profile, 'scheduled-tasks', 'runs.json'),
    JSON.stringify({ schemaVersion: 2, runs }),
  )
  const now = new Date().toISOString()
  const affair = {
    id: randomUUID(),
    kind: 'generic',
    workspaceId,
    title: '旧网页事务',
    objective: '仅供测试',
    status: 'paused',
    principalId: randomUUID(),
    websiteIds: [],
    accountIds: [],
    materials: [],
    flow: {
      version: 1,
      nodes: [
        {
          id: randomUUID(),
          type: 'web-task',
          title: '准备',
          status: 'ready',
          executor: 'ai',
          accountIds: [],
          materialIds: [],
          successCriteria: [],
          availableTransitions: [],
          createdAt: now,
          updatedAt: now,
        },
      ],
      edges: [],
    },
    attempts: [],
    waitPlans: [],
    flowProposals: [],
    events: [],
    workspaceRef: { kind: 'local', path: old },
    createdAt: now,
    updatedAt: now,
  }
  await mkdir(join(s.profile, 'web-affairs'), { recursive: true })
  await writeFile(
    join(s.profile, 'web-affairs', 'web-affairs.json'),
    JSON.stringify({ schemaVersion: 9, revision: 1, affairs: [affair] }),
  )
  page = await launch()
  const panel = page.locator('.status-bar-running-work')
  await page.locator('.personal-diary-home').first().waitFor()
  await sync(page, personal)
  const before = git(old, 'status', '--porcelain')
  const beforeCommit = git(remote, 'rev-parse', 'main')
  const personalHead = git(personal, 'rev-parse', 'HEAD')
  const preserved = (await inspect(page, old)).filter(
    (t) => !oldTasks.some((reviewed) => t.definition.id === reviewed.definition.id),
  )
  const settingsBefore = await readFile(
    join(personal, '.cclink-studio/workspace-settings.json'),
    'utf8',
  )
  await page.waitForFunction(() =>
    document.querySelector('.status-bar-running-work')?.title.includes('2 失败 · 1 已暂停'),
  )
  await panel.click()
  await page.getByText('管理已关闭项目', { exact: true }).click()
  const modal = page.locator('.work-cleanup')
  await modal.getByRole('button', { name: /old-project/ }).click()
  await modal.getByText('旧网页事务').waitFor()
  assert.equal(await modal.locator('input:checked').count(), 3)
  await modal.getByRole('button', { name: /确认清理/ }).click()
  await modal.getByRole('button', { name: '完成', exact: true }).click()
  // No recent closure remains. Once the two failures and paused affair are handled,
  // the old root should disappear from both the chooser and search.
  await panel.click()
  await page.getByText('管理已关闭项目', { exact: true }).click()
  await modal.getByText('暂无需要显示的已关闭项目').waitFor()
  await modal.getByRole('searchbox').fill('old-project')
  await modal.getByText('没有匹配的已关闭项目').waitFor()
  await modal.getByRole('button', { name: '取消' }).click()
  assert.equal(await page.locator('[data-project-path$="/old-project"]').count(), 0)
  assert.equal(git(old, 'status', '--porcelain'), before)
  assert.equal(git(remote, 'rev-parse', 'main'), beforeCommit)
  assert.equal(git(personal, 'rev-parse', 'HEAD'), personalHead)
  await writeDiary(personal, SPACE_DIARY, note, 'after\n')
  await sync(page, personal)
  assert.equal(git(remote, 'show', 'main:' + SPACE_DIARY + '/' + note), 'after')
  await s.close()
  const peer = join(root, 'peer')
  git(root, 'clone', remote, peer)
  await writeDiary(peer, SPACE_DIARY, note, 'received\n')
  git(peer, 'add', '--', SPACE_DIARY + '/' + note)
  git(
    peer,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'peer edit',
  )
  git(peer, 'push', 'origin', 'main')
  page = await launch()
  await page.locator('.personal-diary-home').first().waitFor()
  await s.app.evaluate(({ app, BrowserWindow }) => {
    app.focus({ steal: true })
    BrowserWindow.getAllWindows()[0].focus()
  })
  await page.waitForFunction(() => window.cclinkStudio.window.isForeground())
  for (let i = 0; i < 100; i++) {
    if ((await readFile(join(personal, SPACE_DIARY, note), 'utf8')) === 'received\n') break
    await page.waitForTimeout(250)
  }
  const autoReceived = await readFile(join(personal, SPACE_DIARY, note), 'utf8')
  if (autoReceived !== 'received\n') {
    console.log(
      'automatic sync diagnostics',
      await page.evaluate((p) => window.cclinkStudio.git.getPersonalSpaceSyncStatus(p), personal),
    )
    await sync(page, personal)
    console.log('manual sync readback', await readFile(join(personal, SPACE_DIARY, note), 'utf8'))
  }
  const tasks = (await inspect(page, old)).filter((t) =>
    oldTasks.some((reviewed) => t.definition.id === reviewed.definition.id),
  )
  assert.equal(tasks.length, 2)
  assert.deepEqual(
    (await inspect(page, old)).filter(
      (t) => !oldTasks.some((reviewed) => t.definition.id === reviewed.definition.id),
    ),
    preserved,
  )
  assert.equal(
    await readFile(join(personal, '.cclink-studio/workspace-settings.json'), 'utf8'),
    settingsBefore,
  )
  assert.ok(
    tasks.every(
      (t) => !t.activation.enabled && t.latestRun.status === 'failed' && t.latestRun.handledAt,
    ),
  )
  assert.ok(
    (await inspect(page, personal)).some(
      (t) => t.activation.enabled && t.definition.id === protectedTask.definition.id,
    ),
  )
  const read = await page.evaluate(
    (scope) => window.cclinkStudio.workspaceState.backgroundWork(scope),
    { path: old, workspaceId, action: 'inspect', closed: true },
  )
  assert.ok(read.success && read.affairs.some((w) => w.id === affair.id && w.archivedAt))
  const denied = await page.evaluate(
    (scope) => window.cclinkStudio.workspaceState.backgroundWork(scope),
    {
      path: personal,
      workspaceId: protectedTask.activation.workspaceId,
      action: 'check',
      closed: false,
    },
  )
  assert.equal(denied.success, false)
  await page.locator('.status-bar-running-work').click()
  await page.getByText('没有需要处理的事').waitFor()
  await page.keyboard.press('Escape')
  await s.pickDirectory(old)
  await page
    .getByRole('button', { name: /新建.打开/ })
    .first()
    .click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  const reopened = page.locator('[data-project-path$="/old-project"]').first()
  await reopened.waitFor()
  const planned = await save(page, old, '仅启用的任务')
  assert.ok(
    (await inspect(page, old)).some(
      (t) => t.definition.id === planned.definition.id && t.activation.enabled,
    ),
  )
  await reopened.click({ button: 'right' })
  await page.getByText('关闭项目', { exact: true }).last().click()
  await page.getByRole('button', { name: /关闭并停止后台工作/ }).click()
  await page.getByRole('button', { name: /清理并关闭/ }).click()
  await page.getByRole('button', { name: '完成并关闭项目' }).click()
  await reopened.waitFor({ state: 'detached' })
  assert.ok((await inspect(page, old)).every((t) => !t.activation.enabled))
  await page.locator('.status-bar-running-work').click()
  await page.getByText('管理已关闭项目', { exact: true }).click()
  await page
    .locator('.work-cleanup')
    .getByRole('button', { name: /old-project/ })
    .waitFor()
  assert.equal(autoReceived, 'received\n', 'foreground sync after restart')
  console.log(
    'PASS seven-day list, cleanup, search, re-close, restart, history, fixed-root protection and Git sync',
  )
} catch (e) {
  if (s.page && !s.page.isClosed())
    console.log((await s.page.locator('body').innerText()).slice(-1650))
  throw e
} finally {
  await s.close()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
