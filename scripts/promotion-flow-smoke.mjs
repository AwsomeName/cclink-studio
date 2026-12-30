// Run after pnpm build. Only local test data. No platform login, publication or Android transfer.
import assert from 'node:assert/strict'
import { sidebarEntry } from './sidebar-entry-lib.mjs'
import { chmod, mkdtemp, mkdir, realpath, readFile, writeFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHome } from './diary-acceptance-lib.mjs'

process.env.DIARY_BUILD ??= 'out'
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-promotion-flow-')))
console.log('Isolated home', root)
let s
let page
const errors = []
const launch = async () => {
  page = await s.launch()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    // Keep timing diagnostics visible without turning host load into a correctness failure.
    if (message.type() === 'warning' && message.text().startsWith('[WorkspaceSwitch] 步骤较慢')) {
      console.warn(message.text())
      return
    }
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text())
  })
  await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1480, 900),
  )
  assert.equal(await s.app.evaluate(({ app }) => app.getPath('userData')), s.profile)
}
const view = (selector) => page.locator(selector)
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const stage = async (name) => (await sidebarEntry(page, name)).click()
const activeId = () =>
  view('.tab[data-workbench-tab-id][aria-selected=true]').getAttribute('data-workbench-tab-id')
const restore = async (id, input) => {
  await view('.tab[data-workbench-tab-id="' + id + '"]').click()
  await checkInput(input)
  assert.equal(await activeId(), id)
}
const checkInput = (value) =>
  page.waitForFunction((v) => document.querySelector('.agent-input')?.textContent === v, value)
const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
const text = (selector, hasText) => view(selector).filter({ hasText }).first().waitFor()
try {
  s = await makeHome(root, 'studio', {
    browserAutomationMode: 'legacy-cdp',
    background: true,
    launchTimeout: 60000,
  })
  const project = join(s.home, '联合验收')
  await mkdir(project)
  const workspaceRef = { kind: 'local', path: project }
  const feature = '01-预览'
  const files = ['当前.png', '旧版.png'].map((name) => join(s.home, name))
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAZkAAAAASUVORK5CYII=',
    'base64',
  )
  for (const path of files) await writeFile(path, png)
  await launch()
  const wizard = button('关闭首次使用')
  if (await wizard.isVisible()) await wizard.click()
  await s.pickDirectory(project)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await view('.project-strip-item[data-project-path="' + project + '"][aria-current=page]')
    .first()
    .waitFor()
  await stage('素材库')
  await view('.pa-main .pa-empty').waitFor()
  await text('.bound-video-title', '宣发素材库/')
  const libraryTab = await activeId()
  const rootNote = join(s.home, '素材清单.md')
  await writeFile(rootNote, '# 根目录清单')
  await s.pickDirectory(rootNote)
  await button('导入素材文件', view('.pa-main')).click()
  await text('.pa-doc [role=document]', '根目录清单')
  await text('.bound-video-title', '宣发素材库/素材清单.md')
  assert.equal(await readFile(join(project, '宣发素材库', '素材清单.md'), 'utf8'), '# 根目录清单')
  await button('新建目录', view('.pa-side')).click()
  await page.getByLabel('目录名称', { exact: true }).fill(feature)
  await button('创建', view('.pa-side')).click()
  await text('.pa-path', feature + '/功能说明.md')
  const editNote = () => button('编辑', view('.pa-doc'))
  await editNote().waitFor()
  const doc = join(project, '宣发素材库', feature, '功能说明.md')
  const original = await readFile(doc, 'utf8')
  await chmod(doc, 0o444)
  await editNote().click()
  await page
    .getByLabel('功能说明.md', { exact: true })
    .fill('# 预览\n\n## 核心卖点\n实时预览\n\n## 宣发红线\n不承诺云同步')
  await button('保存文档', view('.pa-doc')).click()
  await text('.pa-warning', '只读')
  assert.equal(await readFile(doc, 'utf8'), original)
  await chmod(doc, 0o600)
  await button('保存文档', view('.pa-doc')).click()
  await text('.pa-doc [role=document]', '实时预览')
  assert.equal((await stat(doc)).mode & 0o777, 0o600)
  console.log('S01 rejected 0444, retained the edit and saved with 0600')
  await s.app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths })
  }, files)
  await button('导入到 ' + feature).click()
  const chooseFile = (name) => view('.pa-file[title$="/' + name + '"]').click()
  await chooseFile('旧版.png')
  await button('标需重录').click()
  await button('取消过期标记').waitFor()
  await view('.pa-file[title$="/旧版.png"] .pa-dot').waitFor()
  await chooseFile('当前.png')
  await view('.pa-stage img[alt="当前.png"]').waitFor()
  await text('.bound-video-title', '当前.png')
  assert.equal(await activeId(), libraryTab)
  await button('去选题', view('.pa-main')).waitFor()
  await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1024, 650),
  )
  await page.waitForFunction(() => innerWidth === 1024 && innerHeight === 650)
  const preview = await view('.pa-stage').boundingBox()
  const actions = await view('.pa-main header').boundingBox()
  assert(preview.height > 0 && actions.y + actions.height <= preview.y + 1)
  assert(preview.y + preview.height <= 651)
  await s.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1480, 900),
  )
  await chooseFile('功能说明.md')
  await editNote().click()
  const description = (await readFile(doc, 'utf8')) + '\n- 不承诺远程预览'
  await page.getByLabel('功能说明.md', { exact: true }).fill(description)
  await chooseFile('当前.png')
  await chooseFile('功能说明.md')
  assert.equal(await view('.pa-doc textarea').inputValue(), description)
  await button('保存文档', view('.pa-doc')).click()
  await text('.pa-doc [role=document]', '不承诺远程预览')
  await button('去选题', view('.pa-main')).click()
  await text('.topic-source', '已跳过 1 份过期素材')
  assert.equal(await readFile(doc, 'utf8'), description)
  assert.match(await view('.topic-source').innerText(), /01-预览[\s\S]*1 份可用素材/)
  assert.match(await view('nav[aria-label="核心功能"] [aria-pressed=true]').innerText(), /01-预览/)
  console.log('S01 → S02', feature, 'one available, one outdated')
  await button('基于此功能生成选题').click()
  await view('.topic-card').nth(1).waitFor()
  const title = await view('.topic-card h3').nth(1).innerText()
  for (let n = 0; n < 2; n++) {
    await button('采纳并排期').first().click()
    await text('.topic-page [role=status]', '已采纳')
  }
  await button('跳过').first().click()
  await view('.topic-card').waitFor({ state: 'detached' })
  await text('.topic-warning', '不授予自动公开发布权限')
  const schedule = join(project, '宣发', '选题与排期.json')
  await page.getByLabel('触发时间').fill('10:35')
  await view('.topic-side input[type=time]:enabled').waitFor()
  assert.equal((await read(schedule)).time, '10:35')
  const toggle = view('.topic-side [role=switch]')
  for (const enabled of [true, false]) {
    await toggle.click()
    await view('.topic-side [role=switch][aria-checked=' + enabled + ']:enabled').waitFor()
    assert.equal((await read(schedule)).enabled, enabled)
  }
  await button('已排期主题', view('.topic-page nav')).click()
  await view('.topic-item').filter({ hasText: title }).click()
  await button('在日历中查看').click()
  assert.equal(await view('.topic-week section').count(), 7)
  await view('.topic-grid button').filter({ hasText: title }).click()
  await page.getByLabel('计划日期', { exact: true }).fill('2020-01-02')
  await button('完成并查看排期').click()
  await text('.topic-late', '已延期 1 条')
  await button('月视图').click()
  await view('.topic-grid section[aria-label="2020-01-02"] button').click()
  await button('明天', view('dialog')).click()
  await button('完成并查看排期').click()
  await view('.topic-late').waitFor({ state: 'detached' })
  await button('已排期主题', view('.topic-page nav')).click()
  await view('.topic-item[aria-pressed=true]').filter({ hasText: title }).waitFor()
  console.log('S02 skip, schedule settings, week/month rescheduling and overdue reminder passed')
  const planned = ['知乎', '掘金', '小红书', '公众号']
  for (const label of planned) {
    const control = view('.topic-form').getByLabel(label, { exact: true })
    if (!(await control.isChecked())) await control.click()
    await view('.topic-form label')
      .filter({ hasText: label })
      .locator('input:checked:enabled')
      .waitFor()
  }
  await view('.topic-form button').filter({ hasText: '去写各平台文案' }).click()
  await text('.pw-current', title)
  await text('.pw-box', feature)
  const plan = await read(join(project, '宣发', '选题与排期.json'))
  assert.equal(plan.draftTopicId, plan.scheduled[1].id)
  for (const label of planned) await button('新建' + label + '稿件').waitFor()
  console.log('S02 → S03 selected second scheduled topic', title, plan.scheduled[1].platforms)
  const add = async (label) => {
    await button('新建' + label + '稿件').click()
    await text('.pw-page header', label)
    await page.getByLabel('主标题', { exact: true }).waitFor()
    await checkInput('')
  }
  const send = async (label) => {
    await view('.pw-page button')
      .filter({ hasText: '定稿并送入【' + label + '】' })
      .click()
    await view('.submission-platforms [aria-label="' + label + '"][aria-pressed=true]').waitFor()
    await text('.submission-pick .submission-files', '正文.md')
    const folder = await view('.submission-pick .submission-files strong').getAttribute('title')
    assert.equal(join(project, '宣发稿件', label, folder.split('/').at(-1)), folder)
    assert.equal(
      await view('.submission-pick .submission-files li')
        .filter({ hasText: '正文.md' })
        .locator('small')
        .first()
        .innerText(),
      '正文',
    )
    assert.equal(
      await view('.submission-pick .submission-files li')
        .filter({ hasText: '大纲.md' })
        .locator('small')
        .first()
        .innerText(),
      '文件',
    )
    await view('.submission-open').click()
    await text('.article-publishing-page .submission-files', '正文.md')
    await checkInput('')
    return folder
  }
  await add('掘金')
  await page.getByLabel('小标题 1').fill('操作过程')
  await page.getByLabel('要点 1').fill('准备一个空项目')
  await page.getByLabel('要点 1').press('ControlOrMeta+s')
  await text('.pw-page header', '已保存')
  assert(await page.getByLabel('要点 1').evaluate((field) => field === document.activeElement))
  await view('.pw-box .pw-draft').filter({ hasText: '当前.png' }).locator('button').click()
  await text('.pw-node', '当前.png')
  await view('.pw-sync button').click()
  const body = await view('.pw-body').inputValue()
  assert.match(body, /操作过程[\s\S]+准备一个空项目[\s\S]+当前.png/)
  await view('.agent-input').fill('掘金写稿未发')
  const writing = await activeId()
  const folder = await send('掘金')
  const submitting = await activeId()
  assert.notEqual(writing, submitting)
  await text('.tab[aria-selected=true]', '掘金投稿')
  await button('仅保存本地任务', view('.article-publishing-footer')).waitFor()
  assert.equal(await button('新建文章发布', view('.submission-sidebar')).count(), 0)
  const footerGap = await view('.article-publishing-footer').evaluate(
    (footer) =>
      footer.parentElement.getBoundingClientRect().bottom - footer.getBoundingClientRect().bottom,
  )
  assert(Math.abs(footerGap) <= 1, 'Submission actions must sit at the bottom of the tab')
  assert.equal(await readFile(join(folder, '正文.md'), 'utf8'), body)
  assert.deepEqual(await readFile(join(folder, '当前.png')), png)
  await text('.article-publishing-page', '已识别 1 个去重图片资源')
  await view('.agent-input').fill('掘金投稿未发')
  await text('.submission-sidebar .article-publishing-history-row', '未提交')
  const platformRows = await view('.submission-platforms button').evaluateAll(
    (buttons) => new Set(buttons.map((b) => b.offsetTop)).size,
  )
  assert(platformRows >= 1 && platformRows <= 2)
  await button('知乎', view('.submission-platforms')).click()
  await view('.submission-platforms [aria-pressed=true][aria-label="知乎"]').waitFor()
  assert.equal(await view('.submission-pick .submission-files').count(), 0)
  await button('掘金', view('.submission-platforms')).click()
  await text('.submission-pick .submission-files', '正文.md')
  await button('打开原稿').click()
  await checkInput('掘金写稿未发')
  assert.equal(await activeId(), writing)
  assert.equal(await view('.pw-body').inputValue(), body)
  await restore(submitting, '掘金投稿未发')
  await view('.submission-open').click()
  assert.equal(await activeId(), submitting)
  console.log(
    'S03 → S04 outline/body, asset, automatic folder, independent tabs',
    writing,
    submitting,
  )
  await s.close()
  await launch()
  await checkInput('掘金投稿未发')
  await restore(writing, '掘金写稿未发')
  assert.equal(await view('.pw-body').inputValue(), body)
  await restore(submitting, '掘金投稿未发')
  console.log('Restart restored both tabs, mode and both unsent inputs')
  const folders = { juejin: folder }
  for (const [label, id] of [
    ['小红书', 'xiaohongshu'],
    ['公众号', 'wechat'],
    ['知乎', 'zhihu'],
  ]) {
    await restore(writing, '掘金写稿未发')
    await add(label)
    await button('正文模式').click()
    await view('.pw-body').fill('# ' + label + '稿件\n\n联合验收正文')
    folders[id] = await send(label)
    if (id !== 'zhihu') {
      await text(
        '.article-publishing-page',
        id === 'wechat' ? '公众号 · 手动投稿' : '小红书 · Android 真机',
      )
      assert.equal(await view('.article-publishing-footer').count(), 0)
    }
  }
  const index = await read(join(project, '宣发', '写稿.json'))
  assert.equal(index.drafts.length, 4)
  assert(index.drafts.every((d) => d.final && d.topicId === 'schedule:' + plan.draftTopicId))
  console.log(
    'Four finalized platform folders, Android-only Xiaohongshu and manual WeChat confirmed',
  )
  // Local accounts with no credentials. Save drafts through the real IPC, never start publication.
  const ids = await page.evaluate(
    async ({ workspaceRef, folders }) => {
      const { webResources, articlePublishing } = window.cclinkStudio
      const ids = {}
      const ok = (result) => {
        if (!result.success) throw Error(result.error.message)
        return result.data
      }
      for (const [platform, host, url] of [
        ['juejin', 'juejin.cn', 'https://juejin.cn/editor/drafts/123456'],
        ['zhihu', 'www.zhihu.com', 'https://zhuanlan.zhihu.com/p/123456/edit'],
        ['csdn', 'www.csdn.net', null],
      ]) {
        const { account } = ok(
          await webResources.createConnection({
            workspaceRef,
            websiteName: platform,
            entryUrl: 'https://' + host,
            principalKind: 'personal',
            principalName: '联合验收',
            accountLabel: platform + '本地验收',
          }),
        )
        const { ref } = ok(
          await articlePublishing.inspectManuscript({
            workspaceRef,
            platform,
            path: folders[platform] ?? folders.zhihu,
          }),
        )
        const task = ok(
          await articlePublishing.createTask({
            workspaceRef,
            accountId: account.id,
            submission: ref,
            markdownPath: ref.markdownPath,
            fields: { title: platform + '联测稿', summary: '', category: '', tags: [] },
            ...(url && { existingDraft: { url, platformAccountId: 'fixture123' } }),
          }),
        )
        ids[platform] = task.id
        if (platform === 'csdn') {
          const { ref } = ok(
            await articlePublishing.inspectManuscript({
              workspaceRef,
              platform,
              path: folders.juejin,
            }),
          )
          ids.archived = ok(
            await articlePublishing.createTask({
              workspaceRef,
              accountId: account.id,
              submission: ref,
              markdownPath: ref.markdownPath,
              fields: { title: '已归档联测稿', summary: '', category: '', tags: [] },
            }),
          ).id
        }
      }
      return ids
    },
    { workspaceRef, folders },
  )
  // Reject the native authorization prompt. No account can acquire a publishing attempt.
  await s.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (_win, options) => {
      if (
        options.title !== '授权公开发布' ||
        options.defaultId !== 0 ||
        options.cancelId !== 0 ||
        !options.detail.includes('csdn联测稿') ||
        !options.detail.includes('csdn本地验收') ||
        !options.detail.includes('正文.md')
      )
        throw Error('Unexpected publication prompt')
      return { response: 0 }
    }
  })
  const cancelled = await page.evaluate(
    ({ workspaceRef, affairId }) =>
      window.cclinkStudio.articlePublishing.startTask({ workspaceRef, affairId }),
    { workspaceRef, affairId: ids.csdn },
  )
  assert.equal(cancelled.success, false)
  assert.match(cancelled.error.message, /未授权公开发布/)
  console.log('Native publication authorization cancelled, no execution')
  await s.close()
  // Reproduce offline recovery without sending to external sites. No renderer state is injected.
  const storePath = join(s.profile, 'web-affairs', 'web-affairs.json')
  const snapshot = await read(storePath)
  assert.equal(snapshot.affairs.length, 4)
  const archiveUrl = 'https://blog.csdn.net/fixture/article/details/123456789'
  for (const item of snapshot.affairs) {
    const p = item.articlePublishing
    if (item.id === ids.archived) {
      assert.equal(item.attempts.length, 0)
      p.execution.status = 'published'
      p.publication = { status: 'published', observedAt: item.updatedAt, url: archiveUrl }
      continue
    }
    const status =
      item.id === ids.juejin ? 'result-unknown' : item.id === ids.zhihu ? 'cancelled' : 'failed'
    p.execution.status = status
    if (status === 'result-unknown') p.publication.status = status
    assert.equal(item.attempts.length, 0)
  }
  snapshot.revision++
  await writeFile(storePath, JSON.stringify(snapshot))
  await launch()
  await stage('投稿管理')
  await button('掘金', view('.submission-platforms')).click()
  await view('.submission-sidebar .article-publishing-history-row')
    .filter({ hasText: '结果未知' })
    .click()
  await text('.article-publishing-footer', '只读核查')
  assert.equal(await activeId(), submitting)
  await checkInput('掘金投稿未发')
  assert.equal(await view('.article-publishing-footer button').count(), 1)
  assert.equal(await view('.article-publishing-retry-review').count(), 0)
  const denied = await page.evaluate(
    async ({ workspaceRef, affairId }) => {
      const api = window.cclinkStudio
      const result = await api.articlePublishing.startTask({ workspaceRef, affairId })
      const snapshot = await api.webAffairs.getSnapshot({ workspaceRef })
      return {
        result,
        attempts: snapshot.data.affairs.find((item) => item.id === affairId).attempts.length,
      }
    },
    { workspaceRef, affairId: ids.juejin },
  )
  assert.equal(denied.result.success, false)
  assert.match(denied.result.error.message, /只读/)
  assert.equal(denied.attempts, 0)
  await button('打开原稿', view('.article-publishing-page')).click()
  await checkInput('掘金写稿未发')
  assert.equal(await activeId(), writing)
  await view('.pw-body').fill(body + '\n修改原稿后必须重新核对。')
  await view('.pw-body').evaluate((field) => field.setSelectionRange(4, 7))
  await view('.pw-body').press('ControlOrMeta+s')
  await text('.pw-page header', '已保存')
  assert.deepEqual(
    await view('.pw-body').evaluate((field) => [
      field === document.activeElement,
      field.selectionStart,
      field.selectionEnd,
    ]),
    [true, 4, 7],
  )
  assert.match(await readFile(join(folder, '正文.md'), 'utf8'), /修改原稿后必须重新核对/)
  await restore(submitting, '掘金投稿未发')
  await text('.article-publishing-page', '原稿已变化')
  console.log('An edited original invalidated the frozen submission without rebinding either tab')
  await button('全部投稿记录', view('.submission-platforms')).click()
  await view('.submission-records tbody tr').nth(2).waitFor()
  assert.equal(await view('.submission-records tbody tr').count(), 3)
  assert.equal(await button('复制链接').count(), 1)
  await view('.submission-summary button').filter({ hasText: '已发布' }).click()
  await view('.submission-records .submission-title').click()
  await text('.submission-records aside', '平台结果回读')
  await text('.submission-records aside', archiveUrl)
  // Capture the clipboard request without replacing anything on the user's pasteboard.
  const copied = await page.evaluate(async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    let copied
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          copied = text
        },
      },
    })
    try {
      document.querySelector('.submission-records td:last-child button').click()
      return copied
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })
  assert.equal(copied, archiveUrl)
  await view('.submission-summary button').first().click()
  for (const [platform, label] of [
    ['zhihu', '知乎'],
    ['csdn', 'CSDN'],
  ]) {
    await page.getByLabel('按平台筛选').selectOption(platform)
    await page.getByLabel('按状态筛选').selectOption(platform === 'zhihu' ? 'cancelled' : 'failed')
    assert.equal(await view('.submission-records tbody tr').count(), 1)
    await text('.submission-records tbody tr', label)
    await view('.submission-title').click()
    await text('.submission-records aside', '投稿证据快照')
    await page.getByLabel('搜索投稿记录').fill('不存在的记录')
    await text('.submission-records', '无匹配投稿记录')
    await page.getByLabel('搜索投稿记录').fill('')
    await text('.submission-records tbody tr', label)
    await page.getByLabel('按状态筛选').selectOption('')
  }
  console.log(
    'Offline WebAffair fixtures: unknown read-only, no fresh attempts, two terminal platforms with filters, evidence and verified link copy',
  )
  await restore(writing, '掘金写稿未发')
  const assetRow = view('.pw-box .pw-draft').filter({ hasText: '当前.png' })
  await button('插入', assetRow).waitFor()
  const marked = await page.evaluate(
    async ({ workspacePath, folder }) => {
      const { promotionAssets } = window.cclinkStudio.fs
      const scan = await promotionAssets({ workspacePath, command: { action: 'scan', folder } })
      const { name, revision } = scan.library.selected.assets.find(
        (item) => item.name === '当前.png',
      )
      return promotionAssets({
        workspacePath,
        command: { action: 'mark', folder, name, revision, outdated: true },
      })
    },
    { workspacePath: project, folder: feature },
  )
  assert.equal(marked.success, true)
  await button('插入旧版', assetRow).waitFor()
  await rm(join(project, '宣发素材库', feature, '当前.png'))
  await assetRow.waitFor({ state: 'detached' })
  await text('.pw-box', '旧版.png')
  assert.deepEqual(await readFile(join(folder, '当前.png')), png)
  console.log(
    'The live S03 asset box followed S01 expiry and removal. The manuscript copy survived',
  )
  await button('返回排期').click()
  await button('移出排期池').click()
  await button('确认移出').click()
  await view('.topic-item').filter({ hasText: title }).waitFor({ state: 'detached' })
  await restore(writing, '掘金写稿未发')
  await text('.pw-current', '临时主题')
  assert.ok((await view('.pw-body').inputValue()).includes('修改原稿后必须重新核对'))
  console.log('Removing a scheduled topic preserved the open edited manuscript as unscheduled')
  // A native selection belongs to the activation that received it.
  await stage('素材库')
  await chooseFile('功能说明.md')
  await editNote().click()
  await view('.pa-doc textarea').fill('项目 A 保留的草稿')
  await s.pickDirectory(files[0])
  const pick = await page.evaluate(() =>
    window.cclinkStudio.dialog.showOpenDialog({ title: '验收素材' }),
  )
  assert.equal(pick.filePaths[0], files[0])
  const other = join(s.home, '另一项目')
  await mkdir(join(other, '宣发素材库', feature), { recursive: true })
  await s.pickDirectory(other)
  await button('新建或打开项目').click()
  await page.getByRole('button', { name: /打开已有项目/ }).click()
  await view('.project-strip-item[data-project-path="' + other + '"][aria-current=page]')
    .first()
    .waitFor()
  const imported = await page.evaluate(
    ({ workspacePath, folder, paths }) =>
      window.cclinkStudio.fs.promotionAssets({
        workspacePath,
        command: { action: 'import', folder, paths },
      }),
    { workspacePath: other, folder: feature, paths: pick.filePaths },
  )
  assert.equal(imported.success, false)
  assert.match(imported.error.message, /重新选择/)
  await assert.rejects(stat(join(other, '宣发素材库', feature, '当前.png')), { code: 'ENOENT' })
  await view('.project-strip-item[data-project-path="' + project + '"]')
    .first()
    .click()
  await view('.project-strip-item[data-project-path="' + project + '"][aria-current=page]')
    .first()
    .waitFor()
  await view('.pa-doc textarea').waitFor()
  assert.equal(await view('.pa-doc textarea').inputValue(), '项目 A 保留的草稿')
  console.log('Cross-project picker grant rejected and original project draft restored')
  assert.deepEqual(errors, [])
  console.log('promotion-flow smoke passed')
} catch (error) {
  console.error(
    (
      await page
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(0, 2800),
    errors,
  )
  throw error
} finally {
  try {
    await s?.close()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
