import { createVoiceover, type VideoVoiceFactory } from './video-voiceover'
import { constants } from 'node:fs'
import { open, stat, realpath } from 'node:fs/promises'
import { extname } from 'node:path'
import { mediaMimeTypeForExtension, isVideoFileExtension } from '../../shared/file-types'
import { projectMedia } from '../fs/media-streams'
import type { BrowserWindow } from 'electron'
import {
  mediaProjectsIpcContracts as mediaProjectsIpc,
  mediaProjectsIpcEvents,
} from '../../shared/media-production/media-project-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { MediaProjectService } from './media-project-service'
import type { StoryboardProposalService } from './storyboard-proposal-service'
import type { MediaAssetService } from './media-asset-service'
import type { MediaImageGenerationService } from './media-image-generation-service'
import type { MediaSearchService } from './media-search-service'

export function registerMediaProjectIpc(
  service: MediaProjectService,
  trustedRendererGuard: TrustedRendererGuard,
  mainWindow?: BrowserWindow,
  proposalService?: StoryboardProposalService,
  assetService?: MediaAssetService,
  imageGenerationService?: MediaImageGenerationService,
  searchService?: MediaSearchService,
  voiceFactory?: VideoVoiceFactory,
): () => void {
  let voicing = false
  registerTrustedIpcContract(
    mediaProjectsIpc.voiceover,
    trustedRendererGuard,
    async (_event, input) => {
      if (!voiceFactory || !assetService || voicing)
        return {
          success: false as const,
          error: {
            code: 'MEDIA_PROJECT_INVALID' as const,
            message: voicing ? '正在合成旁白，请稍后再试' : '本地配音尚未就绪',
          },
        }
      voicing = true
      try {
        return await createVoiceover(service, assetService, input, voiceFactory)
      } catch (error) {
        return {
          success: false as const,
          error: {
            code: 'MEDIA_PROJECT_INVALID' as const,
            message: error instanceof Error ? error.message : '本地配音失败',
          },
        }
      } finally {
        voicing = false
      }
    },
  )
  const wc = mainWindow?.webContents
  const owner = wc?.id
  const close = () => {
    if (owner !== undefined) projectMedia.close(owner)
  }
  wc?.on('destroyed', close)
  wc?.on('render-process-gone', close)
  wc?.on('did-start-navigation', close)
  registerTrustedIpcContract(
    mediaProjectsIpc.preview,
    trustedRendererGuard,
    async (event, input) => {
      if (!wc || event.sender !== wc || owner === undefined) return null
      if (input.action === 'close') {
        projectMedia.close(owner, input.id)
        return null
      }
      const result = await service.get(input.workspacePath, input.projectId)
      if (!result.success || result.missingAssetIds?.includes(input.assetId)) return null
      const asset = result.project.assets?.find((a) => a.id === input.assetId)
      if (
        !asset ||
        asset.kind !== 'video' ||
        !isVideoFileExtension(extname(asset.path).toLowerCase())
      )
        return null
      const mime = mediaMimeTypeForExtension(extname(asset.path).toLowerCase())
      if (!mime || !mime.startsWith('video/')) return null
      const path = await realpath(asset.path)
      const before = await stat(path)
      if (!before.isFile() || before.size !== asset.sizeBytes || wc.isDestroyed()) return null
      return projectMedia.open(
        input.projectId,
        owner,
        before.size,
        mime,
        async ({ offset, length }) => {
          const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
          try {
            const now = await handle.stat()
            if (
              before.dev !== now.dev ||
              before.ino !== now.ino ||
              before.size !== now.size ||
              before.mtimeMs !== now.mtimeMs
            )
              throw Error('视频已变化，请重新打开')
            const chunk = Buffer.alloc(length)
            const { bytesRead } = await handle.read(chunk, 0, length, offset)
            if (!bytesRead) throw Error('视频读取中断')
            return chunk.subarray(0, bytesRead)
          } finally {
            await handle.close()
          }
        },
      )
    },
  )
  registerTrustedIpcContract(
    mediaProjectsIpc.generateNarration,
    trustedRendererGuard,
    (_event, input) =>
      service.generateNarration(input, async (project, mode) => {
        if (!proposalService) throw new Error('Agent unavailable')
        return proposalService.proposeNarration(project, mode)
      }),
  )
  registerTrustedIpcContract(mediaProjectsIpc.list, trustedRendererGuard, (_event, workspacePath) =>
    service.list(workspacePath),
  )
  registerTrustedIpcContract(
    mediaProjectsIpc.get,
    trustedRendererGuard,
    (_event, workspacePath, projectId) => service.get(workspacePath, projectId),
  )
  registerTrustedIpcContract(mediaProjectsIpc.create, trustedRendererGuard, (_event, input) =>
    service.create(input),
  )
  registerTrustedIpcContract(
    mediaProjectsIpc.moveToWorkspace,
    trustedRendererGuard,
    (_event, input) => service.moveToWorkspace(input),
  )
  registerTrustedIpcContract(mediaProjectsIpc.save, trustedRendererGuard, (_event, input) =>
    service.save(input),
  )
  registerTrustedIpcContract(
    mediaProjectsIpc.proposeStoryboard,
    trustedRendererGuard,
    (_event, input) => {
      if (!proposalService) {
        return Promise.resolve({
          success: false as const,
          error: {
            code: 'MEDIA_PROJECT_AGENT_UNAVAILABLE' as const,
            message: '智能分镜服务尚未就绪',
            recovery: '检查 Agent Runtime 后重试',
          },
        })
      }
      return proposalService.propose(input.project)
    },
  )
  registerTrustedIpcContract(mediaProjectsIpc.importAsset, trustedRendererGuard, (_event, input) =>
    assetService
      ? assetService.importAsset(input)
      : Promise.resolve({
          success: false as const,
          error: {
            code: 'MEDIA_PROJECT_ASSET_IMPORT_FAILED' as const,
            message: '素材服务尚未就绪',
            recovery: '重启 Studio 后重试',
          },
        }),
  )
  registerTrustedIpcContract(mediaProjectsIpc.getImageProviders, trustedRendererGuard, () =>
    Promise.resolve(
      imageGenerationService?.getProviders() ?? {
        success: false as const,
        providers: [],
        error: {
          code: 'MEDIA_PROJECT_IMAGE_PROVIDER_UNAVAILABLE' as const,
          message: '图片生成服务尚未就绪',
        },
      },
    ),
  )
  registerTrustedIpcContract(
    mediaProjectsIpc.generateSceneImage,
    trustedRendererGuard,
    (_event, input) =>
      imageGenerationService?.generate(input) ??
      Promise.resolve({
        success: false as const,
        error: {
          code: 'MEDIA_PROJECT_IMAGE_PROVIDER_UNAVAILABLE' as const,
          message: '图片生成服务尚未就绪',
        },
      }),
  )
  registerTrustedIpcContract(
    mediaProjectsIpc.searchAssets,
    trustedRendererGuard,
    (_event, input) =>
      searchService?.search(input) ??
      Promise.resolve({
        success: false as const,
        provider: 'pexels' as const,
        configured: false,
        candidates: [],
        error: {
          code: 'MEDIA_PROJECT_SEARCH_PROVIDER_UNAVAILABLE' as const,
          message: '素材搜索服务尚未就绪',
        },
      }),
  )
  registerTrustedIpcContract(
    mediaProjectsIpc.addSearchCandidate,
    trustedRendererGuard,
    (_event, input) =>
      searchService?.addCandidate(input) ??
      Promise.resolve({
        success: false as const,
        error: {
          code: 'MEDIA_PROJECT_SEARCH_PROVIDER_UNAVAILABLE' as const,
          message: '素材搜索服务尚未就绪',
        },
      }),
  )
  if (!mainWindow) return () => undefined
  const unsubscribe = service.onChanged((workspacePath) => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send(mediaProjectsIpcEvents.changed, workspacePath)
    }
  })
  return () => {
    unsubscribe()
    close()
    wc?.off('destroyed', close)
    wc?.off('render-process-gone', close)
    wc?.off('did-start-navigation', close)
  }
}
