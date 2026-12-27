import { articlePublishingIpcContracts } from '../../shared/article-publishing/article-publishing-contract'
import type { WebAffairOperationResult } from '../../shared/web-affairs/web-affair-types'
import type { WorkspaceRef } from '../../shared/workspace-ref'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import type { ArticlePublishingService } from './article-publishing-service'

export function registerArticlePublishingIpc(
  getService: () => ArticlePublishingService | null,
  getWorkspaceStateService: () => WorkspaceStateService | null,
  trustedRendererGuard: TrustedRendererGuard,
): void {
  registerTrustedIpcContract(
    articlePublishingIpcContracts.verifyPublishedResult,
    trustedRendererGuard,
    async (_event, input) => {
      const resolved = await resolveWorkspaceId(input.workspaceRef, getWorkspaceStateService())
      const service = getService()
      return resolved.success && service
        ? service.verifyPublishedResult(input, resolved.data)
        : resolved.success
          ? unavailable()
          : resolved
    },
  )
  registerTrustedIpcContract(
    articlePublishingIpcContracts.inspectManuscript,
    trustedRendererGuard,
    async (_event, input) => {
      const resolved = await resolveWorkspaceId(
        input.workspaceRef,
        getWorkspaceStateService(),
        true,
      )
      if (!resolved.success) return resolved
      const service = getService()
      return service ? service.inspectManuscript(input, resolved.data) : unavailable()
    },
  )
  registerTrustedIpcContract(
    articlePublishingIpcContracts.inspectSource,
    trustedRendererGuard,
    async (_event, input) => {
      const service = getService()
      if (!service) return unavailable()
      if (!input.submission) return service.inspectSource(input)
      const resolved = await resolveWorkspaceId(
        input.workspaceRef,
        getWorkspaceStateService(),
        true,
      )
      return resolved.success ? service.inspectSource(input, resolved.data) : resolved
    },
  )
  registerTrustedIpcContract(
    articlePublishingIpcContracts.createTask,
    trustedRendererGuard,
    async (_event, input) => {
      const resolved = await resolveWorkspaceId(
        input.workspaceRef,
        getWorkspaceStateService(),
        !!input.submission,
      )
      const service = getService()
      return resolved.success && service
        ? service.createTask(input, resolved.data)
        : resolved.success
          ? unavailable()
          : resolved
    },
  )
  registerTrustedIpcContract(
    articlePublishingIpcContracts.startTask,
    trustedRendererGuard,
    async (_event, input) => {
      const resolved = await resolveWorkspaceId(input.workspaceRef, getWorkspaceStateService())
      const service = getService()
      return resolved.success && service
        ? service.startTask(input, resolved.data)
        : resolved.success
          ? unavailable()
          : resolved
    },
  )
  registerTrustedIpcContract(
    articlePublishingIpcContracts.checkRuntime,
    trustedRendererGuard,
    async (_event, input) => {
      const resolved = await resolveWorkspaceId(input.workspaceRef, getWorkspaceStateService())
      const service = getService()
      return resolved.success && service
        ? service.checkRuntime(input, resolved.data)
        : resolved.success
          ? unavailable()
          : resolved
    },
  )
  registerTrustedIpcContract(
    articlePublishingIpcContracts.continueRuntime,
    trustedRendererGuard,
    async (_event, input) => {
      const resolved = await resolveWorkspaceId(input.workspaceRef, getWorkspaceStateService())
      const service = getService()
      return resolved.success && service
        ? service.continueRuntime(input, resolved.data)
        : resolved.success
          ? unavailable()
          : resolved
    },
  )
  registerTrustedIpcContract(
    articlePublishingIpcContracts.terminateRuntime,
    trustedRendererGuard,
    async (_event, input) => {
      const resolved = await resolveWorkspaceId(input.workspaceRef, getWorkspaceStateService())
      const service = getService()
      return resolved.success && service
        ? service.terminateRuntime(input, resolved.data)
        : resolved.success
          ? unavailable()
          : resolved
    },
  )
  registerTrustedIpcContract(
    articlePublishingIpcContracts.reduceTags,
    trustedRendererGuard,
    async (_event, input) => {
      const resolved = await resolveWorkspaceId(input.workspaceRef, getWorkspaceStateService())
      const service = getService()
      return resolved.success && service
        ? service.reduceTags(input, resolved.data)
        : resolved.success
          ? unavailable()
          : resolved
    },
  )
  registerTrustedIpcContract(
    articlePublishingIpcContracts.resolveAsset,
    trustedRendererGuard,
    async (_event, input) => {
      const resolved = await resolveWorkspaceId(input.workspaceRef, getWorkspaceStateService())
      const service = getService()
      return resolved.success && service
        ? service.resolveAsset(input, resolved.data)
        : resolved.success
          ? unavailable()
          : resolved
    },
  )
}

async function resolveWorkspaceId(
  workspaceRef: WorkspaceRef,
  workspaceStateService: WorkspaceStateService | null,
  requireActive = false,
): Promise<WebAffairOperationResult<string>> {
  if (workspaceRef.kind !== 'local' || !workspaceStateService) return workspaceRequired()
  try {
    if (
      requireActive &&
      workspaceStateService.getActiveLocalWorkspace().workspacePath !== workspaceRef.path
    )
      return workspaceRequired()
    const workspaceId = await workspaceStateService.getLocalProjectId(workspaceRef.path)
    return workspaceId ? { success: true, data: workspaceId } : workspaceRequired()
  } catch {
    return workspaceRequired()
  }
}

function workspaceRequired<T>(): WebAffairOperationResult<T> {
  return {
    success: false,
    error: { code: 'WORKSPACE_REQUIRED', message: '请先打开一个可写的本地工作空间' },
  }
}

function unavailable<T>(): WebAffairOperationResult<T> {
  return {
    success: false,
    error: { code: 'SERVICE_UNAVAILABLE', message: '文章发布服务当前不可用' },
  }
}
