import { eligibleCsdnRetryEffect } from '../../../../shared/article-publishing/csdn-retry'
import { canReduceUnsubmittedTags } from '@shared/article-publishing/reduce-unsubmitted-tags'
import { toutiaoRecoveryPage } from '@shared/article-publishing/toutiao-recovery-page'
import {
  eligibleBilibiliRetryEffect,
  canCarryUnusedBilibiliRetry,
} from '../../../../shared/article-publishing/bilibili-retry'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  ArticlePublishingAsset,
  ArticlePublishingSourcePreview,
} from '@shared/article-publishing/article-publishing-types'
import { articlePublishingDetailDefinitions } from '@shared/article-publishing/article-publishing-plan'
import type { WebAffair } from '@shared/web-affairs/web-affair-types'
import { usePublishingResources } from './use-publishing-resources'
import { PhoneSubmission } from '../promotion/PhoneSubmission'
import { readManuscript } from '../promotion/submission-navigation'
import { ManuscriptCard } from '../promotion/ManuscriptFiles'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  type SubmissionPlatform as ArticlePublishingPlatform,
  submissionPlatforms,
  canVerifySubmissionOnly,
  platformReviewLabel,
  hasUnknownSubmissionResult,
} from '@shared/article-publishing/submission'
import { useUIStore } from '../../stores/ui-store'
import type { Tab } from '../../types'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useCommandStore } from '../../stores/command-store'
import {
  ensurePublishingConversation as ensureSharedPublishingConversation,
  launchArticlePublishing,
  articlePublishingPlatformLabel,
} from './launch-article-publishing'
import { resolveAndOpenWebResourceTab } from '../web-resources/web-resource-tab'
import { notifyWebResourcesChanged } from '../web-resources/web-resource-events'
import { copyTextToClipboard } from '../../utils/clipboard'
import {
  CHECKPOINT_LABELS,
  articlePublishingPreviewDefinitions,
  createArticleMarkdownOpenDialogOptions,
  formatArticlePublishingAccountOption,
  getArticlePublishingRuntimeBinding,
  getArticlePublishingFileDetails,
  publishingTabConversation,
  sameSubmission,
} from './article-publishing-tab'
import { articlePlatformForOrigin } from '@shared/article-publishing/final-draft'
import './article-publishing.css'

const ARTICLE_PUBLISHING_PLATFORM_OPTIONS: ReadonlyArray<{
  value: Exclude<ArticlePublishingPlatform, 'xiaohongshu'>
  label: string
}> = [
  { value: 'csdn', label: 'CSDN' },
  { value: 'zhihu', label: '知乎' },
  { value: 'juejin', label: '掘金' },
  { value: 'weibo', label: '微博图文' },
  { value: 'toutiao', label: '头条微头条' },
  { value: 'bilibili', label: 'B站图文动态' },
  { value: 'jike', label: '即刻图文动态' },
]

function isArticlePublishingPlatform(value: string): value is ArticlePublishingPlatform {
  return submissionPlatforms.some((id) => id === value)
}

const EXECUTION_LABELS: Record<string, string> = {
  draft: '尚未开始',
  preparing: '正在启动',
  running: '执行中',
  'checking-runtime': '待核验',
  'waiting-human': '待人工处理',
  interrupted: '已中断，可恢复',
  cancelled: '已终止',
  failed: '失败，可重试',
  published: '已发布',
  'result-unknown': '网页动作结果未知，只能核验',
}

export function ArticlePublishingTab({ tab }: { tab: Tab }): React.ReactElement {
  const submission = tab.articlePublishing?.submission
  const scoped = !!submission || tab.articlePublishing?.fromPromotion
  const current = useTabStore((s) => s.activeTabId === tab.id)
  const committing = useWorkspaceStore((s) => s.committing)
  const conversationId = tab.articlePublishing && publishingTabConversation(tab.articlePublishing)
  const selected = useAgentStore((s) => s.activeConversationId === conversationId)
  const [bindingError, setBindingError] = useState('')
  useLayoutEffect(() => {
    const workspaceRef = tab.workspaceRef
    if (!current || committing || !scoped || workspaceRef?.kind !== 'local' || !conversationId)
      return
    let live = true
    setBindingError('')
    useUIStore.getState().showAgentChat()
    if (!selected)
      void ensureSharedPublishingConversation(
        workspaceRef,
        { workspaceRef, submission, title: tab.title },
        conversationId,
        true,
      ).catch((error) => {
        if (live) setBindingError(String(error))
      })
    return () => {
      live = false
    }
  }, [
    current,
    committing,
    scoped,
    submission,
    conversationId,
    selected,
    tab.workspaceRef,
    tab.title,
  ])
  if (bindingError)
    return (
      <p role="alert" className="article-publishing-error">
        {bindingError}
      </p>
    )
  if (
    tab.workspaceRef?.kind === 'local' &&
    (tab.articlePublishing?.phone || submission?.platform === 'xiaohongshu')
  )
    return <PhoneSubmission tab={tab} workspaceRef={tab.workspaceRef} />
  if (tab.workspaceRef?.kind === 'local' && submission?.platform === 'wechat')
    return (
      <main className="article-publishing-page">
        <header className="article-publishing-header">
          <div>
            <h1>公众号 · 手动投稿</h1>
            <p>请本人在公众号后台核对账号、正文和配图后提交。Studio 不会自动发布。</p>
          </div>
        </header>
        <ManuscriptCard
          workspaceRef={tab.workspaceRef}
          markdownPath={submission.markdownPath}
          submission={submission}
          platform="wechat"
        />
      </main>
    )
  return <WebPublishingTab tab={tab} />
}

function WebPublishingTab({ tab }: { tab: Tab }) {
  const workspaceRef = tab.workspaceRef
  const submission = tab.articlePublishing?.submission
  const affairId = tab.articlePublishing?.affairId ?? null
  const fromPromotion = tab.articlePublishing?.fromPromotion
  const projectSubmission = !!submission || fromPromotion
  const updateBinding = useTabStore((state) => state.updateTabArticlePublishing)
  const updateTitle = useTabStore((state) => state.updateTabTitle)
  const [revisionOf, setRevisionOf] = useState<string | null>(null)
  const [preview, setPreview] = useState<ArticlePublishingSourcePreview | null>(null)
  const [sourcePathInput, setSourcePathInput] = useState('')
  const { resources, error: resourceError } = usePublishingResources(workspaceRef)
  const [affair, setAffair] = useState<WebAffair | null>(null)
  const [accountId, setAccountId] = useState('')
  const [platform, setPlatform] = useState<ArticlePublishingPlatform>(
    submission && isArticlePublishingPlatform(submission.platform) ? submission.platform : 'csdn',
  )
  const [localDraftId, setLocalDraftId] = useState('')
  const [existingDraftUrl, setExistingDraftUrl] = useState('')
  const [platformAccountId, setPlatformAccountId] = useState('')
  const [allowWeiboPublish, setAllowWeiboPublish] = useState(false)
  useEffect(() => {
    setAllowWeiboPublish(false)
  }, [platform, accountId, platformAccountId, preview])
  const platformLabel = articlePublishingPlatformLabel(platform)
  const [accountLabelDraft, setAccountLabelDraft] = useState('')
  const [savingAccountLabel, setSavingAccountLabel] = useState(false)
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [tags, setTags] = useState('')
  const [category, setCategory] = useState('')
  const [coverAssetId, setCoverAssetId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const sourceIssue = useSourceIssue(
    projectSubmission ? workspaceRef : undefined,
    submission,
    !affairId || revisionOf ? preview?.source : affair?.articlePublishing?.source,
    !!affairId && !revisionOf,
  )
  const refreshTicket = useRef(0)
  const reload = useCallback(async (): Promise<void> => {
    if (!workspaceRef || !affairId) return
    const ticket = ++refreshTicket.current
    const result = await window.cclinkStudio.webAffairs.getSnapshot({ workspaceRef })
    if (ticket !== refreshTicket.current) return
    if (!result.success) throw new Error(result.error.message)
    const next = result.data.affairs.find((item) => item.id === affairId)
    if (!next?.articlePublishing) throw new Error('文章发布事务不存在')
    if (next.submission && !submission)
      updateBinding(tab.id, { affairId, submission: next.submission })
    if (submission && submission.key !== next.submission?.key) throw Error('投稿与事务绑定不匹配')
    setAffair(next)
    setError(null)
  }, [affairId, workspaceRef, submission, tab.id, updateBinding])

  useEffect(() => {
    if (!affairId) return
    const refresh = (): void => {
      void reload().catch((reason) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      )
    }
    const refreshWhenVisible = (): void => {
      if (document.visibilityState === 'visible') refresh()
    }
    refresh()
    const unsubscribe = window.cclinkStudio.webAffairs.onChanged(({ affairId: changedId }) => {
      if (changedId === affairId) refresh()
    })
    // A detached browser can keep publishing while this window is backgrounded.
    // Re-read the sole state owner on return; never infer progress from focus.
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      refreshTicket.current++
      unsubscribe()
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [affairId, reload])

  const csdnAccounts = useMemo(() => {
    if (!resources) return []
    const websites = new Map(resources.websites.map((website) => [website.id, website]))
    return resources.accounts.flatMap((account) => {
      const website = websites.get(account.websiteId)
      return website &&
        !account.archivedAt &&
        !account.mergedIntoAccountId &&
        articlePlatformForOrigin(website.origin) === platform
        ? [{ account, website }]
        : []
    })
  }, [resources, platform])

  const selectedCsdnAccount = useMemo(
    () => csdnAccounts.find(({ account }) => account.id === accountId)?.account ?? null,
    [accountId, csdnAccounts],
  )

  useEffect(() => {
    setAccountLabelDraft(selectedCsdnAccount?.label ?? '')
  }, [selectedCsdnAccount])

  const runtimeBinding = useMemo(() => getArticlePublishingRuntimeBinding(affair), [affair])

  const ensurePublishingConversation = useCallback(
    async (
      targetAffair: WebAffair,
      conversationId: string,
      activate: boolean,
      revealPanel = true,
    ): Promise<string> =>
      workspaceRef
        ? ensureSharedPublishingConversation(
            workspaceRef,
            targetAffair,
            conversationId,
            activate,
            revealPanel,
          )
        : conversationId,
    [workspaceRef],
  )

  const sourceRequest = useRef(0)
  const readMarkdown = useCallback(
    async (markdownPath: string, target?: ArticlePublishingPlatform): Promise<void> => {
      if (!markdownPath.trim() || workspaceRef?.kind !== 'local') return
      const ticket = ++sourceRequest.current
      setSourcePathInput(markdownPath)
      setPreview(null)
      setBusy(true)
      setError(null)
      setNotice(null)
      try {
        const result = await window.cclinkStudio.articlePublishing.inspectSource({
          workspaceRef,
          markdownPath,
          submission,
        })
        if (ticket !== sourceRequest.current) return
        if (!result.success) throw new Error(result.error.message)
        const fields =
          target === 'csdn' || target === 'zhihu' ? result.data.platformFields?.[target] : undefined
        setPreview(result.data)
        setTitle(fields?.title || result.data.title)
        setSummary(fields?.summary || result.data.summary)
        if (fields?.tags) setTags(fields.tags.join(', '))
        setNotice(`已识别 ${result.data.assets.length} 个去重图片资源`)
      } catch (reason) {
        if (ticket === sourceRequest.current)
          setError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        if (ticket === sourceRequest.current) setBusy(false)
      }
    },
    [workspaceRef, submission],
  )
  const prefill = affairId ? undefined : tab.articlePublishing?.prefill
  useEffect(() => {
    if (submission && !affairId && isArticlePublishingPlatform(submission.platform)) {
      void readMarkdown(submission.markdownPath, submission.platform)
    } else if (
      prefill &&
      isArticlePublishingPlatform(prefill.platform) &&
      prefill.platform !== 'xiaohongshu'
    ) {
      setPlatform(prefill.platform)
      setAccountId(prefill.accountId)
      void readMarkdown(prefill.markdownPath, prefill.platform)
    }
    return () => {
      sourceRequest.current++
    }
  }, [prefill, readMarkdown, submission, affairId])

  if (!workspaceRef || workspaceRef.kind !== 'local') {
    return <div className="article-publishing-state">文章发布只支持当前本地工作空间。</div>
  }

  const reportError = (reason: unknown) =>
    setError(reason instanceof Error ? reason.message : String(reason))
  const selectMarkdown = async (): Promise<void> => {
    const selected = await window.cclinkStudio.dialog.showOpenDialog(
      createArticleMarkdownOpenDialogOptions(workspaceRef),
    )
    const markdownPath = selected.filePaths[0]
    if (!selected.canceled && markdownPath) await readMarkdown(markdownPath)
  }

  const updateAccountLabel = async (): Promise<void> => {
    if (!selectedCsdnAccount) return
    const label = accountLabelDraft.trim()
    if (!label) {
      setError('请输入账号手机号或平台用户名')
      return
    }
    setSavingAccountLabel(true)
    setError(null)
    try {
      const result = await window.cclinkStudio.webResources.updateAccount({
        accountId: selectedCsdnAccount.id,
        label,
      })
      if (!result.success) throw new Error(result.error.message)
      notifyWebResourcesChanged()
      setNotice('账号名称已更新，其他账号入口也会同步显示。')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSavingAccountLabel(false)
    }
  }

  const executeTask = async (targetAffair: WebAffair, retry = false): Promise<void> => {
    const publishing = targetAffair.articlePublishing
    if (!targetAffair.id || !publishing || !workspaceRef) return
    if (projectSubmission && (retry || useTabStore.getState().activeTabId !== tab.id))
      throw Error('请返回原投稿进行核对')
    // CSDN's editor overlays intercept controls in the narrow pane left by the Agent
    // panel. Start with the browser visible at full workbench width; the explicit
    // "打开 Agent" action still reveals the conversation when requested.
    const launched = await launchArticlePublishing(workspaceRef, targetAffair, {
      fromPromotion,
      revealPanel: publishing.adapterId !== 'csdn',
      retry: {
        ...(retry && eligibleCsdnRetryEffect(publishing)
          ? {
              csdnRetry: {
                previousEffectKey: eligibleCsdnRetryEffect(publishing)!.key,
                observedGeneration: publishing.execution.currentGeneration,
                acceptPossibleDuplicate: true as const,
              },
            }
          : {}),
        ...(retry && eligibleBilibiliRetryEffect(publishing)
          ? {
              bilibiliRetry: {
                previousEffectKey: eligibleBilibiliRetryEffect(publishing)!.key,
                observedGeneration: publishing.execution.currentGeneration,
                acceptPossibleDuplicate: true as const,
              },
            }
          : {}),
      },
    }).catch(async (reason: unknown) => {
      await reload().catch(() => undefined)
      throw reason
    })
    // startTask returns as soon as main has durably bound the background Runtime. Reload from
    // the persistent owner instead of applying the launch receipt as a later UI truth: a very
    // fast Agent may already have reached a newer terminal state before this Promise resumes.
    await reload()
    setNotice(
      platformReviewLabel(launched.affair.articlePublishing) ??
        (launched.resumed ? '已恢复原任务，请查看执行计划。' : '已启动任务，请查看执行计划。'),
    )
    // Main already opened the account tab during launch. Replaying focus here after
    // awaited IPC can hide a task the user has returned to and just terminated.
  }

  const startTask = async (retry = false): Promise<void> => {
    if (!affair) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const publishing = affair.articlePublishing
      if (
        publishing?.adapterId === 'bilibili' &&
        publishing.execution.status === 'interrupted' &&
        publishing.execution.currentStepId === 'upload-assets' &&
        publishing.publication.status === 'not-started' &&
        publishing.assets.some((asset) => asset.status === 'uploaded')
      ) {
        // Bilibili removes native preview CSS while its Browser View is hidden. Activate the
        // exact account tab before main probes the surviving gallery and keep it visible for
        // the resumed Agent run. This does not mutate the composer or replay any page action.
        await resolveAndOpenWebResourceTab(publishing.accountId, workspaceRef)
      }
      await executeTask(affair, retry)
    } catch (reason) {
      reportError(reason)
    } finally {
      setBusy(false)
    }
  }

  const saveTask = async (startAfterSave: boolean): Promise<void> => {
    if (!preview || !accountId) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      // Older unbound promotion tabs resolve the manuscript when saving.
      const binding =
        submission ??
        (fromPromotion && !revisionOf
          ? (await readManuscript(workspaceRef, preview.source.markdownPath, platform)).ref
          : undefined)
      if (binding && !submission) {
        const state = useTabStore.getState()
        if (state.activeTabId !== tab.id) throw Error('投稿页已切换，请返回原稿核对')
        if (
          state.tabs.some(
            (item) =>
              item.articlePublishing?.submission &&
              sameSubmission(item.articlePublishing.submission, binding),
          )
        )
          throw Error('此稿件已有专属投稿页，请返回该页核对')
      }
      const result = await window.cclinkStudio.articlePublishing.createTask({
        workspaceRef,
        markdownPath: preview.source.markdownPath,
        expectedSourceHash: preview.source.hash,
        ...(binding && { submission: binding }),
        ...(revisionOf ? { reviseDraftFromAffairId: revisionOf } : {}),
        accountId,
        ...(['weibo', 'bilibili', 'jike'].includes(platform)
          ? { composer: { platformAccountId, allowPublish: allowWeiboPublish } }
          : {}),
        ...(platform !== 'csdn' && !['weibo', 'bilibili', 'jike'].includes(platform)
          ? {
              existingDraft: {
                url:
                  platform === 'xiaohongshu'
                    ? 'https://creator.xiaohongshu.com/publish/publish?target=image'
                    : existingDraftUrl,
                platformAccountId,
                ...(platform === 'xiaohongshu' ? { localDraftId } : {}),
              },
            }
          : {}),
        fields: {
          title,
          summary:
            platform === 'zhihu' ||
            platform === 'xiaohongshu' ||
            ['weibo', 'bilibili', 'jike'].includes(platform) ||
            platform === 'toutiao'
              ? ''
              : summary,
          tags:
            platform === 'zhihu' ||
            platform === 'xiaohongshu' ||
            ['weibo', 'bilibili', 'jike'].includes(platform) ||
            platform === 'toutiao'
              ? []
              : tags
                  .split(/[,，]/u)
                  .map((item) => item.trim())
                  .filter(Boolean),
          category:
            platform === 'zhihu' ||
            platform === 'xiaohongshu' ||
            ['weibo', 'bilibili', 'jike'].includes(platform) ||
            platform === 'toutiao'
              ? ''
              : category,
          ...(platform === 'csdn' && coverAssetId ? { coverAssetId } : {}),
        },
      })
      if (!result.success) throw new Error(result.error.message)
      const persisted = await window.cclinkStudio.webAffairs.getSnapshot({ workspaceRef })
      if (!persisted.success)
        throw new Error(`发布任务已写入，但持久化复核失败：${persisted.error.message}`)
      if (!persisted.data.affairs.some((item) => item.id === result.data.id)) {
        throw new Error('发布任务未通过持久化复核，请查看关键日志')
      }
      updateBinding(tab.id, {
        affairId: result.data.id,
        ...(binding && { submission: binding }),
        ...(fromPromotion && { fromPromotion }),
      })
      if (!submission) updateTitle(tab.id, `发布 · ${result.data.title}`)
      setAffair(result.data)
      setRevisionOf(null)
      if (startAfterSave) await executeTask(result.data)
      else setNotice('已保存并核对本地任务，尚未写入平台。可在下方开始执行，或稍后从历史记录恢复。')
    } catch (reason) {
      reportError(reason)
    } finally {
      setBusy(false)
    }
  }

  const openWebsite = async (): Promise<void> => {
    const account = affair?.articlePublishing?.accountId
    if (!account) return
    try {
      await resolveAndOpenWebResourceTab(account, workspaceRef)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const showWebsiteBesidePlan = async (): Promise<void> => {
    const attempt = affair?.attempts.find(
      (item) => item.id === affair.articlePublishing?.execution.currentAttemptId,
    )
    const accountId = affair?.articlePublishing?.accountId
    const tabId =
      attempt?.tabId ??
      toutiaoRecoveryPage(affair?.articlePublishing)?.tabId ??
      (accountId ? await resolveAndOpenWebResourceTab(accountId, workspaceRef) : null)
    if (!tabId) throw new Error('当前任务没有可打开的网站账号')
    const result = await useCommandStore.getState().executeCommand('workbench.moveTabToNewWindow', {
      source: 'toolbar',
      target: {
        kind: 'tab',
        tabId,
        tabType: 'browser',
        workspaceKey: workspaceRefKey(workspaceRef),
      },
    })
    if (!result.ok) setError(result.message ?? '无法分离当前网页')
  }

  const copyDiagnostics = async (): Promise<void> => {
    if (!affair?.articlePublishing) return
    const publishing = affair.articlePublishing
    const mainLogs = await window.cclinkStudio.diagnostics.getMainLogSnapshot().catch(() => '')
    await copyTextToClipboard(
      JSON.stringify(
        {
          taskId: affair.id,
          attemptId: publishing.execution.currentAttemptId,
          adapter: `${publishing.adapterId}@${publishing.adapterVersion}`,
          status: publishing.execution.status,
          executionGeneration: publishing.execution.currentGeneration,
          launchOperationId: publishing.execution.currentLaunchOperationId?.slice(0, 16),
          runtimeCheck: publishing.execution.runtimeCheck,
          runtimeBindings: affair.attempts
            .find((attempt) => attempt.id === publishing.execution.currentAttemptId)
            ?.runtimeBindings.map((binding) => ({
              kind: binding.kind,
              status: binding.status,
              generation: binding.executionGeneration,
              launchOperationId: binding.launchOperationId.slice(0, 16),
              lastObservedAt: binding.lastObservedAt,
              endedAt: binding.endedAt,
              terminalReason: binding.terminalReason,
            })),
          sideEffects: publishing.sideEffects.map((effect) => ({
            kind: effect.kind,
            targetId: effect.targetId,
            generation: effect.executionGeneration,
            status: effect.status,
            reservedAt: effect.reservedAt,
            dispatchedAt: effect.dispatchedAt,
            observedAt: effect.observedAt,
          })),
          source: publishing.source,
          assets: publishing.assets.map((asset) => ({
            id: asset.id,
            path: asset.displayPath,
            size: asset.size,
            modifiedAt: asset.modifiedAt,
            status: asset.status,
            attempts: asset.uploadAttempts.length,
          })),
          checkpoints: publishing.checkpoints,
          mainLogs,
        },
        null,
        2,
      ),
    )
    setNotice('已复制发布事务与框架关键日志。')
  }

  const verifyPublishedResult = async (): Promise<void> => {
    const p = affair?.articlePublishing
    if (!affair || !p?.execution.currentAttemptId || !p.execution.currentLaunchOperationId) return
    setBusy(true)
    setError(null)
    try {
      const result = await window.cclinkStudio.articlePublishing.verifyPublishedResult({
        workspaceRef,
        affairId: affair.id,
        attemptId: p.execution.currentAttemptId,
        executionGeneration: p.execution.currentGeneration,
        launchOperationId: p.execution.currentLaunchOperationId,
      })
      if (!result.success) throw new Error(result.error.message)
      setAffair(result.data)
      setNotice('已从当前公开页面重新核验全文和每张图片；没有重新发布。')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const manageRuntime = async (operation: 'check' | 'continue' | 'terminate'): Promise<void> => {
    if (!affair?.articlePublishing) return
    const execution = affair.articlePublishing.execution
    const attemptId = execution.currentAttemptId
    const launchOperationId = execution.currentLaunchOperationId
    if (!attemptId || !launchOperationId) return
    setBusy(true)
    setError(null)
    try {
      const input = {
        workspaceRef,
        affairId: affair.id,
        attemptId,
        executionGeneration: execution.currentGeneration,
        launchOperationId,
      }
      const result =
        operation === 'check'
          ? await window.cclinkStudio.articlePublishing.checkRuntime(input)
          : operation === 'continue'
            ? await window.cclinkStudio.articlePublishing.continueRuntime(input)
            : await window.cclinkStudio.articlePublishing.terminateRuntime(input)
      if (!result.success) throw new Error(result.error.message)
      setAffair(result.data)
      const nextStatus = result.data.articlePublishing?.execution.status
      setNotice(
        platformReviewLabel(result.data.articlePublishing) ??
          (operation === 'terminate'
            ? '当前发布运行已终止；若网页动作结果未知，系统只允许核验，不会重复执行。'
            : operation === 'continue'
              ? '主进程已核验 Runtime 并继续等待。'
              : nextStatus === 'interrupted'
                ? '已确认原 Runtime 失主，任务已解锁；现在可以从中断处继续。'
                : nextStatus === 'waiting-human'
                  ? 'Agent 仍存在但长期没有可验证进度，已停止自动写入；请核验现场后继续。'
                  : nextStatus === 'running'
                    ? 'Agent、BrowserTask、Tab 与 CDP 均仍在运行；右侧已切到对应 Agent 会话。'
                    : '主进程已重新核验 Agent、BrowserTask、Tab 与 CDP 状态。'),
      )
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const removeTag = async (tag: string): Promise<void> => {
    const state = affair?.articlePublishing
    if (
      !workspaceRef ||
      !affairId ||
      !state?.execution.currentAttemptId ||
      !state.execution.currentLaunchOperationId
    )
      return
    setBusy(true)
    setError(null)
    try {
      const result = await window.cclinkStudio.articlePublishing.reduceTags({
        workspaceRef,
        affairId,
        attemptId: state.execution.currentAttemptId,
        executionGeneration: state.execution.currentGeneration,
        launchOperationId: state.execution.currentLaunchOperationId,
        expectedTags: state.fields.tags,
        tags: state.fields.tags.filter((value) => value !== tag),
      })
      if (!result.success) throw new Error(result.error.message)
      setAffair(result.data)
      setNotice('标签已删减；原草稿、正文和图片保留，请从中断处继续重新核验。')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const resolveAsset = async (
    assetId: string,
    resolution: 'present' | 'missing',
  ): Promise<void> => {
    if (!workspaceRef || !affairId) return
    setBusy(true)
    setError(null)
    try {
      const result = await window.cclinkStudio.articlePublishing.resolveAsset({
        workspaceRef,
        affairId,
        assetId,
        resolution,
      })
      if (!result.success) throw new Error(result.error.message)
      setAffair(result.data)
      setNotice(
        resolution === 'present'
          ? '已记录：你在网页中确认这张图片存在。'
          : '已记录：网页中缺少这张图片，下次继续时允许重新上传。',
      )
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  if (!affairId || revisionOf) {
    return (
      <div className="article-publishing-page">
        <header className="article-publishing-header">
          <div>
            <span>{submission ? '分平台投稿管理' : '文章发布'}</span>
            <h1>新建{platformLabel}发布任务</h1>
          </div>
        </header>
        {error ? <div className="article-publishing-alert error">{error}</div> : null}
        {notice ? <div className="article-publishing-alert">{notice}</div> : null}
        {sourceIssue && (
          <div role="alert" className="article-publishing-alert error">
            {sourceIssue}
          </div>
        )}
        {resourceError && <div className="article-publishing-alert error">{resourceError}</div>}
        {submission ? (
          <>
            <ManuscriptCard
              numbered
              workspaceRef={workspaceRef}
              submission={submission}
              platform={submission.platform}
              markdownPath={submission.markdownPath}
              onRefresh={() => void readMarkdown(submission.markdownPath, platform)}
            />
            {preview?.blockers.map((text) => (
              <div className="article-publishing-alert error" key={text}>
                {text}
              </div>
            ))}
            {preview?.warnings.map((text) => (
              <div className="article-publishing-alert" key={text}>
                {text}
              </div>
            ))}
          </>
        ) : (
          <section className="article-publishing-card">
            <h2>1. 文章</h2>
            <button
              type="button"
              onClick={() => void selectMarkdown().catch(reportError)}
              disabled={busy}
            >
              {preview ? '重新选择 Markdown' : '选择 Markdown…'}
            </button>
            <label>
              原稿完整路径
              <input
                value={sourcePathInput}
                placeholder="也可粘贴当前工作空间内的 Markdown 完整路径"
                disabled={busy}
                onChange={(event) => {
                  setSourcePathInput(event.target.value)
                  setPreview(null)
                  setNotice(null)
                }}
              />
            </label>
            <button
              type="button"
              disabled={busy || !sourcePathInput.trim()}
              onClick={() => void readMarkdown(sourcePathInput.trim())}
            >
              读取原稿
            </button>
            {preview ? (
              <SourcePreview preview={preview} workspacePath={workspaceRef.path} />
            ) : (
              <p>从当前工作空间选择一篇 Markdown。</p>
            )}
          </section>
        )}
        <section className="article-publishing-card">
          <h2>2. 发布目标 {submission && platformLabel}</h2>
          {!submission && (
            <label>
              网站
              <select
                value={platform}
                onChange={(event) => {
                  setPlatform(event.target.value as ArticlePublishingPlatform)
                  setAccountId('')
                }}
              >
                <option value="csdn">CSDN</option>
                <option value="zhihu">知乎</option>
                <option value="juejin">掘金</option>
                <option value="weibo">微博图文</option>
                <option value="toutiao">头条微头条</option>
                <option value="bilibili">B站图文动态</option>
                <option value="jike">即刻图文动态</option>
              </select>
              <div
                className="article-publishing-choice-grid"
                role="group"
                aria-label="网站快捷选择"
              >
                {ARTICLE_PUBLISHING_PLATFORM_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={platform === option.value}
                    className={platform === option.value ? 'selected' : undefined}
                    onClick={() => {
                      setPlatform(option.value)
                      setAccountId('')
                    }}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <small>小红书禁止自动化投稿，Studio 已停用该平台的新发布任务。</small>
            </label>
          )}
          <label>
            已保存账号
            <select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
              <option value="">请选择{platformLabel}账号</option>
              {csdnAccounts.map(({ account }) => (
                <option key={account.id} value={account.id}>
                  {formatArticlePublishingAccountOption(account.label, platformLabel)}
                </option>
              ))}
            </select>
            {csdnAccounts.length > 0 ? (
              <div
                className="article-publishing-choice-grid"
                role="group"
                aria-label={`${platformLabel}账号快捷选择`}
              >
                {csdnAccounts.map(({ account }) => (
                  <button
                    key={account.id}
                    type="button"
                    aria-pressed={accountId === account.id}
                    className={accountId === account.id ? 'selected' : undefined}
                    onClick={() => setAccountId(account.id)}
                  >
                    {formatArticlePublishingAccountOption(account.label, platformLabel)}
                  </button>
                ))}
              </div>
            ) : null}
          </label>
          {selectedCsdnAccount ? (
            <div className="article-publishing-account-identity">
              <label>
                账号标识
                <input
                  value={accountLabelDraft}
                  maxLength={160}
                  placeholder="手机号或平台用户名"
                  onChange={(event) => setAccountLabelDraft(event.target.value)}
                />
              </label>
              <button
                type="button"
                disabled={
                  savingAccountLabel ||
                  !accountLabelDraft.trim() ||
                  accountLabelDraft.trim() === selectedCsdnAccount.label
                }
                onClick={() => void updateAccountLabel()}
              >
                {savingAccountLabel ? '更新中…' : '更新账号名称'}
              </button>
              <small>建议填写手机号或平台用户名，不要使用网页标题。</small>
            </div>
          ) : null}
          {resources && csdnAccounts.length === 0 ? (
            <p className="article-publishing-warning">“网站与账号”中还没有当前平台的可用账号。</p>
          ) : null}
        </section>
        <section className="article-publishing-card">
          <h2>3. {platformLabel}发布设置</h2>
          <label>
            标题
            <input
              readOnly={['weibo', 'bilibili', 'jike'].includes(platform) || platform === 'toutiao'}
              value={title}
              maxLength={160}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          {platform !== 'zhihu' &&
          platform !== 'xiaohongshu' &&
          !['weibo', 'bilibili', 'jike'].includes(platform) &&
          platform !== 'toutiao' ? (
            <>
              <label>
                摘要
                <textarea
                  value={summary}
                  maxLength={platform === 'juejin' ? 100 : 1_000}
                  onChange={(event) => setSummary(event.target.value)}
                />
              </label>
              <label>
                标签
                <input
                  value={tags}
                  placeholder="TypeScript, Electron"
                  onChange={(event) => setTags(event.target.value)}
                />
              </label>
              <label>
                分类
                <input value={category} onChange={(event) => setCategory(event.target.value)} />
              </label>
              {platform === 'csdn' ? (
                <label>
                  封面
                  <select
                    value={coverAssetId}
                    onChange={(event) => setCoverAssetId(event.target.value)}
                  >
                    <option value="">暂不选择</option>
                    {preview?.assets
                      .filter((asset) => asset.kind === 'local')
                      .map((asset) => (
                        <option key={asset.id} value={asset.id}>
                          {asset.displayPath}
                        </option>
                      ))}
                  </select>
                </label>
              ) : null}
            </>
          ) : null}
          {['weibo', 'bilibili', 'jike'].includes(platform) ? (
            <>
              <label>
                目标{platformLabel} UID
                <input
                  value={platformAccountId}
                  placeholder={
                    platform === 'jike' ? '本人个人主页中的 UUID' : '本人个人主页中的数字 UID'
                  }
                  onChange={(e) => setPlatformAccountId(e.target.value)}
                />
              </label>
              <p>
                {platform === 'bilibili' && '此处发布图文动态。请先将口播脚本改写为动态正文。'}
                Studio Agent
                准备正文和图集，逐张核验。临时编辑现场不等于已保存草稿；页面丢失后停止恢复。提交结果未知时只核验，不重发。
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={allowWeiboPublish}
                  disabled={
                    !preview ||
                    !accountId ||
                    !(platform === 'jike'
                      ? /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
                          platformAccountId,
                        )
                      : /^\d{5,20}$/u.test(platformAccountId))
                  }
                  onChange={(e) => setAllowWeiboPublish(e.target.checked)}
                />
                允许 Studio Agent 将《{preview?.title ?? '未选文章'}》提交一次到 UID{' '}
                {platformAccountId || '未选账号'}（{platformLabel}
                尚未完成真实提交验收，公开提交前需本人确认）
              </label>
            </>
          ) : null}
          {platform !== 'csdn' && !['weibo', 'bilibili', 'jike'].includes(platform) ? (
            <>
              <label>
                {platform === 'xiaohongshu' ? '小红书本地草稿 ID' : `已有${platformLabel}草稿地址`}
                <input
                  value={platform === 'xiaohongshu' ? localDraftId : existingDraftUrl}
                  placeholder={
                    platform === 'xiaohongshu'
                      ? '原账号浏览器本地草稿 UUID'
                      : platform === 'toutiao'
                        ? 'https://mp.toutiao.com/profile_v4/weitoutiao/publish?draft_id=…'
                        : platform === 'juejin'
                          ? 'https://juejin.cn/editor/drafts/…'
                          : 'https://zhuanlan.zhihu.com/p/…/edit'
                  }
                  onChange={(e) =>
                    platform === 'xiaohongshu'
                      ? setLocalDraftId(e.target.value)
                      : setExistingDraftUrl(e.target.value)
                  }
                />
              </label>
              <label>
                原账号用户标识
                <input
                  value={platformAccountId}
                  placeholder={
                    platform === 'xiaohongshu'
                      ? '创作后台当前账号 UID（不是手机号或小红书号）'
                      : platform === 'toutiao'
                        ? '个人主页 /c/user/ 后面的数字 UID'
                        : platform === 'juejin'
                          ? '个人主页 /user/ 后面的数字标识'
                          : '个人主页 /people/ 后面的标识'
                  }
                  onChange={(e) => setPlatformAccountId(e.target.value)}
                />
              </label>
              <p>
                当前从已有草稿继续，启动后从管理页核验账号与原稿。正文图片逐张上传；话题、封面及创作声明保留平台设置。
              </p>
            </>
          ) : null}
        </section>
        <section className="article-publishing-card">
          <h2>4. 执行计划</h2>
          <p>开始后会打开正确账号的可见网页和专属 Agent，并按以下顺序执行。</p>
          <div className="article-publishing-checkpoints">
            {articlePublishingPreviewDefinitions({
              adapterId: platform,
              existingDraftUrl:
                platform === 'xiaohongshu'
                  ? 'https://creator.xiaohongshu.com/publish/publish?target=image'
                  : existingDraftUrl,
              localDraftId,
              draft: revisionOf ? affair?.articlePublishing?.draft : undefined,
              assets: preview?.assets ?? [],
              fields: {
                title,
                summary,
                tags: tags
                  .split(',')
                  .map((value) => value.trim())
                  .filter(Boolean),
                category,
                ...(coverAssetId ? { coverAssetId } : {}),
              },
            }).map((step, index) => (
              <div className="article-publishing-checkpoint pending" key={step.id}>
                <span>{index + 1}</span>
                <strong>{step.action}</strong>
                <em>等待</em>
                <small>
                  {step.owner} · {step.completion}
                </small>
              </div>
            ))}
          </div>
        </section>
        <div className="article-publishing-footer">
          <span>
            {platform === 'toutiao'
              ? '仅建立本地任务，启动后核验原草稿与平台结果。'
              : ['weibo', 'bilibili', 'jike'].includes(platform)
                ? '保存的是本地任务，启动后由 Studio Agent 准备图文。'
                : '仅保存本地任务不会写入平台草稿箱。'}
          </span>
          <button
            type="button"
            disabled={
              busy ||
              !!sourceIssue ||
              !preview ||
              !accountId ||
              !title.trim() ||
              Boolean(preview?.blockers.length)
            }
            onClick={() => void saveTask(false)}
          >
            {busy ? '处理中…' : '仅保存本地任务'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={
              busy ||
              !!sourceIssue ||
              !preview ||
              !accountId ||
              !title.trim() ||
              Boolean(preview?.blockers.length)
            }
            onClick={() => void saveTask(true)}
          >
            {busy
              ? '启动中…'
              : ['weibo', 'bilibili', 'jike'].includes(platform)
                ? allowWeiboPublish
                  ? `保存任务并提交${platformLabel}`
                  : '保存任务并准备图文'
                : '保存并开始执行'}
          </button>
        </div>
      </div>
    )
  }

  if (!affair?.articlePublishing || affair.id !== affairId) {
    return <div className="article-publishing-state">{error ?? '正在读取发布事务…'}</div>
  }
  const publishing = affair.articlePublishing
  const currentAttempt = publishing.execution.currentAttemptId
    ? affair.attempts.find((attempt) => attempt.id === publishing.execution.currentAttemptId)
    : undefined
  const persistedRuntimeFailure = ['interrupted', 'failed'].includes(publishing.execution.status)
    ? currentAttempt?.failureMessage
    : undefined
  const bilibiliAccountError =
    publishing.adapterId === 'bilibili' &&
    publishing.publication.status === 'result-unknown' &&
    publishing.sideEffects.some(
      (effect) =>
        effect.kind === 'publish' &&
        effect.executionGeneration === publishing.execution.currentGeneration &&
        effect.bilibiliSubmission?.platformCode === 4126021,
    )
  const reviewLabel = platformReviewLabel(publishing)
  const readOnlyCheck =
    !!reviewLabel || (projectSubmission && hasUnknownSubmissionResult(publishing))
  const manualCheck =
    readOnlyCheck && (!!sourceIssue || !canVerifySubmissionOnly(publishing, currentAttempt))
  const canStart =
    !sourceIssue &&
    publishing.adapterId !== 'xiaohongshu' &&
    ['draft', 'waiting-human', 'interrupted', 'failed', 'result-unknown'].includes(
      publishing.execution.status,
    )
  const savedWebsite = resources?.websites.find((website) => website.id === publishing.websiteId)
  const savedAccount = resources?.accounts.find((account) => account.id === publishing.accountId)
  const sourceDetails = getArticlePublishingFileDetails(
    publishing.source.markdownPath,
    workspaceRef.path,
  )
  const coverAsset = publishing.fields.coverAssetId
    ? publishing.assets.find((asset) => asset.id === publishing.fields.coverAssetId)
    : null
  const currentOperation = publishing.executionProtocol.current
  const lastOperationTransition = publishing.executionProtocol.recentTransitions.at(-1)
  return (
    <div className="article-publishing-page">
      <header className="article-publishing-header">
        <div>
          <span>
            {['weibo', 'bilibili', 'jike'].includes(publishing.adapterId)
              ? `${publishing.adapterId === 'bilibili' ? 'B站动态' : publishing.adapterId === 'jike' ? '即刻' : '微博'}（${publishing.composer?.allowPublish ? '允许单次提交，启动时需本人确认' : '只准备'}）`
              : publishing.adapterId === 'xiaohongshu'
                ? '小红书'
                : publishing.adapterId === 'juejin'
                  ? '掘金'
                  : publishing.adapterId === 'toutiao'
                    ? '头条微头条'
                    : publishing.adapterId === 'zhihu'
                      ? '知乎'
                      : 'CSDN'}{' '}
            · 发布任务
          </span>
          <h1>{affair.title}</h1>
          <p className="submission-path" title={publishing.source.markdownPath}>
            {publishing.source.markdownPath}
          </p>
        </div>
        <div className="article-publishing-actions">
          {publishing.adapterId === 'toutiao' && publishing.publication.status === 'published' && (
            <button type="button" disabled={busy} onClick={() => void verifyPublishedResult()}>
              重新核验公开全文与图片
            </button>
          )}
          <button type="button" onClick={() => void openWebsite()}>
            打开网页
          </button>
          <button
            type="button"
            onClick={() => void showWebsiteBesidePlan().catch(reportError)}
            disabled={!publishing.accountId}
          >
            网页独立窗口
          </button>
          <button
            type="button"
            disabled={!runtimeBinding?.conversationId}
            onClick={() => {
              if (!runtimeBinding?.conversationId) return
              void ensurePublishingConversation(affair, runtimeBinding.conversationId, true).catch(
                reportError,
              )
            }}
          >
            打开 Agent
          </button>
          <button type="button" onClick={() => void copyDiagnostics().catch(reportError)}>
            复制完整诊断日志
          </button>
          {!readOnlyCheck &&
          ['cancelled', 'failed'].includes(publishing.execution.status) &&
          publishing.draft?.platformDraftId &&
          publishing.publication.status === 'not-started' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true)
                void window.cclinkStudio.articlePublishing
                  .inspectSource({
                    workspaceRef,
                    markdownPath: publishing.source.markdownPath,
                    submission,
                  })
                  .then((result) => {
                    if (!result.success) throw new Error(result.error.message)
                    setPreview(result.data)
                    setAccountId(publishing.accountId)
                    setTitle(publishing.fields.title)
                    setSummary(publishing.fields.summary)
                    setTags(publishing.fields.tags.join(','))
                    setCategory(publishing.fields.category)
                    setCoverAssetId(publishing.fields.coverAssetId ?? '')
                    setRevisionOf(affair.id)
                    setNotice(
                      `修订原稿 ${publishing.draft?.platformDraftId}：请确认当前文件及摘要允许公开发布。旧任务保持终止，原账号和标题必须保持一致。`,
                    )
                  })
                  .catch((reason) => setError(String(reason)))
                  .finally(() => setBusy(false))
              }}
            >
              按当前文件修订原稿
            </button>
          ) : null}
        </div>
      </header>
      {error ? <div className="article-publishing-alert error">{error}</div> : null}
      {sourceIssue && (
        <div role="alert" className="article-publishing-alert error">
          {sourceIssue}
        </div>
      )}
      {projectSubmission && (
        <ManuscriptCard
          workspaceRef={workspaceRef}
          submission={submission}
          platform={publishing.adapterId}
          markdownPath={publishing.source.markdownPath}
        />
      )}
      {readOnlyCheck && (
        <div className="article-publishing-alert error">
          {reviewLabel ?? '结果未知'}，已停止写入。只允许核查原任务，不会重新提交。
        </div>
      )}
      {!error && persistedRuntimeFailure ? (
        <div className="article-publishing-alert error">
          上次执行未完成：{persistedRuntimeFailure}
        </div>
      ) : null}
      {notice ? <div className="article-publishing-alert">{notice}</div> : null}
      {bilibiliAccountError ? (
        <div className="article-publishing-alert error" role="status">
          B站账号检查未通过（4126021）。Studio 已自动发起提交，但未取得发布成功回执。 请在
          B站个人中心检查会员资格与账号限制；账号问题处理后再继续核验。本任务保留图文及提交记录，
          不会自动重复发送。
        </div>
      ) : null}
      {publishing.execution.status === 'checking-runtime' && publishing.execution.runtimeCheck ? (
        <div className="article-publishing-alert error">
          待核验：{publishing.execution.runtimeCheck.reason}
        </div>
      ) : null}
      <section className="article-publishing-card">
        <h2>已保存配置</h2>
        <div className="article-publishing-config-grid">
          <div className="article-publishing-config-item wide">
            <span>Markdown 文件</span>
            <strong>{sourceDetails.fileName}</strong>
            <code>{sourceDetails.workspaceRelativePath ?? '不在当前工作空间内'}</code>
            <small title={sourceDetails.absolutePath}>{sourceDetails.absolutePath}</small>
          </div>
          <div className="article-publishing-config-item">
            <span>网站</span>
            <strong>
              {savedWebsite?.name ?? articlePublishingPlatformLabel(publishing.adapterId)}
            </strong>
            <small>{savedWebsite?.origin}</small>
          </div>
          <div className="article-publishing-config-item">
            <span>账号</span>
            <strong>{savedAccount?.label ?? '账号信息加载中或已失效'}</strong>
            <small>ID {publishing.accountId}</small>
          </div>
          <div className="article-publishing-config-item wide">
            <span>发布标题</span>
            <strong>{publishing.fields.title}</strong>
          </div>
          <div className="article-publishing-config-item wide">
            <span>平台草稿</span>
            <strong>
              {publishing.draft?.platformDraftId
                ? `${publishing.adapterId === 'bilibili' ? 'B站动态' : publishing.adapterId === 'toutiao' ? '头条微头条' : publishing.adapterId === 'weibo' ? '微博' : publishing.adapterId === 'xiaohongshu' ? '小红书' : publishing.adapterId === 'juejin' ? '掘金' : publishing.adapterId === 'zhihu' ? '知乎' : 'CSDN'} 原稿 ${publishing.draft.platformDraftId}`
                : '尚未锁定平台草稿'}
            </strong>
            <small>
              {['weibo', 'bilibili', 'jike'].includes(publishing.adapterId)
                ? `${publishing.adapterId === 'bilibili' ? 'B站' : publishing.adapterId === 'jike' ? '即刻' : '微博'}临时编辑现场；没有已保存草稿编号，不保证页面关闭后恢复`
                : (publishing.draft?.url ?? '首次受保护保存成功后，记录本任务自己的草稿编号')}
            </small>
          </div>
          <div className="article-publishing-config-item wide">
            <span>摘要</span>
            <p>{publishing.fields.summary || '未填写'}</p>
          </div>
          <div className="article-publishing-config-item">
            <span>标签</span>
            <strong>{publishing.fields.tags.join('、') || '未填写'}</strong>
            {!readOnlyCheck && canReduceUnsubmittedTags(publishing) && (
              <div className="article-publishing-actions">
                <small>平台不支持的标签可以移除，至少保留一个；继续后重新核验。</small>
                {publishing.fields.tags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    disabled={busy}
                    onClick={() => void removeTag(tag)}
                  >
                    移除标签：{tag}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="article-publishing-config-item">
            <span>分类</span>
            <strong>{publishing.fields.category || '未填写'}</strong>
          </div>
          <div className="article-publishing-config-item wide">
            <span>封面</span>
            <strong>{coverAsset?.displayPath ?? '未选择'}</strong>
          </div>
        </div>
      </section>
      <section className="article-publishing-card">
        <h2>正文图片（{publishing.assets.length}）</h2>
        <ArticleAssetList
          assets={publishing.assets}
          allowMissingUploaded={
            publishing.adapterId === 'bilibili' &&
            publishing.execution.status === 'interrupted' &&
            publishing.execution.currentStepId === 'upload-assets' &&
            publishing.publication.status === 'not-started'
          }
          allowExisting={
            ['xiaohongshu', 'toutiao'].includes(publishing.adapterId) &&
            publishing.draft?.recovery?.status === 'verified' &&
            ['waiting-human', 'interrupted'].includes(publishing.execution.status)
          }
          confirmGalleryOrder={publishing.adapterId === 'toutiao'}
          workspacePath={workspaceRef.path}
          busy={busy}
          onResolve={
            readOnlyCheck
              ? undefined
              : (assetId, resolution) => void resolveAsset(assetId, resolution)
          }
        />
      </section>
      <section className="article-publishing-card">
        <h2>当前执行动作</h2>
        {currentOperation ? (
          <div className="article-publishing-config-grid">
            <div className="article-publishing-config-item">
              <span>动作</span>
              <strong>{currentOperation.definitionId}</strong>
              <small>
                {reviewLabel ?? currentOperation.status} · revision {currentOperation.revision}
              </small>
            </div>
            <div className="article-publishing-config-item">
              <span>执行者</span>
              <strong>{currentOperation.owner}</strong>
              <small>{currentOperation.checkpointId}</small>
            </div>
            <div className="article-publishing-config-item wide">
              <span>本步起点</span>
              <strong>{currentOperation.startSummary}</strong>
              <small>
                generation {currentOperation.executionGeneration} · launch{' '}
                {currentOperation.launchOperationId.slice(0, 8)}
              </small>
            </div>
            <div className="article-publishing-config-item wide">
              <span>本步终点 / 当前进展</span>
              <strong>{currentOperation.goalSummary}</strong>
              <small>{lastOperationTransition?.summary ?? '尚无新的 transition'}</small>
            </div>
            {currentOperation.runtime ? (
              <div className="article-publishing-config-item wide">
                <span>精确页面身份</span>
                <strong>
                  Tab {currentOperation.runtime.tabId} · View g
                  {currentOperation.runtime.browserViewRuntimeGeneration} · WebContents{' '}
                  {currentOperation.runtime.webContentsId}
                </strong>
                <small>
                  Playwright connection g{currentOperation.runtime.playwrightConnectionGeneration} ·
                  Page binding g{currentOperation.runtime.playwrightPageBindingGeneration}
                </small>
              </div>
            ) : null}
            {currentOperation.failure ? (
              <div className="article-publishing-config-item wide">
                <span>失败归属</span>
                <strong>
                  {currentOperation.failure.category} · {currentOperation.failure.code}
                </strong>
                <small>{currentOperation.failure.message}</small>
                {currentOperation.failure.mismatches?.map((mismatch) => (
                  <small key={mismatch.field}>
                    {mismatch.field}：期望 {String(mismatch.expected)}，实际{' '}
                    {String(mismatch.actual)}
                  </small>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div>
            <p>
              具体执行、核验结果和卡点见下方执行计划。执行时请保留原稿网页可见；使用“网页独立窗口”可同时查看计划。
            </p>
            {publishing.checkpoints
              .find((item) => item.stepId === publishing.execution.currentStepId)
              ?.details?.filter(
                (item) =>
                  ['running', 'verifying', 'waiting', 'unknown', 'failed'].includes(item.status) ||
                  item.recheck,
              )
              .map((item) => (
                <p key={item.id}>
                  <strong>
                    {articlePublishingDetailDefinitions(publishing).find(
                      (definition) => definition.id === item.id,
                    )?.action ?? item.id}
                  </strong>
                  ：{item.recheck?.reason ?? item.reason ?? item.evidence}
                </p>
              ))}
          </div>
        )}
      </section>
      <section className="article-publishing-card">
        <h2>执行计划</h2>
        <div className="article-publishing-checkpoints">
          {articlePublishingDetailDefinitions(publishing).map((step, index) => {
            const checkpoint = publishing.checkpoints.find(
              (item) => item.stepId === step.checkpointId,
            )
            const result = checkpoint?.details?.find((item) => item.id === step.id)
            const status = result?.status ?? 'pending'
            const labels: Record<string, string> = {
              pending: '尚未观察到执行',
              running: '执行中',
              verifying: '正在核验',
              completed: step.id.endsWith('.dispatch') ? '动作已完成' : '已核验',
              waiting: '等待处理',
              failed: '失败',
              unknown: '结果未知',
              skipped: '无需执行',
            }
            return (
              <details
                className={`article-publishing-detail ${status}`}
                key={step.id}
                open={
                  ['running', 'verifying', 'waiting', 'failed', 'unknown'].includes(status) ||
                  Boolean(result?.recheck)
                }
              >
                <summary>
                  <span>{index + 1}</span>
                  <strong>{step.action}</strong>
                  <em>
                    {step.id === 'publication.verify' && reviewLabel ? reviewLabel : labels[status]}
                    {result?.recheck
                      ? ` · 本次${labels[result.recheck.status] ?? result.recheck.status}`
                      : ''}
                  </em>
                  <small>{step.owner}</small>
                </summary>
                <dl>
                  <dt>进入条件</dt>
                  <dd>{step.entry}</dd>
                  <dt>完成条件</dt>
                  <dd>{step.completion}</dd>
                  <dt>实际证据</dt>
                  <dd>
                    {step.id === 'publication.verify' &&
                    result?.status === 'completed' &&
                    publishing.publication.status === 'published'
                      ? `WebAffair 已核验公开页 · 账号 ${publishing.draft?.platformAccountId ?? ''} · ${publishing.fields.title} · ${publishing.publication.url}（公开页不适用草稿保存状态）`
                      : result?.evidence ||
                        '尚无真实执行或页面回读证据。历史粗检查点不作为此小步骤的完成证据。'}
                  </dd>
                  {result?.reason ? (
                    <>
                      <dt>停住原因</dt>
                      <dd>{result.reason}</dd>
                    </>
                  ) : null}
                  {result?.recheck ? (
                    <>
                      <dt>本次复核</dt>
                      <dd>
                        {result.recheck.evidence} · {result.recheck.reason} ·{' '}
                        {result.recheck.observedAt}
                      </dd>
                    </>
                  ) : null}
                  <dt>允许下一步</dt>
                  <dd>
                    {readOnlyCheck
                      ? '仅只读核查原任务结果'
                      : (result?.nextAction ??
                        (publishing.execution.status === 'cancelled'
                          ? '任务已终止；不能再派发操作。保留现场和证据。'
                          : step.next))}
                  </dd>
                  {result ? (
                    <>
                      <dt>证据时间</dt>
                      <dd>
                        {result.observedAt} · 执行代次 {result.generation}
                      </dd>
                    </>
                  ) : null}
                </dl>
              </details>
            )
          })}
        </div>
      </section>
      {!projectSubmission && eligibleCsdnRetryEffect(publishing) ? (
        <section className="article-publishing-retry-review">
          <p>
            此前提交结果未知。接受可能重复后，Studio
            只恢复同账号原草稿，重新核验全文、图片和字段，再提交一次；不新建、不重传，保留旧提交记录。
          </p>
          <button type="button" disabled={busy} onClick={() => void startTask(true)}>
            接受可能重复，核验原草稿后续发一次
          </button>
        </section>
      ) : null}
      {!projectSubmission && eligibleBilibiliRetryEffect(publishing) ? (
        <section className="article-publishing-retry-review">
          {publishing.bilibiliRetry ? (
            <p>
              上一次重发授权已经使用，且此前提交仍未知。这里需要另一次明确授权，可能再次产生重复动态；普通“核验发布结果”不会重发。这是本稿最后一次重建入口。
            </p>
          ) : null}
          <p>
            同账号、同一冻结原稿重新上传并提交一次，可能产生重复动态；保留全部旧记录。仅同账号空白发布器可执行，已有图文时停止。
          </p>
          <button type="button" disabled={busy} onClick={() => void startTask(true)}>
            {publishing.bilibiliRetry
              ? '另行授权最后一次重建并提交（可能重复）'
              : '接受可能重复，重建并提交本稿一次'}
          </button>
        </section>
      ) : null}
      <div className="article-publishing-footer">
        <span>
          {publishing.execution.currentAttemptId &&
            `执行编号 ${publishing.execution.currentAttemptId.slice(0, 8)} · `}
          {reviewLabel ??
            EXECUTION_LABELS[publishing.execution.status] ??
            publishing.execution.status}
        </span>
        {!readOnlyCheck && ['running', 'checking-runtime'].includes(publishing.execution.status) ? (
          <button type="button" disabled={busy} onClick={() => void manageRuntime('check')}>
            检查运行状态
          </button>
        ) : null}
        {!readOnlyCheck && publishing.execution.status === 'checking-runtime' ? (
          <button type="button" disabled={busy} onClick={() => void manageRuntime('continue')}>
            继续等待
          </button>
        ) : null}
        {!readOnlyCheck &&
        [
          'preparing',
          'running',
          'checking-runtime',
          'waiting-human',
          'interrupted',
          'result-unknown',
        ].includes(publishing.execution.status) ? (
          <button type="button" disabled={busy} onClick={() => void manageRuntime('terminate')}>
            终止任务
          </button>
        ) : null}
        <button
          type="button"
          className="primary"
          disabled={busy || (!readOnlyCheck && !canStart)}
          onClick={() => (manualCheck ? void openWebsite() : void startTask())}
        >
          {busy
            ? '启动中…'
            : manualCheck
              ? '打开网页只读核查'
              : reviewLabel
                ? '核验发布结果'
                : readOnlyCheck
                  ? '只读核查线上结果'
                  : canCarryUnusedBilibiliRetry(publishing)
                    ? '继续已授权的原稿重建'
                    : publishing.execution.status === 'waiting-human'
                      ? '交还 Agent 并继续'
                      : publishing.execution.status === 'interrupted'
                        ? '从中断处继续'
                        : publishing.execution.status === 'result-unknown'
                          ? publishing.publication.status === 'result-unknown'
                            ? '核验发布结果'
                            : '核验未知网页动作'
                          : '开始执行'}
        </button>
      </div>
    </div>
  )
}

function useSourceIssue(
  workspaceRef: WorkspaceRef | undefined,
  submission: WebAffair['submission'],
  source: ArticlePublishingSourcePreview['source'] | undefined,
  frozen: boolean,
) {
  const [issue, setIssue] = useState('')
  const { markdownPath, hash, modifiedAt, size } = source ?? {}
  useEffect(() => {
    setIssue('')
    if (workspaceRef?.kind !== 'local' || !markdownPath) return
    let ticket = 0
    let live = true
    const check = async () => {
      const request = ++ticket
      try {
        const result = await window.cclinkStudio.articlePublishing.inspectSource({
          workspaceRef,
          markdownPath,
          submission,
        })
        if (!live || ticket !== request) return
        if (!result.success) throw Error(result.error.message)
        const next = result.data.source
        if ((hash && next.hash !== hash) || modifiedAt !== next.modifiedAt || size !== next.size)
          throw Error(
            frozen
              ? '原稿已变化。此任务保留原快照，不能按旧稿继续投稿。请打开原稿核对。'
              : '原稿已变化，请刷新清单并核对正文和平台字段。',
          )
        setIssue('')
      } catch (e) {
        if (live && ticket === request) setIssue(e instanceof Error ? e.message : String(e))
      }
    }
    const path = markdownPath.replaceAll('\\', '/')
    const stop = window.cclinkStudio.fs
      .watchDir?.(path.slice(0, path.lastIndexOf('/')), ({ filePath, invalidated }) => {
        if (live && (invalidated || filePath.replaceAll('\\', '/') === path)) void check()
      })
      .catch(() => undefined)
    if (frozen) void check()
    window.addEventListener('focus', check)
    return () => {
      live = false
      window.removeEventListener('focus', check)
      void stop?.then((release) => release?.())
    }
  }, [workspaceRef, submission, markdownPath, hash, modifiedAt, size, frozen])
  return issue
}

function SourcePreview({
  preview,
  workspacePath,
}: {
  preview: ArticlePublishingSourcePreview
  workspacePath: string
}): React.ReactElement {
  const sourceDetails = getArticlePublishingFileDetails(preview.source.markdownPath, workspacePath)
  return (
    <div className="article-publishing-source-preview">
      <strong>{preview.title}</strong>
      <span>文件名：{sourceDetails.fileName}</span>
      <code>工作空间位置：{sourceDetails.workspaceRelativePath}</code>
      <code>完整路径：{sourceDetails.absolutePath}</code>
      <span>{(preview.source.size / 1024).toFixed(1)} KB</span>
      <strong>正文图片（{preview.assets.length} 个去重资源）</strong>
      <ArticleAssetList assets={preview.assets} workspacePath={workspacePath} />
      {preview.blockers.map((blocker) => (
        <p className="article-publishing-error" key={blocker}>
          {blocker}
        </p>
      ))}
      {preview.warnings.map((warning) => (
        <p className="article-publishing-warning" key={warning}>
          {warning}
        </p>
      ))}
    </div>
  )
}

function ArticleAssetList({
  assets,
  workspacePath,
  busy = false,
  allowExisting = false,
  allowMissingUploaded = false,
  confirmGalleryOrder = false,
  onResolve,
}: {
  assets: ArticlePublishingAsset[]
  workspacePath: string
  busy?: boolean
  allowExisting?: boolean
  allowMissingUploaded?: boolean
  confirmGalleryOrder?: boolean
  onResolve?: (assetId: string, resolution: 'present' | 'missing') => void
}): React.ReactElement {
  if (assets.length === 0) return <p>正文没有图片。</p>
  return (
    <div className="article-publishing-assets">
      {assets.map((asset, assetIndex) => {
        const details = getArticlePublishingFileDetails(asset.sourcePath, workspacePath)
        return (
          <div key={asset.id} className={`article-publishing-asset ${asset.status}`}>
            <strong>{asset.kind === 'local' ? details.fileName : asset.displayPath}</strong>
            <span>
              {asset.kind === 'remote'
                ? '外链保留'
                : (CHECKPOINT_LABELS[asset.status] ?? asset.status)}
            </span>
            {asset.kind === 'local' ? (
              <dl>
                <dt>Markdown 引用路径</dt>
                <dd>{asset.displayPath}</dd>
                <dt>工作空间位置</dt>
                <dd>{details.workspaceRelativePath ?? '不在当前工作空间内'}</dd>
                <dt>完整路径</dt>
                <dd title={details.absolutePath}>{details.absolutePath}</dd>
                <dt>文件信息</dt>
                <dd>
                  {asset.mediaType ?? '未知类型'}
                  {typeof asset.size === 'number' ? ` · ${(asset.size / 1024).toFixed(1)} KB` : ''}
                  {' · '}
                  {asset.uploadAttempts.length}/3 次上传尝试
                </dd>
                <dt>正文位置</dt>
                <dd>
                  {asset.occurrences.map((occurrence, index) => (
                    <span key={`${occurrence.start}:${occurrence.end}`}>
                      引用 {index + 1}：{occurrence.alt || '无替代文本'}（字符 {occurrence.start}–
                      {occurrence.end}）
                    </span>
                  ))}
                </dd>
              </dl>
            ) : (
              <small title={asset.sourcePath}>{asset.sourcePath}</small>
            )}
            {onResolve &&
            (['result-unknown', 'reconciling'].includes(asset.status) ||
              (allowExisting && asset.status === 'pending') ||
              (allowMissingUploaded && asset.status === 'uploaded')) ? (
              <div className="article-publishing-actions">
                <span>
                  {confirmGalleryOrder
                    ? `请打开网页独立窗口，核对图集第 ${assetIndex + 1} 张就是本地 ${details.fileName}；数量相同不算核验。`
                    : '先在可见的平台编辑器里看图片是否存在，不用填写图片地址。'}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onResolve(asset.id, 'present')}
                >
                  {confirmGalleryOrder ? `确认第 ${assetIndex + 1} 张对应此原图` : '网页里有这张图'}
                </button>
                {asset.status !== 'pending' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onResolve(asset.id, 'missing')}
                  >
                    网页里没有，重新上传
                  </button>
                )}
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
