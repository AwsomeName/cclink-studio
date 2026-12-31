import {
  recordingExecutable,
  footageDuration,
  initialShots,
  reserveVideoFolder,
} from './video-start'
import { videoFolderName } from '../../shared/media-production/video-creation'
import { randomUUID } from 'node:crypto'
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  parseMediaProject,
  parseMediaProjectId,
} from '../../shared/media-production/media-project-schema'
import type {
  CreateMediaProjectInput,
  MediaProject,
  MediaProjectAsset,
  MoveMediaProjectInput,
  MediaProjectErrorCode,
  MediaProjectFailure,
  MediaProjectListResult,
  MediaProjectOperationResult,
  MediaProjectScene,
  MediaProjectSummary,
  SaveMediaProjectInput,
} from '../../shared/media-production/media-project-types'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { MediaAssetService } from './media-asset-service'
import {
  MediaProjectLocator,
  VIDEO_OUTPUT_FOLDER,
  fromStored,
  locationInfo,
  toStored,
  visibleLocation,
  type MediaProjectLocation,
} from './media-project-location'
import {
  initialNarration,
  narrationInputKey,
  narrationScriptSchema,
  type GenerateNarrationInput,
} from '../../shared/media-production/narration-script'

const MAX_SOURCE_BYTES = 1_000_000
const DEFAULT_SUBTITLE_MAX_CHARACTERS = 32

class MediaProjectServiceError extends Error {
  constructor(
    readonly code: MediaProjectErrorCode,
    message: string,
    readonly recovery?: string,
  ) {
    super(message)
    this.name = 'MediaProjectServiceError'
  }
}

export class MediaProjectService {
  hasActiveWork(): boolean {
    return this.activeNarrations.size > 0
  }
  private mutationQueue: Promise<unknown> = Promise.resolve()
  private readonly changeListeners = new Set<(workspacePath: string) => void>()
  private readonly mediaAssetService: MediaAssetService
  private readonly activeNarrations = new Set<string>()

  constructor(
    private readonly workspaceStateService: WorkspaceStateService,
    private readonly now: () => number = Date.now,
    mediaAssetService?: MediaAssetService,
    readonly locator: MediaProjectLocator = mediaAssetService?.locator ?? new MediaProjectLocator(),
    private readonly studioExecutable?: string,
  ) {
    this.mediaAssetService =
      mediaAssetService ?? new MediaAssetService(workspaceStateService, now, locator)
  }

  recordingExecutable() {
    return recordingExecutable(this.studioExecutable)
  }
  /** Where a project lives, for the renderer and other services; null when it is not found. */
  async locate(workspacePath: string, projectId: string): Promise<MediaProjectLocation | null> {
    const workspace = await this.resolveWorkspace(workspacePath, false)
    return this.locator.locate(workspace, projectId)
  }

  onChanged(listener: (workspacePath: string) => void): () => void {
    this.changeListeners.add(listener)
    return () => this.changeListeners.delete(listener)
  }

  async list(workspacePath: string): Promise<MediaProjectListResult> {
    try {
      const workspace = await this.resolveWorkspace(workspacePath, false)
      const projects: MediaProjectSummary[] = []
      for (const [id, location] of await this.locator.scan(workspace)) {
        try {
          parseMediaProjectId(id)
          projects.push({
            ...toSummary(await this.readProject(workspace, id)),
            location: locationInfo(workspace, location),
          })
        } catch {
          throw new MediaProjectServiceError(
            'MEDIA_PROJECT_STORE_INVALID',
            `视频工程 ${locationInfo(workspace, location).relativeDirectory} 无法读取`,
            '修复或移走损坏的工程文件夹后重试',
          )
        }
      }
      projects.sort((left, right) => right.updatedAt - left.updatedAt)
      return { success: true, projects }
    } catch (error) {
      return { success: false, projects: [], error: toFailure(error) }
    }
  }

  async get(workspacePath: string, projectId: string): Promise<MediaProjectOperationResult> {
    return this.enqueue(async () => {
      try {
        const workspace = await this.resolveWorkspace(workspacePath, false)
        const project = await this.readProject(workspace, projectId)
        if (
          project.narration?.generation?.status === 'running' &&
          !this.activeNarrations.has(`${workspace}:${projectId}`)
        ) {
          project.narration.generation = {
            ...project.narration.generation,
            status: 'interrupted',
            finishedAt: this.now(),
            error: '上次口播生成已中断。现有正文和候选保留，可手动重新生成。',
          }
          project.revision++
          project.updatedAt = this.now()
          await this.writeProject(workspace, project)
        }
        const missingAssetIds = project.video
          ? await this.mediaAssetService.missingAssets(workspace, project)
          : undefined
        return {
          success: true,
          project,
          missingAssetIds,
          location: await this.locationOf(workspace, projectId),
        }
      } catch (error) {
        return { success: false, error: toFailure(error) }
      }
    })
  }

  async create(input: CreateMediaProjectInput): Promise<MediaProjectOperationResult> {
    return this.enqueue(async () => {
      let reserved: string | undefined
      try {
        const workspacePath = await this.resolveWorkspace(input.workspacePath, true)
        const id = randomUUID()
        const assets: MediaProjectAsset[] = []
        let sourcePath: string,
          snapshot: string,
          title: string,
          location: MediaProjectLocation,
          scenes: MediaProjectScene[],
          brief: MediaProject['brief']
        let video: MediaProject['video']
        const brand = { primaryColor: '#5B8CFF', callToAction: '' }
        if ('start' in input) {
          const start = input.start
          const duration =
            start.kind === 'footage' ? await footageDuration(start.path, this.studioExecutable) : 0
          title = input.title
          location = await reserveVideoFolder(workspacePath, input)
          reserved = location.directory
          const sources =
            start.kind === 'footage' ? [start.path, ...input.materials] : input.materials
          for (const path of new Set(sources)) {
            const result = await this.mediaAssetService.importAsset(
              { workspacePath, projectId: id, sourcePath: path, storage: 'auto' },
              location,
            )
            if (!result.success)
              throw new MediaProjectServiceError(result.error.code, result.error.message)
            if (!assets.some((item) => item.path === result.asset.path)) assets.push(result.asset)
          }
          const original = start.kind === 'footage' ? assets[0] : undefined
          scenes = initialShots(input, duration, original?.id)
          const platform = input.platforms[0]
          const aspectRatio = platform === 'bilibili' || platform === 'web' ? '16:9' : '9:16'
          video = {
            kind: start.kind === 'footage' ? 'footage' : 'outline',
            ...(original ? { sourceSeconds: duration } : {}),
            platforms: [platform],
            mutedCopy: input.mutedCopy,
            selectedScene: 0,
            stage: 'edit',
            viewMode: start.kind === 'outline' ? 'outline' : 'video',
            activeVersionId: `label:${
              start.kind === 'footage'
                ? `v1 · ${platform === 'bilibili' ? 'B站横屏' : platform === 'douyin' ? '抖音竖屏' : platform === 'wechat-video' ? '视频号竖屏' : '初版'}`
                : 'v1 · 初版'
            }`,
            outline: {
              source: start.kind === 'footage' ? 'ai-inferred' : 'user-authored',
              goal: '',
              chapters: scenes.map((s, idx) => ({
                id: randomUUID(),
                title:
                  start.kind === 'outline'
                    ? s.narration.slice(0, 48) || `第 ${idx + 1} 幕`
                    : `第 ${idx + 1} 幕 · ${original ? '原片直通' : '开场'}`,
                summary: s.narration,
                sceneIds: [s.id],
              })),
            },
          }
          sourcePath =
            original?.path ?? join(await realpath(location.directory), 'script', 'narration.md')
          snapshot = start.kind === 'outline' ? start.sections.join('\n\n') : title
          brief = {
            platform,
            aspectRatio,
            targetDurationSeconds: scenes.reduce((total, s) => total + s.durationSeconds, 0),
            brand,
          }
        } else {
          sourcePath = await this.resolveSource(workspacePath, input.sourcePath)
          const sourceStat = await stat(sourcePath)
          if (!sourceStat.isFile() || sourceStat.size > MAX_SOURCE_BYTES) {
            throw new MediaProjectServiceError(
              'MEDIA_PROJECT_SOURCE_UNAVAILABLE',
              '稿件不是可读取的 Markdown 文件，或文件超过 1 MB',
              '选择当前工作空间中较小的 Markdown 稿件后重试',
            )
          }
          snapshot = await readFile(sourcePath, 'utf-8')
          if (!snapshot.trim()) {
            throw new MediaProjectServiceError(
              'MEDIA_PROJECT_SOURCE_UNAVAILABLE',
              '稿件内容为空',
              '先补充稿件内容后再创建宣发视频',
            )
          }
          title = extractTitle(snapshot, sourcePath)
          location = visibleLocation(
            await this.chooseFolder(workspacePath, input.folder, sourcePath, title),
          )
          scenes = createStoryboard(snapshot, title, input.targetDurationSeconds)
          brief = {
            platform: input.platform,
            aspectRatio: input.aspectRatio,
            targetDurationSeconds: input.targetDurationSeconds,
            brand,
          }
        }
        const timestamp = this.now()
        const project = parseMediaProject({
          schemaVersion: 1,
          id,
          workspaceRef: { kind: 'local', path: workspacePath },
          revision: 1,
          title,
          source: { path: sourcePath, snapshot },
          brief,
          scenes,
          video,
          narration: initialNarration(
            video
              ? scenes.map((s) => ({ id: s.id, text: s.narration }))
              : [{ id: randomUUID(), text: '' }],
          ),
          assets,
          renderSettings: {
            logoAssetId: null,
            musicAssetId: null,
            musicVolume: 0.18,
            transition: 'cut',
          },
          createdAt: timestamp,
          updatedAt: timestamp,
        })
        await mkdir(join(location.directory, VIDEO_OUTPUT_FOLDER), { recursive: true })
        const warnings = await this.writeProject(workspacePath, project, location)
        reserved = undefined
        this.notifyChanged(workspacePath)
        return {
          success: true,
          project,
          warnings,
          location: locationInfo(workspacePath, location),
        }
      } catch (error) {
        // Only the exclusively reserved folder of this failed create can be rolled back.
        if (reserved) await rm(reserved, { recursive: true, force: true }).catch(() => undefined)
        if (
          'start' in input &&
          error instanceof Error &&
          !(error instanceof MediaProjectServiceError)
        )
          return {
            success: false,
            error: { code: 'MEDIA_PROJECT_INVALID', message: error.message },
          }
        return { success: false, error: toFailure(error) }
      }
    })
  }

  /**
   * Moves a project made before W5a into a visible folder of the project: assets are copied into
   * `素材/`, the project file is written there, then the hidden one is renamed `project.json.moved`
   * (kept, never deleted). Task ledgers stay hidden; they are device-local.
   */
  async moveToWorkspace(input: MoveMediaProjectInput): Promise<MediaProjectOperationResult> {
    return this.enqueue(async () => {
      try {
        const workspace = await this.resolveWorkspace(input.workspacePath, true)
        const from = await this.locator.locate(workspace, input.projectId)
        if (!from) throw new MediaProjectServiceError('MEDIA_PROJECT_NOT_FOUND', '视频工程不存在')
        if (!from.legacy)
          throw new MediaProjectServiceError('MEDIA_PROJECT_INVALID', '这个工程已经在项目目录里')
        const current = await this.readProject(workspace, input.projectId)
        const to = visibleLocation(
          await this.chooseFolder(workspace, input.folder, current.source.path, current.title),
        )
        await mkdir(to.assetsDirectory, { recursive: true })
        await mkdir(join(to.directory, VIDEO_OUTPUT_FOLDER), { recursive: true })
        const assets = []
        for (const asset of current.assets ?? []) {
          const target = join(to.assetsDirectory, basename(asset.path))
          await copyFile(asset.path, target)
          assets.push({ ...asset, path: target })
        }
        const manifest = join(from.assetsDirectory, 'manifest.json')
        if ((await stat(manifest).catch(() => null))?.isFile())
          await writeFile(
            join(to.assetsDirectory, 'manifest.json'),
            `${JSON.stringify(
              (JSON.parse(await readFile(manifest, 'utf-8')) as Array<{ path: string }>).map(
                (asset) => ({
                  ...asset,
                  path: toPosix(
                    relative(workspace, join(to.assetsDirectory, basename(asset.path))),
                  ),
                }),
              ),
              null,
              2,
            )}\n`,
            'utf-8',
          )
        const project = parseMediaProject({
          ...current,
          assets,
          revision: current.revision + 1,
          updatedAt: this.now(),
        })
        const warnings = await this.writeProject(workspace, project, to)
        await rename(from.file, `${from.file}.moved`)
        this.locator.remember(workspace, project.id, to)
        this.notifyChanged(workspace)
        return { success: true, project, warnings, location: locationInfo(workspace, to) }
      } catch (error) {
        return { success: false, error: toFailure(error) }
      }
    })
  }

  onStoryboardSaved?: (before: MediaProject, after: MediaProject, conversationId?: string) => void
  async save(
    input: SaveMediaProjectInput,
    conversationId?: string,
  ): Promise<MediaProjectOperationResult> {
    return this.enqueue(async () => {
      try {
        const workspacePath = await this.resolveWorkspace(input.workspacePath, true)
        const current = await this.readProject(workspacePath, input.project.id)
        if (current.revision !== input.expectedRevision) {
          throw new MediaProjectServiceError(
            'MEDIA_PROJECT_REVISION_CONFLICT',
            '工程已在其他位置更新，没有覆盖较新的版本',
            '重新打开工程并合并修改后再保存',
          )
        }
        const promotingPrimaryVideo = Boolean(
          current.video &&
          current.video.kind === 'outline' &&
          current.video.sourceSeconds === undefined &&
          !current.assets?.some((a) => a.path === current.source.path && a.kind === 'video') &&
          input.project.assets?.some(
            (a) => a.path === input.project.source.path && a.kind === 'video',
          ),
        )
        if (
          input.project.workspaceRef.path !== workspacePath ||
          (!promotingPrimaryVideo && input.project.source.path !== current.source.path) ||
          input.project.source.snapshot !== current.source.snapshot ||
          input.project.createdAt !== current.createdAt
        ) {
          throw new MediaProjectServiceError(
            'MEDIA_PROJECT_INVALID',
            '工程身份或稿件快照不能通过编辑界面修改',
          )
        }
        const previousNarration =
          current.narration ??
          initialNarration(current.scenes.map((s) => ({ id: s.id, text: s.narration })))
        const incomingNarration = current.video
          ? {
              ...previousNarration,
              segments: input.project.scenes.map((scene) => ({
                id: scene.id,
                text: scene.narration,
              })),
            }
          : (input.project.narration ?? previousNarration)
        if (
          incomingNarration.appliedProposalId !== previousNarration.appliedProposalId &&
          incomingNarration.appliedProposalId !== null
        ) {
          if (
            incomingNarration.appliedProposalId !== previousNarration.proposal?.id ||
            previousNarration.proposal.baseNarrationRevision !== previousNarration.revision
          ) {
            throw new MediaProjectServiceError(
              'MEDIA_PROJECT_REVISION_CONFLICT',
              'AI 候选已过期，不能直接采用；请重新生成或手工修改',
            )
          }
        }
        const narrationChanged =
          narrationInputKey(previousNarration, current.brief) !==
          narrationInputKey(incomingNarration, input.project.brief)
        const narration = narrationScriptSchema.parse({
          ...incomingNarration,
          revision: previousNarration.revision + (narrationChanged ? 1 : 0),
          confirmedRevision: narrationChanged ? null : incomingNarration.confirmedRevision,
          proposal: previousNarration.proposal,
          generation: previousNarration.generation,
        })
        const project = parseMediaProject({
          ...input.project,
          narration,
          revision: current.revision + 1,
          updatedAt: this.now(),
          scenes: input.project.scenes.map((scene, order) => ({ ...scene, order })),
        })
        if (!current.video && project.video && project.video.kind !== 'outline')
          throw new MediaProjectServiceError('MEDIA_PROJECT_INVALID', '稿件工程只可转入大纲剪辑')
        if (
          current.video &&
          project.renderSettings?.narrationAssetId &&
          project.renderSettings.narrationAssetId === current.renderSettings?.narrationAssetId
        ) {
          const audioTiming = (p: MediaProject) =>
            JSON.stringify(p.scenes.map((s) => [s.narration, s.durationSeconds]))
          if (audioTiming(project) !== audioTiming(current))
            project.renderSettings.narrationAssetId = null
        }
        if (current.video) {
          if (
            !project.video ||
            (project.video.kind !== current.video.kind &&
              !(promotingPrimaryVideo && project.video.kind === 'footage'))
          )
            throw new MediaProjectServiceError('MEDIA_PROJECT_INVALID', '不能变更工程来源')
          const original = current.assets?.find((a) => a.path === current.source.path)
          const replacement = original && project.assets?.find((a) => a.id === original.id)
          if (original && (!replacement || replacement.sha256 !== original.sha256))
            throw new MediaProjectServiceError('MEDIA_PROJECT_INVALID', '原片不能被移除或替换')
          if (replacement) project.source.path = replacement.path
          const limit = current.video.sourceSeconds
          if (limit !== undefined) {
            project.video.sourceSeconds = limit
            if (
              project.scenes.some(
                (s) =>
                  s.assetId === original?.id &&
                  (s.clip?.start ?? 0) + s.durationSeconds > limit + 0.001,
              )
            )
              throw new MediaProjectServiceError(
                'MEDIA_PROJECT_INVALID',
                '片段超出原片范围，请调整入点或时长',
              )
          }
        }
        if (project.video)
          project.brief.targetDurationSeconds =
            Math.round(project.scenes.reduce((total, s) => total + s.durationSeconds, 0) * 10) / 10

        if (project.brief.targetDurationSeconds > 86400)
          throw new MediaProjectServiceError('MEDIA_PROJECT_INVALID', '总时长超出范围')
        const missingAssetIds = await this.mediaAssetService.missingAssets(workspacePath, project)
        if (missingAssetIds.length) {
          const existing = current.video
            ? await this.mediaAssetService.missingAssets(workspacePath, current)
            : []
          if (
            missingAssetIds.some(
              (id) =>
                !existing.includes(id) ||
                project.assets?.find((a) => a.id === id)?.path !==
                  current.assets?.find((a) => a.id === id)?.path,
            )
          )
            throw new MediaProjectServiceError(
              'MEDIA_PROJECT_INVALID',
              '素材丢失或已被替换，请重新关联',
            )
        }
        const warnings = await this.writeProject(workspacePath, project)
        this.onStoryboardSaved?.(current, project, conversationId)
        this.notifyChanged(workspacePath)
        return {
          success: true,
          project,
          warnings,
          missingAssetIds,
          location: await this.locationOf(workspacePath, project.id),
        }
      } catch (error) {
        return { success: false, error: toFailure(error) }
      }
    })
  }

  async flush(): Promise<void> {
    await this.mutationQueue.catch(() => undefined)
  }

  async generateNarration(
    input: GenerateNarrationInput,
    generate: (project: MediaProject, mode: GenerateNarrationInput['mode']) => Promise<string[]>,
  ): Promise<MediaProjectOperationResult> {
    let binding: string | null = null
    try {
      const started = await this.enqueue(async () => {
        const workspace = await this.resolveWorkspace(input.workspacePath, true)
        const current = await this.readProject(workspace, input.projectId)
        if (current.revision !== input.expectedRevision)
          throw new MediaProjectServiceError(
            'MEDIA_PROJECT_REVISION_CONFLICT',
            '工程已更新，请重新打开后生成口播',
          )
        const key = `${workspace}:${current.id}`
        if (this.activeNarrations.has(key))
          throw new MediaProjectServiceError(
            'MEDIA_PROJECT_INVALID',
            '此工程正在生成口播，请等待当前任务结束',
          )
        const narration =
          current.narration ??
          initialNarration(current.scenes.map((s) => ({ id: s.id, text: s.narration })))
        if (input.mode !== 'generate' && !narration.segments.some((s) => s.text.trim()))
          throw new MediaProjectServiceError('MEDIA_PROJECT_INVALID', '请先写入口播，再精简或改写')
        const project: MediaProject = {
          ...current,
          revision: current.revision + 1,
          updatedAt: this.now(),
          narration: {
            ...narration,
            generation: {
              id: randomUUID(),
              status: 'running',
              mode: input.mode,
              inputRevision: narration.revision,
              startedAt: this.now(),
              finishedAt: null,
              error: null,
            },
          },
        }
        await this.writeProject(workspace, project)
        binding = key
        this.activeNarrations.add(key)
        this.notifyChanged(workspace)
        return project
      })
      let segments: string[] | null = null
      try {
        segments = await generate(started, input.mode)
      } catch {
        /* Do not persist raw model errors or prompt content. */
      }
      return await this.enqueue(async () => {
        const workspace = await this.resolveWorkspace(input.workspacePath, true)
        const current = await this.readProject(workspace, input.projectId)
        const narration = current.narration!
        const task = started.narration!.generation!
        let proposal = narration.proposal
        if (segments) {
          try {
            proposal = narrationScriptSchema.parse({
              ...narration,
              proposal: {
                id: task.id,
                baseNarrationRevision: started.narration!.revision,
                segments: segments.map((text) => ({ id: randomUUID(), text })),
                createdAt: this.now(),
              },
            }).proposal
            if (proposal?.segments.some((s) => !s.text.trim())) segments = null
          } catch {
            segments = null
          }
        }
        const project = parseMediaProject({
          ...current,
          revision: current.revision + 1,
          updatedAt: this.now(),
          narration: {
            ...narration,
            proposal: segments ? proposal : narration.proposal,
            generation: {
              ...task,
              status: segments ? 'succeeded' : 'failed',
              finishedAt: this.now(),
              error: segments
                ? null
                : '未取得有效口播。请检查 Agent 配置与网络后重试，也可继续手写；原稿和现有口播未改变。',
            },
          },
        })
        const warnings = await this.writeProject(workspace, project)
        this.notifyChanged(workspace)
        return { success: true as const, project, warnings }
      })
    } catch (error) {
      return { success: false, error: toFailure(error) }
    } finally {
      if (binding) this.activeNarrations.delete(binding)
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(operation, operation)
    this.mutationQueue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private async resolveWorkspace(workspacePath: string, writable: boolean): Promise<string> {
    const resolved = await this.workspaceStateService.resolveLocalWorkspace(workspacePath)
    if (!resolved.valid || !resolved.workspacePath) {
      throw new MediaProjectServiceError(
        'MEDIA_PROJECT_WORKSPACE_UNAVAILABLE',
        '当前本地工作空间不可用',
        '重新打开本地工作空间后重试',
      )
    }
    if (writable && !(await this.workspaceStateService.getLocalProjectId(resolved.workspacePath))) {
      throw new MediaProjectServiceError(
        'MEDIA_PROJECT_WORKSPACE_UNAVAILABLE',
        '当前工作空间不可写，无法保存宣发视频工程',
        '确认工作空间可写后重新打开',
      )
    }
    return resolved.workspacePath
  }

  private async resolveSource(workspacePath: string, sourcePath: string): Promise<string> {
    if (!['.md', '.markdown'].includes(extname(sourcePath).toLowerCase())) {
      throw new MediaProjectServiceError(
        'MEDIA_PROJECT_SOURCE_UNAVAILABLE',
        '首版只支持 Markdown 稿件',
      )
    }
    try {
      const [workspaceRealPath, sourceRealPath] = await Promise.all([
        realpath(workspacePath),
        realpath(resolve(sourcePath)),
      ])
      if (
        sourceRealPath !== workspaceRealPath &&
        !sourceRealPath.startsWith(`${workspaceRealPath}${sep}`)
      ) {
        throw new MediaProjectServiceError(
          'MEDIA_PROJECT_SOURCE_UNAVAILABLE',
          '稿件必须位于当前工作空间内',
        )
      }
      return sourceRealPath
    } catch (error) {
      if (error instanceof MediaProjectServiceError) throw error
      throw new MediaProjectServiceError(
        'MEDIA_PROJECT_SOURCE_UNAVAILABLE',
        '无法读取所选稿件',
        '确认文件仍存在且具有读取权限后重试',
      )
    }
  }

  private async readProject(workspacePath: string, projectId: string): Promise<MediaProject> {
    parseMediaProjectId(projectId)
    const location = await this.locator.locate(workspacePath, projectId)
    if (!location)
      throw new MediaProjectServiceError(
        'MEDIA_PROJECT_NOT_FOUND',
        '视频工程不存在',
        '刷新视频侧栏后重试；工程文件夹可能已被移走或删除',
      )
    try {
      const project = parseMediaProject(
        fromStored(
          JSON.parse(await readFile(location.file, 'utf-8')),
          workspacePath,
          await realpath(workspacePath),
          location,
        ),
      )
      if (project.id !== projectId || project.workspaceRef.path !== workspacePath) {
        throw new Error('工程身份或工作空间不匹配')
      }
      return project
    } catch (error) {
      if (isMissingFileError(error)) {
        throw new MediaProjectServiceError(
          'MEDIA_PROJECT_NOT_FOUND',
          '宣发视频工程不存在',
          '刷新生产侧栏后重试',
        )
      }
      if (error instanceof MediaProjectServiceError) throw error
      throw new MediaProjectServiceError(
        'MEDIA_PROJECT_STORE_INVALID',
        '宣发视频工程不可读取',
        '检查工作空间中的工程定义文件后重试',
      )
    }
  }

  private async locationOf(workspace: string, projectId: string) {
    const location = await this.locator.locate(workspace, projectId)
    return location ? locationInfo(workspace, location) : undefined
  }

  /**
   * The folder a new (or moved) project goes to: the one you chose, or 稿件旁的 `视频/<标题>`
   * (numbered when taken). It must be inside the project and empty or new.
   */
  private async chooseFolder(
    workspace: string,
    folder: string | undefined,
    sourcePath: string,
    title: string,
  ): Promise<string> {
    const workspaceReal = await realpath(workspace)
    const inside = (path: string) => {
      const rel = relative(workspaceReal, path)
      return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
    }
    const isFree = async (path: string) => {
      const entries = await readdir(path).catch((error: unknown) => {
        if (isMissingFileError(error)) return [] as string[]
        throw error
      })
      return entries.filter((name) => !name.startsWith('.')).length === 0
    }
    if (folder) {
      const target = resolve(workspaceReal, ...folder.split('/'))
      if (!inside(target))
        throw new MediaProjectServiceError('MEDIA_PROJECT_INVALID', '保存位置必须在当前项目里')
      if (!(await isFree(target)))
        throw new MediaProjectServiceError(
          'MEDIA_PROJECT_INVALID',
          `「${folder}」里已经有文件，请选一个空文件夹或新文件夹`,
        )
      return join(workspace, relative(workspaceReal, target))
    }
    const sourceDir = await realpath(dirname(sourcePath)).catch(() => workspaceReal)
    const base = inside(sourceDir) || sourceDir === workspaceReal ? sourceDir : workspaceReal
    const name = videoFolderName(title)
    for (let index = 1; index < 100; index++) {
      const target = join(base, '视频', index === 1 ? name : `${name} ${index}`)
      if (await isFree(target)) return join(workspace, relative(workspaceReal, target))
    }
    throw new MediaProjectServiceError(
      'MEDIA_PROJECT_INVALID',
      '找不到可用的视频文件夹名，请手动选择',
    )
  }

  private async writeProject(
    workspacePath: string,
    project: MediaProject,
    known?: MediaProjectLocation,
  ): Promise<string[]> {
    const location = known ?? (await this.locator.locate(workspacePath, project.id))
    if (!location) throw new MediaProjectServiceError('MEDIA_PROJECT_NOT_FOUND', '视频工程不存在')
    const directory = location.directory
    const filePath = location.file
    const tempPath = `${filePath}.${process.pid}.tmp`
    try {
      await mkdir(directory, { recursive: true })
      await writeFile(
        tempPath,
        `${JSON.stringify(
          toStored(project, [workspacePath, await realpath(workspacePath)], location),
          null,
          2,
        )}\n`,
        'utf-8',
      )
      await rename(tempPath, filePath)
      this.locator.remember(workspacePath, project.id, location)
      // Readable projection only; the atomic JSON above is the sole authority.
      if (project.narration) {
        try {
          const scriptDirectory = join(directory, 'script')
          await mkdir(scriptDirectory, { recursive: true })
          const markdownPath = join(scriptDirectory, 'narration.md')
          await writeFile(
            `${markdownPath}.tmp`,
            `# ${project.title}\n\n> 口播版本 ${project.narration.revision} · ${project.narration.confirmedRevision === project.narration.revision ? '已确认' : '待确认'}\n> 可读副本；请在 Studio 编辑正文，外部修改不会自动导入。\n\n${project.narration.segments.map((s) => s.text).join('\n\n')}\n`,
            'utf-8',
          )
          await rename(`${markdownPath}.tmp`, markdownPath)
        } catch {
          console.warn('[MediaProjectService] 口播可读副本写入失败；工程 JSON 已保存')
          return ['工程 JSON 已保存，但口播 Markdown 副本写入失败；修复目录权限后再次保存可重建。']
        }
      }
      return []
    } catch (error) {
      console.error('[MediaProjectService] 工程写入失败:', error)
      throw new MediaProjectServiceError(
        'MEDIA_PROJECT_WRITE_FAILED',
        '宣发视频工程写入失败',
        '确认工作空间可写且磁盘空间充足后重试',
      )
    }
  }

  notifyChanged(workspacePath: string): void {
    for (const listener of this.changeListeners) listener(workspacePath)
  }
}

function toPosix(path: string): string {
  return path.split(sep).join('/')
}

function toSummary(project: MediaProject): MediaProjectSummary {
  return {
    id: project.id,
    title: project.title,
    sourcePath: project.source.path,
    aspectRatio: project.brief.aspectRatio,
    targetDurationSeconds: project.brief.targetDurationSeconds,
    sceneCount: project.scenes.length,
    ...(project.narration
      ? { narrationSegmentCount: project.narration.segments.filter((s) => s.text.trim()).length }
      : {}),
    revision: project.revision,
    updatedAt: project.updatedAt,
  }
}

function extractTitle(markdown: string, sourcePath: string): string {
  const heading = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim()
  return (heading || basename(sourcePath, extname(sourcePath))).slice(0, 120)
}

function createStoryboard(
  markdown: string,
  title: string,
  targetDurationSeconds: number,
): MediaProjectScene[] {
  const desiredCount = Math.max(4, Math.min(8, Math.round(targetDurationSeconds / 6)))
  const sourceSegments = markdownToSegments(markdown)
  const segments = distributeSegments(sourceSegments, desiredCount, title)
  const duration = Math.round((targetDurationSeconds / segments.length) * 10) / 10
  return segments.map((narration, order) => {
    const keywords = extractKeywords(narration, title)
    return {
      id: randomUUID(),
      order,
      durationSeconds: duration,
      narration,
      subtitle: createSceneSubtitle(narration, title, order),
      visualDescription:
        order === 0
          ? `用清晰的开场画面介绍「${title}」`
          : `用产品画面、真实场景或信息图表达：${narration.slice(0, 100)}`,
      searchTerms: keywords,
      generationPrompt: `宣发视频镜头，${keywords.join('，')}，画面简洁，品牌感，避免画面文字`,
      materialKind: 'unassigned',
    }
  })
}

function createSceneSubtitle(narration: string, title: string, order: number): string {
  const source = (order === 0 ? title : narration).replace(/\s+/g, ' ').trim()
  if (source.length <= DEFAULT_SUBTITLE_MAX_CHARACTERS) return source
  const sentence = source
    .split(/(?<=[。！？!?])/u)
    .find((value) => value.trim().length >= 8)
    ?.trim()
  const candidate = sentence || source
  if (candidate.length <= DEFAULT_SUBTITLE_MAX_CHARACTERS) return candidate
  const prefix = candidate.slice(0, DEFAULT_SUBTITLE_MAX_CHARACTERS)
  const punctuation = Math.max(
    prefix.lastIndexOf('，'),
    prefix.lastIndexOf(','),
    prefix.lastIndexOf('；'),
    prefix.lastIndexOf(';'),
    prefix.lastIndexOf('：'),
    prefix.lastIndexOf(':'),
  )
  return `${prefix.slice(0, punctuation >= 12 ? punctuation : DEFAULT_SUBTITLE_MAX_CHARACTERS).trim()}…`
}

function markdownToSegments(markdown: string): string[] {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .split(/\n{2,}|(?<=[。！？!?])\s*/u)
    .map((value) =>
      value
        .replace(/[*_`>#]/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((value) => value.length >= 2)
}

function distributeSegments(source: string[], count: number, title: string): string[] {
  const segments = source.length > 0 ? source : [title]
  if (segments.length >= count) {
    const groups = Array.from({ length: count }, () => [] as string[])
    segments.forEach((segment, index) => {
      groups[Math.min(count - 1, Math.floor((index * count) / segments.length))].push(segment)
    })
    return groups.map((group) => group.join(' ').slice(0, 1200))
  }
  const output = [...segments]
  const fallbacks = [
    `开场提出「${title}」带来的核心价值。`,
    `展示「${title}」解决问题的真实使用场景。`,
    `突出「${title}」最值得记住的产品能力。`,
    `用明确行动号召结束「${title}」的介绍。`,
  ]
  while (output.length < count) output.push(fallbacks[output.length % fallbacks.length])
  return output.slice(0, count)
}

function extractKeywords(text: string, title: string): string[] {
  const latin = text.match(/[A-Za-z][A-Za-z0-9_-]{2,}/g) ?? []
  const chinese = text.match(/[\p{Script=Han}]{2,8}/gu) ?? []
  return Array.from(new Set([title, ...latin, ...chinese])).slice(0, 5)
}

function isMissingFileError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
}

function toFailure(error: unknown): MediaProjectFailure {
  if (error instanceof MediaProjectServiceError) {
    return { code: error.code, message: error.message, recovery: error.recovery }
  }
  console.error('[MediaProjectService] 未分类错误:', error)
  return {
    code: 'MEDIA_PROJECT_STORE_INVALID',
    message: '宣发视频工程操作失败',
    recovery: '查看诊断信息并重试',
  }
}
