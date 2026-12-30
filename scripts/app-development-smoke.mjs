import { selectCapability, pinnedNames } from './sidebar-entry-lib.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  readdir,
  realpath,
  rename,
  cp,
  rm,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

// A real isolated Studio window. No model calls or changes to the developer's workspace.
// macOS 的临时目录经过软链，项目登记只接受真实路径。
const directory = await realpath(await mkdtemp(join(tmpdir(), 'studio-app-development-')))
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(43600 + Math.floor(Math.random() * 800))
// --send additionally sends one short message through the developer's own Codex login.
const send = process.argv.includes('--send')
const shots = process.argv.find((arg) => arg.startsWith('--shots='))?.slice(8)
const studio = createDevelopmentSmoke(import.meta.url, {
  directory,
  ...(send ? { requires: 'agent' } : {}),
})
const shot = (name) => shots && page.screenshot({ path: join(shots, name + '.png') })
const workspace = join(studio.home, 'demo')
const root = join(workspace, 'product')
const a = join(root, '离线收藏')
const moved = join(root, '阅读体验', '收藏')
const hash = async () => {
  const result = []
  for (const f of (await readdir(root, { recursive: true, withFileTypes: true })).filter((e) =>
    e.isFile(),
  )) {
    result.push([
      relative(root, join(f.parentPath, f.name)),
      createHash('sha256')
        .update(await readFile(join(f.parentPath, f.name)))
        .digest('hex'),
    ])
  }
  return result.sort()
}
let page
let building = false
let build
try {
  await mkdir(join(a, 'screens'), { recursive: true })
  await mkdir(join(root, '阅读体验'))
  await writeFile(join(root, 'product.yaml'), 'id: reader\nschemaVersion: 1')
  await writeFile(join(root, '阅读体验/node.yaml'), 'id: group\nkind: group')
  await writeFile(join(a, 'node.yaml'), 'id: fav\nkind: feature')
  await writeFile(join(a, 'screens/阅读页.yaml'), 'id: read\ndescription: 断网时收藏文章')
  await writeFile(join(a, 'screens/列表.yaml'), 'id: list')
  const deep = join(root, '阅读体验', '偏好', '显示')
  await mkdir(join(deep, 'screens'), { recursive: true })
  await mkdir(join(deep, 'mockups'))
  await writeFile(join(deep, '../node.yaml'), 'id: preferences\nkind: group')
  await writeFile(join(deep, 'node.yaml'), 'id: display\nkind: feature')
  await writeFile(join(deep, 'screens/main.yaml'), 'id: main\nname: 主页面')
  await writeFile(join(deep, 'screens/drawer.yaml'), 'id: drawer\nname: 设置抽屉\nparent: main')
  await writeFile(
    join(deep, 'screens/dialog.yaml'),
    'id: dialog\nname: 确认弹窗\nparent: drawer\nstates: [{name: 默认}, {name: 加载中}]',
  )
  await writeFile(join(deep, 'mockups/dialog.html'), '<main>确认弹窗</main>')
  const initial = await hash()
  const expectedAt = (folder) =>
    initial.map(([path, digest]) => [path.replace(/^离线收藏\//, folder + '/'), digest]).sort()
  const other = join(studio.home, 'other')
  await cp(root, join(other, 'product'), { recursive: true })
  const userData = join(directory, 'user-data')
  await mkdir(userData)
  await writeFile(
    join(userData, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 99,
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace, other],
    }),
  )
  await writeFile(
    join(userData, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: Object.fromEntries(
        [workspace, other].map((path) => [
          path,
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
  let launch = await studio.launch()
  page = launch.page
  page.setDefaultTimeout(12000)
  await page.waitForSelector('.main-window', { timeout: 45000 })
  const close = page.getByRole('button', { name: '关闭首次使用', exact: true })
  await close.waitFor({ timeout: 2500 }).catch(() => {})
  if (await close.isVisible()) await close.click()
  const back = page.getByRole('button', { name: '返回工作台', exact: true })
  if (await back.isVisible()) await back.click()
  const openProject = (target) =>
    page.evaluate(async (path) => {
      await window.cclinkStudio.workspaceState.listLocalWorkspaces(null)
      const { openWorkspaceRef } =
        await import('/src/features/workspace-open/workspace-open-controller.ts')
      await openWorkspaceRef({ kind: 'local', path })
    }, target)
  await openProject(workspace)
  assert.deepEqual((await pinnedNames(page)).slice(0, 4), ['默认能力','文件','交办','终端'])
  await selectCapability(page, 'App 开发')
  const select = async (name) => {
    await page.locator('.appdev-row-name').filter({ hasText: name }).first().click()
    await page.locator('.appdev-context:enabled strong').filter({ hasText: name }).waitFor()
  }
  const input = page.locator('[data-agent-panel-runtime="local"] textarea:visible').first()
  await select('阅读体验')
  const stations = page.locator('.appdev-station-pill')
  const positions = () =>
    stations.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().x))
  const anchor = await positions()
  assert.equal(anchor.length, 4)
  await select('确认弹窗')
  assert.equal(await page.locator('.appdev-row.is-active').getAttribute('aria-level'), '6')
  assert.deepEqual(await positions(), anchor)
  assert.equal(
    await page.locator('.appdev-context').evaluate((el) => el.getBoundingClientRect().height),
    36,
  )
  assert.equal(await page.locator('.appdev-tree').getByText('加载中', { exact: true }).count(), 0)
  await page.locator('.appdev-state-tabs').getByText('加载中').click()
  await page.getByRole('button', { name: '收起说明' }).click()
  assert.equal(await page.locator('.appdev-split-right').count(), 0)
  await page.getByRole('button', { name: '显示说明' }).click()
  await page.locator('.appdev-page-links').getByText(/设置抽屉/).click()
  await page.locator('.appdev-page-links').getByText(/确认弹窗/).click()
  for (const idx of [1, 2, 3, 0]) {
    await stations.nth(idx).click()
    assert.deepEqual(await positions(), anchor)
    assert.equal(await page.locator('.appdev-row.is-active .appdev-row-name').innerText(), '确认弹窗')
  }
  const tree = page.locator('.appdev-tree')
  assert.equal(await tree.locator('.appdev-tree-head button').count(), 6)
  assert.equal(await tree.locator('.appdev-tree-round, .appdev-ancestors').count(), 0)
  const drawer = tree.locator('.appdev-node-files > button')
  await drawer.filter({ hasText: '本节点文件 (5)' }).waitFor()
  assert.equal(await drawer.getAttribute('aria-expanded'), 'false')
  await drawer.click()
  assert.equal(await drawer.evaluate((el) => el.getBoundingClientRect().height), 27)
  await shot('node-files')
  const html = tree.getByTitle(join(deep, 'mockups/dialog.html'), { exact: true })
  await html.click({ button: 'right' })
  await page.getByRole('menu').getByText('复制相对路径', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await drawer.click()
  await stations.nth(1).click()
  await select('显示')
  await tree.locator('.appdev-row.is-active.is-overview').waitFor()
  await page.locator('.appdev-detail-head h1').filter({ hasText: '显示' }).waitFor()
  await select('确认弹窗')
  await tree.getByTitle('全部折叠').click()
  await tree.getByTitle('定位当前选中项').click()
  await tree.locator('.appdev-row.is-active').filter({ hasText: '确认弹窗' }).waitFor()
  await tree.getByTitle('全部展开').click()
  console.log('PASS: compact toolbar, feature overview, reveal and real node file menu')
  await page.locator('.appdev-overview').click()
  assert.deepEqual(await positions(), anchor)
  assert.deepEqual(await hash(), initial)
  console.log('PASS: six levels, fixed four stations (0px drift)', anchor, 'and read-only navigation')
  await select('阅读页')
  await input.fill('核对离线体验')
  await select('列表')
  assert.equal(await input.inputValue(), '')
  assert.match(await input.getAttribute('placeholder'), /围绕「列表」/)
  await input.fill('检查列表')
  await select('阅读页')
  assert.equal(await input.inputValue(), '核对离线体验')
  await page
    .locator('.appdev-row')
    .filter({ hasText: '离线收藏' })
    .locator('.appdev-chevron')
    .click()
  await page.locator('.appdev-context').click()
  await page.locator('.appdev-row.is-active').filter({ hasText: '阅读页' }).waitFor()
  const search = page.getByLabel('搜索功能目录')
  await search.fill('列表')
  await page.locator('.appdev-row.is-active').waitFor({ state: 'detached' })
  await page.getByTitle('收起功能目录').click()
  await page.locator('.appdev-tree-scroll').waitFor({ state: 'detached' })
  await page.locator('.appdev-context').click()
  await page.locator('.appdev-row.is-active').filter({ hasText: '阅读页' }).waitFor()
  assert.equal(await search.inputValue(), '')
  assert.equal(await input.inputValue(), '核对离线体验')
  await shot('screen')
  await page.getByRole('button', { name: '项目总览', exact: true }).click()
  await page.getByRole('heading', { name: '产品总览' }).waitFor()
  assert.equal(await page.locator('.appdev-row.is-active').count(), 0)
  assert.equal(await input.inputValue(), '')
  await shot('overview')
  await select('阅读页')
  assert.equal(await input.inputValue(), '核对离线体验')
  const hints = page.locator('.appdev-composer-hints')
  assert.match(await hints.innerText(), /当前上下文：离线收藏 \/ 阅读页（R1）/)
  await hints.getByRole('button').first().click()
  assert.equal(await input.inputValue(), '核对离线体验\n这个画面的说明还缺什么？')
  await input.fill('核对离线体验')
  console.log('PASS: tree, tab, Agent, reverse reveal, overview and draft switch')
  // Home hides the tree. Coming back restores the object, the draft and what was folded.
  const feature = page.locator('.appdev-row').filter({ hasText: '离线收藏' })
  await feature.locator('.appdev-chevron').click()
  await selectCapability(page, '默认能力')
  await page.locator('.appdev-tree').waitFor({ state: 'detached' })
  assert.equal(await page.locator('.appdev-context, .appdev-composer-hints').count(), 0)
  assert.equal(await input.inputValue(), '')
  await page.evaluate(async () => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().setAgentPanelMode('center', 'user')
  })
  await selectCapability(page, 'App 开发')
  await page.locator('.appdev-context:enabled').filter({ hasText: '阅读页' }).waitFor()
  assert.equal(await feature.getAttribute('aria-expanded'), 'false')
  assert.equal(await input.inputValue(), '核对离线体验')
  await page.locator('.appdev-context').click()
  await page.locator('.appdev-row.is-active').filter({ hasText: '阅读页' }).waitFor()
  console.log('PASS: home round trip, folded tree and centered Agent')
  await page.evaluate(async () => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    const state = () => useAgentStore.getState()
    const chat = () => state().conversations[state().activeConversationId]
    window.dispatchEvent(new Event('focus'))
    await new Promise((resolve) => requestAnimationFrame(resolve))
    if (!chat().productContext?.checking || chat().input !== '核对离线体验')
      throw Error('聚焦核对时草稿脱离对象')
    state().setInput('核对离线体验，继续输入')
  })
  await page.locator('.appdev-context:enabled strong').filter({ hasText: '阅读页' }).waitFor()
  assert.equal(await input.inputValue(), '核对离线体验，继续输入')
  await input.fill('核对离线体验')
  console.log('PASS: input stays on the original draft throughout focus refresh')
  // A checkout can replace the node identity while preserving path and child content.
  const header = page.locator('.appdev-context:enabled')
  await writeFile(join(a, 'node.yaml'), 'id: other\nkind: feature')
  await page.locator('.appdev-tree-notice').filter({ hasText: '失联' }).waitFor()
  assert.notEqual(await input.inputValue(), '核对离线体验')
  await writeFile(join(a, 'node.yaml'), 'id: fav\nkind: feature')
  await header.filter({ hasText: '阅读页' }).waitFor()
  assert.equal(await input.inputValue(), '核对离线体验')
  const rounds = join(a, 'rounds')
  await mkdir(rounds)
  await writeFile(join(rounds, 'first.yaml'), 'id: first\nfeatureId: fav')
  await header.filter({ hasText: 'first' }).waitFor()
  assert.equal(await input.inputValue(), '')
  await input.fill('第一轮草稿')
  await writeFile(join(rounds, 'second.yaml'), 'id: second\nfeatureId: fav\npreviousRoundId: first')
  await header.filter({ hasText: 'second' }).waitFor()
  assert.equal(await input.inputValue(), '')
  await rename(rounds, join(workspace, 'removed-rounds'))
  await header.filter({ hasText: 'R1' }).waitFor()
  assert.equal(await input.inputValue(), '核对离线体验')
  const bad = join(root, '临时')
  await mkdir(bad)
  await writeFile(join(bad, 'node.yaml'), 'id: [')
  await page.locator('.appdev-tree-notice').filter({ hasText: '扫描不完整' }).waitFor()
  assert.notEqual(await input.inputValue(), '核对离线体验')
  await rename(bad, join(workspace, 'broken'))
  await header.filter({ hasText: '阅读页' }).waitFor()
  assert.equal(await input.inputValue(), '核对离线体验')
  console.log('PASS: identity swap, rounds, incomplete scan and recovery')
  await rename(root, join(workspace, 'detached'))
  await page.locator('.appdev-row').first().waitFor({ state: 'detached' })
  assert.notEqual(await input.inputValue(), '核对离线体验')
  await rename(join(workspace, 'detached'), root)
  await header.filter({ hasText: '阅读页' }).waitFor()
  assert.equal(await input.inputValue(), '核对离线体验')
  const account = join(root, '账号')
  await mkdir(join(account, 'screens'), { recursive: true })
  await writeFile(join(account, 'node.yaml'), 'id: account\nkind: feature')
  await writeFile(join(account, 'screens/登录页.yaml'), 'id: login')
  await writeFile(join(a, 'node.yaml'), 'id: fav\nkind: feature\nreferences: [ {target: login} ]')
  const link = page.locator('.appdev-row[title^="只读引用"]').filter({ hasText: '登录页' })
  await link.waitFor()
  await link.click()
  await header.filter({ hasText: '登录页' }).waitFor()
  // A reference opens in place, read-only. Only the explicit jump moves to its source.
  const active = page.locator('.appdev-row.is-active')
  assert.match(await active.getAttribute('title'), /^只读引用/)
  assert.match(await header.innerText(), /离线收藏 \/ 登录页[\s\S]*只读引用/)
  assert.match(await page.locator('.appdev-breadcrumb').innerText(), /离线收藏/)
  assert.equal(await input.inputValue(), '')
  assert.doesNotMatch(await page.locator('.appdev-detail').innerText(), /在此处维护/)
  await shot('reference')
  await page.getByRole('button', { name: '去来源查看', exact: true }).click()
  await page.locator('.appdev-row.is-active[title^="画面"]').filter({ hasText: '登录页' }).waitFor()
  assert.match(await header.innerText(), /账号 \/ 登录页/)
  await rename(account, join(workspace, 'account'))
  await page.locator('.appdev-row').filter({ hasText: '引用缺失' }).waitFor()
  await page.locator('.appdev-row').filter({ hasText: '引用缺失' }).click()
  await header.filter({ hasText: '仅供查看' }).waitFor()
  await writeFile(join(a, 'node.yaml'), 'id: fav\nkind: feature')
  await page.locator('.appdev-row').filter({ hasText: '引用缺失' }).waitFor({ state: 'detached' })
  await select('阅读页')
  assert.equal(await input.inputValue(), '核对离线体验')
  assert.deepEqual(await hash(), initial)
  console.log('PASS: root recovery, reference source and missing reference')
  await openProject(other)
  await selectCapability(page, 'App 开发')
  await select('阅读页')
  assert.equal(await input.inputValue(), '')
  await input.fill('另一个项目')
  await openProject(workspace)
  await selectCapability(page, 'App 开发')
  await header.filter({ hasText: '阅读页' }).waitFor()
  assert.equal(await input.inputValue(), '核对离线体验')
  console.log('PASS: separate workspaces with identical product, feature and screen IDs')
  await page
    .locator('.appdev-row')
    .filter({ hasText: '离线收藏' })
    .locator('.appdev-chevron')
    .click()
  // Build output next to product/ must neither hide the tree nor delay a real move.
  await mkdir(join(workspace, 'build'))
  building = true
  build = (async () => {
    for (let n = 0; building; n++) {
      await writeFile(join(workspace, 'build', `out-${n % 50}.js`), String(n))
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
  })()
  await page.waitForTimeout(1500)
  assert.match(await page.locator('.appdev-context:enabled strong').innerText(), /阅读页/)
  // The second move lands while the scan caused by the first is due or running.
  await rename(a, join(root, '中转'))
  await page.waitForTimeout(130)
  await rename(join(root, '中转'), moved)
  await page
    .locator('.appdev-detail')
    .getByText('product/阅读体验/收藏/screens/阅读页.yaml', { exact: false })
    .first()
    .waitFor()
  assert.equal(await input.inputValue(), '核对离线体验')
  building = false
  await build
  console.log('PASS: move during a scan with continuous writes outside product/')
  await page.locator('.appdev-context').click()
  await page.locator('.appdev-row.is-active').filter({ hasText: '阅读页' }).waitFor()
  await cp(moved, a, { recursive: true })
  await page.locator('.appdev-row-issue').first().waitFor()
  const conflict = page.locator('.appdev-tree-notice').filter({ hasText: '阅读页' })
  await conflict.waitFor()
  assert.match(await conflict.innerText(), /离线收藏.*阅读体验|阅读体验.*离线收藏/)
  assert.notEqual(await input.inputValue(), '核对离线体验')
  await rename(a, join(workspace, '副本'))
  await page.locator('.appdev-context:enabled strong').filter({ hasText: '阅读页' }).waitFor()
  assert.equal(await input.inputValue(), '核对离线体验')
  await page.getByRole('button', { name: '定位文件', exact: true }).click()
  await page.waitForFunction(async () => {
    const { useFsStore } = await import('/src/stores/fs-store.ts')
    return useFsStore.getState().selectedPath?.endsWith('/收藏/screens/阅读页.yaml')
  })
  await selectCapability(page, 'App 开发')
  await page.locator('.appdev-row.is-active').waitFor()
  assert.deepEqual(await hash(), expectedAt('阅读体验/收藏'))
  console.log('PASS: move, duplicate, recovery, file location, unchanged product files')
  await page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    if (useTabStore.getState().tabs.filter((t) => t.type === 'app-development').length !== 1)
      throw Error('duplicate tabs')
    const { flushAgentConversationWorkspaceState } = await import('/src/stores/agent-store.ts')
    await flushAgentConversationWorkspaceState()
  })
  await launch.close({ restarting: true })
  await rename(moved, join(root, '阅读体验', '重命名'))
  launch = await studio.launch()
  page = launch.page
  await page.waitForSelector('.main-window', { timeout: 45000 })
  const welcome = page.getByRole('button', { name: '关闭首次使用', exact: true })
  await welcome.waitFor({ timeout: 2500 }).catch(() => {})
  if (await welcome.isVisible()) await welcome.click()
  const home = page.getByRole('button', { name: '返回工作台', exact: true })
  if (await home.isVisible()) await home.click()
  await selectCapability(page, 'App 开发')
  await page
    .locator('.appdev-context:enabled strong')
    .filter({ hasText: '阅读页' })
    .waitFor({ timeout: 12000 })
  assert.equal(
    await page.locator('[data-agent-panel-runtime="local"] textarea:visible').first().inputValue(),
    '核对离线体验',
  )
  assert.deepEqual(await hash(), expectedAt('阅读体验/重命名'))
  console.log('PASS: restart after offline rename, restored selection and draft')
  if (!send) {
    const context = page.locator('.appdev-context:enabled')
    const pick = async (name) => {
      await page.locator('.appdev-row-name').filter({ hasText: name }).first().click()
      await context.filter({ hasText: name }).waitFor()
    }
    const composer = page.locator('[data-agent-panel-runtime="local"] textarea:visible').first()
    await pick('设置抽屉')
    await composer.fill('抽屉原草稿')
    await pick('确认弹窗')
    await composer.fill('弹窗原草稿')
    await page.locator('.appdev-station-pill').nth(3).click()
    await page.getByLabel('问题描述').fill('调整确认交互')
    await page.getByRole('button', { name: '记问题', exact: true }).click()
    const promote = page.getByRole('button', { name: '转 R2 改产品设计 ↗' })
    await promote.waitFor()
    const before = await hash()
    await promote.click()
    const preview = page.getByRole('dialog', { name: '下一轮影响预览' })
    await preview.waitFor()
    assert.match(await preview.innerText(), /R1 → R2[\s\S]*确认弹窗[\s\S]*保持不变[\s\S]*设置抽屉/)
    await preview.getByText('取消（不改动文件）').click()
    assert.deepEqual(await hash(), before)
    await promote.click()
    await preview.getByLabel('变更说明').fill('弹窗改版')
    await preview.getByText('确认开启并跳回 ① 定产品').click()
    await context.filter({ hasText: 'R2' }).waitFor()
    assert.equal(await page.locator('.appdev-round').innerText(), 'R2')
    assert.match(await page.locator('.appdev-station-pill.is-active').innerText(), /定产品/)
    assert.match(await page.locator('.appdev-row.is-active').innerText(), /R2/)
    assert.equal(await composer.inputValue(), '')
    await pick('设置抽屉')
    assert.match(await context.innerText(), /R1/)
    assert.equal(await composer.inputValue(), '抽屉原草稿')
    console.log('PASS: issue preview, cancel unchanged, R2 local reopen, R1 sibling and draft isolation')
    const files = page.locator('.appdev-node-files')
    await files.locator('button[aria-expanded="false"]').click()
    await files.getByTitle(join(deep, 'screens/drawer.yaml'), { exact: true }).click()
    await page.waitForFunction(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const { activeTabId, tabs } = useTabStore.getState()
      return tabs.find((tab) => tab.id === activeTabId)?.filePath?.endsWith('/显示/screens/drawer.yaml')
    })
    console.log('PASS: node drawer opens the selected feature file in the workbench')
  }
  if (send) {
    const composer = page.locator('[data-agent-panel-runtime="local"] textarea:visible').first()
    await composer.fill('不调用工具。只回复当前讨论对象的名称和它的文件路径。')
    await composer.press('Enter')
    // Leaving the object right after sending must not change what was sent.
    await page.locator('.appdev-row-name').filter({ hasText: '列表' }).first().click()
    const sent = page.locator('.agent-message.user').last()
    await sent.locator('.message-product-target').filter({ hasText: '阅读页' }).waitFor()
    assert.doesNotMatch(await sent.innerText(), /仅供定位|"path"/)
    const reply = page.locator('.agent-message.assistant:not(.streaming)').last()
    await reply.filter({ hasText: '重命名/screens/阅读页.yaml' }).waitFor({ timeout: 120000 })
    await shot('sent')
    const back = page.locator('.appdev-row.is-active').filter({ hasText: '阅读页' })
    await sent.locator('.message-product-target').click()
    await back.waitFor()
    await page.locator('.appdev-row-name').filter({ hasText: '列表' }).first().click()
    await back.waitFor({ state: 'detached' })
    await reply.getByText('重命名/screens/阅读页.yaml').last().click()
    await back.waitFor()
    // From another tab, the sent message reopens the same single tab on its object.
    await selectCapability(page, '默认能力')
    await page.locator('.appdev-tree').waitFor({ state: 'detached' })
    await sent.locator('.message-product-target').click()
    await back.waitFor()
    console.log('PASS: back to the object from a sent message and from a reply')
    console.log('PASS: real reply for the object bound at send time')
  }
} catch (error) {
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 750),
    )
  throw error
} finally {
  building = false
  await build?.catch(() => {})
  await studio.stop()
  await rm(directory, { recursive: true, force: true })
}
