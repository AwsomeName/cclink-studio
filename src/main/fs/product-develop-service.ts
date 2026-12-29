import { randomUUID } from 'node:crypto'
import type { ProductDevelopAction, ProductDevelopResult } from '../../shared/app-development'
import { fingerprint, mockupDigest, sha256Text } from './product-digest'
import {
  assertSafeScreenId,
  fileExistsSafe,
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
  assertCurrent?: () => void
}

const EXISTING_DONE = '已完成（原有实现）'
const DEV_DONE = new Set(['已完成', EXISTING_DONE])
const DEV_PAUSED = new Set(['执行失败', '需你定'])
const DEV_ACTIVE = new Set(['排队中', '开发中', '待审查'])
const DEV_CANCELABLE = new Set(['排队中', '开发中', '待审查', '执行失败', '需你定'])
const DEV_RETRYABLE = new Set(['执行失败', '需你定', '已取消'])

interface FeatureContext {
  featureId: string
  featureTitle: string
  declaredScreens: string[]
  asks: unknown[]
  askLinks: Record<string, number[]>
  refs: string[]
}

function normalizeJobStatus(job: JsonRecord): string {
  const status = typeof job.status === 'string' ? job.status : '未开始'
  const detail = typeof job.detail === 'string' ? job.detail : ''
  if (status === '需你定' && !('canResumeDraft' in job) && detail.includes('命令执行失败')) {
    return '执行失败'
  }
  return status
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
  const declaredScreens = Array.isArray(data.screens)
    ? data.screens
        .filter((s): s is string => typeof s === 'string' && s.trim() !== '')
        .map((s) => s.trim())
    : []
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
  return { featureId, featureTitle, declaredScreens, asks, askLinks, refs }
}

function getLatestJobByScreen(
  jobsRecord: JsonRecord,
): Map<string, { jobId: string; job: JsonRecord; baseline: string }> {
  const sorted = Object.entries(jobsRecord)
    .filter((entry): entry is [string, JsonRecord] => isRecord(entry[1]))
    .sort((a, b) => {
      const ao = typeof a[1].order === 'number' ? a[1].order : 0
      const bo = typeof b[1].order === 'number' ? b[1].order : 0
      return ao - bo
    })
  const latest = new Map<string, { jobId: string; job: JsonRecord; baseline: string }>()
  for (const [jobId, job] of sorted) {
    const jobScreens = isRecord(job.screens) ? job.screens : {}
    for (const [sid, baseline] of Object.entries(jobScreens)) {
      if (typeof baseline === 'string') {
        latest.set(sid, { jobId, job, baseline })
      }
    }
  }
  return latest
}

interface VerifiedScreen {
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
  latestByScreen: Map<string, { jobId: string; job: JsonRecord; baseline: string }>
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
  if (ctx.declaredScreens.length > 0 && !ctx.declaredScreens.includes(screenId)) {
    throw new Error(`「${screenId}」不是本功能自有画面，无法派工`)
  }
  const hasB =
    (await fileExistsSafe(featureReal, ['screens'], `${screenId}.b.yaml`)) ||
    (await fileExistsSafe(featureReal, ['mockups', 'b'], `${screenId}.html`))
  if (hasB) throw new Error(`「${screenId}」存在待选方案 B，请先挑 A/B 并确认设计`)

  const yamlText = await readRegularTextStrict(featureReal, ['screens'], `${screenId}.yaml`)
  if (yamlText === null) throw new Error(`「${screenId}」缺少画面说明文件`)
  const yamlData = parseStrictYamlRecord(yamlText, `画面 ${screenId}.yaml`)
  const screenName =
    typeof yamlData.title === 'string' && yamlData.title.trim()
      ? yamlData.title.trim()
      : typeof yamlData.name === 'string' && yamlData.name.trim()
        ? yamlData.name.trim()
        : screenId

  const htmlText = await readRegularTextStrict(featureReal, ['mockups'], `${screenId}.html`)
  if (htmlText === null) throw new Error(`「${screenId}」缺少效果图 HTML`)

  const currentDigest = mockupDigest(htmlText)
  if (expectedDigest && currentDigest !== expectedDigest) {
    throw new Error(`「${screenName}」效果图已变动，请重新扫描核对后再派工`)
  }

  const reviewScreens = isRecord(reviewJson.screens) ? reviewJson.screens : {}
  const mark = isRecord(reviewScreens[screenId]) ? reviewScreens[screenId] : {}
  const markDigest = typeof mark.digest === 'string' ? mark.digest : ''
  const confirmation = typeof mark.confirmation === 'string' ? mark.confirmation : ''
  if (!currentDigest || markDigest !== currentDigest) {
    throw new Error(`请先确认「${screenName}」的设计定稿`)
  }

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

  const currentSpecDigest = sha256Text(yamlText)
  const latest = latestByScreen.get(screenId)
  if (latest && latest.jobId !== allowCurrentJobId) {
    const jobTopStatus = normalizeJobStatus(latest.job)
    let status = jobTopStatus
    if (DEV_DONE.has(status)) {
      const outcomes = isRecord(latest.job.outcomes) ? latest.job.outcomes : {}
      if (typeof outcomes[screenId] === 'string') status = outcomes[screenId]
    }
    if (DEV_DONE.has(status)) {
      const jobSpecs = isRecord(latest.job.specs) ? latest.job.specs : {}
      const jobConfs = isRecord(latest.job.confirmations) ? latest.job.confirmations : {}
      const stale =
        currentDigest !== latest.baseline ||
        (typeof jobSpecs[screenId] === 'string' && jobSpecs[screenId] !== currentSpecDigest) ||
        (typeof jobConfs[screenId] === 'string' && jobConfs[screenId] !== confirmation)
      if (!stale) {
        throw new Error(`「${screenName}」当前版本已开发完成，无需重复派工`)
      }
    } else if (!DEV_DONE.has(jobTopStatus) && (DEV_ACTIVE.has(status) || DEV_PAUSED.has(status))) {
      // 若最新批次整体已是终态（已完成），其下单个失败/暂停画面允许发起新批次重派，避免死锁。
      throw new Error(`「${screenName}」当前状态为「${status}」，请先在开发批次中处理或取消`)
    }
  }

  return {
    screenId,
    screenName,
    digest: currentDigest,
    specDigest: currentSpecDigest,
    confirmation,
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
    ...screens.map(
      (s) =>
        `  - ${s.screenName}（${s.screenId}）：规格 ${featurePath}/screens/${s.screenId}.yaml，效果图 ${featurePath}/mockups/${s.screenId}.html，摘要 ${s.digest.slice(0, 12)}`,
    ),
  ]
  if (refs.length > 0) {
    lines.push(`- 跳过项（只读引用，不重复开发）：${refs.join('、')}`)
  }
  if (decision) {
    lines.push(`- 本次补充决定：${decision}`)
  }
  lines.push(
    '- 执行要求：先盘点现有源码实现与定稿差异，复用已有实现并补齐差距；完成后执行编译与针对性测试并做独立复核，将逐画面结果更新到 ' +
      `${featurePath}/runs/2-develop/screens.json` +
      '（未完成验证前不得标记已完成）。',
  )
  return lines.join('\n')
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
    const ctx = await readFeatureContext(featureReal)
    const devSegments = ['runs', '2-develop']
    const devJson = await readJsonFileStrict(featureReal, devSegments, 'screens.json')
    const jobs: JsonRecord = isRecord(devJson.jobs) ? { ...devJson.jobs } : {}
    const latestByScreen = getLatestJobByScreen(jobs)

    if (input.action === 'enqueue') {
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
          return {
            ok: true,
            action: 'enqueue',
            featurePath: input.featurePath,
            jobId: existingId,
            status: normalizeJobStatus(rawJob),
            deduplicated: true,
            message: `已复用同请求开发批次「${label}」（${existingId.slice(0, 8)}）`,
          }
        }
      }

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
      const order = Math.max(Date.now(), maxOrder + step)
      const label = verifiedScreens.map((s) => s.screenName).join('、')
      const screensMap: Record<string, string> = {}
      const specsMap: Record<string, string> = {}
      const confirmationsMap: Record<string, string> = {}
      for (const s of verifiedScreens) {
        screensMap[s.screenId] = s.digest
        specsMap[s.screenId] = s.specDigest
        confirmationsMap[s.screenId] = s.confirmation
      }

      jobs[jobId] = {
        node: ctx.featureId,
        order,
        status: '排队中',
        screens: screensMap,
        specs: specsMap,
        confirmations: confirmationsMap,
        label,
        requestId: input.requestId,
        startedAt: nowIso,
        attempt: 1,
        detail: '',
        outcomes: {},
      }
      await writeAtomicJsonSafe(
        featureReal,
        devSegments,
        'screens.json',
        { ...devJson, jobs },
        assertCurrent,
      )

      const prompt = buildDevelopPrompt({
        featurePath: input.featurePath,
        featureTitle: ctx.featureTitle,
        jobId,
        screens: verifiedScreens,
        refs: ctx.refs,
      })

      return {
        ok: true,
        action: 'enqueue',
        featurePath: input.featurePath,
        jobId,
        status: '排队中',
        prompt,
        message: `已派工「${label}」（批次 ${jobId.slice(0, 8)}）`,
      }
    }

    if (input.action === 'cancel') {
      const rawJob = jobs[input.jobId]
      if (!isRecord(rawJob)) throw new Error('未找到对应的开发批次')
      const currentStatus = normalizeJobStatus(rawJob)
      if (currentStatus !== input.expectedStatus) {
        throw new Error(`批次状态已变为「${currentStatus}」，请刷新后再操作`)
      }
      if (!DEV_CANCELABLE.has(currentStatus)) {
        throw new Error(`当前状态「${currentStatus}」不可取消`)
      }
      const nextJob: JsonRecord = {
        ...rawJob,
        status: '已取消',
        detail: currentStatus === '排队中' ? '已取消排队' : '本批开发已取消',
      }
      delete nextJob.inventories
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
        action: 'cancel',
        featurePath: input.featurePath,
        jobId: input.jobId,
        status: '已取消',
        message: `已取消开发批次「${label}」`,
      }
    }

    if (input.action === 'completeJob') {
      const rawJob = jobs[input.jobId]
      if (!isRecord(rawJob)) throw new Error('未找到对应的开发批次')
      const currentStatus = normalizeJobStatus(rawJob)
      if (currentStatus !== input.expectedStatus) {
        throw new Error(`批次状态已变为「${currentStatus}」，请刷新后再操作`)
      }
      if (!DEV_CANCELABLE.has(currentStatus)) {
        throw new Error(`当前状态「${currentStatus}」不可直接标记完成`)
      }
      const jobScreenIds = isRecord(rawJob.screens) ? Object.keys(rawJob.screens) : []
      if (jobScreenIds.length === 0) throw new Error('该批次不包含有效画面')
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
      const screensMap: Record<string, string> = {}
      const specsMap: Record<string, string> = {}
      const confirmationsMap: Record<string, string> = {}
      const outcomesMap: Record<string, string> = {}
      for (const s of verifiedScreens) {
        screensMap[s.screenId] = s.digest
        specsMap[s.screenId] = s.specDigest
        confirmationsMap[s.screenId] = s.confirmation
        outcomesMap[s.screenId] = input.outcome
      }
      const note = input.note?.trim() ?? ''
      const nextJob: JsonRecord = {
        ...rawJob,
        status: input.outcome,
        detail: note,
        screens: screensMap,
        specs: specsMap,
        confirmations: confirmationsMap,
        outcomes: outcomesMap,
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
      const reviewScreens = isRecord(reviewJson.screens) ? reviewJson.screens : {}
      const revisionPayload: Record<string, [string, string, string | null]> = {}

      for (const sid of screenIds) {
        assertSafeScreenId(sid)
        const hasB =
          (await fileExistsSafe(featureReal, ['screens'], `${sid}.b.yaml`)) ||
          (await fileExistsSafe(featureReal, ['mockups', 'b'], `${sid}.html`))
        if (hasB) throw new Error(`「${sid}」仍有未挑选的方案 B，无法通过复核`)
        const yamlText = await readRegularTextStrict(featureReal, ['screens'], `${sid}.yaml`)
        const htmlText = await readRegularTextStrict(featureReal, ['mockups'], `${sid}.html`)
        if (yamlText === null || htmlText === null) {
          throw new Error(`「${sid}」缺少画面说明或效果图 HTML`)
        }
        const digest = mockupDigest(htmlText)
        const mark = isRecord(reviewScreens[sid]) ? reviewScreens[sid] : {}
        const markDigest = typeof mark.digest === 'string' ? mark.digest : ''
        const markConfirmation = typeof mark.confirmation === 'string' ? mark.confirmation : null
        if (!digest || markDigest !== digest) {
          throw new Error(`「${sid}」尚未确认第 1 站设计定稿`)
        }
        const latest = latestByScreen.get(sid)
        if (!latest) throw new Error(`「${sid}」尚未开发完成`)
        let status = normalizeJobStatus(latest.job)
        if (DEV_DONE.has(status)) {
          const outcomes = isRecord(latest.job.outcomes) ? latest.job.outcomes : {}
          if (typeof outcomes[sid] === 'string') status = outcomes[sid]
        }
        const jobSpecs = isRecord(latest.job.specs) ? latest.job.specs : {}
        const jobConfs = isRecord(latest.job.confirmations) ? latest.job.confirmations : {}
        const currentSpecDigest = sha256Text(yamlText)
        const stale =
          digest !== latest.baseline ||
          (typeof jobSpecs[sid] === 'string' && jobSpecs[sid] !== currentSpecDigest) ||
          (typeof jobConfs[sid] === 'string' && jobConfs[sid] !== markConfirmation)
        if (!DEV_DONE.has(status) || stale) {
          throw new Error(`「${sid}」当前开发状态为「${stale ? '需重开发' : status}」，尚未完成`)
        }
        revisionPayload[sid] = [digest, latest.jobId, markConfirmation]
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
        await writeAtomicJsonSafe(
          featureReal,
          ['runs', '4-iterate'],
          'screens.json',
          nextIterate,
          assertCurrent,
        )
        await writeAtomicJsonSafe(
          featureReal,
          ['runs', '4-iterate'],
          'station.json',
          { status: '待验收', updatedAt: new Date().toISOString() },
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
      throw new Error(`仅支持重试执行失败、需你定或已取消的批次（当前：${currentStatus}）`)
    }
    const prevAttempt =
      typeof rawJob.attempt === 'number' && rawJob.attempt >= 1 ? rawJob.attempt : 1
    if (input.expectedAttempt !== undefined && input.expectedAttempt !== prevAttempt) {
      throw new Error(`批次已进入第 ${prevAttempt} 次尝试，请刷新后再操作`)
    }
    const jobScreenIds = isRecord(rawJob.screens) ? Object.keys(rawJob.screens) : []
    if (jobScreenIds.length === 0) throw new Error('该批次不包含有效画面')

    for (const sid of jobScreenIds) {
      if (latestByScreen.get(sid)?.jobId !== input.jobId) {
        throw new Error(`「${sid}」已有更新的开发批次，请重新发起派工`)
      }
    }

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

    const screensMap: Record<string, string> = {}
    const specsMap: Record<string, string> = {}
    const confirmationsMap: Record<string, string> = {}
    for (const s of verifiedScreens) {
      screensMap[s.screenId] = s.digest
      specsMap[s.screenId] = s.specDigest
      confirmationsMap[s.screenId] = s.confirmation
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
      screens: screensMap,
      specs: specsMap,
      confirmations: confirmationsMap,
      label: verifiedScreens.map((s) => s.screenName).join('、'),
      attempt: prevAttempt + 1,
      startedAt: new Date().toISOString(),
      ...(decision ? { decisions: [...prevDecisions, decision] } : {}),
    }
    delete nextJob.scopePending
    delete nextJob.inventories
    delete nextJob.canResumeDraft
    jobs[input.jobId] = nextJob

    await writeAtomicJsonSafe(
      featureReal,
      devSegments,
      'screens.json',
      { ...devJson, jobs },
      assertCurrent,
    )

    const prompt = buildDevelopPrompt({
      featurePath: input.featurePath,
      featureTitle: ctx.featureTitle,
      jobId: input.jobId,
      screens: verifiedScreens,
      refs: ctx.refs,
      decision,
    })

    return {
      ok: true,
      action: 'retry',
      featurePath: input.featurePath,
      jobId: input.jobId,
      status: '排队中',
      prompt,
      message: `已重新排队批次「${nextJob.label as string}」（第 ${prevAttempt + 1} 次尝试）`,
    }
  })
}
