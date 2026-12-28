import { sidebarEntry } from './sidebar-entry-lib.mjs'
import { cp, readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
export async function stageModel(profile) {
  const root = process.env.CCLINK_VIDEO_KOKORO_SOURCE
  assert(root, 'Provide an extracted model directory')
  const files = JSON.parse(await readFile('src/main/local-tts/kokoro-files.json', 'utf8'))
  const componentId = 'kokoro-tts-model',
    version = '1.1-zh'
  const target = join(profile, 'runtime-components', componentId, version)
  // The actual component manager verifies every installed file against its pinned digest.
  for (const { installedPath: path } of files) {
    await mkdir(dirname(join(target, path)), { recursive: true })
    await cp(join(root, path), join(target, path))
  }
  await writeFile(
    join(target, 'install-record.json'),
    JSON.stringify({
      schemaVersion: 1,
      componentId,
      version,
      sourceKind: 'direct',
      installedAt: Date.now(),
      files: files.map(({ installedPath: path, sha256, size }) => ({ path, sha256, size })),
    }),
  )
}
export async function runVoice(page, workspace, source, output) {
  const p = await page.evaluate(
    async ({ workspace, source }) => {
      const api = window.cclinkStudio.mediaProjects
      const result = await api.create({
        workspacePath: workspace,
        title: '配音测试',
        parent: '视频',
        materials: [source],
        platforms: ['bilibili'],
        mutedCopy: false,
        start: {
          kind: 'outline',
          sections: ['先看看电路板上的元件。', '接下来，检查走线和连接情况。'],
        },
      })
      if (!result.success) throw Error(result.error.message)
      const project = result.project
      project.scenes.forEach((s, i) => {
        s.assetId = project.assets[0].id
        s.materialKind = 'workspace'
        s.clip.start = i ? 9 : 0
      })
      const saved = await api.save({
        workspacePath: workspace,
        project,
        expectedRevision: project.revision,
      })
      if (!saved.success) throw Error(saved.error.message)
      return saved.project
    },
    { workspace, source },
  )
  await (await sidebarEntry(page, '视频创作')).click()
  await page.locator('.video-switcher select').selectOption(p.id)
  await page.getByRole('button', { name: '本地配音', exact: true }).click()
  await page.waitForFunction(
    () =>
      document.querySelector('audio[aria-label="旁白试听"]')?.readyState >= 1 ||
      !!document.querySelector('.video-studio [role=alert]'),
    null,
    { timeout: 100000 },
  )
  const error = await page.locator('.video-studio [role=alert]').allTextContents()
  assert.equal(error.length, 0, error.join(' '))
  const dir = join(workspace, '视频', '配音测试')
  const saved = JSON.parse(await readFile(join(dir, 'video-project.json'), 'utf8'))
  const asset = saved.assets.find((a) => a.id === saved.renderSettings.narrationAssetId)
  assert(asset)
  await cp(join(workspace, asset.path), join(output, '口播.wav'))
  const audio = page.locator('audio[aria-label="旁白试听"]')
  const duration = await audio.evaluate(async (a) => {
    await a.play()
    return a.duration
  })
  console.log(
    'Playing real Kokoro output',
    duration,
    saved.scenes.map((s) => s.durationSeconds),
  )
  assert(Math.abs(duration - saved.scenes.reduce((t, s) => t + s.durationSeconds, 0)) < 0.01)
  await page.waitForFunction(
    () => document.querySelector('audio[aria-label="旁白试听"]')?.ended,
    null,
    { timeout: 30000 },
  )
  await page.getByRole('button', { name: '导出发布包' }).click()
  await page
    .locator('.video-version')
    .filter({ hasText: /mp4$/ })
    .first()
    .waitFor({ timeout: 90000 })
  const report = await page.evaluate(
    ({ workspace, id }) => window.cclinkStudio.mediaRender.listTasks(workspace, id),
    { workspace, id: p.id },
  )
  const path = report.tasks[0].outputPath
  const streams = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', path]),
  ).streams
  assert(streams.some((s) => s.codec_name === 'aac' && Math.abs(+s.duration - duration) < 0.1))
  await cp(path, join(output, '本地配音.mp4'))
  await cp(join(dir, 'video-project.json'), join(output, '配音工程记录.json'))
  console.log('PASS local voice synthesis, playback, alignment and export')
}
