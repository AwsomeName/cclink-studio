import {
  saveProductRecords,
  runFields,
  unreported,
  unknownRun,
  type ProductRuns,
  type ProductBinding,
} from './product-runs'
import {
  discoverDeliverables,
  evaluatePage,
  readDesignSource,
  getLatestJobByScreen,
  type LatestJob,
  normalizeJobStatus,
  DEV_DONE,
} from './product-deliverables'
import { randomUUID } from 'node:crypto'
import type { ProductDevelopAction, ProductDevelopResult } from '../../shared/app-development'
import { fingerprint } from './product-digest'
import {
  assertSafeScreenId,
  isRecord,
  parseStrictYamlRecord,
  readJsonFileStrict,
  readRegularTextStrict,
  resolveVerifiedFeatureDir,
  withProductFeatureLock,
  writeAtomicJsonSafe,
  type JsonRecord,
} from './product-fs-guard'

export interface ProductDevelopOptions {
  runs?: ProductRuns
  assertCurrent?: () => void
}

const DEV_PAUSED = new Set(['执行失败', '需你定'])
const DEV_ACTIVE = new Set(['排队中', '开发中', '待审查'])
const DEV_CANCELABLE = new Set(['排队中', '开发中', '待审查', '执行失败', '需你定'])
const DEV_RETRYABLE = new Set(['执行失败', '需你定', '已取消', unreported, unknownRun])

interface FeatureContext {
  featureId: string
  featureTitle: string
  declaredScreens: string[]
  scenes: Set<string>
  data: JsonRecord
  asks: unknown[]
  askLinks: Record<string, number[]>
  refs: string[]
}

async function readFeatureContext(featureReal: string): Promise<FeatureContext> {
  const nodeYamlText = await readRegularTextStrict(featureReal, [], 'node.yaml')
  if (!nodeYamlText) throw new Error('功能缺少 node.yaml，无法核验开发范围')
  const data = parseStrictYamlRecord(nodeYamlText, '功能 node.yaml')
  if (data.kind !== 'feature') throw new Error('目标路径不是有效的功能目录')
  const featureId = typeof data.id === 'string' && data.id.trim() ? data.id.trim() : ''
  if (!featureId) throw new Error('功能 node.yaml 缺少有效标识')
  const featureTitle =
    typeof data.title === 'string' && data.title.trim()
      ? data.title.trim()
      : typeof data.name === 'string' && data.name.trim()
        ? data.name.trim()
        : featureId
  const { ids: declaredScreens, scenes } = await discoverDeliverables(featureReal, data)
  const asks = Array.isArray(data.asks) ? data.asks : []
  const askLinks: Record<string, number[]> = {}
  if (isRecord(data.askLinks)) {
    for (const [k, v] of Object.entries(data.askLinks)) {
      if (Array.isArray(v)) {
        askLinks[k] = v.filter((n): n is number => typeof n === 'number' && Number.isInteger(n))
      }
    }
  }
  const rawRefs = Array.isArray(data.refs)
    ? data.refs
    : Array.isArray(data.references)
      ? data.references
      : []
  const refs = rawRefs
    .map((item) =>
      typeof item === 'string'
        ? item
        : isRecord(item) && typeof item.target === 'string'
          ? item.target
          : '',
    )
    .filter(Boolean)
  return { featureId, featureTitle, declaredScreens, scenes, data, asks, askLinks, refs }
}

interface VerifiedScreen {
  scene: boolean
  version: 1 | 2
  screenId: string
  screenName: string
  digest: string
  specDigest: string
  confirmation: string
}

async function verifyScreenForDevelop(params: {
  featureReal: string
  ctx: FeatureContext
  screenId: string
  expectedDigest?: string
  reviewJson: JsonRecord
  latestByScreen: Map<string, LatestJob>
  completing?: boolean
  allowCurrentJobId?: string
}): Promise<VerifiedScreen> {
  const {
    featureReal,
    ctx,
    screenId,
    expectedDigest,
    reviewJson,
    latestByScreen,
    allowCurrentJobId,
  } = params
  assertSafeScreenId(screenId)
  if (!ctx.declaredScreens.includes(screenId)) {
    throw new Error(`「${screenId}」不是本功能自有画面，无法派工`)
  }
  const scene = ctx.scenes.has(screenId)
  const source = await readDesignSource(featureReal, screenId, scene)
  const latest = latestByScreen.get(screenId)
  const page = evaluatePage(screenId, source, ctx.data, reviewJson, latest)
  const screenName = source.title
  if (page.hasB) throw new Error(`「${screenId}」存在待选方案 B，请先挑 A/B 并确认设计`)
  if (!page.digest) throw new Error(`「${screenName}」缺少画面说明或效果图 HTML`)

  // 检查关联待你定问题
  const reviewAsks = isRecord(reviewJson.asks) ? reviewJson.asks : {}
  const pendingAskIndices = new Set<number>()
  for (let i = 0; i < ctx.asks.length; i += 1) {
    if (!reviewAsks[String(i)]) pendingAskIndices.add(i)
  }
  const linked = ctx.askLinks[screenId] ?? []
  if (linked.some((idx) => pendingAskIndices.has(idx))) {
    throw new Error(`请先在功能总览处理与「${screenName}」关联的待你定问题`)
  }

  if (expectedDigest && page.digest !== expectedDigest)
    throw new Error(`「${screenName}」设计已变动，请重新扫描核对后再派工`)
  if (!page.confirmed) throw new Error(`请先确认「${screenName}」的设计定稿`)
  if (params.completing && (latest?.jobId !== allowCurrentJobId || page.stale)) {
    throw new Error('开发基线已变动，请重新派工')
  }
  if (latest && latest.jobId !== allowCurrentJobId) {
    if (page.devRevision) throw new Error(`「${screenName}」当前版本已开发完成，无需重复派工`)
    if (
      !DEV_DONE.has(page.topStatus) &&
      (DEV_ACTIVE.has(page.status) || DEV_PAUSED.has(page.status))
    ) {
      throw new Error(`「${screenName}」当前状态为「${page.status}」，请先在开发批次中处理或取消`)
    }
  }

  return {
    screenId,
    screenName,
    scene,
    version: page.version,
    digest: page.digest,
    specDigest: page.specDigest,
    confirmation: page.confirmation ?? '',
  }
}

function jobBaseline(screens: VerifiedScreen[]) {
  const versions = new Set(screens.map((s) => s.version))
  return {
    digestVersion: versions.size === 1 ? screens[0].version : undefined,
    digestVersions: Object.fromEntries(screens.map((s) => [s.screenId, s.version])),
    screens: Object.fromEntries(screens.map((s) => [s.screenId, s.digest])),
    specs: Object.fromEntries(screens.map((s) => [s.screenId, s.specDigest])),
    confirmations: Object.fromEntries(screens.map((s) => [s.screenId, s.confirmation])),
  }
}

function buildDevelopPrompt(params: {
  featurePath: string
  featureTitle: string
  jobId: string
  screens: VerifiedScreen[]
  refs: string[]
  decision?: string
}): string {
  const { featurePath, featureTitle, jobId, screens, refs, decision } = params
  const lines = [
    `请执行「${featureTitle}」的画面开发批次（jobId: ${jobId}）：`,
    `- 功能规格：${featurePath}/node.yaml`,
    '- 本批纳入的已定稿画面：',
    ...screens.map((s) =>
      s.scene
        ? `  - ${s.screenName}（${s.screenId}）：无界面场景 ${featurePath}/scenes/${s.screenId}.yaml，摘要 ${s.digest.slice(0, 12)}`
        : `  - ${s.screenName}（${s.screenId}）：规格 ${featurePath}/screens/${s.screenId}.yaml，效果图 ${featurePath}/mockups/${s.screenId}.html，摘要 ${s.digest.slice(0, 12)}`,
    ),
  ]
  if (refs.length > 0) {
    lines.push(`- 跳过项（只读引用，不重复开发）：${refs.join('、')}`)
  }
  if (decision) {
    lines.push(`- 本次补充决定：${decision}`)
  }
  lines.push(
    '- 先盘点现有源码与定稿差异，复用已有实现并补齐差距。执行编译、针对性测试和独立复核，未验证不得标记已完成。',
    `- 结束前必须调用 appdev_report_develop 回传 jobId=${jobId}、inventories（源码盘点）、evidence（测试命令与结果）及 outcomes（以画面 ID 为键，逐页填写已完成、已完成（原有实现）、执行失败或需你定）。失败也要回传并说明原因。禁止直接修改 runs/ 内部账本，禁止代替用户确认或签收。`,
  )
  return lines.join('\n')
}

async function assertNotRedrawing(
  featureReal: string,
  workspacePath: string,
  ids: string[],
  runs?: ProductRuns,
) {
  const redraw = await readJsonFileStrict(featureReal, ['runs', '1-define'], 'redraw.json')
  runs?.reconcile(workspacePath, redraw, 'redraw')
  for (const id of ids) {
    const active = redraw[id]
    if (isRecord(active) && active.state === 'running') throw Error('页面正在重画，请先完成或取消')
  }
}

async function verifyCompletedBatch(
  featureReal: string,
  ctx: FeatureContext,
  latestByScreen: Map<string, LatestJob>,
  jobId: string,
  ids: string[],
) {
  const reviewJson = await readJsonFileStrict(featureReal, ['runs', '1-define'], 'review.json')
  const verified: VerifiedScreen[] = []
  for (const screenId of ids) {
    verified.push(
      await verifyScreenForDevelop({
        featureReal,
        ctx,
        screenId,
        reviewJson,
        latestByScreen,
        completing: true,
        allowCurrentJobId: jobId,
      }),
    )
  }
  return jobBaseline(verified)
}

function nextJobOrder(jobs: JsonRecord) {
  let maxOrder = 0
  for (const rawJob of Object.values(jobs)) {
    if (isRecord(rawJob) && typeof rawJob.order === 'number' && Number.isFinite(rawJob.order)) {
      if (rawJob.order > maxOrder) maxOrder = rawJob.order
    }
  }
  // 兼容既有毫秒/微秒/纳秒历史 order，确保新批次严格单调递增且不因重启倒退。
  const step =
    maxOrder > Number.MAX_SAFE_INTEGER
      ? Math.max(1024, Math.ceil(maxOrder * Number.EPSILON * 2))
      : 1
  return Math.max(Date.now(), maxOrder + step)
}

type Enqueue = Extract<ProductDevelopAction, { action: 'enqueue' }>
const devFile = (path: string) => path + '/runs/2-develop/screens.json'
async function prepareEnqueue(
  input: Enqueue,
  featureReal: string,
  ctx: FeatureContext,
  jobs: JsonRecord,
  batchScope?: string,
  runs?: ProductRuns,
) {
  const latestByScreen = getLatestJobByScreen(jobs)
  const requestedEntries = Object.entries(input.screens)
  if (requestedEntries.length === 0) {
    throw new Error('请至少选择一个已确认设计的画面')
  }

  // 按 requestId 查重：必须画面集合与对应 digest 完全一致才视为幂等重放，否则拒绝。
  for (const [existingId, rawJob] of Object.entries(jobs)) {
    if (isRecord(rawJob) && rawJob.requestId === input.requestId) {
      const existingScreens = isRecord(rawJob.screens) ? rawJob.screens : {}
      const existingKeys = Object.keys(existingScreens)
      const sameScope =
        existingKeys.length === requestedEntries.length &&
        requestedEntries.every(([sid, d]) => existingScreens[sid] === d)
      if (!sameScope) {
        throw new Error('同请求标识对应的画面范围或摘要已变化，请重新发起派工')
      }
      const label = typeof rawJob.label === 'string' ? rawJob.label : existingKeys.join('、')
      if (rawJob.batchScope !== batchScope) throw Error('同请求标识的功能范围已变化')
      return {
        featurePath: input.featurePath,
        jobId: existingId,
        job: rawJob,
        label,
        prompt: '',
        deduplicated: true,
      }
    }
  }

  await assertNotRedrawing(featureReal, input.workspacePath, Object.keys(input.screens), runs)
  const reviewJson = await readJsonFileStrict(featureReal, ['runs', '1-define'], 'review.json')
  const verifiedScreens: VerifiedScreen[] = []
  for (const [sid, expectedDigest] of requestedEntries) {
    verifiedScreens.push(
      await verifyScreenForDevelop({
        featureReal,
        ctx,
        screenId: sid,
        expectedDigest,
        reviewJson,
        latestByScreen,
      }),
    )
  }

  const jobId = randomUUID().replaceAll('-', '')
  const nowIso = new Date().toISOString()
  const order = nextJobOrder(jobs)
  const label = verifiedScreens.map((s) => s.screenName).join('、')
  jobs[jobId] = {
    node: ctx.featureId,
    batchScope,
    order,
    status: '排队中',
    ...jobBaseline(verifiedScreens),
    label,
    requestId: input.requestId,
    startedAt: nowIso,
    attempt: 1,
    detail: '',
    outcomes: {},
  }

  const prompt = buildDevelopPrompt({
    featurePath: input.featurePath,
    featureTitle: ctx.featureTitle,
    jobId,
    screens: verifiedScreens,
    refs: ctx.refs,
  })

  return {
    featurePath: input.featurePath,
    jobId,
    job: jobs[jobId] as JsonRecord,
    label,
    prompt,
    deduplicated: false,
  }
}

/**
 * 执行 ② 开发阶段的真实磁盘写操作：单张/合批派工（带 requestId 查重）、取消批次、重试批次。
 */
export async function executeProductDevelopAction(
  input: ProductDevelopAction,
  options: ProductDevelopOptions = {},
): Promise<ProductDevelopResult> {
  const { assertCurrent } = options
  assertCurrent?.()
  const { productReal, featureReal } = await resolveVerifiedFeatureDir(
    input.workspacePath,
    input.featurePath,
  )

  return withProductFeatureLock(productReal, featureReal, async () => {
    assertCurrent?.()
    const devSegments = ['runs', '2-develop']
    const devJson = await readJsonFileStrict(featureReal, devSegments, 'screens.json')
    const jobs: JsonRecord = isRecord(devJson.jobs) ? { ...devJson.jobs } : {}
    const { runs } = options
    runs?.reconcile(input.workspacePath, jobs, 'develop')
    const task = (jobId: string) => ({
      kind: 'develop' as const,
      jobId,
      productReal,
      workspacePath: input.workspacePath,
      featurePath: input.featurePath,
    })
    const save = (check?: () => void) =>
      writeAtomicJsonSafe(featureReal, devSegments, 'screens.json', { ...devJson, jobs }, check)
    const launch = async (jobId: string, prompt: string) => {
      const job = jobs[jobId] as JsonRecord
      if (runs)
        await runs.dispatch(task(jobId), job, '开发 · ' + job.label, prompt, save, assertCurrent)
      else await save(assertCurrent)
      return {
        status: normalizeJobStatus(job),
        ...runFields(job),
        prompt: runs ? undefined : prompt,
      }
    }
    const latestByScreen = getLatestJobByScreen(jobs)

    if (input.action === 'cancel') {
      const rawJob = jobs[input.jobId]
      if (!isRecord(rawJob)) throw new Error('未找到对应的开发批次')
      const currentStatus = normalizeJobStatus(rawJob)
      if (currentStatus !== input.expectedStatus) {
        throw new Error(`批次状态已变为「${currentStatus}」，请刷新后再操作`)
      }
      if (
        !DEV_CANCELABLE.has(currentStatus) ||
        (rawJob.background && !DEV_ACTIVE.has(currentStatus))
      ) {
        throw new Error(`当前状态「${currentStatus}」不可取消`)
      }
      const members = DEV_ACTIVE.has(currentStatus)
        ? await runs?.cancel(task(input.jobId), rawJob)
        : undefined
      const nextJob: JsonRecord = {
        ...rawJob,
        status: '已取消',
        detail: currentStatus === '排队中' ? '已取消排队' : '本批开发已取消',
      }
      jobs[input.jobId] = nextJob
      if (members) {
        const entries: [string, JsonRecord][] = [[devFile(input.featurePath), { ...devJson, jobs }]]
        for (const member of members) {
          if (member.jobId === input.jobId) continue
          const dir = await resolveVerifiedFeatureDir(input.workspacePath, member.featurePath)
          if (dir.productReal !== productReal) throw Error('项目路径已变化')
          const ledger = await readJsonFileStrict(dir.featureReal, devSegments, 'screens.json')
          const other = isRecord(ledger.jobs) && ledger.jobs[member.jobId]
          if (!isRecord(other) || other.runId !== rawJob.runId || other.reportedAt) continue
          other.status = '已取消'
          other.detail = nextJob.detail
          entries.push([devFile(member.featurePath), ledger])
        }
        await saveProductRecords(productReal, entries)
      } else await save(rawJob.background ? undefined : assertCurrent)
      const label = typeof rawJob.label === 'string' ? rawJob.label : input.jobId.slice(0, 8)
      return {
        ok: true,
        action: 'cancel',
        featurePath: input.featurePath,
        jobId: input.jobId,
        status: '已取消',
        message: `已取消开发批次「${label}」`,
      }
    }

    const ctx = await readFeatureContext(featureReal)
    if (input.action === 'enqueue') {
      const extra = input.additionalFeatures ?? []
      const scope = [{ featurePath: input.featurePath, screens: input.screens }, ...extra]
      const batchScope = extra.length ? fingerprint(scope) : undefined
      const primary = await prepareEnqueue(input, featureReal, ctx, jobs, batchScope, runs)
      const parts = [{ ...primary, ledger: { ...devJson, jobs } }]
      const paths = new Set([featureReal])
      for (const target of extra) {
        const dir = await resolveVerifiedFeatureDir(input.workspacePath, target.featurePath)
        if (dir.productReal !== productReal || paths.has(dir.featureReal))
          throw Error('合批功能目录重复或项目路径已变化')
        paths.add(dir.featureReal)
        const ledger = await readJsonFileStrict(dir.featureReal, devSegments, 'screens.json')
        const others = isRecord(ledger.jobs) ? ledger.jobs : {}
        runs?.reconcile(input.workspacePath, others, 'develop')
        const part = await prepareEnqueue(
          { ...input, ...target },
          dir.featureReal,
          await readFeatureContext(dir.featureReal),
          others,
          batchScope,
          runs,
        )
        if (part.deduplicated !== primary.deduplicated) throw Error('合批记录不完整，请核对原批次')
        parts.push({ ...part, ledger: { ...ledger, jobs: others } })
      }
      const { jobId, job, deduplicated } = primary
      const label = parts.map((part) => part.label).join('、')
      const prompt = parts.map((part) => part.prompt).join('\n\n')
      if (!deduplicated) {
        if (extra.length && !runs) throw Error('后台派发服务未就绪')
        if (extra.length && runs) {
          const members = parts.map(({ featurePath, jobId }) => ({ featurePath, jobId }))
          await runs.dispatch(
            { ...task(jobId), members },
            job,
            '合批开发 · ' + label,
            '同一批次涉及多个功能，必须按以下每个 jobId 分别回传，页面标识仅在其功能内有效。\n' +
              prompt,
            async (check) => {
              for (const part of parts.slice(1))
                Object.assign(part.job, {
                  background: true,
                  status: job.status,
                  detail: job.detail,
                  ...runFields(job),
                })
              await saveProductRecords(
                productReal,
                parts.map((part) => [devFile(part.featurePath), part.ledger]),
                check,
              )
            },
            assertCurrent,
          )
        } else await launch(jobId, prompt)
      }
      return {
        ok: true,
        action: 'enqueue',
        featurePath: input.featurePath,
        jobId,
        status: normalizeJobStatus(job),
        ...runFields(job),
        deduplicated: deduplicated || undefined,
        prompt: runs || deduplicated ? undefined : prompt,
        message: `${deduplicated ? '已复用同请求开发批次' : '已派工'}「${label}」（批次 ${jobId.slice(0, 8)}）`,
      }
    }

    if (input.action === 'completeJob') {
      const rawJob = jobs[input.jobId]
      if (!isRecord(rawJob)) throw new Error('未找到对应的开发批次')
      const currentStatus = normalizeJobStatus(rawJob)
      if (currentStatus !== input.expectedStatus) {
        throw new Error(`批次状态已变为「${currentStatus}」，请刷新后再操作`)
      }
      if (rawJob.background || !DEV_CANCELABLE.has(currentStatus)) {
        throw new Error(`当前状态「${currentStatus}」不可直接标记完成`)
      }
      const jobScreenIds = isRecord(rawJob.screens) ? Object.keys(rawJob.screens) : []
      if (jobScreenIds.length === 0) throw new Error('该批次不包含有效画面')
      const baseline = await verifyCompletedBatch(
        featureReal,
        ctx,
        latestByScreen,
        input.jobId,
        jobScreenIds,
      )
      const note = input.note?.trim() ?? ''
      const nextJob: JsonRecord = {
        ...rawJob,
        status: input.outcome,
        detail: note,
        ...baseline,
        outcomes: Object.fromEntries(jobScreenIds.map((id) => [id, input.outcome])),
        completedAt: new Date().toISOString(),
      }
      delete nextJob.scopePending
      delete nextJob.canResumeDraft
      jobs[input.jobId] = nextJob
      await writeAtomicJsonSafe(
        featureReal,
        devSegments,
        'screens.json',
        { ...devJson, jobs },
        assertCurrent,
      )
      const label = typeof rawJob.label === 'string' ? rawJob.label : input.jobId.slice(0, 8)
      return {
        ok: true,
        action: 'completeJob',
        featurePath: input.featurePath,
        jobId: input.jobId,
        status: input.outcome,
        message: `已将批次「${label}」标记为「${input.outcome}」`,
      }
    }

    if (input.action === 'verifyFeature') {
      const reviewJson = await readJsonFileStrict(featureReal, ['runs', '1-define'], 'review.json')
      const reviewAsks = isRecord(reviewJson.asks) ? reviewJson.asks : {}
      for (let i = 0; i < ctx.asks.length; i += 1) {
        if (!reviewAsks[String(i)]) {
          throw new Error('请先在功能总览完成全部「待你定」决策，再确认整功能复核')
        }
      }
      const screenIds = [...new Set(ctx.declaredScreens)]
      if (screenIds.length === 0) throw new Error('本功能尚未声明自有画面，无法执行整功能复核')
      const revisionPayload: Record<string, [string, string, string | null]> = Object.create(null)
      for (const sid of screenIds) {
        const source = await readDesignSource(featureReal, sid, ctx.scenes.has(sid))
        const page = evaluatePage(sid, source, ctx.data, reviewJson, latestByScreen.get(sid))
        if (!page.confirmed) throw new Error(`「${sid}」尚未确认第 1 站设计定稿`)
        if (!page.devRevision)
          throw new Error(`「${sid}」当前开发状态为「${page.status}」，尚未完成`)
        revisionPayload[sid] = page.baseline
      }

      const verifiedRevision = fingerprint(revisionPayload)
      await writeAtomicJsonSafe(
        featureReal,
        devSegments,
        'screens.json',
        { ...devJson, jobs, verifiedRevision, verifiedAt: new Date().toISOString() },
        assertCurrent,
      )
      // 开发版本复核变化后同步清理过期验收签收标记，防止 ④ 站与顶部进度条出现状态分叉。
      const iterateJson = await readJsonFileStrict(
        featureReal,
        ['runs', '4-iterate'],
        'screens.json',
      )
      if ('final' in iterateJson || 'finalMeta' in iterateJson) {
        const nextIterate: JsonRecord = { ...iterateJson }
        delete nextIterate.final
        delete nextIterate.finalMeta
        await saveProductRecords(
          productReal,
          [
            [input.featurePath + '/runs/4-iterate/screens.json', nextIterate],
            [
              input.featurePath + '/runs/4-iterate/station.json',
              { status: '待验收', updatedAt: new Date().toISOString() },
            ],
          ],
          assertCurrent,
        )
      }
      return {
        ok: true,
        action: 'verifyFeature',
        featurePath: input.featurePath,
        jobId: verifiedRevision.slice(0, 12),
        status: '已通过',
        message: `已通过「${ctx.featureTitle}」整功能开发复核（${screenIds.length}/${screenIds.length} 画面）`,
      }
    }

    // action === 'retry'
    const rawJob = jobs[input.jobId]
    if (!isRecord(rawJob)) throw new Error('未找到对应的开发批次')
    const currentStatus = normalizeJobStatus(rawJob)
    if (currentStatus !== input.expectedStatus) {
      throw new Error(`批次状态已变为「${currentStatus}」，请刷新后再操作`)
    }
    if (!DEV_RETRYABLE.has(currentStatus)) {
      throw new Error(`仅支持重试失败、未回传、需你定或已取消的批次（当前：${currentStatus}）`)
    }
    const prevAttempt =
      typeof rawJob.attempt === 'number' && rawJob.attempt >= 1 ? rawJob.attempt : 1
    if (input.expectedAttempt !== undefined && input.expectedAttempt !== prevAttempt) {
      throw new Error(`批次已进入第 ${prevAttempt} 次尝试，请刷新后再操作`)
    }
    const originalIds = isRecord(rawJob.screens) ? Object.keys(rawJob.screens) : []
    const jobScreenIds = input.screenId
      ? originalIds.filter((id) => id === input.screenId)
      : originalIds.filter(
          (id) =>
            !rawJob.background ||
            !(
              rawJob.reportedAt &&
              isRecord(rawJob.outcomes) &&
              DEV_DONE.has(String(rawJob.outcomes[id]))
            ),
        )
    if (
      input.screenId &&
      rawJob.reportedAt &&
      isRecord(rawJob.outcomes) &&
      DEV_DONE.has(String(rawJob.outcomes[input.screenId]))
    )
      throw Error('本页已完成，无需重试')
    if (jobScreenIds.length === 0) throw new Error('该批次不包含有效画面')

    for (const sid of jobScreenIds) {
      if (latestByScreen.get(sid)?.jobId !== input.jobId) {
        throw new Error(`「${sid}」已有更新的开发批次，请重新发起派工`)
      }
    }

    await assertNotRedrawing(featureReal, input.workspacePath, jobScreenIds, runs)
    const reviewJson = await readJsonFileStrict(featureReal, ['runs', '1-define'], 'review.json')
    const verifiedScreens: VerifiedScreen[] = []
    for (const sid of jobScreenIds) {
      verifiedScreens.push(
        await verifyScreenForDevelop({
          featureReal,
          ctx,
          screenId: sid,
          reviewJson,
          latestByScreen,
          allowCurrentJobId: input.jobId,
        }),
      )
    }

    const decision = input.decision?.trim()
    const prevDecisions = Array.isArray(rawJob.decisions)
      ? rawJob.decisions.filter((d): d is string => typeof d === 'string')
      : []
    const nextJob: JsonRecord = {
      ...rawJob,
      status: '排队中',
      detail: '',
      outcomes: {},
      ...jobBaseline(verifiedScreens),
      label: verifiedScreens.map((s) => s.screenName).join('、'),
      attempt: prevAttempt + 1,
      startedAt: new Date().toISOString(),
      ...(decision ? { decisions: [...prevDecisions, decision] } : {}),
    }
    delete nextJob.scopePending
    delete nextJob.inventories
    delete nextJob.canResumeDraft
    // A partial retry must not invalidate the completed sibling pages' original baseline.
    const split = jobScreenIds.length !== originalIds.length
    const jobId = split ? randomUUID().replaceAll('-', '') : input.jobId
    if (split) {
      delete nextJob.requestId
      delete nextJob.batchScope
      nextJob.order = nextJobOrder(jobs)
      nextJob.retryOf = input.jobId
    }
    jobs[jobId] = nextJob

    const prompt = buildDevelopPrompt({
      featurePath: input.featurePath,
      featureTitle: ctx.featureTitle,
      jobId,
      screens: verifiedScreens,
      refs: ctx.refs,
      decision,
    })

    return {
      ok: true,
      action: 'retry',
      featurePath: input.featurePath,
      jobId,
      ...(await launch(jobId, prompt)),
      message: `已重新派发批次「${nextJob.label as string}」（第 ${prevAttempt + 1} 次尝试）`,
    }
  })
}

export async function reportProductDevelop(
  runs: ProductRuns,
  binding: ProductBinding,
  report: {
    jobId: string
    inventories: string
    evidence: string
    outcomes: Record<string, string>
  },
  signal?: AbortSignal,
) {
  const { workspacePath } = binding
  const member = (binding.members ?? [binding]).find((m) => m.jobId === report.jobId)
  if (binding.kind !== 'develop' || !member) throw Error('开发任务不匹配')
  const { featurePath, jobId } = member
  const { productReal, featureReal } = await resolveVerifiedFeatureDir(workspacePath, featurePath)
  if (productReal !== binding.productReal) throw Error('项目路径已变化')
  return runs.withReportLock(binding, featureReal, signal, async () => {
    const segments = ['runs', '2-develop']
    const ledger = await readJsonFileStrict(featureReal, segments, 'screens.json')
    const jobs = isRecord(ledger.jobs) ? ledger.jobs : {}
    const job = jobs[jobId]
    if (!isRecord(job) || job.status !== '开发中' || !isRecord(job.screens))
      throw Error('开发任务未在运行')
    const check = () => runs.assertReport(binding, job)
    check()
    const ids = Object.keys(job.screens)
    const { outcomes, evidence, inventories } = report
    if (
      !ids.length ||
      ids.length !== Object.keys(outcomes).length ||
      ids.some((id) => !Object.hasOwn(outcomes, id))
    )
      throw Error('回传必须逐页覆盖且仅覆盖本批范围')
    const ctx = await readFeatureContext(featureReal)
    const baseline = await verifyCompletedBatch(
      featureReal,
      ctx,
      getLatestJobByScreen(jobs),
      jobId,
      ids,
    )
    const values = Object.values(outcomes)
    const status = values.includes('执行失败')
      ? '执行失败'
      : values.includes('需你定')
        ? '需你定'
        : values.every((value) => value === '已完成（原有实现）')
          ? '已完成（原有实现）'
          : '已完成'
    const detail =
      '已完成 ' + values.filter((v) => DEV_DONE.has(v)).length + '/' + ids.length + ' 页'
    const reportedAt = new Date().toISOString()
    jobs[jobId] = {
      ...job,
      ...baseline,
      status,
      detail,
      evidence,
      inventories,
      outcomes,
      completedAt: reportedAt,
      reportedAt,
    }
    await writeAtomicJsonSafe(featureReal, segments, 'screens.json', ledger, check)
    return { jobId, status, detail }
  })
}
