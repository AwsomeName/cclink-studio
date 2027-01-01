import { productMenuEvents } from '../context-actions/app-development-context-surface'
import { MockupViewer } from './MockupViewer'
import { AndroidDisplay } from '../../components/workbench/AndroidDisplay'
import { useAndroidStore } from '../../stores/android-store'
import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  ProductIterateActionInput,
  ProductIterateJob,
  ProductIterateCase,
  ProductIterateIssue,
  ProductIterateResult,
  ProductIterateSnapshot,
  ProductNode,
} from '@shared/app-development'
import { nextProductRound } from '@shared/app-development'
import type { ProductRoundPreview, ProductRoundPreviewInput } from '@shared/app-development'
import type { ProductActionFeedback } from './AppDevelopmentViews'

export interface IterateStationViewProps {
  mockupOrigin?: string
  focusId?: string
  feature: ProductNode
  screens: ProductNode[]
  reloadToken: number
  actionBusy?: boolean
  actionFeedback?: ProductActionFeedback | null
  onPreviewRound?: (
    input: Omit<ProductRoundPreviewInput, 'workspacePath'>,
  ) => Promise<ProductRoundPreview>
  onReadIterate?: (featurePath: string) => Promise<ProductIterateSnapshot | null>
  onIterateAction?: (input: ProductIterateActionInput) => Promise<ProductIterateResult | null>
  onClearFeedback?: () => void
  onOpenScreen: (screen: ProductNode) => void
  onOpenStation: (station: 'define' | 'develop' | 'cases') => void
}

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

function passed(c: ProductIterateCase) {
  return c.isWalkthrough ? c.walkPassed : !c.latestResult.stale && c.latestResult.state === 'PASSED'
}

function DesignPane({ node, origin }: { node: ProductNode; origin?: string }) {
  const [state, setState] = useState('')
  const [spec, setSpec] = useState(false)
  return (
    <>
      <MockupViewer
        node={node}
        mockupOrigin={origin}
        mockupPath={node.mockupPath}
        states={node.screenSpec?.states ?? []}
        activeState={state}
        onStateChange={setState}
        variant="a"
        screenName={node.name}
        showSpec={spec}
        onToggleSpec={() => setSpec(!spec)}
      />
      {spec && <p>{node.description || node.name}</p>}
    </>
  )
}

export function IterateStationView({
  feature,
  focusId,
  screens,
  mockupOrigin,
  onOpenScreen,
  onPreviewRound,
  onReadIterate,
  onIterateAction,
  actionBusy,
  actionFeedback,
  onClearFeedback,
  onOpenStation,
  reloadToken,
}: IterateStationViewProps): ReactElement {
  const [data, setData] = useState<ProductIterateSnapshot | null>(null)
  const [notice, setNotice] = useState('')
  const [retry, setRetry] = useState(0)
  const [compare, setCompare] = useState(false)
  const [tab, setTab] = useState<'issues' | 'tests' | 'history'>('issues')
  const [preview, setPreview] = useState<ProductRoundPreview>()
  const [previewing, setPreviewing] = useState(false)
  const [note, setNote] = useState('')
  const [signNote, setSignNote] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (preview) dialog.current?.showModal?.()
  }, [preview])
  const [summary, setSummary] = useState('')
  const [selected, setSelected] = useState('')
  const [png, setPng] = useState('')
  const upload = useRef<HTMLInputElement>(null)
  const serial = useAndroidStore((s) => s.activeSerial)
  const phone = useAndroidStore((s) =>
    s.physicalDevices.find((d) => d.serial === s.activeSerial && d.state === 'device'),
  )
  const online = useAndroidStore(
    (s) =>
      !!onIterateAction &&
      s.deviceMode === 'physical' &&
      !!s.activeSerial &&
      s.adbAvailable !== false &&
      (s.adbAvailable === null || !!phone),
  )
  const model = useAndroidStore((s) => s.deviceInfo?.model)
  useEffect(() => {
    let live = true
    if (!onReadIterate) return
    void onReadIterate(feature.path)
      .then((next) => {
        if (!live) return
        setData(next)
        setNotice(next ? '' : '读取失败，请刷新重试')
      })
      .catch((e: Error) => {
        if (live) {
          setNotice(e.message)
          setData(null)
        }
      })
    return () => {
      live = false
    }
  }, [feature.path, onReadIterate, reloadToken, retry])
  if (!data || data.featurePath !== feature.path)
    return (
      <div className="appdev-banner">
        {notice || (!onReadIterate ? '当前仅供查看' : '正在读取实测记录…')}
        {notice && <button onClick={() => setRetry((n) => n + 1)}>刷新</button>}
      </div>
    )
  const { featurePath, testedBuild } = data
  const pages = data.blocks.filter((b) => !b.isUnassigned && (!focusId || focusId === b.screenId))
  const page = pages.find((b) => b.screenId === selected) ?? pages[0]
  if (focusId && !page) return <p>当前页面没有可用实测记录，请核对页面归属。</p>
  const design = screens.find((n) => n.id === page?.screenId)
  const scope = focusId ? page : data
  const issues = data.issuesList.filter((i) => !focusId || i.screenId === focusId)
  const open = issues.filter((i) => i.open)
  const repairable = open.filter((i) => !['RETEST', 'ACCEPTANCE'].includes(i.state))
  const cases = data.cases.filter((c) => !focusId || c.screen === focusId)
  const active = data.jobs.filter((j) => ['排队中', 'running'].includes(j.status))
  const disabled = !!actionBusy || !onIterateAction
  const busy = disabled || previewing || active.length > 0
  const ready = scope.developmentDone && (focusId ? page.casesConfirmed : data.checklistReady)
  const canTest = online && !busy && ready
  const run = (input: ProductIterateActionInput) =>
    disabled ? undefined : onIterateAction?.(input)
  const history = (data.signoffs ?? []).filter(
    (s) => !focusId || s.screens.some((p) => p.screenId === focusId),
  )
  const next = (round?: string) => nextProductRound(round ?? 'R1')
  const previewRound = async (issue?: ProductIterateIssue) => {
    if (!onPreviewRound || busy) return
    setPreviewing(true)
    try {
      const result = await onPreviewRound({ featurePath, screenId: focusId, issueId: issue?.id })
      setNote(issue ? (issue.summary || issue.caseName).slice(0, 2000) : '')
      setPreview(result)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '预览失败，请重试')
    } finally {
      setPreviewing(false)
    }
  }
  const applyRound = async () => {
    if (!preview || busy) return
    const result = await run({
      featurePath,
      action: 'startRound',
      expectedRevision: preview.revision,
      screenId: preview.screenId,
      issueId: preview.issueId,
      note: note.trim(),
    })
    if (!result?.ok || !dialog.current) return
    setPreview(undefined)
    const target = screens.find((n) => n.id === preview.screenId)
    if (target && !focusId) onOpenScreen(target)
    else onOpenStation('define')
  }
  const dispatch = (kind: ProductIterateJob['kind'], issueIds?: string[]) =>
    run({
      action: 'dispatch',
      kind,
      featurePath,
      screenId: focusId,
      requestId: crypto.randomUUID(),
      device: kind === 'repair' ? undefined : (serial ?? undefined),
      ...(issueIds?.length === 1 ? { issueId: issueIds[0] } : { issueIds }),
    })
  const create = async (capture = false) => {
    if (!summary.trim() && !capture && !png) return
    const result = await run({
      action: 'createIssue',
      featurePath,
      screenId: page?.screenId,
      device: online ? (serial ?? undefined) : undefined,
      summary: summary.trim() || (page?.title ?? feature.name) + ' · 截屏反馈',
      capture,
      pngBase64: capture ? undefined : png || undefined,
    })
    if (result?.ok) {
      setTab('issues')
      setSummary('')
      if (!capture) setPng('')
    }
  }
  const choose = (file?: File) => {
    if (!file) return
    if (file.type !== 'image/png' || file.size > 12 * 1024 * 1024) {
      setNotice('请选用 12 MB 以内的 PNG 截图')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      setPng(String(reader.result).split(',')[1])
      setTab('issues')
      setNotice('')
    }
    reader.onerror = () => setNotice('读取截图失败')
    reader.readAsDataURL(file)
  }
  const last = data.jobs.find((j) => !focusId || j.screens.includes(focusId))
  const showDesign = compare || !online
  return (
    <section className="appdev-iterate" aria-label="实机测试与迭代工作台">
      <header className="appdev-iterate-inline">
        <strong className={online ? 'is-online' : ''}>
          {online
            ? '● ' +
              (phone?.model || model || serial) +
              ' · ' +
              (phone?.transport === 'wifi' ? 'Wi-Fi' : 'USB')
            : '未连接真机 · 离线截图模式'}
        </strong>
        <span>{data.appVersion || '版本未记录'}</span>
        <code title={testedBuild}>
          {testedBuild
            ? 'SHA-256 ' + (testedBuild.length === 64 ? testedBuild.slice(0, 12) + '…' : '未记录')
            : '尚无实测包'}
        </code>
        <button
          className="appdev-button is-primary"
          disabled={!canTest}
          onClick={() => void dispatch('install')}
        >
          ⚡ 保数据装新包复测
        </button>
        <button
          className="appdev-button"
          disabled={!canTest || !cases.some((c) => !c.isWalkthrough)}
          onClick={() => void dispatch('retest')}
        >
          🤖 跑实机自动测
        </button>
      </header>
      {(notice || actionFeedback || data.issues.length > 0) && (
        <div role="status" className="appdev-feedback">
          {notice || actionFeedback?.text || data.issues.join(' · ')}
          <button
            onClick={() => {
              setNotice('')
              onClearFeedback?.()
            }}
          >
            知道了
          </button>
        </div>
      )}
      {active.map((job) => (
        <div className="appdev-iterate-inline" key={job.jobId}>
          <span>
            {job.label} · {job.status === 'running' ? '执行中' : job.status}
          </span>
          <button
            className="appdev-button"
            disabled={disabled}
            onClick={() => void run({ featurePath, action: 'cancelJob', jobId: job.jobId })}
          >
            停止任务
          </button>
        </div>
      ))}
      {!active.length && last && last.status !== '已完成' && (
        <div>
          {last.label} · {last.status} {last.detail}
        </div>
      )}
      <div className="appdev-iterate-split">
        <section className="appdev-mirror">
          <div className="appdev-iterate-inline">
            {pages.length > 1 && (
              <select
                aria-label="取证与样稿页面"
                value={page.screenId}
                onChange={(e) => setSelected(e.target.value)}
              >
                {pages.map((b) => (
                  <option key={b.screenId} value={b.screenId}>
                    {b.title}
                  </option>
                ))}
              </select>
            )}
            <button
              className="appdev-button"
              aria-pressed={!showDesign}
              disabled={!online}
              onClick={() => setCompare(false)}
            >
              真机实时投屏
            </button>
            <button
              className="appdev-button"
              aria-pressed={showDesign}
              onClick={() => setCompare(true)}
            >
              真机 ↔ 定稿样稿对照
            </button>
            <button
              className="appdev-button is-primary"
              disabled={disabled}
              onClick={() => (online ? void create(true) : upload.current?.click())}
            >
              {online ? '📸 截屏记问题' : '附加截图'}
            </button>
            <input
              hidden
              type="file"
              accept="image/png"
              ref={upload}
              onChange={(e) => {
                choose(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </div>
          <div className="appdev-mirror-stage">
            <div>
              {online ? (
                <AndroidDisplay />
              ) : png ? (
                <img alt="离线实拍截图" src={'data:image/png;base64,' + png} />
              ) : (
                <div className="appdev-offline">
                  <strong>未连接 Android 真机</strong>
                  <p>在「主机」连接 USB 或 Wi-Fi 真机，或上传实拍截图与样稿并排对照。</p>
                  <button
                    className="appdev-button"
                    disabled={disabled}
                    onClick={() => upload.current?.click()}
                  >
                    上传 PNG 截图
                  </button>
                </div>
              )}
            </div>
            {showDesign && (
              <div>
                {design?.screenWorkflow?.confirmed ? (
                  <DesignPane key={design.key} node={design} origin={mockupOrigin} />
                ) : (
                  <p>当前页面暂无定稿样稿</p>
                )}
              </div>
            )}
          </div>
          <div className="appdev-iterate-inline">
            {online &&
              [
                ['back', '返回'],
                ['home', '桌面'],
                ['recent', '最近'],
              ].map(([key, title]) => (
                <button
                  className="appdev-button"
                  key={key}
                  onClick={() =>
                    void window.cclinkStudio.android
                      .pressKey(key)
                      .catch(() => setNotice('按键失败，请检查真机连接'))
                  }
                >
                  {title}
                </button>
              ))}
            {showDesign && page && (
              <>
                <span>
                  {page.comparison.conclusion} {page.comparison.note}
                </span>
                <button
                  className="appdev-button"
                  disabled={
                    !online ||
                    busy ||
                    !scope.developmentDone ||
                    !testedBuild ||
                    pages.some((b) => b.requiresNewBuild)
                  }
                  onClick={() => void dispatch('compare')}
                >
                  派 AI 对照{focusId ? '本页' : '全功能'}
                </button>
                <select
                  aria-label="手动记录对照结论"
                  value=""
                  disabled={busy || !page.developmentDone || !testedBuild || page.requiresNewBuild}
                  onChange={(e) =>
                    void run({
                      action: 'recordComparison',
                      featurePath,
                      screenId: page.screenId,
                      expectedDesignDigest: page.designDigest,
                      conclusion: e.target.value as '可交用户验收' | '有差异' | '需你定',
                    })
                  }
                >
                  <option value="" disabled>
                    记录对照结论
                  </option>
                  {['可交用户验收', '有差异', '需你定'].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </>
            )}
          </div>
        </section>
        <section className="appdev-iteration-panel">
          <div className="appdev-iterate-tabs" role="tablist">
            <button
              role="tab"
              aria-selected={tab === 'issues'}
              className={'appdev-iterate-tab' + (tab === 'issues' ? ' is-active' : '')}
              onClick={() => setTab('issues')}
            >
              🔧 问题与迭代 · {open.length} 待处理
            </button>
            <button
              role="tab"
              aria-selected={tab === 'tests'}
              className={'appdev-iterate-tab' + (tab === 'tests' ? ' is-active' : '')}
              onClick={() => setTab('tests')}
            >
              🧪 实机测试项 · {cases.filter(passed).length}/{cases.length}
            </button>
            <button
              role="tab"
              aria-selected={tab === 'history'}
              className={'appdev-iterate-tab' + (tab === 'history' ? ' is-active' : '')}
              onClick={() => setTab('history')}
            >
              历史签收记录 · {history.length}
            </button>
          </div>
          <div className="appdev-iteration-list" role="tabpanel">
            {tab === 'history' ? (
              <>
                {!history.length && <p>当前范围暂无签收记录。</p>}
                {history.map((s) => (
                  <article className="appdev-job-card" key={s.signoffId ?? s.signedAt + s.revision}>
                    <strong>
                      {s.productRound} ·{' '}
                      {s.scope.kind === 'feature'
                        ? '整功能 · ' + feature.name
                        : '单页 · ' +
                          (screens.find((n) => n.id === s.screens[0].screenId)?.name ??
                            s.scope.screenId)}
                    </strong>
                    <time dateTime={s.signedAt}>{new Date(s.signedAt).toLocaleString()}</time>
                    <small>实测包 {s.appVersion || s.testedBuild}</small>
                    {s.apkSha256 && <code>SHA-256 {s.apkSha256}</code>}
                    {s.scope.kind === 'feature' && (
                      <small>
                        {s.screens.map((p) => p.screenId + ' · ' + p.productRound).join('、')}
                      </small>
                    )}
                    <p>{s.note || '无备注'}</p>
                  </article>
                ))}
              </>
            ) : tab === 'issues' ? (
              <>
                <form
                  className="appdev-iterate-inline"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void create()
                  }}
                >
                  <input
                    className="appdev-iterate-note-input"
                    aria-label="问题描述"
                    maxLength={4000}
                    placeholder="一句话记问题，回车保存"
                    disabled={disabled}
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing && e.key === 'Enter') e.preventDefault()
                    }}
                  />
                  {png && (
                    <button type="button" onClick={() => setPng('')}>
                      已附截图 ×
                    </button>
                  )}
                  <button
                    className="appdev-button"
                    disabled={disabled || (!summary.trim() && !png)}
                  >
                    记问题
                  </button>
                </form>
                {repairable.length > 1 && (
                  <button
                    className="appdev-button is-primary"
                    disabled={busy || !scope.developmentDone}
                    onClick={() =>
                      void dispatch(
                        'repair',
                        repairable.map((i) => i.id),
                      )
                    }
                  >
                    合批派 AI 一次修完 · {repairable.length}
                  </button>
                )}
                {!issues.length && <p>暂无问题单。可直接记下现象，也可截屏取证。</p>}
                {issues.map((i) => (
                  <article
                    className="appdev-job-card"
                    key={i.filePath}
                    tabIndex={0}
                    {...productMenuEvents(feature, {
                      item: { type: 'issue', caseId: i.caseId, issueId: i.id },
                      title: i.summary || i.caseName,
                    })}
                  >
                    <div className="appdev-job-head">
                      <strong>
                        <code>{i.id}</code> {i.summary || i.caseName}
                      </strong>
                      <span className={'appdev-screen-badge ' + (i.open ? 'is-warn' : 'is-done')}>
                        {ISSUE_LABEL[i.state]}
                      </span>
                    </div>
                    <small>
                      {[i.screenId, i.caseId, i.device, i.appVersion, i.apkSha256?.slice(0, 10)]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                    {(i.screenshots?.length || i.logcatPath) && (
                      <details>
                        <summary>查看证据路径</summary>
                        {[...(i.screenshots ?? []), i.logcatPath].filter(Boolean).join(' · ')}
                      </details>
                    )}
                    {i.note && <p>{i.note}</p>}
                    <div className="appdev-iterate-inline">
                      {i.open && (
                        <>
                          {i.state === 'RETEST' ? (
                            <button
                              className="appdev-button is-primary"
                              disabled={!canTest}
                              onClick={() => void dispatch('install', [i.id])}
                            >
                              ⚡ 保数据装新包验证
                            </button>
                          ) : (
                            <button
                              className="appdev-button"
                              disabled={busy || !scope.developmentDone}
                              onClick={() => void dispatch('repair', [i.id])}
                            >
                              派 AI 修复此问题
                            </button>
                          )}
                          <button
                            className="appdev-button"
                            disabled={busy || !onPreviewRound}
                            onClick={() => void previewRound(i)}
                          >
                            转{' '}
                            {next(
                              data.blocks.find((b) => b.screenId === i.screenId)?.productRound ??
                                data.productRound,
                            )}{' '}
                            改产品设计 ↗
                          </button>
                          <button
                            className="appdev-button"
                            disabled={busy}
                            onClick={() =>
                              void run({
                                action: 'updateIssue',
                                featurePath,
                                caseId: i.caseId,
                                issueId: i.id,
                                nextState: 'WONTFIX',
                              })
                            }
                          >
                            不修复
                          </button>
                        </>
                      )}
                      <button
                        className="appdev-button"
                        disabled={busy}
                        onClick={() =>
                          void run({
                            action: 'updateIssue',
                            featurePath,
                            caseId: i.caseId,
                            issueId: i.id,
                            nextState: i.open ? 'CLOSED' : 'CONFIRMED',
                          })
                        }
                      >
                        {i.open ? '关单' : '重开问题'}
                      </button>
                    </div>
                  </article>
                ))}
              </>
            ) : (
              <>
                {!cases.length && <p>当前范围尚未添加验收项。</p>}
                {cases.map((c) => (
                  <article key={c.id} className="appdev-job-card">
                    <strong>
                      {c.isWalkthrough ? '本人走查' : '自动测'} · {c.name}
                    </strong>
                    <small>
                      {c.screenTitle} · {c.then}
                    </small>
                    {c.isWalkthrough ? (
                      <label className="appdev-iterate-check">
                        <input
                          type="checkbox"
                          checked={c.walkPassed}
                          disabled={busy || !c.walkBinding || !testedBuild || !ready}
                          onChange={(e) =>
                            void run({
                              action: 'walkSign',
                              featurePath,
                              caseId: c.id,
                              binding: c.walkBinding!,
                              verdict: e.target.checked ? 'PASSED' : 'FAILED',
                              note: '',
                            })
                          }
                        />
                        本人已走查通过
                      </label>
                    ) : (
                      <span>
                        {c.latestResult.stale
                          ? '已过期 · 待复测'
                          : RESULT_LABEL[c.latestResult.state]}{' '}
                        · {c.latestResult.appVersion} {c.latestResult.note}
                      </span>
                    )}
                  </article>
                ))}
                {pages.map((b) => (
                  <details key={b.screenId}>
                    <summary>
                      {b.title} · {b.comparison.conclusion}
                    </summary>
                    {b.comparison.note}
                    {b.comparison.items.map((it, i) => (
                      <p key={i}>
                        {it.item} · {it.target} → {it.actual} · {it.verdict}
                      </p>
                    ))}
                  </details>
                ))}
              </>
            )}
          </div>
          <footer className="appdev-iterate-inline">
            {!ready ? (
              <button
                className="appdev-button"
                onClick={() => onOpenStation(scope.developmentDone ? 'cases' : 'develop')}
              >
                {scope.developmentDone ? '完善验收清单' : '完成开发'}
              </button>
            ) : (
              <span>
                {scope.accepted
                  ? '已签收'
                  : pages.some((p) => p.requiresNewBuild)
                    ? '本轮需安装新包实测，旧包不可签收'
                    : scope.ready
                      ? '已满足签收条件'
                      : focusId
                        ? [page.testLabel, page.checkLabel, open.length + ' 项待处理'].join(' · ')
                        : data.reasons.join(' · ')}
              </span>
            )}
            {scope.ready && !scope.accepted && (
              <input
                className="appdev-iterate-note-input"
                disabled={busy}
                aria-label="签收备注"
                placeholder="签收备注（选填）"
                maxLength={2000}
                value={signNote}
                onChange={(e) => setSignNote(e.target.value)}
              />
            )}
            <button
              className="appdev-button"
              disabled={busy || !onPreviewRound || !pages.length}
              onClick={() => void previewRound()}
            >
              开启下一轮迭代（{next(scope.productRound)}）
            </button>
            <button
              className="appdev-button is-primary"
              disabled={busy || (!scope.accepted && !scope.ready)}
              onClick={() =>
                void run(
                  scope.accepted
                    ? { action: 'withdrawFinal', featurePath, screenId: focusId }
                    : {
                        action: 'finish',
                        featurePath,
                        screenId: focusId,
                        expectedRevision: scope.revision,
                        note: signNote.trim() || undefined,
                      },
                )
              }
            >
              {scope.accepted ? '撤回签收' : '✓ 本人签收' + (focusId ? '本页' : '功能')}
            </button>
          </footer>
        </section>
      </div>
      {preview && (
        <dialog
          ref={dialog}
          className="appdev-tree-dialog appdev-round-preview"
          aria-label="下一轮影响预览"
          onCancel={(e) => {
            e.preventDefault()
            if (!actionBusy) setPreview(undefined)
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void applyRound()
            }}
          >
            <h2>
              {preview.from} → {preview.to} · {preview.screenId ? '单页' : '整功能'}影响预览
            </h2>
            <p>
              保留历史签收和验收项内容。重开以下页面的设计、开发、实测与签收，整功能需重新复核和签收。
            </p>
            <strong>将重开 · {preview.affected.length} 页</strong>
            {preview.affected.map((p) => (
              <div key={p.screenId}>
                {p.title}（{p.screenId}） · {p.productRound} → {preview.to}
              </div>
            ))}
            <strong>需复测的验收项 · {preview.cases.length}</strong>
            {preview.cases.map((c) => (
              <div key={c.id}>
                {c.id} · {c.name}（{c.screen}）
              </div>
            ))}
            <strong>需重新对照 · {preview.comparisons.length} 页</strong>
            {preview.comparisons.map((p) => (
              <div key={p.screenId}>
                {p.title} · {p.items.join('、') || '定稿样稿与实机'}
              </div>
            ))}
            <strong>本次保持不变 · {preview.unaffected.length} 页</strong>
            {preview.unaffected.map((p) => (
              <div key={p.screenId}>
                {p.title}（{p.screenId}） · {p.productRound}
                {p.accepted ? ' 已签收' : ''}
              </div>
            ))}
            <p>新轮次须安装新包。换包后整功能签收仍需同包复测。</p>
            {preview.issueId && <p>{preview.issueId} 随本轮跟进，保留原状态，复测后再关单。</p>}
            <label>
              变更说明
              <textarea
                rows={3}
                maxLength={2000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            {actionFeedback?.tone === 'error' && <div role="alert">{actionFeedback.text}</div>}
            <footer>
              <button
                type="button"
                className="appdev-button"
                disabled={actionBusy}
                onClick={() => setPreview(undefined)}
              >
                取消（不改动文件）
              </button>
              <button className="appdev-button is-primary" disabled={busy}>
                确认开启并跳回 ① 定产品
              </button>
            </footer>
          </form>
        </dialog>
      )}
    </section>
  )
}
