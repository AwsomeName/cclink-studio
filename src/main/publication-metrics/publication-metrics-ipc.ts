import { publicationMetricsIpcContracts } from '../../shared/ipc/publication-metrics-contract'
import type { ReadPublicationMetricsResult } from '../../shared/ipc/publication-metrics'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import { collectWithin, PublicationMetricsService } from './publication-metrics-service'

const COLLECT_TIMEOUT_MS = 3_000

export function registerPublicationMetricsIpc(
  getService: () => PublicationMetricsService | null,
  trustedRendererGuard: TrustedRendererGuard,
): void {
  registerTrustedIpcContract(
    publicationMetricsIpcContracts.readFromPage,
    trustedRendererGuard,
    async (event, input): Promise<ReadPublicationMetricsResult> => {
      const service = getService()
      if (!service)
        return {
          success: false,
          error: { code: 'SERVICE_UNAVAILABLE', message: '作品数据读取当前不可用' },
        }
      return service.read(input, event.sender.id)
    },
  )
}

/** 复用现有工作空间授权、WebAffair、全局账号库、账号后台标签页与 BrowserTask 账号占用检查。 */
export function createPublicationMetricsService(
  runtime: CclinkStudioRuntimeState,
): PublicationMetricsService {
  const manager = () => {
    if (!runtime.browserManager) throw new Error('内置浏览器尚未就绪')
    return runtime.browserManager
  }
  return new PublicationMetricsService({
    canAccessWorkspace: (rendererId, path) =>
      runtime.fileService?.canActivateWorkspace(rendererId, path) ?? false,
    resolveWorkspaceId: async (path) => {
      try {
        return (await runtime.workspaceStateService?.getLocalProjectId(path)) ?? null
      } catch {
        return null
      }
    },
    getAffair: (workspaceId, affairId) => {
      const result = runtime.webAffairService?.getProjectSnapshot(workspaceId)
      return (result?.success && result.data.affairs.find((item) => item.id === affairId)) || null
    },
    getAccountSiteOrigin: (accountId) => {
      const snapshot = runtime.webResourceService?.getSnapshot()
      if (!snapshot?.success) return null
      const account = snapshot.data.accounts.find(
        (item) => item.id === accountId && !item.archivedAt && !item.mergedIntoAccountId,
      )
      const website = account && snapshot.data.websites.find((w) => w.id === account.websiteId)
      return website?.origin ?? null
    },
    resolveLaunch: (accountId) => {
      const result = runtime.webResourceService?.resolveLaunch(accountId)
      return result?.success ? result.data : null
    },
    assertAccountAvailable: (accountId) =>
      runtime.browserTaskRuntime?.assertAccountAvailable(accountId),
    isWorkspaceActive: (path) => runtime.browserManager?.getHostWorkspaceKey() === path,
    openTab: async (workspaceRef, descriptor) => {
      const coordinator = runtime.agentWebResourceLaunchCoordinator
      if (!coordinator) throw new Error('工作台窗口尚未就绪')
      const { tabId } = await coordinator.requestLaunch(workspaceRef, descriptor)
      try {
        await manager().waitForViewBinding(
          tabId,
          workspaceRef.path,
          descriptor.browserProfileId,
          descriptor.webResourceRef.accountId,
          descriptor.entryUrl,
        )
      } catch (error) {
        await manager()
          .closeAgentView(tabId)
          .catch(() => undefined)
        throw error
      }
      return tabId
    },
    viewIdentity: (tabId) => {
      const m = manager()
      const identity = m.getViewRuntimeIdentity(tabId)
      if (!identity) return null
      return {
        workspaceKey: m.getViewWorkspaceKey(tabId),
        profileId: m.getViewProfileId(tabId),
        accountId: m.getViewAccountId(tabId),
        url: m.getCurrentURL(tabId),
        runtimeGeneration: identity.browserViewRuntimeGeneration,
        webContentsId: identity.webContentsId,
        documentGeneration: identity.documentGeneration,
      }
    },
    isTabClaimed: (tabId) => Boolean(runtime.browserTaskRuntime?.getActiveTaskForTab(tabId)),
    collect: (tabId, script, view) =>
      collectWithin(manager().readLoadingPageInView(tabId, script, view), COLLECT_TIMEOUT_MS),
    closeTab: (tabId) => manager().closeAgentView(tabId),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  })
}
