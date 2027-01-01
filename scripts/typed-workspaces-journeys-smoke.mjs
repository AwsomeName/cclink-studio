import { pinnedNames, selectCapability } from './sidebar-entry-lib.mjs'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const exec = promisify(execFile)
import assert from 'node:assert/strict'
import { cp, rm, mkdtemp, mkdir, writeFile, readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import electronPath from 'electron'
import { closeFirstUseDialog } from './first-use-dialog.mjs'
import { createFromTabMenu } from './tab-create-menu.mjs'
const root = await realpath(await mkdtemp(join(homedir(), '.cclink-typed-smoke-')))
const workspace = join(root, 'home/woniu-forward')
let profile = join(root, 'profile')
const home = join(root, 'home')
await Promise.all([workspace, profile, home].map((p) => mkdir(p, { recursive: true })))
const diaryDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date())
const now = new Date(diaryDate + 'T12:00:00')
const month = String(now.getMonth() + 1).padStart(2, '0')
const day = month + String(now.getDate()).padStart(2, '0')
const filename = day + '_周' + '日一二三四五六'[now.getDay()] + '.md'
const directory = '000-个人计划/' + now.getFullYear() + '/' + month
await mkdir(join(workspace, directory), { recursive: true })
await mkdir(join(workspace, '000-个人计划', String(now.getFullYear()), '周计划'), {
  recursive: true,
})
await mkdir(join(workspace, directory, '1117_周二.assets'), { recursive: true })
const originals = new Map([
  [join(workspace, directory, '1117_周二.assets/原附件.txt'), '模拟原附件，保持原位'],
  [join(workspace, directory, filename), '# 今日打卡\n原日记保持不变\n'],
  [join(workspace, '000-个人计划/一日生活计划.md'), '# 一日生活计划\n原计划保持不变\n'],
  [
    join(workspace, '000-个人计划', String(now.getFullYear()), '周计划/本周.md'),
    '# 本周计划\n继续研究\n',
  ],
])
for (const [path, content] of originals) await writeFile(path, content)
await writeFile(
  join(profile, 'settings.json'),
  JSON.stringify({
    markdownAutoSave: false,
    componentSetupPageSeenVersion: 2,
    browserAutomationMode: 'legacy-cdp',
    claudeRuntimeSource: 'system',
    lastWorkspacePath: workspace,
    recentWorkspacePaths: [workspace],
    startupWorkspaceTarget: 'resume',
  }),
)
await writeFile(
  join(profile, 'workspace-state.json'),
  JSON.stringify({
    version: 2,
    workspaces: {},
    localWorkspaces: {
      fixture: {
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
const launcher = join(root, 'launch.cjs')
await writeFile(
  launcher,
  `const {app}=require('electron'); app.setPath('home',process.env.STUDIO_SIMULATED_HOME);app.setPath('documents',process.env.STUDIO_SIMULATED_HOME);app.setAppPath(${JSON.stringify(resolve('.'))});require(${JSON.stringify(resolve('out/main/index.js'))});`,
)
let app
const saveFailures = []
async function launch() {
  app = await _electron.launch({
    executablePath: electronPath,
    args: [launcher],
    env: {
      ...process.env,
      HOME: profile === join(root, 'profile') ? home : join(home, '新电脑家目录'),
      STUDIO_SIMULATED_HOME: profile === join(root, 'profile') ? home : join(home, '新电脑家目录'),
      ELECTRON_RUN_AS_NODE: '',
      ELECTRON_RENDERER_URL: '',
      CCLINK_STUDIO_TEST_USER_DATA_PATH: profile,
      CLAUDE_CONFIG_DIR: join(root, 'claude'),
    },
    timeout: 30000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    console.log('UI:', message.text())
    if (message.text().includes('工作台状态分区保存失败')) saveFailures.push(message.text())
  })
  await page.waitForSelector('.main-window')
  return page
}

async function activate(tab) {
  const path = await tab.getAttribute('data-project-path')
  await tab.click()
  await page.waitForFunction(
    (path) =>
      document
        .querySelector('.project-strip-item[aria-current="page"]:enabled')
        ?.getAttribute('data-project-path') === path,
    path,
  )
}
async function navigation() {
  const toNav = page.locator('[data-project-nav-button]:not([aria-pressed="true"])')
  if (await toNav.isVisible()) await toNav.click()
}
async function leaveStudioSettings() {
  const back = page.locator('#studio-settings-page').getByRole('button', { name: '返回工作台' })
  if (await back.isVisible()) await back.click()
}
async function settings() {
  await leaveStudioSettings()
  await page
    .locator('#workspace-sidebar')
    .getByRole('button', { name: '项目设置', exact: true })
    .click()
}
const git = async (cwd, args) =>
  (
    await exec('git', ['-c', 'credential.helper=', ...args], {
      cwd,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
  ).stdout.trim()
async function setLayout(layout) {
  const actions = page.locator('.app-topbar-agent-actions')
  const wanted = layout === 'standard' ? '当前对话' : '收起对话面板'
  const button = actions.getByRole('button', { name: wanted, exact: true })
  if (await button.isVisible()) await button.click()
  assert.equal(await page.locator('.tab-create-actions select').count(), 0)
}
let page
const server = createServer((_request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8')
  response.end(
    '<html><body style="width:auto"><h1>器件资料验收</h1><p>本地网页原内容</p></body></html>',
  )
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browserUrl = `http://127.0.0.1:${server.address().port}/parts`
async function pick(path) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, path)
}
async function createProject(type, name) {
  await pick(home)
  await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
  await page.getByRole('button', { name: '新建项目…', exact: false }).click()
  await page
    .getByRole('region', { name: '新建项目表单' })
    .locator('.wo-types')
    .getByRole('button', { name: type === 'electronics' ? '电子开发' : '公司' })
    .click()
  await page.getByLabel('新项目名称', { exact: true }).fill(name)
  await page.getByRole('button', { name: '选择父目录', exact: true }).click()
  await page.getByRole('button', { name: '仅在本机创建', exact: true }).click()
  await page.locator('.workspace-open-surface').waitFor({ state: 'hidden' })
  return join(home, name)
}
try {
  page = await launch()
  // Fixture tasks are created through the real service; all project use below is through UI.
  const tasks = await page.evaluate(async (path) => {
    await window.cclinkStudio.workspaceState.listLocalWorkspaces()
    await window.cclinkStudio.workspaceState.get(path)
    const tasks = []
    for (const title of ['每日简报', '每周计划和总结']) {
      const result = await window.cclinkStudio.scheduledTasks.save({
        workspacePath: path,
        title,
        instruction: '读取项目内日记，未知事实留空',
        schedule: { kind: 'daily', time: '23:59', timezone: 'Asia/Shanghai' },
        resources: [{ kind: 'workspace' }],
        outputPolicy: {
          directory: '000-个人计划',
          fileNameTemplate: '{date}.md',
          mode: 'create-only',
        },
        enable: false,
      })
      if (!result.success) throw Error(result.error.message)
      tasks.push(result.task)
    }
    return tasks
  }, workspace)
  for (const task of tasks) {
    const path = join(workspace, '.cclink-studio/scheduled-tasks', task.definition.id + '.json')
    originals.set(path, await readFile(path, 'utf8'))
  }
  await settings()
  await page.getByLabel('项目类型', { exact: true }).selectOption('diary')
  await page.getByLabel('项目内日记目录（随项目配置保存）', { exact: true }).check()
  await page.getByLabel('项目内日记目录', { exact: true }).fill('000-个人计划')
  await page.getByRole('button', { name: '保存项目设置', exact: true }).click()
  await page
    .getByText('项目设置已保存，首页与侧栏已切换为日记类型；原文件与任务保持原位。', {
      exact: true,
    })
    .waitFor()
  const saved = JSON.parse(
    await readFile(join(workspace, '.cclink-studio/workspace-settings.json'), 'utf8'),
  )
  assert.equal(saved.type, 'diary')
  assert.equal(saved.diary.directory, '000-个人计划')
  await page.locator('[data-home-tab]').first().click()
  await page.getByText('原日记保持不变', { exact: true }).waitFor()
  await page.screenshot({ path: join(root, 'diary-navigation.png') })
  const rail = page.locator('#workspace-sidebar')
  const initialWidth = (await rail.boundingBox()).width
  await selectCapability(page, '文件')
  assert.equal(await rail.locator('.activity-bar').count(), 1)
  assert.equal((await rail.boundingBox()).width, initialWidth)
  for (const dir of ['000-个人计划', String(now.getFullYear()), month]) {
    const row = rail.getByRole('treeitem', { name: dir, exact: true })
    const item = rail
      .locator('.file-tree-item')
      .filter({ has: page.locator('.file-tree-name').getByText(dir, { exact: true }) })
    const target = (await row.count()) ? row : item
    if ((await target.getAttribute('aria-expanded')) !== 'true') await target.click()
  }
  await page.screenshot({ path: join(root, 'diary-tree.png') })
  await rail.locator('.file-tree-name').getByText(filename, { exact: true }).click()
  const editor = page.locator('.tiptap[contenteditable="true"]')
  await editor.waitFor()
  await page.screenshot({ path: join(root, 'diary-edit.png') })
  await editor.press('ControlOrMeta+End')
  await editor.press('End')
  await page.keyboard.insertText('（验收草稿）')
  await navigation()
  assert.match(await editor.innerText(), /验收草稿/)
  await page.screenshot({ path: join(root, 'diary-back.png') })
  await selectCapability(page, '文件')
  await rail.locator('.file-tree-item.selected').getByText(filename, { exact: true }).waitFor()
  assert.match(await editor.innerText(), /验收草稿/)
  await page.screenshot({ path: join(root, 'diary-return.png') })
  await navigation()

  const studioSettings = page
    .locator('.app-topbar-right')
    .getByRole('button', { name: 'Studio 设置' })
  await settings()
  await page.getByRole('heading', { name: '项目设置 · woniu-forward' }).waitFor()
  assert.equal(await page.locator('.settings-nav').count(), 0)
  await page.screenshot({ path: join(root, 'navigation-diary-settings.png') })
  await selectCapability(page, '定时整理')
  for (const title of ['每日简报', '每周计划和总结'])
    await page.locator('.diary-task-row').filter({ hasText: title }).waitFor()
  await page.screenshot({ path: join(root, 'diary-tasks.png') })
  await git(workspace, ['init', '--initial-branch=main'])
  await git(workspace, ['config', 'user.name', 'Acceptance'])
  await git(workspace, ['config', 'user.email', 'test@example.invalid'])
  // Diary projects have no Git section in their settings; share only the project configuration.
  await git(workspace, ['add', '-f', '.cclink-studio/workspace-settings.json'])
  assert.equal(
    await git(workspace, ['diff', '--cached', '--name-only']),
    '.cclink-studio/workspace-settings.json',
  )
  await git(workspace, ['add', '000-个人计划'])
  await git(workspace, ['commit', '-m', 'Portable diary project'])
  const remote = join(home, 'journey.git')
  await git(home, ['init', '--bare', '--initial-branch=main', remote])
  await git(workspace, ['remote', 'add', 'origin', remote])
  await git(workspace, ['push', '-u', 'origin', 'main'])
  // A company and a separate engineering project share files through links, not copies.
  const engineering = await createProject('electronics', '眼镜研发')
  await page.locator('.workspace-brief').getByRole('button', { name: '生产检查' }).waitFor()
  await settings()
  assert.equal(await page.getByLabel('本机侧栏设置').count(), 0)
  assert((await pinnedNames(page)).includes('浏览器'))
  await page.locator('.activity-all').click()
  await page.locator('.activity-popup').getByRole('button', { name: '终端', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  const mdPath = join(engineering, '说明.md')
  await writeFile(mdPath, '# 工程说明\n独立工程原文\n')
  const stl =
    'solid sample\n facet normal 0 0 1\n outer loop\n vertex 0 0 0\n vertex 10 0 0\n vertex 0 10 0\n endloop\n endfacet\nendsolid sample\n'
  await writeFile(join(engineering, '外壳.stl'), stl)
  const company = await createProject('company', '模拟公司')
  assert.equal(await page.getByRole('group', { name: '常用工具', exact: true }).count(), 0)
  await page.getByLabel('公司显示名称', { exact: true }).fill('模拟公司')
  await page.getByRole('button', { name: '开始使用', exact: true }).click()
  await page
    .locator('.company-overview-heading')
    .getByRole('heading', { name: '模拟公司', exact: true })
    .waitFor()
  const companyTab = page.locator(`.project-strip-item[data-project-path="${company}"]`)
  assert.equal(
    await page
      .locator('.project-strip')
      .getByRole('button', { name: '我的公司', exact: true })
      .count(),
    1,
  )
  await companyTab.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '关闭项目', exact: true }).click()
  await companyTab.waitFor({ state: 'detached' })
  const history = page.getByRole('button', { name: '历史项目', exact: true })
  await history.click()
  await page.locator('.project-strip-history-wrap').getByText('模拟公司', { exact: true }).waitFor()
  await history.click()
  await pick(company)
  await page
    .locator('.project-strip-spaces')
    .getByRole('button', { name: '我的公司', exact: true })
    .click()
  await page.getByRole('button', { name: '选择本机文件夹', exact: true }).click()
  await page.locator(`.project-strip-space.active[data-project-path="${company}"]`).waitFor()
  assert.equal(
    await page.evaluate(
      async () => (await window.cclinkStudio.workspaceState.getFixedSpaces()).company.workspacePath,
    ),
    company,
  )
  console.log(
    'PASS project settings persisted and fixed company reopened from the selected local folder',
  )
  assert.equal(await companyTab.innerText(), '我的公司')
  assert.equal(await companyTab.evaluate((button) => button.draggable), false)
  await companyTab.click({ button: 'right' })
  assert.equal(
    await page.getByRole('menuitem', { name: /关闭项目/ }).getAttribute('aria-disabled'),
    'true',
  )
  assert.equal(await page.getByRole('menuitem', { name: /解除固定|固定项目/ }).count(), 0)
  await page.keyboard.press('Escape')
  await navigation()
  await selectCapability(page, '业务项目')
  await page.getByRole('button', { name: '创建业务项目', exact: true }).click()
  await page.getByLabel('业务项目名称', { exact: true }).fill('智能眼镜')
  await page.getByRole('button', { name: '创建并打开业务', exact: true }).click()
  await page.getByRole('heading', { name: '智能眼镜', exact: true }).waitFor()
  await pick(engineering)
  await page.getByRole('button', { name: '关联已有工程', exact: true }).click()
  const record = page.locator('.company-row').filter({ hasText: '关联工程' })
  await record.getByText('眼镜研发', { exact: true }).waitFor()
  await page.screenshot({ path: join(root, 'company-linked-engineering.png') })
  await record.getByRole('button', { name: '打开原记录', exact: true }).click()
  await page.locator('.workspace-brief').getByRole('button', { name: '生产检查' }).waitFor()
  assert((await pinnedNames(page)).includes('浏览器'))
  await page.locator('.activity-all').click()
  await page.locator('.activity-popup').getByRole('button', { name: '终端', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.workspace-brief').getByRole('button', { name: '生产检查' }).click()
  await page.locator('.activity-panel[data-panel="production"]').waitFor()
  await page.screenshot({ path: join(root, 'engineering-home-audit.png') })
  await selectCapability(page, '文件')
  await page.locator('.file-tree-name').getByText('外壳.stl', { exact: true }).click()
  await page.locator('.model-viewer canvas').waitFor()
  await page.waitForFunction(() => !document.querySelector('.model-viewer-overlay'))
  assert.equal(await page.locator('.model-viewer-error').count(), 0)

  await page.locator('.file-tree-name').getByText('说明.md', { exact: true }).click()
  await page.locator('.tiptap[contenteditable="true"]').waitFor()
  await setLayout('focus')
  await page
    .locator('.tiptap[contenteditable="true"]')
    .fill('工程说明\n独立工程原文\n版面切换继续编辑')
  await setLayout('standard')
  assert((await page.locator('.tiptap').innerText()).includes('版面切换继续编辑'))
  await createFromTabMenu(page, '网页')
  await page.getByRole('toolbar', { name: '本页栏' }).waitFor()
  await page.getByLabel('浏览器地址', { exact: true }).waitFor()
  await page.getByLabel('浏览器地址', { exact: true }).fill(browserUrl)
  assert.equal(await page.getByLabel('浏览器地址', { exact: true }).inputValue(), browserUrl)
  await page.getByLabel('浏览器地址', { exact: true }).press('Enter')
  for (let attempt = 0; attempt < 30; attempt++) {
    if (
      await app.evaluate(
        ({ webContents }, url) =>
          webContents
            .getAllWebContents()
            .some((content) => content.getURL() === url && !content.isLoading()),
        browserUrl,
      )
    )
      break
    await page.waitForTimeout(150)
  }
  for (const layout of ['focus', 'standard']) {
    await setLayout(layout)
    await page.waitForTimeout(250)
    const evidence = await app.evaluate(async ({ webContents }, url) => {
      const content = webContents.getAllWebContents().find((content) => content.getURL() === url)
      return {
        zoom: content.getZoomFactor(),
        title: await content.executeJavaScript('document.body.innerText'),
      }
    }, browserUrl)
    assert.equal(evidence.zoom, 1)
    assert(evidence.title.includes('器件资料验收'))
  }
  await page.locator('.tab-title').getByText('说明.md', { exact: true }).click()
  assert((await page.locator('.tiptap').innerText()).includes('版面切换继续编辑'))
  await page.locator('.file-tree-name').getByText('外壳.stl', { exact: true }).click()
  await page.locator('.model-viewer canvas').waitFor()
  await page.waitForFunction(() => !document.querySelector('.model-viewer-overlay'))
  assert.equal(await page.locator('.model-viewer-error').count(), 0)
  await setLayout('focus')
  await page.screenshot({ path: join(root, 'engineering-model-layout.png') })
  await activate(companyTab)
  await page.locator('[data-home-tab]').first().click()
  await page
    .locator('.company-overview-heading')
    .getByRole('heading', { name: '模拟公司', exact: true })
    .waitFor()
  await page.screenshot({ path: join(root, 'navigation-company.png') })
  await page
    .locator('.project-strip')
    .getByRole('button', { name: 'woniu-forward', exact: true })
    .click()
  await page.locator('.tab-title').getByText(filename, { exact: true }).click()
  await navigation()
  await selectCapability(page, '文件')
  await rail
    .getByRole('treeitem', { selected: true })
    .getByText(filename, { exact: true })
    .waitFor()
  assert.match(await editor.innerText(), /验收草稿/)
  await page.screenshot({ path: join(root, 'diary-after-company.png') })
  await activate(companyTab)
  await page.waitForFunction(() =>
    document.querySelector('.status-bar-workspace')?.textContent.includes('模拟公司'),
  )
  await navigation()

  assert.equal((await pinnedNames(page)).filter((label) => label === '定时整理').length, 0)
  await settings()
  await page.getByRole('heading', { name: '项目设置 · 模拟公司' }).waitFor()
  await page.screenshot({ path: join(root, 'navigation-company-settings.png') })
  await studioSettings.click()
  await page.locator('.settings-nav').waitFor()
  assert.equal(await page.locator('.workspace-settings-form').isVisible(), false)
  await page.screenshot({ path: join(root, 'navigation-studio-settings.png') })
  await settings()
  await page.getByRole('heading', { name: '项目设置 · 模拟公司' }).waitFor()
  const diaryTab = page
    .locator('.project-strip')
    .getByRole('button', { name: 'woniu-forward', exact: true })
  await activate(diaryTab)
  await settings()
  await page.getByRole('heading', { name: '项目设置 · woniu-forward' }).waitFor()
  assert.equal((await pinnedNames(page)).filter((label) => label === '业务项目').length, 0)
  await page.locator('[data-home-tab]').first().click()
  // The diary home edits the same document, unsaved draft included.
  await page.getByText('原日记保持不变（验收草稿）', { exact: true }).waitFor()
  await page.screenshot({ path: join(root, 'navigation-diary.png') })
  await activate(companyTab)
  await settings()
  await page.getByRole('heading', { name: '项目设置 · 模拟公司' }).waitFor()
  await writeFile(join(company, '公司模型.stl'), stl)
  await selectCapability(page, '文件')
  await page.locator('.file-tree-name').getByText('公司模型.stl', { exact: true }).click()
  await page.locator('.model-viewer canvas').waitFor()
  await page.waitForFunction(() => !document.querySelector('.model-viewer-overlay'))
  await navigation()
  assert.equal((await pinnedNames(page)).filter((label) => label === '业务项目').length > 0, true)
  await page.getByRole('button', { name: 'Studio 设置', exact: true }).click()
  await page.locator('.settings-nav').getByText('网站与账号', { exact: true }).click()
  await page.getByRole('heading', { name: '网站与账号', exact: true }).waitFor()
  await page.screenshot({ path: join(root, 'settings-management.png') })
  await page.locator('.settings-nav').getByText('数据源连接', { exact: true }).click()
  await page.getByText('添加 Elasticsearch', { exact: true }).waitFor()
  await page.screenshot({ path: join(root, 'data-connections-audit.png') })
  await page.locator('.settings-nav').getByText('CodexHost', { exact: true }).click()
  await page.getByRole('heading', { name: 'CodexHost', exact: true }).waitFor()
  await leaveStudioSettings()
  await page.locator('.activity-all').click()
  await page.getByRole('button', { name: '数据源', exact: true }).click()
  await page.getByRole('button', { name: '管理数据源连接 →', exact: true }).waitFor()
  assert.equal(
    await page.locator('.sidebar').getByText('添加 Elasticsearch', { exact: true }).count(),
    0,
  )
  for (const [path, bytes] of originals) assert.equal(await readFile(path, 'utf8'), bytes)
  await navigation()
  await selectCapability(page, '业务项目')
  await page.locator('.company-link').getByText('智能眼镜', { exact: true }).click()
  await page.getByRole('button', { name: '新建工程并关联', exact: true }).click()
  await pick(home)
  const form = page.getByRole('region', { name: '新建项目表单' })
  assert.equal(
    await form.getByRole('button', { name: '电子开发' }).getAttribute('aria-pressed'),
    'true',
  )
  await form.getByLabel('新项目名称', { exact: true }).fill('电源研发')
  await form.getByRole('button', { name: '选择父目录', exact: true }).click()
  await form.getByRole('button', { name: '仅在本机创建', exact: true }).click()
  await page.locator('.workspace-brief').getByRole('button', { name: '生产检查' }).waitFor()
  await activate(companyTab)
  await page.waitForFunction(() =>
    document.querySelector('.status-bar-workspace')?.textContent.includes('模拟公司'),
  )
  await navigation()
  await selectCapability(page, '业务项目')
  await page.locator('.company-link').getByText('智能眼镜', { exact: true }).click()
  await page
    .locator('.company-row')
    .filter({ hasText: '关联工程' })
    .getByText('电源研发', { exact: true })
    .waitFor()
  // Fixed labels are shortcuts; explicitly changing the referenced type must change its home.
  await settings()
  await page.getByLabel('项目类型', { exact: true }).selectOption('general')
  await page.getByRole('button', { name: '保存项目设置', exact: true }).click()
  await page.getByText('项目设置已保存；原文件与任务保持原位。', { exact: true }).waitFor()
  await activate(companyTab)
  await page.locator('[data-home-tab]').first().click()
  await page.getByRole('heading', { name: '模拟公司', exact: true }).waitFor()
  assert.equal((await pinnedNames(page)).filter((label) => label === '业务项目').length, 0)
  await settings()
  await page.getByLabel('项目类型', { exact: true }).selectOption('company')
  await page.getByRole('button', { name: '保存项目设置', exact: true }).click()
  await page.getByText('项目设置已保存；原文件与任务保持原位。', { exact: true }).waitFor()
  await activate(companyTab)
  await page.locator('[data-home-tab]').first().click()
  await page
    .locator('.company-overview-heading')
    .getByRole('heading', { name: '模拟公司', exact: true })
    .waitFor()
  await navigation()
  await selectCapability(page, '业务项目')
  await page.locator('.company-link').getByText('智能眼镜', { exact: true }).waitFor()
  const secondCompany = await createProject('company', '第二家公司')
  await page.getByLabel('公司显示名称', { exact: true }).fill('第二家公司')
  await page.getByRole('button', { name: '开始使用', exact: true }).click()
  await navigation()
  await selectCapability(page, '业务项目')
  assert.equal(
    await page.locator('.company-link').getByText('智能眼镜', { exact: true }).count(),
    0,
  )
  await page.keyboard.press('Meta+Shift+p')
  await page.getByPlaceholder('输入命令...').fill('打开公司账目')
  await page.locator('.command-palette-label').getByText('打开公司账目', { exact: true }).click()
  await page.waitForFunction(() =>
    document.querySelector('.tab.active')?.textContent.includes('公司账目'),
  )
  assert(
    (await page.locator('.status-bar-workspace').getAttribute('title')).includes(secondCompany),
  )
  assert.equal(await page.locator('.activity-nav-current').innerText(), '公司账目')
  await page.screenshot({ path: join(root, 'second-company-audit.png') })
  // New-machine simulation: fresh application profile, no prior local paths, tasks or bindings.
  await app.close()
  app = null
  await mkdir(join(home, '新电脑家目录'))
  profile = join(root, 'new-mac-profile')
  await mkdir(profile)
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 2,
      browserAutomationMode: 'legacy-cdp',
      claudeRuntimeSource: 'system',
    }),
  )
  page = await launch()
  await closeFirstUseDialog(page)
  const strip = page.locator('.project-strip')
  await strip.getByRole('button', { name: '我的空间', exact: true }).waitFor()
  assert.equal(await strip.getByRole('button', { name: '我的公司', exact: true }).count(), 1)
  const downloads = join(home, '新电脑家目录', '新电脑资料')
  await mkdir(downloads)
  const copy = join(downloads, 'woniu-forward')
  await git(downloads, ['clone', remote, copy])
  const openExisting = async (path) => {
    await pick(path)
    await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
    await page.getByRole('button', { name: /打开已有项目/ }).click()
    await page.locator('.workspace-open-surface').waitFor({ state: 'hidden' })
    await page.getByText('原日记保持不变', { exact: true }).waitFor()
  }
  // The earlier folder was copied to this computer too; its tasks are imported into the clone.
  const earlier = join(home, '新电脑家目录', '旧电脑的 woniu-forward')
  await cp(workspace, earlier, { recursive: true })
  await openExisting(earlier)
  await openExisting(copy)
  await selectCapability(page, '定时整理')
  await page.getByText('还没有定时整理任务。', { exact: true }).waitFor()
  const importTasks = page.getByRole('button', { name: '导入原项目的定时任务', exact: true })
  await importTasks.click()
  await page.getByText(/^已导入 2 个：/).waitFor()
  const imported = await page.evaluate(
    (path) => window.cclinkStudio.scheduledTasks.inspect(path),
    copy,
  )
  assert.equal(imported.tasks.length, 2)
  assert(imported.tasks.every((task) => !task.activation.enabled))
  assert.deepEqual(
    imported.tasks.map((t) => t.definition.id).sort(),
    tasks.map((t) => t.definition.id).sort(),
  )
  await importTasks.click()
  await page.getByText('原项目的定时任务已经都在这里了。', { exact: true }).waitFor()
  assert.equal(
    (await page.evaluate((path) => window.cclinkStudio.scheduledTasks.inspect(path), copy)).tasks
      .length,
    2,
  )
  await page.screenshot({ path: join(root, 'new-mac-tasks-paused.png') })
  await settings()
  await page.getByLabel('项目显示名称', { exact: true }).fill('日常手记')
  await page.getByRole('button', { name: '保存项目设置', exact: true }).click()
  await page.getByText('项目设置已保存；原文件与任务保持原位。', { exact: true }).waitFor()
  await page
    .locator('.project-strip')
    .getByRole('button', { name: '日常手记', exact: true })
    .click()
  await page.getByText('原日记保持不变', { exact: true }).waitFor()
  await page.screenshot({ path: join(root, 'new-mac-diary.png') })
  await selectCapability(page, '定时整理')
  await page.locator('.diary-task-row').filter({ hasText: '每日简报' }).click()
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '在此设备启用', exact: true }).click()
  await page.getByRole('button', { name: '暂停', exact: true }).waitFor()
  const enabled = await page.evaluate(
    (path) => window.cclinkStudio.scheduledTasks.inspect(path),
    copy,
  )
  assert.equal(enabled.tasks.filter((task) => task.activation.enabled).length, 1)
  await page.getByRole('button', { name: /^后台工作/ }).click()
  const runningDialog = page.getByRole('region', { name: '后台工作' })
  await runningDialog.waitFor()
  assert.equal(await runningDialog.getByText('每日简报').count(), 0)
  await page.screenshot({ path: join(root, 'running-work.png') })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '暂停', exact: true }).click()
  await page.getByRole('button', { name: '在此设备启用', exact: true }).waitFor()
  await app.close()
  app = null
  page = await launch()
  await page
    .locator('.project-strip')
    .getByRole('button', { name: '日常手记', exact: true })
    .click()
  // The task tab is restored; a task paused by hand is not reported as changed elsewhere.
  await page.getByRole('button', { name: '在此设备启用', exact: true }).waitFor()
  assert.equal(await page.getByText('任务内容在别处被修改').count(), 0)
  assert.equal(await page.getByText('该任务被 Git 忽略规则排除').count(), 0)
  await page.locator('[data-home-tab]').first().click()
  await page.getByText('原日记保持不变', { exact: true }).waitFor()
  for (const [path, bytes] of originals) assert.equal(await readFile(path, 'utf8'), bytes)
  assert.deepEqual(saveFailures, [], '切换项目时工作台状态必须全部保存成功')
  const result = {
    root,
    passed: [
      'per-project pinned tool order restores and does not leak into another project',
      'engineering homepage lists actual files from the existing scan service',
      'data connection configuration in settings while querying remains in tools',
      'remote settings entry reachable without blocking local work',
      'two company instances keep separate records and finance command stays in current company',
      'top navigation, history and independent settings verified across diary and company switches',
      'switching projects saves every workbench section',
      'company activity selection reflects the actual finance page',
      'project type and relative diary settings through UI',
      'configuration shared alone without local identity',
      'company business links original engineering project',
      'new engineering project created and associated from the same business form',
      'native browser content and 100% zoom survive both layouts',
      'Markdown layout and browser switching retains edited content',
      '3D viewer in electronics and company without changing project type',
      'accounts and roles accessible through settings',
      'fresh profile Git clone restores diary type and original text',
      'import preserves two task IDs and defaults paused',
      'repeat import creates no duplicate',
      'explicit shared task enable and pause in real UI',
      'background work excludes tasks that are only enabled',
      'renamed project keeps its name after restart',
      'ordinary company closes, reconnects through the fixed company project, and retains business records across type changes',
      'original diary, attachments, plans and local task bytes unchanged',
    ],
    scope:
      'Real Electron, isolated profiles and local bare Git; no hosted account or external model calls',
  }
  await writeFile(join(root, 'results.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  if (app) {
    console.log(await page.locator('body').innerText())
    await page.screenshot({ path: join(root, 'failure.png') })
  }
  console.log('ROOT', root)
  throw error
} finally {
  try {
    if (app) await app.close()
  } finally {
    server.close()
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
}
