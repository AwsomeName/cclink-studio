import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { webAffairSnapshotSchema } from '../../shared/web-affairs/web-affair-schema'
import { hasBilibiliRetryAuthorization } from '../../shared/article-publishing/bilibili-retry'
import { hasCsdnRetryAuthorization } from '../../shared/article-publishing/csdn-retry'
import { FileService } from '../fs/file-service'
import { BrowserTaskRuntime } from '../browser/browser-task-runtime'
import { WebAffairService } from '../web-affairs/web-affair-service'
import { WebAffairStore } from '../web-affairs/web-affair-store'
import { ArticlePublishingBrowserPolicy } from './article-publishing-browser-policy'
import { ArticlePublishingService } from './article-publishing-service'

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111'
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222'
const WEBSITE_ID = '33333333-3333-4333-8333-333333333333'
const PRINCIPAL_ID = '44444444-4444-4444-8444-444444444444'
const OLD_TASK_ID = '55555555-5555-4555-8555-555555555555'
const DRAFT_URL = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'

describe('article publishing Runtime cross-service convergence', () => {
  const directories: string[] = []

  afterEach(async () => {
    await Promise.all(
      directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
    )
  })

  async function unknownSubmission(platform: 'csdn' | 'bilibili') {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'cclink-retry-')))
    directories.push(directory)
    const markdownPath = join(directory, 'article.md')
    await writeFile(markdownPath, '# Article\n![image](image.png)')
    await writeFile(join(directory, 'image.png'), 'image')
    const owner = createWebAffairService(directory)
    await owner.load()
    const files = new FileService({ getActiveWorkspace: () => directory })
    const confirmSubmission = vi.fn(async () => true)
    const dependencies = {
      confirmSubmission,
      getAgentBridge: () => null,
      getBrowserManager: () => null,
      getPlaywrightBridge: () => null,
      getBrowserTaskRuntime: () => null,
    }
    const api = new ArticlePublishingService(files, owner, undefined, dependencies)
    const launch = vi.fn(async () => ({ success: true }))
    Reflect.set(api, 'launchRuntime', launch)
    const workspaceRef = { kind: 'local' as const, path: directory }
    const preview = await api.inspectSource({ workspaceRef, markdownPath })
    if (!preview.success) throw Error(preview.error.message)
    const saved = await owner.createArticlePublishingAffair(
      {
        workspaceRef,
        accountId: ACCOUNT_ID,
        preview: preview.data,
        fields: { title: 'Article', summary: '', tags: [], category: '' },
      },
      WORKSPACE_ID,
    )
    if (!saved.success) throw Error(saved.error.message)
    const input = { workspaceRef, affairId: saved.data.id }
    const first = await owner.acquireArticlePublishingAttempt(input.affairId, WORKSPACE_ID)
    if (!first.success) throw Error(first.error.message)
    const snapshot = () => webAffairSnapshotSchema.parse(Reflect.get(owner, 'snapshot'))
    const initial = snapshot()
    const affair = initial.affairs[0]
    const attempt = affair.attempts[0]
    attempt.status = 'interrupted'
    const state = affair.articlePublishing!
    const now = new Date().toISOString()
    state.adapterId = platform
    state.execution.status = 'result-unknown'
    state.publication.status = 'result-unknown'
    state.assets[0].status = 'uploaded'
    state.assets[0].platformUrl =
      platform === 'csdn'
        ? 'https://i-blog.csdnimg.cn/direct/original.png'
        : 'https://i0.hdslb.com/bfs/new_dyn/old.png'
    for (const step of state.checkpoints) {
      step.status = ['publish', 'verify-publication'].includes(step.stepId)
        ? 'needs-reconcile'
        : 'completed'
    }
    if (platform === 'csdn') {
      state.draft = {
        url: DRAFT_URL,
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        platformDraftId: '164148817',
        lastVerifiedAt: now,
      }
    } else {
      state.composer = { platformAccountId: '5961101548', allowPublish: true }
    }
    state.sideEffects = [
      {
        key: 'old-submit',
        affairId: affair.id,
        attemptId: attempt.id,
        executionGeneration: 1,
        kind: 'publish',
        targetId: 'final',
        status: 'result-unknown',
        reservedAt: now,
        dispatchedAt: now,
        ...(platform === 'bilibili' && {
          bilibiliSubmission: {
            confirmationAttempted: false,
            requestObserved: false,
            observationEnded: true,
            observedAt: now,
          },
        }),
      },
    ]
    Reflect.set(owner, 'snapshot', webAffairSnapshotSchema.parse(initial))
    const retry = {
      previousEffectKey: 'old-submit',
      observedGeneration: 1,
      acceptPossibleDuplicate: true as const,
    }
    const read = () => snapshot().affairs[0].articlePublishing!
    return {
      owner,
      api,
      files,
      confirmSubmission,
      dependencies,
      launch,
      input,
      retry,
      read,
      snapshot,
      markdownPath,
      attemptId: attempt.id,
    }
  }

  it.each(['uploading', 'uploaded'] as const)(
    'reconfirms B站 handoff after retry with an %s image',
    async (status) => {
      const {
        owner,
        api,
        confirmSubmission,
        dependencies,
        launch,
        input,
        retry,
        read,
        snapshot,
        markdownPath,
        attemptId,
      } = await unknownSubmission('bilibili')
      expect(await api.startTask({ ...input, bilibiliRetry: retry }, WORKSPACE_ID)).toMatchObject({
        success: true,
      })
      const progress = snapshot()
      const state = progress.affairs[0].articlePublishing!
      state.assets[0].status = status
      if (status === 'uploaded')
        state.assets[0].platformUrl = 'https://i0.hdslb.com/bfs/new_dyn/new.png'
      state.execution.currentStepId = status === 'uploaded' ? 'publish' : 'upload-assets'
      Reflect.set(owner, 'snapshot', webAffairSnapshotSchema.parse(progress))
      const paused = await owner.handoffAttempt(
        { ...input, attemptId, reason: '人工核对' },
        WORKSPACE_ID,
      )
      if (!paused.success) throw Error(paused.error.message)
      expect(read().assets[0].status).toBe(status)
      expect(hasBilibiliRetryAuthorization(read())).toBe(true)
      launch.mockClear()
      confirmSubmission.mockClear().mockResolvedValueOnce(false)
      const resume = () => api.startTask(input, WORKSPACE_ID)
      const denied = { success: false, error: { message: expect.stringContaining('未授权') } }
      expect(await resume()).toMatchObject(denied)
      expect(confirmSubmission).toHaveBeenCalledOnce()
      Reflect.deleteProperty(dependencies, 'confirmSubmission')
      expect(await resume()).toMatchObject(denied)
      dependencies.confirmSubmission = confirmSubmission
      const original = markdownPath + '.original'
      confirmSubmission.mockImplementationOnce(async () => {
        await rename(markdownPath, original)
        await writeFile(markdownPath, 'changed')
        return true
      })
      expect(await resume()).toMatchObject({
        success: false,
        error: { message: expect.stringContaining('授权期间') },
      })
      expect(launch).not.toHaveBeenCalled()
      expect(read().execution).toMatchObject({ status: 'waiting-human', currentGeneration: 2 })
      await rename(original, markdownPath)
      expect(await resume()).toMatchObject({ success: true })
      expect(confirmSubmission).toHaveBeenCalledTimes(3)
      expect(launch).toHaveBeenCalledOnce()
      expect(read().execution.currentGeneration).toBe(3)
      expect(hasBilibiliRetryAuthorization(read())).toBe(true)
    },
  )

  it('keeps a stable CSDN receipt verification read-only without prompting', async () => {
    const { api, confirmSubmission, input, read } = await unknownSubmission('csdn')
    expect(await api.startTask(input, WORKSPACE_ID)).toMatchObject({ success: true })
    expect(confirmSubmission).not.toHaveBeenCalled()
    expect(read().execution.currentStepId).toBe('verify-publication')
    expect(hasCsdnRetryAuthorization(read())).toBe(false)
  })

  it('reports a changed submission when another CSDN retry wins the write queue', async () => {
    const { owner, api, confirmSubmission, launch, input, retry, read } =
      await unknownSubmission('csdn')
    const acquire = owner.acquireArticlePublishingAttempt.bind(owner)
    vi.spyOn(owner, 'acquireArticlePublishingAttempt').mockImplementationOnce(async (...args) => {
      const first = acquire(input.affairId, WORKSPACE_ID, retry)
      const second = acquire(...args)
      expect(await first).toMatchObject({ success: true })
      return second
    })
    const result = await api.startTask({ ...input, csdnRetry: retry }, WORKSPACE_ID, () => true)
    expect(result).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('投稿已变化') },
    })
    expect(confirmSubmission).toHaveBeenCalledOnce()
    expect(read().execution.currentGeneration).toBe(2)
    expect(launch).not.toHaveBeenCalled()
  })

  it('rejects a delayed CSDN verification after another request authorizes and interrupts retry', async () => {
    const { owner, api, files, confirmSubmission, launch, input, retry, read, attemptId } =
      await unknownSubmission('csdn')
    const readFile = files.readTextDocument.bind(files)
    let release!: () => void
    const paused = new Promise<void>((resolve) => {
      release = resolve
    })
    const preview = vi.spyOn(files, 'readTextDocument').mockImplementationOnce(async (...args) => {
      await paused
      return readFile(...args)
    })
    const verification = api.startTask(input, WORKSPACE_ID, () => true)
    await vi.waitFor(() => expect(preview).toHaveBeenCalledOnce())
    try {
      expect(await api.startTask({ ...input, csdnRetry: retry }, WORKSPACE_ID)).toMatchObject({
        success: true,
      })
      expect(hasCsdnRetryAuthorization(read())).toBe(true)
      const stopped = await owner.interruptArticlePublishingLaunch(
        input.affairId,
        attemptId,
        'launch-timeout',
        WORKSPACE_ID,
      )
      if (!stopped.success) throw Error(stopped.error.message)
      expect(hasCsdnRetryAuthorization(read())).toBe(true)
      confirmSubmission.mockResolvedValue(false)
    } finally {
      release()
    }
    expect(await verification).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('投稿已变化') },
    })
    expect(read().execution).toMatchObject({ currentGeneration: 2, status: 'result-unknown' })
    expect(confirmSubmission).toHaveBeenCalledOnce()
    expect(await api.startTask(input, WORKSPACE_ID)).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('未授权') },
    })
    expect(confirmSubmission).toHaveBeenCalledTimes(2)
    expect(launch).toHaveBeenCalledOnce()
  })

  it.each([
    'continue',
    'cancel-after-persist',
    'reload-after-persist',
    'on-demand',
    'lost-after-persist',
    'stale-before-transfer',
  ] as const)('recovers 31 → 32 and continues the original steps: %s', async (scenario) => {
    const onDemand = ['on-demand', 'lost-after-persist', 'stale-before-transfer'].includes(scenario)
    const directory = await mkdtemp(join(tmpdir(), 'cclink-publishing-convergence-'))
    directories.push(directory)
    const markdownPath = join(directory, 'article.md')
    await writeFile(markdownPath, '# Article')
    const metadata = await stat(markdownPath)
    const webAffairService = createWebAffairService(directory)
    await webAffairService.load()
    const affair = await createRecoverableAffair(
      webAffairService,
      directory,
      markdownPath,
      metadata.mtimeMs,
      metadata.size,
    )

    const browserTaskRuntime = new BrowserTaskRuntime({ isDestroyed: () => true } as never)
    let currentUrl = 'https://mp.csdn.net/mp_blog/manage/article'
    let viewIdentity = {
      browserViewRuntimeGeneration: 31,
      webContentsId: 310,
      documentGeneration: 1,
    }
    let pageBinding = { generation: 31, connectionGeneration: 31, webContentsId: 310 }
    let pageRuntimeBound: ((identity: PageRuntimeIdentity) => void) | undefined
    const page = {
      fill: vi.fn(async () => undefined),
      isClosed: () => false,
      url: () => currentUrl,
      evaluate: async () => ({
        url: currentUrl,
        pageKind: 'editor',
        bodySelector: '#body',
        bodyTextLength: 100,
        accountHrefCandidates: ['https://blog.csdn.net/test-user'],
        imageEnumerationComplete: true,
        images: [],
        titleSelector: '#title',
        titleValue: 'Article',
        selectors: { body: '#body', title: '#title' },
        saveStatusTexts: ['草稿已保存'],
        publishedLinks: [],
      }),
    }
    let signal: AbortSignal | undefined
    let livePage = page
    const browserManager = {
      getViewAccountId: () => ACCOUNT_ID,
      getViewProfileId: () => 'csdn-profile',
      getViewWorkspaceKey: () => directory,
      acquirePlaywrightView: vi.fn(
        async (grant: { signal: AbortSignal; isCurrent: () => boolean }) => {
          expect(grant.isCurrent()).toBe(true)
          if (signal) expect(grant.signal).toBe(signal)
          signal = grant.signal
          return livePage
        },
      ),
      waitForAccountView: vi.fn(async () => 'tab-a'),
      getCurrentURL: vi.fn(() => currentUrl),
      navigate: vi.fn(async (_tabId: string, url: string) => {
        currentUrl = url
      }),
      ensurePlaywrightPage: vi.fn(async () => undefined),
      getViewRuntimeIdentity: vi.fn(() => ({ tabId: 'tab-a', ...viewIdentity })),
      isViewVisible: vi.fn(() => true),
      onPageRuntimeBound: vi.fn((callback: (identity: PageRuntimeIdentity) => void) => {
        pageRuntimeBound = callback
        return () => undefined
      }),
    }
    const playwrightBridge = {
      onDemand,
      getGrantedViewBinding: (tabId: string, owner?: AbortSignal) =>
        tabId === 'tab-a' && owner && !owner.aborted && owner === signal
          ? { ...pageBinding, page: livePage }
          : null,
      ensureConnected: vi.fn(async () => undefined),
      switchToPage: vi.fn(async () => undefined),
      getConnectionGeneration: vi.fn(() => pageBinding.connectionGeneration),
      getPageBindingIdentity: vi.fn(() => ({ ...pageBinding })),
      getPageById: vi.fn(() => page),
      isConnected: vi.fn(() => true),
    }
    const recoveryGenerationSeen: number[] = []
    const draftRecoveryCoordinator = {
      recoverExactDraft: vi.fn(
        async ({ navigate }: { navigate: (url: string) => Promise<unknown> }) => {
          await navigate('https://mp.csdn.net/mp_blog/manage/article')
          await navigate(DRAFT_URL)
          recoveryGenerationSeen.push(pageBinding.generation)
          return exactDraft()
        },
      ),
      verifyExactDraftPage: vi.fn(async () => {
        recoveryGenerationSeen.push(pageBinding.generation)
        return exactDraft()
      }),
    }
    let runPrepared = false
    const agentBridge = {
      onRuntimeEvent: vi.fn(() => () => undefined),
      getRuntimeIdentity: vi.fn(() => ({
        agentRuntimeBindingKey: 'agent-binding-32',
        agentRuntimeEpoch: 32,
      })),
      sendMessage: vi.fn(
        async (
          _prompt: string,
          conversationId: string,
          options: {
            runId: string
            onRunPrepared: (prepared: {
              conversationId: string
              runId: string
              browserTaskRunId: string
            }) => Promise<void>
          },
        ) => {
          const task = browserTaskRuntime.startTask({
            tabId: 'tab-a',
            goal: 'publish',
            correlation: {
              workspaceKey: directory,
              conversationId,
              agentRunId: options.runId,
              agentSessionRef: null,
              profileId: 'csdn-profile',
              ...(onDemand && { browserViewRuntimeGeneration: 31, webContentsId: 310 }),
            },
          })
          if (onDemand) {
            expect(signal?.aborted).toBe(false)
            expect(() =>
              browserTaskRuntime.startTask({
                tabId: 'tab-b',
                goal: 'competitor',
                correlation: { ...task.correlation!, accountId: ACCOUNT_ID },
              }),
            ).toThrow()
            if (scenario === 'stale-before-transfer') viewIdentity.webContentsId++
            else {
              pageBinding = { generation: 32, connectionGeneration: 32, webContentsId: 310 }
              livePage = { ...page }
            }
          } else {
            viewIdentity = {
              browserViewRuntimeGeneration: 32,
              webContentsId: 320,
              documentGeneration: 2,
            }
            pageBinding = { generation: 32, connectionGeneration: 32, webContentsId: 320 }
            pageRuntimeBound?.({
              tabId: 'tab-a',
              browserViewRuntimeGeneration: 32,
              webContentsId: 320,
              playwrightConnectionGeneration: 32,
              playwrightPageBindingGeneration: 32,
            })
          }
          await options.onRunPrepared({
            conversationId,
            runId: options.runId,
            browserTaskRunId: task.id,
          })
          runPrepared = true
          return { runId: options.runId }
        },
      ),
      abort: vi.fn(async () => undefined),
      getRunStatus: vi.fn(() => ({ status: 'running' })),
    }
    const fileService = {
      readTextDocument: vi.fn(async () => ({
        path: markdownPath,
        content: '# Article',
        size: metadata.size,
        modifiedAt: metadata.mtimeMs,
      })),
    }
    const publishingService = new ArticlePublishingService(
      fileService as never,
      webAffairService,
      async (path) => path,
      {
        confirmSubmission: async () => true,
        getAgentBridge: () => agentBridge as never,
        getBrowserManager: () => browserManager as never,
        getBrowserTaskRuntime: () => browserTaskRuntime,
        getPlaywrightBridge: () => playwrightBridge as never,
      },
      draftRecoveryCoordinator as never,
    )
    try {
      const launch = await publishingService.startTask(
        { workspaceRef: { kind: 'local', path: directory }, affairId: affair.id },
        WORKSPACE_ID,
      )
      if (scenario === 'stale-before-transfer') {
        expect(launch.success).toBe(false)
        expect(signal?.aborted).toBe(true)
        expect(runPrepared).toBe(false)
        expect(browserTaskRuntime.getActiveTaskForTab('tab-a')).toBeNull()
        return
      }
      if (!launch.success) throw new Error(launch.error.message)
      if (launch.data.reviewOnly) throw Error('预期创建可执行 Runtime')
      if (onDemand) {
        expect(playwrightBridge.ensureConnected).not.toHaveBeenCalled()
        expect(playwrightBridge.switchToPage).not.toHaveBeenCalled()
        expect(playwrightBridge.getPageById).not.toHaveBeenCalled()
        expect(playwrightBridge.getPageBindingIdentity).not.toHaveBeenCalled()
        expect(browserTaskRuntime.getTaskAutomationSignal(launch.data.browserTaskRunId)).toBe(
          signal,
        )
      }
      expect(runPrepared).toBe(true)
      expect(recoveryGenerationSeen).toEqual([31, 32])
      expect(browserTaskRuntime.getTask(launch.data.browserTaskRunId)?.correlation).toMatchObject({
        browserViewRuntimeGeneration: onDemand ? 31 : 32,
        webContentsId: onDemand ? 310 : 320,
        playwrightConnectionGeneration: 32,
        playwrightPageBindingGeneration: 32,
      })
      const beforeInspect = webAffairService.getProjectSnapshot(WORKSPACE_ID)
      if (!beforeInspect.success) throw new Error(beforeInspect.error.message)
      expect(
        beforeInspect.data.affairs[0].articlePublishing?.executionProtocol.current,
      ).toMatchObject({
        definitionId: 'page.first-inspect',
        status: 'ready',
        runtime: {
          browserViewRuntimeGeneration: onDemand ? 31 : 32,
          webContentsId: onDemand ? 310 : 320,
          playwrightConnectionGeneration: 32,
          playwrightPageBindingGeneration: 32,
        },
      })

      const policy = new ArticlePublishingBrowserPolicy(
        webAffairService,
        async () => WORKSPACE_ID,
        playwrightBridge as never,
        browserTaskRuntime,
        async (attemptId) => publishingService.awaitBrowserRuntimeConvergence(attemptId),
        browserManager as never,
      )
      const abort = new AbortController()
      const context = {
        abortSignal: abort.signal,
        sessionEndSignal: abort.signal,
        workspaceKey: directory,
        conversationId: launch.data.conversationId,
        agentRunId: launch.data.agentRunId,
        trustedWorkspace: { kind: 'local', rootPath: directory, workspaceKey: directory },
        articlePublishingPolicy: {
          origin: 'article-publishing',
          workspaceId: WORKSPACE_ID,
          affairId: affair.id,
          attemptId: launch.data.attemptId,
          executionGeneration: launch.data.executionGeneration,
          launchOperationId: launch.data.launchOperationId,
        },
      } as const
      if (onDemand) {
        const denied = await policy.inspectCurrentPage({
          ...context,
          articlePublishingPolicy: {
            ...context.articlePublishingPolicy,
            launchOperationId: 'stale',
          },
        })
        expect(denied.success).toBe(false)
        pageBinding = { generation: 33, connectionGeneration: 33, webContentsId: 310 }
        livePage = { ...page }
      }
      const inspection = await policy.inspectCurrentPage(context)
      if (!inspection.success) throw new Error(inspection.error.message)
      const afterInspect = webAffairService.getProjectSnapshot(WORKSPACE_ID)
      if (!afterInspect.success) throw new Error(afterInspect.error.message)
      expect(afterInspect.data.affairs[0].articlePublishing?.checkpoints[0]).toMatchObject({
        stepId: 'open-editor',
        status: 'completed',
      })
      expect(draftRecoveryCoordinator.verifyExactDraftPage).toHaveBeenCalledTimes(onDemand ? 2 : 1)
      if (onDemand) {
        expect(
          afterInspect.data.affairs[0].articlePublishing?.draft?.recovery?.writePermit
            ?.playwrightPageBindingGeneration,
        ).toBe(33)
        expect(
          browserTaskRuntime.getTask(launch.data.browserTaskRunId)?.correlation
            ?.playwrightConnectionGeneration,
        ).toBe(33)
      }
      const reporter = {
        workspaceId: WORKSPACE_ID,
        affairId: affair.id,
        attemptId: launch.data.attemptId,
        executionGeneration: launch.data.executionGeneration,
        launchOperationId: launch.data.launchOperationId,
        conversationId: launch.data.conversationId,
        agentRunId: launch.data.agentRunId,
      }
      for (const stepId of ['verify-account', 'upload-assets'] as const) {
        const read = await policy.inspectCurrentPage(context)
        if (!read.success) throw new Error(read.error.message)
        if (stepId === 'verify-account') continue
        const input = {
          workspaceRef: { kind: 'local' as const, path: directory },
          affairId: affair.id,
          attemptId: launch.data.attemptId,
          stepId,
          status: 'completed' as const,
          evidence: '当前精确页面读回：同账号同草稿，已保存，无待上传图片',
        }
        const running = await webAffairService.reportArticlePublishingCheckpoint(
          { ...input, status: 'running' },
          WORKSPACE_ID,
          reporter,
        )
        if (!running.success) throw new Error(running.error.message)
        const verifying = await webAffairService.reportArticlePublishingCheckpoint(
          { ...input, status: 'verifying' },
          WORKSPACE_ID,
          reporter,
        )
        if (!verifying.success) throw new Error(verifying.error.message)
        const trusted = policy.authorizeTrustedReport(
          'article_publishing_report_checkpoint',
          input,
          context,
          reporter,
        )
        if (!trusted.success) throw new Error(trusted.error.message)
        const result = await webAffairService.reportArticlePublishingCheckpoint(
          input,
          WORKSPACE_ID,
          trusted.data,
        )
        if (!result.success) throw new Error(result.error.message)
      }
      // 必须继续到原流程的实际未完成写入，不能只断言首次 inspect 成功。
      await policy.inspectCurrentPage(context)
      const task = browserTaskRuntime.getActiveTaskForConversation(launch.data.conversationId)!
      const decision = await policy.classifyAction(
        task,
        'fill',
        { selector: '#body', value: '# Article' },
        livePage as never,
        context,
      )
      expect(decision?.kind).toBe('allow-once')
      if (decision?.kind !== 'allow-once') throw new Error(JSON.stringify(decision))
      await policy.consumeSideEffect(task, decision.sideEffectKey, context)
      const persistDispatch =
        webAffairService.dispatchArticlePublishingSideEffect.bind(webAffairService)
      vi.spyOn(webAffairService, 'dispatchArticlePublishingSideEffect').mockImplementation(
        async (...args) => {
          const result = await persistDispatch(...args)
          if (scenario === 'cancel-after-persist') abort.abort()
          if (scenario === 'lost-after-persist') {
            livePage = { ...page }
            pageBinding = { generation: 34, connectionGeneration: 34, webContentsId: 310 }
          }
          if (scenario === 'reload-after-persist') viewIdentity.documentGeneration += 1
          return result
        },
      )
      const dispatch = await policy.assertSideEffectDispatchAllowed(
        task,
        decision.sideEffectKey,
        context,
      )
      if (scenario !== 'continue' && scenario !== 'on-demand') {
        expect(dispatch).toThrow()
        expect(page.fill).not.toHaveBeenCalled()
        return
      }
      dispatch()
      await page.fill()
      await policy.completeMutation(
        task,
        'fill',
        livePage as never,
        context,
        decision.sideEffectKey,
      )
      expect(page.fill).toHaveBeenCalledOnce()
      const bodyInput = {
        workspaceRef: { kind: 'local' as const, path: directory },
        affairId: affair.id,
        attemptId: launch.data.attemptId,
        stepId: 'fill-body',
        evidence: '原草稿正文写入后重新只读核验',
      }
      for (const status of ['running', 'verifying'] as const) {
        const result = await webAffairService.reportArticlePublishingCheckpoint(
          { ...bodyInput, status },
          WORKSPACE_ID,
          reporter,
        )
        if (!result.success) throw new Error(result.error.message)
      }
      await policy.inspectCurrentPage(context)
      const bodyReporter = policy.authorizeTrustedReport(
        'article_publishing_report_checkpoint',
        { ...bodyInput, status: 'completed' },
        context,
        reporter,
      )
      if (!bodyReporter.success) throw new Error(bodyReporter.error.message)
      const bodyComplete = await webAffairService.reportArticlePublishingCheckpoint(
        { ...bodyInput, status: 'completed' },
        WORKSPACE_ID,
        bodyReporter.data,
      )
      if (!bodyComplete.success) throw new Error(bodyComplete.error.message)
      const continued = webAffairService.getProjectSnapshot(WORKSPACE_ID)
      if (!continued.success) throw new Error(continued.error.message)
      expect(continued.data.affairs[0].articlePublishing?.execution.currentStepId).toBe(
        'fill-fields',
      )
      const bodyDetails = continued.data.affairs[0].articlePublishing?.checkpoints.find(
        (c) => c.stepId === 'fill-body',
      )?.details
      expect(bodyDetails).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'body.dispatch', status: 'completed' }),
          expect.objectContaining({
            id: 'body.verify',
            status: 'completed',
            evidence: expect.stringContaining('saved'),
          }),
        ]),
      )
      expect(continued.data.affairs[0].articlePublishing?.sideEffects).toEqual([
        expect.objectContaining({
          kind: 'save-draft',
          status: 'reconciled',
          executionGeneration: 1,
        }),
        expect.objectContaining({ kind: 'save-draft', status: 'verified' }),
      ])
      if (onDemand) {
        abort.abort()
        expect(signal?.aborted).toBe(true)
        expect(playwrightBridge.getPageById).not.toHaveBeenCalled()
      }
    } finally {
      publishingService.dispose()
      await webAffairService.flush()
    }
  })
})

async function createRecoverableAffair(
  service: WebAffairService,
  directory: string,
  markdownPath: string,
  modifiedAt: number,
  size: number,
) {
  const created = await service.createArticlePublishingAffair(
    {
      preview: {
        source: { markdownPath, modifiedAt, size },
        title: 'Article',
        summary: '',
        assets: [],
        blockers: [],
        warnings: [],
      },
      accountId: ACCOUNT_ID,
      fields: { title: 'Article', summary: '', tags: [], category: '' },
      workspaceRef: { kind: 'local', path: directory },
    },
    WORKSPACE_ID,
  )
  if (!created.success) throw new Error(created.error.message)
  const started = await service.acquireArticlePublishingAttempt(created.data.id, WORKSPACE_ID)
  if (!started.success) throw new Error(started.error.message)
  const attempt = started.data.attempts[0]
  const now = new Date().toISOString()
  const common = {
    attemptId: attempt.id,
    executionGeneration: attempt.executionGeneration,
    launchOperationId: attempt.launchOperationId,
    status: 'active' as const,
    boundAt: now,
    lastObservedAt: now,
  }
  const bound = await service.bindArticlePublishingRuntime(
    created.data.id,
    attempt.id,
    attempt.executionGeneration,
    attempt.launchOperationId,
    [
      {
        ...common,
        id: randomUUID(),
        kind: 'agent-run',
        conversationId: 'old-conversation',
        agentRunId: 'old-run',
        agentRuntimeEpoch: 1,
        agentRuntimeBindingKey: 'old-binding',
      },
      {
        ...common,
        id: randomUUID(),
        kind: 'browser-tab',
        tabId: 'tab-a',
        browserViewRuntimeGeneration: 30,
        webContentsId: 300,
      },
      {
        ...common,
        id: randomUUID(),
        kind: 'browser-task',
        browserTaskRunId: OLD_TASK_ID,
        tabId: 'tab-a',
        browserViewRuntimeGeneration: 30,
        webContentsId: 300,
        playwrightConnectionGeneration: 30,
        playwrightPageBindingGeneration: 30,
      },
    ],
    WORKSPACE_ID,
  )
  if (!bound.success) throw new Error(bound.error.message)
  const anchored = await service.recordArticlePublishingDraftAnchor(
    created.data.id,
    attempt.id,
    attempt.executionGeneration,
    attempt.launchOperationId,
    DRAFT_URL,
    WORKSPACE_ID,
    OLD_TASK_ID,
  )
  if (!anchored.success) throw new Error(anchored.error.message)
  const observed = await service.recordArticlePublishingPageObservation(
    {
      affairId: created.data.id,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      browserTaskRunId: OLD_TASK_ID,
      draftId: '164148817',
      platformAccountId: 'csdn:test-user',
      normalizedTitle: 'Article',
      url: DRAFT_URL,
      saveState: 'saved',
    },
    WORKSPACE_ID,
  )
  if (!observed.success) throw new Error(observed.error.message)
  const oldSave = await service.reserveArticlePublishingSideEffect(
    created.data.id,
    attempt.id,
    attempt.executionGeneration,
    'save-draft',
    'autosave:fill-body:old',
    OLD_TASK_ID,
    WORKSPACE_ID,
  )
  if (!oldSave.success) throw new Error(oldSave.error.message)
  const oldKey = oldSave.data.articlePublishing!.sideEffects[0].key
  const consumed = await service.consumeArticlePublishingSideEffect(
    created.data.id,
    attempt.id,
    attempt.executionGeneration,
    oldKey,
    OLD_TASK_ID,
    WORKSPACE_ID,
  )
  if (!consumed.success) throw new Error(consumed.error.message)
  const dispatched = await service.dispatchArticlePublishingSideEffect(
    created.data.id,
    attempt.id,
    attempt.executionGeneration,
    oldKey,
    OLD_TASK_ID,
    WORKSPACE_ID,
  )
  if (!dispatched.success) throw new Error(dispatched.error.message)
  const handedOff = await service.handoffAttempt(
    {
      workspaceRef: { kind: 'local', path: directory },
      affairId: created.data.id,
      attemptId: attempt.id,
      reason: 'cross-service recovery test',
    },
    WORKSPACE_ID,
  )
  if (!handedOff.success) throw new Error(handedOff.error.message)
  return created.data
}

function createWebAffairService(directory: string): WebAffairService {
  const now = new Date().toISOString()
  return new WebAffairService(
    () =>
      ({
        schemaVersion: 3,
        revision: 1,
        websites: [
          {
            id: WEBSITE_ID,
            name: 'CSDN',
            origin: 'https://www.csdn.net',
            entryUrl: 'https://editor.csdn.net/md/',
            createdAt: now,
            updatedAt: now,
          },
        ],
        principals: [
          {
            id: PRINCIPAL_ID,
            kind: 'personal',
            name: 'Author',
            createdAt: now,
            updatedAt: now,
          },
        ],
        accounts: [
          {
            id: ACCOUNT_ID,
            websiteId: WEBSITE_ID,
            principalId: PRINCIPAL_ID,
            label: 'CSDN test',
            browserProfileId: 'csdn-profile',
            createdAt: now,
            updatedAt: now,
          },
        ],
        accountGroups: [],
      }) as never,
    new WebAffairStore(join(directory, 'affairs.json')),
    undefined,
    undefined,
    () => ({
      success: true,
      data: {
        webResourceRef: { accountId: ACCOUNT_ID },
        title: 'CSDN',
        entryUrl: 'https://editor.csdn.net/md/',
        browserProfileId: 'csdn-profile',
      },
    }),
  )
}

function exactDraft() {
  return {
    draftId: '164148817',
    url: DRAFT_URL,
    platformAccountId: 'csdn:test-user',
    normalizedTitle: 'Article',
  }
}

interface PageRuntimeIdentity {
  tabId: string
  browserViewRuntimeGeneration: number
  webContentsId: number
  playwrightConnectionGeneration: number
  playwrightPageBindingGeneration: number
}
