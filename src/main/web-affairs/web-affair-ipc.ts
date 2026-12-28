import { webAffairsIpcContracts } from '../../shared/web-affairs/web-affair-contract'
import type {
  WebAffair,
  WebAffairOperationResult,
  WebAffairProjectSnapshot,
  WebAffairWorkspaceScopeInput,
} from '../../shared/web-affairs/web-affair-types'
import {
  captureForegroundWorkspace,
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { WebAffairService } from './web-affair-service'
import type { BrowserTaskRuntime } from '../browser/browser-task-runtime'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import type { ImageResearchService } from '../image-research/image-research-service'
import {
  describeWebServiceStartupFailure,
  type WebServiceStartupFailure,
} from '../../shared/web-service-startup'

function unavailableResult<T>(
  startupFailure?: WebServiceStartupFailure,
): WebAffairOperationResult<T> {
  return {
    success: false,
    error: {
      code: 'SERVICE_UNAVAILABLE',
      message: startupFailure
        ? describeWebServiceStartupFailure(startupFailure)
        : '事务服务当前不可用，其他工作台能力不受影响',
      ...(startupFailure ? { startupFailure } : {}),
    },
  }
}

export function registerWebAffairIpc(
  getService: () => WebAffairService | null,
  trustedRendererGuard: TrustedRendererGuard,
  getBrowserTaskRuntime: () => BrowserTaskRuntime | null = () => null,
  getWorkspaceStateService: () => WorkspaceStateService | null = () => null,
  getImageResearchService: () => ImageResearchService | null = () => null,
  getStartupFailure: () => WebServiceStartupFailure | undefined = () => undefined,
): void {
  const unavailable = <T>(): WebAffairOperationResult<T> => unavailableResult(getStartupFailure())

  async function invokeScoped<T>(
    input: WebAffairWorkspaceScopeInput,
    getService: () => WebAffairService | null,
    getWorkspaceStateService: () => WorkspaceStateService | null,
    invoke: (
      service: WebAffairService,
      workspaceId: string,
    ) => Promise<WebAffairOperationResult<T>> | WebAffairOperationResult<T>,
  ): Promise<WebAffairOperationResult<T>> {
    const service = getService()
    if (!service) return unavailable()
    const workspaceId = await resolveWorkspaceId(input, getWorkspaceStateService())
    if (!workspaceId.success) return workspaceId
    return invoke(service, workspaceId.data)
  }

  async function invokeImageResearch<T extends WebAffairWorkspaceScopeInput>(
    input: T,
    getWebAffairService: () => WebAffairService | null,
    getWorkspaceStateService: () => WorkspaceStateService | null,
    getImageResearchService: () => ImageResearchService | null,
    invoke: (
      service: ImageResearchService,
      workspaceId: string,
    ) => Promise<WebAffairOperationResult<WebAffair>>,
  ): Promise<WebAffairOperationResult<WebAffair>> {
    if (!getWebAffairService()) return unavailable()
    const service = getImageResearchService()
    if (!service) return unavailableResult()
    const workspaceId = await resolveWorkspaceId(input, getWorkspaceStateService())
    if (!workspaceId.success) return workspaceId
    return invoke(service, workspaceId.data)
  }

  registerTrustedIpcContract(
    webAffairsIpcContracts.getCatalog,
    trustedRendererGuard,
    () => getService()?.getCatalog() ?? unavailable(),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.getSnapshot,
    trustedRendererGuard,
    async (_event, input): Promise<WebAffairOperationResult<WebAffairProjectSnapshot>> =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.getProjectSnapshot(workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.createAffair,
    trustedRendererGuard,
    async (event, input): Promise<WebAffairOperationResult<WebAffair>> => {
      const active = captureForegroundWorkspace(trustedRendererGuard, event)
      const current = () => active(input.workspaceRef)
      if (!current()) return workspaceRequired()
      return invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        current()
          ? service.createAffair(input, workspaceId, current)
          : workspaceRequired<WebAffair>(),
      )
    },
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.createImageResearchAffair,
    trustedRendererGuard,
    async (_event, input): Promise<WebAffairOperationResult<WebAffair>> =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.createImageResearchAffair(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.startImageResearch,
    trustedRendererGuard,
    async (_event, input): Promise<WebAffairOperationResult<WebAffair>> =>
      invokeImageResearch(
        input,
        getService,
        getWorkspaceStateService,
        getImageResearchService,
        (service, workspaceId) => service.start(input.affairId, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.retryImageResearch,
    trustedRendererGuard,
    async (_event, input): Promise<WebAffairOperationResult<WebAffair>> =>
      invokeImageResearch(
        input,
        getService,
        getWorkspaceStateService,
        getImageResearchService,
        (service, workspaceId) => service.retry(input.affairId, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.decideImageResearchCandidate,
    trustedRendererGuard,
    async (_event, input): Promise<WebAffairOperationResult<WebAffair>> =>
      invokeImageResearch(
        input,
        getService,
        getWorkspaceStateService,
        getImageResearchService,
        (service, workspaceId) => service.decide(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.openImageResearchCandidate,
    trustedRendererGuard,
    async (_event, input): Promise<WebAffairOperationResult<WebAffair>> =>
      invokeImageResearch(
        input,
        getService,
        getWorkspaceStateService,
        getImageResearchService,
        (service, workspaceId) => service.openCandidate(input.affairId, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.closeImageResearchCandidate,
    trustedRendererGuard,
    async (_event, input): Promise<WebAffairOperationResult<WebAffair>> =>
      invokeImageResearch(
        input,
        getService,
        getWorkspaceStateService,
        getImageResearchService,
        (service, workspaceId) =>
          Promise.resolve(service.closeCandidate(input.affairId, workspaceId)),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.cancelImageResearch,
    trustedRendererGuard,
    async (_event, input): Promise<WebAffairOperationResult<WebAffair>> =>
      invokeImageResearch(
        input,
        getService,
        getWorkspaceStateService,
        getImageResearchService,
        (service, workspaceId) => service.cancel(input.affairId, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.claimLegacyAffair,
    trustedRendererGuard,
    async (_event, input): Promise<WebAffairOperationResult<WebAffair>> =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.claimLegacyAffair(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.updateNode,
    trustedRendererGuard,
    async (_event, input): Promise<WebAffairOperationResult<WebAffair>> =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.updateNode(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.reviseFlow,
    trustedRendererGuard,
    async (_event, input) =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.reviseFlow(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.startAttempt,
    trustedRendererGuard,
    async (_event, input) =>
      invokeScoped<WebAffair>(
        input,
        getService,
        getWorkspaceStateService,
        (service, workspaceId) => {
          const snapshot = service.getProjectSnapshot(workspaceId)
          if (!snapshot.success) return snapshot
          if (
            snapshot.data.affairs.some(
              (a) => a.id === input.affairId && a.kind === 'article-publishing',
            )
          )
            return {
              success: false,
              error: { code: 'INVALID_INPUT', message: '请从原发布任务核对稿件和发布授权' },
            }
          return service.startAttempt(input, workspaceId)
        },
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.bindAttempt,
    trustedRendererGuard,
    async (_event, input) => {
      const result = await invokeScoped(
        input,
        getService,
        getWorkspaceStateService,
        (service, workspaceId) => service.bindAttempt(input, workspaceId),
      )
      if (result.success) {
        const attempt = result.data.attempts.find((item) => item.id === input.attemptId)
        try {
          getBrowserTaskRuntime()?.updateCorrelation(input.browserTaskRunId, {
            affairId: input.affairId,
            affairNodeId: attempt?.nodeId,
            affairAttemptId: input.attemptId,
          })
        } catch (error) {
          console.warn('[WebAffairIpc] BrowserTask 关联写入失败，事务 Attempt 已保留:', error)
        }
      }
      return result
    },
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.handoffAttempt,
    trustedRendererGuard,
    async (_event, input) =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.handoffAttempt(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.returnAttempt,
    trustedRendererGuard,
    async (_event, input) =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.returnAttempt(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.confirmFinalAction,
    trustedRendererGuard,
    async (_event, input) =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.confirmFinalAction(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.finishAttempt,
    trustedRendererGuard,
    async (_event, input) =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.finishAttempt(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.scheduleCheck,
    trustedRendererGuard,
    async (_event, input) =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.scheduleCheck(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.completeCheck,
    trustedRendererGuard,
    async (_event, input) =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.completeCheck(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.proposeFlowDiff,
    trustedRendererGuard,
    async (_event, input) =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.proposeFlowDiff(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.decideFlowProposal,
    trustedRendererGuard,
    async (_event, input) =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.decideFlowProposal(input, workspaceId),
      ),
  )
  registerTrustedIpcContract(
    webAffairsIpcContracts.inspectMaterials,
    trustedRendererGuard,
    async (_event, input): Promise<WebAffairOperationResult<WebAffair>> =>
      invokeScoped(input, getService, getWorkspaceStateService, (service, workspaceId) =>
        service.inspectMaterials(input, workspaceId),
      ),
  )
}

async function resolveWorkspaceId(
  input: WebAffairWorkspaceScopeInput,
  workspaceStateService: WorkspaceStateService | null,
): Promise<WebAffairOperationResult<string>> {
  if (input.workspaceRef.kind !== 'local' || !workspaceStateService) return workspaceRequired()
  try {
    if (
      'submission' in input &&
      input.submission &&
      workspaceStateService.getActiveLocalWorkspace().workspacePath !== input.workspaceRef.path
    )
      return workspaceRequired()
    const workspaceId = await workspaceStateService.getLocalProjectId(input.workspaceRef.path)
    return workspaceId ? { success: true, data: workspaceId } : workspaceRequired()
  } catch {
    return workspaceRequired()
  }
}

function workspaceRequired<T>(): WebAffairOperationResult<T> {
  return {
    success: false,
    error: {
      code: 'WORKSPACE_REQUIRED',
      message: '请先打开一个可写的本地工作空间，再管理事务',
    },
  }
}
