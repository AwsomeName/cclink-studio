import { productMenuEvents } from '../context-actions/app-development-context-surface'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  ProductIterateActionInput,
  ProductIterateBlock,
  ProductIterateCase,
  ProductIterateIssue,
  ProductIterateResult,
  ProductIterateSnapshot,
  ProductNode,
} from '@shared/app-development'
import type { ProductActionFeedback } from './AppDevelopmentViews'

export interface IterateStationViewProps {
  feature: ProductNode
  screens: ProductNode[]
  reloadToken: number
  actionBusy?: boolean
  actionFeedback?: ProductActionFeedback | null
  onReadIterate?: (featurePath: string) => Promise<ProductIterateSnapshot | null>
  onIterateAction?: (input: ProductIterateActionInput) => Promise<ProductIterateResult | null>
  onClearFeedback?: () => void
  onOpenScreen: (screen: ProductNode) => void
  onOpenStation: (station: 'define' | 'develop' | 'cases') => void
}

type IterateTab = 'results' | 'issues' | 'comparisons' | 'walkthrough'
type ResultFilter = 'all' | 'attention' | 'passed' | 'round2'

const RESULT_LABEL: Record<ProductIterateCase['latestResult']['state'], string> = {
  NOT_RUN: '未测',
  PASSED: '通过',
  FAILED: '失败',
  SKIPPED: '跳过',
  BLOCKED: '阻塞',
}

const ISSUE_LABEL: Record<ProductIterateIssue['state'], string> = {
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

function resultTone(state: ProductIterateCase['latestResult']['state']): 'done' | 'warn' | 'muted' {
  if (state === 'PASSED') return 'done'
  if (state === 'FAILED' || state === 'BLOCKED') return 'warn'
  return 'muted'
}

export function IterateStationView({
  feature,
  screens,
  reloadToken,
  actionBusy,
  actionFeedback,
  onReadIterate,
  onIterateAction,
  onClearFeedback,
  onOpenScreen,
  onOpenStation,
}: IterateStationViewProps): ReactElement {
  const [data, setData] = useState<ProductIterateSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [activeTab, setActiveTab] = useState<IterateTab>('results')
  const [screenFilter, setScreenFilter] = useState<string | null>(null)
  const [resultFilter, setResultFilter] = useState<ResultFilter>('all')
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null)

  // 录入实测结果表单
  const [recordState, setRecordState] = useState<'PASSED' | 'FAILED' | 'SKIPPED' | 'BLOCKED'>(
    'PASSED',
  )
  const [recordNote, setRecordNote] = useState('')
  const [recordVersion, setRecordVersion] = useState('')
  const [recordDevice, setRecordDevice] = useState('')
  const [recordOpenIssue, setRecordOpenIssue] = useState(true)

  // 问题单备注 & 对照备注 & 走查备注 & 最终签收备注
  const [issueNotes, setIssueNotes] = useState<Record<string, string>>({})
  const [compareNotes, setCompareNotes] = useState<Record<string, string>>({})
  const [walkNotes, setWalkNotes] = useState<Record<string, string>>({})
  const [finalNote, setFinalNote] = useState('')

  const requestSeqRef = useRef(0)

  const screenNodeById = useMemo(() => {
    const map = new Map<string, ProductNode>()
    for (const s of screens) {
      if (s.id) map.set(s.id, s)
    }
    return map
  }, [screens])

  const loadIterate = useCallback(async () => {
    if (!onReadIterate) {
      setLoading(false)
      return
    }
    const seq = ++requestSeqRef.current
    setLoading(true)
    setLoadError('')
    try {
      const result = await onReadIterate(feature.path)
      if (requestSeqRef.current !== seq) return
      if (result) setData(result)
      else setLoadError('无法读取当前功能的迭代与验收数据')
    } catch (error) {
      if (requestSeqRef.current !== seq) return
      setLoadError(error instanceof Error ? error.message : '读取迭代与验收数据失败')
    } finally {
      if (requestSeqRef.current === seq) setLoading(false)
    }
  }, [feature.path, onReadIterate])

  useEffect(() => {
    void loadIterate()
  }, [loadIterate, reloadToken])

  useEffect(() => {
    setScreenFilter(null)
    setResultFilter('all')
    setSelectedCaseId(null)
    setRecordNote('')
    setFinalNote('')
  }, [feature.key])

  const filteredCases = useMemo(() => {
    const all = data?.cases ?? []
    return all.filter((c) => {
      if (screenFilter && c.screen !== screenFilter) return false
      if (resultFilter === 'attention') return c.latestResult.state !== 'PASSED'
      if (resultFilter === 'passed') return c.latestResult.state === 'PASSED'
      if (resultFilter === 'round2') return c.round === 2
      return true
    })
  }, [data, screenFilter, resultFilter])

  const activeCase = useMemo(() => {
    if (filteredCases.length === 0) return null
    return filteredCases.find((c) => c.id === selectedCaseId) ?? filteredCases[0]
  }, [filteredCases, selectedCaseId])

  useEffect(() => {
    if (!activeCase) return
    const s = activeCase.latestResult.state
    setRecordState(s === 'FAILED' || s === 'SKIPPED' || s === 'BLOCKED' ? s : 'PASSED')
    setRecordNote(activeCase.latestResult.note ?? '')
    setRecordVersion(activeCase.latestResult.appVersion ?? '')
    setRecordDevice(activeCase.latestResult.device ?? '')
    setRecordOpenIssue(true)
  }, [activeCase?.id])

  const filteredIssues = useMemo(() => {
    const all = data?.issuesList ?? []
    if (!screenFilter) return all
    return all.filter((i) => i.screenId === screenFilter)
  }, [data, screenFilter])

  const compareBlocks = useMemo(() => {
    const all = (data?.blocks ?? []).filter((b) => b.needsComparison)
    if (!screenFilter) return all
    return all.filter((b) => b.screenId === screenFilter)
  }, [data, screenFilter])

  const walkthroughCases = useMemo(() => {
    const all = (data?.cases ?? []).filter((c) => c.isWalkthrough)
    if (!screenFilter) return all
    return all.filter((c) => c.screen === screenFilter)
  }, [data, screenFilter])

  const canMutate = Boolean(onIterateAction)

  const runAction = async (
    payload: ProductIterateActionInput,
  ): Promise<ProductIterateResult | null> => {
    if (!onIterateAction || actionBusy) return null
    return onIterateAction(payload)
  }

  if (loading && !data) {
    return (
      <div className="appdev-station-panel">
        <div className="appdev-loading" role="status">
          <span className="appdev-spinner" aria-hidden="true" />
          <span>正在读取 ④ 迭代与验收数据…</span>
        </div>
      </div>
    )
  }

  if (loadError && !data) {
    return (
      <div className="appdev-station-panel">
        <div className="appdev-banner is-error" role="status">
          {loadError}
        </div>
        <div>
          <button type="button" className="appdev-button" onClick={() => void loadIterate()}>
            重新读取
          </button>
        </div>
      </div>
    )
  }

  if (!data) {
    return (
      <div className="appdev-station-panel">
        <div className="appdev-station-banner">当前无法读取验收数据，请刷新后重试。</div>
      </div>
    )
  }

  const heroTone = data.accepted ? 'is-done' : data.ready ? 'is-ready' : 'is-warn'
  const heroHeading = data.accepted
    ? `✓ 已完成本人最终验收签收${data.finalSignedAt ? `（${data.finalSignedAt.slice(0, 16).replace('T', ' ')}）` : ''}`
    : data.ready
      ? '全部 6 项验收门禁已通过，可执行本人最终签收'
      : `当前状态：${data.badge}`

  const handleDispatch = (
    kind: 'retest' | 'repair' | 'compare' | 'install',
    extra?: { screenId?: string; issueId?: string; note?: string },
  ): void => {
    void runAction({
      action: 'dispatch',
      featurePath: feature.path,
      kind,
      ...(extra?.screenId ? { screenId: extra.screenId } : {}),
      ...(extra?.issueId ? { issueId: extra.issueId } : {}),
      ...(extra?.note ? { note: extra.note } : {}),
    })
  }

  const renderBlockRow = (block: ProductIterateBlock): ReactElement => {
    const screenNode = screenNodeById.get(block.screenId)
    const isSelected = screenFilter === block.screenId
    return (
      <tr key={block.screenId} className={isSelected ? 'is-row-active' : ''}>
        <td className="appdev-cases-screen-col">
          <div className="appdev-cases-screen-cell">
            <button
              type="button"
              className={`appdev-cases-row-btn${isSelected ? ' is-selected' : ''}`}
              onClick={() => setScreenFilter(isSelected ? null : block.screenId)}
            >
              <strong>{block.title}</strong>
              <span className="appdev-mono">{block.screenId}</span>
            </button>
            {screenNode && (
              <button
                type="button"
                className="appdev-link"
                onClick={() => onOpenScreen(screenNode)}
              >
                看样稿
              </button>
            )}
          </div>
        </td>
        <td>
          <span
            className={`appdev-screen-badge${block.machineFailed > 0 ? ' is-warn' : block.machineTotal > 0 && block.machinePassed === block.machineTotal ? ' is-done' : ''}`}
          >
            {block.testLabel}
          </span>
        </td>
        <td>
          <span
            className={`appdev-screen-badge${block.comparison.checked ? ' is-done' : block.needsComparison ? ' is-warn' : ''}`}
          >
            {block.checkLabel}
          </span>
        </td>
        <td>
          <span
            className={`appdev-screen-badge${block.walkTotal > 0 && block.walkPassed === block.walkTotal ? ' is-done' : block.walkTotal > 0 ? ' is-warn' : ''}`}
          >
            {block.walkTotal === 0 ? '无需走查' : `${block.walkPassed}/${block.walkTotal}`}
          </span>
        </td>
        <td>
          <span className={`appdev-screen-badge${block.openIssues > 0 ? ' is-warn' : ' is-done'}`}>
            {block.openIssues > 0 ? `${block.openIssues} 待修` : '0'}
          </span>
        </td>
        <td className="appdev-cases-confirm-col">
          <div className="appdev-cases-confirm-cell">
            {canMutate && (
              <>
                <button
                  type="button"
                  className="appdev-button appdev-btn-xs"
                  disabled={actionBusy || !data.developmentDone || !data.allCasesConfirmed}
                  title="派发本画面的真机重测任务到右侧 Agent"
                  onClick={() => handleDispatch('retest', { screenId: block.screenId })}
                >
                  重测
                </button>
                {block.needsComparison && (
                  <button
                    type="button"
                    className="appdev-button appdev-btn-xs"
                    disabled={actionBusy || !data.developmentDone}
                    title="派发本画面的实际与设计对照任务到右侧 Agent"
                    onClick={() => handleDispatch('compare', { screenId: block.screenId })}
                  >
                    对照
                  </button>
                )}
                {(block.machineFailed > 0 || block.openIssues > 0) && (
                  <button
                    type="button"
                    className="appdev-button appdev-btn-xs is-primary"
                    disabled={actionBusy || !data.developmentDone || !data.allCasesConfirmed}
                    title="派发本画面失败用例/回归问题的定位与修复任务到右侧 Agent"
                    onClick={() => handleDispatch('repair', { screenId: block.screenId })}
                  >
                    修问题
                  </button>
                )}
              </>
            )}
          </div>
        </td>
      </tr>
    )
  }

  return (
    <div className="appdev-station-panel">
      {actionFeedback && (
        <div
          className={`appdev-feedback${actionFeedback.tone === 'error' ? ' is-error' : ' is-ok'}`}
          role="status"
        >
          <span>{actionFeedback.text}</span>
          {onClearFeedback && (
            <button type="button" className="appdev-link" onClick={onClearFeedback}>
              知道了
            </button>
          )}
        </div>
      )}

      {loadError && (
        <div className="appdev-banner is-error" role="status">
          刷新验收数据失败：{loadError}（当前展示上次读取结果）
        </div>
      )}

      {data.issues.length > 0 && (
        <div className="appdev-banner is-error" role="status">
          验收资料发现 {data.issues.length} 处提示：{data.issues.join('；')}
        </div>
      )}

      <section className={`appdev-cases-hero ${heroTone}`} aria-label="④ 迭代与验收进度总览">
        <div className="appdev-cases-hero-copy">
          <span className="appdev-cases-kicker">
            第 4 站 · 迭代与验收 · {data.badge}
            {data.testedBuild ? ` · 包版本 ${data.testedBuild.slice(0, 12)}` : ''}
          </span>
          <h2>{heroHeading}</h2>
          {data.accepted && data.finalNote && <p>签收说明：{data.finalNote}</p>}
          {!data.accepted && data.reasons.length > 0 && (
            <p className="appdev-cases-subnote">待完成门禁：{data.reasons.join('；')}</p>
          )}
        </div>
        <div className="appdev-cases-hero-actions">
          {!data.developmentDone && (
            <button
              type="button"
              className="appdev-button"
              onClick={() => onOpenStation('develop')}
            >
              去 ② 开发完成复核
            </button>
          )}
          {data.developmentDone && !data.allCasesConfirmed && (
            <button type="button" className="appdev-button" onClick={() => onOpenStation('cases')}>
              去 ③ 确认全部用例
            </button>
          )}
          {canMutate && (
            <>
              <button
                type="button"
                className="appdev-button"
                disabled={actionBusy || !data.developmentDone || !data.allCasesConfirmed}
                title="派发全功能第 1 轮机器用例真机重测"
                onClick={() => handleDispatch('retest')}
              >
                全量重测
              </button>
              <button
                type="button"
                className="appdev-button"
                disabled={actionBusy || !data.developmentDone}
                title="派发全功能画面实际与设计定稿对照"
                onClick={() => handleDispatch('compare')}
              >
                实际与设计对照
              </button>
              {data.accepted ? (
                <button
                  type="button"
                  className="appdev-button"
                  disabled={actionBusy}
                  onClick={() =>
                    void runAction({ action: 'withdrawFinal', featurePath: feature.path })
                  }
                >
                  撤回签收
                </button>
              ) : (
                <button
                  type="button"
                  className="appdev-button is-primary"
                  disabled={actionBusy || !data.ready}
                  title={data.ready ? '确认本人最终验收签收' : data.reasons.join('；')}
                  onClick={() => setActiveTab('walkthrough')}
                >
                  本人最终签收
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className="appdev-button"
            disabled={loading}
            onClick={() => void loadIterate()}
          >
            刷新
          </button>
        </div>
      </section>

      <dl className="appdev-counts">
        <div>
          <dt>机器用例通过</dt>
          <dd>
            {data.machinePassed}/{data.machineTotal}
          </dd>
        </div>
        <div>
          <dt>失败用例</dt>
          <dd className={data.machineFailed > 0 ? 'appdev-count-warn' : ''}>
            {data.machineFailed}
          </dd>
        </div>
        <div>
          <dt>未关闭问题单</dt>
          <dd className={data.openIssuesCount > 0 ? 'appdev-count-warn' : ''}>
            {data.openIssuesCount}
          </dd>
        </div>
        <div>
          <dt>画面对照核对</dt>
          <dd>
            {data.comparedScreens}/{data.totalCompareScreens}
          </dd>
        </div>
        <div>
          <dt>人工走查通过</dt>
          <dd>
            {data.walkPassed}/{data.walkTotal}
          </dd>
        </div>
      </dl>

      {data.jobs.length > 0 && (
        <section className="appdev-dev-box" aria-label="迭代队列任务">
          <div className="appdev-dev-box-head">
            <div>
              <h2>进行中 / 已登记迭代任务（{data.jobs.length}）</h2>
              <p>记录于 runs/4-iterate/screens.json，可配合右侧本地 Agent 在真机上执行。</p>
            </div>
          </div>
          <div className="appdev-job-list">
            {data.jobs.map((job) => (
              <div key={job.jobId} className="appdev-job-card">
                <div className="appdev-job-head">
                  <div className="appdev-job-title">
                    <strong>{job.label}</strong>
                    <span className="appdev-status-pill is-active">{job.status}</span>
                    <code className="appdev-mono">#{job.jobId.slice(0, 8)}</code>
                    <span className="appdev-tag">{job.cases.length} 条用例</span>
                  </div>
                  {canMutate && (
                    <button
                      type="button"
                      className="appdev-button appdev-btn-xs"
                      disabled={actionBusy}
                      onClick={() =>
                        void runAction({
                          action: 'cancelJob',
                          featurePath: feature.path,
                          jobId: job.jobId,
                        })
                      }
                    >
                      取消任务
                    </button>
                  )}
                </div>
                {job.detail && <p className="appdev-job-detail">{job.detail}</p>}
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="appdev-dev-box" aria-label="按画面验收进度表">
        <div className="appdev-dev-box-head">
          <div>
            <h2>按画面验收进度</h2>
            <p>点击任意画面行可筛选下方测试结果、回归问题、画面对照与人工走查。</p>
          </div>
          {screenFilter && (
            <button type="button" className="appdev-button" onClick={() => setScreenFilter(null)}>
              清除画面筛选（{screenFilter}）
            </button>
          )}
        </div>
        {data.blocks.length > 0 ? (
          <div className="appdev-cases-table-wrap">
            <table className="appdev-cases-table">
              <thead>
                <tr>
                  <th>画面</th>
                  <th>第 1 轮机器实测</th>
                  <th>实际与设计对照</th>
                  <th>人工走查</th>
                  <th>回归问题</th>
                  <th>快捷操作</th>
                </tr>
              </thead>
              <tbody>{data.blocks.map(renderBlockRow)}</tbody>
            </table>
          </div>
        ) : (
          <p className="appdev-dev-empty">本功能暂无画面或用例数据。</p>
        )}
      </section>

      <div className="appdev-iterate-tabs" role="tablist" aria-label="迭代验收子视图">
        {(
          [
            ['results', `实测结果 (${data.cases.length})`],
            ['issues', `回归问题清单 (${data.openIssuesCount}/${data.issuesList.length})`],
            ['comparisons', `画面对照核对 (${data.comparedScreens}/${data.totalCompareScreens})`],
            ['walkthrough', `人工走查与签收 (${data.walkPassed}/${data.walkTotal})`],
          ] as Array<[IterateTab, string]>
        ).map(([tabKey, label]) => (
          <button
            key={tabKey}
            type="button"
            role="tab"
            aria-selected={activeTab === tabKey}
            className={`appdev-iterate-tab${activeTab === tabKey ? ' is-active' : ''}`}
            onClick={() => setActiveTab(tabKey)}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === 'results' && (
        <section className="appdev-dev-box" aria-label="用例实测结果">
          <div className="appdev-dev-box-head">
            <div>
              <h2>实测结果明细（{filteredCases.length}）</h2>
              <p>
                读取 <code>cases/&lt;caseId&gt;/results/latest/result.json</code>；支持在 Studio
                直接录入或更新实测结论。
              </p>
            </div>
            <div className="appdev-cases-filters">
              {(
                [
                  ['all', '全部'],
                  ['attention', '失败与待测'],
                  ['passed', '已通过'],
                  ['round2', '第 2 轮'],
                ] as Array<[ResultFilter, string]>
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={`appdev-button appdev-btn-xs${resultFilter === k ? ' is-active' : ''}`}
                  onClick={() => setResultFilter(k)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {filteredCases.length > 0 ? (
            <div className="appdev-cases-split">
              <div className="appdev-cases-list" role="listbox" aria-label="实测用例列表">
                {filteredCases.map((c) => {
                  const isSelected = activeCase?.id === c.id
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="option"
                      {...productMenuEvents(feature, {
                        item: { type: 'case', caseId: c.id },
                        title: c.name,
                      })}
                      aria-selected={isSelected}
                      className={`appdev-case-row${isSelected ? ' is-selected' : ''}`}
                      onClick={() => setSelectedCaseId(c.id)}
                    >
                      <div className="appdev-case-row-top">
                        <code className="appdev-mono">{c.id}</code>
                        <span className="appdev-case-row-name">{c.name}</span>
                      </div>
                      <div className="appdev-case-row-meta">
                        <span>{c.screenTitle}</span>
                        <span>第 {c.round} 轮</span>
                        <span>{c.verify}</span>
                        <span
                          className={`appdev-screen-badge is-${resultTone(c.latestResult.state)}`}
                        >
                          {RESULT_LABEL[c.latestResult.state]}
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>

              {activeCase && (
                <article className="appdev-case-detail" aria-label={`实测详情 ${activeCase.id}`}>
                  <header className="appdev-case-detail-head">
                    <div>
                      <code className="appdev-mono">{activeCase.id}</code>
                      <h3>{activeCase.name}</h3>
                    </div>
                    <div className="appdev-tag-row">
                      <span className="appdev-tag">{activeCase.screenTitle}</span>
                      <span className="appdev-tag">{activeCase.type}</span>
                      <span className="appdev-tag">第 {activeCase.round} 轮</span>
                      <span className="appdev-tag">{activeCase.verify}</span>
                      <span
                        className={`appdev-screen-badge is-${resultTone(activeCase.latestResult.state)}`}
                      >
                        {RESULT_LABEL[activeCase.latestResult.state]}
                      </span>
                    </div>
                  </header>

                  <dl className="appdev-case-kv">
                    <div>
                      <dt>前提 / 操作 / 应该看到</dt>
                      <dd>
                        前提：{activeCase.given}
                        {'\n'}操作：{activeCase.when}
                        {'\n'}预期：{activeCase.then}
                      </dd>
                    </div>
                    <div>
                      <dt>最近一次实测记录</dt>
                      <dd>
                        {activeCase.latestResult.state === 'NOT_RUN'
                          ? '暂无实测记录'
                          : `${RESULT_LABEL[activeCase.latestResult.state]}${activeCase.latestResult.at ? ` · ${activeCase.latestResult.at}` : ''}${activeCase.latestResult.device ? ` · 设备 ${activeCase.latestResult.device}` : ''}${activeCase.latestResult.appVersion ? ` · 版本 ${activeCase.latestResult.appVersion}` : ''}\n${activeCase.latestResult.note || '（无详细备注）'}`}
                      </dd>
                    </div>
                  </dl>

                  {canMutate && (
                    <div className="appdev-redraw-box">
                      <div className="appdev-redraw-head">
                        <strong>录入 / 更新实测结果</strong>
                        <span>
                          写入 <code>cases/{activeCase.id}/results/latest/result.json</code>
                        </span>
                      </div>
                      <div className="appdev-case-form-grid">
                        <label>
                          <span>实测结论</span>
                          <select
                            value={recordState}
                            disabled={actionBusy}
                            onChange={(e) =>
                              setRecordState(
                                e.target.value as 'PASSED' | 'FAILED' | 'SKIPPED' | 'BLOCKED',
                              )
                            }
                          >
                            <option value="PASSED">通过（PASSED）</option>
                            <option value="FAILED">失败（FAILED）</option>
                            <option value="SKIPPED">跳过（SKIPPED）</option>
                            <option value="BLOCKED">阻塞（BLOCKED）</option>
                          </select>
                        </label>
                        <label>
                          <span>测试包版本（可选）</span>
                          <input
                            type="text"
                            placeholder="如 1.0.3-debug"
                            value={recordVersion}
                            disabled={actionBusy}
                            onChange={(e) => setRecordVersion(e.target.value)}
                          />
                        </label>
                        <label>
                          <span>测试设备（可选）</span>
                          <input
                            type="text"
                            placeholder="如 Pixel 7 / ADB 序列号"
                            value={recordDevice}
                            disabled={actionBusy}
                            onChange={(e) => setRecordDevice(e.target.value)}
                          />
                        </label>
                      </div>
                      <textarea
                        className="appdev-redraw-input"
                        rows={2}
                        placeholder="填写实际观察现象、截图说明或失败原因…"
                        value={recordNote}
                        disabled={actionBusy}
                        onChange={(e) => setRecordNote(e.target.value)}
                      />
                      {recordState === 'FAILED' && (
                        <label className="appdev-iterate-check">
                          <input
                            type="checkbox"
                            checked={recordOpenIssue}
                            onChange={(e) => setRecordOpenIssue(e.target.checked)}
                          />
                          自动在 <code>cases/{activeCase.id}/issues/</code> 登记或追加回归问题单
                        </label>
                      )}
                      <div className="appdev-redraw-actions">
                        <button
                          type="button"
                          className="appdev-button is-primary"
                          disabled={actionBusy}
                          onClick={() =>
                            void runAction({
                              action: 'recordResult',
                              featurePath: feature.path,
                              caseId: activeCase.id,
                              state: recordState,
                              note: recordNote.trim(),
                              ...(recordVersion.trim() ? { appVersion: recordVersion.trim() } : {}),
                              ...(recordDevice.trim() ? { device: recordDevice.trim() } : {}),
                              openIssue: recordState === 'FAILED' ? recordOpenIssue : false,
                            })
                          }
                        >
                          保存实测结果
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              )}
            </div>
          ) : (
            <p className="appdev-dev-empty">当前筛选条件下暂无用例。</p>
          )}
        </section>
      )}

      {activeTab === 'issues' && (
        <section className="appdev-dev-box" aria-label="回归问题清单">
          <div className="appdev-dev-box-head">
            <div>
              <h2>回归问题清单（{filteredIssues.length}）</h2>
              <p>
                读取 <code>cases/&lt;caseId&gt;/issues/ISSUE-*.md</code>
                ；未关闭问题单会阻塞最终签收。
              </p>
            </div>
          </div>
          {filteredIssues.length === 0 ? (
            <p className="appdev-dev-empty">当前没有回归问题单。实测记录失败时会自动生成。</p>
          ) : (
            <div className="appdev-job-list">
              {filteredIssues.map((issue) => (
                <div
                  key={issue.id}
                  className="appdev-job-card"
                  tabIndex={0}
                  {...productMenuEvents(feature, {
                    item: { type: 'issue', caseId: issue.caseId, issueId: issue.id },
                    title: issue.caseName,
                  })}
                >
                  <div className="appdev-job-head">
                    <div className="appdev-job-title">
                      <code className="appdev-mono">{issue.id}</code>
                      <strong>
                        {issue.caseId} · {issue.caseName}
                      </strong>
                      <span
                        className={`appdev-screen-badge${issue.open ? ' is-warn' : ' is-done'}`}
                      >
                        {ISSUE_LABEL[issue.state] ?? issue.state}
                      </span>
                      <span className="appdev-tag">复现 {issue.reproductions} 次</span>
                    </div>
                    {canMutate && issue.open && (
                      <button
                        type="button"
                        className="appdev-button appdev-btn-xs is-primary"
                        disabled={actionBusy || !data.developmentDone || !data.allCasesConfirmed}
                        onClick={() =>
                          handleDispatch('repair', {
                            ...(issue.screenId ? { screenId: issue.screenId } : {}),
                            issueId: issue.id,
                          })
                        }
                      >
                        派 Agent 定位修复
                      </button>
                    )}
                  </div>
                  <p className="appdev-job-detail">
                    现象：{issue.summary || '（无）'}
                    {issue.diagnosis ? `\n定位：${issue.diagnosis}` : ''}
                    {issue.plan ? `\n方案：${issue.plan}` : ''}
                    {issue.note ? `\n备注：${issue.note}` : ''}
                  </p>
                  {canMutate && (
                    <div className="appdev-iterate-inline">
                      <input
                        type="text"
                        className="appdev-iterate-note-input"
                        placeholder="状态流转备注（可选）…"
                        value={issueNotes[issue.id] ?? ''}
                        disabled={actionBusy}
                        onChange={(e) =>
                          setIssueNotes((prev) => ({ ...prev, [issue.id]: e.target.value }))
                        }
                      />
                      <div className="appdev-actions">
                        {issue.open ? (
                          <>
                            <button
                              type="button"
                              className="appdev-button appdev-btn-xs"
                              disabled={actionBusy}
                              onClick={async () => {
                                const res = await runAction({
                                  action: 'updateIssue',
                                  featurePath: feature.path,
                                  issueId: issue.id,
                                  caseId: issue.caseId,
                                  nextState: 'FIXING',
                                  ...(issueNotes[issue.id]?.trim()
                                    ? { note: issueNotes[issue.id].trim() }
                                    : {}),
                                })
                                if (res?.ok) {
                                  setIssueNotes((prev) => ({ ...prev, [issue.id]: '' }))
                                }
                              }}
                            >
                              标记修复中
                            </button>
                            <button
                              type="button"
                              className="appdev-button appdev-btn-xs is-primary"
                              disabled={actionBusy}
                              onClick={async () => {
                                const res = await runAction({
                                  action: 'updateIssue',
                                  featurePath: feature.path,
                                  issueId: issue.id,
                                  caseId: issue.caseId,
                                  nextState: 'CLOSED',
                                  ...(issueNotes[issue.id]?.trim()
                                    ? { note: issueNotes[issue.id].trim() }
                                    : {}),
                                })
                                if (res?.ok) {
                                  setIssueNotes((prev) => ({ ...prev, [issue.id]: '' }))
                                }
                              }}
                            >
                              关闭已解决
                            </button>
                            <button
                              type="button"
                              className="appdev-button appdev-btn-xs"
                              disabled={actionBusy}
                              onClick={async () => {
                                const res = await runAction({
                                  action: 'updateIssue',
                                  featurePath: feature.path,
                                  issueId: issue.id,
                                  caseId: issue.caseId,
                                  nextState: 'MISJUDGED',
                                  ...(issueNotes[issue.id]?.trim()
                                    ? { note: issueNotes[issue.id].trim() }
                                    : {}),
                                })
                                if (res?.ok) {
                                  setIssueNotes((prev) => ({ ...prev, [issue.id]: '' }))
                                }
                              }}
                            >
                              标为误判
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="appdev-button appdev-btn-xs"
                            disabled={actionBusy}
                            onClick={async () => {
                              const res = await runAction({
                                action: 'updateIssue',
                                featurePath: feature.path,
                                issueId: issue.id,
                                caseId: issue.caseId,
                                nextState: 'CONFIRMED',
                                ...(issueNotes[issue.id]?.trim()
                                  ? { note: issueNotes[issue.id].trim() }
                                  : {}),
                              })
                              if (res?.ok) {
                                setIssueNotes((prev) => ({ ...prev, [issue.id]: '' }))
                              }
                            }}
                          >
                            重新打开
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === 'comparisons' && (
        <section className="appdev-dev-box" aria-label="画面实际与设计对照核对">
          <div className="appdev-dev-box-head">
            <div>
              <h2>实际与设计对照核对（{compareBlocks.length}）</h2>
              <p>
                核对真机实际画面与第 1 站定稿效果图/规格是否一致，记录写入{' '}
                <code>runs/4-iterate/screens.json</code>。
              </p>
            </div>
          </div>
          {compareBlocks.length === 0 ? (
            <p className="appdev-dev-empty">当前没有需要画面对照的自有画面。</p>
          ) : (
            <div className="appdev-job-list">
              {compareBlocks.map((block) => {
                const screenNode = screenNodeById.get(block.screenId)
                return (
                  <div key={block.screenId} className="appdev-job-card">
                    <div className="appdev-job-head">
                      <div className="appdev-job-title">
                        <strong>{block.title}</strong>
                        <code className="appdev-mono">{block.screenId}</code>
                        <span
                          className={`appdev-screen-badge${block.comparison.checked ? ' is-done' : ' is-warn'}`}
                        >
                          {block.checkLabel}
                        </span>
                      </div>
                      <div className="appdev-actions">
                        {screenNode && (
                          <button
                            type="button"
                            className="appdev-button appdev-btn-xs"
                            onClick={() => onOpenScreen(screenNode)}
                          >
                            看第 1 站样稿
                          </button>
                        )}
                        {canMutate && (
                          <button
                            type="button"
                            className="appdev-button appdev-btn-xs"
                            disabled={actionBusy || !data.developmentDone}
                            onClick={() => handleDispatch('compare', { screenId: block.screenId })}
                          >
                            派 Agent 真机对照
                          </button>
                        )}
                      </div>
                    </div>
                    {block.comparison.note && (
                      <p className="appdev-job-detail">
                        核对结论（{block.comparison.conclusion}）：{block.comparison.note}
                      </p>
                    )}
                    {block.comparison.items.length > 0 && (
                      <div className="appdev-iterate-diff-list">
                        {block.comparison.items.map((it, idx) => (
                          <div key={`${it.item}-${idx}`} className="appdev-iterate-diff-row">
                            <code className="appdev-mono">{it.item}</code>
                            <span>{it.target}</span>
                            <span
                              className={`appdev-screen-badge${it.verdict === '一致' ? ' is-done' : ' is-warn'}`}
                            >
                              {it.verdict}
                              {it.severity !== '无' ? ` · ${it.severity}` : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {canMutate && (
                      <div className="appdev-iterate-inline">
                        <input
                          type="text"
                          className="appdev-iterate-note-input"
                          placeholder="对照核对说明（可选，例如：文字/布局/状态切换均与定稿一致）…"
                          value={compareNotes[block.screenId] ?? ''}
                          disabled={actionBusy || !block.designDigest}
                          onChange={(e) =>
                            setCompareNotes((prev) => ({
                              ...prev,
                              [block.screenId]: e.target.value,
                            }))
                          }
                        />
                        <div className="appdev-actions">
                          <button
                            type="button"
                            className="appdev-button appdev-btn-xs is-primary"
                            disabled={actionBusy || !block.designDigest}
                            title={
                              block.designDigest
                                ? '标记本画面实际与设计一致，可交用户验收'
                                : '缺少第 1 站定稿效果图或规格'
                            }
                            onClick={async () => {
                              const res = await runAction({
                                action: 'recordComparison',
                                featurePath: feature.path,
                                screenId: block.screenId,
                                expectedDesignDigest: block.designDigest,
                                conclusion: '可交用户验收',
                                ...(compareNotes[block.screenId]?.trim()
                                  ? { note: compareNotes[block.screenId].trim() }
                                  : {}),
                              })
                              if (res?.ok) {
                                setCompareNotes((prev) => ({ ...prev, [block.screenId]: '' }))
                              }
                            }}
                          >
                            标记可交用户验收
                          </button>
                          <button
                            type="button"
                            className="appdev-button appdev-btn-xs"
                            disabled={actionBusy || !block.designDigest}
                            onClick={async () => {
                              const res = await runAction({
                                action: 'recordComparison',
                                featurePath: feature.path,
                                screenId: block.screenId,
                                expectedDesignDigest: block.designDigest,
                                conclusion: '有差异',
                                ...(compareNotes[block.screenId]?.trim()
                                  ? { note: compareNotes[block.screenId].trim() }
                                  : {}),
                              })
                              if (res?.ok) {
                                setCompareNotes((prev) => ({ ...prev, [block.screenId]: '' }))
                              }
                            }}
                          >
                            记录有差异
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}

      {activeTab === 'walkthrough' && (
        <>
          <section className="appdev-dev-box" aria-label="人工走查签核">
            <div className="appdev-dev-box-head">
              <div>
                <h2>
                  人工走查清单（已通过 {data.walkPassed}/{data.walkTotal}）
                </h2>
                <p>
                  包含全部第 1 轮「正常进入」与「人工」用例，签核写入{' '}
                  <code>cases/&lt;caseId&gt;/sign.json</code>；版本、设计或用例变更后需重新走查。
                </p>
              </div>
            </div>
            {walkthroughCases.length === 0 ? (
              <p className="appdev-dev-empty">当前没有需人工走查的第 1 轮用例。</p>
            ) : (
              <div className="appdev-job-list">
                {walkthroughCases.map((c) => (
                  <div key={c.id} className="appdev-job-card">
                    <div className="appdev-job-head">
                      <div className="appdev-job-title">
                        <code className="appdev-mono">{c.id}</code>
                        <strong>{c.name}</strong>
                        <span className="appdev-tag">{c.screenTitle}</span>
                        <span className="appdev-tag">{c.type}</span>
                        <span className="appdev-tag">{c.verify}</span>
                        <span
                          className={`appdev-screen-badge${c.walkPassed ? ' is-done' : ' is-warn'}`}
                        >
                          {c.walkPassed
                            ? '✓ 已走查通过'
                            : c.walkSign?.verdict === 'FAILED'
                              ? '走查未通过'
                              : c.walkSign
                                ? '依据已变 · 需重走查'
                                : '待走查'}
                        </span>
                      </div>
                    </div>
                    <p className="appdev-job-detail">
                      操作：{c.when}
                      {'\n'}应该看到：{c.then}
                      {c.walkSign?.note ? `\n上次走查说明：${c.walkSign.note}` : ''}
                    </p>
                    {canMutate && c.walkBinding && (
                      <div className="appdev-iterate-inline">
                        <input
                          type="text"
                          className="appdev-iterate-note-input"
                          placeholder="走查观察说明（可选）…"
                          value={walkNotes[c.id] ?? ''}
                          disabled={actionBusy}
                          onChange={(e) =>
                            setWalkNotes((prev) => ({ ...prev, [c.id]: e.target.value }))
                          }
                        />
                        <div className="appdev-actions">
                          <button
                            type="button"
                            className="appdev-button appdev-btn-xs is-primary"
                            disabled={
                              actionBusy || !data.developmentDone || !data.allCasesConfirmed
                            }
                            onClick={async () => {
                              const res = await runAction({
                                action: 'walkSign',
                                featurePath: feature.path,
                                caseId: c.id,
                                binding: c.walkBinding!,
                                verdict: 'PASSED',
                                note: walkNotes[c.id]?.trim() || '真机人工走查通过',
                              })
                              if (res?.ok) {
                                setWalkNotes((prev) => ({ ...prev, [c.id]: '' }))
                              }
                            }}
                          >
                            ✓ 走查通过
                          </button>
                          <button
                            type="button"
                            className="appdev-button appdev-btn-xs"
                            disabled={
                              actionBusy || !data.developmentDone || !data.allCasesConfirmed
                            }
                            onClick={async () => {
                              const res = await runAction({
                                action: 'walkSign',
                                featurePath: feature.path,
                                caseId: c.id,
                                binding: c.walkBinding!,
                                verdict: 'FAILED',
                                note: walkNotes[c.id]?.trim() || '走查未通过，待修复',
                              })
                              if (res?.ok) {
                                setWalkNotes((prev) => ({ ...prev, [c.id]: '' }))
                              }
                            }}
                          >
                            ✗ 走查不通过
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="appdev-dev-box" aria-label="本人最终签收门禁">
            <div className="appdev-dev-box-head">
              <div>
                <h2>本人最终签收门禁</h2>
                <p>
                  全部 6 项门禁达标后，由本人确认最终签收并写入{' '}
                  <code>runs/4-iterate/screens.json</code> 与{' '}
                  <code>runs/4-iterate/station.json</code>。
                </p>
              </div>
            </div>
            <div className="appdev-iterate-gates">
              {data.gateChecks.map((g) => (
                <div key={g.key} className={`appdev-iterate-gate${g.ok ? ' is-done' : ' is-warn'}`}>
                  <strong>
                    {g.ok ? '✓' : '○'} {g.label}
                  </strong>
                  <span>{g.detail}</span>
                </div>
              ))}
            </div>
            {canMutate && !data.accepted && (
              <div className="appdev-iterate-inline">
                <input
                  type="text"
                  className="appdev-iterate-note-input"
                  placeholder="本人签收说明（可选，例如：真机手测核心路径与边界均无异常）…"
                  value={finalNote}
                  disabled={actionBusy || !data.ready}
                  onChange={(e) => setFinalNote(e.target.value)}
                />
                <button
                  type="button"
                  className="appdev-button is-primary"
                  disabled={actionBusy || !data.ready}
                  title={data.ready ? '确认本人最终签收' : data.reasons.join('；')}
                  onClick={async () => {
                    const res = await runAction({
                      action: 'finish',
                      featurePath: feature.path,
                      expectedRevision: data.revision,
                      ...(finalNote.trim() ? { note: finalNote.trim() } : {}),
                    })
                    if (res?.ok) setFinalNote('')
                  }}
                >
                  确认本人最终签收
                </button>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
