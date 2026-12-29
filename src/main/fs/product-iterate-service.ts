import { randomUUID } from 'node:crypto'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  PRODUCT_ISSUE_STATES,
  PRODUCT_ITERATE_RESULT_STATES,
  type ProductIterateAction,
  type ProductIterateBlock,
  type ProductIterateCase,
  type ProductIterateIssue,
  type ProductIterateJob,
  type ProductIterateReadInput,
  type ProductIterateResult,
  type ProductIterateSnapshot,
} from '../../shared/app-development'
import { readProductCases } from './product-cases-service'
import { fingerprint } from './product-digest'
import {
  assertSafeScreenId,
  isRecord,
  readJsonFileStrict,
  readRegularTextStrict,
  resolveSafeSubdir,
  resolveVerifiedFeatureDir,
  withProductFeatureLock,
  writeAtomicJsonSafe,
  writeAtomicSafe,
  type JsonRecord,
} from './product-fs-guard'

export interface ProductIterateActionOptions {
  assertCurrent?: () => void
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

function extractIssueJson(markdown: string): JsonRecord | null {
  const dataMarkerIdx = markdown.lastIndexOf('\n## 数据')
  const searchRegion = dataMarkerIdx >= 0 ? markdown.slice(dataMarkerIdx) : markdown
  let lastMatch: string | null = null
  ISSUE_JSON_BLOCK_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ISSUE_JSON_BLOCK_RE.exec(searchRegion)) !== null) {
    lastMatch = match[1]
  }
  if (!lastMatch && dataMarkerIdx >= 0) {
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

async function readLatestCaseResult(
  featureReal: string,
  caseId: string,
  strictRead: boolean,
  issuesOut: string[],
): Promise<ProductIterateCase['latestResult']> {
  const fallback: ProductIterateCase['latestResult'] = { state: 'NOT_RUN' }
  const readOne = async (
    segments: string[],
  ): Promise<{ kind: 'ok'; data: JsonRecord } | { kind: 'missing' } | { kind: 'corrupt' }> => {
    try {
      const text = await readRegularTextStrict(featureReal, segments, 'result.json')
      if (text === null) return { kind: 'missing' }
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        throw new Error(`${segments.join('/')}/result.json 格式损坏`)
      }
      if (!isRecord(parsed)) throw new Error(`${segments.join('/')}/result.json 内容不是对象`)
      return { kind: 'ok', data: parsed }
    } catch (error) {
      if (strictRead) throw error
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
    const resultsDir = await resolveSafeSubdir(featureReal, ['cases', caseId, 'results'], false)
    if (resultsDir) {
      const entries = await readdir(resultsDir, { withFileTypes: true })
      const dirs: string[] = []
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'latest') continue
        const info = await lstat(join(resultsDir, entry.name))
        if (info.isSymbolicLink()) {
          if (strictRead) {
            throw new Error(`cases/${caseId}/results/${entry.name} 为符号链接，已拒绝操作`)
          }
          continue
        }
        if (info.isDirectory()) dirs.push(entry.name)
      }
      dirs.sort(compareLex).reverse()
      for (const dirName of dirs) {
        const res = await readOne(['cases', caseId, 'results', dirName])
        if (res.kind === 'ok') {
          data = res.data
          break
        }
        if (res.kind === 'corrupt') return fallback
      }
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
  featureReal: string,
  caseId: string,
  strictRead: boolean,
  issuesOut: string[],
): Promise<ProductIterateCase['walkSign']> {
  try {
    const text = await readRegularTextStrict(featureReal, ['cases', caseId], 'sign.json')
    if (text === null) return undefined
    const parsed: unknown = JSON.parse(text)
    if (!isRecord(parsed)) throw new Error(`cases/${caseId}/sign.json 内容不是对象`)
    const verdict =
      parsed.verdict === 'PASSED' || parsed.verdict === 'FAILED' ? parsed.verdict : null
    const binding = typeof parsed.binding === 'string' ? parsed.binding : ''
    const at = typeof parsed.at === 'string' ? parsed.at : ''
    if (!verdict || !binding || !at) return undefined
    return {
      verdict,
      note: typeof parsed.note === 'string' ? parsed.note : '',
      at,
      binding,
      ...(typeof parsed.signer === 'string' && parsed.signer ? { signer: parsed.signer } : {}),
    }
  } catch (error) {
    if (strictRead) throw error
    if (error instanceof Error && error.message.includes('符号链接')) throw error
    issuesOut.push(error instanceof Error ? error.message : `cases/${caseId}/sign.json 格式损坏`)
    return undefined
  }
}

async function readCaseIssues(
  featureReal: string,
  featurePath: string,
  caseId: string,
  screenId: string,
  strictRead: boolean,
  issuesOut: string[],
): Promise<ProductIterateIssue[]> {
  const issuesDir = await resolveSafeSubdir(featureReal, ['cases', caseId, 'issues'], false)
  if (!issuesDir) return []
  const entries = await readdir(issuesDir, { withFileTypes: true })
  const files = entries
    .filter((e) => /^ISSUE-\d{4,}\.md$/.test(e.name))
    .map((e) => e.name)
    .sort(compareLex)

  const list: ProductIterateIssue[] = []
  for (const fileName of files) {
    let text: string | null = null
    try {
      text = await readRegularTextStrict(featureReal, ['cases', caseId, 'issues'], fileName)
    } catch (error) {
      if (strictRead) throw error
      if (error instanceof Error && error.message.includes('符号链接')) throw error
      issuesOut.push(`问题单 ${fileName} 无法读取`)
      continue
    }
    if (text === null) continue
    const data = extractIssueJson(text)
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
      caseId,
      caseName: typeof data.caseName === 'string' ? data.caseName : caseId,
      screenId,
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
      filePath: `${featurePath}/cases/${caseId}/issues/${fileName}`,
    })
  }
  return list
}

interface InternalIterateState {
  featureReal: string
  devRevision: string
  iterateState: JsonRecord
  snapshot: ProductIterateSnapshot
}

async function loadFeatureIterateState(
  workspacePath: string,
  featurePath: string,
  strictRead: boolean,
): Promise<InternalIterateState> {
  const { featureReal } = await resolveVerifiedFeatureDir(workspacePath, featurePath)
  const casesSnap = await readProductCases({ workspacePath, featurePath }, { strictRead })
  const issues: string[] = [...casesSnap.issues]

  const readJsonAux = async (dirSegments: string[], fileName: string): Promise<JsonRecord> => {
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

  const devJson = await readJsonAux(['runs', '2-develop'], 'screens.json')
  const devRevision = typeof devJson.verifiedRevision === 'string' ? devJson.verifiedRevision : ''
  const iterateState = await readJsonAux(['runs', '4-iterate'], 'screens.json')

  const blockById = new Map(casesSnap.blocks.map((b) => [b.screenId, b]))

  // 推算当前已测版本标识（优先最新 result 的 apkSha256/appVersion，其次 iterateState.testedBuild）
  const caseResults = new Map<string, ProductIterateCase['latestResult']>()
  const caseSigns = new Map<string, ProductIterateCase['walkSign']>()
  const allIssues: ProductIterateIssue[] = []
  let latestBuild = typeof iterateState.testedBuild === 'string' ? iterateState.testedBuild : ''
  let latestResultAt = ''

  for (const c of casesSnap.cases) {
    const res = await readLatestCaseResult(featureReal, c.id, strictRead, issues)
    caseResults.set(c.id, res)
    const sign = await readCaseSign(featureReal, c.id, strictRead, issues)
    if (sign) caseSigns.set(c.id, sign)
    const caseIssues = await readCaseIssues(
      featureReal,
      featurePath,
      c.id,
      c.screen,
      strictRead,
      issues,
    )
    allIssues.push(...caseIssues)
    const candidateBuild = res.apkSha256 || res.appVersion || ''
    if (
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
    const isWalkthrough = c.round === 1 && (c.type === '正常进入' || c.verify === '人工')
    const walkBinding =
      isWalkthrough && block
        ? fingerprint([devRevision, latestBuild, block.digest, c.id])
        : undefined
    const walkSign = caseSigns.get(c.id)
    const failedAfterSign = Boolean(
      walkSign &&
      latestResult.state === 'FAILED' &&
      latestResult.at &&
      compareIsoTimestamps(latestResult.at, walkSign.at) >= 0,
    )
    const walkPassed = Boolean(
      isWalkthrough &&
      walkSign &&
      walkBinding &&
      walkSign.verdict === 'PASSED' &&
      walkSign.binding === walkBinding &&
      !failedAfterSign,
    )
    return {
      id: c.id,
      screen: c.screen,
      screenTitle: block?.title ?? c.screen,
      type: c.type,
      round: c.round,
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
    const machine = members.filter((c) => c.round === 1 && c.verify !== '人工')
    const machinePassed = machine.filter((c) => c.latestResult.state === 'PASSED').length
    const machineFailed = machine.filter((c) => c.latestResult.state === 'FAILED').length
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
    const designMatches = Boolean(block.designDigest) && auditDesign === block.designDigest
    const buildMatches = latestBuild ? auditBuild === latestBuild : !auditBuild
    const valid = Boolean(rawAudit && conclusion && designMatches && buildMatches)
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

    return {
      screenId: block.screenId,
      title: block.title,
      isUnassigned: block.isUnassigned,
      designDigest: block.designDigest,
      casesDigest: block.digest,
      casesConfirmed: block.confirmed,
      machineTotal: machine.length,
      machinePassed,
      machineFailed,
      walkTotal: walks.length,
      walkPassed,
      needsComparison,
      comparison: {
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

  const machineOk = machinePassed === machineTotal && machineFailed === 0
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
      label: '③ 用例覆盖确认',
      ok: casesSnap.allCasesConfirmed,
      detail: casesSnap.allCasesConfirmed
        ? `已确认 ${casesSnap.confirmedBlocks}/${casesSnap.totalBlocks}`
        : '需先完成 ③ 用例覆盖确认',
    },
    {
      key: 'machine',
      label: '第 1 轮机器用例',
      ok: machineOk,
      detail:
        machineTotal === 0
          ? '无第 1 轮机器用例'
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

  const reasons = gateChecks.filter((g) => !g.ok).map((g) => g.detail)
  const ready = reasons.length === 0

  const revision = fingerprint([
    devRevision,
    isRecord(iterateState.confirmed) ? iterateState.confirmed : {},
    latestBuild,
    rawComparisons,
    allIssues.map((i) => [i.id, i.state, i.updatedAt ?? '']),
    iterateCases.filter((c) => c.isWalkthrough).map((c) => [c.id, c.walkSign ?? null]),
    iterateCases
      .filter((c) => c.round === 1)
      .map((c) => [
        c.id,
        c.latestResult.state,
        c.latestResult.at ?? '',
        c.latestResult.testRunId ?? '',
      ]),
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
  const accepted = ready && finalRevision === revision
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
      : !casesSnap.allCasesConfirmed
        ? '待确认 ③ 用例'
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

  return {
    featureReal,
    devRevision,
    iterateState,
    snapshot: {
      featurePath,
      featureId: casesSnap.featureId,
      featureName: casesSnap.featureName,
      testedBuild: latestBuild,
      developmentDone: casesSnap.developmentDone,
      allCasesConfirmed: casesSnap.allCasesConfirmed,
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
    },
  }
}

async function allocateNextIssueId(featureReal: string, caseIds: string[]): Promise<string> {
  let maxNum = 0
  for (const cid of caseIds) {
    const dir = await resolveSafeSubdir(featureReal, ['cases', cid, 'issues'], false)
    if (!dir) continue
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const m = /^ISSUE-(\d+)\.md$/.exec(entry.name)
      if (!m) continue
      const num = Number.parseInt(m[1], 10)
      if (Number.isFinite(num) && num > maxNum) maxNum = num
    }
  }
  return `ISSUE-${String(maxNum + 1).padStart(4, '0')}`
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
  if (action.issueId) {
    const issue = snap.issuesList.find((i) => i.id === action.issueId)
    lines.push(
      `- 聚焦问题单：\`${action.issueId}\`${issue ? `（${issue.filePath} · ${issue.summary}）` : ''}`,
    )
  }
  if (targetCases.length > 0 && action.kind !== 'install') {
    lines.push('- 目标用例列表：')
    for (const c of targetCases.slice(0, 20)) {
      lines.push(`  - \`${c.id}\` ${c.name}（${c.screenTitle} · ${c.type} · ${c.verify}）`)
    }
    if (targetCases.length > 20) {
      lines.push(`  - 其余 ${targetCases.length - 20} 条见 \`${snap.featurePath}/cases/\``)
    }
  }
  if (action.note?.trim()) {
    lines.push(`- 补充说明：${action.note.trim()}`)
  }
  if (action.kind === 'retest') {
    lines.push(
      `- 回写要求：在已连接 Android 真机上逐条执行并保留截图证据，把每条结果写入 \`${snap.featurePath}/cases/<caseId>/results/latest/result.json\`（含 \`state\`、\`note\`、\`at\`、\`appVersion\`、\`device\`），失败用例同步在 \`cases/<caseId>/issues/ISSUE-NNNN.md\` 登记问题单。`,
    )
  } else if (action.kind === 'repair') {
    lines.push(
      `- 回写要求：根据失败用例与问题单定位根因、修复代码并在真机复测，通过后更新对应 \`cases/<caseId>/results/latest/result.json\` 与 \`ISSUE-*.md\` 状态（\`RETEST\` / \`CLOSED\`）。`,
    )
  } else if (action.kind === 'compare') {
    lines.push(
      `- 回写要求：将真机实际画面与 \`${snap.featurePath}/screens/<screenId>.yaml\`、\`mockups/<screenId>.html\` 逐条核对，把结果写入 \`${snap.featurePath}/runs/4-iterate/screens.json\` 的 \`comparisons.<screenId>\`（含 \`design\`、\`items\`、\`claude.conclusion\`）。`,
    )
  } else {
    lines.push(
      '- 执行要求：编译调试包并在已连接 Android 真机上保数据安装（不卸载清数据），确认可正常启动。',
    )
  }
  return lines.join('\n')
}

export async function readProductIterate(
  input: ProductIterateReadInput,
): Promise<ProductIterateSnapshot> {
  const loaded = await loadFeatureIterateState(input.workspacePath, input.featurePath, false)
  return loaded.snapshot
}

async function clearFinalAcceptance(
  featureReal: string,
  iterateState: JsonRecord,
  nowIso: string,
  assertCurrent?: () => void,
): Promise<void> {
  if (!('final' in iterateState) && !('finalMeta' in iterateState)) return
  const nextIterate: JsonRecord = { ...iterateState }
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
    { status: '待验收', updatedAt: nowIso },
    assertCurrent,
  )
}

export async function executeProductIterateAction(
  input: ProductIterateAction,
  options: ProductIterateActionOptions = {},
): Promise<ProductIterateResult> {
  const { assertCurrent } = options
  assertCurrent?.()
  const { productReal, featureReal } = await resolveVerifiedFeatureDir(
    input.workspacePath,
    input.featurePath,
  )

  return withProductFeatureLock(productReal, featureReal, async () => {
    assertCurrent?.()
    const loaded = await loadFeatureIterateState(input.workspacePath, input.featurePath, true)
    const { snapshot, iterateState, devRevision } = loaded
    const nowIso = new Date().toISOString()

    if (input.action === 'recordResult') {
      assertSafeCaseId(input.caseId)
      const targetCase = snapshot.cases.find((c) => c.id === input.caseId)
      if (!targetCase) throw new Error(`未找到用例：${input.caseId}`)

      const testRunId = `studio-${randomUUID().slice(0, 12)}`
      let createdIssueId: string | undefined
      if (input.state === 'FAILED' && input.openIssue !== false) {
        const existingOpen = snapshot.issuesList.find((i) => i.open && i.caseId === targetCase.id)
        const occurrence = {
          testRunId,
          at: nowIso,
          appVersion: input.appVersion?.trim() || 'local',
          device: input.device?.trim() || 'manual',
          reason: input.note.trim() || '实测未通过',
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
            featureId: snapshot.featureId,
            summary: input.note.trim() || existingOpen.summary,
            occurrences: [...prevOccurrences, occurrence],
            updatedAt: nowIso,
          }
          await writeAtomicSafe(
            featureReal,
            ['cases', targetCase.id, 'issues'],
            `${existingOpen.id}.md`,
            renderIssueMarkdown(updatedJson),
            assertCurrent,
          )
        } else {
          createdIssueId = await allocateNextIssueId(
            featureReal,
            snapshot.cases.map((c) => c.id),
          )
          const issueData: JsonRecord = {
            id: createdIssueId,
            state: 'PENDING_CONFIRM',
            featureId: snapshot.featureId,
            caseId: targetCase.id,
            caseName: targetCase.name,
            checkId: `${targetCase.id}-STUDIO`,
            checkText: targetCase.then,
            expected: targetCase.then,
            summary: input.note.trim() || '实测未通过',
            createdAt: nowIso,
            updatedAt: nowIso,
            occurrences: [occurrence],
            history: [],
          }
          await writeAtomicSafe(
            featureReal,
            ['cases', targetCase.id, 'issues'],
            `${createdIssueId}.md`,
            renderIssueMarkdown(issueData),
            assertCurrent,
          )
        }
      }

      const resultPayload: JsonRecord = {
        caseId: targetCase.id,
        state: input.state,
        note: input.note.trim(),
        at: nowIso,
        ...(input.appVersion?.trim() ? { appVersion: input.appVersion.trim() } : {}),
        ...(input.device?.trim() ? { device: input.device.trim() } : {}),
        tester: 'Studio',
        testRunId,
        ...(createdIssueId ? { issueId: createdIssueId } : {}),
      }
      await writeAtomicJsonSafe(
        featureReal,
        ['cases', targetCase.id, 'results', 'latest'],
        'result.json',
        resultPayload,
        assertCurrent,
      )
      await clearFinalAcceptance(featureReal, iterateState, nowIso, assertCurrent)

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
      assertSafeCaseId(input.caseId)
      if (!ISSUE_ID_RE.test(input.issueId)) throw new Error('问题单编号格式无效')
      const rawMd = await readRegularTextStrict(
        featureReal,
        ['cases', input.caseId, 'issues'],
        `${input.issueId}.md`,
      )
      if (rawMd === null) throw new Error(`未找到问题单：${input.issueId}`)
      const prevData = extractIssueJson(rawMd)
      if (!prevData) throw new Error(`问题单 ${input.issueId} 缺少有效 JSON 数据块`)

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
        caseId: input.caseId,
        state: input.nextState,
        updatedAt: nowIso,
        history: nextHistory,
        ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        ...(input.diagnosis?.trim() ? { diagnosis: input.diagnosis.trim() } : {}),
        ...(input.plan?.trim() ? { plan: input.plan.trim() } : {}),
        ...(input.fixVersion?.trim() ? { fixVersion: input.fixVersion.trim() } : {}),
      }
      await writeAtomicSafe(
        featureReal,
        ['cases', input.caseId, 'issues'],
        `${input.issueId}.md`,
        renderIssueMarkdown(updatedData),
        assertCurrent,
      )
      await clearFinalAcceptance(featureReal, iterateState, nowIso, assertCurrent)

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
      if (!block.designDigest) {
        throw new Error(`「${block.title}」缺少第 1 站定稿效果图或规格，无法记录对照结论`)
      }
      if (input.expectedDesignDigest !== block.designDigest) {
        throw new Error('画面定稿设计已变化，请刷新后再记录对照结果')
      }
      const nextIterate: JsonRecord = { ...iterateState }
      const comparisons = isRecord(nextIterate.comparisons) ? { ...nextIterate.comparisons } : {}
      const prevComp = isRecord(comparisons[input.screenId])
        ? (comparisons[input.screenId] as JsonRecord)
        : null
      const preservedItems =
        input.items !== undefined
          ? input.items
          : prevComp &&
              prevComp.design === block.designDigest &&
              (prevComp.build ?? '') === snapshot.testedBuild &&
              Array.isArray(prevComp.items)
            ? prevComp.items
            : []
      comparisons[input.screenId] = {
        screen: input.screenId,
        design: block.designDigest,
        build: snapshot.testedBuild,
        at: nowIso,
        items: preservedItems,
        claude: {
          conclusion: input.conclusion,
          ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        },
      }
      nextIterate.comparisons = comparisons
      const hadFinal = 'final' in nextIterate || 'finalMeta' in nextIterate
      delete nextIterate.final
      delete nextIterate.finalMeta
      await writeAtomicJsonSafe(
        featureReal,
        ['runs', '4-iterate'],
        'screens.json',
        nextIterate,
        assertCurrent,
      )
      if (hadFinal) {
        await writeAtomicJsonSafe(
          featureReal,
          ['runs', '4-iterate'],
          'station.json',
          { status: '待验收', updatedAt: nowIso },
          assertCurrent,
        )
      }
      return {
        ok: true,
        action: 'recordComparison',
        featurePath: input.featurePath,
        message: `已记录「${block.title}」对照结论：${input.conclusion}`,
      }
    }

    if (input.action === 'walkSign') {
      assertSafeCaseId(input.caseId)
      if (!snapshot.developmentDone) throw new Error('需先完成 ② 开发整功能复核')
      if (!snapshot.allCasesConfirmed) throw new Error('需先完成 ③ 用例覆盖确认')
      const targetCase = snapshot.cases.find((c) => c.id === input.caseId && c.isWalkthrough)
      if (!targetCase || !targetCase.walkBinding) {
        throw new Error(`用例 ${input.caseId} 不在人工走查清单内`)
      }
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
      await writeAtomicJsonSafe(
        featureReal,
        ['cases', targetCase.id],
        'sign.json',
        signPayload,
        assertCurrent,
      )
      await clearFinalAcceptance(featureReal, iterateState, nowIso, assertCurrent)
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

    if (input.action === 'dispatch') {
      if (!snapshot.developmentDone) throw new Error('需先完成 ② 开发整功能复核')
      if ((input.kind === 'retest' || input.kind === 'repair') && !snapshot.allCasesConfirmed) {
        throw new Error('需先完成 ③ 用例覆盖确认')
      }
      const candidateScreens =
        input.kind === 'compare'
          ? snapshot.blocks.filter((b) => b.needsComparison)
          : snapshot.blocks
      const targetScreens = input.screenId
        ? candidateScreens.filter((b) => b.screenId === input.screenId)
        : candidateScreens
      if (targetScreens.length === 0) throw new Error('未找到符合条件的目标画面')

      if (input.kind === 'repair' && input.issueId) {
        const exists = snapshot.issuesList.some((i) => i.id === input.issueId)
        if (!exists) throw new Error(`未找到问题单：${input.issueId}`)
      }

      const targetScreenIds = new Set(targetScreens.map((b) => b.screenId))
      const openIssueCaseIds = new Set(
        snapshot.issuesList.filter((i) => i.open).map((i) => i.caseId),
      )
      const targetCases =
        input.kind === 'install'
          ? []
          : snapshot.cases.filter((c) => {
              if (!targetScreenIds.has(c.screen)) return false
              if (input.kind === 'repair') {
                if (input.issueId) {
                  const issue = snapshot.issuesList.find((i) => i.id === input.issueId)
                  return issue ? c.id === issue.caseId : false
                }
                return c.latestResult.state === 'FAILED' || openIssueCaseIds.has(c.id)
              }
              return c.round === 1 && c.verify !== '人工'
            })

      const jobId = randomUUID().replace(/-/g, '')
      const labelMap: Record<typeof input.kind, string> = {
        retest: '重测',
        repair: '定位并修复',
        compare: '实际与设计对照',
        install: '保数据装包',
      }
      const nextIterate: JsonRecord = { ...iterateState }
      const jobs = isRecord(nextIterate.jobs) ? { ...nextIterate.jobs } : {}
      jobs[jobId] = {
        node: snapshot.featureId,
        kind: input.kind,
        order: Date.now(),
        status: '排队中',
        label: `${snapshot.featureName} · ${labelMap[input.kind]}`,
        screens: Object.fromEntries(targetScreens.map((b) => [b.screenId, b.casesDigest])),
        cases: targetCases.map((c) => c.id),
        startedAt: nowIso,
        ...(input.note?.trim() ? { detail: input.note.trim() } : {}),
      }
      nextIterate.jobs = jobs
      if (input.kind === 'compare' && isRecord(nextIterate.comparisons)) {
        const comps = { ...nextIterate.comparisons }
        for (const b of targetScreens) delete comps[b.screenId]
        nextIterate.comparisons = comps
      }
      if (input.kind === 'compare') {
        delete nextIterate.final
        delete nextIterate.finalMeta
      }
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
        { status: labelMap[input.kind], updatedAt: nowIso },
        assertCurrent,
      )

      const prompt = buildIteratePrompt(snapshot, input, jobId, targetScreens, targetCases)
      return {
        ok: true,
        action: 'dispatch',
        featurePath: input.featurePath,
        jobId,
        prompt,
        message: `已登记「${labelMap[input.kind]}」任务（#${jobId.slice(0, 8)}）`,
      }
    }

    if (input.action === 'cancelJob') {
      const jobs = isRecord(iterateState.jobs) ? { ...iterateState.jobs } : {}
      if (!(input.jobId in jobs)) throw new Error('未找到对应的迭代任务')
      delete jobs[input.jobId]
      const history = isRecord(iterateState.history) ? { ...iterateState.history } : {}
      history[input.jobId] = { status: '已取消', at: nowIso }
      await writeAtomicJsonSafe(
        featureReal,
        ['runs', '4-iterate'],
        'screens.json',
        { ...iterateState, jobs, history },
        assertCurrent,
      )
      await writeAtomicJsonSafe(
        featureReal,
        ['runs', '4-iterate'],
        'station.json',
        {
          status: Object.keys(jobs).length > 0 ? '排队中' : snapshot.accepted ? '已验收' : '待验收',
          updatedAt: nowIso,
        },
        assertCurrent,
      )
      return {
        ok: true,
        action: 'cancelJob',
        featurePath: input.featurePath,
        jobId: input.jobId,
        message: `已取消迭代任务 #${input.jobId.slice(0, 8)}`,
      }
    }

    if (input.action === 'finish') {
      if (!snapshot.ready) {
        throw new Error(snapshot.reasons.join('；') || '尚未满足全部验收条件')
      }
      if (input.expectedRevision !== snapshot.revision) {
        throw new Error('验收依据已变化，请刷新后再签收')
      }
      const nextIterate: JsonRecord = {
        ...iterateState,
        final: snapshot.revision,
        finalMeta: {
          revision: snapshot.revision,
          devRevision,
          signedAt: nowIso,
          ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        },
      }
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
        { status: '已验收', revision: snapshot.revision, signedAt: nowIso },
        assertCurrent,
      )
      return {
        ok: true,
        action: 'finish',
        featurePath: input.featurePath,
        revision: snapshot.revision,
        message: `已完成「${snapshot.featureName}」本人最终验收签收`,
      }
    }

    // withdrawFinal
    const nextIterate: JsonRecord = { ...iterateState }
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
      { status: '待验收', updatedAt: nowIso },
      assertCurrent,
    )
    return {
      ok: true,
      action: 'withdrawFinal',
      featurePath: input.featurePath,
      message: `已撤回「${snapshot.featureName}」的最终验收签收`,
    }
  })
}
