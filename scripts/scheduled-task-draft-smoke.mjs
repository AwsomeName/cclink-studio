#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdir, writeFile, rm, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sidebarEntry } from './sidebar-entry-lib.mjs'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

const directory = await mkdtemp(join(tmpdir(), 'studio-task-draft-'))
const studio = createDevelopmentSmoke(import.meta.url, { directory })
try {
  const profile = join(directory, 'user-data')
  const paths = ['fixture-a', 'fixture-b'].map((name) => join(studio.home, name))
  await mkdir(profile)
  for (const path of paths) {
    await mkdir(path)
    await writeFile(join(path, 'note.md'), '# Fixture')
  }
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      componentSetupPageSeenVersion: 2,
      startupWorkspaceTarget: 'resume',
      lastWorkspacePath: paths[0],
      recentWorkspacePaths: paths,
    }),
  )
  await writeFile(
    join(profile, 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: Object.fromEntries(
        paths.map((path) => [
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
  const { page } = await studio.launch()
  page.setDefaultTimeout(12000)
  await page.waitForSelector('.main-window')
  await page.evaluate(async () => {
    const { useScheduledTaskStore } =
      await import('/src/features/scheduled-tasks/scheduled-task-store.ts')
    const original = useScheduledTaskStore.getState()
    const calls = (window.taskDraftCalls = [])
    const watched = ['save', 'setEnabled', 'runNow']
    useScheduledTaskStore.setState(
      Object.fromEntries(
        watched.map((name) => [
          name,
          (...args) => {
            calls.push(name)
            return original[name](...args)
          },
        ]),
      ),
    )
  })
  const tab = (name) => page.locator('.tab-title').getByText(name, { exact: true })
  const content = page.getByRole('textbox', { name: '任务内容', exact: true })
  const title = page.getByLabel('任务名称', { exact: true })
  const switchTo = async (name) => {
    const entry = page.locator(
      `.project-strip-item[data-project-path="${join(studio.home, name)}"]`,
    )
    if (await entry.isVisible()) await entry.click()
    else {
      await page.getByRole('button', { name: '新建或打开项目', exact: true }).click()
      await page.locator('.workspace-open-recent button').filter({ hasText: name }).click()
    }
    await page
      .locator(`.project-strip-item.active[data-project-path="${join(studio.home, name)}"]`)
      .waitFor()
  }
  const checkEmpty = async (path) => {
    const result = await page.evaluate(
      (path) => window.cclinkStudio.scheduledTasks.list(path),
      path,
    )
    assert(result.success)
    assert.deepEqual(result.tasks, [])
    assert.deepEqual(await page.evaluate(() => window.taskDraftCalls), [])
  }
  const wizard = page.getByRole('dialog', { name: '设置我的空间' })
  if (await wizard.isVisible()) await wizard.getByRole('button', { name: '关闭首次使用' }).click()
  const note = page.locator('.file-tree-name').getByText('note.md', { exact: true })
  if (!(await note.isVisible())) await (await sidebarEntry(page, '文件')).click()
  await note.click()
  await page.waitForSelector('.markdown-editor-wrapper')
  await (await sidebarEntry(page, '定时调度')).click()
  const create = page.getByLabel('新建定时任务', { exact: true })
  await create.click()
  const task = await page.locator('.tab.active .tab-title').innerText()
  const marker = 'UNSAVED-' + crypto.randomUUID()
  await title.fill('甲')
  await content.fill(marker)
  await page.locator('.tab.active.dirty').waitFor()
  await tab('note.md').click()
  await page.waitForSelector('.markdown-editor-wrapper')
  await tab(task).click()
  await checkEmpty(paths[0])
  assert.equal(await content.inputValue(), marker, 'draft lost after switching to Markdown')
  assert.equal(await title.inputValue(), '甲')
  await page.locator('.tab.active.dirty').waitFor()
  console.log('PASS Markdown round trip')
  const unlisted = () =>
    page.evaluate(async () => {
      const { hasUnlistedTaskEdits } =
        await import('/src/features/scheduled-tasks/scheduled-task-draft-registry.ts')
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      return hasUnlistedTaskEdits(useTabStore.getState().tabs)
    })
  assert.equal(await unlisted(), false)
  await switchTo('fixture-b')
  await tab(task).waitFor({ state: 'detached' })
  assert.equal(await unlisted(), true, 'inactive draft missing from update protection')
  if (!(await create.isVisible())) await (await sidebarEntry(page, '定时调度')).click()
  await create.click()
  assert.equal(await content.inputValue(), '')
  await content.fill('B-' + marker)
  await checkEmpty(paths[1])
  await switchTo('fixture-a')
  await tab(task).click()
  assert.equal(await content.inputValue(), marker)
  await checkEmpty(paths[0])
  await switchTo('fixture-b')
  await tab(task).click()
  assert.equal(await content.inputValue(), 'B-' + marker)
  await checkEmpty(paths[1])
  console.log('PASS separate workspace drafts and no created tasks')
  await create.click()
  assert.equal(await content.inputValue(), '')
  await content.fill('SECOND-' + marker)
  await tab(task).first().click()
  assert.equal(await content.inputValue(), 'B-' + marker)
  await tab(task).last().click()
  assert.equal(await content.inputValue(), 'SECOND-' + marker)
  await checkEmpty(paths[1])
  console.log('PASS direct switch between two unsaved tasks')
  // Simulate the tab-store commit after explicit discard. A stale descriptor
  // must no longer resurrect the draft or leave the installation guard stuck.
  const discard = () =>
    page.evaluate(async () => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const { readTaskEdits } =
        await import('/src/features/scheduled-tasks/scheduled-task-draft-registry.ts')
      const { tabs, closeTab } = useTabStore.getState()
      const drafts = tabs.filter((t) => t.type === 'scheduled-task')
      const retained = drafts.every((t) => readTaskEdits(t))
      for (const tab of drafts) closeTab(tab.id)
      return { count: drafts.length, retained, cleared: drafts.every((t) => !readTaskEdits(t)) }
    })
  assert.deepEqual(await discard(), { count: 2, retained: true, cleared: true })
  assert.equal(await unlisted(), true)
  await switchTo('fixture-a')
  await tab(task).waitFor()
  assert.deepEqual(await discard(), { count: 1, retained: true, cleared: true })
  assert.equal(await unlisted(), false)
  await checkEmpty(paths[0])
  console.log('PASS discard releases only the matching drafts and the update guard')
} finally {
  await studio.stop()
  await rm(directory, { recursive: true, force: true, maxRetries: 3 })
}
