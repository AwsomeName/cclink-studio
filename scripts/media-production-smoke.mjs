#!/usr/bin/env node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= '39874'
const studio = createDevelopmentSmoke(import.meta.url)
const { runDir } = studio
const workspacePath = await mkdtemp(join(studio.home, 'media-smoke-'))
const sourcePath = join(workspacePath, 'launch.md')
let browser = null

async function startApp() {
  await mkdir(join(runDir, 'user-data'), { recursive: true })
  await writeFile(
    join(runDir, 'user-data', 'settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspacePath,
      recentWorkspacePaths: [workspacePath],
      componentSetupPageSeenVersion: 2,
    }),
  )
  await writeFile(
    join(runDir, 'user-data', 'workspace-state.json'),
    JSON.stringify({
      version: 2,
      workspaces: {},
      localWorkspaces: {
        fixture: {
          workspaceKey: workspacePath,
          workspacePath,
          ownerKey: null,
          updatedAt: Date.now(),
          storage: 'fallback',
          projectId: null,
        },
      },
    }),
  )
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

try {
  await writeFile(
    sourcePath,
    '# CCLink Studio 新品发布\n\n更快地整理本地资料，生成可审计的宣发内容。\n\n所有本地能力免登录使用。\n',
  )
  await startApp()
  browser = await studio.launch()
  const { page } = browser
  await page.setViewportSize({ width: 1440, height: 920 })
  await page.waitForSelector('.main-window', { timeout: 30_000 })

  await page.waitForFunction(async () => {
    const { useFsStore } = await import('/src/stores/fs-store.ts')
    const state = useFsStore.getState()
    return !state.loading && !state.switchingPath
  })
  const opened = await page.evaluate(async (path) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    return openWorkspaceRef({ kind: 'local', path })
  }, workspacePath)
  const workspaceError = await page.evaluate(
    async () => (await import('/src/stores/fs-store.ts')).useFsStore.getState().error,
  )
  assert(opened, `temporary workspace could not be opened: ${workspaceError}`)

  const selection = () =>
    page.evaluate(async () => {
      const { useAgentStore } = await import('/src/stores/agent-store.ts')
      const state = useAgentStore.getState()
      const chat = state.conversations[state.activeConversationId]
      return { id: chat.id, title: chat.title, input: chat.input }
    })
  const ordinary = await selection()
  const project = await page.evaluate(
    async ({ workspacePath, sourcePath }) =>
      window.cclinkStudio.mediaProjects.create({
        workspacePath,
        sourcePath,
        platform: 'douyin',
        aspectRatio: '9:16',
        targetDurationSeconds: 30,
      }),
    { workspacePath, sourcePath },
  )
  assert(project.success, project.success ? '' : project.error.message)
  await page.evaluate(
    async ({ id, title, workspacePath }) => {
      const { useTabStore } = await import('/src/stores/tab-store.ts')
      const { useUIStore } = await import('/src/stores/ui-store.ts')
      useUIStore.getState().showPanel('video-creation')
      useTabStore.getState().openTab({
        type: 'media-production',
        title,
        icon: '🎬',
        workspaceRef: { kind: 'local', path: workspacePath },
        mediaProject: { projectId: id },
      })
    },
    { id: project.project.id, title: project.project.title, workspacePath },
  )

  const studioView = page.locator('.video-studio')
  const banner = page.locator('.bound-video-title')
  await studioView.waitFor({ timeout: 15000 })
  await banner.filter({ hasText: project.project.title }).waitFor()
  const first = await selection()
  assert(first.id.startsWith('video-') && first.id !== ordinary.id, '工程没有切到专属会话')
  const title = page.getByLabel('工程标题', { exact: true })
  await title.fill('视频创作联测')
  await title.press('Enter')
  await banner.filter({ hasText: '视频创作联测' }).waitFor()
  assert((await selection()).title === '视频 · 视频创作联测', '保存后会话名未同步')
  await page.getByRole('tab', { name: /大纲/ }).click()
  const summary = page.locator('.vo-chapter-field textarea').first()
  await summary.fill('用一篇稿件，讲清楚产品的故事。')
  await studioView.getByRole('button', { name: '保存修改' }).click()
  await studioView.getByRole('button', { name: /已保存/ }).waitFor()
  await studioView.getByRole('button', { name: /让 Agent 调整大纲/ }).click()
  await page.waitForFunction(async () => {
    const { useAgentStore } = await import('/src/stores/agent-store.ts')
    return useAgentStore.getState().input.includes('大纲')
  })
  await page.screenshot({ path: join(runDir, 'video-creation-01-script.png') })
  // W5a: a new project is a visible folder in the project, next to the article.
  const projectDir = project.location?.directory
  assert(
    projectDir &&
      !project.location.legacy &&
      project.location.relativeDirectory.startsWith('视频/'),
    `project is not in a visible project folder: ${JSON.stringify(project.location)}`,
  )
  const newFile = join(projectDir, 'video-project.json')
  const saved = JSON.parse(await readFile(newFile, 'utf8'))
  assert(
    saved.title === '视频创作联测' && saved.scenes[0].narration.includes('一篇稿件'),
    '大纲和标题未保存',
  )
  await page.setViewportSize({ width: 960, height: 900 })
  await page.screenshot({ path: join(runDir, 'video-creation-narrow.png') })
  await page.setViewportSize({ width: 1680, height: 1050 })
  // Exercise the real asset service; the native file picker is outside CDP.
  const audioPath = join(workspacePath, 'voice.wav')
  const sampleRate = 8000
  const wav = Buffer.alloc(44 + sampleRate * 2)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  await writeFile(audioPath, wav)
  const imported = await page.evaluate(
    async ({ workspacePath, projectId, sourcePath }) => {
      const result = await window.cclinkStudio.mediaProjects.importAsset({
        workspacePath,
        projectId,
        sourcePath,
      })
      return result
    },
    { workspacePath, projectId: project.project.id, sourcePath: audioPath },
  )
  assert(imported.success, 'real audio asset import failed')
  // Add the imported asset to the persisted draft, then reopen using the existing tab store.
  const seeded = await page.evaluate(
    async ({ workspacePath, projectId, asset }) => {
      const loaded = await window.cclinkStudio.mediaProjects.get(workspacePath, projectId)
      if (!loaded.success) return loaded
      loaded.project.assets.push(asset)
      return window.cclinkStudio.mediaProjects.save({
        workspacePath,
        expectedRevision: loaded.project.revision,
        project: loaded.project,
      })
    },
    { workspacePath, projectId: project.project.id, asset: imported.asset },
  )
  assert(seeded.success, 'audio fixture persistence failed')
  await page.reload()
  await banner.filter({ hasText: '视频创作联测' }).waitFor({ timeout: 20000 })
  assert((await selection()).id === first.id, '重开工程更换了会话')
  const rail = page.locator('.video-rail-v2')
  if (!(await rail.getByLabel('背景音乐').isVisible()))
    await rail.locator('.video-collapse-toggle').click()
  await rail.getByLabel('背景音乐').selectOption(imported.asset.id)
  await page.waitForFunction(
    async ({ path, id }) => {
      const result = await window.cclinkStudio.mediaProjects.get(path, id)
      return (
        result.success &&
        result.project.renderSettings?.musicAssetId ===
          result.project.assets.find((a) => a.kind === 'audio')?.id
      )
    },
    { path: workspacePath, id: project.project.id },
  )
  const oldVersion = await banner.locator('span').innerText()
  await rail.getByTitle('基于当前版本派生一个新迭代 Tab').click()
  await page.waitForFunction((value) => {
    const chip = document.querySelector('.bound-video-title span')
    return chip && chip.innerText !== value
  }, oldVersion)
  assert((await selection()).id === first.id, '派生版本更换了会话')
  await page.evaluate(async (path) => {
    const { createQuickVideoProject } =
      await import('/src/features/media-production/video-navigation.tsx')
    await createQuickVideoProject(path)
  }, workspacePath)
  await banner.filter({ hasText: '新建视频' }).waitFor()
  const second = await selection()
  assert(second.id !== first.id && second.id !== ordinary.id, '不同工程复用了会话')
  await page.evaluate(async (path) => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    useTabStore
      .getState()
      .openTab({ type: 'editor', title: 'launch.md', icon: '📄', filePath: path })
  }, sourcePath)
  await banner.waitFor({ state: 'detached' })
  assert((await selection()).id === ordinary.id, '普通会话未恢复')
  await page.getByRole('combobox', { name: '切换视频工程' }).selectOption(project.project.id)
  await banner.filter({ hasText: '视频创作联测' }).waitFor()
  await page.screenshot({ path: join(runDir, 'video-audio.png') })
  const overflow = await page
    .locator('.video-studio')
    .evaluate((el) => el.scrollWidth > el.clientWidth + 2)
  assert(!overflow, 'workflow overflows its pane')
  console.log(
    `Media workflow smoke passed: project binding, rename, outline, draft prefill, audio, version and ordinary chat restoration. Screenshots: ${runDir}`,
  )
} catch (error) {
  const failedPage = browser?.page
  if (failedPage) {
    await failedPage
      .screenshot({ path: join(runDir, 'media-workflow-failed.png') })
      .catch(() => undefined)
    console.error(
      await failedPage
        .locator('.video-studio')
        .innerText()
        .catch(() => 'No workbench'),
    )
  }
  console.error(`Smoke evidence: ${runDir}`)
  throw error
} finally {
  await studio.stop()
  await rm(workspacePath, { recursive: true, force: true })
}
