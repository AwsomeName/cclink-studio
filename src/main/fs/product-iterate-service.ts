import { ProjectFileError } from '../../shared/project-file-error'
import {
  assertProductIdle,
  runFields,
  saveProductRecords,
  type ProductRuns,
  type ProductBinding,
} from './product-runs'
import { clearCaseSignoffs, readSignoffs, signoffEvidence, signoffPath } from './product-signoffs'
import type { IterateReport } from '../../shared/app-development'
import { randomUUID } from 'node:crypto'
import { readImageHeader } from '../../shared/image-header'
import { readdir, open } from 'node:fs/promises'
import {
  checklistReady,
  checklistQuestions,
  PRODUCT_ISSUE_STATES,
  nextProductRound,
  productRoundSchema,
  productSignoffSchema,
  PRODUCT_CASE_UNASSIGNED,
  type ProductRoundPreviewInput,
  type ProductRoundPreview,
  type ProductCasesSnapshot,
  PRODUCT_ITERATE_RESULT_STATES,
  type ProductIterateAction,
  type ProductIterateBlock,
  type ProductIterateCase,
  type ProductIterateIssue,
  type ProductIterateJob,
  type ProductIterateResult,
  type ProductIterateSnapshot,
} from '../../shared/app-development'
import { loadFeatureCasesState } from './product-cases-service'
import { fingerprint } from './product-digest'
import { RESERVED, MAX_DEPTH, getLatestJobByScreen } from './product-deliverables'
import {
  resolveSafeFile,
  assertSafeScreenId,
  isRecord,
  readRegularTextStrict,
  resolveSafeSubdir,
  resolveVerifiedFeatureDir,
  withProductFeatureLock,
  readJsonFileStrict,
  type JsonRecord,
} from './product-fs-guard'

export interface ProductIterateActionOptions {
  assertCurrent?: () => void
  runs?: ProductRuns
}

const SAFE_CASE_ID_RE = /^[A-Za-z0-9._-]+$/
const ISSUE_ID_RE = /^ISSUE-\d{4,}$/
const ISSUE_JSON_BLOCK_RE = /^```json\r?\n([\s\S]*?)\r?\n```[ \t]*$/gm
const RESULT_STATE_SET = new Set<string>(PRODUCT_ITERATE_RESULT_STATES)
const ISSUE_STATE_SET = new Set<string>(PRODUCT_ISSUE_STATES)
const TERMINAL_ISSUE_STATES = new Set(['CLOSED', 'MISJUDGED', 'WONTFIX'])

const ISSUE_STATE_LABEL: Record<string, string> = {
  PENDING_CONFIRM: '待确认',
  CONFIRMED: '已确认',
  LOCATING: '定位中',
  PLAN_REVIEW: '方案待定',
  FIXING: '修复中',
  RETEST: '待复测',
  ACCEPTANCE: '待验收',
  BLOCKED: '等你定',
  CLOSED: '已关闭',
  MISJUDGED: '测试误判',
  WONTFIX: '不修复',
}

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function assertSafeCaseId(caseId: string): void {
  if (!caseId || caseId === '.' || caseId === '..' || !SAFE_CASE_ID_RE.test(caseId)) {
    throw new Error('用例编号格式无效')
  }
}

function compareIsoTimestamps(a?: string, b?: string): number {
  if (!a && !b) return 0
  if (!a) return -1
  if (!b) return 1
  const ta = Date.parse(a)
  const tb = Date.parse(b)
  if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb
  return compareLex(a, b)
}

function sanitizeFenceText(text: string): string {
  return text.replace(/```/g, '``\u200b`')
}

function extractIssueJson(markdown: string, requireValidRecords = false): JsonRecord | null {
  const dataMarkerIdx = markdown.lastIndexOf('\n## 数据')
  const searchRegion = dataMarkerIdx >= 0 ? markdown.slice(dataMarkerIdx) : markdown
  let lastMatch: string | null = null
  ISSUE_JSON_BLOCK_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ISSUE_JSON_BLOCK_RE.exec(searchRegion)) !== null) {
    lastMatch = match[1]
  }
  if (!requireValidRecords && !lastMatch && dataMarkerIdx >= 0) {
    ISSUE_JSON_BLOCK_RE.lastIndex = 0
    while ((match = ISSUE_JSON_BLOCK_RE.exec(markdown)) !== null) {
      lastMatch = match[1]
    }
  }
  if (!lastMatch) return null
  try {
    const parsed: unknown = JSON.parse(lastMatch)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function renderIssueMarkdown(data: JsonRecord): string {
  const id = typeof data.id === 'string' ? data.id : 'ISSUE-0001'
  const caseId = typeof data.caseId === 'string' ? data.caseId : ''
  const caseName = sanitizeFenceText(typeof data.caseName === 'string' ? data.caseName : '')
  const state = typeof data.state === 'string' ? data.state : 'PENDING_CONFIRM'
  const featureId = typeof data.featureId === 'string' ? data.featureId : ''
  const checkText = sanitizeFenceText(typeof data.checkText === 'string' ? data.checkText : '')
  const expected = sanitizeFenceText(typeof data.expected === 'string' ? data.expected : '')
  const summary = sanitizeFenceText(typeof data.summary === 'string' ? data.summary : '')
  const diagnosis =
    typeof data.diagnosis === 'string' && data.diagnosis.trim()
      ? sanitizeFenceText(data.diagnosis.trim())
      : '（待定位）'
  const plan =
    typeof data.plan === 'string' && data.plan.trim()
      ? sanitizeFenceText(data.plan.trim())
      : '（待定位后填写）'
  const blockedNote =
    state === 'BLOCKED' && typeof data.note === 'string' && data.note.trim()
      ? sanitizeFenceText(data.note.trim())
      : '（没有）'
  const fixVersion =
    typeof data.fixVersion === 'string' && data.fixVersion.trim()
      ? sanitizeFenceText(data.fixVersion.trim())
      : '（未修复）'
  const occurrences = Array.isArray(data.occurrences) ? data.occurrences : []
  const history = Array.isArray(data.history) ? data.history : []
  const historyLines =
    history.length > 0
      ? history
          .filter((h): h is JsonRecord => isRecord(h))
          .map((h) => {
            const at = typeof h.at === 'string' ? h.at : ''
            const to = typeof h.to === 'string' ? (ISSUE_STATE_LABEL[h.to] ?? h.to) : ''
            const note =
              typeof h.note === 'string' && h.note.trim()
                ? `：${sanitizeFenceText(h.note.trim())}`
                : ''
            return `- ${at} → ${to}${note}`
          })
      : ['- （无）']

  return [
    `# ${id} ${caseId} ${caseName}`.trim(),
    '',
    `- 状态：${ISSUE_STATE_LABEL[state] ?? state}`,
    `- 功能：${featureId}`,
    `- 未通过的检查：${checkText || expected || caseName}`,
    `- 预期：${expected || '（见用例定义）'}`,
    `- 现象：${summary || '（待补充）'}`,
    `- 独立复现：${countReproductions(occurrences)} 次（记录 ${occurrences.length} 条）`,
    '',
    '## 定位结论',
    '',
    diagnosis,
    '',
    '## 修复方案',
    '',
    plan,
    '',
    '## 等用户定',
    '',
    blockedNote,
    '',
    '## 修复版本',
    '',
    fixVersion,
    '',
    '## 状态记录',
    '',
    ...historyLines,
    '',
    '## 数据（测试台读写，请勿手改格式）',
    '',
    '```json',
    JSON.stringify(data, null, 2),
    '```',
    '',
  ].join('\n')
}

function countReproductions(occurrences: unknown[]): number {
  const keys = new Set<string>()
  for (const raw of occurrences) {
    if (!isRecord(raw) || raw.withdrawn) continue
    const key =
      (typeof raw.executionId === 'string' && raw.executionId) ||
      (typeof raw.testRunId === 'string' && raw.testRunId) ||
      (typeof raw.at === 'string' && raw.at) ||
      ''
    if (key) keys.add(key)
  }
  return keys.size || occurrences.filter((o) => isRecord(o) && !o.withdrawn).length
}

export interface EvidenceReader {
  requireValidRecords?: boolean
  read(segments: string[], name: string): Promise<string | null>
  list(segments: string[], type: 'directory' | 'file'): Promise<string[]>
}

function evidenceReader(featureReal: string, strict: boolean): EvidenceReader {
  return {
    read: (segments, name) => readRegularTextStrict(featureReal, segments, name),
    list: async (segments, type) => {
      const dir = await resolveSafeSubdir(featureReal, segments, false)
      if (!dir) return []
      const names: string[] = []
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue
        if (entry.isSymbolicLink()) {
          if (strict || type === 'file')
            throw new Error(segments.join('/') + '/' + entry.name + ' 为符号链接，已拒绝操作')
          continue
        }
        if (type === 'file' ? entry.isFile() : entry.isDirectory()) names.push(entry.name)
      }
      return names
    },
  }
}

function issueDir(caseId?: string) {
  return caseId ? ['cases', caseId, 'issues'] : ['runs', '4-iterate', 'issues']
}

async function readLatestCaseResult(
  reader: EvidenceReader,
  caseId: string,
  strictRead: boolean,
  issuesOut: string[],
): Promise<ProductIterateCase['latestResult']> {
  const fallback: ProductIterateCase['latestResult'] = { state: 'NOT_RUN' }
  const readOne = async (
    segments: string[],
  ): Promise<{ kind: 'ok'; data: JsonRecord } | { kind: 'missing' } | { kind: 'corrupt' }> => {
    try {
      const text = await reader.read(segments, 'result.json')
      if (text === null) return { kind: 'missing' }
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        throw new Error(`${segments.join('/')}/result.json 格式损坏`)
      }
      if (!isRecord(parsed)) throw new Error(`${segments.join('/')}/result.json 内容不是对象`)
      if (
        reader.requireValidRecords &&
        (typeof parsed.state !== 'string' ||
          !RESULT_STATE_SET.has(parsed.state.trim().toUpperCase()))
      )
        throw new Error(`${segments.join('/')}/result.json 状态无效`)
      return { kind: 'ok', data: parsed }
    } catch (error) {
      if (reader.requireValidRecords || strictRead || error instanceof ProjectFileError) throw error
      if (error instanceof Error && error.message.includes('符号链接')) throw error
      issuesOut.push(error instanceof Error ? error.message : `cases/${caseId} 实测结果文件损坏`)
      return { kind: 'corrupt' }
    }
  }

  let data: JsonRecord | null = null
  const latestRes = await readOne(['cases', caseId, 'results', 'latest'])
  if (latestRes.kind === 'ok') {
    data = latestRes.data
  } else if (latestRes.kind === 'corrupt') {
    // latest/result.json 已损坏时不得静默回退到旧版本历史通过记录
    return fallback
  } else {
    const dirs = (await reader.list(['cases', caseId, 'results'], 'directory'))
      .filter((name) => name !== 'latest')
      .sort(compareLex)
      .reverse()
    for (const dirName of dirs) {
      const res = await readOne(['cases', caseId, 'results', dirName])
      if (res.kind === 'ok') {
        data = res.data
        break
      }
      if (res.kind === 'corrupt') return fallback
    }
  }
  if (!data) return fallback
  const rawState = typeof data.state === 'string' ? data.state.trim().toUpperCase() : 'NOT_RUN'
  const state = (
    RESULT_STATE_SET.has(rawState) ? rawState : 'NOT_RUN'
  ) as ProductIterateCase['latestResult']['state']
  const screenshots = Array.isArray(data.screenshots)
    ? data.screenshots.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : undefined
  return {
    state,
    ...(typeof data.note === 'string' && data.note.trim() ? { note: data.note.trim() } : {}),
    ...(typeof data.at === 'string' && data.at.trim() ? { at: data.at.trim() } : {}),
    ...(typeof data.appVersion === 'string' && data.appVersion.trim()
      ? { appVersion: data.appVersion.trim() }
      : {}),
    ...(typeof data.apkSha256 === 'string' && data.apkSha256.trim()
      ? { apkSha256: data.apkSha256.trim() }
      : {}),
    ...(typeof data.productRound === 'string' ? { productRound: data.productRound } : {}),
    ...(data.devRevision !== undefined
      ? { devRevision: typeof data.devRevision === 'string' ? data.devRevision : '' }
      : {}),
    ...(data.caseDigest !== undefined
      ? { caseDigest: typeof data.caseDigest === 'string' ? data.caseDigest : '' }
      : {}),
    ...(typeof data.device === 'string' && data.device.trim()
      ? { device: data.device.trim() }
      : {}),
    ...(typeof data.tester === 'string' && data.tester.trim()
      ? { tester: data.tester.trim() }
      : {}),
    ...(typeof data.testRunId === 'string' && data.testRunId.trim()
      ? { testRunId: data.testRunId.trim() }
      : {}),
    ...(screenshots && screenshots.length > 0 ? { screenshots } : {}),
    ...(typeof data.issueId === 'string' && data.issueId.trim()
      ? { issueId: data.issueId.trim() }
      : {}),
  }
}

async function readCaseSign(
  reader: EvidenceReader,
  caseId: string,
  strictRead: boolean,
  issuesOut: string[],
): Promise<ProductIterateCase['walkSign']> {
  try {
    const text = await reader.read(['cases', caseId], 'sign.json')
    if (text === null) return undefined
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error(`cases/${caseId}/sign.json 格式损坏`)
    }
    if (!isRecord(parsed)) throw new Error(`cases/${caseId}/sign.json 内容不是对象`)
    const verdict =
      parsed.verdict === 'PASSED' || parsed.verdict === 'FAILED' ? parsed.verdict : null
    const binding = typeof parsed.binding === 'string' ? parsed.binding : ''
    const at = typeof parsed.at === 'string' ? parsed.at : ''
    if (!verdict || !binding.trim() || !at.trim()) {
      if (reader.requireValidRecords) throw new Error(`cases/${caseId}/sign.json 走查记录不完整`)
      return undefined
    }
    return {
      verdict,
      note: typeof parsed.note === 'string' ? parsed.note : '',
      at,
      binding,
      ...(typeof parsed.signer === 'string' && parsed.signer ? { signer: parsed.signer } : {}),
    }
  } catch (error) {
    if (reader.requireValidRecords || strictRead || error instanceof ProjectFileError) throw error
    if (error instanceof Error && error.message.includes('符号链接')) throw error
    issuesOut.push(error instanceof Error ? error.message : `cases/${caseId}/sign.json 格式损坏`)
    return undefined
  }
}

async function readCaseIssues(
  reader: EvidenceReader,
  featurePath: string,
  caseId: string | undefined,
  screenId: string | undefined,
  strictRead: boolean,
  issuesOut: string[],
): Promise<ProductIterateIssue[]> {
  const segments = issueDir(caseId)
  const files = (await reader.list(segments, 'file'))
    .filter((name) => /^ISSUE-\d{4,}\.md$/.test(name))
    .sort(compareLex)

  const list: ProductIterateIssue[] = []
  for (const fileName of files) {
    let text: string | null = null
    try {
      text = await reader.read(segments, fileName)
    } catch (error) {
      if (strictRead || error instanceof ProjectFileError) throw error
      if (error instanceof Error && error.message.includes('符号链接')) throw error
      issuesOut.push(`问题单 ${fileName} 无法读取`)
      continue
    }
    if (text === null) continue
    const data = extractIssueJson(text, reader.requireValidRecords)
    if (!data) {
      if (strictRead) throw new Error(`问题单 ${fileName} 缺少有效 JSON 数据块`)
      issuesOut.push(`问题单 ${fileName} 缺少有效 JSON 数据块`)
      continue
    }
    const canonicalId = fileName.slice(0, -3)
    if (typeof data.id === 'string' && data.id !== canonicalId) {
      const msg = `问题单 ${fileName} 内部编号（${data.id}）与文件名不一致`
      if (strictRead) throw new Error(msg)
      issuesOut.push(msg)
    }
    if (typeof data.caseId === 'string' && data.caseId && data.caseId !== caseId) {
      const msg = `问题单 ${fileName} 内部用例归属（${data.caseId}）与目录 ${caseId} 不一致`
      if (strictRead) throw new Error(msg)
      issuesOut.push(msg)
    }
    const id = canonicalId
    const rawState = typeof data.state === 'string' ? data.state : 'PENDING_CONFIRM'
    const state = (
      ISSUE_STATE_SET.has(rawState) ? rawState : 'PENDING_CONFIRM'
    ) as ProductIterateIssue['state']
    const occurrences = Array.isArray(data.occurrences) ? data.occurrences : []
    list.push({
      id,
      state,
      open: !TERMINAL_ISSUE_STATES.has(state),
      ...(caseId ? { caseId } : {}),
      caseName: typeof data.caseName === 'string' ? data.caseName : (caseId ?? '自由实机问题'),
      screenId: screenId ?? (typeof data.screenId === 'string' ? data.screenId : undefined),
      ...(typeof data.apkSha256 === 'string' ? { apkSha256: data.apkSha256 } : {}),
      ...(typeof data.appVersion === 'string' ? { appVersion: data.appVersion } : {}),
      ...(typeof data.device === 'string' ? { device: data.device } : {}),
      ...(typeof data.logcatPath === 'string' ? { logcatPath: data.logcatPath } : {}),
      ...(Array.isArray(data.screenshots)
        ? { screenshots: data.screenshots.filter((v): v is string => typeof v === 'string') }
        : {}),
      summary: typeof data.summary === 'string' ? data.summary : '',
      ...(typeof data.expected === 'string' && data.expected ? { expected: data.expected } : {}),
      ...(typeof data.diagnosis === 'string' && data.diagnosis
        ? { diagnosis: data.diagnosis }
        : {}),
      ...(typeof data.plan === 'string' && data.plan ? { plan: data.plan } : {}),
      ...(typeof data.note === 'string' && data.note ? { note: data.note } : {}),
      ...(typeof data.fixVersion === 'string' && data.fixVersion
        ? { fixVersion: data.fixVersion }
        : {}),
      reproductions: countReproductions(occurrences),
      ...(typeof data.createdAt === 'string' && data.createdAt
        ? { createdAt: data.createdAt }
        : {}),
      ...(typeof data.updatedAt === 'string' && data.updatedAt
        ? { updatedAt: data.updatedAt }
        : {}),
      filePath: [featurePath, ...segments, fileName].join('/'),
    })
  }
  return list
}

interface InternalIterateState {
  devRevision: string
  iterateState: JsonRecord
  snapshot: ProductIterateSnapshot
}

async function loadFeatureIterateState(
  workspacePath: string,
  featurePath: string,
  strictRead: boolean,
  runs?: ProductRuns,
): Promise<InternalIterateState> {
  const { featureReal } = await resolveVerifiedFeatureDir(workspacePath, featurePath)
  const { snapshot: casesSnap, iterateState } = await loadFeatureCasesState(
    workspacePath,
    featurePath,
    strictRead,
  )
  runs?.reconcile(workspacePath, iterateState.jobs, 'iterate')
  const snapshot = await projectIterate(
    casesSnap,
    iterateState,
    evidenceReader(featureReal, strictRead),
    strictRead,
  )
  return { iterateState, devRevision: snapshot.devRevision, snapshot }
}

const isApk = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)
function knownBuilds(state: JsonRecord) {
  return new Set(
    (Array.isArray(state.seenBuilds) ? state.seenBuilds : [])
      .filter(isApk)
      .map((b) => b.toLowerCase()),
  )
}
function usableBuild(state: JsonRecord, id: string, round: string, build: string) {
  if (round === 'R1') return true
  const excluded = isRecord(state.previousBuilds) ? state.previousBuilds[id] : undefined
  return isApk(build) && Array.isArray(excluded) && !excluded.includes(build.toLowerCase())
}
function registerBuild(state: JsonRecord, pages: ProductIterateBlock[], hash?: string) {
  const builds = knownBuilds(state)
  if (isApk(state.testedBuild)) builds.add(state.testedBuild.toLowerCase())
  for (const page of pages) {
    if (!usableBuild(state, page.screenId, page.productRound, hash ?? ''))
      throw Error(page.title + ' 已开启新一轮，请安装新包实测，旧包不能签收')
  }
  if (isApk(hash)) builds.add(hash.toLowerCase())
  state.seenBuilds = [...builds]
}

export async function projectIterate(
  casesSnap: ProductCasesSnapshot,
  iterateState: JsonRecord,
  reader: EvidenceReader | null,
  strictRead: boolean,
): Promise<ProductIterateSnapshot> {
  const { featurePath, devRevision = '', issues } = casesSnap
  const round = (value: unknown, fallback: string) => {
    const parsed = productRoundSchema.safeParse(value)
    if (!parsed.success && reader?.requireValidRecords && value !== undefined)
      throw Error('runs/4-iterate/screens.json 轮次无效')
    return parsed.data ?? fallback
  }
  const productRound = round(iterateState.productRound, 'R1')
  if (
    reader?.requireValidRecords &&
    iterateState.screenRounds !== undefined &&
    !isRecord(iterateState.screenRounds)
  )
    throw Error('runs/4-iterate/screens.json 画面轮次无效')
  const screenRounds = isRecord(iterateState.screenRounds) ? iterateState.screenRounds : {}
  const roundFor = (id: string) => {
    // 局部重开后新增的页面从自己的 R1 起步。跨画面验收随功能复核。
    const initial =
      id !== PRODUCT_CASE_UNASSIGNED && Array.isArray(iterateState.roundChanges)
        ? 'R1'
        : productRound
    return round(screenRounds[id], initial)
  }
  const retained = isRecord(iterateState.retainedBaselines) ? iterateState.retainedBaselines : {}
  const signoffs = isRecord(iterateState.screenSignoffs) ? iterateState.screenSignoffs : {}
  const blockById = new Map(casesSnap.blocks.map((b) => [b.screenId, b]))

  // 当前包由最近一次录入显式更新。老项目无 testedBuild 时才从结果时间推导。
  const caseResults = new Map<string, ProductIterateCase['latestResult']>()
  const caseSigns = new Map<string, ProductIterateCase['walkSign']>()
  const allIssues = reader
    ? await readCaseIssues(reader, featurePath, undefined, undefined, strictRead, issues)
    : []
  let latestBuild =
    typeof iterateState.testedBuild === 'string' ? iterateState.testedBuild.trim() : ''
  const pinnedBuild = !!latestBuild
  let latestResultAt = ''

  for (const c of casesSnap.cases) {
    if (!reader) break
    const res = await readLatestCaseResult(reader, c.id, strictRead, issues)
    caseResults.set(c.id, res)
    const sign = await readCaseSign(reader, c.id, strictRead, issues)
    if (sign) caseSigns.set(c.id, sign)
    const caseIssues = await readCaseIssues(reader, featurePath, c.id, c.screen, strictRead, issues)
    allIssues.push(...caseIssues)
    const candidateBuild = res.apkSha256 || res.appVersion || ''
    if (
      !pinnedBuild &&
      candidateBuild &&
      (!latestBuild || (res.at && compareIsoTimestamps(res.at, latestResultAt) >= 0))
    ) {
      latestBuild = candidateBuild
      latestResultAt = res.at ?? ''
    }
  }
  allIssues.sort((a, b) => {
    if (a.open !== b.open) return a.open ? -1 : 1
    return compareLex(b.id, a.id)
  })

  // 构建用例明细（附带最新结果与走查绑定）
  const iterateCases: ProductIterateCase[] = casesSnap.cases.map((c) => {
    const block = blockById.get(c.screen)
    const latestResult = caseResults.get(c.id) ?? { state: 'NOT_RUN' }
    const pageRevision = block?.devRevision ?? ''
    const pageRound = roundFor(c.screen)
    // 老结果可能绑定整功能开发版本。只有同一未重开页面、同一开发基线才沿用旧绑定。
    const old = retained[c.screen]
    const legacyRevision =
      isRecord(old) &&
      pageRound === 'R1' &&
      old.page === pageRevision &&
      typeof old.feature === 'string'
        ? old.feature
        : ''
    const currentBuild = usableBuild(iterateState, c.screen, pageRound, latestBuild)
    const build = latestResult.apkSha256 || latestResult.appVersion
    if (latestResult.state !== 'NOT_RUN') {
      latestResult.stale =
        !pageRevision ||
        !currentBuild ||
        (latestResult.productRound ?? 'R1') !== pageRound ||
        (pageRound !== 'R1' &&
          (!latestResult.apkSha256 ||
            latestResult.devRevision !== pageRevision ||
            latestResult.caseDigest !== c.caseDigest)) ||
        !build ||
        build !== latestBuild ||
        (latestResult.devRevision !== undefined &&
          latestResult.devRevision !== pageRevision &&
          (!devRevision || latestResult.devRevision !== devRevision) &&
          (!legacyRevision || latestResult.devRevision !== legacyRevision)) ||
        (latestResult.caseDigest !== undefined && latestResult.caseDigest !== c.caseDigest)
    }
    const isWalkthrough = c.verify === '人工'
    const walkBinding =
      isWalkthrough && block && pageRevision && currentBuild
        ? fingerprint([
            pageRevision,
            latestBuild,
            block.digest,
            c.id,
            ...(pageRound === 'R1' ? [] : [pageRound]),
          ])
        : undefined
    const walkSign = caseSigns.get(c.id)
    const failedAfterSign = Boolean(
      walkSign &&
      !latestResult.stale &&
      latestResult.state === 'FAILED' &&
      latestResult.at &&
      compareIsoTimestamps(latestResult.at, walkSign.at) >= 0,
    )
    const walkPassed = Boolean(
      isWalkthrough &&
      walkSign &&
      walkBinding &&
      walkSign.verdict === 'PASSED' &&
      (walkSign.binding === walkBinding ||
        (pageRound === 'R1' &&
          block?.digestVersion === 1 &&
          [devRevision, legacyRevision].some(
            (revision) =>
              revision &&
              walkSign.binding === fingerprint([revision, latestBuild, block.digest, c.id]),
          ))) &&
      !failedAfterSign,
    )
    return {
      id: c.id,
      screen: c.screen,
      screenTitle: block?.title ?? c.screen,
      type: c.type,
      round: c.round,
      testRound: c.testRound,
      devRevision: pageRevision,
      caseDigest: c.caseDigest,
      verify: c.verify,
      name: c.name,
      given: c.given,
      when: c.when,
      then: c.then,
      latestResult,
      isWalkthrough,
      ...(walkBinding ? { walkBinding } : {}),
      ...(walkSign ? { walkSign } : {}),
      walkPassed,
    }
  })

  // 解析画面对照记录
  const rawComparisons = isRecord(iterateState.comparisons) ? iterateState.comparisons : {}
  const blocks: ProductIterateBlock[] = casesSnap.blocks.map((block) => {
    const members = iterateCases.filter((c) => c.screen === block.screenId)
    const machine = members.filter((c) => c.verify !== '人工')
    const machinePassed = machine.filter(
      (c) => !c.latestResult.stale && c.latestResult.state === 'PASSED',
    ).length
    const machineFailed = machine.filter(
      (c) => !c.latestResult.stale && c.latestResult.state === 'FAILED',
    ).length
    const walks = members.filter((c) => c.isWalkthrough)
    const walkPassed = walks.filter((c) => c.walkPassed).length
    const openIssues = allIssues.filter((i) => i.open && i.screenId === block.screenId).length
    const needsComparison = !block.isUnassigned

    const rawAudit = isRecord(rawComparisons[block.screenId])
      ? (rawComparisons[block.screenId] as JsonRecord)
      : null
    const auditDesign = rawAudit && typeof rawAudit.design === 'string' ? rawAudit.design : ''
    const auditBuild = rawAudit && typeof rawAudit.build === 'string' ? rawAudit.build : ''
    const claudeObj = rawAudit && isRecord(rawAudit.claude) ? (rawAudit.claude as JsonRecord) : null
    const conclusion =
      (claudeObj && typeof claudeObj.conclusion === 'string' && claudeObj.conclusion) ||
      (rawAudit && typeof rawAudit.conclusion === 'string' ? rawAudit.conclusion : '')
    const auditNote =
      (claudeObj && typeof claudeObj.note === 'string' && claudeObj.note) ||
      (rawAudit && typeof rawAudit.note === 'string' ? rawAudit.note : undefined)
    const rawItems = rawAudit && Array.isArray(rawAudit.items) ? rawAudit.items : []
    const items = rawItems
      .filter((it): it is JsonRecord => isRecord(it) && typeof it.item === 'string')
      .map((it) => ({
        item: String(it.item),
        target: typeof it.target === 'string' ? it.target : '',
        actual: typeof it.actual === 'string' ? it.actual : '',
        verdict: (it.verdict === '一致' || it.verdict === '不一致' || it.verdict === '拿不准'
          ? it.verdict
          : '拿不准') as '一致' | '不一致' | '拿不准',
        severity: (it.severity === '无' ||
        it.severity === '轻微' ||
        it.severity === '一般' ||
        it.severity === '严重'
          ? it.severity
          : '无') as '无' | '轻微' | '一般' | '严重',
      }))
    const differencesCount = items.filter((it) => it.verdict !== '一致').length
    const designMatches =
      block.designConfirmed &&
      Boolean(block.designDigest) &&
      auditDesign === block.designDigest &&
      (rawAudit?.digestVersion ?? 1) === block.digestVersion &&
      (rawAudit?.devRevision === undefined || rawAudit.devRevision === block.devRevision)
    const pageRound = roundFor(block.screenId)
    const requiresNewBuild = !usableBuild(iterateState, block.screenId, pageRound, latestBuild)
    const buildMatches =
      !requiresNewBuild &&
      (rawAudit?.productRound ?? 'R1') === pageRound &&
      (latestBuild ? auditBuild === latestBuild : !auditBuild)
    const valid = Boolean(
      block.developmentDone && rawAudit && conclusion && designMatches && buildMatches,
    )
    const checked = Boolean(valid && conclusion === '可交用户验收')

    const testLabel =
      machine.length === 0
        ? '无机器用例'
        : machineFailed > 0
          ? `${machinePassed}/${machine.length} · ${machineFailed} 失败`
          : machinePassed === machine.length
            ? `✓ ${machine.length}/${machine.length} 全过`
            : machinePassed > 0
              ? `${machinePassed}/${machine.length} 通过`
              : '未测'

    const checkLabel = !needsComparison
      ? '跨画面'
      : checked
        ? '✓ 已核对'
        : valid && differencesCount > 0
          ? `有差异 ${differencesCount}`
          : valid
            ? conclusion
            : '待对照'

    const revision = fingerprint([
      pageRound,
      block.screenId,
      block.devRevision,
      block.digest,
      block.confirmationId,
      latestBuild,
      rawAudit,
      members.map((c) => [c.id, c.latestResult, c.walkSign]),
      allIssues
        .filter((i) => i.screenId === block.screenId)
        .map((i) => [i.id, i.state, i.updatedAt]),
    ])
    const casesConfirmed = checklistReady(
      members.length,
      checklistQuestions(casesSnap.questions, block.screenId),
    )
    const ready =
      !!block.developmentDone &&
      casesConfirmed &&
      !!latestBuild &&
      !requiresNewBuild &&
      machine.length + walks.length > 0 &&
      machinePassed === machine.length &&
      walkPassed === walks.length &&
      !openIssues &&
      (!needsComparison || checked)
    const sign = signoffs[block.screenId]
    const accepted =
      ready && isRecord(sign) && sign.productRound === pageRound && sign.revision === revision
    return {
      productRound: pageRound,
      requiresNewBuild,
      digestVersion: block.digestVersion,
      devRevision: block.devRevision ?? '',
      developmentDone: !!block.developmentDone,
      revision,
      ready,
      accepted,
      ...(accepted && typeof sign.signedAt === 'string' ? { signedAt: sign.signedAt } : {}),
      screenId: block.screenId,
      title: block.title,
      isUnassigned: block.isUnassigned,
      designDigest: block.designDigest,
      casesDigest: block.digest,
      casesConfirmed,
      machineTotal: machine.length,
      machinePassed,
      machineFailed,
      walkTotal: walks.length,
      walkPassed,
      needsComparison,
      comparison: {
        digestVersion: block.digestVersion,
        screenId: block.screenId,
        valid,
        checked,
        conclusion: valid ? conclusion : '未对照',
        ...(valid && auditNote ? { note: auditNote } : {}),
        ...(valid && rawAudit && typeof rawAudit.at === 'string' ? { at: rawAudit.at } : {}),
        ...(auditDesign ? { designDigest: auditDesign } : {}),
        ...(auditBuild ? { build: auditBuild } : {}),
        differencesCount: valid ? differencesCount : 0,
        items: valid ? items : [],
      },
      openIssues,
      testLabel,
      checkLabel,
    }
  })

  // 解析迭代队列任务
  const rawJobs = isRecord(iterateState.jobs) ? iterateState.jobs : {}
  const jobs: ProductIterateJob[] = Object.entries(rawJobs)
    .filter((entry): entry is [string, JsonRecord] => isRecord(entry[1]))
    .sort(([, a], [, b]) => {
      const oa = typeof a.order === 'number' ? a.order : 0
      const ob = typeof b.order === 'number' ? b.order : 0
      return ob - oa
    })
    .map(([jobId, job]) => {
      const rawKind = typeof job.kind === 'string' ? job.kind : 'retest'
      const kind = (
        rawKind === 'retest' ||
        rawKind === 'repair' ||
        rawKind === 'compare' ||
        rawKind === 'install'
          ? rawKind
          : 'retest'
      ) as ProductIterateJob['kind']
      const screens = isRecord(job.screens)
        ? Object.keys(job.screens)
        : Array.isArray(job.screens)
          ? job.screens.filter((s): s is string => typeof s === 'string')
          : []
      const cases = Array.isArray(job.cases)
        ? job.cases.filter((c): c is string => typeof c === 'string')
        : []
      return {
        jobId,
        ...runFields(job),
        kind,
        status: typeof job.status === 'string' ? job.status : '排队中',
        label: typeof job.label === 'string' ? job.label : `${casesSnap.featureName} · ${kind}`,
        screens,
        cases,
        ...(typeof job.detail === 'string' && job.detail.trim()
          ? { detail: job.detail.trim().slice(0, 240) }
          : {}),
        ...(typeof job.startedAt === 'string' ? { startedAt: job.startedAt } : {}),
      }
    })

  // 汇总统计与 6 项最终签收门禁
  const machineTotal = blocks.reduce((sum, b) => sum + b.machineTotal, 0)
  const machinePassed = blocks.reduce((sum, b) => sum + b.machinePassed, 0)
  const machineFailed = blocks.reduce((sum, b) => sum + b.machineFailed, 0)
  const openIssuesCount = allIssues.filter((i) => i.open).length
  const compareBlocks = blocks.filter((b) => b.needsComparison)
  const totalCompareScreens = compareBlocks.length
  const comparedScreens = compareBlocks.filter((b) => b.comparison.checked).length
  const walkTotal = blocks.reduce((sum, b) => sum + b.walkTotal, 0)
  const walkPassed = blocks.reduce((sum, b) => sum + b.walkPassed, 0)

  const hasTests = machineTotal + walkTotal > 0 && casesSnap.totalCases > 0
  const machineOk =
    hasTests && !!latestBuild && machinePassed === machineTotal && machineFailed === 0
  const issuesOk = openIssuesCount === 0
  const compareOk = comparedScreens === totalCompareScreens
  const walkOk = walkPassed === walkTotal

  const gateChecks: ProductIterateSnapshot['gateChecks'] = [
    {
      key: 'develop',
      label: '② 开发整功能复核',
      ok: casesSnap.developmentDone,
      detail: casesSnap.developmentDone ? '已通过' : '需先完成 ② 开发整功能复核',
    },
    {
      key: 'cases',
      label: '③ 验收清单',
      ok: casesSnap.stationPassed,
      detail: casesSnap.stationPassed
        ? `免审直通 · ${casesSnap.totalCases} 项`
        : casesSnap.questions.length
          ? '③ 规则歧义待拍板'
          : '③ 验收清单为空',
    },
    {
      key: 'machine',
      label: '必测机器用例',
      ok: machineOk,
      detail: !hasTests
        ? '至少需要一条必测用例'
        : !latestBuild
          ? '缺少当前实测包标识'
          : machineTotal === 0
            ? '仅人工走查'
            : machineOk
              ? `${machinePassed}/${machineTotal} 全部通过`
              : `已过 ${machinePassed}/${machineTotal}，失败 ${machineFailed}`,
    },
    {
      key: 'issues',
      label: '回归问题单清零',
      ok: issuesOk,
      detail: issuesOk ? '无未关闭问题单' : `还有 ${openIssuesCount} 张未关闭问题单`,
    },
    {
      key: 'compare',
      label: '实际与设计对照',
      ok: compareOk,
      detail: compareOk
        ? `${comparedScreens}/${totalCompareScreens} 画面已核对`
        : `还有 ${totalCompareScreens - comparedScreens} 个画面待核对`,
    },
    {
      key: 'walkthrough',
      label: '人工走查签核',
      ok: walkOk,
      detail: walkOk
        ? `${walkPassed}/${walkTotal} 条已通过`
        : `还有 ${walkTotal - walkPassed} 条待走查通过`,
    },
  ]

  // 单页功能沿用一次本人签收，同时落下该页和功能签收。多页功能须逐页完成签收。
  const missingPages = compareBlocks.filter(
    (b) => !b.ready || (compareBlocks.length > 1 && !b.accepted),
  )
  if (missingPages.length)
    gateChecks.push({
      key: 'screens',
      label: '单页签收',
      ok: false,
      detail: '尚未通过单页验收：' + missingPages.map((b) => b.title).join('、'),
    })
  const reasons = gateChecks.filter((g) => !g.ok).map((g) => g.detail)
  const ready = reasons.length === 0

  const evidenceRevision = fingerprint([
    devRevision,
    isRecord(iterateState.confirmed) ? iterateState.confirmed : {},
    latestBuild,
    rawComparisons,
    allIssues.map((i) => [i.id, i.state, i.updatedAt ?? '']),
    iterateCases.filter((c) => c.isWalkthrough).map((c) => [c.id, c.walkSign ?? null]),
    iterateCases.map((c) => [
      c.id,
      c.latestResult.state,
      c.latestResult.at ?? '',
      c.latestResult.testRunId ?? '',
    ]),
  ])

  const revision = fingerprint([
    productRound,
    evidenceRevision,
    blocks.map((b) => [b.screenId, b.revision]).sort(([a], [b]) => compareLex(a, b)),
  ])
  const rawFinal = iterateState.final
  const finalRevision =
    typeof rawFinal === 'string'
      ? rawFinal
      : isRecord(rawFinal) && typeof rawFinal.revision === 'string'
        ? rawFinal.revision
        : ''
  const finalMeta = isRecord(iterateState.finalMeta)
    ? (iterateState.finalMeta as JsonRecord)
    : isRecord(rawFinal)
      ? rawFinal
      : null
  const accepted =
    ready &&
    (finalRevision === revision ||
      (!finalMeta?.productRound && productRound === 'R1' && finalRevision === evidenceRevision)) &&
    (!finalMeta?.devRevision || finalMeta.devRevision === devRevision) &&
    (!finalMeta?.productRound || finalMeta.productRound === productRound)
  const finalSignedAt =
    accepted && finalMeta && typeof finalMeta.signedAt === 'string' ? finalMeta.signedAt : undefined
  const finalNote =
    accepted && finalMeta && typeof finalMeta.note === 'string' && finalMeta.note.trim()
      ? finalMeta.note.trim()
      : undefined

  const badge = accepted
    ? '✓ 已验收签收'
    : !casesSnap.developmentDone
      ? '待完成 ② 开发'
      : !casesSnap.stationPassed
        ? casesSnap.questions.length
          ? '③ 规则歧义待拍板'
          : '③ 验收清单为空'
        : machineFailed > 0
          ? `${machineFailed} 条失败`
          : openIssuesCount > 0
            ? `${openIssuesCount} 问题待修`
            : !machineOk
              ? '待真机测试'
              : !compareOk
                ? '待对照核对'
                : !walkOk
                  ? '待人工走查'
                  : '待本人签收'

  const buildInfo = [...caseResults.values()]
    .filter((r) => (r.apkSha256 || r.appVersion) === latestBuild)
    .sort((a, b) => compareIsoTimestamps(b.at, a.at))[0]
  return {
    appVersion:
      typeof iterateState.appVersion === 'string' ? iterateState.appVersion : buildInfo?.appVersion,
    device: typeof iterateState.device === 'string' ? iterateState.device : buildInfo?.device,
    productRound,
    devRevision,
    featurePath,
    featureId: casesSnap.featureId,
    featureName: casesSnap.featureName,
    testedBuild: latestBuild,
    developmentDone: casesSnap.developmentDone,
    checklistReady: casesSnap.stationPassed,
    blocks,
    cases: iterateCases,
    issuesList: allIssues,
    jobs,
    machineTotal,
    machinePassed,
    machineFailed,
    openIssuesCount,
    comparedScreens,
    totalCompareScreens,
    walkTotal,
    walkPassed,
    gateChecks,
    reasons,
    revision,
    ready,
    accepted,
    ...(finalSignedAt ? { finalSignedAt } : {}),
    ...(finalNote ? { finalNote } : {}),
    badge,
    issues,
  }
}

// 调用方已持有产品根锁。只查看目录与文件名，包括已删除用例，避免跨功能编号冲突。
async function allocateNextIssueId(productReal: string): Promise<string> {
  const reader = evidenceReader(productReal, false)
  let max = 0n
  async function inspect(dir: string[]) {
    for (const name of await reader.list(dir, 'file')) {
      const match = /^ISSUE-(\d+)\.md$/.exec(name)
      if (match && BigInt(match[1]) > max) max = BigInt(match[1])
    }
  }
  async function visit(path: string[]): Promise<void> {
    const dirs = await reader.list(path, 'directory')
    if (dirs.includes('runs')) await inspect([...path, ...issueDir()])
    for (const root of [['cases'], ['runs', '3-cases', 'removed']]) {
      if (!dirs.includes(root[0])) continue
      const base = [...path, ...root]
      for (const id of await reader.list(base, 'directory')) await inspect([...base, id, 'issues'])
    }
    if (path.length >= MAX_DEPTH) return
    for (const name of dirs) {
      if (RESERVED.has(name) || (!path.length && name === '_shared')) continue
      await visit([...path, name])
    }
  }
  await visit([])
  return 'ISSUE-' + String(max + 1n).padStart(4, '0')
}

function buildIteratePrompt(
  snap: ProductIterateSnapshot,
  action: Extract<ProductIterateAction, { action: 'dispatch' }>,
  jobId: string,
  targetScreens: ProductIterateBlock[],
  targetCases: ProductIterateCase[],
): string {
  const kindLabel: Record<typeof action.kind, string> = {
    retest: '真机实测 / 重测',
    repair: '定位并修复回归问题',
    compare: '实际画面与第 1 站设计定稿对照',
    install: '保数据构建安装调试包',
  }
  const lines: string[] = [
    `请为 App 开发功能「${snap.featureName}」（${snap.featureId}）执行 ④ 迭代与验收任务（${kindLabel[action.kind]}，jobId: ${jobId}）。`,
    `- 功能目录：\`${snap.featurePath}\``,
    `- 目标画面：${targetScreens.map((b) => `${b.title}（${b.screenId}）`).join('、') || '全功能'}`,
  ]
  if (action.device) lines.push('仅操作当前已授权真机 ' + action.device + '，若切换或断开则停止。')
  for (const issue of snap.issuesList.filter((i) => action.issueIds?.includes(i.id)))
    lines.push('问题单 ' + issue.id + ' · ' + issue.filePath + ' · ' + issue.summary)
  for (const c of targetCases) lines.push('验收项 ' + c.id + ' · ' + c.screenTitle + ' · ' + c.name)
  if (action.note?.trim()) {
    lines.push(`- 补充说明：${action.note.trim()}`)
  }
  lines.push(
    '只调用 appdev_report_iterate 一次回传 jobId 和本轮结果，禁止直接改写产品账本、代签或捏造结果。失败只报 failure。',
  )
  if (action.kind === 'repair')
    lines.push(
      '定位并修复所列问题，issues 逐单写明原因与修复说明，修好转 RETEST，阻塞转 BLOCKED。不要装包。',
    )
  else if (action.kind === 'compare')
    lines.push(
      '对照当前实测包 ' +
        snap.testedBuild +
        ' 与定稿 screens、mockups，逐画面回传 comparisons，含 screenId、conclusion 和差异。',
    )
  else {
    if (action.kind === 'install')
      lines.push(
        '编译最新调试包，adb install -r 保数据覆盖安装，不得卸载或清数据。确认启动与数据保留后自动复测。',
      )
    lines.push(
      '在真机执行全部列出的自动项，回传实测包 apkSha256、appVersion、device（序列号），results 逐项填写 caseId、state、note、screenshots（保存到功能目录 runs/4-iterate/evidence/ 下，填功能相对路径）。逐单验证问题，issues 中通过转 ACCEPTANCE，未修复转 CONFIRMED。',
    )
  }
  return lines.join('\n')
}

export async function readProductIterate(
  input: { workspacePath: string; featurePath: string },
  options: ProductIterateActionOptions = {},
): Promise<ProductIterateSnapshot> {
  const loaded = await loadFeatureIterateState(
    input.workspacePath,
    input.featurePath,
    false,
    options.runs,
  )
  const { featureReal } = await resolveVerifiedFeatureDir(input.workspacePath, input.featurePath)
  const snap = loaded.snapshot
  snap.signoffs = await readSignoffs(
    evidenceReader(featureReal, false),
    snap.featureId,
    loaded.iterateState,
    snap.issues,
  )
  return snap
}

function requireDeveloped(snapshot: ProductIterateSnapshot, id: string) {
  const page = snapshot.blocks.find((b) => b.screenId === id)
  if (!page?.developmentDone) throw Error('需先完成当前页面开发：' + id)
  return page
}
type EvidenceAction = Extract<
  ProductIterateAction,
  { action: 'createIssue' | 'recordResult' | 'recordComparison' | 'updateIssue' }
>
function evidenceBatch(
  loaded: InternalIterateState,
  featureReal: string,
  productReal: string,
  runs?: ProductRuns,
) {
  const { snapshot, iterateState } = loaded
  const nowIso = new Date().toISOString()
  const developedPage = (id: string) => requireDeveloped(snapshot, id)
  const entries: [string, JsonRecord | string | Uint8Array][] = []
  const put = (dir: string[], name: string, content: JsonRecord | string | Uint8Array) => {
    entries.push([[snapshot.featurePath, ...dir, name].join('/'), content])
  }
  const changedPages = new Set<string>()
  let lastId: bigint | undefined
  const allocate = async () => {
    if (lastId === undefined) lastId = BigInt((await allocateNextIssueId(productReal)).slice(6))
    else lastId++
    return 'ISSUE-' + String(lastId).padStart(4, '0')
  }
  async function stage(input: EvidenceAction): Promise<ProductIterateResult> {
    if (input.action === 'createIssue') {
      if (input.caseId !== undefined) assertSafeCaseId(input.caseId)
      const linked = input.caseId ? snapshot.cases.find((c) => c.id === input.caseId) : undefined
      if (input.caseId && (!linked || (input.screenId && input.screenId !== linked.screen)))
        throw new Error('问题单关联用例或页面不匹配')
      if (input.screenId !== undefined) {
        assertSafeScreenId(input.screenId)
        if (
          !snapshot.blocks.some(
            (b) => !b.isUnassigned && b.screenId === input.screenId && b.designDigest,
          )
        )
          throw new Error('未找到问题单关联页面')
      }
      const id = await allocate()
      let png: Buffer | undefined
      let logcat = ''
      let device = input.device
      if (input.capture) {
        const phone = runs?.device?.()
        if (!phone || (device && phone.serial !== device))
          throw Error('真机未连接或已切换，可用文字或上传截图记问题')
        device = phone.serial
        ;({ png, logcat } = await phone.capture())
      } else if (input.pngBase64) png = Buffer.from(input.pngBase64, 'base64')
      const dir = ['runs', '4-iterate', 'evidence', id]
      if (png) {
        if (
          png.length > 12 * 1024 * 1024 ||
          png.length < 33 ||
          readImageHeader(png).mediaType !== 'image/png' ||
          png.toString('ascii', png.length - 8, png.length - 4) !== 'IEND'
        )
          throw Error('截图须为有效 PNG，最大 12 MB')
        put(dir, 'frame.png', png)
      }
      if (logcat) put(dir, 'logcat.txt', logcat)
      const data = {
        device: device ?? snapshot.device,
        id,
        featureId: snapshot.featureId,
        state: 'PENDING_CONFIRM',
        summary: input.summary.trim(),
        caseId: linked?.id,
        caseName: linked?.name,
        expected: linked?.then,
        screenId: linked?.screen ?? input.screenId,
        apkSha256:
          input.apkSha256?.trim() ||
          (/^[a-f0-9]{64}$/i.test(snapshot.testedBuild) ? snapshot.testedBuild : undefined),
        appVersion: input.appVersion?.trim() || snapshot.appVersion,
        screenshots: png ? [dir.join('/') + '/frame.png'] : input.screenshots,
        logcatPath: logcat ? dir.join('/') + '/logcat.txt' : input.logcatPath,
        createdAt: nowIso,
        updatedAt: nowIso,
        occurrences: [{ at: nowIso, source: 'studio' }],
        history: [],
      }
      if (data.screenId) changedPages.add(data.screenId)
      put(issueDir(input.caseId), id + '.md', renderIssueMarkdown(data))
      return {
        ok: true,
        action: input.action,
        featurePath: input.featurePath,
        issueId: id,
        caseId: linked?.id,
        message: '已登记实机问题单 ' + id + (input.capture && !logcat ? '（未取得 logcat）' : ''),
      }
    }

    if (input.action === 'recordResult') {
      assertSafeCaseId(input.caseId)
      const targetCase = snapshot.cases.find((c) => c.id === input.caseId)
      if (!targetCase) throw new Error(`未找到用例：${input.caseId}`)

      const page = developedPage(targetCase.screen)
      changedPages.add(page.screenId)
      registerBuild(iterateState, [page], input.apkSha256)
      const testRunId = `studio-${randomUUID().slice(0, 12)}`
      let createdIssueId: string | undefined
      if (input.state === 'FAILED' && input.openIssue !== false) {
        const existingOpen = snapshot.issuesList.find((i) => i.open && i.caseId === targetCase.id)
        const occurrence = {
          testRunId,
          at: nowIso,
          apkSha256: input.apkSha256,
          appVersion: input.appVersion?.trim() || 'local',
          device: input.device?.trim() || 'manual',
          reason: input.note.trim() || '实测未通过',
          screenshots: input.screenshots,
          source: 'studio',
          executionId: `${testRunId}:${targetCase.id}:1`,
        }
        if (existingOpen) {
          createdIssueId = existingOpen.id
          const rawMd = await readRegularTextStrict(
            featureReal,
            ['cases', targetCase.id, 'issues'],
            `${existingOpen.id}.md`,
          )
          const prevJson = (rawMd ? extractIssueJson(rawMd) : null) ?? {}
          const prevOccurrences = Array.isArray(prevJson.occurrences) ? prevJson.occurrences : []
          const updatedJson: JsonRecord = {
            ...prevJson,
            id: existingOpen.id,
            caseId: targetCase.id,
            caseName: targetCase.name,
            state: 'CONFIRMED',
            screenshots: input.screenshots ?? prevJson.screenshots,
            device: input.device,
            apkSha256: input.apkSha256,
            appVersion: input.appVersion,
            featureId: snapshot.featureId,
            summary: input.note.trim() || existingOpen.summary,
            occurrences: [...prevOccurrences, occurrence],
            updatedAt: nowIso,
          }
          put(
            ['cases', targetCase.id, 'issues'],
            `${existingOpen.id}.md`,
            renderIssueMarkdown(updatedJson),
          )
        } else {
          createdIssueId = await allocate()
          const issueData: JsonRecord = {
            id: createdIssueId,
            state: 'PENDING_CONFIRM',
            featureId: snapshot.featureId,
            caseId: targetCase.id,
            caseName: targetCase.name,
            screenshots: input.screenshots,
            device: input.device,
            apkSha256: input.apkSha256,
            appVersion: input.appVersion,
            checkId: `${targetCase.id}-STUDIO`,
            checkText: targetCase.then,
            expected: targetCase.then,
            summary: input.note.trim() || '实测未通过',
            createdAt: nowIso,
            updatedAt: nowIso,
            occurrences: [occurrence],
            history: [],
          }
          put(
            ['cases', targetCase.id, 'issues'],
            `${createdIssueId}.md`,
            renderIssueMarkdown(issueData),
          )
        }
      }

      const resultPayload: JsonRecord = {
        productRound: page.productRound,
        caseId: targetCase.id,
        state: input.state,
        note: input.note.trim(),
        at: nowIso,
        ...(input.appVersion?.trim() ? { appVersion: input.appVersion.trim() } : {}),
        ...(input.device?.trim() ? { device: input.device.trim() } : {}),
        apkSha256: input.apkSha256?.trim(),
        devRevision: input.devRevision ?? page.devRevision,
        caseDigest: input.caseDigest ?? targetCase.caseDigest,
        screenshots: input.screenshots,
        tester: 'Studio',
        testRunId,
        ...(createdIssueId ? { issueId: createdIssueId } : {}),
      }
      put(['cases', targetCase.id, 'results', 'latest'], 'result.json', resultPayload)
      const build = input.apkSha256?.trim() || input.appVersion?.trim()
      if (build)
        Object.assign(iterateState, {
          testedBuild: build,
          appVersion: input.appVersion,
          device: input.device,
        })
      return {
        ok: true,
        action: 'recordResult',
        featurePath: input.featurePath,
        caseId: targetCase.id,
        ...(createdIssueId ? { issueId: createdIssueId } : {}),
        message: createdIssueId
          ? `已记录 ${targetCase.id} 实测失败，并登记问题单 ${createdIssueId}`
          : `已记录 ${targetCase.id} 实测结果：${input.state}`,
      }
    }

    if (input.action === 'updateIssue') {
      if (input.caseId !== undefined) assertSafeCaseId(input.caseId)
      if (!ISSUE_ID_RE.test(input.issueId)) throw new Error('问题单编号格式无效')
      const rawMd = await readRegularTextStrict(
        featureReal,
        issueDir(input.caseId),
        `${input.issueId}.md`,
      )
      if (rawMd === null) throw new Error(`未找到问题单：${input.issueId}`)
      const prevData = extractIssueJson(rawMd)
      if (!prevData) throw new Error(`问题单 ${input.issueId} 缺少有效 JSON 数据块`)

      const issue = snapshot.issuesList.find(
        (i) => i.id === input.issueId && i.caseId === input.caseId,
      )
      if (issue?.screenId) changedPages.add(issue.screenId)
      const prevState = typeof prevData.state === 'string' ? prevData.state : 'PENDING_CONFIRM'
      const prevHistory = Array.isArray(prevData.history) ? prevData.history : []
      const nextHistory = [
        ...prevHistory,
        {
          at: nowIso,
          from: prevState,
          to: input.nextState,
          ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        },
      ]
      const updatedData: JsonRecord = {
        ...prevData,
        id: input.issueId,
        ...(input.caseId ? { caseId: input.caseId } : {}),
        state: input.nextState,
        updatedAt: nowIso,
        history: nextHistory,
        ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        ...(input.diagnosis?.trim() ? { diagnosis: input.diagnosis.trim() } : {}),
        ...(input.plan?.trim() ? { plan: input.plan.trim() } : {}),
        ...(input.fixVersion?.trim() ? { fixVersion: input.fixVersion.trim() } : {}),
      }
      put(issueDir(input.caseId), `${input.issueId}.md`, renderIssueMarkdown(updatedData))

      return {
        ok: true,
        action: 'updateIssue',
        featurePath: input.featurePath,
        caseId: input.caseId,
        issueId: input.issueId,
        message: `已更新问题单 ${input.issueId} 状态为「${ISSUE_STATE_LABEL[input.nextState] ?? input.nextState}」`,
      }
    }

    if (input.action === 'recordComparison') {
      assertSafeScreenId(input.screenId)
      const block = snapshot.blocks.find((b) => b.screenId === input.screenId && !b.isUnassigned)
      if (!block) throw new Error(`未找到可对照的画面：${input.screenId}`)
      developedPage(input.screenId)
      if (block.requiresNewBuild) throw Error('请先安装新包实测后再对照')
      if (!block.designDigest) {
        throw new Error(`「${block.title}」缺少第 1 站定稿效果图或规格，无法记录对照结论`)
      }
      if (input.expectedDesignDigest !== block.designDigest) {
        throw new Error('画面定稿设计已变化，请刷新后再记录对照结果')
      }
      const comparisons = isRecord(iterateState.comparisons) ? { ...iterateState.comparisons } : {}
      const prevComp = isRecord(comparisons[input.screenId])
        ? (comparisons[input.screenId] as JsonRecord)
        : null
      const preservedItems =
        input.items !== undefined
          ? input.items
          : prevComp &&
              block.comparison.valid &&
              prevComp.design === block.designDigest &&
              (prevComp.build ?? '') === snapshot.testedBuild &&
              Array.isArray(prevComp.items)
            ? prevComp.items
            : []
      comparisons[input.screenId] = {
        productRound: block.productRound,
        screen: input.screenId,
        design: block.designDigest,
        digestVersion: block.digestVersion,
        devRevision: block.devRevision,
        build: snapshot.testedBuild,
        at: nowIso,
        items: preservedItems,
        claude: {
          conclusion: input.conclusion,
          ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        },
      }
      changedPages.add(input.screenId)
      iterateState.comparisons = comparisons
      return {
        ok: true,
        action: 'recordComparison',
        featurePath: input.featurePath,
        message: `已记录「${block.title}」对照结论：${input.conclusion}`,
      }
    }

    throw Error('未知实测动作')
  }
  function flush(walkScreen?: string) {
    if (walkScreen) changedPages.add(walkScreen)
    if (isRecord(iterateState.screenSignoffs)) {
      // 换包仍按整功能单包门禁处理，防止切回旧包后签收自动复活。
      if (iterateState.testedBuild && iterateState.testedBuild !== snapshot.testedBuild)
        iterateState.screenSignoffs = {}
      else for (const id of changedPages) delete iterateState.screenSignoffs[id]
    }
    delete iterateState.final
    delete iterateState.finalMeta
    put(['runs', '4-iterate'], 'screens.json', iterateState)
    put(['runs', '4-iterate'], 'station.json', { status: '待验收', updatedAt: nowIso })
  }
  return { entries, stage, flush }
}

async function roundImpact(
  input: ProductRoundPreviewInput,
  loaded: InternalIterateState,
  featureReal: string,
) {
  const { snapshot, iterateState } = loaded
  const { featurePath, issueId } = input
  const source = issueId ? snapshot.issuesList.filter((i) => i.id === issueId) : []
  if (issueId && (source.length !== 1 || !source[0].open)) throw Error('问题单已变化，请重新预览')
  const owner = source[0]?.screenId
  const screenId = owner && owner !== PRODUCT_CASE_UNASSIGNED ? owner : input.screenId
  if (issueId && input.screenId && owner !== input.screenId) throw Error('问题单与页面不匹配')
  if (screenId !== undefined) assertSafeScreenId(screenId)
  const pages = snapshot.blocks.filter((b) => !b.isUnassigned)
  const targets = pages.filter((b) => !screenId || b.screenId === screenId)
  if (!targets.length) throw Error('未找到可重开的页面')
  const from = screenId ? targets[0].productRound : snapshot.productRound
  const to = nextProductRound(from)
  const describe = ({ screenId, title, productRound, accepted }: ProductIterateBlock) => ({
    screenId,
    title,
    productRound,
    accepted,
  })
  const impact = {
    featurePath,
    screenId,
    issueId,
    from,
    to,
    affected: targets.map(describe),
    unaffected: pages.filter((p) => !targets.includes(p)).map(describe),
    cases: snapshot.cases
      .filter(
        (c) => c.screen === PRODUCT_CASE_UNASSIGNED || targets.some((p) => p.screenId === c.screen),
      )
      .map(({ id, name, screen }) => ({ id, name, screen })),
    comparisons: targets
      .filter((p) => p.needsComparison)
      .map((p) => ({
        screenId: p.screenId,
        title: p.title,
        items: p.comparison.items.map((i) => i.item),
      })),
  }
  const review = await readJsonFileStrict(featureReal, ['runs', '1-define'], 'review.json')
  const dev = await readJsonFileStrict(featureReal, ['runs', '2-develop'], 'screens.json')
  const revision = fingerprint([
    snapshot.featureId,
    snapshot.revision,
    impact,
    review,
    dev,
    iterateState,
    source,
  ])
  return { preview: { ...impact, revision }, review, dev }
}

export async function previewProductRound(
  input: ProductRoundPreviewInput,
  options: ProductIterateActionOptions = {},
): Promise<ProductRoundPreview> {
  const { workspacePath, featurePath } = input
  options.assertCurrent?.()
  const { productReal, featureReal } = await resolveVerifiedFeatureDir(workspacePath, featurePath)
  return withProductFeatureLock(productReal, featureReal, async () => {
    const loaded = await loadFeatureIterateState(workspacePath, featurePath, true, options.runs)
    const { preview } = await roundImpact(input, loaded, featureReal)
    options.assertCurrent?.()
    return preview
  })
}

async function startRound(
  input: Extract<ProductIterateAction, { action: 'startRound' }>,
  loaded: InternalIterateState,
  featureReal: string,
  productReal: string,
  now: string,
  check?: () => void,
): Promise<ProductIterateResult> {
  const { preview, review, dev } = await roundImpact(input, loaded, featureReal)
  if (preview.revision !== input.expectedRevision)
    throw Error('影响范围或验收依据已变化，请重新预览')
  const { snapshot, iterateState } = loaded
  const { affected, unaffected, featurePath, to, from, issueId } = preview
  const ids = affected.map((p) => p.screenId)
  const latest = getLatestJobByScreen(isRecord(dev.jobs) ? dev.jobs : {})
  const screens = isRecord(review.screens) ? { ...review.screens } : {}
  const comparisons = isRecord(iterateState.comparisons) ? { ...iterateState.comparisons } : {}
  const screenRounds = isRecord(iterateState.screenRounds) ? { ...iterateState.screenRounds } : {}
  const previousBuilds = isRecord(iterateState.previousBuilds)
    ? { ...iterateState.previousBuilds }
    : {}
  const seen = knownBuilds(iterateState)
  const history = await readSignoffs(
    evidenceReader(featureReal, false),
    snapshot.featureId,
    iterateState,
    snapshot.issues,
  )
  for (const value of [
    snapshot.testedBuild,
    ...snapshot.cases.map((c) => c.latestResult.apkSha256),
    ...snapshot.blocks.map((p) => p.comparison.build),
    ...snapshot.issuesList.map((i) => i.apkSha256),
    ...history.map((s) => s.testedBuild),
  ])
    if (isApk(value)) seen.add(value.toLowerCase())
  // 固定未选中页的原轮次，避免它们继承推进后的功能汇总轮次。
  const retainedBaselines = isRecord(iterateState.retainedBaselines)
    ? { ...iterateState.retainedBaselines }
    : {}
  for (const p of unaffected) {
    screenRounds[p.screenId] = p.productRound
    const page = snapshot.blocks.find((b) => b.screenId === p.screenId)!
    if (
      p.productRound === 'R1' &&
      snapshot.devRevision &&
      page.devRevision &&
      snapshot.cases.some(
        (c) =>
          c.screen === p.screenId &&
          (c.latestResult.devRevision === snapshot.devRevision ||
            (page.digestVersion === 1 && c.walkPassed && c.walkSign?.binding !== c.walkBinding)),
      )
    ) {
      retainedBaselines[p.screenId] = { page: page.devRevision, feature: snapshot.devRevision }
    }
  }
  for (const id of ids) {
    const mark = screens[id]
    const next: JsonRecord = isRecord(mark) ? { ...mark } : {}
    delete next.digest
    delete next.confirmation
    next.reopenedAfterJob = latest.get(id)?.jobId
    screens[id] = next
    delete retainedBaselines[id]
    delete comparisons[id]
    screenRounds[id] = to
    previousBuilds[id] = [...seen]
  }
  previousBuilds[PRODUCT_CASE_UNASSIGNED] = [...seen]
  delete dev.verifiedRevision
  delete dev.verifiedAt
  const productRound =
    BigInt(to.slice(1)) > BigInt(snapshot.productRound.slice(1)) ? to : snapshot.productRound
  const changed = new Set([...ids, PRODUCT_CASE_UNASSIGNED])
  const next = clearCaseSignoffs(iterateState, changed) ?? { ...iterateState }
  Object.assign(next, {
    productRound,
    screenRounds,
    comparisons,
    previousBuilds,
    retainedBaselines,
    seenBuilds: [...seen],
    roundChanges: [
      ...(Array.isArray(iterateState.roundChanges) ? iterateState.roundChanges : []),
      { from, to, screens: ids, issueId, note: input.note.trim(), at: now },
    ],
  })
  await saveProductRecords(
    productReal,
    [
      [featurePath + '/runs/1-define/review.json', { ...review, screens, at: now }],
      [featurePath + '/runs/2-develop/screens.json', dev],
      [featurePath + '/runs/4-iterate/screens.json', next],
      [featurePath + '/runs/4-iterate/station.json', { status: '待验收', updatedAt: now }],
    ],
    check,
  )
  return {
    ok: true,
    action: 'startRound',
    featurePath,
    issueId,
    message: '已开启 ' + to + '，历史签收已保留',
  }
}

export async function executeProductIterateAction(
  input: ProductIterateAction,
  options: ProductIterateActionOptions = {},
): Promise<ProductIterateResult> {
  const { assertCurrent, runs } = options
  assertCurrent?.()
  const { workspaceReal, productReal, featureReal } = await resolveVerifiedFeatureDir(
    input.workspacePath,
    input.featurePath,
  )

  return withProductFeatureLock(productReal, featureReal, async () => {
    assertCurrent?.()
    const loaded = await loadFeatureIterateState(
      input.workspacePath,
      input.featurePath,
      true,
      options.runs,
    )
    const { snapshot, iterateState, devRevision } = loaded
    const nowIso = new Date().toISOString()

    if (input.action === 'startRound') {
      await assertProductIdle(
        workspaceReal,
        new Set([input.featurePath]),
        input.workspacePath,
        runs,
      )
      return startRound(input, loaded, featureReal, productReal, nowIso, assertCurrent)
    }
    const developedPage = (id: string) => requireDeveloped(snapshot, id)
    if (
      input.action === 'createIssue' ||
      input.action === 'recordResult' ||
      input.action === 'recordComparison' ||
      input.action === 'updateIssue'
    ) {
      const batch = evidenceBatch(loaded, featureReal, productReal, runs)
      const result = await batch.stage(input)
      batch.flush()
      await saveProductRecords(productReal, batch.entries, assertCurrent)
      return result
    }

    if (input.action === 'walkSign') {
      assertSafeCaseId(input.caseId)
      const targetCase = snapshot.cases.find((c) => c.id === input.caseId && c.isWalkthrough)
      if (!targetCase || !targetCase.walkBinding) {
        throw new Error(`用例 ${input.caseId} 不在人工走查清单内`)
      }
      if (!developedPage(targetCase.screen).casesConfirmed)
        throw new Error('需先完成当前页面 ③ 验收清单')
      if (targetCase.walkBinding !== input.binding) {
        throw new Error('走查依据（版本、设计或用例）已变化，请刷新后再签核')
      }
      const signPayload: JsonRecord = {
        caseId: targetCase.id,
        verdict: input.verdict,
        note: input.note.trim(),
        binding: targetCase.walkBinding,
        at: nowIso,
        signer: 'user',
      }
      const batch = evidenceBatch(loaded, featureReal, productReal, runs)
      batch.entries.push([
        input.featurePath + '/cases/' + targetCase.id + '/sign.json',
        signPayload,
      ])
      batch.flush(targetCase.screen)
      await saveProductRecords(productReal, batch.entries, assertCurrent)
      return {
        ok: true,
        action: 'walkSign',
        featurePath: input.featurePath,
        caseId: targetCase.id,
        message:
          input.verdict === 'PASSED'
            ? `已签核走查通过：${targetCase.id}`
            : `已标记走查不通过：${targetCase.id}`,
      }
    }

    if (input.action === 'dispatch' || input.action === 'cancelJob') {
      const { workspacePath, featurePath } = input
      const jobs = isRecord(iterateState.jobs) ? iterateState.jobs : {}
      iterateState.jobs = jobs
      const save = (check?: () => void) =>
        saveProductRecords(
          productReal,
          [
            [featurePath + '/runs/4-iterate/screens.json', iterateState],
            [
              featurePath + '/runs/4-iterate/station.json',
              { status: snapshot.accepted ? '已验收' : '待验收', updatedAt: nowIso },
            ],
          ],
          check,
        )
      if (input.action === 'cancelJob') {
        const job = jobs[input.jobId]
        if (!isRecord(job) || !['running', '排队中'].includes(String(job.status)))
          throw Error('未找到进行中的迭代任务')
        if (job.background && !runs) throw Error('后台会话尚未就绪')
        await runs?.cancel(
          { kind: 'iterate', workspacePath, featurePath, productReal, jobId: input.jobId },
          job,
        )
        job.status = '已取消'
        job.completedAt = nowIso
        await save()
        return {
          ok: true,
          action: input.action,
          featurePath,
          jobId: input.jobId,
          message: '已取消迭代任务',
        }
      }
      const { kind, requestId, screenId } = input
      if (requestId) {
        const found = Object.entries(jobs).find(
          ([, job]) => isRecord(job) && job.requestId === requestId,
        )
        if (found && isRecord(found[1])) {
          if (found[1].requestDigest !== fingerprint(input)) throw Error('派发请求与原任务不符')
          return {
            ok: true,
            action: input.action,
            featurePath,
            jobId: found[0],
            ...runFields(found[1]),
            deduplicated: true,
            message: '已登记该迭代任务',
          }
        }
      }
      const page = screenId ? developedPage(screenId) : undefined
      if (!page && !snapshot.developmentDone) throw Error('需先完成 ② 开发整功能复核')
      if (
        (kind === 'retest' || kind === 'install') &&
        !(page?.casesConfirmed ?? snapshot.checklistReady)
      )
        throw Error('请先添加验收项或处理规则歧义')
      const targets = snapshot.blocks.filter(
        (b) =>
          !b.isUnassigned && (!page || b === page) && (kind !== 'compare' || b.needsComparison),
      )
      if (!targets.length) throw Error('未找到符合条件的目标画面')
      const ids = input.issueIds ?? (input.issueId ? [input.issueId] : undefined)
      const issues = snapshot.issuesList.filter(
        (i) =>
          i.open &&
          (!screenId || i.screenId === screenId) &&
          (!ids || ids.includes(i.id)) &&
          kind !== 'compare',
      )
      if ((ids && issues.length !== ids.length) || (kind === 'repair' && !issues.length))
        throw Error('未找到问题单：' + (ids?.join('、') ?? '无待修问题'))
      const cases = snapshot.cases.filter(
        (c) =>
          targets.some((b) => b.screenId === c.screen) &&
          (kind === 'repair'
            ? issues.some((i) => i.caseId === c.id)
            : kind !== 'compare' && !c.isWalkthrough),
      )
      if (kind === 'retest' && !cases.length) throw Error('没有可自动测试的验收项')
      if (kind === 'compare' && !snapshot.testedBuild) throw Error('请先实测当前包')
      if (cases.length > 200 || issues.length > 200 || targets.length > 200)
        throw Error('请缩小本次派发范围至 200 项以内')
      const device = kind === 'repair' ? undefined : runs?.device?.()?.serial
      if (runs && kind !== 'repair' && (!device || (input.device && input.device !== device)))
        throw Error('真机未连接或已切换')
      const jobId = randomUUID().replace(/-/g, '')
      const label =
        snapshot.featureName +
        ' · ' +
        {
          install: '保数据装新包复测',
          retest: '跑实机自动测',
          repair: '定位并修复',
          compare: '真机与定稿对照',
        }[kind]
      const scope = {
        action: kind,
        device,
        screens: targets.map((b) => b.screenId),
        cases: cases.map((c) => c.id),
        issues: issues.map((i) => i.id),
        baseline: iterateBaseline(
          snapshot,
          targets.map((b) => b.screenId),
          issues.map((i) => i.id),
        ),
      }
      const job: JsonRecord = {
        node: snapshot.featureId,
        kind,
        order: Date.now(),
        status: '排队中',
        label,
        device,
        requestId,
        requestDigest: fingerprint(input),
        screens: Object.fromEntries(targets.map((b) => [b.screenId, b.casesDigest])),
        cases: scope.cases,
        issueIds: scope.issues,
        startedAt: nowIso,
        detail: input.note?.trim(),
      }
      jobs[jobId] = job
      const prompt = buildIteratePrompt(
        snapshot,
        { ...input, device, issueIds: scope.issues },
        jobId,
        targets,
        cases,
      )
      if (runs)
        await runs.dispatch(
          { kind: 'iterate', workspacePath, featurePath, productReal, jobId, iterate: scope },
          job,
          label,
          prompt,
          save,
          assertCurrent,
        )
      else await save(assertCurrent)
      return {
        ok: true,
        action: 'dispatch',
        featurePath,
        jobId,
        ...runFields(job),
        ...(!runs ? { prompt } : {}),
        message: (runs ? '已派发「' : '已登记「') + label + '」',
      }
    }

    const { featurePath, screenId } = input
    const pages = snapshot.blocks.filter((p) => !p.isUnassigned)
    const page = pages.find((p) => p.screenId === screenId)
    if (screenId !== undefined && !page) throw Error('未找到待签收页面')
    const scope = page ?? snapshot
    const marks = isRecord(iterateState.screenSignoffs) ? { ...iterateState.screenSignoffs } : {}
    const next: JsonRecord = {
      ...iterateState,
      productRound: snapshot.productRound,
      screenSignoffs: marks,
    }
    delete next.final
    delete next.finalMeta
    const entries: [string, JsonRecord][] = []
    if (input.action === 'finish') {
      if (!scope.ready)
        throw Error(
          page ? '当前页面尚未满足验收条件' : snapshot.reasons.join('；') || '尚未满足全部验收条件',
        )
      if (input.expectedRevision !== scope.revision) throw Error('验收依据已变化，请刷新后再签收')
      if (scope.accepted) throw Error('该轮已签收，请刷新')
      const archive = (target?: ProductIterateBlock) => {
        const evidence = target ? [target] : pages
        const signoffId = randomUUID()
        const record = productSignoffSchema.parse({
          schemaVersion: 1,
          signoffId,
          featureId: snapshot.featureId,
          scope: target ? { kind: 'screen', screenId: target.screenId } : { kind: 'feature' },
          productRound: (target ?? snapshot).productRound,
          revision: (target ?? snapshot).revision,
          screens: evidence.map(signoffEvidence),
          designDigest:
            target?.designDigest ?? fingerprint(evidence.map((p) => [p.screenId, p.designDigest])),
          devRevision: target?.devRevision ?? devRevision,
          testedBuild: snapshot.testedBuild,
          apkSha256: isApk(snapshot.testedBuild) ? snapshot.testedBuild : null,
          appVersion: snapshot.appVersion,
          signedAt: nowIso,
          signer: 'user',
          note: input.note?.trim() ?? '',
        })
        entries.push([signoffPath(featurePath, signoffId), record])
        const { screens, scope: archivedScope, ...mark } = record
        if (archivedScope.kind === 'screen')
          marks[archivedScope.screenId] = { ...mark, ...screens[0] }
        else {
          next.final = record.revision
          next.finalMeta = mark
        }
      }
      if (!page) for (const p of pages) if (!p.accepted) archive(p)
      archive(page)
    } else if (page) delete marks[page.screenId]
    entries.push(
      [featurePath + '/runs/4-iterate/screens.json', next],
      [
        featurePath + '/runs/4-iterate/station.json',
        next.final
          ? { status: '已验收', revision: next.final, signedAt: nowIso }
          : { status: '待验收', updatedAt: nowIso },
      ],
    )
    await saveProductRecords(productReal, entries, assertCurrent)
    return {
      ok: true,
      action: input.action,
      featurePath,
      revision: scope.revision,
      message:
        (input.action === 'finish' ? '已签收归档' : '已撤回签收') +
        '「' +
        (page?.title ?? snapshot.featureName) +
        '」',
    }
  })
}

function iterateBaseline(snap: ProductIterateSnapshot, screens: string[], issues: string[]) {
  return fingerprint([
    snap.testedBuild,
    screens.map((id) => {
      const page = snap.blocks.find((b) => b.screenId === id)
      return [
        page?.designDigest,
        page?.devRevision,
        page?.developmentDone,
        page?.casesDigest,
        page?.casesConfirmed,
        page?.productRound,
      ]
    }),
    issues.map((id) => snap.issuesList.find((i) => i.id === id)),
  ])
}

export async function reportProductIterate(
  runs: ProductRuns,
  binding: ProductBinding,
  report: IterateReport,
  signal?: AbortSignal,
) {
  const { workspacePath, featurePath, jobId, iterate: scope } = binding
  if (binding.kind !== 'iterate' || !scope || jobId !== report.jobId)
    throw Error('迭代任务身份不符')
  const { productReal, featureReal } = await resolveVerifiedFeatureDir(workspacePath, featurePath)
  if (productReal !== binding.productReal) throw Error('工作空间已变化')
  return runs.withReportLock(binding, featureReal, signal, async () => {
    const loaded = await loadFeatureIterateState(workspacePath, featurePath, true)
    const { snapshot, iterateState } = loaded
    const job = isRecord(iterateState.jobs) ? iterateState.jobs[jobId] : null
    if (!isRecord(job) || job.kind !== scope.action || job.status !== 'running')
      throw Error('迭代任务已结束或不匹配')
    const check = () => {
      signal?.throwIfAborted()
      runs.assertReport(binding, job)
      if (!report.failure && scope.device && runs.device?.()?.serial !== scope.device)
        throw Error('实测真机已变化')
    }
    check()
    const {
      apkSha256,
      appVersion,
      device,
      results = [],
      comparisons = [],
      issues = [],
      failure,
    } = report
    const test = scope.action === 'install' || scope.action === 'retest'
    const batch = evidenceBatch(loaded, featureReal, productReal, runs)
    if (failure) {
      if (results.length || comparisons.length || issues.length)
        throw Error('任务失败不能同时回传完成数据')
      job.detail = failure
    } else {
      if (iterateBaseline(snapshot, scope.screens, scope.issues) !== scope.baseline)
        throw Error('派发依据已变化，请重新派发')
      const verify = (given: string[], allowed: string[], all = true) => {
        if (
          new Set(given).size !== given.length ||
          (all && given.length !== allowed.length) ||
          given.some((id) => !allowed.includes(id))
        )
          throw Error('回传范围不匹配或不完整')
      }
      verify(
        results.map((r) => r.caseId),
        test ? scope.cases : [],
      )
      verify(
        comparisons.map((r) => r.screenId),
        scope.action === 'compare' ? scope.screens : [],
      )
      verify(
        issues.map((r) => r.issueId),
        scope.issues,
        scope.action === 'repair',
      )
      const target = { workspacePath, featurePath }
      if (test) {
        if (!apkSha256 || !appVersion || !device || (scope.device && device !== scope.device))
          throw Error('实测包或真机不匹配')
        registerBuild(
          iterateState,
          snapshot.blocks.filter((p) => scope.screens.includes(p.screenId)),
          apkSha256,
        )
        Object.assign(iterateState, { testedBuild: apkSha256, appVersion, device })
        for (const result of results) {
          for (const path of result.screenshots ?? []) {
            const parts = path.split('/')
            const name = parts.pop()!
            const file = await resolveSafeFile(featureReal, parts, name, false)
            if (!file || !/\.(png|jpe?g|webp)$/i.test(name)) throw Error('实测截图不存在或不安全')
            const handle = await open(file, 'r')
            try {
              const bytes = Buffer.alloc(65536)
              const { bytesRead } = await handle.read(bytes)
              readImageHeader(bytes.subarray(0, bytesRead))
            } finally {
              await handle.close()
            }
          }
          await batch.stage({
            ...target,
            action: 'recordResult',
            apkSha256,
            appVersion,
            device,
            ...result,
          })
        }
      }
      for (const comparison of comparisons) {
        if (
          (apkSha256 && apkSha256 !== snapshot.testedBuild) ||
          (device && scope.device && device !== scope.device)
        )
          throw Error('对照包或真机已变化')
        const page = requireDeveloped(snapshot, comparison.screenId)
        await batch.stage({
          ...target,
          action: 'recordComparison',
          expectedDesignDigest: page.designDigest,
          ...comparison,
        })
      }
      for (const update of issues) {
        const issue = snapshot.issuesList.find((i) => i.id === update.issueId && i.open)
        if (
          !issue ||
          (scope.action === 'repair' && !['RETEST', 'BLOCKED'].includes(update.nextState))
        )
          throw Error('问题单状态不匹配')
        const result = results.find((r) => r.caseId === issue.caseId)
        if (result?.state === 'FAILED') {
          if (update.nextState === 'ACCEPTANCE') throw Error('实测失败不能转验收')
          continue // failure already records a new occurrence
        }
        await batch.stage({ ...target, action: 'updateIssue', caseId: issue.caseId, ...update })
      }
      batch.flush()
    }
    const status = failure ? '执行失败' : '已完成'
    iterateState.jobs = {
      ...(iterateState.jobs as JsonRecord),
      [jobId]: { ...job, reportedAt: new Date().toISOString(), status },
    }
    if (failure) batch.entries.push([featurePath + '/runs/4-iterate/screens.json', iterateState])
    await saveProductRecords(productReal, batch.entries, check)
    return { status, jobId }
  })
}
