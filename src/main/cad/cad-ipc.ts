import type { DesignRequest } from '../../shared/ipc/cad'
import type { ProjectFiles } from '../fs/project-files'
import { sameWorkspaceIdentity } from '../../shared/workspace-ref'

import { cadIpcContracts } from '../../shared/ipc/workbench-contract'
import { realpath } from 'node:fs/promises'
import type { CadConversionService } from './cad-conversion-service'
import type { FileService } from '../fs/file-service'
import { PartService } from './part/service'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'

export function registerCadIpc(
  cadConversionService: CadConversionService | (() => CadConversionService | null),
  fileService: FileService,
  trustedRendererGuard: TrustedRendererGuard,
): void {
  const getService = (): CadConversionService => {
    const service =
      typeof cadConversionService === 'function' ? cadConversionService() : cadConversionService
    if (!service) throw new Error('CAD 转换能力当前不可用，请查看 Agent 能力状态')
    return service
  }

  const observedRenderers = new Set<number>()
  const observeRenderer = (event: Electron.IpcMainInvokeEvent): void => {
    const rendererId = event.sender.id
    if (observedRenderers.has(rendererId)) return
    observedRenderers.add(rendererId)
    event.sender.once('destroyed', () => {
      observedRenderers.delete(rendererId)
      const service =
        typeof cadConversionService === 'function' ? cadConversionService() : cadConversionService
      service?.releasePreviewGrantsForRenderer(rendererId)
    })
  }

  const withAuthorizedSource = async <T>(
    event: Electron.IpcMainInvokeEvent,
    requestedSourcePath: string,
    operation: (input: {
      requestedSourcePath: string
      canonicalSourcePath: string
      workspaceRoot: string
    }) => Promise<T>,
  ): Promise<T> => {
    observeRenderer(event)
    return fileService.withAccess({ rendererId: event.sender.id }, async () => {
      const workspaceRoot = fileService.getCurrentAccessRoot()
      if (!workspaceRoot) {
        throw new Error('OUTSIDE_WORKSPACE: CAD 文件必须属于当前本地工作空间')
      }
      const safeSourcePath = await fileService.assertReadableFile(requestedSourcePath)
      const [canonicalSourcePath, canonicalWorkspaceRoot] = await Promise.all([
        realpath(safeSourcePath),
        realpath(workspaceRoot),
      ])
      return operation({
        requestedSourcePath: safeSourcePath,
        canonicalSourcePath,
        workspaceRoot: canonicalWorkspaceRoot,
      })
    })
  }

  registerTrustedIpcContract(cadIpcContracts.getBackendStatus, trustedRendererGuard, () =>
    getService().getBackendStatus(),
  )
  registerTrustedIpcContract(
    cadIpcContracts.getModelSupport,
    trustedRendererGuard,
    (event, inputPath) =>
      withAuthorizedSource(event, inputPath, ({ canonicalSourcePath }) =>
        getService().getModelSupport(canonicalSourcePath),
      ),
  )
  registerTrustedIpcContract(
    cadIpcContracts.inspectModel,
    trustedRendererGuard,
    (event, inputPath) =>
      withAuthorizedSource(event, inputPath, ({ canonicalSourcePath }) =>
        getService().inspectModel(canonicalSourcePath),
      ),
  )
  registerTrustedIpcContract(cadIpcContracts.getCacheStatus, trustedRendererGuard, () =>
    getService().getCacheStatus(),
  )
  registerTrustedIpcContract(cadIpcContracts.clearCache, trustedRendererGuard, () =>
    getService().clearCache(),
  )
  registerTrustedIpcContract(cadIpcContracts.convertModel, trustedRendererGuard, (event, request) =>
    withAuthorizedSource(event, request.inputPath, async (source) => {
      const result = await getService().convertModel({
        ...request,
        inputPath: source.canonicalSourcePath,
      })
      return getService().createPreviewGrant(result, {
        rendererId: event.sender.id,
        ...source,
      })
    }),
  )
  registerTrustedIpcContract(
    cadIpcContracts.readPreview,
    trustedRendererGuard,
    (event, previewRef) => {
      observeRenderer(event)
      return fileService.withAccess({ rendererId: event.sender.id }, async () => {
        const workspaceRoot = fileService.getCurrentAccessRoot()
        if (!workspaceRoot) {
          throw new Error('OUTSIDE_WORKSPACE: CAD 预览必须属于当前本地工作空间')
        }
        return getService().readPreview(previewRef, {
          rendererId: event.sender.id,
          workspaceRoot: await realpath(workspaceRoot),
          authorizeSource: async (requestedSourcePath) =>
            realpath(await fileService.assertReadableFile(requestedSourcePath)),
        })
      })
    },
  )

  const parts = new PartService(fileService)
  const inWorkspace = <T>(
    event: Electron.IpcMainInvokeEvent,
    operation: (workspaceRoot: string) => Promise<T>,
  ): Promise<T> =>
    fileService.withAccess({ rendererId: event.sender.id }, async () => {
      const workspaceRoot = fileService.getCurrentAccessRoot()
      if (!workspaceRoot) throw new Error('OUTSIDE_WORKSPACE: 零件必须属于当前本地工作空间')
      return operation(workspaceRoot)
    })
  registerTrustedIpcContract(cadIpcContracts.listParts, trustedRendererGuard, (event) =>
    inWorkspace(event, async (root) =>
      (await parts.listParts(root)).map(({ dir, manifest }) => ({
        dir,
        name: manifest.name,
        currentVersionId: manifest.currentVersionId,
      })),
    ),
  )
  registerTrustedIpcContract(cadIpcContracts.getPart, trustedRendererGuard, (event, partDir) =>
    inWorkspace(event, () => parts.getPart(partDir)),
  )
  registerTrustedIpcContract(
    cadIpcContracts.setPartCurrentVersion,
    trustedRendererGuard,
    (event, partDir, versionId) =>
      inWorkspace(event, () => parts.setCurrentVersion(partDir, versionId)),
  )
  registerTrustedIpcContract(cadIpcContracts.createPart, trustedRendererGuard, (event, name) =>
    inWorkspace(event, (root) => parts.createPart({ workspaceRoot: root, name })),
  )
  registerTrustedIpcContract(cadIpcContracts.listLegacyPartGroups, trustedRendererGuard, (event) =>
    inWorkspace(event, (root) => parts.listLegacyGroups(root)),
  )
  registerTrustedIpcContract(
    cadIpcContracts.adoptLegacyPartGroup,
    trustedRendererGuard,
    (event, rootId, name) =>
      inWorkspace(event, (root) => parts.adoptLegacyGroup({ workspaceRoot: root, rootId, name })),
  )
}

export function cadProjectSource(
  projects: ProjectFiles,
  request: Extract<DesignRequest, { ref: unknown }>,
) {
  const active = projects.options?.activation?.()
  if (
    !active ||
    active.generation !== request.generation ||
    !sameWorkspaceIdentity(active.ref, request.ref)
  )
    throw Error('操作目标与当前项目不一致，请刷新')
  return projects.open(request.ref)
}
