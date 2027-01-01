// Opt-in. Real Electron, isolated Studio state and synthetic files. --agent uses the local agy login.
import {
  rename,
  copyFile,
  mkdir,
  readFile,
  writeFile,
  rm,
  mkdtemp,
  realpath,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { makeHome } from './diary-acceptance-lib.mjs'
import { selectCapability } from './sidebar-entry-lib.mjs'
const shots = resolve(process.argv[2] || '.cache/agent-artifacts/file-capabilities')
const live = process.argv.includes('--agent')
const root = await realpath(await mkdtemp(join(tmpdir(), 'studio-file-abilities-')))
console.log('isolated root', root)
let s, page
const shot = (name) => page.screenshot({ scale: 'css', path: join(shots, name + '.png') })
try {
  await mkdir(shots, { recursive: true })
  s = await makeHome(root, 'desktop', { browserAutomationMode: 'legacy-cdp', background: true })
  const profile = join(s.profile, 'settings.json')
  await writeFile(
    profile,
    JSON.stringify({
      ...JSON.parse(await readFile(profile, 'utf8')),
      permissionMode: 'full',
      runtimeOrders: { local: ['agy', 'codex', 'claude-code', 'claude-local'] },
    }),
  )
  const project = join(s.home, '样机项目')
  const other = join(s.home, '另一项目')
  const file = join(project, '样机评测.md')
  for (const d of [project, other]) await mkdir(d)
  await writeFile(file, '# 样机评测\n\n续航待测。\n')
  await writeFile(join(other, '样机评测.md'), '# 另一项目\n')
  const old = join(project, '评测.work.md')
  const bytes = `---
cclink: work/1
id: 2c1e7f4a-1b2c-4d3e-8f90-123456789abc
title: 样机评测
mode: writing
status: running
resources:
  - path: 样机评测.md
    access: write
requirements: []
on_finish: confirm-then-commit
created: '2026-11-30T16:20:00+08:00'
---

## 要做什么

核对续航数据

## 记录

- 曾编辑正文
`
  await writeFile(old, bytes)
  const start = async () => {
    page = await s.launch()
    await s.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(1500, 950),
    )
    page.on('pageerror', (e) => console.log('renderer', e.message))
    await page.evaluate(() => {
      window.runs = []
      window.cclinkStudio.agent.onRunStatus((e) =>
        window.runs.push({
          id: e.conversationId,
          status: e.status,
          done: !!e.completedAt,
          mode: e.permissionMode,
        }),
      )
    })
    const wizard = page.getByRole('button', { name: '关闭首次使用' }).first()
    if (await wizard.isVisible()) await wizard.click()
  }
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const item = (path) =>
    page.locator('.project-strip-item[data-project-path="' + path + '"]').first()
  const active = (path) =>
    page
      .locator('.project-strip-item[data-project-path="' + path + '"][aria-current=page]')
      .first()
      .waitFor()
  async function open(path) {
    await s.pickDirectory(path)
    await button('新建或打开项目').click()
    await page.getByRole('button', { name: /打开已有项目/ }).click()
    await active(path)
  }
  const chat = () => page.locator('[data-agent-landmark="composer"] .agent-input:visible').last()
  const bound = () =>
    page.locator('.bound-video-title').filter({ hasText: '写作专属会话 · 样机评测.md' }).waitFor()
  async function write() {
    await selectCapability(page, '写作')
    await button('打开已有').click()
    await page.locator('.writing-files button').filter({ hasText: '样机评测.md' }).click()
    await bound()
  }
  const send = async (text) => {
    const runtime = page.locator('[data-agent-action="runtime"]:visible').last()
    if (!(await runtime.innerText()).includes('agy')) {
      await runtime.click()
      await page
        .locator('.handoff-row > button')
        .filter({ has: page.getByText('本机 agy', { exact: true }) })
        .first()
        .click()
    }
    await page.evaluate(() => (window.runs = []))
    await chat().fill(text)
    await page.locator('[data-agent-action="send"]:visible').last().click()
    await page.waitForFunction(() => window.runs.some((r) => r.done), null, { timeout: 120000 })
    const last = await page.evaluate(() => window.runs.findLast((r) => r.done))
    console.log('run', last)
    assert.equal(last.status, 'succeeded')
    return last
  }
  await start()
  await open(project)
  await write()
  await shot('01-writing')
  console.log('writing opened')
  await page.locator('.writing-sidebar details summary').click()
  await page.locator('.writing-sidebar details button').first().click()
  await button('用写作能力继续').waitFor()
  await shot('02-history')
  await button('用写作能力继续').click()
  await bound()
  await page.waitForFunction(() =>
    document.querySelector('.agent-input')?.textContent?.includes('核对续航数据'),
  )
  assert.match(await chat().textContent(), /重做/)
  assert.equal(await page.evaluate(() => window.runs.length), 0)
  assert.equal(await readFile(old, 'utf8'), bytes)
  await shot('03-prefill')
  console.log('old file unchanged, goal not sent')
  if (live) {
    const run = await send(
      '只操作当前写作文稿，用命令行将正文中的“续航待测。”替换成“续航实测为四十小时。”，保留标题。不要修改其他文件，不要提交。只回复修改结果。',
    )
    assert.match(await readFile(file, 'utf8'), /四十小时/)
    assert.match(run.id, /^document-/)
    await page.locator('.file-reply').filter({ hasText: '样机评测.md' }).waitFor()
    assert.equal(await page.locator('.file-reply button').count(), 0)
    await shot('04-agent')
    for (const [mode, label] of [
      ['auto', '自动'],
      ['strict', '严格'],
    ]) {
      await page.locator('[data-agent-action="permissionMode"]:visible').last().click()
      await page.locator('.agent-permission-options strong').filter({ hasText: label }).click()
      const reply = await send(
        '无需任何工具，根据刚才对话，直接回复当前文稿标题和续航时长，不修改文件。',
      )
      assert.equal(reply.mode, mode)
      await shot('04-' + mode)
    }
  }
  await chat().fill('继续核对镜腿重量')
  await open(other)
  await write()
  assert.equal(await chat().textContent(), '')
  await item(project).click()
  await active(project)
  await bound()
  assert.equal(await chat().textContent(), '继续核对镜腿重量')
  await shot('05-switch')
  await s.close()
  await start()
  await active(project)
  await bound()
  assert.equal(await chat().textContent(), '继续核对镜腿重量')
  assert.equal(await readFile(old, 'utf8'), bytes)
  await shot('06-restart')
  console.log('PASS project isolation and restart')
  if (process.argv.includes('--files')) {
    const tree = (name) => page.locator('.file-tree-name').getByText(name, { exact: true })
    await selectCapability(page, '文件')
    await tree('样机评测.md').click()
    await button('写作会话').waitFor()
    await shot('10-ordinary')
    await button('写作会话').click()
    await bound()
    assert.equal(await chat().textContent(), '继续核对镜腿重量')
    await selectCapability(page, '文件')
    await tree('样机评测.md').click({ button: 'right' })
    await page.getByText('用写作能力打开', { exact: true }).last().waitFor()
    await shot('11-context')
    await page.getByText('用写作能力打开', { exact: true }).last().click()
    await bound()
    await selectCapability(page, '文件')
    await tree('样机评测.md').click({ button: 'right' })
    await page.getByText('重命名', { exact: true }).last().click()
    const input = page.getByLabel('重命名文件或文件夹')
    await input.fill('续航评测.md')
    await input.press('Enter')
    await page.locator('.bound-video-title').filter({ hasText: '续航评测.md' }).waitFor()
    await selectCapability(page, '写作')
    await page.locator('.writing-row').getByText('续航评测.md').waitFor()
    assert.equal(await chat().textContent(), '继续核对镜腿重量')
    await shot('12-rename')
    const createManuscript = async (name) => {
      await page
        .getByRole('button', { name: /新建文稿/ })
        .first()
        .click()
      await page.getByLabel('文稿名').fill(name)
      await button('创建并打开').click()
      await page
        .locator('.bound-video-title')
        .filter({ hasText: name + '.md' })
        .waitFor()
      assert.equal(await readFile(join(project, name + '.md'), 'utf8'), '')
    }
    await createManuscript('新文章')
    await rename(join(project, '续航评测.md'), join(project, '外部移动.md'))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page
      .locator('.writing-row')
      .getByText(/重新指定文件/)
      .waitFor()
    // Reusing the missing path must not expose the original draft to the new file.
    await createManuscript('续航评测')
    assert.equal(await chat().textContent(), '')
    await chat().fill('新稿独立草稿')
    await page
      .locator('.writing-row')
      .getByText(/重新指定文件/)
      .click()
    await shot('13-relocate')
    await page.locator('.writing-files').getByText('外部移动.md').click()
    await page.locator('.bound-video-title').filter({ hasText: '外部移动.md' }).waitFor()
    assert.equal(await chat().textContent(), '继续核对镜腿重量')
    await page.locator('.writing-row.selected .writing-remove').click()
    await page.locator('.writing-row').getByText('外部移动.md').waitFor({ state: 'hidden' })
    assert.match(await readFile(join(project, '外部移动.md'), 'utf8'), /续航/)
    await page.locator('.writing-row').getByText('续航评测.md').click()
    await page.locator('.bound-video-title').filter({ hasText: '续航评测.md' }).waitFor()
    assert.equal(await chat().textContent(), '新稿独立草稿')
    assert.equal(await readFile(old, 'utf8'), bytes)
    console.log('PASS manual entry, rename, create, reassign and hide')
  }
  if (process.argv.includes('--video')) {
    if (live) {
      await page.locator('[data-agent-action="permissionMode"]:visible').last().click()
      await page.locator('.agent-permission-options strong').filter({ hasText: '完全访问' }).click()
    }
    await copyFile('images/icon_108x108.png', join(project, '画面.png'))
    const video = await page.evaluate(async (workspacePath) => {
      const api = window.cclinkStudio.mediaProjects
      const created = await api.create({
        workspacePath,
        title: '样机介绍',
        parent: '视频',
        platforms: ['bilibili'],
        mutedCopy: false,
        materials: [workspacePath + '/画面.png'],
        start: { kind: 'empty' },
      })
      if (!created.success) throw Error(created.error.message)
      const project = created.project
      const saved = await api.save({
        workspacePath,
        expectedRevision: project.revision,
        project: {
          ...project,
          scenes: project.scenes.map((s) => ({
            ...s,
            durationSeconds: 3,
            assetId: project.assets[0].id,
            materialKind: 'workspace',
          })),
        },
      })
      if (!saved.success) throw Error(saved.error.message)
      return saved.project
    }, project)
    console.log('video', video.id, video.location)
    await selectCapability(page, '视频创作')
    await page.getByLabel('切换视频工程').selectOption(video.id)
    await page.locator('.bound-video-title').filter({ hasText: '视频工程专属会话' }).waitFor()
    await shot('07-video')
    const result = await send(
      '请先读工程，再仅使用 Studio 的 video_update_storyboard 工具改主分镜，projectDir=视频/样机介绍，brief=修改开场，scenes=' +
        JSON.stringify([
          {
            sceneId: video.scenes[0].id,
            subtitle: '开箱体验',
            visualDescription: '展示包装',
            narration: '看看这款样机',
          },
        ]) +
        '。不要手工写入 JSON，不要调用付费服务或运行 FFmpeg。若工具不可用就直接说明。',
    )
    assert.match(result.id, /^video-/)
    const review = page.locator('.story-review')
    await review.waitFor({ timeout: 15000 })
    await review.getByText('预览已完成').waitFor({ timeout: 60000 })
    await page.locator('.story-review-link').last().click()
    const list = page.locator('.story-review-list')
    await list
      .getByText(/开箱体验/)
      .first()
      .waitFor()
    await shot('08-review')
    await list.locator('button').first().click()
    await list.waitFor({ state: 'hidden' })
    await s.close()
    await start()
    await active(project)
    await page.locator('.story-review').getByText('预览已完成').waitFor()
    await shot('09-video-restart')
    const readTasks = () =>
      page.evaluate(
        async ([root, id]) => {
          const result = await window.cclinkStudio.mediaRender.listTasks(root, id)
          if (!result.success) throw Error(result.error.message)
          return result.tasks
        },
        [project, video.id],
      )
    const preview = await readTasks()
    assert.equal(preview.length, 1)
    assert.equal(preview[0].status, 'succeeded')
    assert.ok((await readFile(preview[0].outputPath)).length > 1000)
    await send('只根据之前对话，回复开场字幕，不用工具，不要修改。')
    assert.deepEqual(
      (await readTasks()).map((t) => t.id),
      [preview[0].id],
    )
    await page
      .getByRole('button', { name: /片段微调/ })
      .first()
      .click()
    await page.getByPlaceholder('输入这一段的字幕').fill('手动调整标题')
    await page.locator('.story-review [aria-expanded]').click()
    await page
      .locator('.story-review-list')
      .getByText(/之后有手动修改/)
      .waitFor()
    assert.doesNotMatch(await page.locator('.story-review-list').innerText(), /手动调整标题/)
    await shot('09-manual')
    await button('保存修改').click()
    await button('✓ 已保存').waitFor()
    await page
      .locator('.story-review-list')
      .getByText(/之后有手动修改/)
      .waitFor()
    assert.equal((await readTasks()).length, 1)
    console.log('PASS video')
  }
} catch (e) {
  if (page && !page.isClosed()) {
    console.log((await page.locator('body').innerText()).slice(-1300))
    await shot('diagnostic')
  }
  throw e
} finally {
  await s?.close()
  await rm(root, { recursive: true, force: true })
  await assert.rejects(realpath(root), { code: 'ENOENT' })
}
