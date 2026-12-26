import {
  symlink,
  rename,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { MediaProjectService } from './media-project-service'
import { MediaAssetService } from './media-asset-service'

let tempDirectory = ''
let workspacePath = ''
let sourcePath = ''
/** Other project roots the workspace mock accepts (e.g. a copy of the project). */
let extraWorkspaces: string[] = []

beforeEach(async () => {
  tempDirectory = await mkdtemp(join(tmpdir(), 'cclink-studio-media-project-'))
  workspacePath = join(tempDirectory, 'workspace')
  sourcePath = join(workspacePath, 'launch.md')
  await mkdir(workspacePath, { recursive: true })
  await writeFile(
    sourcePath,
    [
      '# CCLink Studio 新版本',
      '',
      '从一篇稿件开始，把复杂内容拆成清晰场景。',
      '',
      '为每个场景选择真实素材、产品截图或 AI 生成内容。',
      '',
      '单个镜头可以独立修改，不需要重做整条视频。',
      '',
      '完成后导出带字幕和品牌信息的宣发视频。',
    ].join('\n'),
    'utf-8',
  )
})

afterEach(async () => {
  extraWorkspaces = []
  await rm(tempDirectory, { recursive: true, force: true })
})

describe('MediaProjectService', () => {
  it('creates a persisted storyboard from a workspace Markdown file and restores it', async () => {
    const service = createService()
    const created = await service.create(createInput())

    expect(created.success).toBe(true)
    if (!created.success) return
    expect(created.project).toMatchObject({
      revision: 1,
      title: 'CCLink Studio 新版本',
      brief: { aspectRatio: '9:16', targetDurationSeconds: 30 },
    })
    expect(created.project.scenes).toHaveLength(5)
    expect(created.project.scenes[0]).toMatchObject({ order: 0, materialKind: 'unassigned' })
    expect(created.project.scenes[0].subtitle).toBe('CCLink Studio 新版本')
    expect(created.project.scenes.every((scene) => scene.subtitle.length <= 33)).toBe(true)

    // A new project is a visible folder next to the Markdown, stored with relative paths.
    expect(created.location).toMatchObject({
      relativeDirectory: '视频/CCLink Studio 新版本',
      legacy: false,
    })
    const projectFile = join(workspacePath, '视频', 'CCLink Studio 新版本', 'video-project.json')
    expect(JSON.parse(await readFile(projectFile, 'utf-8'))).toMatchObject({
      id: created.project.id,
      workspaceRef: { kind: 'local', path: '.' },
      source: { path: 'launch.md' },
    })

    const restored = await createService().get(workspacePath, created.project.id)
    expect(restored).toMatchObject({
      success: true,
      project: { id: created.project.id, scenes: created.project.scenes },
    })
  })

  it('saves edits atomically and rejects a stale revision', async () => {
    const service = createService()
    const created = await service.create(createInput())
    if (!created.success) throw new Error('fixture creation failed')
    const edited = {
      ...created.project,
      title: '竖屏发布版',
      brief: {
        ...created.project.brief,
        brand: { primaryColor: '#FF5500', callToAction: '立即体验' },
      },
      scenes: created.project.scenes.map((scene, index) =>
        index === 0 ? { ...scene, subtitle: '一个稿子，直接开始做视频' } : scene,
      ),
    }

    const saved = await service.save({
      workspacePath,
      expectedRevision: 1,
      project: edited,
    })
    expect(saved).toMatchObject({
      success: true,
      project: {
        revision: 2,
        title: '竖屏发布版',
        brief: { brand: { primaryColor: '#FF5500', callToAction: '立即体验' } },
      },
    })

    const stale = await service.save({
      workspacePath,
      expectedRevision: 1,
      project: edited,
    })
    expect(stale).toMatchObject({
      success: false,
      error: { code: 'MEDIA_PROJECT_REVISION_CONFLICT' },
    })
    expect(await service.get(workspacePath, created.project.id)).toMatchObject({
      success: true,
      project: { revision: 2, title: '竖屏发布版' },
    })
  })

  it('refuses Markdown outside the active workspace', async () => {
    const outsidePath = join(tempDirectory, 'outside.md')
    await writeFile(outsidePath, '# Outside', 'utf-8')

    const result = await createService().create({ ...createInput(), sourcePath: outsidePath })

    expect(result).toMatchObject({
      success: false,
      error: { code: 'MEDIA_PROJECT_SOURCE_UNAVAILABLE', message: '稿件必须位于当前工作空间内' },
    })
  })

  it('lists summaries in most-recently-updated order', async () => {
    let timestamp = 1_000
    const service = new MediaProjectService(createWorkspaceStateService(), () => timestamp++)
    const first = await service.create(createInput())
    const second = await service.create({ ...createInput(), aspectRatio: '16:9' })
    if (!first.success || !second.success) throw new Error('fixture creation failed')

    const listed = await service.list(workspacePath)

    expect(listed).toMatchObject({
      success: true,
      projects: [
        { id: second.project.id, aspectRatio: '16:9' },
        { id: first.project.id, aspectRatio: '9:16' },
      ],
    })
  })

  it('copies a local asset into the project and persists a valid scene binding', async () => {
    const workspaceState = createWorkspaceStateService()
    const assetService = new MediaAssetService(workspaceState, () => 1_000)
    const service = new MediaProjectService(workspaceState, () => 1_000, assetService)
    const created = await service.create(createInput())
    if (!created.success) throw new Error('fixture creation failed')
    const assetSource = join(tempDirectory, 'cover.png')
    await writeFile(assetSource, Buffer.from('fake-png'))

    const imported = await assetService.importAsset({
      workspacePath,
      projectId: created.project.id,
      sourcePath: assetSource,
    })

    expect(imported).toMatchObject({
      success: true,
      asset: {
        kind: 'image',
        source: 'local-import',
        fileName: 'cover.png',
        sizeBytes: 8,
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    })
    if (!imported.success) return
    expect(await readFile(imported.asset.path, 'utf-8')).toBe('fake-png')
    const duplicate = await assetService.importAsset({
      workspacePath,
      projectId: created.project.id,
      sourcePath: assetSource,
    })
    expect(duplicate).toMatchObject({ success: true, asset: { id: imported.asset.id } })
    const saved = await service.save({
      workspacePath,
      expectedRevision: 1,
      project: {
        ...created.project,
        assets: [imported.asset],
        scenes: created.project.scenes.map((scene, index) =>
          index === 0
            ? { ...scene, assetId: imported.asset.id, materialKind: 'workspace' as const }
            : scene,
        ),
      },
    })
    if (!saved.success) throw new Error(JSON.stringify(saved.error))
    expect(saved.project).toMatchObject({
      revision: 2,
      assets: [{ id: imported.asset.id }],
    })
    expect(saved.project.scenes[0]).toMatchObject({
      assetId: imported.asset.id,
      materialKind: 'workspace',
    })
  })
})

describe('MediaProjectService · 工程在项目目录里（W5a）', () => {
  it('creates in the folder you chose, refuses a used or escaping folder', async () => {
    const service = createService()
    const created = await service.create({ ...createInput(), folder: '运营/视频/发布会' })
    if (!created.success) throw new Error(JSON.stringify(created.error))
    expect(created.location?.relativeDirectory).toBe('运营/视频/发布会')
    expect((await readdir(join(workspacePath, '运营/视频/发布会'))).sort()).toEqual([
      'script',
      'video-project.json',
      '成片',
    ])
    const again = await service.create({ ...createInput(), folder: '运营/视频/发布会' })
    expect(again).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('已经有文件') },
    })
    // Without a folder the default is numbered when taken.
    const first = await service.create(createInput())
    const second = await service.create(createInput())
    expect(first.success && first.location?.relativeDirectory).toBe('视频/CCLink Studio 新版本')
    expect(second.success && second.location?.relativeDirectory).toBe('视频/CCLink Studio 新版本 2')
  })

  it('opens a copy of the whole project elsewhere, with its assets', async () => {
    const workspaceState = createWorkspaceStateService()
    const assetService = new MediaAssetService(workspaceState, () => 1_000)
    const service = new MediaProjectService(workspaceState, () => 1_000, assetService)
    const created = await service.create(createInput())
    if (!created.success) throw new Error('fixture')
    const cover = join(tempDirectory, 'cover.png')
    await writeFile(cover, Buffer.from('fake-png'))
    const imported = await assetService.importAsset({
      workspacePath,
      projectId: created.project.id,
      sourcePath: cover,
    })
    if (!imported.success) throw new Error('import')
    expect(imported.asset.path).toContain(join('视频', 'CCLink Studio 新版本', '素材'))
    const saved = await service.save({
      workspacePath,
      expectedRevision: 1,
      project: { ...created.project, assets: [imported.asset] },
    })
    if (!saved.success) throw new Error(JSON.stringify(saved.error))

    const copy = join(tempDirectory, 'copy')
    await cp(workspacePath, copy, { recursive: true })
    extraWorkspaces = [copy]
    const reopened = await createService().get(copy, created.project.id)
    if (!reopened.success) throw new Error(JSON.stringify(reopened.error))
    expect(reopened.project.source.path.endsWith(join('copy', 'launch.md'))).toBe(true)
    expect(await readFile(reopened.project.assets![0].path, 'utf-8')).toBe('fake-png')
    const copyAssets = new MediaAssetService(createWorkspaceStateService(), () => 1_000)
    const duplicate = await copyAssets.importAsset({
      workspacePath: copy,
      projectId: created.project.id,
      sourcePath: cover,
    })
    expect(duplicate).toMatchObject({ success: true, asset: { id: imported.asset.id } })
  })

  it('keeps an old hidden project working and moves it into the project on request', async () => {
    const service = createService()
    const created = await service.create(createInput())
    if (!created.success) throw new Error('fixture')
    // Simulate a project made before W5a: same file in the hidden folder, absolute paths.
    const visible = join(workspacePath, '视频', 'CCLink Studio 新版本')
    const hidden = join(workspacePath, '.cclink-studio', 'media-projects', created.project.id)
    await mkdir(hidden, { recursive: true })
    await writeFile(join(hidden, 'project.json'), JSON.stringify(created.project))
    await rm(visible, { recursive: true })

    const listed = await createService().list(workspacePath)
    expect(listed).toMatchObject({
      success: true,
      projects: [{ id: created.project.id, location: { legacy: true } }],
    })
    const moved = await createService().moveToWorkspace({
      workspacePath,
      projectId: created.project.id,
      folder: '运营/视频/旧工程',
    })
    if (!moved.success) throw new Error(JSON.stringify(moved.error))
    expect(moved.location).toMatchObject({ relativeDirectory: '运营/视频/旧工程', legacy: false })
    expect(await readdir(hidden)).toContain('project.json.moved')
    const after = await createService().list(workspacePath)
    expect(after.success && after.projects.map((p) => p.location?.legacy)).toEqual([false])
    expect(
      await createService().moveToWorkspace({ workspacePath, projectId: created.project.id }),
    ).toMatchObject({ success: false, error: { message: '这个工程已经在项目目录里' } })
  })
})

describe('视频创作 · 从空白大纲或素材开始', () => {
  const create = () => ({
    workspacePath,
    title: '讲解',
    parent: '宣发/视频',
    platforms: ['bilibili' as const, 'douyin' as const],
    mutedCopy: true,
    materials: [] as string[],
    start: { kind: 'outline' as const, sections: ['第一段', '第二段'] },
  })
  it('keeps project references and archived copies portable and recovers a missing original', async () => {
    const service = createService()
    const inside = join(workspacePath, '录屏.mp4'),
      outside = join(tempDirectory, '配乐.wav')
    await writeFile(inside, 'original')
    await writeFile(outside, 'music')
    const result = await service.create({ ...create(), materials: [inside, outside, outside] })
    if (!result.success) throw new Error(result.error.message)
    const dir = result.location!.directory
    const json = await readFile(join(dir, 'video-project.json'), 'utf8')
    expect(json).not.toContain(tempDirectory)
    const data = JSON.parse(json)
    expect(data.assets).toMatchObject([
      { path: '录屏.mp4', storage: 'reference' },
      { storage: 'archived' },
    ])
    expect(await readFile(join(workspacePath, data.assets[1].path), 'utf8')).toBe('music')
    expect((await readdir(join(dir, '素材'))).length).toBe(2)
    const p = result.project
    const [source, music] = p.assets!
    const moved = inside + '.mp4'
    await rename(inside, moved)
    const other = createService()
    const loaded = await other.get(workspacePath, p.id)
    expect(loaded).toMatchObject({ success: true, missingAssetIds: [source.id] })
    const selected = await new MediaAssetService(createWorkspaceStateService()).importAsset({
      workspacePath,
      projectId: p.id,
      sourcePath: moved,
      storage: 'auto',
    })
    if (!selected.success) throw new Error(selected.error.message)
    const saved = await other.save({
      workspacePath,
      project: { ...p, assets: [{ ...selected.asset, id: source.id }, music] },
      expectedRevision: p.revision,
    })
    expect(saved).toMatchObject({ success: true, missingAssetIds: [] })
    expect(await service.get(workspacePath, p.id)).toMatchObject({
      success: true,
      missingAssetIds: [],
      project: { revision: 2 },
    })
  })
  it('reserves distinct folders, rejects nested projects and skipped, absolute and linked parents', async () => {
    const service = createService()
    const first = await service.create(create())
    expect(first).toMatchObject({
      success: true,
      location: { relativeDirectory: '宣发/视频/讲解' },
    })
    expect(await service.create(create())).toMatchObject({
      success: true,
      location: { relativeDirectory: '宣发/视频/讲解-2' },
    })
    await symlink(tempDirectory, join(workspacePath, 'link'), 'dir')
    for (const parent of [
      '宣发/视频/讲解/子目录',
      '/Users/me/Desktop',
      '../foo',
      'link/missing',
      'out',
      'node_modules',
      'a/.b',
      '~/Desktop',
    ]) {
      expect(await service.create({ ...create(), parent })).toMatchObject({ success: false })
    }
    expect((await service.list(workspacePath)).projects).toHaveLength(2)
  })
  it('rolls back only its own failed creation', async () => {
    const service = createService()
    const initial = await service.create(create())
    expect(initial.success).toBe(true)
    expect(await service.create({ ...create(), materials: [sourcePath] })).toMatchObject({
      success: false,
    })
    expect(await readdir(join(workspacePath, '宣发/视频'))).toEqual(['讲解'])
  })
  it('initializes an empty project directly in default folder and persists multi-version iterations with outline', async () => {
    const service = createService()
    const created = await service.create({
      workspacePath,
      title: '新建视频',
      parent: '视频',
      platforms: ['bilibili'],
      mutedCopy: true,
      materials: [],
      start: { kind: 'empty' },
    })
    expect(created.success).toBe(true)
    if (!created.success) return
    expect(created.location?.relativeDirectory).toBe('视频/新建视频')
    expect(created.project.video?.viewMode).toBe('video')
    expect(created.project.video?.outline?.chapters).toHaveLength(1)

    const saved = await service.save({
      workspacePath,
      expectedRevision: created.project.revision,
      project: {
        ...created.project,
        video: {
          ...created.project.video!,
          viewMode: 'outline',
          outline: {
            source: 'user-authored',
            goal: '60 秒核心展示',
            chapters: [
              {
                id: 'ch-1',
                title: '开场钩子',
                summary: '直接展示最终结果',
                sceneIds: [created.project.scenes[0].id],
              },
            ],
          },
        },
        versions: [
          {
            id: 'ver-douyin-1',
            label: 'v2 · 抖音竖屏',
            platform: 'douyin',
            aspectRatio: '9:16',
            scenes: created.project.scenes,
            settings: { ...created.project.video!, platforms: ['douyin'] },
            createdAt: 2000,
          },
        ],
      },
    })
    expect(saved.success).toBe(true)
    if (!saved.success) return
    expect(saved.project.video?.outline?.goal).toBe('60 秒核心展示')
    expect(saved.project.versions?.[0]).toMatchObject({
      id: 'ver-douyin-1',
      label: 'v2 · 抖音竖屏',
      platform: 'douyin',
      aspectRatio: '9:16',
    })
  })

  it('allows promoting an empty project to footage on first video import, then locks source.path', async () => {
    const workspaceState = createWorkspaceStateService()
    const assetService = new MediaAssetService(workspaceState, () => 1_000)
    const service = new MediaProjectService(workspaceState, () => 1_000, assetService)
    const created = await service.create({
      workspacePath,
      title: '空工程转录屏',
      parent: '视频',
      platforms: ['bilibili'],
      mutedCopy: true,
      materials: [],
      start: { kind: 'empty' },
    })
    if (!created.success) throw new Error(created.error.message)

    const videoFile = join(workspacePath, 'demo-recording.mp4')
    await writeFile(videoFile, 'fake-mp4-bytes')
    const imported = await assetService.importAsset({
      workspacePath,
      projectId: created.project.id,
      sourcePath: videoFile,
      storage: 'auto',
    })
    if (!imported.success) throw new Error(imported.error.message)

    const promoted = await service.save({
      workspacePath,
      expectedRevision: created.project.revision,
      project: {
        ...created.project,
        source: { ...created.project.source, path: imported.asset.path },
        assets: [imported.asset],
        scenes: [
          {
            ...created.project.scenes[0],
            assetId: imported.asset.id,
            materialKind: 'workspace',
            durationSeconds: 120,
          },
        ],
        video: {
          ...created.project.video!,
          kind: 'footage',
          sourceSeconds: 120,
        },
      },
    })
    expect(promoted.success).toBe(true)
    if (!promoted.success) return
    expect(promoted.project.video?.kind).toBe('footage')
    expect(promoted.project.video?.sourceSeconds).toBe(120)
    expect(promoted.project.scenes[0].durationSeconds).toBe(120)

    // Subsequent tampering with source.path must still be rejected.
    const tampered = await service.save({
      workspacePath,
      expectedRevision: promoted.project.revision,
      project: {
        ...promoted.project,
        source: { ...promoted.project.source, path: join(workspacePath, 'other.mp4') },
      },
    })
    expect(tampered).toMatchObject({
      success: false,
      error: { code: 'MEDIA_PROJECT_INVALID' },
    })
  })
})

function createInput() {
  return {
    workspacePath,
    sourcePath,
    platform: 'douyin' as const,
    aspectRatio: '9:16' as const,
    targetDurationSeconds: 30,
  }
}

function createService(): MediaProjectService {
  return new MediaProjectService(createWorkspaceStateService(), () => 1_000)
}

function createWorkspaceStateService(): WorkspaceStateService {
  return {
    resolveLocalWorkspace: async (path: string) => {
      const known = [workspacePath, ...extraWorkspaces].map((item) => resolve(item))
      const match = known.find((item) => item === resolve(path)) ?? null
      return { valid: Boolean(match), workspacePath: match }
    },
    getLocalProjectId: async () => 'workspace-1',
  } as unknown as WorkspaceStateService
}
