import { randomUUID } from 'node:crypto'
import { lstat, readdir, rename } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Document, parseDocument } from 'yaml'
import {
  PRODUCT_CASE_SITUATIONS,
  PRODUCT_CASE_UNASSIGNED,
  PRODUCT_CASE_VERIFY_TYPES,
  type ProductCaseBlock,
  type ProductCaseCell,
  type ProductCaseItem,
  type ProductCaseSituation,
  type ProductCaseVerify,
  type ProductCasesAction,
  type ProductCasesReadInput,
  type ProductCasesResult,
  type ProductCasesSnapshot,
} from '../../shared/app-development'
import { fingerprint, mockupDigest, sha256Text } from './product-digest'
import {
  assertSafeScreenId,
  fileExistsSafe,
  isEnoent,
  isRecord,
  parseStrictYamlRecord,
  readJsonFileStrict,
  readRegularTextStrict,
  resolveSafeSubdir,
  resolveVerifiedFeatureDir,
  unlinkSafe,
  withProductFeatureLock,
  writeAtomicJsonSafe,
  writeAtomicSafe,
  type JsonRecord,
} from './product-fs-guard'

export interface ProductCasesActionOptions {
  assertCurrent?: () => void
}

const DEV_DONE = new Set(['已完成', '已完成（原有实现）'])
const ACTIVE_AUTHOR_STATUS = new Set(['排队中', '写作中', '检查中'])
const SITUATION_SET = new Set<string>(PRODUCT_CASE_SITUATIONS)
const VERIFY_SET = new Set<string>(PRODUCT_CASE_VERIFY_TYPES)
const SAFE_CASE_ID_RE = /^[A-Za-z0-9._-]+$/

interface LoadedGap {
  screen: string // own screenId or 'unassigned'
  type: ProductCaseSituation
  reason: string
}

interface LoadedCase {
  id: string
  screen: string
  type: ProductCaseSituation
  round: number
  verify: ProductCaseVerify
  name: string
  given: string
  when: string
  then: string
  materials?: string[]
  raw: JsonRecord
}

interface InternalCasesState {
  featureReal: string
  featureId: string
  featureName: string
  ownScreens: string[]
  screenTitles: Map<string, string>
  screenDesigns: Map<string, string>
  screenDesignConfirmed: Map<string, boolean>
  refs: Set<string>
  designDone: boolean
  developmentDone: boolean
  cases: LoadedCase[]
  gaps: LoadedGap[]
  authoring: JsonRecord
  iterateState: JsonRecord
  blocks: ProductCaseBlock[]
  caseItems: ProductCaseItem[]
  snapshot: ProductCasesSnapshot
}

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function assertSafeCaseId(caseId: string): void {
  if (!caseId || caseId === '.' || caseId === '..' || !SAFE_CASE_ID_RE.test(caseId)) {
    throw new Error('用例编号格式无效')
  }
}

function assertSafeTargetScreenId(screenId: string): void {
  if (screenId === PRODUCT_CASE_UNASSIGNED) return
  assertSafeScreenId(screenId)
}

function normalizeScreenKey(value: unknown): string {
  if (value === null || value === undefined || value === '') return PRODUCT_CASE_UNASSIGNED
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? trimmed : PRODUCT_CASE_UNASSIGNED
  }
  return PRODUCT_CASE_UNASSIGNED
}

function caseDigest(raw: JsonRecord): string {
  const cleaned: JsonRecord = {}
  for (const [k, v] of Object.entries(raw)) {
    if (k !== 'dir') cleaned[k] = v
  }
  return fingerprint(cleaned)
}

function normalizeMaterials(value: unknown): string[] | undefined {
  if (typeof value === 'string' && value.trim()) return [value.trim()]
  if (Array.isArray(value)) {
    const list = value
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim())
    return list.length > 0 ? list : undefined
  }
  return undefined
}

function parseNodeScreenIds(nodeData: JsonRecord): string[] {
  const result: string[] = []
  const raw = nodeData.screens
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && item.trim() && !result.includes(item.trim())) {
        result.push(item.trim())
      }
    }
  }
  return result
}

function parseNodeRefs(nodeData: JsonRecord): Set<string> {
  const refs = new Set<string>()
  const raw = nodeData.refs ?? nodeData.references
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && item.trim()) refs.add(item.trim())
      else if (isRecord(item) && typeof item.target === 'string' && item.target.trim()) {
        refs.add(item.target.trim())
      }
    }
  }
  return refs
}

async function listSubdirsStrict(
  featureReal: string,
  segments: string[],
  strictSymlink = false,
): Promise<string[] | null> {
  const dirReal = await resolveSafeSubdir(featureReal, segments, false)
  if (!dirReal) return null
  const entries = await readdir(dirReal, { withFileTypes: true })
  const names: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = join(dirReal, entry.name)
    const info = await lstat(full)
    if (info.isSymbolicLink()) {
      if (strictSymlink) {
        throw new Error(`目录 ${[...segments, entry.name].join('/')} 为符号链接，已拒绝操作`)
      }
      continue
    }
    if (info.isDirectory()) names.push(entry.name)
  }
  return names.sort(compareLex)
}

async function listEntryNamesSafe(featureReal: string, segments: string[]): Promise<string[]> {
  const dirReal = await resolveSafeSubdir(featureReal, segments, false)
  if (!dirReal) return []
  const entries = await readdir(dirReal, { withFileTypes: true })
  return entries.filter((e) => !e.name.startsWith('.')).map((e) => e.name)
}

function parseGapsFromIndex(indexData: JsonRecord): LoadedGap[] {
  const rawGaps = indexData.gaps
  const gaps: LoadedGap[] = []
  if (Array.isArray(rawGaps)) {
    for (const entry of rawGaps) {
      if (!isRecord(entry)) continue
      const type = typeof entry.type === 'string' ? entry.type.trim() : ''
      const reason = typeof entry.reason === 'string' ? entry.reason.trim() : ''
      if (!SITUATION_SET.has(type) || !reason) continue
      gaps.push({
        screen: normalizeScreenKey(entry.screen),
        type: type as ProductCaseSituation,
        reason,
      })
    }
  } else if (isRecord(rawGaps)) {
    // 兼容旧式 key: reason 映射写法（如 screen:situation）
    for (const [key, val] of Object.entries(rawGaps)) {
      if (typeof val !== 'string' || !val.trim()) continue
      const colon = key.indexOf(':')
      if (colon <= 0) continue
      const screen = normalizeScreenKey(key.slice(0, colon))
      const type = key.slice(colon + 1).trim()
      if (!SITUATION_SET.has(type)) continue
      gaps.push({ screen, type: type as ProductCaseSituation, reason: val.trim() })
    }
  }
  return gaps
}

async function loadFeatureCasesState(
  workspacePath: string,
  featurePath: string,
  strictRead: boolean,
): Promise<InternalCasesState> {
  const { featureReal } = await resolveVerifiedFeatureDir(workspacePath, featurePath)
  const issues: string[] = []

  // 读取并核验 node.yaml / feature.yaml（写盘严格要求 kind === 'feature'；只读容错对齐 product-scan）
  const nodeYamlText = await readRegularTextStrict(featureReal, [], 'node.yaml')
  const featureYamlText =
    nodeYamlText === null ? await readRegularTextStrict(featureReal, [], 'feature.yaml') : null
  if (nodeYamlText === null && featureYamlText === null) {
    throw new Error('目标目录缺少功能定义文件（node.yaml / feature.yaml）')
  }
  const nodeData = parseStrictYamlRecord((nodeYamlText ?? featureYamlText)!, '功能定义文件')
  if (nodeYamlText !== null && nodeData.kind !== 'feature') {
    const msg = '目标目录不是功能节点（node.yaml 的 kind 必须为 feature）'
    if (strictRead || (typeof nodeData.kind === 'string' && nodeData.kind.trim() !== '')) {
      throw new Error(msg)
    }
    issues.push('node.yaml 缺少 kind: feature，当前仅供只读查看')
  }
  const fallbackId = basename(featureReal)
  const featureId =
    typeof nodeData.id === 'string' && nodeData.id.trim() ? nodeData.id.trim() : fallbackId
  const featureName =
    typeof nodeData.title === 'string' && nodeData.title.trim()
      ? nodeData.title.trim()
      : typeof nodeData.name === 'string' && nodeData.name.trim()
        ? nodeData.name.trim()
        : featureId

  const refs = parseNodeRefs(nodeData)
  const declaredScreens = parseNodeScreenIds(nodeData)

  // 与 product-scan 保持一致：node.yaml 声明了 screens 时以声明为准，未声明时才扫描 screens/
  const ownScreens: string[] = [...declaredScreens]
  if (ownScreens.length === 0) {
    const screensDirReal = await resolveSafeSubdir(featureReal, ['screens'], false)
    if (screensDirReal) {
      const discoveredScreens: string[] = []
      const entries = await readdir(screensDirReal, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.name.endsWith('.yaml') || entry.name.endsWith('.b.yaml')) continue
        if (entry.name.startsWith('.')) continue
        const stem = entry.name.slice(0, -'.yaml'.length)
        if (!stem) continue
        const info = await lstat(join(screensDirReal, entry.name))
        if (info.isSymbolicLink() || !info.isFile()) continue
        discoveredScreens.push(stem)
      }
      discoveredScreens.sort(compareLex)
      ownScreens.push(...discoveredScreens)
    }
  }

  // 读取各画面标题、设计摘要与 1-define / 2-develop 状态（只读加载时单文件损坏降级到 issues，写盘严格 fail-closed）
  const readAuxJsonSafe = async (dirSegments: string[], fileName: string): Promise<JsonRecord> => {
    try {
      return await readJsonFileStrict(featureReal, dirSegments, fileName)
    } catch (error) {
      if (strictRead) throw error
      if (error instanceof Error && error.message.includes('符号链接')) throw error
      issues.push(
        error instanceof Error ? error.message : `${[...dirSegments, fileName].join('/')} 读取失败`,
      )
      return {}
    }
  }
  const reviewJson = await readAuxJsonSafe(['runs', '1-define'], 'review.json')
  const reviewScreens = isRecord(reviewJson.screens) ? reviewJson.screens : {}
  const devJson = await readAuxJsonSafe(['runs', '2-develop'], 'screens.json')
  const authoring = await readAuxJsonSafe(['runs', '3-cases'], 'authoring.json')
  const iterateState = await readAuxJsonSafe(['runs', '4-iterate'], 'screens.json')

  const screenTitles = new Map<string, string>()
  const screenDesigns = new Map<string, string>()
  const screenSpecDigests = new Map<string, string>()
  const screenDesignConfirmed = new Map<string, boolean>()

  // 计算 pendingAsks（与 product-scan / product-develop-service 保持一致：按 node.yaml 原始下标对齐 askLinks）
  const pendingAskIndices = new Set<number>()
  const rawAsks = Array.isArray(nodeData.asks) ? nodeData.asks : []
  const rawAskDecisions = isRecord(reviewJson.asks) ? reviewJson.asks : {}
  for (let i = 0; i < rawAsks.length; i += 1) {
    if (!rawAskDecisions[String(i)]) pendingAskIndices.add(i)
  }

  // 解析 2-develop jobs 以计算 developmentDone
  const rawJobs = isRecord(devJson.jobs) ? devJson.jobs : {}
  const sortedJobs = Object.entries(rawJobs)
    .filter((entry): entry is [string, JsonRecord] => isRecord(entry[1]))
    .sort(([, a], [, b]) => {
      const oa = typeof a.order === 'number' ? a.order : 0
      const ob = typeof b.order === 'number' ? b.order : 0
      return oa - ob
    })
  const latestJobByScreen = new Map<string, { jobId: string; job: JsonRecord; baseline: string }>()
  for (const [jid, job] of sortedJobs) {
    const screensMap = isRecord(job.screens) ? job.screens : {}
    for (const [sid, baseline] of Object.entries(screensMap)) {
      latestJobByScreen.set(sid, {
        jobId: jid,
        job,
        baseline: typeof baseline === 'string' ? baseline : '',
      })
    }
  }

  let confirmedScreensCount = 0
  let completedScreensCount = 0
  const revisionPayload: Record<string, [string, string, string | null]> = {}

  for (const sid of ownScreens) {
    const yamlText = await readRegularTextStrict(featureReal, ['screens'], `${sid}.yaml`)
    let title = sid
    if (yamlText !== null) {
      try {
        const spec = parseStrictYamlRecord(yamlText, `画面 ${sid}`)
        if (typeof spec.title === 'string' && spec.title.trim()) title = spec.title.trim()
        else if (typeof spec.name === 'string' && spec.name.trim()) title = spec.name.trim()
      } catch (error) {
        if (strictRead) throw error
        issues.push(`画面说明 screens/${sid}.yaml 格式有误`)
      }
      screenSpecDigests.set(sid, sha256Text(yamlText))
    }
    screenTitles.set(sid, title)

    const htmlText = await readRegularTextStrict(featureReal, ['mockups'], `${sid}.html`)
    const digest = yamlText !== null && htmlText !== null ? mockupDigest(htmlText) : ''
    screenDesigns.set(sid, digest)

    const hasAltB =
      (await fileExistsSafe(featureReal, ['screens'], `${sid}.b.yaml`)) ||
      (await fileExistsSafe(featureReal, ['mockups', 'b'], `${sid}.html`))
    const mark = isRecord(reviewScreens[sid]) ? reviewScreens[sid] : {}
    const markDigest = typeof mark.digest === 'string' ? mark.digest : ''
    const markConfirmation = typeof mark.confirmation === 'string' ? mark.confirmation : null
    const confirmed = Boolean(digest && markDigest === digest && !hasAltB)
    screenDesignConfirmed.set(sid, confirmed)
    if (confirmed) confirmedScreensCount += 1

    const latest = latestJobByScreen.get(sid)
    let devStatus = '未开始'
    const jobId = latest?.jobId ?? ''
    if (latest) {
      const rawStatus = typeof latest.job.status === 'string' ? latest.job.status : '未开始'
      const detail = typeof latest.job.detail === 'string' ? latest.job.detail : ''
      const topStatus =
        rawStatus === '需你定' &&
        !('canResumeDraft' in latest.job) &&
        detail.includes('命令执行失败')
          ? '执行失败'
          : rawStatus
      devStatus = topStatus
      if (DEV_DONE.has(devStatus)) {
        const outcomes = isRecord(latest.job.outcomes) ? latest.job.outcomes : {}
        if (typeof outcomes[sid] === 'string') devStatus = outcomes[sid]
      }
      if (DEV_DONE.has(devStatus)) {
        const jobSpecs = isRecord(latest.job.specs) ? latest.job.specs : {}
        const jobConfs = isRecord(latest.job.confirmations) ? latest.job.confirmations : {}
        const currentSpecDigest = screenSpecDigests.get(sid) ?? ''
        const specMismatch =
          typeof jobSpecs[sid] === 'string' && jobSpecs[sid] !== currentSpecDigest
        const confMismatch = typeof jobConfs[sid] === 'string' && jobConfs[sid] !== markConfirmation
        if (digest !== latest.baseline || !confirmed || specMismatch || confMismatch) {
          devStatus = '需重开发'
        }
      }
    }
    if (DEV_DONE.has(devStatus)) completedScreensCount += 1
    revisionPayload[sid] = [digest, jobId, markConfirmation]
  }

  const totalOwn = ownScreens.length
  const designDone =
    totalOwn > 0 && confirmedScreensCount === totalOwn && pendingAskIndices.size === 0
  const revision = fingerprint(revisionPayload)
  const verifiedRevision =
    typeof devJson.verifiedRevision === 'string' ? devJson.verifiedRevision : ''
  const developmentDone =
    designDone && completedScreensCount === totalOwn && verifiedRevision === revision

  // 读取 cases/index.yaml
  const indexText = await readRegularTextStrict(featureReal, ['cases'], 'index.yaml')
  let gaps: LoadedGap[] = []
  if (indexText !== null) {
    try {
      const indexData = parseStrictYamlRecord(indexText, 'cases/index.yaml')
      gaps = parseGapsFromIndex(indexData)
    } catch (error) {
      if (strictRead) throw error
      issues.push(error instanceof Error ? error.message : 'cases/index.yaml 格式损坏')
    }
  }

  // 读取 cases/<caseId>/case.yaml
  const cases: LoadedCase[] = []
  const caseDirs = await listSubdirsStrict(featureReal, ['cases'], strictRead)
  const seenCaseIds = new Set<string>()
  if (caseDirs) {
    for (const dirName of caseDirs) {
      if (dirName === 'materials') continue
      const yamlText = await readRegularTextStrict(featureReal, ['cases', dirName], 'case.yaml')
      if (yamlText === null) continue
      let raw: JsonRecord
      try {
        raw = parseStrictYamlRecord(yamlText, `cases/${dirName}/case.yaml`)
      } catch (error) {
        if (strictRead) throw error
        issues.push(error instanceof Error ? error.message : `cases/${dirName}/case.yaml 格式损坏`)
        continue
      }
      const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : dirName
      if (id !== dirName || seenCaseIds.has(id)) {
        const msg = `用例 ${dirName} 编号重复或与目录名不一致`
        if (strictRead) throw new Error(msg)
        issues.push(msg)
        continue
      }
      const screen = normalizeScreenKey(raw.screen)
      const type = typeof raw.type === 'string' ? raw.type.trim() : ''
      const verify = typeof raw.verify === 'string' ? raw.verify.trim() : ''
      const round =
        typeof raw.round === 'number' && (raw.round === 1 || raw.round === 2) ? raw.round : 1
      const name = typeof raw.name === 'string' ? raw.name.trim() : ''
      const given = typeof raw.given === 'string' ? raw.given.trim() : ''
      const when = typeof raw.when === 'string' ? raw.when.trim() : ''
      const then = typeof raw.then === 'string' ? raw.then.trim() : ''
      if (!SITUATION_SET.has(type)) {
        const msg = `用例 ${id} 的情况分类无效：${type || '空'}`
        if (strictRead) throw new Error(msg)
        issues.push(msg)
        continue
      }
      seenCaseIds.add(id)
      cases.push({
        id,
        screen,
        type: type as ProductCaseSituation,
        round,
        verify: (VERIFY_SET.has(verify) ? verify : '机器') as ProductCaseVerify,
        name: name || id,
        given,
        when,
        then,
        materials: normalizeMaterials(raw.materials),
        raw,
      })
    }
  }

  // 解析 authoring 元数据
  const authorStatus = typeof authoring.status === 'string' ? authoring.status : undefined
  const authorMessage = typeof authoring.message === 'string' ? authoring.message : undefined
  const authorRuns = typeof authoring.runs === 'number' && authoring.runs >= 0 ? authoring.runs : 0
  const authorRound =
    typeof authoring.round === 'number' && authoring.round >= 0 ? authoring.round : 0
  const authorTargets = Array.isArray(authoring.targets)
    ? authoring.targets.filter((t): t is string => typeof t === 'string')
    : []
  const authorReviews = isRecord(authoring.reviews) ? authoring.reviews : {}
  const authorOpinions = isRecord(authoring.opinions) ? authoring.opinions : {}
  const authorRequestedCells = isRecord(authoring.requestedCells) ? authoring.requestedCells : {}
  const authorSeen = isRecord(authoring.seen) ? authoring.seen : {}
  const authorItems = isRecord(authoring.items) ? authoring.items : {}
  const authorBlocking = isRecord(authoring.blocking) ? authoring.blocking : {}
  const retainedScreens = Array.isArray(authoring.retainedScreens)
    ? authoring.retainedScreens.filter((s): s is string => typeof s === 'string')
    : []
  const rawQuestions = Array.isArray(authoring.questions) ? authoring.questions : []
  const questions = rawQuestions
    .filter((q): q is JsonRecord => isRecord(q) && typeof q.id === 'string')
    .map((q) => ({
      id: String(q.id),
      screen: normalizeScreenKey(q.screen),
      ...(typeof q.targetScreen === 'string' && q.targetScreen.trim()
        ? { targetScreen: q.targetScreen.trim() }
        : {}),
      type: typeof q.type === 'string' ? q.type : '',
      text: typeof q.text === 'string' ? q.text : '',
      options: Array.isArray(q.options)
        ? q.options.filter((o): o is string => typeof o === 'string')
        : [],
    }))

  const rawHistory = Array.isArray(authoring.history) ? authoring.history : []
  const history = rawHistory
    .filter((h): h is JsonRecord => isRecord(h) && typeof h.summary === 'string')
    .slice(-10)
    .reverse()
    .map((h) => ({
      ...(typeof h.run === 'number' ? { run: h.run } : {}),
      ...(typeof h.round === 'number' ? { round: h.round } : {}),
      ...(typeof h.passed === 'boolean' ? { passed: h.passed } : {}),
      summary: String(h.summary),
      ...(typeof h.detail === 'string' && h.detail.trim()
        ? { detail: h.detail.trim().slice(0, 320) }
        : {}),
    }))

  // 按画面构建 blocks（与 Python iteration_workflow.py case_blocks 对齐）
  const groups = new Map<string, LoadedCase[]>()
  for (const sid of ownScreens) groups.set(sid, [])
  for (const c of cases) {
    if (refs.has(c.screen)) continue
    const list = groups.get(c.screen)
    if (list) list.push(c)
    else groups.set(c.screen, [c])
  }
  const hasUnassignedGap = gaps.some((g) => g.screen === PRODUCT_CASE_UNASSIGNED)
  if (hasUnassignedGap || retainedScreens.includes(PRODUCT_CASE_UNASSIGNED)) {
    if (!groups.has(PRODUCT_CASE_UNASSIGNED)) groups.set(PRODUCT_CASE_UNASSIGNED, [])
  }

  const confirmedMarks = isRecord(iterateState.confirmed) ? iterateState.confirmed : {}
  const blocks: ProductCaseBlock[] = []
  const blockMap = new Map<string, ProductCaseBlock>()

  for (const [sid, blockCases] of groups.entries()) {
    const gapsForBlock: Record<string, string> = {}
    for (const g of gaps) {
      if (g.screen === sid) gapsForBlock[g.type] = g.reason
    }
    const design = screenDesigns.get(sid) ?? ''
    const digest = fingerprint([design, blockCases.map((c) => caseDigest(c.raw)), gapsForBlock])

    const cells: ProductCaseCell[] = PRODUCT_CASE_SITUATIONS.map((situation) => {
      const count = blockCases.filter((c) => c.type === situation).length
      const gap = gapsForBlock[situation] ?? ''
      const hasQuestion = questions.some(
        (q) => (q.targetScreen ?? q.screen) === sid && q.type === situation,
      )
      const cellMeta = isRecord(authorItems[`${sid}:${situation}`])
        ? (authorItems[`${sid}:${situation}`] as JsonRecord)
        : null
      const state: ProductCaseCell['state'] = hasQuestion
        ? 'question'
        : count > 0
          ? 'covered'
          : gap.trim()
            ? 'na'
            : 'missing'
      return {
        situation,
        count,
        gap,
        ...(cellMeta && typeof cellMeta.reason === 'string' && cellMeta.reason.trim()
          ? { gapAuthorReason: cellMeta.reason.trim() }
          : {}),
        ...(cellMeta && typeof cellMeta.note === 'string' && cellMeta.note.trim()
          ? { gapReviewNote: cellMeta.note.trim() }
          : {}),
        hasQuestion,
        state,
      }
    })

    const missing = cells.filter((c) => c.count === 0 && !c.gap.trim()).length
    const naCount = cells.filter((c) => c.count === 0 && Boolean(c.gap.trim())).length
    const checked = isRecord(authorReviews[sid]) ? (authorReviews[sid] as JsonRecord) : null
    const checkedDesign = checked && typeof checked.design === 'string' ? checked.design : ''
    const checkedDigest = checked && typeof checked.digest === 'string' ? checked.digest : ''
    const changed = Boolean(checkedDesign && design && checkedDesign !== design)
    const reviewStatus: ProductCaseBlock['reviewStatus'] = checkedDigest
      ? checkedDigest === digest && !changed
        ? 'checked'
        : 'stale'
      : 'unreviewed'

    const pendingOpinion = blockCases.some((c) => {
      const opinionVal = authorOpinions[c.id]
      return typeof opinionVal === 'string' && opinionVal.trim().length > 0
    })
    const requested = Object.keys(authorRequestedCells).some((key) => key.startsWith(`${sid}:`))
    const hasBlockQuestion = questions.some((q) => q.screen === sid || q.targetScreen === sid)
    const taskStatus = authorTargets.includes(sid) ? authorStatus : undefined
    const busy = Boolean(taskStatus && ACTIVE_AUTHOR_STATUS.has(taskStatus))

    const designConfirmed =
      sid === PRODUCT_CASE_UNASSIGNED ? designDone : (screenDesignConfirmed.get(sid) ?? false)

    const confirmReason = !designConfirmed
      ? '需先确认第 1 站设计定稿'
      : changed
        ? '设计已改 · 待同步'
        : taskStatus === '执行失败' || taskStatus === '已停止'
          ? `用例任务${taskStatus}`
          : taskStatus === '要你看'
            ? '请查看检查意见'
            : pendingOpinion
              ? '用户意见待修改'
              : hasBlockQuestion
                ? '需你定'
                : requested
                  ? '按意见补写中'
                  : busy
                    ? '等待用例任务完成'
                    : missing > 0
                      ? `覆盖表还有 ${missing} 格缺用例`
                      : ''

    const mark = isRecord(confirmedMarks[sid]) ? (confirmedMarks[sid] as JsonRecord) : null
    const markDigest = mark && typeof mark.digest === 'string' ? mark.digest : ''
    const markConfirmation =
      mark && typeof mark.confirmation === 'string' ? mark.confirmation : undefined
    const confirmed = Boolean(!confirmReason && markDigest === digest)

    const block: ProductCaseBlock = {
      screenId: sid,
      title:
        sid === PRODUCT_CASE_UNASSIGNED ? '未归属画面（跨画面）' : (screenTitles.get(sid) ?? sid),
      isUnassigned: sid === PRODUCT_CASE_UNASSIGNED,
      digest,
      designDigest: design,
      designConfirmed,
      cells,
      caseIds: blockCases.map((c) => c.id),
      missing,
      naCount,
      confirmed,
      changed,
      reviewStatus,
      confirmReason,
      ...(confirmed && markConfirmation ? { confirmationId: markConfirmation } : {}),
    }
    blocks.push(block)
    blockMap.set(sid, block)
  }

  // 构建用例明细列表
  const caseItems: ProductCaseItem[] = cases
    .filter((c) => !refs.has(c.screen))
    .map((c) => {
      const meta = isRecord(authorItems[c.id]) ? (authorItems[c.id] as JsonRecord) : null
      const rawOpinion = authorOpinions[c.id]
      const opinion =
        typeof rawOpinion === 'string' && rawOpinion.trim() ? rawOpinion.trim() : undefined
      const rawBlocking = authorBlocking[c.id]
      const blockingNote =
        typeof rawBlocking === 'string' && rawBlocking.trim() ? rawBlocking.trim() : undefined
      const hasQuestion = questions.some(
        (q) => (q.targetScreen ?? q.screen) === c.screen && q.type === c.type,
      )
      const block = blockMap.get(c.screen)
      const reviewNote =
        meta && typeof meta.note === 'string' && meta.note.trim() ? meta.note.trim() : undefined
      const status: ProductCaseItem['status'] = opinion
        ? '待修改'
        : hasQuestion
          ? '需你定'
          : blockingNote
            ? '必须改'
            : block?.changed
              ? '待同步'
              : reviewNote
                ? '通过'
                : '待检查'
      return {
        id: c.id,
        screen: c.screen,
        type: c.type,
        round: c.round,
        verify: c.verify,
        name: c.name,
        given: c.given,
        when: c.when,
        then: c.then,
        ...(c.materials ? { materials: c.materials } : {}),
        seen: Boolean(authorSeen[c.id]),
        ...(opinion ? { opinion } : {}),
        ...(meta && typeof meta.reason === 'string' && meta.reason.trim()
          ? { authorReason: meta.reason.trim() }
          : {}),
        ...(reviewNote ? { reviewNote } : {}),
        ...(meta && typeof meta.source === 'string' && meta.source.trim()
          ? { sourceQuote: meta.source.trim() }
          : {}),
        ...(meta && typeof meta.sourceScreen === 'string' && meta.sourceScreen.trim()
          ? { sourceScreen: meta.sourceScreen.trim() }
          : {}),
        ...(blockingNote ? { blockingNote } : {}),
        status,
      }
    })

  const totalCases = caseItems.length
  const totalBlocks = blocks.length
  const totalCells = totalBlocks * PRODUCT_CASE_SITUATIONS.length
  const coveredCells = blocks.reduce((sum, b) => sum + b.cells.filter((c) => c.count > 0).length, 0)
  const naCells = blocks.reduce((sum, b) => sum + b.naCount, 0)
  const missingCells = blocks.reduce((sum, b) => sum + b.missing, 0)
  const confirmedBlocks = blocks.filter((b) => b.confirmed).length
  const allCasesConfirmed = totalCases > 0 && totalBlocks > 0 && confirmedBlocks === totalBlocks
  const stationPassed = developmentDone && allCasesConfirmed

  const firstBlocker = blocks.find((b) => b.confirmReason)?.confirmReason ?? ''
  let confirmAllReason = ''
  if (totalBlocks === 0) confirmAllReason = '本功能还没有登记画面'
  else if (totalCases === 0) confirmAllReason = '至少需要编写 1 条用例才能确认'
  else if (firstBlocker) confirmAllReason = firstBlocker
  const canConfirmAll = !confirmAllReason && !allCasesConfirmed

  const snapshot: ProductCasesSnapshot = {
    featurePath,
    featureId,
    featureName,
    situations: [...PRODUCT_CASE_SITUATIONS],
    blocks,
    cases: caseItems,
    totalCases,
    totalCells,
    coveredCells,
    naCells,
    missingCells,
    confirmedBlocks,
    totalBlocks,
    designDone,
    developmentDone,
    allCasesConfirmed,
    stationPassed,
    canConfirmAll,
    confirmAllReason,
    ...(authorStatus ? { authoringStatus: authorStatus } : {}),
    ...(authorMessage ? { authoringMessage: authorMessage } : {}),
    authoringRuns: authorRuns,
    authoringRound: authorRound,
    questions,
    history,
    issues,
  }

  return {
    featureReal,
    featureId,
    featureName,
    ownScreens,
    screenTitles,
    screenDesigns,
    screenDesignConfirmed,
    refs,
    designDone,
    developmentDone,
    cases,
    gaps,
    authoring,
    iterateState,
    blocks,
    caseItems,
    snapshot,
  }
}

async function writeCasesIndexYaml(
  featureReal: string,
  featureId: string,
  gaps: LoadedGap[],
  assertCurrent?: () => void,
): Promise<void> {
  const existing = await readRegularTextStrict(featureReal, ['cases'], 'index.yaml')
  const serializedGaps = gaps.map((g) => ({
    screen: g.screen === PRODUCT_CASE_UNASSIGNED ? null : g.screen,
    type: g.type,
    reason: g.reason,
  }))
  let doc: Document
  if (existing !== null) {
    doc = parseDocument(existing)
    if (doc.errors.length > 0 || !isRecord(doc.toJS({ maxAliasCount: 20 }))) {
      throw new Error('cases/index.yaml 格式损坏，无法安全更新')
    }
    if (!doc.has('feature')) doc.set('feature', featureId)
    doc.set('gaps', serializedGaps)
  } else {
    doc = new Document({
      feature: featureId,
      gaps: serializedGaps,
    })
  }
  const output = doc.toString({ lineWidth: 0 })
  await writeAtomicSafe(
    featureReal,
    ['cases'],
    'index.yaml',
    output.endsWith('\n') ? output : `${output}\n`,
    assertCurrent,
  )
}

async function allocateNextCaseId(
  featureReal: string,
  featureId: string,
  authoring: JsonRecord,
): Promise<string> {
  const usedNames = new Set<string>()
  const activeNames = await listEntryNamesSafe(featureReal, ['cases'])
  const removedNames = await listEntryNamesSafe(featureReal, ['runs', '3-cases', 'removed'])
  for (const name of activeNames) usedNames.add(name)
  for (const name of removedNames) usedNames.add(name)
  if (Array.isArray(authoring.deleted)) {
    for (const item of authoring.deleted) {
      if (typeof item === 'string' && item.trim()) usedNames.add(item.trim())
    }
  }
  const safePrefix = featureId.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'case'
  const prefix = `${safePrefix}-`
  let maxNum = 0
  for (const name of usedNames) {
    if (!name.startsWith(prefix)) continue
    const suffix = name.slice(prefix.length)
    if (/^\d+$/.test(suffix)) {
      const n = Number.parseInt(suffix, 10)
      if (Number.isFinite(n) && n > maxNum) maxNum = n
    }
  }
  let candidateNum = maxNum + 1
  for (let tries = 0; tries < 1000; tries += 1) {
    const candidate = `${prefix}${String(candidateNum).padStart(2, '0')}`
    if (!usedNames.has(candidate)) {
      assertSafeCaseId(candidate)
      return candidate
    }
    candidateNum += 1
  }
  throw new Error('无法分配新的用例编号')
}

async function clearStaleIterateConfirmation(
  featureReal: string,
  iterateState: JsonRecord,
  screenId: string,
  assertCurrent?: () => void,
): Promise<void> {
  const rawConfirmed = isRecord(iterateState.confirmed) ? iterateState.confirmed : null
  const hasBlockConfirm = Boolean(rawConfirmed && screenId in rawConfirmed)
  const hasFinal = 'final' in iterateState
  if (!hasBlockConfirm && !hasFinal) return
  const nextIterate: JsonRecord = { ...iterateState }
  if (rawConfirmed && hasBlockConfirm) {
    const nextConfirmed = { ...rawConfirmed }
    delete nextConfirmed[screenId]
    nextIterate.confirmed = nextConfirmed
  }
  delete nextIterate.final
  await writeAtomicJsonSafe(
    featureReal,
    ['runs', '4-iterate'],
    'screens.json',
    nextIterate,
    assertCurrent,
  )
}

function buildAuthoringPrompt(
  state: InternalCasesState,
  featurePath: string,
  action: Extract<ProductCasesAction, { action: 'author' }>,
  targetCells: Array<{ screenId: string; title: string; situations: ProductCaseSituation[] }>,
): string {
  const lines: string[] = [
    `请为 App 开发功能「${state.featureName}」（${state.featureId}）执行 ③ 写用例任务。`,
    `- 功能目录：\`${featurePath}\``,
    `- 用例索引：\`${featurePath}/cases/index.yaml\`（记录不适用格 \`gaps\`）`,
    `- 用例文件：\`${featurePath}/cases/<caseId>/case.yaml\`（字段：\`id\`、\`screen\`、\`type\`、\`round\`、\`verify\`、\`name\`、\`given\`、\`when\`、\`then\`、可选 \`materials\`、\`script: null\`）`,
    `- 编号规则：目录名与 \`id\` 一致，沿用 \`${state.featureId}-NN\` 递增编号，不得复用 \`runs/3-cases/removed/\` 中已删编号。`,
  ]
  const modeLabel: Record<typeof action.mode, string> = {
    missing: '补齐覆盖表缺格',
    write: '按第 1 站定稿生成/补全全部用例',
    screen: '按定稿重补指定画面用例',
    cell: '补写指定覆盖格用例',
    opinion: '按用户修改意见改写指定用例',
    sync: '设计已变更，同步更新受影响画面用例',
  }
  lines.push(`- 本次模式：${modeLabel[action.mode]}`)
  if (action.caseId) {
    const targetCase = state.caseItems.find((c) => c.id === action.caseId)
    lines.push(
      `- 目标用例：\`${action.caseId}\`${targetCase ? `（${targetCase.name} · ${targetCase.screen} × ${targetCase.type}）` : ''}`,
    )
  }
  if (targetCells.length > 0) {
    lines.push('- 目标覆盖范围：')
    for (const item of targetCells) {
      const specRef =
        item.screenId === PRODUCT_CASE_UNASSIGNED
          ? '跨画面（screen: null）'
          : `\`${featurePath}/screens/${item.screenId}.yaml\` 与 \`${featurePath}/mockups/${item.screenId}.html\``
      lines.push(
        `  - ${item.title}（${item.screenId}，参考 ${specRef}）：${item.situations.join('、')}`,
      )
    }
  }
  if (action.note?.trim()) {
    lines.push(`- 补充说明 / 修改意见：${action.note.trim()}`)
  }
  if (action.mode === 'opinion' && action.caseId) {
    lines.push(
      `- 状态同步：改完 \`${action.caseId}\` 后，请从 \`${featurePath}/runs/3-cases/authoring.json\` 的 \`opinions\` 中移除 \`${action.caseId}\`（或在 Studio 中重新编辑保存）。`,
    )
  } else if (action.mode === 'sync') {
    lines.push(
      `- 状态同步：按最新定稿同步完用例后，请同步更新 \`${featurePath}/runs/3-cases/authoring.json\` 中对应画面的 \`reviews\` 记录。`,
    )
  }
  lines.push(
    '- 覆盖要求：对每个目标格，要么在 `cases/<caseId>/case.yaml` 写入清晰可验证的用例，要么在 `cases/index.yaml` 的 `gaps` 中给出明确的不适用理由；不要修改第 1 站定稿文件，完成后我会在 Studio 中核对覆盖表并确认。',
  )
  return lines.join('\n')
}

export async function readProductCases(
  input: ProductCasesReadInput,
  options?: { strictRead?: boolean },
): Promise<ProductCasesSnapshot> {
  const loaded = await loadFeatureCasesState(
    input.workspacePath,
    input.featurePath,
    options?.strictRead ?? false,
  )
  return loaded.snapshot
}

export async function executeProductCasesAction(
  input: ProductCasesAction,
  options: ProductCasesActionOptions = {},
): Promise<ProductCasesResult> {
  const { assertCurrent } = options
  assertCurrent?.()
  const { productReal, featureReal } = await resolveVerifiedFeatureDir(
    input.workspacePath,
    input.featurePath,
  )

  return withProductFeatureLock(productReal, featureReal, async () => {
    assertCurrent?.()
    const state = await loadFeatureCasesState(input.workspacePath, input.featurePath, true)
    const blockById = new Map(state.blocks.map((b) => [b.screenId, b]))

    const requireBlock = (screenId: string, expectedDigest?: string): ProductCaseBlock => {
      assertSafeTargetScreenId(screenId)
      const block = blockById.get(screenId)
      if (!block) throw new Error(`未找到画面块：${screenId}`)
      if (expectedDigest !== undefined && block.digest !== expectedDigest) {
        throw new Error('画面用例已变动，请刷新后再试')
      }
      return block
    }

    if (input.action === 'setGap') {
      const reason = input.reason.trim()
      if (!reason) throw new Error('请填写不适用理由')
      const block = requireBlock(input.screenId, input.expectedDigest)
      const cell = block.cells.find((c) => c.situation === input.situation)
      if (!cell) throw new Error('覆盖分类无效')
      if (cell.count > 0) {
        throw new Error('该格已有用例，请先删除用例再标为不适用')
      }
      const nextGaps = state.gaps.filter(
        (g) => !(g.screen === input.screenId && g.type === input.situation),
      )
      nextGaps.push({ screen: input.screenId, type: input.situation, reason })
      await writeCasesIndexYaml(featureReal, state.featureId, nextGaps, assertCurrent)
      await clearStaleIterateConfirmation(
        featureReal,
        state.iterateState,
        input.screenId,
        assertCurrent,
      )
      return {
        ok: true,
        action: 'setGap',
        featurePath: input.featurePath,
        screenId: input.screenId,
        message: `已将「${block.title} × ${input.situation}」标为不适用`,
      }
    }

    if (input.action === 'clearGap') {
      const block = requireBlock(input.screenId, input.expectedDigest)
      const nextGaps = state.gaps.filter(
        (g) => !(g.screen === input.screenId && g.type === input.situation),
      )
      if (nextGaps.length === state.gaps.length) {
        throw new Error('该格当前未标记不适用')
      }
      await writeCasesIndexYaml(featureReal, state.featureId, nextGaps, assertCurrent)
      await clearStaleIterateConfirmation(
        featureReal,
        state.iterateState,
        input.screenId,
        assertCurrent,
      )
      return {
        ok: true,
        action: 'clearGap',
        featurePath: input.featurePath,
        screenId: input.screenId,
        message: `已取消「${block.title} × ${input.situation}」的不适用标记，现为缺格`,
      }
    }

    if (input.action === 'saveCase') {
      assertSafeTargetScreenId(input.screenId)
      if (
        input.screenId !== PRODUCT_CASE_UNASSIGNED &&
        !state.ownScreens.includes(input.screenId)
      ) {
        throw new Error(`画面 ${input.screenId} 未在本功能登记`)
      }
      const existingBlock = blockById.get(input.screenId)
      if (existingBlock) {
        if (existingBlock.digest !== input.expectedDigest) {
          throw new Error('画面用例已变动，请刷新后再试')
        }
      } else if (input.screenId !== PRODUCT_CASE_UNASSIGNED) {
        throw new Error(`未找到画面块：${input.screenId}`)
      }

      const name = input.name.trim()
      const given = input.given.trim()
      const when = input.when.trim()
      const thenText = input.then.trim()
      if (!name || !given || !when || !thenText) {
        throw new Error('用例名称、前提、操作与预期结果均不能为空')
      }
      const materials = input.materials?.map((m) => m.trim()).filter((m) => m.length > 0)

      let caseId: string
      let isEdit = false
      let existingRawYaml: string | null = null
      if (input.caseId) {
        assertSafeCaseId(input.caseId)
        const existingCase = state.cases.find((c) => c.id === input.caseId)
        if (!existingCase) throw new Error(`未找到用例：${input.caseId}`)
        // 如果修改时跨画面移动，也需要校验原画面块的摘要防止并发覆盖
        if (existingCase.screen !== input.screenId) {
          throw new Error('暂不支持编辑时跨画面移动用例，请在目标画面新建并删除旧用例')
        }
        caseId = input.caseId
        isEdit = true
        existingRawYaml = await readRegularTextStrict(featureReal, ['cases', caseId], 'case.yaml')
      } else {
        caseId = await allocateNextCaseId(featureReal, state.featureId, state.authoring)
      }

      const screenYamlVal = input.screenId === PRODUCT_CASE_UNASSIGNED ? null : input.screenId
      let doc: Document
      if (existingRawYaml !== null) {
        doc = parseDocument(existingRawYaml)
        if (doc.errors.length > 0 || !isRecord(doc.toJS({ maxAliasCount: 20 }))) {
          throw new Error(`用例文件 cases/${caseId}/case.yaml 格式损坏`)
        }
        doc.set('id', caseId)
        doc.set('screen', screenYamlVal)
        doc.set('type', input.situation)
        doc.set('round', input.round)
        doc.set('verify', input.verify)
        doc.set('name', name)
        doc.set('given', given)
        doc.set('when', when)
        doc.set('then', thenText)
        if (materials && materials.length > 0) doc.set('materials', materials)
        else doc.delete('materials')
      } else {
        const record: Record<string, unknown> = {
          id: caseId,
          screen: screenYamlVal,
          type: input.situation,
          round: input.round,
          verify: input.verify,
          name,
          given,
          when,
          then: thenText,
        }
        if (materials && materials.length > 0) record.materials = materials
        record.script = null
        doc = new Document(record)
      }

      const yamlOut = doc.toString({ lineWidth: 0 })
      await writeAtomicSafe(
        featureReal,
        ['cases', caseId],
        'case.yaml',
        yamlOut.endsWith('\n') ? yamlOut : `${yamlOut}\n`,
        assertCurrent,
      )

      // 若目标格原本标为不适用，有新用例后自动移除该不适用项
      const nextGaps = state.gaps.filter(
        (g) => !(g.screen === input.screenId && g.type === input.situation),
      )
      if (nextGaps.length !== state.gaps.length) {
        await writeCasesIndexYaml(featureReal, state.featureId, nextGaps, assertCurrent)
      }

      // 若编辑/保存了带待修改意见、必须改标记或补写请求的用例，同步清理这些阻塞项
      let authoringDirty = false
      const nextAuthoring: JsonRecord = { ...state.authoring }
      if (isEdit && isRecord(nextAuthoring.opinions) && caseId in nextAuthoring.opinions) {
        const opinions = { ...nextAuthoring.opinions }
        delete opinions[caseId]
        nextAuthoring.opinions = opinions
        authoringDirty = true
      }
      if (isEdit && isRecord(nextAuthoring.blocking) && caseId in nextAuthoring.blocking) {
        const blocking = { ...nextAuthoring.blocking }
        delete blocking[caseId]
        nextAuthoring.blocking = blocking
        authoringDirty = true
      }
      const cellKey = `${input.screenId}:${input.situation}`
      if (isRecord(nextAuthoring.requestedCells) && cellKey in nextAuthoring.requestedCells) {
        const requestedCells = { ...nextAuthoring.requestedCells }
        delete requestedCells[cellKey]
        nextAuthoring.requestedCells = requestedCells
        authoringDirty = true
      }
      if (authoringDirty) {
        await writeAtomicJsonSafe(
          featureReal,
          ['runs', '3-cases'],
          'authoring.json',
          nextAuthoring,
          assertCurrent,
        )
      }

      // 用例变更会使对应画面的旧确认与最终签收失效，同步清理 runs/4-iterate/screens.json
      await clearStaleIterateConfirmation(
        featureReal,
        state.iterateState,
        input.screenId,
        assertCurrent,
      )

      return {
        ok: true,
        action: 'saveCase',
        featurePath: input.featurePath,
        caseId,
        screenId: input.screenId,
        message: isEdit ? `已保存用例 ${caseId}` : `已新建用例 ${caseId}`,
      }
    }

    if (input.action === 'deleteCase') {
      assertSafeCaseId(input.caseId)
      const block = requireBlock(input.screenId, input.expectedDigest)
      const target = state.cases.find((c) => c.id === input.caseId && c.screen === input.screenId)
      if (!target) throw new Error(`未找到用例：${input.caseId}`)

      const cell = block.cells.find((c) => c.situation === target.type)
      const isLastInCell = (cell?.count ?? 0) === 1
      if (isLastInCell) {
        if (input.emptyMode !== 'later' && input.emptyMode !== 'gap') {
          throw new Error('删完该格将变空，请先选择标为不适用或先空着稍后补写')
        }
        if (input.emptyMode === 'gap' && !input.gapReason?.trim()) {
          throw new Error('标为不适用时请填写不适用理由')
        }
      } else if (input.emptyMode !== 'keep') {
        throw new Error('该格仍有其他用例，无需填写空置处理方式')
      }

      const casesDirReal = await resolveSafeSubdir(featureReal, ['cases'], false)
      if (!casesDirReal) throw new Error('缺少 cases/ 目录')
      const caseDir = join(casesDirReal, input.caseId)
      const caseDirStat = await lstat(caseDir).catch(() => null)
      if (!caseDirStat || caseDirStat.isSymbolicLink() || !caseDirStat.isDirectory()) {
        throw new Error(`用例目录 cases/${input.caseId} 不存在或包含符号链接`)
      }

      assertCurrent?.()
      const removedRootReal = await resolveSafeSubdir(
        featureReal,
        ['runs', '3-cases', 'removed'],
        true,
      )
      if (!removedRootReal) throw new Error('无法准备已删用例归档目录')
      const archiveDir = join(removedRootReal, input.caseId)
      const archiveExists = await lstat(archiveDir)
        .then(() => true)
        .catch((err) => {
          if (isEnoent(err)) return false
          throw err
        })
      if (archiveExists) {
        throw new Error(`编号 ${input.caseId} 已有删除归档记录，已拒绝覆盖`)
      }

      const originalIndexText =
        isLastInCell && input.emptyMode === 'gap'
          ? await readRegularTextStrict(featureReal, ['cases'], 'index.yaml')
          : undefined
      let indexUpdated = false

      assertCurrent?.()
      await rename(caseDir, archiveDir)
      try {
        if (isLastInCell && input.emptyMode === 'gap' && input.gapReason?.trim()) {
          const nextGaps = state.gaps.filter(
            (g) => !(g.screen === input.screenId && g.type === target.type),
          )
          nextGaps.push({
            screen: input.screenId,
            type: target.type,
            reason: input.gapReason.trim(),
          })
          await writeCasesIndexYaml(featureReal, state.featureId, nextGaps, assertCurrent)
          indexUpdated = true
        }

        const nextAuthoring: JsonRecord = { ...state.authoring }
        const deleted = Array.isArray(nextAuthoring.deleted)
          ? [...nextAuthoring.deleted.filter((v): v is string => typeof v === 'string')]
          : []
        if (!deleted.includes(input.caseId)) deleted.push(input.caseId)
        nextAuthoring.deleted = deleted
        if (input.screenId === PRODUCT_CASE_UNASSIGNED) {
          const remainingUnassignedCases = state.cases.filter(
            (c) => c.screen === PRODUCT_CASE_UNASSIGNED && c.id !== input.caseId,
          ).length
          const remainingUnassignedGaps =
            state.gaps.filter((g) => g.screen === PRODUCT_CASE_UNASSIGNED).length +
            (isLastInCell && input.emptyMode === 'gap' ? 1 : 0)
          const retained = Array.isArray(nextAuthoring.retainedScreens)
            ? [...nextAuthoring.retainedScreens.filter((v): v is string => typeof v === 'string')]
            : []
          if (remainingUnassignedCases > 0 || remainingUnassignedGaps > 0) {
            if (!retained.includes(PRODUCT_CASE_UNASSIGNED)) retained.push(PRODUCT_CASE_UNASSIGNED)
            nextAuthoring.retainedScreens = retained
          } else {
            nextAuthoring.retainedScreens = retained.filter((s) => s !== PRODUCT_CASE_UNASSIGNED)
          }
        }
        for (const field of ['opinions', 'items', 'seen', 'blocking'] as const) {
          if (isRecord(nextAuthoring[field])) {
            const copy = { ...(nextAuthoring[field] as JsonRecord) }
            delete copy[input.caseId]
            nextAuthoring[field] = copy
          }
        }
        await writeAtomicJsonSafe(
          featureReal,
          ['runs', '3-cases'],
          'authoring.json',
          nextAuthoring,
          assertCurrent,
        )
        await clearStaleIterateConfirmation(
          featureReal,
          state.iterateState,
          input.screenId,
          assertCurrent,
        )
      } catch (error) {
        if (indexUpdated) {
          if (originalIndexText !== null && originalIndexText !== undefined) {
            await writeAtomicSafe(featureReal, ['cases'], 'index.yaml', originalIndexText).catch(
              () => {},
            )
          } else {
            await unlinkSafe(featureReal, ['cases'], 'index.yaml').catch(() => {})
          }
        }
        await rename(archiveDir, caseDir).catch(() => {})
        throw error
      }

      const archivedRel = `${input.featurePath}/runs/3-cases/removed/${input.caseId}`
      return {
        ok: true,
        action: 'deleteCase',
        featurePath: input.featurePath,
        caseId: input.caseId,
        screenId: input.screenId,
        archivedPath: archivedRel,
        message: `已删除并归档用例 ${input.caseId}`,
      }
    }

    if (input.action === 'toggleSeen') {
      assertSafeCaseId(input.caseId)
      requireBlock(input.screenId, input.expectedDigest)
      const target = state.cases.find((c) => c.id === input.caseId && c.screen === input.screenId)
      if (!target) throw new Error(`未找到用例：${input.caseId}`)

      const seen = isRecord(state.authoring.seen) ? { ...state.authoring.seen } : {}
      const nowSeen = !seen[input.caseId]
      if (nowSeen) seen[input.caseId] = true
      else delete seen[input.caseId]

      await writeAtomicJsonSafe(
        featureReal,
        ['runs', '3-cases'],
        'authoring.json',
        { ...state.authoring, seen },
        assertCurrent,
      )
      return {
        ok: true,
        action: 'toggleSeen',
        featurePath: input.featurePath,
        caseId: input.caseId,
        screenId: input.screenId,
        message: nowSeen ? `已标记看过 ${input.caseId}` : `已取消看过标记 ${input.caseId}`,
      }
    }

    if (input.action === 'author') {
      const targetCells: Array<{
        screenId: string
        title: string
        situations: ProductCaseSituation[]
      }> = []
      const targetsMap: Record<string, ProductCaseSituation[]> = {}

      if (input.mode === 'missing') {
        for (const block of state.blocks) {
          const missingSituations = block.cells
            .filter((c) => c.count === 0 && !c.gap.trim())
            .map((c) => c.situation)
          if (missingSituations.length > 0) {
            targetsMap[block.screenId] = missingSituations
            targetCells.push({
              screenId: block.screenId,
              title: block.title,
              situations: missingSituations,
            })
          }
        }
        if (targetCells.length === 0) throw new Error('当前覆盖表已无缺格')
      } else if (input.mode === 'sync') {
        for (const block of state.blocks) {
          if (!block.changed) continue
          targetsMap[block.screenId] = [...PRODUCT_CASE_SITUATIONS]
          targetCells.push({
            screenId: block.screenId,
            title: block.title,
            situations: [...PRODUCT_CASE_SITUATIONS],
          })
        }
        if (targetCells.length === 0) throw new Error('当前没有设计已改待同步的画面')
      } else if (input.mode === 'write') {
        for (const block of state.blocks) {
          targetsMap[block.screenId] = [...PRODUCT_CASE_SITUATIONS]
          targetCells.push({
            screenId: block.screenId,
            title: block.title,
            situations: [...PRODUCT_CASE_SITUATIONS],
          })
        }
        if (targetCells.length === 0) throw new Error('本功能还没有登记画面')
      } else if (input.mode === 'screen') {
        if (!input.screenId) throw new Error('请指定要补写的画面')
        const block = requireBlock(input.screenId, input.expectedDigest)
        targetsMap[block.screenId] = [...PRODUCT_CASE_SITUATIONS]
        targetCells.push({
          screenId: block.screenId,
          title: block.title,
          situations: [...PRODUCT_CASE_SITUATIONS],
        })
      } else if (input.mode === 'cell') {
        if (!input.screenId || !input.situation) throw new Error('请指定要补写的画面和情况')
        const block = requireBlock(input.screenId, input.expectedDigest)
        targetsMap[block.screenId] = [input.situation]
        targetCells.push({
          screenId: block.screenId,
          title: block.title,
          situations: [input.situation],
        })
      } else if (input.mode === 'opinion') {
        if (!input.screenId || !input.caseId || !input.note?.trim()) {
          throw new Error('请填写要修改的用例与具体意见')
        }
        assertSafeCaseId(input.caseId)
        const block = requireBlock(input.screenId, input.expectedDigest)
        const targetCase = state.cases.find(
          (c) => c.id === input.caseId && c.screen === input.screenId,
        )
        if (!targetCase) throw new Error(`未找到用例：${input.caseId}`)
        targetsMap[block.screenId] = [targetCase.type]
        targetCells.push({
          screenId: block.screenId,
          title: block.title,
          situations: [targetCase.type],
        })
      }

      const requestedIds = Object.keys(targetsMap)
      const prevTargets = Array.isArray(state.authoring.targets)
        ? state.authoring.targets.filter((t): t is string => typeof t === 'string')
        : []
      const prevStatus = typeof state.authoring.status === 'string' ? state.authoring.status : ''
      const blockingPrevStatus =
        prevStatus === '执行失败' || prevStatus === '已停止' || prevStatus === '要你看'
      const remainingBlockedTargets = blockingPrevStatus
        ? prevTargets.filter((t) => !requestedIds.includes(t))
        : []

      const nextAuthoring: JsonRecord = {
        ...state.authoring,
        updatedAt: new Date().toISOString(),
        // 若其他未涉及画面此前处于执行失败/要你看，保留它们的告警目标，不静默抹除其阻塞状态。
        status: remainingBlockedTargets.length > 0 ? prevStatus : '待补写',
        message:
          remainingBlockedTargets.length > 0
            ? state.authoring.message
            : '已生成写用例指令，等待 Agent 执行',
        targets: remainingBlockedTargets.length > 0 ? remainingBlockedTargets : requestedIds,
        request: {
          mode: input.mode,
          targets: targetsMap,
          ...(input.caseId ? { case: input.caseId } : {}),
          ...(input.note?.trim() ? { instruction: input.note.trim() } : {}),
        },
      }
      if (input.mode === 'opinion' && input.caseId && input.note?.trim()) {
        const opinions = isRecord(state.authoring.opinions) ? { ...state.authoring.opinions } : {}
        opinions[input.caseId] = input.note.trim()
        nextAuthoring.opinions = opinions
      }
      await writeAtomicJsonSafe(
        featureReal,
        ['runs', '3-cases'],
        'authoring.json',
        nextAuthoring,
        assertCurrent,
      )

      const prompt = buildAuthoringPrompt(state, input.featurePath, input, targetCells)
      return {
        ok: true,
        action: 'author',
        featurePath: input.featurePath,
        ...(input.caseId ? { caseId: input.caseId } : {}),
        ...(input.screenId ? { screenId: input.screenId } : {}),
        prompt,
        message: '已生成写用例指令并登记到 runs/3-cases/authoring.json',
      }
    }

    if (input.action === 'confirmBlock') {
      const block = requireBlock(input.screenId, input.expectedDigest)
      if (block.confirmReason) {
        throw new Error(block.confirmReason)
      }
      if (block.confirmed) {
        return {
          ok: true,
          action: 'confirmBlock',
          featurePath: input.featurePath,
          screenId: input.screenId,
          message: `「${block.title}」用例已处于确认状态`,
        }
      }
      const nextIterate: JsonRecord = { ...state.iterateState }
      const confirmed = isRecord(nextIterate.confirmed) ? { ...nextIterate.confirmed } : {}
      confirmed[input.screenId] = {
        digest: block.digest,
        confirmation: randomUUID().replace(/-/g, ''),
      }
      nextIterate.confirmed = confirmed
      delete nextIterate.final
      await writeAtomicJsonSafe(
        featureReal,
        ['runs', '4-iterate'],
        'screens.json',
        nextIterate,
        assertCurrent,
      )
      return {
        ok: true,
        action: 'confirmBlock',
        featurePath: input.featurePath,
        screenId: input.screenId,
        message: state.developmentDone
          ? `已确认「${block.title}」用例覆盖`
          : `已预确认「${block.title}」用例覆盖（② 开发完成后即可进入第 4 站）`,
      }
    }

    if (input.action === 'confirmAll') {
      if (state.blocks.length === 0) throw new Error('本功能还没有登记画面')
      if (state.caseItems.length === 0) throw new Error('至少需要编写 1 条用例才能确认')
      const reqKeys = Object.keys(input.screens).sort(compareLex)
      const blockKeys = state.blocks.map((b) => b.screenId).sort(compareLex)
      if (reqKeys.length !== blockKeys.length || reqKeys.some((k, idx) => k !== blockKeys[idx])) {
        throw new Error('请确认全功能覆盖表')
      }
      for (const block of state.blocks) {
        if (input.screens[block.screenId] !== block.digest) {
          throw new Error('用例或覆盖已变动，请刷新后再试')
        }
        if (block.confirmReason) {
          throw new Error(`${block.title}：${block.confirmReason}`)
        }
      }

      const nextIterate: JsonRecord = { ...state.iterateState }
      const confirmed = isRecord(nextIterate.confirmed) ? { ...nextIterate.confirmed } : {}
      for (const block of state.blocks) {
        if (!block.confirmed) {
          confirmed[block.screenId] = {
            digest: block.digest,
            confirmation: randomUUID().replace(/-/g, ''),
          }
        }
      }
      nextIterate.confirmed = confirmed
      delete nextIterate.final
      await writeAtomicJsonSafe(
        featureReal,
        ['runs', '4-iterate'],
        'screens.json',
        nextIterate,
        assertCurrent,
      )
      return {
        ok: true,
        action: 'confirmAll',
        featurePath: input.featurePath,
        message: state.developmentDone
          ? '已确认全部用例覆盖，可进入 ④ 迭代与验收'
          : '已预确认全部用例覆盖（② 开发完成后自动通过第 3 站）',
      }
    }

    if (input.action === 'syncDesign') {
      const block = requireBlock(input.screenId, input.expectedDigest)
      const nextAuthoring: JsonRecord = { ...state.authoring }
      const reviews = isRecord(nextAuthoring.reviews) ? { ...nextAuthoring.reviews } : {}
      const prevReview = isRecord(reviews[input.screenId])
        ? { ...(reviews[input.screenId] as JsonRecord) }
        : {}
      reviews[input.screenId] = {
        ...prevReview,
        design: block.designDigest,
        digest: block.digest,
        syncedAt: new Date().toISOString(),
      }
      nextAuthoring.reviews = reviews
      if (Array.isArray(nextAuthoring.targets)) {
        const remaining = nextAuthoring.targets.filter(
          (t): t is string => typeof t === 'string' && t !== input.screenId,
        )
        nextAuthoring.targets = remaining
        if (remaining.length === 0 && nextAuthoring.status !== '已检查') {
          nextAuthoring.status = '待确认'
          nextAuthoring.message = '已完成定稿同步'
        }
      }
      await writeAtomicJsonSafe(
        featureReal,
        ['runs', '3-cases'],
        'authoring.json',
        nextAuthoring,
        assertCurrent,
      )
      return {
        ok: true,
        action: 'syncDesign',
        featurePath: input.featurePath,
        screenId: input.screenId,
        message: `已标记「${block.title}」用例已按最新定稿同步`,
      }
    }

    // withdrawConfirm
    const block = requireBlock(input.screenId, input.expectedDigest)
    const nextIterate: JsonRecord = { ...state.iterateState }
    const confirmed = isRecord(nextIterate.confirmed) ? { ...nextIterate.confirmed } : {}
    if (!(input.screenId in confirmed)) {
      return {
        ok: true,
        action: 'withdrawConfirm',
        featurePath: input.featurePath,
        screenId: input.screenId,
        message: `「${block.title}」尚未确认`,
      }
    }
    delete confirmed[input.screenId]
    nextIterate.confirmed = confirmed
    delete nextIterate.final
    await writeAtomicJsonSafe(
      featureReal,
      ['runs', '4-iterate'],
      'screens.json',
      nextIterate,
      assertCurrent,
    )
    return {
      ok: true,
      action: 'withdrawConfirm',
      featurePath: input.featurePath,
      screenId: input.screenId,
      message: `已撤回「${block.title}」的用例确认`,
    }
  })
}
