// Offline by default. --real-images uses the installed Codex login with synthetic data only.
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { firstUse, makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ??= 'out'
const realImages = process.argv.includes('--real-images')
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-hub-sessions-')))
console.log('Isolated profile:', root)
let session
try {
  session = await makeHome(root, 'test', { browserAutomationMode: 'legacy-cdp' })
  const env = {
    ...(realImages ? {} : { HOME: session.home }),
    GH_CONFIG_DIR: join(session.home, 'empty-gh'),
  }
  const source = join(root, 'hub')
  await mkdir(join(source, 'projects'), { recursive: true })
  await mkdir(join(source, 'changes'))
  await writeFile(
    join(source, 'projects', 'registry.json'),
    JSON.stringify({
      projects: [{ id: 'sample', repo: null, state: 'unlinked', scope: '示例项目' }],
    }),
  )
  let page = await session.launch(env)
  await firstUse(session, { disableAutomation: true })
  const fixed = (name) =>
    page.locator('.project-strip-spaces').getByRole('button', { name, exact: true })
  const dock = () => page.locator('.project-sessions-dock')
  const rows = () => dock().locator('.dock-session-open')
  const composer = () => page.locator('textarea[aria-label="对话消息"]:visible')
  const thumbnails = () => page.locator('.agent-image-attachment:visible')
  async function checkImages(inHub) {
    const input = composer()
    const panel = page.locator('[data-agent-landmark="composer"]:visible')
    await panel.locator('[data-agent-action="permissionMode"]').waitFor()
    assert.match(await input.getAttribute('placeholder'), /@ 引用资源/)
    await panel.locator('[data-agent-action="runtime"]').click()
    const menu = page.locator('.agent-runtime-menu:visible')
    const choices = await menu.innerText()
    assert.match(choices, /本机 Claude/)
    for (const label of ['借用远端', '自动接手', 'OpenCode', 'agy'])
      assert.ok(choices.includes(label), choices)
    assert.doesNotMatch(choices, /CodexHost/)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    // Generate an image in memory. Do not read or replace the user's clipboard.
    const code = String(Math.floor(Math.random() * 900000) + 100000)
    const png = await page.evaluate((code) => {
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 180
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, 480, 180)
      ctx.fillStyle = '#000'
      ctx.font = 'bold 80px monospace'
      ctx.fillText(code, 80, 115)
      return canvas.toDataURL()
    }, code)
    for (const type of ['paste', 'drop']) {
      await input.evaluate(
        (el, { type, png }) => {
          const data = new DataTransfer()
          data.items.add(
            new File(
              [Uint8Array.from(atob(png.split(',')[1]), (char) => char.charCodeAt(0))],
              type + '.png',
              { type: 'image/png' },
            ),
          )
          el.dispatchEvent(
            type === 'paste'
              ? new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true })
              : new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }),
          )
        },
        { type, png },
      )
      await thumbnails()
        .nth(type === 'paste' ? 0 : 1)
        .waitFor()
    }
    await panel.locator('input[type=file]').setInputFiles({
      name: 'pick.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png.split(',')[1], 'base64'),
    })
    await thumbnails().nth(2).waitFor()
    await thumbnails().first().locator('img').click()
    await page.getByRole('button', { name: '关闭图片预览' }).click()
    while ((await thumbnails().count()) > 1)
      await thumbnails().last().locator('.agent-image-remove').click()
    await panel.locator('[data-agent-action="send"]:enabled').waitFor()
    if (inHub && realImages) {
      await page.evaluate(() => {
        window.imageTest = { text: '', errors: [], done: false }
        const api = window.cclinkStudio.agent
        api.onStreamEvent(({ event }) => {
          if (event?.type === 'text-delta') window.imageTest.text += event.text
        })
        api.onError((e) => window.imageTest.errors.push(e.message))
        api.onComplete(() => {
          window.imageTest.done = true
        })
      })
      await input.fill('请读出截图上的六位数字，并给出本轮资料里登记的项目 ID。')
      await input.press('Enter')
      await page.waitForFunction(
        () => window.imageTest.done || window.imageTest.errors.length,
        null,
        { timeout: 120000 },
      )
      const result = await page.evaluate(() => window.imageTest)
      assert.deepEqual(result.errors, [])
      assert.ok(result.text.includes(code) && result.text.includes('sample'), result.text)
      console.log('PASS: Codex identified both image-only digits and the referenced project ID')
    } else await thumbnails().first().locator('.agent-image-remove').click()
    assert.equal(await thumbnails().count(), 0)
    console.log(
      'PASS: paste, drop, pick, preview, remove and image-only send availability',
      inHub ? 'hub' : 'local',
    )
  }
  async function expand() {
    const heading = dock().locator('.dock-heading')
    await heading.waitFor()
    if ((await heading.getAttribute('aria-expanded')) === 'false') await heading.click()
  }
  async function ids(locator) {
    return locator.evaluateAll((buttons) => buttons.map((el) => el.dataset.conversationId).sort())
  }
  async function expectDraft(value) {
    await page.waitForFunction(
      (text) =>
        Array.from(document.querySelectorAll('textarea[aria-label="对话消息"]')).some(
          (el) => el.offsetWidth && el.value === text,
        ),
      value,
      { timeout: 6000 },
    )
  }
  await page.locator('.app-topbar-new').click()
  await checkImages(false)
  await composer().fill('个人草稿')
  await expand()
  const personal = await ids(rows())
  assert.ok(personal.length)
  const hubPath = join(session.home, 'CCLink Studio', '项目管理')
  const expectHub = async () => {
    await page.locator('.project-hub').waitFor()
    const spaces = await page.evaluate(() => window.cclinkStudio.workspaceState.getFixedSpaces())
    assert.equal(spaces.hub.workspacePath, hubPath)
    assert.notEqual(spaces.hub.projectId, spaces.personal.projectId)
    assert.equal(spaces.company, null)
    assert.equal(await fixed('项目管理').getAttribute('aria-current'), 'page')
    assert.equal(await page.locator('[data-project-path="' + hubPath + '"]').count(), 1)
    return spaces.hub.projectId
  }
  await fixed('项目管理').click()
  const hubId = await expectHub()
  await composer().fill('无来源也能发送')
  await page.locator('[data-agent-action="send"]:visible:enabled').waitFor()
  await composer().fill('')
  console.log('PASS: composer available before connecting a source')
  await page.locator('.app-topbar-conversation-current').click()
  await page.locator('.agent-side-shell.collapsed').waitFor({ state: 'attached' })
  await session.pickDirectory(source)
  await page.locator('.project-hub').getByText('选择汇总目录').click()
  await page.locator('.hub-card').first().waitFor()
  const tools = page.getByRole('group', { name: '项目管理工具' })
  const sidebar = page.locator('#workspace-sidebar')
  const nav = page.locator('[data-project-nav-button]')
  await tools.getByRole('button', { name: '文件', exact: true }).click()
  await sidebar.getByRole('tree').waitFor()
  assert.equal(await nav.getAttribute('aria-label'), '返回项目导览')
  await nav.click()
  await sidebar.getByText('研发总览', { exact: true }).waitFor()
  await tools.getByRole('button', { name: '搜索', exact: true }).click()
  await sidebar.getByPlaceholder('搜索文件名和正文').fill('registry')
  await sidebar.getByRole('button', { name: '关闭面板' }).click()
  assert.equal(await nav.getAttribute('aria-label'), '收起项目导览')
  await nav.click()
  await page.locator('#workspace-sidebar.collapsed').waitFor({ state: 'attached' })
  await nav.click()
  await page.locator('.hub-tools .activity-all').press('ArrowDown')
  await page.getByRole('dialog').getByRole('button', { name: '项目登记表', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.hub-tools .activity-all').click()
  await page.locator('.activity-popup').getByText('项目登记表').click()
  await page.locator('.hub-preview').getByText('引用到 AI').click()
  const pins = page.locator('.hub-pins button')
  await pins.waitFor()
  await page.locator('.hub-context .hub-prompt').waitFor()
  await expand()
  const initial = await ids(rows())
  assert.equal(initial.length, 1)
  assert.ok(!personal.includes(initial[0]))
  await page.locator('.hub-context').getByRole('button', { name: '收起', exact: true }).click()
  await tools.getByRole('button', { name: '首页' }).click()
  const keepScope = page.getByRole('button', { name: '保留原范围' })
  if (await keepScope.isVisible()) await keepScope.click()
  await checkImages(true)
  await page.locator('.agent-side-shell [data-agent-action="open-tab"]').click()
  await composer().nth(1).waitFor()
  const tabHeader = page.locator('.agent-workspace-center .hub-context:visible')
  await tabHeader.locator('.hub-pins button').waitFor()
  await tabHeader.getByLabel('AI 资料范围').selectOption('all')
  assert.equal(await page.locator('.agent-side-shell .hub-context select').inputValue(), 'all')
  await tabHeader.getByLabel('AI 资料范围').selectOption('auto')
  await page.locator('.agent-side-shell textarea[aria-label="对话消息"]').fill('同一草稿')
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('textarea[aria-label="对话消息"]')].filter(
        (el) => el.offsetWidth && el.value === '同一草稿',
      ).length === 2,
  )
  await tools.getByRole('button', { name: '首页' }).click()
  await composer().nth(1).waitFor({ state: 'hidden' })
  console.log('PASS: open conversation in tab and share the same composer state')
  await composer().fill('研发草稿')
  await page.locator('[data-capability="hub:projects"]').click()
  const header = page.locator('.hub-context')
  await header.getByRole('button', { name: '查看规则' }).click()
  await expectDraft('研发草稿')
  await header.getByRole('button', { name: '查看内容' }).click()
  await expectDraft('研发草稿')
  await tools.getByRole('button', { name: '首页' }).click()
  await expectDraft('研发草稿')
  console.log('PASS: journal, rules and overview share one draft')
  await dock().getByRole('button', { name: '新建项目会话', exact: true }).click()
  await expectDraft('')
  assert.equal(await pins.count(), 0)
  const research = await ids(rows())
  assert.equal(research.length, 2)
  assert.ok(research.every((id) => !personal.includes(id)))
  await page.locator('.app-topbar-conversation-list').click()
  const list = page.locator('.agent-navigation-list')
  await list.waitFor()
  assert.deepEqual(await ids(list.locator('[data-conversation-id]')), research)
  await rows().filter({ hasText: '研发总览' }).click()
  await expectDraft('研发草稿')
  await pins.waitFor()
  await fixed('我的空间').click()
  await expectDraft('个人草稿')
  await expand()
  assert.deepEqual(await ids(rows()), personal)
  await fixed('项目管理').click()
  await expectDraft('研发草稿')
  await page.locator('.project-hub button[aria-label="刷新"]:enabled').waitFor()
  await pins.waitFor()
  await writeFile(
    join(source, 'projects', 'registry.json'),
    JSON.stringify({
      projects: [{ id: 'sample', repo: null, state: 'unlinked', scope: '资料已更新' }],
    }),
  )
  await page.locator('.project-hub button[aria-label="刷新"]').click()
  await page.locator('.hub-card').getByText('资料已更新').first().waitFor()
  await pins.waitFor({ state: 'detached' })
  assert.equal(await expectHub(), hubId)
  console.log(
    'PASS: first citation with chat hidden, separate drafts and local citation invalidation',
  )
  await session.close()
  page = await session.launch(env)
  assert.equal(await expectHub(), hubId)
  await fixed('我的空间').click()
  await fixed('我的空间').and(page.locator('[aria-current="page"]')).waitFor()
  await expand()
  assert.deepEqual(await ids(rows()), personal)
  await fixed('项目管理').click()
  await page.locator('.hub-context select').waitFor()
  await expand()
  assert.deepEqual(await ids(rows()), research)
  await rows().filter({ hasText: '研发总览' }).click()
  await expectDraft('研发草稿')
  if (realImages) await page.getByRole('button', { name: /预览消息图片 paste.png/ }).waitFor()
  console.log('PASS: same thread IDs and research draft after restart')

  await page.locator('.app-topbar-conversation-list').click()
  const right = page.locator('.agent-navigation-list')
  const overview = right.locator('.conversation-managed-row').filter({ hasText: '研发总览' })
  await overview.hover()
  await overview.getByRole('button', { name: '归档会话' }).click()
  await right.getByRole('button', { name: /已归档\s*1/ }).waitFor()
  assert.deepEqual(
    await ids(rows()),
    research.filter((id) => id !== initial[0]),
  )
  await fixed('我的空间').click()
  await fixed('我的空间').and(page.locator('[aria-current="page"]')).waitFor()
  await expand()
  await dock()
    .getByRole('button', { name: /已归档\s*0/ })
    .click()
  assert.deepEqual(await ids(rows()), [])
  await fixed('项目管理').click()
  await page.locator('.hub-context select').waitFor()
  await expand()
  await dock()
    .getByRole('button', { name: /已归档\s*1/ })
    .click()
  assert.deepEqual(await ids(rows()), initial)
  await rows().first().click()
  await expectDraft('研发草稿')
  await dock().getByRole('button', { name: '全部', exact: true }).click()
  assert.deepEqual(await ids(rows()), research)
  console.log('PASS: archive and restore stay in Hub')

  const other = join(root, 'other')
  await cp(source, other, { recursive: true })
  async function changeSource(directory) {
    await page.locator('.project-hub button[aria-label="数据来源"]').click()
    await session.pickDirectory(directory)
    await page.locator('.project-hub').getByText('选择汇总目录').click()
    await page
      .locator('.project-sidebar-footer button')
      .filter({ hasText: directory.split('/').at(-1) })
      .waitFor()
    await expand()
  }
  await changeSource(other)
  await expectDraft('')
  const alternate = await ids(rows())
  assert.equal(alternate.length, 1)
  assert.ok(!research.includes(alternate[0]))
  await changeSource(source)
  assert.deepEqual(await ids(rows()), research)
  await fixed('我的空间').click()
  await expectDraft('个人草稿')
  console.log('PASS: switching between sources with identical titles keeps both histories separate')
  // Exercise the actual project strip and workspace switch without a live remote account.
  await page.evaluate(async () => {
    const api = window.cclinkStudio.workspaceState
    const strip = (await api.get(null, null)).sections.projectStrip
    const remote = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'offline',
      workspaceId: 'fixture',
      path: '/fixture',
      label: '离线远程示例',
    }
    const result = await api.setSection(
      null,
      'projectStrip',
      {
        ...strip,
        version: 3,
        openRemoteWorkspaceRefs: [remote],
        recentWorkspaceRefs: [remote],
      },
      null,
    )
    if (!result.success) throw Error(result.error)
  })
  await page.reload()
  const remote = page
    .locator('.project-strip-remote-item .project-strip-item')
    .filter({ hasText: '离线远程示例' })
  await remote.click()
  const activeRemote = remote.and(page.locator('[aria-current="page"]'))
  await activeRemote.waitFor()
  await fixed('项目管理').click()
  assert.equal(await expectHub(), hubId)
  await expand()
  await rows().filter({ hasText: '研发总览' }).click()
  await expectDraft('研发草稿')
  await page.locator('.project-hub button[aria-label="返回工作台"]').click()
  await activeRemote.waitFor()
  await page.locator('.project-hub').waitFor({ state: 'hidden' })
  await fixed('项目管理').click()
  assert.equal(await expectHub(), hubId)
  await expectDraft('研发草稿')
  console.log('PASS: offline CodexHost → local Hub → same remote → same Hub draft')
  // The other two fixed workspaces must also activate directly from a
  // disconnected host, including the first-time company binding.
  const checkActive = async (name, role) => {
    await fixed(name).and(page.locator('[aria-current=page]')).waitFor()
    const { spaces, ref } = await page.evaluate(async () => {
      const api = window.cclinkStudio.workspaceState
      return { spaces: await api.getFixedSpaces(), ref: (await api.getActivation()).ref }
    })
    assert.equal(ref.kind, 'local')
    assert.equal(ref.path, spaces[role].workspacePath)
    return spaces
  }
  const enterFromRemote = async (name, role) => {
    await remote.click()
    await activeRemote.waitFor()
    await fixed(name).click()
    await checkActive(name, role)
  }
  await enterFromRemote('我的空间', 'personal')
  await expectDraft('个人草稿')
  await remote.click()
  await activeRemote.waitFor()
  await fixed('我的公司').click()
  await page.getByLabel(/启用一份新公司/).check()
  await page.getByLabel('新公司名称').fill('离线隔离验证')
  await page.getByRole('button', { name: '启用新公司', exact: true }).click()
  await page
    .getByRole('dialog', { name: '连接已有公司，或开始新公司' })
    .waitFor({ state: 'hidden' })
  const spaces = await checkActive('我的公司', 'company')
  assert.equal(
    new Set([spaces.company.projectId, spaces.personal.projectId, spaces.hub.projectId]).size,
    3,
  )
  await page.locator('.app-topbar-new').click()
  await composer().fill('公司草稿')
  await enterFromRemote('项目管理', 'hub')
  await expectDraft('研发草稿')
  await enterFromRemote('我的公司', 'company')
  await expectDraft('公司草稿')
  await enterFromRemote('我的空间', 'personal')
  await expectDraft('个人草稿')
  console.log('PASS: offline CodexHost to all three fixed roots with independent drafts')
} catch (error) {
  if (session?.page && !session.page.isClosed())
    console.log((await session.page.locator('body').innerText()).slice(0, 1200))
  throw error
} finally {
  // A blocked native operation can prevent graceful shutdown of the disposable app.
  const timeout = setTimeout(() => session?.app?.process().kill('SIGKILL'), 5000)
  try {
    await session?.close()
  } finally {
    clearTimeout(timeout)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
