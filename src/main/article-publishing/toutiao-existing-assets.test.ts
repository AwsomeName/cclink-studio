import { BrowserTaskRuntime } from '../browser/browser-task-runtime'
import { describe, expect, it, vi } from 'vitest'
import { ArticlePublishingService } from './article-publishing-service'
import { PublishingAdapter } from './publishing-adapter'

const affairId = '33333333-3333-4333-8333-333333333333'
const assetIds = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']
const urls = ['a', 'b'].map(
  (c) => `https://p3-sign.toutiaoimg.com/tos-cn-i-ezhpy3drpa/${c.repeat(32)}`,
)
const draftUrl = 'https://mp.toutiao.com/profile_v4/weitoutiao/publish?draft_id=123'

describe('manual Toutiao original-image correspondence', () => {
  it.each(['valid', 'count', 'duplicate', 'order', 'running', 'unsaved', 'stale'] as const)(
    'only accepts the explicitly selected gallery position with current saved evidence: %s',
    async (mode) => {
      const state = {
        adapterId: 'toutiao',
        accountId: 'account',
        fields: { title: 'Article' },
        execution: {
          currentAttemptId: 'attempt',
          currentGeneration: 7,
          status: mode === 'running' ? 'running' : 'waiting-human',
        },
        draft: {
          platformDraftId: '123',
          platformAccountId: 'uid',
          recovery: { status: 'verified' },
        },
        assets: assetIds.map((id, index) => ({
          id,
          kind: 'local',
          sourcePath: `/workspace/${index}.png`,
          status: 'pending',
          uploadAttempts: [],
          occurrences: [{}],
          ...(mode === 'order' && index === 0 ? { platformUrl: urls[1] } : {}),
        })),
      }
      const affair = {
        id: affairId,
        articlePublishing: state,
        attempts: [{ id: 'attempt', tabId: 'tab', profileId: 'profile' }],
      }
      const resolved = vi.fn(async (_id, _asset, _resolution, _workspace, observation) => ({
        success: observation.isCurrent(),
      }))
      const web = {
        getProjectSnapshot: () => ({ success: true, data: { affairs: [affair] } }),
        resolveArticlePublishingAsset: resolved,
      }
      const page = { url: () => draftUrl }
      const manager = {
        isViewVisible: () => true,
        getViewProfileId: () => 'profile',
        getViewAccountId: () => 'account',
        getViewWorkspaceKey: () => '/workspace',
      }
      const images = (
        mode === 'count' ? urls.slice(0, 1) : mode === 'duplicate' ? [urls[0], urls[0]] : urls
      ).map((src) => ({ src, loaded: true }))
      const probe = vi.spyOn(PublishingAdapter.prototype, 'probe').mockResolvedValue({
        draftId: '123',
        platformAccountId: 'uid',
        title: { value: 'Article' },
        url: draftUrl,
        saveState: mode === 'unsaved' ? 'unknown' : 'saved',
        editor: { images, imageEnumerationComplete: true },
      } as never)
      let reads = 0
      const generation = vi
        .spyOn(PublishingAdapter.prototype, 'documentGeneration')
        .mockImplementation(() => (mode === 'stale' ? ++reads : 1))
      const service = new ArticlePublishingService({} as never, web as never, undefined, {
        getBrowserManager: () => manager,
        getPlaywrightBridge: () => ({ getPageById: () => page }),
      } as never)
      try {
        const result = await service.resolveAsset(
          {
            workspaceRef: { kind: 'local', path: '/workspace' },
            affairId,
            assetId: assetIds[1],
            resolution: 'present',
          },
          'workspace',
        )
        expect(result.success).toBe(mode === 'valid')
        if (mode === 'valid')
          expect(resolved).toHaveBeenCalledWith(
            affairId,
            assetIds[1],
            'present',
            'workspace',
            expect.objectContaining({ platformUrl: urls[1] }),
            undefined,
          )
        else if (mode !== 'stale') expect(resolved).not.toHaveBeenCalled()
      } finally {
        probe.mockRestore()
        generation.mockRestore()
        service.dispose()
      }
    },
  )
})

describe('read-only image review after an interrupted handshake', () => {
  it.each(['fresh', 'other-view', 'old-binding', 'reload', 'replaced', 'wrong-draft'] as const)(
    'requires a fresh complete observation on the original view: %s',
    async (mode) => {
      const runtime = {
        tabId: 'original',
        webContentsId: 10,
        browserViewRuntimeGeneration: 2,
        playwrightConnectionGeneration: 4,
        playwrightPageBindingGeneration: 4,
      }
      const attempt = {
        id: 'attempt',
        accountId: 'account',
        profileId: 'profile',
        executionGeneration: 7,
        launchOperationId: 'launch',
      }
      const state = {
        adapterId: 'toutiao',
        accountId: attempt.accountId,
        fields: { title: 'Article' },
        execution: {
          currentAttemptId: attempt.id,
          currentGeneration: 7,
          status: 'interrupted',
          currentLaunchOperationId: 'launch',
          currentStepId: 'upload-assets',
        },
        executionProtocol: {
          current: {
            definitionId: 'runtime.prepare-first-inspect',
            status: 'interrupted',
            attemptId: attempt.id,
            executionGeneration: 7,
            launchOperationId: 'launch',
            runtime,
            revision: 2,
            operationRunId: 'inspect',
          },
        },
        draft: {
          platformDraftId: '123',
          platformAccountId: 'uid',
          recovery: { status: 'verified', executionGeneration: 7 },
        },
        publication: { status: 'not-started' },
        assets: [{ id: assetIds[0], status: 'reconciling' }],
      }
      const tasks = new BrowserTaskRuntime({ isDestroyed: () => true } as never)
      const page = { url: () => draftUrl }
      const view = {
        ...runtime,
        webContentsId: mode === 'other-view' ? 11 : 10,
        documentGeneration: 2,
      }
      let signal: AbortSignal | undefined
      let generation = mode === 'old-binding' ? 4 : 5
      const manager = {
        isViewVisible: () => true,
        getViewAccountId: () => attempt.accountId,
        getViewProfileId: () => attempt.profileId,
        getViewWorkspaceKey: () => '/workspace',
        getCurrentURL: () => draftUrl,
        getViewRuntimeIdentity: () => ({ ...view }),
        acquirePlaywrightView: vi.fn(
          async (grant: { signal: AbortSignal; isCurrent: () => boolean }) => {
            expect(grant.isCurrent()).toBe(true)
            signal = grant.signal
            return page
          },
        ),
      }
      const bridge = {
        onDemand: true,
        getGrantedViewBinding: (tabId: string, token?: AbortSignal) =>
          tabId === runtime.tabId && token && signal === token && !signal.aborted
            ? { page, generation, connectionGeneration: generation, webContentsId: 10 }
            : null,
      }
      const web = {
        getProjectSnapshot: () => ({
          success: true,
          data: { affairs: [{ id: affairId, attempts: [attempt], articlePublishing: state }] },
        }),
        isPublishingAttemptCurrent: () => true,
        resolveArticlePublishingAsset: vi.fn(
          async (_id, _asset, _resolution, _workspace, observation) => {
            if (mode === 'replaced') generation++
            if (mode === 'reload') view.documentGeneration++
            return { success: observation.isCurrent() }
          },
        ),
      }
      const service = new ArticlePublishingService({} as never, web as never, undefined, {
        getBrowserManager: () => manager,
        getBrowserTaskRuntime: () => tasks,
        getPlaywrightBridge: () => bridge,
      } as never)
      const probe = vi.spyOn(PublishingAdapter.prototype, 'probe').mockResolvedValue({
        url: draftUrl,
        draftId: mode === 'wrong-draft' ? '456' : '123',
        platformAccountId: 'uid',
        title: { value: 'Article' },
        saveState: 'saved',
        editor: { images: [{ src: urls[0], loaded: true }], imageEnumerationComplete: true },
      } as never)
      const doc = vi.spyOn(PublishingAdapter.prototype, 'documentGeneration').mockReturnValue(1)
      try {
        const result = await service.resolveAsset(
          {
            workspaceRef: { kind: 'local', path: '/workspace' },
            affairId,
            assetId: assetIds[0],
            resolution: 'present',
          },
          'workspace',
        )
        expect(result.success).toBe(mode === 'fresh')
        if (mode === 'other-view') expect(manager.acquirePlaywrightView).not.toHaveBeenCalled()
        else expect(signal?.aborted).toBe(true)
        if (mode === 'fresh') expect(probe).toHaveBeenCalledOnce()
        if (mode === 'old-binding') expect(probe).not.toHaveBeenCalled()
        expect(tasks.listTasks()).toHaveLength(0)
      } finally {
        probe.mockRestore()
        doc.mockRestore()
        service.dispose()
      }
    },
  )
})
