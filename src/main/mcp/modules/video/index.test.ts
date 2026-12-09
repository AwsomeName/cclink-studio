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
})
