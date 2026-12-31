import { StoryTurns } from './storyboard-turn'
import { z } from 'zod'
import type { StoryReview } from '../../shared/media-production/storyboard-review'
import { createHash } from 'node:crypto'
const reviewSchema = z.object({
  changes: z.array(
    z.object({
      sceneId: z.string(),
      index: z.number(),
      title: z.string(),
      parts: z.array(z.string()),
    }),
  ),
  revision: z.number(),
  manual: z.boolean(),
  runId: z.string(),
  digest: z.string().optional(),
})
function sceneDigest(project: MediaProject) {
  return createHash('sha256').update(JSON.stringify(project.scenes)).digest('hex')
}
import {
  captionIntervals,
  frameRegions,
  type VideoFrame,
} from '../../shared/media-production/video-creation'
import { cropFilter } from './recording-analysis'
import { videoAspects } from '../../shared/media-production/video-creation'
import {
  activateVersionForExport,
  resolveVersionSlice,
} from '../../shared/media-production/video-versions'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type {
  MediaProject,
  MediaProjectAsset,
  MediaProjectFailure,
} from '../../shared/media-production/media-project-types'
import type {
  CreateMediaRenderTaskInput,
  MediaRenderRuntimeStatus,
  MediaRenderRuntimeStatusResult,
  MediaRenderStep,
  MediaRenderTask,
  MediaRenderTaskListResult,
  MediaRenderTaskResult,
} from '../../shared/media-production/media-render-types'
import type { MediaProjectService } from './media-project-service'

const TASK_FILE = 'render-tasks.json'

interface CommandResult {
  stdout: string
  stderr: string
}

interface MediaRenderDependencies {
  now: () => number
  run: (executable: string, args: string[], signal?: AbortSignal) => Promise<CommandResult>
  configuredExecutable?: string
  /** Where Studio's one-click install puts FFmpeg; tried right after an explicitly configured one. */
  studioExecutable?: string
}

const DEFAULT_DEPENDENCIES: MediaRenderDependencies = {
  now: Date.now,
  run: (executable, args, signal) =>
    new Promise((resolve, reject) => {
      execFile(
        executable,
        args,
        { maxBuffer: 16 * 1024 * 1024, signal },
        (error, stdout, stderr) => {
          if (error) {
            reject(new Error(`${stderr || stdout || error.message}`.trim()))
            return
          }
          resolve({ stdout, stderr })
        },
      )
    }),
  configuredExecutable: process.env.CCLINK_FFMPEG_PATH,
}

export function mediaRenderDependencies(
  overrides: Partial<MediaRenderDependencies>,
): MediaRenderDependencies {
  return { ...DEFAULT_DEPENDENCIES, ...overrides }
}

interface ResolvedRuntime {
  status: MediaRenderRuntimeStatus
  executable: string | null
}

export class MediaRenderService {
  hasActiveWork(): boolean {
    return this.activeTasks.size > 0
  }
  private mutationQueue: Promise<unknown> = Promise.resolve()
  private readonly activeTasks = new Map<string, Promise<void>>()
  private runtimePromise: Promise<ResolvedRuntime> | null = null

  constructor(
    private readonly projectService: MediaProjectService,
    private readonly dependencies: MediaRenderDependencies = DEFAULT_DEPENDENCIES,
  ) {
    this.projectService.onStoryboardSaved = (before, after, owner) =>
      this.storyTurns.saved(before, after, owner)
  }
  readonly storyTurns = new StoryTurns(async (project, review, signal) => {
    const workspacePath = project.workspaceRef.path
    const projectId = project.id
    const outputPath = join(
      await this.renderDirectory(workspacePath, projectId, randomUUID()),
      '预览.mp4',
    )
    signal.throwIfAborted()
    const input = { workspacePath, projectId, projectRevision: project.revision, outputPath }
    const snapshot = { ...review, digest: review.digest ?? sceneDigest(project) }
    const result = await this.createTask(input, { review: snapshot, signal })
    if (!result.success && !signal.aborted) {
      const now = this.dependencies.now()
      await this.upsertTask({
        ...input,
        id: randomUUID(),
        review: snapshot,
        createdAt: now,
        updatedAt: now,
        step: 'validating',
        progress: 0,
        status: 'failed',
        errorMessage: result.error.message,
        runtimeUnavailable: result.error.code === 'MEDIA_PROJECT_RENDER_UNAVAILABLE',
      })
    }
    this.projectService.notifyChanged(workspacePath)
    if (result.success) await this.activeTasks.get(result.task.id)
  })
  dispose() {
    this.projectService.onStoryboardSaved = undefined
    this.storyTurns.dispose()
  }

  async getRuntimeStatus(): Promise<MediaRenderRuntimeStatusResult> {
    return { success: true, runtime: (await this.resolveRuntime()).status }
  }

  async createTask(
    input: CreateMediaRenderTaskInput,
    preview?: { review: StoryReview; signal: AbortSignal },
  ): Promise<MediaRenderTaskResult> {
    const runtime = await this.resolveRuntime()
    if (!runtime.executable) {
      return failure(
        'MEDIA_PROJECT_RENDER_UNAVAILABLE',
        runtime.status.reason || '未检测到可用的 FFmpeg',
        '安装包含 libx264 与 subtitles 滤镜的 FFmpeg，重启 Studio 后再导出',
      )
    }
    const projectResult = await this.projectService.get(input.workspacePath, input.projectId)
    if (!projectResult.success) return projectResult
    if (projectResult.project.revision !== input.projectRevision) {
      return failure('MEDIA_PROJECT_REVISION_CONFLICT', '工程已更新，请保存并基于最新版本重新导出')
    }
    if (projectResult.missingAssetIds?.length)
      return failure('MEDIA_PROJECT_RENDER_FAILED', '请先重新关联缺失的素材')
    const version = resolveVersionSlice(projectResult.project, input.versionId)
    const renderProject = activateVersionForExport(projectResult.project, version.id)
    const settings = renderProject.video
    if (
      input.aspectRatio &&
      (!settings || !videoAspects(settings.platforms).includes(input.aspectRatio))
    )
      return failure('MEDIA_PROJECT_RENDER_FAILED', '所选发布平台不包含此画幅')
    const validationError = await validateProjectForRender(renderProject)
    if (validationError) return failure('MEDIA_PROJECT_RENDER_FAILED', validationError)

    preview?.signal.throwIfAborted()
    const now = this.dependencies.now()
    const task: MediaRenderTask = {
      ...(preview ? { review: preview.review } : {}),
      id: randomUUID(),
      workspacePath: renderProject.workspaceRef.path,
      projectId: input.projectId,
      projectRevision: input.projectRevision,
      versionId: version.id,
      versionLabel: version.label,
      status: 'queued',
      step: 'validating',
      progress: 0,
      outputPath: input.outputPath,
      ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
      createdAt: now,
      updatedAt: now,
    }
    await this.upsertTask(task)
    this.startRender(task, renderProject, runtime.executable, preview?.signal)
    return { success: true, task }
  }

  async listTasks(workspacePath: string, projectId: string): Promise<MediaRenderTaskListResult> {
    try {
      const project = await this.projectService.get(workspacePath, projectId)
      if (!project.success) return { success: false, tasks: [], error: project.error }
      // Recovery writes the ledger too. Keep the read, active-task check and
      // write in one queue entry so an old poll cannot overwrite completion.
      return await this.enqueue<MediaRenderTaskListResult>(async () => {
        const tasks = await this.readTasks(project.project.workspaceRef.path, projectId)
        let changed = false
        const reconciled = tasks.map((task) => {
          if (
            (task.status === 'queued' || task.status === 'running') &&
            !this.activeTasks.has(task.id)
          ) {
            changed = true
            return {
              ...task,
              status: 'failed' as const,
              errorMessage: 'Studio 上次退出时本地渲染尚未完成',
              recovery: '保留原工程和素材，可点击重试重新导出',
              updatedAt: this.dependencies.now(),
            }
          }
          return task
        })
        if (changed) await this.writeTasks(project.project.workspaceRef.path, projectId, reconciled)
        const digest = sceneDigest(project.project)
        for (const t of reconciled)
          if (t.review?.digest && t.review.digest !== digest) t.review.manual = true
        return { success: true, tasks: reconciled.sort((a, b) => b.createdAt - a.createdAt) }
      })
    } catch (error) {
      return {
        success: false,
        tasks: [],
        error: {
          code: 'MEDIA_PROJECT_STORE_INVALID',
          message: error instanceof Error ? error.message : '成片任务账本无法读取',
        },
      }
    }
  }

  async retryTask(workspacePath: string, taskId: string): Promise<MediaRenderTaskResult> {
    const projectIds = await this.projectService.list(workspacePath)
    if (!projectIds.success) return { success: false, error: projectIds.error }
    for (const summary of projectIds.projects) {
      const tasks = await this.readTasks(workspacePath, summary.id).catch(() => [])
      const task = tasks.find((candidate) => candidate.id === taskId)
      if (!task) continue
      const project = await this.projectService.get(workspacePath, task.projectId)
      if (!project.success) return project
      if (task.review) {
        if (task.projectId !== summary.id) return failure('MEDIA_PROJECT_INVALID', '预览项目不匹配')
        const latest = await this.listTasks(workspacePath, summary.id)
        if (!latest.success || latest.tasks.find((t) => t.review && !t.superseded)?.id !== taskId)
          return failure('MEDIA_PROJECT_INVALID', '预览已经更新')
        await this.storyTurns.retry(project.project, task.review)
        const next = await this.listTasks(workspacePath, summary.id)
        const fresh = next.tasks.find((t) => t.review && !t.superseded)
        return fresh
          ? { success: true, task: fresh }
          : failure('MEDIA_PROJECT_RENDER_FAILED', '无法重新渲染')
      }
      return this.createTask({
        workspacePath,
        projectId: task.projectId,
        projectRevision: project.project.revision,
        outputPath: task.outputPath,
        ...(task.aspectRatio ? { aspectRatio: task.aspectRatio } : {}),
        ...(task.versionId ? { versionId: task.versionId } : {}),
      })
    }
    return failure('MEDIA_PROJECT_NOT_FOUND', '待重试的成片任务不存在')
  }

  async flush(): Promise<void> {
    await this.mutationQueue.catch(() => undefined)
  }

  private startRender(
    task: MediaRenderTask,
    project: MediaProject,
    executable: string,
    signal?: AbortSignal,
  ): void {
    const promise = this.render(task, project, executable, signal)
      .catch(async (error) => {
        const latest = (
          await this.readTasks(task.workspacePath, task.projectId).catch(() => [])
        ).find((candidate) => candidate.id === task.id)
        await this.upsertTask({
          ...(latest ?? task),
          status: 'failed',
          superseded: signal?.aborted,
          errorMessage: signal?.aborted ? '工程已更新，旧预览已取消' : sanitizeProcessError(error),
          recovery: '工程和素材均已保留；修复提示的问题后可单独重试导出',
          updatedAt: this.dependencies.now(),
        })
      })
      .finally(() => this.activeTasks.delete(task.id))
    this.activeTasks.set(task.id, promise)
  }

  private async render(
    task: MediaRenderTask,
    project: MediaProject,
    executable: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const run = (executable: string, args: string[]) => {
      signal?.throwIfAborted()
      return signal
        ? this.dependencies.run(executable, args, signal)
        : this.dependencies.run(executable, args)
    }
    signal?.throwIfAborted()
    const renderDirectory = await this.renderDirectory(task.workspacePath, task.projectId, task.id)
    await mkdir(renderDirectory, { recursive: true })
    await mkdir(dirname(task.outputPath), { recursive: true })
    const dimensions = dimensionsFor(task.aspectRatio ?? project.brief.aspectRatio)
    const visualAssets = new Map((project.assets ?? []).map((asset) => [asset.id, asset]))
    let currentTask = await this.setProgress(task, 'preparing', 4)
    const clips: string[] = []

    const wantOriginalAudio =
      project.video?.kind === 'footage' &&
      !project.video?.audioMuted &&
      !project.renderSettings?.narrationAssetId
    const audioProbeCache = new Map<string, boolean>()
    let anySceneHasAudio = false
    if (wantOriginalAudio) {
      for (const scene of project.scenes) {
        if (scene.clip?.audioMuted) continue
        const asset = visualAssets.get(scene.assetId ?? '')
        if (!asset || asset.kind !== 'video') continue
        if (!audioProbeCache.has(asset.path)) {
          audioProbeCache.set(asset.path, await this.probeHasAudio(executable, asset.path))
        }
        if (audioProbeCache.get(asset.path)) anySceneHasAudio = true
      }
    }

    for (const [index, scene] of project.scenes.entries()) {
      const asset = visualAssets.get(scene.assetId ?? '')!
      const clipPath = join(renderDirectory, `scene-${String(index + 1).padStart(3, '0')}.mp4`)
      const duration = scene.durationSeconds.toFixed(3)
      const isPrimaryRecording =
        asset.kind === 'video' &&
        (asset.path === project.source.path ||
          (project.assets ?? []).filter((a) => a.kind === 'video').length <= 1)
      const videoFilter = buildSceneFilter(
        dimensions.width,
        dimensions.height,
        scene.durationSeconds,
        project.renderSettings?.transition ?? 'cut',
        asset.kind === 'image',
        scene.clip?.focus,
        isPrimaryRecording ? project.video?.frame : undefined,
      )
      const baseArgs =
        asset.kind === 'image'
          ? ['-y', '-loop', '1', '-framerate', '30', '-i', asset.path, '-t', duration]
          : scene.clip
            ? ['-y', '-ss', String(scene.clip.start), '-i', asset.path, '-t', duration]
            : ['-y', '-stream_loop', '-1', '-i', asset.path, '-t', duration]
      const keepThisSceneAudio =
        anySceneHasAudio &&
        asset.kind === 'video' &&
        !scene.clip?.audioMuted &&
        Boolean(audioProbeCache.get(asset.path))
      const audioInputs =
        anySceneHasAudio && !keepThisSceneAudio
          ? ['-f', 'lavfi', '-t', duration, '-i', 'anullsrc=r=48000:cl=stereo']
          : []
      const audioArgs = anySceneHasAudio
        ? keepThisSceneAudio
          ? [
              '-map',
              '0:v:0',
              '-map',
              '0:a:0',
              '-c:a',
              'aac',
              '-ar',
              '48000',
              '-ac',
              '2',
              '-b:a',
              '192k',
            ]
          : [
              '-map',
              '0:v:0',
              '-map',
              '1:a:0',
              '-c:a',
              'aac',
              '-ar',
              '48000',
              '-ac',
              '2',
              '-b:a',
              '192k',
              '-shortest',
            ]
        : ['-an']
      await run(executable, [
        ...baseArgs,
        ...audioInputs,
        '-vf',
        videoFilter,
        ...audioArgs,
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        clipPath,
      ])
      clips.push(clipPath)
      currentTask = await this.setProgress(
        currentTask,
        'rendering-scenes',
        8 + Math.round(((index + 1) / project.scenes.length) * 57),
      )
    }

    const concatList = join(renderDirectory, 'clips.ffconcat')
    await writeFile(
      concatList,
      `ffconcat version 1.0\n${clips.map((path) => `file '${escapeConcatPath(path)}'`).join('\n')}\n`,
      'utf-8',
    )
    const concatenated = join(renderDirectory, 'concatenated.mp4')
    currentTask = await this.setProgress(currentTask, 'concatenating', 68)
    await run(executable, [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      concatList,
      '-c',
      'copy',
      concatenated,
    ])

    const companion = companionPaths(task.outputPath)
    await writeFile(companion.subtitle, createSrt(project), 'utf-8')
    await writeFile(companion.sources, createSources(project), 'utf-8')
    currentTask = await this.setProgress(currentTask, 'compositing', 76)
    const temporaryOutput = join(
      dirname(task.outputPath),
      `.${basename(task.outputPath, extname(task.outputPath))}.${task.id}.tmp.mp4`,
    )
    await run(
      executable,
      buildCompositeArgs(
        project,
        concatenated,
        companion.subtitle,
        temporaryOutput,
        dimensions.width < dimensions.height,
        anySceneHasAudio,
      ),
    )
    currentTask = await this.setProgress(currentTask, 'exporting', 96)
    if (project.video) {
      const prefix = task.outputPath.slice(0, -4)
      if (project.video.mutedCopy)
        await run(executable, [
          '-y',
          '-i',
          temporaryOutput,
          '-map',
          '0:v:0',
          '-c:v',
          'copy',
          '-an',
          '-movflags',
          '+faststart',
          prefix + '-无声.mp4',
        ])
      const duration = project.scenes.reduce((t, s) => t + s.durationSeconds, 0)
      await run(executable, [
        '-y',
        '-ss',
        String(Math.min(project.video.coverAt ?? 0, Math.max(0, duration - 0.1))),
        '-i',
        temporaryOutput,
        '-frames:v',
        '1',
        '-q:v',
        '2',
        prefix + '-封面.jpg',
      ])
      await access(prefix + '-封面.jpg')
      await writeFile(
        prefix + '-配文.md',
        [
          '# ' + project.title,
          '',
          ...project.video.platforms.flatMap((platform) => {
            const label = {
              bilibili: 'B 站',
              douyin: '抖音',
              'wechat-video': '视频号',
              web: '官网',
              xiaohongshu: '小红书',
            }[platform]
            const lines = project.scenes
              .flatMap((s) => [
                s.subtitle || s.narration,
                ...(s.clip?.cues ?? []).map((c) => c.text),
              ])
              .filter(Boolean)
            const selected =
              platform === 'douyin'
                ? lines.slice(0, 2)
                : platform === 'wechat-video'
                  ? [lines[0], lines.at(-1)]
                  : lines
            return ['## ' + label, project.title, ...new Set(selected.filter(Boolean)), '']
          }),
        ].join('\n'),
        'utf-8',
      )
    }
    signal?.throwIfAborted()
    await rename(temporaryOutput, task.outputPath)
    signal?.throwIfAborted()
    await this.upsertTask({
      ...currentTask,
      status: 'succeeded',
      step: 'completed',
      progress: 100,
      subtitlePath: companion.subtitle,
      sourcesPath: companion.sources,
      updatedAt: this.dependencies.now(),
    })
  }

  private async probeHasAudio(executable: string, mediaPath: string): Promise<boolean> {
    try {
      const result = await this.dependencies.run(executable, [
        '-hide_banner',
        '-i',
        mediaPath,
        '-t',
        '0.01',
        '-f',
        'null',
        '-',
      ])
      return /Stream\s+#\d+:\d+[^:\n]*:\s*Audio:/i.test(result.stderr || result.stdout)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return /Stream\s+#\d+:\d+[^:\n]*:\s*Audio:/i.test(message)
    }
  }

  private async setProgress(
    task: MediaRenderTask,
    step: MediaRenderStep,
    progress: number,
  ): Promise<MediaRenderTask> {
    const next: MediaRenderTask = {
      ...task,
      status: 'running',
      step,
      progress,
      updatedAt: this.dependencies.now(),
    }
    await this.upsertTask(next)
    return next
  }

  private async resolveRuntime(): Promise<ResolvedRuntime> {
    this.runtimePromise ??= this.detectRuntime()
    let runtime = await this.runtimePromise
    // A remembered FFmpeg that has since been removed (e.g. Studio's copy uninstalled) is
    // detected again; `ffmpeg` found through PATH has no path to check and stays remembered.
    if (runtime.executable?.includes('/') && !(await isExecutable(runtime.executable))) {
      this.runtimePromise = this.detectRuntime()
      runtime = await this.runtimePromise
    }
    // Only a found FFmpeg is kept: installing it later works without restarting Studio.
    if (!runtime.executable) this.runtimePromise = null
    return runtime
  }

  private async detectRuntime(): Promise<ResolvedRuntime> {
    const configured = this.dependencies.configuredExecutable?.trim()
    const candidates = [
      ...(configured ? [{ executable: configured, source: 'configured-path' as const }] : []),
      ...(this.dependencies.studioExecutable
        ? [{ executable: this.dependencies.studioExecutable, source: 'configured-path' as const }]
        : []),
      { executable: 'ffmpeg', source: 'system-path' as const },
      { executable: '/opt/homebrew/bin/ffmpeg', source: 'system-path' as const },
      { executable: '/usr/local/bin/ffmpeg', source: 'system-path' as const },
      // Homebrew's slim `ffmpeg` has no libass (no subtitles filter); `ffmpeg-full` is keg-only.
      { executable: '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg', source: 'system-path' as const },
      { executable: '/usr/local/opt/ffmpeg-full/bin/ffmpeg', source: 'system-path' as const },
    ]
    const checked = new Set<string>()
    for (const candidate of candidates) {
      if (checked.has(candidate.executable)) continue
      checked.add(candidate.executable)
      try {
        if (candidate.executable.includes('/')) await access(candidate.executable, constants.X_OK)
        const version = await this.dependencies.run(candidate.executable, ['-version'])
        const filters = await this.dependencies.run(candidate.executable, [
          '-hide_banner',
          '-filters',
        ])
        const encoders = await this.dependencies.run(candidate.executable, [
          '-hide_banner',
          '-encoders',
        ])
        if (!filters.stdout.includes('subtitles') && !filters.stderr.includes('subtitles')) continue
        if (!encoders.stdout.includes('libx264') && !encoders.stderr.includes('libx264')) continue
        return {
          executable: candidate.executable,
          status: {
            available: true,
            version: (version.stdout || version.stderr).split('\n')[0]?.trim() || null,
            source: candidate.source,
          },
        }
      } catch {
        // Continue probing fixed, bounded candidates.
      }
    }
    return {
      executable: null,
      status: {
        available: false,
        version: null,
        source: 'unavailable',
        reason:
          '未检测到同时支持 libx264 和 subtitles 滤镜的 FFmpeg（Homebrew 请装 ffmpeg-full：brew install ffmpeg-full）',
      },
    }
  }

  private async upsertTask(task: MediaRenderTask): Promise<void> {
    await this.enqueue(async () => {
      const tasks = await this.readTasks(task.workspacePath, task.projectId)
      const index = tasks.findIndex((candidate) => candidate.id === task.id)
      if (index >= 0) tasks[index] = task
      else tasks.push(task)
      await this.writeTasks(task.workspacePath, task.projectId, tasks)
    })
  }

  private async readTasks(workspacePath: string, projectId: string): Promise<MediaRenderTask[]> {
    const path = await this.taskFile(workspacePath, projectId)
    try {
      const value = JSON.parse(await readFile(path, 'utf-8'))
      if (!Array.isArray(value)) throw new Error('成片任务账本无效')
      return value.map(parseTask)
    } catch (error) {
      if (isMissingFileError(error)) return []
      throw error
    }
  }

  private async writeTasks(
    workspacePath: string,
    projectId: string,
    tasks: MediaRenderTask[],
  ): Promise<void> {
    const path = await this.taskFile(workspacePath, projectId)
    const temporaryPath = `${path}.${process.pid}.tmp`
    // Ledgers stay device-local in the hidden folder, also for projects in a visible folder.
    await mkdir(dirname(path), { recursive: true })
    await writeFile(temporaryPath, `${JSON.stringify(tasks, null, 2)}\n`, 'utf-8')
    await rename(temporaryPath, path)
  }

  private async taskFile(workspacePath: string, projectId: string): Promise<string> {
    const workspace = await realpath(workspacePath)
    return join(workspace, '.cclink-studio', 'media-projects', projectId, TASK_FILE)
  }

  private async renderDirectory(
    workspacePath: string,
    projectId: string,
    taskId: string,
  ): Promise<string> {
    const workspace = await realpath(workspacePath)
    return join(workspace, '.cclink-studio', 'media-projects', projectId, 'renders', taskId)
  }

  private async enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation, operation)
    this.mutationQueue = result.catch(() => undefined)
    return result
  }
}

async function validateProjectForRender(project: MediaProject): Promise<string | null> {
  const assets = new Map((project.assets ?? []).map((asset) => [asset.id, asset]))
  for (const scene of project.scenes) {
    const asset = assets.get(scene.assetId ?? '')
    if (!asset) return `场景 ${scene.order + 1} 尚未选择素材`
    if (asset.kind !== 'image' && asset.kind !== 'video') {
      return `场景 ${scene.order + 1} 的主素材必须是图片或视频`
    }
    try {
      await access(asset.path, constants.R_OK)
    } catch {
      return `场景 ${scene.order + 1} 的素材文件已丢失`
    }
  }
  for (const id of [
    project.renderSettings?.narrationAssetId,
    project.renderSettings?.musicAssetId,
  ]) {
    if (!id) continue
    const asset = assets.get(id)
    if (!asset || asset.kind !== 'audio') return '旁白或背景音乐素材无效'
    try {
      await access(asset.path, constants.R_OK)
    } catch {
      return `音频素材已丢失：${asset.fileName}`
    }
  }
  return null
}

function buildSceneFilter(
  width: number,
  height: number,
  durationSeconds: number,
  transition: 'cut' | 'fade',
  animateImage: boolean,
  focus = 0.5,
  frame?: VideoFrame,
): string {
  if (frame) {
    const parts = frameRegions(frame, width < height)
    const m = frame.mask
    const mask = m
      ? 'drawbox=x=iw*' +
        m.left / 100 +
        ':y=ih*' +
        m.top / 100 +
        ':w=iw*' +
        (m.right - m.left) / 100 +
        ':h=ih*' +
        (m.bottom - m.top) / 100 +
        ':color=black:t=fill,'
      : ''
    const pad = (part: VideoFrame['box'], h: number) =>
      cropFilter(part) +
      ',scale=' +
      width +
      ':' +
      h +
      ':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1,pad=' +
      width +
      ':' +
      h +
      ':(ow-iw)/2:(oh-ih)/2:black'
    const layout =
      parts.length === 2
        ? 'split=2[a][b];[a]' +
          pad(parts[0], 880) +
          ',pad=1080:1040:0:0:black[upper];[b]' +
          pad(parts[1], 880) +
          '[lower];[upper][lower]vstack=inputs=2'
        : pad(parts[0], height - 128) + ',pad=' + width + ':' + height + ':0:0:black'
    return mask + layout + ',fps=30,setsar=1,format=yuv420p'
  }
  const normalized = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}:(iw-ow)*${focus}:(ih-oh)/2`
  const motion = animateImage
    ? `zoompan=z='min(zoom+0.0005,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${Math.ceil(durationSeconds * 30)}:s=${width}x${height}:fps=30`
    : 'fps=30'
  const base = `${normalized},${motion},setsar=1,format=yuv420p`
  if (transition === 'cut') return base
  const fadeOutStart = Math.max(0, durationSeconds - 0.25).toFixed(3)
  return `${base},fade=t=in:st=0:d=0.25,fade=t=out:st=${fadeOutStart}:d=0.25`
}

function buildCompositeArgs(
  project: MediaProject,
  inputPath: string,
  subtitlePath: string,
  outputPath: string,
  portrait = false,
  hasOriginalAudio = false,
): string[] {
  const assets = new Map((project.assets ?? []).map((asset) => [asset.id, asset]))
  const logo = project.renderSettings?.logoAssetId
    ? assets.get(project.renderSettings.logoAssetId)
    : undefined
  const music =
    project.renderSettings?.musicAssetId && !project.video?.bgmMuted
      ? assets.get(project.renderSettings.musicAssetId)
      : undefined
  const narration =
    project.renderSettings?.narrationAssetId && !project.video?.audioMuted
      ? assets.get(project.renderSettings.narrationAssetId)
      : undefined
  const totalDuration = project.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0)
  const args = ['-y', '-i', inputPath]
  let nextInput = 1
  let logoInput: number | null = null
  let musicInput: number | null = null
  let narrationInput: number | null = null
  if (logo) {
    logoInput = nextInput++
    args.push('-loop', '1', '-i', logo.path)
  }
  if (music) {
    musicInput = nextInput++
    args.push('-stream_loop', '-1', '-i', music.path)
  }
  if (!music && project.video?.ambient && !project.video?.bgmMuted) {
    musicInput = nextInput++
    // Original four-bar plucked chord cycle.
    const notes = [
      220, 329.63, 440, 554.37, 174.61, 261.63, 349.23, 440, 196, 293.66, 392, 493.88, 164.81,
      246.94, 329.63, 392,
    ]
    const tone = notes
      .map((f, i) => 'eq(mod(floor(t/0.625),16),' + i + ')*sin(2*PI*' + f + '*t)')
      .join('+')
    args.push(
      '-f',
      'lavfi',
      '-i',
      "aevalsrc='(" +
        tone +
        ")*exp(-4*mod(t,0.625))*min(1,mod(t,0.625)*80)*0.6+0.1*sin(2*PI*110*t)':s=48000:d=" +
        totalDuration,
    )
  }
  if (narration) {
    narrationInput = nextInput
    args.push('-i', narration.path)
  }
  const placement = project.video?.frame
    ? portrait && project.video.frame.split
      ? 'Alignment=10,FontSize=8,MarginV=0'
      : portrait
        ? 'Alignment=2,FontSize=8,MarginV=4'
        : 'Alignment=2,FontSize=14,MarginV=7'
    : 'FontSize=22,MarginV=48'
  const filters = [
    project.scenes.some((scene) => scene.subtitle.trim() || scene.clip?.cues?.length) ||
    project.brief.brand.callToAction.trim()
      ? `[0:v]subtitles='${escapeFilterPath(subtitlePath)}':force_style='FontName=${process.platform === 'darwin' ? 'PingFang SC' : process.platform === 'win32' ? 'Microsoft YaHei' : 'sans-serif'},${placement},Outline=1,Shadow=0'[captioned]`
      : '[0:v]null[captioned]',
  ]
  let videoOutput = 'captioned'
  if (logoInput !== null) {
    filters.push(`[${logoInput}:v]scale=220:-1:force_original_aspect_ratio=decrease[logo]`)
    filters.push(`[captioned][logo]overlay=W-w-36:36:format=auto[vout]`)
    videoOutput = 'vout'
  }
  if (musicInput !== null) {
    const fadeOutStart = Math.max(0, totalDuration - 0.8).toFixed(3)
    filters.push(
      `[${musicInput}:a]volume=${project.renderSettings?.musicVolume ?? 0.18},afade=t=in:st=0:d=0.5,afade=t=out:st=${fadeOutStart}:d=0.8,atrim=duration=${totalDuration}[music]`,
    )
  }
  if (narrationInput !== null) {
    filters.push(`[${narrationInput}:a]apad,atrim=duration=${totalDuration}[narration]`)
  }
  const useOriginalAudio = hasOriginalAudio && narrationInput === null && !project.video?.audioMuted
  if (musicInput !== null && narrationInput !== null) {
    filters.push('[music][narration]amix=inputs=2:duration=longest:normalize=0[aout]')
  } else if (musicInput !== null && useOriginalAudio) {
    filters.push('[0:a][music]amix=inputs=2:duration=first:normalize=0[aout]')
  }
  args.push('-filter_complex', filters.join(';'), '-map', `[${videoOutput}]`)
  const hasAudio = musicInput !== null || narrationInput !== null
  if (hasAudio) {
    const audioOutput =
      musicInput !== null && (narrationInput !== null || useOriginalAudio)
        ? 'aout'
        : narrationInput !== null
          ? 'narration'
          : 'music'
    args.push('-map', `[${audioOutput}]`)
  } else if (useOriginalAudio) args.push('-map', '0:a:0?', '-c:a', 'aac', '-b:a', '192k')
  else args.push('-an')
  args.push(
    '-t',
    String(totalDuration),
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '192k'] : []),
    '-movflags',
    '+faststart',
    outputPath,
  )
  return args
}

export function createSrt(project: MediaProject): string {
  let position = 0
  const cues: string[] = []
  for (const [i, s] of project.scenes.entries()) {
    const start = s.clip?.start ?? 0
    const cta = i === project.scenes.length - 1 ? project.brief.brand.callToAction : ''
    for (const { at, end, text } of captionIntervals(s, cta)) {
      cues.push(
        cues.length +
          1 +
          '\n' +
          formatSrtTime(position + at - start) +
          ' --> ' +
          formatSrtTime(position + end - start) +
          '\n' +
          text +
          '\n',
      )
    }
    position += s.durationSeconds
  }
  return cues.join('\n') + '\n'
}

function createSources(project: MediaProject): string {
  const assets = new Map((project.assets ?? []).map((asset) => [asset.id, asset]))
  const used = new Map<string, { asset: MediaProjectAsset; scenes: number[] }>()
  for (const scene of project.scenes) {
    const asset = assets.get(scene.assetId ?? '')
    if (!asset) continue
    const entry = used.get(asset.id) ?? { asset, scenes: [] }
    entry.scenes.push(scene.order + 1)
    used.set(asset.id, entry)
  }
  for (const id of [
    project.renderSettings?.logoAssetId,
    project.renderSettings?.musicAssetId,
    project.renderSettings?.narrationAssetId,
  ]) {
    if (!id) continue
    const asset = assets.get(id)
    if (asset && !used.has(id)) used.set(id, { asset, scenes: [] })
  }
  const lines = [
    `# ${project.title} — 素材来源`,
    '',
    `导出工程 revision：${project.revision}`,
    `生成时间：${new Date().toISOString()}`,
    '',
  ]
  for (const { asset, scenes } of used.values()) {
    lines.push(`## ${asset.fileName}`, '')
    lines.push(
      `- 用途：${scenes.length ? `场景 ${scenes.join('、')}` : asset.id === project.renderSettings?.narrationAssetId ? '旁白音频' : 'Logo / 背景音乐'}`,
    )
    lines.push(`- 类型：${asset.kind}`)
    lines.push(`- 来源：${asset.source}`)
    lines.push(`- SHA-256：${asset.sha256}`)
    if (asset.provenance.provider) lines.push(`- Provider：${asset.provenance.provider}`)
    if (asset.provenance.author) lines.push(`- 作者：${asset.provenance.author}`)
    if (asset.provenance.sourceUrl) lines.push(`- 原页面：${asset.provenance.sourceUrl}`)
    if (asset.provenance.licenseSummary) {
      lines.push(`- 许可摘要：${asset.provenance.licenseSummary}`)
    }
    if (asset.provenance.originalPath)
      lines.push(`- 原始本机路径：${asset.provenance.originalPath}`)
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}

function companionPaths(outputPath: string): { subtitle: string; sources: string } {
  const base = join(dirname(outputPath), basename(outputPath, extname(outputPath)))
  return { subtitle: `${base}.srt`, sources: `${base}.sources.md` }
}

function dimensionsFor(aspectRatio: MediaProject['brief']['aspectRatio']): {
  width: number
  height: number
} {
  if (aspectRatio === '9:16') return { width: 1080, height: 1920 }
  if (aspectRatio === '1:1') return { width: 1080, height: 1080 }
  return { width: 1920, height: 1080 }
}

function formatSrtTime(seconds: number): string {
  const milliseconds = Math.round(seconds * 1000)
  const hours = Math.floor(milliseconds / 3_600_000)
  const minutes = Math.floor((milliseconds % 3_600_000) / 60_000)
  const secs = Math.floor((milliseconds % 60_000) / 1000)
  const millis = milliseconds % 1000
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(secs, 2)},${pad(millis, 3)}`
}

function pad(value: number, length: number): string {
  return String(value).padStart(length, '0')
}

function escapeConcatPath(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "'\\''")
}

function escapeFilterPath(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'")
}

function parseTask(value: unknown): MediaRenderTask {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('成片任务无效')
  const task = value as Partial<MediaRenderTask>
  if (
    typeof task.id !== 'string' ||
    typeof task.workspacePath !== 'string' ||
    typeof task.projectId !== 'string' ||
    typeof task.projectRevision !== 'number' ||
    (task.versionLabel !== undefined && typeof task.versionLabel !== 'string') ||
    typeof task.outputPath !== 'string' ||
    typeof task.status !== 'string' ||
    typeof task.step !== 'string' ||
    typeof task.progress !== 'number' ||
    typeof task.createdAt !== 'number' ||
    typeof task.updatedAt !== 'number'
  ) {
    throw new Error('成片任务无效')
  }
  if (task.review) task.review = reviewSchema.safeParse(task.review).data
  return task as MediaRenderTask
}

function sanitizeProcessError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'FFmpeg 渲染失败'
  return message.replaceAll(process.cwd(), '<app>').slice(0, 2000)
}

function isMissingFileError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
}

function failure(
  code: MediaProjectFailure['code'],
  message: string,
  recovery?: string,
): MediaRenderTaskResult {
  return { success: false, error: { code, message, ...(recovery ? { recovery } : {}) } }
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}
