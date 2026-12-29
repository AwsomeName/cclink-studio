import { clearCaseSignoffs } from './product-signoffs'
import { randomUUID } from 'node:crypto'
import { lstat, readdir, rename } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Document, parseDocument } from 'yaml'
import {
  checklistReady,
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
import {
  discoverDeliverables,
  readDesignSource,
  evaluatePage,
  getLatestJobByScreen,
  type PageState,
} from './product-deliverables'
import {
  runFields,
  saveProductRecords,
  type ProductBinding,
  type ProductRuns,
} from './product-runs'
import { fingerprint } from './product-digest'
import {
  assertSafeScreenId,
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
  runs?: ProductRuns
  assertCurrent?: () => void
}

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
  featureId: string
  featureName: string
  ownScreens: string[]
  cases: LoadedCase[]
  gaps: LoadedGap[]
  authoring: JsonRecord
  iterateState: JsonRecord
  blocks: ProductCaseBlock[]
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

function blockBasis(screenId: string, design: string, records: JsonRecord[], gaps: LoadedGap[]) {
  const gapsForBlock = Object.fromEntries(
    gaps.filter((g) => g.screen === screenId).map((g) => [g.type, g.reason]),
  )
  return { gapsForBlock, digest: fingerprint([design, records.map(caseDigest), gapsForBlock]) }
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

export async function loadFeatureCasesState(
  workspacePath: string,
  featurePath: string,
  strictRead: boolean,
  runs?: ProductRuns,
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

  const { ids: ownScreens, scenes } = await discoverDeliverables(featureReal, nodeData)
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
  const devJson = await readAuxJsonSafe(['runs', '2-develop'], 'screens.json')
  const authoring = await readAuxJsonSafe(['runs', '3-cases'], 'authoring.json')
  runs?.reconcile(workspacePath, { authoring }, 'cases')
  const iterateState = await readAuxJsonSafe(['runs', '4-iterate'], 'screens.json')

  const latest = getLatestJobByScreen(isRecord(devJson.jobs) ? devJson.jobs : {})
  const pages = new Map<string, PageState>()
  for (const sid of ownScreens) {
    try {
      const source = await readDesignSource(featureReal, sid, scenes.has(sid))
      pages.set(sid, evaluatePage(sid, source, nodeData, reviewJson, latest.get(sid)))
    } catch (error) {
      if (strictRead || (error instanceof Error && error.message.includes('符号链接'))) throw error
      issues.push('画面或场景说明格式有误：' + sid)
    }
  }
  const indexText = await readRegularTextStrict(featureReal, ['cases'], 'index.yaml')
  const caseTexts = new Map<string, string>()
  for (const id of (await listSubdirsStrict(featureReal, ['cases'], strictRead)) ?? []) {
    if (id === 'materials') continue
    const text = await readRegularTextStrict(featureReal, ['cases', id], 'case.yaml')
    if (text !== null) caseTexts.set(id, text)
  }
  return projectCases({
    featurePath,
    featureId,
    featureName,
    nodeData,
    reviewJson,
    devJson,
    authoring,
    iterateState,
    ownScreens,
    pages,
    indexText,
    caseTexts,
    strictRead,
    issues,
  })
}

// 扫描与站内共用一个只读投影，调用方只负责按各自的文件边界读取原始资料。
export function projectCases(input: {
  featurePath: string
  featureId: string
  featureName: string
  nodeData: JsonRecord
  reviewJson: JsonRecord
  devJson: JsonRecord
  authoring: JsonRecord
  iterateState: JsonRecord
  ownScreens: string[]
  pages: Map<string, PageState>
  indexText: string | null
  caseTexts: Map<string, string>
  strictRead: boolean
  issues: string[]
}): InternalCasesState {
  const {
    featurePath,
    featureId,
    featureName,
    nodeData,
    reviewJson,
    devJson,
    authoring,
    iterateState,
    ownScreens,
    pages,
    indexText,
    caseTexts,
    strictRead,
    issues,
  } = input
  const refs = parseNodeRefs(nodeData)
  const answers = isRecord(reviewJson.asks) ? reviewJson.asks : {}
  const designDone =
    ownScreens.length > 0 &&
    ownScreens.every((id) => pages.get(id)?.confirmed) &&
    (!Array.isArray(nodeData.asks) || nodeData.asks.every((_, i) => !!answers[i]))
  const revision = fingerprint(
    Object.fromEntries(ownScreens.map((id) => [id, pages.get(id)?.baseline])),
  )
  const developmentDone =
    designDone &&
    ownScreens.every((id) => pages.get(id)?.devRevision) &&
    devJson.verifiedRevision === revision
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
  const seenCaseIds = new Set<string>()
  for (const [dirName, yamlText] of [...caseTexts].sort(([a], [b]) => compareLex(a, b))) {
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
    const round = (raw.testRound ?? raw.round) === 2 ? 2 : 1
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

  // 解析 authoring 元数据
  const authorStatus = typeof authoring.status === 'string' ? authoring.status : undefined
  const authorMessage = typeof authoring.message === 'string' ? authoring.message : undefined
  const authorRuns = typeof authoring.runs === 'number' && authoring.runs >= 0 ? authoring.runs : 0
  const authorRound =
    typeof authoring.round === 'number' && authoring.round >= 0 ? authoring.round : 0
  const authorReviews = isRecord(authoring.reviews) ? authoring.reviews : {}
  const authorOpinions = isRecord(authoring.opinions) ? authoring.opinions : {}
  const authorSeen = isRecord(authoring.seen) ? authoring.seen : {}
  const authorItems = isRecord(authoring.items) ? authoring.items : {}
  const authorBlocking = isRecord(authoring.blocking) ? authoring.blocking : {}
  const retainedScreens = Array.isArray(authoring.retainedScreens)
    ? authoring.retainedScreens.filter((s): s is string => typeof s === 'string')
    : []
  const rawQuestions = Array.isArray(authoring.questions) ? authoring.questions : []
  const questions = rawQuestions.map((raw) => {
    const q: JsonRecord = isRecord(raw) ? raw : { text: typeof raw === 'string' ? raw : '' }
    return {
      revision: fingerprint(raw),
      id: typeof q.id === 'string' && q.id ? q.id : fingerprint(raw),
      screen: normalizeScreenKey(q.screen),
      ...(typeof q.targetScreen === 'string' && q.targetScreen.trim()
        ? { targetScreen: q.targetScreen.trim() }
        : {}),
      type: typeof q.type === 'string' ? q.type : '',
      text: typeof q.text === 'string' ? q.text : '',
      options: Array.isArray(q.options)
        ? q.options
            .filter((o): o is string => typeof o === 'string' && !!o.trim())
            .map((o) => o.trim())
        : [],
    }
  })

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
    const page = pages.get(sid)
    const cross = sid === PRODUCT_CASE_UNASSIGNED
    // 旧跨画面块沿用空设计摘要；v2 跨画面用例绑定全部参与页面。
    const design =
      cross && ownScreens.some((id) => pages.get(id)?.version === 2)
        ? fingerprint(Object.fromEntries(ownScreens.map((id) => [id, pages.get(id)?.digest])))
        : (page?.digest ?? '')
    const devRevision = cross ? (developmentDone ? revision : '') : (page?.devRevision ?? '')
    const { digest, gapsForBlock } = blockBasis(
      sid,
      design,
      blockCases.map((c) => c.raw),
      gaps,
    )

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
    // 用例同步始终核对最新正文和规格。历史签收继续沿用当时的设计摘要版本。
    const syncDigest = cross
      ? fingerprint(Object.fromEntries(ownScreens.map((id) => [id, pages.get(id)?.v2])))
      : (page?.v2 ?? design)
    const changed = Boolean(
      checkedDesign && checkedDesign !== (checked?.digestVersion === 2 ? syncDigest : design),
    )
    const reviewStatus: ProductCaseBlock['reviewStatus'] =
      changed || (checkedDigest && checkedDigest !== digest)
        ? 'stale'
        : checkedDigest
          ? 'checked'
          : 'unreviewed'

    const designConfirmed =
      sid === PRODUCT_CASE_UNASSIGNED ? designDone : (page?.confirmed ?? false)

    const mark = isRecord(confirmedMarks[sid]) ? (confirmedMarks[sid] as JsonRecord) : null
    const markDigest = mark && typeof mark.digest === 'string' ? mark.digest : ''
    const markConfirmation =
      mark && typeof mark.confirmation === 'string' ? mark.confirmation : undefined
    // 仅保留旧签收依据中的确认标识，不参与清单就绪判断。
    const legacyMark = Boolean(
      markDigest === digest &&
      (mark?.digestVersion === undefined || mark.digestVersion === page?.version),
    )

    const block: ProductCaseBlock = {
      screenId: sid,
      title: sid === PRODUCT_CASE_UNASSIGNED ? '未归属画面（跨画面）' : (page?.title ?? sid),
      isUnassigned: cross,
      digestVersion: page?.version,
      devRevision,
      developmentDone: !!devRevision,
      digest,
      designDigest: design,
      designConfirmed,
      cells,
      caseIds: blockCases.map((c) => c.id),
      missing,
      naCount,
      syncDigest,
      changed,
      reviewStatus,
      ...(legacyMark && markConfirmation ? { confirmationId: markConfirmation } : {}),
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
        testRound: c.round === 2 ? 2 : 1,
        caseDigest: caseDigest(c.raw),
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
  const stationPassed = checklistReady(totalCases, questions)

  const snapshot: ProductCasesSnapshot = {
    devRevision: developmentDone ? revision : '',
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
    totalBlocks,
    designDone,
    developmentDone,
    stationPassed,
    ...(typeof authoring.jobId === 'string' && authorStatus
      ? {
          caseRun: {
            ...runFields(authoring),
            jobId: authoring.jobId,
            status: authorStatus,
            active: ACTIVE_AUTHOR_STATUS.has(authorStatus),
            ...(typeof authoring.startedAt === 'string' ? { startedAt: authoring.startedAt } : {}),
          },
        }
      : {}),
    ...(authorStatus ? { authoringStatus: authorStatus } : {}),
    ...(authorMessage ? { authoringMessage: authorMessage } : {}),
    authoringRuns: authorRuns,
    authoringRound: authorRound,
    questions,
    history,
    issues,
  }

  return {
    featureId,
    featureName,
    ownScreens,
    cases,
    gaps,
    authoring,
    iterateState,
    blocks,
    snapshot,
  }
}

async function writeCasesIndexYaml(
  featureReal: string,
  featureId: string,
  gaps: LoadedGap[],
  assertCurrent?: () => void,
) {
  await writeAtomicSafe(
    featureReal,
    ['cases'],
    'index.yaml',
    await casesIndexYaml(featureReal, featureId, gaps),
    assertCurrent,
  )
}

async function casesIndexYaml(
  featureReal: string,
  featureId: string,
  gaps: LoadedGap[],
): Promise<string> {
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
  return doc.toString({ lineWidth: 0 })
}

async function caseIdAllocator(featureReal: string, featureId: string, authoring: JsonRecord) {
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
  const prefix = `${safePrefix.slice(0, 96)}-`
  let maxNum = 0
  for (const name of usedNames) {
    if (!name.startsWith(prefix)) continue
    const suffix = name.slice(prefix.length)
    if (/^\d+$/.test(suffix)) {
      const n = Number.parseInt(suffix, 10)
      if (Number.isSafeInteger(n) && n > maxNum) maxNum = n
    }
  }
  let candidateNum = maxNum + 1
  return () => {
    for (let tries = 0; tries < 1000; tries += 1) {
      const candidate = `${prefix}${String(candidateNum).padStart(2, '0')}`
      if (!usedNames.has(candidate)) {
        candidateNum++
        assertSafeCaseId(candidate)
        return candidate
      }
      candidateNum += 1
    }
    throw new Error('无法分配新的用例编号')
  }
}

export async function readProductCases(
  input: ProductCasesReadInput,
  options?: { strictRead?: boolean; runs?: ProductRuns },
): Promise<ProductCasesSnapshot> {
  const loaded = await loadFeatureCasesState(
    input.workspacePath,
    input.featurePath,
    options?.strictRead ?? false,
    options?.runs,
  )
  return loaded.snapshot
}

export async function executeProductCasesAction(
  input: ProductCasesAction,
  options: ProductCasesActionOptions = {},
): Promise<ProductCasesResult> {
  const { assertCurrent, runs } = options
  assertCurrent?.()
  const { productReal, featureReal } = await resolveVerifiedFeatureDir(
    input.workspacePath,
    input.featurePath,
  )

  return withProductFeatureLock(productReal, featureReal, async () => {
    assertCurrent?.()
    const state = await loadFeatureCasesState(input.workspacePath, input.featurePath, true, runs)
    const clearConfirmation = async (screenId: string) => {
      const next = clearCaseSignoffs(state.iterateState, new Set([screenId]))
      if (next)
        await saveProductRecords(
          productReal,
          [[input.featurePath + '/runs/4-iterate/screens.json', next]],
          assertCurrent,
        )
    }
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
      await clearConfirmation(input.screenId)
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
      await clearConfirmation(input.screenId)
      return {
        ok: true,
        action: 'clearGap',
        featurePath: input.featurePath,
        screenId: input.screenId,
        message: `已取消「${block.title} × ${input.situation}」的不适用标记，现为缺格`,
      }
    }

    if (input.action === 'author' || input.action === 'cancelAuthor') {
      if (!runs) throw Error('后台派发服务未就绪')
      const { workspacePath, featurePath } = input
      const job = state.authoring
      const task = { kind: 'cases' as const, workspacePath, productReal, featurePath }
      const save = (check?: () => void) =>
        writeAtomicJsonSafe(featureReal, ['runs', '3-cases'], 'authoring.json', job, check)
      const result = { ok: true as const, action: input.action, featurePath }
      if (input.action === 'cancelAuthor') {
        if (job.jobId !== input.jobId || !state.snapshot.caseRun?.active)
          throw Error('清单任务已变化，请刷新')
        await runs.cancel({ ...task, jobId: input.jobId }, job)
        Object.assign(job, {
          status: '已取消',
          message: '清单任务已取消',
          completedAt: new Date().toISOString(),
        })
        await save()
        return { ...result, jobId: input.jobId, message: '已停止后台清单任务' }
      }
      if (job.requestId === input.requestId && typeof job.jobId === 'string')
        return {
          ...result,
          jobId: job.jobId,
          ...runFields(job),
          deduplicated: true,
          message: '已登记本次清单任务',
        }
      if (input.mode === 'screen' && !input.screenId) throw Error('请指定子页面')
      const targets = (
        input.screenId ? [requireBlock(input.screenId, input.expectedDigest)] : state.blocks
      ).filter(
        (b) =>
          (state.ownScreens.includes(b.screenId) || b.isUnassigned) &&
          b.designConfirmed &&
          (input.mode !== 'sync' || b.changed),
      )
      if (!targets.length)
        throw Error(input.mode === 'sync' ? '暂无已重新定稿的过期项' : '请先在 ① 确认设计定稿')
      const jobId = randomUUID().replace(/-/g, '')
      const caseScope = new Map(targets.map((b) => [b.screenId, authoringBaseline(b)]))
      const action = input.mode === 'sync' ? '同步设计变更' : '提炼或更新验收清单'
      Object.assign(job, {
        jobId,
        requestId: input.requestId,
        mode: input.mode,
        targets: [...caseScope.keys()],
        startedAt: new Date().toISOString(),
        runs: state.snapshot.authoringRuns + 1,
        status: '排队中',
        message: action,
      })
      delete job.detail
      delete job.request
      const prompt = [
        action +
          '。只读 ' +
          featurePath +
          ' 下的定稿样稿、screens / scenes 规格、规则决策和现有 cases。禁止直接改文件或代用户拍板、签收。',
        '仅处理以下页面或场景（含设计摘要）：' +
          JSON.stringify(
            targets.map((b) => ({
              screenId: b.screenId,
              title: b.title,
              designDigest: b.syncDigest,
            })),
          ),
        '逐条写清触发动作与可观察结果，覆盖核心主流程、关键异常与打断。主观走查标为人工。保留用户增补和决定，更新旧项务必传原 caseId，避免重复。',
        '只调用一次 appdev_report_cases，jobId=' +
          jobId +
          '。cases 提交新增和更新，syncedScreens 列出已完整核对的页面 ID。规则不明确时用 questions 给出具体备选结论，未解决的页面不要标为已同步。',
      ].join('\n')
      await runs.dispatch(
        { ...task, jobId, caseScope },
        job,
        action + ' · ' + state.featureName,
        prompt,
        save,
        assertCurrent,
      )
      return { ...result, jobId, ...runFields(job), message: '已派 AI 后台' + action }
    }

    if (
      input.action === 'saveCase' ||
      input.action === 'quickAdd' ||
      input.action === 'toggleVerify' ||
      input.action === 'answerQuestion'
    ) {
      let patch: CasePatch
      const authoring = { ...state.authoring }
      if (input.action === 'answerQuestion') {
        const q = state.snapshot.questions.find(
          (q) => q.id === input.questionId && q.revision === input.expectedQuestion,
        )
        const choice = input.choice.trim()
        if (!q || !choice || (q.options.length && !q.options.includes(choice)))
          throw Error('问题或选项已变化，请刷新')
        const screenId =
          [q.targetScreen, q.screen].find((id) => id && state.ownScreens.includes(id)) ??
          PRODUCT_CASE_UNASSIGNED
        patch = {
          screenId,
          name: (q.text + ' ' + choice).trim().slice(0, 200),
          given: '按已拍板的规则验收',
          when: q.text || '执行对应流程',
          then: choice,
          type: SITUATION_SET.has(q.type) ? (q.type as ProductCaseSituation) : '正常进入',
        }
        const raw = authoring.questions as unknown[]
        const index = raw.findIndex((v) => fingerprint(v) === q.revision)
        authoring.questions = raw.filter((_, i) => i !== index)
        const decisions = Array.isArray(authoring.decisions) ? authoring.decisions : []
        authoring.decisions = [
          ...decisions,
          {
            questionId: q.id,
            text: q.text,
            screen: screenId,
            choice,
            at: new Date().toISOString(),
          },
        ]
        if (
          (!authoring.status ||
            ['需你定', '要你看', '待确认'].includes(String(authoring.status))) &&
          state.snapshot.questions.length === 1
        ) {
          authoring.status = '已完成'
          authoring.message = '规则已拍板，已补入验收清单'
        }
      } else {
        const { screenId, expectedDigest } = input
        if (blockById.has(screenId) || screenId !== PRODUCT_CASE_UNASSIGNED)
          requireBlock(screenId, expectedDigest)
        if (input.action === 'toggleVerify') {
          const item = state.cases.find((c) => c.id === input.caseId && c.screen === screenId)
          if (!item) throw Error('未找到验收项')
          patch = { screenId, caseId: item.id, verify: item.verify === '人工' ? '机器' : '人工' }
        } else if (input.action === 'quickAdd') {
          patch = { screenId, name: input.name.trim() }
        } else {
          if ([input.name, input.given, input.when, input.then].some((t) => !t.trim()))
            throw Error('用例名称、前提、操作与预期结果均不能为空')
          patch = { ...input, type: input.situation, materials: input.materials ?? [] }
        }
      }
      const [caseId] = await saveChecklist(
        productReal,
        featureReal,
        state,
        authoring,
        [patch],
        [],
        assertCurrent,
      )
      return {
        ok: true,
        action: input.action,
        featurePath: input.featurePath,
        screenId: patch.screenId,
        caseId,
        message:
          input.action === 'answerQuestion' ? '规则已拍板，已新增验收项' : '已保存验收项 ' + caseId,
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
        if (input.emptyMode === 'keep') {
          throw new Error('删完该格将变空，请先选择标为不适用或先空着稍后补写')
        }
        if (input.emptyMode === 'gap' && !input.gapReason?.trim()) {
          throw new Error('标为不适用时请填写不适用理由')
        }
      } else if (input.emptyMode && input.emptyMode !== 'keep') {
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
        await clearConfirmation(input.screenId)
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

    throw Error('未知的验收清单操作')
  })
}

function authoringBaseline(block: ProductCaseBlock) {
  return fingerprint([block.digest, block.syncDigest])
}

interface CasePatch {
  screenId: string
  caseId?: string
  name?: string
  type?: ProductCaseSituation
  verify?: ProductCaseVerify
  round?: number
  given?: string
  when?: string
  then?: string
  materials?: string[]
}

// UI 轻编辑、规则拍板和后台回传共用同一份 YAML 更新与跨文件回滚日志。
async function saveChecklist(
  productReal: string,
  featureReal: string,
  state: InternalCasesState,
  authoring: JsonRecord,
  patches: CasePatch[],
  synced: string[],
  check?: () => void,
) {
  const base = state.snapshot.featurePath
  const entries: [string, JsonRecord | string][] = []
  const allocate = await caseIdAllocator(featureReal, state.featureId, state.authoring)
  const ids = new Set<string>()
  const changed = new Set<string>()
  const records = new Map(state.cases.map((c) => [c.id, c.raw]))
  let gaps = state.gaps
  const reviews = isRecord(authoring.reviews) ? { ...authoring.reviews } : {}
  for (const patch of patches) {
    const { screenId } = patch
    assertSafeTargetScreenId(screenId)
    if (screenId !== PRODUCT_CASE_UNASSIGNED && !state.ownScreens.includes(screenId))
      throw Error('页面未在本功能登记')
    const id = patch.caseId ?? allocate()
    assertSafeCaseId(id)
    if (ids.has(id)) throw Error('重复的用例编号')
    ids.add(id)
    const existing = state.cases.find((c) => c.id === id)
    if (patch.caseId && existing?.screen !== screenId) throw Error('用例不存在或不属于目标页面')
    const original = existing
      ? await readRegularTextStrict(featureReal, ['cases', id], 'case.yaml')
      : null
    if (existing && !original) throw Error('用例已变化，请刷新')
    const block = state.blocks.find((b) => b.screenId === screenId)
    const name = patch.name?.trim()
    if (!existing && !name) throw Error('请填写验收项')
    const doc = original
      ? parseDocument(original)
      : new Document({
          id,
          screen: screenId === PRODUCT_CASE_UNASSIGNED ? null : screenId,
          type: '正常进入',
          round: 1,
          verify: '机器',
          name,
          given: block?.title ?? state.featureName,
          when: name,
          then: name,
          script: null,
        })
    for (const key of ['name', 'type', 'verify', 'given', 'when', 'then', 'round'] as const) {
      const value = patch[key]
      if (value !== undefined) doc.set(key, typeof value === 'string' ? value.trim() : value)
    }
    if (patch.round !== undefined && doc.has('testRound')) doc.set('testRound', patch.round)
    if (patch.materials) {
      const materials = patch.materials.map((m) => m.trim()).filter(Boolean)
      if (materials.length) doc.set('materials', materials)
      else doc.delete('materials')
    }
    const raw = doc.toJS({ maxAliasCount: 20 }) as JsonRecord
    records.set(id, raw)
    entries.push([base + '/cases/' + id + '/case.yaml', doc.toString({ lineWidth: 0 })])
    gaps = gaps.filter((g) => g.screen !== screenId || g.type !== raw.type)
    changed.add(screenId)
    if (block?.syncDigest && !isRecord(reviews[screenId]))
      reviews[screenId] = { design: block.syncDigest, digestVersion: 2 }
    if (patch.name) {
      for (const field of ['opinions', 'blocking', 'requestedCells']) {
        const prev = authoring[field]
        if (!isRecord(prev)) continue
        const next = { ...prev }
        delete next[field === 'requestedCells' ? screenId + ':' + String(raw.type) : id]
        authoring[field] = next
      }
    }
  }
  if (gaps.length !== state.gaps.length)
    entries.push([
      base + '/cases/index.yaml',
      await casesIndexYaml(featureReal, state.featureId, gaps),
    ])
  for (const sid of synced) {
    const block = state.blocks.find((b) => b.screenId === sid)!
    const members = [...records]
      .sort(([a], [b]) => compareLex(a, b))
      .filter(([, raw]) => normalizeScreenKey(raw.screen) === sid)
    const { digest } = blockBasis(
      sid,
      block.designDigest,
      members.map(([, raw]) => raw),
      gaps,
    )
    reviews[sid] = {
      design: block.syncDigest,
      digestVersion: 2,
      digest,
      syncedAt: new Date().toISOString(),
    }
  }
  authoring.reviews = reviews
  entries.push([base + '/runs/3-cases/authoring.json', authoring])
  const iterate = clearCaseSignoffs(state.iterateState, changed)
  if (iterate) entries.push([base + '/runs/4-iterate/screens.json', iterate])
  await saveProductRecords(productReal, entries, check)
  return [...ids]
}

export interface CasesReport {
  jobId: string
  cases?: CasePatch[]
  syncedScreens?: string[]
  questions?: { screenId: string; type?: ProductCaseSituation; text: string; options: string[] }[]
}

export async function reportProductCases(
  runs: ProductRuns,
  binding: ProductBinding,
  report: CasesReport,
  signal?: AbortSignal,
) {
  const { workspacePath, featurePath, caseScope, jobId } = binding
  if (binding.kind !== 'cases' || jobId !== report.jobId || !caseScope)
    throw Error('清单任务身份不符')
  const { productReal, featureReal } = await resolveVerifiedFeatureDir(workspacePath, featurePath)
  if (productReal !== binding.productReal) throw Error('工作空间已变化')
  return runs.withReportLock(binding, featureReal, signal, async () => {
    const state = await loadFeatureCasesState(workspacePath, featurePath, true)
    const job = state.authoring
    const check = () => {
      signal?.throwIfAborted()
      runs.assertReport(binding, job)
      if (job.jobId !== jobId || job.status !== '写作中') throw Error('清单任务已结束或身份不符')
    }
    check()
    const { cases = [], questions = [], syncedScreens = [] } = report
    const touched = new Set(
      [...cases, ...questions].map((item) => item.screenId).concat(syncedScreens),
    )
    if (!touched.size) throw Error('不能回传空清单')
    for (const sid of touched) {
      const block = state.blocks.find((b) => b.screenId === sid)
      if (
        !caseScope.has(sid) ||
        !block?.designConfirmed ||
        caseScope.get(sid) !== authoringBaseline(block)
      )
        throw Error('超出派发范围或设计、清单已变化，请重新派发')
      if (
        syncedScreens.includes(sid) &&
        !block.caseIds.length &&
        !cases.some((c) => c.screenId === sid)
      )
        throw Error('空页面不能标为已同步')
    }
    const pending = Array.isArray(job.questions) ? [...job.questions] : []
    for (const { screenId, text, type, options } of questions) {
      if (new Set(options).size !== options.length) throw Error('规则选项不能重复')
      pending.push({ id: randomUUID(), screen: screenId, text, type, options })
    }
    const status = pending.length ? '需你定' : '已完成'
    const at = new Date().toISOString()
    const next = {
      ...job,
      status,
      questions: pending,
      reportedAt: at,
      completedAt: at,
      message: '已回传 ' + cases.length + ' 项，待拍板 ' + pending.length + ' 条',
    }
    const synced = [...new Set([...syncedScreens, ...cases.map((c) => c.screenId)])].filter(
      (sid) =>
        !questions.some((q) => q.screenId === sid) &&
        (!state.blocks.find((b) => b.screenId === sid)?.changed || syncedScreens.includes(sid)),
    )
    const caseIds = await saveChecklist(productReal, featureReal, state, next, cases, synced, check)
    return { jobId, status, caseIds, syncedScreens: synced }
  })
}
