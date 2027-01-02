import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArticlePublishingBrowserPolicy } from './article-publishing-browser-policy'

afterEach(() => vi.restoreAllMocks())

describe('same-Run read-only publication recovery', () => {
  it.each([
    'weibo',
    'toutiao',
    'cancelled',
    'stale-generation',
    'wrong-account',
    'private',
    'body-mismatch',
    'navigation-cancelled',
    'document-changed',
    'document-timeout',
    'document-during-verify',
    'late-image',
    'unloaded-image',
    'wrong-image',
    'symlink-weibo',
    'symlink-toutiao',
    'foreign-workspace',
    'no-candidate',
    'multiple-candidates',
    'under-review',
    'wrong-draft',
    'redirect',
    'timeout',
    'redirect-cancel',
    'redirect-swap',
    'redirect-owner',
    'non-navigation',
  ])('requires public account, frozen body and current owner: %s', async (mode) => {
    const adapterId = [
      'toutiao',
      'symlink-toutiao',
      'multiple-candidates',
      'under-review',
      'wrong-draft',
    ].includes(mode)
      ? 'toutiao'
      : 'weibo'
    const url =
      adapterId === 'weibo'
        ? 'https://weibo.com/5961101548/RhAKon2wi'
        : 'https://www.toutiao.com/w/123456789/'
    const workspaceKey = mode.startsWith('symlink') ? '/link/workspace' : '/workspace'
    const scope = {
      adapterId,
      workspaceId: 'workspace',
      accountId: 'account',
      workspacePath: '/workspace',
      affairId: 'affair',
      attemptId: 'attempt',
      executionGeneration: 3,
      launchOperationId: 'launch',
      expectedTitle: 'Article',
      expectedPlatformAccountId: '5961101548',
      expectedPlatformDraftId: '123456789',
      assets: [{ platformUrl: 'https://wx1.sinaimg.cn/large/imageA.jpg' }],
    }
    const controller = new AbortController()
    if (mode === 'cancelled') controller.abort()
    const execution = {
      status: 'running',
      currentAttemptId: 'attempt',
      currentGeneration: mode === 'stale-generation' ? 4 : 3,
      currentLaunchOperationId: 'launch',
      currentStepId: 'publish',
    }
    const task = {
      id: 'task',
      tabId: 'tab',
      status: 'running',
      correlation: {
        agentRunId: 'agent',
        profileId: 'profile',
        accountId: 'account',
        affairId: 'affair',
        affairAttemptId: 'attempt',
        affairExecutionGeneration: 3,
        affairLaunchOperationId: 'launch',
      },
    }
    let address = url
    let reads = 0
    let elapsed = 0
    let imageLoaded = false
    const visible = vi.fn(async () => undefined)
    const page = {
      url: () => address,
      isClosed: () => false,
      locator: () => ({ waitFor: visible }),
      waitForTimeout: vi.fn(async (ms: number) => {
        elapsed += ms
      }),
    }
    const submit = vi.fn()
    const review = vi.fn(async () => ({ success: true }))
    if (mode === 'timeout' || mode === 'document-timeout')
      vi.spyOn(Date, 'now').mockImplementation(() => 1000 + reads * 2000)
    if (mode === 'unloaded-image' || mode === 'late-image')
      vi.spyOn(Date, 'now').mockImplementation(() => 1000 + elapsed)
    let generation = 1
    const navigate = vi.fn(async () => {
      if (mode === 'navigation-cancelled') controller.abort()
    })
    const record = vi.fn(async (_input: unknown, _current: () => boolean) => ({ success: true }))
    const candidate = {
      status: mode === 'under-review' ? '审核中' : '已发布',
      urls: [mode === 'wrong-draft' ? 'https://www.toutiao.com/w/999/' : url],
      images: [],
      region: 'card',
      titleSelector: '',
    }
    const findPublicationCandidate = vi.fn(async () =>
      mode === 'no-candidate'
        ? null
        : { uid: scope.expectedPlatformAccountId, id: 'RhAKon2wi', url },
    )
    const readPublicationReview = vi.fn(async () => ({
      current: true,
      candidates: mode === 'multiple-candidates' ? [candidate, candidate] : [candidate],
      diagnostics: [],
    }))
    const receiver = {
      browserTaskRuntime: { getTask: () => task },
      webAffairService: {
        getProjectSnapshot: () => ({
          success: true,
          data: { affairs: [{ id: 'affair', articlePublishing: { execution } }] },
        }),
        recordPlatformReview: review,
        dispatchArticlePublishingSideEffect: submit,
        recordWeiboPublicationLocation: record,
        recordToutiaoPublicationLocation: record,
      },
      browserManager: {
        getViewAccountId: () => (mode === 'redirect-owner' && reads ? 'another' : 'account'),
        getViewWorkspaceKey: () =>
          mode === 'foreign-workspace' ? '/another-project' : workspaceKey,
        getViewProfileId: () => 'profile',
        isViewVisible: () => true,
        navigate,
        ensurePlaywrightPage: vi.fn(),
        getViewRuntimeIdentity: () => ({
          webContentsId: 1,
          browserViewRuntimeGeneration: 1,
          documentGeneration: generation,
        }),
      },
      playwrightBridge: { getPageById: () => page },
      awaitRuntimeConvergence: vi.fn(),
      adapter: {
        selectors: () => ({ bodyReady: 'article .body' }),
        openPublicationSession: submit,
        findPublicationCandidate,
        readPublicationReview,
        openPublicationResult: vi.fn(),
        probe: async () => {
          reads++
          if (mode === 'non-navigation') throw new Error('other')
          if (mode === 'timeout' || (mode.startsWith('redirect') && reads === 1)) {
            generation++
            if (mode === 'redirect-swap') address = 'https://weibo.com/111111/abc123'
            if (mode === 'redirect-cancel') controller.abort()
            throw new Error(
              'page.evaluate: Execution context was destroyed, most likely because of a navigation',
            )
          }
          if ((mode === 'document-changed' && reads === 1) || mode === 'document-timeout')
            generation++
          imageLoaded = mode !== 'unloaded-image' && (mode !== 'late-image' || elapsed >= 650)
          return {
            pageKind: 'published-article',
            publishedArticleId: 'RhAKon2wi',
            platformAccountId: mode === 'wrong-account' ? 'other' : scope.expectedPlatformAccountId,
            publicationBlocker: mode === 'private' ? '仅自己可见' : undefined,
            editor: {
              images: [
                {
                  src:
                    mode === 'wrong-image'
                      ? 'https://wx1.sinaimg.cn/large/imageB.jpg'
                      : scope.assets[0].platformUrl,
                  loaded: imageLoaded,
                },
              ],
            },
          }
        },
      },
      verifyFrozenBody: vi.fn(async (_scope, _page, current) => {
        if (mode === 'document-during-verify' && reads === 1) generation++
        return imageLoaded && mode !== 'wrong-image' && mode !== 'body-mismatch' && current()
      }),
    }
    const result = Reflect.get(
      ArticlePublishingBrowserPolicy.prototype,
      'recoverSubmittedPublication',
    ).call(receiver, task, scope, page, {
      agentRunId: 'agent',
      abortSignal: controller.signal,
      workspaceKey,
      trustedWorkspace: { kind: 'local', rootPath: scope.workspacePath, workspaceKey },
    })
    if (mode === 'under-review') {
      await expect(result).resolves.toBeUndefined()
      expect(review).toHaveBeenCalledWith(
        expect.objectContaining({ status: '审核中', draftId: scope.expectedPlatformDraftId }),
        expect.any(Function),
      )
      expect(record).not.toHaveBeenCalled()
    } else if (
      [
        'weibo',
        'toutiao',
        'redirect',
        'document-changed',
        'document-during-verify',
        'late-image',
        'symlink-weibo',
        'symlink-toutiao',
      ].includes(mode)
    ) {
      await expect(result).resolves.toBeUndefined()
      expect(record).toHaveBeenCalledTimes(1)
      expect(record.mock.calls[0]?.[0]).toMatchObject({
        url,
        attemptId: 'attempt',
        executionGeneration: 3,
      })
      expect(navigate).toHaveBeenCalledExactlyOnceWith('tab', url)
    } else {
      await expect(result).rejects.toThrow()
      expect(record).not.toHaveBeenCalled()
    }
    expect(submit).not.toHaveBeenCalled()
    if (['redirect', 'document-changed', 'document-during-verify'].includes(mode)) {
      expect(visible).toHaveBeenCalledTimes(2)
      expect(reads).toBe(2)
    }
    if (mode === 'timeout' || mode === 'document-timeout') expect(reads).toBe(4)
    if (mode === 'late-image' || mode === 'unloaded-image') {
      expect(reads).toBeGreaterThan(1)
      expect(receiver.verifyFrozenBody).toHaveBeenCalledTimes(1)
      expect(elapsed).toBeLessThan(8000)
      if (mode === 'unloaded-image') expect(elapsed).toBeGreaterThanOrEqual(7000)
      expect(imageLoaded).toBe(mode === 'late-image')
    }
    if (mode === 'foreign-workspace') {
      expect(reads).toBe(0)
      expect(navigate).not.toHaveBeenCalled()
    }
    if (['wrong-image', 'wrong-account', 'body-mismatch'].includes(mode)) expect(reads).toBe(1)
    if (['non-navigation', 'redirect-swap', 'redirect-cancel', 'redirect-owner'].includes(mode))
      expect(reads).toBe(1)
    if (
      [
        'cancelled',
        'stale-generation',
        'no-candidate',
        'multiple-candidates',
        'under-review',
        'wrong-draft',
      ].includes(mode)
    )
      expect(navigate).not.toHaveBeenCalled()
  })
})
