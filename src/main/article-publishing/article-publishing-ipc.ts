import { articlePublishingIpcContracts } from '../../shared/article-publishing/article-publishing-contract'
import type { WebAffairOperationResult } from '../../shared/web-affairs/web-affair-types'
import type { WorkspaceRef } from '../../shared/workspace-ref'
import type { IpcInvokeContract } from '../../shared/ipc/contract'
import {
  captureForegroundWorkspace,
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
  // Bind every renderer command to the activation that received it, including A → B → A.
  function register<Input extends { workspaceRef: WorkspaceRef }, Output>(
    contract: IpcInvokeContract<[Input], WebAffairOperationResult<Output>>,
    invoke: (
      service: ArticlePublishingService,
      input: Input,
      id: string,
      current: () => boolean,
    ) => Promise<WebAffairOperationResult<Output>>,
  ) {
    registerTrustedIpcContract(contract, trustedRendererGuard, async (event, input) => {
      const active = captureForegroundWorkspace(trustedRendererGuard, event)
      const current = () => active(input.workspaceRef)
      const workspace = getWorkspaceStateService()
      const service = getService()
      if (!service) return unavailable<Output>()
      if (!workspace || input.workspaceRef.kind !== 'local' || !current())
        return workspaceRequired<Output>()
      const id = await workspace.getLocalProjectId(input.workspaceRef.path).catch(() => null)
      if (!id || !current()) return workspaceRequired<Output>()
      const result = await invoke(service, input, id, current)
      return current() ? result : workspaceRequired<Output>()
    })
  }
  register(articlePublishingIpcContracts.verifyPublishedResult, (service, input, id) =>
    service.verifyPublishedResult(input, id),
  )
  register(articlePublishingIpcContracts.inspectManuscript, (service, input, id) =>
    service.inspectManuscript(input, id),
  )
  register(articlePublishingIpcContracts.inspectSource, (service, input, id) =>
    service.inspectSource(input, id),
  )
  register(articlePublishingIpcContracts.createTask, (service, input, id, current) =>
    service.createTask(input, id, current),
  )
  register(articlePublishingIpcContracts.startTask, (service, input, id, current) =>
    service.startTask(input, id, current),
  )
  register(articlePublishingIpcContracts.checkRuntime, (service, input, id) =>
    service.checkRuntime(input, id),
  )
  register(articlePublishingIpcContracts.continueRuntime, (service, input, id) =>
    service.continueRuntime(input, id),
  )
  register(articlePublishingIpcContracts.terminateRuntime, (service, input, id) =>
    service.terminateRuntime(input, id),
  )
  register(articlePublishingIpcContracts.reduceTags, (service, input, id) =>
    service.reduceTags(input, id),
  )
  register(articlePublishingIpcContracts.resolveAsset, (service, input, id) =>
    service.resolveAsset(input, id),
  )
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
