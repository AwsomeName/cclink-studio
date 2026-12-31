import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { MediaProject } from '../../shared/media-production/media-project-types'
import type { MediaProjectService } from './media-project-service'
import { applyCut } from '../mcp/modules/video/recording-tools'
import { MediaRenderService } from './media-render-service'
import { parseMediaProject } from '../../shared/media-production/media-project-schema'

const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const SCENE_ID = '22222222-2222-4222-8222-222222222222'
const ASSET_ID = '33333333-3333-4333-8333-333333333333'

describe('MediaRenderService', () => {
  it('round-trips narration references and rejects non-audio narration assets', () => {
    const project = createProject('/workspace', '/workspace/image.png')
    project.brief.targetDurationSeconds = 10
    expect(parseMediaProject(project).renderSettings?.narrationAssetId).toBeNull()
    project.renderSettings!.narrationAssetId = ASSET_ID
    expect(() => parseMediaProject(project)).toThrow('旁白必须是音频素材')
    project.assets![0].kind = 'audio'
    expect(parseMediaProject(project).renderSettings?.narrationAssetId).toBe(ASSET_ID)
  })

  it.runIf(Boolean(process.env.CCLINK_MEDIA_FFMPEG_SMOKE))(
    'renders real narration and music with AAC audio at the scene duration',
    async () => {
      const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-render-audio-'))
      const projectDirectory = join(workspacePath, '.cclink-studio', 'media-projects', PROJECT_ID)
      await mkdir(projectDirectory, { recursive: true })
      const ffmpeg = process.env.CCLINK_MEDIA_FFMPEG_SMOKE!
      const execute = promisify(execFile)
      const imagePath = join(projectDirectory, 'image.png')
      const audioPath = join(projectDirectory, 'voice.wav')
      await execute(ffmpeg, [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=320x180',
        '-frames:v',
        '1',
        imagePath,
      ])
      await execute(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', audioPath])
      for (const mode of ['narration', 'music', 'both'] as const) {
        const project = createProject(workspacePath, imagePath)
        project.scenes[0].durationSeconds = 2
        const audioId = '55555555-5555-4555-8555-555555555555'
        project.assets!.push({
          ...project.assets![0],
          id: audioId,
          kind: 'audio',
          path: audioPath,
          fileName: 'voice.wav',
          mimeType: 'audio/wav',
        })
        project.renderSettings!.narrationAssetId = mode !== 'music' ? audioId : null
        project.renderSettings!.musicAssetId = mode !== 'narration' ? audioId : null
        const service = new MediaRenderService(projectService(project), {
          now: Date.now,
          configuredExecutable: ffmpeg,
          run: async (file, args) => execute(file, args, { maxBuffer: 16 * 1024 * 1024 }),
        })
        const outputPath = join(workspacePath, `${mode}.mp4`)
        const created = await service.createTask({
          workspacePath,
          projectId: PROJECT_ID,
          projectRevision: 1,
          outputPath,
        })
        expect(created.success).toBe(true)
        let terminal = false
        for (let attempt = 0; attempt < 200; attempt++) {
          const tasks = await service.listTasks(workspacePath, PROJECT_ID)
          const task = tasks.success
            ? tasks.tasks.find((task) => task.outputPath === outputPath)
            : null
          if (task?.status === 'failed') throw new Error(task.errorMessage)
          if (task?.status === 'succeeded') {
            terminal = true
            break
          }
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        expect(terminal).toBe(true)
        const probe = await execute(ffmpeg.replace(/ffmpeg$/, 'ffprobe'), [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_name:format=duration',
          '-of',
          'json',
          outputPath,
        ])
        const media = JSON.parse(probe.stdout)
        expect(
          media.streams.some((stream: { codec_name: string }) => stream.codec_name === 'aac'),
        ).toBe(true)
        expect(Number(media.format.duration)).toBeCloseTo(2, 1)
        if (mode !== 'music')
          expect(await readFile(join(workspacePath, `${mode}.sources.md`), 'utf8')).toContain(
            '旁白音频',
          )
      }
    },
    90_000,
  )

  it('creates deterministic MP4, SRT and source-list outputs through an external runtime', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-render-'))
    const projectDirectory = join(workspacePath, '.cclink-studio', 'media-projects', PROJECT_ID)
    await mkdir(projectDirectory, { recursive: true })
    const imagePath = join(projectDirectory, 'image.png')
    await writeFile(imagePath, 'image')
    const project = createProject(workspacePath, imagePath)
    const calls: string[][] = []
    const service = new MediaRenderService(projectService(project), {
      now: incrementingClock(),
      configuredExecutable: '/test/ffmpeg',
      run: async (_executable, args) => {
        calls.push(args)
        if (args.includes('-version')) return { stdout: 'ffmpeg version test', stderr: '' }
        if (args.includes('-filters')) return { stdout: ' ... subtitles ...', stderr: '' }
        if (args.includes('-encoders')) return { stdout: ' ... libx264 ...', stderr: '' }
        const outputPath = args.at(-1)
        if (outputPath?.endsWith('.mp4')) await writeFile(outputPath, 'video')
        return { stdout: '', stderr: '' }
      },
    })
    const outputPath = join(workspacePath, 'campaign.mp4')

    const created = await service.createTask({
      workspacePath,
      projectId: PROJECT_ID,
      projectRevision: 1,
      outputPath,
    })
    expect(created.success).toBe(true)
    const completed = await waitForTerminal(service, workspacePath)

    expect(completed.status).toBe('succeeded')
    expect(await readFile(outputPath, 'utf-8')).toBe('video')
    expect(await readFile(join(workspacePath, 'campaign.srt'), 'utf-8')).toContain('立即体验')
    expect(await readFile(join(workspacePath, 'campaign.sources.md'), 'utf-8')).toContain('SHA-256')
    expect(calls.some((args) => args.includes('libx264'))).toBe(true)
    expect(calls.some((args) => args.includes('-filter_complex'))).toBe(true)
  })

  it('persists the storyboard comparison and distinguishes a missing runtime from a render error', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cclink-review-runtime-'))
    try {
      const project = createProject(root, join(root, 'image.png'))
      const projects = projectService(project)
      projects.notifyChanged = () => {}
      const deps = {
        now: Date.now,
        run: async () => {
          throw Error('unavailable')
        },
      }
      const service = new MediaRenderService(projects, deps)
      await service.storyTurns.retry(project, {
        revision: 1,
        manual: false,
        runId: 'turn',
        changes: [{ sceneId: SCENE_ID, index: 0, title: '标题', parts: ['字幕变化'] }],
      })
      service.dispose()
      project.scenes[0].subtitle = '后来改过'
      const next = new MediaRenderService(projects, deps)
      const result = await next.listTasks(root, project.id)
      expect(result.tasks).toMatchObject([
        { status: 'failed', runtimeUnavailable: true, review: { manual: true, runId: 'turn' } },
      ])
      next.dispose()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('degrades without blocking the project when a compatible runtime is absent', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-render-missing-'))
    const project = createProject(workspacePath, join(workspacePath, 'missing.png'))
    const service = new MediaRenderService(projectService(project), {
      now: Date.now,
      run: async () => {
        throw new Error('not found')
      },
    })

    const status = await service.getRuntimeStatus()
    expect(status.success && status.runtime.available).toBe(false)
    const result = await service.createTask({
      workspacePath,
      projectId: PROJECT_ID,
      projectRevision: 1,
      outputPath: join(workspacePath, 'campaign.mp4'),
    })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.code).toBe('MEDIA_PROJECT_RENDER_UNAVAILABLE')
  })

  it("finds Studio's own FFmpeg, and forgets it once that copy is removed", async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-render-studio-'))
    const project = createProject(workspacePath, join(workspacePath, 'missing.png'))
    const studioFfmpeg = join(workspacePath, 'ffmpeg')
    await writeFile(studioFfmpeg, '#!/bin/sh\n', { mode: 0o755 })
    const service = new MediaRenderService(projectService(project), {
      now: Date.now,
      studioExecutable: studioFfmpeg,
      run: async (executable, args) => {
        if (executable !== studioFfmpeg) throw new Error('not found')
        if (args.includes('-filters')) return { stdout: ' ... subtitles ...', stderr: '' }
        if (args.includes('-encoders')) return { stdout: ' ... libx264 ...', stderr: '' }
        return { stdout: 'ffmpeg version 9.1', stderr: '' }
      },
    })
    const found = await service.getRuntimeStatus()
    expect(found.success && found.runtime.available).toBe(true)

    await rm(studioFfmpeg)
    const gone = await service.getRuntimeStatus()
    expect(gone.success && gone.runtime.available).toBe(false)
  })

  it('reconciles an interrupted local render into an explicit retryable failure', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-render-recover-'))
    const projectDirectory = join(workspacePath, '.cclink-studio', 'media-projects', PROJECT_ID)
    await mkdir(projectDirectory, { recursive: true })
    const project = createProject(workspacePath, join(workspacePath, 'image.png'))
    await writeFile(
      join(projectDirectory, 'render-tasks.json'),
      JSON.stringify([
        {
          id: '44444444-4444-4444-8444-444444444444',
          workspacePath,
          projectId: PROJECT_ID,
          projectRevision: 1,
          status: 'running',
          step: 'rendering-scenes',
          progress: 42,
          outputPath: join(workspacePath, 'campaign.mp4'),
          createdAt: 1,
          updatedAt: 2,
        },
      ]),
    )
    const service = new MediaRenderService(projectService(project))

    // Several readers can see the interrupted task at startup. Recovery must
    // commit once, with all readers seeing the same result.
    const results = await Promise.all(
      Array.from({ length: 4 }, () => service.listTasks(workspacePath, PROJECT_ID)),
    )
    for (const result of results) {
      expect(result.success).toBe(true)
      expect(result.tasks[0]).toMatchObject({
        status: 'failed',
        step: 'rendering-scenes',
        recovery: expect.stringContaining('重试'),
      })
      expect(result.tasks[0].versionLabel).toBeUndefined()
      expect(result.tasks).toEqual(results[0].tasks)
    }
  })

  it('persists the resolved head label across restart and resolves it again after an AI cut on retry', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-render-head-'))
    try {
      const image = join(workspacePath, 'image.png')
      await writeFile(image, 'image')
      const project = createProject(workspacePath, image)
      project.source.path = image
      project.video = {
        kind: 'footage',
        sourceSeconds: 5,
        platforms: ['web'],
        mutedCopy: false,
        selectedScene: 0,
        stage: 'edit',
        activeVersionId: 'label:原版',
      }
      const now = incrementingClock()
      const restart = () =>
        new MediaRenderService(projectService(project), {
          now,
          configuredExecutable: '/test/ffmpeg',
          run: async (_exe, args) => {
            if (args.includes('-version')) return { stdout: 'ffmpeg version test', stderr: '' }
            if (args.includes('-filters')) return { stdout: 'subtitles', stderr: '' }
            if (args.includes('-encoders')) return { stdout: 'libx264', stderr: '' }
            if (args.at(-1) && !args.at(-1)!.startsWith('-')) await writeFile(args.at(-1)!, 'video')
            return { stdout: '', stderr: '' }
          },
        })
      const first = restart()
      const created = await first.createTask({
        workspacePath,
        projectId: PROJECT_ID,
        projectRevision: 1,
        outputPath: join(workspacePath, 'head.mp4'),
        versionId: 'current',
      })
      expect(created).toMatchObject({
        success: true,
        task: { versionId: 'current', versionLabel: '原版' },
      })
      const done = await waitForTerminal(first, workspacePath)
      const restored = restart()
      expect((await restored.listTasks(workspacePath, PROJECT_ID)).tasks[0]).toMatchObject({
        id: done.id,
        versionId: 'current',
        versionLabel: '原版',
      })
      Object.assign(
        project,
        applyCut(
          project,
          {
            projectDir: workspacePath,
            revision: 1,
            summary: '剪辑',
            segments: [{ start: 0, end: 3, reason: '演示', cues: [] }],
          },
          new Set([1]),
        ),
        { revision: 2 },
      )
      const retried = await restored.retryTask(workspacePath, done.id)
      expect(retried).toMatchObject({
        success: true,
        task: { versionId: 'current', versionLabel: 'v2 · AI 剪辑', projectRevision: 2 },
      })
      await waitForTerminal(restored, workspacePath)
      const history = (await restart().listTasks(workspacePath, PROJECT_ID)).tasks
      expect(history.map((t) => t.versionLabel)).toEqual(['v2 · AI 剪辑', '原版'])
    } finally {
      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  it('renders a non-head versionId directly with its own aspect ratio without overwriting head scenes', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-render-version-'))
    const imagePath = join(workspacePath, 'asset.png')
    const outputPath = join(workspacePath, 'douyin.mp4')
    try {
      await writeFile(imagePath, 'image')

      const base = createProject(workspacePath, imagePath)
      const project: MediaProject = {
        ...base,
        video: {
          kind: 'outline',
          platforms: ['bilibili'],
          mutedCopy: false,
          selectedScene: 0,
          stage: 'edit',
        },
        versions: [
          {
            id: 'ver-douyin',
            label: 'v2 · 抖音竖屏',
            platform: 'douyin',
            aspectRatio: '9:16',
            scenes: [
              {
                ...base.scenes[0],
                durationSeconds: 3,
                subtitle: '竖屏版本专属字幕',
              },
            ],
            settings: {
              kind: 'outline',
              platforms: ['douyin'],
              mutedCopy: false,
              selectedScene: 0,
              stage: 'edit',
            },
          },
        ],
      }

      const commands: string[][] = []
      const service = new MediaRenderService(projectService(project), {
        now: incrementingClock(),
        configuredExecutable: '/usr/bin/ffmpeg',
        run: async (_exe, args) => {
          commands.push(args)
          if (args.includes('-version')) return { stdout: 'ffmpeg version 7.0', stderr: '' }
          if (args.includes('-encoders')) return { stdout: ' ... libx264 ...', stderr: '' }
          if (args.includes('-filters')) return { stdout: ' ... subtitles ...', stderr: '' }
          const out = args.at(-1)
          if (out && !out.startsWith('-')) await writeFile(out, 'mp4-bytes')
          return { stdout: '', stderr: '' }
        },
      })

      const created = await service.createTask({
        workspacePath,
        projectId: PROJECT_ID,
        projectRevision: 1,
        outputPath,
        aspectRatio: '9:16',
        versionId: 'ver-douyin',
      })
      expect(created.success).toBe(true)
      const done = await waitForTerminal(service, workspacePath)
      expect(done.status).toBe('succeeded')
      expect(done.versionId).toBe('ver-douyin')
      expect(done.versionLabel).toBe('v2 · 抖音竖屏')
      // Head project remains untouched (16:9 / 5s / original subtitle).
      expect(project.brief.aspectRatio).toBe('16:9')
      expect(project.scenes[0].subtitle).toBe('产品已发布')
      // Scene clip rendered using 9:16 vertical dimensions (1080x1920).
      expect(
        commands.some((args) => args.some((a) => a.includes('1080') && a.includes('1920'))),
      ).toBe(true)
    } finally {
      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  it('omits narration and ambient BGM from FFmpeg composite when A1/A2 track mutes are persisted', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-render-muted-'))
    const imagePath = join(workspacePath, 'asset.png')
    const audioPath = join(workspacePath, 'voice.wav')
    const outputPath = join(workspacePath, 'muted-tracks.mp4')
    try {
      await writeFile(imagePath, 'image')
      await writeFile(audioPath, 'RIFF')
      const base = createProject(workspacePath, imagePath)
      const voiceId = '44444444-4444-4444-8444-444444444444'
      const project: MediaProject = {
        ...base,
        assets: [
          ...base.assets!,
          {
            id: voiceId,
            kind: 'audio',
            source: 'local-import',
            fileName: 'voice.wav',
            path: audioPath,
            mimeType: 'audio/wav',
            sizeBytes: 4,
            sha256: 'b'.repeat(64),
            provenance: {},
            addedAt: 2,
          },
        ],
        renderSettings: { ...base.renderSettings!, narrationAssetId: voiceId },
        video: {
          kind: 'outline',
          platforms: ['bilibili'],
          mutedCopy: false,
          ambient: true,
          audioMuted: true,
          bgmMuted: true,
          selectedScene: 0,
          stage: 'edit',
        },
      }
      const commands: string[][] = []
      const service = new MediaRenderService(projectService(project), {
        now: incrementingClock(),
        configuredExecutable: '/test/ffmpeg',
        run: async (_exe, args) => {
          commands.push(args)
          if (args.includes('-version')) return { stdout: 'ffmpeg version 7.0', stderr: '' }
          if (args.includes('-encoders')) return { stdout: ' ... libx264 ...', stderr: '' }
          if (args.includes('-filters')) return { stdout: ' ... subtitles ...', stderr: '' }
          const out = args.at(-1)
          if (out && !out.startsWith('-')) await writeFile(out, 'mp4-bytes')
          return { stdout: '', stderr: '' }
        },
      })
      const created = await service.createTask({
        workspacePath,
        projectId: PROJECT_ID,
        projectRevision: 1,
        outputPath,
        aspectRatio: '16:9',
      })
      expect(created.success).toBe(true)
      const done = await waitForTerminal(service, workspacePath)
      expect(done.status).toBe('succeeded')
      const compositeCall = commands.find((args) => args.includes('-filter_complex'))
      expect(compositeCall).toBeDefined()
      expect(compositeCall!.includes('-an')).toBe(true)
      expect(compositeCall!.some((a) => a.includes('aevalsrc'))).toBe(false)
      expect(compositeCall!.includes(audioPath)).toBe(false)
    } finally {
      await rm(workspacePath, { recursive: true, force: true })
    }
  })

  it('keeps multi-video clip audio with silent padding and mixes original audio with ambient BGM', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'cclink-render-multivideo-'))
    const videoA = join(workspacePath, 'clip-a.mp4')
    const videoB = join(workspacePath, 'clip-b.mp4')
    const outputPath = join(workspacePath, 'multi-bgm.mp4')
    try {
      await writeFile(videoA, 'mp4-a')
      await writeFile(videoB, 'mp4-b')
      const base = createProject(workspacePath, videoA)
      const videoBId = '66666666-6666-4666-8666-666666666666'
      const sceneBId = '77777777-7777-4777-8777-777777777777'
      const project: MediaProject = {
        ...base,
        source: { path: videoA, snapshot: '' },
        assets: [
          {
            ...base.assets![0],
            kind: 'video',
            fileName: 'clip-a.mp4',
            path: videoA,
            mimeType: 'video/mp4',
          },
          {
            ...base.assets![0],
            id: videoBId,
            kind: 'video',
            fileName: 'clip-b.mp4',
            path: videoB,
            mimeType: 'video/mp4',
            sha256: 'c'.repeat(64),
          },
        ],
        scenes: [
          {
            ...base.scenes[0],
            durationSeconds: 3,
            clip: { start: 0, focus: 0.5, locked: false },
          },
          {
            ...base.scenes[0],
            id: sceneBId,
            order: 1,
            assetId: videoBId,
            durationSeconds: 2,
            clip: { start: 0, focus: 0.5, locked: false, audioMuted: true },
          },
        ],
        video: {
          kind: 'footage',
          platforms: ['bilibili'],
          mutedCopy: false,
          ambient: true,
          audioMuted: false,
          bgmMuted: false,
          selectedScene: 0,
          stage: 'edit',
        },
      }
      const commands: string[][] = []
      const service = new MediaRenderService(projectService(project), {
        now: incrementingClock(),
        configuredExecutable: '/test/ffmpeg',
        run: async (_exe, args) => {
          commands.push(args)
          if (args.includes('-version')) return { stdout: 'ffmpeg version 7.0', stderr: '' }
          if (args.includes('-encoders')) return { stdout: ' ... libx264 ...', stderr: '' }
          if (args.includes('-filters')) return { stdout: ' ... subtitles ...', stderr: '' }
          if (args.includes('-f') && args.includes('null') && args.includes(videoA)) {
            return { stdout: '', stderr: '  Stream #0:1(und): Audio: aac (LC), 48000 Hz, stereo' }
          }
          const out = args.at(-1)
          if (out && !out.startsWith('-')) await writeFile(out, 'mp4-bytes')
          return { stdout: '', stderr: '' }
        },
      })
      const created = await service.createTask({
        workspacePath,
        projectId: PROJECT_ID,
        projectRevision: 1,
        outputPath,
        aspectRatio: '16:9',
      })
      expect(created.success).toBe(true)
      const done = await waitForTerminal(service, workspacePath)
      expect(done.status).toBe('succeeded')
      // Clip 1 maps its own original audio stream; Clip 2 (muted) uses anullsrc padding for clean concat.
      const scene1Cmd = commands.find((args) => args.at(-1)?.endsWith('scene-001.mp4'))
      const scene2Cmd = commands.find((args) => args.at(-1)?.endsWith('scene-002.mp4'))
      expect(scene1Cmd?.includes('0:a:0')).toBe(true)
      expect(scene2Cmd?.some((a) => a.includes('anullsrc'))).toBe(true)
      // Composite mixes original audio [0:a] with ambient [music] instead of dropping original audio.
      const compositeCall = commands.find((args) => args.includes('-filter_complex'))
      expect(compositeCall).toBeDefined()
      const filterGraph = compositeCall![compositeCall!.indexOf('-filter_complex') + 1]
      expect(filterGraph).toContain('[0:a][music]amix=inputs=2:duration=first:normalize=0[aout]')
    } finally {
      await rm(workspacePath, { recursive: true, force: true })
    }
  })
})

async function waitForTerminal(
  service: MediaRenderService,
  workspacePath: string,
): Promise<
  Awaited<ReturnType<MediaRenderService['listTasks']>> extends { tasks: infer T }
    ? T extends Array<infer U>
      ? U
      : never
    : never
> {
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    const result = await service.listTasks(workspacePath, PROJECT_ID)
    if (!result.success) throw new Error(result.error.message)
    if (result.tasks[0]?.status === 'failed') throw new Error(result.tasks[0].errorMessage)
    if (result.tasks[0]?.status === 'succeeded') return result.tasks[0] as never
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('render did not finish')
}

function projectService(project: MediaProject): MediaProjectService {
  return {
    get: async () => ({ success: true as const, project }),
    list: async () => ({
      success: true as const,
      projects: [
        {
          id: project.id,
          title: project.title,
          sourcePath: project.source.path,
          aspectRatio: project.brief.aspectRatio,
          targetDurationSeconds: project.brief.targetDurationSeconds,
          sceneCount: project.scenes.length,
          revision: project.revision,
          updatedAt: project.updatedAt,
        },
      ],
    }),
  } as unknown as MediaProjectService
}

function createProject(workspacePath: string, imagePath: string): MediaProject {
  return {
    schemaVersion: 1,
    id: PROJECT_ID,
    workspaceRef: { kind: 'local', path: workspacePath },
    revision: 1,
    title: '产品发布',
    source: { path: join(workspacePath, '稿件.md'), snapshot: '# 产品发布' },
    brief: {
      platform: 'web',
      aspectRatio: '16:9',
      targetDurationSeconds: 5,
      brand: { primaryColor: '#5B8CFF', callToAction: '立即体验' },
    },
    scenes: [
      {
        id: SCENE_ID,
        order: 0,
        durationSeconds: 5,
        narration: '旁白',
        subtitle: '产品已发布',
        visualDescription: '产品画面',
        searchTerms: ['产品'],
        generationPrompt: '产品发布画面',
        materialKind: 'workspace',
        assetId: ASSET_ID,
      },
    ],
    assets: [
      {
        id: ASSET_ID,
        kind: 'image',
        source: 'local-import',
        fileName: 'image.png',
        path: imagePath,
        mimeType: 'image/png',
        sizeBytes: 5,
        sha256: 'a'.repeat(64),
        provenance: { originalPath: imagePath },
        addedAt: 1,
      },
    ],
    renderSettings: {
      logoAssetId: null,
      musicAssetId: null,
      musicVolume: 0.18,
      transition: 'fade',
    },
    createdAt: 1,
    updatedAt: 1,
  }
}

function incrementingClock(): () => number {
  let now = 1_000
  return () => ++now
}
