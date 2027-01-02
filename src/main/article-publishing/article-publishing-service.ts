import { collectImageReferences } from './image-references'
import { verifyFrozenPublication } from '../promotion/remote-publication'
import {
  canVerifySubmissionOnly,
  platformReviewReasonCode,
  platformReviewLabel,
  hasUnknownSubmissionResult,
  publishingConversationId,
  type InspectManuscriptInput,
  type Manuscript,
} from '../../shared/article-publishing/submission'
import { isPhoneDeliveryImage } from '../../shared/ipc/android-phone-apps'
import {
  checkedManuscriptFile,
  inspectManuscript,
  verifyManuscript,
  phoneMaterialsHash,
} from './manuscript'
import { MAX_IMAGE_BYTES, SUPPORTED_IMAGE_TYPES } from './publishing-media'
import { finalDraftBody, readFinalDraftFields } from '../../shared/article-publishing/final-draft'
import {
  PublishingPageAccess,
  readSettledWeiboResult,
  publishingTaskBinding,
  publishingTaskPage,
} from './publishing-page-access'
import { matchesCsdnPublication } from '../../shared/article-publishing/csdn-draft-anchor'
import { hasCsdnRetryAuthorization } from '../../shared/article-publishing/csdn-retry'
import {
  bilibiliPublishingTitle,
  parseBilibiliPublicationUrl,
} from '../../shared/article-publishing/bilibili-identity'
import { toutiaoRecoveryPage } from '../../shared/article-publishing/toutiao-recovery-page'
import {
  eligibleBilibiliRetryEffect,
  hasBilibiliRetryAuthorization,
} from '../../shared/article-publishing/bilibili-retry'
import {
  canRebuildLostBilibiliComposer,
  canResumeRebuiltBilibiliComposer,
  canResumeExactBilibiliComposer,
  canRetryEmptyBilibiliComposer,
  isEmptyBilibiliComposer,
} from './bilibili-composer-recovery'
import { prepareArticleBody, prepareArticleUnresolvedBody } from './article-body'
import { findGitRelocatedArticleSource } from './git-relocated-article-source'
import {
  parseWeiboPublicationUrl,
  weiboImageIdentity,
} from '../../shared/article-publishing/weibo-identity'
import {
  canRetryConfirmedMissingWeiboComposer,
  isEmptyWeiboComposer,
} from './weibo-composer-recovery'
import {
  jikeImageIdentity,
  parseJikePublicationUrl,
} from '../../shared/article-publishing/jike-identity'
import { readXiaohongshuEditor } from './xiaohongshu-publishing-adapter'
import {
  bindPublishingAdapter,
  PublishingAdapter,
  publishingPlatform,
  type PublishingAdapterLike,
} from './publishing-adapter'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import {
  decodeMarkdownPath,
  isExternalMarkdownDestination,
  splitMarkdownDestinationSuffix,
} from '../../shared/markdown-document'
import type { FileService } from '../fs/file-service'
import type { WebAffairService } from '../web-affairs/web-affair-service'
import type { AgentBridge } from '../agent/agent-bridge'
import type { BrowserManager, BrowserPageRuntimeBindingIdentity } from '../browser/browser-manager'
import type { BrowserTaskRuntime } from '../browser/browser-task-runtime'
import type { PlaywrightBridge } from '../playwright/playwright-bridge'
import type { BrowserActionLog, BrowserTaskRun } from '../browser/browser-task-types'
import {
  isSamePlatformDraft,
  parsePlatformDraftAnchor,
} from '../../shared/article-publishing/platform-draft-anchor'
import type {
  ArticlePublishingAsset,
  ArticlePublishingState,
  ArticlePublishingSourcePreview,
  CreateArticlePublishingTaskInput,
  InspectArticlePublishingSourceInput,
  ManageArticlePublishingRuntimeInput,
  ReduceArticlePublishingTagsInput,
  ResolveArticlePublishingAssetInput,
  StartArticlePublishingTaskInput,
  StartArticlePublishingTaskResult,
} from '../../shared/article-publishing/article-publishing-types'
import {
  createArticlePublishingTaskInputSchema,
  inspectArticlePublishingSourceInputSchema,
  manageArticlePublishingRuntimeInputSchema,
  reduceArticlePublishingTagsInputSchema,
  resolveArticlePublishingAssetInputSchema,
  startArticlePublishingTaskInputSchema,
} from '../../shared/article-publishing/article-publishing-schema'
import type {
  WebAffair,
  WebAffairOperationResult,
  WebAffairProjectSnapshot,
  WebAffairRuntimeBinding,
} from '../../shared/web-affairs/web-affair-types'
import {
  CsdnDraftRecoveryCoordinator,
  type CsdnDraftRecoveryResult,
} from './csdn-draft-recovery-coordinator'

const MAX_SOURCE_BYTES = 10 * 1024 * 1024
const RUNTIME_BIND_TIMEOUT_MS = 15_000
const OWNER_LEASE_MS = 60_000
const PROGRESS_LEASE_MS = 10 * 60_000
const RUNTIME_PROBE_MS = 60_000
const WATCHDOG_INTERVAL_MS = 10_000

interface ArticlePublishingRuntimeDependencies {
  checkRemotePublication?: (root: string, source: string, version: string) => Promise<void>
  confirmSubmission?: (
    publishing: ArticlePublishingState,
    workspacePath: string,
  ) => Promise<boolean>
  getAgentBridge: () => AgentBridge | null
  getBrowserManager: () => BrowserManager | null
  getBrowserTaskRuntime: () => BrowserTaskRuntime | null
  getPlaywrightBridge: () => PlaywrightBridge | null
}

interface ActivePublishingRuntime {
  workspaceId: string
  affairId: string
  attemptId: string
  executionGeneration: number
  launchOperationId: string
  conversationId: string
  agentRunId: string
  agentRuntimeBindingKey: string
  agentRuntimeEpoch: number
  browserTaskRunId: string
  tabId: string
  browserViewRuntimeGeneration: number
  webContentsId: number
  playwrightConnectionGeneration: number
  playwrightPageBindingGeneration: number
  lastOwnerAt: number
  lastProgressAt: number
  continuationUsed: boolean
}

function hasPublishingRetryAuthorization(state: ArticlePublishingState) {
  return hasBilibiliRetryAuthorization(state) || hasCsdnRetryAuthorization(state)
}

export class ArticlePublishingService {
  private readonly activeRuntimes = new Map<string, ActivePublishingRuntime>()
  private readonly idleListeners = new Set<() => void>()
  private readonly latestPageRuntimeIdentities = new Map<
    string,
    BrowserPageRuntimeBindingIdentity
  >()
  private runtimeObserversInstalled = false
  private watchdogTimer: ReturnType<typeof setInterval> | null = null
  private runtimeDisposers: Array<() => void> = []
  private readonly runtimeRebindQueues = new Map<string, Promise<void>>()

  private adapterLeases = 0
  private adapterSnapshot?: PublishingAdapterLike
  private lifecycleGeneration = 0

  constructor(
    private readonly fileService: FileService,
    private readonly webAffairService: WebAffairService,
    private readonly resolveRealPath: (path: string) => Promise<string> = realpath,
    private readonly runtimeDependencies?: ArticlePublishingRuntimeDependencies,
    private readonly draftRecoveryCoordinator?: CsdnDraftRecoveryCoordinator,
    private readonly adapterSource: PublishingAdapterLike = new PublishingAdapter(),
  ) {}

  // Pack manager's busy predicate also covers review operations and pre-registration recovery.
  hasActiveRuntimes(): boolean {
    return this.adapterLeases > 0 || this.activeRuntimes.size > 0
  }

  private async withAdapterLease<T>(
    operation: (adapter: PublishingAdapterLike) => Promise<T>,
  ): Promise<T> {
    this.adapterLeases++
    try {
      this.adapterSnapshot ??= this.adapterSource.snapshot?.() ?? this.adapterSource
      return await operation(this.adapterSnapshot)
    } finally {
      this.adapterLeases--
      this.notifyIfIdle()
    }
  }

  private recoveryCoordinator(
    adapters: PublishingAdapterLike,
    id: ArticlePublishingState['adapterId'],
  ) {
    if (id === 'csdn' && this.draftRecoveryCoordinator) return this.draftRecoveryCoordinator
    return new CsdnDraftRecoveryCoordinator(
      bindPublishingAdapter(adapters, id),
      publishingPlatform(id).managementUrl,
    )
  }

  onIdle(listener: () => void): () => void {
    this.idleListeners.add(listener)
    return () => {
      this.idleListeners.delete(listener)
    }
  }

  private removeActiveRuntime(attemptId: string): void {
    if (this.activeRuntimes.delete(attemptId)) this.notifyIfIdle()
  }

  private notifyIfIdle(): void {
    if (this.hasActiveRuntimes()) return
    this.adapterSnapshot = undefined
    for (const listener of [...this.idleListeners]) {
      try {
        listener()
      } catch {
        // Idle hooks (e.g. pending official pack swap) must never disrupt runtime cleanup.
      }
    }
  }

  dispose(): void {
    this.lifecycleGeneration++
    if (this.watchdogTimer) clearInterval(this.watchdogTimer)
    this.watchdogTimer = null
    for (const dispose of this.runtimeDisposers.splice(0)) dispose()
    this.runtimeObserversInstalled = false
    this.activeRuntimes.clear()
    if (!this.adapterLeases) this.adapterSnapshot = undefined
    this.idleListeners.clear()
    this.latestPageRuntimeIdentities.clear()
    this.runtimeRebindQueues.clear()
  }

  async awaitBrowserRuntimeConvergence(attemptId: string): Promise<void> {
    const runtime = this.activeRuntimes.get(attemptId)
    const bridge = this.runtimeDependencies?.getPlaywrightBridge()
    const tasks = this.runtimeDependencies?.getBrowserTaskRuntime()
    if (bridge?.onDemand) {
      if (!runtime || !tasks) throw new Error('发布任务已失效')
      const pending = this.runtimeRebindQueues.get(attemptId)
      if (pending) await pending
      if (this.activeRuntimes.get(attemptId) !== runtime) throw new Error('发布任务已变化')
      const binding = publishingTaskBinding(bridge, tasks, runtime.browserTaskRunId, runtime.tabId)
      const view = this.runtimeDependencies
        ?.getBrowserManager()
        ?.getViewRuntimeIdentity(runtime.tabId)
      if (!view || !binding || binding.webContentsId !== view.webContentsId)
        throw new Error('发布任务的原页面授权不可用')
      await this.scheduleBrowserRuntimeRebind({
        tabId: runtime.tabId,
        browserViewRuntimeGeneration: view.browserViewRuntimeGeneration,
        webContentsId: view.webContentsId,
        playwrightConnectionGeneration: binding.connectionGeneration,
        playwrightPageBindingGeneration: binding.generation,
      })
      return
    }
    const latestIdentity = runtime ? this.latestPageRuntimeIdentities.get(runtime.tabId) : undefined
    if (latestIdentity) await this.scheduleBrowserRuntimeRebind(latestIdentity)
    const pending = this.runtimeRebindQueues.get(attemptId)
    if (pending) await pending
  }

  async inspectManuscript(
    input: InspectManuscriptInput,
    workspaceId: string,
  ): Promise<WebAffairOperationResult<Manuscript>> {
    const { workspaceRef, path, platform } = input
    if (
      workspaceRef.kind !== 'local' ||
      workspaceRef.path !== this.fileService.getCurrentAccessRoot()
    )
      return invalid('请选择当前本地项目的稿件')
    try {
      const data = await inspectManuscript(workspaceRef.path, workspaceId, path, platform)
      if (workspaceRef.path !== this.fileService.getCurrentAccessRoot())
        return invalid('项目已切换，请重新选择')
      return { success: true, data }
    } catch (error) {
      return invalid(error instanceof Error ? error.message : String(error))
    }
  }

  async inspectSource(
    rawInput: InspectArticlePublishingSourceInput,
    workspaceId?: string,
  ): Promise<WebAffairOperationResult<ArticlePublishingSourcePreview>> {
    const parsed = inspectArticlePublishingSourceInputSchema.safeParse(rawInput)
    if (!parsed.success || parsed.data.workspaceRef.kind !== 'local') {
      return invalid('请先在本地工作空间选择 Markdown')
    }
    try {
      const { submission, markdownPath, workspaceRef } = parsed.data
      if (
        submission &&
        (!workspaceId || workspaceRef.path !== this.fileService.getCurrentAccessRoot())
      )
        return invalid('投稿必须属于当前项目')
      const manuscript =
        submission && workspaceId
          ? await verifyManuscript(workspaceRef.path, workspaceId, submission, markdownPath)
          : undefined
      const snapshot = await verifyFrozenPublication(workspaceRef.path, markdownPath)
      if (snapshot)
        await this.runtimeDependencies?.checkRemotePublication?.(
          workspaceRef.path,
          snapshot.source,
          snapshot.version,
        )
      const data = await this.buildPreview(markdownPath, workspaceRef.path, manuscript)
      return { success: true, data }
    } catch (error) {
      return invalid(error instanceof Error ? error.message : String(error))
    }
  }

  private async launchRuntime(
    adapters: PublishingAdapterLike,
    input: {
      affair: WebAffair
      attemptId: string
      resumed: boolean
      preferredBrowserTabId?: string
      prompt: string
      workspaceId: string
      workspacePath: string
      launchGeneration: number
    },
  ): Promise<WebAffairOperationResult<StartArticlePublishingTaskResult>> {
    const { launchGeneration } = input
    if (this.lifecycleGeneration !== launchGeneration) {
      throw new Error('发布服务已关闭，取消启动 Runtime')
    }
    const dependencies = this.runtimeDependencies
    const agentBridge = dependencies?.getAgentBridge()
    const browserManager = dependencies?.getBrowserManager()
    const browserTaskRuntime = dependencies?.getBrowserTaskRuntime()
    const playwrightBridge = dependencies?.getPlaywrightBridge()
    if (!agentBridge || !browserManager || !browserTaskRuntime || !playwrightBridge) {
      throw new Error('Agent、BrowserTask 或 Playwright 主进程 Runtime 尚未就绪')
    }
    this.ensureRuntimeObservers(agentBridge, browserManager, browserTaskRuntime)
    const initialPublishing = input.affair.articlePublishing
    const attempt = input.affair.attempts.find((candidate) => candidate.id === input.attemptId)
    if (!initialPublishing || !attempt) throw new Error('文章发布运行状态不存在')
    let publishing: ArticlePublishingState = initialPublishing

    let planGuard: (() => () => boolean) | undefined
    const recordPlan = async (
      result: Pick<
        import('../../shared/article-publishing/article-publishing-types').ArticlePublishingDetailResult,
        'id' | 'status' | 'evidence' | 'reason'
      >,
    ) => {
      const recorded = await this.webAffairService.recordArticlePublishingPlanResults(
        {
          workspaceId: input.workspaceId,
          affairId: input.affair.id,
          attemptId: attempt.id,
          executionGeneration: attempt.executionGeneration,
          launchOperationId: attempt.launchOperationId,
          results: [result],
        },
        planGuard?.() ?? (() => true),
      )
      if (!recorded.success) throw new Error(recorded.error.message)
    }
    await recordPlan({
      id: 'account.resolve',
      status: 'completed',
      evidence: `账号 ${attempt.accountId} · Profile ${attempt.profileId}`,
    })
    await recordPlan({
      id: 'tab.acquire',
      status: 'running',
      evidence: '等待当前工作空间账号的可见 Tab',
    })
    const access = new PublishingPageAccess(
      playwrightBridge,
      browserManager,
      browserTaskRuntime,
      this.webAffairService,
      input.workspaceId,
      input.workspacePath,
      input.affair,
      attempt,
      input.resumed ? 'resume' : 'launch',
      publishingPlatform(publishing.adapterId).origins,
    )
    const recoveryLease = access.lease
    try {
      const persistedDraftAnchor = publishing.draft?.url
        ? parsePlatformDraftAnchor(publishing.draft.url, publishing.draft.platformDraftId)
        : null
      const recovery = publishing.draft?.recovery
      const recoveryRequired = Boolean(
        input.resumed &&
        recovery &&
        recovery.executionGeneration === attempt.executionGeneration &&
        recovery.status === 'locating',
      )
      const publicationRecoveryRequired = Boolean(
        input.resumed &&
        !hasPublishingRetryAuthorization(publishing) &&
        (publishing.publication.status === 'result-unknown' ||
          // A submitted CSDN article leaves the draft list while review is pending.
          // Resuming must inspect its publication, never try to recover a draft.
          (['csdn', 'toutiao'].includes(publishing.adapterId) &&
            ['dispatched', 'verifying'].includes(publishing.publication.status))) &&
        (publishing.draft?.platformDraftId ||
          ['weibo', 'bilibili', 'jike'].includes(publishing.adapterId)),
      )
      // The saved website entry may be an account/login page. Bilibili's publisher is a
      // dedicated origin, so a fresh publishing run must always enter through the bounded
      // composer URL instead of replaying a stale registration URL from the account record.
      const freshEditorUrl =
        publishing.adapterId === 'bilibili'
          ? publishingPlatform(publishing.adapterId).editorUrl
          : attempt.entryUrl
      const tabId = await browserManager.waitForAccountView(
        input.workspacePath,
        attempt.profileId,
        attempt.accountId,
        recoveryRequired || publicationRecoveryRequired
          ? publishingPlatform(publishing.adapterId).managementUrl
          : (persistedDraftAnchor?.url ?? freshEditorUrl),
        8_000,
        // Result recovery navigates and re-verifies a public work; it does not
        // depend on the old editor Tab, which may no longer exist after restart.
        // A persisted Tab id can outlive its native View after app restart.
        // Only pin a live original View; otherwise let the renderer select a
        // same-account Tab, then run the normal account/draft reconciliation.
        !publicationRecoveryRequired &&
          input.preferredBrowserTabId &&
          browserManager.getViewRuntimeIdentity(input.preferredBrowserTabId)
          ? input.preferredBrowserTabId
          : undefined,
      )
      if (!tabId) throw new Error('账号浏览器 Tab 创建超时')
      access.assertTarget(tabId)
      if (playwrightBridge.onDemand) planGuard = () => access.evidenceGuard(tabId)
      if (
        publishing.adapterId === 'bilibili' &&
        !publicationRecoveryRequired &&
        !persistedDraftAnchor &&
        browserManager.getCurrentURL(tabId) !== freshEditorUrl
      ) {
        await browserManager.navigate(tabId, freshEditorUrl)
      }
      await recordPlan({
        id: 'tab.acquire',
        status: 'completed',
        evidence: `Tab ${tabId} · 账号 ${attempt.accountId} · Profile ${attempt.profileId}`,
      })
      let draftAnchor = persistedDraftAnchor
      const visibleUrl = browserManager.getCurrentURL(tabId)
      let recoveredDraft: CsdnDraftRecoveryResult | null = null
      let recoveredPublicationUrl: string | null = null
      const assertRecoveryActive = () => {
        access.assertTarget(tabId)
        if (!['toutiao', 'weibo', 'csdn'].includes(publishing.adapterId)) return
        const snapshot = this.webAffairService.getProjectSnapshot(input.workspaceId)
        const current = snapshot.success
          ? snapshot.data.affairs.find((a) => a.id === input.affair.id)?.articlePublishing
          : undefined
        if (
          !current ||
          current.execution.currentAttemptId !== attempt.id ||
          current.execution.currentGeneration !== attempt.executionGeneration ||
          current.execution.currentLaunchOperationId !== attempt.launchOperationId ||
          ['cancelled', 'failed', 'interrupted', 'waiting-human', 'published'].includes(
            current.execution.status,
          )
        )
          throw new Error('发布恢复已取消或执行代次变化，停止继续打开页面')
      }
      const finishReview = async (
        status: string,
        evidence: Parameters<WebAffairService['recordPlatformReview']>[0]['evidence'],
        guard: () => boolean,
      ) => {
        assertRecoveryActive()
        const result = await this.webAffairService.recordPlatformReview(
          {
            workspaceId: input.workspaceId,
            affairId: input.affair.id,
            attemptId: attempt.id,
            executionGeneration: attempt.executionGeneration,
            launchOperationId: attempt.launchOperationId,
            uid: publishing.draft?.platformAccountId ?? '',
            draftId: publishing.draft?.platformDraftId ?? '',
            status,
            evidence,
          },
          () => {
            assertRecoveryActive()
            return guard()
          },
        )
        if (!result.success) throw new Error(result.error.message)
        return {
          success: true as const,
          data: {
            affair: result.data,
            attemptId: attempt.id,
            resumed: true,
            executionGeneration: attempt.executionGeneration,
            launchOperationId: attempt.launchOperationId,
            conversationId: publishingConversationId(input.affair),
            browserTabId: tabId,
            reviewOnly: true as const,
          },
        }
      }
      const navigateForRecovery = async (url: string) => {
        assertRecoveryActive()
        await browserManager.navigate(tabId, url)
        const page = await access.acquire(tabId, 'article_publishing_draft_recovery', true)
        if (!page || page.isClosed()) throw new Error('CSDN 恢复核验页面不可用')
        return page
      }
      if (hasBilibiliRetryAuthorization(publishing)) {
        // A restart loses the native temporary composer. This explicit retry may
        // rebuild only an observed empty composer; never overwrite a surviving one.
        const page = await access.acquire(tabId, 'bilibili_authorized_retry')
        const bodyReadySelector = adapters.selectors?.('bilibili')?.bodyReady
        if (bodyReadySelector) {
          await page?.locator(bodyReadySelector).waitFor({ state: 'visible', timeout: 8000 })
        }
        if (
          !page ||
          !isEmptyBilibiliComposer(
            await adapters.probe(page, undefined, undefined, [], publishing.adapterId),
            publishing.composer?.platformAccountId,
          )
        )
          throw new Error(
            '授权重建仅适用于同账号空白发布器；当前仍有图文或账号未核验，保留现场并停止',
          )
        await recordPlan({
          id: 'editor.open',
          status: 'completed',
          evidence: '用户另行授权原稿重建；main读到同账号空白发布器，旧未知发送记录保留',
        })
      } else if (publicationRecoveryRequired && publishing.adapterId === 'toutiao') {
        const toutiaoPubUrl =
          publishingPlatform('toutiao').publicationManagementUrl ??
          'https://mp.toutiao.com/profile_v4/weitoutiao'
        const page = await navigateForRecovery(toutiaoPubUrl)
        const currentReview = access.evidenceGuard(tabId)
        const review = await adapters.readPublicationReview?.('toutiao', page, {
          uid: publishing.draft?.platformAccountId ?? '',
          title: publishing.fields.title,
          images: publishing.assets.map((asset) => asset.platformUrl ?? ''),
        })
        assertRecoveryActive()
        if (!review?.current || review.candidates.length !== 1)
          throw new Error(
            `头条结果只读核验尚未唯一对应原账号、原标题和逐张图片；页面有效=${review?.current ?? false}；候选=${review?.candidates.length ?? 0}；${(review?.diagnostics ?? []).join('；')}`,
          )
        const actual = review.candidates[0]
        if (platformReviewReasonCode(actual.status))
          return await finishReview(
            actual.status,
            { adapterId: 'toutiao', urls: actual.urls, images: actual.images },
            () => currentReview() && !page.isClosed() && page.url() === toutiaoPubUrl,
          )
        if (actual.status === '已发布' && !actual.urls.length) {
          const openedUrl = await adapters.openPublicationResult?.(
            'toutiao',
            page,
            {
              uid: publishing.draft?.platformAccountId ?? '',
              title: publishing.fields.title,
              images: publishing.assets.map((asset) => asset.platformUrl ?? ''),
            },
            () => {
              try {
                assertRecoveryActive()
                return true
              } catch {
                return false
              }
            },
            () => browserManager.getAccountChildPageUrls(tabId),
          )
          if (openedUrl) actual.urls = [openedUrl]
        }
        await recordPlan({
          id: 'publish.dispatch',
          status: 'completed',
          evidence: `本 Attempt 已派发一次提交；平台管理页已出现原账号、原标题和 ${actual.images.length} 张原图完全对应的作品`,
        })
        await recordPlan({
          id: 'publication.verify',
          status: 'waiting',
          evidence: `账号 ${publishing.draft?.platformAccountId}；${publishing.fields.title}；逐图 ${actual.images.length}/${publishing.assets.length} 地址、顺序和加载一致；平台状态 ${actual.status}${actual.urls.length ? `；实际链接 ${actual.urls.join('、')}` : ''}`,
          reason: `头条平台当前${actual.status}；只检查结果，禁止重复发布`,
        })
        if (actual.status !== '已发布' || actual.urls.length !== 1)
          throw new Error(
            `头条已接收本篇图文，管理页显示${actual.status}；公开结果尚待核验，不会重复发布`,
          )
        const located = await this.webAffairService.recordToutiaoPublicationLocation(
          {
            workspaceId: input.workspaceId,
            affairId: input.affair.id,
            attemptId: attempt.id,
            executionGeneration: attempt.executionGeneration,
            launchOperationId: attempt.launchOperationId,
            uid: publishing.draft?.platformAccountId ?? '',
            url: actual.urls[0],
            imageUrls: actual.images.map((i) => i.src),
          },
          () => {
            try {
              assertRecoveryActive()
              return true
            } catch {
              return false
            }
          },
        )
        if (!located.success) throw new Error(located.error.message)
        await navigateForRecovery(actual.urls[0])
        const visibleResultTab = await browserManager.waitForAccountView(
          input.workspacePath,
          attempt.profileId,
          attempt.accountId,
          actual.urls[0],
          8_000,
          tabId,
        )
        assertRecoveryActive()
        if (visibleResultTab !== tabId || !browserManager.isViewVisible(tabId))
          throw new Error('头条公开结果已找到，但原任务 Tab 尚未可见；保留只读核验')
        recoveredPublicationUrl = actual.urls[0]
        draftAnchor = null
      } else if (
        publicationRecoveryRequired &&
        ['weibo', 'bilibili', 'jike'].includes(publishing.adapterId)
      ) {
        const ownsWeiboPage = (
          page: NonNullable<ReturnType<PlaywrightBridge['getPageById']>>,
          url: string,
        ) => {
          assertRecoveryActive()
          return (
            browserManager.isViewVisible(tabId) &&
            browserManager.getViewWorkspaceKey(tabId) === input.workspacePath &&
            browserManager.getViewAccountId(tabId) === attempt.accountId &&
            browserManager.getViewProfileId(tabId) === attempt.profileId &&
            access.page(tabId) === page &&
            parseWeiboPublicationUrl(page.url())?.url === url
          )
        }
        let verifiedWeiboPage = false
        // A lost network receipt may still leave the exact public result in
        // the original account Tab. Treat that URL only as a candidate: main
        // must prove the frozen body and every uploaded media identity first.
        if (publishing.adapterId === 'weibo' && !publishing.publication.url) {
          let candidate = parseWeiboPublicationUrl(visibleUrl)
          let page = await access.acquire(tabId, 'weibo_publication_recovery')
          if (!candidate && page && !page.isClosed()) {
            const imageIds = publishing.assets.map((asset) =>
              weiboImageIdentity(asset.platformUrl ?? ''),
            )
            if (imageIds.every((id): id is string => id !== null)) {
              candidate =
                (await adapters.findPublicationCandidate?.('weibo', page, {
                  uid: publishing.composer?.platformAccountId ?? '',
                  imageIds,
                })) ?? null
              assertRecoveryActive()
              if (candidate) page = await navigateForRecovery(candidate.url)
            }
          }
          if (!candidate || candidate.uid !== publishing.composer?.platformAccountId)
            throw new Error(
              '原账号页面未找到唯一对应本篇逐图的微博；请打开本篇公开详情再核验，不会再次发送',
            )
          if (
            !page ||
            page.isClosed() ||
            parseWeiboPublicationUrl(page.url())?.url !== candidate.url
          )
            throw new Error('微博原公开页面已变化，停止只读核验')
          const resultPage = page
          const { observed, isCurrent } = await readSettledWeiboResult(
            resultPage,
            adapters,
            { uid: candidate.uid, id: candidate.id, imageCount: publishing.assets.length },
            () => browserManager.getViewRuntimeIdentity(tabId),
            () => ownsWeiboPage(resultPage, candidate.url),
            async () =>
              (
                await adapters.verifyBody(
                  resultPage,
                  await prepareArticleBody(publishing),
                  [],
                  'weibo',
                )
              ).matches,
          )
          const located = await this.webAffairService.recordWeiboPublicationLocation(
            {
              workspaceId: input.workspaceId,
              affairId: input.affair.id,
              attemptId: attempt.id,
              executionGeneration: attempt.executionGeneration,
              launchOperationId: attempt.launchOperationId,
              uid: candidate.uid,
              url: candidate.url,
              imageUrls: observed.editor.images.map((i) => i.src),
            },
            isCurrent,
          )
          if (!located.success) throw new Error(located.error.message)
          publishing.publication.url = candidate.url
          verifiedWeiboPage = true
        }
        if (publishing.adapterId === 'jike' && !publishing.publication.url) {
          const effect = publishing.sideEffects.find(
            (candidate) =>
              candidate.kind === 'publish' &&
              candidate.attemptId === attempt.id &&
              ['dispatched', 'result-unknown', 'verified'].includes(candidate.status),
          )
          const imageKeys = publishing.assets.map((asset) =>
            jikeImageIdentity(asset.platformUrl ?? ''),
          )
          if (!effect?.dispatchedAt || !effect.browserTaskRunId || imageKeys.some((key) => !key))
            throw new Error('即刻结果未知，但本次提交时间或冻结图片标识不完整；不会重发')
          const page = await access.acquire(tabId, 'jike_publication_feed_recovery')
          if (!page || page.isClosed() || page.url() !== 'https://web.okjike.com/following')
            throw new Error('即刻原账号信息流尚未可见；只保留结果核验，不会重发')
          await page
            .locator('[data-clickable-feedback="true"]')
            .first()
            .waitFor({ state: 'visible', timeout: 8_000 })
          const candidate = await adapters.findPublicationCandidate?.('jike', page, {
            uid: publishing.composer?.platformAccountId ?? '',
            articleHtml: await prepareArticleBody(publishing),
            imageIds: imageKeys as string[],
            dispatchedAt: effect.dispatchedAt,
          })
          if (!candidate) throw new Error('即刻信息流未匹配到可核验的公开作品')
          const recoveryIdentity = browserManager.getViewRuntimeIdentity(tabId)
          const isCurrent = () => {
            const snapshot = this.webAffairService.getProjectSnapshot(input.workspaceId)
            const current = snapshot.success
              ? snapshot.data.affairs.find((affair) => affair.id === input.affair.id)
                  ?.articlePublishing
              : undefined
            const view = browserManager.getViewRuntimeIdentity(tabId)
            return (
              Boolean(recoveryIdentity) &&
              browserManager.isViewVisible(tabId) &&
              access.page(tabId) === page &&
              !page.isClosed() &&
              page.url() === 'https://web.okjike.com/following' &&
              view?.webContentsId === recoveryIdentity?.webContentsId &&
              view?.browserViewRuntimeGeneration ===
                recoveryIdentity?.browserViewRuntimeGeneration &&
              view?.documentGeneration === recoveryIdentity?.documentGeneration &&
              current?.execution.currentAttemptId === attempt.id &&
              current.execution.currentGeneration === attempt.executionGeneration &&
              current.execution.currentLaunchOperationId === attempt.launchOperationId &&
              current.execution.status === 'preparing'
            )
          }
          const saved = await this.webAffairService.recordJikePublicationLocation(
            {
              workspaceId: input.workspaceId,
              affairId: input.affair.id,
              attemptId: attempt.id,
              executionGeneration: attempt.executionGeneration,
              launchOperationId: attempt.launchOperationId,
              accountId: candidate.uid,
              url: candidate.url,
              imageUrls: publishing.assets.map((asset) => asset.platformUrl ?? ''),
            },
            isCurrent,
          )
          if (!saved.success || !saved.data.articlePublishing)
            throw new Error(saved.success ? '即刻回执恢复状态缺失' : saved.error.message)
          publishing = saved.data.articlePublishing
        }
        const parsed =
          publishing.adapterId === 'bilibili'
            ? parseBilibiliPublicationUrl(publishing.publication.url ?? '')
            : publishing.adapterId === 'weibo'
              ? parseWeiboPublicationUrl(publishing.publication.url ?? '')
              : parseJikePublicationUrl(publishing.publication.url ?? '')
        const receipt = parsed && {
          ...parsed,
          uid:
            'uid' in parsed
              ? parsed.uid
              : 'username' in parsed
                ? parsed.username
                : publishing.composer?.platformAccountId,
        }
        if (
          !receipt ||
          typeof receipt.uid !== 'string' ||
          !receipt.uid ||
          receipt.uid !== publishing.composer?.platformAccountId
        )
          throw new Error('动态提交结果未知且缺少本次回执地址，只允许核验，不会再次发送')
        if (!verifiedWeiboPage) {
          const visibleWeibo =
            publishing.adapterId === 'weibo' &&
            parseWeiboPublicationUrl(browserManager.getCurrentURL(tabId))?.url === receipt.url
          const page =
            (visibleWeibo ? await access.acquire(tabId, 'weibo_publication_recovery') : null) ??
            (await navigateForRecovery(receipt.url))
          const probe = () => adapters.probe(page, undefined, undefined, [], publishing.adapterId)
          if (publishing.adapterId !== 'weibo') await page.waitForLoadState('domcontentloaded')
          const observed =
            publishing.adapterId === 'weibo'
              ? (
                  await readSettledWeiboResult(
                    page,
                    adapters,
                    { uid: receipt.uid, id: receipt.id, imageCount: publishing.assets.length },
                    () => browserManager.getViewRuntimeIdentity(tabId),
                    () => ownsWeiboPage(page, receipt.url),
                  )
                ).observed
              : await probe()
          if (
            observed.pageKind !== 'published-article' ||
            (publishing.adapterId !== 'bilibili' && observed.platformAccountId !== receipt.uid) ||
            observed.publishedArticleId !== receipt.id
          )
            throw new Error('本次动态回执页面尚不能核验内容及文章 ID；保留结果未知，不重复发送')
        }
        recoveredPublicationUrl = receipt.url
        draftAnchor = null
      } else if (publicationRecoveryRequired) {
        const expectedPlatformAccountId = publishing.draft?.platformAccountId
        if (!expectedPlatformAccountId) {
          throw new Error('发布结果未知，但任务缺少原 CSDN 账号；已停止自动核查')
        }
        let currentReview = () => false
        const recoveredPublication = await this.recoveryCoordinator(
          adapters,
          publishing.adapterId,
        ).recoverExactPublication({
          ...((publishing.adapterId === 'juejin' &&
            /^https:\/\/juejin\.cn\/post\/\d+\/?$/u.test(visibleUrl)) ||
          (publishing.adapterId === 'zhihu' &&
            /^https:\/\/zhuanlan\.zhihu\.com\/p\/(\d+)\/?$/u.exec(visibleUrl)?.[1] ===
              publishing.draft?.platformDraftId) ||
          (publishing.adapterId === 'csdn' &&
            matchesCsdnPublication(
              visibleUrl,
              expectedPlatformAccountId,
              publishing.draft?.platformDraftId ?? '',
            ))
            ? { visiblePublicationUrl: visibleUrl }
            : {}),
          ...(publishing.adapterId === 'xiaohongshu' && publishing.publication.url
            ? {
                visiblePublicationUrl: (() => {
                  const recorded = new URL(publishing.publication.url)
                  const visible = new URL(visibleUrl)
                  return visible.origin === recorded.origin &&
                    visible.pathname === recorded.pathname &&
                    !visible.username &&
                    !visible.password
                    ? visible.href
                    : recorded.href
                })(),
              }
            : {}),
          expectedPlatformAccountId,
          expectedTitle: publishing.fields.title,
          expectedDraftId:
            publishing.adapterId === 'csdn' ? publishing.draft?.platformDraftId : undefined,
          navigate: async (url) => {
            const page = await navigateForRecovery(url)
            const guard = access.evidenceGuard(tabId)
            currentReview = () => guard() && !page.isClosed() && page.url() === url
            return page
          },
        })
        if (
          publishing.adapterId === 'csdn' &&
          recoveredPublication.publicationBlocker &&
          platformReviewReasonCode(recoveredPublication.publicationBlocker)
        )
          return await finishReview(
            recoveredPublication.publicationBlocker,
            { adapterId: 'csdn', url: recoveredPublication.url },
            currentReview,
          )
        recoveredPublicationUrl = recoveredPublication.url
        draftAnchor = null
      } else if (recoveryRequired && recovery) {
        const expectedPlatformAccountId = publishing.draft?.platformAccountId
        if (!expectedPlatformAccountId) {
          throw new Error('任务缺少原 CSDN 账号；已在启动 Agent 前停止恢复')
        }
        recoveredDraft = await this.recoveryCoordinator(
          adapters,
          publishing.adapterId,
        ).recoverExactDraft({
          observe: recordPlan,
          assertActive: assertRecoveryActive,
          expectedDraftId: recovery.expectedDraftId,
          expectedPlatformAccountId,
          expectedTitle: recovery.expectedTitle,
          navigate: navigateForRecovery,
        })
        draftAnchor = parsePlatformDraftAnchor(recoveredDraft.url, recoveredDraft.draftId)
        if (!draftAnchor || draftAnchor.draftId !== recovery.expectedDraftId) {
          throw new Error('草稿恢复结果没有返回原平台草稿身份')
        }
        if (publishing.adapterId === 'toutiao') {
          assertRecoveryActive()
          const restoredTab = await browserManager.waitForAccountView(
            input.workspacePath,
            attempt.profileId,
            attempt.accountId,
            recoveredDraft.url,
            8_000,
            tabId,
          )
          assertRecoveryActive()
          if (restoredTab !== tabId || !browserManager.isViewVisible(tabId))
            throw new Error('头条原稿已找回，但原任务 Tab 尚未重新可见；停止开放 Agent 工具')
        }
      } else if (draftAnchor) {
        if (!isSamePlatformDraft(draftAnchor.url, visibleUrl, draftAnchor.draftId)) {
          access.assertTarget(tabId)
          await browserManager.navigate(tabId, draftAnchor.url)
        }
        const restored = parsePlatformDraftAnchor(
          browserManager.getCurrentURL(tabId),
          draftAnchor.draftId,
        )
        if (!restored || restored.draftId !== draftAnchor.draftId) {
          throw new Error(`无法恢复原 CSDN 草稿 ${draftAnchor.draftId}，已拒绝在其他页面继续`)
        }
        draftAnchor = restored
      } else if (
        ['weibo', 'bilibili', 'jike'].includes(publishing.adapterId) &&
        input.resumed &&
        (publishing.sideEffects.some((effect) => Boolean(effect.dispatchedAt)) ||
          publishing.assets.some(
            (asset) => Boolean(asset.platformUrl) || asset.status === 'uploaded',
          ))
      ) {
        if (publishing.adapterId === 'jike') {
          const page = await access.acquire(tabId, 'jike_native_draft_recovery_check')
          if (!page) throw new Error('即刻原账号页面尚未连接，不能核验平台草稿恢复条件')
          const probe = await adapters.probe(page, undefined, undefined, [], publishing.adapterId)
          const unknown = publishing.assets.filter(
            (asset) => asset.status === 'reconciling' && !asset.platformUrl,
          )
          const nativeDraft = probe.editor.pendingDraftRestore
          const exactEmptyBodyDraft = Boolean(
            publishing.execution.currentStepId === 'fill-body' &&
            probe.editor.recognized &&
            probe.platformAccountId === publishing.composer?.platformAccountId &&
            probe.editor.bodyTextLength === 0 &&
            probe.editor.images.length === 0 &&
            probe.editor.imageEnumerationComplete &&
            probe.selectors.restoreDraft &&
            nativeDraft?.content === '' &&
            nativeDraft.attachmentIdsUnique &&
            nativeDraft.uploads.length === publishing.assets.length &&
            publishing.assets.every(
              (asset, index) =>
                asset.status === 'uploaded' &&
                Boolean(asset.platformUrl && asset.verifiedAt) &&
                basename(asset.sourcePath) === nativeDraft.uploads[index]?.fileName &&
                asset.platformUrl === nativeDraft.uploads[index]?.platformUrl,
            ) &&
            publishing.sideEffects.filter(
              (effect) =>
                effect.kind === 'save-draft' &&
                effect.targetId.startsWith('autosave:fill-body:') &&
                effect.status === 'result-unknown',
            ).length === 1 &&
            !publishing.sideEffects.some((effect) => effect.kind === 'publish'),
          )
          if (exactEmptyBodyDraft && nativeDraft) {
            const reconciled = await this.webAffairService.reconcileRejectedJikeBodyWrite({
              workspaceId: input.workspaceId,
              affairId: input.affair.id,
              attemptId: attempt.id,
              executionGeneration: attempt.executionGeneration,
              launchOperationId: attempt.launchOperationId,
              nativeUploads: nativeDraft.uploads,
            })
            if (!reconciled.success || !reconciled.data.articlePublishing)
              throw new Error(
                reconciled.success ? '即刻正文对账状态缺失' : reconciled.error.message,
              )
            publishing = reconciled.data.articlePublishing
            await recordPlan({
              id: 'editor.open',
              status: 'completed',
              evidence:
                '即刻原生未发送草稿保留三张冻结图片且正文为空；先前正文动作未写入平台，允许恢复原生草稿后继续填写正文',
            })
          } else {
            const corruptedNativeDraft = Boolean(
              probe.editor.recognized &&
              probe.platformAccountId === publishing.composer?.platformAccountId &&
              probe.editor.bodyTextLength === 0 &&
              probe.editor.images.length === 0 &&
              probe.editor.imageEnumerationComplete &&
              probe.selectors.restoreDraft &&
              nativeDraft?.content === '' &&
              nativeDraft.attachmentIdsUnique === false &&
              nativeDraft.uploads.length === 1 &&
              unknown.length === 1 &&
              nativeDraft.uploads[0].fileName === basename(unknown[0].sourcePath) &&
              publishing.assets.some(
                (asset) =>
                  asset.id !== unknown[0].id &&
                  asset.status === 'uploaded' &&
                  Boolean(asset.platformUrl && asset.verifiedAt),
              ) &&
              !publishing.sideEffects.some((effect) => effect.kind === 'publish'),
            )
            if (corruptedNativeDraft && nativeDraft) {
              const rebuilt = await this.webAffairService.rebuildCorruptedJikeComposer({
                workspaceId: input.workspaceId,
                affairId: input.affair.id,
                attemptId: attempt.id,
                executionGeneration: attempt.executionGeneration,
                launchOperationId: attempt.launchOperationId,
                nativeFileName: nativeDraft.uploads[0].fileName,
                nativePlatformUrl: nativeDraft.uploads[0].platformUrl,
              })
              if (!rebuilt.success || !rebuilt.data.articlePublishing)
                throw new Error(rebuilt.success ? '即刻图集重建状态缺失' : rebuilt.error.message)
              publishing = rebuilt.data.articlePublishing
              await recordPlan({
                id: 'editor.open',
                status: 'completed',
                evidence: `即刻原生草稿仅剩 ${nativeDraft.uploads[0].fileName}，已确认附件 ID 覆盖；允许 Agent 先恢复并清空未发送图集，再按冻结顺序重建`,
              })
            } else {
              if (
                !probe.editor.recognized ||
                probe.platformAccountId !== publishing.composer?.platformAccountId ||
                probe.editor.bodyTextLength !== 0 ||
                probe.editor.images.length !== 0 ||
                !probe.editor.imageEnumerationComplete ||
                !probe.selectors.restoreDraft ||
                !nativeDraft ||
                nativeDraft.content !== '' ||
                !nativeDraft.attachmentIdsUnique ||
                unknown.length !== 1 ||
                nativeDraft.uploads.length !== 1 ||
                nativeDraft.uploads[0].fileName !== basename(unknown[0].sourcePath) ||
                publishing.sideEffects.some((effect) => effect.kind === 'publish')
              )
                throw new Error(
                  `即刻临时编辑器与平台未发送草稿不能唯一对应；不会恢复、重填、重传或再次发送。页面 ${probe.editor.recognized}；账号 ${probe.platformAccountId ?? 'unknown'} / ${publishing.composer?.platformAccountId ?? 'unknown'}；正文 ${probe.editor.bodyTextLength}；图片 ${probe.editor.images.length}；完整 ${probe.editor.imageEnumerationComplete}; restore ${probe.selectors.restoreDraft ?? 'missing'}；native ${nativeDraft?.content.length ?? -1}/${nativeDraft?.uploads.map((upload) => upload.fileName).join('|') ?? 'missing'}；unknown ${unknown.map((asset) => basename(asset.sourcePath)).join('|') || 'missing'}；publish ${publishing.sideEffects.filter((effect) => effect.kind === 'publish').length}`,
                )
              await recordPlan({
                id: 'editor.open',
                status: 'completed',
                evidence: `即刻原生未发送草稿唯一对应 ${nativeDraft.uploads[0].fileName} 与 ${nativeDraft.uploads[0].platformUrl}；允许 Agent 点击已签发的恢复草稿控件后重新核验`,
              })
            }
          }
        } else if (publishing.adapterId === 'bilibili') {
          const page = await access.acquire(tabId, 'bilibili_empty_retry_check')
          if (!page) throw new Error('B站原账号页面尚未连接，不能核验重试条件')
          const probe = await adapters.probe(
            page,
            undefined,
            undefined,
            publishing.assets,
            publishing.adapterId,
          )
          const bodyMatchesFrozen =
            probe.editor.bodyTextLength > 0
              ? (
                  await adapters.verifyBody(
                    page,
                    publishing.assets.some(
                      (asset) => asset.kind === 'local' && asset.status !== 'uploaded',
                    )
                      ? await prepareArticleUnresolvedBody(publishing)
                      : await prepareArticleBody(publishing),
                    [],
                    publishing.adapterId,
                  )
                ).textMatches
              : false
          const rebuiltLostComposer = canRebuildLostBilibiliComposer(
            publishing,
            probe,
            bodyMatchesFrozen,
          )
          if (rebuiltLostComposer) {
            const rebuilt = await this.webAffairService.rebuildLostBilibiliComposer({
              workspaceId: input.workspaceId,
              affairId: input.affair.id,
              attemptId: attempt.id,
              executionGeneration: attempt.executionGeneration,
              launchOperationId: attempt.launchOperationId,
              observedTitle: probe.title.value,
            })
            if (!rebuilt.success || !rebuilt.data.articlePublishing)
              throw new Error(rebuilt.success ? 'B站临时编辑器重建状态缺失' : rebuilt.error.message)
            publishing = rebuilt.data.articlePublishing
          }
          const resumesExactGallery = canResumeExactBilibiliComposer(publishing, probe)
          const resumesRebuiltComposer = canResumeRebuiltBilibiliComposer(
            publishing,
            probe,
            bodyMatchesFrozen,
          )
          if (!rebuiltLostComposer && resumesRebuiltComposer) {
            const reconciled = await this.webAffairService.rebuildLostBilibiliComposer({
              workspaceId: input.workspaceId,
              affairId: input.affair.id,
              attemptId: attempt.id,
              executionGeneration: attempt.executionGeneration,
              launchOperationId: attempt.launchOperationId,
              observedTitle: probe.title.value,
            })
            if (!reconciled.success || !reconciled.data.articlePublishing)
              throw new Error(
                reconciled.success ? 'B站重建副作用对账状态缺失' : reconciled.error.message,
              )
            publishing = reconciled.data.articlePublishing
          }
          if (
            !rebuiltLostComposer &&
            !canRetryEmptyBilibiliComposer(publishing, probe) &&
            !resumesExactGallery &&
            !resumesRebuiltComposer
          )
            throw new Error(
              `B站临时编辑器已有内容或上传结果尚未核清；不会重填、重传或再次发送。期望图片 ${publishing.assets.map((asset) => asset.platformUrl ?? 'missing').join(' | ')}；实际图片 ${probe.editor.images.map((image) => `${image.src}:${image.loaded}`).join(' | ')}；图集完整 ${probe.editor.imageEnumerationComplete === true}；正文 ${probe.editor.bodyTextLength} / 冻结匹配 ${bodyMatchesFrozen}；标题 ${probe.title.value || '空'}；步骤 ${publishing.execution.currentStepId}；发布副作用 ${publishing.sideEffects.filter((effect) => effect.kind === 'publish').length}`,
            )
          await recordPlan({
            id: 'editor.open',
            status: 'completed',
            evidence: rebuiltLostComposer
              ? '同账号临时编辑器的冻结正文仍逐字一致，但图集已全部丢失且从未派发发布；已回到上传步骤重建'
              : resumesRebuiltComposer
                ? 'main 已持久回退到上传步骤；同账号正文仍与冻结原稿一致、图集为空且尚无发布副作用，继续重建'
                : resumesExactGallery
                  ? '原账号编辑器保留与已验证 URL 完全一致的三图；正文标题为空且从未提交，允许从上传核验继续'
                  : '原账号编辑器当前为空；此前上传已经明确核对为缺失，仅允许继续未完成的上传',
          })
        } else if (publishing.adapterId === 'weibo') {
          const page = await access.acquire(tabId, 'weibo_confirmed_missing_retry_check')
          if (!page) throw new Error('微博原账号页面尚未连接，不能核验恢复条件')
          const probe = await adapters.probe(page, undefined, undefined, [], publishing.adapterId)
          if (!canRetryConfirmedMissingWeiboComposer(publishing, probe))
            throw new Error(
              '微博上传结果尚未核清，或原账号编辑器仍有内容。请先检查原编辑器中的待确认图片；只有明确确认图片缺失且从未提交的原任务才能补传。确认帖子未发布不能代替确认图片缺失。',
            )
          await recordPlan({
            id: 'editor.open',
            status: 'completed',
            evidence:
              '此前上传已通过图片缺失确认完成对账；原账号编辑器为空、没有正文写入或发布副作用，允许原任务补传未完成图片',
          })
        } else {
          throw new Error(
            '当前临时编辑器没有可恢复草稿身份。当前版本停止恢复；请保留页面现场，不会重填、重传或再次发送。',
          )
        }
      } else if (
        !['weibo', 'bilibili', 'jike'].includes(publishing.adapterId) &&
        input.resumed &&
        hasPlatformPublishingProgress(publishing)
      ) {
        throw new Error('任务已有平台写入但缺少原草稿编号或账号；请重新创建发布任务')
      } else {
        // Account entry URLs may point at the creator home. Use the real CSDN new-editor
        // entry only for a task with no platform progress; recovery above always finds its draft.
        await recordPlan({
          id: 'editor.open',
          status: 'running',
          evidence: publishingPlatform(publishing.adapterId).editorUrl,
        })
        if (
          !['weibo', 'bilibili', 'jike'].includes(publishing.adapterId) ||
          browserManager.getCurrentURL(tabId) !== publishingPlatform(publishing.adapterId).editorUrl
        ) {
          access.assertTarget(tabId)
          await browserManager.navigate(tabId, publishingPlatform(publishing.adapterId).editorUrl)
        }
        await recordPlan({
          id: 'editor.open',
          status: 'completed',
          evidence: browserManager.getCurrentURL(tabId),
        })
        // A cached URL, recent-draft redirect or reused account Tab is not ownership evidence.
        // Only this task's guarded first-save response may establish a new draft identity.
      }
      await access.acquire(tabId, 'article_publishing_launch', true)
      const viewIdentity = browserManager.getViewRuntimeIdentity(tabId)
      const pageBinding = access.binding(tabId)
      if (
        !viewIdentity ||
        !pageBinding ||
        (!playwrightBridge.onDemand &&
          pageBinding.connectionGeneration !== playwrightBridge.getConnectionGeneration()) ||
        pageBinding.webContentsId !== viewIdentity.webContentsId
      ) {
        throw new Error('账号浏览器 Runtime 身份未稳定绑定')
      }
      if (recoveredDraft && recovery) {
        const verified = await this.webAffairService.verifyArticlePublishingRecovery(
          {
            affairId: input.affair.id,
            attemptId: attempt.id,
            executionGeneration: attempt.executionGeneration,
            launchOperationId: attempt.launchOperationId,
            recoveryOperationId: recovery.operationId,
            draftId: recoveredDraft.draftId,
            url: recoveredDraft.url,
            platformAccountId: recoveredDraft.platformAccountId,
            normalizedTitle: recoveredDraft.normalizedTitle,
            saveState: 'saved',
            tabId,
            browserViewRuntimeGeneration: viewIdentity.browserViewRuntimeGeneration,
            webContentsId: viewIdentity.webContentsId,
            playwrightConnectionGeneration: pageBinding.connectionGeneration,
            playwrightPageBindingGeneration: pageBinding.generation,
          },
          input.workspaceId,
          { issueWritePermit: false },
          ...(playwrightBridge.onDemand ? ([access.evidenceGuard(tabId)] as const) : []),
        )
        if (!verified.success) throw new Error(verified.error.message)
      }

      const conversationId = publishingConversationId(input.affair)
      const runId = `run-${attempt.launchOperationId}`
      let terminalIdentity = agentBridge.getRuntimeIdentity(conversationId)
      let bound = false
      let boundAffair: WebAffair | null = null
      let launchedRunId: string | null = null
      let launchedBrowserTaskId: string | null = null
      let terminalEvent: { type: 'complete' | 'error'; reason: string } | null = null
      let terminalReconciliation: Promise<void> | null = null
      let disposed = false
      let dispose = (): void => undefined
      let resolveLaunchReady: (result: StartArticlePublishingTaskResult) => void = () => undefined
      let rejectLaunchReady: (error: Error) => void = () => undefined
      const launchReady = new Promise<StartArticlePublishingTaskResult>((resolve, reject) => {
        resolveLaunchReady = resolve
        rejectLaunchReady = reject
      })
      const reconcileTerminalOnce = (terminal: {
        type: 'complete' | 'error'
        reason: string
      }): Promise<void> => {
        if (terminalReconciliation) return terminalReconciliation
        disposed = true
        dispose()
        terminalReconciliation = this.reconcileAgentTerminal(
          input,
          conversationId,
          runId,
          terminalIdentity,
          terminal,
        ).finally(() => {
          this.removeActiveRuntime(attempt.id)
        })
        return terminalReconciliation
      }
      dispose = agentBridge.onRuntimeEvent((event) => {
        if (event.conversationId === conversationId && event.runId === runId) {
          this.observeAgentActivity(input.attemptId, event.type === 'stream')
        }
        if (
          disposed ||
          event.conversationId !== conversationId ||
          event.runId !== runId ||
          (event.type !== 'complete' && event.type !== 'error')
        ) {
          return
        }
        terminalEvent = {
          type: event.type,
          reason:
            event.type === 'complete'
              ? 'Agent Run 已结束，但发布事务尚未取得统一终态'
              : extractRuntimeError(event.data),
        }
        if (bound) {
          void reconcileTerminalOnce(terminalEvent)
        }
      })

      try {
        const agentPrompt = recoveredPublicationUrl
          ? `${input.prompt}\nmain 已按任务绑定的原稿或提交回执、平台账号和标题锁定公开结果：publicationUrl=${recoveredPublicationUrl}；只允许读回并完成发布核验。`
          : draftAnchor
            ? `${input.prompt}\nmain 已锁定平台草稿：draftUrl=${draftAnchor.url}；任何写入前必须确认当前页仍是该草稿，禁止切换到新稿或其他文章。`
            : input.prompt
        const runPromise = agentBridge.sendMessage(agentPrompt, conversationId, {
          automaticRuntime: true,
          runId,
          sessionId: null,
          workspaceRef: { kind: 'local', path: input.workspacePath },
          articlePublishingPolicy: {
            origin: 'article-publishing',
            workspaceId: input.workspaceId,
            affairId: input.affair.id,
            attemptId: attempt.id,
            executionGeneration: attempt.executionGeneration,
            launchOperationId: attempt.launchOperationId,
          },
          allowedTools: [
            'mcp__cclink_studio__browser_screenshot',
            'mcp__cclink_studio__browser_title',
            'mcp__cclink_studio__browser_input_value',
            'mcp__cclink_studio__browser_wait_for_selector',
            'mcp__cclink_studio__browser_click',
            'mcp__cclink_studio__browser_hover',
            'mcp__cclink_studio__browser_fill',
            'mcp__cclink_studio__browser_frame_execute',
            'mcp__cclink_studio__browser_select',
            'mcp__cclink_studio__browser_check',
            'mcp__cclink_studio__browser_uncheck',
            'mcp__cclink_studio__browser_press',
            'mcp__cclink_studio__browser_upload_file',
            'mcp__cclink_studio__browser_wait_for_navigation',
            'mcp__cclink_studio__browser_get_tab_info',
            'mcp__cclink_studio__editor_read',
            'mcp__cclink_studio__editor_list',
            'mcp__cclink_studio__web_affair_get',
            'mcp__cclink_studio__article_publishing_inspect_page',
            'mcp__cclink_studio__article_publishing_report_checkpoint',
            'mcp__cclink_studio__article_publishing_report_asset',
            'mcp__cclink_studio__web_affair_finish_attempt',
          ],
          disableBuiltinTools: true,
          resources: [
            {
              id: `browser-${tabId}`,
              kind: 'browser',
              label: `${publishingPlatform(publishing.adapterId).label}发布页`,
              ref: { type: 'browser', tabId, workspaceKey: input.workspacePath },
            },
          ],
          onRunPrepared: async (prepared) => {
            if (disposed) throw new Error('文章发布启动已经超时或取消')
            terminalIdentity = agentBridge.getRuntimeIdentity(conversationId)
            if (prepared.runId !== runId || !prepared.browserTaskRunId) {
              throw new Error('Agent 启动前没有创建绑定账号页的 BrowserTask')
            }
            launchedRunId = prepared.runId
            launchedBrowserTaskId = prepared.browserTaskRunId
            const browserTask = browserTaskRuntime.getTask(prepared.browserTaskRunId)
            if (!browserTask || browserTask.tabId !== tabId || browserTask.status !== 'running') {
              throw new Error('Agent 启动前的 BrowserTask 身份不匹配')
            }
            let currentViewIdentity = browserManager.getViewRuntimeIdentity(tabId)
            let currentPageBinding = access.binding(tabId)
            if (
              !currentViewIdentity ||
              !currentPageBinding ||
              (!playwrightBridge.onDemand &&
                currentPageBinding.connectionGeneration !==
                  playwrightBridge.getConnectionGeneration()) ||
              currentPageBinding.webContentsId !== currentViewIdentity.webContentsId
            ) {
              throw new Error('BrowserTask 创建后页面 Runtime 身份未稳定绑定')
            }
            let launchRecoveryVerification:
              | {
                  recoveryOperationId: string
                  draftId: string
                  url: string
                  platformAccountId: string
                  normalizedTitle: string
                  images?: Array<{ src: string; loaded?: boolean }>
                  imageEnumerationComplete?: boolean
                  saveState: 'saved'
                }
              | undefined
            if (recoveredDraft && recovery) {
              for (
                let verificationAttempt = 1;
                verificationAttempt <= 3;
                verificationAttempt += 1
              ) {
                const sampledView = currentViewIdentity
                const sampledPage = currentPageBinding
                const page = access.page(tabId)
                if (!page || page.isClosed()) {
                  throw new Error('BrowserTask 创建后恢复草稿页面不可用')
                }
                // onRunPrepared can outlive the launch timeout while the probe is in flight.
                if (disposed) throw new Error('文章发布启动已经超时或取消')
                const draft = recoveredDraft
                const refreshedDraft = await this.withAdapterLease((snapshot) =>
                  this.recoveryCoordinator(snapshot, publishing.adapterId).verifyExactDraftPage({
                    page,
                    expectedDraftId: draft.draftId,
                    expectedPlatformAccountId: draft.platformAccountId,
                    expectedTitle: draft.normalizedTitle,
                  }),
                )
                if (disposed) throw new Error('文章发布启动已经超时或取消')
                const verifiedView = browserManager.getViewRuntimeIdentity(tabId)
                const verifiedPage = access.binding(tabId)
                if (!verifiedView || !verifiedPage) {
                  throw new Error('恢复草稿核验后 Page Runtime 不可用')
                }
                if (
                  sampledView.browserViewRuntimeGeneration ===
                    verifiedView.browserViewRuntimeGeneration &&
                  sampledView.webContentsId === verifiedView.webContentsId &&
                  sampledView.documentGeneration === verifiedView.documentGeneration &&
                  access.page(tabId) === page &&
                  sampledPage.connectionGeneration === verifiedPage.connectionGeneration &&
                  sampledPage.generation === verifiedPage.generation &&
                  verifiedPage.webContentsId === verifiedView.webContentsId
                ) {
                  currentViewIdentity = verifiedView
                  currentPageBinding = verifiedPage
                  launchRecoveryVerification = {
                    recoveryOperationId: recovery.operationId,
                    draftId: refreshedDraft.draftId,
                    url: refreshedDraft.url,
                    platformAccountId: refreshedDraft.platformAccountId,
                    normalizedTitle: refreshedDraft.normalizedTitle,
                    images: refreshedDraft.images,
                    imageEnumerationComplete: refreshedDraft.imageEnumerationComplete,
                    saveState: 'saved',
                  }
                  break
                }
                currentViewIdentity = verifiedView
                currentPageBinding = verifiedPage
              }
              if (!launchRecoveryVerification) {
                throw new Error('恢复草稿核验期间 Page Runtime 连续改代，已停止启动 Agent')
              }
            }
            const correlationPatch = {
              accountId: attempt.accountId,
              allowedOrigins: publishingPlatform(publishing.adapterId).origins,
              affairId: input.affair.id,
              affairNodeId: attempt.nodeId,
              affairAttemptId: attempt.id,
              affairExecutionGeneration: attempt.executionGeneration,
              affairLaunchOperationId: attempt.launchOperationId,
              browserViewRuntimeGeneration: currentViewIdentity.browserViewRuntimeGeneration,
              webContentsId: currentViewIdentity.webContentsId,
              playwrightConnectionGeneration: currentPageBinding.connectionGeneration,
              playwrightPageBindingGeneration: currentPageBinding.generation,
            }
            if (recoveryLease) {
              browserTaskRuntime.transferAccountRecoveryLeaseToTask(
                recoveryLease.id,
                browserTask.id,
                correlationPatch,
              )
            } else {
              browserTaskRuntime.updateCorrelation(browserTask.id, correlationPatch)
            }
            const boundAt = new Date().toISOString()
            const common = {
              attemptId: attempt.id,
              executionGeneration: attempt.executionGeneration,
              launchOperationId: attempt.launchOperationId,
              status: 'active' as const,
              boundAt,
              lastObservedAt: boundAt,
            }
            const runtimeBindings: WebAffairRuntimeBinding[] = [
              {
                ...common,
                id: randomUUID(),
                kind: 'agent-run',
                conversationId,
                agentRunId: prepared.runId,
                agentRuntimeEpoch: terminalIdentity.agentRuntimeEpoch,
                agentRuntimeBindingKey: terminalIdentity.agentRuntimeBindingKey,
              },
              {
                ...common,
                id: randomUUID(),
                kind: 'browser-tab',
                tabId,
                browserViewRuntimeGeneration: currentViewIdentity.browserViewRuntimeGeneration,
                webContentsId: currentViewIdentity.webContentsId,
              },
              {
                ...common,
                id: randomUUID(),
                kind: 'browser-task',
                browserTaskRunId: browserTask.id,
                tabId,
                browserViewRuntimeGeneration: currentViewIdentity.browserViewRuntimeGeneration,
                webContentsId: currentViewIdentity.webContentsId,
                playwrightConnectionGeneration: currentPageBinding.connectionGeneration,
                playwrightPageBindingGeneration: currentPageBinding.generation,
              },
            ]
            const isLaunchCurrent = () => !disposed && this.lifecycleGeneration === launchGeneration
            const bindingIsCurrent = () =>
              isLaunchCurrent() &&
              access.binding(tabId)?.page === currentPageBinding.page &&
              browserManager.getViewRuntimeIdentity(tabId)?.documentGeneration ===
                currentViewIdentity.documentGeneration
            const boundResult = await this.webAffairService.bindArticlePublishingRuntime(
              input.affair.id,
              attempt.id,
              attempt.executionGeneration,
              attempt.launchOperationId,
              runtimeBindings,
              input.workspaceId,
              ...(launchRecoveryVerification || playwrightBridge.onDemand
                ? ([launchRecoveryVerification] as const)
                : []),
              ...(playwrightBridge.onDemand ? ([bindingIsCurrent] as const) : []),
            )
            if (!isLaunchCurrent())
              throw new Error('发布服务已关闭或启动已取消，拒绝登记活动 Runtime')
            if (!boundResult.success) throw new Error(boundResult.error.message)
            boundAffair = boundResult.data
            bound = true
            const observedAt = Date.now()
            this.activeRuntimes.set(attempt.id, {
              workspaceId: input.workspaceId,
              affairId: input.affair.id,
              attemptId: attempt.id,
              executionGeneration: attempt.executionGeneration,
              launchOperationId: attempt.launchOperationId,
              conversationId,
              agentRunId: prepared.runId,
              agentRuntimeBindingKey: terminalIdentity.agentRuntimeBindingKey,
              agentRuntimeEpoch: terminalIdentity.agentRuntimeEpoch,
              browserTaskRunId: browserTask.id,
              tabId,
              browserViewRuntimeGeneration: currentViewIdentity.browserViewRuntimeGeneration,
              webContentsId: currentViewIdentity.webContentsId,
              playwrightConnectionGeneration: currentPageBinding.connectionGeneration,
              playwrightPageBindingGeneration: currentPageBinding.generation,
              lastOwnerAt: observedAt,
              lastProgressAt: observedAt,
              continuationUsed: false,
            })
            const latestIdentity = this.latestPageRuntimeIdentities.get(tabId)
            if (latestIdentity) await this.scheduleBrowserRuntimeRebind(latestIdentity)
            const pendingRebind = this.runtimeRebindQueues.get(attempt.id)
            if (pendingRebind) await pendingRebind
            const settledRuntime = this.activeRuntimes.get(attempt.id)
            const settledTask = browserTaskRuntime.getTask(browserTask.id)
            const settledView = browserManager.getViewRuntimeIdentity(tabId)
            const settledPage = access.binding(tabId)
            if (
              settledRuntime?.browserTaskRunId !== browserTask.id ||
              settledTask?.status !== 'running' ||
              settledTask.correlation?.browserViewRuntimeGeneration !==
                settledRuntime.browserViewRuntimeGeneration ||
              settledTask.correlation?.webContentsId !== settledRuntime.webContentsId ||
              settledTask.correlation?.playwrightConnectionGeneration !==
                settledRuntime.playwrightConnectionGeneration ||
              settledTask.correlation?.playwrightPageBindingGeneration !==
                settledRuntime.playwrightPageBindingGeneration ||
              settledView?.browserViewRuntimeGeneration !==
                settledRuntime.browserViewRuntimeGeneration ||
              settledView.webContentsId !== settledRuntime.webContentsId ||
              settledPage?.webContentsId !== settledRuntime.webContentsId ||
              settledPage.connectionGeneration !== settledRuntime.playwrightConnectionGeneration ||
              settledPage.generation !== settledRuntime.playwrightPageBindingGeneration
            ) {
              throw new Error('Agent 工具开放前 Page Runtime 尚未收敛到同一精确身份')
            }
            const settledSnapshot = this.webAffairService.getProjectSnapshot(input.workspaceId)
            const settledAffair = settledSnapshot.success
              ? settledSnapshot.data.affairs.find((candidate) => candidate.id === input.affair.id)
              : undefined
            if (!settledAffair) throw new Error('Agent 工具开放前无法读取发布事务')
            boundAffair = settledAffair
            resolveLaunchReady({
              affair: settledAffair,
              attemptId: attempt.id,
              resumed: input.resumed,
              executionGeneration: attempt.executionGeneration,
              launchOperationId: attempt.launchOperationId,
              conversationId,
              agentRunId: prepared.runId,
              browserTaskRunId: browserTask.id,
              browserTabId: tabId,
              agentPrompt,
            })
          },
        })
        void runPromise
          .then(() => {
            // sendMessage() resolves after the backend accepted the run. The actual terminal
            // state is emitted independently through onRuntimeEvent and is the only terminal
            // source allowed to reconcile the publishing Attempt.
            if (!bound || !boundAffair || launchedBrowserTaskId === null) {
              rejectLaunchReady(new Error('Agent Runtime 未在执行前完成持久绑定'))
            }
          })
          .catch((error) => {
            const reason = error instanceof Error ? error.message : String(error)
            if (bound) {
              void reconcileTerminalOnce(
                terminalEvent ?? { type: 'error', reason: `Agent Run 后台执行失败：${reason}` },
              )
              return
            }
            disposed = true
            dispose()
            if (launchedBrowserTaskId) {
              try {
                browserTaskRuntime.cancelTask(launchedBrowserTaskId)
              } catch {
                // BrowserTask 可能已由 AgentBridge 收敛。
              }
            }
            rejectLaunchReady(error instanceof Error ? error : new Error(reason))
          })
        return {
          success: true,
          data: await withTimeout(
            launchReady,
            RUNTIME_BIND_TIMEOUT_MS,
            'Agent Runtime 未在 15 秒内完成持久绑定',
          ),
        }
      } catch (error) {
        disposed = true
        dispose()
        if (!bound && launchedBrowserTaskId) {
          try {
            browserTaskRuntime.cancelTask(launchedBrowserTaskId)
          } catch {
            // 启动回滚只取消本次精确 task；已终态或已被 owner 清理时无需重复处理。
          }
        }
        if (!bound) {
          await agentBridge.abort(conversationId, launchedRunId ?? runId).catch(() => undefined)
        }
        throw error
      }
    } finally {
      access.release()
    }
  }

  private ensureRuntimeObservers(
    agentBridge: AgentBridge,
    browserManager: BrowserManager,
    browserTaskRuntime: BrowserTaskRuntime,
  ): void {
    if (this.runtimeObserversInstalled) return
    this.runtimeObserversInstalled = true
    this.runtimeDisposers.push(
      browserTaskRuntime.onTaskChanged((task) => this.observeBrowserTask(task)),
      browserTaskRuntime.onActionLogChanged((log) => this.observeBrowserAction(log)),
      browserManager.onPageRuntimeBound((identity) => {
        void this.scheduleBrowserRuntimeRebind(identity).catch((error) =>
          console.warn('[ArticlePublishing] Page Runtime 重绑定失败:', {
            tabId: identity.tabId,
            error: error instanceof Error ? error.message : String(error),
          }),
        )
      }),
      agentBridge.onRuntimeEvent((event) => {
        if (!event.runId) return
        for (const runtime of this.activeRuntimes.values()) {
          if (runtime.conversationId !== event.conversationId || runtime.agentRunId !== event.runId)
            continue
          runtime.lastOwnerAt = Date.now()
          if (event.type === 'stream') runtime.lastProgressAt = runtime.lastOwnerAt
        }
      }),
    )
    this.watchdogTimer = setInterval(() => void this.runWatchdog(), WATCHDOG_INTERVAL_MS)
    this.watchdogTimer.unref?.()
  }

  private scheduleBrowserRuntimeRebind(identity: BrowserPageRuntimeBindingIdentity): Promise<void> {
    const latest = this.latestPageRuntimeIdentities.get(identity.tabId)
    if (
      !latest ||
      identity.browserViewRuntimeGeneration > latest.browserViewRuntimeGeneration ||
      (identity.browserViewRuntimeGeneration === latest.browserViewRuntimeGeneration &&
        identity.webContentsId === latest.webContentsId &&
        (identity.playwrightConnectionGeneration > latest.playwrightConnectionGeneration ||
          (identity.playwrightConnectionGeneration === latest.playwrightConnectionGeneration &&
            identity.playwrightPageBindingGeneration >= latest.playwrightPageBindingGeneration)))
    ) {
      this.latestPageRuntimeIdentities.set(identity.tabId, identity)
    }
    const pending: Promise<void>[] = []
    for (const runtime of this.activeRuntimes.values()) {
      if (!this.isNewerPageRuntimeIdentity(runtime, identity)) continue
      const browserTaskRuntime = this.runtimeDependencies?.getBrowserTaskRuntime()
      if (!browserTaskRuntime) continue
      const task = browserTaskRuntime?.getTask(runtime.browserTaskRunId)
      if (
        task?.status !== 'running' ||
        task.correlation?.affairExecutionGeneration !== runtime.executionGeneration ||
        task.correlation?.affairLaunchOperationId !== runtime.launchOperationId
      ) {
        continue
      }
      // Synchronously move the BrowserTask fence first. Until the durable WebAffair binding
      // catches up, policy resolution fails closed instead of allowing the old permit to write
      // through a newly claimed Page.
      const bridge = this.runtimeDependencies?.getPlaywrightBridge()
      if (bridge?.onDemand) {
        const signal = browserTaskRuntime.getTaskAutomationSignal(task.id)
        const binding = bridge.getGrantedViewBinding(identity.tabId, signal)
        if (
          !signal ||
          !binding ||
          binding.generation !== identity.playwrightPageBindingGeneration ||
          binding.connectionGeneration !== identity.playwrightConnectionGeneration ||
          binding.webContentsId !== identity.webContentsId
        )
          continue
        if (task.correlation.playwrightPageBindingGeneration === binding.generation) {
          const pendingRebind = this.runtimeRebindQueues.get(runtime.attemptId)
          if (pendingRebind) pending.push(pendingRebind)
          continue
        }
        browserTaskRuntime.advanceAutomationBinding(task.id, signal, identity)
      } else
        browserTaskRuntime.updateCorrelation(runtime.browserTaskRunId, {
          browserViewRuntimeGeneration: identity.browserViewRuntimeGeneration,
          webContentsId: identity.webContentsId,
          playwrightConnectionGeneration: identity.playwrightConnectionGeneration,
          playwrightPageBindingGeneration: identity.playwrightPageBindingGeneration,
        })
      const previous = this.runtimeRebindQueues.get(runtime.attemptId) ?? Promise.resolve()
      const queued = previous
        .catch(() => undefined)
        .then(() =>
          this.withAdapterLease((adapters) =>
            this.rebindBrowserRuntime(adapters, runtime, identity),
          ),
        )
        .catch(async (error) => {
          await this.recordRuntimeRebindFailure(runtime, identity, error)
          throw error
        })
        .finally(() => {
          if (this.runtimeRebindQueues.get(runtime.attemptId) === queued) {
            this.runtimeRebindQueues.delete(runtime.attemptId)
          }
        })
      this.runtimeRebindQueues.set(runtime.attemptId, queued)
      pending.push(queued)
    }
    return Promise.all(pending).then(() => undefined)
  }

  private async recordRuntimeRebindFailure(
    runtime: ActivePublishingRuntime,
    identity: BrowserPageRuntimeBindingIdentity,
    error: unknown,
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error)
    const snapshot = this.webAffairService.getProjectSnapshot(runtime.workspaceId)
    const current = snapshot.success
      ? snapshot.data.affairs.find((affair) => affair.id === runtime.affairId)?.articlePublishing
          ?.executionProtocol.current
      : undefined
    if (!current) return
    await this.webAffairService.failArticlePublishingCurrentOperation({
      workspaceId: runtime.workspaceId,
      affairId: runtime.affairId,
      attemptId: runtime.attemptId,
      executionGeneration: runtime.executionGeneration,
      launchOperationId: runtime.launchOperationId,
      expectedOperationRunId: current.operationRunId,
      expectedOperationRevision: current.revision,
      failure: {
        category: 'studio-runtime',
        code: 'studio_runtime.page_rebind_failed',
        message: `Page Runtime 重绑定失败：${message}`,
        mismatches: [
          {
            field: 'browserViewRuntimeGeneration',
            expected: identity.browserViewRuntimeGeneration,
            actual: runtime.browserViewRuntimeGeneration,
          },
          {
            field: 'webContentsId',
            expected: identity.webContentsId,
            actual: runtime.webContentsId,
          },
          {
            field: 'playwrightConnectionGeneration',
            expected: identity.playwrightConnectionGeneration,
            actual: runtime.playwrightConnectionGeneration,
          },
          {
            field: 'playwrightPageBindingGeneration',
            expected: identity.playwrightPageBindingGeneration,
            actual: runtime.playwrightPageBindingGeneration,
          },
        ],
      },
    })
  }

  private async rebindBrowserRuntime(
    adapters: PublishingAdapterLike,
    runtime: ActivePublishingRuntime,
    identity: BrowserPageRuntimeBindingIdentity,
  ): Promise<void> {
    if (this.activeRuntimes.get(runtime.attemptId) !== runtime) return
    if (!this.isNewerPageRuntimeIdentity(runtime, identity)) return
    const browserTaskRuntime = this.runtimeDependencies?.getBrowserTaskRuntime()
    const browserManager = this.runtimeDependencies?.getBrowserManager()
    const playwrightBridge = this.runtimeDependencies?.getPlaywrightBridge()
    if (!browserTaskRuntime || !browserManager || !playwrightBridge) return
    const task = browserTaskRuntime.getTask(runtime.browserTaskRunId)
    if (
      task?.status !== 'running' ||
      task.correlation?.affairExecutionGeneration !== runtime.executionGeneration ||
      task.correlation?.affairLaunchOperationId !== runtime.launchOperationId
    ) {
      return
    }

    const snapshot = this.webAffairService.getProjectSnapshot(runtime.workspaceId)
    const affair = snapshot.success
      ? snapshot.data.affairs.find((candidate) => candidate.id === runtime.affairId)
      : undefined
    const rebindDocument = browserManager.getViewRuntimeIdentity(runtime.tabId)?.documentGeneration
    const publishingBeforeRebind = affair?.articlePublishing
    const recovery = publishingBeforeRebind?.draft?.recovery
    let recoveryVerification:
      | {
          recoveryOperationId: string
          draftId: string
          url: string
          platformAccountId: string
          normalizedTitle: string
          saveState: 'saved'
        }
      | undefined
    if (
      recovery?.executionGeneration === runtime.executionGeneration &&
      publishingBeforeRebind?.draft?.platformDraftId &&
      publishingBeforeRebind.draft.platformAccountId
    ) {
      const page = publishingTaskPage(
        playwrightBridge,
        browserTaskRuntime,
        runtime.browserTaskRunId,
        runtime.tabId,
      )
      if (!page || page.isClosed()) throw new Error('Page Runtime 重绑定后恢复草稿页面不可用')
      const observedView = browserManager.getViewRuntimeIdentity(runtime.tabId)
      const verifiedDraft = await this.recoveryCoordinator(
        adapters,
        publishingBeforeRebind.adapterId,
      ).verifyExactDraftPage({
        page,
        expectedDraftId: publishingBeforeRebind.draft.platformDraftId,
        expectedPlatformAccountId: publishingBeforeRebind.draft.platformAccountId,
        expectedTitle: recovery.expectedTitle,
      })
      const currentView = browserManager.getViewRuntimeIdentity(runtime.tabId)
      const currentPage = publishingTaskBinding(
        playwrightBridge,
        browserTaskRuntime,
        runtime.browserTaskRunId,
        runtime.tabId,
      )
      if (
        !currentView ||
        !currentPage ||
        currentView.browserViewRuntimeGeneration !== identity.browserViewRuntimeGeneration ||
        currentView.documentGeneration !== observedView?.documentGeneration ||
        publishingTaskPage(
          playwrightBridge,
          browserTaskRuntime,
          runtime.browserTaskRunId,
          runtime.tabId,
        ) !== page ||
        currentView.webContentsId !== identity.webContentsId ||
        currentPage.connectionGeneration !== identity.playwrightConnectionGeneration ||
        currentPage.generation !== identity.playwrightPageBindingGeneration ||
        currentPage.webContentsId !== identity.webContentsId
      ) {
        throw new Error('恢复草稿核验期间 Page Runtime 再次变化')
      }
      recoveryVerification = {
        recoveryOperationId: recovery.operationId,
        draftId: verifiedDraft.draftId,
        url: verifiedDraft.url,
        platformAccountId: verifiedDraft.platformAccountId,
        normalizedTitle: verifiedDraft.normalizedTitle,
        saveState: 'saved',
      }
    }

    const reboundIsCurrent = () => {
      const current = publishingTaskBinding(
        playwrightBridge,
        browserTaskRuntime,
        runtime.browserTaskRunId,
        runtime.tabId,
      )
      return (
        this.activeRuntimes.get(runtime.attemptId) === runtime &&
        current?.generation === identity.playwrightPageBindingGeneration &&
        current.connectionGeneration === identity.playwrightConnectionGeneration &&
        current.webContentsId === identity.webContentsId &&
        browserManager.getViewRuntimeIdentity(runtime.tabId)?.documentGeneration === rebindDocument
      )
    }
    const rebound = await this.webAffairService.rebindArticlePublishingBrowserRuntime(
      {
        workspaceId: runtime.workspaceId,
        affairId: runtime.affairId,
        attemptId: runtime.attemptId,
        executionGeneration: runtime.executionGeneration,
        launchOperationId: runtime.launchOperationId,
        browserTaskRunId: runtime.browserTaskRunId,
        tabId: runtime.tabId,
        previousBrowserViewRuntimeGeneration: runtime.browserViewRuntimeGeneration,
        previousWebContentsId: runtime.webContentsId,
        browserViewRuntimeGeneration: identity.browserViewRuntimeGeneration,
        webContentsId: identity.webContentsId,
        previousPlaywrightConnectionGeneration: runtime.playwrightConnectionGeneration,
        previousPlaywrightPageBindingGeneration: runtime.playwrightPageBindingGeneration,
        playwrightConnectionGeneration: identity.playwrightConnectionGeneration,
        playwrightPageBindingGeneration: identity.playwrightPageBindingGeneration,
        ...(recoveryVerification ? { recoveryVerification } : {}),
      },
      ...(playwrightBridge.onDemand ? ([reboundIsCurrent] as const) : []),
    )
    if (playwrightBridge.onDemand && !reboundIsCurrent()) throw new Error('页面重绑定已过期')
    if (!rebound.success) throw new Error(rebound.error.message)

    if (!playwrightBridge.onDemand)
      browserTaskRuntime.updateCorrelation(runtime.browserTaskRunId, {
        browserViewRuntimeGeneration: identity.browserViewRuntimeGeneration,
        webContentsId: identity.webContentsId,
        playwrightConnectionGeneration: identity.playwrightConnectionGeneration,
        playwrightPageBindingGeneration: identity.playwrightPageBindingGeneration,
      })
    runtime.browserViewRuntimeGeneration = identity.browserViewRuntimeGeneration
    runtime.webContentsId = identity.webContentsId
    runtime.playwrightConnectionGeneration = identity.playwrightConnectionGeneration
    runtime.playwrightPageBindingGeneration = identity.playwrightPageBindingGeneration
    runtime.lastOwnerAt = Date.now()

    console.info('[ArticlePublishing] Page Runtime owner 已收敛到当前绑定:', {
      affairId: runtime.affairId,
      attemptId: runtime.attemptId,
      tabId: runtime.tabId,
      browserViewRuntimeGeneration: runtime.browserViewRuntimeGeneration,
      webContentsId: runtime.webContentsId,
      playwrightConnectionGeneration: runtime.playwrightConnectionGeneration,
      playwrightPageBindingGeneration: runtime.playwrightPageBindingGeneration,
    })
    await this.probeRuntime(runtime)
  }

  private isNewerPageRuntimeIdentity(
    runtime: ActivePublishingRuntime,
    identity: BrowserPageRuntimeBindingIdentity,
  ): boolean {
    if (runtime.tabId !== identity.tabId) return false
    if (identity.browserViewRuntimeGeneration < runtime.browserViewRuntimeGeneration) return false
    if (
      identity.browserViewRuntimeGeneration === runtime.browserViewRuntimeGeneration &&
      identity.webContentsId !== runtime.webContentsId
    ) {
      return false
    }
    if (identity.playwrightConnectionGeneration < runtime.playwrightConnectionGeneration) {
      return false
    }
    if (
      identity.playwrightConnectionGeneration === runtime.playwrightConnectionGeneration &&
      identity.playwrightPageBindingGeneration <= runtime.playwrightPageBindingGeneration
    ) {
      return false
    }
    return true
  }

  private observeAgentActivity(attemptId: string, progress: boolean): void {
    const runtime = this.activeRuntimes.get(attemptId)
    if (!runtime) return
    runtime.lastOwnerAt = Date.now()
    if (progress) runtime.lastProgressAt = runtime.lastOwnerAt
  }

  private observeBrowserTask(task: BrowserTaskRun): void {
    const attemptId = task.correlation?.affairAttemptId
    const runtime = attemptId ? this.activeRuntimes.get(attemptId) : undefined
    if (!runtime || task.id !== runtime.browserTaskRunId) return
    if (
      task.correlation?.affairExecutionGeneration !== runtime.executionGeneration ||
      task.correlation?.affairLaunchOperationId !== runtime.launchOperationId
    )
      return
    runtime.lastOwnerAt = Date.now()
    if (task.status === 'running') runtime.lastProgressAt = runtime.lastOwnerAt
  }

  private observeBrowserAction(log: BrowserActionLog): void {
    const runtime = [...this.activeRuntimes.values()].find(
      (candidate) => candidate.browserTaskRunId === log.taskRunId,
    )
    if (!runtime) return
    runtime.lastOwnerAt = Date.now()
    runtime.lastProgressAt = runtime.lastOwnerAt
  }

  private async runWatchdog(): Promise<void> {
    for (const runtime of [...this.activeRuntimes.values()]) {
      await this.probeRuntime(runtime).catch((error) =>
        console.warn('[ArticlePublishing] Runtime 看门狗核验失败:', error),
      )
    }
  }

  private async probeRuntime(
    runtime: ActivePublishingRuntime,
    trigger: 'watchdog' | 'user-check' = 'watchdog',
  ): Promise<void> {
    const dependencies = this.runtimeDependencies
    const agentBridge = dependencies?.getAgentBridge()
    const browserManager = dependencies?.getBrowserManager()
    const browserTaskRuntime = dependencies?.getBrowserTaskRuntime()
    const playwrightBridge = dependencies?.getPlaywrightBridge()
    if (!agentBridge || !browserManager || !browserTaskRuntime || !playwrightBridge) return

    const snapshot = this.webAffairService.getProjectSnapshot(runtime.workspaceId)
    const affair = snapshot.success
      ? snapshot.data.affairs.find((candidate) => candidate.id === runtime.affairId)
      : undefined
    const attempt = affair?.attempts.find((candidate) => candidate.id === runtime.attemptId)
    const execution = affair?.articlePublishing?.execution
    if (
      !attempt ||
      attempt.executionGeneration !== runtime.executionGeneration ||
      attempt.launchOperationId !== runtime.launchOperationId ||
      !['running-ai', 'checking-runtime'].includes(attempt.status)
    ) {
      this.removeActiveRuntime(runtime.attemptId)
      return
    }

    const agent = agentBridge.getRunStatus(runtime.conversationId, runtime.agentRunId)
    const agentIdentity = agentBridge.getRuntimeIdentity(runtime.conversationId)
    const task = browserTaskRuntime.getTask(runtime.browserTaskRunId)
    const view = browserManager.getViewRuntimeIdentity(runtime.tabId)
    const page = publishingTaskBinding(
      playwrightBridge,
      browserTaskRuntime,
      runtime.browserTaskRunId,
      runtime.tabId,
    )
    const ownerHealthy = Boolean(
      agent?.status === 'running' &&
      agentIdentity.agentRuntimeEpoch === runtime.agentRuntimeEpoch &&
      agentIdentity.agentRuntimeBindingKey === runtime.agentRuntimeBindingKey &&
      task?.status === 'running' &&
      task.correlation?.affairExecutionGeneration === runtime.executionGeneration &&
      task.correlation?.affairLaunchOperationId === runtime.launchOperationId &&
      view?.browserViewRuntimeGeneration === runtime.browserViewRuntimeGeneration &&
      view.webContentsId === runtime.webContentsId &&
      page?.generation === runtime.playwrightPageBindingGeneration &&
      page.webContentsId === runtime.webContentsId &&
      (playwrightBridge.onDemand
        ? page.connectionGeneration === runtime.playwrightConnectionGeneration
        : playwrightBridge.isConnected() &&
          playwrightBridge.getConnectionGeneration() === runtime.playwrightConnectionGeneration),
    )
    const now = Date.now()
    if (ownerHealthy) runtime.lastOwnerAt = now
    const ownerExpired = !ownerHealthy || now - runtime.lastOwnerAt >= OWNER_LEASE_MS
    const progressExpired = now - runtime.lastProgressAt >= PROGRESS_LEASE_MS

    if (
      trigger === 'user-check' &&
      (execution?.status === 'running' || execution?.status === 'checking-runtime')
    ) {
      await this.submitRuntimeReconciliation(runtime, {
        phase: ownerHealthy && !progressExpired ? 'user-healthy' : 'user-resolved',
        source: 'user-check',
        observedStatus:
          ownerHealthy && !progressExpired
            ? 'healthy'
            : ownerHealthy
              ? 'owner-alive-no-progress'
              : 'owner-lost',
        reasonCode:
          ownerHealthy && !progressExpired
            ? 'RUNTIME_HEALTHY'
            : ownerHealthy
              ? 'NO_VERIFIABLE_PROGRESS'
              : 'RUNTIME_ORPHAN_CONFIRMED',
        reason:
          ownerHealthy && !progressExpired
            ? '用户主动核验已确认当前 Agent、BrowserTask、Tab 与 CDP 绑定健康'
            : ownerHealthy
              ? '用户主动核验确认 Runtime 长期没有可验证进度，已安全中断；可从当前步骤重试'
              : '用户主动核验确认当前运行绑定失主，任务已安全中断',
        observedAt: now,
      })
      return
    }

    if (execution?.status === 'running' && (ownerExpired || progressExpired)) {
      await this.submitRuntimeReconciliation(runtime, {
        phase: 'suspected',
        observedStatus: ownerHealthy ? 'owner-alive' : 'owner-lost',
        reasonCode: ownerHealthy ? 'PROGRESS_LEASE_EXPIRED' : 'RUNTIME_OWNER_LOST',
        reason: ownerHealthy
          ? 'Runtime 仍响应但任务长期没有可验证进度，已冻结网页写入并等待核验'
          : 'Agent、BrowserTask、Tab 或 CDP 的当前绑定已失效，正在核验',
        observedAt: now,
      })
      return
    }
    if (execution?.status !== 'checking-runtime') return
    const suspectedAt = Date.parse(execution.runtimeCheck?.suspectedAt ?? '')
    if (ownerHealthy && !progressExpired) {
      await this.submitRuntimeReconciliation(runtime, {
        phase: 'healthy',
        source: 'user-check',
        observedStatus: 'healthy',
        reasonCode: 'RUNTIME_HEALTHY',
        reason: '主进程已重新确认当前 Agent、BrowserTask、Tab 与 CDP 绑定健康',
        observedAt: now,
      })
      return
    }
    if (Number.isFinite(suspectedAt) && now - suspectedAt < RUNTIME_PROBE_MS) return
    await this.submitRuntimeReconciliation(runtime, {
      phase: 'resolved',
      observedStatus: ownerHealthy ? 'owner-alive-no-progress' : 'owner-lost',
      reasonCode: ownerHealthy ? 'NO_VERIFIABLE_PROGRESS' : 'RUNTIME_ORPHAN_CONFIRMED',
      reason: ownerHealthy
        ? 'Runtime 仍响应但持续没有可验证进度，已安全中断；可从当前步骤重试'
        : '主进程已确认当前运行绑定失主，任务已安全中断',
      observedAt: now,
    })
  }

  private async submitRuntimeReconciliation(
    runtime: ActivePublishingRuntime,
    input: {
      phase: string
      source?: 'lease-expired' | 'user-check'
      observedStatus: string
      reasonCode: string
      reason: string
      observedAt: number
    },
  ): Promise<void> {
    const eventId = stableRuntimeEventId(
      runtime.attemptId,
      runtime.executionGeneration,
      runtime.launchOperationId,
      `watchdog:${input.phase}:${input.reasonCode}:${Math.floor(input.observedAt / RUNTIME_PROBE_MS)}`,
    )
    let lastError: string | undefined
    for (let attemptNumber = 1; attemptNumber <= 3; attemptNumber += 1) {
      const result = await this.webAffairService.reconcileArticlePublishingRuntime({
        eventId,
        workspaceId: runtime.workspaceId,
        affairId: runtime.affairId,
        attemptId: runtime.attemptId,
        executionGeneration: runtime.executionGeneration,
        launchOperationId: runtime.launchOperationId,
        source: input.source ?? 'lease-expired',
        observedAt: new Date(input.observedAt).toISOString(),
        observedStatus: input.observedStatus,
        lastOwnerAt: new Date(runtime.lastOwnerAt).toISOString(),
        lastProgressAt: new Date(runtime.lastProgressAt).toISOString(),
        probeDeadline: new Date(input.observedAt + RUNTIME_PROBE_MS).toISOString(),
        reasonCode: input.reasonCode,
        reason: input.reason,
      })
      if (result.success) return
      lastError = result.error.message
      if (result.error.code !== 'STORAGE_UNAVAILABLE') break
      await new Promise((resolve) => setTimeout(resolve, attemptNumber * 250))
    }
    console.warn('[ArticlePublishing] Runtime 收敛重试失败', {
      affairId: runtime.affairId,
      attemptId: runtime.attemptId,
      generation: runtime.executionGeneration,
      reasonCode: input.reasonCode,
      error: lastError,
    })
  }

  private async reconcileAgentTerminal(
    input: {
      affair: WebAffair
      attemptId: string
      workspaceId: string
    },
    conversationId: string,
    runId: string,
    runtimeIdentity: { agentRuntimeBindingKey: string; agentRuntimeEpoch: number },
    terminal: { type: 'complete' | 'error'; reason: string },
  ): Promise<void> {
    const attempt = input.affair.attempts.find((candidate) => candidate.id === input.attemptId)
    if (!attempt) return
    const eventId = stableRuntimeEventId(
      attempt.id,
      attempt.executionGeneration,
      attempt.launchOperationId,
      `agent:${conversationId}:${runId}:${terminal.type}`,
    )
    for (let attemptNumber = 1; attemptNumber <= 3; attemptNumber += 1) {
      const result = await this.webAffairService.reconcileArticlePublishingRuntime({
        eventId,
        workspaceId: input.workspaceId,
        affairId: input.affair.id,
        attemptId: attempt.id,
        executionGeneration: attempt.executionGeneration,
        launchOperationId: attempt.launchOperationId,
        source: 'agent-terminal',
        observedAt: new Date().toISOString(),
        runtimeIdentity: {
          kind: 'agent-run',
          conversationId,
          agentRunId: runId,
          ...runtimeIdentity,
        },
        observedStatus: terminal.type,
        reasonCode: terminal.type === 'complete' ? 'AGENT_COMPLETED' : 'AGENT_FAILED',
        reason: terminal.reason,
      })
      if (result.success || result.error.code === 'NOT_FOUND') return
      if (result.error.code !== 'STORAGE_UNAVAILABLE' || attemptNumber === 3) {
        console.warn('[ArticlePublishing] Agent 终态统一收敛失败', result.error)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, attemptNumber * 250))
    }
  }

  async createTask(
    rawInput: CreateArticlePublishingTaskInput,
    workspaceId: string,
    current?: () => boolean,
  ): Promise<
    WebAffairOperationResult<import('../../shared/web-affairs/web-affair-types').WebAffair>
  > {
    const parsed = createArticlePublishingTaskInputSchema.safeParse(rawInput)
    if (!parsed.success || parsed.data.workspaceRef.kind !== 'local') {
      return invalid('文章发布草稿参数无效')
    }
    const previewResult = await this.inspectSource(
      {
        workspaceRef: parsed.data.workspaceRef,
        markdownPath: parsed.data.markdownPath,
        submission: parsed.data.submission,
      },
      workspaceId,
    )
    if (!previewResult.success) return previewResult
    if (
      parsed.data.expectedSourceHash &&
      parsed.data.expectedSourceHash !== previewResult.data.source.hash
    )
      return invalid('原稿已变化，请刷新清单并核对正文后再保存')
    if (previewResult.data.blockers.length > 0) {
      return invalid(previewResult.data.blockers.join('；'))
    }
    return this.webAffairService.createArticlePublishingAffair(
      {
        preview: previewResult.data,
        submission: parsed.data.submission,
        existingDraft: parsed.data.existingDraft,
        composer: parsed.data.composer,
        ...(parsed.data.holdPublish ? { holdPublish: true as const } : {}),
        reviseDraftFromAffairId: parsed.data.reviseDraftFromAffairId,
        accountId: parsed.data.accountId,
        fields: parsed.data.fields,
        workspaceRef: parsed.data.workspaceRef,
      },
      workspaceId,
      ...(current ? [current] : []),
    )
  }

  private async reconcileBilibiliPublicFeed(
    adapters: PublishingAdapterLike,
    affair: WebAffair,
    attempt: WebAffair['attempts'][number],
    workspaceId: string,
    workspacePath: string,
  ): Promise<WebAffairOperationResult<WebAffair>> {
    const publishing = affair.articlePublishing!
    const uid = publishing.composer?.platformAccountId
    const effect = publishing.sideEffects.filter((candidate) => candidate.kind === 'publish').at(-1)
    const manager = this.runtimeDependencies?.getBrowserManager()
    const bridge = this.runtimeDependencies?.getPlaywrightBridge()
    if (!uid || !effect || !manager || !bridge)
      return invalid('B站旧提交缺少账号、提交记录或浏览器 Runtime，无法核验公开结果')
    const profileUrl = `https://space.bilibili.com/${encodeURIComponent(uid)}/dynamic`
    const publicTitle = bilibiliPublishingTitle(publishing.fields.title)
    let access: PublishingPageAccess | undefined
    try {
      access = new PublishingPageAccess(
        bridge,
        manager,
        this.runtimeDependencies?.getBrowserTaskRuntime(),
        this.webAffairService,
        workspaceId,
        workspacePath,
        affair,
        attempt,
        'review',
        publishingPlatform(affair.articlePublishing!.adapterId).origins,
      )
      const tabId = await manager.waitForAccountView(
        workspacePath,
        attempt.profileId,
        attempt.accountId,
        profileUrl,
        8_000,
        attempt.tabId,
      )
      if (!tabId) return invalid('B站公开动态页创建超时')
      const page = await access.acquire(tabId, 'bilibili_legacy_public_feed_reconciliation', true)
      if (!page || page.isClosed()) return invalid('B站公开动态页不可用')
      if (page.url() !== profileUrl) await manager.navigate(tabId, profileUrl)
      await page.waitForLoadState('domcontentloaded')
      const feedIsCurrent = access.evidenceGuard(tabId)
      let observed = {
        reachedEnd: false,
        titleAbsent: false,
        observedItemCount: 0,
        candidateUrls: [] as string[],
      }
      for (let index = 0; index < 40; index += 1) {
        observed = await page.evaluate((title) => {
          const text = document.body?.innerText ?? ''
          const counts = [
            document.querySelectorAll('.bili-dyn-list__item').length,
            document.querySelectorAll('.bili-dyn-item').length,
            document.querySelectorAll('[class*="dynamic-item"]').length,
          ]
          const candidateUrls = [
            ...new Set(
              [
                ...document.querySelectorAll<HTMLElement>(
                  'a[href*="t.bilibili.com/"],a[href*="bilibili.com/opus/"],[data-url*="bilibili.com/opus/"]',
                ),
              ].flatMap((element) => {
                if (
                  !element
                    .closest('.bili-dyn-list__item,.bili-dyn-item')
                    ?.textContent?.includes(title)
                )
                  return []
                const raw =
                  element instanceof HTMLAnchorElement ? element.href : (element.dataset.url ?? '')
                return raw ? [new URL(raw, location.href).href] : []
              }),
            ),
          ]
          return {
            reachedEnd: text.includes('你已经到达世界的尽头'),
            titleAbsent: !text.includes(title),
            observedItemCount: Math.max(...counts),
            candidateUrls,
          }
        }, publicTitle)
        if (observed.candidateUrls.length) break
        if (observed.reachedEnd) break
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
        await page.waitForTimeout(250)
      }
      const candidates = [
        ...new Set(
          observed.candidateUrls.flatMap((url) => {
            const parsed = parseBilibiliPublicationUrl(url)
            if (parsed) return [parsed.url]
            try {
              const candidate = new URL(url)
              const id = /^\/opus\/(\d{10,22})\/?$/u.exec(candidate.pathname)?.[1]
              return candidate.origin === 'https://www.bilibili.com' && id
                ? [`https://t.bilibili.com/${id}`]
                : []
            } catch {
              return []
            }
          }),
        ),
      ]
      if (!feedIsCurrent()) return invalid('公开动态核验期间页面已更换，保留结果未知')
      if (candidates.length === 1) {
        access.assertTarget(tabId)
        await manager.navigate(tabId, candidates[0])
        await page.waitForLoadState('domcontentloaded')
        await page.locator('.bili-dyn-item').waitFor({ state: 'visible', timeout: 8_000 })
        const resultIsCurrent = access.evidenceGuard(tabId)
        const adapter = bindPublishingAdapter(adapters, publishing.adapterId)
        const probe = await adapter.probe(page)
        const body = await adapter.verifyBody(page, await prepareArticleBody(publishing))
        const titleMatches = probe.title.value.trim() === publicTitle
        if (
          probe.pageKind === 'published-article' &&
          !probe.publicationBlocker &&
          titleMatches &&
          body.textMatches &&
          body.actualImages !== body.expectedImages
        ) {
          return await this.webAffairService.recordBilibiliMismatchedPublication(
            {
              affairId: affair.id,
              attemptId: attempt.id,
              executionGeneration: effect.executionGeneration,
              sideEffectKey: effect.key,
              uid,
              url: candidates[0],
              titleMatches: true,
              bodyMatches: true,
              expectedImages: body.expectedImages,
              actualImages: body.actualImages,
            },
            workspaceId,
            ...(bridge.onDemand ? ([resultIsCurrent] as const) : []),
          )
        }
        return invalid(
          'B站公开动态候选项未能证明冻结标题、全文及异常图片数量；保留结果未知，不允许重发',
        )
      }
      if (!observed.reachedEnd || !observed.titleAbsent)
        return invalid(
          candidates.length > 1
            ? 'B站公开动态列表发现多个同标题候选项；必须逐一核验，不能重发'
            : observed.titleAbsent
              ? 'B站公开动态列表未能读到末尾；保留结果未知，不允许重发'
              : 'B站公开动态列表发现冻结标题；必须核验该作品，不能重发',
        )
      return await this.webAffairService.recordBilibiliPublicFeedAbsence(
        {
          affairId: affair.id,
          attemptId: attempt.id,
          executionGeneration: effect.executionGeneration,
          sideEffectKey: effect.key,
          uid,
          profileUrl,
          observedItemCount: observed.observedItemCount,
          reachedEnd: true,
          titleAbsent: true,
        },
        workspaceId,
        ...(bridge.onDemand ? ([feedIsCurrent] as const) : []),
      )
    } catch (error) {
      return invalid(error instanceof Error ? error.message : String(error))
    } finally {
      access?.release()
    }
  }

  async startTask(
    rawInput: StartArticlePublishingTaskInput,
    workspaceId: string,
    current?: () => boolean,
  ): Promise<WebAffairOperationResult<StartArticlePublishingTaskResult>> {
    const launchGeneration = this.lifecycleGeneration
    return this.withAdapterLease((adapters) =>
      this.startTaskWithAdapter(adapters, rawInput, workspaceId, launchGeneration, current),
    )
  }

  private async startTaskWithAdapter(
    adapters: PublishingAdapterLike,
    rawInput: StartArticlePublishingTaskInput,
    workspaceId: string,
    launchGeneration: number,
    current?: () => boolean,
  ): Promise<WebAffairOperationResult<StartArticlePublishingTaskResult>> {
    const parsed = startArticlePublishingTaskInputSchema.safeParse(rawInput)
    if (!parsed.success || parsed.data.workspaceRef.kind !== 'local') {
      return invalid('启动文章发布参数无效')
    }
    const snapshot = this.webAffairService.getProjectSnapshot(workspaceId)
    if (!snapshot.success) return snapshot
    let affair = snapshot.data.affairs.find(
      (item) => item.id === parsed.data.affairId && item.kind === 'article-publishing',
    )
    let publishing = affair?.articlePublishing
    if (!affair || !publishing) return notFound('文章发布事务不存在')
    const projectSubmission = !!affair.submission || parsed.data.fromPromotion
    if (projectSubmission && (parsed.data.csdnRetry || parsed.data.bilibiliRetry))
      return invalid('投稿结果未知时只能只读核查，不能重发')
    if (
      projectSubmission &&
      hasUnknownSubmissionResult(publishing) &&
      !canVerifySubmissionOnly(
        publishing,
        affair.attempts.find((item) => item.id === publishing!.execution.currentAttemptId),
      )
    )
      return invalid('网页操作结果未知，不能启动写入。请打开原网页进行只读核对')
    if (publishing.adapterId === 'xiaohongshu') {
      return invalid('小红书禁止自动化投稿；Studio 已停用该平台任务的启动与续接')
    }
    if (adapters.isPlatformAvailable?.(publishing.adapterId ?? 'csdn') === false) {
      return {
        success: false,
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message:
            '官方文章发布适配包未安装或未通过校验，无法启动该平台发布任务（历史记录仍可只读查看）',
        },
      }
    }
    const originalAttemptId = publishing.execution.currentAttemptId
    const originalAttempt = affair.attempts.find((item) => item.id === originalAttemptId)
    if (
      publishing.publication.reviewEffectKey &&
      (parsed.data.csdnRetry ||
        parsed.data.bilibiliRetry ||
        !canVerifySubmissionOnly(publishing, originalAttempt))
    )
      return invalid('平台已接收原稿，仅允许只读核验本次提交')
    let preview: ArticlePublishingSourcePreview | null
    if (affair.submission) {
      const checked = await this.inspectSource(
        {
          workspaceRef: parsed.data.workspaceRef,
          markdownPath: publishing.source.markdownPath,
          submission: affair.submission,
        },
        workspaceId,
      )
      if (!checked.success) return checked
      preview = checked.data
    } else {
      preview = await this.buildPreview(
        publishing.source.markdownPath,
        parsed.data.workspaceRef.path,
      ).catch(() => null)
    }
    if (!preview && publishing.adapterId === 'bilibili') {
      const relocated = await findGitRelocatedArticleSource({
        workspacePath: parsed.data.workspaceRef.path,
        state: publishing,
      }).catch(() => undefined)
      if (relocated) {
        const candidate = await this.buildPreview(
          relocated.markdownPath,
          parsed.data.workspaceRef.path,
        ).catch(() => null)
        if (candidate && candidate.title === publishing.fields.title) {
          const relocatedAssets = publishing.assets
            .filter((asset) => asset.kind === 'local')
            .map((asset) => {
              const current = candidate.assets.find(
                (item) => item.kind === 'local' && item.displayPath === asset.displayPath,
              )
              return current && current.size !== undefined && current.modifiedAt !== undefined
                ? {
                    id: asset.id,
                    sourcePath: current.sourcePath,
                    size: current.size,
                    modifiedAt: current.modifiedAt,
                  }
                : null
            })
          const completeAssets = relocatedAssets.filter(
            (asset): asset is NonNullable<typeof asset> => asset !== null,
          )
          if (completeAssets.length === relocatedAssets.length) {
            const rebound = await this.webAffairService.relocateArticlePublishingSource(
              affair.id,
              workspaceId,
              {
                previousMarkdownPath: publishing.source.markdownPath,
                source: candidate.source,
                assets: completeAssets,
                evidence: relocated.evidence,
              },
            )
            if (!rebound.success) return rebound
            affair = rebound.data
            publishing = affair.articlePublishing!
            preview = candidate
          }
        }
      }
    }
    if (
      !preview ||
      (publishing.source.hash && preview.source.hash !== publishing.source.hash) ||
      preview.source.modifiedAt !== publishing.source.modifiedAt ||
      preview.source.size !== publishing.source.size
    ) {
      return invalid('源 Markdown 已变化，不能恢复旧 Attempt；请以新内容创建发布任务')
    }
    if (preview.blockers.length) return invalid(preview.blockers.join('；'))
    const currentAssets = preview.assets
      .map((asset) => {
        const frozen = publishing.assets.find(
          (candidate) =>
            candidate.kind === asset.kind && candidate.displayPath === asset.displayPath,
        )
        return [frozen?.id ?? asset.id, asset.sourcePath, asset.size, asset.modifiedAt]
      })
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])))
    const frozenAssets = publishing.assets
      .map((asset) => [asset.id, asset.sourcePath, asset.size, asset.modifiedAt])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])))
    if (JSON.stringify(currentAssets) !== JSON.stringify(frozenAssets)) {
      return invalid('正文图片已变化，不能恢复旧 Attempt；请重新创建发布任务')
    }

    if (
      (parsed.data.csdnRetry && (publishing.adapterId !== 'csdn' || parsed.data.bilibiliRetry)) ||
      (parsed.data.bilibiliRetry && publishing.adapterId !== 'bilibili')
    )
      return invalid('续发授权与本任务平台不一致')
    const currentAttempt = publishing.execution.currentAttemptId
      ? affair.attempts.find((attempt) => attempt.id === publishing.execution.currentAttemptId)
      : undefined
    if (
      publishing.adapterId === 'bilibili' &&
      publishing.execution.status === 'result-unknown' &&
      publishing.publication.status === 'result-unknown' &&
      !publishing.publication.url &&
      !parsed.data.bilibiliRetry &&
      currentAttempt?.status === 'interrupted'
    ) {
      const effects = publishing.sideEffects.filter((effect) => effect.kind === 'publish')
      const reconcilableEffect =
        effects.length === 1 &&
        (!effects[0].bilibiliPublicFeedAbsence ||
          (effects[0].bilibiliSubmission?.requestObserved === true &&
            effects[0].bilibiliSubmission.platformCode === 0))
      if (reconcilableEffect) {
        const reconciled = await this.reconcileBilibiliPublicFeed(
          adapters,
          affair,
          currentAttempt,
          workspaceId,
          parsed.data.workspaceRef.path,
        )
        if (!reconciled.success) return reconciled
        if (reconciled.data.articlePublishing?.execution.status === 'failed')
          return invalid(
            '已核验到公开动态图片数量与冻结稿不符；旧任务已失败结束，可创建干净的新任务',
          )
        return invalid(
          projectSubmission
            ? '尚未核验到公开动态，保留原任务，不会重发'
            : '公开动态列表已读到末尾且未发现本稿；请使用“接受可能重复”按钮继续',
        )
      }
      if (eligibleBilibiliRetryEffect(publishing))
        return invalid(
          projectSubmission
            ? '尚未核验到公开动态，保留原任务，不会重发'
            : '公开结果核验已完成；请使用“接受可能重复”按钮继续',
        )
    }
    const retry = parsed.data.csdnRetry ?? parsed.data.bilibiliRetry
    const { id, updatedAt: expectedUpdatedAt } = affair
    const { currentGeneration, currentAttemptId } = publishing.execution
    const requiresConfirmation =
      !publishing.publishHold &&
      publishing.composer?.allowPublish !== false &&
      (publishing.publication.status === 'not-started' ||
        !!retry ||
        hasPublishingRetryAuthorization(publishing))
    if (requiresConfirmation) {
      if (current && !current()) return invalid('项目已切换，请重新核对')
      const allowed = await this.runtimeDependencies?.confirmSubmission?.(
        publishing,
        parsed.data.workspaceRef.path,
      )
      if (current && !current()) return invalid('项目已切换，请重新核对')
      if (!allowed) return invalid('未授权公开发布，已保留本地投稿')
      // The native prompt can stay open while the writer or an external editor saves.
      const checked = await this.inspectSource(
        {
          workspaceRef: parsed.data.workspaceRef,
          markdownPath: publishing.source.markdownPath,
          submission: affair.submission,
        },
        workspaceId,
      )
      if (!checked.success) return checked
      if (JSON.stringify(checked.data) !== JSON.stringify(preview))
        return invalid('授权期间原稿或配图已变化，请重新核对')
    }
    // A read-only request must not inherit a retry approved while its preview was loading.
    // Check the same snapshot inside the write queue, including for unbound tasks.
    let submissionChanged = false
    const acquireCurrent = () => {
      if (current && !current()) return false
      const latest = this.webAffairService.getProjectSnapshot(workspaceId)
      const target = latest.success ? latest.data.affairs.find((item) => item.id === id) : undefined
      const execution = target?.articlePublishing?.execution
      submissionChanged =
        !target ||
        target.updatedAt !== expectedUpdatedAt ||
        !execution ||
        execution.currentAttemptId !== currentAttemptId ||
        execution.currentGeneration !== currentGeneration
      return !submissionChanged
    }
    const resumed = Boolean(
      publishing.draft?.platformDraftId ||
      currentAttempt?.status === 'interrupted' ||
      (currentAttempt && publishing.execution.status === 'waiting-human'),
    )
    const result = await this.webAffairService.acquireArticlePublishingAttempt(
      affair.id,
      workspaceId,
      retry,
      // This argument also enforces project-only restrictions on explicit retries.
      projectSubmission ? expectedUpdatedAt : undefined,
      acquireCurrent,
    )
    if (submissionChanged) return invalid('投稿已变化，请重新核对')
    if (!result.success) return result
    const attemptId = result.data.articlePublishing?.execution.currentAttemptId
    const attempt = attemptId
      ? result.data.attempts.find((item) => item.id === attemptId)
      : undefined
    if (!attempt) return invalid('发布 Attempt 创建失败')
    const prompt =
      buildAgentPrompt(result.data, attempt.id) +
      (hasCsdnRetryAuthorization(result.data.articlePublishing!)
        ? '\n本次用户另行接受可能重复，授权同一 CSDN 原草稿续发一次。旧提交保持未知，不可声称失败。准备步骤重新核验，禁止重写正文或重传图片；仅分类为空时可用最新 categoryEditor 恢复冻结分类并保存回读，其他冻结内容不匹配则停止。当前代次到 publish 时才按 main 最新 selector 提交一次，失败不得自动再发。'
        : '')
    try {
      if (current && !current()) throw Error('项目已切换，取消启动')
      if (this.lifecycleGeneration !== launchGeneration) {
        throw new Error('发布服务已关闭，取消启动 Runtime')
      }
      return await this.launchRuntime(adapters, {
        affair: result.data,
        attemptId: attempt.id,
        resumed,
        preferredBrowserTabId: resumed ? currentAttempt?.tabId : undefined,
        prompt,
        workspaceId,
        workspacePath: parsed.data.workspaceRef.path,
        launchGeneration,
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const eventId = stableRuntimeEventId(
        attempt.id,
        attempt.executionGeneration,
        attempt.launchOperationId,
        'launch-timeout',
      )
      await this.webAffairService.reconcileArticlePublishingRuntime({
        eventId,
        workspaceId,
        affairId: affair.id,
        attemptId: attempt.id,
        executionGeneration: attempt.executionGeneration,
        launchOperationId: attempt.launchOperationId,
        source: 'launch-timeout',
        observedAt: new Date().toISOString(),
        reasonCode: 'MAIN_LAUNCH_FAILED',
        reason,
      })
      if (platformReviewLabel(publishing))
        return invalid('本次只读核验未确认新结果，保留上次审核记录，不重发。' + reason)
      return invalid(`发布 Runtime 启动失败：${reason}；已恢复为可继续状态`)
    }
  }

  /** Read the current published page again without reopening an execution or permitting writes. */
  async verifyPublishedResult(
    rawInput: ManageArticlePublishingRuntimeInput,
    workspaceId: string,
  ): Promise<WebAffairOperationResult<WebAffair>> {
    return this.withAdapterLease((adapters) =>
      this.verifyPublishedResultWithAdapter(adapters, rawInput, workspaceId),
    )
  }

  private async verifyPublishedResultWithAdapter(
    adapters: PublishingAdapterLike,
    rawInput: ManageArticlePublishingRuntimeInput,
    workspaceId: string,
  ): Promise<WebAffairOperationResult<WebAffair>> {
    const validated = this.resolveRuntimeCommand(rawInput, workspaceId)
    if (!validated.success) return validated
    const { affair, attempt } = validated.data
    const publishing = affair.articlePublishing!
    if (adapters.isPlatformAvailable?.(publishing.adapterId ?? 'csdn') === false) {
      return {
        success: false,
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message:
            '官方文章发布适配包未安装或未通过校验，无法重新读取该平台发布结果（历史记录仍可只读查看）',
        },
      }
    }
    const manager = this.runtimeDependencies?.getBrowserManager()
    const bridge = this.runtimeDependencies?.getPlaywrightBridge()
    if (
      publishing.adapterId !== 'toutiao' ||
      publishing.publication.status !== 'published' ||
      attempt.status !== 'succeeded' ||
      !publishing.publication.url ||
      !attempt.tabId ||
      !manager ||
      !bridge
    )
      return invalid('只能重新读取已发布头条任务的原绑定页面')
    let access: PublishingPageAccess | undefined
    try {
      access = new PublishingPageAccess(
        bridge,
        manager,
        this.runtimeDependencies?.getBrowserTaskRuntime(),
        this.webAffairService,
        workspaceId,
        rawInput.workspaceRef.kind === 'local' ? rawInput.workspaceRef.path : '',
        affair,
        attempt,
        'review',
        publishingPlatform(affair.articlePublishing!.adapterId).origins,
      )
      const tabId = await manager.waitForAccountView(
        rawInput.workspaceRef.kind === 'local' ? rawInput.workspaceRef.path : '',
        attempt.profileId,
        attempt.accountId,
        publishing.publication.url,
        8000,
        attempt.tabId,
      )
      if (tabId !== attempt.tabId) return invalid('已发布作品的原任务页面尚未可见')
      const page = await access.acquire(tabId, 'article_publishing_verify_published')
      const identity = manager.getViewRuntimeIdentity(tabId)
      if (!page || !identity || page.url() !== publishing.publication.url)
        return invalid('请先在原任务网页打开本篇已发布作品')
      const isCurrent = () => {
        const current = manager.getViewRuntimeIdentity(tabId)
        return (
          manager.isViewVisible(tabId) &&
          access?.page(tabId) === page &&
          !page.isClosed() &&
          page.url() === publishing.publication.url &&
          current?.webContentsId === identity.webContentsId &&
          current?.browserViewRuntimeGeneration === identity.browserViewRuntimeGeneration &&
          current?.documentGeneration === identity.documentGeneration
        )
      }
      const observed = await adapters.verifyBody(
        page,
        await prepareArticleBody(publishing),
        [],
        publishing.adapterId,
      )
      if (!isCurrent() || !observed.matches)
        return invalid('公开全文或逐张图片尚未通过当前页面核验；保留原完成记录，不重新发布')
      return await this.webAffairService.recordPublishedArticleImages(
        {
          ...rawInput,
          workspaceId,
          url: page.url(),
          images: observed.images.map((i) => ({
            src: i.src,
            actualSrc: i.actualSrc,
            matches: i.matches,
          })),
        },
        isCurrent,
      )
    } catch (error) {
      return invalid(error instanceof Error ? error.message : String(error))
    } finally {
      access?.release()
    }
  }

  async checkRuntime(
    rawInput: ManageArticlePublishingRuntimeInput,
    workspaceId: string,
  ): Promise<WebAffairOperationResult<WebAffair>> {
    const validated = this.resolveRuntimeCommand(rawInput, workspaceId)
    if (!validated.success) return validated
    const runtime = this.activeRuntimes.get(validated.data.attempt.id)
    if (runtime) {
      await this.probeRuntime(runtime, 'user-check')
      const refreshed = this.webAffairService.getProjectSnapshot(workspaceId)
      const affair = refreshed.success
        ? refreshed.data.affairs.find((candidate) => candidate.id === rawInput.affairId)
        : undefined
      return affair ? { success: true, data: affair } : notFound('文章发布事务不存在')
    }
    return this.webAffairService.reconcileArticlePublishingRuntime({
      ...this.runtimeCommandIdentity(validated.data.attempt, workspaceId, rawInput.affairId),
      eventId: stableRuntimeEventId(
        rawInput.attemptId,
        rawInput.executionGeneration,
        rawInput.launchOperationId,
        'user-check:owner-lost',
      ),
      source: 'user-check',
      observedAt: new Date().toISOString(),
      observedStatus: 'owner-lost',
      reasonCode: 'RUNTIME_OWNER_NOT_FOUND',
      reason: '主进程未找到与当前执行代次精确匹配的 Runtime，已安全中断',
    })
  }

  async continueRuntime(
    rawInput: ManageArticlePublishingRuntimeInput,
    workspaceId: string,
  ): Promise<WebAffairOperationResult<WebAffair>> {
    const validated = this.resolveRuntimeCommand(rawInput, workspaceId)
    if (!validated.success) return validated
    const runtime = this.activeRuntimes.get(validated.data.attempt.id)
    if (!runtime || !(await this.isRuntimeHealthy(runtime))) {
      return invalid('当前 Runtime 绑定不健康，不能继续；请先核验网页现场后从中断处恢复')
    }
    if (runtime.continuationUsed) {
      return invalid('当前执行代次已经使用过一次有界继续等待；请立即核验或终止任务')
    }
    runtime.continuationUsed = true
    const now = Date.now()
    runtime.lastOwnerAt = now
    runtime.lastProgressAt = now
    try {
      const result = await this.webAffairService.reconcileArticlePublishingRuntime({
        ...this.runtimeCommandIdentity(validated.data.attempt, workspaceId, rawInput.affairId),
        eventId: stableRuntimeEventId(
          rawInput.attemptId,
          rawInput.executionGeneration,
          rawInput.launchOperationId,
          `user-continue:${now}`,
        ),
        source: 'user-check',
        observedAt: new Date(now).toISOString(),
        observedStatus: 'healthy',
        reasonCode: 'USER_CONTINUE_CONFIRMED',
        reason: '用户确认继续等待，主进程已复核当前 Runtime 绑定健康',
      })
      if (!result.success) runtime.continuationUsed = false
      return result
    } catch (error) {
      runtime.continuationUsed = false
      throw error
    }
  }

  async terminateRuntime(
    rawInput: ManageArticlePublishingRuntimeInput,
    workspaceId: string,
  ): Promise<WebAffairOperationResult<WebAffair>> {
    const validated = this.resolveRuntimeCommand(rawInput, workspaceId)
    if (!validated.success) return validated
    const runtime = this.activeRuntimes.get(validated.data.attempt.id)
    if (runtime) {
      const agentBridge = this.runtimeDependencies?.getAgentBridge()
      const browserTaskRuntime = this.runtimeDependencies?.getBrowserTaskRuntime()
      try {
        browserTaskRuntime?.cancelTask(runtime.browserTaskRunId)
      } catch {
        // Runtime 可能已经先结束；持久终止仍由下方统一 reducer 完成。
      }
      // BrowserTask is already fenced synchronously. Persist the publishing stop
      // independently of the Agent cancellation receipt (which may wait on its store).
      // Agent process termination remains owned and reported by AgentBridge.
      void agentBridge?.abort(runtime.conversationId, runtime.agentRunId).catch(() => {
        console.warn('[ArticlePublishing] 发布写入已停止，Agent 取消请求尚未确认', {
          affairId: runtime.affairId,
          attemptId: runtime.attemptId,
          executionGeneration: runtime.executionGeneration,
          agentRunId: runtime.agentRunId,
        })
      })
      this.removeActiveRuntime(runtime.attemptId)
    }
    return this.webAffairService.reconcileArticlePublishingRuntime({
      ...this.runtimeCommandIdentity(validated.data.attempt, workspaceId, rawInput.affairId),
      eventId: stableRuntimeEventId(
        rawInput.attemptId,
        rawInput.executionGeneration,
        rawInput.launchOperationId,
        'user-cancel',
      ),
      source: 'user-cancel',
      observedAt: new Date().toISOString(),
      observedStatus: 'cancelled',
      reasonCode: 'USER_CANCELLED',
      reason: '用户已终止当前发布任务',
    })
  }

  async reduceTags(rawInput: ReduceArticlePublishingTagsInput, workspaceId: string) {
    const parsed = reduceArticlePublishingTagsInputSchema.safeParse(rawInput)
    if (!parsed.success) return invalid('标签修改参数无效')
    return this.webAffairService.reduceArticlePublishingTags(parsed.data, workspaceId)
  }

  async resolveAsset(
    rawInput: ResolveArticlePublishingAssetInput,
    workspaceId: string,
  ): Promise<WebAffairOperationResult<WebAffair>> {
    return this.withAdapterLease((adapters) =>
      this.resolveAssetWithAdapter(adapters, rawInput, workspaceId),
    )
  }

  private async resolveAssetWithAdapter(
    adapters: PublishingAdapterLike,
    rawInput: ResolveArticlePublishingAssetInput,
    workspaceId: string,
  ): Promise<WebAffairOperationResult<WebAffair>> {
    const parsed = resolveArticlePublishingAssetInputSchema.safeParse(rawInput)
    if (!parsed.success || parsed.data.workspaceRef.kind !== 'local') {
      return invalid('图片人工确认参数无效')
    }
    const snapshot = this.webAffairService.getProjectSnapshot(workspaceId)
    const affair = snapshot.success
      ? snapshot.data.affairs.find((a) => a.id === parsed.data.affairId)
      : undefined
    const state = affair?.articlePublishing
    if (affair?.submission && state && hasUnknownSubmissionResult(state))
      return invalid('投稿结果未知，只允许只读核查')
    const workspacePath = parsed.data.workspaceRef.path
    let access: PublishingPageAccess | undefined
    const reviewPage = (tabId: string) =>
      access
        ? access.page(tabId)
        : this.runtimeDependencies?.getPlaywrightBridge()?.getPageById(tabId)
    const acquireReview = async (tabId: string) => {
      const bridge = this.runtimeDependencies?.getPlaywrightBridge()
      if (!bridge?.onDemand) return reviewPage(tabId)
      const manager = this.runtimeDependencies?.getBrowserManager()
      const attempt = affair?.attempts.find((a) => a.id === state?.execution.currentAttemptId)
      if (!manager || !affair || !attempt) return null
      access = new PublishingPageAccess(
        bridge,
        manager,
        this.runtimeDependencies?.getBrowserTaskRuntime(),
        this.webAffairService,
        workspaceId,
        workspacePath,
        affair,
        attempt,
        'review',
        publishingPlatform(affair.articlePublishing!.adapterId).origins,
      )
      return access.acquire(tabId, 'article_publishing_asset_review')
    }
    try {
      let missingConfirmationIsCurrent: (() => boolean) | undefined
      if (
        state &&
        ['bilibili', 'weibo'].includes(state.adapterId) &&
        parsed.data.resolution === 'missing'
      ) {
        const attempt = affair?.attempts.find((a) => a.id === state.execution.currentAttemptId)
        const manager = this.runtimeDependencies?.getBrowserManager()
        const bridge = this.runtimeDependencies?.getPlaywrightBridge()
        // An interrupted Bilibili run may have no live attempt.tabId after an app restart,
        // while the original account tab still exists. Window projection restoration can also
        // briefly disagree with the saved detached placement. Reuse only an active, visible, or
        // unique exact-account view; the checks below still require the exact
        // persisted profile/account/workspace and a completely empty, never-published composer.
        const tabId =
          attempt?.tabId ??
          (attempt?.profileId
            ? manager?.getVisibleViewIdForAccount(
                parsed.data.workspaceRef.path,
                state.accountId,
                attempt.profileId,
              )
            : null) ??
          (!bridge?.onDemand ? manager?.getActiveViewIdForWorkspace(workspacePath) : null) ??
          (attempt?.profileId
            ? manager?.getUniqueViewIdForAccount(
                parsed.data.workspaceRef.path,
                state.accountId,
                attempt.profileId,
              )
            : null)
        const page = tabId ? await acquireReview(tabId) : undefined
        if (
          !page ||
          !manager ||
          !attempt ||
          !tabId ||
          manager.getViewProfileId(tabId) !== attempt.profileId ||
          manager.getViewAccountId(tabId) !== state.accountId ||
          manager.getViewWorkspaceKey(tabId) !== workspacePath ||
          state.publication.status !== 'not-started' ||
          state.execution.currentStepId !== 'upload-assets' ||
          state.sideEffects.some((effect) => effect.kind === 'publish') ||
          (state.adapterId === 'weibo' &&
            !['interrupted', 'waiting-human'].includes(state.execution.status))
        )
          return invalid('必须在原账号唯一的空白编辑器核验缺图，且不能存在发布动作')
        const adapter = bindPublishingAdapter(adapters, state.adapterId)
        const documentGeneration = adapter.documentGeneration(page)
        const probe = await adapter.probe(page, undefined, undefined, state.assets)
        const empty =
          state.adapterId === 'weibo'
            ? isEmptyWeiboComposer(probe, state.composer?.platformAccountId)
            : isEmptyBilibiliComposer(probe, state.composer?.platformAccountId)
        if (!empty)
          return invalid(
            `原账号编辑器仍有内容或无法完整核验，不能把图片标记为缺失。页面 ${probe.url}；适配 ${probe.adapterId}；账号 ${probe.platformAccountId ?? '未知'}；正文 ${probe.editor.bodyTextLength}；初始空白 ${probe.editor.initialDraftBodyEmpty}；标题 ${probe.title.value || '空'}；图集完整 ${probe.editor.imageEnumerationComplete === true}；图片 ${probe.editor.images.length}`,
          )
        if (state.adapterId === 'weibo' || bridge?.onDemand) {
          missingConfirmationIsCurrent = () => {
            const snapshot = this.webAffairService.getProjectSnapshot(workspaceId)
            const current = snapshot.success
              ? snapshot.data.affairs.find((item) => item.id === affair?.id)?.articlePublishing
              : undefined
            return Boolean(
              current?.execution.currentAttemptId === state.execution.currentAttemptId &&
              current?.execution.currentGeneration === state.execution.currentGeneration &&
              current?.execution.status === state.execution.status &&
              page.url() === probe.url &&
              adapter.documentGeneration(page) === documentGeneration &&
              reviewPage(tabId) === page &&
              // The confirmation lives in the Studio task tab; switching to it
              // may hide the browser. Keep the unique exact-account page bound.
              (manager.isViewVisible(tabId) ||
                manager.getUniqueViewIdForAccount(
                  workspacePath,
                  state.accountId,
                  attempt.profileId,
                ) === tabId) &&
              manager.getViewProfileId(tabId) === attempt.profileId &&
              manager.getViewAccountId(tabId) === state.accountId &&
              manager.getViewWorkspaceKey(tabId) === workspacePath,
            )
          }
        }
      }
      let observation: { platformUrl: string; isCurrent: () => boolean } | undefined
      if (state && state.adapterId !== 'csdn' && parsed.data.resolution === 'present') {
        const attempt = affair?.attempts.find((a) => a.id === state.execution.currentAttemptId)
        const manager = this.runtimeDependencies?.getBrowserManager()
        const bridge = this.runtimeDependencies?.getPlaywrightBridge()
        const recoveryPage = toutiaoRecoveryPage(state)
        const tabId =
          attempt?.tabId ??
          recoveryPage?.tabId ??
          (!bridge?.onDemand ? manager?.getActiveViewIdForWorkspace(workspacePath) : null)
        // An interrupted pre-Agent handshake pins the native view. A new review lease must
        // sample this same document again and cannot reuse the old Page or its write permit.
        const reviewView = bridge?.onDemand && tabId ? manager?.getViewRuntimeIdentity(tabId) : null
        if (
          bridge?.onDemand &&
          recoveryPage &&
          !attempt?.tabId &&
          (reviewView?.webContentsId !== recoveryPage.webContentsId ||
            reviewView?.browserViewRuntimeGeneration !== recoveryPage.browserViewRuntimeGeneration)
        )
          return invalid('原稿网页已经更换，请先恢复原稿再核验图片')
        const page = tabId ? await acquireReview(tabId) : undefined
        const reviewedBinding = tabId && access ? access.binding(tabId) : null
        const recoveryPageIsCurrent = () => {
          if (bridge?.onDemand) {
            if (!tabId || !reviewView || !reviewedBinding || reviewedBinding.page !== page)
              return false
            const view = manager?.getViewRuntimeIdentity(tabId)
            const binding = access?.binding(tabId)
            if (
              recoveryPage &&
              !attempt?.tabId &&
              (reviewedBinding.connectionGeneration <=
                recoveryPage.playwrightConnectionGeneration ||
                reviewedBinding.generation <= recoveryPage.playwrightPageBindingGeneration)
            )
              return false
            return (
              view?.webContentsId === reviewView.webContentsId &&
              view.browserViewRuntimeGeneration === reviewView.browserViewRuntimeGeneration &&
              view.documentGeneration === reviewView.documentGeneration &&
              binding?.page === page &&
              binding?.webContentsId === view.webContentsId &&
              binding.generation === reviewedBinding.generation &&
              binding.connectionGeneration === reviewedBinding.connectionGeneration
            )
          }
          if (!recoveryPage || attempt?.tabId) return true
          const view = manager?.getViewRuntimeIdentity(recoveryPage.tabId)
          const binding = bridge?.getPageBindingIdentity(recoveryPage.tabId)
          return Boolean(
            view?.browserViewRuntimeGeneration === recoveryPage.browserViewRuntimeGeneration &&
            view?.webContentsId === recoveryPage.webContentsId &&
            binding?.page === page &&
            binding?.connectionGeneration === recoveryPage.playwrightConnectionGeneration &&
            binding?.generation === recoveryPage.playwrightPageBindingGeneration,
          )
        }
        if (
          !page ||
          !recoveryPageIsCurrent() ||
          !attempt ||
          !tabId ||
          !manager?.isViewVisible(tabId) ||
          manager.getViewProfileId(tabId) !== attempt.profileId ||
          manager.getViewAccountId(tabId) !== state.accountId ||
          manager.getViewWorkspaceKey(tabId) !== parsed.data.workspaceRef.path
        )
          return invalid(
            `请打开本任务原稿后再确认图片。页面 ${Boolean(page)}；任务 ${Boolean(attempt)}；绑定 ${Boolean(tabId)}；可见 ${Boolean(tabId && manager?.isViewVisible(tabId))}；Profile ${Boolean(tabId && manager?.getViewProfileId(tabId) === attempt?.profileId)}；账号 ${Boolean(tabId && manager?.getViewAccountId(tabId) === state.accountId)}；项目 ${Boolean(tabId && manager?.getViewWorkspaceKey(tabId) === workspacePath)}`,
          )
        const adapter = bindPublishingAdapter(adapters, state.adapterId)
        const generation = adapter.documentGeneration(page)
        const probe = await adapter.probe(page)
        const selected = state.assets.find((a) => a.id === parsed.data.assetId)
        const importingExisting =
          ['xiaohongshu', 'toutiao'].includes(state.adapterId) &&
          selected?.status === 'pending' &&
          selected.uploadAttempts.length === 0 &&
          state.draft?.recovery?.status === 'verified'
        const liveGallery =
          importingExisting && state.adapterId === 'xiaohongshu'
            ? await readXiaohongshuEditor(page)
            : undefined
        const importingToutiao = importingExisting && state.adapterId === 'toutiao'
        const position = state.assets.findIndex((a) => a.id === selected?.id)
        const unknown = state.assets.filter((a) =>
          ['result-unknown', 'reconciling'].includes(a.status),
        )
        const unassigned = probe.editor.images.filter(
          (i, index) =>
            i.loaded &&
            !state.assets.some((a) => a.platformUrl === i.src) &&
            (!importingToutiao || index === position),
        )
        if (
          probe.draftId !== state.draft?.platformDraftId ||
          probe.platformAccountId !== state.draft?.platformAccountId ||
          probe.title.value !== state.fields.title ||
          probe.saveState !== 'saved' ||
          (importingToutiao
            ? !['waiting-human', 'interrupted'].includes(state.execution.status) ||
              !probe.editor.imageEnumerationComplete ||
              state.assets.some((a) => a.kind !== 'local' || a.occurrences.length !== 1) ||
              probe.editor.images.length !== state.assets.length ||
              new Set(probe.editor.images.map((i) => i.src)).size !== state.assets.length ||
              state.assets.some(
                (a, index) => a.platformUrl && a.platformUrl !== probe.editor.images[index]?.src,
              )
            : importingExisting
              ? !liveGallery?.images.some(
                  (img) =>
                    img.loaded &&
                    img.name === selected?.sourcePath.split('/').at(-1) &&
                    unassigned.some(
                      (u) => u.src === `https://sns-creator-preview.xhscdn.com/${img.fileId}`,
                    ),
                )
              : unknown.length !== 1 || unknown[0].id !== parsed.data.assetId) ||
          unassigned.length !== 1
        )
          return invalid(
            `原稿或图片无法唯一对应，请保留现场；不会猜测图片地址。原稿 ${probe.draftId === state.draft?.platformDraftId ? '一致' : '不一致'}；账号 ${probe.platformAccountId === state.draft?.platformAccountId ? '一致' : '不一致'}；标题 ${probe.title.value === state.fields.title ? '一致' : '不一致'}；保存 ${probe.saveState}；图集完整 ${probe.editor.imageEnumerationComplete === true}；待核对 ${unknown.length}；未关联已加载图片 ${unassigned.length}。${probe.saveEvidence ?? ''}`,
          )
        observation = {
          platformUrl: unassigned[0].src,
          isCurrent: () => {
            const current = this.webAffairService.getProjectSnapshot(workspaceId)
            const now = current.success
              ? current.data.affairs.find((a) => a.id === affair?.id)?.articlePublishing
              : undefined
            return Boolean(
              now?.execution.currentGeneration === state.execution.currentGeneration &&
              (!bridge?.onDemand ||
                !recoveryPage ||
                attempt?.tabId ||
                (toutiaoRecoveryPage(now)?.tabId === tabId &&
                  now.executionProtocol.current?.operationRunId ===
                    state.executionProtocol.current?.operationRunId &&
                  now.executionProtocol.current?.revision ===
                    state.executionProtocol.current?.revision)) &&
              page.url() === probe.url &&
              adapter.documentGeneration(page) === generation &&
              reviewPage(tabId) === page &&
              recoveryPageIsCurrent() &&
              manager.isViewVisible(tabId) &&
              manager.getViewProfileId(tabId) === attempt.profileId &&
              manager.getViewAccountId(tabId) === state.accountId &&
              manager.getViewWorkspaceKey(tabId) === workspacePath,
            )
          },
        }
      }
      return await this.webAffairService.resolveArticlePublishingAsset(
        parsed.data.affairId,
        parsed.data.assetId,
        parsed.data.resolution,
        workspaceId,
        observation,
        missingConfirmationIsCurrent,
      )
    } catch (error) {
      return invalid(error instanceof Error ? error.message : String(error))
    } finally {
      access?.release()
    }
  }

  private resolveRuntimeCommand(
    rawInput: ManageArticlePublishingRuntimeInput,
    workspaceId: string,
  ): WebAffairOperationResult<{ affair: WebAffair; attempt: WebAffair['attempts'][number] }> {
    const parsed = manageArticlePublishingRuntimeInputSchema.safeParse(rawInput)
    if (!parsed.success) return invalid('文章发布 Runtime 命令参数无效')
    const snapshot = this.webAffairService.getProjectSnapshot(workspaceId)
    if (!snapshot.success) return snapshot
    const affair = snapshot.data.affairs.find((candidate) => candidate.id === parsed.data.affairId)
    const attempt = affair?.attempts.find((candidate) => candidate.id === parsed.data.attemptId)
    if (!affair?.articlePublishing || !attempt) return notFound('文章发布 Attempt 不存在')
    if (
      attempt.executionGeneration !== parsed.data.executionGeneration ||
      attempt.launchOperationId !== parsed.data.launchOperationId ||
      affair.articlePublishing.execution.currentAttemptId !== attempt.id
    ) {
      return invalid('页面中的执行代次已经过期，请刷新后重试')
    }
    return { success: true, data: { affair, attempt } }
  }

  private runtimeCommandIdentity(
    attempt: WebAffair['attempts'][number],
    workspaceId: string,
    affairId: string,
  ) {
    return {
      workspaceId,
      affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
    }
  }

  private async isRuntimeHealthy(runtime: ActivePublishingRuntime): Promise<boolean> {
    const agentBridge = this.runtimeDependencies?.getAgentBridge()
    const browserManager = this.runtimeDependencies?.getBrowserManager()
    const browserTaskRuntime = this.runtimeDependencies?.getBrowserTaskRuntime()
    const playwrightBridge = this.runtimeDependencies?.getPlaywrightBridge()
    if (!agentBridge || !browserManager || !browserTaskRuntime || !playwrightBridge) return false
    const agent = agentBridge.getRunStatus(runtime.conversationId, runtime.agentRunId)
    const agentIdentity = agentBridge.getRuntimeIdentity(runtime.conversationId)
    const task = browserTaskRuntime.getTask(runtime.browserTaskRunId)
    const view = browserManager.getViewRuntimeIdentity(runtime.tabId)
    const page = publishingTaskBinding(
      playwrightBridge,
      browserTaskRuntime,
      runtime.browserTaskRunId,
      runtime.tabId,
    )
    return Boolean(
      agent?.status === 'running' &&
      agentIdentity.agentRuntimeEpoch === runtime.agentRuntimeEpoch &&
      agentIdentity.agentRuntimeBindingKey === runtime.agentRuntimeBindingKey &&
      task?.status === 'running' &&
      task.correlation?.affairExecutionGeneration === runtime.executionGeneration &&
      task.correlation?.affairLaunchOperationId === runtime.launchOperationId &&
      view?.browserViewRuntimeGeneration === runtime.browserViewRuntimeGeneration &&
      view.webContentsId === runtime.webContentsId &&
      page?.generation === runtime.playwrightPageBindingGeneration &&
      page.webContentsId === runtime.webContentsId &&
      (playwrightBridge.onDemand
        ? page.connectionGeneration === runtime.playwrightConnectionGeneration
        : playwrightBridge.isConnected() &&
          playwrightBridge.getConnectionGeneration() === runtime.playwrightConnectionGeneration),
    )
  }

  private async buildPreview(
    markdownPath: string,
    workspacePath: string,
    manuscript?: Manuscript,
  ): Promise<ArticlePublishingSourcePreview> {
    if (!/\.(?:md|markdown)$/iu.test(markdownPath)) throw new Error('只支持 Markdown 文件')
    const [realWorkspacePath, realMarkdownPath] = await Promise.all([
      this.resolveRealPath(workspacePath),
      this.resolveRealPath(markdownPath),
    ])
    if (!isPathWithin(realWorkspacePath, realMarkdownPath)) {
      throw new Error('Markdown 必须位于当前工作空间内')
    }
    const sourceRoot = isPathWithin(workspacePath, markdownPath) ? workspacePath : realWorkspacePath
    if (
      !isAbsolute(markdownPath) ||
      markdownPath.split(/[\\/]/u).includes('..') ||
      resolve(realWorkspacePath, relative(sourceRoot, markdownPath)) !== realMarkdownPath
    )
      throw new Error('原稿不能使用符号链接或跨目录路径')
    const snapshot = await this.fileService.readTextDocument(realMarkdownPath, MAX_SOURCE_BYTES)
    if (snapshot.size > MAX_SOURCE_BYTES) throw new Error('Markdown 超过 10MB 限制')
    const blockers: string[] = []
    const warnings: string[] = []
    const byIdentity = new Map<string, ArticlePublishingAsset>()
    const body = finalDraftBody(snapshot.content)
    if (manuscript && !body.trim()) blockers.push('正文为空，请先填写正文')
    const skipped = snapshot.content.length - body.length
    for (const reference of collectImageReferences(body)) {
      reference.start += skipped
      reference.end += skipped
      if (isExternalMarkdownDestination(reference.destination)) {
        const current = byIdentity.get(`remote:${reference.destination}`)
        const occurrence = { start: reference.start, end: reference.end, alt: reference.alt }
        if (current) current.occurrences.push(occurrence)
        else {
          byIdentity.set(`remote:${reference.destination}`, {
            id: `remote:${reference.destination}`,
            kind: 'remote',
            sourcePath: reference.destination,
            displayPath: reference.destination,
            occurrences: [occurrence],
            status: 'uploaded',
            platformUrl: reference.destination,
            uploadAttempts: [],
          })
        }
        warnings.push(`外链图片不会转存：${reference.destination}`)
        continue
      }
      const rawPath = splitMarkdownDestinationSuffix(reference.destination).path
      const absolutePath = resolve(dirname(realMarkdownPath), decodeMarkdownPath(rawPath))
      const extension = extname(absolutePath).toLowerCase()
      const mediaType =
        manuscript?.ref.platform === 'xiaohongshu' && extension === '.gif'
          ? 'image/gif'
          : SUPPORTED_IMAGE_TYPES.get(extension)
      if (!mediaType) {
        blockers.push(`不支持的图片格式：${rawPath}`)
        continue
      }
      try {
        const realAssetPath = manuscript
          ? (await checkedManuscriptFile(realWorkspacePath, absolutePath)).path
          : await this.resolveRealPath(absolutePath)
        if (!isPathWithin(realWorkspacePath, realAssetPath)) {
          blockers.push(`图片超出当前工作空间：${rawPath}`)
          continue
        }
        if (!manuscript && absolutePath !== realAssetPath) {
          blockers.push('图片路径不允许符号链接：' + rawPath)
          continue
        }
        const metadata = await this.fileService.stat(realAssetPath)
        if (metadata.type !== 'file') throw new Error('图片路径不是文件')
        if (metadata.size > MAX_IMAGE_BYTES) {
          blockers.push(`图片超过 20MB：${rawPath}`)
          continue
        }
        const identity = `local:${realAssetPath}`
        const occurrence = { start: reference.start, end: reference.end, alt: reference.alt }
        const current = byIdentity.get(identity)
        if (current) current.occurrences.push(occurrence)
        else {
          byIdentity.set(identity, {
            id: `local:${relative(realWorkspacePath, realAssetPath)}`,
            kind: 'local',
            sourcePath: realAssetPath,
            displayPath:
              relative(dirname(realMarkdownPath), realAssetPath) || basename(realAssetPath),
            mediaType,
            size: metadata.size,
            modifiedAt: metadata.modifiedAt,
            occurrences: [occurrence],
            status: 'pending',
            uploadAttempts: [],
          })
        }
      } catch (error) {
        blockers.push(
          `图片不可用：${rawPath}（${error instanceof Error ? error.message : String(error)}）`,
        )
      }
    }
    const phoneImages =
      manuscript?.ref.platform === 'xiaohongshu'
        ? [
            ...new Set([
              ...Array.from(byIdentity.values())
                .filter((a) => a.kind === 'local')
                .map((a) => a.sourcePath),
              ...manuscript.files.filter((f) => isPhoneDeliveryImage(f.name)).map((f) => f.path),
            ]),
          ]
        : undefined
    return {
      ...(phoneImages && {
        phoneImagePaths: phoneImages,
        phoneMaterialsHash: await phoneMaterialsHash(
          realWorkspacePath,
          [snapshot.path, ...phoneImages],
          snapshot.hash,
        ),
      }),
      source: {
        markdownPath: snapshot.path,
        hash: snapshot.hash,
        modifiedAt: snapshot.modifiedAt,
        size: snapshot.size,
      },
      title: extractTitle(snapshot.content, markdownPath),
      summary: extractSummary(snapshot.content),
      ...(skipped
        ? {
            platformFields: {
              csdn: readFinalDraftFields(snapshot.content, 'csdn'),
              zhihu: readFinalDraftFields(snapshot.content, 'zhihu'),
            },
          }
        : {}),
      assets: [...byIdentity.values()],
      blockers: [...new Set(blockers)],
      warnings: [...new Set(warnings)],
    }
  }
}

function extractTitle(markdown: string, markdownPath: string): string {
  const frontmatter = /^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/u.exec(markdown)?.[1]
  const frontmatterTitle = frontmatter
    ? /^title:\s*["']?(.+?)["']?\s*$/imu.exec(frontmatter)?.[1]?.trim()
    : undefined
  const heading = /^#\s+(.+)$/mu.exec(markdown)?.[1]?.trim()
  return frontmatterTitle || heading || basename(markdownPath).replace(/\.(?:md|markdown)$/iu, '')
}

function extractSummary(markdown: string): string {
  const body = markdown.replace(/^---\s*\n[\s\S]*?\n---\s*(?:\n|$)/u, '')
  return (
    body
      .split(/\n\s*\n/u)
      .map((paragraph) =>
        paragraph
          .replace(/^#+\s+/u, '')
          .replace(/!\[[^\x5d]*\]\([^)]*\)/gu, '')
          .trim(),
      )
      .find((paragraph) => paragraph && !paragraph.startsWith('```')) ?? ''
  ).slice(0, 500)
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(message)), timeoutMs)
    timeout.unref?.()
    void promise.then(
      (value) => {
        clearTimeout(timeout)
        resolve(value)
      },
      (error) => {
        clearTimeout(timeout)
        reject(error)
      },
    )
  })
}

function isPathWithin(rootPath: string, targetPath: string): boolean {
  const relativePath = relative(rootPath, targetPath)
  return (
    relativePath === '' ||
    (!relativePath.startsWith(`..${sep}`) && relativePath !== '..' && !isAbsolute(relativePath))
  )
}

/** Said before and after the platform prompt so no later line can be read as overriding it. */
export const PUBLISH_HOLD_PROMPT =
  '本任务只做到保存草稿（用户未授权公开发布）：保存并复核草稿完成后，到 publish 检查点立即调用 article_publishing_report_checkpoint(stepId=publish,status=waiting-human,error={code:"publish_not_authorized",message:"等待用户授权公开发布"})，然后结束本次运行。禁止点击发布，禁止建议用户发布；主进程也会拒绝任何发布动作。'

export function buildAgentPrompt(
  affair: import('../../shared/web-affairs/web-affair-types').WebAffair,
  attemptId: string,
): string {
  const body = buildPlatformAgentPrompt(affair, attemptId)
  return affair.articlePublishing?.publishHold
    ? `${PUBLISH_HOLD_PROMPT}\n${body}\n${PUBLISH_HOLD_PROMPT}`
    : body
}

function buildPlatformAgentPrompt(
  affair: import('../../shared/web-affairs/web-affair-types').WebAffair,
  attemptId: string,
): string {
  const publishing = affair.articlePublishing!
  const localAssets = publishing.assets.filter((asset) => asset.kind === 'local')
  if (publishing.adapterId === 'toutiao')
    return [
      '执行用户授权的头条微头条原稿任务，使用绑定原账号原 draftId，不新建、不重复上传或提交。',
      `affairId=${affair.id}; attemptId=${attemptId}; accountId=${publishing.accountId}; draftId=${publishing.draft?.platformDraftId}`,
      `sourceMarkdownPath=${publishing.source.markdownPath}`,
      '先 web_affair_get，再 article_publishing_inspect_page。只使用主进程签发的当前 selectors；禁止 evaluate、网络日志、shell、坐标或猜控件。',
      '主进程已持久且当前 matchedAssets 已复核的原图对应关系，无需重新要求用户确认。每个检查点分别 running、重新 inspect、verifying、重新 inspect、completed；以返回的新 currentStepId 继续。已有 uploaded 图片且 matchedAssets 对应齐全时完成 upload-assets；bodyMatchesFrozen=true 时不重填，完成 fill-body；标题一致时完成 fill-fields；saveState=saved 且正文图集一致时不重复保存，完成 save-draft。不可因之后的配乐尚未处理而提前停止这些已能核验的步骤。',
      '同一动作或状态回报连续两次因同一原因失败时，立即报告当前检查点 waiting-human，附结构化错误后结束。不得换 evidence 文案重复回报、截图猜测或尝试无关控件。',
      'inspect 可能自动完成步骤；每次 inspect 后先 web_affair_get 读取 currentStepId，不能继续回报检查前的旧步骤。恢复图片为 reconciling 时，只有 main 证明此前从未派发、没有平台地址且本次完整页面不存在该图，才可报告 uploading 并附实际缺失证据；其余未知上传禁止重传。',
      'upload-assets：每次先 inspect，如有 selectors.dismissAssistant 则先关闭遮挡并重新 inspect。若当前页面没有任何未关联图片，按需点击 selectors.imageOpen 打开上传面板并重新 inspect。每张冻结图片串行报告 uploading、browser_upload_file(selectors.fileInput,paths=[该文件])、waiting-platform、verifying，重新 inspect 对应 matchedAssets 才报告 uploaded。Studio 会核验唯一新增图并通过原生存草稿按钮保存；禁止自行重复选择文件。',
      'fill-body：bodyMatchesFrozen 不为 true 时，用 browser_fill(selectors.body,value=原文)，由 main 注入带首行标题的冻结全文并保存，图片保持独立图集。每次写入只有服务端全文和逐图回读一致才完成。已有匹配原图不再要求用户认领。',
      '原稿保存由 Studio 比较平台回读的全文、draftId 和逐图地址，不由你报告成功。已在其他平台发布，不得声明头条首发。配乐在重新加载后可能重置，必须在最后保存之后、提交之前重新核验。作品声明不得代用户选择。',
      '到 publish 检查点，若 inspect 签发 selectors.disableMusic，先按需 click selectors.dismissAssistant 关闭遮挡，再重新 inspect 并 click 最新 selectors.disableMusic 一次，随后 inspect 回读 checked=false；不重复切换，不沿用旧 selector。没有 selectors.publish 时停止并报告其具体原因，不绕过主进程。',
      '已有图集但未关联冻结原图时，不能猜 matchedAssets 或重复上传。在 publish 且配乐已关闭后，只 click 最新 inspect.selectors.publish 一次。工具返回结果未知时，只 inspect 当前结果及读取页面，不得重发；保留主进程记录的实际响应证据。管理页审核中或未通过由 Studio 核实并记录，立即停止操作，不自行报告审核状态。只有公开结果实际核验通过才能完成任务。当前步骤确实缺证据时报告 waiting-human，error={code:"toutiao_evidence_missing",message:"inspect 返回的具体缺口"}；不绕过工具限制。',
      '检查点按 currentStepId 串行 running→verifying→completed；只有主进程实际证据通过才完成。保存不是发布，未知提交只能核验，不得再次点击发布。',
    ].join('\n')
  if (publishing.adapterId === 'bilibili')
    return [
      hasBilibiliRetryAuthorization(publishing)
        ? '用户已明确接受可能重复，另行授权本任务同一冻结原稿重建并提交一次。旧publication仍结果未知，不能将它报告未发送；本次仅按main新代次签发的控件执行，失败不能自行重试。'
        : '执行 B站图文动态准备及单篇授权发布，不能重复发送；只按 main 当前步骤执行。',
      `affairId=${affair.id}; attemptId=${attemptId}; accountId=${publishing.accountId}; targetUID=${publishing.composer?.platformAccountId}`,
      `sourceMarkdownPath=${publishing.source.markdownPath}`,
      `B站独立标题的冻结平台值=${bilibiliPublishingTitle(publishing.fields.title)}。B站最多保留前20个 Unicode 字符；这是 main 按平台限制确定的目标，不是改写正文。填写和核验标题时使用该平台值。`,
      '先 web_affair_get，再 article_publishing_inspect_page；只使用当前 inspect 返回的 selector。检查点 pending→running→verifying→completed 必须串行；已完成不重做。每次动作前和报告前重新 inspect。',
      'upload-assets：每张图单独 uploading→browser_upload_file(selector=selectors.fileInput,paths=[该张冻结文件])→waiting-platform→verifying→inspect 匹配后 uploaded。fileInput 是 Studio 核验过的 B站图标上传入口，工具接管文件选择器；禁止先 browser_click 它、手选文件或重复上传未知结果。',
      'fill-body 使用 browser_fill(selectors.body)，由 main 注入冻结正文，标题单独在 fill-fields 填写 selectors.title。不写 Markdown 图片语法。正文和逐图必须由 main 实际核验。',
      '没有持久草稿，save-draft 只做同 UID、当前正文和逐图复核；不得伪造保存或草稿ID。',
      'fill-fields 填写独立标题后，若 bilibiliVisibility=unknown，click 当前 selectors.openPublishSettings 后重新 inspect，再按最新 selector 展开可见范围，直到 main 读到 public。不得点击选项改变可见范围；private 或缺少入口则报告具体阻塞。',
      '仅到 publish 检查点时：尚无 selectors.publish 或 submissionUnavailableReason 非空，说明发布适配尚未通过；报告 waiting-human 并附 error={code:"bilibili_submission_unavailable",message:实际原因} 后结束。之前按顺序完成准备步骤，不得自行寻找或点击发布。',
      '禁止 evaluate、shell、网络工具、猜URL/selector。遇到具体失败报告一次后结束，不擅自重建或重绑重试。',
    ].join('\n')
  if (publishing.adapterId === 'jike')
    return [
      publishing.composer?.allowPublish
        ? '执行用户授权的即刻单篇图文动态，只允许提交一次；结果未知不重发。'
        : '执行即刻图文准备任务；本任务禁止提交。',
      `affairId=${affair.id}; attemptId=${attemptId}; accountId=${publishing.accountId}; targetUID=${publishing.composer?.platformAccountId}`,
      `sourceMarkdownPath=${publishing.source.markdownPath}`,
      '先 web_affair_get，再 article_publishing_inspect_page；严格按 currentStepId 串行执行，每次动作和回报前重新 inspect，只使用 main 返回的 selector。禁止 evaluate、shell、网络日志、坐标或猜选择器。',
      '即刻页面若 inspect 返回 selectors.restoreDraft，必须先 browser_click 该签发 selector，再重新 inspect。若 Studio 签发了图集重建，反复 browser_hover(selectors.attachmentHover)→inspect→browser_click(selectors.removeAttachment)→inspect，直到图集为空；这里只清理未发送附件，不能点击发送。',
      'upload-assets：每张图单独报告 uploading，用 browser_upload_file(selectors.fileInput,paths=[该张冻结文件])，随后 waiting-platform、verifying，并以重新 inspect 的 matchedAssets 完成 uploaded。结果未知禁止重传。',
      'fill-body：用 browser_fill(selectors.body)，由 main 注入冻结稿全文并去除 Markdown 图片语法；正文首行即标题。必须由 main 回读正文和逐图完全一致。fill-fields 与 save-draft 只做当前现场复核，不编造草稿 ID 或平台保存。',
      '到 publish 检查点且 selectors.publish 已签发时，只点击一次。Studio 主进程会观察精确 /1.0/originalPosts/create 请求并记录作品 ID；提交后 web_affair_get 读取 publication.url，再导航到该公开地址，只读核验账号、冻结全文和三图。',
      '工具返回结果未知或没有公开地址时只报告具体缺口并结束，不得再次点击发送。只有公开页由 main 核验通过，才完成 publish 和 verify-publication。',
    ].join('\n')
  if (publishing.adapterId === 'weibo')
    return [
      publishing.composer?.allowPublish
        ? '执行用户授权的微博单篇图文任务，只允许提交一次；结果未知不重发。'
        : '执行微博图文准备任务；本任务禁止提交，不得点击发送，也不得建议用户发送这篇已发布的验收稿。',
      `affairId=${affair.id}; attemptId=${attemptId}; accountId=${publishing.accountId}; targetUID=${publishing.composer?.platformAccountId}`,
      `sourceMarkdownPath=${publishing.source.markdownPath}`,
      '先 web_affair_get，再 article_publishing_inspect_page；按主进程 currentStepId 顺序执行。每次动作和回报前重新 inspect，只用 main 返回的 selector，不猜选择器、不使用 evaluate、shell、网络日志或鼠标坐标。',
      '检查点状态回报必须串行：pending→running→verifying→completed；每次成功返回后读取新的 currentStepId，不能并行回报两个检查点，也不能 running 直接 completed。已完成的检查点不回报、不重做。',
      '恢复后图片为 reconciling 时，只有最新 inspect 已完整枚举且主进程证实未派发的缺失图片才可报告 uploading，并附 evidence 说明当前缺失。已有上传地址或未知派发结果禁止重试。selector 必须逐字复制最近一次 inspect 的 selectors.fileInput，不复制 bodySelector 或旧调用参数。',
      'upload-assets：没有 fileInput 但有 selectors.imageOpen 时可先点击一次图片入口，再 inspect。每张冻结图片先报告 uploading，向 selectors.fileInput 上传一个文件，再报告 waiting-platform/verifying；main 后置核验唯一新增图片；inspect 的 matchedAssets 一致才报告 uploaded。没有签发控件则停止，不重复上传。',
      'fill-body：browser_fill 使用 selectors.body，main 注入冻结正文，保留首行标题，图片独立图集。不得自己改写正文。',
      'fill-fields 只回读首行标题。save-draft 在此平台表示当前图文的提交前复核，不是保存；不点击保存，不伪造 draftId 或 saved。主进程会逐图核验当前现场。',
      publishing.composer?.allowPublish
        ? '到 publish 时最新 inspect 必须证明正文、逐图、公开设置通过；只 click selectors.publish 一次。主进程绑定本次准确图文请求的回执，inspect.publishedLinks 返回本次作品地址。browser_navigate 该地址，再 inspect 核验 UID、作品 ID、全文和每张图片。公开页核验后完成 publish，然后 verify-publication completed 携带 outputRefs={publicationUrl:inspect.url}；最后 finish_attempt(outcome=succeeded,url=inspect.url)。没有回执、审核中、正文或图片不符均 waiting-human，绝不能再次发送。'
        : '准备步骤完成后到 publish 报告 waiting-human，原因=本任务未授权提交，当前只准备不发送。然后结束本次运行，不能回报发布成功，也不要引导用户手动重发。',
      '报告 failed / waiting-human 必须传 error={code:"weibo_preparation_blocked",message:"实际卡点"}，evidence 只补充观察事实。inspect 已给出内容或权限卡点后不重复截图、提取或猜测；一次正确的失败或等待回报后结束，不调用 finish_attempt(succeeded)。',
    ].join('\n')
  if (publishing.adapterId === 'xiaohongshu')
    return [
      '执行小红书单篇图文任务，复用绑定原账号原本地草稿，不新建、不重复提交。',
      `affairId=${affair.id}; attemptId=${attemptId}; accountId=${publishing.accountId}`,
      `sourceMarkdownPath=${publishing.source.markdownPath}`,
      '先 web_affair_get，再 article_publishing_inspect_page；每次动作前和回报前重新 inspect，只用 main 签发的 selector。按 currentStepId 顺序 running → verifying → completed；inspect 可能推进步骤，重新读取再继续。',
      'Studio 从草稿箱的图文笔记分类恢复精确 draftId，并核对 UID、标题、本地保存全文及图集。登录失效、原稿不唯一或 ID 不符必须停住。',
      '小红书图集与正文分开：每张图报告 uploading，向 selectors.fileInput 上传一个冻结文件，报告 waiting-platform/verifying；main 等待真实上传并回读同一平台本地草稿，核验 fileId、尺寸及加载后才报告 uploaded。结果未知不重复上传；已有未归属图片先报告需要用户核对，不能猜对应关系。',
      'fill-body 使用 browser_fill(selector=selectors.body,value=原 Markdown)，main 去掉标题和图片标记，只填写冻结正文；保持三张图集顺序。禁止 browser_evaluate、操作平台内部 store 或猜按钮。',
      'fill-fields 只核对冻结标题；不代用户勾选原创或版权声明。平台自动保存到本机草稿库，已保存时无需点击暂存离开；只有 inspect.saveState=saved 且原账号、原稿、全文、逐图一致才能完成 save-draft。',
      'publish 只点击 selectors.publish 一次；缺少授权、出现声明、验证码或未识别弹窗时报告具体原因并等待用户。暂存离开绝不是发布。',
      '提交后从 inspect.publishedLinks 读取主进程绑定本次回执的作品链接，完成 publish 检查点后 browser_navigate 打开该链接，再 inspect 核验原账号、作品 ID、正文和逐图。不得按同名标题猜作品。',
      'result-unknown 不得再次发布。缺少平台结果或图文核验时不得回报 succeeded；出现审核中/未通过据实报告。verify-publication completed 必须携带 outputRefs={publicationUrl:inspect.url}，最后 web_affair_finish_attempt(outcome=succeeded,url=inspect.url)。',
    ].join('\n')
  if (publishing.adapterId === 'juejin')
    return [
      '执行用户授权的掘金单篇三图文章发布，复用绑定的原账号原稿，不新建、不重复提交。',
      `affairId=${affair.id}; attemptId=${attemptId}; accountId=${publishing.accountId}`,
      `sourceMarkdownPath=${publishing.source.markdownPath}`,
      '先 web_affair_get，再 article_publishing_inspect_page；每个动作前和回报前重新 inspect，只使用 main 返回的 selector。按 currentStepId 顺序 running → verifying → completed；inspect 可能推进步骤，每次重新读当前步骤。',
      '单图次数以 asset.uploadAttempts 数组长度为准；sideEffect.targetId 中的 attempt 编号不是已尝试次数。上限仍为三次，不得改状态绕过。',
      '每张本地图片：报告 uploading，向 selectors.fileInput 上传一个冻结文件，报告 waiting-platform/verifying，inspect 的 matchedAssets 对应地址确认后才报告 uploaded。不要打开系统文件选择器，不重复上传结果未知图片。',
      'fill-body 调 browser_fill(selector=selectors.body,value=原 Markdown)，main 注入冻结全文和已核验图片。不要操作 DOM 或调用 browser_evaluate。正文及每张图位置通过且 saved 才完成。',
      'fill-fields：有 selectors.openPublishSettings 时先点击打开字段面板，这不是提交。标题/摘要不同时 fill 对应 selector；分类不同时 click selectors.category；标签不同时 fill tagEditor.inputSelector=冻结标签，再 inspect 后 click selectors.tags。所有已匹配字段不重写。',
      'save-draft 等待 inspect.saveState=saved，并再次核对所有冻结字段。',
      'publish：如需要先点击 selectors.openPublishSettings，再 inspect；只点击 selectors.publish（确定并发布）一次。出现验证码、声明或未知弹窗停住并报具体原因，不猜测下一按钮。',
      '发布后只核验，禁止重复发布；通过 inspect.publishedLinks 或实际公开页核验原账号、原文、三图。结果未知只查，不能重发。',
      'verify-publication 完成必须携带 outputRefs={publicationUrl:inspect.url}，最后 web_affair_finish_attempt(outcome=succeeded,url=inspect.url,summary=真实结果)。保存不能当发布成功。',
    ].join('\n')
  if (publishing.adapterId === 'zhihu')
    return [
      '执行用户已授权的知乎单篇图文提交。使用当前绑定原稿，不新建、不换账号。',
      '同一动作或状态回报连续两次因同一原因失败，立即报告当前步骤 waiting-human，附 error={code:"zhihu_evidence_missing",message:实际卡点} 后结束。不得刷新碰运气、换证据文案重复回报、倒退图片状态或改用通用完成工具绕过发布检查点。',
      `affairId=${affair.id}; attemptId=${attemptId}; accountId=${publishing.accountId}`,
      `sourceMarkdownPath=${publishing.source.markdownPath}`,
      '先 web_affair_get，再 article_publishing_inspect_page。每次动作前和完成回报前重新 inspect，只使用适配器签发的唯一 selector。',
      '按 currentStepId 顺序执行。检查点 running → verifying → completed；inspect 可能自动推进，继续前重新读取当前步骤。已经完成的步骤不得重报或倒退。',
      '原稿管理页恢复与账号、标题、draftId、保存核验由 Studio 执行；缺失证据必须停止，不猜测 selector。',
      '每张本地图片：报告 uploading，向 selectors.fileInput 上传该冻结文件，报告 waiting-platform/verifying，再 inspect 读取 matchedAssets[assetId] 后报告 uploaded。fileInput 已提供就直接上传，不点击图片按钮弹出系统选择器。上传结果未知只核验，不重复上传。',
      '全部图片上传后，fill-body 使用 browser_fill(selector=selectors.body,value=原 Markdown)。Studio 会在派发边界把冻结全文与已核验的平台图片送入知乎正文编辑器，保持图片位置。不要自行 browser_evaluate 或操作 DOM。',
      '若 inspect.bodyMatchesFrozen=true 且 saveState=saved，直接核验完成，不重写正文。知乎没有显式保存按钮，必须等待 inspect.saveState=saved，不能把字数非零当保存成功。',
      'fill-fields 只核验冻结标题；保持现有无声明，不代用户作原创、版权等声明。保存回读通过后完成 save-draft。',
      'publish 时只点击 inspect.selectors.publish 一次。出现声明、验证码、风控或未知弹窗立即报告具体卡点，不猜下一按钮。',
      '提交后只读核验：打开 inspect.publishedLinks 中与原稿 ID 一致的文章链接，inspect 核对账号、ID、标题、正文及三图。publicationBlocker 非空则报告等待原因，不能回报发布成功。',
      '若 publication.status=result-unknown 或 dispatched/verifying，只允许核验，禁止再次发布。全部真实证据通过后回报 article_publishing_report_checkpoint(stepId=verify-publication,status=verifying)，再回报 completed，completed 必须携带 outputRefs={publicationUrl:inspect.url}。最后 web_affair_finish_attempt(outcome=succeeded,url=inspect.url,summary=真实核验结果)。缺少 outputRefs.publicationUrl 不能完成结果核验。',
    ].join('\n')
  const currentStep =
    publishing.checkpoints.find(
      (checkpoint) => checkpoint.stepId === publishing.execution.currentStepId,
    ) ?? publishing.checkpoints.find((checkpoint) => checkpoint.status !== 'completed')
  const resultVerificationOnly =
    !hasCsdnRetryAuthorization(publishing) &&
    (publishing.publication.status === 'result-unknown' ||
      publishing.execution.currentStepId === 'verify-publication')
  return [
    `执行一条已由用户在 Studio 明确启动的 CSDN 单篇文章发布事务。`,
    `affairId=${affair.id}`,
    `attemptId=${attemptId}`,
    `accountId=${publishing.accountId}`,
    `sourceMarkdownPath=${publishing.source.markdownPath}`,
    `从检查点 ${currentStep?.stepId ?? 'verify-publication'} 开始；已完成检查点和已核验图片不得重放。`,
    ...(resultVerificationOnly
      ? [
          `本次只允许读取页面并核验既有发布结果；禁止填写、上传、保存或再次点击发布。找到现有文章后只回写 URL 和证据。`,
        ]
      : []),
    `main 已把可见账号页、Agent Run 和 BrowserTask 精确绑定到本次执行代次；禁止另开账号页。先调用 web_affair_get 读取冻结状态。`,
    `每个检查点开始和成功回报前都调用 article_publishing_inspect_page；只使用 csdn@1 返回的唯一 selector 和页面证据。适配器返回 unsupported 或没有 selector 时立即转人工，禁止自行枚举或猜测 CSDN selector。`,
    `若 inspect 返回 selectors.dismissAssistant，先用 browser_click 点击它收起挡住编辑器的 CSDN AI 助手，再重新 inspect；不要进入 AI Chat iframe，不用强制点击或猜测关闭按钮。`,
    `open-editor 必须取得本任务 draftId 和已保存证据才完成。全新空白编辑器没有 draftId 时：先用 browser_fill 向 selectors.title 填写冻结标题；重新 inspect；再用 browser_frame_execute（frameAction=fill）向签发的正文 iframe 填写冻结标题 trim 后的前 10 个字符作为建稿占位；重新 inspect；最后 browser_click 点击 selectors.save 一次。CSDN 保存要求正文非空，该短占位低于自动保存阈值，不算 fill-body 完成。主进程记录真实保存响应中的编号并从草稿箱找回同稿；之后重新 inspect。禁止新建第二份或跳过 open-editor；后续 fill-body 必须用完整原文替换占位。`,
    `检查点状态按 running → verifying → completed 回报，不能从 running 直接 completed。恢复时先读当前状态，已 completed 的步骤不得退回或重报。`,
    `若 inspect 返回 editor.bodyFrameSelector，正文只用 browser_frame_execute，frameAction=fill，frameSelector=该值，selector=selectors.body；不得操作旁边的 AI Chat iframe。保存按钮不代表已保存，必须读回 saveState=saved 后才能报告保存完成。`,
    `核对已有正文时，使用 browser_frame_content，frameSelector=inspect 返回的 editor.bodyFrameSelector，selector=selectors.body，读取正文文本与源 Markdown 比对；不要猜 frameUrl/frameName，iframe 可能没有独立 URL。不要使用 browser_evaluate，不要把 bodyTextLength 非零当成完整正文证据；已有完整正文无需重填。若 inspect.bodyMatchesFrozen=true 且 saveState=saved，Studio 已完成正文和逐图位置核验，直接继续检查点核验，不重复填写。`,
    `fill-fields 若 inspect 返回 tagEditor：先点击 openSelector，重新 inspect；用 browser_fill 在 inputSelector 填入一个尚缺失的冻结 tags 值，再 inspect；用 browser_press（selector=inputSelector,key=Enter）提交这个标签，再 inspect 核验 fieldValues.tags。输入框里的搜索词不算已添加标签；不得用无目标的 browser_press_key。`,
    'fill-fields 若 inspect 返回 categoryEditor 且 fieldValues.category 不匹配：已有 inputSelector 时直接使用，否则点击 openSelector 再 inspect；只 fill 冻结 category，重新 inspect 后在该 inputSelector 用 browser_press(key=Tab) 触发原生失焦提交，再 inspect 核验 fieldValues.category。pendingValue 只是临时输入，不能当作已选分类；不要按 Enter，它会额外新建空白分类。已匹配的分类不得重建。',
    '若 inspect 返回 selectors.dismissOutline，使用该唯一按钮收起遮挡字段的正文目录，再重新 inspect；目录只是页面辅助面板，不是分类字段，不使用 force 点击被遮挡控件。',
    '若 inspect 返回 selectors.dismissTagEditor 且冻结标签已经全部匹配，用 browser_click 点击该唯一关闭按钮，再 inspect 确认面板关闭后继续保存或发布，避免下拉层挡住按钮。不要使用无目标 Escape。',
    `每次 inspect 可能由 main 推进检查点。inspect 后先读取 web_affair_get 的 currentStepId/current operation，再选择动作，不回报旧检查点。`,
    `图片共有 ${localAssets.length} 张。每张上传必须依次报告 uploading、waiting-platform、verifying；只有重新读取编辑器取得平台 URL 和页面证据后才能报告 uploaded。`,
    `正文图片使用 selectors.imageOpen 打开图片上传面板，重新 inspect 后向 selectors.fileInput 单次上传一个冻结文件；封面和反馈上传框不属于正文。上传返回后重新 inspect，从 matchedAssets[assetId] 读取主进程观察到的平台地址，不能自行挑选另一张图片 URL。主进程会核验该文件上传后唯一新增且已加载的图片。`,
    `有图片的 fill-body 仍使用 browser_frame_execute(frameAction=fill) 向签发正文区域填写原 Markdown；Studio 将使用冻结原文件及已核验图片地址写入格式化正文，逐图验证原文位置、顺序、替代文字和加载，再读回服务端保存。不可另行 browser_evaluate、粘贴图片或更换编辑器。`,
    `文章发布动作由主进程根据当前事务、步骤、账号、页面和适配器三态核验；普通“确认上传”和已授权的单篇常规发布可继续，人工专属或未知动作会自动暂停。`,
    `单图最多 3 次安全尝试；派发后结果不明必须报告 result-unknown 并先对账，禁止盲目重复上传。`,
    `验证码、风控、法律/版权声明、账号或内容不一致、未知页面必须暂停给用户。`,
    'inspect.publicationBlocker 是平台状态栏的真实阻塞。审核中或审核未通过由 Studio 根据原账号、原稿 ID 和页面证据记录，立即停止，不自行回报审核状态。仅自己可见等其他阻塞据实报告人工处理。禁止标成功、重发、改文或申诉。',
    `verify-publication 是 Agent 必须自动执行的只读核验，不要求用户确认。成功页不是核验终点：用 browser_navigate 打开 inspect.publishedLinks 中匹配当前账号和原稿 ID 的唯一文章链接，再 inspect 核对 published-article、账号、标题和 URL；可信证据齐全后回报 checkpoint verifying/completed 和 web_affair_finish_attempt(outcome=succeeded, url=actual URL)。不可访问或不匹配则报告具体等待原因，绝不重发。`,
    `发布动作派发后必须立即进入结果核验；断线或证据不足只报告 result-unknown，禁止再次点击发布。`,
  ].join('\n')
}

function hasPlatformPublishingProgress(publishing: ArticlePublishingState): boolean {
  if (publishing.sideEffects.length > 0) return true
  if (publishing.assets.some((asset) => asset.status !== 'pending')) return true
  return publishing.checkpoints.some(
    (checkpoint) =>
      !['verify-account', 'open-editor'].includes(checkpoint.stepId) &&
      checkpoint.status !== 'pending',
  )
}

function invalid<T>(message: string): WebAffairOperationResult<T> {
  return { success: false, error: { code: 'INVALID_INPUT', message } }
}

function stableRuntimeEventId(
  attemptId: string,
  executionGeneration: number,
  launchOperationId: string,
  event: string,
): string {
  return `${attemptId}:g${executionGeneration}:${launchOperationId}:${event}`
}

function extractRuntimeError(data: unknown): string {
  if (data instanceof Error) return data.message
  if (data && typeof data === 'object') {
    const message = (data as { message?: unknown; error?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message.trim()
    const error = (data as { error?: unknown }).error
    if (typeof error === 'string' && error.trim()) return error.trim()
  }
  return 'Agent Run 异常结束，发布结果尚未核验'
}

function notFound<T>(message: string): WebAffairOperationResult<T> {
  return { success: false, error: { code: 'NOT_FOUND', message } }
}

export function articlePublishingAffairs(snapshot: WebAffairProjectSnapshot) {
  return snapshot.affairs.filter(
    (affair) => affair.kind === 'article-publishing' && Boolean(affair.articlePublishing),
  )
}
