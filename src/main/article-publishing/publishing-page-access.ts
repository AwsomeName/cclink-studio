import { publishingConversationId } from '../../shared/article-publishing/submission'
import type { WebAffair } from '../../shared/web-affairs/web-affair-types'
import type { BrowserManager } from '../browser/browser-manager'
import type {
  BrowserTaskRuntime,
  BrowserAccountRecoveryLease,
} from '../browser/browser-task-runtime'
import type { PlaywrightBridge } from '../playwright/playwright-bridge'
import type { WebAffairService } from '../web-affairs/web-affair-service'

type PublishingBinding = ReturnType<PlaywrightBridge['getPageBindingIdentity']>

export function publishingTaskBinding(
  bridge: PlaywrightBridge,
  tasks: BrowserTaskRuntime | null | undefined,
  taskId: string,
  tabId: string,
): PublishingBinding {
  return bridge.onDemand
    ? bridge.getGrantedViewBinding(tabId, tasks?.getTaskAutomationSignal(taskId))
    : bridge.getPageBindingIdentity(tabId)
}

export function publishingTaskPage(
  bridge: PlaywrightBridge,
  tasks: BrowserTaskRuntime | null | undefined,
  taskId: string,
  tabId: string,
) {
  return bridge.onDemand
    ? (publishingTaskBinding(bridge, tasks, taskId, tabId)?.page ?? null)
    : bridge.getPageById(tabId)
}

/** Before a BrowserTask exists, use only the exact account lease. Never select an active page. */
export class PublishingPageAccess {
  private signal?: AbortSignal
  readonly lease: BrowserAccountRecoveryLease | null

  constructor(
    private readonly bridge: PlaywrightBridge,
    private readonly manager: BrowserManager,
    private readonly tasks: BrowserTaskRuntime | null | undefined,
    private readonly affairs: WebAffairService,
    private readonly workspaceId: string,
    private readonly workspacePath: string,
    affair: WebAffair,
    attempt: WebAffair['attempts'][number],
    private readonly mode: 'launch' | 'resume' | 'review',
    private readonly origins: readonly string[],
  ) {
    if ((bridge.onDemand || mode === 'resume') && !tasks) throw new Error('账号租约服务不可用')
    this.lease =
      bridge.onDemand || mode === 'resume'
        ? tasks!.acquireAccountRecoveryLease({
            accountId: attempt.accountId,
            profileId: attempt.profileId,
            affairId: affair.id,
            attemptId: attempt.id,
            executionGeneration: attempt.executionGeneration,
            launchOperationId: attempt.launchOperationId,
          })
        : null
    this.conversationId = publishingConversationId(affair)
    this.reviewStatus = affair.articlePublishing?.execution.status
  }

  private readonly conversationId: string
  private readonly reviewStatus?: string

  private current = () =>
    !!this.lease &&
    this.affairs.isPublishingAttemptCurrent(
      this.workspaceId,
      this.lease,
      this.mode === 'review' ? this.reviewStatus : undefined,
    )

  assertTarget(tabId: string) {
    if (!this.bridge.onDemand) return
    if (
      !this.current() ||
      !this.lease ||
      this.manager.getViewWorkspaceKey(tabId) !== this.workspacePath ||
      this.manager.getViewProfileId(tabId) !== this.lease.profileId ||
      this.manager.getViewAccountId(tabId) !== this.lease.accountId ||
      (this.signal && !this.binding(tabId))
    )
      throw new Error('原账号、发布执行代次或页面已变化，停止操作')
  }

  /** Keep queued observations tied to the document that produced them. */
  evidenceGuard(tabId: string) {
    if (!this.bridge.onDemand) return () => true
    const before = this.manager.getViewRuntimeIdentity(tabId)
    const binding = this.binding(tabId)
    return () => {
      const now = this.manager.getViewRuntimeIdentity(tabId)
      return (
        !!before &&
        !!now &&
        this.current() &&
        this.manager.getViewWorkspaceKey(tabId) === this.workspacePath &&
        this.manager.getViewProfileId(tabId) === this.lease?.profileId &&
        this.manager.getViewAccountId(tabId) === this.lease?.accountId &&
        before.webContentsId === now.webContentsId &&
        before.browserViewRuntimeGeneration === now.browserViewRuntimeGeneration &&
        before.documentGeneration === now.documentGeneration &&
        (!this.signal || (!!binding && this.binding(tabId)?.page === binding.page))
      )
    }
  }

  async acquire(tabId: string, reason: string, activate = false) {
    if (!this.bridge.onDemand) {
      await this.bridge.ensureConnected(reason)
      await this.manager.ensurePlaywrightPage(tabId)
      if (activate) await this.bridge.switchToPage(tabId)
      return this.bridge.getPageById?.(tabId) ?? null
    }
    this.assertTarget(tabId)
    const view = this.manager.getViewRuntimeIdentity(tabId)
    if (!view || !this.lease || !this.tasks) throw new Error('账号页面或恢复租约不可用')
    const grant = this.tasks.grantRecoveryAutomation(
      this.lease,
      this.workspacePath,
      view,
      () =>
        this.current() &&
        this.origins.includes(URL.parse(this.manager.getCurrentURL(tabId))?.origin ?? ''),
      this.mode === 'review'
        ? null
        : {
            conversationId: this.conversationId,
            agentRunId: 'run-' + this.lease.launchOperationId,
          },
    )
    this.signal = grant.signal
    const page = await this.manager.acquirePlaywrightView(grant)
    if (this.binding(tabId)?.page !== page) throw new Error('发布页面授权已失效')
    return page
  }

  binding(tabId: string): PublishingBinding {
    return this.bridge.onDemand
      ? this.bridge.getGrantedViewBinding(tabId, this.signal)
      : this.bridge.getPageBindingIdentity(tabId)
  }

  page(tabId: string) {
    return this.bridge.onDemand ? this.binding(tabId)?.page : this.bridge.getPageById(tabId)
  }

  release() {
    if (this.lease) this.tasks!.releaseAccountRecoveryLease(this.lease.id)
  }
}
