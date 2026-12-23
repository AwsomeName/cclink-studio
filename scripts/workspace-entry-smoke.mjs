import { seedWorkspaceProfile, rememberOfflineProject } from './smoke-workspace-profile.mjs'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
import { writeFile, mkdir, realpath, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
const directory = await realpath(await mkdtemp(join(tmpdir(), 'studio-cross-check-')))
console.log('ROOT', directory)
const studio = createDevelopmentSmoke(import.meta.url, { directory })
const failed = []
const verify = (label, ok) => {
  console.log('GATE', label, ok ? 'PASS' : 'FAIL')
  if (!ok) failed.push(label)
}
let page
try {
  const path = join(studio.home, 'local-audit'),
    profile = join(directory, 'user-data'),
    hub = join(studio.home, 'source')
  await mkdir(path)
  await mkdir(profile)
  await mkdir(join(hub, 'projects'), { recursive: true })
  await mkdir(join(hub, 'changes'))
  await writeFile(
    join(hub, 'projects', 'registry.json'),
    JSON.stringify({
      projects: [{ id: 'sample', repo: null, state: 'unlinked', scope: '演示项目' }],
    }),
  )
  await seedWorkspaceProfile(profile, path, {
    version: 1,
    personal: null,
    company: null,
    legacyDefaultPath: '',
    hubDirectory: hub,
  })
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      lastWorkspacePath: path,
      recentWorkspacePaths: [path],
      notifyApproval: false,
      notifySuccess: false,
      notifyFailure: false,
    }),
  )
  page = (await studio.launch()).page
  page.setDefaultTimeout(9500)
  const ui = async () =>
    page.evaluate(async () => {
      const a = (await import('/src/stores/agent-store.ts')).useAgentStore.getState()
      const app = (await import('/src/stores/app-page-store.ts')).useAppPageStore.getState()
      const { inTabScope, useTabStore } = await import('/src/stores/tab-store.ts')
      const t = useTabStore.getState()
      const w = (await import('/src/stores/workspace-store.ts')).useWorkspaceStore.getState()
        .activeWorkspaceRef
      return {
        page: app.page,
        workspace: w.kind === 'local' ? w.path.split('/').at(-1) : (w.transport ?? w.kind),
        local: a.conversations[a.activeConversationId]?.input?.slice(0, 38),
        chat: a.selectedHubConversationId?.slice(-6),
        source: !!app.hubSource,
        tabs: t.tabs.map((x) => [x.type, inTabScope(x, t.tabScope), x.id === t.activeTabId]),
      }
    })
  const settle = async () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(1))),
        ),
    )
  const startup = page.getByRole('button', { name: '关闭首次使用', exact: true }).first()
  if (await startup.isVisible()) await startup.click()
  await page.locator('.project-strip-item.active').first().waitFor()
  await page.locator('.app-topbar-new').click()
  const composer = page.locator('textarea[aria-label="对话消息"]:visible')
  await composer.fill('KEEP_LOCAL_DRAFT')
  const fixed = (name) =>
    page.locator('.project-strip-spaces').getByRole('button', { name, exact: true })
  const wizard = page.getByRole('dialog', { name: '设置我的空间' })
  const openFirstUse = async (from) => {
    await fixed('我的空间').click()
    await wizard.waitFor()
    verify(
      `first use isolates the workbench from ${from}`,
      (await fixed('我的空间').getAttribute('aria-current')) === 'page' &&
        (await page.locator('.project-strip-item.active').count()) === 1 &&
        (await page
          .locator(
            '.workspace-sidebar-shell:visible, .agent-side-shell:visible, .agent-panel-center-shell:visible, .app-topbar-new:visible, .status-bar-workspace:visible',
          )
          .count()) === 0 &&
        (await composer.count()) === 0,
    )
  }
  const raw = [
    '---',
    'cclink: reminder/1',
    'id: ' + randomUUID(),
    'title: 审查用提醒',
    'timezone: Asia/Shanghai',
    '---',
    '',
    '## 提醒',
    '',
    '| 编号 | 触发规则 | 通知内容 |',
    '| --- | --- | --- |',
    '| water | 每天 23:54 | 测试 |',
    '',
  ].join('\n')
  const result = await page.evaluate(async (raw) => {
    const r = await window.cclinkStudio.scheduledTasks.reminder({
      action: 'create',
      scope: null,
      raw,
    })
    return [r.ok, r.error]
  }, raw)
  if (!result[0]) throw Error(result[1])
  const remote = {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: 'smoke-host',
    workspaceId: path,
    path,
    endpointName: 'Test',
    label: 'offline-test',
  }
  const switchTo = async (ref) =>
    page.evaluate(async (ref) => {
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef(ref, { confirmedRemote: true })
    }, ref)
  await rememberOfflineProject(page, remote)
  await switchTo(remote)
  await settle()
  verify('remote selected', (await ui()).workspace === 'codexhost')
  await openFirstUse('offline CodexHost')
  await page.locator('.project-strip-item[data-workspace-key]').click()
  await wizard.waitFor({ state: 'detached' })
  verify('cancel returns to offline remote', (await ui()).workspace === 'codexhost')
  await page.evaluate(async () =>
    (await import('/src/stores/app-page-store.ts')).useAppPageStore
      .getState()
      .openSettings('reminders'),
  )
  await page.getByRole('button', { name: '让 Agent 修改', exact: true }).first().click()
  await page.locator('.reminders').waitFor({ state: 'hidden' })
  await settle()
  verify('reminder in visible composer', (await composer.inputValue()).includes('reminder_save'))
  await switchTo({ kind: 'local', path })
  await settle()
  verify(
    'local draft preserved',
    (await ui()).local === 'KEEP_LOCAL_DRAFT' &&
      (await composer.inputValue()) === 'KEEP_LOCAL_DRAFT',
  )
  await openFirstUse('local')
  await wizard.getByRole('button', { name: /导入本地日记/ }).click()
  await wizard.getByRole('button', { name: '选择文件夹…' }).waitFor()
  await page.keyboard.press('Escape')
  await wizard.waitFor({ state: 'detached' })
  verify(
    'cancel keeps project and draft without creating a personal workspace',
    (await ui()).workspace === 'local-audit' &&
      (await composer.inputValue()) === 'KEEP_LOCAL_DRAFT' &&
      !(await page.evaluate(
        async () => (await window.cclinkStudio.workspaceState.getFixedSpaces()).personal,
      )),
  )
  await openFirstUse('local again')
  await wizard.getByRole('button', { name: /从已有仓库恢复/ }).click()
  const address = wizard.getByLabel('Git 项目地址')
  await address.fill('https://github.com/example/diary.git')
  await wizard.getByRole('button', { name: '去 GitHub 设置' }).click()
  await wizard.waitFor({ state: 'hidden' })
  await page.locator('.app-topbar-settings').click()
  await wizard.waitFor()
  verify(
    'settings preserves restore form',
    (await address.inputValue()) === 'https://github.com/example/diary.git',
  )
  await page.locator(`.project-strip-item[data-project-path="${path}"]`).click()
  await wizard.waitFor({ state: 'detached' })
  verify(
    'project tab returns to original draft',
    (await composer.inputValue()) === 'KEEP_LOCAL_DRAFT',
  )
  await fixed('项目管理').click()
  await page.locator('.hub-nav [data-route=engineering]').click()
  await page.locator('.hub-card').first().waitFor()
  await page.locator('.hub-context select').waitFor()
  await settle()
  verify('Hub activated', (await ui()).workspace === '项目管理')
  console.log('HUB', await ui())
  for (const [id, label] of [
    ['workspace.settings', '项目设置'],
    ['terminal.newTab', '新建终端 Terminal'],
  ]) {
    await page.evaluate(async () =>
      (await import('/src/stores/command-store.ts')).useCommandStore.getState().togglePalette(),
    )
    await page.locator('.command-palette-text').fill(id)
    const cmd = page.locator('.command-palette-item').filter({ hasText: label }).first()
    await cmd.click()
    await settle()
    console.log('COMMAND', id, await ui())
    const state = await ui()
    if (id === 'workspace.settings')
      verify(
        'source settings visible',
        await page.getByText('选择汇总目录', { exact: true }).first().isVisible(),
      )
    else
      verify(
        'active terminal tab',
        state.tabs.some(([type, , active]) => type === 'terminal' && active),
      )
    verify(
      id + ' no hidden tab',
      !state.tabs.some(
        ([kind, visible]) =>
          kind === (id === 'workspace.settings' ? 'settings' : 'terminal') && !visible,
      ),
    )
  }
  const inspect = async () =>
    page.evaluate(async () => {
      const sessions = await window.cclinkStudio.terminal.listSessions()
      return sessions.map((s) => [s.status, s.attachable, s.processId ?? null])
    })
  await page.locator('.terminal-pty-surface .xterm:visible').waitFor()
  const visibleTerminal = page.getByRole('tab', { selected: true, name: /Terminal|终端/ })
  await visibleTerminal.waitFor()
  const sessions = await inspect()
  verify(
    'visible shell only',
    sessions.filter(([status]) => status === 'running').length === (await visibleTerminal.count()),
  )
  console.log('SHELL', sessions)
  const info = await page.evaluate(async () => {
    const { visit } = await import('/src/features/reminders/reminder-navigation.ts')
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const a = useAgentStore.getState()
    const { getRunningProjectCounts } =
      await import('/src/features/agent-conversations/project-activity.ts')
    const id = a.selectedHubConversationId
    const c = a.conversations[id]
    let msg = 'ok'
    try {
      await visit(id)
    } catch (e) {
      msg = e.message
    }
    return {
      id: !!id,
      notification: msg,
      count:
        getRunningProjectCounts({ [id]: { ...c, loading: true } }).get(
          c.runtime.workspaceRef.path,
        ) ?? 0,
    }
  })
  verify('hub count', info.count === 1)
  verify('visit conversation', info.notification === 'ok')
  await settle()
  console.log('NOTIFICATION', info, await ui())
  await page.evaluate(async () => {
    const { startModelConversation } =
      await import('/src/features/agent-composer/start-model-conversation.ts')
    startModelConversation(
      'opencode',
      {
        id: 'agent:connection:demo',
        provider: 'openai',
        bindings: { opencode: { generation: 'a', model: 'test', effort: 'default' } },
      },
      'MODEL_DRAFT',
    )
  })
  await settle()
  verify(
    'new model draft visible',
    await composer.evaluateAll((els) => els.some((e) => e.value === 'MODEL_DRAFT')),
  )
  const conversation = await page.evaluate(
    async () =>
      (await import('/src/stores/agent-store.ts')).useAgentStore.getState()
        .selectedHubConversationId,
  )
  await switchTo({ kind: 'local', path })
  await settle()
  verify('back to local draft', (await composer.inputValue()) === 'KEEP_LOCAL_DRAFT')
  await page.evaluate(async (id) => {
    const { visitConversation } =
      await import('/src/features/agent-conversations/visit-conversation.ts')
    await visitConversation(id)
  }, conversation)
  await page.locator('.hub-context select').waitFor()
  await settle()
  verify(
    'notification restores the exact Hub chat from another project',
    (await ui()).workspace === '项目管理' && (await composer.inputValue()) === 'MODEL_DRAFT',
  )
  await openFirstUse('Hub')
  await wizard.getByRole('button', { name: '进入我的空间' }).click()
  await wizard.waitFor({ state: 'detached', timeout: 30000 })
  await page.locator('.personal-diary-home').first().waitFor()
  verify(
    'personal workspace owns the sidebar and composer after setup',
    (await ui()).workspace === '我的空间' &&
      (await page
        .locator('.workspace-sidebar-shell')
        .getByRole('button', { name: '今天', exact: true })
        .first()
        .isVisible()) &&
      !['KEEP_LOCAL_DRAFT', 'MODEL_DRAFT'].includes(await composer.inputValue()),
  )
  const day = async () =>
    page.evaluate(async () => {
      const d = (
        await import('/src/features/workspace-open/personal-diary-navigation.ts')
      ).useDiaryNavigation.getState()
      return [d.page, d.personal?.layout.home]
    })
  const pages = []
  for (const entry of ['palette', 'strip']) {
    await page.evaluate(async () =>
      (await import('/src/features/workspace-open/personal-diary-navigation.ts')).useDiaryNavigation
        .getState()
        .setPage('计划'),
    )
    await settle()
    if (entry === 'palette') {
      await page.evaluate(async () =>
        (await import('/src/stores/command-store.ts')).useCommandStore.getState().togglePalette(),
      )
      await page.locator('.command-palette-text').fill('workspace.open-default')
      await page
        .locator('.command-palette-item')
        .filter({ hasText: '打开我的空间' })
        .first()
        .click()
    } else await fixed('我的空间').click()
    await settle()
    console.log('PERSONAL', entry, await day())
    pages.push((await day())[0])
  }
  verify('personal entry parity', pages[0] === pages[1])
  await page.locator(`.project-strip-item[data-project-path="${path}"]`).click()
  await page.locator(`.project-strip-item[data-project-path="${path}"].active`).waitFor()
  verify('original draft survives setup', (await composer.inputValue()) === 'KEEP_LOCAL_DRAFT')
  console.log('FAILED', failed)
  if (failed.length) process.exitCode = 1
} catch (e) {
  console.log(
    'Error',
    e.message,
    (
      await page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(0, 470),
  )
  process.exitCode = 1
} finally {
  try {
    await studio.stop()
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
    console.log('CLEAN', directory)
  }
}
