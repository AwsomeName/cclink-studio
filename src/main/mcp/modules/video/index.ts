import {
  assertVideoWriteTargets,
  assertCutCaptions,
  RecordingTools,
  recordingTools,
} from './recording-tools'
import { platformAspectRatio, trimClip } from '../../../../shared/media-production/video-creation'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { FileService } from '../../../fs/file-service'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type { MediaProjectScene } from '../../../../shared/media-production/media-project-types'
import type { MediaAssetService } from '../../../media-production/media-asset-service'
import { VIDEO_PROJECT_FILE } from '../../../media-production/media-project-location'
import type { MediaProjectService } from '../../../media-production/media-project-service'
import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionPolicy,
  ToolModule,
} from '../../../agent-core/tools/types'

/**
 * AI 视频短工作（W5b, ADR 0035）: the Agent changes a video project's storyboard only through this
 * tool, so every change goes through MediaProjectService (revision check, asset copy into 素材/).
 * In a short work the write policy limits `projectDir` to the task's writable project folder.
 */
export const VIDEO_UPDATE_STORYBOARD_TOOL = 'video_update_storyboard'

const MAX_SCENES = 30

const TOOLS: ToolDefinition[] = [
  ...recordingTools,
  {
    name: VIDEO_UPDATE_STORYBOARD_TOOL,
    description: `修改一个视频工程的分镜（不调用任何付费生成）。先用 Read 读 <projectDir>/${VIDEO_PROJECT_FILE} 了解现有镜头（scenes[].id、durationSeconds、narration、subtitle、visualDescription、assetId）。每个 scenes 项按 sceneId 修改一个已有镜头，只写要改的字段；assetPath 是项目内的本地图片或视频，新视频工程引用项目内素材。带 clip 的视频可修改 startSeconds（原片入点）和 durationSeconds，锁定片段不可修改。加工录屏可提供 ranges 以多个按原片时间排列的片段替代一个镜头，保留操作前后过程。实录的 subtitle 仅修改片段开头，保留原片定时字幕。新增或更改数字字幕请用 video_propose_cut。只依据可核验的画面写字幕，不能确认时保留原文。保存后在 Studio 预览。`,
    inputSchema: {
      type: 'object',
      properties: {
        projectDir: {
          type: 'string',
          description: `视频工程文件夹（含 ${VIDEO_PROJECT_FILE}），绝对路径或相对项目根`,
        },
        brief: { type: 'string', description: '这一轮改了什么，一句话' },
        scenes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              sceneId: { type: 'string' },
              durationSeconds: {
                type: 'number',
                description: '剪辑片段不超过原片，旧版分镜 1–60 秒',
              },
              ranges: {
                type: 'array',
                description:
                  '仅实录。传入要保留的片段，使用原片起止秒数，每段可附字幕。和其他修改分开使用。',
                items: {
                  type: 'object',
                  properties: {
                    start: { type: 'number' },
                    end: { type: 'number' },
                    subtitle: { type: 'string' },
                  },
                  required: ['start', 'end'],
                },
              },
              startSeconds: { type: 'number', description: '原片入点，秒' },
              narration: { type: 'string' },
              subtitle: { type: 'string' },
              visualDescription: { type: 'string' },
              assetPath: { type: 'string', description: '项目内的图片或视频文件' },
            },
            required: ['sceneId'],
          },
        },
      },
      required: ['projectDir', 'brief', 'scenes'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
]

const rangesSchema = z
  .array(
    z
      .object({
        start: z.number().min(0).max(86400),
        end: z.number().positive().max(86400),
        subtitle: z.string().max(1000).optional(),
      })
      .strict(),
  )
  .min(1)
  .max(100)
interface ScenePatch {
  ranges?: z.infer<typeof rangesSchema>
  sceneId: string
  startSeconds?: number
  durationSeconds?: number
  narration?: string
  subtitle?: string
  visualDescription?: string
  assetPath?: string
}

function text(value: unknown, key: string, max: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > max)
    throw new Error(`${key} 必须是不超过 ${max} 字的文本`)
  return value
}

function parsePatches(value: unknown): ScenePatch[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SCENES)
    throw new Error(`scenes 必须是 1–${MAX_SCENES} 个镜头修改`)
  return value.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error(`scenes[${index}] 无效`)
    const raw = item as Record<string, unknown>
    if (typeof raw.sceneId !== 'string' || !raw.sceneId)
      throw new Error(`scenes[${index}].sceneId 缺失`)
    const start = raw.startSeconds
    if (
      start !== undefined &&
      (typeof start !== 'number' || !Number.isFinite(start) || start < 0 || start > 86400)
    )
      throw new Error('原片入点无效')
    const duration = raw.durationSeconds
    if (
      duration !== undefined &&
      (typeof duration !== 'number' ||
        !Number.isFinite(duration) ||
        duration < 0.1 ||
        duration > 86400)
    )
      throw new Error(`scenes[${index}].durationSeconds 必须在 0.1–86400 秒之间`)
    return {
      sceneId: raw.sceneId,
      ...(raw.ranges === undefined ? {} : { ranges: rangesSchema.parse(raw.ranges) }),
      ...(start !== undefined ? { startSeconds: start } : {}),
      ...(duration !== undefined ? { durationSeconds: Math.round(duration * 10) / 10 } : {}),
      ...(raw.narration !== undefined ? { narration: text(raw.narration, 'narration', 600) } : {}),
      ...(raw.subtitle !== undefined ? { subtitle: text(raw.subtitle, 'subtitle', 120) } : {}),
      ...(raw.visualDescription !== undefined
        ? { visualDescription: text(raw.visualDescription, 'visualDescription', 600) }
        : {}),
      ...(raw.assetPath !== undefined ? { assetPath: text(raw.assetPath, 'assetPath', 4096) } : {}),
    }
  })
}

export class VideoToolModule implements ToolModule {
  readonly name = 'video'
  readonly tools = TOOLS

  private readonly recordings: RecordingTools
  constructor(
    private readonly projects: MediaProjectService,
    private readonly assets: MediaAssetService,
    private readonly files: FileService,
  ) {
    this.recordings = new RecordingTools(projects, files)
  }

  getExecutionPolicy(toolName: string): ToolExecutionPolicy | null {
    if (toolName === 'video_propose_cut')
      return {
        requireConfirmation: true,
        riskLevel: 'write',
        allowAlways: true,
        reason: '保存新剪辑版本，保留上一版和锁定片段。',
      }
    if (toolName === 'video_extract_frames')
      return {
        requireConfirmation: true,
        riskLevel: 'read',
        allowAlways: true,
        reason: '提取所选录屏画面给当前 Agent，可能包含对话与项目内容。',
      }
    if (toolName !== VIDEO_UPDATE_STORYBOARD_TOOL) return null
    return {
      requireConfirmation: true,
      riskLevel: 'write',
      allowAlways: true,
      reason: '将修改视频工程的分镜并保存；项目内素材按工程规则引用或归档。不调用付费生成。',
    }
  }

  async execute(
    toolName: string,
    params: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<unknown> {
    if (!TOOLS.some((t) => t.name === toolName)) throw new Error(`未知工具：${toolName}`)
    if (context?.trustedWorkspace?.kind !== 'local')
      throw new Error('LOCAL_WORKSPACE_REQUIRED: 只能修改当前本地项目里的视频工程')
    const root = context.trustedWorkspace.rootPath
    return this.files.withAccess(
      { trustedWorkspace: context.trustedWorkspace, ownerDeskFiles: context.ownerDeskFiles },
      () =>
        toolName === VIDEO_UPDATE_STORYBOARD_TOOL
          ? this.updateStoryboard(params, root, !!context.ownerDeskFiles, context.conversationId)
          : this.recordings.execute(toolName, params, root, context),
    )
  }

  private async updateStoryboard(
    params: Record<string, unknown>,
    root: string,
    desk: boolean,
    conversationId?: string,
  ) {
    const requested = text(params.projectDir, 'projectDir', 4096)
    const brief = text(params.brief, 'brief', 300)?.trim()
    if (!requested || !brief) throw new Error('需要 projectDir 和 brief')
    const patches = parsePatches(params.scenes)
    const directory = isAbsolute(requested) ? resolve(requested) : resolve(root, requested)
    const descriptor = join(directory, VIDEO_PROJECT_FILE)
    if (desk) await this.files.assertWritableTarget(descriptor)
    let projectId: string
    try {
      projectId = (
        JSON.parse(await readFile(descriptor, 'utf-8')) as {
          id: string
        }
      ).id
    } catch {
      throw new Error(`「${requested}」不是视频工程文件夹（没有可读的 ${VIDEO_PROJECT_FILE}）`)
    }
    if (desk) await assertVideoWriteTargets(this.files, this.projects, root, projectId, descriptor)
    const current = await this.projects.get(root, projectId)
    if (!current.success) throw new Error(current.error.message)
    const project = current.project
    const scenes = project.scenes.map((scene) => ({ ...scene }))
    const assets = [...(project.assets ?? [])]
    const changes: string[] = []
    const replacedSceneIds = new Map<string, string[]>()
    for (const patch of patches) {
      const scene = scenes.find((item) => item.id === patch.sceneId)
      if (!scene)
        throw new Error(`没有镜头 ${patch.sceneId}；先读 ${VIDEO_PROJECT_FILE} 取得 scenes[].id`)
      const label = `镜头 ${scenes.indexOf(scene) + 1}`
      if (scene.clip?.locked) throw new Error(label + '已锁定，不能修改')
      const footage = project.video?.kind === 'footage'
      const openingSubtitle = (start: number, text: string | undefined) => {
        const subtitle = text ?? scene.subtitle
        if (
          footage &&
          /\d/.test(subtitle) &&
          (subtitle !== scene.subtitle || start !== scene.clip?.start)
        )
          throw Error('请用 video_propose_cut 将数字字幕绑定到已核对的原片画面')
        return subtitle
      }
      if (patch.ranges) {
        const limit = project.video?.sourceSeconds
        const original = assets.find((item) => item.path === project.source.path)
        if (
          !scene.clip ||
          !original ||
          scene.assetId !== original.id ||
          !limit ||
          Object.keys(patch).length !== 2
        )
          throw new Error('只能对实录原片单独设置保留区间')
        let previousEnd = 0
        const replacements = patch.ranges.map((range, i) => {
          const start = Math.round(range.start * 10) / 10,
            end = Math.round(range.end * 10) / 10
          if (start < previousEnd || end <= start || end > limit)
            throw new Error('保留区间须按顺序排列，不可重叠或超出原片')
          previousEnd = end
          return {
            ...scene,
            id: i ? randomUUID() : scene.id,
            clip: trimClip(scene.clip!, start, end),
            durationSeconds: Math.round((end - start) * 10) / 10,
            subtitle: openingSubtitle(start, range.subtitle),
          }
        })
        if (scenes.length - 1 + replacements.length > 100)
          throw new Error('剪辑版本最多 100 个片段')
        scenes.splice(scenes.indexOf(scene), 1, ...replacements)
        replacedSceneIds.set(
          scene.id,
          replacements.map((item) => item.id),
        )
        changes.push(label + '保留 ' + replacements.length + ' 个区间')
        continue
      }
      if (
        !scene.clip &&
        patch.durationSeconds !== undefined &&
        (patch.durationSeconds < 1 || patch.durationSeconds > 60)
      )
        throw new Error('旧版分镜时长范围为 1–60 秒')
      const before = { ...scene }
      if (patch.subtitle !== undefined || patch.startSeconds !== undefined)
        scene.subtitle = openingSubtitle(
          patch.startSeconds ?? scene.clip?.start ?? 0,
          patch.subtitle,
        )
      if (patch.startSeconds !== undefined && !scene.clip) throw new Error('此工程不支持原片入点')
      if (patch.durationSeconds !== undefined) scene.durationSeconds = patch.durationSeconds
      if (patch.narration !== undefined) scene.narration = patch.narration
      if (scene.clip && (patch.startSeconds !== undefined || patch.durationSeconds !== undefined)) {
        const start = patch.startSeconds ?? scene.clip.start
        scene.clip = trimClip(scene.clip, start, start + scene.durationSeconds)
      }
      if (scene.clip && !footage && patch.subtitle !== undefined)
        scene.clip = { ...scene.clip, cues: [] }
      if (patch.visualDescription !== undefined) scene.visualDescription = patch.visualDescription
      if (patch.assetPath) {
        const source = isAbsolute(patch.assetPath)
          ? patch.assetPath
          : resolve(root, patch.assetPath)
        if (desk) await this.files.assertReadableFile(source)
        if (!(await stat(source).catch(() => null))?.isFile())
          throw new Error(`素材不存在：${patch.assetPath}`)
        const imported = await this.assets.importAsset({
          workspacePath: root,
          projectId,
          sourcePath: source,
          ...(project.video ? { storage: 'auto' as const } : {}),
        })
        if (!imported.success) throw new Error(imported.error.message)
        if (!assets.some((asset) => asset.id === imported.asset.id)) assets.push(imported.asset)
        if (scene.clip && scene.assetId !== imported.asset.id)
          scene.clip = { ...scene.clip, cues: [] }
        scene.assetId = imported.asset.id
        scene.materialKind = 'workspace'
      }
      changes.push(`${label}：${describe(before, scene)}`)
    }
    if (project.video?.kind === 'footage')
      assertCutCaptions(project, scenes, project.video.readings ?? [])
    const updatedOutline =
      project.video?.outline && replacedSceneIds.size > 0
        ? {
            ...project.video.outline,
            chapters: project.video.outline.chapters.map((chapter) => ({
              ...chapter,
              sceneIds: (chapter.sceneIds ?? []).flatMap((id) => replacedSceneIds.get(id) ?? [id]),
            })),
          }
        : project.video?.outline
    const headPlatform = project.video?.platforms[0] ?? project.brief.platform
    const saved = await this.projects.save(
      {
        workspacePath: root,
        expectedRevision: project.revision,
        project: {
          ...project,
          scenes: scenes.map((scene, order) => ({ ...scene, order })),
          assets,
          ...(project.video
            ? {
                video: {
                  ...project.video,
                  ...(updatedOutline ? { outline: updatedOutline } : {}),
                },
                versions: [
                  ...(project.versions ?? []),
                  {
                    id: randomUUID(),
                    label: '修改前 · ' + brief.slice(0, 200),
                    platform: headPlatform,
                    aspectRatio: platformAspectRatio(headPlatform),
                    createdAt: Date.now(),
                    scenes: project.scenes,
                    settings: project.video,
                  },
                ].slice(-20),
              }
            : {}),
        },
      },
      conversationId,
    )
    if (!saved.success) throw new Error(saved.error.message)
    return {
      success: true,
      projectId,
      revision: saved.project.revision,
      brief,
      changes,
      totalSeconds: saved.project.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0),
      note: project.video
        ? '已保留修改前版本，请在 Studio 预览和导出。'
        : '分镜已保存。Studio 会在这一轮结束后渲染成片，用户可在视频创作任务中查看成片并确认。',
    }
  }
}

function describe(before: MediaProjectScene, after: MediaProjectScene): string {
  const parts: string[] = []
  if (before.clip?.start !== after.clip?.start)
    parts.push('原片入点改为 ' + after.clip?.start + ' 秒')
  if (before.durationSeconds !== after.durationSeconds)
    parts.push(`时长 ${before.durationSeconds} → ${after.durationSeconds} 秒`)
  if (before.subtitle !== after.subtitle) parts.push(`字幕改为「${after.subtitle}」`)
  if (before.narration !== after.narration) parts.push('口播已改')
  if (before.visualDescription !== after.visualDescription) parts.push('画面说明已改')
  if (before.assetId !== after.assetId) parts.push('换了素材')
  return parts.join('，') || '没有变化'
}
