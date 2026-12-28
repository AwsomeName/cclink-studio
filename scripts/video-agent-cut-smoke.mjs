#!/usr/bin/env node
// Opt-in real Agent acceptance. The supplied recording will be sampled by the configured model.
import { sidebarEntry } from './sidebar-entry-lib.mjs'
import { cp, mkdir, mkdtemp, readFile, writeFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { createDevelopmentSmoke } from './smoke-view-driver.mjs'
import assert from 'node:assert/strict'
import { prepareCapture, runCapture } from './video-capture-acceptance.mjs'
const [source, output, saved] = process.argv.slice(2)
assert(
  source && output && !process.argv.includes('--offline'),
  'Provide recording and a new output folder',
)
const runDir = await realpath(await mkdtemp(join(tmpdir(), 'studio-recording-acceptance-')))
process.env.CCLINK_STUDIO_SMOKE_RUN_DIR = runDir
process.env.CCLINK_STUDIO_SMOKE_RENDERER_PORT = String(46500 + Math.floor(Math.random() * 1000))
const voiceMode = process.argv.includes('--voice')
const resume = !!saved && process.argv.includes('--shorten')
const studio = createDevelopmentSmoke(import.meta.url, {
  requires: voiceMode || (saved && !resume) ? 'components' : 'agent',
})
const workspace = join(studio.home, 'demo')
const profile = join(runDir, 'user-data')
let page
console.log('run', runDir)
try {
  await mkdir(output)
  await mkdir(join(workspace, '录屏'), { recursive: true })
  if (source === '--capture') await prepareCapture(workspace)
  else await cp(source, join(workspace, '录屏', basename(source)))
  if (saved && !voiceMode) {
    await mkdir(join(workspace, '视频', '演示剪辑'), { recursive: true })
    await cp(saved, join(workspace, '视频', '演示剪辑', 'video-project.json'))
  }
  await mkdir(profile)
  await writeFile(
    join(profile, 'settings.json'),
    JSON.stringify({
      lastWorkspacePath: workspace,
      recentWorkspacePaths: [workspace],
      componentSetupPageSeenVersion: 99,
      permissionMode: 'auto',
      autoProjectAccess: 'workspace',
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
  if (voiceMode) {
    const { stageModel } = await import('./video-voice-acceptance.mjs')
    await stageModel(profile)
  }
  page = (await studio.launch(profile)).page
  await page.setViewportSize({ width: 1500, height: 960 }).catch(() => {})
  await page.waitForSelector('.main-window', { timeout: 30000 })
  await page.waitForFunction(async () => {
    const { useFsStore } = await import('/src/stores/fs-store.ts')
    return !useFsStore.getState().loading && !useFsStore.getState().switchingPath
  })
  await page.evaluate(async (root) => {
    const { openWorkspaceRef } =
      await import('/src/features/workspace-open/workspace-open-controller.ts')
    await openWorkspaceRef({ kind: 'local', path: root })
    window.__cut = { tools: [], errors: [], complete: 0 }
    window.cclinkStudio.agent.onStreamEvent(({ event }) => {
      if (event?.type === 'tool')
        window.__cut.tools.push(JSON.stringify(event).match(/video_[a-z_]+/)?.[0] ?? 'other')
    })
    window.cclinkStudio.agent.onError((e) => window.__cut.errors.push(e.message?.slice(0, 240)))
    window.cclinkStudio.agent.onComplete(() => {
      window.__cut.complete++
    })
  }, workspace)
  const click = async (name) =>
    page.locator('.video-studio').getByRole('button', { name }).first().click({ timeout: 15000 })
  const shot = (name) => page.screenshot({ path: join(output, name + '.png') })
  const keep = page.getByRole('button', { name: '保留原范围' })
  if (await keep.isVisible()) await keep.click()
  if (voiceMode) {
    const { runVoice } = await import('./video-voice-acceptance.mjs')
    await runVoice(page, workspace, join(workspace, '录屏', basename(source)), output)
  } else if (source === '--capture') await runCapture(page, workspace, output)
  else {
    await (await sidebarEntry(page, '视频创作')).click({ timeout: 15000 })
    if (saved && !resume) {
      const p = JSON.parse(await readFile(saved, 'utf8'))
      await page.locator('.video-switcher select').selectOption(p.id)
      await page.locator('.video-frame video').waitFor({ timeout: 30000 })
      await page.waitForFunction(
        () => document.querySelector('.video-frame video')?.readyState >= 2,
      )
      await page
        .locator('.video-timeline button')
        .nth(Math.min(2, p.scenes.length - 1))
        .click()
      await page.getByRole('button', { name: '已保存', exact: true }).waitFor()
      await page.waitForTimeout(450)
      await shot('landscape')
      await click(/竖屏 9:16/)
      await page.getByRole('button', { name: '已保存', exact: true }).waitFor()
      await page.waitForTimeout(450)
      await shot('portrait')
      if (!p.video.ambient && !p.renderSettings?.musicAssetId) {
        await page.locator('.video-controls select').last().selectOption('ambient')
        await page.getByRole('button', { name: '已保存', exact: true }).waitFor()
      }
      page.on('dialog', (dialog) => dialog.accept())
      await click(/导出发布包/)
      let report = ''
      for (let n = 0; n < 900; n++) {
        await page.waitForTimeout(1000)
        const result = await page.evaluate(
          ({ workspace, id }) => window.cclinkStudio.mediaRender.listTasks(workspace, id),
          { workspace, id: p.id },
        )
        assert(result.success)
        const tasks = result.tasks
        const note = tasks.map((t) => t.status + ' ' + t.progress).join(', ')
        if (note !== report) console.log(note)
        report = note
        for (const t of tasks) if (t.status === 'failed') throw Error(t.errorMessage)
        if (tasks.length === 2 && tasks.every((t) => t.status === 'succeeded')) break
      }
      assert.equal(report, 'succeeded 100, succeeded 100')
      await cp(join(workspace, '视频', '演示剪辑'), join(output, '工程'), { recursive: true })
      await shot('complete')
      console.log('PASS reopened project and exported both ratios')
    } else {
      if (resume) {
        const p = JSON.parse(await readFile(saved, 'utf8'))
        await page.locator('.video-switcher select').selectOption(p.id)
      } else {
        await click(/从原始素材加工/)
        await click(new RegExp(basename(source)))
        await page.getByLabel('工程名称').fill('演示剪辑')
        await click(/创建工程目录并进入工作台/)
      }
      await page.locator('.video-frame video').waitFor({ timeout: 30000 })
      const file = join(workspace, '视频', '演示剪辑', 'video-project.json')
      const read = async () => JSON.parse(await readFile(file, 'utf8'))
      const original = await read()
      await shot('original')
      async function turn(button, request, round) {
        const before = await read()
        const composer = page.locator('[data-agent-landmark="composer"] textarea:visible').last()
        await composer.fill(request)
        await click(button)
        await page.waitForFunction(
          () =>
            [...document.querySelectorAll('textarea')].some((t) =>
              t.value.includes('video_analyze_recording'),
            ),
          null,
          { timeout: 10000 },
        )
        await page.locator('[data-agent-action="send"]:visible').last().click()
        const start = Date.now()
        let prev = ''
        while (Date.now() - start < 1200000) {
          const state = await page.evaluate(async () => {
            const { useAgentStore } = await import('/src/stores/agent-store.ts')
            const store = useAgentStore.getState()
            for (const r of store.pendingConfirmations) {
              const allow =
                /(?:^|__)video_(?:analyze_recording|extract_frames|record_readings|propose_cut)$/.test(
                  r.toolName,
                )
              await window.cclinkStudio.agent.resolveToolConfirmation(r.id, allow)
              store.removePendingConfirmation(r.id)
            }
            return window.__cut
          })
          const diagnostic = JSON.stringify(state)
          if (prev !== diagnostic)
            console.log(round, state.tools.length, state.tools.at(-1), state.complete, state.errors)
          prev = diagnostic
          const current = await read()
          if (
            current.revision > before.revision &&
            current.video.summary &&
            current.versions.length > before.versions.length
          ) {
            await writeFile(join(output, round + '.json'), JSON.stringify(current, null, 2))
            await new Promise((r) => setTimeout(r, 1800))
            // The project revision is durable even if a background window cannot be captured.
            await page
              .screenshot({ path: join(output, round + '.png'), timeout: 8000 })
              .catch((error) => console.warn('Agent screenshot unavailable', error.message))
            console.log(round, 'saved', current.brief.targetDurationSeconds, current.scenes.length)
            return current
          }
          if (state.errors.length || state.complete >= (resume ? 1 : round))
            throw Error('Agent stopped before saving a cut')
          await new Promise((r) => setTimeout(r, 1500))
        }
        throw Error('Agent timeout')
      }
      const first = resume
        ? original
        : await turn(
            /让 Agent 粗剪/,
            '请把这段录屏剪成 Studio 可视化操作演示，保留连续操作和关键变化前后的过程，剪掉重复等待，保留对话与板图联动，加准确简短的字幕，给横竖屏版本。',
            1,
          )
      if (!resume) assert(first.brief.targetDurationSeconds < original.brief.targetDurationSeconds)
      await page
        .locator('.video-timeline button')
        .nth(
          Math.max(
            0,
            first.scenes.findIndex((s) => s.durationSeconds < 6),
          ),
        )
        .evaluate((b) => b.click())
      await page.getByRole('button', { name: '已保存', exact: true }).waitFor()
      await page.getByRole('button', { name: '锁定', exact: true }).evaluate((b) => b.click())
      await page.getByRole('button', { name: '已保存', exact: true }).waitFor()
      const locked = (await read()).scenes.find((s) => s.clip.locked)
      assert(locked)
      if (!resume)
        await page.waitForFunction(() => window.__cut.complete >= 1, null, { timeout: 120000 })
      const second = await turn(
        /让 Agent 缩短/,
        '时长还能再压缩一下吗？请尽量控制在一分钟左右。',
        2,
      )
      assert(second.brief.targetDurationSeconds < first.brief.targetDurationSeconds)
      assert.deepEqual(second.scenes.find((s) => s.id === locked.id)?.clip, locked.clip)
      assert(
        second.scenes.some(
          (s) =>
            s.id === locked.id && s.clip.locked && s.durationSeconds === locked.durationSeconds,
        ),
      )
      console.log(
        resume ? 'PASS real Agent shortened restored version' : 'PASS two real agent cuts',
      )
    }
  }
} catch (e) {
  await page?.screenshot({ path: join(output, 'failure.png') }).catch(() => {})
  throw e
} finally {
  await studio.stop()
  await rm(runDir, { recursive: true, force: true })
}
