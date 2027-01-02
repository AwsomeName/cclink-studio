import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ArticlePublishingService,
  PUBLISH_HOLD_PROMPT,
  buildAgentPrompt,
} from './article-publishing-service'
import { ArticlePublishingBrowserPolicy } from './article-publishing-browser-policy'
import * as articleBody from './article-body'
import * as packLoader from './pack/pack-loader'
import { OfficialPublishingPackManager } from './pack/pack-manager'
import { PublishingAdapter, PublishingAdapterRegistry } from './publishing-adapter'

const WORKSPACE_REF = { kind: 'local' as const, path: '/workspace' }

describe('adapter leases and the idle pack switch', () => {
  afterEach(() => vi.restoreAllMocks())

  function setup(visibleUrl = 'https://mp.csdn.net/') {
    const registry = new PublishingAdapterRegistry()
    const harness = createResumeHarness({
      registry,
      draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
      visibleUrl,
    })
    const { service } = harness
    const manager = new OfficialPublishingPackManager({
      registry,
      verifyOptions: { trustedPublicKeys: {} },
      isBusy: () => service.hasActiveRuntimes(),
    })
    const idle = vi.fn(() => manager.applyPendingIfIdle())
    service.onIdle(idle)
    const next = new PublishingAdapterRegistry().get('toutiao')
    vi.spyOn(packLoader, 'verifyAndLoadOfficialPackFromDir').mockResolvedValue({
      ok: true,
      pack: {
        manifest: {
          schemaVersion: 1,
          apiVersion: 1,
          version: '2.0.0',
          packId: 'cclink-article-publishing-official-pack',
          platforms: ['toutiao'],
          entry: 'pack.cjs',
          entrySha256: '0'.repeat(64),
          builtAt: new Date().toISOString(),
          keyId: 'test',
        },
        adapters: { toutiao: next },
        sourceDir: 'verified',
        verifiedAt: new Date().toISOString(),
      },
    })
    const input = { workspaceRef: WORKSPACE_REF, affairId: harness.affairId }
    const command = {
      ...input,
      attemptId: '44444444-4444-4444-8444-444444444444',
      executionGeneration: 2,
      launchOperationId: 'launch-b',
    }
    return { ...harness, registry, manager, idle, input, command, next }
  }

  it.each([false, true])(
    'defers a swap during pre-runtime recovery and releases on failure=%s',
    async (fail) => {
      const { service, manager, registry, next, idle, input, command, draftRecoveryCoordinator } =
        setup()
      const recover = draftRecoveryCoordinator.recoverExactDraft.getMockImplementation()!
      let staged
      draftRecoveryCoordinator.recoverExactDraft.mockImplementationOnce(async (request) => {
        staged = await manager.loadOrStageFromDir('verified')
        if (fail) throw new Error('recovery failed')
        return recover(request)
      })
      try {
        const started = service.startTask(input, 'workspace-a')
        expect(service.hasActiveRuntimes()).toBe(true)
        const result = await started
        expect(staged).toMatchObject({ ok: true, applied: false })
        expect(result.success).toBe(!fail)
        if (!fail) {
          expect(idle).not.toHaveBeenCalled()
          expect(manager.applyPendingIfIdle()).toBe(false)
          expect(registry.get('toutiao')).not.toBe(next)
          await service.terminateRuntime(command, 'workspace-a')
        } else {
          expect(result).toMatchObject({
            error: { message: expect.stringContaining('recovery failed') },
          })
        }
        expect(service.hasActiveRuntimes()).toBe(false)
        expect(idle).toHaveBeenCalledOnce()
        expect(registry.get('toutiao')).toBe(next)
      } finally {
        service.dispose()
      }
    },
  )

  it('releases a staged pack even when startup rejects outside the runtime catch', async () => {
    const { service, manager, registry, next, input, webAffairService, idle } = setup()
    webAffairService.acquireArticlePublishingAttempt.mockImplementationOnce(async () => {
      const staged = await manager.loadOrStageFromDir('verified')
      expect(staged).toMatchObject({ ok: true, applied: false })
      throw new Error('attempt storage unavailable')
    })
    try {
      await expect(service.startTask(input, 'workspace-a')).rejects.toThrow(
        'attempt storage unavailable',
      )
      expect(service.hasActiveRuntimes()).toBe(false)
      expect(idle).toHaveBeenCalledOnce()
      expect(registry.get('toutiao')).toBe(next)
    } finally {
      service.dispose()
    }
  })

  it('keeps manual image review leased until the page probe rejects', async () => {
    const { service, registry, manager, next, input, webAffairService, browserManager, idle } =
      setup('https://t.bilibili.com/')
    const affair = webAffairService.getProjectSnapshot().data.affairs[0]
    affair.articlePublishing.adapterId = 'bilibili'
    Object.assign(browserManager, {
      getViewProfileId: () => affair.attempts[0].profileId,
      getViewAccountId: () => affair.articlePublishing.accountId,
      getViewWorkspaceKey: () => WORKSPACE_REF.path,
    })
    let staged
    vi.spyOn(registry.get('bilibili'), 'probe').mockImplementation(async () => {
      staged = await manager.loadOrStageFromDir('verified')
      throw new Error('review interrupted')
    })
    try {
      const review = service.resolveAsset(
        { ...input, assetId: 'image', resolution: 'missing' },
        'workspace-a',
      )
      await expect(review).resolves.toMatchObject({
        error: { message: expect.stringContaining('review interrupted') },
      })
      expect(staged).toMatchObject({ ok: true, applied: false })
      expect(idle).toHaveBeenCalledOnce()
      expect(registry.get('toutiao')).toBe(next)
    } finally {
      service.dispose()
    }
  })

  it('keeps the pack busy through public verification even when another lease finishes', async () => {
    const url = 'https://www.toutiao.com/w/123456789/'
    const { service, manager, registry, next, idle, command, webAffairService } = setup(url)
    const affair = webAffairService.getProjectSnapshot().data.affairs[0]
    Object.assign(affair.articlePublishing, {
      adapterId: 'toutiao',
      publication: { status: 'published', url },
    })
    Object.assign(affair.attempts[0], { status: 'succeeded', tabId: 'tab-a' })
    vi.spyOn(articleBody, 'prepareArticleBody').mockResolvedValue('<p>Frozen</p>')
    let staged
    let appliedDuringReview
    const verify = vi.spyOn(registry.get('toutiao'), 'verifyBody').mockImplementation(async () => {
      staged = await manager.loadOrStageFromDir('verified')
      await service.verifyPublishedResult(command, 'workspace-a')
      appliedDuringReview = manager.getStatus().activeManifest
      return {
        matches: false,
        textMatches: false,
        textEvidence: '',
        expectedImages: 0,
        actualImages: 0,
        images: [],
      }
    })
    try {
      const review = service.verifyPublishedResult(
        { ...command, executionGeneration: 1, launchOperationId: 'launch-a' },
        'workspace-a',
      )
      expect(service.hasActiveRuntimes()).toBe(true)
      await expect(review).resolves.toMatchObject({
        error: { message: expect.stringContaining('公开全文') },
      })
      expect(verify).toHaveBeenCalledOnce()
      expect(staged).toMatchObject({ ok: true, applied: false })
      expect(appliedDuringReview).toBeNull()
      expect(idle).toHaveBeenCalledOnce()
      expect(service.hasActiveRuntimes()).toBe(false)
      expect(registry.get('toutiao')).toBe(next)
    } finally {
      service.dispose()
    }
  })
})

describe('ArticlePublishingService', () => {
  it.each(['csdn', 'bilibili'] as const)(
    'requires a fresh native confirmation for %s retry and guards the queued write',
    async (adapterId) => {
      const { service, affairId, confirmSubmission, webAffairService } = createResumeHarness({
        draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
        visibleUrl: 'https://mp.csdn.net/',
        publicationStatus: 'result-unknown',
      })
      const affair = webAffairService.getProjectSnapshot().data.affairs[0]
      Object.assign(affair.articlePublishing, { adapterId, composer: { allowPublish: true } })
      const retry = {
        previousEffectKey: 'old',
        observedGeneration: 1,
        acceptPossibleDuplicate: true as const,
      }
      const input = { workspaceRef: WORKSPACE_REF, affairId, [adapterId + 'Retry']: retry }
      const acquire = webAffairService.acquireArticlePublishingAttempt
      try {
        confirmSubmission.mockResolvedValueOnce(false)
        expect(await service.startTask(input, 'workspace-a')).toMatchObject({
          success: false,
          error: { message: expect.stringContaining('未授权') },
        })
        expect(acquire).not.toHaveBeenCalled()
        acquire.mockRejectedValueOnce(new Error('stop at queue'))
        await expect(service.startTask(input, 'workspace-a')).rejects.toThrow('stop at queue')
        expect(confirmSubmission).toHaveBeenCalledTimes(2)
        expect(acquire).toHaveBeenCalledWith(
          affairId,
          'workspace-a',
          retry,
          undefined,
          expect.any(Function),
        )
        const guard = (acquire.mock.calls[0] as unknown[])[4] as () => boolean
        expect(guard()).toBe(true)
        affair.updatedAt = 'changed'
        expect(guard()).toBe(false)
      } finally {
        service.dispose()
      }
    },
  )

  it.each(['csdn', 'bilibili'] as const)(
    'reconfirms a carried unused %s retry even without new retry input',
    async (adapterId) => {
      const { service, affairId, confirmSubmission, webAffairService } = createResumeHarness({
        draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
        visibleUrl: 'https://mp.csdn.net/',
        publicationStatus: 'result-unknown',
      })
      const state = webAffairService.getProjectSnapshot().data.affairs[0].articlePublishing
      Object.assign(state, {
        adapterId,
        composer: { allowPublish: true },
        sideEffects: [
          {
            kind: 'publish',
            key: 'old',
            status: 'result-unknown',
            executionGeneration: 1,
            dispatchedAt: '2026-09-01T00:00:00Z',
          },
        ],
        [adapterId + 'Retry']: {
          attemptId: state.execution.currentAttemptId,
          executionGeneration: 2,
          previousEffectKey: 'old',
          draftId: state.draft!.platformDraftId,
        },
      })
      state.execution.currentGeneration = 2
      confirmSubmission.mockResolvedValueOnce(false)
      try {
        expect(
          await service.startTask({ workspaceRef: WORKSPACE_REF, affairId }, 'workspace-a'),
        ).toMatchObject({ success: false, error: { message: expect.stringContaining('未授权') } })
        expect(confirmSubmission).toHaveBeenCalledOnce()
        expect(webAffairService.acquireArticlePublishingAttempt).not.toHaveBeenCalled()
      } finally {
        service.dispose()
      }
    },
  )

  it.each([{ publishHold: { heldAt: 'now' } }, { composer: { allowPublish: false } }])(
    'skips native confirmation for preparation only %o',
    async (state) => {
      const { service, affairId, confirmSubmission, webAffairService } = createResumeHarness({
        draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
        visibleUrl: 'https://mp.csdn.net/',
      })
      Object.assign(webAffairService.getProjectSnapshot().data.affairs[0].articlePublishing, state)
      webAffairService.acquireArticlePublishingAttempt.mockRejectedValueOnce(
        new Error('stop at queue'),
      )
      try {
        await expect(
          service.startTask({ workspaceRef: WORKSPACE_REF, affairId }, 'workspace-a'),
        ).rejects.toThrow('stop at queue')
        expect(confirmSubmission).not.toHaveBeenCalled()
      } finally {
        service.dispose()
      }
    },
  )

  it.each([
    ['https://blog.csdn.net/test-user/article/details/164148817', true],
    ['https://blog.csdn.net/test-user/article/details/999999', false],
    ['https://blog.csdn.net/other-user/article/details/164148817', false],
    ['https://blog.csdn.net.evil.test/test-user/article/details/164148817', false],
  ])('uses only the exact visible CSDN result for recovery: %s', async (visibleUrl, exact) => {
    const harness = createResumeHarness({
      draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
      visibleUrl: String(visibleUrl),
      publicationStatus: 'result-unknown',
    })
    try {
      await harness.service.startTask(
        { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
        '11111111-1111-4111-8111-111111111111',
      )
      expect(harness.confirmSubmission).not.toHaveBeenCalled()
      const input = harness.draftRecoveryCoordinator.recoverExactPublication.mock.calls[0]?.[0]
      expect(input).toBeDefined()
      expect(input).toHaveProperty('expectedPlatformAccountId', 'csdn:test-user')
      if (exact) expect(input).toHaveProperty('visiblePublicationUrl', visibleUrl)
      else expect(input).not.toHaveProperty('visiblePublicationUrl')
      expect(harness.agentBridge.sendMessage).not.toHaveBeenCalled()
    } finally {
      harness.service.dispose()
    }
  })

  it.each([false, true])(
    'does not give conflicting read-only instructions for authorized CSDN retry: %s',
    (authorized) => {
      const state = {
        adapterId: 'csdn',
        assets: [],
        accountId: 'account',
        source: { markdownPath: '/article.md' },
        fields: { title: 'Article' },
        checkpoints: [],
        sideEffects: [
          {
            key: 'old',
            kind: 'publish',
            status: 'result-unknown',
            executionGeneration: 1,
            dispatchedAt: '2026-09-27T00:00:00Z',
          },
        ],
        execution: {
          currentAttemptId: 'attempt',
          currentGeneration: 2,
          currentStepId: 'fill-fields',
        },
        publication: { status: 'result-unknown' },
        draft: { platformDraftId: '123' },
        csdnRetry: authorized
          ? {
              attemptId: 'attempt',
              executionGeneration: 2,
              previousEffectKey: 'old',
              draftId: '123',
            }
          : undefined,
      }
      const prompt = buildAgentPrompt(
        { id: 'affair', articlePublishing: state } as never,
        'attempt',
      )
      expect(prompt.includes('本次只允许读取页面并核验既有发布结果')).toBe(!authorized)
    },
  )

  it.each(['zhihu', 'csdn'] as const)(
    'tells the Agent to stop at the draft when publishing is held: %s',
    (adapterId) => {
      const state = {
        adapterId,
        assets: [],
        accountId: 'account',
        source: { markdownPath: '/article.md' },
        fields: { title: 'Article' },
        checkpoints: [],
        sideEffects: [],
        execution: { currentAttemptId: 'attempt', currentGeneration: 1, currentStepId: 'publish' },
        publication: { status: 'not-started' },
        publishHold: { heldAt: '2026-12-01T00:00:00Z' },
      }
      const prompt = buildAgentPrompt(
        { id: 'affair', articlePublishing: state } as never,
        'attempt',
      )
      expect(prompt.startsWith(PUBLISH_HOLD_PROMPT)).toBe(true)
      expect(prompt.endsWith(PUBLISH_HOLD_PROMPT)).toBe(true)
      const free = buildAgentPrompt(
        { id: 'affair', articlePublishing: { ...state, publishHold: undefined } } as never,
        'attempt',
      )
      expect(free).not.toContain('只做到保存草稿')
    },
  )

  it.each(['dispatched', 'verifying', 'result-unknown'] as const)(
    'recovers a submitted CSDN article through publication readback, never the draft list: %s',
    async (publicationStatus) => {
      const harness = createResumeHarness({
        draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
        visibleUrl: 'https://mp.csdn.net/',
        publicationStatus,
      })
      try {
        const result = await harness.service.startTask(
          { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
          '11111111-1111-4111-8111-111111111111',
        )
        expect(result).toMatchObject({
          success: false,
          error: { message: expect.stringContaining('公开结果暂不可核验') },
        })
        expect(harness.confirmSubmission).not.toHaveBeenCalled()
        expect(harness.draftRecoveryCoordinator.recoverExactPublication).toHaveBeenCalledWith(
          expect.objectContaining({
            expectedPlatformAccountId: 'csdn:test-user',
            expectedTitle: 'Article',
          }),
        )
        expect(harness.draftRecoveryCoordinator.recoverExactDraft).not.toHaveBeenCalled()
        expect(harness.browserManager.waitForAccountView).toHaveBeenCalledWith(
          '/workspace',
          'profile-a',
          '22222222-2222-4222-8222-222222222222',
          expect.any(String),
          8_000,
          undefined,
        )
        expect(harness.agentBridge.sendMessage).not.toHaveBeenCalled()
        expect(harness.browserTaskRuntime.releaseAccountRecoveryLease).toHaveBeenCalledWith(
          'recovery-lease-a',
        )
      } finally {
        harness.service.dispose()
      }
    },
  )

  it.each(['审核中', '未通过'])(
    'settles a unique Toutiao management card as %s without launching a run',
    async (status) => {
      const registry = new PublishingAdapterRegistry()
      const url = 'https://mp.toutiao.com/profile_v4/weitoutiao'
      const harness = createResumeHarness({
        registry,
        draftUrl: url + '/publish?draft_id=164148817',
        visibleUrl: url,
        publicationStatus: 'dispatched',
        toutiao: true,
      })
      const record = vi.fn(async (_input, guard) => ({
        success: guard(),
        data: harness.webAffairService.getProjectSnapshot().data.affairs[0],
      }))
      Object.assign(harness.webAffairService, { recordPlatformReview: record })
      const images = [
        {
          src: 'https://p3-sign.toutiaoimg.com/tos-cn-i-ezhpy3drpa/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          loaded: true,
        },
      ]
      Object.assign(registry.get('toutiao'), {
        readPublicationReview: async () => ({
          current: true,
          candidates: [{ status, images, urls: [], region: 'card', titleSelector: 'a' }],
          diagnostics: [],
        }),
      })
      try {
        const result = await harness.service.startTask(
          { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
          '11111111-1111-4111-8111-111111111111',
        )
        expect(result).toMatchObject({ success: true, data: { reviewOnly: true } })
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({
            status,
            uid: '123456789',
            draftId: '164148817',
            evidence: { adapterId: 'toutiao', urls: [], images },
          }),
          expect.any(Function),
        )
        expect(harness.confirmSubmission).not.toHaveBeenCalled()
        expect(harness.agentBridge.sendMessage).not.toHaveBeenCalled()
      } finally {
        harness.service.dispose()
      }
    },
  )

  it.each(['审核中', '审核未通过'])(
    'settles CSDN %s without starting an Agent or replaying a submission',
    async (status) => {
      const harness = createResumeHarness({
        draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
        visibleUrl: 'https://mp.csdn.net/',
        publicationStatus: 'dispatched',
      })
      const url = 'https://blog.csdn.net/test-user/article/details/164148817'
      const record = vi.fn(async (_input, guard) => ({
        success: guard(),
        data: harness.webAffairService.getProjectSnapshot().data.affairs[0],
      }))
      Object.assign(harness.webAffairService, { recordPlatformReview: record })
      harness.draftRecoveryCoordinator.recoverExactPublication.mockImplementation(async (input) => {
        await (input as { navigate: (url: string) => Promise<unknown> }).navigate(url)
        return { url, publicationBlocker: status } as never
      })
      try {
        const result = await harness.service.startTask(
          { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
          '11111111-1111-4111-8111-111111111111',
        )
        expect(result).toMatchObject({ success: true, data: { reviewOnly: true } })
        expect(record).toHaveBeenCalledWith(
          expect.objectContaining({ status, uid: 'csdn:test-user', draftId: '164148817' }),
          expect.any(Function),
        )
        expect(harness.agentBridge.sendMessage).not.toHaveBeenCalled()
        expect(harness.confirmSubmission).not.toHaveBeenCalled()
        expect(harness.browserTaskRuntime.releaseAccountRecoveryLease).toHaveBeenCalled()
      } finally {
        harness.service.dispose()
      }
    },
  )

  it('durably terminates publishing without waiting for the Agent cancellation receipt', async () => {
    const harness = createResumeHarness({
      draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
      visibleUrl: 'https://mp.csdn.net/',
    })
    let releaseAbort!: () => void
    harness.agentBridge.abort.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseAbort = resolve
        }),
    )
    try {
      await harness.service.startTask(
        { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
        'workspace-a',
      )
      let settled = false
      const result = harness.service
        .terminateRuntime(
          {
            workspaceRef: WORKSPACE_REF,
            affairId: harness.affairId,
            attemptId: '44444444-4444-4444-8444-444444444444',
            executionGeneration: 2,
            launchOperationId: 'launch-b',
          },
          'workspace-a',
        )
        .then((value) => {
          settled = true
          return value
        })
      await vi.waitFor(() => expect(settled).toBe(true), { timeout: 200 })
      expect(await result).toMatchObject({ success: true })
      expect(harness.browserTaskRuntime.cancelTask).toHaveBeenCalledWith(
        '55555555-5555-4555-8555-555555555555',
      )
      expect(harness.webAffairService.reconcileArticlePublishingRuntime).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'user-cancel',
          observedStatus: 'cancelled',
          executionGeneration: 2,
        }),
      )
      expect(harness.agentBridge.abort).toHaveBeenCalledWith(
        `article-publishing-${harness.affairId}`,
        'run-launch-b',
      )
    } finally {
      releaseAbort?.()
      harness.service.dispose()
    }
  })

  it('launches and binds the Agent, BrowserTask, visible tab and CDP entirely in main', async () => {
    const affairId = '33333333-3333-4333-8333-333333333333'
    const attemptId = '44444444-4444-4444-8444-444444444444'
    const browserTaskRunId = '55555555-5555-4555-8555-555555555555'
    const launchOperationId = 'launch-a'
    const affair = {
      id: affairId,
      kind: 'article-publishing',
      title: 'Article',
      flow: { nodes: [{ id: '66666666-6666-4666-8666-666666666666' }] },
      attempts: [
        {
          id: attemptId,
          status: 'preparing',
          executionGeneration: 1,
          launchOperationId,
          profileId: 'profile-a',
          accountId: '22222222-2222-4222-8222-222222222222',
          entryUrl: 'https://editor.csdn.net/md/',
        },
      ],
      articlePublishing: {
        accountId: '22222222-2222-4222-8222-222222222222',
        source: {
          markdownPath: '/workspace/article.md',
          modifiedAt: 123,
          size: 9,
        },
        assets: [],
        checkpoints: [{ stepId: 'open-editor', status: 'pending' }],
        sideEffects: [],
        execution: {
          status: 'preparing',
          currentAttemptId: attemptId,
          currentGeneration: 1,
          currentLaunchOperationId: launchOperationId,
        },
        publication: { status: 'not-started' },
      },
    }
    const draftAffair = {
      ...affair,
      attempts: [],
      articlePublishing: {
        ...affair.articlePublishing,
        execution: { status: 'draft', currentGeneration: 0 },
      },
    }
    const fileService = {
      readTextDocument: vi.fn(async () => ({
        path: '/workspace/article.md',
        content: '# Article',
        size: 9,
        modifiedAt: 123,
      })),
    }
    const bindArticlePublishingRuntime = vi.fn(async () => ({
      success: true,
      data: affair,
    }))
    const rebindArticlePublishingBrowserRuntime = vi.fn(async () => ({
      success: true,
      data: affair,
    }))
    const webAffairService = {
      recordArticlePublishingDraftAnchor: vi.fn(),
      recordArticlePublishingPlanResults: vi.fn().mockResolvedValue({ success: true, data: {} }),
      getProjectSnapshot: vi.fn(() => ({ success: true, data: { affairs: [draftAffair] } })),
      acquireArticlePublishingAttempt: vi.fn(async () => ({ success: true, data: affair })),
      bindArticlePublishingRuntime,
      rebindArticlePublishingBrowserRuntime,
      reconcileArticlePublishingRuntime: vi.fn(async () => ({ success: true, data: affair })),
    }
    const browserTask = {
      id: browserTaskRunId,
      tabId: 'tab-a',
      status: 'running',
      correlation: {} as Record<string, unknown>,
    }
    const agentBridge = {
      onRuntimeEvent: vi.fn(() => () => undefined),
      getRuntimeIdentity: vi
        .fn(() => ({
          agentRuntimeBindingKey: 'codex',
          agentRuntimeEpoch: 7,
        }))
        .mockReturnValueOnce({ agentRuntimeBindingKey: 'claude-code', agentRuntimeEpoch: 7 }),
      sendMessage: vi.fn(async (_message, conversationId, context) => {
        await context?.onRunPrepared?.({
          conversationId,
          runId: `run-${launchOperationId}`,
          browserTaskRunId,
        })
        // The real bridge resolves once dispatch is accepted. Runtime terminal state arrives
        // later through onRuntimeEvent and must not be synthesized from this receipt.
        return { runId: `run-${launchOperationId}` }
      }),
      getActiveBrowserTask: vi.fn(() => browserTask),
      getRunStatus: vi.fn(() => ({ status: 'running' })),
    }
    let pageRuntimeBound: ((identity: Record<string, number | string>) => void) | undefined
    const browserManager = {
      waitForAccountView: vi.fn(async () => 'tab-a'),
      // Real regression: reused account Tab still reports the previous draft during navigation.
      getCurrentURL: vi.fn(() => 'https://mp.csdn.net/mp_blog/creation/editor/164148817'),
      navigate: vi.fn(async () => undefined),
      ensurePlaywrightPage: vi.fn(async () => undefined),
      onPageRuntimeBound: vi.fn((callback) => {
        pageRuntimeBound = callback
        return () => undefined
      }),
      getViewRuntimeIdentity: vi.fn(() => ({
        browserViewRuntimeGeneration: 2,
        webContentsId: 20,
      })),
    }
    const browserTaskRuntime = {
      updateCorrelation: vi.fn((_taskRunId: string, patch: Record<string, unknown>) => {
        Object.assign(browserTask.correlation, patch)
        return browserTask
      }),
      onTaskChanged: vi.fn(() => () => undefined),
      onActionLogChanged: vi.fn(() => () => undefined),
      getTask: vi.fn(() => browserTask),
    }
    let pageBinding = {
      generation: 4,
      connectionGeneration: 3,
      webContentsId: 20,
    }
    const playwrightBridge = {
      ensureConnected: vi.fn(async () => undefined),
      switchToPage: vi.fn(async () => undefined),
      getConnectionGeneration: vi.fn(() => pageBinding.connectionGeneration),
      getPageBindingIdentity: vi.fn(() => pageBinding),
      isConnected: vi.fn(() => true),
    }
    const service = new ArticlePublishingService(
      fileService as never,
      webAffairService as never,
      async (path) => path,
      {
        confirmSubmission: async () => true,
        getAgentBridge: () => agentBridge as never,
        getBrowserManager: () => browserManager as never,
        getBrowserTaskRuntime: () => browserTaskRuntime as never,
        getPlaywrightBridge: () => playwrightBridge as never,
      },
    )

    const result = await service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId },
      '11111111-1111-4111-8111-111111111111',
    )

    expect(result.success).toBe(true)
    expect(webAffairService.recordArticlePublishingDraftAnchor).not.toHaveBeenCalled()
    expect(browserManager.waitForAccountView).toHaveBeenCalledOnce()
    expect(agentBridge.sendMessage).toHaveBeenCalledOnce()
    expect(agentBridge.sendMessage).toHaveBeenCalledWith(
      expect.any(String),
      `article-publishing-${affairId}`,
      expect.objectContaining({
        automaticRuntime: true,
        disableBuiltinTools: true,
        allowedTools: expect.arrayContaining([
          'mcp__cclink_studio__browser_click',
          'mcp__cclink_studio__article_publishing_inspect_page',
          'mcp__cclink_studio__article_publishing_report_checkpoint',
          'mcp__cclink_studio__web_affair_finish_attempt',
        ]),
        articlePublishingPolicy: {
          origin: 'article-publishing',
          workspaceId: '11111111-1111-4111-8111-111111111111',
          affairId,
          attemptId,
          executionGeneration: 1,
          launchOperationId,
        },
        onRunPrepared: expect.any(Function),
      }),
    )
    const launchOptions = agentBridge.sendMessage.mock.calls[0]?.[2]
    expect(launchOptions?.allowedTools).not.toContain('mcp__cclink_studio__browser_*')
    expect(browserTaskRuntime.updateCorrelation).toHaveBeenCalledWith(
      browserTaskRunId,
      expect.objectContaining({
        affairExecutionGeneration: 1,
        affairLaunchOperationId: launchOperationId,
        playwrightConnectionGeneration: 3,
        playwrightPageBindingGeneration: 4,
      }),
    )
    expect(bindArticlePublishingRuntime).toHaveBeenCalledWith(
      affairId,
      attemptId,
      1,
      launchOperationId,
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'agent-run',
          agentRuntimeEpoch: 7,
          agentRuntimeBindingKey: 'codex',
        }),
        expect.objectContaining({ kind: 'browser-tab', webContentsId: 20 }),
        expect.objectContaining({ kind: 'browser-task', browserTaskRunId }),
      ]),
      '11111111-1111-4111-8111-111111111111',
    )

    affair.attempts[0].status = 'running-ai'
    affair.articlePublishing.execution.status = 'running'
    ;(webAffairService.getProjectSnapshot as ReturnType<typeof vi.fn>).mockReturnValue({
      success: true,
      data: { affairs: [affair] },
    })
    pageBinding = { generation: 5, connectionGeneration: 4, webContentsId: 20 }
    pageRuntimeBound?.({
      tabId: 'tab-a',
      browserViewRuntimeGeneration: 2,
      webContentsId: 20,
      playwrightConnectionGeneration: 4,
      playwrightPageBindingGeneration: 5,
    })
    await vi.waitFor(() => expect(rebindArticlePublishingBrowserRuntime).toHaveBeenCalledOnce())

    expect(rebindArticlePublishingBrowserRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        affairId,
        attemptId,
        previousPlaywrightConnectionGeneration: 3,
        previousPlaywrightPageBindingGeneration: 4,
        playwrightConnectionGeneration: 4,
        playwrightPageBindingGeneration: 5,
      }),
    )
    expect(browserTaskRuntime.updateCorrelation).toHaveBeenLastCalledWith(browserTaskRunId, {
      browserViewRuntimeGeneration: 2,
      webContentsId: 20,
      playwrightConnectionGeneration: 4,
      playwrightPageBindingGeneration: 5,
    })
    expect(browserTaskRuntime.updateCorrelation.mock.invocationCallOrder.at(-2)!).toBeLessThan(
      rebindArticlePublishingBrowserRuntime.mock.invocationCallOrder[0],
    )
    expect(webAffairService.reconcileArticlePublishingRuntime).not.toHaveBeenCalled()
    service.dispose()
  })

  it('reconciles the exact draft in a same-account Tab when the persisted View no longer exists', async () => {
    const draftUrl = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
    const harness = createResumeHarness({ draftUrl, visibleUrl: 'https://mp.csdn.net/' })
    harness.browserManager.getViewRuntimeIdentity.mockReturnValueOnce(null as never)
    try {
      const result = await harness.service.startTask(
        { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
        '11111111-1111-4111-8111-111111111111',
      )
      expect(result.success).toBe(true)
      expect(harness.browserManager.getViewRuntimeIdentity).toHaveBeenCalledWith(
        'original-editor-tab',
      )
      expect(harness.browserManager.waitForAccountView).toHaveBeenCalledWith(
        '/workspace',
        'profile-a',
        '22222222-2222-4222-8222-222222222222',
        'https://mp.csdn.net/mp_blog/manage/article',
        8_000,
        undefined,
      )
      expect(harness.draftRecoveryCoordinator.recoverExactDraft).toHaveBeenCalledOnce()
      expect(harness.webAffairService.verifyArticlePublishingRecovery).toHaveBeenCalledWith(
        expect.objectContaining({ draftId: '164148817', tabId: 'tab-a' }),
        '11111111-1111-4111-8111-111111111111',
        { issueWritePermit: false },
      )
    } finally {
      harness.service.dispose()
    }
  })

  it('recovers the exact persisted draft from the account draft list before starting the Agent', async () => {
    const draftUrl = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
    const harness = createResumeHarness({ draftUrl, visibleUrl: 'https://mp.csdn.net/' })

    const result = await harness.service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
      '11111111-1111-4111-8111-111111111111',
    )

    expect(result.success).toBe(true)
    expect(harness.browserTaskRuntime.acquireAccountRecoveryLease).toHaveBeenCalledWith({
      accountId: '22222222-2222-4222-8222-222222222222',
      profileId: 'profile-a',
      affairId: harness.affairId,
      attemptId: expect.any(String),
      executionGeneration: 2,
      launchOperationId: 'launch-b',
    })
    expect(
      harness.browserTaskRuntime.acquireAccountRecoveryLease.mock.invocationCallOrder[0],
    ).toBeLessThan(harness.browserManager.waitForAccountView.mock.invocationCallOrder[0])
    expect(harness.browserManager.waitForAccountView).toHaveBeenCalledWith(
      '/workspace',
      'profile-a',
      '22222222-2222-4222-8222-222222222222',
      'https://mp.csdn.net/mp_blog/manage/article',
      8_000,
      'original-editor-tab',
    )
    expect(harness.browserManager.navigate).toHaveBeenCalledWith('tab-a', draftUrl)
    expect(harness.draftRecoveryCoordinator.recoverExactDraft).toHaveBeenCalledOnce()
    expect(harness.webAffairService.verifyArticlePublishingRecovery).toHaveBeenCalledWith(
      expect.objectContaining({
        recoveryOperationId: 'recovery-b',
        draftId: '164148817',
        tabId: 'tab-a',
        playwrightConnectionGeneration: 3,
        playwrightPageBindingGeneration: 4,
      }),
      '11111111-1111-4111-8111-111111111111',
      { issueWritePermit: false },
    )
    expect(
      harness.webAffairService.verifyArticlePublishingRecovery.mock.invocationCallOrder[0],
    ).toBeLessThan(harness.agentBridge.sendMessage.mock.invocationCallOrder[0])
    expect(harness.browserTaskRuntime.transferAccountRecoveryLeaseToTask).toHaveBeenCalledWith(
      'recovery-lease-a',
      expect.any(String),
      expect.objectContaining({
        accountId: '22222222-2222-4222-8222-222222222222',
        affairExecutionGeneration: 2,
        affairLaunchOperationId: 'launch-b',
      }),
    )
    expect(harness.browserTaskRuntime.releaseAccountRecoveryLease).toHaveBeenCalledWith(
      'recovery-lease-a',
    )
    expect(harness.agentBridge.sendMessage).toHaveBeenCalledWith(
      expect.stringContaining(`draftUrl=${draftUrl}`),
      expect.any(String),
      expect.any(Object),
    )
    harness.service.dispose()
  })

  it('uses the Page binding created with the BrowserTask for recovery and the first Agent inspection', async () => {
    const draftUrl = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
    const harness = createResumeHarness({
      draftUrl,
      visibleUrl: 'https://mp.csdn.net/',
      changePageBindingBeforeRunPrepared: true,
    })

    const result = await harness.service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
      '11111111-1111-4111-8111-111111111111',
    )

    expect(result.success).toBe(true)
    expect(harness.draftRecoveryCoordinator.verifyExactDraftPage).toHaveBeenCalledOnce()
    expect(harness.webAffairService.verifyArticlePublishingRecovery).toHaveBeenCalledOnce()
    expect(harness.browserTaskRuntime.transferAccountRecoveryLeaseToTask).toHaveBeenCalledWith(
      'recovery-lease-a',
      expect.any(String),
      expect.objectContaining({
        playwrightConnectionGeneration: 4,
        playwrightPageBindingGeneration: 5,
      }),
    )
    expect(harness.webAffairService.bindArticlePublishingRuntime).toHaveBeenCalledWith(
      harness.affairId,
      expect.any(String),
      2,
      'launch-b',
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'browser-task',
          playwrightConnectionGeneration: 4,
          playwrightPageBindingGeneration: 5,
        }),
      ]),
      '11111111-1111-4111-8111-111111111111',
      expect.objectContaining({
        recoveryOperationId: 'recovery-b',
        draftId: '164148817',
      }),
    )
    if (!result.success) throw new Error('launch failed')
    const bindCalls = harness.webAffairService.bindArticlePublishingRuntime.mock
      .calls as unknown as Array<[string, string, number, string, unknown[]]>
    const runtimeBindings = bindCalls.at(-1)?.[4] ?? []
    const firstInspectOperation = {
      operationRunId: '77777777-7777-4777-8777-777777777779',
      revision: 1,
      definitionId: 'page.first-inspect' as const,
      checkpointId: 'upload-assets' as const,
      status: 'ready' as const,
      owner: 'agent' as const,
      attemptId: result.data.attemptId,
      executionGeneration: 2,
      launchOperationId: 'launch-b',
      startSummary: 'Runtime 已绑定',
      goalSummary: '执行首次只读检查',
      lastTransitionAt: '2026-09-01T00:00:03.000Z',
      runtime: {
        tabId: result.data.browserTabId,
        browserViewRuntimeGeneration: 2,
        webContentsId: 20,
        playwrightConnectionGeneration: 4,
        playwrightPageBindingGeneration: 5,
        agentRunId: result.data.agentRunId,
        browserTaskRunId: result.data.browserTaskRunId,
      },
    }
    const activeAffair = {
      ...result.data.affair,
      attempts: result.data.affair.attempts.map((attempt) =>
        attempt.id === result.data.attemptId
          ? {
              ...attempt,
              status: 'running-ai',
              browserTaskRunId: result.data.browserTaskRunId,
              tabId: result.data.browserTabId,
              runtimeBindings,
            }
          : attempt,
      ),
      articlePublishing: {
        ...result.data.affair.articlePublishing,
        executionProtocol: { current: firstInspectOperation, recentTransitions: [] },
        execution: {
          ...result.data.affair.articlePublishing!.execution,
          status: 'running',
        },
      },
    }
    ;(harness.webAffairService.getProjectSnapshot as ReturnType<typeof vi.fn>).mockReturnValue({
      success: true,
      data: { affairs: [activeAffair as never] },
    })
    const runningAffair = {
      ...activeAffair,
      articlePublishing: {
        ...activeAffair.articlePublishing,
        executionProtocol: {
          current: { ...firstInspectOperation, revision: 2, status: 'running' as const },
          recentTransitions: [],
        },
      },
    }
    ;(
      harness.webAffairService.startArticlePublishingFirstInspect as ReturnType<typeof vi.fn>
    ).mockImplementation(async () => {
      ;(harness.webAffairService.getProjectSnapshot as ReturnType<typeof vi.fn>).mockReturnValue({
        success: true,
        data: { affairs: [runningAffair as never] },
      })
      return { success: true, data: runningAffair }
    })
    const policy = new ArticlePublishingBrowserPolicy(
      harness.webAffairService as never,
      async () => '11111111-1111-4111-8111-111111111111',
      harness.playwrightBridge as never,
      harness.browserTaskRuntime as never,
    )
    await expect(
      policy.inspectCurrentPage({
        conversationId: result.data.conversationId,
        agentRunId: result.data.agentRunId,
        trustedWorkspace: {
          kind: 'local',
          rootPath: '/workspace',
          workspaceKey: '/workspace',
        },
        articlePublishingPolicy: {
          origin: 'article-publishing',
          workspaceId: '11111111-1111-4111-8111-111111111111',
          affairId: harness.affairId,
          attemptId: result.data.attemptId,
          executionGeneration: 2,
          launchOperationId: 'launch-b',
        },
      }),
    ).resolves.toMatchObject({
      success: true,
      data: {
        draftId: '164148817',
        pageKind: 'editor',
        platformAccountId: 'csdn:test-user',
      },
    })
    expect(harness.webAffairService.reconcileArticlePublishingRuntime).not.toHaveBeenCalled()
    harness.service.dispose()
  })

  it('blocks the stale permit, rebinds a rebuilt WebContents, and re-verifies the draft before writes resume', async () => {
    const draftUrl = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
    const harness = createResumeHarness({ draftUrl, visibleUrl: 'https://mp.csdn.net/' })
    const result = await harness.service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
      '11111111-1111-4111-8111-111111111111',
    )
    expect(result.success).toBe(true)
    harness.emitPageRuntime({
      tabId: 'tab-a',
      browserViewRuntimeGeneration: 3,
      webContentsId: 21,
      playwrightConnectionGeneration: 4,
      playwrightPageBindingGeneration: 5,
    })

    await vi.waitFor(() =>
      expect(harness.webAffairService.rebindArticlePublishingBrowserRuntime).toHaveBeenCalledOnce(),
    )
    expect(harness.webAffairService.verifyArticlePublishingRecovery).toHaveBeenCalledOnce()
    expect(harness.browserTaskRuntime.updateCorrelation).toHaveBeenCalledWith(
      result.success ? result.data.browserTaskRunId : '',
      expect.objectContaining({
        browserViewRuntimeGeneration: 3,
        webContentsId: 21,
        playwrightConnectionGeneration: 4,
        playwrightPageBindingGeneration: 5,
      }),
    )
    expect(harness.webAffairService.rebindArticlePublishingBrowserRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        previousBrowserViewRuntimeGeneration: 2,
        previousWebContentsId: 20,
        browserViewRuntimeGeneration: 3,
        webContentsId: 21,
        previousPlaywrightConnectionGeneration: 3,
        previousPlaywrightPageBindingGeneration: 4,
        playwrightConnectionGeneration: 4,
        playwrightPageBindingGeneration: 5,
        recoveryVerification: expect.objectContaining({
          recoveryOperationId: 'recovery-b',
          draftId: '164148817',
        }),
      }),
    )
    expect(harness.draftRecoveryCoordinator.verifyExactDraftPage).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedDraftId: '164148817',
        expectedPlatformAccountId: 'csdn:test-user',
        expectedTitle: 'Article',
      }),
    )
    harness.service.dispose()
  })

  it('awaits an early Page rebind before the Agent can perform its first inspect', async () => {
    const harness = createResumeHarness({
      draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
      visibleUrl: 'https://mp.csdn.net/',
      emitPageBindingDuringBind: true,
    })

    const result = await harness.service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
      '11111111-1111-4111-8111-111111111111',
    )

    expect(result.success).toBe(true)
    expect(harness.webAffairService.rebindArticlePublishingBrowserRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        previousBrowserViewRuntimeGeneration: 2,
        previousPlaywrightPageBindingGeneration: 4,
        browserViewRuntimeGeneration: 3,
        webContentsId: 21,
        playwrightConnectionGeneration: 4,
        playwrightPageBindingGeneration: 5,
        recoveryVerification: expect.objectContaining({ draftId: '164148817' }),
      }),
    )
    expect(
      harness.webAffairService.rebindArticlePublishingBrowserRuntime.mock.invocationCallOrder[0],
    ).toBeLessThan(harness.firstInspectStarted.mock.invocationCallOrder[0])
    expect(harness.browserTaskRuntime.updateCorrelation).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        browserViewRuntimeGeneration: 3,
        webContentsId: 21,
        playwrightConnectionGeneration: 4,
        playwrightPageBindingGeneration: 5,
      }),
    )
    harness.service.dispose()
  })

  it('does not create an Agent when the exact draft cannot be proven from the draft list', async () => {
    const harness = createResumeHarness({
      draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
      visibleUrl: 'https://mp.csdn.net/',
      recoveryError: '当前登录账号的草稿列表没有找到原草稿 164148817',
    })

    const result = await harness.service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
      '11111111-1111-4111-8111-111111111111',
    )

    expect(result).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('没有找到原草稿') },
    })
    expect(harness.agentBridge.sendMessage).not.toHaveBeenCalled()
    expect(harness.webAffairService.verifyArticlePublishingRecovery).not.toHaveBeenCalled()
    expect(harness.browserTaskRuntime.releaseAccountRecoveryLease).toHaveBeenCalledWith(
      'recovery-lease-a',
    )
    expect(harness.webAffairService.reconcileArticlePublishingRuntime).toHaveBeenCalledOnce()
    harness.service.dispose()
  })

  it('restores the draft first and leaves an older unknown save for the resumed Agent to reconcile', async () => {
    const harness = createResumeHarness({
      draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
      visibleUrl: 'https://mp.csdn.net/',
      unresolvedSave: true,
    })

    const result = await harness.service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
      '11111111-1111-4111-8111-111111111111',
    )

    expect(result.success).toBe(true)
    expect(harness.draftRecoveryCoordinator.recoverExactDraft).toHaveBeenCalledOnce()
    expect(harness.agentBridge.sendMessage).toHaveBeenCalledOnce()
    harness.service.dispose()
  })

  it('does not start the Agent when the recovery write permit cannot be persisted', async () => {
    const harness = createResumeHarness({
      draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
      visibleUrl: 'https://mp.csdn.net/',
      verifyError: '事务文件不可写',
    })

    const result = await harness.service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
      '11111111-1111-4111-8111-111111111111',
    )

    expect(result).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('事务文件不可写') },
    })
    expect(harness.webAffairService.verifyArticlePublishingRecovery).toHaveBeenCalledOnce()
    expect(harness.agentBridge.sendMessage).not.toHaveBeenCalled()
    harness.service.dispose()
  })

  it('refuses to guess a new editor for a legacy partial Attempt without a draft anchor', async () => {
    const harness = createResumeHarness({ visibleUrl: 'https://editor.csdn.net/md/' })

    const result = await harness.service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
      '11111111-1111-4111-8111-111111111111',
    )

    expect(result).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('缺少原草稿编号或账号') },
    })
    expect(harness.browserManager.navigate).not.toHaveBeenCalled()
    expect(harness.agentBridge.sendMessage).not.toHaveBeenCalled()
    expect(harness.webAffairService.reconcileArticlePublishingRuntime).toHaveBeenCalledOnce()
    harness.service.dispose()
  })

  it('does not start an Agent for an anchored draft without the original platform account', async () => {
    const harness = createResumeHarness({
      draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
      visibleUrl: 'https://mp.csdn.net/',
      missingSnapshot: true,
    })
    const result = await harness.service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
      '11111111-1111-4111-8111-111111111111',
    )
    expect(result).toMatchObject({
      success: false,
      error: {
        message: expect.stringContaining('缺少原 CSDN 账号'),
      },
    })
    expect(harness.draftRecoveryCoordinator.recoverExactDraft).not.toHaveBeenCalled()
    expect(harness.agentBridge.sendMessage).not.toHaveBeenCalled()
    harness.service.dispose()
  })

  it('refuses to start while another article publishing Attempt owns Browser and Agent', async () => {
    const harness = createResumeHarness({
      draftUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
      visibleUrl: 'https://mp.csdn.net/',
    })
    const snapshot = harness.webAffairService.getProjectSnapshot()
    const otherAffair = structuredClone(snapshot.data.affairs[0])
    otherAffair.id = '77777777-7777-4777-8777-777777777777'
    otherAffair.title = '另一篇文章'
    otherAffair.articlePublishing.execution.status = 'running'
    harness.webAffairService.getProjectSnapshot.mockReturnValue({
      success: true,
      data: {
        affairs: [...snapshot.data.affairs, otherAffair],
      },
    })

    const result = await harness.service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
      '11111111-1111-4111-8111-111111111111',
    )

    expect(result).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('另一条文章发布任务正在占用 Browser/Agent') },
    })
    expect(harness.webAffairService.acquireArticlePublishingAttempt).toHaveBeenCalledOnce()
    expect(harness.agentBridge.sendMessage).not.toHaveBeenCalled()
    harness.service.dispose()
  })

  it('freezes a healthy-but-stalled runtime before safely interrupting it without human handoff', async () => {
    vi.useFakeTimers()
    try {
      const now = new Date('2026-08-30T12:00:00.000Z')
      vi.setSystemTime(now)
      const attempt = {
        id: '44444444-4444-4444-8444-444444444444',
        status: 'running-ai',
        executionGeneration: 1,
        launchOperationId: 'launch-a',
      }
      const affair = {
        id: '33333333-3333-4333-8333-333333333333',
        attempts: [attempt],
        articlePublishing: {
          execution: {
            status: 'running',
            currentAttemptId: attempt.id,
            currentGeneration: 1,
            currentLaunchOperationId: 'launch-a',
            runtimeCheck: undefined as { suspectedAt: string } | undefined,
          },
        },
      }
      const reconcileArticlePublishingRuntime = vi.fn(async () => ({
        success: true,
        data: affair,
      }))
      const webAffairService = {
        recordArticlePublishingPlanResults: vi.fn().mockResolvedValue({ success: true, data: {} }),
        getProjectSnapshot: vi.fn(() => ({ success: true, data: { affairs: [affair] } })),
        reconcileArticlePublishingRuntime,
      }
      const runtime = createActiveRuntime(now.getTime() - 10 * 60_000 - 1)
      const service = new ArticlePublishingService(
        {} as never,
        webAffairService as never,
        async (path) => path,
        healthyRuntimeDependencies(),
      )

      await (service as never as { probeRuntime(value: unknown): Promise<void> }).probeRuntime(
        runtime,
      )
      expect(reconcileArticlePublishingRuntime).toHaveBeenLastCalledWith(
        expect.objectContaining({
          source: 'lease-expired',
          observedStatus: 'owner-alive',
          reasonCode: 'PROGRESS_LEASE_EXPIRED',
        }),
      )

      affair.attempts[0].status = 'checking-runtime'
      affair.articlePublishing.execution.status = 'checking-runtime'
      affair.articlePublishing.execution.runtimeCheck = {
        suspectedAt: new Date(now.getTime() - 60_001).toISOString(),
      }
      await (service as never as { probeRuntime(value: unknown): Promise<void> }).probeRuntime(
        runtime,
      )
      expect(reconcileArticlePublishingRuntime).toHaveBeenLastCalledWith(
        expect.objectContaining({
          source: 'lease-expired',
          observedStatus: 'owner-alive-no-progress',
          reasonCode: 'NO_VERIFIABLE_PROGRESS',
        }),
      )
      service.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('moves a missing exact owner identity through checking-runtime to interrupted', async () => {
    vi.useFakeTimers()
    try {
      const now = new Date('2026-08-30T12:00:00.000Z')
      vi.setSystemTime(now)
      const attempt = {
        id: '44444444-4444-4444-8444-444444444444',
        status: 'running-ai',
        executionGeneration: 1,
        launchOperationId: 'launch-a',
      }
      const affair = {
        id: '33333333-3333-4333-8333-333333333333',
        attempts: [attempt],
        articlePublishing: {
          execution: {
            status: 'running',
            currentAttemptId: attempt.id,
            currentGeneration: 1,
            currentLaunchOperationId: 'launch-a',
            runtimeCheck: undefined as { suspectedAt: string } | undefined,
          },
        },
      }
      const reconcileArticlePublishingRuntime = vi.fn(async () => ({
        success: true,
        data: affair,
      }))
      const webAffairService = {
        recordArticlePublishingPlanResults: vi.fn().mockResolvedValue({ success: true, data: {} }),
        getProjectSnapshot: vi.fn(() => ({ success: true, data: { affairs: [affair] } })),
        reconcileArticlePublishingRuntime,
      }
      const dependencies = healthyRuntimeDependencies()
      dependencies.getBrowserTaskRuntime = () => ({ getTask: vi.fn(() => null) }) as never
      const runtime = createActiveRuntime(now.getTime())
      const service = new ArticlePublishingService(
        {} as never,
        webAffairService as never,
        async (path) => path,
        dependencies,
      )

      await (service as never as { probeRuntime(value: unknown): Promise<void> }).probeRuntime(
        runtime,
      )
      expect(reconcileArticlePublishingRuntime).toHaveBeenLastCalledWith(
        expect.objectContaining({
          observedStatus: 'owner-lost',
          reasonCode: 'RUNTIME_OWNER_LOST',
        }),
      )

      affair.attempts[0].status = 'checking-runtime'
      affair.articlePublishing.execution.status = 'checking-runtime'
      affair.articlePublishing.execution.runtimeCheck = {
        suspectedAt: new Date(now.getTime() - 60_001).toISOString(),
      }
      await (service as never as { probeRuntime(value: unknown): Promise<void> }).probeRuntime(
        runtime,
      )
      expect(reconcileArticlePublishingRuntime).toHaveBeenLastCalledWith(
        expect.objectContaining({
          observedStatus: 'owner-lost',
          reasonCode: 'RUNTIME_ORPHAN_CONFIRMED',
        }),
      )
      service.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets an explicit runtime check unlock a confirmed orphan immediately', async () => {
    const runtime = createActiveRuntime(Date.now())
    const attempt = {
      id: runtime.attemptId,
      status: 'running-ai',
      executionGeneration: runtime.executionGeneration,
      launchOperationId: runtime.launchOperationId,
    }
    const affair = {
      id: runtime.affairId,
      attempts: [attempt],
      articlePublishing: {
        execution: {
          status: 'running',
          currentAttemptId: runtime.attemptId,
          currentGeneration: runtime.executionGeneration,
          currentLaunchOperationId: runtime.launchOperationId,
        },
      },
    }
    const reconcileArticlePublishingRuntime = vi.fn(async (input: { observedStatus?: string }) => {
      if (input.observedStatus === 'owner-lost') {
        attempt.status = 'interrupted'
        affair.articlePublishing.execution.status = 'interrupted'
      }
      return { success: true, data: affair }
    })
    const dependencies = healthyRuntimeDependencies()
    dependencies.getBrowserTaskRuntime = () => ({ getTask: vi.fn(() => null) }) as never
    const service = new ArticlePublishingService(
      {} as never,
      {
        recordArticlePublishingPlanResults: vi.fn().mockResolvedValue({ success: true, data: {} }),
        getProjectSnapshot: vi.fn(() => ({ success: true, data: { affairs: [affair] } })),
        reconcileArticlePublishingRuntime,
      } as never,
      async (path) => path,
      dependencies,
    )
    ;(
      service as never as { activeRuntimes: Map<string, ReturnType<typeof createActiveRuntime>> }
    ).activeRuntimes.set(runtime.attemptId, runtime)

    const result = await service.checkRuntime(
      {
        workspaceRef: WORKSPACE_REF,
        affairId: runtime.affairId,
        attemptId: runtime.attemptId,
        executionGeneration: runtime.executionGeneration,
        launchOperationId: runtime.launchOperationId,
      },
      runtime.workspaceId,
    )

    expect(result).toMatchObject({
      success: true,
      data: { articlePublishing: { execution: { status: 'interrupted' } } },
    })
    expect(reconcileArticlePublishingRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'user-check',
        observedStatus: 'owner-lost',
        reasonCode: 'RUNTIME_ORPHAN_CONFIRMED',
      }),
    )
    service.dispose()
  })

  it('allows only one bounded continuation for a healthy runtime generation', async () => {
    const runtime = createActiveRuntime(Date.now())
    const attempt = {
      id: runtime.attemptId,
      executionGeneration: runtime.executionGeneration,
      launchOperationId: runtime.launchOperationId,
    }
    const affair = {
      id: runtime.affairId,
      attempts: [attempt],
      articlePublishing: {
        execution: {
          status: 'checking-runtime',
          currentAttemptId: runtime.attemptId,
          currentGeneration: runtime.executionGeneration,
          currentLaunchOperationId: runtime.launchOperationId,
        },
      },
    }
    const reconcileArticlePublishingRuntime = vi.fn(async () => ({
      success: true,
      data: affair,
    }))
    const service = new ArticlePublishingService(
      {} as never,
      {
        recordArticlePublishingPlanResults: vi.fn().mockResolvedValue({ success: true, data: {} }),
        getProjectSnapshot: vi.fn(() => ({ success: true, data: { affairs: [affair] } })),
        reconcileArticlePublishingRuntime,
      } as never,
      async (path) => path,
      healthyRuntimeDependencies(),
    )
    ;(
      service as never as { activeRuntimes: Map<string, ReturnType<typeof createActiveRuntime>> }
    ).activeRuntimes.set(runtime.attemptId, runtime)
    const input = {
      workspaceRef: WORKSPACE_REF,
      affairId: runtime.affairId,
      attemptId: runtime.attemptId,
      executionGeneration: runtime.executionGeneration,
      launchOperationId: runtime.launchOperationId,
    }

    const results = await Promise.all([
      service.continueRuntime(input, runtime.workspaceId),
      service.continueRuntime(input, runtime.workspaceId),
    ])
    expect(results.filter((result) => result.success)).toHaveLength(1)
    expect(results.filter((result) => !result.success)).toEqual([
      expect.objectContaining({
        success: false,
        error: expect.objectContaining({ message: expect.stringContaining('已经使用过一次') }),
      }),
    ])
    expect(reconcileArticlePublishingRuntime).toHaveBeenCalledOnce()
    service.dispose()
  })

  it('creates a task after re-inspecting only the Markdown source fields', async () => {
    const markdown = '# 可执行文章\n\n摘要。'
    const fileService = {
      readTextDocument: vi.fn(async () => ({
        path: '/workspace/article.md',
        content: markdown,
        size: Buffer.byteLength(markdown),
        modifiedAt: 123,
      })),
    }
    const webAffairService = {
      createArticlePublishingAffair: vi.fn(async (input) => ({
        success: true,
        data: { id: '33333333-3333-4333-8333-333333333333', input },
      })),
    }
    const service = new ArticlePublishingService(
      fileService as never,
      webAffairService as never,
      async (path) => path,
    )

    const result = await service.createTask(
      {
        workspaceRef: WORKSPACE_REF,
        markdownPath: '/workspace/article.md',
        accountId: '22222222-2222-4222-8222-222222222222',
        fields: {
          title: '可执行文章',
          summary: '摘要。',
          tags: ['Electron'],
          category: '',
        },
      },
      '11111111-1111-4111-8111-111111111111',
    )

    expect(result.success).toBe(true)
    expect(webAffairService.createArticlePublishingAffair).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: '22222222-2222-4222-8222-222222222222',
        preview: expect.objectContaining({ title: '可执行文章', blockers: [] }),
      }),
      '11111111-1111-4111-8111-111111111111',
    )
  })

  it('extracts title and deduplicates inline, reference and HTML image occurrences by source path', async () => {
    const markdown = [
      '---',
      'title: 可恢复文章',
      '---',
      '',
      '第一段摘要。',
      '',
      '![图一](./assets/a.png)',
      '![重复图][same]',
      '<img src="./assets/b.webp" alt="图二" width="160">',
      '',
      '[same]: ./assets/a.png',
    ].join('\n')
    const files: Record<string, { content: string; size: number }> = {
      '/workspace/assets/a.png': { content: Buffer.from('same').toString('base64'), size: 4 },
      '/workspace/assets/b.webp': { content: Buffer.from('other').toString('base64'), size: 5 },
    }
    const fileService = {
      readTextDocument: vi.fn(async () => ({
        path: '/workspace/article.md',
        content: markdown,
        size: Buffer.byteLength(markdown),
        modifiedAt: 123,
      })),
      stat: vi.fn(async (path: string) => ({
        path,
        name: path.split('/').pop(),
        type: 'file',
        size: files[path].size,
        modifiedAt: 123,
        createdAt: 123,
      })),
      readFile: vi.fn(async (path: string) => ({
        content: files[path].content,
        encoding: 'base64',
      })),
    }
    const service = new ArticlePublishingService(
      fileService as never,
      {} as never,
      async (path) => path,
    )

    const result = await service.inspectSource({
      workspaceRef: WORKSPACE_REF,
      markdownPath: '/workspace/article.md',
    })

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.title).toBe('可恢复文章')
    expect(result.data.summary).toBe('第一段摘要。')
    expect(result.data.assets).toHaveLength(2)
    expect(
      result.data.assets.find((asset) => asset.displayPath === 'assets/a.png')?.occurrences,
    ).toHaveLength(2)
    expect(
      result.data.assets.find((asset) => asset.displayPath === 'assets/b.webp')?.occurrences,
    ).toHaveLength(1)
    expect(
      result.data.assets.find((asset) => asset.displayPath === 'assets/b.webp')?.occurrences[0].alt,
    ).toBe('图二')
    expect(result.data.blockers).toEqual([])
  })

  it('blocks missing and unsupported local images before opening a webpage', async () => {
    const markdown = '# Bad\n\n![svg](./bad.svg)\n\n![missing](./missing.png)'
    const fileService = {
      readTextDocument: vi.fn(async () => ({
        path: '/workspace/article.md',
        content: markdown,
        size: Buffer.byteLength(markdown),
        modifiedAt: 123,
      })),
      stat: vi.fn(async () => {
        throw new Error('ENOENT')
      }),
      readFile: vi.fn(async () => {
        throw new Error('ENOENT')
      }),
    }
    const service = new ArticlePublishingService(
      fileService as never,
      {} as never,
      async (path) => path,
    )
    const result = await service.inspectSource({
      workspaceRef: WORKSPACE_REF,
      markdownPath: '/workspace/article.md',
    })

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.blockers).toEqual(
      expect.arrayContaining([
        expect.stringContaining('不支持的图片格式'),
        expect.stringContaining('图片不可用'),
      ]),
    )
  })

  it('does not register an active runtime when dispose() runs while bindArticlePublishingRuntime is in flight', async () => {
    const draftUrl = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
    const harness = createResumeHarness({
      draftUrl,
      visibleUrl: 'https://mp.csdn.net/',
    })
    const originalBind = harness.webAffairService.bindArticlePublishingRuntime
    harness.webAffairService.bindArticlePublishingRuntime = vi.fn(async (...args: unknown[]) => {
      const bound = await originalBind(...args)
      // Simulate service disposal arriving while bindArticlePublishingRuntime is in flight.
      harness.service.dispose()
      return bound
    })

    const result = await harness.service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
      '11111111-1111-4111-8111-111111111111',
    )

    expect(result.success).toBe(false)
    expect(harness.service.hasActiveRuntimes()).toBe(false)
    expect(harness.browserTaskRuntime.cancelTask).toHaveBeenCalled()
    expect(harness.agentBridge.abort).toHaveBeenCalled()
  })

  it('does not launch runtime or install observers when dispose() runs while acquireArticlePublishingAttempt is in flight', async () => {
    const draftUrl = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
    const harness = createResumeHarness({
      draftUrl,
      visibleUrl: 'https://mp.csdn.net/',
    })
    const originalAcquire = harness.webAffairService.acquireArticlePublishingAttempt
    harness.webAffairService.acquireArticlePublishingAttempt = vi.fn(async () => {
      const acquired = await originalAcquire()
      harness.service.dispose()
      return acquired
    })

    const result = await harness.service.startTask(
      { workspaceRef: WORKSPACE_REF, affairId: harness.affairId },
      '11111111-1111-4111-8111-111111111111',
    )

    expect(result.success).toBe(false)
    expect(harness.service.hasActiveRuntimes()).toBe(false)
    expect(harness.agentBridge.sendMessage).not.toHaveBeenCalled()
  })
})

function createResumeHarness(options: {
  toutiao?: boolean
  registry?: PublishingAdapterRegistry
  draftUrl?: string
  visibleUrl: string
  publicationStatus?: 'dispatched' | 'verifying' | 'result-unknown'
  recoveryError?: string
  unresolvedSave?: boolean
  verifyError?: string
  missingSnapshot?: boolean
  changePageBindingBeforeRunPrepared?: boolean
  emitPageBindingDuringBind?: boolean
}) {
  const affairId = '33333333-3333-4333-8333-333333333333'
  const attemptId = '44444444-4444-4444-8444-444444444444'
  const browserTaskRunId = '55555555-5555-4555-8555-555555555555'
  const nodeId = '66666666-6666-4666-8666-666666666666'
  const accountId = '22222222-2222-4222-8222-222222222222'
  const resumedAttempt = {
    id: attemptId,
    status: 'preparing',
    executionGeneration: 2,
    launchOperationId: 'launch-b',
    profileId: 'profile-a',
    accountId,
    nodeId,
    entryUrl: 'https://editor.csdn.net/md/',
  }
  const articlePublishing = {
    adapterId: 'csdn',
    adapterVersion: 1,
    accountId,
    source: {
      markdownPath: '/workspace/article.md',
      modifiedAt: 123,
      size: 9,
    },
    fields: {
      title: 'Article',
      summary: '',
      tags: [],
      category: '',
    },
    assets: [],
    checkpoints: [
      {
        stepId: 'upload-assets',
        label: '上传图片',
        status: 'needs-reconcile',
      },
    ],
    sideEffects: options.unresolvedSave
      ? [
          {
            attemptId,
            executionGeneration: 1,
            kind: 'save-draft',
            status: 'result-unknown',
          },
        ]
      : [{ kind: 'save-draft', status: 'verified' }],
    execution: {
      status: 'preparing',
      currentAttemptId: attemptId,
      currentGeneration: 2,
      currentLaunchOperationId: 'launch-b',
      currentStepId: 'upload-assets',
    },
    draft: options.draftUrl
      ? {
          platformDraftId: '164148817',
          url: options.draftUrl,
          ...(options.missingSnapshot ? {} : { platformAccountId: 'csdn:test-user' }),
          normalizedTitle: 'Article',
          recovery: {
            operationId: 'recovery-b',
            executionGeneration: 2,
            status: 'locating',
            expectedDraftId: '164148817',
            expectedTitle: 'Article',
            startedAt: '2026-09-01T00:00:00.000Z',
          },
        }
      : undefined,
    publication: { status: options.publicationStatus ?? 'not-started' },
  }
  if (options.toutiao) {
    articlePublishing.adapterId = 'toutiao'
    articlePublishing.draft!.platformAccountId = '123456789'
  }
  const resumedAffair = {
    id: affairId,
    updatedAt: '2026-09-01T00:00:00.000Z',
    kind: 'article-publishing',
    title: 'Article',
    flow: { nodes: [{ id: nodeId }] },
    attempts: [resumedAttempt],
    articlePublishing,
  }
  const interruptedAffair = {
    ...resumedAffair,
    attempts: [
      {
        ...resumedAttempt,
        status: 'interrupted',
        executionGeneration: 1,
        launchOperationId: 'launch-a',
        tabId: 'original-editor-tab',
      },
    ],
    articlePublishing: {
      ...articlePublishing,
      execution: {
        ...articlePublishing.execution,
        status: 'interrupted',
        currentGeneration: 1,
        currentLaunchOperationId: 'launch-a',
      },
    },
  }
  let currentSnapshotAffair: typeof resumedAffair | typeof interruptedAffair = interruptedAffair
  const fileService = {
    readTextDocument: vi.fn(async () => ({
      path: '/workspace/article.md',
      content: '# Article',
      size: 9,
      modifiedAt: 123,
    })),
  }
  const webAffairService = {
    recordArticlePublishingPlanResults: vi.fn().mockResolvedValue({ success: true, data: {} }),
    getProjectSnapshot: vi.fn(() => ({
      success: true,
      data: { affairs: [currentSnapshotAffair] },
    })),
    acquireArticlePublishingAttempt: vi.fn(async () => {
      const current = webAffairService.getProjectSnapshot()
      const conflict = current.data.affairs.find(
        (candidate) =>
          candidate.id !== affairId &&
          ['preparing', 'running', 'checking-runtime', 'waiting-human'].includes(
            candidate.articlePublishing?.execution.status ?? '',
          ),
      )
      if (conflict) {
        return {
          success: false,
          error: {
            code: 'INVALID_INPUT',
            message: `另一条文章发布任务正在占用 Browser/Agent：${conflict.title}；请先完成或终止它`,
          },
        }
      }
      currentSnapshotAffair = resumedAffair
      return { success: true, data: resumedAffair }
    }),
    recordArticlePublishingDraftAnchor: vi.fn(async () => ({
      success: true,
      data: resumedAffair,
    })),
    verifyArticlePublishingRecovery: vi.fn(async () =>
      options.verifyError
        ? {
            success: false,
            error: { code: 'STORAGE_UNAVAILABLE', message: options.verifyError },
          }
        : { success: true, data: resumedAffair },
    ),
    bindArticlePublishingRuntime: vi.fn(async (...args: unknown[]) => {
      const runtimeBindings = args[4] as unknown[]
      currentSnapshotAffair = {
        ...resumedAffair,
        attempts: [
          {
            ...resumedAttempt,
            status: 'running-ai',
            browserTaskRunId,
            tabId: 'tab-a',
            runtimeBindings,
          },
        ],
        articlePublishing: {
          ...articlePublishing,
          execution: { ...articlePublishing.execution, status: 'running' },
        },
      } as unknown as typeof resumedAffair
      if (options.emitPageBindingDuringBind) {
        viewIdentity = { browserViewRuntimeGeneration: 3, webContentsId: 21 }
        pageBinding = { generation: 5, connectionGeneration: 4, webContentsId: 21 }
        pageRuntimeBound?.({
          tabId: 'tab-a',
          browserViewRuntimeGeneration: 3,
          webContentsId: 21,
          playwrightConnectionGeneration: 4,
          playwrightPageBindingGeneration: 5,
        })
      }
      return { success: true, data: resumedAffair }
    }),
    rebindArticlePublishingBrowserRuntime: vi.fn(async () => ({
      success: true,
      data: resumedAffair,
    })),
    reconcileArticlePublishingRuntime: vi.fn(async () => ({
      success: true,
      data: resumedAffair,
    })),
    startArticlePublishingFirstInspect: vi.fn(async () => ({ success: true, data: resumedAffair })),
    completeArticlePublishingFirstInspect: vi.fn(async () => ({
      success: true,
      data: resumedAffair,
    })),
    failArticlePublishingCurrentOperation: vi.fn(async () => ({
      success: true,
      data: resumedAffair,
    })),
  }
  const browserTask = {
    id: browserTaskRunId,
    tabId: 'tab-a',
    status: 'running',
    correlation: {
      workspaceKey: '/workspace',
      conversationId: `article-publishing-${affairId}`,
      agentRunId: 'run-launch-b',
      profileId: 'profile-a',
      accountId,
    } as Record<string, unknown>,
  }
  let pageRuntimeBound: ((identity: Record<string, number | string>) => void) | undefined
  let pageBinding = {
    generation: 4,
    connectionGeneration: 3,
    webContentsId: 20,
  }
  let viewIdentity = {
    browserViewRuntimeGeneration: 2,
    webContentsId: 20,
  }
  const agentBridge = {
    abort: vi.fn(async (): Promise<void> => undefined),
    onRuntimeEvent: vi.fn(() => () => undefined),
    getRuntimeIdentity: vi.fn(() => ({
      agentRuntimeBindingKey: 'agent-binding-a',
      agentRuntimeEpoch: 1,
    })),
    sendMessage: vi.fn(async (_message, conversationId, context) => {
      if (options.changePageBindingBeforeRunPrepared) {
        pageBinding = {
          generation: 5,
          connectionGeneration: 4,
          webContentsId: 20,
        }
        pageRuntimeBound?.({
          tabId: 'tab-a',
          browserViewRuntimeGeneration: 2,
          webContentsId: 20,
          playwrightConnectionGeneration: 4,
          playwrightPageBindingGeneration: 5,
        })
      }
      await context?.onRunPrepared?.({
        conversationId,
        runId: 'run-launch-b',
        browserTaskRunId,
      })
      firstInspectStarted()
      return { runId: 'run-launch-b' }
    }),
    getActiveBrowserTask: vi.fn(() => browserTask),
    getRunStatus: vi.fn(() => ({ status: 'running' })),
  }
  const firstInspectStarted = vi.fn()
  let currentUrl = options.visibleUrl
  const browserManager = {
    waitForAccountView: vi.fn(async () => 'tab-a'),
    isViewVisible: vi.fn(() => true),
    getCurrentURL: vi.fn(() => currentUrl),
    navigate: vi.fn(async (_tabId: string, url: string) => {
      currentUrl = url
    }),
    ensurePlaywrightPage: vi.fn(async () => undefined),
    onPageRuntimeBound: vi.fn((callback) => {
      pageRuntimeBound = callback
      return () => undefined
    }),
    getViewRuntimeIdentity: vi.fn(() => viewIdentity),
  }
  const browserTaskRuntime = {
    cancelTask: vi.fn(),
    acquireAccountRecoveryLease: vi.fn((input: Record<string, unknown>) => ({
      ...input,
      id: 'recovery-lease-a',
      acquiredAt: Date.now(),
    })),
    releaseAccountRecoveryLease: vi.fn(() => false),
    transferAccountRecoveryLeaseToTask: vi.fn(
      (_leaseId: string, _taskRunId: string, patch: Record<string, unknown>) => {
        Object.assign(browserTask.correlation, patch)
        return browserTask
      },
    ),
    updateCorrelation: vi.fn((_taskRunId: string, patch: Record<string, unknown>) => {
      Object.assign(browserTask.correlation, patch)
      return browserTask
    }),
    onTaskChanged: vi.fn(() => () => undefined),
    onActionLogChanged: vi.fn(() => () => undefined),
    getTask: vi.fn(() => browserTask),
    getActiveTaskForConversation: vi.fn(() => browserTask),
  }
  const page = {
    isClosed: () => false,
    url: () => currentUrl,
    evaluate: vi.fn(async () => ({
      url: currentUrl,
      pageKind: 'editor',
      accountHrefCandidates: ['https://blog.csdn.net/test-user'],
      bodySelector: '#editor',
      bodyTextLength: 9,
      imageEnumerationComplete: true,
      images: [],
      titleSelector: '#title',
      titleValue: 'Article',
      selectors: { body: '#editor', title: '#title' },
      saveStatusTexts: ['草稿已保存'],
      publishedLinks: [],
    })),
  }
  const playwrightBridge = {
    ensureConnected: vi.fn(async () => undefined),
    switchToPage: vi.fn(async () => undefined),
    getConnectionGeneration: vi.fn(() => pageBinding.connectionGeneration),
    getPageBindingIdentity: vi.fn(() => pageBinding),
    getPageById: vi.fn(() => page),
    isConnected: vi.fn(() => true),
  }
  const draftRecoveryCoordinator = {
    recoverExactPublication: vi.fn(async (_input: unknown) => {
      throw new Error('公开结果暂不可核验')
    }),
    recoverExactDraft: vi.fn(async (input) => {
      if (options.recoveryError) throw new Error(options.recoveryError)
      await input.navigate('https://mp.csdn.net/mp_blog/manage/article')
      await input.navigate(options.draftUrl!)
      return {
        draftId: '164148817',
        url: options.draftUrl!,
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        observedAt: '2026-09-01T00:00:01.000Z',
      }
    }),
    verifyExactDraftPage: vi.fn(async () => ({
      draftId: '164148817',
      url: options.draftUrl!,
      platformAccountId: 'csdn:test-user',
      normalizedTitle: 'Article',
      observedAt: '2026-09-01T00:00:02.000Z',
    })),
  }
  const confirmSubmission = vi.fn(async () => true)
  const service = new ArticlePublishingService(
    fileService as never,
    webAffairService as never,
    async (path) => path,
    {
      confirmSubmission,
      getAgentBridge: () => agentBridge as never,
      getBrowserManager: () => browserManager as never,
      getBrowserTaskRuntime: () => browserTaskRuntime as never,
      getPlaywrightBridge: () => playwrightBridge as never,
    },
    draftRecoveryCoordinator as never,
    new PublishingAdapter(options.registry),
  )
  const emitPageRuntime = (identity: {
    tabId: string
    browserViewRuntimeGeneration: number
    webContentsId: number
    playwrightConnectionGeneration: number
    playwrightPageBindingGeneration: number
  }): void => {
    viewIdentity = {
      browserViewRuntimeGeneration: identity.browserViewRuntimeGeneration,
      webContentsId: identity.webContentsId,
    }
    pageBinding = {
      generation: identity.playwrightPageBindingGeneration,
      connectionGeneration: identity.playwrightConnectionGeneration,
      webContentsId: identity.webContentsId,
    }
    pageRuntimeBound?.(identity)
  }
  return {
    affairId,
    confirmSubmission,
    service,
    browserManager,
    agentBridge,
    browserTaskRuntime,
    webAffairService,
    draftRecoveryCoordinator,
    playwrightBridge,
    firstInspectStarted,
    emitPageRuntime,
  }
}

function createActiveRuntime(lastProgressAt: number) {
  return {
    workspaceId: '11111111-1111-4111-8111-111111111111',
    affairId: '33333333-3333-4333-8333-333333333333',
    attemptId: '44444444-4444-4444-8444-444444444444',
    executionGeneration: 1,
    launchOperationId: 'launch-a',
    conversationId: 'conversation-a',
    agentRunId: 'run-a',
    agentRuntimeBindingKey: 'agent-binding-a',
    agentRuntimeEpoch: 7,
    browserTaskRunId: '55555555-5555-4555-8555-555555555555',
    tabId: 'tab-a',
    browserViewRuntimeGeneration: 2,
    webContentsId: 20,
    playwrightConnectionGeneration: 3,
    playwrightPageBindingGeneration: 4,
    lastOwnerAt: Date.now(),
    lastProgressAt,
    continuationUsed: false,
  }
}

function healthyRuntimeDependencies() {
  return {
    getAgentBridge: () =>
      ({
        getRunStatus: vi.fn(() => ({ status: 'running' })),
        getRuntimeIdentity: vi.fn(() => ({
          agentRuntimeEpoch: 7,
          agentRuntimeBindingKey: 'agent-binding-a',
        })),
      }) as never,
    getBrowserManager: () =>
      ({
        getViewRuntimeIdentity: vi.fn(() => ({
          browserViewRuntimeGeneration: 2,
          webContentsId: 20,
        })),
      }) as never,
    getBrowserTaskRuntime: () =>
      ({
        getTask: vi.fn(() => ({
          status: 'running',
          correlation: {
            affairExecutionGeneration: 1,
            affairLaunchOperationId: 'launch-a',
          },
        })),
      }) as never,
    getPlaywrightBridge: () =>
      ({
        getPageBindingIdentity: vi.fn(() => ({ generation: 4, webContentsId: 20 })),
        isConnected: vi.fn(() => true),
        getConnectionGeneration: vi.fn(() => 3),
      }) as never,
  }
}
