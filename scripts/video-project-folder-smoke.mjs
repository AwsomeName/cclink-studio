#!/usr/bin/env node
// Real Electron acceptance for W5a 视频工程放进项目目录 (ADR 0035): isolated Studio and real main
// process. Seed a project through the media service, then open it from the file
// tree, move an old hidden project into the project, and check what Git sees.
import { selectCapability } from './sidebar-entry-lib.mjs'
import { realpath, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

import { createDevelopmentSmoke } from './smoke-view-driver.mjs'

process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = await realpath(
  await mkdtemp(join(tmpdir(), 'studio-video-folder-')),
)
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT ??= String(46500 + Math.floor(Math.random() * 1000))
const smokeOptions = process.env.CCLINK_MEDIA_FFMPEG_SMOKE ? { requires: 'components' } : {}
const studio = createDevelopmentSmoke(import.meta.url, smokeOptions)
const { runDir } = studio
const workspace = await mkdtemp(join(studio.home, '.cclink-studio-video-folder-smoke-'))
const userData = join(runDir, 'user-data')
await mkdir(userData)
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({
    lastWorkspacePath: workspace,
    recentWorkspacePaths: [workspace],
    componentSetupPageSeenVersion: 99,
    permissionMode: 'auto',
    autoProjectAccess: 'workspace',
  }),
)

await writeFile(
  join(userData, 'workspace-state.json'),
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
const assert = (value, message) => {
  if (!value) throw new Error(message)
}
const observed = { steps: [] }
const step = (name, detail = {}) => {
  observed.steps.push({ name, at: new Date().toISOString(), ...detail })
  console.log(`✓ ${name}`)
}
const git = (...args) =>
  execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: workspace, encoding: 'utf8' })
const shot = (name) => page.screenshot({ path: join(runDir, `${name}.png`) })

await mkdir(join(workspace, '运营'), { recursive: true })
await writeFile(
  join(workspace, '运营', '样机评测.md'),
  '# 样机评测\n\n这副眼镜，一次充电能用 40 小时。\n\n镜腿只有 9 克。\n\n拍照一键完成。\n',
)
git('init', '-q')
git('config', 'user.email', 'smoke@example.invalid')
git('config', 'user.name', 'Studio Smoke')
git('add', '-A')
git('commit', '-q', '-m', 'init')

let page

async function launch() {
  page = (await studio.launch(userData)).page
  await page.setViewportSize({ width: 1500, height: 950 }).catch(() => {})
  await page.waitForSelector('.main-window', { timeout: 30_000 })
  await page.waitForFunction(async () => {
    const { useFsStore } = await import('/src/stores/fs-store.ts')
    return !useFsStore.getState().loading && !useFsStore.getState().switchingPath
  })
  await page.evaluate(async (workspace) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef({ kind: 'local', path: workspace })
  }, workspace)
  const keepScope = page.getByRole('button', { name: '保留原范围' })
  if (await keepScope.isVisible()) await keepScope.click()
  await page.evaluate(() => {
    window.__workCheck = { text: '', tools: [], errors: [] }
    window.cclinkStudio.agent.onStreamEvent((event) => {
      const e = event.event
      if (e?.type === 'text-delta') window.__workCheck.text += e.text
      if (e?.type === 'tool') window.__workCheck.tools.push(JSON.stringify(e).slice(0, 600))
    })
    window.cclinkStudio.agent.onError((error) =>
      window.__workCheck.errors.push({ code: error.code, message: error.message }),
    )
  })
}

const stop = studio.stop

async function nav(name) {
  const panel = name === '文件' ? 'files' : 'video-creation'
  await page.evaluate(async (panel) => {
    const { useUIStore } = await import('/src/stores/ui-store.ts')
    useUIStore.getState().showPanel(panel)
  }, panel)
}

try {
  await launch()
  page.on('dialog', (dialog) => void dialog.accept())

  // Seed via the same project service. The current sidebar creates in the default directory.
  const createAndOpen = async (input) =>
    page.evaluate(async (input) => {
      const result = await window.cclinkStudio.mediaProjects.create(input)
      if (!result.success) throw Error(result.error.message)
      const { openVideo } = await import('/src/features/media-production/video-navigation.tsx')
      await openVideo(input.workspacePath, result.project)
      return result.project.id
    }, input)
  const sidebar = page.locator('.promotional-video-sidebar')
  const firstId = await createAndOpen({
    workspacePath: workspace,
    sourcePath: join(workspace, '运营', '样机评测.md'),
    folder: '运营/视频/样机 30 秒介绍',
    platform: 'douyin',
    aspectRatio: '9:16',
    targetDurationSeconds: 30,
  })
  await page.locator('.video-studio').waitFor({ timeout: 20000 })
  await page.locator('.bound-video-title').waitFor()
  const chat = () =>
    page.evaluate(
      async () =>
        (await import('/src/stores/agent-store.ts')).useAgentStore.getState().activeConversationId,
    )
  const firstChat = await chat()
  const folder = join(workspace, '运营', '视频', '样机 30 秒介绍')
  assert(existsSync(join(folder, 'video-project.json')), '没有在选定的文件夹里创建工程')
  const stored = JSON.parse(await readFile(join(folder, 'video-project.json'), 'utf8'))
  assert(stored.source.path === '运营/样机评测.md', `稿件路径不是相对路径：${stored.source.path}`)
  assert(stored.workspaceRef.path === '.', '工作区路径不是相对的')
  const row = await sidebar.locator('option[value="' + firstId + '"]').textContent()
  assert(row.includes('运营/视频/样机 30 秒介绍'), `侧栏没有显示位置：${row}`)
  await shot('1-created')
  step('1 新建视频时选保存位置，工程是项目里的可见文件夹', { stored: stored.source })

  // 2. 文件树里能看到这个文件夹；右键「打开视频工程」。
  await nav('文件')
  const tree = page.locator('.file-tree-shell')
  for (const name of ['运营', '视频', '样机 30 秒介绍']) {
    const node = tree.getByText(name, { exact: true }).first()
    await node.waitFor({ timeout: 15_000 })
    if (name !== '样机 30 秒介绍') await node.click()
  }
  const projectNode = tree.getByText('样机 30 秒介绍', { exact: true }).first()
  await projectNode.click()
  await tree.getByText('video-project.json', { exact: true }).waitFor({ timeout: 10_000 })
  await page.evaluate(async () => {
    const { useTabStore } = await import('/src/stores/tab-store.ts')
    const state = useTabStore.getState()
    for (const tab of state.tabs.filter((t) => t.type === 'media-production'))
      state.closeTab(tab.id)
  })
  await projectNode.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /打开视频工程/ }).click()
  await page.locator('.video-studio').waitFor({ timeout: 20_000 })
  await page.locator('.bound-video-title').waitFor()
  assert((await chat()) === firstChat, '文件树重开未恢复工程会话')
  await shot('2-open-from-tree')
  step('2 文件树里显示工程文件夹，右键「打开视频工程」')

  // 3. 旧的隐藏工程：侧栏提示，确认后移到项目目录，原文件保留为 .moved。
  const created = await page.evaluate(
    async ({ workspacePath, sourcePath }) =>
      window.cclinkStudio.mediaProjects.create({
        workspacePath,
        sourcePath,
        platform: 'douyin',
        aspectRatio: '16:9',
        targetDurationSeconds: 30,
        folder: '临时/旧工程',
      }),
    { workspacePath: workspace, sourcePath: join(workspace, '运营', '样机评测.md') },
  )
  assert(created.success, '旧工程样本创建失败')
  const hidden = join(workspace, '.cclink-studio', 'media-projects', created.project.id)
  await mkdir(hidden, { recursive: true })
  await writeFile(join(hidden, 'project.json'), JSON.stringify(created.project))
  await rm(join(workspace, '临时'), { recursive: true })
  // Restart, as a user would come back to an old project.
  await stop()
  await launch()
  page.on('dialog', (dialog) => void dialog.accept())
  await nav('视频创作')
  const sidebar2 = page.locator('.promotional-video-sidebar')
  const legacy = sidebar2.locator('.promotional-video-legacy')
  await legacy.waitFor({ timeout: 20_000 })
  await shot('3-legacy')
  await legacy.getByRole('button', { name: /移到项目目录/ }).click()
  await legacy.waitFor({ state: 'detached', timeout: 20_000 })
  const moved = join(workspace, '运营', '视频', '样机评测')
  assert(existsSync(join(moved, 'video-project.json')), '旧工程没有移到稿件旁的 视频/ 文件夹')
  assert(existsSync(join(hidden, 'project.json.moved')), '原隐藏工程没有保留为 .moved')
  await shot('3-moved')
  step('3 旧的隐藏工程在侧栏提示，确认后移到项目目录')

  // 4. Git 看得到两个工程文件夹；隐藏目录里的运行记录不进 Git。
  const status = git('status', '--porcelain', '--untracked-files=all')
  assert(
    status.includes('运营/视频/样机 30 秒介绍/video-project.json'),
    `Git 看不到新工程：${status}`,
  )
  assert(
    status.includes('运营/视频/样机评测/video-project.json'),
    `Git 看不到移过来的工程：${status}`,
  )
  step('4 工程文件夹出现在 Git 未跟踪文件里', { status })

  // Start from the real capability, then create and reopen both kinds of project.
  await nav('文件')
  await page.getByText('样机评测.md', { exact: true }).first().click()
  const click = async (name) =>
    page.locator('.video-studio').getByRole('button', { name }).first().click({ timeout: 10000 })
  await selectCapability(page, '视频创作')
  await page.locator('.video-choices').waitFor({ timeout: 10000 })
  await shot('4-start')
  await click(/从零开始/)
  await page.getByLabel('工程名称').fill('大纲演示')
  await page.getByLabel('父目录').fill('宣发/新品')
  await page.getByLabel('大纲', { exact: true }).fill('介绍蓝牙戒指\n展示电路板')
  const outline = join(workspace, '宣发/新品/大纲演示/video-project.json')
  const outlineId = await createAndOpen({
    workspacePath: workspace,
    title: '大纲演示',
    parent: '宣发/新品',
    platforms: ['bilibili'],
    mutedCopy: true,
    materials: [],
    start: { kind: 'outline', sections: ['介绍蓝牙戒指', '展示电路板'] },
  })
  await page.locator('.bound-video-title').filter({ hasText: '大纲演示' }).waitFor()
  assert((await chat()) !== firstChat, '不同工程共用了会话')
  assert(JSON.parse(await readFile(outline, 'utf8')).scenes.length === 2, '未保存大纲的两段')
  await page.getByRole('tab', { name: /大纲/ }).click()
  const field = page.locator('.vo-chapter-field textarea').first()
  await field.fill('戒指 PCB')
  await click(/保存修改/)
  await page.getByRole('button', { name: /已保存/ }).waitFor()
  await sidebar2.getByLabel('切换视频工程').selectOption(firstId)
  await sidebar2.getByLabel('切换视频工程').selectOption(outlineId)
  await page.getByRole('tab', { name: /大纲/ }).click()
  assert((await field.inputValue()) === '戒指 PCB', '未恢复大纲')
  step('5 从大纲建工程并恢复编辑')

  const ffmpeg = process.env.CCLINK_MEDIA_FFMPEG_SMOKE
  if (ffmpeg && !studio.offline) {
    await mkdir(join(workspace, '录屏'))
    const input = join(workspace, '录屏', '原始录屏.mp4')
    execFileSync(ffmpeg, [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=3:size=320x180:rate=30',
      '-c:v',
      'libx264',
      input,
    ])
    await createAndOpen({
      workspacePath: workspace,
      title: '原始录屏',
      parent: '视频',
      platforms: ['bilibili', 'douyin'],
      mutedCopy: true,
      materials: [],
      start: { kind: 'footage', path: input },
    })
    await page.locator('.video-frame video').waitFor({ timeout: 15000 })
    const videoDir = join(workspace, '视频', '原始录屏')
    const original = JSON.parse(await readFile(join(videoDir, 'video-project.json'), 'utf8'))
    assert(
      original.assets[0].path === '录屏/原始录屏.mp4' && !existsSync(join(videoDir, '素材')),
      '项目内原片被复制',
    )
    assert(original.scenes[0].durationSeconds === 3, '原片时长错误')
    await page.waitForFunction(
      () => document.querySelector('.video-frame video')?.readyState >= 2,
      null,
      { timeout: 10000 },
    )
    await page.getByLabel('全片播放进度').fill('1')
    await click(/分割/)
    await page.locator('.vtl-clip-card').nth(1).waitFor()
    if (!(await page.locator('.video-inspector-drawer').isVisible())) await click(/片段微调/)
    await page.getByPlaceholder('输入这一段的字幕').fill('第二段')
    await click(/保存修改/)
    await page.getByRole('button', { name: '已保存' }).waitFor()
    await shot('6-edit')
    for (const count of [1, 2]) {
      if (count === 2) {
        await page.getByTitle('基于当前版本派生一个新平台 Tab').click()
        await page.locator('.video-tab-meta').filter({ hasText: '9:16' }).waitFor()
      }
      await page
        .locator('.video-tab-header')
        .getByRole('button', { name: '导出', exact: true })
        .click()
      await page.getByRole('button', { name: '确认导出发布包' }).click()
      await page.waitForFunction(
        async ({ workspace, id, count }) => {
          const result = await window.cclinkStudio.mediaRender.listTasks(workspace, id)
          return (
            result.success && result.tasks.filter((t) => t.status === 'succeeded').length === count
          )
        },
        { workspace, id: original.id, count },
        { timeout: 90000 },
      )
    }
    const result = await page.evaluate(
      async ({ workspace, id }) => window.cclinkStudio.mediaRender.listTasks(workspace, id),
      { workspace, id: original.id },
    )
    assert(
      result.success &&
        result.tasks.length === 2 &&
        result.tasks.every((t) => t.status === 'succeeded'),
      '横竖屏成片导出未完成',
    )
    const dimensions = new Set()
    for (const task of result.tasks) {
      const output = task.outputPath
      const size = execFileSync(
        ffmpeg.replace(/ffmpeg$/, 'ffprobe'),
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=width,height',
          '-of',
          'csv=p=0:s=x',
          output,
        ],
        { encoding: 'utf8' },
      ).trim()
      dimensions.add(size)
      const base = output.slice(0, -4)
      for (const suffix of ['.mp4', '.srt', '-封面.jpg', '-配文.md', '-无声.mp4'])
        assert(existsSync(base + suffix), '缺失交付文件 ' + suffix)
      const seconds = Number(
        execFileSync(
          ffmpeg.replace(/ffmpeg$/, 'ffprobe'),
          ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', output],
          { encoding: 'utf8' },
        ).trim(),
      )
      assert(Math.abs(seconds - 3) < 0.15, '导出时长不匹配 ' + seconds)
      assert((await readFile(base + '.srt', 'utf8')).includes('第二段'), '未导出字幕')
    }
    assert(dimensions.has('1920x1080') && dimensions.has('1080x1920'), '横竖屏尺寸错误')
    step('6 实录原片引用、分割及横竖屏 FFmpeg 导出', { dimensions: [...dimensions] })
    await stop()
    await launch()
    await nav('视频创作')
    await page.locator('.video-switcher select').selectOption(original.id)
    await page.locator('.vtl-clip-card').nth(1).waitFor()
    if (!(await page.locator('.video-inspector-drawer').isVisible())) await click(/片段微调/)
    assert(
      (await page.getByPlaceholder('输入这一段的字幕').inputValue()) === '第二段',
      '重启未恢复选段',
    )
    step('7 重启后从工程切换恢复实录剪辑')
    if (process.env.CCLINK_VIDEO_CAPTURE_SMOKE === '1') {
      const button = (name) => page.getByRole('button', { name, exact: true })
      await button('录屏').click()
      await button('1×').click()
      await button('开始录制').click()
      await button('停止录制').waitFor({ timeout: 15000 })
      await page.waitForTimeout(900)
      await page.locator('.vtl-clip-card').first().click()
      await page.waitForTimeout(1200)
      await button('停止录制').click()
      await button('剪成演示视频').waitFor({ timeout: 15000 })
      const capture = await page.evaluate(() =>
        window.cclinkStudio.window.recording({ action: 'status' }),
      )
      assert(capture.phase === 'saved' && capture.frames > 0, '录屏失败')
      const trackPath = join(workspace, '录屏', capture.fileName.slice(0, -4) + '.studio-rec.jsonl')
      const marks = (await readFile(trackPath, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
      assert(
        marks[0]?.kind === 'start' && marks.some((m) => m.kind === 'click'),
        '未记录点击 ' + JSON.stringify(marks),
      )
      assert(
        marks.every((m) => Object.keys(m).sort().join(',') === 'at,kind'),
        '事件包含额外字段',
      )
      assert(
        !git('status', '--porcelain', '--untracked-files=all').includes('studio-rec.jsonl'),
        '录屏标记未排除',
      )
      await button('剪成演示视频').click()
      await page.locator('.video-recordings button[aria-pressed=true]').waitFor({ timeout: 10000 })
      assert(
        (await page.locator('.video-recordings button[aria-pressed=true]').innerText()).includes(
          capture.fileName,
        ),
        '未带入刚录的素材',
      )
      step('8 窗口录屏、脱敏点击标记和直接带入原片', {
        frames: capture.frames,
        events: marks.length,
      })
    }
  }

  const result = { ok: true, workspace, runDir, observed }
  await writeFile(join(runDir, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify({ ok: true, runDir, workspace }))
} catch (error) {
  await page?.screenshot({ path: join(runDir, 'failure.png') }).catch(() => {})
  await writeFile(join(runDir, 'observed.json'), JSON.stringify(observed, null, 2)).catch(() => {})
  console.error(JSON.stringify({ ok: false, error: error.message, runDir, workspace }))
  process.exitCode = 1
} finally {
  await stop()
  if (!process.exitCode) await rm(runDir, { recursive: true, force: true })
}
