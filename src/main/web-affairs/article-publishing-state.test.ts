import {
  canVerifySubmissionOnly,
  platformReviewLabel,
} from '../../shared/article-publishing/submission'
import {
  eligibleCsdnRetryEffect,
  hasCsdnRetryAuthorization,
} from '../../shared/article-publishing/csdn-retry'
import {
  eligibleBilibiliRetryEffect,
  hasBilibiliRetryAuthorization,
} from '../../shared/article-publishing/bilibili-retry'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ArticlePublishingSourcePreview } from '../../shared/article-publishing/article-publishing-types'
import type { WebResourceSnapshot } from '../../shared/web-resources/web-resource-types'
import type { WebAffairSnapshot } from '../../shared/web-affairs/web-affair-types'
import { WebAffairService, type ArticlePublishingAgentReporter } from './web-affair-service'
import type { PhoneDeviceStepReport } from './web-affair-service'
import { WebAffairStore } from './web-affair-store'

const PRINCIPAL_ID = '11111111-1111-4111-8111-111111111111'
const WEBSITE_ID = '22222222-2222-4222-8222-222222222222'
const ACCOUNT_ID = '33333333-3333-4333-8333-333333333333'
const SECOND_ACCOUNT_ID = '33333333-3333-4333-8333-333333333334'
const WORKSPACE_ID = '44444444-4444-4444-8444-444444444444'
const CSDN = 'net.csdn.csdnplus' as const
const ZHIHU = 'com.zhihu.android' as const

function phoneInput(workspaceRef: { kind: 'local'; path: string }) {
  return {
    workspaceRef,
    title: '手机投递 · Article',
    objective: '交接',
    principalId: PRINCIPAL_ID,
    accountIds: [ACCOUNT_ID],
    materialPaths: [join(workspaceRef.path, 'article.md'), join(workspaceRef.path, 'image.png')],
    nodeTitles: ['传送素材', '打开 App 并核对前台', '本人填写提交', '登记凭据'],
    phoneDelivery: { serial: 'USB-1', packageName: CSDN, platform: 'csdn' as const },
  }
}

describe('article publishing persistent state', () => {
  let directory = ''
  let sourcePath = ''
  let imagePath = ''

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cclink-article-state-'))
    sourcePath = join(directory, 'article.md')
    imagePath = join(directory, 'image.png')
    await writeFile(sourcePath, '# Article\n\n![image](./image.png)')
    await writeFile(imagePath, 'image')
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('serializes phone and Web requests and keeps transfer receipts distinct from publication', async () => {
    const service = createService(directory)
    await service.load()
    const workspaceRef = { kind: 'local' as const, path: directory }
    const input = phoneInput(workspaceRef)
    const [first, second, web] = await Promise.allSettled([
      service.createAffair(input, WORKSPACE_ID),
      service.createAffair(input, WORKSPACE_ID),
      createDraftTask(directory, sourcePath, imagePath, { service, accountId: ACCOUNT_ID }),
    ])
    if (first.status !== 'fulfilled' || !first.value.success)
      throw Error('missing first phone task')
    expect(second).toMatchObject({ status: 'fulfilled', value: { success: false } })
    expect(web).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining({ message: expect.stringContaining('手机交接') }),
    })
    const a = first.value.data
    const complete = (i: number) =>
      service.updateNode(
        {
          workspaceRef,
          affairId: a.id,
          nodeId: a.flow.nodes[i].id,
          status: 'completed',
          resultNote: '本人登记',
        },
        WORKSPACE_ID,
      )
    // 设备步骤（传送、打开 App）不能由界面直接完成。
    expect((await complete(0)).success).toBe(false)
    expect((await complete(1)).success).toBe(false)
    expect((await complete(2)).success).toBe(false)
    const record = (updatedAt: string, report: PhoneDeviceStepReport) =>
      service.recordPhoneDeviceStep(a.id, WORKSPACE_ID, updatedAt, report)
    const transfer = { step: 'transfer', outcome: 'completed', note: '已传送' } as const
    expect((await record(a.updatedAt, { ...transfer, count: 1 })).success).toBe(false)
    expect(
      (
        await record(a.updatedAt, {
          step: 'open-app',
          outcome: 'completed',
          packageName: CSDN,
          note: 'x',
        })
      ).success,
    ).toBe(false)
    // 失败只记录原因，步骤保持可重试。
    const failed = await record(a.updatedAt, {
      step: 'transfer',
      outcome: 'failed',
      note: '手机已断开连接',
    })
    if (!failed.success) throw Error(failed.error.message)
    expect(failed.data.flow.nodes[0]).toMatchObject({
      status: 'ready',
      lastResultNote: '手机已断开连接',
    })
    expect((await record(a.updatedAt, { ...transfer, count: 2 })).success).toBe(false)
    const transferred = await record(failed.data.updatedAt, { ...transfer, count: 2 })
    if (!transferred.success) throw Error(transferred.error.message)
    expect(transferred.data.flow.nodes.map((node) => node.status)).toEqual([
      'completed',
      'ready',
      'blocked',
      'blocked',
    ])
    expect((await record(transferred.data.updatedAt, { ...transfer, count: 2 })).success).toBe(
      false,
    )
    expect((await complete(1)).success).toBe(false)
    const openApp = { step: 'open-app', outcome: 'completed', note: '前台已核对' } as const
    expect(
      (await record(transferred.data.updatedAt, { ...openApp, packageName: 'com.zhihu.android' }))
        .success,
    ).toBe(false)
    const lockedNote = await record(transferred.data.updatedAt, {
      step: 'open-app',
      outcome: 'failed',
      note: '手机处于锁屏状态',
    })
    if (!lockedNote.success) throw Error(lockedNote.error.message)
    expect(lockedNote.data.flow.nodes[0]!.status).toBe('completed')
    expect(lockedNote.data.flow.nodes[1]!.lastResultNote).toBe('手机处于锁屏状态')
    const opened = await record(lockedNote.data.updatedAt, { ...openApp, packageName: CSDN })
    if (!opened.success) throw Error(opened.error.message)
    expect((await complete(3)).success).toBe(false)
    expect((await complete(2)).success).toBe(true)
    expect((await complete(3)).success).toBe(true)
    await service.flush()
    const reloaded = createService(directory)
    await reloaded.load()
    const snapshot = reloaded.getProjectSnapshot(WORKSPACE_ID)
    if (!snapshot.success) throw Error(snapshot.error.message)
    expect(snapshot.data.affairs[0]).toMatchObject({
      id: a.id,
      phoneDelivery: input.phoneDelivery,
      status: 'completed',
    })
    expect(snapshot.data.affairs[0].articlePublishing).toBeUndefined()
    expect((await reloaded.createAffair(input, WORKSPACE_ID)).success).toBe(false)
    await createDraftTask(directory, sourcePath, imagePath, {
      service: reloaded,
      accountId: SECOND_ACCOUNT_ID,
    })
    expect(
      (await reloaded.createAffair({ ...input, accountIds: [SECOND_ACCOUNT_ID] }, WORKSPACE_ID))
        .success,
    ).toBe(false)
  })

  it('rejects phone deliveries whose App is missing or belongs to another platform', async () => {
    const service = createService(directory)
    await service.load()
    const workspaceRef = { kind: 'local' as const, path: directory }
    const input = phoneInput(workspaceRef)
    const attempts = [
      { ...input, phoneDelivery: { serial: 'USB-1' } },
      { ...input, phoneDelivery: { serial: 'USB-1', packageName: ZHIHU, platform: 'zhihu' } },
      { ...input, phoneDelivery: { serial: 'USB-1', packageName: CSDN, platform: 'zhihu' } },
      {
        ...input,
        phoneDelivery: { serial: 'USB-1', packageName: 'com.evil.app', platform: 'csdn' },
      },
      { ...input, nodeTitles: ['传送', '手工投稿', '登记凭据'] },
    ]
    for (const attempt of attempts) {
      const result = await service.createAffair(attempt as never, WORKSPACE_ID)
      expect(result.success).toBe(false)
    }
    expect((await service.createAffair(input, WORKSPACE_ID)).success).toBe(true)
  })

  it('keeps legacy three-step phone deliveries readable and completable', async () => {
    const service = createService(directory)
    await service.load()
    const workspaceRef = { kind: 'local' as const, path: directory }
    const created = await service.createAffair(phoneInput(workspaceRef), WORKSPACE_ID)
    if (!created.success) throw Error(created.error.message)
    await service.flush()
    // 把刚创建的事务改写成旧版三步事务：只有 serial，没有打开 App 这一步。
    const file = join(directory, 'affairs.json')
    const raw = JSON.parse(await readFile(file, 'utf8')) as WebAffairSnapshot
    const legacy = raw.affairs.find((item) => item.id === created.data.id)!
    const [first, , manual, credential] = legacy.flow.nodes
    legacy.phoneDelivery = { serial: 'USB-1' }
    legacy.flow.nodes = [first!, manual!, credential!]
    legacy.flow.edges = [
      { id: randomUUID(), fromNodeId: first!.id, toNodeId: manual!.id },
      { id: randomUUID(), fromNodeId: manual!.id, toNodeId: credential!.id },
    ]
    await writeFile(file, JSON.stringify(raw))
    const reloaded = createService(directory)
    await reloaded.load()
    const snapshot = reloaded.getProjectSnapshot(WORKSPACE_ID)
    if (!snapshot.success) throw Error(snapshot.error.message)
    const affair = snapshot.data.affairs.find((item) => item.id === legacy.id)!
    expect(affair.phoneDelivery).toEqual({ serial: 'USB-1' })
    const complete = (i: number) =>
      reloaded.updateNode(
        {
          workspaceRef,
          affairId: affair.id,
          nodeId: affair.flow.nodes[i]!.id,
          status: 'completed',
          resultNote: '本人登记',
        },
        WORKSPACE_ID,
      )
    expect((await complete(0)).success).toBe(false)
    expect(
      (
        await reloaded.recordPhoneDeviceStep(affair.id, WORKSPACE_ID, affair.updatedAt, {
          step: 'open-app',
          outcome: 'failed',
          note: '旧事务没有 App',
        })
      ).success,
    ).toBe(false)
    const transferred = await reloaded.recordPhoneDeviceStep(
      affair.id,
      WORKSPACE_ID,
      affair.updatedAt,
      { step: 'transfer', outcome: 'completed', count: 2, note: '已传送' },
    )
    expect(transferred.success).toBe(true)
    expect((await complete(1)).success).toBe(true)
    const done = await complete(2)
    if (!done.success) throw Error(done.error.message)
    expect(done.data.status).toBe('completed')
  })

  it.each(['draft', 'running', 'result-unknown'] as const)(
    'allows background cleanup only for inactive publication with no unknown submission (%s)',
    async (stage) => {
      const created =
        stage === 'running'
          ? await createStartedTask(directory, sourcePath, imagePath)
          : await createDraftTask(directory, sourcePath, imagePath)
      const snapshot = Reflect.get(created.service, 'snapshot') as WebAffairSnapshot
      const affair = snapshot.affairs[0]
      if (stage === 'result-unknown') {
        affair.articlePublishing!.publication.status = 'result-unknown'
      }
      const result = await created.service.archiveWork(
        {
          action: 'archive',
          path: directory,
          closed: true,
          workspaceId: WORKSPACE_ID,
          id: affair.id,
          updatedAt: affair.updatedAt,
        },
        async () => {},
      )
      expect(result.success).toBe(stage === 'draft')
      if (stage === 'draft') {
        const late = await created.service.startAttempt(
          {
            workspaceRef: { kind: 'local', path: directory },
            affairId: affair.id,
            nodeId: affair.flow.nodes[0].id,
            accountId: ACCOUNT_ID,
          },
          WORKSPACE_ID,
        )
        expect(late.success).toBe(false)
      }
      await created.service.flush()
    },
  )

  it('refuses any publish action while a short-work task holds publishing at the draft', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath, true)
    const internal = Reflect.get(created.service, 'snapshot') as WebAffairSnapshot
    const state = internal.affairs.find((a) => a.id === created.affairId)!.articlePublishing!
    expect(state.publishHold?.heldAt).toBeTruthy()
    state.execution.currentStepId = 'publish'
    state.assets = state.assets.map((asset) => ({ ...asset, status: 'uploaded' }))
    const result = await created.service.reserveArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      created.reporter.executionGeneration,
      'publish',
      'final',
      '77777777-7777-4777-8777-777777777777',
      WORKSPACE_ID,
    )
    expect(result).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('未获得用户授权') },
    })
    expect(state.sideEffects.some((effect) => effect.kind === 'publish')).toBe(false)
  })

  it.each(['published', 'waiting-human', 'result-unknown'] as const)(
    'projects completed CSDN plan without erasing the old unknown effect: %s',
    async (status) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      const internal = Reflect.get(created.service, 'snapshot') as WebAffairSnapshot
      const state = internal.affairs.find((a) => a.id === created.affairId)!.articlePublishing!
      state.execution.status = status
      state.publication.status = status === 'published' ? 'published' : 'result-unknown'
      state.sideEffects = [
        {
          key: 'historical-unknown',
          affairId: created.affairId,
          attemptId: created.attemptId,
          executionGeneration: 1,
          kind: 'publish',
          targetId: 'final',
          status: 'result-unknown',
          reservedAt: '2026-09-27T00:00:00Z',
          dispatchedAt: '2026-09-27T00:00:01Z',
        },
      ]
      const checkpoint = state.checkpoints.find((c) => c.stepId === 'verify-publication')!
      checkpoint.status = 'completed'
      checkpoint.details = [
        {
          id: 'publication.verify',
          status: 'completed',
          evidence: 'trusted public body and gallery',
          observedAt: '2026-09-28T00:00:00Z',
          generation: 2,
          recheck: {
            status: 'unknown',
            evidence: 'old dispatch',
            observedAt: '2026-09-28T00:00:01Z',
            generation: 2,
          },
        },
      ]
      const view = created.service.getProjectSnapshot(WORKSPACE_ID)
      if (!view.success) throw new Error('missing view')
      const projected = view.data.affairs.find((a) => a.id === created.affairId)!.articlePublishing!
      expect(
        projected.checkpoints.find((c) => c.stepId === 'verify-publication')!.details![0]
          .recheck === undefined,
      ).toBe(status === 'published')
      expect(checkpoint.details[0].recheck?.status).toBe('unknown')
      expect(projected.sideEffects).toEqual(state.sideEffects)
      expect(projected.publication).toEqual(state.publication)
      expect(projected.execution).toEqual(state.execution)
    },
  )

  it.each([
    'authorized',
    'ordinary',
    'stale',
    'wrong-key',
    'missing-draft',
    'unknown-upload',
    'incomplete',
    'already-published',
    'used',
  ] as const)('keeps CSDN original-draft retry bounded and preserves history: %s', async (mode) => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const snapshot: WebAffairSnapshot = JSON.parse(
      await readFile(join(directory, 'affairs.json'), 'utf8'),
    )
    const affair = snapshot.affairs.find((a) => a.id === created.affairId)!
    const p = affair.articlePublishing!
    const now = new Date().toISOString()
    p.draft = {
      platformDraftId: '123456789',
      platformAccountId: 'csdn:owner',
      url: 'https://mp.csdn.net/mp_blog/creation/editor/123456789',
      normalizedTitle: p.fields.title,
      lastVerifiedAt: now,
    }
    p.execution.status = 'result-unknown'
    p.publication = { status: 'result-unknown' }
    affair.attempts[0].status = 'interrupted'
    p.checkpoints.forEach((step) => {
      step.status = ['publish', 'verify-publication'].includes(step.stepId)
        ? 'needs-reconcile'
        : 'completed'
    })
    p.assets.forEach((asset) => {
      asset.status = 'uploaded'
      asset.platformUrl = 'https://i-blog.csdnimg.cn/direct/original.png'
      asset.verifiedAt = now
    })
    p.sideEffects = [
      {
        key: 'old-final',
        affairId: affair.id,
        attemptId: created.attemptId,
        executionGeneration: p.execution.currentGeneration,
        kind: 'publish',
        targetId: 'final',
        status: 'result-unknown',
        reservedAt: now,
        dispatchedAt: now,
      },
      {
        key: 'old-save',
        affairId: affair.id,
        attemptId: created.attemptId,
        executionGeneration: p.execution.currentGeneration,
        kind: 'save-draft',
        targetId: 'initial-draft:save',
        status: 'result-unknown',
        reservedAt: now,
        dispatchedAt: now,
      },
    ]
    if (mode === 'missing-draft') delete p.draft
    if (mode === 'unknown-upload') p.assets[0].status = 'result-unknown'
    if (mode === 'incomplete') p.checkpoints[0].status = 'pending'
    if (mode === 'already-published')
      p.publication.url = 'https://blog.csdn.net/owner/article/details/123456789'
    if (mode === 'used')
      p.csdnRetry = {
        attemptId: created.attemptId,
        executionGeneration: p.execution.currentGeneration,
        previousEffectKey: 'old-final',
        draftId: '123456789',
        authorizedAt: now,
      }
    const old = structuredClone(p)
    Reflect.set(created.service, 'snapshot', snapshot)
    const result = await created.service.acquireArticlePublishingAttempt(
      affair.id,
      WORKSPACE_ID,
      mode === 'ordinary'
        ? undefined
        : {
            previousEffectKey: mode === 'wrong-key' ? 'different' : 'old-final',
            observedGeneration: p.execution.currentGeneration + (mode === 'stale' ? 1 : 0),
            acceptPossibleDuplicate: true,
          },
    )
    expect(result.success, JSON.stringify(result)).toBe(['authorized', 'ordinary'].includes(mode))
    if (!result.success) return
    const next = result.data.articlePublishing!
    expect(next.sideEffects).toEqual(old.sideEffects)
    expect(next.assets).toEqual(old.assets)
    expect(next.draft?.platformDraftId).toBe('123456789')
    expect(next.publication.status).toBe('result-unknown')
    expect(next.execution.currentStepId).toBe(
      mode === 'authorized' ? 'open-editor' : 'verify-publication',
    )
    expect(hasCsdnRetryAuthorization(next)).toBe(mode === 'authorized')
    if (mode === 'authorized') {
      expect(next.draft?.recovery?.status).toBe('locating')
      expect(next.checkpoints.every((step) => step.status === 'pending')).toBe(true)
      expect(eligibleCsdnRetryEffect(next)).toBeUndefined()
      for (const handoff of [false, true]) {
        const currentSnapshot: WebAffairSnapshot = structuredClone(
          Reflect.get(created.service, 'snapshot'),
        )
        const current = currentSnapshot.affairs.find((a) => a.id === affair.id)!
        const state = current.articlePublishing!
        const attempt = current.attempts.find((a) => a.id === created.attemptId)!
        state.execution.status = handoff ? 'waiting-human' : 'interrupted'
        state.execution.currentStepId = 'fill-fields'
        state.execution.lastAgentRunId = undefined
        state.execution.lastBrowserTaskRunId = undefined
        state.checkpoints.find((c) => c.stepId === 'fill-fields')!.status = handoff
          ? 'waiting-human'
          : 'needs-reconcile'
        attempt.status = handoff ? 'waiting-human' : 'interrupted'
        Reflect.set(created.service, 'snapshot', currentSnapshot)
        const resumed = await created.service.acquireArticlePublishingAttempt(
          affair.id,
          WORKSPACE_ID,
        )
        expect(resumed.success, JSON.stringify(resumed)).toBe(true)
        if (!resumed.success) throw new Error('resume failed')
        expect(hasCsdnRetryAuthorization(resumed.data.articlePublishing!)).toBe(true)
        expect(resumed.data.articlePublishing!.execution.currentStepId).not.toBe(
          'verify-publication',
        )
        expect(resumed.data.articlePublishing!.sideEffects).toEqual(old.sideEffects)
      }
      const changed = structuredClone(next)
      changed.draft!.platformDraftId = '987654321'
      expect(hasCsdnRetryAuthorization(changed)).toBe(false)
      next.sideEffects.push({
        ...old.sideEffects[0],
        key: 'new-final',
        executionGeneration: next.execution.currentGeneration,
      })
      expect(hasCsdnRetryAuthorization(next)).toBe(false)
    }
  })

  it('persists bounded tag reduction in the same task and rejects stale or cross-workspace requests', async () => {
    const task = await createStartedTask(directory, sourcePath, imagePath)
    const store = new WebAffairStore(join(directory, 'affairs.json'))
    const snapshot = await store.load()
    const affair = snapshot.affairs.find((a) => a.id === task.affairId)!
    const state = affair.articlePublishing!
    state.adapterId = 'juejin'
    state.fields.tags = ['人工智能', '智能眼镜', '独立开发']
    state.execution.status = 'interrupted'
    state.execution.currentStepId = 'fill-fields'
    affair.attempts[0].status = 'interrupted'
    await store.save(snapshot, { changedAffairIds: [affair.id] })
    const service = createService(directory)
    await service.load()
    const input = {
      workspaceRef: { kind: 'local' as const, path: directory },
      affairId: affair.id,
      attemptId: affair.attempts[0].id,
      executionGeneration: state.execution.currentGeneration,
      launchOperationId: state.execution.currentLaunchOperationId!,
      expectedTags: state.fields.tags,
      tags: ['人工智能'],
    }
    expect((await service.reduceArticlePublishingTags(input, randomUUID())).success).toBe(false)
    expect(
      (
        await service.reduceArticlePublishingTags(
          { ...input, executionGeneration: 99 },
          WORKSPACE_ID,
        )
      ).success,
    ).toBe(false)
    const results = await Promise.all([
      service.reduceArticlePublishingTags(input, WORKSPACE_ID),
      service.reduceArticlePublishingTags(input, WORKSPACE_ID),
    ])
    expect(results.map((r) => r.success)).toEqual([true, false])
    const persisted = (await store.load()).affairs.find((a) => a.id === task.affairId)!
    expect(persisted.articlePublishing?.fields.tags).toEqual(['人工智能'])
    expect(persisted.articlePublishing?.assets).toEqual(state.assets)
    expect(persisted.attempts).toEqual(affair.attempts)
    expect(persisted.events.at(-1)?.summary).toContain('用户删减未提交标签')
  })

  it('creates a Toutiao original-draft task without claiming restored, saved or published', async () => {
    const registered = resources()
    registered.websites[0].origin = 'https://mp.toutiao.com'
    registered.websites[0].entryUrl = 'https://mp.toutiao.com/profile_v4/'
    const service = new WebAffairService(
      () => registered,
      new WebAffairStore(join(directory, 'toutiao.json')),
    )
    await service.load()
    const input = {
      preview: {
        source: { markdownPath: sourcePath, modifiedAt: Date.now(), size: 36 },
        title: 'Article',
        summary: '',
        assets: [],
        blockers: [],
        warnings: [],
      },
      accountId: ACCOUNT_ID,
      fields: { title: 'Article', summary: '', tags: [], category: '' },
      workspaceRef: { kind: 'local' as const, path: directory },
    }
    expect(await service.createArticlePublishingAffair(input, WORKSPACE_ID)).toMatchObject({
      success: false,
    })
    const created = await service.createArticlePublishingAffair(
      {
        ...input,
        existingDraft: {
          url: 'https://mp.toutiao.com/profile_v4/weitoutiao/publish?draft_id=1876018407641100',
          platformAccountId: '3777529577766638',
        },
      },
      WORKSPACE_ID,
    )
    expect(created.success).toBe(true)
    if (!created.success) throw new Error(created.error.message)
    expect(created.data.articlePublishing).toMatchObject({
      adapterId: 'toutiao',
      publication: { status: 'not-started' },
      draft: { platformDraftId: '1876018407641100' },
    })
    expect(created.data.articlePublishing?.checkpoints.every((c) => c.status === 'pending')).toBe(
      true,
    )
    expect(
      created.data.articlePublishing?.checkpoints.find((c) => c.stepId === 'fill-fields')?.label,
    ).toContain('首发')
    await service.flush()
  })

  it.each([
    ['weibo', false],
    ['weibo', true],
    ['bilibili', false],
    ['bilibili', true],
  ] as const)(
    'creates a %s task with explicit allowPublish=%s without a fake draft or duplicate composer',
    async (platform, allowPublish) => {
      const registered = resources()
      registered.websites[0].origin =
        platform === 'bilibili' ? 'https://passport.bilibili.com' : 'https://weibo.com'
      registered.websites[0].entryUrl =
        platform === 'bilibili' ? 'https://passport.bilibili.com/register' : 'https://weibo.com/'
      const service = new WebAffairService(
        () => registered,
        new WebAffairStore(join(directory, 'weibo.json')),
      )
      await service.load()
      const input = {
        preview: {
          source: { markdownPath: sourcePath, modifiedAt: Date.now(), size: 36 },
          title: 'Article',
          summary: '',
          assets: [],
          blockers: [],
          warnings: [],
        },
        accountId: ACCOUNT_ID,
        composer: { platformAccountId: '5961101548', allowPublish },
        fields: { title: 'Article', summary: '', tags: [], category: '' },
        workspaceRef: { kind: 'local' as const, path: directory },
      }
      expect(
        await service.createArticlePublishingAffair(
          { ...input, composer: { ...input.composer, platformAccountId: 'invalid' } },
          WORKSPACE_ID,
        ),
      ).toMatchObject({ success: false })
      expect(
        await service.createArticlePublishingAffair(
          {
            ...input,
            existingDraft: { url: 'https://weibo.com/', platformAccountId: '5961101548' },
          },
          WORKSPACE_ID,
        ),
      ).toMatchObject({ success: false })
      const created = await service.createArticlePublishingAffair(input, WORKSPACE_ID)
      expect(created.success).toBe(true)
      if (!created.success) throw new Error(created.error.message)
      expect(created.data.articlePublishing?.draft).toBeUndefined()
      expect(created.data.articlePublishing?.publication).toEqual({ status: 'not-started' })
      expect(
        created.data.articlePublishing?.checkpoints.find((c) => c.stepId === 'save-draft')?.label,
      ).toContain('不代表平台已保存')
      expect(await service.createArticlePublishingAffair(input, WORKSPACE_ID)).toMatchObject({
        success: false,
      })
      await service.flush()
    },
  )

  it.each(['accepted', 'stale', 'wrong-account', 'not-dispatched'] as const)(
    'binds only a current dispatched XHS receipt without declaring publication: %s',
    async (scenario) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await created.service.flush()
      const snapshot = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
      const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)!
      const publishing = affair.articlePublishing!
      const draftId = '071c3c48-ca3e-49c3-bb52-a43c1a73def8',
        uid = '65361844000000000301e75a'
      publishing.adapterId = 'xiaohongshu'
      publishing.draft = {
        platformDraftId: draftId,
        platformAccountId: uid,
        url: 'https://creator.xiaohongshu.com/publish/publish?target=image',
        normalizedTitle: 'Article',
      }
      publishing.publication = { status: 'dispatched' }
      const effect = {
        key: 'xhs-submit',
        affairId: affair.id,
        attemptId: created.attemptId,
        executionGeneration: publishing.execution.currentGeneration,
        kind: 'publish' as const,
        targetId: 'publish',
        status: scenario === 'not-dispatched' ? ('reserved' as const) : ('dispatched' as const),
        reservedAt: new Date().toISOString(),
        dispatchedAt: new Date().toISOString(),
        browserTaskRunId: '77777777-7777-4777-8777-777777777777',
      }
      publishing.sideEffects = [effect]
      Reflect.set(created.service, 'snapshot', snapshot)
      const result = await created.service.recordXiaohongshuSubmissionReceipt(
        {
          affairId: affair.id,
          attemptId: created.attemptId,
          executionGeneration: effect.executionGeneration + (scenario === 'stale' ? 1 : 0),
          browserTaskRunId: '77777777-7777-4777-8777-777777777777',
          sideEffectKey: effect.key,
          draftId,
          uid: scenario === 'wrong-account' ? 'other' : uid,
          noteId: '6a8ed725000000002102ea10',
        },
        WORKSPACE_ID,
      )
      expect(result.success, JSON.stringify(result.success ? null : result.error)).toBe(
        scenario === 'accepted',
      )
      if (result.success) {
        expect(result.data.articlePublishing?.publication.status).toBe('dispatched')
        expect(result.data.articlePublishing?.publication.url).toBe(
          'https://www.xiaohongshu.com/explore/6a8ed725000000002102ea10',
        )
        expect(result.data.articlePublishing?.sideEffects[0].status).toBe('verified')
      }
      await created.service.flush()
    },
  )

  it.each([
    'accepted',
    'stale',
    'wrong-account',
    'wrong-post',
    'wrong-image',
    'not-dispatched',
    'cancelled',
  ] as const)(
    'binds a Toutiao management result without declaring the public body verified: %s',
    async (scenario) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await created.service.flush()
      const snapshot = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
      const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)!
      const p = affair.articlePublishing!
      const attempt = affair.attempts.find((a: { id: string }) => a.id === created.attemptId)!
      p.adapterId = 'toutiao'
      p.draft = { platformAccountId: '12345', platformDraftId: '123456' }
      p.publication = { status: 'result-unknown' }
      p.assets.forEach((a: { platformUrl: string }, i: number) => {
        a.platformUrl = `https://p3-sign.toutiaoimg.com/tos-cn-i-ezhpy3drpa/${String(i + 1).repeat(32)}`
      })
      p.sideEffects = [
        {
          key: 'toutiao-submit',
          affairId: affair.id,
          attemptId: attempt.id,
          executionGeneration: attempt.executionGeneration,
          kind: 'publish',
          targetId: 'final',
          status: scenario === 'not-dispatched' ? 'reserved' : 'result-unknown',
          reservedAt: new Date().toISOString(),
          dispatchedAt: new Date().toISOString(),
          browserTaskRunId: attempt.browserTaskRunId,
        },
      ]
      Reflect.set(created.service, 'snapshot', snapshot)
      const result = await created.service.recordToutiaoPublicationLocation(
        {
          workspaceId: WORKSPACE_ID,
          affairId: affair.id,
          attemptId: attempt.id,
          executionGeneration: attempt.executionGeneration + (scenario === 'stale' ? 1 : 0),
          launchOperationId: attempt.launchOperationId,
          uid: scenario === 'wrong-account' ? '54321' : '12345',
          url: `https://www.toutiao.com/w/${scenario === 'wrong-post' ? '55555' : '123456'}/`,
          imageUrls:
            scenario === 'wrong-image'
              ? []
              : p.assets.map((a: { platformUrl: string }) => a.platformUrl),
        },
        () => scenario !== 'cancelled',
      )
      expect(result.success, JSON.stringify(result.success ? null : result.error)).toBe(
        scenario === 'accepted',
      )
      if (result.success) {
        expect(result.data.articlePublishing?.publication.status).toBe('result-unknown')
        expect(result.data.articlePublishing?.publication.url).toBe(
          'https://www.toutiao.com/w/123456/',
        )
        expect(result.data.articlePublishing?.sideEffects[0].status).toBe('verified')
        expect(
          result.data.articlePublishing?.checkpoints.find((c) => c.stepId === 'publish')?.status,
        ).toBe('completed')
        const handoff = await created.service.handoffAttempt(
          {
            workspaceRef: { kind: 'local', path: directory },
            affairId: affair.id,
            attemptId: attempt.id,
            reason: '公开页面暂时不可见',
          },
          WORKSPACE_ID,
        )
        expect(handoff.success).toBe(true)
        const resumed = await created.service.resumeArticlePublishingAfterHandoff(
          affair.id,
          attempt.id,
          WORKSPACE_ID,
        )
        expect(resumed.success).toBe(true)
        if (resumed.success) {
          expect(resumed.data.articlePublishing?.execution.currentStepId).toBe('verify-publication')
          expect(resumed.data.articlePublishing?.draft?.recovery?.executionGeneration).not.toBe(
            resumed.data.articlePublishing?.execution.currentGeneration,
          )
          expect(resumed.data.articlePublishing?.executionProtocol.current).toBeUndefined()
          expect(resumed.data.articlePublishing?.sideEffects).toHaveLength(1)
        }
      }
      await created.service.flush()
    },
  )

  it.each([
    'current',
    'stale',
    'other-url',
    'wrong-image',
    'changed-page',
    'not-published',
  ] as const)(
    'refreshes public image detail from new evidence without reopening the completed task: %s',
    async (mode) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await created.service.flush()
      const snapshot = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
      const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)!
      const p = affair.articlePublishing
      const attempt = affair.attempts.find((a: { id: string }) => a.id === created.attemptId)!
      affair.status = 'completed'
      affair.flow.nodes.forEach((n: { status: string }) => {
        n.status = 'completed'
      })
      attempt.status = 'succeeded'
      p.adapterId = 'toutiao'
      p.execution.status = 'published'
      delete p.execution.currentStepId
      delete p.executionProtocol.current
      p.publication = {
        status: mode === 'not-published' ? 'result-unknown' : 'published',
        url: 'https://www.toutiao.com/w/123456/',
      }
      p.checkpoints.forEach((c: { status: string }) => {
        c.status = 'completed'
      })
      p.assets.forEach((a: { platformUrl: string; status: string }, i: number) => {
        a.platformUrl = `https://p3-sign.toutiaoimg.com/tos-cn-i-ezhpy3drpa/${String(i + 1).repeat(32)}`
        a.status = 'uploaded'
      })
      Reflect.set(created.service, 'snapshot', snapshot)
      const result = await created.service.recordPublishedArticleImages(
        {
          workspaceId: WORKSPACE_ID,
          affairId: affair.id,
          attemptId: attempt.id,
          executionGeneration: attempt.executionGeneration + (mode === 'stale' ? 1 : 0),
          launchOperationId: attempt.launchOperationId,
          url: mode === 'other-url' ? 'https://www.toutiao.com/w/999999/' : p.publication.url,
          images: p.assets.map((a: { platformUrl: string }) => ({
            src: a.platformUrl,
            actualSrc: mode === 'wrong-image' ? 'other' : a.platformUrl,
            matches: true,
          })),
        },
        () => mode !== 'changed-page',
      )
      expect(result.success, JSON.stringify(result.success ? null : result.error)).toBe(
        mode === 'current',
      )
      if (result.success) {
        expect(result.data.status).toBe('completed')
        expect(result.data.attempts.find((a) => a.id === attempt.id)?.status).toBe('succeeded')
        expect(result.data.articlePublishing?.execution.status).toBe('published')
        const details =
          result.data.articlePublishing?.checkpoints.flatMap((c) => c.details ?? []) ?? []
        for (const asset of p.assets)
          expect(details.find((d) => d.id === `asset.${asset.id}.published`)?.status).toBe(
            'completed',
          )
      }
      await created.service.flush()
    },
  )

  it.each([
    'accepted',
    'active-run',
    'active-stale-effect',
    'stale',
    'wrong-account',
    'wrong-image',
    'no-images',
    'not-dispatched',
    'duplicate-send',
    'wrong-step',
    'changed-page',
    'conflicting-url',
  ] as const)(
    'recovers a Weibo public location without granting another send: %s',
    async (mode) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await created.service.flush()
      const snapshot = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
      const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)!
      const p = affair.articlePublishing
      const attempt = affair.attempts.find((a: { id: string }) => a.id === created.attemptId)!
      attempt.executionGeneration += 1
      p.execution.currentGeneration = attempt.executionGeneration
      p.adapterId = 'weibo'
      p.composer = { platformAccountId: '5961101548', allowPublish: true }
      p.execution.currentStepId = mode === 'wrong-step' ? 'publish' : 'verify-publication'
      p.publication = {
        status: 'result-unknown',
        ...(mode === 'conflicting-url' ? { url: 'https://weibo.com/5961101548/Other123' } : {}),
      }
      p.assets.forEach((a: { platformUrl: string }, i: number) => {
        a.platformUrl = `https://wx1.sinaimg.cn/large/image${i}.jpg`
      })
      p.sideEffects = [
        {
          key: 'weibo-original-send',
          affairId: affair.id,
          attemptId: attempt.id,
          executionGeneration: attempt.executionGeneration - 1,
          kind: 'publish',
          targetId: 'final',
          status: 'result-unknown',
          reservedAt: new Date().toISOString(),
          ...(mode === 'not-dispatched' ? {} : { dispatchedAt: new Date().toISOString() }),
        },
      ]
      if (mode === 'duplicate-send') p.sideEffects.push({ ...p.sideEffects[0], key: 'second' })
      if (mode.startsWith('active-')) {
        p.execution.status = 'running'
        p.execution.currentStepId = 'publish'
        p.publication.status = 'dispatched'
        attempt.browserTaskRunId = '55555555-5555-4555-8555-555555555555'
        p.sideEffects[0].browserTaskRunId = '55555555-5555-4555-8555-555555555555'
        p.sideEffects[0].status = 'dispatched'
        if (mode === 'active-run')
          p.sideEffects[0].executionGeneration = attempt.executionGeneration
      }
      Reflect.set(created.service, 'snapshot', snapshot)
      if (mode === 'active-run') {
        const saved = await created.service.recordWeiboRequestShape(
          {
            ...created.reporter,
            executionGeneration: attempt.executionGeneration,
            browserTaskRunId: attempt.browserTaskRunId,
          },
          'weibo-original-send',
          '候选写请求结构 /ajax/add photos=array[3]',
        )
        if (!saved.success) throw Error(saved.error.message)
      }
      const result = await created.service.recordWeiboPublicationLocation(
        {
          workspaceId: WORKSPACE_ID,
          affairId: affair.id,
          attemptId: attempt.id,
          executionGeneration: attempt.executionGeneration + (mode === 'stale' ? 1 : 0),
          launchOperationId: attempt.launchOperationId,
          uid: mode === 'wrong-account' ? '1234567890' : '5961101548',
          url: 'https://weibo.com/5961101548/RhYvweFVk',
          imageUrls:
            mode === 'no-images'
              ? []
              : p.assets.map(
                  (_a: unknown, i: number) =>
                    `https://wx2.sinaimg.cn/bmiddle/${mode === 'wrong-image' ? 'other' : `image${i}`}.jpg`,
                ),
        },
        () => mode !== 'changed-page',
      )
      expect(result.success, JSON.stringify(result.success ? null : result.error)).toBe(
        mode === 'accepted' || mode === 'active-run',
      )
      if (result.success) {
        expect(result.data.articlePublishing?.publication.status).toBe(
          mode === 'active-run' ? 'dispatched' : 'result-unknown',
        )
        expect(result.data.articlePublishing?.execution.currentStepId).toBe(
          mode === 'active-run' ? 'publish' : 'verify-publication',
        )
        if (mode === 'active-run')
          expect(
            result.data.articlePublishing?.checkpoints
              .flatMap((c) => c.details ?? [])
              .find((d) => d.id === 'publish.dispatch')?.evidence,
          ).toContain('photos=array[3]')
        expect(result.data.articlePublishing?.sideEffects).toHaveLength(1)
        expect(result.data.articlePublishing?.sideEffects[0]).toMatchObject({
          key: 'weibo-original-send',
          status: 'verified',
          executionGeneration: attempt.executionGeneration - (mode === 'active-run' ? 0 : 1),
        })
      }
      await created.service.flush()
    },
  )

  it.each([
    'accepted',
    'missing-evidence',
    'stale-page',
    'running',
    'submitted',
    'reserved-publish',
  ] as const)(
    'requires current editor evidence for a Weibo missing-image confirmation: %s',
    async (mode) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await prepareUploadCheckpoint(created)
      await dispatchUploadEffect(created, 1)
      await created.service.flush()
      const snapshot = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
      const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)!
      const state = affair.articlePublishing
      state.adapterId = 'weibo'
      state.composer = { platformAccountId: '5961101548', allowPublish: true }
      delete state.draft
      state.execution.status = mode === 'running' ? 'running' : 'interrupted'
      state.execution.currentStepId = 'upload-assets'
      state.publication.status = mode === 'submitted' ? 'dispatched' : 'not-started'
      const asset = state.assets.find((a: { id: string }) => a.id === created.assetId)!
      asset.status = 'reconciling'
      if (mode === 'reserved-publish')
        state.sideEffects.push({
          ...state.sideEffects[0],
          key: 'reserved-send',
          kind: 'publish',
          targetId: 'final',
          status: 'reserved',
          dispatchedAt: undefined,
        })
      Reflect.set(created.service, 'snapshot', snapshot)
      const result = await created.service.resolveArticlePublishingAsset(
        created.affairId,
        created.assetId,
        'missing',
        WORKSPACE_ID,
        undefined,
        mode === 'missing-evidence' ? undefined : () => mode !== 'stale-page',
      )
      expect(result.success, JSON.stringify(result.success ? null : result.error)).toBe(
        mode === 'accepted',
      )
      if (result.success) {
        expect(
          result.data.articlePublishing?.assets.find((a) => a.id === created.assetId),
        ).toMatchObject({
          status: 'retryable-failed',
          manualResolution: { status: 'missing' },
        })
        expect(result.data.articlePublishing?.publication.status).toBe('not-started')
      }
      await created.service.flush()
    },
  )

  it.each([
    'accepted',
    'stale',
    'late-page',
    'wrong-account',
    'not-dispatched',
    'not-authorized',
  ] as const)(
    'binds only a current dispatched Weibo receipt without declaring publication: %s',
    async (scenario) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await created.service.flush()
      const snapshot = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
      const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)!
      const publishing = affair.articlePublishing!
      const uid = '5961101548'
      publishing.adapterId = 'weibo'
      delete publishing.draft
      publishing.composer = { platformAccountId: uid, allowPublish: scenario !== 'not-authorized' }
      publishing.publication = { status: 'dispatched' }
      const effect = {
        key: 'weibo-submit',
        affairId: affair.id,
        attemptId: created.attemptId,
        executionGeneration: publishing.execution.currentGeneration,
        kind: 'publish' as const,
        targetId: 'publish',
        status: scenario === 'not-dispatched' ? ('reserved' as const) : ('dispatched' as const),
        reservedAt: new Date().toISOString(),
        dispatchedAt: new Date().toISOString(),
        browserTaskRunId: '77777777-7777-4777-8777-777777777777',
      }
      publishing.sideEffects = [effect]
      Reflect.set(created.service, 'snapshot', snapshot)
      let current = true
      const pending = created.service.recordWeiboSubmissionReceipt(
        {
          affairId: affair.id,
          attemptId: created.attemptId,
          executionGeneration: effect.executionGeneration + (scenario === 'stale' ? 1 : 0),
          browserTaskRunId: '77777777-7777-4777-8777-777777777777',
          sideEffectKey: effect.key,
          uid: scenario === 'wrong-account' ? 'other' : uid,
          postId: 'RhAKon2wi',
        },
        WORKSPACE_ID,
        () => current,
      )
      if (scenario === 'late-page') current = false
      const result = await pending
      if (scenario === 'late-page') {
        const latest = created.service.getProjectSnapshot(WORKSPACE_ID)
        if (!latest.success) throw new Error(latest.error.message)
        expect(latest.data.affairs[0].articlePublishing?.publication.url).toBeUndefined()
        expect(latest.data.affairs[0].articlePublishing?.sideEffects[0].status).toBe('dispatched')
      }
      expect(result.success, JSON.stringify(result.success ? null : result.error)).toBe(
        scenario === 'accepted',
      )
      if (result.success) {
        expect(result.data.articlePublishing?.publication.status).toBe('dispatched')
        expect(result.data.articlePublishing?.publication.url).toBe(
          'https://weibo.com/5961101548/RhAKon2wi',
        )
        expect(result.data.articlePublishing?.sideEffects[0].status).toBe('verified')
      }
      await created.service.flush()
    },
  )

  it.each(['accepted', 'stale', 'wrong-account', 'not-dispatched', 'not-authorized'] as const)(
    'binds only a current dispatched Bilibili receipt without declaring publication: %s',
    async (scenario) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await created.service.flush()
      const snapshot = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
      const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)!
      const publishing = affair.articlePublishing!
      const uid = '5961101548'
      publishing.adapterId = 'bilibili'
      delete publishing.draft
      publishing.composer = { platformAccountId: uid, allowPublish: scenario !== 'not-authorized' }
      publishing.publication = { status: 'dispatched' }
      publishing.checkpoints.forEach((checkpoint: { stepId: string; status: string }) => {
        if (checkpoint.stepId === 'publish') checkpoint.status = 'running'
        else if (checkpoint.stepId !== 'verify-publication') checkpoint.status = 'completed'
      })
      publishing.execution.currentStepId = 'publish'
      const effect = {
        key: 'weibo-submit',
        affairId: affair.id,
        attemptId: created.attemptId,
        executionGeneration: publishing.execution.currentGeneration,
        kind: 'publish' as const,
        targetId: 'publish',
        status: scenario === 'not-dispatched' ? ('reserved' as const) : ('dispatched' as const),
        reservedAt: new Date().toISOString(),
        dispatchedAt: new Date().toISOString(),
        browserTaskRunId: '77777777-7777-4777-8777-777777777777',
      }
      publishing.sideEffects = [effect]
      Reflect.set(created.service, 'snapshot', snapshot)
      const result = await created.service.recordBilibiliSubmissionReceipt(
        {
          affairId: affair.id,
          attemptId: created.attemptId,
          executionGeneration: effect.executionGeneration + (scenario === 'stale' ? 1 : 0),
          browserTaskRunId: '77777777-7777-4777-8777-777777777777',
          sideEffectKey: effect.key,
          uid: scenario === 'wrong-account' ? 'other' : uid,
          postId: '1246694229973925912',
        },
        WORKSPACE_ID,
      )
      expect(result.success, JSON.stringify(result.success ? null : result.error)).toBe(
        scenario === 'accepted',
      )
      if (result.success) {
        expect(result.data.articlePublishing?.publication.status).toBe('dispatched')
        expect(result.data.articlePublishing?.publication.url).toBe(
          'https://t.bilibili.com/1246694229973925912',
        )
        expect(result.data.articlePublishing?.sideEffects[0].status).toBe('verified')
        expect(
          result.data.articlePublishing?.checkpoints.find((c) => c.stepId === 'publish')?.status,
        ).toBe('completed')
        expect(result.data.articlePublishing?.execution.currentStepId).toBe('verify-publication')
      }
      await created.service.flush()
    },
  )

  it.each(['verifying', 'completed'] as const)(
    'reopens Bilibili publication verification from %s while preserving its single submission receipt',
    async (verificationStatus) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await created.service.flush()
      const snapshot = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
      const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)!
      const publishing = affair.articlePublishing!
      const attempt = affair.attempts[0]
      const now = new Date().toISOString()
      publishing.adapterId = 'bilibili'
      delete publishing.draft
      publishing.composer = { platformAccountId: '5961101548', allowPublish: true }
      publishing.publication = {
        status: 'result-unknown',
        url: 'https://t.bilibili.com/1246694229973925912',
        observedAt: now,
      }
      publishing.execution.status = 'result-unknown'
      publishing.execution.currentStepId = 'verify-publication'
      attempt.status = 'interrupted'
      attempt.endedAt = now
      publishing.checkpoints.forEach((checkpoint: { stepId: string; status: string }) => {
        if (checkpoint.stepId === 'publish') checkpoint.status = 'waiting-human'
        else if (checkpoint.stepId === 'verify-publication') checkpoint.status = verificationStatus
        else checkpoint.status = 'completed'
      })
      publishing.sideEffects = [
        {
          key: 'legacy-receipted-bilibili-submit',
          affairId: affair.id,
          attemptId: attempt.id,
          executionGeneration: attempt.executionGeneration,
          kind: 'publish',
          targetId: 'final',
          status: 'verified',
          reservedAt: now,
          dispatchedAt: now,
          observedAt: now,
        },
      ]
      Reflect.set(created.service, 'snapshot', snapshot)

      const resumed = await created.service.resumeArticlePublishingAttempt(
        affair.id,
        attempt.id,
        WORKSPACE_ID,
      )
      expect(resumed.success, JSON.stringify(resumed)).toBe(true)
      if (!resumed.success) return
      expect(
        resumed.data.articlePublishing?.checkpoints.find((c) => c.stepId === 'publish'),
      ).toMatchObject({ status: 'completed' })
      expect(resumed.data.articlePublishing?.execution).toMatchObject({
        status: 'preparing',
        currentStepId: 'verify-publication',
      })

      const started = await created.service.markArticlePublishingAttemptStarted(
        affair.id,
        attempt.id,
        WORKSPACE_ID,
      )
      expect(started.success, JSON.stringify(started)).toBe(true)
      if (!started.success) return
      expect(started.data.articlePublishing?.execution.currentStepId).toBe('verify-publication')
      expect(
        started.data.articlePublishing?.checkpoints.find((c) => c.stepId === 'verify-publication'),
      ).toMatchObject({
        status: 'needs-reconcile',
        resumePolicy: 'reconcile-then-run',
      })
      expect(started.data.articlePublishing?.publication.status).toBe('result-unknown')
      expect(started.data.articlePublishing?.sideEffects).toEqual(publishing.sideEffects)
    },
  )

  it('ends an unknown Bilibili task after the public page proves an image-count mismatch', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const snapshot = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
    const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)!
    const publishing = affair.articlePublishing!
    publishing.adapterId = 'bilibili'
    delete publishing.draft
    publishing.composer = { platformAccountId: '5961101548', allowPublish: true }
    publishing.publication = { status: 'result-unknown' }
    publishing.execution.status = 'result-unknown'
    affair.attempts[0].status = 'interrupted'
    const effect = {
      key: 'unknown-bilibili-submit',
      affairId: affair.id,
      attemptId: created.attemptId,
      executionGeneration: publishing.execution.currentGeneration,
      kind: 'publish' as const,
      targetId: 'publish',
      status: 'result-unknown' as const,
      reservedAt: new Date().toISOString(),
      dispatchedAt: new Date().toISOString(),
    }
    publishing.sideEffects = [effect]
    Reflect.set(created.service, 'snapshot', snapshot)

    const result = await created.service.recordBilibiliMismatchedPublication(
      {
        affairId: affair.id,
        attemptId: created.attemptId,
        executionGeneration: effect.executionGeneration,
        sideEffectKey: effect.key,
        uid: '5961101548',
        url: 'https://t.bilibili.com/1246694229973925912',
        titleMatches: true,
        bodyMatches: true,
        expectedImages: 3,
        actualImages: 12,
      },
      WORKSPACE_ID,
    )

    expect(result.success, JSON.stringify(result)).toBe(true)
    if (!result.success) return
    expect(result.data.articlePublishing?.execution.status).toBe('failed')
    expect(result.data.articlePublishing?.publication).toMatchObject({
      status: 'published',
      url: 'https://t.bilibili.com/1246694229973925912',
    })
    expect(result.data.articlePublishing?.sideEffects[0].status).toBe('verified')
    expect(result.data.attempts[0].status).toBe('failed')
    expect(
      result.data.articlePublishing?.checkpoints.find((c) => c.stepId === 'verify-publication'),
    ).toMatchObject({ status: 'failed' })
  })

  it.each([
    'authorized',
    'ordinary',
    'stale',
    'attempted',
    'observed',
    'open-observer',
    'legacy',
    'legacy-reconciled',
    'other-platform',
    'second-explicit',
    'second-ordinary',
    'second-stale',
    'second-open-observer',
    'second-quota',
  ])('keeps unknown history while bounding explicit B站 retry: %s', async (mode) => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const snapshot = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
    const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)!
    const p = affair.articlePublishing!
    const second = mode.startsWith('second-')
    if (second) {
      p.execution.currentGeneration += 1
      affair.attempts.find((a: { id: string }) => a.id === created.attemptId).executionGeneration =
        p.execution.currentGeneration
    }
    p.adapterId = mode === 'other-platform' ? 'weibo' : 'bilibili'
    delete p.draft
    p.composer = { platformAccountId: '5961101548', allowPublish: true }
    p.publication = { status: 'result-unknown' }
    p.execution.status = 'result-unknown'
    affair.attempts.find((a: { id: string }) => a.id === created.attemptId).status = 'interrupted'
    for (const a of p.assets) {
      a.status = 'uploaded'
      a.platformUrl = 'https://i0.hdslb.com/bfs/new_dyn/old.png'
      a.uploadAttempts = [
        {
          number: 1,
          status: 'succeeded',
          startedAt: new Date().toISOString(),
          evidence: ['old upload verified'],
        },
      ]
      if (second) a.uploadAttempts.push({ ...a.uploadAttempts[0], number: 2 })
      if (mode === 'second-quota') a.uploadAttempts.push({ ...a.uploadAttempts[0], number: 3 })
    }
    const effect = {
      key: 'old-bilibili-submit',
      affairId: affair.id,
      attemptId: created.attemptId,
      executionGeneration: p.execution.currentGeneration,
      kind: 'publish',
      targetId: 'final',
      status: 'result-unknown',
      reservedAt: new Date().toISOString(),
      dispatchedAt: new Date().toISOString(),
      ...(['legacy', 'legacy-reconciled'].includes(mode)
        ? {}
        : {
            bilibiliSubmission: {
              confirmationAttempted: second || mode === 'attempted',
              requestObserved: second || mode === 'observed',
              observationEnded: !['open-observer', 'second-open-observer'].includes(mode),
              observedAt: new Date().toISOString(),
            },
          }),
    }
    if (mode === 'legacy-reconciled') {
      Object.assign(effect, {
        bilibiliPublicFeedAbsence: {
          uid: '5961101548',
          profileUrl: 'https://space.bilibili.com/5961101548/dynamic',
          observedItemCount: 1,
          reachedEnd: true,
          titleAbsent: true,
          observedAt: new Date().toISOString(),
        },
      })
    }
    p.sideEffects = [effect]
    if (second) {
      p.sideEffects.unshift({
        ...effect,
        key: 'before-explicit-retry',
        executionGeneration: effect.executionGeneration - 1,
        bilibiliSubmission: {
          confirmationAttempted: false,
          requestObserved: false,
          observationEnded: true,
          observedAt: new Date().toISOString(),
        },
      })
      p.bilibiliRetry = {
        attemptId: created.attemptId,
        executionGeneration: p.execution.currentGeneration,
        previousEffectKey: 'before-explicit-retry',
        authorizedAt: new Date().toISOString(),
      }
    }
    const historicalEffects = structuredClone(p.sideEffects)
    Reflect.set(created.service, 'snapshot', snapshot)
    const authorization = {
      previousEffectKey: effect.key,
      observedGeneration:
        p.execution.currentGeneration + (['stale', 'second-stale'].includes(mode) ? 1 : 0),
      acceptPossibleDuplicate: true as const,
    }
    const result = await created.service.acquireArticlePublishingAttempt(
      created.affairId,
      WORKSPACE_ID,
      ['ordinary', 'second-ordinary'].includes(mode) ? undefined : authorization,
    )
    if (
      ![
        'authorized',
        'ordinary',
        'legacy-reconciled',
        'second-explicit',
        'second-ordinary',
      ].includes(mode)
    ) {
      expect(result.success).toBe(false)
      return
    }
    expect(result.success, JSON.stringify(result)).toBe(true)
    if (!result.success) return
    const next = result.data.articlePublishing!
    expect(next.publication.status).toBe('result-unknown')
    expect(next.sideEffects).toEqual(historicalEffects)
    if (['authorized', 'legacy-reconciled', 'second-explicit'].includes(mode)) {
      const details = next.checkpoints.flatMap((checkpoint) => checkpoint.details ?? [])
      expect(details.find((detail) => detail.id === 'publish.dispatch')?.status).not.toBe('unknown')
      expect(details.find((detail) => detail.id === 'publish.preflight')?.status).not.toBe(
        'completed',
      )
      expect(
        details.find((detail) => detail.id === 'bilibili.submission.observation')?.status,
      ).not.toBe('completed')
    }
    expect(next.execution.currentStepId).toBe(
      ['authorized', 'legacy-reconciled', 'second-explicit'].includes(mode)
        ? 'open-editor'
        : 'verify-publication',
    )
    expect(hasBilibiliRetryAuthorization(next)).toBe(
      ['authorized', 'legacy-reconciled', 'second-explicit'].includes(mode),
    )
    expect(eligibleBilibiliRetryEffect(next)).toBeUndefined()
    if (mode === 'second-explicit') {
      const exhausted = structuredClone(next)
      exhausted.execution.status = 'result-unknown'
      exhausted.sideEffects.push({
        ...effect,
        key: 'third-submit',
        executionGeneration: next.execution.currentGeneration,
      } as never)
      expect(hasBilibiliRetryAuthorization(exhausted)).toBe(false)
      expect(eligibleBilibiliRetryEffect(exhausted)).toBeUndefined()
    }
    if (mode === 'authorized') {
      expect(next.assets[0].platformUrl).toBeUndefined()
      expect(next.assets[0].uploadAttempts[0].status).toBe('succeeded')
      expect(next.assets[0].uploadAttempts[0].evidence.join(' ')).toContain('old.png')
      expect(next.checkpoints.every((c) => c.status === 'pending')).toBe(true)
      await created.service.interruptArticlePublishingLaunch(
        created.affairId,
        created.attemptId,
        'pre-upload runtime stopped',
        WORKSPACE_ID,
      )
      const carried = await created.service.acquireArticlePublishingAttempt(
        created.affairId,
        WORKSPACE_ID,
      )
      expect(carried.success).toBe(true)
      if (carried.success) {
        expect(hasBilibiliRetryAuthorization(carried.data.articlePublishing!)).toBe(true)
        expect(carried.data.articlePublishing!.bilibiliRetry!.authorizedAt).toBe(
          next.bilibiliRetry!.authorizedAt,
        )
        expect(carried.data.articlePublishing!.publication.status).toBe('result-unknown')
      }

      const consumed = structuredClone(next)
      consumed.sideEffects.push({
        ...effect,
        key: 'new',
        executionGeneration: next.execution.currentGeneration,
        kind: 'publish',
        status: 'dispatched',
      })
      expect(hasBilibiliRetryAuthorization(consumed)).toBe(false)
      expect(
        (
          await created.service.acquireArticlePublishingAttempt(
            created.affairId,
            WORKSPACE_ID,
            authorization,
          )
        ).success,
      ).toBe(false)
    }
  })

  it('persists B站 observation facts monotonically without clearing unknown publication or granting a retry', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const snapshot = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
    const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)!
    const p = affair.articlePublishing!
    p.adapterId = 'bilibili'
    delete p.draft
    p.composer = { platformAccountId: '5961101548', allowPublish: true }
    p.publication = { status: 'result-unknown' }
    p.execution.status = 'result-unknown'
    affair.attempts.find((a: { id: string }) => a.id === created.attemptId).status = 'interrupted'
    const effect = {
      key: 'bilibili-submit',
      affairId: affair.id,
      attemptId: created.attemptId,
      executionGeneration: p.execution.currentGeneration,
      kind: 'publish',
      targetId: 'publish',
      status: 'result-unknown',
      reservedAt: new Date().toISOString(),
      dispatchedAt: new Date().toISOString(),
      browserTaskRunId: '77777777-7777-4777-8777-777777777777',
    }
    p.sideEffects = [effect]
    Reflect.set(created.service, 'snapshot', snapshot)
    const input = {
      affairId: affair.id,
      attemptId: created.attemptId,
      executionGeneration: effect.executionGeneration,
      browserTaskRunId: effect.browserTaskRunId,
      sideEffectKey: effect.key,
      uid: '5961101548',
      observation: {
        confirmationAttempted: false,
        requestObserved: false,
        observationEnded: false,
      },
    }
    const start = await created.service.recordBilibiliSubmissionObservation(input, WORKSPACE_ID)
    expect(start.success, JSON.stringify(start.success ? null : start.error)).toBe(true)
    const observation = {
      confirmationAttempted: true,
      requestObserved: true,
      observationEnded: true,
      requestMatch: 'matched' as const,
      responseStatus: 200,
      platformCode: -101,
      transportFailed: true,
    }
    const ended = await created.service.recordBilibiliSubmissionObservation(
      { ...input, observation },
      WORKSPACE_ID,
    )
    expect(ended.success).toBe(true)
    if (ended.success) {
      expect(ended.data.articlePublishing?.publication).toEqual({ status: 'result-unknown' })
      expect(ended.data.articlePublishing?.execution.status).toBe('result-unknown')
      expect(ended.data.articlePublishing?.sideEffects[0].status).toBe('result-unknown')
      expect(
        ended.data.articlePublishing?.checkpoints
          .flatMap((c) => c.details ?? [])
          .find((d) => d.id === 'bilibili.submission.observation')?.evidence,
      ).toContain('已观察到')
      expect(
        ended.data.articlePublishing?.checkpoints
          .flatMap((c) => c.details ?? [])
          .find((d) => d.id === 'bilibili.submission.receipt')?.status,
      ).toBe('failed')
    }
    for (const patch of [
      { uid: '1234567890', observation },
      { executionGeneration: input.executionGeneration + 1, observation },
      { sideEffectKey: 'other', observation },
      { observation: { ...observation, confirmationAttempted: false } },
      { observation: { ...observation, requestObserved: false } },
      { observation: { ...observation, observationEnded: false } },
      { observation: { ...observation, requestMatch: 'text-mismatch' as const } },
      { observation: { ...observation, responseStatus: 500 } },
      { observation: { ...observation, platformCode: 0 } },
      { observation: { ...observation, transportFailed: false } },
    ]) {
      const rejected = await created.service.recordBilibiliSubmissionObservation(
        { ...input, ...patch },
        WORKSPACE_ID,
      )
      expect(rejected.success).toBe(false)
    }
    await created.service.flush()
    const disk = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
    expect(
      disk.affairs.find((a: { id: string }) => a.id === affair.id).articlePublishing.sideEffects[0]
        .bilibiliSubmission,
    ).toMatchObject(observation)
  })

  it.each([
    'current',
    'stale',
    'not-skipped',
    'wrong-account',
    'recovered',
    'recovered-stale',
    'recovered-mismatch',
    'recovered-undispatched',
    'recovered-wrong-field',
  ])(
    'completes an unchanged Zhihu title only with current read-only evidence: %s',
    async (scenario) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await prepareUploadCheckpoint(created)
      await dispatchUploadEffect(created, 1)
      for (const status of ['uploading', 'waiting-platform', 'verifying', 'uploaded'] as const) {
        const result = await created.service.reportArticlePublishingAsset(
          {
            workspaceRef: { kind: 'local', path: directory },
            affairId: created.affairId,
            attemptId: created.attemptId,
            assetId: created.assetId,
            status,
            evidence: 'current image',
            ...(status === 'uploaded'
              ? { platformUrl: 'https://img-blog.csdnimg.cn/test.png' }
              : {}),
          },
          WORKSPACE_ID,
          trustedReporter(
            created.reporter,
            status === 'uploading'
              ? 'asset-absent'
              : status === 'uploaded'
                ? 'asset-uploaded'
                : undefined,
          ),
        )
        if (!result.success) throw new Error(result.error.message)
      }
      await advanceToSaveCheckpoint(created)
      await created.service.flush()
      const path = join(directory, 'affairs.json')
      const snapshot = JSON.parse(await readFile(path, 'utf8'))
      const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)
      const publishing = affair.articlePublishing
      publishing.adapterId = 'zhihu'
      publishing.execution.currentStepId = 'fill-fields'
      publishing.sideEffects = publishing.sideEffects.filter(
        (e: { targetId: string }) => !e.targetId.startsWith('autosave:fill-fields:'),
      )
      const checkpoint = publishing.checkpoints.find(
        (c: { stepId: string }) => c.stepId === 'fill-fields',
      )
      checkpoint.status = 'verifying'
      checkpoint.details = [
        {
          id: 'field.title.dispatch',
          evidence: 'main page',
          observedAt: new Date().toISOString(),
          nextAction: 'verify',
          status: scenario === 'not-skipped' ? 'pending' : 'skipped',
          generation: scenario === 'stale' ? 0 : publishing.execution.currentGeneration,
        },
        {
          id: 'field.title.verify',
          evidence: 'main page',
          observedAt: new Date().toISOString(),
          nextAction: 'save',
          status: 'completed',
          generation: publishing.execution.currentGeneration,
        },
      ]
      const recovered = scenario.startsWith('recovered')
      if (recovered) {
        publishing.adapterId = 'juejin'
        publishing.execution.currentGeneration = 2
        affair.attempts[0].executionGeneration = 2
        for (const binding of affair.attempts[0].runtimeBindings) binding.executionGeneration = 2
        for (const detail of checkpoint.details) detail.generation = 2
        checkpoint.details.push(
          {
            id: 'field.summary.dispatch',
            status: 'completed',
            generation: 1,
            evidence: 'old dispatched summary',
            observedAt: new Date().toISOString(),
            nextAction: 'verify',
          },
          {
            id: 'field.summary.verify',
            status: 'completed',
            generation: 2,
            evidence: 'current summary matches frozen',
            observedAt: new Date().toISOString(),
            nextAction: 'save',
          },
        )
        const prior = publishing.sideEffects.find((e: { targetId: string }) =>
          e.targetId.startsWith('autosave:fill-body:'),
        )
        publishing.sideEffects.push({
          ...prior,
          key: `${created.affairId}:${created.attemptId}:g1:save-draft:autosave:fill-fields:summary:old`,
          targetId:
            scenario === 'recovered-wrong-field'
              ? 'autosave:fill-fields:title:old'
              : 'autosave:fill-fields:summary:old',
          status: 'reconciled',
          ...(scenario === 'recovered-undispatched' ? { dispatchedAt: undefined } : {}),
        })
      }
      await writeFile(path, JSON.stringify(snapshot))
      const service = created.service
      Reflect.set(service, 'snapshot', snapshot)
      const reporter = trustedReporter(
        created.reporter,
        'checkpoint',
        'https://zhuanlan.zhihu.com/p/164148817/edit',
      )
      reporter.trustedPageEvidence!.adapterId = 'zhihu'
      if (recovered) {
        reporter.executionGeneration = 2
        reporter.trustedPageEvidence!.adapterId = 'juejin'
        reporter.trustedPageEvidence!.bodyMatchesFrozen = scenario !== 'recovered-mismatch'
        reporter.trustedPageEvidence!.isCurrent = () => scenario !== 'recovered-stale'
      }
      if (scenario === 'wrong-account') reporter.trustedPageEvidence!.platformAccountId = 'other'
      const result = await service.reportArticlePublishingCheckpoint(
        {
          workspaceRef: { kind: 'local', path: directory },
          affairId: created.affairId,
          attemptId: created.attemptId,
          stepId: 'fill-fields',
          status: 'completed',
          evidence: 'main readback',
        },
        WORKSPACE_ID,
        reporter,
      )
      expect(result.success, JSON.stringify(result.success ? null : result.error)).toBe(
        scenario === 'current' || scenario === 'recovered',
      )
      await service.flush()
    },
  )

  it.each(
    (['fill-body', 'save-draft'] as const).flatMap((stepId) =>
      (['current', 'stale', 'wrong-account', 'body-mismatch', 'missing-readback'] as const).map(
        (scenario) => ({ stepId, scenario }),
      ),
    ),
  )(
    'accepts a recovered unchanged Toutiao $stepId only with fresh complete main evidence: $scenario',
    async ({ stepId, scenario }) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await prepareUploadCheckpoint(created)
      await created.service.flush()
      const snapshot = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
      const affair = snapshot.affairs.find((a: { id: string }) => a.id === created.affairId)
      const publishing = affair.articlePublishing
      publishing.adapterId = 'toutiao'
      publishing.execution.currentStepId = stepId
      publishing.sideEffects = []
      publishing.draft = {
        ...publishing.draft,
        platformAccountId: '12345',
        url: 'https://mp.toutiao.com/profile_v4/weitoutiao/publish?draft_id=164148817',
        recovery: {
          operationId: 'recovery-test',
          startedAt: new Date().toISOString(),
          status: 'verified',
          executionGeneration: publishing.execution.currentGeneration,
          expectedDraftId: '164148817',
          expectedTitle: 'Article',
        },
      }
      for (const asset of publishing.assets) {
        asset.status = 'uploaded'
        asset.platformUrl = `https://p3-sign.toutiaoimg.com/tos-cn-i-ezhpy3drpa/${'a'.repeat(32)}`
      }
      const checkpoint = publishing.checkpoints.find((c: { stepId: string }) => c.stepId === stepId)
      checkpoint.status = 'verifying'
      checkpoint.details = ['dispatch', 'verify'].map((suffix) => ({
        id: `${stepId === 'fill-body' ? 'body' : 'save'}.${suffix}`,
        generation: publishing.execution.currentGeneration,
        observedAt: new Date().toISOString(),
        evidence: 'current main full-body and gallery readback',
        status:
          suffix === 'dispatch'
            ? 'skipped'
            : scenario === 'missing-readback'
              ? 'waiting'
              : 'completed',
      }))
      Reflect.set(created.service, 'snapshot', snapshot)
      const reporter = trustedReporter(created.reporter, 'checkpoint', publishing.draft.url)
      Object.assign(reporter.trustedPageEvidence!, {
        adapterId: 'toutiao',
        platformAccountId: scenario === 'wrong-account' ? '54321' : '12345',
        bodyMatchesFrozen: scenario !== 'body-mismatch',
        isCurrent: () => scenario !== 'stale',
      })
      const result = await created.service.reportArticlePublishingCheckpoint(
        {
          workspaceRef: { kind: 'local', path: directory },
          affairId: created.affairId,
          attemptId: created.attemptId,
          stepId,
          status: 'completed',
          evidence: 'main readback',
        },
        WORKSPACE_ID,
        reporter,
      )
      expect(result.success, JSON.stringify(result.success ? null : result.error)).toBe(
        scenario === 'current',
      )
      if (result.success) expect(result.data.articlePublishing?.sideEffects).toHaveLength(0)
      await created.service.flush()
    },
  )

  it('honors explicit cancellation after the Agent has already interrupted the current attempt', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await created.service.interruptArticlePublishingLaunch(
      created.affairId,
      created.attemptId,
      'Agent 先结束',
      WORKSPACE_ID,
    )
    const cancelled = await created.service.reconcileArticlePublishingRuntime({
      ...created.reporter,
      eventId: randomUUID(),
      source: 'user-cancel',
      observedAt: new Date().toISOString(),
      observedStatus: 'cancelled',
      reasonCode: 'USER_CANCELLED',
      reason: '用户明确终止已中断运行',
    })
    expect(cancelled.success).toBe(true)
    if (!cancelled.success) throw new Error(cancelled.error.message)
    expect(cancelled.data.articlePublishing?.execution.status).toBe('cancelled')
    expect(cancelled.data.attempts.at(-1)?.status).toBe('cancelled')
    await created.service.flush()
  })

  it('revises only a terminal known draft, preserving old facts and requiring management recovery', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await prepareUploadCheckpoint(created)
    const snapshot = created.service.getProjectSnapshot(WORKSPACE_ID)
    if (!snapshot.success) throw new Error(snapshot.error.message)
    const old = snapshot.data.affairs[0].articlePublishing!
    const input = {
      reviseDraftFromAffairId: created.affairId,
      workspaceRef: { kind: 'local' as const, path: directory },
      accountId: ACCOUNT_ID,
      fields: { ...old.fields, summary: '公开修订' },
      preview: {
        source: old.source,
        title: old.fields.title,
        summary: '公开修订',
        assets: [],
        blockers: [],
        warnings: [],
      },
    }
    expect(await created.service.createArticlePublishingAffair(input, WORKSPACE_ID)).toMatchObject({
      success: false,
    })
    await created.service.finishAttempt(
      {
        workspaceRef: input.workspaceRef,
        affairId: created.affairId,
        attemptId: created.attemptId,
        outcome: 'cancelled',
        summary: '明确结束旧任务',
      },
      WORKSPACE_ID,
      created.reporter,
    )
    expect(
      await created.service.createArticlePublishingAffair(
        { ...input, fields: { ...input.fields, title: '其他标题' } },
        WORKSPACE_ID,
      ),
    ).toMatchObject({ success: false })
    expect(await created.service.createArticlePublishingAffair(input, randomUUID())).toMatchObject({
      success: false,
    })
    const original = (Reflect.get(created.service, 'snapshot') as WebAffairSnapshot).affairs[0]
    const asset = original.articlePublishing!.assets[0]
    const prior = asset.status
    asset.status = 'result-unknown'
    expect(await created.service.createArticlePublishingAffair(input, WORKSPACE_ID)).toMatchObject({
      success: false,
    })
    asset.status = prior
    original.submission = {
      key: 'submission-' + 'a'.repeat(64),
      path: directory,
      markdownPath: sourcePath,
      platform: 'csdn',
    }
    expect(await created.service.createArticlePublishingAffair(input, WORKSPACE_ID)).toMatchObject({
      success: false,
    })
    delete original.submission
    const revision = await created.service.createArticlePublishingAffair(input, WORKSPACE_ID)
    expect(revision.success).toBe(true)
    if (!revision.success) throw new Error(revision.error.message)
    expect(revision.data.articlePublishing?.draft?.platformDraftId).toBe(old.draft?.platformDraftId)
    expect(revision.data.articlePublishing?.checkpoints.every((c) => c.status === 'pending')).toBe(
      true,
    )
    expect(await created.service.createArticlePublishingAffair(input, WORKSPACE_ID)).toMatchObject({
      success: false,
    })
    const started = await created.service.acquireArticlePublishingAttempt(
      revision.data.id,
      WORKSPACE_ID,
    )
    expect(started.success).toBe(true)
    if (!started.success) throw new Error(started.error.message)
    expect(started.data.articlePublishing?.executionProtocol.current?.definitionId).toBe(
      'recovery.restore-exact-draft',
    )
    expect(started.data.articlePublishing?.draft?.recovery).toMatchObject({
      status: 'locating',
      expectedDraftId: old.draft?.platformDraftId,
    })
    const retained = created.service.getProjectSnapshot(WORKSPACE_ID)
    if (!retained.success) throw new Error(retained.error.message)
    expect(
      retained.data.affairs.find((a) => a.id === created.affairId)?.articlePublishing?.execution
        .status,
    ).toBe('cancelled')
    await created.service.flush()
  })

  it('persists exact detail evidence, rejects stale generations and cancellation, and retains completed business results', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    const input = {
      ...created.reporter,
      results: [
        {
          id: 'body.verify',
          status: 'completed' as const,
          evidence: '原稿正文与服务端一致；saved',
        },
      ],
    }
    const record = (overrides = {}, current = true) =>
      created.service.recordArticlePublishingPlanResults({ ...input, ...overrides }, () => current)
    expect(await record({}, false)).toMatchObject({ success: false })
    expect(await record({ executionGeneration: input.executionGeneration + 1 })).toMatchObject({
      success: false,
    })
    expect(await record()).toMatchObject({ success: true })
    await record({
      results: [
        {
          id: 'body.verify',
          status: 'waiting',
          evidence: '新页面还没有读到 saved',
          reason: '等待当前页面复核',
        },
      ],
    })
    let snapshot = created.service.getProjectSnapshot(WORKSPACE_ID)
    if (!snapshot.success) throw new Error(snapshot.error.message)
    expect(
      snapshot.data.affairs[0].articlePublishing?.checkpoints.find((c) => c.stepId === 'fill-body')
        ?.details,
    ).toContainEqual(
      expect.objectContaining({
        id: 'body.verify',
        status: 'completed',
        evidence: '原稿正文与服务端一致；saved',
        recheck: expect.objectContaining({ status: 'waiting' }),
      }),
    )
    expect(await record()).toMatchObject({ success: true })
    snapshot = created.service.getProjectSnapshot(WORKSPACE_ID)
    if (!snapshot.success) throw new Error(snapshot.error.message)
    expect(
      snapshot.data.affairs[0].articlePublishing?.checkpoints
        .flatMap((c) => c.details ?? [])
        .find((d) => d.id === 'body.verify')?.recheck,
    ).toBeUndefined()
    await created.service.finishAttempt(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        attemptId: created.attemptId,
        outcome: 'cancelled',
        summary: '测试停止',
      },
      WORKSPACE_ID,
      created.reporter,
    )
    expect(await record()).toMatchObject({ success: false })
    await created.service.flush()
    const reloaded = createService(directory)
    await reloaded.load()
    snapshot = reloaded.getProjectSnapshot(WORKSPACE_ID)
    if (!snapshot.success) throw new Error(snapshot.error.message)
    expect(
      snapshot.data.affairs[0].articlePublishing?.checkpoints.find((c) => c.stepId === 'fill-body')
        ?.details,
    ).toContainEqual(expect.objectContaining({ id: 'body.verify', status: 'completed' }))
    await reloaded.flush()
  })

  it('separates prewritten field dispatch from result verification and keeps unknown writes unresolved', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    const target = 'autosave:fill-fields:summary:test'
    const taskId = '77777777-7777-4777-8777-777777777777'
    const generation = created.reporter.executionGeneration
    const key = `${created.affairId}:${created.attemptId}:g${generation}:save-draft:${target}`
    const reserved = await created.service.reserveArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      generation,
      'save-draft',
      target,
      taskId,
      WORKSPACE_ID,
    )
    if (!reserved.success) throw new Error(reserved.error.message)
    expect(
      reserved.data.articlePublishing?.checkpoints.find((c) => c.stepId === 'fill-fields')?.details,
    ).toContainEqual(expect.objectContaining({ id: 'field.summary.dispatch', status: 'running' }))
    await created.service.consumeArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      generation,
      key,
      taskId,
      WORKSPACE_ID,
    )
    const dispatched = await created.service.dispatchArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      generation,
      key,
      taskId,
      WORKSPACE_ID,
    )
    if (!dispatched.success) throw new Error(dispatched.error.message)
    const details = dispatched.data.articlePublishing?.checkpoints.find(
      (c) => c.stepId === 'fill-fields',
    )?.details
    expect(details).toContainEqual(
      expect.objectContaining({ id: 'field.summary.dispatch', status: 'running' }),
    )
    expect(details).toContainEqual(
      expect.objectContaining({ id: 'field.summary.verify', status: 'verifying' }),
    )
    const unknown = await created.service.observeArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      generation,
      key,
      'result-unknown',
      WORKSPACE_ID,
    )
    if (!unknown.success) throw new Error(unknown.error.message)
    expect(
      unknown.data.articlePublishing?.checkpoints.find((c) => c.stepId === 'fill-fields')?.details,
    ).toContainEqual(expect.objectContaining({ id: 'field.summary.verify', status: 'unknown' }))
    expect(
      await created.service.reserveArticlePublishingSideEffect(
        created.affairId,
        created.attemptId,
        generation,
        'save-draft',
        target,
        taskId,
        WORKSPACE_ID,
      ),
    ).toMatchObject({ success: false })
  })

  it('persists a saved draft and reloads it into project history', async () => {
    const created = await createDraftTask(directory, sourcePath, imagePath)
    await created.service.flush()

    const reloaded = createService(directory)
    await reloaded.load()
    const snapshot = reloaded.getProjectSnapshot(WORKSPACE_ID)
    expect(snapshot.success).toBe(true)
    if (!snapshot.success) return
    expect(snapshot.data.affairs).toHaveLength(1)
    expect(snapshot.data.affairs[0]).toMatchObject({
      id: created.affairId,
      kind: 'article-publishing',
      title: 'Article',
      articlePublishing: { execution: { status: 'draft' } },
    })
    await reloaded.flush()
  })

  it('retains a late first-save ID after cancel without advancing progress or accepting another generation', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    const generation = created.reporter.executionGeneration
    const browserTaskRunId = '77777777-7777-4777-8777-777777777777'
    const snapshot = created.service.getProjectSnapshot(WORKSPACE_ID)
    if (!snapshot.success) throw new Error(snapshot.error.message)
    const attempt = snapshot.data.affairs[0].attempts[0]
    const key = `${created.affairId}:${created.attemptId}:g${generation}:save-draft:initial-draft:save`
    const creation = {
      sideEffectKey: key,
      platformAccountId: 'csdn:test-user',
      normalizedTitle: 'Article',
    }
    const record = (gen = generation) =>
      created.service.recordArticlePublishingDraftAnchor(
        created.affairId,
        created.attemptId,
        gen,
        attempt.launchOperationId,
        'https://mp.csdn.net/mp_blog/creation/editor/164148900',
        WORKSPACE_ID,
        browserTaskRunId,
        creation,
      )
    expect(await record()).toMatchObject({ success: false })
    await created.service.reserveArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      generation,
      'save-draft',
      'initial-draft:save',
      browserTaskRunId,
      WORKSPACE_ID,
    )
    await created.service.consumeArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      generation,
      key,
      browserTaskRunId,
      WORKSPACE_ID,
    )
    await created.service.dispatchArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      generation,
      key,
      browserTaskRunId,
      WORKSPACE_ID,
    )
    const cancelled = await created.service.finishAttempt(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        attemptId: created.attemptId,
        outcome: 'cancelled',
        summary: '首次保存派发后取消',
      },
      WORKSPACE_ID,
      created.reporter,
    )
    if (!cancelled.success) throw new Error(cancelled.error.message)
    const recorded = await record()
    expect(recorded).toMatchObject({
      success: true,
      data: {
        articlePublishing: {
          execution: { status: 'cancelled' },
          draft: { platformDraftId: '164148900', platformAccountId: 'csdn:test-user' },
          checkpoints: cancelled.data.articlePublishing?.checkpoints,
        },
      },
    })
    expect(await record(generation + 1)).toMatchObject({ success: false })
    expect(
      await created.service.reserveArticlePublishingSideEffect(
        created.affairId,
        created.attemptId,
        generation,
        'save-draft',
        'initial-draft:save',
        browserTaskRunId,
        WORKSPACE_ID,
      ),
    ).toMatchObject({ success: false })
  })

  it('atomically grants only one cross-affair article publishing execution lease', async () => {
    const first = await createDraftTask(directory, sourcePath, imagePath)
    const secondCreated = await first.service.createArticlePublishingAffair(
      {
        preview: {
          source: {
            markdownPath: sourcePath,
            modifiedAt: Date.now(),
            size: 36,
          },
          title: 'Second Article',
          summary: 'summary',
          assets: [
            {
              id: '66666666-6666-4666-8666-666666666666',
              kind: 'local',
              sourcePath: imagePath,
              displayPath: 'image.png',
              mediaType: 'image/png',
              size: 5,
              occurrences: [{ start: 12, end: 23, alt: 'image' }],
              status: 'pending',
              uploadAttempts: [],
            },
          ],
          blockers: [],
          warnings: [],
        },
        accountId: ACCOUNT_ID,
        fields: { title: 'Second Article', summary: 'summary', tags: [], category: '' },
        workspaceRef: { kind: 'local', path: directory },
      },
      WORKSPACE_ID,
    )
    if (!secondCreated.success) throw new Error(secondCreated.error.message)

    const results = await Promise.all([
      first.service.acquireArticlePublishingAttempt(first.affairId, WORKSPACE_ID),
      first.service.acquireArticlePublishingAttempt(secondCreated.data.id, WORKSPACE_ID),
    ])

    expect(results.filter((result) => result.success)).toHaveLength(1)
    expect(results.filter((result) => !result.success)).toEqual([
      expect.objectContaining({
        error: expect.objectContaining({
          message: expect.stringContaining('正在占用 Browser/Agent'),
        }),
      }),
    ])
    const snapshot = first.service.getSnapshot()
    expect(snapshot.success).toBe(true)
    if (!snapshot.success) return
    expect(
      snapshot.data.affairs.filter((affair) =>
        ['preparing', 'running', 'checking-runtime', 'waiting-human'].includes(
          affair.articlePublishing?.execution.status ?? '',
        ),
      ),
    ).toHaveLength(1)
  })

  it.each([
    ['same-account', false],
    ['different-account', true],
    ['running', false],
  ] as const)('preserves a %s task while acquiring another publication', async (mode, allowed) => {
    const first = await createStartedTask(directory, sourcePath, imagePath)
    if (mode !== 'running') {
      const paused = await first.service.handoffAttempt(
        {
          workspaceRef: { kind: 'local', path: directory },
          affairId: first.affairId,
          attemptId: first.attemptId,
          reason: '等待原平台结果核验',
        },
        WORKSPACE_ID,
      )
      expect(paused.success).toBe(true)
    }
    const second = await createDraftTask(directory, sourcePath, imagePath, {
      service: first.service,
      accountId: mode === 'same-account' ? ACCOUNT_ID : SECOND_ACCOUNT_ID,
    })
    const before = first.service.getSnapshot()
    if (!before.success) throw new Error(before.error.message)
    const original = before.data.affairs.find((a) => a.id === first.affairId)
    const acquired = await first.service.acquireArticlePublishingAttempt(
      second.affairId,
      WORKSPACE_ID,
    )
    expect(acquired.success).toBe(allowed)
    const after = first.service.getSnapshot()
    if (!after.success) throw new Error(after.error.message)
    expect(after.data.affairs.find((a) => a.id === first.affairId)).toEqual(original)
    if (allowed) {
      // A paused task cannot resume while the other account owns the live Runtime.
      expect(
        (await first.service.acquireArticlePublishingAttempt(first.affairId, WORKSPACE_ID)).success,
      ).toBe(false)
    }
  })

  it('keeps one draft identity and deletes the task when its persisted schema is legacy', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    const before = created.service.getProjectSnapshot(WORKSPACE_ID)
    expect(before.success).toBe(true)
    if (!before.success) return
    const attempt = before.data.affairs[0].attempts[0]
    const draftUrl = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
    const recorded = await created.service.recordArticlePublishingDraftAnchor(
      created.affairId,
      created.attemptId,
      attempt.executionGeneration,
      attempt.launchOperationId,
      `${draftUrl}?from=runtime#body`,
      WORKSPACE_ID,
      '77777777-7777-4777-8777-777777777777',
    )
    expect(recorded.success).toBe(true)
    const observed = await created.service.recordArticlePublishingPageObservation(
      {
        affairId: created.affairId,
        attemptId: created.attemptId,
        executionGeneration: created.reporter.executionGeneration,
        browserTaskRunId: '77777777-7777-4777-8777-777777777777',
        draftId: '164148817',
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        url: draftUrl,
        saveState: 'saved',
      },
      WORKSPACE_ID,
    )
    expect(observed.success).toBe(true)
    if (!recorded.success) return
    expect(recorded.data.articlePublishing?.draft?.url).toBe(draftUrl)

    const staleOwner = await created.service.recordArticlePublishingDraftAnchor(
      created.affairId,
      created.attemptId,
      attempt.executionGeneration,
      attempt.launchOperationId,
      draftUrl,
      WORKSPACE_ID,
      '88888888-8888-4888-8888-888888888888',
    )
    expect(staleOwner).toMatchObject({
      success: false,
      error: { code: 'INVALID_TRANSITION', message: expect.stringContaining('运行代次') },
    })

    const conflicting = await created.service.recordArticlePublishingDraftAnchor(
      created.affairId,
      created.attemptId,
      attempt.executionGeneration,
      attempt.launchOperationId,
      'https://mp.csdn.net/mp_blog/creation/editor/164148818',
      WORKSPACE_ID,
      '77777777-7777-4777-8777-777777777777',
    )
    expect(conflicting).toMatchObject({
      success: false,
      error: { code: 'INVALID_TRANSITION', message: expect.stringContaining('拒绝切换') },
    })
    await created.service.flush()

    const persistedPath = join(directory, 'affairs.json')
    const legacyV5 = JSON.parse(await readFile(persistedPath, 'utf8'))
    legacyV5.schemaVersion = 5
    delete legacyV5.affairs[0].articlePublishing.draft.platformDraftId
    await writeFile(persistedPath, JSON.stringify(legacyV5))

    const reloaded = createService(directory)
    await reloaded.load()
    const after = reloaded.getProjectSnapshot(WORKSPACE_ID)
    expect(after.success).toBe(true)
    if (!after.success) return
    expect(after.data.affairs).toEqual([])
    const rewritten = JSON.parse(await readFile(persistedPath, 'utf8'))
    expect(rewritten.schemaVersion).toBe(9)
    expect(rewritten.affairs).toEqual([])
    await reloaded.flush()
  })

  it('rejects stale Agent generations, out-of-order checkpoints and finish bypasses', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    const workspaceRef = { kind: 'local' as const, path: directory }

    await expect(
      created.service.reportArticlePublishingCheckpoint(
        {
          workspaceRef,
          affairId: created.affairId,
          attemptId: created.attemptId,
          stepId: 'verify-account',
          status: 'running',
        },
        WORKSPACE_ID,
        trustedReporter(created.reporter, 'checkpoint'),
      ),
    ).resolves.toMatchObject({
      success: false,
      error: { message: expect.stringContaining('当前文章发布步骤') },
    })

    await expect(
      created.service.reportArticlePublishingCheckpoint(
        {
          workspaceRef,
          affairId: created.affairId,
          attemptId: created.attemptId,
          stepId: 'open-editor',
          status: 'verifying',
        },
        WORKSPACE_ID,
        created.reporter,
      ),
    ).resolves.toMatchObject({
      success: false,
      error: { message: expect.stringContaining('页面证据') },
    })

    await expect(
      created.service.reportArticlePublishingCheckpoint(
        {
          workspaceRef,
          affairId: created.affairId,
          attemptId: created.attemptId,
          stepId: 'open-editor',
          status: 'verifying',
          evidence: 'visible editor observed',
        },
        WORKSPACE_ID,
        { ...created.reporter, executionGeneration: created.reporter.executionGeneration - 1 },
      ),
    ).resolves.toMatchObject({
      success: false,
      error: { message: expect.stringContaining('已失效的执行代次') },
    })

    const finishInput = {
      workspaceRef,
      affairId: created.affairId,
      attemptId: created.attemptId,
      outcome: 'succeeded' as const,
      summary: 'published',
      url: 'https://blog.csdn.net/example/article/details/123456',
    }
    await expect(created.service.finishAttempt(finishInput, WORKSPACE_ID)).resolves.toMatchObject({
      success: false,
      error: { message: expect.stringContaining('当前 Agent Run') },
    })
    await expect(
      created.service.finishAttempt(finishInput, WORKSPACE_ID, created.reporter),
    ).resolves.toMatchObject({
      success: false,
      error: { code: 'EVIDENCE_REQUIRED' },
    })
  })

  it.each([
    ['csdn', 'https://blog.csdn.net/test/article/details/123456'],
    ['zhihu', 'https://zhuanlan.zhihu.com/p/123456'],
    ['juejin', 'https://juejin.cn/post/123456'],
    ['xiaohongshu', 'https://www.xiaohongshu.com/explore/6a8ed725000000002102ea10'],
    ['weibo', 'https://weibo.com/5961101548/RhAKon2wi'],
    ['toutiao', 'https://www.toutiao.com/w/1876018407641100/'],
    ['bilibili', 'https://t.bilibili.com/1246694229973925912'],
    ['jike', 'https://web.okjike.com/u/account-a/post/6aaac1a3bd0563695ba68bdf'],
  ] as const)(
    'rejects unverifiable %s publication results without changing memory or disk',
    async (adapterId, publicationUrl) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await created.service.flush()
      const filePath = join(directory, 'affairs.json')
      const prepared: WebAffairSnapshot = JSON.parse(await readFile(filePath, 'utf8'))
      const affair = prepared.affairs.find((item) => item.id === created.affairId)!
      const publishing = affair.articlePublishing!
      publishing.adapterId = adapterId
      publishing.composer = { platformAccountId: '5961101548', allowPublish: true }
      publishing.execution.currentStepId = 'verify-publication'
      publishing.publication = { status: 'result-unknown' }
      publishing.checkpoints.forEach((checkpoint) => {
        checkpoint.status = checkpoint.stepId === 'verify-publication' ? 'verifying' : 'completed'
      })
      publishing.assets.forEach((asset) => {
        asset.status = 'uploaded'
        asset.platformUrl = 'https://example.com/verified-image.png'
      })
      const now = new Date().toISOString()
      publishing.sideEffects = [
        {
          key: 'publication-to-reconcile',
          affairId: created.affairId,
          attemptId: created.attemptId,
          executionGeneration: created.reporter.executionGeneration,
          kind: 'publish',
          targetId: 'final',
          status: 'result-unknown',
          reservedAt: now,
          dispatchedAt: now,
        },
      ]
      const input = {
        workspaceRef: { kind: 'local' as const, path: directory },
        affairId: created.affairId,
        attemptId: created.attemptId,
        stepId: 'verify-publication',
        status: 'completed' as const,
        evidence: 'main adapter verified the public result',
        outputRefs: { publicationUrl },
      }
      const reporter: ArticlePublishingAgentReporter = {
        ...created.reporter,
        trustedPageEvidence: {
          adapterId,
          adapterVersion: 1,
          kind: 'published',
          observedAt: now,
          url: publicationUrl,
          platformAccountId: '5961101548',
          bodyMatchesFrozen: true,
          isCurrent: () => true,
        },
      }
      const modes = [
        'missing-evidence',
        'wrong-adapter',
        'stale-page',
        'wrong-run',
        'foreign-url',
        'insecure-url',
        'not-dispatched',
        ...(['weibo', 'bilibili', 'jike'].includes(adapterId) ? ['not-authorized'] : []),
      ]
      for (const mode of modes) {
        const fixture = structuredClone(prepared)
        const state = fixture.affairs.find(
          (item) => item.id === created.affairId,
        )!.articlePublishing!
        if (mode === 'not-dispatched') {
          state.sideEffects[0].status = 'reserved'
          state.sideEffects[0].dispatchedAt = undefined
        }
        if (mode === 'not-authorized') state.composer!.allowPublish = false
        Reflect.set(created.service, 'snapshot', fixture)
        await writeFile(filePath, JSON.stringify(fixture))
        const before = created.service.getSnapshot()
        const storedBefore = await readFile(filePath, 'utf8')
        const candidateReporter: ArticlePublishingAgentReporter = {
          ...reporter,
          agentRunId: mode === 'wrong-run' ? 'another-run' : reporter.agentRunId,
          trustedPageEvidence:
            mode === 'missing-evidence'
              ? undefined
              : {
                  ...reporter.trustedPageEvidence!,
                  adapterId:
                    mode === 'wrong-adapter'
                      ? adapterId === 'csdn'
                        ? 'zhihu'
                        : 'csdn'
                      : adapterId,
                  isCurrent: () => mode !== 'stale-page',
                },
        }
        const result = await created.service.reportArticlePublishingCheckpoint(
          {
            ...input,
            outputRefs: {
              publicationUrl:
                mode === 'foreign-url'
                  ? 'https://example.com/p/123456'
                  : mode === 'insecure-url'
                    ? publicationUrl.replace('https:', 'http:')
                    : publicationUrl,
            },
          },
          WORKSPACE_ID,
          candidateReporter,
        )
        expect(
          result.success,
          `${mode}: ${JSON.stringify(result.success ? null : result.error)}`,
        ).toBe(false)
        if (!result.success) {
          expect(result.error.code, mode).toBe(
            ['missing-evidence', 'wrong-adapter', 'not-authorized'].includes(mode)
              ? 'EVIDENCE_REQUIRED'
              : 'INVALID_TRANSITION',
          )
          expect(created.service.getSnapshot(), mode).toEqual(before)
          expect(await readFile(filePath, 'utf8'), mode).toBe(storedBefore)
        }
      }
      await created.service.flush()
    },
  )

  it('requires waiting and verification evidence before an image becomes uploaded', async () => {
    const { service, affairId, attemptId, assetId, reporter } = await createStartedTask(
      directory,
      sourcePath,
      imagePath,
    )
    const created = { service, affairId, attemptId, assetId, reporter, workspacePath: directory }
    await prepareUploadCheckpoint(created)
    await dispatchUploadEffect(created, 1)
    const workspaceRef = { kind: 'local' as const, path: directory }

    await expectStatus(
      service.reportArticlePublishingAsset(
        { workspaceRef, affairId, attemptId, assetId, status: 'uploading' },
        WORKSPACE_ID,
        trustedReporter(reporter, 'asset-absent'),
      ),
      'uploading',
    )
    await expectStatus(
      service.reportArticlePublishingAsset(
        {
          workspaceRef,
          affairId,
          attemptId,
          assetId,
          status: 'waiting-platform',
          evidence: '文件控件已接收',
        },
        WORKSPACE_ID,
        reporter,
      ),
      'waiting-platform',
    )
    await expectStatus(
      service.reportArticlePublishingAsset(
        {
          workspaceRef,
          affairId,
          attemptId,
          assetId,
          status: 'verifying',
          evidence: '编辑器出现新图片节点',
        },
        WORKSPACE_ID,
        reporter,
      ),
      'verifying',
    )
    const missingEvidence = await service.reportArticlePublishingAsset(
      {
        workspaceRef,
        affairId,
        attemptId,
        assetId,
        status: 'uploaded',
        platformUrl: 'https://img-blog.csdnimg.cn/example.png',
      },
      WORKSPACE_ID,
      trustedReporter(reporter, 'asset-uploaded'),
    )
    expect(missingEvidence).toMatchObject({
      success: false,
      error: { code: 'INVALID_TRANSITION' },
    })
    const uploaded = await service.reportArticlePublishingAsset(
      {
        workspaceRef,
        affairId,
        attemptId,
        assetId,
        status: 'uploaded',
        platformUrl: 'https://img-blog.csdnimg.cn/example.png',
        evidence: '重新读取编辑器确认平台 URL 和插入位置',
      },
      WORKSPACE_ID,
      trustedReporter(reporter, 'asset-uploaded'),
    )
    expect(uploaded.success).toBe(true)
    if (!uploaded.success) return
    expect(uploaded.data.articlePublishing?.assets[0]).toMatchObject({
      status: 'uploaded',
      platformUrl: 'https://img-blog.csdnimg.cn/example.png',
      uploadAttempts: [{ number: 1, status: 'succeeded' }],
    })
  })

  it('serializes simultaneous upload starts into one persisted attempt', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await prepareUploadCheckpoint(created)
    const before = created.service.getSnapshot()
    if (!before.success) throw new Error(before.error.message)
    const input = {
      workspaceRef: { kind: 'local' as const, path: directory },
      affairId: created.affairId,
      attemptId: created.attemptId,
      assetId: created.assetId,
      status: 'uploading' as const,
    }
    const results = await Promise.all([
      created.service.reportArticlePublishingAsset(
        input,
        WORKSPACE_ID,
        trustedReporter(created.reporter, 'asset-absent'),
      ),
      created.service.reportArticlePublishingAsset(
        input,
        WORKSPACE_ID,
        trustedReporter(created.reporter, 'asset-absent'),
      ),
    ])
    expect(results.map((result) => result.success)).toEqual([true, false])
    const stored = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
    expect(stored.revision).toBe(before.data.revision + 1)
    expect(stored.affairs[0].articlePublishing.assets[0].uploadAttempts).toEqual([
      expect.objectContaining({ number: 1, status: 'uploading' }),
    ])
    await created.service.flush()
  })

  it('requires a dispatched receipt before upload verification can change memory or disk', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await prepareUploadCheckpoint(created)
    const input = {
      workspaceRef: { kind: 'local' as const, path: directory },
      affairId: created.affairId,
      attemptId: created.attemptId,
      assetId: created.assetId,
    }
    await expectStatus(
      created.service.reportArticlePublishingAsset(
        { ...input, status: 'uploading' },
        WORKSPACE_ID,
        trustedReporter(created.reporter, 'asset-absent'),
      ),
      'uploading',
    )
    for (const status of ['waiting-platform', 'verifying'] as const) {
      await expectStatus(
        created.service.reportArticlePublishingAsset(
          { ...input, status, evidence: '重新观察上传现场' },
          WORKSPACE_ID,
          created.reporter,
        ),
        status,
      )
    }
    const completion = {
      ...input,
      status: 'uploaded' as const,
      platformUrl: 'https://i-blog.csdnimg.cn/direct/verified.png',
      evidence: '适配器已核验图片节点',
    }
    const before = created.service.getSnapshot()
    const filePath = join(directory, 'affairs.json')
    const storedBefore = await readFile(filePath, 'utf8')
    await expect(
      created.service.reportArticlePublishingAsset(
        completion,
        WORKSPACE_ID,
        trustedReporter(created.reporter, 'asset-uploaded'),
      ),
    ).resolves.toMatchObject({
      success: false,
      error: { code: 'INVALID_TRANSITION', message: expect.stringContaining('已派发上传凭证') },
    })
    expect(created.service.getSnapshot()).toEqual(before)
    expect(await readFile(filePath, 'utf8')).toBe(storedBefore)
    await dispatchUploadEffect(created, 1)
    await expectStatus(
      created.service.reportArticlePublishingAsset(
        completion,
        WORKSPACE_ID,
        trustedReporter(created.reporter, 'asset-uploaded'),
      ),
      'uploaded',
    )
    await created.service.flush()
  })

  it('persists the observed file-to-image URL without declaring upload success and rejects stale observations', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await prepareUploadCheckpoint(created)
    await created.service.reportArticlePublishingAsset(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        attemptId: created.attemptId,
        assetId: created.assetId,
        status: 'uploading',
      },
      WORKSPACE_ID,
      trustedReporter(created.reporter, 'asset-absent'),
    )
    await dispatchUploadEffect(created, 1)
    const state = created.service.getProjectSnapshot(WORKSPACE_ID)
    if (!state.success) throw new Error('snapshot')
    const publishing = state.data.affairs[0].articlePublishing!
    const effect = publishing.sideEffects.find((e) => e.kind === 'upload-asset')!
    const input = {
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: created.attemptId,
      executionGeneration: publishing.execution.currentGeneration,
      launchOperationId: publishing.execution.currentLaunchOperationId!,
      sideEffectKey: effect.key,
      assetId: created.assetId,
      platformUrl: 'https://i-blog.csdnimg.cn/direct/observed.png',
    }
    expect(
      await created.service.recordArticlePublishingImageObservation(input, () => false),
    ).toMatchObject({ success: false })
    expect(
      await created.service.recordArticlePublishingImageObservation(
        { ...input, assetId: 'other-file' },
        () => true,
      ),
    ).toMatchObject({ success: false })
    const result = await created.service.recordArticlePublishingImageObservation(input, () => true)
    expect(result.success).toBe(true)
    if (!result.success) throw new Error(result.error.message)
    expect(result.data.articlePublishing?.assets[0]).toMatchObject({
      platformUrl: input.platformUrl,
      status: 'uploading',
    })
    await created.service.interruptArticlePublishingLaunch(
      created.affairId,
      created.attemptId,
      'stop',
      WORKSPACE_ID,
    )
    expect(
      await created.service.recordArticlePublishingImageObservation(input, () => true),
    ).toMatchObject({ success: false })
  })

  it('caps safe image upload attempts at three', async () => {
    const { service, affairId, attemptId, assetId, reporter } = await createStartedTask(
      directory,
      sourcePath,
      imagePath,
    )
    const created = { service, affairId, attemptId, assetId, reporter, workspacePath: directory }
    await prepareUploadCheckpoint(created)
    const workspaceRef = { kind: 'local' as const, path: directory }
    for (let number = 1; number <= 3; number += 1) {
      await dispatchUploadEffect(created, number)
      const started = await service.reportArticlePublishingAsset(
        { workspaceRef, affairId, attemptId, assetId, status: 'uploading' },
        WORKSPACE_ID,
        trustedReporter(reporter, 'asset-absent'),
      )
      expect(started.success).toBe(true)
      const failed = await service.reportArticlePublishingAsset(
        {
          workspaceRef,
          affairId,
          attemptId,
          assetId,
          status: 'retryable-failed',
          evidence: '平台明确拒绝本次上传',
          error: { code: 'UPLOAD_REJECTED', message: `第 ${number} 次失败` },
        },
        WORKSPACE_ID,
        reporter,
      )
      expect(failed.success).toBe(true)
    }
    const fourth = await service.reportArticlePublishingAsset(
      { workspaceRef, affairId, attemptId, assetId, status: 'uploading' },
      WORKSPACE_ID,
      trustedReporter(reporter, 'asset-absent'),
    )
    expect(fourth).toMatchObject({
      success: false,
      error: { code: 'INVALID_TRANSITION' },
    })
  })

  it('resumes the same interrupted Attempt and moves transient state to reconciliation', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await prepareUploadCheckpoint(created)
    await dispatchUploadEffect(created, 1)
    const uploading = await created.service.reportArticlePublishingAsset(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        attemptId: created.attemptId,
        assetId: created.assetId,
        status: 'uploading',
      },
      WORKSPACE_ID,
      trustedReporter(created.reporter, 'asset-absent'),
    )
    expect(uploading.success).toBe(true)
    await created.service.flush()

    const reloaded = new WebAffairService(
      () => resources(),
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
    await reloaded.load()
    const interrupted = reloaded.getProjectSnapshot(WORKSPACE_ID)
    expect(interrupted.success).toBe(true)
    if (!interrupted.success) return
    expect(interrupted.data.affairs[0].attempts[0]).toMatchObject({
      id: created.attemptId,
      status: 'interrupted',
    })
    expect(interrupted.data.affairs[0].articlePublishing?.assets[0].status).toBe('reconciling')

    const resumed = await reloaded.resumeArticlePublishingAttempt(
      created.affairId,
      created.attemptId,
      WORKSPACE_ID,
    )
    expect(resumed.success).toBe(true)
    if (!resumed.success) return
    expect(resumed.data.articlePublishing?.execution.currentAttemptId).toBe(created.attemptId)
    expect(resumed.data.articlePublishing?.assets[0].status).toBe('reconciling')
    expect(resumed.data.attempts).toHaveLength(1)
    expect(resumed.data.attempts[0]).toMatchObject({
      id: created.attemptId,
      status: 'preparing',
    })
    await reloaded.flush()
  })

  it('retries an explicitly failed checkpoint in a new execution generation', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const snapshot = JSON.parse(
      await readFile(join(directory, 'affairs.json'), 'utf8'),
    ) as WebAffairSnapshot
    const affair = snapshot.affairs.find((candidate) => candidate.id === created.affairId)!
    const publishing = affair.articlePublishing!
    const attempt = affair.attempts.find((candidate) => candidate.id === created.attemptId)!
    const checkpoint = publishing.checkpoints.find(
      (candidate) => candidate.stepId === 'open-editor',
    )!
    const previousGeneration = attempt.executionGeneration
    const now = new Date().toISOString()
    checkpoint.status = 'failed'
    checkpoint.startedAt = now
    checkpoint.finishedAt = now
    checkpoint.error = { code: 'ADAPTER_UNAVAILABLE', message: '上一代尚未支持该平台' }
    checkpoint.evidence.push('页面未发生写入')
    publishing.execution.status = 'interrupted'
    publishing.execution.currentStepId = checkpoint.stepId
    attempt.status = 'interrupted'
    attempt.endedAt = now
    attempt.failureMessage = '上一代适配器不可用'
    Reflect.set(created.service, 'snapshot', snapshot)

    const resumed = await created.service.resumeArticlePublishingAttempt(
      created.affairId,
      created.attemptId,
      WORKSPACE_ID,
    )

    expect(resumed.success, JSON.stringify(resumed)).toBe(true)
    if (!resumed.success) return
    expect(resumed.data.attempts[0]).toMatchObject({
      id: created.attemptId,
      status: 'preparing',
      executionGeneration: previousGeneration + 1,
    })
    expect(
      resumed.data.articlePublishing?.checkpoints.find(
        (candidate) => candidate.stepId === 'open-editor',
      ),
    ).toMatchObject({
      status: 'pending',
      startedAt: undefined,
      finishedAt: undefined,
      error: undefined,
    })
    expect(resumed.data.articlePublishing?.execution).toMatchObject({
      status: 'preparing',
      currentStepId: 'open-editor',
    })
  })

  it.each(['present', 'missing', 'not-loaded'] as const)(
    'reconciles an interrupted observed upload only on the saved original draft: %s',
    async (mode) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      const draftUrl = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
      await created.service.recordArticlePublishingDraftAnchor(
        created.affairId,
        created.attemptId,
        created.reporter.executionGeneration,
        created.reporter.launchOperationId,
        draftUrl,
        WORKSPACE_ID,
        '77777777-7777-4777-8777-777777777777',
      )
      await created.service.recordArticlePublishingPageObservation(
        {
          affairId: created.affairId,
          attemptId: created.attemptId,
          executionGeneration: created.reporter.executionGeneration,
          browserTaskRunId: '77777777-7777-4777-8777-777777777777',
          draftId: '164148817',
          platformAccountId: 'csdn:test-user',
          normalizedTitle: 'Article',
          url: draftUrl,
          saveState: 'saved',
        },
        WORKSPACE_ID,
      )
      await prepareUploadCheckpoint(created)
      await dispatchUploadEffect(created, 1)
      await created.service.reportArticlePublishingAsset(
        {
          workspaceRef: { kind: 'local', path: directory },
          affairId: created.affairId,
          attemptId: created.attemptId,
          assetId: created.assetId,
          status: 'uploading',
        },
        WORKSPACE_ID,
        trustedReporter(created.reporter, 'asset-absent'),
      )
      const snapshot = created.service.getProjectSnapshot(WORKSPACE_ID)
      if (!snapshot.success) throw new Error('snapshot')
      const effect = snapshot.data.affairs[0].articlePublishing!.sideEffects.find(
        (e) => e.kind === 'upload-asset',
      )!
      const platformUrl = 'https://i-blog.csdnimg.cn/direct/observed.png'
      const observed = await created.service.recordArticlePublishingImageObservation(
        { ...created.reporter, sideEffectKey: effect.key, assetId: created.assetId, platformUrl },
        () => true,
      )
      if (!observed.success) throw new Error(observed.error.message)
      await created.service.interruptArticlePublishingLaunch(
        created.affairId,
        created.attemptId,
        'test interruption',
        WORKSPACE_ID,
      )
      const resumed = await created.service.acquireArticlePublishingAttempt(
        created.affairId,
        WORKSPACE_ID,
      )
      if (!resumed.success) throw new Error(resumed.error.message)
      const attempt = resumed.data.attempts[0]
      const recovery = resumed.data.articlePublishing!.draft!.recovery!
      const identity = {
        tabId: 'recovered-tab',
        browserTaskRunId: '88888888-8888-4888-8888-888888888888',
        browserViewRuntimeGeneration: 2,
        webContentsId: 20,
        playwrightConnectionGeneration: 2,
        playwrightPageBindingGeneration: 2,
      }
      const verification = {
        recoveryOperationId: recovery.operationId,
        draftId: '164148817',
        url: draftUrl,
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        saveState: 'saved' as const,
      }
      const verified = await created.service.verifyArticlePublishingRecovery(
        {
          ...identity,
          ...verification,
          affairId: created.affairId,
          attemptId: attempt.id,
          executionGeneration: attempt.executionGeneration,
          launchOperationId: attempt.launchOperationId,
        },
        WORKSPACE_ID,
        { issueWritePermit: false },
      )
      if (!verified.success) throw new Error(verified.error.message)
      const bound = await created.service.bindArticlePublishingRuntime(
        created.affairId,
        attempt.id,
        attempt.executionGeneration,
        attempt.launchOperationId,
        runtimeBindingsFor(attempt, identity),
        WORKSPACE_ID,
        {
          ...verification,
          imageEnumerationComplete: true,
          images: [
            {
              src: mode === 'missing' ? 'https://i-blog.csdnimg.cn/other.png' : platformUrl,
              loaded: mode !== 'not-loaded',
            },
          ],
        },
      )
      expect(bound.success).toBe(mode === 'present')
      if (bound.success) {
        expect(bound.data.articlePublishing?.assets[0]).toMatchObject({
          status: 'uploaded',
          platformUrl,
          uploadAttempts: [{ number: 1, status: 'succeeded' }],
        })
        expect(
          bound.data.articlePublishing?.sideEffects.filter((e) => e.kind === 'upload-asset'),
        ).toEqual([expect.objectContaining({ key: effect.key, status: 'verified' })])
      }
    },
  )

  it.each(['present', 'missing'] as const)(
    'blocks an unknown upload until user confirmation: %s',
    async (resolution) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await prepareUploadCheckpoint(created)
      await dispatchUploadEffect(created, 1)
      const workspaceRef = { kind: 'local' as const, path: directory }
      const uploading = await created.service.reportArticlePublishingAsset(
        {
          workspaceRef,
          affairId: created.affairId,
          attemptId: created.attemptId,
          assetId: created.assetId,
          status: 'uploading',
        },
        WORKSPACE_ID,
        trustedReporter(created.reporter, 'asset-absent'),
      )
      expect(uploading.success).toBe(true)
      const unknown = await created.service.reportArticlePublishingAsset(
        {
          workspaceRef,
          affairId: created.affairId,
          attemptId: created.attemptId,
          assetId: created.assetId,
          status: 'result-unknown',
          evidence: '上传动作已派发，但连接在页面读回前断开',
          error: { code: 'CDP_DISCONNECTED', message: '无法确认上传结果' },
        },
        WORKSPACE_ID,
        created.reporter,
      )
      expect(unknown.success).toBe(true)

      await expect(resumeAndBindPublishingTask(created)).rejects.toThrow(
        '旧代次图片或保存结果仍不确定',
      )
      const before = created.service.getSnapshot()
      const filePath = join(directory, 'affairs.json')
      const storedBefore = await readFile(filePath, 'utf8')
      await expect(
        created.service.resolveArticlePublishingAsset(
          created.affairId,
          created.assetId,
          resolution,
          WORKSPACE_ID,
          { platformUrl: 'https://i-blog.csdnimg.cn/direct/observed.png', isCurrent: () => false },
        ),
      ).resolves.toMatchObject({ success: false, error: { code: 'INVALID_TRANSITION' } })
      expect(created.service.getSnapshot()).toEqual(before)
      expect(await readFile(filePath, 'utf8')).toBe(storedBefore)
      const resolved = await created.service.resolveArticlePublishingAsset(
        created.affairId,
        created.assetId,
        resolution,
        WORKSPACE_ID,
      )
      expect(resolved).toMatchObject({
        success: true,
        data: {
          articlePublishing: {
            execution: { status: 'interrupted' },
            assets: [
              {
                status: resolution === 'present' ? 'uploaded' : 'retryable-failed',
                manualResolution: { status: resolution },
              },
            ],
            sideEffects: [
              expect.objectContaining({
                kind: 'upload-asset',
                status: resolution === 'present' ? 'verified' : 'rejected',
              }),
            ],
          },
        },
      })
      await created.service.flush()
      const reloaded = createService(directory)
      await reloaded.load()
      const restored = reloaded.getProjectSnapshot(WORKSPACE_ID)
      if (!restored.success) throw new Error(restored.error.message)
      expect(restored.data.affairs[0].articlePublishing?.assets[0]).toMatchObject({
        status: resolution === 'present' ? 'uploaded' : 'retryable-failed',
        manualResolution: { status: resolution },
      })
      expect(restored.data.affairs[0].articlePublishing?.publication.status).toBe('not-started')
      await reloaded.flush()
    },
  )

  it.each([
    'verified',
    'rejected-before-write',
    'rejected-only',
    'wrong-draft',
    'wrong-account',
    'wrong-title',
    'unknown-save',
    'stale-page',
    'pending-save',
  ] as const)(
    'completes save reconciliation without a redundant click only with safe autosave evidence: %s',
    async (scenario) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await prepareUploadCheckpoint(created)
      await dispatchUploadEffect(created, 1)
      for (const status of ['uploading', 'waiting-platform', 'verifying', 'uploaded'] as const) {
        const result = await created.service.reportArticlePublishingAsset(
          {
            workspaceRef: { kind: 'local', path: directory },
            affairId: created.affairId,
            attemptId: created.attemptId,
            assetId: created.assetId,
            status,
            evidence: 'image verified in current editor',
            ...(status === 'uploaded'
              ? { platformUrl: 'https://img-blog.csdnimg.cn/test.png' }
              : {}),
          },
          WORKSPACE_ID,
          trustedReporter(
            created.reporter,
            status === 'uploading'
              ? 'asset-absent'
              : status === 'uploaded'
                ? 'asset-uploaded'
                : undefined,
          ),
        )
        if (!result.success) throw new Error(result.error.message)
      }
      if (scenario === 'rejected-before-write') {
        // Seed history in this isolated fixture without triggering startup recovery.
        const snapshot = (created.service as unknown as { snapshot: WebAffairSnapshot }).snapshot
        const affair = snapshot.affairs.find((a) => a.id === created.affairId)!
        const effect = affair.articlePublishing!.sideEffects[0]
        affair.articlePublishing!.sideEffects.unshift({
          ...effect,
          key: `${created.affairId}:${created.attemptId}:g1:save-draft:autosave:fill-body:rejected`,
          kind: 'save-draft',
          targetId: 'autosave:fill-body:rejected',
          status: 'rejected',
          consumedAt: undefined,
          dispatchedAt: undefined,
        })
      }
      await advanceToSaveCheckpoint(created)
      if (scenario === 'rejected-only') {
        // Seed history in this isolated fixture without triggering startup recovery.
        const snapshot = (created.service as unknown as { snapshot: WebAffairSnapshot }).snapshot
        const affair = snapshot.affairs.find((a) => a.id === created.affairId)!
        for (const effect of affair.articlePublishing!.sideEffects) {
          if (effect.kind !== 'save-draft') continue
          effect.status = 'rejected'
          delete effect.dispatchedAt
          delete effect.consumedAt
        }
      }
      if (scenario === 'pending-save') {
        const result = await created.service.reserveArticlePublishingSideEffect(
          created.affairId,
          created.attemptId,
          created.reporter.executionGeneration,
          'save-draft',
          'manual-save:pending',
          '77777777-7777-4777-8777-777777777777',
          WORKSPACE_ID,
        )
        if (!result.success) throw new Error(result.error.message)
      }
      await reportPublishingCheckpoint(created, 'save-draft', 'verifying')
      const reporter = trustedReporter(created.reporter, 'checkpoint')
      if (scenario === 'wrong-draft') reporter.trustedPageEvidence!.draftId = '999999999'
      if (scenario === 'wrong-account')
        reporter.trustedPageEvidence!.platformAccountId = 'csdn:other'
      if (scenario === 'wrong-title') reporter.trustedPageEvidence!.normalizedTitle = 'Other'
      if (scenario === 'unknown-save') reporter.trustedPageEvidence!.saveState = 'unknown'
      if (scenario === 'stale-page') reporter.trustedPageEvidence!.isCurrent = () => false
      const result = await created.service.reportArticlePublishingCheckpoint(
        {
          workspaceRef: { kind: 'local', path: directory },
          affairId: created.affairId,
          attemptId: created.attemptId,
          stepId: 'save-draft',
          status: 'completed',
          evidence: 'current original draft verified saved',
        },
        WORKSPACE_ID,
        reporter,
      )
      expect(result.success).toBe(['verified', 'rejected-before-write'].includes(scenario))
      if (result.success) {
        expect(result.data.articlePublishing?.execution.currentStepId).toBe('publish')
        expect(result.data.articlePublishing?.publication.status).toBe('not-started')
        expect(
          result.data.articlePublishing?.sideEffects.some((effect) =>
            effect.targetId.startsWith('manual-save:'),
          ),
        ).toBe(false)
      }
    },
  )

  it.each([
    'matched',
    'mismatch',
    'stale',
    'wrong-draft',
    'wrong-account',
    'unknown-save',
  ] as const)(
    'finishes recovered body without replay only after complete fresh comparison: %s',
    async (mode) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await prepareUploadCheckpoint(created)
      await dispatchUploadEffect(created, 1)
      for (const status of ['uploading', 'waiting-platform', 'verifying', 'uploaded'] as const) {
        const result = await created.service.reportArticlePublishingAsset(
          {
            workspaceRef: { kind: 'local', path: directory },
            affairId: created.affairId,
            attemptId: created.attemptId,
            assetId: created.assetId,
            status,
            evidence: 'observed image',
            ...(status === 'uploaded'
              ? { platformUrl: 'https://img-blog.csdnimg.cn/test.png' }
              : {}),
          },
          WORKSPACE_ID,
          trustedReporter(
            created.reporter,
            status === 'uploading'
              ? 'asset-absent'
              : status === 'uploaded'
                ? 'asset-uploaded'
                : undefined,
          ),
        )
        if (!result.success) throw new Error(result.error.message)
      }
      await reportPublishingCheckpoint(created, 'upload-assets', 'verifying')
      await reportPublishingCheckpoint(created, 'upload-assets', 'completed')
      await reportPublishingCheckpoint(created, 'fill-body', 'running')
      await dispatchSaveEffect(created, 'fill-body')
      await created.service.interruptArticlePublishingLaunch(
        created.affairId,
        created.attemptId,
        'restart',
        WORKSPACE_ID,
      )
      const resumed = await created.service.acquireArticlePublishingAttempt(
        created.affairId,
        WORKSPACE_ID,
      )
      if (!resumed.success) throw new Error(resumed.error.message)
      const attempt = resumed.data.attempts[0]
      const recovery = resumed.data.articlePublishing!.draft!.recovery!
      const identity = {
        tabId: 'recovered-tab',
        browserTaskRunId: '88888888-8888-4888-8888-888888888888',
        browserViewRuntimeGeneration: 2,
        webContentsId: 20,
        playwrightConnectionGeneration: 2,
        playwrightPageBindingGeneration: 2,
      }
      const verification = {
        recoveryOperationId: recovery.operationId,
        draftId: '164148817',
        url: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        saveState: 'saved' as const,
      }
      const verified = await created.service.verifyArticlePublishingRecovery(
        {
          ...identity,
          ...verification,
          affairId: created.affairId,
          attemptId: attempt.id,
          executionGeneration: attempt.executionGeneration,
          launchOperationId: attempt.launchOperationId,
        },
        WORKSPACE_ID,
        { issueWritePermit: false },
      )
      if (!verified.success) throw new Error(verified.error.message)
      const bound = await created.service.bindArticlePublishingRuntime(
        created.affairId,
        attempt.id,
        attempt.executionGeneration,
        attempt.launchOperationId,
        runtimeBindingsFor(attempt, identity),
        WORKSPACE_ID,
        verification,
      )
      if (!bound.success) throw new Error(bound.error.message)
      const operation = bound.data.articlePublishing!.executionProtocol.current!
      const inspectIdentity = {
        workspaceId: WORKSPACE_ID,
        affairId: created.affairId,
        attemptId: attempt.id,
        executionGeneration: attempt.executionGeneration,
        launchOperationId: attempt.launchOperationId,
        runtime: { ...identity, agentRunId: `run-g${attempt.executionGeneration}` },
        expectedOperationRunId: operation.operationRunId,
        expectedOperationRevision: operation.revision,
      }
      const started = await created.service.startArticlePublishingFirstInspect(inspectIdentity)
      if (!started.success) throw new Error(started.error.message)
      const completed = await created.service.completeArticlePublishingFirstInspect({
        ...inspectIdentity,
        expectedOperationRevision:
          started.data.articlePublishing!.executionProtocol.current!.revision,
        pageKind: 'editor',
        ...verification,
      })
      if (!completed.success) throw new Error(completed.error.message)
      const reporter = trustedReporter(
        {
          ...created.reporter,
          executionGeneration: attempt.executionGeneration,
          launchOperationId: attempt.launchOperationId,
          conversationId: `conversation-g${attempt.executionGeneration}`,
          agentRunId: `run-g${attempt.executionGeneration}`,
        },
        'checkpoint',
      )
      reporter.trustedPageEvidence!.bodyMatchesFrozen = mode !== 'mismatch'
      reporter.trustedPageEvidence!.isCurrent = () => mode !== 'stale'
      if (mode === 'wrong-draft') reporter.trustedPageEvidence!.draftId = '999999999'
      if (mode === 'wrong-account') reporter.trustedPageEvidence!.platformAccountId = 'csdn:other'
      if (mode === 'unknown-save') reporter.trustedPageEvidence!.saveState = 'unknown'
      const input = {
        workspaceRef: { kind: 'local' as const, path: directory },
        affairId: created.affairId,
        attemptId: attempt.id,
        stepId: 'fill-body',
        evidence: 'current complete frozen body comparison',
      }
      await created.service.reportArticlePublishingCheckpoint(
        { ...input, status: 'verifying' },
        WORKSPACE_ID,
        reporter,
      )
      const result = await created.service.reportArticlePublishingCheckpoint(
        { ...input, status: 'completed' },
        WORKSPACE_ID,
        reporter,
      )
      expect(result.success, JSON.stringify(result.success ? {} : result.error)).toBe(
        mode === 'matched',
      )
      if (result.success) {
        expect(result.data.articlePublishing!.execution.currentStepId).toBe('fill-fields')
        const writes = result.data.articlePublishing!.sideEffects.filter((e) =>
          e.targetId.startsWith('autosave:fill-body:'),
        )
        expect(writes).toHaveLength(1)
        expect(writes[0].status).toBe('verified')
        expect(writes[0].executionGeneration).toBe(1)
        expect(
          result.data
            .articlePublishing!.checkpoints.find((c) => c.stepId === 'fill-body')!
            .details?.find((d) => d.id === 'body.verify')?.status,
        ).toBe('completed')
      }
    },
  )

  it('blocks an unknown draft save before Agent binding', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await prepareUploadCheckpoint(created)
    await dispatchUploadEffect(created, 1)
    const workspaceRef = { kind: 'local' as const, path: directory }
    for (const update of [
      { status: 'uploading' as const },
      { status: 'waiting-platform' as const, evidence: 'file accepted' },
      { status: 'verifying' as const, evidence: 'image visible' },
      {
        status: 'uploaded' as const,
        platformUrl: 'https://img-blog.csdnimg.cn/save-recovery.png',
        evidence: 'image visible in editor',
      },
    ]) {
      const result = await created.service.reportArticlePublishingAsset(
        {
          workspaceRef,
          affairId: created.affairId,
          attemptId: created.attemptId,
          assetId: created.assetId,
          ...update,
        },
        WORKSPACE_ID,
        trustedReporter(
          created.reporter,
          update.status === 'uploading'
            ? 'asset-absent'
            : update.status === 'uploaded'
              ? 'asset-uploaded'
              : undefined,
        ),
      )
      if (!result.success) throw new Error(result.error.message)
    }
    await advanceToSaveCheckpoint(created)
    const sideEffectKey = await dispatchSaveEffect(created, 'save-draft')
    const before = created.service.getProjectSnapshot(WORKSPACE_ID)
    if (!before.success) throw new Error(before.error.message)
    const attempt = before.data.affairs[0].attempts.find((item) => item.id === created.attemptId)!
    const unknown = await created.service.observeArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      attempt.executionGeneration,
      sideEffectKey,
      'result-unknown',
      WORKSPACE_ID,
    )
    if (!unknown.success) throw new Error(unknown.error.message)

    await expect(resumeAndBindPublishingTask(created)).rejects.toThrow(
      '旧代次图片或保存结果仍不确定',
    )
  })

  it.each(['dispatched', 'verifying', 'result-unknown'] as const)(
    'resumes CSDN review directly into read-only Runtime despite historical autosave uncertainty: %s',
    async (publicationStatus) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      await created.service.flush()
      const store = new WebAffairStore(join(directory, 'affairs.json'))
      const snapshot = await store.load()
      const affair = snapshot.affairs.find((a) => a.id === created.affairId)!
      const publishing = affair.articlePublishing!
      const attempt = affair.attempts[0]
      publishing.publication = { status: publicationStatus }
      publishing.draft = {
        platformDraftId: '164148817',
        platformAccountId: 'csdn:test-user',
        url: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
        normalizedTitle: 'Article',
      }
      publishing.execution.currentStepId = 'verify-publication'
      // Preserve an unresolved historical autosave. Result verification must not
      // grant a draft write permit or rewrite this evidence to get past binding.
      publishing.sideEffects = ['save-draft', 'publish'].map((kind) => ({
        key: `review-${kind}`,
        affairId: affair.id,
        attemptId: attempt.id,
        executionGeneration: attempt.executionGeneration,
        kind: kind as 'save-draft' | 'publish',
        targetId: kind === 'publish' ? 'final' : 'autosave:fill-fields:title',
        status: 'result-unknown' as const,
        reservedAt: new Date().toISOString(),
        dispatchedAt: new Date().toISOString(),
        browserTaskRunId: attempt.browserTaskRunId,
      }))
      const service = created.service
      Reflect.set(service, 'snapshot', snapshot)
      const handedOff = await service.handoffAttempt(
        {
          workspaceRef: { kind: 'local', path: directory },
          affairId: affair.id,
          attemptId: attempt.id,
          reason: '平台审核中，等待公开结果',
        },
        WORKSPACE_ID,
      )
      if (!handedOff.success) throw new Error(handedOff.error.message)
      const resumed = await service.resumeArticlePublishingAfterHandoff(
        affair.id,
        attempt.id,
        WORKSPACE_ID,
      )
      if (!resumed.success) throw new Error(resumed.error.message)
      const next = resumed.data.attempts[0]
      expect(resumed.data.articlePublishing?.draft).toEqual(publishing.draft)
      expect(resumed.data.articlePublishing?.executionProtocol.current).toBeUndefined()
      const started = await service.markArticlePublishingAttemptStarted(
        affair.id,
        next.id,
        WORKSPACE_ID,
      )
      expect(started.success && started.data.articlePublishing?.execution.currentStepId).toBe(
        'verify-publication',
      )
      const bound = await service.bindArticlePublishingRuntime(
        affair.id,
        next.id,
        next.executionGeneration,
        next.launchOperationId,
        runtimeBindingsFor(next, {
          tabId: 'review-tab',
          browserTaskRunId: randomUUID(),
          browserViewRuntimeGeneration: 2,
          webContentsId: 2,
          playwrightConnectionGeneration: 2,
          playwrightPageBindingGeneration: 2,
        }),
        WORKSPACE_ID,
      )
      expect(bound.success, JSON.stringify(bound.success ? {} : bound.error)).toBe(true)
      if (bound.success) {
        expect(bound.data.articlePublishing?.publication.status).toBe(publicationStatus)
        expect(bound.data.articlePublishing?.sideEffects).toEqual(publishing.sideEffects)
        expect(bound.data.articlePublishing?.draft?.recovery?.writePermit).toBeUndefined()
      }
      await service.flush()
    },
  )

  it.each(['csdn', 'toutiao'] as const)(
    'keeps host review read-only through runtime exits, restart and rechecks on %s',
    async (adapterId) => {
      const created = await createStartedTask(directory, sourcePath, imagePath)
      const { service, reporter, affairId, attemptId } = created
      await service.flush()
      const store = new WebAffairStore(join(directory, 'affairs.json'))
      const snapshot = await store.load()
      const affair = snapshot.affairs.find((a) => a.id === affairId)!
      const p = affair.articlePublishing!
      const attempt = affair.attempts[0]
      const now = new Date().toISOString()
      const draftId = '164148817'
      const uid = adapterId === 'csdn' ? 'csdn:test-user' : '123456789'
      const url =
        (adapterId === 'csdn'
          ? 'https://blog.csdn.net/test-user/article/details/'
          : 'https://www.toutiao.com/w/') + draftId
      const src =
        'https://p3-sign.toutiaoimg.com/tos-cn-i-ezhpy3drpa/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      p.adapterId = adapterId
      p.draft = {
        platformDraftId: draftId,
        platformAccountId: uid,
        url:
          (adapterId === 'csdn'
            ? 'https://mp.csdn.net/mp_blog/creation/editor/'
            : 'https://mp.toutiao.com/profile_v4/weitoutiao/publish?draft_id=') + draftId,
        normalizedTitle: 'Article',
        lastVerifiedAt: now,
      }
      p.assets =
        adapterId === 'csdn'
          ? []
          : p.assets.map((asset) => ({ ...asset, status: 'uploaded', platformUrl: src }))
      p.execution.currentStepId = adapterId === 'csdn' ? 'verify-publication' : 'publish'
      p.executionProtocol.current = undefined
      p.checkpoints.forEach((c) => {
        c.status =
          c.stepId === p.execution.currentStepId
            ? 'running'
            : c.stepId === 'verify-publication'
              ? 'pending'
              : 'completed'
      })
      p.publication = { status: 'dispatched' }
      p.sideEffects = [
        {
          key: 'dispatch',
          affairId,
          attemptId,
          executionGeneration: 1,
          kind: 'publish',
          targetId: 'final',
          status: 'dispatched',
          reservedAt: now,
          dispatchedAt: now,
          browserTaskRunId: attempt.browserTaskRunId,
        },
      ]
      Reflect.set(service, 'snapshot', snapshot)
      const base = {
        workspaceRef: { kind: 'local' as const, path: directory },
        affairId,
        attemptId,
      }
      const evidence =
        adapterId === 'csdn'
          ? { adapterId, url }
          : { adapterId, urls: [], images: [{ src, loaded: true }] }
      const input = { ...reporter, uid, draftId, status: '审核中', evidence }
      const forged = await service.reportArticlePublishingCheckpoint(
        {
          ...base,
          stepId: 'verify-publication',
          status: 'waiting-human',
          error: { code: 'PLATFORM_REVIEW_BLOCKED', message: '审核中' },
        },
        WORKSPACE_ID,
        reporter,
      )
      expect(forged.success).toBe(false)
      for (const invalid of [{ uid: 'other' }, { draftId: '42' }, { status: '仅自己可见' }]) {
        expect(
          (await service.recordPlatformReview({ ...input, ...invalid }, () => true)).success,
        ).toBe(false)
      }
      expect((await service.recordPlatformReview(input, () => false)).success).toBe(false)
      const saved = await service.recordPlatformReview(input, () => true)
      if (!saved.success) throw Error(saved.error.message)
      const state = saved.data.articlePublishing!
      expect(platformReviewLabel(state)).toBe('等待平台审核')
      await expect(
        createDraftTask(directory, sourcePath, imagePath, {
          service,
          accountId: attempt.accountId,
        }),
      ).rejects.toThrow('不能重复投递')
      for (const action of [
        service.resumeArticlePublishingAttempt(affairId, attemptId, WORKSPACE_ID),
        service.resumeArticlePublishingAfterHandoff(affairId, attemptId, WORKSPACE_ID),
        service.finishAttempt(
          { ...base, outcome: 'succeeded', summary: '自报成功', url },
          WORKSPACE_ID,
          reporter,
        ),
      ])
        expect((await action).success).toBe(false)
      expect(canVerifySubmissionOnly(state, saved.data.attempts[0])).toBe(true)
      expect(
        canVerifySubmissionOnly(
          { ...state, publication: { status: 'dispatched' } },
          saved.data.attempts[0],
        ),
      ).toBe(false)
      expect(eligibleCsdnRetryEffect(state)).toBeUndefined()
      expect(hasCsdnRetryAuthorization(state)).toBe(false)
      expect(state.sideEffects).toMatchObject([
        { key: 'dispatch', status: 'verified', dispatchedAt: now },
      ])
      expect(state.publication.status).toBe('dispatched')
      expect(saved.data.attempts[0].runtimeBindings.every((b) => b.status === 'terminal')).toBe(
        true,
      )
      for (const source of [
        'agent-terminal',
        'browser-terminal',
        'tab-lost',
        'launch-timeout',
        'lease-expired',
        'shutdown',
        'startup',
        'user-cancel',
      ] as const) {
        for (const reason of source === 'agent-terminal'
          ? ['completed', 'failed', 'cancelled', 'interrupted', 'crashed']
          : [source]) {
          const ended = await service.reconcileArticlePublishingRuntime({
            ...reporter,
            source,
            eventId: randomUUID(),
            reason,
            reasonCode: 'EXIT',
            observedAt: now,
            runtimeIdentity: attempt.runtimeBindings.find(
              (b) =>
                b.kind ===
                (source === 'agent-terminal'
                  ? 'agent-run'
                  : source === 'browser-terminal'
                    ? 'browser-task'
                    : 'browser-tab'),
            ) as never,
          })
          expect(ended.success && platformReviewLabel(ended.data.articlePublishing)).toBe(
            '等待平台审核',
          )
        }
      }
      expect(
        (
          await service.acquireArticlePublishingAttempt(affairId, WORKSPACE_ID, {
            observedGeneration: 1,
            previousEffectKey: 'dispatch',
            acceptPossibleDuplicate: true,
          })
        ).success,
      ).toBe(false)
      expect(
        (
          await service.startAttempt(
            { ...base, nodeId: attempt.nodeId, accountId: attempt.accountId },
            WORKSPACE_ID,
          )
        ).success,
      ).toBe(false)
      expect(
        (await service.returnAttempt({ ...base, url, observationSummary: '继续' }, WORKSPACE_ID))
          .success,
      ).toBe(false)
      expect(
        (await service.markArticlePublishingAttemptStarted(affairId, attemptId, WORKSPACE_ID))
          .success,
      ).toBe(false)
      expect(
        (
          await service.reserveArticlePublishingSideEffect(
            affairId,
            attemptId,
            1,
            'publish',
            'final',
            attempt.browserTaskRunId!,
            WORKSPACE_ID,
          )
        ).success,
      ).toBe(false)
      expect(
        (
          await service.consumeArticlePublishingSideEffect(
            affairId,
            attemptId,
            1,
            'dispatch',
            attempt.browserTaskRunId!,
            WORKSPACE_ID,
          )
        ).success,
      ).toBe(false)
      expect(
        (
          await service.dispatchArticlePublishingSideEffect(
            affairId,
            attemptId,
            1,
            'dispatch',
            attempt.browserTaskRunId!,
            WORKSPACE_ID,
          )
        ).success,
      ).toBe(false)
      await service.observeArticlePublishingSideEffect(
        affairId,
        attemptId,
        1,
        'dispatch',
        'result-unknown',
        WORKSPACE_ID,
      )
      await service.flush()
      const restarted = createService(directory)
      await restarted.load()
      const latest = restarted.getProjectSnapshot(WORKSPACE_ID)
      expect(latest.success && platformReviewLabel(latest.data.affairs[0].articlePublishing)).toBe(
        '等待平台审核',
      )
      const checking = await restarted.acquireArticlePublishingAttempt(affairId, WORKSPACE_ID)
      if (!checking.success) throw Error(checking.error.message)
      const launch = checking.data.attempts[0]
      const lost = await restarted.reconcileArticlePublishingRuntime({
        ...reporter,
        executionGeneration: launch.executionGeneration,
        launchOperationId: launch.launchOperationId,
        source: 'launch-timeout',
        eventId: randomUUID(),
        reason: '核验超时',
        reasonCode: 'TIMEOUT',
        observedAt: now,
      })
      expect(lost.success && platformReviewLabel(lost.data.articlePublishing)).toBe('等待平台审核')
      for (const status of ['审核中', '审核未通过']) {
        const acquired = await restarted.acquireArticlePublishingAttempt(affairId, WORKSPACE_ID)
        if (!acquired.success) throw Error(acquired.error.message)
        expect(acquired.data.articlePublishing!.execution.currentStepId).toBe('verify-publication')
        const current = acquired.data.attempts[0]
        const result = await restarted.recordPlatformReview(
          {
            ...input,
            status,
            executionGeneration: current.executionGeneration,
            launchOperationId: current.launchOperationId,
          },
          () => true,
        )
        if (!result.success) throw Error(result.error.message)
        expect(platformReviewLabel(result.data.articlePublishing)).toBe(
          status === '审核中' ? '等待平台审核' : '平台审核未通过',
        )
        expect(result.data.articlePublishing!.sideEffects).toHaveLength(1)
      }
      const active = await resumeAndBindPublishingTask({ ...created, service: restarted })
      if (adapterId === 'toutiao') {
        const record = await restarted.recordToutiaoPublicationLocation(
          { ...active, uid, url, imageUrls: [src] },
          () => true,
        )
        if (!record.success) throw Error(record.error.message)
      }
      const trusted = trustedReporter(active, 'published', url)
      Object.assign(trusted.trustedPageEvidence!, {
        adapterId,
        platformAccountId: uid,
        bodyMatchesFrozen: true,
      })
      for (const status of ['verifying', 'completed'] as const) {
        const result = await restarted.reportArticlePublishingCheckpoint(
          {
            ...base,
            stepId: 'verify-publication',
            status,
            evidence: '已核验',
            outputRefs: { publicationUrl: url },
          },
          WORKSPACE_ID,
          trusted,
        )
        if (!result.success) throw Error(result.error.message)
      }
      const finished = await restarted.finishAttempt(
        { ...base, outcome: 'succeeded', summary: '已核验公开页', url },
        WORKSPACE_ID,
        trusted,
      )
      expect(finished.success && finished.data.articlePublishing?.publication.status).toBe(
        'published',
      )
      await restarted.flush()
    },
    20000,
  )

  it('returns a waiting-human article task to the same Attempt for fresh observation', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    const handedOff = await created.service.handoffAttempt(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        attemptId: created.attemptId,
        reason: '需要用户处理验证码',
      },
      WORKSPACE_ID,
    )
    expect(handedOff.success).toBe(true)
    if (!handedOff.success) return
    expect(handedOff.data.articlePublishing?.execution.status).toBe('waiting-human')
    expect(handedOff.data.attempts[0].status).toBe('waiting-human')

    const attempt = handedOff.data.attempts[0]
    const binding = attempt.runtimeBindings.find((b) => b.kind === 'browser-task')!
    expect(binding.status).toBe('terminal')
    const ended = await created.service.reconcileArticlePublishingRuntime({
      eventId: 'after-handoff',
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      source: 'browser-terminal',
      observedAt: new Date().toISOString(),
      runtimeIdentity: binding as never,
      reasonCode: 'RUN_ENDED',
      reason: 'Agent ended after handoff',
    })
    expect(ended.success && ended.data.articlePublishing?.execution.status).toBe('waiting-human')

    const resumed = await created.service.resumeArticlePublishingAfterHandoff(
      created.affairId,
      created.attemptId,
      WORKSPACE_ID,
    )
    expect(resumed.success).toBe(true)
    if (!resumed.success) return
    expect(resumed.data.attempts).toHaveLength(1)
    expect(resumed.data.attempts[0]).toMatchObject({
      id: created.attemptId,
      status: 'preparing',
    })
    expect(resumed.data.articlePublishing?.execution).toMatchObject({
      status: 'preparing',
      currentAttemptId: created.attemptId,
    })
    expect(resumed.data.articlePublishing?.checkpoints[0].status).toBe('needs-reconcile')
  })

  it('persists a recovery generation and refuses runtime binding until the exact page permit is verified', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    const draftUrl = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
    const recorded = await created.service.recordArticlePublishingDraftAnchor(
      created.affairId,
      created.attemptId,
      created.reporter.executionGeneration,
      created.reporter.launchOperationId,
      draftUrl,
      WORKSPACE_ID,
      '77777777-7777-4777-8777-777777777777',
    )
    expect(recorded.success).toBe(true)
    const observed = await created.service.recordArticlePublishingPageObservation(
      {
        affairId: created.affairId,
        attemptId: created.attemptId,
        executionGeneration: created.reporter.executionGeneration,
        browserTaskRunId: '77777777-7777-4777-8777-777777777777',
        draftId: '164148817',
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        url: draftUrl,
        saveState: 'saved',
      },
      WORKSPACE_ID,
    )
    expect(observed.success).toBe(true)
    const handedOff = await created.service.handoffAttempt(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        attemptId: created.attemptId,
        reason: 'Studio will restart',
      },
      WORKSPACE_ID,
    )
    expect(handedOff.success).toBe(true)

    const resumed = await created.service.resumeArticlePublishingAfterHandoff(
      created.affairId,
      created.attemptId,
      WORKSPACE_ID,
    )
    expect(resumed.success).toBe(true)
    if (!resumed.success) return
    const attempt = resumed.data.attempts[0]
    const recovery = resumed.data.articlePublishing?.draft?.recovery
    expect(recovery).toMatchObject({
      executionGeneration: attempt.executionGeneration,
      status: 'locating',
      expectedDraftId: '164148817',
    })
    if (!recovery) throw new Error('恢复操作未持久化')
    const bindings = runtimeBindingsFor(attempt, {
      tabId: 'recovered-tab',
      browserTaskRunId: '88888888-8888-4888-8888-888888888888',
      browserViewRuntimeGeneration: 2,
      webContentsId: 20,
      playwrightConnectionGeneration: 3,
      playwrightPageBindingGeneration: 4,
    })

    const rejected = await created.service.bindArticlePublishingRuntime(
      created.affairId,
      attempt.id,
      attempt.executionGeneration,
      attempt.launchOperationId,
      bindings,
      WORKSPACE_ID,
    )
    expect(rejected).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('写入许可') },
    })

    const verified = await created.service.verifyArticlePublishingRecovery(
      {
        affairId: created.affairId,
        attemptId: attempt.id,
        executionGeneration: attempt.executionGeneration,
        launchOperationId: attempt.launchOperationId,
        recoveryOperationId: recovery.operationId,
        draftId: '164148817',
        url: draftUrl,
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        saveState: 'saved',
        tabId: 'recovered-tab',
        browserViewRuntimeGeneration: 2,
        webContentsId: 20,
        playwrightConnectionGeneration: 3,
        playwrightPageBindingGeneration: 4,
      },
      WORKSPACE_ID,
    )
    expect(verified).toMatchObject({
      success: true,
      data: {
        articlePublishing: {
          draft: {
            recovery: {
              status: 'verified',
              writePermit: {
                recoveryOperationId: recovery.operationId,
                tabId: 'recovered-tab',
                playwrightPageBindingGeneration: 4,
              },
            },
          },
        },
      },
    })

    const bound = await created.service.bindArticlePublishingRuntime(
      created.affairId,
      attempt.id,
      attempt.executionGeneration,
      attempt.launchOperationId,
      bindings,
      WORKSPACE_ID,
    )
    expect(bound.success).toBe(true)
    const rebound = await created.service.rebindArticlePublishingBrowserRuntime({
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      browserTaskRunId: '88888888-8888-4888-8888-888888888888',
      tabId: 'recovered-tab',
      previousBrowserViewRuntimeGeneration: 2,
      previousWebContentsId: 20,
      browserViewRuntimeGeneration: 3,
      webContentsId: 21,
      previousPlaywrightConnectionGeneration: 3,
      previousPlaywrightPageBindingGeneration: 4,
      playwrightConnectionGeneration: 4,
      playwrightPageBindingGeneration: 5,
      recoveryVerification: {
        recoveryOperationId: recovery.operationId,
        draftId: '164148817',
        url: draftUrl,
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        saveState: 'saved',
      },
    })
    expect(rebound).toMatchObject({
      success: true,
      data: {
        articlePublishing: {
          draft: {
            recovery: {
              status: 'verified',
              writePermit: { playwrightPageBindingGeneration: 5 },
            },
          },
        },
      },
    })
    if (!rebound.success) return
    expect(
      rebound.data.attempts[0].runtimeBindings.filter((binding) => binding.status === 'active'),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'browser-tab',
          browserViewRuntimeGeneration: 3,
          webContentsId: 21,
        }),
        expect.objectContaining({
          kind: 'browser-task',
          browserViewRuntimeGeneration: 3,
          webContentsId: 21,
          playwrightConnectionGeneration: 4,
          playwrightPageBindingGeneration: 5,
        }),
      ]),
    )
    const permit = rebound.data.articlePublishing?.draft?.recovery?.writePermit
    if (!permit) throw new Error('恢复许可未持久化')
    const refreshed = await created.service.recordArticlePublishingPageObservation(
      {
        affairId: created.affairId,
        attemptId: attempt.id,
        executionGeneration: attempt.executionGeneration,
        browserTaskRunId: '88888888-8888-4888-8888-888888888888',
        permitId: permit.id,
        draftId: '164148817',
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        url: draftUrl,
        saveState: 'saved',
      },
      WORKSPACE_ID,
    )
    expect(refreshed).toMatchObject({
      success: true,
      data: {
        articlePublishing: {
          draft: {
            recovery: { writePermit: { id: permit.id } },
          },
        },
      },
    })
    const stalePermit = await created.service.recordArticlePublishingPageObservation(
      {
        affairId: created.affairId,
        attemptId: attempt.id,
        executionGeneration: attempt.executionGeneration,
        browserTaskRunId: '88888888-8888-4888-8888-888888888888',
        permitId: 'stale-permit',
        draftId: '164148817',
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        url: draftUrl,
        saveState: 'saved',
      },
      WORKSPACE_ID,
    )
    expect(stalePermit).toMatchObject({ success: false })
  })

  it('atomically exposes recovery operations and lets exact Page inspection own the first checkpoints', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    const draftUrl = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
    const before = created.service.getProjectSnapshot(WORKSPACE_ID)
    if (!before.success) throw new Error(before.error.message)
    const firstAttempt = before.data.affairs[0].attempts[0]
    const anchored = await created.service.recordArticlePublishingDraftAnchor(
      created.affairId,
      created.attemptId,
      firstAttempt.executionGeneration,
      firstAttempt.launchOperationId,
      draftUrl,
      WORKSPACE_ID,
      '77777777-7777-4777-8777-777777777777',
    )
    expect(anchored.success).toBe(true)
    const observed = await created.service.recordArticlePublishingPageObservation(
      {
        affairId: created.affairId,
        attemptId: created.attemptId,
        executionGeneration: firstAttempt.executionGeneration,
        browserTaskRunId: '77777777-7777-4777-8777-777777777777',
        draftId: '164148817',
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        url: draftUrl,
        saveState: 'saved',
      },
      WORKSPACE_ID,
    )
    expect(observed.success).toBe(true)
    const handedOff = await created.service.handoffAttempt(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        attemptId: created.attemptId,
        reason: '模拟 Studio 重启前的人工交接',
      },
      WORKSPACE_ID,
    )
    expect(handedOff.success).toBe(true)
    const resumed = await created.service.resumeArticlePublishingAfterHandoff(
      created.affairId,
      created.attemptId,
      WORKSPACE_ID,
    )
    if (!resumed.success) throw new Error(resumed.error.message)
    const attempt = resumed.data.attempts[0]
    const recovery = resumed.data.articlePublishing?.draft?.recovery
    if (!recovery) throw new Error('恢复状态不存在')
    expect(resumed.data.articlePublishing?.executionProtocol.current).toMatchObject({
      definitionId: 'recovery.restore-exact-draft',
      checkpointId: 'open-editor',
      owner: 'studio',
    })

    const observedRecovery = await created.service.verifyArticlePublishingRecovery(
      {
        affairId: created.affairId,
        attemptId: attempt.id,
        executionGeneration: attempt.executionGeneration,
        launchOperationId: attempt.launchOperationId,
        recoveryOperationId: recovery.operationId,
        draftId: '164148817',
        url: draftUrl,
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        saveState: 'saved',
        tabId: 'recovered-tab',
        browserViewRuntimeGeneration: 31,
        webContentsId: 310,
        playwrightConnectionGeneration: 31,
        playwrightPageBindingGeneration: 31,
      },
      WORKSPACE_ID,
      { issueWritePermit: false },
    )
    if (!observedRecovery.success) throw new Error(observedRecovery.error.message)
    expect(observedRecovery.data.articlePublishing?.draft?.recovery?.writePermit).toBeUndefined()
    expect(observedRecovery.data.articlePublishing?.executionProtocol.current).toMatchObject({
      definitionId: 'runtime.prepare-first-inspect',
      status: 'running',
    })

    const identity = {
      tabId: 'recovered-tab',
      browserTaskRunId: '88888888-8888-4888-8888-888888888888',
      browserViewRuntimeGeneration: 32,
      webContentsId: 320,
      playwrightConnectionGeneration: 32,
      playwrightPageBindingGeneration: 32,
    }
    const bindings = runtimeBindingsFor(attempt, identity)
    const bound = await created.service.bindArticlePublishingRuntime(
      created.affairId,
      attempt.id,
      attempt.executionGeneration,
      attempt.launchOperationId,
      bindings,
      WORKSPACE_ID,
      {
        recoveryOperationId: recovery.operationId,
        draftId: '164148817',
        url: draftUrl,
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        saveState: 'saved',
      },
    )
    if (!bound.success) throw new Error(bound.error.message)
    expect(bound.data.articlePublishing?.draft?.recovery?.writePermit).toMatchObject({
      browserViewRuntimeGeneration: 32,
      playwrightPageBindingGeneration: 32,
    })
    expect(bound.data.articlePublishing?.executionProtocol.current).toMatchObject({
      definitionId: 'page.first-inspect',
      checkpointId: 'open-editor',
      status: 'ready',
      runtime: { browserTaskRunId: identity.browserTaskRunId },
    })

    const reboundIdentity = {
      ...identity,
      browserViewRuntimeGeneration: 33,
      webContentsId: 330,
      playwrightConnectionGeneration: 33,
      playwrightPageBindingGeneration: 33,
    }
    const rebound = await created.service.rebindArticlePublishingBrowserRuntime({
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      browserTaskRunId: identity.browserTaskRunId,
      tabId: identity.tabId,
      previousBrowserViewRuntimeGeneration: identity.browserViewRuntimeGeneration,
      previousWebContentsId: identity.webContentsId,
      browserViewRuntimeGeneration: reboundIdentity.browserViewRuntimeGeneration,
      webContentsId: reboundIdentity.webContentsId,
      previousPlaywrightConnectionGeneration: identity.playwrightConnectionGeneration,
      previousPlaywrightPageBindingGeneration: identity.playwrightPageBindingGeneration,
      playwrightConnectionGeneration: reboundIdentity.playwrightConnectionGeneration,
      playwrightPageBindingGeneration: reboundIdentity.playwrightPageBindingGeneration,
      recoveryVerification: {
        recoveryOperationId: recovery.operationId,
        draftId: '164148817',
        url: draftUrl,
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        saveState: 'saved',
      },
    })
    if (!rebound.success) throw new Error(rebound.error.message)
    expect(rebound.data.articlePublishing?.executionProtocol.current).toMatchObject({
      definitionId: 'page.first-inspect',
      status: 'ready',
      runtime: {
        webContentsId: 330,
        playwrightPageBindingGeneration: 33,
      },
    })

    const runtime = {
      ...reboundIdentity,
      agentRunId: `run-g${attempt.executionGeneration}`,
    }
    const openEditorOperation = rebound.data.articlePublishing?.executionProtocol.current
    if (!openEditorOperation) throw new Error('missing open-editor operation')
    const startOpenEditor = await created.service.startArticlePublishingFirstInspect({
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      expectedOperationRunId: openEditorOperation.operationRunId,
      expectedOperationRevision: openEditorOperation.revision,
      runtime,
    })
    expect(startOpenEditor.success).toBe(true)
    const runningOpenEditor = startOpenEditor.success
      ? startOpenEditor.data.articlePublishing?.executionProtocol.current
      : undefined
    if (!runningOpenEditor) throw new Error('missing running open-editor operation')
    const completeOpenEditor = await created.service.completeArticlePublishingFirstInspect({
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      expectedOperationRunId: runningOpenEditor.operationRunId,
      expectedOperationRevision: runningOpenEditor.revision,
      runtime,
      pageKind: 'editor',
      platformAccountId: 'csdn:test-user',
      draftId: '164148817',
      normalizedTitle: 'Article',
      saveState: 'saved',
    })
    if (!completeOpenEditor.success) throw new Error(completeOpenEditor.error.message)
    expect(completeOpenEditor.data.articlePublishing?.checkpoints[0]).toMatchObject({
      stepId: 'open-editor',
      status: 'completed',
    })
    expect(completeOpenEditor.data.articlePublishing?.executionProtocol.current).toMatchObject({
      definitionId: 'page.first-inspect',
      checkpointId: 'verify-account',
      status: 'ready',
    })

    const verifyAccountOperation =
      completeOpenEditor.data.articlePublishing?.executionProtocol.current
    if (!verifyAccountOperation) throw new Error('missing verify-account operation')
    const startedAccount = await created.service.startArticlePublishingFirstInspect({
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      expectedOperationRunId: verifyAccountOperation.operationRunId,
      expectedOperationRevision: verifyAccountOperation.revision,
      runtime,
    })
    if (!startedAccount.success) throw new Error(startedAccount.error.message)
    const runningAccount = startedAccount.data.articlePublishing?.executionProtocol.current
    if (!runningAccount) throw new Error('missing running verify-account operation')
    const completeAccount = await created.service.completeArticlePublishingFirstInspect({
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      expectedOperationRunId: runningAccount.operationRunId,
      expectedOperationRevision: runningAccount.revision,
      runtime,
      pageKind: 'editor',
      platformAccountId: 'csdn:test-user',
      draftId: '164148817',
      normalizedTitle: 'Article',
      saveState: 'saved',
    })
    if (!completeAccount.success) throw new Error(completeAccount.error.message)
    expect(completeAccount.data.articlePublishing?.checkpoints[1]).toMatchObject({
      stepId: 'verify-account',
      status: 'completed',
    })
    expect(completeAccount.data.articlePublishing?.execution.currentStepId).toBe('upload-assets')
    expect(completeAccount.data.articlePublishing?.executionProtocol.current).toBeUndefined()
    expect(
      completeAccount.data.articlePublishing?.executionProtocol.recentTransitions.map(
        (transition) => transition.kind,
      ),
    ).toEqual(
      expect.arrayContaining([
        'recovery-started',
        'draft-restored',
        'draft-reverified',
        'lease-transferred',
        'binding-committed',
        'runtime-ready',
        'first-inspect-started',
        'first-inspect-completed',
      ]),
    )
  })

  it('keeps an internal Runtime operation failure out of the human-handoff state', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    const before = created.service.getProjectSnapshot(WORKSPACE_ID)
    if (!before.success) throw new Error(before.error.message)
    const firstAttempt = before.data.affairs[0].attempts[0]
    const draftUrl = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
    await created.service.recordArticlePublishingDraftAnchor(
      created.affairId,
      created.attemptId,
      firstAttempt.executionGeneration,
      firstAttempt.launchOperationId,
      draftUrl,
      WORKSPACE_ID,
      '77777777-7777-4777-8777-777777777777',
    )
    await created.service.recordArticlePublishingPageObservation(
      {
        affairId: created.affairId,
        attemptId: created.attemptId,
        executionGeneration: firstAttempt.executionGeneration,
        browserTaskRunId: '77777777-7777-4777-8777-777777777777',
        draftId: '164148817',
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        url: draftUrl,
        saveState: 'saved',
      },
      WORKSPACE_ID,
    )
    await created.service.handoffAttempt(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        attemptId: created.attemptId,
        reason: '模拟 Studio 重启前的人工交接',
      },
      WORKSPACE_ID,
    )
    const resumed = await created.service.resumeArticlePublishingAfterHandoff(
      created.affairId,
      created.attemptId,
      WORKSPACE_ID,
    )
    if (!resumed.success) throw new Error(resumed.error.message)
    const attempt = resumed.data.attempts[0]
    const currentOperation = resumed.data.articlePublishing?.executionProtocol.current
    if (!currentOperation) throw new Error('missing current operation')

    const failed = await created.service.failArticlePublishingCurrentOperation({
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      expectedOperationRunId: currentOperation.operationRunId,
      expectedOperationRevision: currentOperation.revision,
      failure: {
        category: 'studio-runtime',
        code: 'studio_runtime.page_rebind_failed',
        message: 'Page Runtime 重绑定失败',
      },
    })
    if (!failed.success) throw new Error(failed.error.message)
    expect(failed.data.articlePublishing?.execution.status).toBe('interrupted')
    expect(failed.data.attempts[0]).toMatchObject({
      status: 'interrupted',
      failureMessage: 'Page Runtime 重绑定失败',
    })
    expect(failed.data.articlePublishing?.executionProtocol.current).toMatchObject({
      status: 'failed',
      failure: { category: 'studio-runtime', code: 'studio_runtime.page_rebind_failed' },
    })
    expect(failed.data.articlePublishing?.draft?.recovery).toMatchObject({
      status: 'locating',
      failureReason: 'Page Runtime 重绑定失败',
    })
    expect(failed.data.articlePublishing?.draft?.recovery?.writePermit).toBeUndefined()
  })

  it('keeps the same Attempt retryable when Agent launch fails', async () => {
    const created = await createDraftTask(directory, sourcePath, imagePath)
    const started = await created.service.startAttempt(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        nodeId: created.nodeId,
        accountId: ACCOUNT_ID,
      },
      WORKSPACE_ID,
    )
    expect(started.success).toBe(true)
    if (!started.success) return
    const attemptId = started.data.attempts[0].id
    const marked = await created.service.markArticlePublishingAttemptStarted(
      created.affairId,
      attemptId,
      WORKSPACE_ID,
    )
    expect(marked.success).toBe(true)

    const recovered = await created.service.interruptArticlePublishingLaunch(
      created.affairId,
      attemptId,
      '发送 Agent 任务：runtime offline',
      WORKSPACE_ID,
    )
    expect(recovered.success).toBe(true)
    if (!recovered.success) return
    expect(recovered.data.articlePublishing?.execution.status).toBe('interrupted')
    expect(recovered.data.articlePublishing?.checkpoints[0].status).toBe('pending')
    expect(recovered.data.attempts).toHaveLength(1)
    expect(recovered.data.attempts[0]).toMatchObject({
      id: attemptId,
      status: 'interrupted',
      failureMessage: '发送 Agent 任务：runtime offline',
    })

    const resumed = await created.service.resumeArticlePublishingAttempt(
      created.affairId,
      attemptId,
      WORKSPACE_ID,
    )
    expect(resumed.success).toBe(true)
    if (!resumed.success) return
    expect(resumed.data.attempts).toHaveLength(1)
    expect(resumed.data.attempts[0]).toMatchObject({ id: attemptId, status: 'preparing' })
  })

  it('interrupts a live publishing Attempt when its Agent or BrowserTask ends', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)

    const interrupted = await created.service.interruptArticlePublishingRuntime(
      created.affairId,
      created.attemptId,
      'automation unavailable',
      WORKSPACE_ID,
    )

    expect(interrupted.success).toBe(true)
    if (!interrupted.success) return
    expect(interrupted.data.articlePublishing?.execution.status).toBe('interrupted')
    expect(interrupted.data.articlePublishing?.checkpoints[0].status).toBe('needs-reconcile')
    expect(interrupted.data.attempts[0]).toMatchObject({
      id: created.attemptId,
      status: 'interrupted',
      failureMessage: 'automation unavailable',
    })

    await expect(
      created.service.interruptArticlePublishingRuntime(
        created.affairId,
        created.attemptId,
        'late duplicate terminal event',
        WORKSPACE_ID,
      ),
    ).resolves.toMatchObject({ success: true })
  })

  it('revokes the current operation and rejects a late inspect completion after cancellation', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    const draftUrl = 'https://mp.csdn.net/mp_blog/creation/editor/164148817'
    await created.service.recordArticlePublishingDraftAnchor(
      created.affairId,
      created.attemptId,
      created.reporter.executionGeneration,
      created.reporter.launchOperationId,
      draftUrl,
      WORKSPACE_ID,
      '77777777-7777-4777-8777-777777777777',
    )
    await created.service.recordArticlePublishingPageObservation(
      {
        affairId: created.affairId,
        attemptId: created.attemptId,
        executionGeneration: created.reporter.executionGeneration,
        browserTaskRunId: '77777777-7777-4777-8777-777777777777',
        draftId: '164148817',
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        url: draftUrl,
        saveState: 'saved',
      },
      WORKSPACE_ID,
    )
    await created.service.handoffAttempt(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        attemptId: created.attemptId,
        reason: '模拟重启前交接',
      },
      WORKSPACE_ID,
    )
    const resumed = await created.service.resumeArticlePublishingAfterHandoff(
      created.affairId,
      created.attemptId,
      WORKSPACE_ID,
    )
    if (!resumed.success) throw new Error(resumed.error.message)
    const attempt = resumed.data.attempts[0]
    const recovery = resumed.data.articlePublishing?.draft?.recovery
    if (!recovery) throw new Error('missing recovery')
    await created.service.verifyArticlePublishingRecovery(
      {
        affairId: created.affairId,
        attemptId: attempt.id,
        executionGeneration: attempt.executionGeneration,
        launchOperationId: attempt.launchOperationId,
        recoveryOperationId: recovery.operationId,
        draftId: '164148817',
        url: draftUrl,
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        saveState: 'saved',
        tabId: 'recovered-tab',
        browserViewRuntimeGeneration: 2,
        webContentsId: 20,
        playwrightConnectionGeneration: 2,
        playwrightPageBindingGeneration: 2,
      },
      WORKSPACE_ID,
      { issueWritePermit: false },
    )
    const identity = {
      tabId: 'recovered-tab',
      browserTaskRunId: '88888888-8888-4888-8888-888888888888',
      browserViewRuntimeGeneration: 3,
      webContentsId: 30,
      playwrightConnectionGeneration: 3,
      playwrightPageBindingGeneration: 3,
    }
    const bound = await created.service.bindArticlePublishingRuntime(
      created.affairId,
      attempt.id,
      attempt.executionGeneration,
      attempt.launchOperationId,
      runtimeBindingsFor(attempt, identity),
      WORKSPACE_ID,
      {
        recoveryOperationId: recovery.operationId,
        draftId: '164148817',
        url: draftUrl,
        platformAccountId: 'csdn:test-user',
        normalizedTitle: 'Article',
        saveState: 'saved',
      },
    )
    if (!bound.success) throw new Error(bound.error.message)
    const operation = bound.data.articlePublishing?.executionProtocol.current
    const runtime = operation?.runtime
    if (!operation || !runtime) throw new Error('missing current inspect operation')
    const started = await created.service.startArticlePublishingFirstInspect({
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      expectedOperationRunId: operation.operationRunId,
      expectedOperationRevision: operation.revision,
      runtime,
    })
    if (!started.success) throw new Error(started.error.message)
    const runningOperation = started.data.articlePublishing?.executionProtocol.current
    if (!runningOperation) throw new Error('missing running inspect operation')
    const reporter: ArticlePublishingAgentReporter = {
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      conversationId: `conversation-g${attempt.executionGeneration}`,
      agentRunId: `run-g${attempt.executionGeneration}`,
    }
    await expect(
      created.service.reportArticlePublishingCheckpoint(
        {
          workspaceRef: { kind: 'local', path: directory },
          affairId: created.affairId,
          attemptId: attempt.id,
          stepId: 'open-editor',
          status: 'verifying',
          evidence: 'Agent 尝试绕过当前 operation',
        },
        WORKSPACE_ID,
        reporter,
      ),
    ).resolves.toMatchObject({
      success: false,
      error: { message: expect.stringContaining('当前 operation 尚未完成') },
    })

    const cancelled = await created.service.finishAttempt(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        attemptId: created.attemptId,
        outcome: 'cancelled',
        summary: '用户取消文章发布',
      },
      WORKSPACE_ID,
      reporter,
    )
    if (!cancelled.success) throw new Error(cancelled.error.message)
    expect(cancelled.data.articlePublishing?.executionProtocol.current).toMatchObject({
      operationRunId: runningOperation.operationRunId,
      revision: runningOperation.revision + 1,
      status: 'interrupted',
    })
    expect(cancelled.data.articlePublishing?.draft?.recovery?.writePermit).toBeUndefined()

    const lateCompletion = await created.service.completeArticlePublishingFirstInspect({
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: created.attemptId,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      expectedOperationRunId: runningOperation.operationRunId,
      expectedOperationRevision: runningOperation.revision,
      runtime,
      pageKind: 'editor',
      platformAccountId: 'csdn:test-user',
      normalizedTitle: 'Article',
      saveState: 'saved',
    })
    expect(lateCompletion.success).toBe(false)
    const after = created.service.getProjectSnapshot(WORKSPACE_ID)
    if (!after.success) throw new Error(after.error.message)
    expect(after.data.affairs[0].articlePublishing?.checkpoints[0].status).not.toBe('completed')
    expect(after.data.affairs[0].attempts[0].status).toBe('cancelled')
  })

  it('records the publication side effect before a final click can be dispatched', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await prepareUploadCheckpoint(created)
    await dispatchUploadEffect(created, 1)
    const workspaceRef = { kind: 'local' as const, path: directory }
    for (const update of [
      { status: 'uploading' as const },
      { status: 'waiting-platform' as const, evidence: 'file accepted' },
      { status: 'verifying' as const, evidence: 'editor node visible' },
      {
        status: 'uploaded' as const,
        platformUrl: 'https://img-blog.csdnimg.cn/published.png',
        evidence: 'platform URL verified',
      },
    ]) {
      const updated = await created.service.reportArticlePublishingAsset(
        {
          workspaceRef,
          affairId: created.affairId,
          attemptId: created.attemptId,
          assetId: created.assetId,
          ...update,
        },
        WORKSPACE_ID,
        trustedReporter(
          created.reporter,
          update.status === 'uploading'
            ? 'asset-absent'
            : update.status === 'uploaded'
              ? 'asset-uploaded'
              : undefined,
        ),
      )
      expect(updated.success).toBe(true)
    }
    await advanceToPublishCheckpoint(created)

    const current = created.service.getProjectSnapshot(WORKSPACE_ID)
    expect(current.success).toBe(true)
    if (!current.success) return
    const attempt = current.data.affairs[0].attempts[0]
    const browserTaskRunId = '77777777-7777-4777-8777-777777777777'
    const reserved = await created.service.reserveArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      attempt.executionGeneration,
      'publish',
      'final',
      browserTaskRunId,
      WORKSPACE_ID,
    )
    expect(reserved.success).toBe(true)
    const sideEffectKey = `${created.affairId}:${created.attemptId}:g${attempt.executionGeneration}:publish:final`
    const consumed = await created.service.consumeArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      attempt.executionGeneration,
      sideEffectKey,
      browserTaskRunId,
      WORKSPACE_ID,
    )
    expect(consumed.success).toBe(true)
    if (!consumed.success) return
    expect(consumed.data.articlePublishing?.publication.status).toBe('not-started')
    const dispatched = await created.service.dispatchArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      attempt.executionGeneration,
      sideEffectKey,
      browserTaskRunId,
      WORKSPACE_ID,
    )
    expect(dispatched.success).toBe(true)
    if (!dispatched.success) return
    expect(dispatched.data.articlePublishing?.publication.status).toBe('dispatched')

    const duplicate = await created.service.consumeArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      attempt.executionGeneration,
      sideEffectKey,
      browserTaskRunId,
      WORKSPACE_ID,
    )
    expect(duplicate).toMatchObject({ success: false, error: { code: 'INVALID_TRANSITION' } })
  })

  it('consumes a persisted side-effect capability exactly once across restart', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    const snapshot = created.service.getProjectSnapshot(WORKSPACE_ID)
    expect(snapshot.success).toBe(true)
    if (!snapshot.success) return
    const attempt = snapshot.data.affairs[0].attempts[0]
    const browserTaskRunId = '77777777-7777-4777-8777-777777777777'
    const reserved = await created.service.reserveArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      attempt.executionGeneration,
      'save-draft',
      'source-a',
      browserTaskRunId,
      WORKSPACE_ID,
    )
    expect(reserved.success).toBe(true)
    const sideEffectKey = `${created.affairId}:${created.attemptId}:g${attempt.executionGeneration}:save-draft:source-a`
    const consumed = await created.service.consumeArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      attempt.executionGeneration,
      sideEffectKey,
      browserTaskRunId,
      WORKSPACE_ID,
    )
    expect(consumed.success).toBe(true)
    if (!consumed.success) return
    expect(consumed.data.articlePublishing?.sideEffects[0]).toMatchObject({
      status: 'reserved',
      consumedAt: expect.any(String),
    })
    await created.service.flush()

    const reloaded = createService(directory)
    await reloaded.load()
    const duplicate = await reloaded.consumeArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      attempt.executionGeneration,
      sideEffectKey,
      browserTaskRunId,
      WORKSPACE_ID,
    )
    expect(duplicate).toMatchObject({ success: false, error: { code: 'INVALID_TRANSITION' } })
  })

  it('cancels a consumed but not yet dispatched side effect without inventing an unknown result', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    const generation = created.reporter.executionGeneration
    const browserTaskRunId = '77777777-7777-4777-8777-777777777777'
    const sideEffectKey = `${created.affairId}:${created.attemptId}:g${generation}:save-draft:race-window`
    await created.service.reserveArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      generation,
      'save-draft',
      'race-window',
      browserTaskRunId,
      WORKSPACE_ID,
    )
    const consumed = await created.service.consumeArticlePublishingSideEffect(
      created.affairId,
      created.attemptId,
      generation,
      sideEffectKey,
      browserTaskRunId,
      WORKSPACE_ID,
    )
    expect(consumed).toMatchObject({
      success: true,
      data: {
        articlePublishing: {
          sideEffects: [
            expect.objectContaining({ status: 'reserved', consumedAt: expect.any(String) }),
          ],
        },
      },
    })

    const cancelled = await created.service.finishAttempt(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        attemptId: created.attemptId,
        outcome: 'cancelled',
        summary: '用户在动作派发前取消',
      },
      WORKSPACE_ID,
      created.reporter,
    )
    if (!cancelled.success) throw new Error(cancelled.error.message)
    expect(cancelled.data.articlePublishing?.execution.status).toBe('cancelled')
    expect(cancelled.data.articlePublishing?.sideEffects[0].status).toBe('rejected')
    expect(
      cancelled.data.articlePublishing?.checkpoints.find(
        (checkpoint) =>
          checkpoint.stepId === cancelled.data.articlePublishing?.execution.currentStepId,
      )?.status,
    ).toBe('needs-reconcile')
    await expect(
      created.service.dispatchArticlePublishingSideEffect(
        created.affairId,
        created.attemptId,
        generation,
        sideEffectKey,
        browserTaskRunId,
        WORKSPACE_ID,
      ),
    ).resolves.toMatchObject({ success: false })
  })

  it('ignores stale owner identities and old execution generations', async () => {
    const created = await createDraftTask(directory, sourcePath, imagePath)
    const started = await created.service.startAttempt(
      {
        workspaceRef: { kind: 'local', path: directory },
        affairId: created.affairId,
        nodeId: created.nodeId,
        accountId: ACCOUNT_ID,
      },
      WORKSPACE_ID,
    )
    expect(started.success).toBe(true)
    if (!started.success) return
    const attempt = started.data.attempts[0]
    const now = new Date().toISOString()
    const browserTaskRunId = '77777777-7777-4777-8777-777777777777'
    const bound = await created.service.bindArticlePublishingRuntime(
      created.affairId,
      attempt.id,
      attempt.executionGeneration,
      attempt.launchOperationId,
      [
        {
          id: '88888888-8888-4888-8888-888888888881',
          kind: 'agent-run',
          attemptId: attempt.id,
          executionGeneration: attempt.executionGeneration,
          launchOperationId: attempt.launchOperationId,
          status: 'active',
          boundAt: now,
          lastObservedAt: now,
          conversationId: 'conversation-a',
          agentRunId: 'run-a',
          agentRuntimeEpoch: 10,
          agentRuntimeBindingKey: 'runtime-a',
        },
        {
          id: '88888888-8888-4888-8888-888888888882',
          kind: 'browser-tab',
          attemptId: attempt.id,
          executionGeneration: attempt.executionGeneration,
          launchOperationId: attempt.launchOperationId,
          status: 'active',
          boundAt: now,
          lastObservedAt: now,
          tabId: 'tab-a',
          browserViewRuntimeGeneration: 2,
          webContentsId: 20,
        },
        {
          id: '88888888-8888-4888-8888-888888888883',
          kind: 'browser-task',
          attemptId: attempt.id,
          executionGeneration: attempt.executionGeneration,
          launchOperationId: attempt.launchOperationId,
          status: 'active',
          boundAt: now,
          lastObservedAt: now,
          browserTaskRunId,
          tabId: 'tab-a',
          browserViewRuntimeGeneration: 2,
          webContentsId: 20,
          playwrightConnectionGeneration: 3,
          playwrightPageBindingGeneration: 4,
        },
      ],
      WORKSPACE_ID,
    )
    expect(bound.success).toBe(true)

    const rebound = await created.service.rebindArticlePublishingBrowserRuntime({
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      browserTaskRunId,
      tabId: 'tab-a',
      previousBrowserViewRuntimeGeneration: 2,
      previousWebContentsId: 20,
      browserViewRuntimeGeneration: 2,
      webContentsId: 20,
      previousPlaywrightConnectionGeneration: 3,
      previousPlaywrightPageBindingGeneration: 4,
      playwrightConnectionGeneration: 4,
      playwrightPageBindingGeneration: 5,
    })
    expect(rebound.success).toBe(true)
    if (!rebound.success) return
    expect(
      rebound.data.attempts[0].runtimeBindings.filter(
        (binding) => binding.kind === 'browser-task' && binding.status === 'active',
      ),
    ).toEqual([
      expect.objectContaining({
        browserTaskRunId,
        playwrightConnectionGeneration: 4,
        playwrightPageBindingGeneration: 5,
      }),
    ])
    expect(
      rebound.data.attempts[0].runtimeBindings.find(
        (binding) =>
          binding.kind === 'browser-task' && binding.playwrightConnectionGeneration === 3,
      ),
    ).toMatchObject({ status: 'lost' })

    await expect(
      created.service.rebindArticlePublishingBrowserRuntime({
        workspaceId: WORKSPACE_ID,
        affairId: created.affairId,
        attemptId: attempt.id,
        executionGeneration: attempt.executionGeneration,
        launchOperationId: attempt.launchOperationId,
        browserTaskRunId,
        tabId: 'tab-a',
        previousBrowserViewRuntimeGeneration: 2,
        previousWebContentsId: 20,
        browserViewRuntimeGeneration: 2,
        webContentsId: 20,
        previousPlaywrightConnectionGeneration: 3,
        previousPlaywrightPageBindingGeneration: 4,
        playwrightConnectionGeneration: 4,
        playwrightPageBindingGeneration: 5,
      }),
    ).resolves.toMatchObject({ success: true })

    const wrongOwner = await created.service.reconcileArticlePublishingRuntime({
      eventId: 'wrong-owner',
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      source: 'agent-terminal',
      observedAt: now,
      runtimeIdentity: {
        kind: 'agent-run',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentRuntimeEpoch: 9,
        agentRuntimeBindingKey: 'runtime-a',
      },
      reasonCode: 'OLD_OWNER',
      reason: 'late event',
    })
    expect(wrongOwner.success && wrongOwner.data.articlePublishing?.execution.status).toBe(
      'running',
    )

    const interrupted = await created.service.reconcileArticlePublishingRuntime({
      eventId: 'user-owner-check',
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      source: 'user-check',
      observedAt: now,
      observedStatus: 'owner-alive-no-progress',
      reasonCode: 'OWNER_NO_PROGRESS',
      reason: 'owner alive but internal runtime made no progress',
    })
    expect(interrupted.success).toBe(true)
    if (!interrupted.success) return
    expect(interrupted.data.articlePublishing?.execution.status).toBe('interrupted')
    const resumed = await created.service.resumeArticlePublishingAttempt(
      created.affairId,
      attempt.id,
      WORKSPACE_ID,
    )
    expect(resumed.success).toBe(true)
    if (!resumed.success) return
    expect(resumed.data.attempts[0].executionGeneration).toBe(attempt.executionGeneration + 1)

    const lateOldGeneration = await created.service.reconcileArticlePublishingRuntime({
      eventId: 'late-old-generation',
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      launchOperationId: attempt.launchOperationId,
      source: 'agent-terminal',
      observedAt: now,
      runtimeIdentity: {
        kind: 'agent-run',
        conversationId: 'conversation-a',
        agentRunId: 'run-a',
        agentRuntimeEpoch: 10,
        agentRuntimeBindingKey: 'runtime-a',
      },
      reasonCode: 'LATE_OLD_RUN',
      reason: 'late event',
    })
    expect(lateOldGeneration.success).toBe(true)
    if (!lateOldGeneration.success) return
    expect(lateOldGeneration.data.articlePublishing?.execution.status).toBe('preparing')
  })

  it('repairs a terminal Attempt that was persisted with a running execution projection', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const filePath = join(directory, 'affairs.json')
    const persisted = JSON.parse(await readFile(filePath, 'utf8'))
    const affair = persisted.affairs[0]
    affair.attempts[0].status = 'cancelled'
    affair.attempts[0].endedAt = new Date().toISOString()
    affair.articlePublishing.execution.status = 'running'
    await writeFile(filePath, JSON.stringify(persisted))

    const reloaded = createService(directory)
    await reloaded.load()
    const snapshot = reloaded.getProjectSnapshot(WORKSPACE_ID)
    expect(snapshot.success).toBe(true)
    if (!snapshot.success) return
    expect(snapshot.data.affairs[0].attempts[0].status).toBe('cancelled')
    expect(snapshot.data.affairs[0].articlePublishing?.execution.status).toBe('cancelled')
    expect(snapshot.data.affairs[0].flow.nodes[0].status).toBe('cancelled')
  })

  it('repairs a dispatched final action to result-unknown instead of allowing a retry', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const filePath = join(directory, 'affairs.json')
    const persisted = JSON.parse(await readFile(filePath, 'utf8'))
    const affair = persisted.affairs[0]
    const attempt = affair.attempts[0]
    const now = new Date().toISOString()
    attempt.status = 'cancelled'
    attempt.endedAt = now
    affair.articlePublishing.execution.status = 'cancelled'
    affair.articlePublishing.publication = { status: 'dispatched', observedAt: now }
    affair.articlePublishing.sideEffects.push({
      key: `${affair.id}:${attempt.id}:g${attempt.executionGeneration}:publish:final`,
      affairId: affair.id,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      kind: 'publish',
      targetId: 'final',
      status: 'dispatched',
      reservedAt: now,
      dispatchedAt: now,
      browserTaskRunId: attempt.browserTaskRunId,
    })
    await writeFile(filePath, JSON.stringify(persisted))

    const reloaded = createService(directory)
    await reloaded.load()
    const snapshot = reloaded.getProjectSnapshot(WORKSPACE_ID)
    expect(snapshot.success).toBe(true)
    if (!snapshot.success) return
    const repaired = snapshot.data.affairs[0]
    expect(repaired.attempts[0].status).toBe('interrupted')
    expect(repaired.articlePublishing?.execution.status).toBe('result-unknown')
    expect(repaired.articlePublishing?.publication.status).toBe('result-unknown')
    expect(repaired.articlePublishing?.sideEffects.at(-1)?.status).toBe('result-unknown')

    const verification = await reloaded.resumeArticlePublishingAttempt(
      repaired.id,
      repaired.attempts[0].id,
      WORKSPACE_ID,
    )
    expect(verification.success).toBe(true)
    if (!verification.success) return
    expect(verification.data.articlePublishing?.execution).toMatchObject({
      status: 'preparing',
      currentStepId: 'verify-publication',
    })
    expect(verification.data.articlePublishing?.publication.status).toBe('result-unknown')
    const marked = await reloaded.markArticlePublishingAttemptStarted(
      repaired.id,
      repaired.attempts[0].id,
      WORKSPACE_ID,
    )
    expect(marked.success).toBe(true)
    if (!marked.success) return
    expect(marked.data.articlePublishing?.execution.currentStepId).toBe('verify-publication')
  })

  it('keeps a non-final unknown upload on its incomplete checkpoint instead of skipping to publication verification', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await prepareUploadCheckpoint(created)
    await dispatchUploadEffect(created, 1)
    const workspaceRef = { kind: 'local' as const, path: directory }
    const uploading = await created.service.reportArticlePublishingAsset(
      {
        workspaceRef,
        affairId: created.affairId,
        attemptId: created.attemptId,
        assetId: created.assetId,
        status: 'uploading',
      },
      WORKSPACE_ID,
      trustedReporter(created.reporter, 'asset-absent'),
    )
    expect(uploading.success).toBe(true)
    const unknown = await created.service.reportArticlePublishingAsset(
      {
        workspaceRef,
        affairId: created.affairId,
        attemptId: created.attemptId,
        assetId: created.assetId,
        status: 'result-unknown',
        evidence: '上传派发后无法重新读取页面',
        error: { code: 'CDP_DISCONNECTED', message: '上传派发后 CDP 断开' },
      },
      WORKSPACE_ID,
      created.reporter,
    )
    expect(unknown.success).toBe(true)
    if (!unknown.success) return
    expect(unknown.data.articlePublishing?.execution.status).toBe('result-unknown')
    expect(unknown.data.articlePublishing?.publication.status).toBe('not-started')

    const resumed = await created.service.resumeArticlePublishingAttempt(
      created.affairId,
      created.attemptId,
      WORKSPACE_ID,
    )
    expect(resumed.success).toBe(true)
    if (!resumed.success) return
    expect(resumed.data.articlePublishing?.execution.currentStepId).not.toBe('verify-publication')
    expect(resumed.data.articlePublishing?.publication.status).toBe('not-started')
  })

  it('repairs v0.1.73 data that mislabeled a non-final unknown action as publication unknown', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await prepareUploadCheckpoint(created)
    await dispatchUploadEffect(created, 1)
    const workspaceRef = { kind: 'local' as const, path: directory }
    await created.service.reportArticlePublishingAsset(
      {
        workspaceRef,
        affairId: created.affairId,
        attemptId: created.attemptId,
        assetId: created.assetId,
        status: 'uploading',
      },
      WORKSPACE_ID,
      trustedReporter(created.reporter, 'asset-absent'),
    )
    const unknown = await created.service.reportArticlePublishingAsset(
      {
        workspaceRef,
        affairId: created.affairId,
        attemptId: created.attemptId,
        assetId: created.assetId,
        status: 'result-unknown',
        evidence: '上传派发后无法重新读取页面',
        error: { code: 'CDP_DISCONNECTED', message: '上传派发后 CDP 断开' },
      },
      WORKSPACE_ID,
      created.reporter,
    )
    expect(unknown.success).toBe(true)
    await created.service.flush()

    const filePath = join(directory, 'affairs.json')
    const persisted = JSON.parse(await readFile(filePath, 'utf8'))
    const affair = persisted.affairs[0]
    const attempt = affair.attempts[0]
    const now = new Date().toISOString()
    affair.articlePublishing.execution.currentStepId = 'upload-assets'
    affair.articlePublishing.publication = { status: 'result-unknown', observedAt: now }
    affair.articlePublishing.sideEffects.push({
      key: `${affair.id}:${attempt.id}:g${attempt.executionGeneration}:upload-asset:legacy`,
      affairId: affair.id,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      kind: 'upload-asset',
      targetId: `${created.assetId}:attempt-1`,
      status: 'result-unknown',
      reservedAt: now,
      dispatchedAt: now,
      observedAt: now,
      browserTaskRunId: attempt.browserTaskRunId,
    })
    await writeFile(filePath, JSON.stringify(persisted))

    const reloaded = createService(directory)
    await reloaded.load()
    const snapshot = reloaded.getProjectSnapshot(WORKSPACE_ID)
    expect(snapshot.success).toBe(true)
    if (!snapshot.success) return
    const repaired = snapshot.data.affairs[0]
    expect(repaired.articlePublishing?.execution.status).toBe('result-unknown')
    expect(repaired.articlePublishing?.publication.status).toBe('not-started')
    expect(repaired.events.at(-1)?.summary).toContain('误标为最终发布未知')
  })

  it('repairs the v0.1.74 startup crash when legacy normalization exposes a lifecycle mismatch', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await prepareUploadCheckpoint(created)
    await dispatchUploadEffect(created, 1)
    const workspaceRef = { kind: 'local' as const, path: directory }
    await created.service.reportArticlePublishingAsset(
      {
        workspaceRef,
        affairId: created.affairId,
        attemptId: created.attemptId,
        assetId: created.assetId,
        status: 'uploading',
      },
      WORKSPACE_ID,
      trustedReporter(created.reporter, 'asset-absent'),
    )
    await created.service.reportArticlePublishingAsset(
      {
        workspaceRef,
        affairId: created.affairId,
        attemptId: created.attemptId,
        assetId: created.assetId,
        status: 'result-unknown',
        evidence: '上传派发后无法重新读取页面',
        error: { code: 'CDP_DISCONNECTED', message: '上传派发后 CDP 断开' },
      },
      WORKSPACE_ID,
      created.reporter,
    )
    await created.service.flush()

    const filePath = join(directory, 'affairs.json')
    const persisted = JSON.parse(await readFile(filePath, 'utf8'))
    const affair = persisted.affairs[0]
    const attempt = affair.attempts[0]
    const now = new Date().toISOString()
    attempt.status = 'waiting-human'
    affair.articlePublishing.execution.currentStepId = 'upload-assets'
    affair.articlePublishing.publication = { status: 'result-unknown', observedAt: now }
    affair.articlePublishing.sideEffects.push({
      key: `${affair.id}:${attempt.id}:g${attempt.executionGeneration}:upload-asset:v0174`,
      affairId: affair.id,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      kind: 'upload-asset',
      targetId: `${created.assetId}:v0174`,
      status: 'result-unknown',
      reservedAt: now,
      dispatchedAt: now,
      observedAt: now,
      browserTaskRunId: attempt.browserTaskRunId,
    })
    await writeFile(filePath, JSON.stringify(persisted))

    const reloaded = createService(directory)
    await expect(reloaded.load()).resolves.toBeUndefined()
    const snapshot = reloaded.getProjectSnapshot(WORKSPACE_ID)
    expect(snapshot.success).toBe(true)
    if (!snapshot.success) return
    const repaired = snapshot.data.affairs[0]
    expect(repaired.attempts[0].status).toBe('waiting-human')
    expect(repaired.articlePublishing?.execution.status).toBe('waiting-human')
    expect(repaired.articlePublishing?.publication.status).toBe('not-started')
    const repairedRevision = snapshot.data.revision
    await reloaded.flush()

    const secondLoad = createService(directory)
    await expect(secondLoad.load()).resolves.toBeUndefined()
    const stable = secondLoad.getProjectSnapshot(WORKSPACE_ID)
    expect(stable.success).toBe(true)
    if (!stable.success) return
    expect(stable.data.revision).toBe(repairedRevision)
    expect(stable.data.affairs[0].articlePublishing?.execution.status).toBe('waiting-human')
    await secondLoad.flush()
  })

  it('converges every persisted terminal or handoff lifecycle mismatch before strict validation', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const persisted = JSON.parse(await readFile(join(directory, 'affairs.json'), 'utf8'))
    const executionStatuses = [
      'draft',
      'preparing',
      'running',
      'checking-runtime',
      'waiting-human',
      'interrupted',
      'cancelled',
      'failed',
      'published',
      'result-unknown',
    ] as const
    const projections = [
      { attempt: 'waiting-human', allowed: ['waiting-human'], expected: 'waiting-human' },
      {
        attempt: 'interrupted',
        allowed: ['interrupted', 'result-unknown'],
        expected: 'interrupted',
      },
      { attempt: 'cancelled', allowed: ['cancelled'], expected: 'cancelled' },
      { attempt: 'failed', allowed: ['failed'], expected: 'failed' },
      { attempt: 'succeeded', allowed: ['published'], expected: 'published' },
    ] as const

    let caseNumber = 0
    for (const projection of projections) {
      for (const executionStatus of executionStatuses) {
        if ((projection.allowed as readonly string[]).includes(executionStatus)) continue
        caseNumber += 1
        const caseDirectory = join(directory, `projection-${caseNumber}`)
        await mkdir(caseDirectory)
        const candidate = structuredClone(persisted)
        const affair = candidate.affairs[0]
        affair.attempts[0].status = projection.attempt
        affair.articlePublishing.execution.status = executionStatus
        await writeFile(join(caseDirectory, 'affairs.json'), JSON.stringify(candidate))

        const reloaded = createService(caseDirectory)
        await expect(reloaded.load()).resolves.toBeUndefined()
        const snapshot = reloaded.getProjectSnapshot(WORKSPACE_ID)
        expect(snapshot.success).toBe(true)
        if (!snapshot.success) continue
        expect(snapshot.data.affairs[0].attempts[0].status).toBe(projection.attempt)
        expect(snapshot.data.affairs[0].articlePublishing?.execution.status).toBe(
          projection.expected,
        )
        await reloaded.flush()
      }
    }
  })

  it('preserves publication unknown when legacy evidence does not prove it came from a non-final action', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await prepareUploadCheckpoint(created)
    await dispatchUploadEffect(created, 1)
    const workspaceRef = { kind: 'local' as const, path: directory }
    await created.service.reportArticlePublishingAsset(
      {
        workspaceRef,
        affairId: created.affairId,
        attemptId: created.attemptId,
        assetId: created.assetId,
        status: 'uploading',
      },
      WORKSPACE_ID,
      trustedReporter(created.reporter, 'asset-absent'),
    )
    await created.service.reportArticlePublishingAsset(
      {
        workspaceRef,
        affairId: created.affairId,
        attemptId: created.attemptId,
        assetId: created.assetId,
        status: 'result-unknown',
        evidence: '上传派发后无法重新读取页面',
        error: { code: 'CDP_DISCONNECTED', message: '上传派发后 CDP 断开' },
      },
      WORKSPACE_ID,
      created.reporter,
    )
    await created.service.flush()

    const filePath = join(directory, 'affairs.json')
    const persisted = JSON.parse(await readFile(filePath, 'utf8'))
    const affair = persisted.affairs[0]
    const attempt = affair.attempts[0]
    const publicationObservedAt = new Date().toISOString()
    const nonFinalObservedAt = new Date(Date.parse(publicationObservedAt) - 1_000).toISOString()
    affair.articlePublishing.execution.currentStepId = 'save-draft'
    affair.articlePublishing.publication = {
      status: 'result-unknown',
      observedAt: publicationObservedAt,
    }
    affair.articlePublishing.sideEffects.push({
      key: `${affair.id}:${attempt.id}:g${attempt.executionGeneration}:save-draft:legacy`,
      affairId: affair.id,
      attemptId: attempt.id,
      executionGeneration: attempt.executionGeneration,
      kind: 'save-draft',
      targetId: 'legacy-draft',
      status: 'result-unknown',
      reservedAt: nonFinalObservedAt,
      dispatchedAt: nonFinalObservedAt,
      observedAt: nonFinalObservedAt,
      browserTaskRunId: attempt.browserTaskRunId,
    })
    await writeFile(filePath, JSON.stringify(persisted))

    const reloaded = createService(directory)
    await reloaded.load()
    const snapshot = reloaded.getProjectSnapshot(WORKSPACE_ID)
    expect(snapshot.success).toBe(true)
    if (!snapshot.success) return
    expect(snapshot.data.affairs[0].articlePublishing?.publication.status).toBe('result-unknown')
  })

  it('still persists startup convergence when an affair already has 2,000 events', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const filePath = join(directory, 'affairs.json')
    const persisted = JSON.parse(await readFile(filePath, 'utf8'))
    const now = new Date().toISOString()
    persisted.affairs[0].events = Array.from({ length: 2_000 }, (_, index) => ({
      id: randomUUID(),
      type: 'node-status-changed',
      summary: `diagnostic-${index}`,
      occurredAt: now,
    }))
    await writeFile(filePath, JSON.stringify(persisted))

    const reloaded = createService(directory)
    await reloaded.load()
    const snapshot = reloaded.getProjectSnapshot(WORKSPACE_ID)
    expect(snapshot.success).toBe(true)
    if (!snapshot.success) return
    expect(snapshot.data.affairs[0].articlePublishing?.execution.status).toBe('interrupted')
    expect(snapshot.data.affairs[0].events).toHaveLength(2_000)
    expect(snapshot.data.affairs[0].events[0].summary).toContain('已压缩')
  })

  it('compacts oversized diagnostic history below the write high-water mark', async () => {
    const created = await createDraftTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const filePath = join(directory, 'affairs.json')
    const persisted = JSON.parse(await readFile(filePath, 'utf8'))
    const now = new Date().toISOString()
    const events = Array.from({ length: 2_000 }, () => ({
      id: randomUUID(),
      type: 'node-status-changed',
      summary: 'x'.repeat(2_000),
      occurredAt: now,
    }))
    persisted.revision += 1
    persisted.affairs = [
      { ...persisted.affairs[0], id: randomUUID(), events },
      { ...persisted.affairs[0], id: randomUUID(), events },
    ]

    const saved = await new WebAffairStore(filePath).save(persisted, {
      changedAffairIds: persisted.affairs.map((affair: { id: string }) => affair.id),
    })
    expect(saved.affairs.every((affair) => affair.events.length <= 500)).toBe(true)
    expect((await stat(filePath)).size).toBeLessThan(7 * 1024 * 1024)
  })

  it('replays a newer fixed recovery journal exactly once', async () => {
    const created = await createDraftTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const filePath = join(directory, 'affairs.json')
    const store = new WebAffairStore(filePath)
    const primary = JSON.parse(await readFile(filePath, 'utf8'))
    const recovery = structuredClone(primary)
    recovery.revision += 1
    recovery.affairs[0].title = 'Recovered Article'
    await writeFile(
      store.recoveryPath,
      JSON.stringify({
        journalVersion: 2,
        snapshotSchemaVersion: 7,
        baseRevision: primary.revision,
        targetRevision: recovery.revision,
        targetHash: createHash('sha256')
          .update(JSON.stringify({ revision: recovery.revision, affairs: recovery.affairs }))
          .digest('hex'),
        affairs: recovery.affairs,
      }),
    )

    const recovered = await store.load()
    expect(recovered.revision).toBe(recovery.revision)
    expect(recovered.affairs[0].title).toBe('Article')
    await expect(readFile(store.recoveryPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })

    const secondLoad = await store.load()
    expect(secondLoad.revision).toBe(recovery.revision)
    expect(secondLoad.affairs[0].title).toBe('Article')
  })

  it('fails closed instead of ignoring a damaged recovery journal', async () => {
    const created = await createDraftTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const filePath = join(directory, 'affairs.json')
    const store = new WebAffairStore(filePath)
    const primaryBefore = await readFile(filePath, 'utf8')
    await writeFile(store.recoveryPath, '{"journalVersion":1}')

    await expect(store.load()).rejects.toThrow('恢复日志损坏')
    expect(await readFile(filePath, 'utf8')).toBe(primaryBefore)
    expect(await readFile(store.recoveryPath, 'utf8')).toContain('journalVersion')
  })

  it('never writes a subset recovery journal for a mixed changed-affair batch', async () => {
    const created = await createStartedTask(directory, sourcePath, imagePath)
    await created.service.flush()
    const filePath = join(directory, 'affairs.json')
    const primary = JSON.parse(await readFile(filePath, 'utf8'))
    const article = primary.affairs[0]
    const generic = {
      ...structuredClone(article),
      id: randomUUID(),
      kind: 'generic',
      title: '普通事务',
      articlePublishing: undefined,
      attempts: [],
    }
    const mixed = {
      ...primary,
      revision: primary.revision + 1,
      affairs: [{ ...article, title: '文章变更' }, generic],
    }
    const store = new WebAffairStore(filePath)
    Object.defineProperty(store, 'persist', {
      value: async () => {
        throw new Error('simulated crash before atomic snapshot publish')
      },
    })

    await expect(store.save(mixed, { changedAffairIds: [article.id, generic.id] })).rejects.toThrow(
      'simulated crash',
    )
    await expect(readFile(store.recoveryPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

async function createStartedTask(
  directory: string,
  sourcePath: string,
  imagePath: string,
  holdPublish?: true,
) {
  const created = await createDraftTask(directory, sourcePath, imagePath, undefined, holdPublish)
  const started = await created.service.startAttempt(
    {
      workspaceRef: { kind: 'local', path: directory },
      affairId: created.affairId,
      nodeId: created.nodeId,
      accountId: ACCOUNT_ID,
    },
    WORKSPACE_ID,
  )
  if (!started.success) throw new Error(started.error.message)
  const attemptId = started.data.attempts[0].id
  const marked = await created.service.markArticlePublishingAttemptStarted(
    created.affairId,
    attemptId,
    WORKSPACE_ID,
  )
  if (!marked.success) throw new Error(marked.error.message)
  const markedAttempt = marked.data.attempts.find((attempt) => attempt.id === attemptId)!
  const now = new Date().toISOString()
  const bindingBase = {
    attemptId,
    executionGeneration: markedAttempt.executionGeneration,
    launchOperationId: markedAttempt.launchOperationId,
    status: 'active' as const,
    boundAt: now,
    lastObservedAt: now,
  }
  const bound = await created.service.bindArticlePublishingRuntime(
    created.affairId,
    attemptId,
    markedAttempt.executionGeneration,
    markedAttempt.launchOperationId,
    [
      {
        ...bindingBase,
        id: randomUUID(),
        kind: 'agent-run',
        conversationId: 'conversation-article',
        agentRunId: 'run-article',
        agentRuntimeEpoch: 1,
        agentRuntimeBindingKey: 'agent-binding-article',
      },
      {
        ...bindingBase,
        id: randomUUID(),
        kind: 'browser-tab',
        tabId: 'tab-article',
        browserViewRuntimeGeneration: 1,
        webContentsId: 10,
      },
      {
        ...bindingBase,
        id: randomUUID(),
        kind: 'browser-task',
        browserTaskRunId: '77777777-7777-4777-8777-777777777777',
        tabId: 'tab-article',
        browserViewRuntimeGeneration: 1,
        webContentsId: 10,
        playwrightConnectionGeneration: 1,
        playwrightPageBindingGeneration: 1,
      },
    ],
    WORKSPACE_ID,
  )
  if (!bound.success) throw new Error(bound.error.message)
  return {
    service: created.service,
    affairId: created.affairId,
    attemptId,
    assetId: created.assetId,
    workspacePath: directory,
    reporter: {
      workspaceId: WORKSPACE_ID,
      affairId: created.affairId,
      attemptId,
      executionGeneration: markedAttempt.executionGeneration,
      launchOperationId: markedAttempt.launchOperationId,
      conversationId: 'conversation-article',
      agentRunId: 'run-article',
    },
  }
}

type StartedTask = Awaited<ReturnType<typeof createStartedTask>>

function runtimeBindingsFor(
  attempt: { id: string; executionGeneration: number; launchOperationId: string },
  identity: {
    tabId: string
    browserTaskRunId: string
    browserViewRuntimeGeneration: number
    webContentsId: number
    playwrightConnectionGeneration: number
    playwrightPageBindingGeneration: number
  },
) {
  const now = new Date().toISOString()
  const base = {
    attemptId: attempt.id,
    executionGeneration: attempt.executionGeneration,
    launchOperationId: attempt.launchOperationId,
    status: 'active' as const,
    boundAt: now,
    lastObservedAt: now,
  }
  return [
    {
      ...base,
      id: randomUUID(),
      kind: 'agent-run' as const,
      conversationId: `conversation-g${attempt.executionGeneration}`,
      agentRunId: `run-g${attempt.executionGeneration}`,
      agentRuntimeEpoch: attempt.executionGeneration,
      agentRuntimeBindingKey: `agent-binding-g${attempt.executionGeneration}`,
    },
    {
      ...base,
      id: randomUUID(),
      kind: 'browser-tab' as const,
      tabId: identity.tabId,
      browserViewRuntimeGeneration: identity.browserViewRuntimeGeneration,
      webContentsId: identity.webContentsId,
    },
    {
      ...base,
      id: randomUUID(),
      kind: 'browser-task' as const,
      browserTaskRunId: identity.browserTaskRunId,
      tabId: identity.tabId,
      browserViewRuntimeGeneration: identity.browserViewRuntimeGeneration,
      webContentsId: identity.webContentsId,
      playwrightConnectionGeneration: identity.playwrightConnectionGeneration,
      playwrightPageBindingGeneration: identity.playwrightPageBindingGeneration,
    },
  ]
}

function trustedReporter(
  reporter: ArticlePublishingAgentReporter,
  kind?: NonNullable<ArticlePublishingAgentReporter['trustedPageEvidence']>['kind'],
  url = 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
): ArticlePublishingAgentReporter {
  if (!kind) return reporter
  return {
    ...reporter,
    trustedPageEvidence: {
      adapterId: 'csdn',
      adapterVersion: 1,
      observedAt: new Date().toISOString(),
      url,
      kind,
      platformAccountId: 'csdn:test-user',
      draftId: '164148817',
      normalizedTitle: 'Article',
      saveState: 'saved',
    },
  }
}

async function resumeAndBindPublishingTask(
  created: StartedTask,
): Promise<ArticlePublishingAgentReporter> {
  const acquired = await created.service.acquireArticlePublishingAttempt(
    created.affairId,
    WORKSPACE_ID,
  )
  if (!acquired.success) throw new Error(acquired.error.message)
  const attempt = acquired.data.attempts.find((item) => item.id === created.attemptId)
  if (!attempt) throw new Error('恢复后的 Attempt 不存在')
  const now = new Date().toISOString()
  const base = {
    attemptId: attempt.id,
    executionGeneration: attempt.executionGeneration,
    launchOperationId: attempt.launchOperationId,
    status: 'active' as const,
    boundAt: now,
    lastObservedAt: now,
  }
  const browserTaskRunId = '88888888-8888-4888-8888-888888888888'
  const conversationId = 'conversation-article'
  const agentRunId = `run-article-g${attempt.executionGeneration}`
  const bound = await created.service.bindArticlePublishingRuntime(
    created.affairId,
    attempt.id,
    attempt.executionGeneration,
    attempt.launchOperationId,
    [
      {
        ...base,
        id: randomUUID(),
        kind: 'agent-run',
        conversationId,
        agentRunId,
        agentRuntimeEpoch: attempt.executionGeneration,
        agentRuntimeBindingKey: `agent-binding-g${attempt.executionGeneration}`,
      },
      {
        ...base,
        id: randomUUID(),
        kind: 'browser-tab',
        tabId: 'tab-article',
        browserViewRuntimeGeneration: attempt.executionGeneration,
        webContentsId: 10,
      },
      {
        ...base,
        id: randomUUID(),
        kind: 'browser-task',
        browserTaskRunId,
        tabId: 'tab-article',
        browserViewRuntimeGeneration: attempt.executionGeneration,
        webContentsId: 10,
        playwrightConnectionGeneration: attempt.executionGeneration,
        playwrightPageBindingGeneration: attempt.executionGeneration,
      },
    ],
    WORKSPACE_ID,
  )
  if (!bound.success) throw new Error(bound.error.message)
  return {
    workspaceId: WORKSPACE_ID,
    affairId: created.affairId,
    attemptId: attempt.id,
    executionGeneration: attempt.executionGeneration,
    launchOperationId: attempt.launchOperationId,
    conversationId,
    agentRunId,
  }
}

async function prepareUploadCheckpoint(created: StartedTask) {
  const workspaceRef = { kind: 'local' as const, path: created.workspacePath }
  for (const stepId of ['open-editor', 'verify-account']) {
    const snapshot = created.service.getProjectSnapshot(WORKSPACE_ID)
    if (!snapshot.success) throw new Error(snapshot.error.message)
    const checkpoint = snapshot.data.affairs[0].articlePublishing?.checkpoints.find(
      (item) => item.stepId === stepId,
    )
    const updates = [
      ...(checkpoint?.status === 'pending' ? [{ status: 'running' as const }] : []),
      { status: 'verifying' as const, evidence: `${stepId} observed` },
      { status: 'completed' as const, evidence: `${stepId} verified` },
    ]
    for (const update of updates) {
      const result = await created.service.reportArticlePublishingCheckpoint(
        {
          workspaceRef,
          affairId: created.affairId,
          attemptId: created.attemptId,
          stepId,
          ...update,
        },
        WORKSPACE_ID,
        trustedReporter(created.reporter, update.status === 'completed' ? 'checkpoint' : undefined),
      )
      if (!result.success) throw new Error(result.error.message)
    }
  }
  const running = await created.service.reportArticlePublishingCheckpoint(
    {
      workspaceRef,
      affairId: created.affairId,
      attemptId: created.attemptId,
      stepId: 'upload-assets',
      status: 'running',
    },
    WORKSPACE_ID,
    created.reporter,
  )
  if (!running.success) throw new Error(running.error.message)
}

async function dispatchUploadEffect(created: StartedTask, attemptNumber: number) {
  const snapshot = created.service.getProjectSnapshot(WORKSPACE_ID)
  if (!snapshot.success) throw new Error(snapshot.error.message)
  const attempt = snapshot.data.affairs[0].attempts[0]
  const browserTaskRunId = '77777777-7777-4777-8777-777777777777'
  const targetId = `${created.assetId}:attempt-${attemptNumber}`
  const reserved = await created.service.reserveArticlePublishingSideEffect(
    created.affairId,
    created.attemptId,
    attempt.executionGeneration,
    'upload-asset',
    targetId,
    browserTaskRunId,
    WORKSPACE_ID,
  )
  if (!reserved.success) throw new Error(reserved.error.message)
  const consumed = await created.service.consumeArticlePublishingSideEffect(
    created.affairId,
    created.attemptId,
    attempt.executionGeneration,
    `${created.affairId}:${created.attemptId}:g${attempt.executionGeneration}:upload-asset:${targetId}`,
    browserTaskRunId,
    WORKSPACE_ID,
  )
  if (!consumed.success) throw new Error(consumed.error.message)
  const dispatched = await created.service.dispatchArticlePublishingSideEffect(
    created.affairId,
    created.attemptId,
    attempt.executionGeneration,
    `${created.affairId}:${created.attemptId}:g${attempt.executionGeneration}:upload-asset:${targetId}`,
    browserTaskRunId,
    WORKSPACE_ID,
  )
  if (!dispatched.success) throw new Error(dispatched.error.message)
}

async function reportPublishingCheckpoint(
  created: StartedTask,
  stepId: string,
  status: 'running' | 'verifying' | 'completed',
) {
  const workspaceRef = { kind: 'local' as const, path: created.workspacePath }
  const result = await created.service.reportArticlePublishingCheckpoint(
    {
      workspaceRef,
      affairId: created.affairId,
      attemptId: created.attemptId,
      stepId,
      status,
      ...(status === 'running' ? {} : { evidence: `${stepId} ${status}` }),
    },
    WORKSPACE_ID,
    trustedReporter(created.reporter, status === 'completed' ? 'checkpoint' : undefined),
  )
  if (!result.success) throw new Error(result.error.message)
}

async function dispatchSaveEffect(created: StartedTask, stepId: string): Promise<string> {
  const snapshot = created.service.getProjectSnapshot(WORKSPACE_ID)
  if (!snapshot.success) throw new Error(snapshot.error.message)
  const attempt = snapshot.data.affairs[0].attempts.find((item) => item.id === created.attemptId)!
  const targetId = stepId === 'save-draft' ? 'manual-save:test' : `autosave:${stepId}:test-action`
  const browserTaskRunId = attempt.browserTaskRunId ?? '77777777-7777-4777-8777-777777777777'
  const reserved = await created.service.reserveArticlePublishingSideEffect(
    created.affairId,
    created.attemptId,
    attempt.executionGeneration,
    'save-draft',
    targetId,
    browserTaskRunId,
    WORKSPACE_ID,
  )
  if (!reserved.success) throw new Error(reserved.error.message)
  const sideEffectKey = `${created.affairId}:${created.attemptId}:g${attempt.executionGeneration}:save-draft:${targetId}`
  const consumed = await created.service.consumeArticlePublishingSideEffect(
    created.affairId,
    created.attemptId,
    attempt.executionGeneration,
    sideEffectKey,
    browserTaskRunId,
    WORKSPACE_ID,
  )
  if (!consumed.success) throw new Error(consumed.error.message)
  const dispatched = await created.service.dispatchArticlePublishingSideEffect(
    created.affairId,
    created.attemptId,
    attempt.executionGeneration,
    sideEffectKey,
    browserTaskRunId,
    WORKSPACE_ID,
  )
  if (!dispatched.success) throw new Error(dispatched.error.message)
  return sideEffectKey
}

async function advanceToSaveCheckpoint(created: StartedTask) {
  await reportPublishingCheckpoint(created, 'upload-assets', 'verifying')
  await reportPublishingCheckpoint(created, 'upload-assets', 'completed')
  for (const stepId of ['fill-body', 'fill-fields']) {
    await reportPublishingCheckpoint(created, stepId, 'running')
    await dispatchSaveEffect(created, stepId)
    if (stepId === 'fill-fields') await dispatchSaveEffect(created, 'fill-fields:summary')
    await reportPublishingCheckpoint(created, stepId, 'verifying')
    await reportPublishingCheckpoint(created, stepId, 'completed')
    if (stepId === 'fill-fields') {
      const snapshot = created.service.getProjectSnapshot(WORKSPACE_ID)
      if (!snapshot.success) throw new Error(snapshot.error.message)
      expect(
        snapshot.data.affairs[0]
          .articlePublishing!.sideEffects.filter((e) =>
            e.targetId.startsWith('autosave:fill-fields:'),
          )
          .every((e) => e.status === 'verified'),
      ).toBe(true)
    }
  }
  await reportPublishingCheckpoint(created, 'save-draft', 'running')
}

async function advanceToPublishCheckpoint(created: StartedTask) {
  await advanceToSaveCheckpoint(created)
  await dispatchSaveEffect(created, 'save-draft')
  await reportPublishingCheckpoint(created, 'save-draft', 'verifying')
  await reportPublishingCheckpoint(created, 'save-draft', 'completed')
  await reportPublishingCheckpoint(created, 'publish', 'running')
}

function createService(directory: string): WebAffairService {
  return new WebAffairService(
    () => resources(),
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

async function createDraftTask(
  directory: string,
  sourcePath: string,
  imagePath: string,
  existing?: { service: WebAffairService; accountId: string },
  holdPublish?: true,
) {
  const service = existing?.service ?? createService(directory)
  if (!existing) await service.load()
  const preview: ArticlePublishingSourcePreview = {
    source: {
      markdownPath: sourcePath,
      modifiedAt: Date.now(),
      size: 36,
    },
    title: 'Article',
    summary: 'summary',
    assets: [
      {
        id: '55555555-5555-4555-8555-555555555555',
        kind: 'local',
        sourcePath: imagePath,
        displayPath: 'image.png',
        mediaType: 'image/png',
        size: 5,
        occurrences: [{ start: 12, end: 23, alt: 'image' }],
        status: 'pending',
        uploadAttempts: [],
      },
    ],
    blockers: [],
    warnings: [],
  }
  const created = await service.createArticlePublishingAffair(
    {
      preview,
      holdPublish,
      accountId: existing?.accountId ?? ACCOUNT_ID,
      fields: { title: 'Article', summary: 'summary', tags: [], category: '' },
      workspaceRef: { kind: 'local', path: directory },
    },
    WORKSPACE_ID,
  )
  if (!created.success) throw new Error(created.error.message)
  return {
    service,
    affairId: created.data.id,
    nodeId: created.data.flow.nodes[0].id,
    assetId: preview.assets[0].id,
  }
}

async function expectStatus(
  promise: ReturnType<WebAffairService['reportArticlePublishingAsset']>,
  status: string,
) {
  const result = await promise
  expect(result.success).toBe(true)
  if (!result.success) return
  expect(result.data.articlePublishing?.assets[0].status).toBe(status)
}

function resources(): WebResourceSnapshot {
  const now = new Date().toISOString()
  return {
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
      {
        id: SECOND_ACCOUNT_ID,
        websiteId: WEBSITE_ID,
        principalId: PRINCIPAL_ID,
        label: 'Second account',
        browserProfileId: 'second-profile',
        createdAt: now,
        updatedAt: now,
      },
    ],
    accountGroups: [],
  }
}
