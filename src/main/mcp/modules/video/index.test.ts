import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkspaceStateService } from '../../../workspace/workspace-state-service'
import { MediaAssetService } from '../../../media-production/media-asset-service'
import { MediaProjectService } from '../../../media-production/media-project-service'
import { workTaskDenialFor } from '../../../agent-core/tools/work-task-write-policy'
import { FileService } from '../../../fs/file-service'
import { VideoToolModule } from '.'
import { applyCut } from './recording-tools'
import type { MediaProject } from '../../../../shared/media-production/media-project-types'

let root = ''
let workspace = ''

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-video-tool-')))
  workspace = join(root, 'workspace')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, '样机.md'), '# 样机\n\n续航 40 小时。\n\n镜腿 9 克。\n')
  await writeFile(join(workspace, 'cover.png'), Buffer.from('fake-png'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function services() {
  const state = {
    resolveLocalWorkspace: async (path: string) => ({
      valid: resolve(path) === resolve(workspace),
      workspacePath: resolve(path) === resolve(workspace) ? resolve(workspace) : null,
    }),
    getLocalProjectId: async () => 'w',
  } as unknown as WorkspaceStateService
  const assets = new MediaAssetService(state, () => 1_000)
  const projects = new MediaProjectService(state, () => 1_000, assets)
  return {
    assets,
    projects,
    module: new VideoToolModule(
      projects,
      assets,
      new FileService({ getActiveWorkspace: () => workspace }),
    ),
  }
}

describe('video_update_storyboard', () => {
  async function recording(asBot = false) {
    const { projects, module } = services()
    const path = join(workspace, '录屏.mp4')
    execFileSync(process.env.CCLINK_MEDIA_FFMPEG_SMOKE!, [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=blue:size=240x120:rate=30:duration=5',
      '-c:v',
      'libx264',
      path,
    ])
    const result = await projects.create({
      workspacePath: workspace,
      title: '剪辑',
      parent: '视频',
      materials: [],
      mutedCopy: false,
      platforms: ['bilibili'],
      start: { kind: 'footage', path },
    })
    if (!result.success) throw new Error(result.error.message)
    const original = result.project
    const revise = (ranges: unknown[]) =>
      module.execute(
        'video_update_storyboard',
        {
          projectDir: '视频/剪辑',
          brief: '剪去等待',
          scenes: [{ sceneId: original.scenes[0].id, ranges }],
        },
        { trustedWorkspace: { kind: 'local', rootPath: workspace, workspaceKey: 'w' } },
      )
    const desk = { workspace, readRoots: [] as string[], deniedRoots: [] as string[] }
    const call = (name: string, args: Record<string, unknown> = {}) =>
      module.execute(
        name,
        { projectDir: '视频/剪辑', ...args },
        {
          trustedWorkspace: {
            kind: 'local',
            rootPath: workspace,
            workspaceKey: 'w',
            fullLocalAccess: true,
          },
          ...(asBot ? { ownerDeskFiles: desk, conversationId: 'owner-desk-test' } : {}),
        },
      )
    const readings = [
      { at: 0.5, label: '任务', value: '4' },
      { at: 3, label: '剩余', value: '2' },
    ]
    const analyze = async () => {
      await call('video_analyze_recording')
      await call('video_extract_frames', {
        times: [0, 0.5, 1, 3, 4],
        box: { left: 0, right: 100, top: 60, bottom: 100 },
      })
    }
    return { original, path, projects, revise, call, readings, analyze, desk }
  }

  it.runIf(Boolean(process.env.CCLINK_MEDIA_FFMPEG_SMOKE))(
    'lets a project Bot save a verified cut only within its write targets',
    async () => {
      const { call, analyze, original, desk } = await recording(true)
      await analyze()
      await call('video_record_readings', {
        readings: [],
        reason: '抽帧核对全片为纯蓝色，无数字或状态信息',
      })
      const cut = {
        revision: original.revision,
        summary: '保留全片',
        segments: [{ start: 0, end: 5, reason: '保留全片', cues: [] }],
      }
      desk.readRoots.push(join(workspace, '视频', '剪辑', 'script'))
      await expect(call('video_propose_cut', cut)).rejects.toThrow('OUTSIDE_WORKSPACE')
      desk.readRoots = []
      await expect(call('video_propose_cut', cut)).resolves.toMatchObject({
        revision: original.revision + 1,
      })
      await expect(call('video_propose_cut', cut)).rejects.toThrow('工程已更新')
    },
    30000,
  )

  it.runIf(Boolean(process.env.CCLINK_MEDIA_FFMPEG_SMOKE))(
    'retains earlier batches of figures until the cut is saved',
    async () => {
      const { call, readings, analyze, original } = await recording()
      await analyze()
      const record = (i: number) => call('video_record_readings', { readings: [readings[i]] })
      await record(0)
      await record(1)
      await expect(record(1)).resolves.toMatchObject({ readings })
      await expect(
        call('video_record_readings', { readings: [readings[1]], replacePending: true }),
      ).rejects.toThrow('原因')
      await expect(
        call('video_record_readings', {
          readings: [readings[1]],
          replacePending: true,
          reason: '更正识别结果',
        }),
      ).resolves.toMatchObject({ readings: [readings[1]] })
      await record(0)
      await expect(
        call('video_propose_cut', {
          revision: original.revision,
          summary: '压缩等待',
          segments: [
            {
              start: 2,
              end: 5,
              reason: '结果',
              cues: [{ at: 3, text: '剩余2项', region: '画面' }],
            },
          ],
        }),
      ).rejects.toThrow('任务')
    },
    30000,
  )

  it.runIf(Boolean(process.env.CCLINK_MEDIA_FFMPEG_SMOKE))(
    'keeps each timed caption in its own range and rejects omission of a reading',
    async () => {
      const { projects, revise, readings, original } = await recording()
      original.video!.readings = readings
      const cues = readings.map(({ at, label, value }) => ({
        at,
        text: label + value,
        region: '画面' as const,
        checked: false,
      }))
      original.scenes[0].clip!.cues = cues
      const saved = await projects.save({
        workspacePath: workspace,
        expectedRevision: original.revision,
        project: original,
      })
      if (!saved.success) throw Error(saved.error.message)
      await expect(revise([{ start: 0, end: 3 }])).rejects.toThrow('补回')
      await expect(
        revise([
          { start: 0, end: 2.2 },
          { start: 3, end: 5, subtitle: '只有9项' },
        ]),
      ).rejects.toThrow('video_propose_cut')
      await expect(
        revise([
          { start: 0, end: 2.2 },
          { start: 3, end: 5 },
        ]),
      ).resolves.toMatchObject({ success: true })
      const read = await projects.get(workspace, original.id)
      if (!read.success) throw Error(read.error.message)
      expect(read.project.scenes.map((s) => s.clip?.cues)).toEqual([[cues[0]], [cues[1]]])
      expect(read.project.versions?.at(-1)?.scenes[0].clip?.cues).toEqual(cues)
    },
    30000,
  )

  it.runIf(Boolean(process.env.CCLINK_MEDIA_FFMPEG_SMOKE))(
    'cuts multiple source ranges without changing the recording or earlier version',
    async () => {
      const { original, path, projects, revise } = await recording()
      await expect(revise([{ start: 0, end: 1, subtitle: '显示结果' }])).rejects.toThrow(
        '字幕至少需',
      )
      await expect(revise([{ start: 0, end: 6 }])).rejects.toThrow('超出原片')
      await expect(
        revise([
          { start: 0, end: 1 },
          { start: 3, end: 5, subtitle: '操作结果' },
        ]),
      ).resolves.toMatchObject({ totalSeconds: 3 })
      const read = await projects.get(workspace, original.id)
      if (!read.success) throw new Error(read.error.message)
      expect(read.project.scenes).toMatchObject([
        { durationSeconds: 1, clip: { start: 0 } },
        { durationSeconds: 2, clip: { start: 3 }, subtitle: '操作结果' },
      ])
      expect(read.project.versions?.[0].scenes).toEqual(original.scenes)
      expect(read.project.assets?.[0].path).toEqual(path)
    },
  )
  it('keeps earlier edits and respects the clip lock in video creation', async () => {
    const { projects, module } = services()
    const created = await projects.create({
      workspacePath: workspace,
      parent: '视频',
      title: '示范',
      start: { kind: 'outline', sections: ['准备', '复核'] },
      platforms: ['bilibili'],
      mutedCopy: true,
      materials: [],
    })
    if (!created.success) throw new Error(created.error.message)
    const id = created.project.id
    const update = () =>
      module.execute(
        'video_update_storyboard',
        {
          projectDir: '视频/示范',
          brief: '调整第一段',
          scenes: [
            {
              sceneId: created.project.scenes[0].id,
              durationSeconds: 2,
              startSeconds: 1,
              subtitle: '已修改',
            },
          ],
        },
        { trustedWorkspace: { kind: 'local', rootPath: workspace, workspaceKey: 'w' } },
      )
    await update()
    const current = await projects.get(workspace, id)
    if (!current.success) throw new Error(current.error.message)
    expect(current.project.scenes[0].clip?.start).toBe(1)
    expect(current.project.versions?.[0].scenes[0].subtitle).toBe('准备')
    current.project.scenes[0].clip!.locked = true
    expect(
      (
        await projects.save({
          workspacePath: workspace,
          project: current.project,
          expectedRevision: 2,
        })
      ).success,
    ).toBe(true)
    await expect(update()).rejects.toThrow('锁定')
  })
  it('edits scenes through the project service and copies assets into 素材/', async () => {
    const { projects, module } = services()
    const created = await projects.create({
      workspacePath: workspace,
      sourcePath: join(workspace, '样机.md'),
      platform: 'douyin',
      aspectRatio: '9:16',
      targetDurationSeconds: 30,
      folder: '视频/样机',
    })
    if (!created.success) throw new Error(JSON.stringify(created.error))
    const [first, second] = created.project.scenes
    const context = {
      trustedWorkspace: { kind: 'local' as const, rootPath: workspace, workspaceKey: 'w' },
    }
    const desk = {
      ...context,
      ownerDeskFiles: {
        workspace,
        readRoots: [join(workspace, '视频')],
        deniedRoots: [] as string[],
      },
    }
    const update = () =>
      module.execute(
        'video_update_storyboard',
        {
          projectDir: '视频/样机',
          brief: '核对素材',
          scenes: [{ sceneId: first.id, assetPath: 'cover.png' }],
        },
        desk,
      )
    await expect(update()).rejects.toThrow('OUTSIDE_WORKSPACE')
    desk.ownerDeskFiles.readRoots = []
    desk.ownerDeskFiles.deniedRoots.push(join(workspace, 'cover.png'))
    await expect(update()).rejects.toThrow('OUTSIDE_WORKSPACE')
    desk.ownerDeskFiles.deniedRoots = []
    desk.ownerDeskFiles.readRoots.push(join(workspace, 'cover.png'))
    const result = (await module.execute(
      'video_update_storyboard',
      {
        projectDir: '视频/样机',
        brief: '续航镜头缩短',
        scenes: [
          { sceneId: second.id, durationSeconds: 4, subtitle: '一次充电，用 40 小时' },
          { sceneId: first.id, assetPath: 'cover.png' },
        ],
      },
      desk,
    )) as { revision: number; changes: string[] }
    expect(result.revision).toBe(2)
    expect(result.changes[0]).toContain('时长')
    expect(result.changes[1]).toContain('换了素材')
    const stored = JSON.parse(
      await readFile(join(workspace, '视频/样机/video-project.json'), 'utf8'),
    )
    expect(stored.scenes[1]).toMatchObject({ durationSeconds: 4, subtitle: '一次充电，用 40 小时' })
    expect(stored.assets[0].path).toMatch(/^视频\/样机\/素材\//)
    await expect(
      module.execute(
        'video_update_storyboard',
        { projectDir: '视频/样机', brief: 'x', scenes: [{ sceneId: 'nope' }] },
        context,
      ),
    ).rejects.toThrow('没有镜头')
    await expect(
      module.execute(
        'video_update_storyboard',
        { projectDir: '.', brief: 'x', scenes: [{ sceneId: first.id }] },
        context,
      ),
    ).rejects.toThrow('不是视频工程文件夹')
  })

  it('is limited to the short work’s writable project folder', () => {
    const context = {
      workTaskPolicy: {
        origin: 'work-task' as const,
        taskId: 't',
        title: '样机视频',
        taskPath: '/p/任务/短工作/样机视频.work.md',
        workspaceRoot: '/p',
        writablePaths: ['/p/视频/样机'],
        writableLabels: ['视频/样机'],
      },
    }
    const write = { readOnlyHint: false, destructiveHint: false }
    const tool = 'mcp__cclink_studio__video_update_storyboard'
    expect(workTaskDenialFor(context, tool, { projectDir: '视频/样机' }, write)).toBeNull()
    expect(workTaskDenialFor(context, tool, { projectDir: '视频/别的' }, write)).toContain(
      '不在可写资源里',
    )
    expect(
      workTaskDenialFor(context, 'Write', { file_path: '/p/视频/样机/video-project.json' }),
    ).toContain('不在可写资源里')
  })

  it('auto-syncs ai-inferred outline chapters to newly cut scene IDs in applyCut', () => {
    const assetId = '33333333-3333-4333-8333-333333333333'
    const base: MediaProject = {
      schemaVersion: 1,
      id: '11111111-1111-4111-8111-111111111111',
      workspaceRef: { kind: 'local', path: workspace },
      revision: 1,
      title: '录屏演示',
      source: { path: join(workspace, 'rec.mp4'), snapshot: '录屏演示' },
      brief: {
        platform: 'bilibili',
        aspectRatio: '16:9',
        targetDurationSeconds: 20,
        brand: { primaryColor: '#3B82F6', callToAction: '' },
      },
      video: {
        kind: 'footage',
        platforms: ['bilibili'],
        mutedCopy: true,
        sourceSeconds: 20,
        selectedScene: 0,
        stage: 'edit',
        outline: {
          source: 'user-authored',
          goal: '展示核心闭环',
          chapters: [{ id: 'old-ch', title: '旧章节', sceneIds: ['dead-scene-id'] }],
        },
      },
      versions: [],
      scenes: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          order: 0,
          durationSeconds: 20,
          clip: { start: 0, locked: false, focus: 0.5 },
          narration: '',
          subtitle: '',
          visualDescription: '原片',
          searchTerms: [],
          generationPrompt: '',
          materialKind: 'workspace',
          assetId,
        },
      ],
      assets: [
        {
          id: assetId,
          kind: 'video',
          source: 'local-import',
          fileName: 'rec.mp4',
          path: join(workspace, 'rec.mp4'),
          mimeType: 'video/mp4',
          sizeBytes: 100,
          sha256: 'a'.repeat(64),
          provenance: {},
          addedAt: 1,
        },
      ],
      renderSettings: {
        logoAssetId: null,
        musicAssetId: null,
        musicVolume: 0.18,
        transition: 'cut',
      },
      createdAt: 1,
      updatedAt: 1,
    }

    const cut = applyCut(
      base,
      {
        projectDir: '视频/录屏演示',
        revision: 1,
        summary: '保留落板与走线结果两段',
        segments: [
          {
            start: 1,
            end: 6,
            reason: '落板演示',
            cues: [{ at: 2, text: '落板成功', region: '工作区' }],
          },
          {
            start: 10,
            end: 15,
            reason: '结果核验',
            cues: [{ at: 11, text: '核验完成', region: '检查栏' }],
          },
        ],
      },
      new Set([2, 11]),
      [],
    )

    expect(cut.video?.outline?.source).toBe('ai-inferred')
    expect(cut.video?.outline?.goal).toBe('展示核心闭环')
    expect(cut.video?.outline?.chapters).toHaveLength(2)
    expect(cut.video?.outline?.chapters[0]).toMatchObject({
      title: '落板演示',
      sceneIds: [cut.scenes[0].id],
    })
    expect(cut.video?.outline?.chapters[1]).toMatchObject({
      title: '结果核验',
      sceneIds: [cut.scenes[1].id],
    })
    expect(cut.video?.activeVersionId).toBe('label:v2 · AI 剪辑')
    expect(cut.versions).toHaveLength(1)
    expect(cut.versions?.[0]).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      platform: 'bilibili',
      aspectRatio: '16:9',
    })
  })
})
