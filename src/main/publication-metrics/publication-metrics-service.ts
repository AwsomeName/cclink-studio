import type { WebAffair } from '../../shared/web-affairs/web-affair-types'
import type { WebResourceLaunchDescriptor } from '../../shared/web-resources/web-resource-types'
import {
  isPublicationMetricsPlatform,
  workUrlMatchesSite,
  type PublicationMetricsErrorCode,
  type PublicationPageReading,
  type ReadPublicationMetricsInput,
  type ReadPublicationMetricsResult,
} from '../../shared/ipc/publication-metrics'
import { buildCollectScript } from './page-collect-script'
import {
  interpretSnapshot,
  isSameWork,
  looksLikeLoginUrl,
  PLATFORM_READ_RULES,
  publicationArticleId,
  sanitizePageSnapshot,
} from './page-parsers'

export interface PublicationViewIdentity {
  workspaceKey: string | null | undefined
  profileId: string | null | undefined
  accountId: string | null | undefined
  url: string
  runtimeGeneration: number
  webContentsId: number
  documentGeneration: number
}

/** 全部依赖由运行时注入，便于测试；服务本身不持有任何发布状态。 */
export interface PublicationMetricsDeps {
  canAccessWorkspace(rendererId: number, workspacePath: string): boolean
  resolveWorkspaceId(workspacePath: string): Promise<string | null>
  getAffair(workspaceId: string, affairId: string): WebAffair | null
  /** 只返回未归档、未合并账号的网站地址。 */
  getAccountSiteOrigin(accountId: string): string | null
  resolveLaunch(accountId: string): WebResourceLaunchDescriptor | null
  /** 该账号正被 Agent 任务或发布恢复占用时抛出原因。 */
  assertAccountAvailable(accountId: string): void
  isWorkspaceActive(workspacePath: string): boolean
  /** 在当前工作空间另开后台标签页并绑定账号登录环境，返回标签 ID。 */
  openTab(
    workspaceRef: ReadPublicationMetricsInput['workspaceRef'],
    descriptor: WebResourceLaunchDescriptor,
  ): Promise<string>
  viewIdentity(tabId: string): PublicationViewIdentity | null
  isTabClaimed(tabId: string): boolean
  collect(tabId: string, script: string, view: PublicationViewIdentity): Promise<unknown>
  closeTab(tabId: string): Promise<void>
  now(): number
  sleep(ms: number): Promise<void>
}

/** 发布执行仍在进行的状态；此时不碰该作品，避免与发布任务争抢账号页面。 */
const ACTIVE_EXECUTION = new Set(['preparing', 'running', 'checking-runtime', 'waiting-human'])
const READ_TIMEOUT_MS = 20_000
const POLL_MS = 1_000
/** 正文先出来、数字或评论后加载时，最多再等这么久，期间保留读到最多的一次。 */
const SETTLE_MS = 6_000

/**
 * 页面仍在跳转（如平台先出验证页）时，Electron 的脚本执行可能一直不返回。
 * 超时按“这次没读到”处理返回 null，由轮询再试，避免整个读取卡死。
 */
export function collectWithin(task: Promise<unknown>, ms: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  return Promise.race([task, timeout]).finally(() => clearTimeout(timer))
}

/** 该有的数字都读到了，且页面说有评论时至少看到一条。 */
function isSettled(reading: PublicationPageReading): boolean {
  if (reading.status !== 'complete') return false
  if (reading.metrics.comments?.value) return reading.comments.length > 0
  return !PLATFORM_READ_RULES[reading.platform].zeroCommentsWhileLoading
}

/** 同样完整时取较新的一次。 */
function isFuller(next: PublicationPageReading, best: PublicationPageReading): boolean {
  if (next.missing.length !== best.missing.length) return next.missing.length < best.missing.length
  return next.comments.length >= best.comments.length
}

function fail(code: PublicationMetricsErrorCode, message: string): ReadPublicationMetricsResult {
  return { success: false, error: { code, message } }
}

/**
 * 从已核验作品的公开页面读取指标和可见评论。只读：不点击、不提交、不写平台。
 * 读到的结果交回渲染进程写入运营记录；发布进度仍只归 WebAffair。
 */
export class PublicationMetricsService {
  private reading = false

  constructor(private readonly deps: PublicationMetricsDeps) {}

  async read(
    input: ReadPublicationMetricsInput,
    rendererId: number,
  ): Promise<ReadPublicationMetricsResult> {
    if (!this.deps.canAccessWorkspace(rendererId, input.workspaceRef.path))
      return fail('WORKSPACE_REQUIRED', '请从工作空间选择器打开已授权的本地目录')
    if (this.reading) return fail('BUSY', '已有作品页正在读取，请等它结束')
    this.reading = true
    try {
      return await this.readUnlocked(input)
    } catch (error) {
      return fail('FAILED', error instanceof Error ? error.message : '读取作品页失败')
    } finally {
      this.reading = false
    }
  }

  private async readUnlocked(
    input: ReadPublicationMetricsInput,
  ): Promise<ReadPublicationMetricsResult> {
    const deps = this.deps
    const path = input.workspaceRef.path
    const workspaceId = await deps.resolveWorkspaceId(path)
    if (!workspaceId) return fail('WORKSPACE_REQUIRED', '请先打开一个可写的本地工作空间')
    const affair = deps.getAffair(workspaceId, input.affairId)
    if (!affair || affair.workspaceRef.kind !== 'local' || affair.workspaceRef.path !== path)
      return fail('NOT_PUBLISHED', '当前工作空间里没有这个作品')
    const article = affair.articlePublishing
    const url = article?.publication.url?.trim()
    if (!article || article.publication.status !== 'published' || !url)
      return fail('NOT_PUBLISHED', '作品还没核验发布或没有链接，不能读取')
    const platform = article.adapterId
    if (!isPublicationMetricsPlatform(platform))
      return fail('UNSUPPORTED_PLATFORM', '该平台暂不支持自动读取，请手工录入')
    if (!publicationArticleId(url, platform))
      return fail('SITE_MISMATCH', '作品链接不是该平台的文章页，不能自动读取')
    if (ACTIVE_EXECUTION.has(article.execution.status))
      return fail('BUSY', '该作品的发布任务还在进行，等它结束后再读取')

    const accountId = article.accountId
    const origin = deps.getAccountSiteOrigin(accountId)
    if (!origin) return fail('ACCOUNT_UNAVAILABLE', '发布账号已归档或不存在')
    if (!workUrlMatchesSite(url, origin))
      return fail('SITE_MISMATCH', '作品链接与账号网站不在同一 HTTPS 域名，不能用该账号读取')
    const launch = deps.resolveLaunch(accountId)
    if (!launch || launch.webResourceRef.accountId !== accountId)
      return fail('ACCOUNT_UNAVAILABLE', '无法取得该账号的浏览器环境')
    try {
      deps.assertAccountAvailable(accountId)
    } catch (error) {
      return fail('BUSY', error instanceof Error ? error.message : '该账号正被其他任务使用')
    }
    if (!deps.isWorkspaceActive(path)) return fail('WORKSPACE_INACTIVE', '请先切回该工作空间再读取')

    let tabId: string
    try {
      tabId = await deps.openTab(input.workspaceRef, {
        ...launch,
        title: `读取数据 · ${affair.title}`.slice(0, 160),
        entryUrl: url,
      })
    } catch (error) {
      return fail(
        'FAILED',
        '打开作品页失败：' + (error instanceof Error ? error.message : String(error)),
      )
    }
    try {
      return await this.collectUntilSettled(tabId, url, platform, accountId, launch, path)
    } finally {
      await deps.closeTab(tabId).catch(() => undefined)
    }
  }

  private async collectUntilSettled(
    tabId: string,
    url: string,
    platform: Parameters<typeof interpretSnapshot>[0],
    accountId: string,
    launch: WebResourceLaunchDescriptor,
    path: string,
  ): Promise<ReadPublicationMetricsResult> {
    const deps = this.deps
    const script = buildCollectScript(platform)
    const deadline = deps.now() + READ_TIMEOUT_MS
    let last = fail('UNRECOGNIZED', '作品页没有加载出来，请稍后重试')
    let best: PublicationPageReading | null = null
    let settleBy = deadline
    for (;;) {
      const view = deps.viewIdentity(tabId)
      if (
        !view ||
        view.workspaceKey !== path ||
        view.profileId !== launch.browserProfileId ||
        view.accountId !== accountId
      )
        return fail('PAGE_CHANGED', '作品页已关闭或登录环境变了，没有读取')
      if (deps.isTabClaimed(tabId)) return fail('BUSY', '作品页被其他任务接管，已停止读取')
      try {
        deps.assertAccountAvailable(accountId)
      } catch (error) {
        return fail('BUSY', error instanceof Error ? error.message : '该账号正被其他任务使用')
      }
      if (!isSameWork(view.url, url, platform)) {
        if (looksLikeLoginUrl(view.url))
          return fail('LOGIN_REQUIRED', '作品页跳到了登录页，请先用该账号打开作品页登录后再读取')
        last = fail('PAGE_CHANGED', '作品页跳到了别的地址，没有读取')
      } else {
        let raw: unknown = null
        try {
          raw = await deps.collect(tabId, script, view)
        } catch {
          last = fail('PAGE_CHANGED', '作品页在读取期间发生了跳转')
        }
        const snapshot = raw === null ? null : sanitizePageSnapshot(raw)
        if (snapshot && !isSameWork(snapshot.url, url, platform)) {
          last = fail('PAGE_CHANGED', '作品页跳到了别的地址，没有读取')
        } else if (snapshot) {
          const verdict = interpretSnapshot(platform, snapshot)
          if (verdict.kind === 'read') {
            const reading = { ...verdict.reading, readAt: new Date(deps.now()).toISOString() }
            if (isSettled(reading)) return { success: true, data: reading }
            if (!best) settleBy = Math.min(deadline, deps.now() + SETTLE_MS)
            if (!best || isFuller(reading, best)) best = reading
          } else {
            last = fail(verdict.code, verdict.message)
            if (!verdict.retryable) return last
          }
        }
      }
      if (best && deps.now() >= settleBy) return { success: true, data: best }
      if (deps.now() >= deadline) return last
      await deps.sleep(POLL_MS)
    }
  }
}
